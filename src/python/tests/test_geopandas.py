"""geotini.geopandas against GeoPandas: the accessor, from_geotini, and
read and write through a text column."""

import unittest

import geotini

from .adapters import geometry_vectors, has_open_ring, optional, by_settings

gpd = optional('geopandas')
if gpd is not None and not hasattr(optional('shapely'), 'from_ragged_array'):
    gpd = None
ggp = optional('geotini.geopandas') if gpd is not None else None


@unittest.skipIf(ggp is None, 'GeoPandas with Shapely 2 is not installed')
class GeoPandas(unittest.TestCase):
    def frame(self):
        import shapely
        return gpd.GeoDataFrame({'name': ['a', 'b', 'c', 'd'],
                                 'geometry': [shapely.box(14.42, 50.08, 14.43, 50.09), None,
                                              shapely.Point(13.40495, 52.52001),
                                              shapely.LineString([(0, 0, 1), (1, 1, 2)])]},
                                index=[10, 11, 12, 13], crs=4326)

    def test_accessor(self):
        from geotini.shapely import from_shapely
        gdf = self.frame()
        s = gdf.geotini.encode(precision=6)
        self.assertEqual(list(s.index), [10, 11, 12, 13])
        self.assertEqual(s.name, 'geometry')
        self.assertEqual(s.tolist(), [None if g is None else from_shapely(g, precision=6) for g in gdf.geometry])
        self.assertEqual(gdf.geometry.geotini.encode(precision=6).tolist(), s.tolist())
        self.assertEqual(s[12], geotini.encode({'type': 'Point', 'coordinates': [13.40495, 52.52001]}, precision=6))
        self.assertTrue(gpd.GeoSeries.geotini is ggp.GeotiniAccessor)

    def test_from_geotini(self):
        gdf = self.frame()
        s = gdf.geotini.encode()
        back = ggp.from_geotini(s, crs=4326)
        self.assertTrue(isinstance(back, gpd.GeoSeries))
        self.assertEqual(list(back.index), [10, 11, 12, 13])
        self.assertEqual(back.crs, gdf.crs)
        self.assertTrue(back[11] is None)
        self.assertTrue(back[12].equals(gdf.geometry[12]))
        self.assertTrue(back[13].has_z)
        self.assertIsNone(ggp.from_geotini(s).crs)
        self.assertEqual(len(ggp.from_geotini([s[10], None])), 2)
        with self.assertRaises(geotini.GeotiniError) as cm:
            ggp.from_geotini(s, checksum=True)
        self.assertEqual(cm.exception.code, 'CHECKSUM')

    def test_read_write(self):
        gdf = self.frame()
        df = ggp.write(gdf, 'shape', precision=6)
        self.assertEqual(list(df.columns), ['name', 'shape'])
        self.assertFalse(isinstance(df, gpd.GeoDataFrame))
        back = ggp.read(df, 'shape', crs=4326)
        self.assertTrue(isinstance(back, gpd.GeoDataFrame))
        self.assertEqual(list(back.columns), ['name', 'geometry'])
        self.assertEqual(back.crs, gdf.crs)
        self.assertEqual(ggp.write(back, 'shape', precision=6)['shape'].tolist(), df['shape'].tolist())
        kept = ggp.read(df, 'shape', drop=False, geometry='geom')
        self.assertEqual(list(kept.columns), ['name', 'shape', 'geom'])
        self.assertEqual(kept.geometry.name, 'geom')

    def test_vectors(self):
        strings = [s for s in geometry_vectors() if not has_open_ring(geotini.decode(s))]
        from geotini.shapely import decode_array
        ok = []
        for s in strings:
            try:
                decode_array([s])
            except Exception:
                continue
            ok.append(s)
        for key, group in by_settings(ok).items():
            opts = dict(key)
            series = ggp.from_geotini(group)
            self.assertEqual(series.geotini.encode(favor='size', **opts).tolist(),
                             [geotini.canonical(s) for s in group])


if __name__ == '__main__':
    unittest.main()
