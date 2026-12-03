"""geotini._wkb, the WKB reader and writer the adapters share. Pure
Python, so it runs on every version the package does."""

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


if __name__ == '__main__':
    unittest.main()
