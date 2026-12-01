// A deterministic synthetic corpus, so the tests don't need the research
// datasets: buildings and courtyards with right angles, GPS tracks with
// noise and stops, sparse routes, great-circle flights, fractal coastlines,
// street networks, parcel grids, point sets, collections and empties, plus
// 3D and 4D tracks. Every family exercises a different predictor mode.
//
//   corpus()  -> [{ name, precision, options, dims, geometry }]   GeoJSON, [lng, lat]
//   lines()   -> [{ name, precision, points }]           [lat, lng]
import { rng } from './lib.js';

const M = 1 / 111320; // degrees of latitude per metre

function cities(r, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push([-60 + r() * 130, -180 + r() * 360]);
  return out;
}

// A closed footprint around (lat, lng): a rotated rectangle, L or U shape,
// sometimes with a chamfered corner, in metres.
function footprint(r, lat, lng, size = 10 + r() * 50) {
  const shapes = [
    [[0, 0], [1, 0], [1, 1], [0, 1]],
    [[0, 0], [1, 0], [1, 0.4], [0.4, 0.4], [0.4, 1], [0, 1]],
    [[0, 0], [1, 0], [1, 1], [0.7, 1], [0.7, 0.4], [0.3, 0.4], [0.3, 1], [0, 1]],
    [[0, 0], [0.9, 0], [1, 0.1], [1, 1], [0, 1]],
  ];
  const s = shapes[Math.floor(r() * shapes.length)];
  const a = r() * Math.PI, ca = Math.cos(a), sa = Math.sin(a), w = size, h = size * (0.4 + r());
  const k = M / Math.cos((lat * Math.PI) / 180);
  const ring = s.map(([x, y]) => {
    const ex = x * w * ca - y * h * sa, ny = x * w * sa + y * h * ca;
    return [lng + ex * k, lat + ny * M];
  });
  if (r() < 0.5) ring.reverse();
  ring.push(ring[0].slice());
  return ring;
}

function track(r, lat, lng, n, noise = 3) {
  const pts = [];
  let h = r() * 2 * Math.PI, v = 5 + r() * 20;
  for (let i = 0; i < n; i++) {
    if (r() < 0.04) for (let s = 0; s < 3 && i < n; s++, i++) pts.push([lng, lat]); // a stop
    h += (r() - 0.5) * 0.3;
    v = Math.max(0, v + (r() - 0.5) * 2);
    lat += (Math.sin(h) * v + (r() - 0.5) * noise) * M;
    lng += ((Math.cos(h) * v + (r() - 0.5) * noise) * M) / Math.cos((lat * Math.PI) / 180);
    pts.push([lng, lat]);
  }
  return pts.slice(0, n);
}

function route(r, lat, lng, n) {
  const pts = [[lng, lat]];
  let h = Math.floor(r() * 4) * (Math.PI / 2);
  for (let i = 1; i < n; i++) {
    if (r() < 0.3) h += (r() < 0.5 ? 1 : -1) * (Math.PI / 2) * (0.5 + r() * 0.5);
    const d = 50 + r() * 2000;
    lat += Math.sin(h) * d * M;
    lng += (Math.cos(h) * d * M) / Math.cos((lat * Math.PI) / 180);
    pts.push([lng, lat]);
  }
  return pts;
}

function flight(r, [la1, lo1], [la2, lo2], n) {
  const rad = Math.PI / 180, p1 = [la1 * rad, lo1 * rad], p2 = [la2 * rad, lo2 * rad];
  const v = ([la, lo]) => [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  const a = v(p1), b = v(p2), dot = Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]), w = Math.acos(dot) || 1e-9;
  const pts = [];
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1), s1 = Math.sin((1 - t) * w) / Math.sin(w), s2 = Math.sin(t * w) / Math.sin(w);
    const x = s1 * a[0] + s2 * b[0], y = s1 * a[1] + s2 * b[1], z = s1 * a[2] + s2 * b[2];
    pts.push([Math.atan2(y, x) / rad, Math.atan2(z, Math.hypot(x, y)) / rad]);
  }
  return pts;
}

// A closed, jagged outline by midpoint displacement, degrees across.
function coast(r, lat, lng, radius, depth) {
  let ring = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * 2 * Math.PI;
    ring.push([lng + Math.cos(a) * radius, lat + Math.sin(a) * radius * 0.7]);
  }
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length], len = Math.hypot(q[0] - p[0], q[1] - p[1]);
      next.push(p, [(p[0] + q[0]) / 2 + (r() - 0.5) * len * 0.35, (p[1] + q[1]) / 2 + (r() - 0.5) * len * 0.35]);
    }
    ring = next;
  }
  ring.push(ring[0].slice());
  return ring;
}

function grid(lat, lng, n, step) {
  const lines = [];
  for (let i = 0; i < n; i++) {
    lines.push([[lng, lat + i * step], [lng + (n - 1) * step, lat + i * step]]);
    lines.push([[lng + i * step, lat], [lng + i * step, lat + (n - 1) * step]]);
  }
  return lines;
}

let cached;
export function corpus() {
  if (cached) return cached;
  const r = rng(0x9e0711);
  const out = [];
  const add = (name, precision, geometry, dims = 2, options = precision) => out.push({ name, precision, options, dims, geometry });
  const places = cities(r, 40);

  for (let i = 0; i < 160; i++) {
    const [lat, lng] = places[i % places.length];
    add('building', i % 3 === 0 ? 5 : i % 3 === 1 ? 6 : 7, { type: 'Polygon', coordinates: [footprint(r, lat, lng)] });
  }
  for (let i = 0; i < 40; i++) {
    const [lat, lng] = places[i % places.length];
    const outer = footprint(r, lat, lng, 60 + r() * 60);
    const hole = footprint(r, lat + 15 * M, lng + (15 * M) / Math.cos((lat * Math.PI) / 180), 12);
    add('courtyard', 6, { type: 'Polygon', coordinates: [outer, hole] });
    add('block', 6, { type: 'MultiPolygon', coordinates: [[outer, hole], [footprint(r, lat + 200 * M, lng, 30)], [footprint(r, lat - 150 * M, lng, 20)]] });
  }
  for (let i = 0; i < 60; i++) {
    const [lat, lng] = places[i % places.length];
    add('track', i % 2 ? 6 : 5, { type: 'LineString', coordinates: track(r, lat, lng, 20 + Math.floor(r() * 400)) });
  }
  for (let i = 0; i < 60; i++) {
    const [lat, lng] = places[i % places.length];
    add('route', i % 2 ? 6 : 5, { type: 'LineString', coordinates: route(r, lat, lng, 3 + Math.floor(r() * 120)) });
  }
  for (let i = 0; i < 30; i++) {
    add('flight', 5, { type: 'LineString', coordinates: flight(r, places[i % 40], places[(i * 7 + 3) % 40], 20 + Math.floor(r() * 200)) });
  }
  for (let i = 0; i < 20; i++) {
    const [lat, lng] = places[i % places.length];
    const p = [3, 5, 6][i % 3];
    add('coast', p, { type: 'Polygon', coordinates: [coast(r, lat, lng, 0.5 + r() * 3, 4 + (i % 4))] });
    add('archipelago', p, { type: 'MultiPolygon', coordinates: [[coast(r, lat, lng, 0.3, 3)], [coast(r, lat + 1, lng + 1, 0.2, 4)], [coast(r, lat - 1, lng + 0.5, 0.1, 2)]] });
  }
  for (let i = 0; i < 40; i++) {
    const [lat, lng] = places[i % places.length];
    const edges = [];
    for (let e = 0; e < 2 + Math.floor(r() * 20); e++) edges.push(route(r, lat + r() * 0.01, lng + r() * 0.01, 2 + Math.floor(r() * 29)));
    add('streets', i % 2 ? 6 : 5, { type: 'MultiLineString', coordinates: edges });
  }
  for (let i = 0; i < 6; i++) add('grid', 5, { type: 'MultiLineString', coordinates: grid(-30 + i * 10, -100 + i * 30, 10 + i * 4, 1.7) });
  for (let i = 0; i < 200; i++) {
    const lat = i < 8 ? [90, -90, 0, 0, 89.99999, -89.99999, 45, -45][i] : -90 + r() * 180;
    const lng = i < 8 ? [180, -180, 180, -180, 179.99999, -179.99999, 0, 0][i] : -180 + r() * 360;
    add('point', [5, 6, 7][i % 3], { type: 'Point', coordinates: [lng, lat] });
  }
  for (let i = 0; i < 30; i++) {
    const [lat, lng] = places[i % places.length], pts = [];
    for (let j = 0; j < 1 + Math.floor(r() * 40); j++) pts.push([lng + (r() - 0.5) * 0.1, lat + (r() - 0.5) * 0.1]);
    if (i % 5 === 0) pts.push(pts[0].slice()); // a repeated point
    add('points', i % 2 ? 6 : 5, { type: 'MultiPoint', coordinates: pts });
  }
  for (let i = 0; i < 20; i++) {
    const [lat, lng] = places[i % places.length];
    add('collection', 6, {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Point', coordinates: [lng, lat] },
        { type: 'LineString', coordinates: route(r, lat, lng, 5) },
        { type: 'Polygon', coordinates: [footprint(r, lat, lng)] },
        { type: 'GeometryCollection', geometries: [{ type: 'MultiPoint', coordinates: [[lng, lat], [lng + 0.001, lat]] }, { type: 'Point', coordinates: [] }] },
      ],
    });
  }
  for (const t of ['Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon']) add('empty', 5, { type: t, coordinates: [] });
  add('empty', 5, { type: 'GeometryCollection', geometries: [] });
  add('open-ring', 5, { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] });
  add('open-ring', 6, { type: 'MultiPolygon', coordinates: [[[[10, 10], [10.001, 10], [10.001, 10.001], [10, 10]]], [[[11, 11], [11.001, 11], [11.001, 11.001]]]] });
  add('wide', 5, { type: 'LineString', coordinates: [[0, 0], [500, -1000], [1e6, -1e6], [-1e7, 1e7], [0, 0]] });
  add('wide', 9, { type: 'Polygon', coordinates: [footprint(r, 41.0082, 28.9784)] });
  for (let i = 0; i < 20; i++) {
    const [lat, lng] = places[i % places.length];
    const t = track(r, lat, lng, 30 + Math.floor(r() * 200), 2);
    let z = 100 + r() * 500, time = 1700000000 + i * 86400;
    const zt = t.map(([x, y]) => [x, y, Math.round((z += (r() - 0.5) * 4) * 10) / 10]);
    add('track3d', i % 2 ? 6 : 5, { type: 'LineString', coordinates: zt }, 3, { precision: i % 2 ? 6 : 5, zPrecision: 1 });
    add('track4d', i % 2 ? 6 : 5, { type: 'LineString', coordinates: zt.map((p) => [...p, (time += 5)]) }, 4, { precision: i % 2 ? 6 : 5, zPrecision: 1, mPrecision: 0 });
  }
  return (cached = out);
}

// Plain [lat, lng] lines for encodeLine: the corpus's LineStrings, plus
// building rings, which are where the right-angle predictor pays off.
export function lines() {
  const out = [];
  for (const { name, precision, dims, geometry: g } of corpus()) {
    if (dims !== 2) continue;
    if (g.type === 'LineString' && name !== 'wide') out.push({ name, precision, points: g.coordinates.map(([x, y]) => [y, x]) });
    if (g.type === 'Polygon' && name === 'building') out.push({ name: 'ring', precision, points: g.coordinates[0].map(([x, y]) => [y, x]) });
  }
  return out;
}
