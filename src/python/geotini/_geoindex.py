"""What geotini.mongodb and geotini.redis index in place of a whole geometry:
its bounds on the sphere, a polygon that covers them and that MongoDB's
2dsphere index accepts, and a representative point.

The same code as src/js/src/geoindex.js, step for step, so the two give the
same numbers (integrations/mongodb checks it). MongoDB and Redis read a
geometry on the sphere: an edge is the shorter great-circle arc between its
two positions. So the bounds cover each edge as a great circle (which bulges
toward a pole) and as a straight line in longitude and latitude (which stays
inside the box of its ends), and the covering polygon's own edges are placed
so that, read as great circles, they still contain that box.
"""

import math

RAD = math.pi / 180
DEG = 180 / math.pi
INF = float('inf')
# Width under which a box is widened, about a centimetre: S2, under MongoDB,
# refuses a ring with no area.
THIN = 1e-7
# A parallel edge is cut into steps of at most this many degrees, so that
# _parallel() moves it by at most about a tenth of a degree.
STEP = 10


def _wrap(x):
    """Longitude in [-180, 180), untouched when it's there already."""
    if -180 <= x < 180:
        return x
    return math.fmod(math.fmod(x + 180, 360) + 360, 360) - 180


def _pole(p):
    return p[1] >= 90 or p[1] <= -90


def _parts(g, paths, points):
    """Every path of a geometry as (positions, is_ring, is_shell), and its
    loose positions (Points and MultiPoints)."""
    t = g['type']
    if t == 'GeometryCollection':
        for m in g['geometries']:
            _parts(m, paths, points)
        return
    c = g['coordinates']
    if t == 'Point':
        if len(c):
            points.append(c)
    elif t == 'MultiPoint':
        points.extend(c)
    elif t == 'LineString':
        paths.append((c, False, False))
    elif t == 'MultiLineString':
        for line in c:
            paths.append((line, False, False))
    elif t == 'Polygon':
        for i, r in enumerate(c):
            paths.append((r, True, i == 0))
    elif t == 'MultiPolygon':
        for poly in c:
            for i, r in enumerate(poly):
                paths.append((r, True, i == 0))
    else:
        raise TypeError('Unknown geometry type %r' % (t,))


def _edges(path, ring):
    """The edges of a path: a ring's closing edge included when it's open,
    and zero-length edges left out."""
    n = len(path)
    if n < 2:
        return
    last = n if ring and (path[-1][0] != path[0][0] or path[-1][1] != path[0][1]) else n - 1
    for i in range(1, last + 1):
        a, b = path[i - 1], path[i % n]
        if a[0] != b[0] or a[1] != b[1]:
            yield a, b


def _unit(p):
    lon, lat = p[0] * RAD, p[1] * RAD
    cf = math.cos(lat)
    return (cf * math.cos(lon), cf * math.sin(lon), math.sin(lat))


def _arc_extremes(p, q):
    """(lowest, highest) latitude the great-circle arc from p to q reaches
    strictly between its ends, None for either it doesn't pass."""
    a, b = _unit(p), _unit(q)
    nx = a[1] * b[2] - a[2] * b[1]
    ny = a[2] * b[0] - a[0] * b[2]
    nz = a[0] * b[1] - a[1] * b[0]
    nn = math.sqrt(nx * nx + ny * ny + nz * nz)
    if not nn > 1e-15:
        return None  # the same point, or antipodes (no single arc)
    # m: the circle's northernmost point, z projected onto the circle's plane.
    k = nz / nn
    mx, my, mz = (-k * nx) / nn, (-k * ny) / nn, 1 - k * k
    ml = math.sqrt(mx * mx + my * my + mz * mz)
    if not ml > 1e-15:
        return None  # the equator
    mx, my, mz = mx / ml, my / ml, mz / ml

    # m is on the arc when a, m, b turn the same way as a, b.
    def turn(u, x, y, z):
        return (u[1] * z - u[2] * y) * nx + (u[2] * x - u[0] * z) * ny + (u[0] * y - u[1] * x) * nz

    def turn2(x, y, z, v):
        return (y * v[2] - z * v[1]) * nx + (z * v[0] - x * v[2]) * ny + (x * v[1] - y * v[0]) * nz

    # The circle's top latitude: 90 degrees less the tilt of its axis, by
    # atan2, which keeps its precision near the poles where asin(mz) doesn't.
    top = math.atan2(math.sqrt(nx * nx + ny * ny), abs(nz)) * DEG
    hi = top if turn(a, mx, my, mz) > 0 and turn2(mx, my, mz, b) > 0 else None
    lo = -top if turn(a, -mx, -my, -mz) > 0 and turn2(-mx, -my, -mz, b) > 0 else None
    if hi is None and lo is None:
        return None
    return lo, hi


def bounds(g):
    """[west, south, east, north] of a geometry on the sphere, or None when
    it has no positions. west > east when the box crosses the antimeridian,
    and it's [-180, south, 180, north] when the geometry goes all the way
    round."""
    paths, points = [], []
    _parts(g, paths, points)
    st = [INF, -INF, INF, -INF]  # s, n, lo, hi

    def see(p):
        y = p[1]
        if y < st[0]:
            st[0] = y
        if y > st[1]:
            st[1] = y
        if _pole(p):
            return
        if p[0] < st[2]:
            st[2] = p[0]
        if p[0] > st[3]:
            st[3] = p[0]

    for p in points:
        see(p)
    wide = round_ = False
    for path, ring, shell in paths:
        turn, lat = 0, 0
        for p in path:
            see(p)
            lat += p[1]
        for a, b in _edges(path, ring):
            if not _pole(a) and not _pole(b):
                if abs(b[0] - a[0]) > 180:
                    wide = True
                d = _wrap(b[0] - a[0])
                if d != -180:
                    turn += d
            e = _arc_extremes(a, b)
            if e is not None:
                if e[0] is not None and e[0] < st[0]:
                    st[0] = e[0]
                if e[1] is not None and e[1] > st[1]:
                    st[1] = e[1]
        # A shell that goes once round the globe without passing a pole holds
        # one: MongoDB takes the smaller side, so the pole on its side.
        if shell and abs(turn) > 180:
            round_ = True
            if lat >= 0:
                st[1] = 90
            else:
                st[0] = -90
    s, n, lo, hi = st
    if s == INF:
        return None
    s, n = max(s, -90), min(n, 90)
    if lo == INF or round_:
        return [-180, s, 180, n]  # only poles, or round one
    if not wide and hi - lo <= 180:
        return [lo, s, hi, n]
    west, east = _circular(paths, points)
    return [west, s, east, n]


def _circular(paths, points):
    """The shortest arc of longitudes that holds every position and every
    edge, as (west, east): the circle less its largest gap."""
    arcs = []

    def add(a, d):
        # An arc as (from, to) within [-180, 180]; one that passes 180 is split in two.
        if a + d <= 180:
            arcs.append((a, a + d))
        else:
            arcs.append((a, 180))
            arcs.append((-180, a + d - 360))

    for p in points:
        if not _pole(p):
            add(_wrap(p[0]), 0)
    for path, ring, _ in paths:
        for p in path:
            if not _pole(p):
                add(_wrap(p[0]), 0)
        for a, b in _edges(path, ring):
            if _pole(a) or _pole(b):
                continue
            d = _wrap(b[0] - a[0])
            if d == -180:
                continue  # through a pole: only its two meridians
            if d >= 0:
                add(_wrap(a[0]), d)
            else:
                add(_wrap(b[0]), -d)
    arcs.sort(key=lambda x: x[0])
    # The largest gap between merged runs, the one from the last run round
    # to the first included, is what the box leaves out.
    first = arcs[0][0]
    end, gap, west, east = arcs[0][1], -1, 0, 0
    for a, b in arcs[1:]:
        if a > end and a - end > gap:
            gap, east, west = a - end, end, a
        if b > end:
            end = b
    if first + 360 - end > gap:
        gap, east, west = first + 360 - end, end, first
    if gap <= 0:
        return -180, 180
    return (-180 if west == 180 else west), (180 if east == -180 else east)


def _parallel(lat, d):
    """The latitude to put a parallel edge of width d degrees at, so that
    read as a great-circle arc it doesn't pass lat toward the pole it bulges
    to: for the edge nearer the equator of a box in one hemisphere."""
    return math.atan(math.tan(lat * RAD) * math.cos((d / 2.0) * RAD)) * DEG


def _norm(x):
    return x - 360 if x > 180 else x


def _cell(w, d, s, n):
    """One ring over [w, w + d] x [s, n], 0 < d < 360, its parallel edges cut
    into steps of at most STEP degrees, counterclockwise."""
    k = max(1, int(math.ceil(d / float(STEP))))
    e = w + d
    south, north = s <= -90, n >= 90
    sl = _parallel(s, d / k) if s > 0 else s
    nl = _parallel(n, d / k) if n < 0 else n

    def x(i):
        return _norm(e if i == k else w + (d * i) / k)

    ring = []

    def side(lon, a, b):
        # A meridian edge longer than 90 degrees gets a midpoint, so that no
        # edge comes near half a great circle.
        if abs(b - a) > 90:
            ring.append([_norm(lon), (a + b) / 2.0])

    if south:
        ring.append([_norm(w), -90])
    else:
        for i in range(k + 1):
            ring.append([x(i), sl])
    side(e, -90 if south else sl, 90 if north else nl)
    if north:
        ring.append([_norm(e), 90])
    else:
        for i in range(k, -1, -1):
            ring.append([x(i), nl])
    side(w, 90 if north else nl, -90 if south else sl)
    ring.append(list(ring[0]))
    return ring


def cover(box):
    """A GeoJSON geometry that covers the box [west, south, east, north] on
    the sphere and that MongoDB's 2dsphere index takes: a Point for a point,
    a Polygon for most boxes, and a MultiPolygon of slices for a box that's
    near half the sphere or more."""
    w, s, e, n = box
    if w == -180 and e == 180:
        d = 360
    elif e >= w:
        d = e - w
    else:
        d = e - w + 360
    if s == n and (d == 0 or s == 90 or s == -90):
        return {'type': 'Point', 'coordinates': [w if d == 0 else 0, s]}
    if d < THIN:
        w -= (THIN - d) / 2
        d = THIN
    if n - s < THIN:
        m = (s + n) / 2.0
        s, n = max(-90, m - THIN / 2), min(90, m + THIN / 2)
    w = _wrap(w)
    south, north = s <= -90, n >= 90
    # All the way round one pole and not too far from it: one ring along a
    # parallel. West round the south pole and east round the north one, so
    # the cap is on the left, as RFC 7946 has it.
    if d == 360 and south != north and (n < -30 if south else s > 30):
        k = int(math.ceil(360.0 / STEP))
        lat = _parallel(n if south else s, 360.0 / k)
        ring = [[_wrap(180 - (360.0 * i) / k if south else -180 + (360.0 * i) / k), lat] for i in range(k)]
        ring.append(list(ring[0]))
        return {'type': 'Polygon', 'coordinates': [ring]}
    # MongoDB reads a ring as the smaller of the two areas it bounds, so a box
    # near half the sphere or more is cut into slices of at most 90 degrees.
    area = ((math.sin(n * RAD) - math.sin(s * RAD)) / 2) * (d / 360.0)
    if d < 360 and area < 0.4:
        return {'type': 'Polygon', 'coordinates': [_cell(w, d, s, n)]}
    k = int(math.ceil(d / 90.0))
    return {'type': 'MultiPolygon', 'coordinates': [[_cell(w + (d * i) / k, d / k, s, n)] for i in range(k)]}


def centroid(g):
    """A representative point of a geometry, [lng, lat], or None when it has
    no positions: the planar centroid of its polygons by area, or else of
    its lines by length, or else the mean of its positions, the way Shapely
    takes it, with longitudes unwrapped across the antimeridian. It can lie
    outside a concave polygon."""
    b = bounds(g)
    if b is None:
        return None
    w, cross = b[0], b[0] > b[2]

    def X(x):
        return x + 360 if cross and x < w else x

    paths, points, polys = [], [], []
    _parts(g, paths, points)

    def collect(m):
        t = m['type']
        if t == 'Polygon':
            polys.append(m['coordinates'])
        elif t == 'MultiPolygon':
            polys.extend(m['coordinates'])
        elif t == 'GeometryCollection':
            for x in m['geometries']:
                collect(x)

    collect(g)
    # Polygons: area times centroid summed over rings, a shell's counted up
    # and its holes' down, whichever way they wind.
    A = ax = ay = 0.0
    for rings in polys:
        for j, r in enumerate(rings):
            if len(r) < 3:
                continue
            x0, y0 = X(r[0][0]), r[0][1]
            a = cx = cy = 0.0
            for i in range(1, len(r) - 1):
                x1, y1 = X(r[i][0]) - x0, r[i][1] - y0
                x2, y2 = X(r[i + 1][0]) - x0, r[i + 1][1] - y0
                t = x1 * y2 - x2 * y1
                a += t
                cx += t * (x1 + x2)
                cy += t * (y1 + y2)
            if a == 0:
                continue
            area = (1 if j == 0 else -1) * abs(a) / 2
            A += area
            ax += area * (x0 + cx / (3 * a))
            ay += area * (y0 + cy / (3 * a))
    if A > 0:
        x, y = ax / A, ay / A
    else:
        L = lx = ly = 0.0
        for path, ring, _ in paths:
            for a, c in _edges(path, ring):
                xa, xc = X(a[0]), X(c[0])
                ln = math.sqrt((xc - xa) * (xc - xa) + (c[1] - a[1]) * (c[1] - a[1]))
                L += ln
                lx += (ln * (xa + xc)) / 2
                ly += (ln * (a[1] + c[1])) / 2
        if L > 0:
            x, y = lx / L, ly / L
        else:
            P = 0
            px = py = 0.0
            for p in list(points) + [q for path in paths for q in path[0]]:
                P += 1
                px += X(p[0])
                py += p[1]
            x, y = px / P, py / P
    # A ring that crosses itself can cancel its own area and put the
    # centroid anywhere: then the middle of the box.
    span = b[2] + 360 - w if cross else b[2] - w
    if not (w - 1e-9 <= x <= w + span + 1e-9 and b[1] - 1e-9 <= y <= b[3] + 1e-9):
        x = w + span / 2.0
        y = (b[1] + b[3]) / 2.0
    return [x - 360 if x > 180 else x, y]


def on_globe(g, what):
    """Raises ValueError for a position that isn't a longitude and a
    latitude, which `what` needs."""
    def walk(c):
        if len(c) and not isinstance(c[0], (list, tuple)):
            if not (-180 <= c[0] <= 180 and -90 <= c[1] <= 90):
                raise ValueError("[%r, %r] isn't a longitude and latitude, which %s needs" % (c[0], c[1], what))
        else:
            for x in c:
                walk(x)

    if g['type'] == 'GeometryCollection':
        for m in g['geometries']:
            on_globe(m, what)
    else:
        walk(g['coordinates'])


def sphere_geometry(g):
    """The geometry as MongoDB's 2dsphere index takes it, or None when it has
    no positions: 2D positions, open rings closed, a position repeated in a
    row left out, a line of one position as a Point, and empty parts
    dropped. Whatever else MongoDB refuses (a ring that crosses itself, a
    hole outside its shell) stays as it is."""
    def path(c, ring):
        out = []
        for p in c:
            if not out or out[-1][0] != p[0] or out[-1][1] != p[1]:
                out.append([p[0], p[1]])
        if ring and out and (out[0][0] != out[-1][0] or out[0][1] != out[-1][1]):
            out.append(list(out[0]))
        return out

    def poly(rings):
        return [r for r in (path(r, True) for r in rings) if r]

    t = g['type']
    if t == 'GeometryCollection':
        gs = [x for x in (sphere_geometry(m) for m in g['geometries']) if x is not None]
        return {'type': t, 'geometries': gs} if gs else None
    c = g['coordinates']
    if t == 'Point':
        return {'type': t, 'coordinates': [c[0], c[1]]} if len(c) else None
    if t == 'MultiPoint':
        return {'type': t, 'coordinates': [[p[0], p[1]] for p in c]} if len(c) else None
    if t == 'LineString':
        line = path(c, False)
        if not line:
            return None
        if len(line) == 1:
            return {'type': 'Point', 'coordinates': line[0]}
        return {'type': t, 'coordinates': line}
    if t == 'MultiLineString':
        ls = [x for x in (path(line, False) for line in c) if len(x) > 1]
        return {'type': t, 'coordinates': ls} if ls else None
    if t == 'Polygon':
        p = poly(c)
        return {'type': t, 'coordinates': p} if p else None
    if t == 'MultiPolygon':
        ps = [x for x in (poly(p) for p in c) if x]
        return {'type': t, 'coordinates': ps} if ps else None
    raise TypeError('Unknown geometry type %r' % (t,))
