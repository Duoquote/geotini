"""The QGIS plugin, headless, in the qgis/qgis images (run.sh).

It tests the plugin as "Install from ZIP" leaves it: the zip unpacked into
GEOTINI_QGIS_PLUGINS. Expressions are evaluated with QgsExpression and the
algorithms run through processing.run, the way the field calculator and
the Processing toolbox call them.
"""

import configparser
import json
import os
import shutil
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.environ['GEOTINI_QGIS_PLUGINS'])

from qgis.core import (  # noqa: E402
    Qgis,
    QgsApplication,
    QgsCoordinateReferenceSystem,
    QgsExpression,
    QgsExpressionContext,
    QgsExpressionContextUtils,
    QgsFeature,
    QgsField,
    QgsGeometry,
    QgsProject,
    QgsVectorLayer,
    QgsWkbTypes,
)

app = QgsApplication([], False)
app.initQgis()

import processing  # noqa: E402
from processing.core.Processing import Processing  # noqa: E402

Processing.initialize()

import geotini_qgis  # noqa: E402
from geotini_qgis import clipboard, compat, convert, expressions, loader  # noqa: E402
from geotini_qgis._vendor.geotini._ref import settings as _settings  # noqa: E402
from geotini_qgis.loader import _wkb  # noqa: E402

G = loader.geotini
VECTORS = os.environ['GEOTINI_VECTORS']
VERSION = Qgis.QGIS_VERSION_INT
CHECK = {0: 'none', 1: 'short', 2: 'full'}
READ = {'checksum': 'checksum', 'maxLength': 'max_length', 'maxPositions': 'max_positions'}


def load(name):
    with open(os.path.join(VECTORS, name)) as f:
        return json.load(f)['cases']


def expected(case):
    """The GeoJSON geometry a decode vector holds: a line's [lat, lng]
    points are a LineString's [lng, lat] positions."""
    if case['kind'] == 'geometry':
        return case['geometry']
    return {'type': 'LineString', 'coordinates': [[p[1], p[0]] + p[2:] for p in case['line']]}


def read_args(options):
    return ''.join(', %s:=%s' % (READ[k], 'true' if v is True else v) for k, v in sorted((options or {}).items()))


def read_kwargs(options):
    return dict((READ[k], v) for k, v in (options or {}).items())


def evaluate(expr, feature=None, layer=None):
    e = QgsExpression(expr)
    ctx = QgsExpressionContext()
    if layer is not None:
        ctx.appendScope(QgsExpressionContextUtils.layerScope(layer))
    if feature is not None:
        ctx.setFeature(feature)
    v = e.evaluate(ctx)
    if e.hasParserError():
        raise AssertionError('%s: %s' % (expr, e.parserErrorString()))
    if v is not None and not isinstance(v, (str, bool, int, float, QgsGeometry)) and v.isNull():
        v = None
    return v, (e.evalErrorString() if e.hasEvalError() else None)


def null(v):
    return v is None or (hasattr(v, 'isNull') and v.isNull())


def wkt(g):
    """WKT at 6 decimals, written the same by every QGIS: 3.28 writes
    'LineStringZM (', newer ones 'LineString ZM (')."""
    import re
    return re.sub(r'([a-z])(Z|M|ZM) \(', r'\1 \2 (', g.asWkt(6))


def no_geometry(f):
    # QGIS writes a feature without a geometry into a GeoPackage as an
    # empty one (3.28 to 4.4, through QgsVectorFileWriter).
    return f.geometry().isNull() or f.geometry().isEmpty()


def q(s):
    return QgsExpression.quotedString(s)


def has_empty_point_in_multipoint(g):
    if g['type'] == 'GeometryCollection':
        return any(has_empty_point_in_multipoint(m) for m in g['geometries'])
    return g['type'] == 'MultiPoint' and any(not p for p in g['coordinates'])


def qgis_refuses(g):
    """QGIS 3.40 and newer refuse a MultiPoint holding an empty Point in WKB
    (3.28 to 3.38 read it as an empty MultiPoint, so the point is lost)."""
    return has_empty_point_in_multipoint(g)


def dims(g):
    return _wkb._dim_of(g)


def _rings(g):
    t = g['type']
    if t == 'Polygon':
        return [g['coordinates']]
    if t == 'MultiPolygon':
        return g['coordinates']
    return []


def has_open_ring(g):
    """An open ring in a Polygon or MultiPolygon. QGIS's OGR provider closes
    those as it reads them, and leaves the ones inside a collection open."""
    return any(r and r[0] != r[-1] for poly in _rings(g) for r in poly)


def close_rings(g):
    """g with every open ring closed, the way QGIS's OGR provider reads one."""
    t = g['type']

    def close(poly):
        return [r + [r[0]] if r and r[0] != r[-1] else r for r in poly]
    if t == 'Polygon':
        return {'type': t, 'coordinates': close(g['coordinates'])}
    if t == 'MultiPolygon':
        return {'type': t, 'coordinates': [close(p) for p in g['coordinates']]}
    return g


def table(strings):
    """A memory table (no geometry) with the strings in field s and their index in n."""
    # string(0): no length limit; a plain string field of a memory layer holds 255 characters.
    layer = QgsVectorLayer('None?field=n:integer&field=s:string(0)', 'strings', 'memory')
    feats = []
    for i, s in enumerate(strings):
        f = QgsFeature(layer.fields())
        f.setAttributes([i, s])
        feats.append(f)
    assert layer.dataProvider().addFeatures(feats)[0]
    return layer


class Packaging(unittest.TestCase):
    def test_zip_layout(self):
        names = zipfile.ZipFile(os.environ['GEOTINI_QGIS_ZIP']).namelist()
        self.assertTrue(all(n.startswith('geotini_qgis/') for n in names), names)
        for n in ('__init__.py', 'metadata.txt', 'LICENSE', '_vendor/geotini/__init__.py', '_vendor/geotini/_wkb.py'):
            self.assertIn('geotini_qgis/' + n, names)
        self.assertFalse([n for n in names if '__pycache__' in n or n.endswith('.pyc')])

    def test_metadata(self):
        cp = configparser.ConfigParser()
        cp.read(os.path.join(os.environ['GEOTINI_QGIS_PLUGINS'], 'geotini_qgis', 'metadata.txt'), encoding='utf-8')
        md = cp['general']
        for key in ('name', 'qgisMinimumVersion', 'description', 'about', 'version', 'author', 'email', 'repository'):
            self.assertTrue(md.get(key), key)
        from pyplugin_installer.version_compare import isCompatible
        self.assertTrue(isCompatible(Qgis.QGIS_VERSION, md['qgisMinimumVersion'], md['qgisMaximumVersion']))
        self.assertTrue(isCompatible('3.28.0', md['qgisMinimumVersion'], md['qgisMaximumVersion']))
        self.assertTrue(isCompatible('4.4.0', md['qgisMinimumVersion'], md['qgisMaximumVersion']))

    def test_qgis_loads_it(self):
        # What the plugin manager does: find it on the plugin path, read the
        # metadata, import it and call classFactory.
        import qgis.utils
        qgis.utils.plugin_paths = [os.environ['GEOTINI_QGIS_PLUGINS']]
        qgis.utils.updateAvailablePlugins()
        self.assertIn('geotini_qgis', qgis.utils.available_plugins)
        self.assertEqual(qgis.utils.pluginMetadata('geotini_qgis', 'name'), 'geotini')
        self.assertTrue(qgis.utils.loadPlugin('geotini_qgis'))

        class Iface(object):
            pass

        tearDownModule()
        plugin = geotini_qgis.classFactory(Iface())
        plugin.initProcessing()
        self.assertEqual(sorted(f for f in ('geotini_encode', 'geotini_decode', 'geotini_canonical', 'geotini_error',
                                            'geotini_is_valid') if QgsExpression.isFunctionName(f)),
                         ['geotini_canonical', 'geotini_decode', 'geotini_encode', 'geotini_error', 'geotini_is_valid'])
        self.assertIsNotNone(QgsApplication.processingRegistry().algorithmById('geotini:decode'))
        plugin.unload()
        self.assertIsNone(QgsApplication.processingRegistry().algorithmById('geotini:decode'))
        self.assertFalse(QgsExpression.isFunctionName('geotini_decode'))
        # Back as the other tests need it.
        setUpModule()

    def test_vendored(self):
        self.assertEqual(loader.vendored.__version__, '0.1.0')
        self.assertIn(loader.source, ('vendored', 'installed'))
        if os.environ.get('GEOTINI_QGIS_EXPECT'):
            self.assertEqual(loader.source, os.environ['GEOTINI_QGIS_EXPECT'])


_provider = None


def setUpModule():
    global _provider
    expressions.register()
    if QgsApplication.processingRegistry().providerById('geotini') is None:
        from geotini_qgis.provider import GeotiniProvider
        _provider = GeotiniProvider()
        QgsApplication.processingRegistry().addProvider(_provider)


def tearDownModule():
    global _provider
    expressions.unregister()
    if _provider is not None:
        # The registry deletes the provider.
        QgsApplication.processingRegistry().removeProvider(_provider)
        _provider = None


class Expressions(unittest.TestCase):
    def test_decode_and_encode_every_vector(self):
        refused, n = [], 0
        for case in load('decode.json'):
            s, opts = case['string'], case.get('options')
            g = expected(case)
            v, err = evaluate('geotini_decode(%s%s)' % (q(s), read_args(opts)))
            if qgis_refuses(g):
                refused.append(s)
                self.assertIsNone(v)
                if VERSION >= 34000:
                    self.assertIn('QGIS refused', err)
                continue
            self.assertIsNone(err, s)
            self.assertIsInstance(v, QgsGeometry)
            self.assertEqual(bytes(v.asWkb()), _wkb.dumps(g), s)
            # Encoding it again at the string's settings gives the canonical string.
            p = case['precision']
            to = {'precision': p, 'z_precision': case.get('zPrecision', p), 'm_precision': case.get('mPrecision', p)}
            f = QgsFeature()
            f.setGeometry(v)
            enc, err = evaluate("geotini_encode($geometry, precision:=%d, z_precision:=%d, m_precision:=%d, "
                                "favor:='size')" % (to['precision'], to['z_precision'], to['m_precision']), f)
            self.assertIsNone(err, s)
            self.assertEqual(enc, G.canonical(s, to=to, **read_kwargs(opts)), s)
            n += 1
        self.assertGreater(n, 4300)
        self.assertEqual(len(refused), sum(1 for c in load('decode.json') if has_empty_point_in_multipoint(expected(c))))

    def test_canonical_every_vector(self):
        for case in load('decode.json'):
            s, opts = case['string'], case.get('options')
            want = s if case['canonical'] is True else case['canonical']
            v, err = evaluate('geotini_canonical(%s%s)' % (q(s), read_args(opts)))
            self.assertIsNone(err, s)
            self.assertEqual(v, want, s)
        v, _ = evaluate("geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA')")
        self.assertEqual(v, 'TKxjLqBqz8ABYgECRc8-ULQIUA')
        v, _ = evaluate("geotini_canonical('DZqSC6hPP', to_precision:=6, to_checksum:='full')")
        self.assertEqual(v, G.canonical('DZqSC6hPP', to={'precision': 6, 'checksum': True}))
        v, err = evaluate("geotini_canonical('DZqSC6hPP', to_checksum:='full')")
        self.assertIsNone(v)
        self.assertIn('to_precision', err)

    def test_error_codes_every_invalid_vector(self):
        n = 0
        for case in load('invalid.json'):
            if case['kind'] != 'geometry':
                continue
            s, opts = case['string'], case.get('options')
            code, err = evaluate('geotini_error(%s%s)' % (q(s), read_args(opts)))
            self.assertIsNone(err, s)
            self.assertEqual(code, case['code'], repr(s))
            ok, _ = evaluate('geotini_is_valid(%s%s)' % (q(s), read_args(opts)))
            self.assertIs(ok, False)
            v, err = evaluate('geotini_decode(%s%s)' % (q(s), read_args(opts)))
            self.assertIsNone(v)
            self.assertIn(case['code'], err)
            n += 1
        self.assertGreater(n, 1900)
        self.assertEqual(evaluate("geotini_error('DZqSC6hPP')"), (None, None))
        self.assertEqual(evaluate("geotini_is_valid('DZqSC6hPP')"), (True, None))

    def test_null_and_options(self):
        for expr in ('geotini_decode(NULL)', 'geotini_encode(NULL)', 'geotini_canonical(NULL)', 'geotini_error(NULL)',
                     'geotini_is_valid(NULL)'):
            self.assertEqual(evaluate(expr), (None, None), expr)
        # A NULL option is its default.
        self.assertEqual(evaluate("geotini_encode(make_point(13.40495, 52.52001), precision:=NULL)")[0], 'DZqSC6hPP')
        self.assertEqual(evaluate("geotini_encode(make_point(13.40495, 52.52001))")[0], 'DZqSC6hPP')
        self.assertEqual(evaluate("geotini_encode(make_point(13.40495, 52.52001), 5, NULL, NULL, 'short')")[0],
                         G.encode({'type': 'Point', 'coordinates': [13.40495, 52.52001]}, checksum='short'))
        v, err = evaluate("geotini_encode(make_point(1, 2), precision:=16)")
        self.assertIsNone(v)
        self.assertIn('precision', err)
        v, err = evaluate("geotini_encode(make_point(1, 2), precision:=5.5)")
        self.assertIn('precision', err)
        v, err = evaluate("geotini_encode(make_point(1, 2), checksum:='yes')")
        self.assertIn('checksum', err)
        v, err = evaluate("geotini_decode(42)")
        self.assertIn('expected a geotini string', err)
        # -1 is no limit; a limit refuses with LIMIT_EXCEEDED.
        s = G.encode({'type': 'LineString', 'coordinates': [[i, i] for i in range(100)]})
        self.assertEqual(evaluate('geotini_error(%s, max_positions:=10)' % q(s))[0], 'LIMIT_EXCEEDED')
        self.assertEqual(evaluate('geotini_error(%s, max_positions:=-1, max_length:=-1)' % q(s))[0], None)
        self.assertEqual(evaluate("geotini_error('DZqSC6hPP', checksum:=true)")[0], 'CHECKSUM')

    def test_z_m(self):
        v, err = evaluate("geotini_encode(geom_from_wkt('LineString ZM (1 2 3 4, 5 6 7 8)'), m_precision:=0)")
        self.assertIsNone(err)
        self.assertEqual(G.decode(v)['coordinates'], [[1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0]])
        g, _ = evaluate('geotini_decode(%s)' % q(v))
        self.assertEqual(wkt(g), 'LineString ZM (1 2 3 4, 5 6 7 8)')
        g, _ = evaluate("geotini_decode(%s, m:='drop')" % q(v))
        self.assertEqual(wkt(g), 'LineString Z (1 2 3, 5 6 7)')
        v, err = evaluate("geotini_encode(geom_from_wkt('LineString M (1 2 4, 5 6 8)'))")
        self.assertIsNone(v)
        self.assertIn('M without Z', err)
        v, err = evaluate("geotini_encode(geom_from_wkt('LineString M (1 2 4, 5 6 8)'), m:='drop')")
        self.assertEqual(G.decode(v)['coordinates'], [[1.0, 2.0], [5.0, 6.0]])
        v, err = evaluate("geotini_encode(geom_from_wkt('CircularString (0 0, 1 1, 2 0)'))")
        self.assertIn('curve', err)

    def test_in_a_layer(self):
        # A virtual field and the field calculator's way of filling a field:
        # one prepared expression over the layer's features.
        layer = QgsVectorLayer('Point?crs=EPSG:4326&field=name:string', 'pts', 'memory')
        f = QgsFeature(layer.fields())
        f.setAttributes(['berlin'])
        f.setGeometry(QgsGeometry.fromWkt('Point (13.40495 52.52001)'))
        layer.dataProvider().addFeatures([f])
        layer.addExpressionField('geotini_encode($geometry)', QgsField('g', compat.STRING))
        layer.addExpressionField("geotini_is_valid(geotini_encode($geometry))", QgsField('ok', compat.STRING))
        got = next(layer.getFeatures())
        self.assertEqual(got['g'], 'DZqSC6hPP')
        self.assertIn(got['ok'], (True, 'true', 1))
        e = QgsExpression("geotini_decode(geotini_encode($geometry, precision:=3))")
        ctx = QgsExpressionContext()
        ctx.appendScope(QgsExpressionContextUtils.layerScope(layer))
        e.prepare(ctx)
        ctx.setFeature(got)
        self.assertEqual(wkt(e.evaluate(ctx)), 'Point (13.405 52.52)')


class Algorithms(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def gpkg(self, name):
        return os.path.join(self.tmp, name + '.gpkg')

    def test_round_trip_through_geopackage(self):
        """Strings -> decode -> GeoPackage -> encode, per geometry type and
        dimension, so each output has one type. The file holds exactly the
        geometries (read back with OGR), and encoding what QGIS reads from
        it gives the canonical strings again."""
        from osgeo import ogr
        groups = {}
        for case in load('decode.json'):
            if case.get('options'):
                continue
            g = expected(case)
            if qgis_refuses(g):
                continue
            # A geometry with no positions goes with the 2D ones.
            groups.setdefault((g['type'], max(dims(g), 2)), []).append(case)
        self.assertGreater(len(groups), 15)
        decoded = encoded = closed = 0
        for (gtype, d), cases in sorted(groups.items()):
            params = {'INPUT': table([c['string'] for c in cases]), 'FIELD': 's', 'CRS': 'EPSG:4326',
                      'OUTPUT': self.gpkg('%s_%d' % (gtype, d))}
            if gtype == 'GeometryCollection' and d == 3 and VERSION < 40000:
                # QGIS 3 can't write a collection with Z and no M to a file.
                from qgis.core import QgsProcessingException
                with self.assertRaises(QgsProcessingException):
                    processing.run('geotini:decode', params)
                params['OUTPUT'] = 'memory:'
            res = processing.run('geotini:decode', params)
            self.assertEqual(res['REFUSED'], 0)
            if params['OUTPUT'] == 'memory:':
                layer = res['OUTPUT']
            else:
                # What the file holds, through OGR: exactly the geometries.
                ds = ogr.Open(res['OUTPUT'])
                for f in ds.GetLayer(0):
                    case = cases[f.GetField('n')]
                    got = f.GetGeometryRef()
                    self.assertEqual(bytes(got.ExportToIsoWkb(ogr.wkbNDR)), _wkb.dumps(expected(case)),
                                     case['string'])
                ds = None
                layer = QgsVectorLayer(res['OUTPUT'], 'decoded', 'ogr')
            self.assertTrue(layer.isValid())
            want = QgsWkbTypes.zmType(compat.WKB[gtype], d >= 3, d == 4)
            self.assertEqual(QgsWkbTypes.displayString(layer.wkbType()), QgsWkbTypes.displayString(want))
            if gtype != 'GeometryCollection':
                # QGIS reads no CRS from a GeoPackage layer of collections,
                # one GDAL wrote included (3.28 to 4.4).
                self.assertEqual(layer.crs().authid(), 'EPSG:4326', (gtype, d))
            self.assertEqual(layer.featureCount(), len(cases))
            # What QGIS reads: the same, but QGIS's OGR provider closes open
            # rings as it reads them.
            reads_closed = params['OUTPUT'] != 'memory:'
            for f in layer.getFeatures():
                case = cases[f['n']]
                g = expected(case)
                if reads_closed and has_open_ring(g):
                    g = close_rings(g)
                    closed += 1
                self.assertEqual(bytes(f.geometry().asWkb()), _wkb.dumps(g), case['string'])
                self.assertEqual(f['s'], case['string'])
                self.assertTrue(null(f['geotini_error']))
                decoded += 1
            # Encode back, once for each set of precisions among them.
            by_settings = {}
            for c in cases:
                p = c['precision']
                by_settings.setdefault((p, c.get('zPrecision', p), c.get('mPrecision', p)), []).append(c)
            for (p, zp, mp), sub in sorted(by_settings.items()):
                layer.setSubsetString('"n" IN (%s)' % ','.join(str(cases.index(c)) for c in sub))
                to = {'precision': p, 'z_precision': zp, 'm_precision': mp}
                out = processing.run('geotini:encode', {
                    'INPUT': layer, 'FIELD_NAME': 'again', 'PRECISION': p, 'Z_PRECISION': zp, 'M_PRECISION': mp,
                    'FAVOR': 1, 'CRS': QgsCoordinateReferenceSystem(), 'OUTPUT': 'memory:'})['OUTPUT']
                self.assertEqual(out.featureCount(), len(sub))
                for f in out.getFeatures():
                    s = f['s']
                    g = G.decode(s)
                    if reads_closed and has_open_ring(g):
                        want = G.encode(close_rings(g), favor='size', **to)
                    else:
                        want = G.canonical(s, to=to)
                    self.assertEqual(f['again'], want, s)
                    encoded += 1
            layer.setSubsetString('')
        self.assertGreater(decoded, 4200)
        self.assertEqual(encoded, decoded)
        self.assertGreater(closed, 50)

    def test_mixed_types_and_dims(self):
        strings = [G.encode({'type': 'Point', 'coordinates': [1, 2]}),
                   G.encode({'type': 'MultiPoint', 'coordinates': [[1, 2], [3, 4]]}),
                   G.encode({'type': 'Point', 'coordinates': [5, 6, 7]})]
        res = processing.run('geotini:decode', {'INPUT': table(strings), 'FIELD': 's', 'OUTPUT': self.gpkg('mixed')})
        layer = QgsVectorLayer(res['OUTPUT'], 'm', 'ogr')
        self.assertEqual(QgsWkbTypes.displayString(layer.wkbType()), 'MultiPointZ')
        got = sorted(wkt(f.geometry()) for f in layer.getFeatures())
        self.assertEqual(got, ['MultiPoint Z ((1 2 0))', 'MultiPoint Z ((1 2 0),(3 4 0))', 'MultiPoint Z ((5 6 7))'])
        strings.append(G.encode({'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]}))
        if VERSION < 40000:
            # QGIS 3 can't write a collection with Z and no M to a file.
            from qgis.core import QgsProcessingException
            with self.assertRaises(QgsProcessingException):
                processing.run('geotini:decode', {'INPUT': table(strings), 'FIELD': 's', 'OUTPUT': self.gpkg('m2')})
            layer = processing.run('geotini:decode', {'INPUT': table(strings), 'FIELD': 's',
                                                     'OUTPUT': 'memory:'})['OUTPUT']
        else:
            res = processing.run('geotini:decode', {'INPUT': table(strings), 'FIELD': 's',
                                                   'OUTPUT': self.gpkg('mixed2')})
            layer = QgsVectorLayer(res['OUTPUT'], 'm', 'ogr')
        self.assertEqual(layer.featureCount(), 4)
        # Several kinds with Z: each in a collection, since QGIS's generic type has no Z.
        self.assertEqual(QgsWkbTypes.displayString(layer.wkbType()), 'GeometryCollectionZ')
        got = sorted(wkt(f.geometry()) for f in layer.getFeatures())
        self.assertEqual(got, ['GeometryCollection Z (LineString Z (1 2 0, 3 4 0))',
                               'GeometryCollection Z (MultiPoint Z ((1 2 0),(3 4 0)))',
                               'GeometryCollection Z (Point Z (1 2 0))', 'GeometryCollection Z (Point Z (5 6 7))'])
        # In 2D, a GeoPackage keeps each type.
        flat = strings[:2] + strings[3:]
        res = processing.run('geotini:decode', {'INPUT': table(flat), 'FIELD': 's', 'OUTPUT': self.gpkg('mixed3')})
        layer = QgsVectorLayer(res['OUTPUT'], 'm', 'ogr')
        types = sorted(QgsWkbTypes.displayString(f.geometry().wkbType()) for f in layer.getFeatures())
        self.assertEqual(types, ['LineString', 'MultiPoint', 'Point'])
        # A memory layer takes one type: collections again.
        out = processing.run('geotini:decode', {'INPUT': table(flat), 'FIELD': 's', 'OUTPUT': 'memory:'})['OUTPUT']
        self.assertEqual(QgsWkbTypes.displayString(out.wkbType()), 'GeometryCollection')
        self.assertEqual(sorted(wkt(f.geometry()) for f in out.getFeatures()),
                         ['GeometryCollection (LineString (1 2, 3 4))', 'GeometryCollection (MultiPoint ((1 2),(3 4)))',
                          'GeometryCollection (Point (1 2))'])
        # No valid string at all: a table.
        out = processing.run('geotini:decode', {'INPUT': table(['x!', None]), 'FIELD': 's',
                                               'OUTPUT': 'memory:'})['OUTPUT']
        self.assertEqual(out.wkbType(), compat.WKB_NO_GEOMETRY)
        self.assertEqual(sorted(('NULL' if null(f['geotini_error']) else f['geotini_error']) for f in out.getFeatures()), ['BAD_CHARACTER', 'NULL'])

    def test_refused_rows(self):
        # An empty string is no geometry, not an error: tables hold those for missing values.
        bad = [c for c in load('invalid.json') if c['kind'] == 'geometry' and not c.get('options') and c['string']]
        good = ['DZqSC6hPP', '', None]
        layer = table([c['string'] for c in bad] + good)
        res = processing.run('geotini:decode', {'INPUT': layer, 'FIELD': 's', 'OUTPUT': self.gpkg('errors')})
        self.assertEqual(res['REFUSED'], len(bad))
        out = QgsVectorLayer(res['OUTPUT'], 'e', 'ogr')
        rows = dict((f['n'], f) for f in out.getFeatures())
        self.assertEqual(len(rows), len(bad) + 3)
        for i, c in enumerate(bad):
            self.assertEqual(rows[i]['geotini_error'], c['code'], repr(c['string']))
            self.assertTrue(no_geometry(rows[i]))
        self.assertEqual(wkt(rows[len(bad)].geometry()), 'Point (13.40495 52.52001)')
        for i in (len(bad) + 1, len(bad) + 2):
            self.assertTrue(no_geometry(rows[i]))
            self.assertFalse(rows[i]['geotini_error'])
        # To a separate output instead, and no error field.
        res = processing.run('geotini:decode', {'INPUT': layer, 'FIELD': 's', 'ERROR_FIELD': '',
                                               'OUTPUT': self.gpkg('ok'), 'ERRORS': self.gpkg('rejected')})
        ok = QgsVectorLayer(res['OUTPUT'], 'ok', 'ogr')
        self.assertEqual(ok.featureCount(), 3)
        self.assertEqual([f.name() for f in ok.fields()], ['fid', 'n', 's'])
        rejected = QgsVectorLayer(res['ERRORS'], 'r', 'ogr')
        self.assertEqual(sorted((f['n'], f['geotini_error']) for f in rejected.getFeatures()),
                         [(i, c['code']) for i, c in enumerate(bad)])

    def test_without_the_cache(self):
        """Past CACHE_BYTES the second pass decodes again: same output."""
        from geotini_qgis import algorithms
        strings = [c['string'] for c in load('decode.json')
                   if c['kind'] == 'geometry' and not c.get('options') and c['geometry']['type'] == 'Polygon']
        strings += ['x!', '', None]
        runs = []
        for budget in (algorithms.CACHE_BYTES, 0, 3000):
            saved, algorithms.CACHE_BYTES = algorithms.CACHE_BYTES, budget
            try:
                out = processing.run('geotini:decode', {'INPUT': table(strings), 'FIELD': 's',
                                                       'OUTPUT': 'memory:'})['OUTPUT']
            finally:
                algorithms.CACHE_BYTES = saved
            runs.append([(f['n'], bytes(f.geometry().asWkb()), str(f['geotini_error'])) for f in out.getFeatures()])
        self.assertEqual(runs[0], runs[1])
        self.assertEqual(runs[0], runs[2])
        self.assertEqual(len(runs[0]), len(strings))

    def test_decoder_options(self):
        s = G.encode({'type': 'LineString', 'coordinates': [[i, i] for i in range(50)]}, checksum=True)
        plain = G.encode({'type': 'Point', 'coordinates': [1, 2]})
        res = processing.run('geotini:decode', {'INPUT': table([s, plain]), 'FIELD': 's', 'CHECKSUM': True,
                                               'MAX_POSITIONS': 10, 'OUTPUT': 'memory:'})
        codes = sorted(f['geotini_error'] for f in res['OUTPUT'].getFeatures())
        self.assertEqual(codes, ['CHECKSUM', 'LIMIT_EXCEEDED'])
        res = processing.run('geotini:decode', {'INPUT': table([s]), 'FIELD': 's', 'MAX_LENGTH': 5,
                                               'OUTPUT': 'memory:'})
        self.assertEqual([f['geotini_error'] for f in res['OUTPUT'].getFeatures()], ['LIMIT_EXCEEDED'])

    def test_crs(self):
        res = processing.run('geotini:decode', {'INPUT': table(['DZqSC6hPP']), 'FIELD': 's', 'CRS': 'EPSG:3857',
                                               'OUTPUT': 'memory:'})
        self.assertEqual(res['OUTPUT'].crs().authid(), 'EPSG:3857')
        # Encoding a projected layer transforms to WGS 84 first, by default.
        merc = QgsVectorLayer('Point?crs=EPSG:3857', 'm', 'memory')
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromWkt('Point (1492237.7 6894026.4)'))
        merc.dataProvider().addFeatures([f])
        out = processing.run('geotini:encode', {'INPUT': merc, 'OUTPUT': 'memory:'})['OUTPUT']
        lng, lat = G.decode(next(out.getFeatures())['geotini'])['coordinates']
        from qgis.core import QgsCoordinateTransform, QgsPointXY
        want = QgsCoordinateTransform(merc.crs(), QgsCoordinateReferenceSystem('EPSG:4326'),
                                      QgsProject.instance()).transform(QgsPointXY(1492237.7, 6894026.4))
        self.assertEqual((lng, lat), (round(want.x(), 5), round(want.y(), 5)))
        # Or as it is.
        out = processing.run('geotini:encode', {'INPUT': merc, 'CRS': QgsCoordinateReferenceSystem(), 'PRECISION': 1,
                                               'OUTPUT': 'memory:'})['OUTPUT']
        self.assertEqual(G.decode(next(out.getFeatures())['geotini'])['coordinates'], [1492237.7, 6894026.4])

    def test_encode_options(self):
        layer = QgsVectorLayer('LineStringZM?crs=EPSG:4326', 'l', 'memory')
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromWkt('LineString ZM (1 2 3 1700000000, 5 6 7 1700000060)'))
        empty = QgsFeature()
        layer.dataProvider().addFeatures([f, empty])
        out = processing.run('geotini:encode', {'INPUT': layer, 'PRECISION': 6, 'Z_PRECISION': 1, 'M_PRECISION': 0,
                                               'CHECKSUM': 2, 'KEEP_GEOMETRY': False, 'OUTPUT': 'memory:'})['OUTPUT']
        self.assertEqual(out.wkbType(), compat.WKB_NO_GEOMETRY)
        got = [f['geotini'] for f in out.getFeatures()]
        self.assertEqual(got[0], G.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 1700000000],
                                                                                 [5, 6, 7, 1700000060]]},
                                          precision=6, z_precision=1, m_precision=0, checksum=True))
        self.assertTrue(null(got[1]))
        # XYM needs Drop M; curves are segmentized unless asked not to.
        xym = QgsVectorLayer('LineStringM?crs=EPSG:4326', 'm', 'memory')
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromWkt('LineString M (1 2 3, 4 5 6)'))
        xym.dataProvider().addFeatures([f])
        from qgis.core import QgsProcessingException
        with self.assertRaises(QgsProcessingException):
            processing.run('geotini:encode', {'INPUT': xym, 'OUTPUT': 'memory:'})
        out = processing.run('geotini:encode', {'INPUT': xym, 'DROP_M': True, 'OUTPUT': 'memory:'})['OUTPUT']
        self.assertEqual(G.decode(next(out.getFeatures())['geotini'])['coordinates'], [[1, 2], [4, 5]])
        curve = QgsVectorLayer('CompoundCurve?crs=EPSG:4326', 'c', 'memory')
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromWkt('CompoundCurve (CircularString (0 0, 1 1, 2 0))'))
        curve.dataProvider().addFeatures([f])
        out = processing.run('geotini:encode', {'INPUT': curve, 'OUTPUT': 'memory:'})['OUTPUT']
        g = G.decode(next(out.getFeatures())['geotini'])
        self.assertEqual(g['type'], 'LineString')
        self.assertGreater(len(g['coordinates']), 10)
        with self.assertRaises(QgsProcessingException):
            processing.run('geotini:encode', {'INPUT': curve, 'SEGMENTIZE': False, 'OUTPUT': 'memory:'})
        # The field name must be new.
        with self.assertRaises(QgsProcessingException):
            processing.run('geotini:encode', {'INPUT': table(['x']), 'FIELD_NAME': 's', 'OUTPUT': 'memory:'})


@unittest.skipIf(not os.environ.get('GDAL_PYTHON_DRIVER_PATH'), 'the OGR driver is not on the path')
class OgrDriver(unittest.TestCase):
    """QGIS opens .geotini files through the OGR driver in integrations/gdal
    when it's on GDAL_PYTHON_DRIVER_PATH."""

    def test_open_a_geotini_file(self):
        from osgeo import gdal
        if int(gdal.VersionInfo()) < 3080000:
            # The 3.28 image has GDAL 3.4, which loads the driver but loses
            # some geometries on the way into QGIS.
            self.skipTest('GDAL %s is older than 3.8, the floor of the driver' % gdal.__version__)
        self.assertIsNotNone(gdal.GetDriverByName('GEOTINI'), gdal.__version__)
        cases = [c for c in load('decode.json') if c['kind'] == 'geometry' and not c.get('options')
                 and c['geometry']['type'] == 'Polygon' and dims(c['geometry']) == 2]
        tmp = tempfile.mkdtemp()
        try:
            path = os.path.join(tmp, 'polygons.geotini')
            with open(path, 'w') as f:
                f.write('#geotini crs=EPSG:4326\n' + '\n'.join(c['string'] for c in cases) + '\n')
            layer = QgsVectorLayer(path, 'polygons', 'ogr')
            self.assertTrue(layer.isValid())
            self.assertEqual(layer.dataProvider().storageType(), 'GEOTINI')
            self.assertEqual(QgsWkbTypes.displayString(layer.wkbType()), 'Polygon')
            self.assertEqual(layer.crs().authid(), 'EPSG:4326')
            self.assertEqual(layer.featureCount(), len(cases))
            got = dict((f['geotini'], f.geometry()) for f in layer.getFeatures())
            for c in cases:
                # QGIS's OGR provider closes an open ring as it reads it.
                g = close_rings(c['geometry']) if has_open_ring(c['geometry']) else c['geometry']
                self.assertEqual(bytes(got[c['string']].asWkb()), _wkb.dumps(g), c['string'])
            # And a CSV with a column of strings, through the GEOTINI: prefix.
            csv = os.path.join(tmp, 'places.csv')
            with open(csv, 'w') as f:
                f.write('name,shape\nberlin,DZqSC6hPP\n')
            layer = QgsVectorLayer('GEOTINI:%s|option:COLUMN=shape|option:CRS=EPSG:4326' % csv, 'places', 'ogr')
            self.assertTrue(layer.isValid())
            f = next(layer.getFeatures())
            self.assertEqual(f['name'], 'berlin')
            self.assertEqual(wkt(f.geometry()), 'Point (13.40495 52.52001)')
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


class Clipboard(unittest.TestCase):
    def test_copy_and_paste(self):
        merc = QgsVectorLayer('PolygonZ?crs=EPSG:3857', 'm', 'memory')
        f = QgsFeature()
        f.setGeometry(QgsGeometry.fromWkt('PolygonZ ((1492237 6894026 10, 1492337 6894026 10, '
                                          '1492337 6894126 12, 1492237 6894026 10))'))
        merc.dataProvider().addFeatures([f, QgsFeature()])
        strings = clipboard.copy_strings(merc, merc.getFeatures())
        self.assertEqual(len(strings), 1)
        g = G.decode(strings[0])
        self.assertEqual(g['type'], 'Polygon')
        self.assertEqual(len(g['coordinates'][0][0]), 3)
        # Paste into a layer of another CRS, with a bad line and a blank one.
        target = QgsVectorLayer('MultiPolygonZ?crs=EPSG:3857', 't', 'memory')
        feats, problems = clipboard.paste_features(target, strings[0] + '\n\n  not-a-string!\n')
        self.assertEqual(len(feats), 1)
        self.assertEqual(problems, [(3, 'refused: BAD_CHARACTER')])
        got = feats[0].geometry()
        self.assertEqual(QgsWkbTypes.displayString(got.wkbType()), 'MultiPolygonZ')
        self.assertAlmostEqual(got.vertexAt(1).x(), 1492337, 0)
        self.assertEqual(got.vertexAt(2).z(), 12)
        # Z dropped is said.
        flat = QgsVectorLayer('Polygon?crs=EPSG:3857', 'f', 'memory')
        feats, problems = clipboard.paste_features(flat, strings[0])
        self.assertEqual(len(feats), 1)
        self.assertEqual(problems, [(1, 'Z dropped: the layer has none')])
        lines = QgsVectorLayer('LineString?crs=EPSG:3857', 'l', 'memory')
        feats, problems = clipboard.paste_features(lines, strings[0])
        self.assertEqual(feats, [])
        self.assertEqual(len(problems), 1)


if __name__ == '__main__':
    # QGIS can crash while Python shuts down with plugin objects still
    # alive, so tidy up and leave with the tests' own result.
    program = unittest.main(exit=False, verbosity=2)
    tearDownModule()
    QgsProject.instance().clear()
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(0 if program.result.wasSuccessful() else 1)
