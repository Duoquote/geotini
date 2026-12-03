"""The compiled module against the pure one: same strings, same values, same errors.

geotini._native must be a drop-in for geotini._pure. For every vector, a
random corpus of geometries and lines (every type, Z and M, every precision
and favor, both kinds of check) and damaged copies of their strings, under
random decoder options and canonical() targets, both must give the same
dicts and floats (same types, same key order, the sign of zero), the same
canonical strings, the same GeotiniError code, or the same exception type
for input or an option that isn't one. favor='size' is the canonical encoder,
so its strings must be the same; the default and 'speed' encoders aren't
normative, so their strings must decode to the same values and have the
same canonical string. Skipped when the compiled module isn't built.

These import geotini._native directly, so they run with GEOTINI_PURE=1 too.
"""

import array
import math
import random
import unittest
from collections import OrderedDict
from decimal import Decimal
from fractions import Fraction

import geotini
from geotini import _pure

from .helpers import ALPHABET, decode_options, load, options

try:
    from geotini import _native
except ImportError:  # pragma: no cover - the pure-only runs
    _native = None

INF = float('inf')

try:
    import numpy
except ImportError:  # pragma: no cover
    numpy = None

FAVORS = (None, 'size', 'speed')


def same(a, b):
    """'' when a and b are the same value with the same types all the way down."""
    if type(a) is not type(b):
        return 'type %s != %s (%r, %r)' % (type(a).__name__, type(b).__name__, a, b)
    if isinstance(a, float):
        if math.isnan(a) and math.isnan(b):
            return ''
        if a != b or math.copysign(1.0, a) != math.copysign(1.0, b):
            return '%r != %r' % (a, b)
        return ''
    if isinstance(a, dict):
        if list(a) != list(b):
            return 'keys %s != %s' % (list(a), list(b))
        for k in a:
            d = same(a[k], b[k])
            if d:
                return '.%s: %s' % (k, d)
        return ''
    if isinstance(a, list):
        if len(a) != len(b):
            return 'length %d != %d' % (len(a), len(b))
        for i, (x, y) in enumerate(zip(a, b)):
            d = same(x, y)
            if d:
                return '[%d]%s' % (i, d)
        return ''
    return '' if a == b else '%r != %r' % (a, b)


def outcome(fn, *args, **kw):
    """('ok', value), ('GeotiniError', code) or ('raise', exception type)."""
    try:
        return 'ok', fn(*args, **kw)
    except geotini.GeotiniError as e:
        return 'GeotiniError', e.code
    except (TypeError, ValueError) as e:
        return 'raise', type(e)


def rand_value(r, scale):
    k = r.random()
    if k < 0.05:
        return r.randint(-180, 180)
    if k < 0.07:
        return -0.0
    if k < 0.09:
        return 0.5 * r.choice((1, -1)) / 10 ** r.randint(0, 7)
    return (r.random() - 0.5) * 2 * scale


def rand_path(r, n, dims, scale, closed=False):
    lng, lat = rand_value(r, 179), rand_value(r, 89)
    step = r.choice((1e-6, 1e-4, 0.01, 1.0))
    pts = []
    for _ in range(n):
        lng += (r.random() - 0.5) * step
        lat += (r.random() - 0.5) * step
        p = [lng if r.random() > 0.02 else rand_value(r, scale), lat]
        for _ in range(dims - 2):
            p.append(round(rand_value(r, 1000), r.randint(0, 3)))
        pts.append(p if r.random() > 0.2 else tuple(p))
    if closed and pts:
        pts.append(list(pts[0]))
    return pts


def rand_geometry(r, dims, depth=0):
    scale = r.choice((180, 180, 1e5, 1e-3))
    t = r.randrange(7 if depth < 3 else 6)
    n = r.choice((0, 1, 2, 3, 5, 17, 18, 19, 40, 70, 200))
    if t == 0:
        return {'type': 'Point', 'coordinates': [] if r.random() < 0.1 else rand_path(r, 1, dims, scale)[0]}
    if t == 1:
        return {'type': 'LineString', 'coordinates': rand_path(r, n, dims, scale, r.random() < 0.2)}
    if t == 2:
        return {'type': 'Polygon', 'coordinates': [rand_path(r, max(n, 3), dims, scale, r.random() < 0.9)
                                                   for _ in range(r.choice((0, 1, 1, 2, 3)))]}
    if t == 3:
        return {'type': 'MultiPoint', 'coordinates': rand_path(r, n, dims, scale)}
    if t == 4:
        return {'type': 'MultiLineString', 'coordinates': [rand_path(r, r.choice((0, 1, 2, 9, 30)), dims, scale)
                                                           for _ in range(r.randrange(4))]}
    if t == 5:
        return {'type': 'MultiPolygon', 'coordinates': [
            [rand_path(r, r.choice((3, 4, 7, 20)), dims, scale, True) for _ in range(r.randrange(3))]
            for _ in range(r.randrange(4))]}
    return {'type': 'GeometryCollection', 'geometries': [rand_geometry(r, dims, depth + 1)
                                                        for _ in range(r.randrange(4))]}


def rand_options(r):
    o = {'precision': r.choice((0, 1, 3, 5, 5, 5, 6, 6, 7, 7, 8, 9, 12, 15)), 'favor': r.choice(FAVORS)}
    if r.random() < 0.3:
        o['z_precision'] = r.randint(0, 15)
    if r.random() < 0.3:
        o['m_precision'] = r.randint(0, 15)
    c = r.random()
    if c < 0.2:
        o['checksum'] = True
    elif c < 0.35:
        o['checksum'] = 'short'
    return o


def rand_decode_options(r, s):
    """Decoder options for s, or none: a required check, and limits near
    what s holds."""
    if r.random() < 0.4:
        return {}
    kw = {}
    if r.random() < 0.3:
        kw['checksum'] = r.choice((True, 'short', False, None))
    if r.random() < 0.5:
        kw['max_positions'] = r.choice((0, 1, 2, 3, 5, 10, 30, 100, 1000, INF, None))
    if r.random() < 0.3:
        kw['max_length'] = r.choice((0, 1, max(0, len(s) - 1), len(s), len(s) + 1, INF, None))
    return kw


def rand_target(r):
    """A target for canonical(): a precision, or a dict of encode()'s options."""
    k = r.random()
    if k < 0.3:
        return r.randint(0, 15)
    o = rand_options(r)
    if r.random() < 0.3:
        del o['precision']
    if o.get('favor') == 'speed' or r.random() < 0.5:
        del o['favor']
    return o


def damaged(r, s):
    """Cut, mutated and extended copies of a string."""
    out = []
    for i in range(6):
        if not s:
            break
        pos = r.randrange(len(s))
        op = i % 6
        if op == 0:
            out.append(s[:pos] + r.choice(ALPHABET) + s[pos + 1:])
        elif op == 1:
            out.append(s[:pos] + s[pos + 1:])
        elif op == 2:
            out.append(s + r.choice(ALPHABET))
        elif op == 3:
            out.append(s[:pos] + ALPHABET[ALPHABET.index(s[pos]) ^ (1 << r.randrange(6))] + s[pos + 1:])
        elif op == 4:
            out.append(s[:pos])
        else:
            out.append(s[:pos] + r.choice('+/=. \x00é\ud800') + s[pos + 1:])
    return out


class Seq(object):
    """A sequence that isn't a list or tuple, like a numpy row."""

    def __init__(self, *v):
        self.v = v

    def __len__(self):
        return len(self.v)

    def __getitem__(self, i):
        return self.v[i]


class Shape(object):
    def __init__(self, g):
        self.__geo_interface__ = g


try:
    from collections.abc import Mapping
except ImportError:  # pragma: no cover - Python 3.2
    from collections import Mapping


class Target(Mapping):
    """A mapping that isn't a dict, as canonical()'s to."""

    def __init__(self, d):
        self.d = d

    def __getitem__(self, k):
        return self.d[k]

    def __iter__(self):
        return iter(self.d)

    def __len__(self):
        return len(self.d)


class GetOnly(object):
    """A geometry with get() that isn't a Mapping."""

    def __init__(self, d):
        self.d = d

    def get(self, k, default=None):
        return self.d.get(k, default)


@unittest.skipIf(_native is None, 'geotini._native is not built')
class Equivalence(unittest.TestCase):
    def assert_same(self, fn_name, *args, **kw):
        a = outcome(getattr(_native, fn_name), *args, **kw)
        b = outcome(getattr(_pure, fn_name), *args, **kw)
        label = '%s(%r, %r)' % (fn_name, args, kw)
        self.assertEqual(a[0], b[0], '%s: native %r, pure %r' % (label, a, b))
        if a[0] != 'ok':
            self.assertEqual(a[1], b[1], label)
            return a
        favor = kw.get('favor', args[5] if len(args) > 5 else None)
        if fn_name in ('encode', 'encode_line') and favor != 'size' and a[1] != b[1]:
            # Not the canonical encoder: another valid string for the same
            # geometry at the same settings is fine.
            self.assertIs(type(a[1]), str, label)
            self.assertEqual(_pure.canonical(a[1], max_positions=INF), _pure.canonical(b[1], max_positions=INF),
                             label)
            line = fn_name == 'encode_line'
            back = [(_pure.decode_line if line else _pure.decode)(x, max_positions=INF) for x in (a[1], b[1])]
            d = same(back[0], back[1])
        else:
            d = same(a[1], b[1])
        self.assertEqual(d, '', '%s: %s' % (label, d))
        return a

    TARGETS = (0, 5, 9, 15, {'precision': 6, 'checksum': 'short'}, {'z_precision': 2, 'm_precision': 0,
                                                                     'checksum': True},
               {'precision': 3, 'favor': 'size', 'checksum': False}, {})

    def test_vectors(self):
        for c in load('encode.json'):
            fn = 'encode_line' if c['kind'] == 'line' else 'encode'
            res = self.assert_same(fn, c['input'], **options(c['options']))
            self.assertEqual(res, ('ok', c['string']))
        for name in ('decode.json', 'invalid.json'):
            for i, c in enumerate(load(name)):
                kw = decode_options(c.get('options'))
                self.assert_same('decode_line' if c['kind'] == 'line' else 'decode', c['string'], **kw)
                self.assert_same('decode_line' if c['kind'] == 'line' else 'decode', c['string'])
                self.assert_same('canonical', c['string'], **kw)
                self.assert_same('canonical', c['string'], to=self.TARGETS[i % len(self.TARGETS)], **kw)

    def check_strings(self, r, s):
        for t in [s] + damaged(r, s):
            self.assert_same('decode', t, **rand_decode_options(r, t))
            self.assert_same('decode_line', t, **rand_decode_options(r, t))
            kw = rand_decode_options(r, t)
            if r.random() < 0.5:
                kw['to'] = rand_target(r)
            self.assert_same('canonical', t, **kw)

    def test_random_geometries(self):
        r = random.Random(0x6e0)
        for i in range(1500):
            dims = r.choice((2, 2, 2, 3, 4))
            g = rand_geometry(r, dims)
            o = rand_options(r)
            res = self.assert_same('encode', g, **o)
            if res[0] == 'ok':
                self.check_strings(r, res[1])

    def test_random_lines(self):
        r = random.Random(0x11e)
        for i in range(1500):
            dims = r.choice((2, 2, 2, 3, 4))
            pts = [[p[1], p[0]] + list(p[2:]) for p in rand_path(r, r.choice((0, 1, 2, 17, 18, 19, 64, 65, 300)),
                                                                   dims, 90)]
            o = rand_options(r)
            res = self.assert_same('encode_line', pts, **o)
            if res[0] == 'ok':
                self.check_strings(r, res[1])

    def test_every_favor_and_checksum(self):
        r = random.Random(7)
        for _ in range(200):
            g = rand_geometry(r, r.choice((2, 3)))
            for favor in FAVORS:
                for checksum in (False, True, 'short'):
                    self.assert_same('encode', g, precision=r.choice((5, 6, 7, 9)), favor=favor, checksum=checksum)

    def test_input_types(self):
        line = [[13.4, 52.5], [13.41, 52.51], [13.42, 52.5]]
        g = {'type': 'LineString', 'coordinates': line}
        inputs = [
            g, OrderedDict(g), Shape(g), Shape(Shape(g)),
            {'type': 'Feature', 'properties': {}, 'geometry': g},
            {'type': 'Feature', 'geometry': Shape(g)},
            Shape({'type': 'Feature', 'geometry': g}),
            {'type': 'GeometryCollection', 'geometries': [Shape(g), g]},
            {'type': 'GeometryCollection', 'geometries': [{'type': 'Feature', 'geometry': g}]},
            {'type': 'Point', 'coordinates': (13, 52)},
            {'type': 'Point', 'coordinates': [True, 52]},
            {'type': 'Point', 'coordinates': [Fraction(1, 3), 52]},
            {'type': 'Point', 'coordinates': [Decimal('1.5'), 52]},
            {'type': 'Point', 'coordinates': [2 ** 1100, 52]},
            {'type': 'Point', 'coordinates': [2 ** 51, 0]},
            {'type': 'Point', 'coordinates': [1e300, 0]},
            {'type': 'Point', 'coordinates': [float('nan'), 0]},
            {'type': 'Point', 'coordinates': [float('-inf'), 0]},
            {'type': 'Point', 'coordinates': ['1', 2]},
            {'type': 'Point', 'coordinates': [b'1', 2]},
            {'type': 'Point', 'coordinates': [None, 2]},
            {'type': 'Point', 'coordinates': [1]},
            {'type': 'Point', 'coordinates': [1, 2, 3, 4, 5]},
            {'type': 'Point', 'coordinates': 'ab'},
            {'type': 'Point', 'coordinates': None},
            {'type': 'Point'},
            {'type': 'Circle', 'coordinates': [1, 2]},
            {'type': b'Point', 'coordinates': [1, 2]},
            {'type': 'point', 'coordinates': [1, 2]},
            {}, None, [1, 2], 'Point', 5, object(),
            {'type': 'LineString', 'coordinates': [[1, 2], [1, 2, 3]]},
            {'type': 'LineString', 'coordinates': [[float('nan'), 2], [1, 2, 3]]},
            {'type': 'LineString', 'coordinates': [[1, 2], [1, 'x']]},
            {'type': 'LineString', 'coordinates': [[1, 2], None, [1, 'x']]},
            {'type': 'LineString', 'coordinates': [[1, 'x'], None]},
            {'type': 'Polygon', 'coordinates': [[]]},
            {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 1]]]},
            {'type': 'Polygon', 'coordinates': [None]},
            {'type': 'MultiPolygon', 'coordinates': [[None]]},
            {'type': 'MultiPolygon', 'coordinates': [None]},
            {'type': 'GeometryCollection', 'geometries': None},
            {'type': 'GeometryCollection', 'geometries': [None]},
            {'type': 'GeometryCollection'},
            # Positions that aren't lists or tuples: the pure encoder takes
            # them on its fast paths (precision 7 and below, 2 values, small
            # enough, the first one on the globe) and refuses them otherwise.
            {'type': 'LineString', 'coordinates': [Seq(13.4, 52.5), Seq(13.5, 52.6)]},
            {'type': 'LineString', 'coordinates': [[13.4, 52.5], Seq(13.5, 52.6), [13.6, 52.7]]},
            {'type': 'LineString', 'coordinates': [[13.4, 52.5, 1], Seq(13.5, 52.6)]},
            {'type': 'LineString', 'coordinates': [Seq(13.5, 52.6), [13.4, 52.5, 1]]},
            {'type': 'LineString', 'coordinates': [Seq(13.5, 52.6), [13.4, float('nan')]]},
            {'type': 'LineString', 'coordinates': [Seq(13.5, 52.6), [1e12, 0]]},
            {'type': 'LineString', 'coordinates': [Seq(13.5, 152.6), [13.4, 52.5]]},
            {'type': 'LineString', 'coordinates': [[13.5, 152.6], Seq(13.4, 52.5)]},
            {'type': 'LineString', 'coordinates': [Seq(13.5, 52.6, 1)]},
            {'type': 'LineString', 'coordinates': [Seq(13.5, 'x')]},
            {'type': 'LineString', 'coordinates': [{0: 13.5, 1: 52.6}, {0: 13.6, 1: 52.7}]},
            {'type': 'LineString', 'coordinates': [{'a': 1, 'b': 2}]},
            {'type': 'MultiPoint', 'coordinates': [array.array('d', [13.4, 52.5])]},
            {'type': 'Polygon', 'coordinates': [[Seq(0, 0), Seq(1, 0), Seq(1, 1), Seq(0, 0)]]},
            {'type': 'Point', 'coordinates': Seq(13.4, 52.5)},
            {'type': 'GeometryCollection', 'geometries': [
                {'type': 'Point', 'coordinates': [1, 2]},
                {'type': 'LineString', 'coordinates': [Seq(13.4, 52.5), Seq(13.5, 52.6)]}]},
            {'type': 'GeometryCollection', 'geometries': [
                {'type': 'LineString', 'coordinates': [Seq(13.4, 52.5)]}, {'type': 'Circle'}]},
        ]
        # The fast paths only take a mapping once encode() has unwrapped one
        # __geo_interface__ (and a Feature's geometry): a second one, or an
        # object with get() that isn't a Mapping, takes the canonical encoder,
        # which refuses loose positions.
        loose = {'type': 'LineString', 'coordinates': [Seq(13.4, 52.5), Seq(13.5, 52.6)]}
        for x in (g, loose):
            inputs += [Shape(Shape(x)), Shape(Shape(Shape(x))), {'type': 'Feature', 'geometry': Shape(Shape(x))},
                       Shape({'type': 'Feature', 'geometry': Shape(x)}), GetOnly(x), Shape(GetOnly(x)),
                       {'type': 'Feature', 'geometry': GetOnly(x)}, Target(x), Shape(Target(x)),
                       {'type': 'GeometryCollection', 'geometries': [Shape(Shape(x))]},
                       {'type': 'GeometryCollection', 'geometries': [GetOnly(x), Target(x), Shape(x)]}]
        if numpy is not None:
            arr = numpy.array(line)
            inputs += [
                {'type': 'LineString', 'coordinates': list(arr)},
                {'type': 'LineString', 'coordinates': arr},
                {'type': 'LineString', 'coordinates': arr.tolist()},
                {'type': 'Point', 'coordinates': [numpy.float64(13.4), numpy.float32(52.5)]},
                {'type': 'Point', 'coordinates': [numpy.int64(13), numpy.int8(52)]},
                {'type': 'Point', 'coordinates': [numpy.bool_(True), 52]},
                {'type': 'Point', 'coordinates': list(numpy.array([13.4, 52.5, 3.0]))},
            ]
        deep = {'type': 'Point', 'coordinates': [1, 2]}
        for k in range(34):
            if k in (31, 32, 33):
                inputs.append(deep)
            deep = {'type': 'GeometryCollection', 'geometries': [deep]}
        for g in inputs:
            for kw in ({}, {'precision': 6}, {'precision': 8}, {'precision': 5, 'checksum': True},
                       {'precision': 0, 'favor': 'size'}, {'favor': 'speed', 'z_precision': 15}):
                self.assert_same('encode', g, **kw)

    def test_line_input_types(self):
        cases = [
            [[38.5, -120.2], [40.7, -120.95]], ((38.5, -120.2), (40.7, -120.95)), [], (),
            None, 5, 'ab', [[1]], [None], [[1, 'x']], [[1, 'x'], [1]], [[1, 2, 3, 4, 5]],
            [[1, 2], [1, 2, 3]], [[1, 2, 3], [4, 5, 6]], [[1, 2, 3, 4], [5, 6, 7, 8]],
            [Seq(38.5, -120.2), Seq(40.7, -120.95)], [[38.5, -120.2], Seq(40.7, -120.95)],
            [Seq(38.5, -120.2), [40.7, -120.95, 3]], [Seq(98.5, -120.2)], [Seq(38.5, 'x')], [Seq(1, 2, 3)],
            [[float('inf'), 0]], [[2 ** 60, 0]], [[True, 0]],
            [Seq(38.5, -120.2)] * 70, [Seq(38.5, -120.2)] * 30,
        ]
        if numpy is not None:
            cases += [list(numpy.array([[38.5, -120.2], [40.7, -120.95]])), numpy.array([[38.5, -120.2]])]
        for pts in cases:
            for kw in ({}, {'precision': 6}, {'precision': 9}, {'checksum': True}, {'favor': 'size'},
                       {'z_precision': 1, 'm_precision': 0}):
                self.assert_same('encode_line', pts, **kw)

    def test_bad_options(self):
        p = {'type': 'Point', 'coordinates': [1, 2]}
        for kw in ({'precision': -1}, {'precision': 16}, {'precision': 5.0}, {'precision': True},
                   {'precision': '5'}, {'precision': None}, {'precision': 2 ** 70}, {'z_precision': 16},
                   {'m_precision': -1}, {'z_precision': False}, {'favor': 'fast'}, {'favor': b'size'},
                   {'favor': ''}, {'checksum': 'yes'}, {'checksum': 0}, {'checksum': 1}, {'checksum': []},
                   {'checksum': 'none'}, {'checksum': 'full'}, {'checksum': 'SHORT'}, {'checksum': b'short'},
                   {'checksum': 'short'}, {'checksum': None}, {'favor': None}, {'z_precision': None},
                   {'precision': 16, 'checksum': 'yes', 'favor': 'fast'}, {'checksum': 'yes', 'favor': 'fast'},
                   {'z_precision': 16, 'precision': -1}, {'m_precision': 16, 'z_precision': -1}):
            # Options first, then the geometry, in the order the pure module
            # checks them: the same exception and the same message.
            # With two bad values, the message names the one checked first:
            # latitude, longitude, Z, then M.
            for g in (p, None, {'type': 'Point', 'coordinates': [1, 'x']},
                      {'type': 'Point', 'coordinates': ['a', 'b']}, {'type': 'Point', 'coordinates': [1e300, 'b']},
                      {'type': 'Point', 'coordinates': ['a', 1e300]}, {'type': 'Point', 'coordinates': [1, 2, 'z', 'm']},
                      {'type': 'LineString', 'coordinates': [[1, 2], [1e300, float('nan'), 0]]},
                      {'type': 'Point', 'coordinates': [1e300, 2, 'z']}, {'type': 'Point', 'coordinates': [1, 2, 3, 'm']}):
                self.assert_message('encode', g, **kw)
            for pts in ([[1, 2]], None, [[1, 'x']], [['a', 'b']], [[1e300, 'b']], [['a', 1e300]], [[1, 2, 'z']]):
                self.assert_message('encode_line', pts, **kw)
        self.assert_same('encode', p, 5, None, None, True, 'speed')
        self.assert_same('encode', p, 5, None, None, 'short', 'size')

    def assert_message(self, fn_name, *args, **kw):
        """assert_same, and the same message for an exception that isn't a GeotiniError."""
        a = self.assert_same(fn_name, *args, **kw)
        if a[0] == 'raise':
            msgs = []
            for m in (_native, _pure):
                try:
                    getattr(m, fn_name)(*args, **kw)
                except (TypeError, ValueError) as e:
                    msgs.append(str(e))
            self.assertEqual(msgs[0], msgs[1], '%s(%r, %r)' % (fn_name, args, kw))

    def test_bad_decoder_options(self):
        s = _pure.encode({'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]}, checksum='short')
        bad = [{'checksum': 1}, {'checksum': 0}, {'checksum': 'full'}, {'checksum': 'none'}, {'checksum': b'short'},
               {'max_length': -1}, {'max_length': 5.0}, {'max_length': float('nan')}, {'max_length': -INF},
               {'max_length': '5'}, {'max_length': True}, {'max_length': False}, {'max_positions': -1},
               {'max_positions': 5.5}, {'max_positions': None, 'max_length': []}, {'max_positions': -2 ** 70},
               {'checksum': 'x', 'max_length': -1}, {'max_length': -1, 'max_positions': -1}]
        good = [{}, {'checksum': True}, {'checksum': 'short'}, {'checksum': False}, {'checksum': None},
                {'max_length': INF}, {'max_positions': INF}, {'max_length': 0}, {'max_positions': 0},
                {'max_positions': 2 ** 70}, {'max_length': 2 ** 70}, {'max_length': len(s)}, {'max_length': len(s) - 1},
                {'max_positions': 3}, {'max_positions': 4}, {'max_length': None, 'max_positions': None}]
        if numpy is not None:
            bad.append({'max_length': numpy.int64(5)})
        targets = [None, 0, 15, 16, -1, True, 5.0, '5', [], (5,), {}, {'precision': 16}, {'favor': 'speed'},
                   {'favor': 'size'}, {'favor': b'size'}, {'bogus': 1}, {1: 2}, {'checksum': 1}, {'checksum': 'short'},
                   {'precision': 3, 'z_precision': 1, 'm_precision': 0, 'checksum': True, 'favor': None},
                   OrderedDict([('precision', 15), ('checksum', 'short')]), Target({'precision': 2}),
                   Target({'precision': 2, 'tolerance': 1}), {'favor': 'speed', 'bogus': 1},
                   {'precision': 16, 'favor': 'speed'}, {'precision': 16, 'checksum': 'x'}]
        for t in (s, '', 'AAA!', 'é' * 9, s[:-1], 5, None):
            for kw in bad + good:
                for fn in ('decode', 'decode_line', 'canonical'):
                    self.assert_message(fn, t, **kw)
            for to in targets:
                for kw in (bad[0], bad[5], good[0], good[3], good[7], good[8]):
                    self.assert_message('canonical', t, to=to, **kw)

    def test_canonical_past_the_target(self):
        # A geometry the target can't hold: the encoder's ValueError.
        s = _pure.encode({'type': 'Point', 'coordinates': [179.99999, 89.99999, 1e10]}, precision=5, z_precision=0)
        for to in (15, {'precision': 5, 'z_precision': 6}, {'precision': 5, 'z_precision': 5}, 5):
            self.assert_same('canonical', s, to=to)

    def test_not_a_string(self):
        for x in (None, b'DZqSC6hPP', 5, ['A'], bytearray(b'A')):
            for fn in ('decode', 'decode_line', 'canonical'):
                self.assert_same(fn, x)
                self.assert_same(fn, x, max_length=-1)
            self.assert_same('canonical', x, to=99)

    def test_odd_strings(self):
        class S(str):
            pass
        for s in ('', 'A', 'DZqSC6hPP', S('DZqSC6hPP'), 'DZqSC6hPé', '\ud800DZqSC6hPP', 'DZq\U0001F600SC6hPP',
                  'D' * 5000, 'DZqSC6hPP ', ' DZqSC6hPP', 'DZqSC6hPP=', 'DZqSC6hPP\n'):
            self.assert_same('decode', s)
            self.assert_same('decode_line', s)

    def test_signatures(self):
        # Built from this version of the package, whichever module it is.
        self.assertEqual(_native.__version__, geotini.__version__)
        self.assertEqual(_native.encode({'type': 'Point', 'coordinates': [1, 2]}, precision=6),
                         _pure.encode({'type': 'Point', 'coordinates': [1, 2]}, precision=6))
        self.assertEqual(_native.decode(s='DZqSC6hPP'), _pure.decode(s='DZqSC6hPP'))
        self.assertEqual(_native.encode_line(points=[[1, 2]]), _pure.encode_line(points=[[1, 2]]))
        for fn, args in (('encode', ()), ('decode', ()), ('encode', ({},) * 7), ('decode', ('A', 'B'))):
            with self.assertRaises(TypeError):
                getattr(_native, fn)(*args)
        with self.assertRaises(TypeError):
            _native.encode({'type': 'Point', 'coordinates': [1, 2]}, bogus=1)
        s = _pure.encode({'type': 'Point', 'coordinates': [1, 2]}, checksum=True)
        self.assertEqual(_native.canonical(s=s, to=3), _pure.canonical(s=s, to=3))
        self.assertEqual(_native.canonical(s, checksum=True, max_length=20, max_positions=2), s)
        self.assertEqual(_native.decode(s, checksum='short', max_length=INF, max_positions=None), _pure.decode(s))
        ls = _pure.encode_line([[1, 2]])
        self.assertEqual(_native.decode_line(ls, checksum=False, max_length=len(ls), max_positions=3), [[1.0, 2.0]])
        # The decoder options and to are keyword-only, in both modules.
        for m in (_native, _pure):
            for fn, args in (('decode', (s, True)), ('decode_line', (s, False)), ('canonical', (s, 5)),
                             ('canonical', (s, None)), ('decode', (s, None, None, None)), ('canonical', ())):
                with self.assertRaises(TypeError):
                    getattr(m, fn)(*args)
            with self.assertRaises(TypeError):
                m.canonical(s, bogus=1)
            with self.assertRaises(TypeError):
                m.decode(s, precision=5)

    def test_error_class(self):
        with self.assertRaises(geotini.GeotiniError) as cm:
            _native.decode('DZqSC6hP')
        self.assertIs(type(cm.exception), geotini.GeotiniError)
        self.assertEqual(cm.exception.code, 'TRUNCATED')
        self.assertEqual(str(cm.exception), str(_pure_error('DZqSC6hP')))


@unittest.skipIf(_native is None, 'geotini._native is not built')
class Threads(unittest.TestCase):
    def test_free_threaded_keeps_the_gil_off(self):
        # The module declares it doesn't need the GIL; importing it on a
        # free-threaded build must not turn the GIL back on.
        import sys
        import sysconfig
        if not sysconfig.get_config_var('Py_GIL_DISABLED'):
            self.skipTest('not a free-threaded build')
        self.assertFalse(sys._is_gil_enabled())

    def test_many_threads(self):
        # Every thread encodes and decodes its own inputs, big enough to
        # release the GIL, and refuses broken strings, all at once.
        import threading
        r = random.Random(12)
        jobs = []
        for i in range(48):
            g = rand_geometry(r, r.choice((2, 3)))
            line = [[p[1], p[0]] for p in rand_path(r, r.choice((5, 700, 3000)), 2, 90)]
            s, ls = _pure.encode(g, precision=6), _pure.encode_line(line)
            jobs.append((g, s, _pure.decode(s), line, ls, _pure.decode_line(ls), damaged(r, ls)))
        bad = {t: outcome(_pure.decode_line, t) for job in jobs for t in job[6]}
        errors = []
        start = threading.Barrier(8)

        def work(k):
            try:
                start.wait()
                for _ in range(4):
                    for g, s, back, line, ls, lback, broken in jobs[k::2] + jobs[::3]:
                        if _native.encode(g, precision=6) != s or same(_native.decode(s), back):
                            errors.append(s)
                        if _native.encode_line(line) != ls or same(_native.decode_line(ls), lback):
                            errors.append(ls)
                        for t in broken:
                            o = outcome(_native.decode_line, t)
                            if o[0] != bad[t][0] or (o[0] != 'ok' and o[1] != bad[t][1]):
                                errors.append(t)
            except BaseException as e:  # noqa: BLE001
                errors.append(repr(e))
        threads = [threading.Thread(target=work, args=(k,)) for k in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors[:3], [])


def _pure_error(s):
    try:
        _pure.decode(s)
    except geotini.GeotiniError as e:
        return e


@unittest.skipIf(_native is None, 'geotini._native is not built')
class NativeFuzz(unittest.TestCase):
    """Random and damaged strings into the compiled decoder: only GeotiniError
    may come out, never another exception, a panic (PanicException is a
    BaseException) or a crash."""

    ROUNDS = 30000

    def check(self, s):
        for fn in (_native.decode, _native.decode_line):
            try:
                fn(s)
            except geotini.GeotiniError as e:
                self.assertIn(e.code, geotini._error.CODES)
            except BaseException as e:  # noqa: BLE001 - this is what the test looks for
                self.fail('%r raised %r' % (s, e))

    def test_random(self):
        r = random.Random(0xf22)
        for _ in range(self.ROUNDS):
            self.check(''.join(r.choice(ALPHABET) for _ in range(r.randrange(0, 120))))

    def test_mutated(self):
        r = random.Random(0xf23)
        seeds = [c['string'] for c in load('encode.json')] + [c['string'] for c in load('decode.json')]
        for i in range(self.ROUNDS):
            s = r.choice(seeds)
            for t in damaged(r, s):
                self.check(t)
            # Several mutations at once, and splices of two strings.
            s = list(s)
            for _ in range(r.randrange(1, 8)):
                s[r.randrange(len(s))] = r.choice(ALPHABET)
            self.check(''.join(s))
            u = r.choice(seeds)
            self.check(''.join(s[:r.randrange(len(s) + 1)]) + u[r.randrange(len(u)):])

    def test_any_characters(self):
        r = random.Random(0xf24)
        chars = ALPHABET + '+/= \n.\x00\x7f\x80éő𐏿\U0001F600'
        for _ in range(5000):
            self.check(''.join(r.choice(chars) for _ in range(r.randrange(0, 40))))

    def test_batch(self):
        # Columns of good, damaged and random strings: a GeotiniError or a
        # ValueError that says which string, nothing else.
        r = random.Random(0xf26)
        seeds = [c['string'] for c in load('encode.json') if c['kind'] != 'line']
        for _ in range(3000):
            strings = []
            for _ in range(r.randrange(1, 6)):
                s = r.choice(seeds)
                k = r.random()
                strings.append(s if k < 0.5 else r.choice(damaged(r, s) or [s]) if k < 0.9
                               else ''.join(r.choice(ALPHABET) for _ in range(r.randrange(0, 30))))
            for args in ((), (r.choice(('Point', 'LineString', 'Polygon', 'MultiPolygon')),), (None, 3)):
                try:
                    _native.decode_ragged(strings, *args)
                except geotini.GeotiniError as e:
                    self.assertIn(e.code, geotini._error.CODES)
                    self.assertTrue(0 <= e.index < len(strings), (strings, args, e.index))
                except ValueError as e:
                    self.assertTrue(0 <= getattr(e, 'index', -1) < len(strings), (strings, args, e))
                except BaseException as e:  # noqa: BLE001 - this is what the test looks for
                    self.fail('%r %r raised %r' % (strings, args, e))

    def test_long(self):
        r = random.Random(0xf25)
        for n in (5000, 100000):
            self.check(''.join(r.choice(ALPHABET) for _ in range(n)))
            self.check('_' * n)
            self.check('A' * n)


if __name__ == '__main__':
    unittest.main()
