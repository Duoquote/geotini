"""geotini.shapely against Shapely 2: the vectors both ways, the array
functions against the scalar ones, with and without the compiled module."""

import unittest

import geotini

from .adapters import (by_settings, dims, geometry_vectors, has_open_ring, optional, same, settings,
                       without_compiled, native)

shapely = optional('shapely')
if shapely is not None and not hasattr(shapely, 'from_ragged_array'):
    shapely = None  # Shapely 1.x: not supported
gs = optional('geotini.shapely') if shapely is not None else None


def wkb(g):
    if g is None:
        return None
    if gs.HAS_M:
        return shapely.to_wkb(g, output_dimension=4, flavor='iso')
    return shapely.to_wkb(g, output_dimension=3)


def representable(s):
    """True when Shapely holds the geometry of s as it is: no open ring to
    close, no ring or line GEOS refuses, and M only where it holds M."""
    g = geotini.decode(s)
    if has_open_ring(g):
        return False
    if dims(g) == 4 and not gs.HAS_M:
        return False
    try:
        gs.to_shapely(s)
    except Exception:
        return False
    return True


@unittest.skipIf(gs is None, 'Shapely 2 is not installed')
class Vectors(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.strings = [s for s in geometry_vectors() if representable(s)]

    def test_both_ways(self):
        # Through Shapely and back, the canonical encoder writes the
        # vector's canonical string: the geometry came back the same.
        # Fewer without M (Shapely before 2.1, GEOS before 3.12).
        self.assertGreater(len(self.strings), 2500)
        for s in self.strings:
            g = gs.to_shapely(s)
            self.assertEqual(gs.from_shapely(g, favor='size', **settings(s)), geotini.canonical(s), s)

    def test_decode_array_is_to_shapely(self):
        for use_native in (True, False):
            if use_native and not native():
                continue
            if use_native:
                got = gs.decode_array(self.strings)
            else:
                with without_compiled():
                    got = gs.decode_array(self.strings)
            for s, g in zip(self.strings, got):
                self.assertEqual(wkb(g), wkb(gs.to_shapely(s)), s)

    def test_encode_array_is_from_shapely(self):
        for key, strings in sorted(by_settings(self.strings).items(), key=repr):
            opts = dict(key)
            geoms = gs.decode_array(strings)
            want = [gs.from_shapely(g, **opts) for g in geoms]
            self.assertEqual(list(gs.encode_array(geoms, **opts)), want, opts)
            self.assertEqual(list(gs.encode_array(geoms, favor='size', **opts)), [geotini.canonical(s) for s in strings])
            with without_compiled():
                self.assertEqual(list(gs.encode_array(geoms, **opts)), want)

    def test_open_rings_close(self):
        # Shapely keeps rings closed, so an open ring gains its first
        # position at the end, the same way one at a time and in an array.
        opened = [s for s in geometry_vectors() if has_open_ring(geotini.decode(s))]
        n = 0
        for s in opened:
            try:
                g = gs.to_shapely(s)
            except Exception:
                continue
            n += 1
            self.assertTrue(g.is_empty or all(r.is_empty or r.coords[0] == r.coords[-1]
                                              for r in _rings(g)), s)
            self.assertEqual(wkb(gs.decode_array([s])[0]), wkb(g))
        self.assertGreater(n, 50)


def _rings(g):
    out = []
    for p in getattr(g, 'geoms', [g]):
        if p.geom_type == 'Polygon' and not p.is_empty:
            out.append(p.exterior)
            out.extend(p.interiors)
    return out


@unittest.skipIf(gs is None, 'Shapely 2 is not installed')
class Arrays(unittest.TestCase):
    def test_missing_shape_and_mixed_types(self):
        import numpy as np
        geoms = [shapely.Point(1, 2), None, shapely.box(0, 0, 1, 1),
                 shapely.MultiPolygon([shapely.box(0, 0, 1, 1), shapely.box(2, 2, 3, 3)]),
                 shapely.GeometryCollection([shapely.Point(1, 2), shapely.LineString([(0, 0), (1, 1)])]),
                 shapely.Point(1, 2, 3), shapely.Point(), shapely.Polygon(), shapely.LineString([(0, 0, 1), (1, 1, 2)])]
        enc = gs.encode_array(geoms)
        self.assertEqual(enc.dtype, object)
        self.assertIsNone(enc[1])
        self.assertEqual([e if e is None else e for e in enc], [None if g is None else gs.from_shapely(g) for g in geoms])
        dec = gs.decode_array(enc)
        self.assertIsNone(dec[1])
        self.assertEqual([wkb(g) for g in dec], [wkb(g) for g in geoms])
        self.assertEqual(dec[2].geom_type, 'Polygon')
        self.assertEqual(dec[3].geom_type, 'MultiPolygon')
        # Shapes are kept, and NaN counts as missing.
        grid = gs.decode_array(np.array([[enc[0], float('nan')], [enc[2], enc[5]]], dtype=object))
        self.assertEqual(grid.shape, (2, 2))
        self.assertIsNone(grid[0, 1])
        self.assertEqual(gs.encode_array(grid).shape, (2, 2))
        self.assertEqual(len(gs.decode_array([])), 0)
        self.assertEqual(len(gs.encode_array([])), 0)

    def test_linear_ring_is_a_line(self):
        ring = shapely.LinearRing([(0, 0), (1, 0), (1, 1), (0, 0)])
        s = gs.from_shapely(ring)
        self.assertEqual(geotini.decode(s)['type'], 'LineString')
        self.assertEqual(list(gs.encode_array([ring])), [s])

    def test_errors_have_an_index(self):
        good = gs.from_shapely(shapely.box(0, 0, 1, 1))
        strings = [good, good, good[:-3] + '!!!', good]
        with self.assertRaises(geotini.GeotiniError) as cm:
            gs.decode_array(strings)
        self.assertEqual(cm.exception.code, 'BAD_CHARACTER')
        self.assertEqual(cm.exception.index, 2)
        with self.assertRaises(geotini.GeotiniError) as cm:
            gs.decode_array([good, good + 'A'], max_positions=1)
        self.assertEqual(cm.exception.code, 'LIMIT_EXCEEDED')
        self.assertEqual(cm.exception.index, 0)
        with self.assertRaises(geotini.GeotiniError) as cm:
            gs.decode_array([good], checksum=True)
        self.assertEqual(cm.exception.code, 'CHECKSUM')
        with self.assertRaises(ValueError) as cm:
            gs.encode_array([shapely.Point(1, 2), shapely.Point(1e300, 2)])
        self.assertEqual(cm.exception.index, 1)
        with self.assertRaises(TypeError):
            gs.encode_array([{'type': 'Point', 'coordinates': [1, 2]}])
        with self.assertRaises(ValueError):
            gs.encode_array([shapely.Point(1, 2)], precision=16)
        with self.assertRaises(ValueError):
            gs.decode_array([good], max_positions=-1)
        with self.assertRaises(ValueError):
            gs.to_shapely(good, m='lose')

    def test_decoder_options_pass_through(self):
        s = gs.from_shapely(shapely.box(0, 0, 1, 1), checksum=True)
        self.assertEqual(gs.to_shapely(s, checksum=True).bounds, (0.0, 0.0, 1.0, 1.0))
        self.assertEqual(gs.decode_array([s], checksum=True)[0].bounds, (0.0, 0.0, 1.0, 1.0))
        with self.assertRaises(geotini.GeotiniError) as cm:
            gs.to_shapely(s, max_length=len(s) - 1)
        self.assertEqual(cm.exception.code, 'LIMIT_EXCEEDED')


@unittest.skipIf(gs is None, 'Shapely 2 is not installed')
class M(unittest.TestCase):
    def test_z_is_kept(self):
        g = shapely.LineString([(1, 2, 3), (4, 5, 6)])
        s = gs.from_shapely(g, z_precision=1)
        self.assertEqual(geotini.decode(s)['coordinates'], [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]])
        self.assertTrue(gs.to_shapely(s).has_z)
        self.assertEqual(list(gs.encode_array([g], z_precision=1)), [s])

    def test_m(self):
        s = geotini.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        if gs.HAS_M:
            g = gs.to_shapely(s)
            self.assertTrue(g.has_m)
            self.assertEqual(g.wkt, 'LINESTRING ZM (1 2 3 4, 5 6 7 8)')
            self.assertEqual(gs.from_shapely(g), s)
            self.assertEqual(list(gs.encode_array([g])), [s])
            self.assertEqual(gs.decode_array([s])[0].wkt, g.wkt)
            xym = shapely.from_wkt('LINESTRING M (1 2 4, 5 6 8)')
            self.assertRaises(ValueError, gs.from_shapely, xym)
            self.assertRaises(ValueError, gs.encode_array, [xym])
            self.assertEqual(geotini.decode(gs.from_shapely(xym, m='drop'))['coordinates'], [[1.0, 2.0], [5.0, 6.0]])
            self.assertEqual(list(gs.encode_array([xym], m='drop')), [gs.from_shapely(xym, m='drop')])
            self.assertEqual(geotini.decode(gs.from_shapely(g, m='drop'))['coordinates'],
                             [[1.0, 2.0, 3.0], [5.0, 6.0, 7.0]])
        else:
            self.assertRaises(ValueError, gs.to_shapely, s)
            self.assertRaises(ValueError, gs.decode_array, [s])
        self.assertEqual(gs.to_shapely(s, m='drop').wkt, 'LINESTRING Z (1 2 3, 5 6 7)')
        self.assertEqual(gs.decode_array([s], m='drop')[0].wkt, 'LINESTRING Z (1 2 3, 5 6 7)')


@unittest.skipIf(shapely is None, 'Shapely 2 is not installed')
class GeoInterface(unittest.TestCase):
    def test_encode_takes_shapely(self):
        # geotini.encode reads __geo_interface__, so a 2D or 3D Shapely
        # geometry needs no adapter.
        g = shapely.Polygon([(0, 0), (1, 0), (1, 1), (0, 0)], [[(0.2, 0.2), (0.4, 0.2), (0.4, 0.4), (0.2, 0.2)]])
        self.assertEqual(geotini.encode(g), geotini.encode(g.__geo_interface__))
        if gs is not None:
            self.assertEqual(geotini.encode(g), gs.from_shapely(g))
        self.assertEqual(same(geotini.decode(geotini.encode(g)), g.__geo_interface__), '')


if __name__ == '__main__':
    unittest.main()
