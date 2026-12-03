"""The ArcGIS Pro toolbox against a stand-in for arcpy (fake_arcpy.py).

ArcGIS Pro can't run here, so this checks what can be checked without it:
the geometry conversion both ways over the conformance vectors, and both
tools end to end on in-memory datasets. Run from the repository root:

    python integrations/arcgis/test/test_toolbox.py
"""

import importlib.machinery
import importlib.util
import json
import math
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..', '..'))
sys.path.insert(0, HERE)
import fake_arcpy as arcpy  # noqa: E402

sys.modules['arcpy'] = arcpy

BUILD = tempfile.mkdtemp()
sys.path.insert(0, os.path.join(ROOT, 'integrations', 'arcgis'))
import build  # noqa: E402

build.build(os.path.join(BUILD, 'toolbox'))
os.environ['GEOTINI_ARCGIS_VENDORED'] = '1'
_loader = importlib.machinery.SourceFileLoader('geotini_pyt', os.path.join(BUILD, 'toolbox', 'geotini.pyt'))
_spec = importlib.util.spec_from_loader('geotini_pyt', _loader)
pyt = importlib.util.module_from_spec(_spec)
_loader.exec_module(pyt)
ga = pyt.ga
G = ga.geotini
VECTORS = os.environ.get('GEOTINI_VECTORS') or os.path.join(ROOT, 'vectors')


def load(name):
    with open(os.path.join(VECTORS, name)) as f:
        return json.load(f)['cases']


def expected(case):
    if case['kind'] == 'geometry':
        return case['geometry']
    return {'type': 'LineString', 'coordinates': [[p[1], p[0]] + p[2:] for p in case['line']]}


def esri_form(g):
    """What a geometry should read back as from ArcGIS: one-part multis as
    singles, and rings closed and turned the way ArcGIS keeps them."""
    t, c = g['type'], g['coordinates']
    if t == 'MultiLineString' and len(c) == 1:
        return {'type': 'LineString', 'coordinates': c[0]}
    if t in ('Polygon', 'MultiPolygon'):
        polys = [[ga._esri_ring(r, i == 0) for i, r in enumerate(p)] for p in ([c] if t == 'Polygon' else c)]
        if len(polys) == 1:
            return {'type': 'Polygon', 'coordinates': polys[0]}
        return {'type': 'MultiPolygon', 'coordinates': polys}
    return g


class Toolbox(unittest.TestCase):
    def test_structure(self):
        tb = pyt.Toolbox()
        self.assertEqual(tb.alias, 'geotini')
        self.assertTrue(tb.alias.isalnum())
        self.assertEqual([t.__name__ for t in tb.tools], ['EncodeField', 'DecodeField'])
        known = {'GPFeatureLayer', 'GPTableView', 'Field', 'GPString', 'GPLong', 'GPBoolean', 'GPSpatialReference',
                 'DEFeatureClass', 'DETable'}
        for tool in tb.tools:
            t = tool()
            params = t.getParameterInfo()
            self.assertTrue(all(p.datatype in known for p in params), [p.datatype for p in params])
            self.assertEqual(len(set(p.name for p in params)), len(params))
            self.assertTrue(t.isLicensed())
            self.assertTrue(t.label and t.description)

    def test_describe(self):
        self.assertIn('vendored', ga.describe())
        self.assertEqual(G.__version__, '0.1.0')


class Conversion(unittest.TestCase):
    def test_every_vector_both_ways(self):
        """Each geometry through arcpy's constructors and back: what ArcGIS
        can hold comes back as the same doubles, in ArcGIS's form, and what
        it can't is refused, never changed."""
        held = refused = 0
        why = {}
        for case in load('decode.json'):
            if case.get('options'):
                continue
            g = expected(case)
            t = g['type']
            d = ga.dims(g)
            z, m = d >= 3, d == 4
            shape = ga.SHAPE.get(t)
            if shape is None:
                with self.assertRaises(ValueError):
                    ga.to_arcpy(arcpy, g, 'POINT', z, m)
                refused += 1
                why['GeometryCollection'] = why.get('GeometryCollection', 0) + 1
                continue
            try:
                geom = ga.to_arcpy(arcpy, g, shape, z, m)
            except ValueError as e:
                refused += 1
                key = str(e).split(',')[0]
                why[key] = why.get(key, 0) + 1
                continue
            if geom is None:
                self.assertEqual(g['coordinates'], [], case['string'])
                held += 1
                continue
            back = ga.from_arcpy(geom, z, m)
            self.assertEqual(back, esri_form(g), case['string'])
            # And encoding it gives the canonical string of that form.
            p = case['precision']
            to = {'precision': p, 'z_precision': case.get('zPrecision', p), 'm_precision': case.get('mPrecision', p)}
            self.assertEqual(G.encode(back, favor='size', **to), G.encode(esri_form(g), favor='size', **to))
            if back == g:
                self.assertEqual(G.encode(back, favor='size', **to), G.canonical(case['string'], to=to))
            held += 1
        self.assertGreater(held, 3500)
        print('\n  ArcGIS holds %d vector geometries; refused %d: %s' % (held, refused, why))

    def test_rings_turned(self):
        # A GeoJSON polygon, counterclockwise outside: ArcGIS keeps it clockwise.
        g = {'type': 'Polygon', 'coordinates': [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
                                                [[2, 2], [2, 4], [4, 4], [4, 2], [2, 2]]]}
        back = ga.from_arcpy(ga.to_arcpy(arcpy, g, 'POLYGON', False, False), False, False)
        self.assertEqual(back['coordinates'][0], [[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]])
        self.assertEqual(back['coordinates'][1], [[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]])
        # An open ring is closed.
        g = {'type': 'Polygon', 'coordinates': [[[0, 0], [0, 1], [1, 1]]]}
        back = ga.from_arcpy(ga.to_arcpy(arcpy, g, 'POLYGON', False, False), False, False)
        self.assertEqual(back['coordinates'], [[[0, 0], [0, 1], [1, 1], [0, 0]]])

    def test_z_m(self):
        g = {'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]}
        geom = ga.to_arcpy(arcpy, g, 'POLYLINE', True, True)
        self.assertEqual(ga.from_arcpy(geom, True, True), g)
        self.assertEqual(ga.from_arcpy(geom, True, True, m='drop'),
                         {'type': 'LineString', 'coordinates': [[1, 2, 3], [5, 6, 7]]})
        # A 2D string in a Z feature class gets Z = 0.
        flat = ga.to_arcpy(arcpy, {'type': 'Point', 'coordinates': [1, 2]}, 'POINT', True, False)
        self.assertEqual(ga.from_arcpy(flat, True, False), {'type': 'Point', 'coordinates': [1, 2, 0.0]})
        # M without Z, or an M that isn't set, needs drop.
        xym = arcpy.Polyline(arcpy.Array([arcpy.Array([arcpy.Point(1, 2, None, 3), arcpy.Point(4, 5, None, 6)])]),
                             None, False, True)
        self.assertRaises(ValueError, ga.from_arcpy, xym, False, True)
        self.assertEqual(ga.from_arcpy(xym, False, True, m='drop')['coordinates'], [[1, 2], [4, 5]])
        nan_m = arcpy.PointGeometry(arcpy.Point(1, 2, 3, float('nan')), None, True, True)
        self.assertRaises(ValueError, ga.from_arcpy, nan_m, True, True)
        nan_z = arcpy.PointGeometry(arcpy.Point(1, 2, float('nan')), None, True, False)
        self.assertRaises(ValueError, ga.from_arcpy, nan_z, True, False)

    def test_curves_are_densified(self):
        calls = []

        class Curved(object):
            type = 'polyline'
            hasCurves = True
            extent = arcpy.Extent([0, 2], [0, 1])

            def densify(self, method, distance, deviation):
                calls.append((method, distance, deviation))
                return arcpy.Polyline(arcpy.Array([arcpy.Array([arcpy.Point(0, 0), arcpy.Point(1, 1),
                                                                 arcpy.Point(2, 0)])]))
        self.assertRaises(ValueError, ga.from_arcpy, Curved(), False, False)
        g = ga.from_arcpy(Curved(), False, False, densify=1e-6)
        self.assertEqual(g, {'type': 'LineString', 'coordinates': [[0, 0], [1, 1], [2, 0]]})
        self.assertEqual(calls, [('DISTANCE', 8.0, 1e-6)])

    def test_output_shape(self):
        self.assertEqual(ga.output_shape({'Point'}), 'POINT')
        self.assertEqual(ga.output_shape({'Point', 'MultiPoint'}), 'MULTIPOINT')
        self.assertEqual(ga.output_shape({'LineString', 'MultiLineString'}), 'POLYLINE')
        self.assertEqual(ga.output_shape({'Polygon', 'GeometryCollection'}), 'POLYGON')
        self.assertIsNone(ga.output_shape({'Point', 'Polygon'}))
        self.assertIsNone(ga.output_shape(set()))


def params(tool, values):
    ps = tool.getParameterInfo()
    for p in ps:
        if p.name in values:
            p.value = values[p.name]
    return ps


class Tools(unittest.TestCase):
    def setUp(self):
        arcpy.reset()

    def polygons(self, path='C:/data/p.gdb/parcels', has_z=False):
        rings = [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719],
                  [14.422621, 50.085681], [14.42267, 50.085635]],
                 [[0, 0], [0, 1], [1, 1], [1, 0], [0, 0]]]
        rows = []
        for i, r in enumerate(rings):
            g = {'type': 'Polygon', 'coordinates': [[p + [i * 10.0] for p in r] if has_z else r]}
            rows.append([ga.to_arcpy(arcpy, g, 'POLYGON', has_z, False, arcpy.SpatialReference(4326)), 'p%d' % i])
        rows.append([None, 'empty'])
        return arcpy.table(path, [('name', 'String', 50)], rows, kind='FeatureClass', shape='POLYGON',
                           has_z=has_z, sr=arcpy.SpatialReference(4326))

    def test_encode_field(self):
        fc = self.polygons(has_z=True)
        tool = pyt.EncodeField()
        ps = params(tool, {'in_features': fc, 'precision': 6, 'encoder': 'size', 'checksum': 'short'})
        tool.updateMessages(ps)
        self.assertTrue(all(p.error is None for p in ps))
        msgs = arcpy.Messages()
        tool.execute(ps, msgs)
        rows = arcpy.DATA[fc]['rows']
        got = [rows[k]['geotini'] for k in sorted(rows)]
        self.assertIsNone(got[2])
        g = G.decode(got[0])
        self.assertEqual(g['coordinates'][0][1], [14.422621, 50.085681, 0.0])  # clockwise, as ArcGIS keeps it
        self.assertEqual(got[0], G.encode(g, precision=6, favor='size', checksum='short'))
        field = [f for f in arcpy.DATA[fc]['fields'] if f.name == 'geotini'][0]
        self.assertEqual(field.length, max(len(got[0]), len(got[1])))
        self.assertIn(('SetParameterAsText', 9, fc), arcpy.CALLS)
        searches = [c for c in arcpy.CALLS if c[0] == 'SearchCursor']
        self.assertEqual(searches[0][3], arcpy.SpatialReference(4326))
        # The field is there now: a second run is refused before it starts.
        ps = params(tool, {'in_features': fc})
        tool.updateMessages(ps)
        self.assertIn('already has a field', ps[1].error)

    def test_encode_field_shapefile_limit(self):
        long = [[i * 0.001, (i * 7919 % 1000) * 0.001] for i in range(200)]
        g = arcpy.Polyline(arcpy.Array([arcpy.Array([arcpy.Point(x, y) for x, y in long])]))
        fc = arcpy.table('C:/data/lines.shp', [], [[g]], kind='FeatureClass', shape='POLYLINE')
        arcpy.DATA[fc]['dataType'] = 'ShapeFile'
        tool = pyt.EncodeField()
        with self.assertRaises(arcpy.ExecuteError):
            tool.execute(params(tool, {'in_features': fc, 'spatial_reference': None}), arcpy.Messages())

    def test_decode_field(self):
        strings = ['DZqSC6hPP', G.encode({'type': 'MultiPoint', 'coordinates': [[1, 2, 3], [4, 5, 6]]}), '', None,
                   'x!', G.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]})]
        tbl = arcpy.table('C:/data/t.gdb/places', [('name', 'String', 20), ('n', 'Integer', 0),
                                                   ('shape_text', 'String', 400)],
                          [['r%d' % i, i, s] for i, s in enumerate(strings)])
        tool = pyt.DecodeField()
        out = 'C:/data/t.gdb/decoded'
        msgs = arcpy.Messages()
        # Points and a polygon: a feature class holds one kind.
        with self.assertRaises(arcpy.ExecuteError) as e:
            tool.execute(params(tool, {'in_table': tbl, 'field': 'shape_text', 'out_features': out,
                                       'spatial_reference': arcpy.SpatialReference(4326)}), msgs)
        self.assertIn('1 MultiPoint, 1 Point, 1 Polygon', str(e.exception))
        arcpy.reset()
        tbl = arcpy.table('C:/data/t.gdb/places', [('name', 'String', 20), ('n', 'Integer', 0),
                                                   ('shape_text', 'String', 400)],
                          [['r%d' % i, i, s] for i, s in enumerate(strings)])
        tool.execute(params(tool, {'in_table': tbl, 'field': 'shape_text', 'out_features': out,
                                   'geometry_type': 'Multipoint', 'out_rejected': 'C:/data/t.gdb/rejected',
                                   'spatial_reference': arcpy.SpatialReference(4326)}), msgs)
        d = arcpy.DATA[out]
        self.assertEqual((d['shape'], d['has_z'], d['has_m']), ('MULTIPOINT', True, False))
        self.assertEqual([f.name for f in d['fields']][2:], ['name', 'n', 'shape_text', 'geotini_error'])
        rows = [d['rows'][k] for k in sorted(d['rows'])]
        self.assertEqual([r['name'] for r in rows], ['r0', 'r1', 'r2', 'r3'])
        self.assertEqual(ga.from_arcpy(rows[0]['Shape'], True, False),
                         {'type': 'MultiPoint', 'coordinates': [[13.40495, 52.52001, 0.0]]})
        self.assertEqual(ga.from_arcpy(rows[1]['Shape'], True, False)['coordinates'], [[1, 2, 3], [4, 5, 6]])
        self.assertIsNone(rows[2]['Shape'])
        rej = arcpy.DATA['C:/data/t.gdb/rejected']
        self.assertEqual(sorted((r['name'], r['geotini_error']) for r in rej['rows'].values()),
                         [('r4', 'BAD_CHARACTER'), ('r5', 'UNSUPPORTED_GEOMETRY')])
        self.assertEqual(msgs.warnings, ['2 strings were refused.'])

    def test_decode_options(self):
        s = G.encode({'type': 'LineString', 'coordinates': [[i, i] for i in range(50)]}, checksum=True)
        zm = G.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        tbl = arcpy.table('C:/t.gdb/s', [('s', 'String', 400)], [[s], ['DZqSC6hPP'], [zm]])
        tool = pyt.DecodeField()
        tool.execute(params(tool, {'in_table': tbl, 'field': 's', 'out_features': 'C:/t.gdb/o',
                                   'geometry_type': 'Polyline', 'require_checksum': True, 'max_positions': 10,
                                   'spatial_reference': arcpy.SpatialReference(4326)}), arcpy.Messages())
        rows = [arcpy.DATA['C:/t.gdb/o']['rows'][k] for k in sorted(arcpy.DATA['C:/t.gdb/o']['rows'])]
        self.assertEqual([r['geotini_error'] for r in rows], ['LIMIT_EXCEEDED', 'CHECKSUM', 'CHECKSUM'])
        tool.execute(params(tool, {'in_table': tbl, 'field': 's', 'out_features': 'C:/t.gdb/z',
                                   'geometry_type': 'Polyline', 'drop_m': True,
                                   'spatial_reference': arcpy.SpatialReference(4326)}), arcpy.Messages())
        d = arcpy.DATA['C:/t.gdb/z']
        self.assertEqual((d['shape'], d['has_z'], d['has_m']), ('POLYLINE', True, False))
        rows = [d['rows'][k] for k in sorted(d['rows'])]
        self.assertEqual(ga.from_arcpy(rows[2]['Shape'], True, False)['coordinates'], [[1, 2, 3], [5, 6, 7]])
        self.assertEqual(rows[1]['geotini_error'], 'UNSUPPORTED_GEOMETRY')  # a Point in a polyline class

    def test_round_trip_through_both_tools(self):
        """Strings -> DecodeField -> EncodeField at each string's settings
        gives the canonical string of what ArcGIS keeps, for every vector
        it holds, one feature class per type and dimension."""
        groups = {}
        for case in load('decode.json'):
            g = expected(case)
            if case.get('options') or g['type'] == 'GeometryCollection':
                continue
            try:
                d = ga.dims(g)
                if ga.to_arcpy(arcpy, g, ga.SHAPE[g['type']], d >= 3, d == 4) is None:
                    continue
            except ValueError:
                continue
            p = case['precision']
            key = (ga.SHAPE[g['type']], ga.dims(g), p, case.get('zPrecision', p), case.get('mPrecision', p))
            groups.setdefault(key, []).append(case)
        n = 0
        for i, ((shape, d, p, zp, mp), cases) in enumerate(sorted(groups.items())):
            arcpy.reset()
            tbl = arcpy.table('C:/t.gdb/in', [('s', 'String', 4000)], [[c['string']] for c in cases])
            out = 'C:/t.gdb/out'
            dec, enc = pyt.DecodeField(), pyt.EncodeField()
            dec.execute(params(dec, {'in_table': tbl, 'field': 's', 'out_features': out,
                                     'spatial_reference': arcpy.SpatialReference(4326)}), arcpy.Messages())
            enc.execute(params(enc, {'in_features': out, 'field_name': 'again', 'precision': p, 'z_precision': zp,
                                     'm_precision': mp, 'encoder': 'size',
                                     'spatial_reference': arcpy.SpatialReference(4326)}), arcpy.Messages())
            rows = arcpy.DATA[out]['rows']
            for k in sorted(rows):
                r = rows[k]
                self.assertIsNone(r['geotini_error'])
                want = G.encode(esri_form(G.decode(r['s'])), favor='size', precision=p, z_precision=zp,
                                m_precision=mp)
                self.assertEqual(r['again'], want, r['s'])
                n += 1
        self.assertGreater(n, 3500)


if __name__ == '__main__':
    try:
        unittest.main(verbosity=2)
    finally:
        shutil.rmtree(BUILD, ignore_errors=True)
