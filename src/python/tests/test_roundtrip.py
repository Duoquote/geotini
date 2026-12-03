"""Round trips of every geometry type: decode(encode(g)) is g rounded to the precision, exactly."""

import random
import unittest
from fractions import Fraction

import geotini

from .helpers import diff, numbers_in

FAVORS = (None, 'size', 'speed')


def rounded(x, p):
    """x at precision p, the way SPEC.md section 17 says, in exact arithmetic."""
    # One correctly rounded product, then exact. from_float: Fraction(float)
    # is Python 3.2 and newer.
    v = Fraction.from_float(float(x) * float(10 ** p))
    q = int(abs(v) + Fraction(1, 2))
    q = -q if v < 0 else q
    return q / 10 ** p


def rounded_geometry(g, p, zp=None, mp=None):
    precs = [p, p, p if zp is None else zp, p if mp is None else mp]

    def walk(c):
        if c and not isinstance(c[0], (list, tuple)):
            return [rounded(v, precs[i]) for i, v in enumerate(c)]
        return [walk(x) for x in c]

    if g['type'] == 'GeometryCollection':
        return {'type': g['type'], 'geometries': [rounded_geometry(x, p, zp, mp) for x in g['geometries']]}
    return {'type': g['type'], 'coordinates': walk(g['coordinates'])}


def track(r, n, lat=52.5, lng=13.4, step=0.0003):
    pts = []
    h = r.random() * 6.28
    for _ in range(n):
        h += (r.random() - 0.5) * 0.4
        lat += step * (r.random() - 0.2)
        lng += step * (r.random() - 0.4)
        pts.append([round(lng, 7), round(lat, 7)])
    return pts


def box(lng, lat, w, h):
    return [[lng, lat], [lng + w, lat], [lng + w, lat + h], [lng, lat + h], [lng, lat]]


def geometries():
    r = random.Random(42)
    line = track(r, 40)
    long_line = track(r, 300)
    out = [
        {'type': 'Point', 'coordinates': []},
        {'type': 'Point', 'coordinates': [13.404954, 52.520008]},
        {'type': 'Point', 'coordinates': [-180, -90]},
        {'type': 'Point', 'coordinates': [180, 90]},
        {'type': 'MultiPoint', 'coordinates': []},
        {'type': 'MultiPoint', 'coordinates': line[:9]},
        {'type': 'LineString', 'coordinates': []},
        {'type': 'LineString', 'coordinates': [[1, 2]]},
        {'type': 'LineString', 'coordinates': [[1, 2], [1, 2]]},
        {'type': 'LineString', 'coordinates': line[:3]},
        {'type': 'LineString', 'coordinates': line[:17]},
        {'type': 'LineString', 'coordinates': line[:18]},
        {'type': 'LineString', 'coordinates': line},
        {'type': 'LineString', 'coordinates': long_line},
        {'type': 'LineString', 'coordinates': long_line + [long_line[0]]},
        {'type': 'MultiLineString', 'coordinates': []},
        {'type': 'MultiLineString', 'coordinates': [[], line[:5], [line[5]], line[6:30]]},
        {'type': 'Polygon', 'coordinates': []},
        {'type': 'Polygon', 'coordinates': [box(13.4, 52.5, 0.001, 0.0007)]},
        {'type': 'Polygon', 'coordinates': [box(0, 0, 2, 2), box(0.5, 0.5, 0.2, 0.2)[::-1]]},
        {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1]]]},
        {'type': 'Polygon', 'coordinates': [line[:20] + [line[0]]]},
        {'type': 'MultiPolygon', 'coordinates': []},
        {'type': 'MultiPolygon', 'coordinates': [[], [box(2.35, 48.85, 0.001, 0.0006)], [box(2.36, 48.86, 0.0005, 0.0005),
                                                                                        box(2.3601, 48.8601, 0.0001, 0.0001)]]},
        {'type': 'MultiPolygon', 'coordinates': [[box(-0.1 + i * 0.0003, 51.5, 0.0002, 0.0001)] for i in range(40)]},
        {'type': 'GeometryCollection', 'geometries': []},
        {'type': 'GeometryCollection', 'geometries': [
            {'type': 'Point', 'coordinates': []},
            {'type': 'Point', 'coordinates': [13.4, 52.5]},
            {'type': 'LineString', 'coordinates': line[:10]},
            {'type': 'Polygon', 'coordinates': [box(13.4, 52.5, 0.001, 0.001)]},
            {'type': 'GeometryCollection', 'geometries': [{'type': 'MultiPoint', 'coordinates': line[:4]}]},
        ]},
    ]
    deep = {'type': 'Point', 'coordinates': [1, 2]}
    for _ in range(32):
        deep = {'type': 'GeometryCollection', 'geometries': [deep]}
    out.append(deep)
    return out


class RoundTrip(unittest.TestCase):
    def check(self, g, **opts):
        s = geotini.encode(g, **opts)
        p = opts.get('precision', 5)
        want = rounded_geometry(g, p, opts.get('z_precision'), opts.get('m_precision'))
        got = geotini.decode(s)
        d = diff(got, want)
        self.assertEqual(d, '', '%s %s: %s' % (g['type'], opts, d))
        # Encoding the decoded value again gives the same string.
        self.assertEqual(geotini.encode(got, **opts), s)
        return s

    def test_every_type_and_favor(self):
        for g in geometries():
            for favor in FAVORS:
                for p in (5, 6, 7):
                    self.check(g, precision=p, favor=favor)
                self.check(g, precision=6, favor=favor, checksum=True)
                self.check(g, precision=6, favor=favor, checksum='short')

    def test_every_precision(self):
        for g in geometries()[:20]:
            biggest = max([abs(v) for v in numbers_in(g)] or [0])
            for p in range(16):
                if round(biggest * 10 ** p) > 2 ** 50:
                    # Past 2^50 after rounding: the encoder refuses it.
                    with self.assertRaises(ValueError):
                        geotini.encode(g, precision=p)
                else:
                    self.check(g, precision=p)

    def test_z_and_m(self):
        r = random.Random(5)
        line = [pt + [round(100 + r.random() * 50, 1), 1700000000 + 5 * i] for i, pt in enumerate(track(r, 60))]
        for g in (
            {'type': 'Point', 'coordinates': [13.404954, 52.520008, 34.5]},
            {'type': 'LineString', 'coordinates': [pt[:3] for pt in line]},
            {'type': 'LineString', 'coordinates': line},
            {'type': 'MultiPoint', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8], [1, 2, 3, 4]]},
            {'type': 'Polygon', 'coordinates': [[pt + [10.0] for pt in box(13.4, 52.5, 0.001, 0.001)]]},
        ):
            for favor in FAVORS:
                self.check(g, precision=6, z_precision=1, m_precision=0, favor=favor)
                self.check(g, precision=5, z_precision=2, m_precision=0, favor=favor, checksum=True)

    def test_wide(self):
        for g in (
            {'type': 'Point', 'coordinates': [500, -1000]},
            {'type': 'LineString', 'coordinates': [[0, 0], [1e5, -3e5], [2e5, 1e6]]},
            {'type': 'LineString', 'coordinates': track(random.Random(9), 50)},
        ):
            for p in (5, 8, 9):
                for favor in FAVORS:
                    s = self.check(g, precision=p, favor=favor)
                    if p > 7:
                        self.assertIn(s[0], '4567')
        small = {'type': 'LineString', 'coordinates': track(random.Random(9), 30, 0.5, -0.5, 1e-9)}
        for p in (10, 12, 15):
            for favor in FAVORS:
                self.check(small, precision=p, favor=favor)

    def test_lines(self):
        r = random.Random(3)
        for n in (0, 1, 2, 3, 17, 18, 19, 64, 65, 66, 200, 1000):
            pts = [[lat, lng] for lng, lat in track(r, n)]
            for favor in FAVORS:
                for p in (5, 6, 7):
                    s = geotini.encode_line(pts, precision=p, favor=favor)
                    got = geotini.decode_line(s)
                    want = [[rounded(a, p), rounded(b, p)] for a, b in pts]
                    self.assertEqual(diff(got, want), '')
                    # A line decodes as a LineString too.
                    g = geotini.decode(s)
                    self.assertEqual(g['type'], 'LineString')
                    self.assertEqual(diff(g['coordinates'], [[b, a] for a, b in want]), '')
        self.assertEqual(geotini.decode_line(geotini.encode_line([[1, 2, 3], [4, 5, 6]], z_precision=2)),
                         [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]])

    def test_one_string_per_line(self):
        # encode_line(points) and encode of the LineString with the same
        # positions write the same string, at every setting.
        r = random.Random(13)
        for n in (0, 1, 2, 3, 5, 17, 18, 19, 64, 65, 66, 300):
            for dims in (2, 3, 4):
                pts = [[lat, lng] + [round(r.uniform(-50, 50), 2) for _ in range(dims - 2)]
                       for lng, lat in track(r, n)]
                if n > 2 and r.random() < 0.5:
                    pts.append(list(pts[0]))
                g = {'type': 'LineString', 'coordinates': [[p[1], p[0]] + p[2:] for p in pts]}
                for favor in FAVORS:
                    for kw in ({'precision': 5}, {'precision': 6, 'checksum': 'short'}, {'precision': 7},
                               {'precision': 2, 'z_precision': 1, 'm_precision': 0, 'checksum': True},
                               {'precision': 9}):
                        self.assertEqual(geotini.encode_line(pts, favor=favor, **kw),
                                         geotini.encode(g, favor=favor, **kw), (n, dims, favor, kw))

    def test_random_geometries(self):
        r = random.Random(11)
        for i in range(150):
            n = r.choice((2, 3, 5, 17, 40, 70))
            lat = r.uniform(-80, 80)
            lng = r.uniform(-179, 179)
            step = r.choice((1e-6, 1e-4, 0.01, 1.0))
            pts = track(r, n, lat, lng, step)
            kind = i % 4
            if kind == 0:
                g = {'type': 'LineString', 'coordinates': pts}
            elif kind == 1:
                g = {'type': 'Polygon', 'coordinates': [pts + [pts[0]]]}
            elif kind == 2:
                g = {'type': 'MultiLineString', 'coordinates': [pts[:n // 2], pts[n // 2:]]}
            else:
                g = {'type': 'MultiPoint', 'coordinates': pts}
            self.check(g, precision=r.choice((0, 3, 5, 6, 7, 9)), favor=FAVORS[i % 3], checksum=i % 5 == 0)


if __name__ == '__main__':
    unittest.main()
