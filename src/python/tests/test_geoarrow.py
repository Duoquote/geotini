"""geotini.geoarrow against pyarrow, and geoarrow-types when it's there:
the vectors both ways, native and WKB, with and without the compiled
module."""

import unittest

import geotini

from .adapters import by_settings, dims, geometry_vectors, optional, same, without_compiled

pa = optional('pyarrow')
numpy = optional('numpy')
ga = optional('geotini.geoarrow') if pa is not None and numpy is not None else None
gt = optional('geoarrow.types')


def _type(s):
    return geotini.decode(s)['type']


def _native_groups():
    """The vectors by (type, settings), without collections and without a
    MultiPoint holding an empty Point, which have no native layout."""
    out = {}
    for s in geometry_vectors():
        g = geotini.decode(s)
        if g['type'] == 'GeometryCollection':
            continue
        if g['type'] == 'MultiPoint' and any(not len(p) for p in g['coordinates']):
            continue
        for key, strings in by_settings([s]).items():
            # One dimension per array: an empty geometry fits any.
            out.setdefault((g['type'], dims(g) or 2) + key, []).extend(strings)
    return out


def _rows(arr):
    """An array's type and values, with NaN equal to NaN (the empty Point)."""
    return str(arr.type), repr(arr.to_pylist())


@unittest.skipIf(ga is None, 'pyarrow is not installed')
class Native(unittest.TestCase):
    def check(self, strings, opts):
        # geometry_type for the storage arrays, without geoarrow-types.
        arr = ga.to_geoarrow(strings)
        if gt is not None:
            self.assertTrue(isinstance(arr.type, pa.ExtensionType))
            self.assertEqual(arr.type.extension_name, ga.extension_name(_type(strings[0])))
        self.assertEqual(len(arr), len(strings))
        back = ga.from_geoarrow(arr, geometry_type=_type(strings[0]), favor='size', **opts)
        self.assertEqual(back.to_pylist(), [geotini.canonical(s) for s in strings])
        return arr

    def test_vectors_both_ways(self):
        n = 0
        for key, strings in sorted(_native_groups().items(), key=repr):
            opts = dict(key[2:])
            arr = self.check(strings, opts)
            with without_compiled():
                arr2 = ga.to_geoarrow(strings)
                self.assertEqual(_rows(arr2), _rows(arr))
                self.assertEqual(ga.from_geoarrow(arr, geometry_type=key[0], favor='size', **opts).to_pylist(),
                                 [geotini.canonical(s) for s in strings])
            # Each string alone, and the default encoder.
            self.assertEqual(ga.from_geoarrow(arr, geometry_type=key[0], **opts).to_pylist(),
                             [geotini.encode(geotini.decode(s), **opts) for s in strings])
            n += len(strings)
        self.assertGreater(n, 3000)

    def test_nulls_and_slices(self):
        polys = [geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [i, 0], [i, i], [0, 0]]]})
                 for i in range(1, 6)]
        col = [polys[0], None, polys[1], None, polys[2], polys[3], polys[4]]
        arr = ga.to_geoarrow(pa.array(col, pa.string()))
        self.assertEqual(arr.null_count, 2)
        self.assertEqual(ga.from_geoarrow(arr, geometry_type='Polygon').to_pylist(), col)
        self.assertEqual(ga.from_geoarrow(arr.slice(2, 3), geometry_type='Polygon').to_pylist(), col[2:5])
        chunked = pa.chunked_array([col[:3], col[3:]], pa.string())
        out = ga.from_geoarrow(pa.chunked_array([ga.to_geoarrow(c) for c in chunked.chunks]), geometry_type='Polygon')
        self.assertTrue(isinstance(out, pa.ChunkedArray))
        self.assertEqual(out.to_pylist(), col)
        pts = [geotini.encode({'type': 'Point', 'coordinates': [1, 2]}), None,
               geotini.encode({'type': 'Point', 'coordinates': []})]
        arr = ga.to_geoarrow(pts)
        self.assertEqual(ga.from_geoarrow(arr).to_pylist(), pts)
        with without_compiled():
            self.assertEqual(ga.from_geoarrow(arr).to_pylist(), pts)
            self.assertEqual(_rows(ga.to_geoarrow(pts)), _rows(arr))

    def test_mixed_and_explicit_types(self):
        poly = geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]})
        multi = geotini.encode({'type': 'MultiPolygon', 'coordinates': [[[[0, 0], [1, 0], [1, 1], [0, 0]]]]})
        arr = ga.to_geoarrow([poly, multi])
        storage = arr.storage if isinstance(arr.type, pa.ExtensionType) else arr
        self.assertEqual(ga.from_geoarrow(storage).to_pylist(), [multi, multi])
        self.assertEqual(len(ga.to_geoarrow([poly], geometry_type='MultiPolygon')), 1)
        gc = geotini.encode({'type': 'GeometryCollection', 'geometries': []})
        line = geotini.encode({'type': 'LineString', 'coordinates': [[0, 0], [1, 1]]})
        for bad in ([poly, gc], [poly, line]):
            self.assertRaises(ValueError, ga.to_geoarrow, bad)
            with without_compiled():
                self.assertRaises(ValueError, ga.to_geoarrow, bad)
        # A LineString storage array could be a MultiPoint.
        arr = ga.to_geoarrow([line], extension=False)
        self.assertRaises(ValueError, ga.from_geoarrow, arr)
        self.assertEqual(ga.from_geoarrow(arr, geometry_type='LineString').to_pylist(), [line])

    def test_z_m_and_separated(self):
        zm = geotini.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        arr = ga.to_geoarrow([zm], extension=False)
        self.assertEqual(arr.type.value_type.value_field.name, 'xyzm')
        self.assertEqual(ga.from_geoarrow(arr, geometry_type='LineString').to_pylist(), [zm])
        self.assertEqual(geotini.decode(ga.from_geoarrow(arr, geometry_type='LineString', m='drop')[0].as_py()),
                         {'type': 'LineString', 'coordinates': [[1.0, 2.0, 3.0], [5.0, 6.0, 7.0]]})
        xym = pa.array([[{'x': 1.0, 'y': 2.0, 'm': 9.0}]],
                       pa.list_(pa.struct([('x', pa.float64()), ('y', pa.float64()), ('m', pa.float64())])))
        self.assertRaises(ValueError, ga.from_geoarrow, xym, geometry_type='MultiPoint')
        self.assertEqual(geotini.decode(ga.from_geoarrow(xym, geometry_type='MultiPoint', m='drop')[0].as_py()),
                         {'type': 'MultiPoint', 'coordinates': [[1.0, 2.0]]})
        sep = pa.array([{'x': 1.0, 'y': 2.0}], pa.struct([('x', pa.float64()), ('y', pa.float64())]))
        self.assertEqual(geotini.decode(ga.from_geoarrow(sep)[0].as_py()), {'type': 'Point', 'coordinates': [1.0, 2.0]})

    def test_errors_have_an_index(self):
        good = geotini.encode({'type': 'Point', 'coordinates': [1, 2]})
        with self.assertRaises(geotini.GeotiniError) as cm:
            ga.to_geoarrow([good, None, good + 'A'])
        self.assertEqual(cm.exception.index, 2)
        with self.assertRaises(geotini.GeotiniError) as cm:
            ga.to_geoarrow([good, None, good], checksum=True)
        self.assertEqual((cm.exception.code, cm.exception.index), ('CHECKSUM', 0))
        with self.assertRaises(geotini.GeotiniError) as cm:
            ga.to_geoarrow([None, good], encoding='wkb', max_length=3)
        self.assertEqual((cm.exception.code, cm.exception.index), ('LIMIT_EXCEEDED', 1))
        self.assertRaises(ValueError, ga.to_geoarrow, [good], encoding='wkt')

    def test_without_geoarrow_types(self):
        saved = ga._gt
        ga._gt = None
        try:
            poly = geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]})
            arr = ga.to_geoarrow([poly, None])
            self.assertFalse(isinstance(arr.type, pa.ExtensionType))
            self.assertEqual(str(arr.type), 'list<rings: list<vertices: fixed_size_list<xy: double not null>[2] '
                                            'not null> not null>')
            self.assertEqual(ga.from_geoarrow(arr, geometry_type='Polygon').to_pylist(), [poly, None])
            self.assertRaises(ImportError, ga.to_geoarrow, [poly], extension=True)
            wkb = ga.to_geoarrow([poly], encoding='wkb')
            self.assertEqual(wkb.type, pa.binary())
            self.assertEqual(ga.from_geoarrow(wkb).to_pylist(), [poly])
        finally:
            ga._gt = saved

    def test_field_metadata(self):
        arr = ga.to_geoarrow([geotini.encode({'type': 'Point', 'coordinates': [1, 2]})], extension=False)
        f = ga.to_field('geometry', arr, crs='OGC:CRS84')
        self.assertEqual(f.metadata[b'ARROW:extension:name'], b'geoarrow.point')
        self.assertEqual(f.metadata[b'ARROW:extension:metadata'], b'{"crs": "OGC:CRS84"}')
        table = pa.Table.from_arrays([arr], schema=pa.schema([f]))
        self.assertEqual(table.schema.field('geometry').metadata, f.metadata)


@unittest.skipIf(ga is None, 'pyarrow is not installed')
class Wkb(unittest.TestCase):
    def test_vectors_both_ways(self):
        from geotini import _wkb
        for key, strings in sorted(by_settings(geometry_vectors()).items(), key=repr):
            opts = dict(key)
            arr = ga.to_geoarrow(strings, encoding='wkb')
            self.assertEqual(arr.to_pylist() if not isinstance(arr.type, pa.ExtensionType) else arr.storage.to_pylist(),
                             [_wkb.dumps(geotini.decode(s)) for s in strings])
            self.assertEqual(ga.from_geoarrow(arr, favor='size', **opts).to_pylist(),
                             [geotini.canonical(s) for s in strings])
            with without_compiled():
                self.assertEqual(ga.from_geoarrow(arr, favor='size', **opts).to_pylist(),
                                 [geotini.canonical(s) for s in strings])

    @unittest.skipIf(gt is None, 'geoarrow-types is not installed')
    def test_geoarrow_pyarrow_reads_it(self):
        gpa = optional('geoarrow.pyarrow')
        if gpa is None:
            self.skipTest('geoarrow-pyarrow is not installed')
        poly = geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]})
        for enc in ('native', 'wkb'):
            arr = ga.to_geoarrow([poly, None], encoding=enc, crs='OGC:CRS84')
            self.assertEqual(gpa.format_wkt(arr).to_pylist(), ['POLYGON ((0 0, 1 0, 1 1, 0 0))', None])
        theirs = gpa.as_geoarrow(['POLYGON ((0 0, 1 0, 1 1, 0 0))'])
        self.assertEqual(ga.from_geoarrow(theirs).to_pylist(), [poly])


if __name__ == '__main__':
    unittest.main()
