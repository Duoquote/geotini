"""geotini.polars against Polars: the namespace on expressions and Series,
every format both ways, against the scalar functions."""

import json
import unittest

import geotini

from .adapters import by_settings, dims, geometry_vectors, optional, same, without_compiled

pl = optional('polars')
numpy = optional('numpy')
gpl = optional('geotini.polars') if pl is not None and numpy is not None else None
pa = optional('pyarrow')


@unittest.skipIf(gpl is None, 'Polars is not installed')
class Polars(unittest.TestCase):
    def test_vectors_wkb_and_geojson(self):
        from geotini import _wkb
        for key, strings in sorted(by_settings(geometry_vectors()).items(), key=repr):
            opts = dict(key)
            df = pl.DataFrame({'s': strings + [None]})
            out = df.select(wkb=pl.col('s').geotini.decode(), js=pl.col('s').geotini.decode('geojson'))
            self.assertEqual(out['wkb'].to_list(), [_wkb.dumps(geotini.decode(s)) for s in strings] + [None])
            for s, j in zip(strings, out['js'].to_list()):
                self.assertEqual(same(json.loads(j), geotini.decode(s)), '', s)
            back = out.select(a=pl.col('wkb').geotini.encode(favor='size', **opts),
                              b=pl.col('js').geotini.encode(favor='size', **opts))
            want = [geotini.canonical(s) for s in strings] + [None]
            self.assertEqual(back['a'].to_list(), want)
            self.assertEqual(back['b'].to_list(), want)
            with without_compiled():
                self.assertEqual(out['wkb'].geotini.encode(favor='size', **opts).to_list(), want)

    @unittest.skipIf(pa is None, 'pyarrow is not installed')
    def test_geoarrow(self):
        polys = [geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [i, 0], [i, i], [0, 0]]]})
                 for i in range(1, 4)] + [None]
        s = pl.Series('s', polys)
        nested = s.geotini.decode('geoarrow')
        self.assertEqual(nested.dtype, pl.List(pl.List(pl.Array(pl.Float64, 2))))
        self.assertEqual(nested[0].to_list(), [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]])
        self.assertEqual(nested.geotini.encode(geometry_type='Polygon').to_list(), polys)
        df = pl.DataFrame({'s': polys})
        out = df.lazy().select(pl.col('s').geotini.decode('geoarrow', geometry_type='Polygon', dim=2)).collect()
        self.assertEqual(out['s'].dtype, nested.dtype)
        self.assertRaises(ValueError, pl.col('s').geotini.decode, 'geoarrow')
        pts = pl.Series([geotini.encode({'type': 'Point', 'coordinates': [1, 2, 3]}, z_precision=0)])
        self.assertEqual(pts.geotini.decode('geoarrow').dtype, pl.Array(pl.Float64, 3))
        self.assertEqual(pts.geotini.decode('geoarrow').geotini.encode(z_precision=0).to_list(), pts.to_list())

    def test_canonical(self):
        strings = geometry_vectors()
        for to in (None, 6, {'precision': 7, 'checksum': 'short'}):
            want = []
            for s in strings:
                try:
                    want.append(geotini.canonical(s, to=to))
                except ValueError:
                    want.append('error')
            ok = [s for s, w in zip(strings, want) if w != 'error']
            got = pl.DataFrame({'s': ok}).select(pl.col('s').geotini.canonical(to=to))['s'].to_list()
            self.assertEqual(got, [w for w in want if w != 'error'], to)
            with without_compiled():
                self.assertEqual(pl.Series(ok).geotini.canonical(to=to).to_list(), got)

    def test_errors_and_options(self):
        good = geotini.encode({'type': 'Point', 'coordinates': [1, 2]}, checksum=True)
        bad = good[:4] + ('B' if good[4] != 'B' else 'C') + good[5:]
        s = pl.Series([good, None, bad])
        with self.assertRaises(geotini.GeotiniError) as cm:
            s.geotini.decode(checksum=True)
        self.assertEqual((cm.exception.code, cm.exception.index), ('CHECKSUM', 2))
        with self.assertRaises(Exception):
            pl.DataFrame({'s': s}).select(pl.col('s').geotini.decode(checksum=True))
        self.assertEqual(s[:2].geotini.decode(checksum=True).to_list()[1], None)
        self.assertRaises(ValueError, pl.col('s').geotini.decode, max_positions=-1)
        self.assertRaises(ValueError, pl.col('s').geotini.encode, precision=99)
        self.assertRaises(ValueError, pl.col('s').geotini.canonical, to=99)
        self.assertRaises(TypeError, pl.Series([1, 2]).geotini.encode)

    def test_m(self):
        zm = {'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]}
        s = pl.Series([geotini.encode(zm)])
        wkb = s.geotini.decode()
        self.assertEqual(wkb.geotini.encode().to_list(), s.to_list())
        self.assertEqual(geotini.decode(wkb.geotini.encode(m='drop')[0])['coordinates'],
                         [[1.0, 2.0, 3.0], [5.0, 6.0, 7.0]])
        js = s.geotini.decode('geojson')
        self.assertEqual(js.geotini.encode().to_list(), s.to_list())
        self.assertEqual(dims(geotini.decode(js.geotini.encode(m='drop')[0])), 3)

    def test_polars_st(self):
        st = optional('polars_st')
        if st is None:
            self.skipTest('polars-st is not installed')
        df = pl.DataFrame({'wkt': ['POLYGON ((0 0, 1 0, 1 1, 0 0))', 'POINT (1 2)']})
        df = df.select(geometry=st.from_wkt('wkt'))
        s = df.select(pl.col('geometry').geotini.encode())['geometry']
        self.assertEqual(geotini.decode(s[1]), {'type': 'Point', 'coordinates': [1.0, 2.0]})
        back = pl.DataFrame({'s': s}).select(geometry=pl.col('s').geotini.decode())
        self.assertEqual(back.select(st.geom('geometry').st.to_wkt())['geometry'].to_list(),
                         ['POLYGON ((0 0, 1 0, 1 1, 0 0))', 'POINT (1 2)'])


if __name__ == '__main__':
    unittest.main()
