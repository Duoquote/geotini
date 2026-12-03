"""geotini._wkb, the WKB reader and writer the adapters share. Pure
Python, so it runs on every version the package does. NativeWkb checks the
compiled module's encode_wkb and decode_wkb, which the adapters use when
they're there, against it."""

import struct
import unittest

import geotini
from geotini import _wkb

from .adapters import geometry_vectors, same
from .helpers import raised


class Wkb(unittest.TestCase):
    def test_vectors_both_ways(self):
        n = 0
        for s in geometry_vectors():
            g = geotini.decode(s)
            back, z, m = _wkb.loads(_wkb.dumps(g))
            self.assertEqual(same(back, g), '', s)
            d = _wkb._dim_of(g)
            self.assertEqual((z, m), (d >= 3, d == 4), s)
            n += 1
        self.assertGreater(n, 3000)

    def test_known_bytes(self):
        # ISO WKB as GEOS and GDAL write it: little-endian, 1000 for Z,
        # 3000 for ZM, NaN for the empty Point.
        self.assertEqual(_wkb.dumps({'type': 'Point', 'coordinates': [1, 2]}),
                         bytes(bytearray.fromhex('0101000000000000000000f03f0000000000000040')))
        self.assertEqual(_wkb.dumps({'type': 'Point', 'coordinates': []}),
                         bytes(bytearray.fromhex('0101000000000000000000f87f000000000000f87f')))
        self.assertEqual(_wkb.dumps({'type': 'Point', 'coordinates': [1, 2, 3, 4]})[:5],
                         bytes(bytearray.fromhex('01b90b0000')))
        self.assertEqual(_wkb.dumps({'type': 'LineString', 'coordinates': [[1, 2, 3], [4, 5, 6]]})[:5],
                         bytes(bytearray.fromhex('01ea030000')))

    def test_ewkb_big_endian_and_srid(self):
        # EWKB: Z and M flags in the high bits, an SRID after the type.
        b = struct.pack('>BIIddd', 0, 0x80000001 | 0x20000000, 4326, 1.0, 2.0, 3.0)
        self.assertEqual(_wkb.loads(b), ({'type': 'Point', 'coordinates': [1.0, 2.0, 3.0]}, True, False))
        b = struct.pack('<BIdddd', 1, 0xC0000001, 1.0, 2.0, 3.0, 4.0)
        self.assertEqual(_wkb.loads(b)[1:], (True, True))
        xym = struct.pack('<BII', 1, 2002, 2) + struct.pack('<6d', 1, 2, 9, 3, 4, 10)
        g, z, m = _wkb.loads(xym)
        self.assertEqual((g['coordinates'], z, m), ([[1.0, 2.0, 9.0], [3.0, 4.0, 10.0]], False, True))
        # XYM has no geotini form: refused, or M dropped on request.
        self.assertRaises(ValueError, _wkb.geojson, xym)
        self.assertEqual(_wkb.geojson(xym, m='drop')['coordinates'], [[1.0, 2.0], [3.0, 4.0]])
        xyzm = _wkb.dumps({'type': 'Point', 'coordinates': [1, 2, 3, 4]})
        self.assertEqual(_wkb.geojson(xyzm)['coordinates'], [1.0, 2.0, 3.0, 4.0])
        self.assertEqual(_wkb.geojson(xyzm, m='drop')['coordinates'], [1.0, 2.0, 3.0])

    def test_refusals(self):
        line = _wkb.dumps({'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]})
        for bad in (line[:-1], line + b'\x00', b'\x02' + line[1:], b'',
                    struct.pack('<BI', 1, 8) + line[5:],      # CircularString
                    struct.pack('<BI', 1, 17),                # Triangle
                    struct.pack('<BII', 1, 2, 0x7fffffff)):   # a count the bytes can't hold
            self.assertRaises(ValueError, _wkb.loads, bad)
        self.assertRaises(TypeError, _wkb.loads, 'text')
        # A MultiPolygon must hold Polygons.
        bad = struct.pack('<BII', 1, 6, 1) + line
        self.assertRaises(ValueError, _wkb.loads, bad)
        # Mixed dimensions in one collection.
        gc = struct.pack('<BII', 1, 7, 2) + _wkb.dumps({'type': 'Point', 'coordinates': [1, 2]}) + \
            _wkb.dumps({'type': 'Point', 'coordinates': [1, 2, 3]})
        self.assertRaises(ValueError, _wkb.loads, gc)
        # Too deep.
        deep = struct.pack('<BII', 1, 7, 1) * 40 + struct.pack('<BII', 1, 7, 0)
        self.assertRaises(ValueError, _wkb.loads, deep)
        e = raised(ValueError, _wkb.dumps, {'type': 'LineString', 'coordinates': [[1, 2], [3, 4, 5]]})
        self.assertTrue('values' in str(e))

    def test_bytes_like(self):
        b = _wkb.dumps({'type': 'Point', 'coordinates': [1, 2]})
        for x in (b, bytearray(b), memoryview(b)):
            self.assertEqual(_wkb.loads(x)[0], {'type': 'Point', 'coordinates': [1.0, 2.0]})


def outcome(fn, *args, **kw):
    """What fn gives, or the class of what it raises."""
    try:
        return fn(*args, **kw)
    except Exception as e:
        return type(e)


class NativeWkb(unittest.TestCase):
    """The compiled encode_wkb and decode_wkb, and their _many forms, give
    what the pure path gives: _wkb.dumps(decode(s)) and
    encode(_wkb.geojson(w, m))."""

    def setUp(self):
        self.encode_wkb = _wkb.native('encode_wkb')
        if self.encode_wkb is None:
            self.skipTest('no compiled module with encode_wkb')
        self.decode_wkb = _wkb.native('decode_wkb')
        self.encode_many = _wkb.native('encode_wkb_many')
        self.decode_many = _wkb.native('decode_wkb_many')

    def test_vectors_both_ways(self):
        strings = list(geometry_vectors())
        n = 0
        for s in strings:
            g = geotini.decode(s)
            w = _wkb.dumps(g)
            self.assertEqual(self.decode_wkb(s), w, s)
            for favor in (None, 'size'):
                self.assertEqual(outcome(self.encode_wkb, w, 6, favor=favor),
                                 outcome(geotini.encode, g, 6, favor=favor), s)
            n += 1
        self.assertGreater(n, 3000)
        wkbs = self.decode_many(strings + [None])
        self.assertEqual(wkbs[-1], None)
        self.assertEqual(wkbs[:-1], [_wkb.dumps(geotini.decode(s)) for s in strings])
        back = self.encode_many(wkbs, precision=0, favor='size')
        self.assertEqual(back[-1], None)
        self.assertEqual(back[:-1], [geotini.encode(_wkb.geojson(w), precision=0, favor='size') for w in wkbs[:-1]])

    def test_m(self):
        xym = struct.pack('<BII', 1, 2002, 2) + struct.pack('<6d', 1, 2, 9, 3, 4, 10)
        e = raised(ValueError, self.encode_wkb, xym)
        self.assertTrue("m='drop'" in str(e), str(e))
        self.assertEqual(self.encode_wkb(xym, m='drop'), geotini.encode(_wkb.geojson(xym, m='drop')))
        xyzm = _wkb.dumps({'type': 'Point', 'coordinates': [1, 2, 3, 4]})
        for m in ('keep', 'drop'):
            self.assertEqual(self.encode_wkb(xyzm, m=m), geotini.encode(_wkb.geojson(xyzm, m)))
        self.assertRaises(ValueError, self.encode_wkb, xyzm, m='nope')

    def test_errors(self):
        line = _wkb.dumps({'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]})
        for bad, code in ((line[:-1], 'INVALID_WKB'), (line + b'\x00', 'INVALID_WKB'),
                          (struct.pack('<BI', 1, 8) + line[5:], 'UNSUPPORTED_GEOMETRY')):
            e = raised(ValueError, self.encode_wkb, bad)
            self.assertEqual(e.code, code)
            self.assertRaises(ValueError, _wkb.loads, bad)
        self.assertRaises(TypeError, self.encode_wkb, 'text')
        for x in (bytearray(line), memoryview(line)):
            self.assertEqual(self.encode_wkb(x), self.encode_wkb(line))
        # The first bad one, with its index.
        e = raised(ValueError, self.encode_many, [line, None, line[:-1], b''])
        self.assertEqual(e.index, 2)
        e = raised(geotini.GeotiniError, self.decode_many, ['DZqSC6hPP', None, 'DZqSC6hP*'])
        self.assertEqual((e.code, e.index), ('BAD_CHARACTER', 2))
        e = raised(geotini.GeotiniError, self.decode_wkb, 'DZqSC6hPP', checksum=True)
        self.assertEqual(e.code, 'CHECKSUM')
        self.assertRaises(ValueError, self.decode_wkb, 'DZqSC6hPP', max_length=-1)

    def test_differences_from_the_pure_reader(self):
        # Both readers are strict, but the compiled one is the database
        # extensions' and judges dimensions by positions: an empty part
        # of another dimension is fine there, where the pure reader refuses
        # the collection.
        gc = struct.pack('<BII', 1, 7, 2) + struct.pack('<BIddd', 1, 1001, *([float('nan')] * 3)) + \
            _wkb.dumps({'type': 'Point', 'coordinates': [1, 2]})
        self.assertRaises(ValueError, _wkb.loads, gc)
        want = geotini.encode({'type': 'GeometryCollection', 'geometries': [
            {'type': 'Point', 'coordinates': []}, {'type': 'Point', 'coordinates': [1, 2]}]})
        self.assertEqual(self.encode_wkb(gc), want)


if __name__ == '__main__':
    unittest.main()
