"""geotini._native.encode_ragged and decode_ragged, the batch functions for the
array adapters, against encode and decode one geometry at a time.

encode_ragged must write what the compiled encode() writes for each
geometry, and those strings must decode, with the pure decoder, to what the
pure encoder's strings decode to. With favor='size', the canonical encoder,
they must be the pure encoder's strings."""

import array
import math
import random
import unittest

import geotini
from geotini import _pure

from .test_native import rand_path, same

try:
    from geotini import _native
except ImportError:  # pragma: no cover
    _native = None

try:
    import numpy
except ImportError:  # pragma: no cover
    numpy = None

LEVELS = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}


def to_ragged(geoms, kind, dims):
    """Shapely's to_ragged_array layout, built by hand: flat coords and offsets, innermost first."""
    coords = []
    offsets = [[0] for _ in range(LEVELS[kind])]

    def pos(p):
        coords.extend(float(v) for v in p)

    def path(pts, level=0):
        for p in pts:
            pos(p)
        offsets[level].append(len(coords) // dims)

    for g in geoms:
        c = g['coordinates']
        if kind == 'Point':
            pos(c if c else [float('nan')] * dims)
        elif kind in ('LineString', 'MultiPoint'):
            path(c)
        elif kind in ('Polygon', 'MultiLineString'):
            for part in c:
                path(part)
            offsets[1].append(len(offsets[0]) - 1)
        else:
            for poly in c:
                for ring in poly:
                    path(ring)
                offsets[1].append(len(offsets[0]) - 1)
            offsets[2].append(len(offsets[1]) - 1)
    return coords, offsets


def geometries(r, kind, dims, n):
    out = []
    for _ in range(n):
        k = r.choice((0, 1, 2, 5, 17, 40))
        if kind == 'Point':
            c = [] if r.random() < 0.1 else rand_path(r, 1, dims, 180)[0]
        elif kind in ('LineString', 'MultiPoint'):
            c = rand_path(r, k, dims, 180)
        elif kind == 'Polygon':
            c = [rand_path(r, max(k, 3), dims, 180, True) for _ in range(r.choice((0, 1, 2)))]
        elif kind == 'MultiLineString':
            c = [rand_path(r, k, dims, 180) for _ in range(r.randrange(3))]
        else:
            c = [[rand_path(r, max(k, 3), dims, 180, True) for _ in range(r.choice((1, 2)))]
                 for _ in range(r.randrange(3))]
        out.append({'type': kind, 'coordinates': c})
    return out


def same_floats(a, b):
    return len(a) == len(b) and all((x == y and math.copysign(1, x) == math.copysign(1, y))
                                    or (math.isnan(x) and math.isnan(y)) for x, y in zip(a, b))


@unittest.skipIf(_native is None, 'geotini._native is not built')
class Batch(unittest.TestCase):
    def test_round_trip(self):
        r = random.Random(3)
        for kind in LEVELS:
            for dims in (2, 3, 4):
                geoms = geometries(r, kind, dims, 60)
                coords, offsets = to_ragged(geoms, kind, dims)
                for kw in ({}, {'precision': 6, 'favor': 'speed'}, {'precision': 9, 'checksum': True},
                           {'precision': 7, 'checksum': 'short'},
                           {'precision': 5, 'z_precision': 1, 'm_precision': 0, 'favor': 'size'}):
                    want = [_native.encode(g, **kw) for g in geoms]
                    got = _native.encode_ragged(kind, array.array('d', coords),
                                                [array.array('q', o) for o in offsets], dim=dims, **kw)
                    self.assertEqual(got, want, '%s %d %s' % (kind, dims, kw))
                    pure = [_pure.encode(g, **kw) for g in geoms]
                    if kw.get('favor') == 'size':
                        self.assertEqual(got, pure, '%s %d %s' % (kind, dims, kw))
                    back = [_pure.decode(s) for s in want]
                    self.assertEqual(same(back, [_pure.decode(s) for s in pure]), '', '%s %d %s' % (kind, dims, kw))
                    back_coords, back_offsets = to_ragged(back, kind, dims)
                    # The type and dim from the headers, then given.
                    for args in ((), (kind, dims)):
                        t, d, c, o = _native.decode_ragged(got, *args)
                        self.assertEqual((t, d), (kind, dims), args)
                        self.assertEqual((c.format, c.ndim), ('d', 1))
                        self.assertTrue(same_floats(c.tolist(), back_coords), (kind, dims, args))
                        self.assertEqual([(x.format, x.tolist()) for x in o], [('q', x) for x in back_offsets])
                        self.assertEqual(_native.encode_ragged(t, c, o, dim=d, **kw), got)

    def test_inferred_type(self):
        p = _native.encode({'type': 'Point', 'coordinates': [1, 2]})
        mp = _native.encode({'type': 'MultiPoint', 'coordinates': [[1, 2], [3, 4]]})
        ln = _native.encode({'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]})
        self.assertEqual(_native.decode_ragged([p, p])[:2], ('Point', 2))
        t, d, c, o = _native.decode_ragged([p, mp])
        self.assertEqual((t, d), ('MultiPoint', 2))
        self.assertEqual(c.tolist(), [1.0, 2.0, 1.0, 2.0, 3.0, 4.0])
        self.assertEqual(o[0].tolist(), [0, 1, 3])
        t, d, c, o = _native.decode_ragged([])
        self.assertEqual((t, d, c.tolist(), o), ('Point', 2, [], ()))
        # Empty geometries have a 2D header, and fit a Z array.
        for kind, empty, full in (
                ('Point', [], [1, 2, 3]), ('LineString', [], [[1, 2, 3], [4, 5, 6]]),
                ('Polygon', [], [[[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1]]]),
                ('MultiPolygon', [[]], [[[[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 0, 1]]]]),
                ('MultiLineString', [[], []], [[[1, 2, 3], [4, 5, 6]]])):
            strings = [_native.encode({'type': kind, 'coordinates': c}) for c in (empty, full, empty)]
            t, d, c, o = _native.decode_ragged(strings)
            self.assertEqual((t, d), (kind, 3))
            back = [_pure.decode(s) for s in strings]
            want_c, want_o = to_ragged(back, kind, 3)
            self.assertTrue(same_floats(c.tolist(), want_c), kind)
            self.assertEqual([x.tolist() for x in o], want_o, kind)
            self.assertEqual(_native.encode_ragged(t, c, o, dim=d), strings, kind)
        with self.assertRaises(geotini.GeotiniError) as cm:
            _native.decode_ragged([p, ln])
        self.assertEqual((cm.exception.code, cm.exception.index), ('WRONG_TYPE', 1))
        gc = _native.encode({'type': 'GeometryCollection', 'geometries': []})
        with self.assertRaises(ValueError) as cm:
            _native.decode_ragged([p, gc])
        self.assertEqual(cm.exception.index, 1)
        z = _native.encode({'type': 'Point', 'coordinates': [1, 2, 3]})
        with self.assertRaises(ValueError) as cm:
            _native.decode_ragged([p, z])
        self.assertNotIsInstance(cm.exception, geotini.GeotiniError)
        # The array takes the largest dimension, Z, so the 2D point is the one that doesn't fit.
        self.assertEqual(cm.exception.index, 0)
        with self.assertRaises(ValueError):
            _native.decode_ragged([p], 'Point', 3)

    def test_decoder_options(self):
        # Those of decode(), for each string on its own.
        strings = [_native.encode({'type': 'LineString', 'coordinates': [[1, 2], [3, 4], [5, 6]]}, checksum=c)
                   for c in (True, 'short', False)]
        for kw, code, index in (({}, None, None), ({'checksum': True}, 'CHECKSUM', 2),
                                ({'checksum': 'short'}, 'CHECKSUM', 2), ({'max_positions': 5}, None, None),
                                ({'max_positions': 4}, 'LIMIT_EXCEEDED', 0),
                                ({'max_length': len(strings[0]) - 1}, 'LIMIT_EXCEEDED', 0),
                                ({'max_length': float('inf'), 'max_positions': float('inf')}, None, None)):
            for args in ((), ('LineString', 2)):
                if code is None:
                    self.assertEqual(_native.decode_ragged(strings, *args, **kw)[:2], ('LineString', 2))
                    continue
                with self.assertRaises(geotini.GeotiniError) as cm:
                    _native.decode_ragged(strings, *args, **kw)
                self.assertEqual((cm.exception.code, cm.exception.index), (code, index), (kw, args))
        for kw in ({'checksum': 1}, {'max_length': -1}, {'max_positions': 5.0}):
            with self.assertRaises(ValueError) as cm:
                _native.decode_ragged(strings, **kw)
            self.assertIs(type(cm.exception), ValueError)
        with self.assertRaises(TypeError):
            _native.decode_ragged(strings, None, None, True)

    def test_errors(self):
        good = _native.encode({'type': 'Point', 'coordinates': [1, 2]})
        with self.assertRaises(geotini.GeotiniError) as cm:
            _native.decode_ragged([good, good, 'DZqSC6hP'])
        self.assertEqual((cm.exception.code, cm.exception.index), ('TRUNCATED', 2))
        with self.assertRaises(geotini.GeotiniError) as cm:
            _native.decode_ragged([good, 'DZqSC6hP'], 'Point', 2)
        self.assertEqual((cm.exception.code, cm.exception.index), ('TRUNCATED', 1))
        with self.assertRaises(TypeError):
            _native.decode_ragged([good, b'x'])
        with self.assertRaises(TypeError):
            _native.decode_ragged(5)
        coords = array.array('d', [0, 0, 1, 1, float('nan'), 0])
        with self.assertRaises(ValueError) as cm:
            _native.encode_ragged('LineString', coords, [array.array('q', [0, 2, 3])])
        self.assertEqual(cm.exception.index, 1)
        for bad in ([array.array('q', [0, 2, 9])], [array.array('q', [1, 0])], [], [array.array('q', [])]):
            with self.assertRaises(ValueError):
                _native.encode_ragged('LineString', coords, bad)
        with self.assertRaises(ValueError):
            _native.encode_ragged('GeometryCollection', coords, [])
        with self.assertRaises(ValueError):
            _native.encode_ragged('Polygon', coords, [array.array('q', [0, 3])])
        with self.assertRaises(ValueError):
            _native.encode_ragged('Point', array.array('d', [1, 2, 3]))
        with self.assertRaises(ValueError):
            _native.encode_ragged('Point', coords, precision=16)
        with self.assertRaises(TypeError):
            _native.encode_ragged('Point', [1.0, 2.0])
        with self.assertRaises(TypeError):
            _native.encode_ragged('Point', array.array('q', [1, 2]))
        with self.assertRaises(TypeError):
            _native.encode_ragged('LineString', coords, [array.array('d', [0, 3])])
        self.assertEqual(_native.encode_ragged('Point', array.array('d')), [])
        # A flat buffer with dim, and the empty point as NaN.
        self.assertEqual(_native.encode_ragged('Point', array.array('d', [1, 2, 3, float('nan'), 0, 0]), dim=3),
                         [_native.encode({'type': 'Point', 'coordinates': [1, 2, 3]}),
                          _native.encode({'type': 'Point', 'coordinates': []})])

    @unittest.skipIf(numpy is None, 'numpy is not installed')
    def test_numpy(self):
        r = random.Random(5)
        geoms = geometries(r, 'Polygon', 2, 50)
        coords, offsets = to_ragged(geoms, 'Polygon', 2)
        want = [_native.encode(g) for g in geoms]
        c2 = numpy.array(coords).reshape(-1, 2)
        for c in (c2, numpy.asfortranarray(c2), numpy.array(coords)):
            for dtype in ('int64', 'int32', 'uint32'):
                o = [numpy.array(x, dtype=dtype) for x in offsets]
                self.assertEqual(_native.encode_ragged('Polygon', c, o), want)
        # Every other row of a bigger array: not contiguous.
        wide = numpy.zeros((len(c2) * 2, 2))
        wide[::2] = c2
        self.assertEqual(_native.encode_ragged('Polygon', wide[::2], tuple(offsets and
                                                                          [numpy.array(x) for x in offsets])), want)
        with self.assertRaises(ValueError):
            _native.encode_ragged('Polygon', c2, [numpy.array(x) for x in offsets], dim=3)
        t, d, c, o = _native.decode_ragged(numpy.array(want, dtype=object), 'Polygon')
        arr = numpy.asarray(c).reshape(-1, d)
        self.assertEqual((arr.dtype, arr.shape), (numpy.float64, c2.shape))
        self.assertTrue(arr.flags.writeable)
        self.assertEqual([numpy.asarray(x).dtype for x in o], [numpy.int64, numpy.int64])
        self.assertEqual([numpy.asarray(x).tolist() for x in o], offsets)
        self.assertEqual(_native.encode_ragged(t, arr, [numpy.asarray(x) for x in o]), want)


HAS_VALUES = _native is not None and hasattr(_native, 'encode_ragged_value')


def ragged_outcome(fn, *args, **kw):
    """What a batch function gives: the arrays as lists, or the error with its code, index and message."""
    try:
        t, d, c, o = fn(*args, **kw)
        return 'ok', (t, d, c.tolist(), [x.tolist() for x in o])
    except geotini.GeotiniError as e:
        return 'GeotiniError', (e.code, e.index, str(e))
    except (TypeError, ValueError) as e:
        return type(e).__name__, getattr(e, 'index', None)


@unittest.skipIf(not HAS_VALUES, 'geotini._native has no batch functions for values')
class BatchValues(unittest.TestCase):
    """encode_ragged_value and decode_ragged_value: the batch functions for
    binary values give the value of each string encode_ragged writes, and
    decode_ragged_value gives what decode_ragged gives for their strings."""

    def test_round_trip(self):
        r = random.Random(4)
        for kind in LEVELS:
            for dims in (2, 3, 4):
                geoms = geometries(r, kind, dims, 40)
                coords, offsets = to_ragged(geoms, kind, dims)
                for kw in ({}, {'precision': 6, 'favor': 'speed'}, {'precision': 9, 'checksum': True},
                           {'precision': 7, 'checksum': 'short'}, {'precision': 5, 'favor': 'size'}):
                    args = (kind, array.array('d', coords), [array.array('q', o) for o in offsets])
                    strings = _native.encode_ragged(*args, dim=dims, **kw)
                    values = _native.encode_ragged_value(*args, dim=dims, **kw)
                    self.assertEqual(values, [_native.to_value(s) for s in strings], '%s %d %s' % (kind, dims, kw))
                    self.assertEqual(values, [_native.encode_value(g, **kw) for g in geoms])
                    if kw.get('favor') == 'size':
                        self.assertEqual(values, [_pure.encode_value(g, **kw) for g in geoms])
                    for a in ((), (kind, dims)):
                        want = ragged_outcome(_native.decode_ragged, strings, *a)
                        self.assertEqual(want[0], 'ok')
                        got = ragged_outcome(_native.decode_ragged_value, values, *a)
                        self.assertEqual(same(got[1][:2], want[1][:2]), '')
                        self.assertTrue(same_floats(got[1][2], want[1][2]))
                        self.assertEqual(got[1][3], want[1][3])
                        # Any value input works: bytearray and memoryview too.
                        mixed = [bytearray(v) if i % 3 == 1 else memoryview(v) if i % 3 == 2 else v
                                 for i, v in enumerate(values)]
                        self.assertEqual(ragged_outcome(_native.decode_ragged_value, mixed, *a)[1][3], want[1][3])

    def test_errors_and_options(self):
        # Damaged values in a column: the same code and index as their strings
        # would get, and the message says "value".
        r = random.Random(6)
        seeds = [_native.encode({'type': 'LineString', 'coordinates': [[1, 2], [3, 4], [5, 6]]}, checksum=c)
                 for c in (True, 'short', False)]
        values = [_native.to_value(s) for s in seeds]
        for kw in ({}, {'checksum': True}, {'max_positions': 4}, {'max_positions': 5},
                   {'max_length': len(values[0]) - 1}, {'max_length': len(values[0])}):
            # Each value on its own, as decode_line_value reads it.
            want = ('ok', None)
            for k, v in enumerate(values):
                try:
                    _native.decode_line_value(v, **kw)
                except geotini.GeotiniError as e:
                    want = ('GeotiniError', (e.code, k, 'Invalid geotini value: ' + e.code))
                    break
            for a in ((), ('LineString', 2)):
                got = ragged_outcome(_native.decode_ragged_value, values, *a, **kw)
                self.assertEqual(got[0], want[0], kw)
                if got[0] != 'ok':
                    self.assertEqual(got[1], want[1], kw)
        for _ in range(300):
            column = [r.choice(values) for _ in range(r.randrange(1, 5))]
            i = r.randrange(len(column))
            v = column[i]
            pos = r.randrange(len(v))
            column[i] = v[:pos] + bytes([r.randrange(256)]) + v[pos + 1:]
            got = ragged_outcome(_native.decode_ragged_value, column)
            # One at a time, the first refused value is the one the column
            # reports, unless a type that doesn't fit comes first.
            first = None
            for k, x in enumerate(column):
                try:
                    _native.decode_value(x)
                except geotini.GeotiniError as e:
                    first = (k, e.code)
                    break
            if got[0] == 'GeotiniError' and got[1][0] != 'WRONG_TYPE' and first is not None:
                self.assertEqual((got[1][1], got[1][0]), first, column)
        for bad in ([values[0], 'IQ'], [values[0], None], [values[0], array.array('B', values[0])], 5, [5]):
            with self.assertRaises(TypeError):
                _native.decode_ragged_value(bad)
        for kw in ({'checksum': 1}, {'max_length': -1}, {'max_positions': 5.0}):
            with self.assertRaises(ValueError) as cm:
                _native.decode_ragged_value(values, **kw)
            self.assertIs(type(cm.exception), ValueError)
        coords = array.array('d', [0, 0, 1, 1, float('nan'), 0])
        with self.assertRaises(ValueError) as cm:
            _native.encode_ragged_value('LineString', coords, [array.array('q', [0, 2, 3])])
        self.assertEqual(cm.exception.index, 1)
        with self.assertRaises(ValueError):
            _native.encode_ragged_value('Point', coords, precision=16)
        with self.assertRaises(TypeError):
            _native.encode_ragged_value('Point', [1.0, 2.0])
        self.assertEqual(_native.encode_ragged_value('Point', array.array('d')), [])
        self.assertEqual(ragged_outcome(_native.decode_ragged_value, []), ('ok', ('Point', 2, [], [])))


if __name__ == '__main__':
    unittest.main()
