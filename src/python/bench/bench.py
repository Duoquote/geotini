"""Nanoseconds per point for encoding and decoding, on lines and geometries.

    python bench/bench.py [--quick] [--only NAME]

Run from src/python. If the `polyline` package (Google's encoded polyline,
pure Python) is installed, it's timed on the same lines as a reference
point. The data is synthetic and deterministic: GPS-like tracks for lines,
rotated rectangles and L shapes for buildings.
"""

import argparse
import math
import os
import random
import statistics
import sys
import timeit

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))

import geotini  # noqa: E402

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


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--quick', action='store_true')
    ap.add_argument('--only')
    args = ap.parse_args()
    lines, geoms = data()
    print('Python %s, geotini %s (%s)' % (sys.version.split()[0], geotini.__version__, geotini.implementation))
    print()
    print('| ns per point | encode | decode | encode speed | decode speed | polyline encode | polyline decode |')
    print('|---|--:|--:|--:|--:|--:|--:|')
    for name, items in lines.items():
        if args.only and args.only not in name:
            continue
        pts = sum(len(x) for x in items)
        s_default = [geotini.encode_line(x) for x in items]
        s_speed = [geotini.encode_line(x, favor='speed') for x in items]
        row = [
            per_point(geotini.encode_line, items, pts, args.quick),
            per_point(geotini.decode_line, s_default, pts, args.quick),
            per_point(lambda x: geotini.encode_line(x, favor='speed'), items, pts, args.quick),
            per_point(geotini.decode_line, s_speed, pts, args.quick),
        ]
        if polyline is not None:
            enc = [polyline.encode(x, 5) for x in items]
            row += [per_point(lambda x: polyline.encode(x, 5), items, pts, args.quick),
                    per_point(lambda x: polyline.decode(x, 5), enc, pts, args.quick)]
        print('| %s | %s |' % (name, ' | '.join('%.0f' % v for v in row)))
    print()
    print('| ns per point | encode | decode | encode speed | encode size |')
    print('|---|--:|--:|--:|--:|')
    for name, items in geoms.items():
        if args.only and args.only not in name:
            continue
        pts = sum(points_in(g) for g in items)
        strings = [geotini.encode(g) for g in items]
        row = [
            per_point(geotini.encode, items, pts, args.quick),
            per_point(geotini.decode, strings, pts, args.quick),
            per_point(lambda g: geotini.encode(g, favor='speed'), items, pts, args.quick),
            per_point(lambda g: geotini.encode(g, favor='size'), items, pts, args.quick),
        ]
        print('| %s | %s |' % (name, ' | '.join('%.0f' % v for v in row)))


if __name__ == '__main__':
    main()
