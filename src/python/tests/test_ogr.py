"""geotini.ogr against GDAL's Python bindings: the vectors both ways, Z
and M, curves and spatial references."""

import unittest

import geotini

from .adapters import geometry_vectors, optional, settings

ogr = optional('osgeo.ogr')
gogr = optional('geotini.ogr') if ogr is not None else None


@unittest.skipIf(gogr is None, "GDAL's Python bindings are not installed")
class Ogr(unittest.TestCase):
    def test_vectors_both_ways(self):
        n = 0
        for s in geometry_vectors():
            g = geotini.decode(s)
            o = gogr.to_ogr(s)
            if g['type'] == 'MultiPoint' and any(not len(p) for p in g['coordinates']):
                # OGR has no empty Point inside a MultiPoint's WKB; skip it.
                continue
            self.assertEqual(gogr.from_ogr(o, favor='size', **settings(s)), geotini.canonical(s), s)
            n += 1
        self.assertGreater(n, 3000)

    def test_z_m(self):
        o = ogr.CreateGeometryFromWkt('LINESTRING ZM (1 2 3 4, 5 6 7 8)')
        s = gogr.from_ogr(o)
        self.assertEqual(geotini.decode(s)['coordinates'], [[1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0]])
        back = gogr.to_ogr(s)
        self.assertEqual(back.ExportToIsoWkt(), 'LINESTRING ZM (1 2 3 4,5 6 7 8)')
        self.assertEqual(gogr.to_ogr(s, m='drop').ExportToIsoWkt(), 'LINESTRING Z (1 2 3,5 6 7)')
        xym = ogr.CreateGeometryFromWkt('LINESTRING M (1 2 4,5 6 8)')
        self.assertRaises(ValueError, gogr.from_ogr, xym)
        self.assertEqual(geotini.decode(gogr.from_ogr(xym, m='drop'))['coordinates'], [[1.0, 2.0], [5.0, 6.0]])
        z = ogr.CreateGeometryFromWkt('POINT Z (1 2 3)')
        self.assertEqual(geotini.decode(gogr.from_ogr(z)), {'type': 'Point', 'coordinates': [1.0, 2.0, 3.0]})

    def test_open_rings_and_empties(self):
        open_ring = {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1]]]}
        s = geotini.encode(open_ring)
        self.assertEqual(gogr.from_ogr(gogr.to_ogr(s)), s)
        for wkt in ('POINT EMPTY', 'POLYGON EMPTY', 'GEOMETRYCOLLECTION EMPTY', 'MULTIPOLYGON EMPTY'):
            o = ogr.CreateGeometryFromWkt(wkt)
            self.assertTrue(gogr.to_ogr(gogr.from_ogr(o)).IsEmpty(), wkt)

    def test_curves_srs_and_errors(self):
        arc = ogr.CreateGeometryFromWkt('CIRCULARSTRING (0 0, 1 1, 2 0)')
        self.assertRaises(ValueError, gogr.from_ogr, arc)
        lines = gogr.from_ogr(arc.GetLinearGeometry())
        self.assertEqual(geotini.decode(lines)['type'], 'LineString')
        osr = optional('osgeo.osr')
        srs = osr.SpatialReference()
        srs.ImportFromEPSG(4326)
        o = gogr.to_ogr(geotini.encode({'type': 'Point', 'coordinates': [1, 2]}), srs=srs)
        self.assertTrue(o.GetSpatialReference().IsSame(srs))
        self.assertRaises(TypeError, gogr.from_ogr, {'type': 'Point', 'coordinates': [1, 2]})
        with self.assertRaises(geotini.GeotiniError) as cm:
            gogr.to_ogr(geotini.encode({'type': 'Point', 'coordinates': [1, 2]}), checksum=True)
        self.assertEqual(cm.exception.code, 'CHECKSUM')


if __name__ == '__main__':
    unittest.main()
