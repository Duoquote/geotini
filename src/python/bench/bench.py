"""Nanoseconds per point for encoding and decoding, on lines and geometries.

    python bench/bench.py [--quick] [--only NAME]

Run from src/python. It times the compiled module (geotini._native) when
it's built, the pure one (geotini._pure) always, and the batch functions
per geometry. If the `polyline` package (Google's encoded polyline, pure
Python) is installed, it's timed on the same lines as a reference point.
The data is synthetic and deterministic: GPS-like tracks for lines, rotated
rectangles and L shapes for buildings.
"""

import argparse
import array
import math
import os
import random
import statistics
import sys
import timeit

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))

import geotini  # noqa: E402
from geotini import _pure  # noqa: E402

try:
    from geotini import _native
except ImportError:  # pragma: no cover
    _native = None

try:
    import polyline
except ImportError:  # pragma: no cover
    polyline = None

M = 1 / 111320.0


def track(r, n, lat=52.52, lng=13.40):
    pts = []
    h = r.random() * 2 * math.pi
    v = 5 + r.random() * 20
    for _ in range(n):
        h += (r.random() - 0.5) * 0.3
        v = max(0.0, v + (r.random() - 0.5) * 2)
        lat += (math.sin(h) * v + (r.random() - 0.5) * 3) * M
        lng += (math.cos(h) * v + (r.random() - 0.5) * 3) * M / math.cos(math.radians(lat))
        pts.append([round(lat, 6), round(lng, 6)])
    return pts


def building(r, lat, lng):
    shapes = ([[0, 0], [1, 0], [1, 1], [0, 1]],
              [[0, 0], [1, 0], [1, 0.4], [0.4, 0.4], [0.4, 1], [0, 1]])
    s = shapes[0] if r.random() < 0.7 else shapes[1]
    a = r.random() * math.pi
    w = 10 + r.random() * 40
    h = w * (0.4 + r.random())
    k = M / math.cos(math.radians(lat))
    ring = [[round(lng + (x * w * math.cos(a) - y * h * math.sin(a)) * k, 7),
             round(lat + (x * w * math.sin(a) + y * h * math.cos(a)) * M, 7)] for x, y in s]
    ring.append(ring[0][:])
    return ring


def data():
    r = random.Random(20261202)
    lines = {
        'line 10 pts': [track(r, 10) for _ in range(200)],
        'line 100 pts': [track(r, 100) for _ in range(20)],
        'line 1000 pts': [track(r, 1000) for _ in range(2)],
    }
    geoms = {
        'building (Polygon, 5 pts)': [{'type': 'Polygon', 'coordinates': [building(r, 52.5, 13.4)]} for _ in range(200)],
        'MultiPolygon, 100 buildings': [{'type': 'MultiPolygon', 'coordinates': [
            [building(r, 52.5 + i * 0.0003, 13.4 + (i % 10) * 0.0004)] for i in range(100)]} for _ in range(2)],
        'LineString, 1000 pts': [{'type': 'LineString', 'coordinates': [[b, a] for a, b in track(r, 1000)]}
                                 for _ in range(2)],
        'LineString Z, 1000 pts': [{'type': 'LineString', 'coordinates': [
            [b, a, round(100 + 20 * math.sin(i / 50.0), 1)] for i, (a, b) in enumerate(track(r, 1000))]}
            for _ in range(2)],
        'GeometryCollection, mixed': [{'type': 'GeometryCollection', 'geometries': [
            {'type': 'Point', 'coordinates': [13.4, 52.5]},
            {'type': 'LineString', 'coordinates': [[b, a] for a, b in track(r, 50)]},
            {'type': 'Polygon', 'coordinates': [building(r, 52.5, 13.4), building(r, 52.5, 13.4)]},
        ]} for _ in range(20)],
    }
    return lines, geoms


def points_in(g):
    if 'geometries' in g:
        return sum(points_in(x) for x in g['geometries'])

    def walk(c):
        if not c:
            return 0
        return 1 if not isinstance(c[0], list) else sum(walk(x) for x in c)
    return walk(g['coordinates'])


def per_point(fn, items, points, quick):
    def run():
        for x in items:
            fn(x)
    n = 1
    while True:
        t = timeit.timeit(run, number=n)
        if t > (0.05 if quick else 0.2):
            break
        n *= 2
    times = timeit.repeat(run, number=n, repeat=3 if quick else 7)
    return statistics.median(times) / n / points * 1e9


def ragged(geoms):
    """One geometry type's coordinates and offsets, innermost first, as array.array."""
    kind = geoms[0]['type']
    coords = array.array('d')
    levels = {'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}[kind]
    offsets = [array.array('q', [0]) for _ in range(levels)]

    def path(pts):
        for p in pts:
            coords.extend(p)
        offsets[0].append(len(coords) // 2)

    for g in geoms:
        c = g['coordinates']
        if levels == 1:
            path(c)
            continue
        for part in (c if levels == 2 else [r for poly in c for r in poly]):
            path(part)
        if levels == 3:
            for poly in c:
                offsets[1].append(offsets[1][-1] + len(poly))
        else:
            offsets[1].append(len(offsets[0]) - 1)
        if levels == 3:
            offsets[2].append(len(offsets[1]) - 1)
    return kind, coords, offsets


def fmt(row):
    return ' | '.join('' if v is None else '%.0f' % v if v >= 10 else '%.1f' % v for v in row)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--quick', action='store_true')
    ap.add_argument('--only')
    args = ap.parse_args()
    q = args.quick
    lines, geoms = data()
    print('Python %s, geotini %s, native %s' % (sys.version.split()[0], geotini.__version__,
                                                'built' if _native else 'not built'))
    impls = ([_native] if _native else []) + [_pure]
    names = (['native'] if _native else []) + ['pure']
    print()
    print('| ns per point | %s | polyline encode | polyline decode |'
          % ' | '.join('%s %s' % (n, op) for n in names for op in ('encode', 'decode')))
    print('|---|%s--:|--:|' % ('--:|' * 2 * len(impls)))
    for name, items in lines.items():
        if args.only and args.only not in name:
            continue
        pts = sum(len(x) for x in items)
        strings = [geotini.encode_line(x) for x in items]
        row = []
        for m in impls:
            row += [per_point(m.encode_line, items, pts, q), per_point(m.decode_line, strings, pts, q)]
        if polyline is not None:
            enc = [polyline.encode(x, 5) for x in items]
            row += [per_point(lambda x: polyline.encode(x, 5), items, pts, q),
                    per_point(lambda x: polyline.decode(x, 5), enc, pts, q)]
        print('| %s | %s |' % (name, fmt(row)))
    print()
    print('| ns per point | %s |' % ' | '.join('%s %s' % (n, op) for n in names
                                               for op in ('encode', 'decode', "encode 'speed'", "encode 'size'")))
    print('|---|%s' % ('--:|' * 4 * len(impls)))
    for name, items in geoms.items():
        if args.only and args.only not in name:
            continue
        pts = sum(points_in(g) for g in items)
        strings = [geotini.encode(g) for g in items]
        row = []
        for m in impls:
            row += [per_point(m.encode, items, pts, q), per_point(m.decode, strings, pts, q),
                    per_point(lambda g: m.encode(g, favor='speed'), items, pts, q),
                    per_point(lambda g: m.encode(g, favor='size'), items, pts, q)]
        print('| %s | %s |' % (name, fmt(row)))
    # The binary form, next to the text: the same geometries decoded from
    # their strings and from their values, and the conversions.
    with_values = [(n, m) for n, m in zip(names, impls) if hasattr(m, 'decode_value')]
    print()
    print('| ns per point | %s |' % ' | '.join('%s %s' % (n, op) for n, _ in with_values
                                               for op in ('decode', 'decode_value', 'to_value', 'from_value',
                                                          'encode', 'encode_value')))
    print('|---|%s' % ('--:|' * 6 * len(with_values)))
    binary = {'Point': [{'type': 'Point', 'coordinates': x[0][::-1]} for x in lines['line 10 pts']]}
    binary.update(('LineString, ' + k[5:], [{'type': 'LineString', 'coordinates': [[b, a] for a, b in x]} for x in v])
                  for k, v in lines.items())
    binary.update(geoms)
    for name, items in binary.items():
        if args.only and args.only not in name:
            continue
        pts = sum(points_in(g) for g in items)
        strings = [geotini.encode(g) for g in items]
        values = [geotini.encode_value(g) for g in items]
        row = []
        for _, m in with_values:
            row += [per_point(m.decode, strings, pts, q), per_point(m.decode_value, values, pts, q),
                    per_point(m.to_value, strings, pts, q), per_point(m.from_value, values, pts, q),
                    per_point(m.encode, items, pts, q), per_point(m.encode_value, items, pts, q)]
        print('| %s | %s |' % (name, fmt(row)))
    if not _native:
        return
    # The batch functions take a whole column at once; times are per
    # geometry, next to calling encode and decode once per geometry.
    print()
    values = hasattr(_native, 'decode_ragged_value')
    print('| ns per geometry | encode_ragged | decode_ragged | native encode | native decode | pure encode | pure decode |%s'
          % (' encode_ragged_value | decode_ragged_value |' if values else ''))
    print('|---|--:|--:|--:|--:|--:|--:|%s' % ('--:|--:|' if values else ''))
    columns = dict((k, v) for k, v in geoms.items() if 'Collection' not in k and 'Z' not in k)
    columns['LineString, 10 pts'] = [{'type': 'LineString', 'coordinates': [[b, a] for a, b in x]}
                                     for x in lines['line 10 pts']]
    for name, items in columns.items():
        if args.only and args.only not in name:
            continue
        kind, coords, offsets = ragged(items)
        strings = [geotini.encode(g) for g in items]
        n = len(items)
        row = [per_point(lambda _: _native.encode_ragged(kind, coords, offsets), [None], n, q),
               per_point(lambda _: _native.decode_ragged(strings, kind, 2), [None], n, q),
               per_point(_native.encode, items, n, q), per_point(_native.decode, strings, n, q),
               per_point(_pure.encode, items, n, q), per_point(_pure.decode, strings, n, q)]
        if values:
            vs = [geotini.encode_value(g) for g in items]
            row += [per_point(lambda _: _native.encode_ragged_value(kind, coords, offsets), [None], n, q),
                    per_point(lambda _: _native.decode_ragged_value(vs, kind, 2), [None], n, q)]
        print('| %s | %s |' % (name, fmt(row)))


if __name__ == '__main__':
    main()
