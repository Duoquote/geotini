// What the database adapters (/mongodb and /redis) index in place of a whole
// geometry: its bounds on the sphere, a polygon that covers them and that
// MongoDB's 2dsphere index accepts, and a representative point. Internal:
// not an entry of its own. src/python/geotini/_geoindex.py is the same code
// in Python, and integrations/mongodb checks that the two agree.
//
// MongoDB and Redis read a geometry on the sphere: an edge is the shorter
// great-circle arc between its two positions. So the bounds here cover each
// edge as a great circle (which bulges toward a pole) and as a straight line
// in longitude and latitude (which stays inside the box of its ends), and
// the covering polygon's own edges are placed so that, read as great
// circles, they still contain that box.

const RAD = Math.PI / 180, DEG = 180 / Math.PI;

// Longitude in [-180, 180), untouched when it's there already.
const wrap = (x) => (x >= -180 && x < 180 ? x : ((x + 180) % 360 + 360) % 360 - 180);
const isPole = (p) => p[1] >= 90 || p[1] <= -90;

// Every path of a geometry, as [positions, isRing], and its loose positions
// (Points and MultiPoints).
function parts(g, paths, points) {
  const c = g.coordinates;
  switch (g.type) {
    case 'Point': if (c.length) points.push(c); break;
    case 'MultiPoint': for (const p of c) points.push(p); break;
    case 'LineString': paths.push([c, false]); break;
    case 'MultiLineString': for (const l of c) paths.push([l, false]); break;
    case 'Polygon': c.forEach((r, i) => paths.push([r, true, i === 0])); break;
    case 'MultiPolygon': for (const poly of c) poly.forEach((r, i) => paths.push([r, true, i === 0])); break;
    case 'GeometryCollection': for (const m of g.geometries) parts(m, paths, points); break;
    default: throw new TypeError(`Unknown geometry type ${g.type}`);
  }
}

// The edges of a path, as pairs of positions: a ring's closing edge
// included when it's open, and zero-length edges left out.
function edges(path, ring, fn) {
  const len = path.length;
  if (len < 2) return;
  const last = ring && (path[len - 1][0] !== path[0][0] || path[len - 1][1] !== path[0][1]) ? len : len - 1;
  for (let i = 1; i <= last; i++) {
    const a = path[i - 1], b = path[i % len];
    if (a[0] !== b[0] || a[1] !== b[1]) fn(a, b);
  }
}

const unit = (p) => {
  const l = p[0] * RAD, f = p[1] * RAD, cf = Math.cos(f);
  return [cf * Math.cos(l), cf * Math.sin(l), Math.sin(f)];
};

// [lowest, highest] latitude the great-circle arc from a to b reaches
// strictly between its ends (null where it doesn't pass its ends' range).
function arcExtremes(p, q) {
  const a = unit(p), b = unit(q);
  const nx = a[1] * b[2] - a[2] * b[1], ny = a[2] * b[0] - a[0] * b[2], nz = a[0] * b[1] - a[1] * b[0];
  const nn = Math.sqrt(nx * nx + ny * ny + nz * nz);
  if (!(nn > 1e-15)) return null;  // the same point, or antipodes (no single arc)
  // m: the circle's northernmost point, z projected onto the circle's plane.
  const k = nz / nn;
  let mx = (-k * nx) / nn, my = (-k * ny) / nn, mz = 1 - k * k;
  const ml = Math.sqrt(mx * mx + my * my + mz * mz);
  if (!(ml > 1e-15)) return null;  // the equator
  mx /= ml; my /= ml; mz /= ml;
  // m is on the arc when a, m, b turn the same way as a, b.
  const turn = (u, x, y, z) => (u[1] * z - u[2] * y) * nx + (u[2] * x - u[0] * z) * ny + (u[0] * y - u[1] * x) * nz;
  const turn2 = (x, y, z, v) => (y * v[2] - z * v[1]) * nx + (z * v[0] - x * v[2]) * ny + (x * v[1] - y * v[0]) * nz;
  // The circle's top latitude: 90 degrees less the tilt of its axis, by
  // atan2, which keeps its precision near the poles where asin(mz) doesn't.
  const top = Math.atan2(Math.sqrt(nx * nx + ny * ny), Math.abs(nz)) * DEG;
  const hi = turn(a, mx, my, mz) > 0 && turn2(mx, my, mz, b) > 0 ? top : null;
  const lo = turn(a, -mx, -my, -mz) > 0 && turn2(-mx, -my, -mz, b) > 0 ? -top : null;
  return hi === null && lo === null ? null : [lo, hi];
}

/**
 * [west, south, east, north] of a geometry on the sphere, or null when it
 * has no positions. west > east when the box crosses the antimeridian, and
 * it's [-180, south, 180, north] when the geometry goes all the way round.
 */
export function bounds(g) {
  const paths = [], points = [];
  parts(g, paths, points);
  let s = Infinity, n = -Infinity, lo = Infinity, hi = -Infinity, wide = false;
  const see = (p) => {
    const y = p[1];
    if (y < s) s = y;
    if (y > n) n = y;
    if (isPole(p)) return;
    if (p[0] < lo) lo = p[0];
    if (p[0] > hi) hi = p[0];
  };
  for (const p of points) see(p);
  let round = false;
  for (const [path, ring, shell] of paths) {
    let turn = 0, lat = 0;
    for (const p of path) {
      see(p);
      lat += p[1];
    }
    edges(path, ring, (a, b) => {
      if (!isPole(a) && !isPole(b)) {
        if (Math.abs(b[0] - a[0]) > 180) wide = true;
        const d = wrap(b[0] - a[0]);
        if (d !== -180) turn += d;
      }
      const e = arcExtremes(a, b);
      if (e) {
        if (e[0] !== null && e[0] < s) s = e[0];
        if (e[1] !== null && e[1] > n) n = e[1];
      }
    });
    // A shell that goes once round the globe without passing a pole holds
    // one: MongoDB takes the smaller side, so the pole on its side.
    if (shell && Math.abs(turn) > 180) {
      round = true;
      if (lat >= 0) n = 90;
      else s = -90;
    }
  }
  if (s === Infinity) return null;
  if (s < -90) s = -90;
  if (n > 90) n = 90;
  if (lo === Infinity || round) return [-180, s, 180, n];  // only poles, or round one
  if (!wide && hi - lo <= 180) return [lo, s, hi, n];
  const [west, east] = circular(paths, points);
  return [west, s, east, n];
}

// The shortest arc of longitudes that holds every position and every edge,
// as [west, east]: the circle less its largest gap.
function circular(paths, points) {
  const arcs = [];
  // An arc as [from, to] within [-180, 180]; one that passes 180 is split in two.
  const add = (a, d) => {
    if (a + d <= 180) arcs.push([a, a + d]);
    else { arcs.push([a, 180]); arcs.push([-180, a + d - 360]); }
  };
  for (const p of points) if (!isPole(p)) add(wrap(p[0]), 0);
  for (const [path, ring] of paths) {
    for (const p of path) if (!isPole(p)) add(wrap(p[0]), 0);
    edges(path, ring, (a, b) => {
      if (isPole(a) || isPole(b)) return;
      const d = wrap(b[0] - a[0]);
      if (d === -180) return;  // through a pole: only its two meridians
      if (d >= 0) add(wrap(a[0]), d);
      else add(wrap(b[0]), -d);
    });
  }
  arcs.sort((a, b) => a[0] - b[0]);
  // The largest gap between merged runs, the one from the last run round to
  // the first included, is what the box leaves out.
  const first = arcs[0][0];
  let end = arcs[0][1], gap = -1, west = 0, east = 0;
  for (let i = 1; i < arcs.length; i++) {
    const [a, b] = arcs[i];
    if (a > end && a - end > gap) { gap = a - end; east = end; west = a; }
    if (b > end) end = b;
  }
  if (first + 360 - end > gap) { gap = first + 360 - end; east = end; west = first; }
  if (gap <= 0) return [-180, 180];
  return [west === 180 ? -180 : west, east === -180 ? 180 : east];
}

// The latitude to put a parallel edge of width d degrees at, so that read
// as a great-circle arc it doesn't pass `lat` toward the pole it bulges to:
// for the edge nearer the equator of a box in one hemisphere.
const parallel = (lat, d) => Math.atan(Math.tan(lat * RAD) * Math.cos((d / 2) * RAD)) * DEG;

// Width under which a box is widened, about a centimetre: S2, under
// MongoDB, refuses a ring with no area.
const THIN = 1e-7;
// A parallel edge is cut into steps of at most this many degrees, so that
// parallel() moves it by at most about a tenth of a degree.
const STEP = 10;

const norm = (x) => (x > 180 ? x - 360 : x);

// One ring over [w, w + d] x [s, n], 0 < d < 360, its parallel edges cut
// into steps of at most STEP degrees, counterclockwise.
function cell(w, d, s, n) {
  const k = Math.max(1, Math.ceil(d / STEP)), e = w + d;
  const south = s <= -90, north = n >= 90;
  const sl = s > 0 ? parallel(s, d / k) : s, nl = n < 0 ? parallel(n, d / k) : n;
  const x = (i) => norm(i === k ? e : w + (d * i) / k);
  const ring = [];
  // A meridian edge longer than 90 degrees gets a midpoint, so that no edge
  // comes near half a great circle.
  const side = (lon, from, to) => { if (Math.abs(to - from) > 90) ring.push([norm(lon), (from + to) / 2]); };
  if (south) ring.push([norm(w), -90]);
  else for (let i = 0; i <= k; i++) ring.push([x(i), sl]);
  side(e, south ? -90 : sl, north ? 90 : nl);
  if (north) ring.push([norm(e), 90]);
  else for (let i = k; i >= 0; i--) ring.push([x(i), nl]);
  side(w, north ? 90 : nl, south ? -90 : sl);
  ring.push(ring[0].slice());
  return ring;
}

/**
 * A GeoJSON geometry that covers the box [west, south, east, north] on the
 * sphere and that MongoDB's 2dsphere index takes: a Point for a point, a
 * Polygon for most boxes, and a MultiPolygon of slices for a box that's
 * near half the sphere or more.
 */
export function cover(box) {
  let [w, s, e, n] = box;
  let d = w === -180 && e === 180 ? 360 : e >= w ? e - w : e - w + 360;
  if (s === n && (d === 0 || s === 90 || s === -90)) return { type: 'Point', coordinates: [d === 0 ? w : 0, s] };
  if (d < THIN) { w -= (THIN - d) / 2; d = THIN; }
  if (n - s < THIN) {
    const m = (s + n) / 2;
    s = Math.max(-90, m - THIN / 2);
    n = Math.min(90, m + THIN / 2);
  }
  w = wrap(w);
  const south = s <= -90, north = n >= 90;
  // All the way round one pole and not too far from it: one ring along a
  // parallel. West round the south pole and east round the north one, so
  // the cap is on the left, as RFC 7946 has it.
  if (d === 360 && south !== north && (south ? n < -30 : s > 30)) {
    const k = Math.ceil(360 / STEP), lat = parallel(south ? n : s, 360 / k), ring = [];
    for (let i = 0; i < k; i++) ring.push([wrap(south ? 180 - (360 * i) / k : -180 + (360 * i) / k), lat]);
    ring.push(ring[0].slice());
    return { type: 'Polygon', coordinates: [ring] };
  }
  // MongoDB reads a ring as the smaller of the two areas it bounds, so a
  // box near half the sphere or more is cut into slices of at most 90 degrees.
  const area = ((Math.sin(n * RAD) - Math.sin(s * RAD)) / 2) * (d / 360);
  if (d < 360 && area < 0.4) return { type: 'Polygon', coordinates: [cell(w, d, s, n)] };
  const k = Math.ceil(d / 90), polys = [];
  for (let i = 0; i < k; i++) polys.push([cell(w + (d * i) / k, d / k, s, n)]);
  return { type: 'MultiPolygon', coordinates: polys };
}

/**
 * A representative point of a geometry, [lng, lat], or null when it has no
 * positions: the planar centroid of its polygons by area, or else of its
 * lines by length, or else the mean of its positions, the way Shapely and
 * Turf's centerOfMass take it, with longitudes unwrapped across the
 * antimeridian. It can lie outside a concave polygon, never outside the
 * geometry's box: where a ring that crosses itself would put it there, it's
 * the middle of the box.
 */
export function centroid(g) {
  const b = bounds(g);
  if (!b) return null;
  const w = b[0], cross = b[0] > b[2];
  const X = (x) => (cross && x < w ? x + 360 : x);
  const paths = [], points = [], polys = [];
  parts(g, paths, points);
  const collect = (m) => {
    if (m.type === 'Polygon') polys.push(m.coordinates);
    else if (m.type === 'MultiPolygon') for (const p of m.coordinates) polys.push(p);
    else if (m.type === 'GeometryCollection') m.geometries.forEach(collect);
  };
  collect(g);
  // Polygons: area times centroid summed over rings, a shell's counted up
  // and its holes' down, whichever way they wind.
  let A = 0, ax = 0, ay = 0;
  for (const rings of polys) {
    rings.forEach((r, j) => {
      if (r.length < 3) return;
      const x0 = X(r[0][0]), y0 = r[0][1];
      let a = 0, cx = 0, cy = 0;
      for (let i = 1; i + 1 < r.length; i++) {
        const x1 = X(r[i][0]) - x0, y1 = r[i][1] - y0, x2 = X(r[i + 1][0]) - x0, y2 = r[i + 1][1] - y0;
        const t = x1 * y2 - x2 * y1;
        a += t;
        cx += t * (x1 + x2);
        cy += t * (y1 + y2);
      }
      if (a === 0) return;
      const area = (j === 0 ? 1 : -1) * Math.abs(a) / 2;
      A += area;
      ax += area * (x0 + cx / (3 * a));
      ay += area * (y0 + cy / (3 * a));
    });
  }
  let x, y;
  if (A > 0) {
    x = ax / A;
    y = ay / A;
  } else {
    let L = 0, lx = 0, ly = 0;
    for (const [path, ring] of paths) {
      edges(path, ring, (a, c) => {
        const xa = X(a[0]), xc = X(c[0]), l = Math.sqrt((xc - xa) * (xc - xa) + (c[1] - a[1]) * (c[1] - a[1]));
        L += l;
        lx += (l * (xa + xc)) / 2;
        ly += (l * (a[1] + c[1])) / 2;
      });
    }
    if (L > 0) {
      x = lx / L;
      y = ly / L;
    } else {
      let P = 0, px = 0, py = 0;
      const add = (p) => { P++; px += X(p[0]); py += p[1]; };
      points.forEach(add);
      for (const [path] of paths) path.forEach(add);
      x = px / P;
      y = py / P;
    }
  }
  // A ring that crosses itself can cancel its own area and put the
  // centroid anywhere: then the middle of the box.
  const span = cross ? b[2] + 360 - w : b[2] - w;
  if (!(x >= w - 1e-9 && x <= w + span + 1e-9 && y >= b[1] - 1e-9 && y <= b[3] + 1e-9)) {
    x = w + span / 2;
    y = (b[1] + b[3]) / 2;
  }
  return [x > 180 ? x - 360 : x, y];
}

/** Throws a RangeError for a position that isn't a longitude and a latitude, which `what` needs. */
export function onGlobe(g, what) {
  const walk = (c) => {
    if (typeof c[0] === 'number') {
      if (!(c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90)) throw new RangeError(`[${c[0]}, ${c[1]}] isn't a longitude and latitude, which ${what} needs`);
    } else for (const x of c) walk(x);
  };
  const geom = (m) => (m.type === 'GeometryCollection' ? m.geometries.forEach(geom) : walk(m.coordinates));
  geom(g);
}

/**
 * The geometry as MongoDB's 2dsphere index takes it, or null when it has no
 * positions: 2D positions, open rings closed, a position repeated in a row
 * left out, a line of one position as a Point, and empty parts dropped.
 * Whatever else MongoDB refuses (a ring that crosses itself, a hole outside
 * its shell) stays as it is.
 */
export function sphereGeometry(g) {
  const pos = (p) => [p[0], p[1]];
  const path = (c, ring) => {
    const out = [];
    for (const p of c) {
      const q = out[out.length - 1];
      if (!q || q[0] !== p[0] || q[1] !== p[1]) out.push(pos(p));
    }
    if (ring && out.length && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) out.push(out[0].slice());
    return out;
  };
  const poly = (rings) => rings.map((r) => path(r, true)).filter((r) => r.length);
  const c = g.coordinates;
  switch (g.type) {
    case 'Point': return c.length ? { type: 'Point', coordinates: pos(c) } : null;
    case 'MultiPoint': return c.length ? { type: 'MultiPoint', coordinates: c.map(pos) } : null;
    case 'LineString': {
      const l = path(c, false);
      return !l.length ? null : l.length === 1 ? { type: 'Point', coordinates: l[0] } : { type: 'LineString', coordinates: l };
    }
    case 'MultiLineString': {
      const ls = c.map((l) => path(l, false)).filter((l) => l.length > 1);
      return ls.length ? { type: 'MultiLineString', coordinates: ls } : null;
    }
    case 'Polygon': {
      const p = poly(c);
      return p.length ? { type: 'Polygon', coordinates: p } : null;
    }
    case 'MultiPolygon': {
      const ps = c.map(poly).filter((p) => p.length);
      return ps.length ? { type: 'MultiPolygon', coordinates: ps } : null;
    }
    case 'GeometryCollection': {
      const gs = g.geometries.map(sphereGeometry).filter(Boolean);
      return gs.length ? { type: 'GeometryCollection', geometries: gs } : null;
    }
    default: throw new TypeError(`Unknown geometry type ${g.type}`);
  }
}
