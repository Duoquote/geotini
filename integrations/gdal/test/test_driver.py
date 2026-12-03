"""The GEOTINI OGR driver, in GDAL itself (run.sh): through the Python
bindings, ogrinfo and ogr2ogr, with the conformance vectors."""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from osgeo import gdal, ogr

gdal.UseExceptions()

DRIVER = os.environ['GDAL_PYTHON_DRIVER_PATH']
sys.path.insert(0, DRIVER)
import ogr2geotini  # noqa: E402
import ogr_geotini  # noqa: E402

G = ogr_geotini.geotini
W = ogr_geotini._wkb
VECTORS = os.environ['GEOTINI_VECTORS']
SQLITE_EXT = os.environ.get('GEOTINI_SQLITE_EXT')
VERSION = int(gdal.VersionInfo())
READ = {'checksum': 'CHECKSUM', 'maxLength': 'MAX_LENGTH', 'maxPositions': 'MAX_POSITIONS'}


def load(name):
    with open(os.path.join(VECTORS, name)) as f:
        return json.load(f)['cases']


def expected(case):
    if case['kind'] == 'geometry':
        return case['geometry']
    return {'type': 'LineString', 'coordinates': [[p[1], p[0]] + p[2:] for p in case['line']]}


def empty_point_in_multipoint(g):
    if g['type'] == 'GeometryCollection':
        return any(empty_point_in_multipoint(m) for m in g['geometries'])
    return g['type'] == 'MultiPoint' and any(not p for p in g['coordinates'])


def wkb(geom):
    return bytes(geom.ExportToIsoWkb(ogr.wkbNDR)) if geom is not None else None


def run(*args, **kw):
    env = dict(os.environ, **kw.pop('env', {}))
    r = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.PIPE, universal_newlines=True, env=env)
    if r.returncode != 0:
        raise AssertionError('%s failed:\n%s\n%s' % (' '.join(args), r.stdout, r.stderr))
    return r.stdout + r.stderr


def csv_rows(text):
    """The rows of CSV that ogr2ogr wrote to /vsistdout/."""
    import csv
    return list(csv.DictReader(text.splitlines()))


def features(path, **options):
    ds = gdal.OpenEx(path, gdal.OF_VECTOR, open_options=['%s=%s' % kv for kv in options.items()])
    lyr = ds.GetLayer(0)
    return ds, lyr, list(lyr)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def file(self, name, lines, header=None):
        path = os.path.join(self.tmp, name)
        with open(path, 'w', newline='\n') as f:
            if header:
                f.write(header + '\n')
            for s in lines:
                f.write(s + '\n')
        return path


class Driver(Base):
    def test_registered(self):
        d = gdal.GetDriverByName('GEOTINI')
        self.assertIsNotNone(d)
        self.assertEqual(d.GetMetadataItem('DMD_EXTENSIONS'), 'geotini')
        self.assertEqual(d.GetMetadataItem('DRIVER_LANGUAGE'), 'PYTHON')
        self.assertIn('GEOMETRY_TYPE', d.GetMetadataItem('DMD_OPENOPTIONLIST'))
        # Which geotini GDAL's copy of the driver runs.
        ds = gdal.OpenEx(self.file('v.geotini', ['DZqSC6hPP']), gdal.OF_VECTOR)
        codec = ds.GetMetadata_Dict()['GEOTINI_CODEC']
        if os.environ.get('GEOTINI_OGR_EXPECT'):
            self.assertTrue(codec.endswith(os.environ['GEOTINI_OGR_EXPECT']), codec)

    def test_every_vector_exactly(self):
        """All the decode vectors in one file, with no type scan: every
        geometry comes back as the same WKB, Z and M included."""
        cases = [c for c in load('decode.json') if not c.get('options')]
        path = self.file('all.geotini', [c['string'] for c in cases])
        ds, lyr, feats = features(path, GEOMETRY_TYPE='GEOMETRY')
        self.assertEqual(len(feats), len(cases))
        refused = 0
        for i, (f, c) in enumerate(zip(feats, cases)):
            g = expected(c)
            self.assertEqual(f.GetFID(), i + 1)  # the line number
            self.assertEqual(f.GetField('geotini'), c['string'])
            if empty_point_in_multipoint(g):
                self.assertEqual(f.GetField('geotini_error'), 'UNSUPPORTED_GEOMETRY')
                self.assertIsNone(f.GetGeometryRef())
                refused += 1
                continue
            self.assertIsNone(f.GetField('geotini_error'), c['string'])
            self.assertEqual(wkb(f.GetGeometryRef()), W.dumps(g), c['string'])
        self.assertEqual(refused, sum(1 for c in cases if empty_point_in_multipoint(expected(c))))
        self.assertGreater(len(cases) - refused, 4300)

    def test_types_from_the_strings(self):
        groups = {}
        for c in load('decode.json'):
            g = expected(c)
            if c.get('options') or empty_point_in_multipoint(g):
                continue
            groups.setdefault((g['type'], max(W._dim_of(g), 2)), []).append(c)
        for (t, d), cases in groups.items():
            path = self.file('%s%d.geotini' % (t, d), [c['string'] for c in cases])
            ds, lyr, feats = features(path)
            want = getattr(ogr, 'wkb' + t)
            if d >= 3:
                want = ogr.GT_SetZ(want)
            if d == 4:
                want = ogr.GT_SetM(want)
            self.assertEqual(lyr.GetGeomType(), want, (t, d))
            self.assertEqual(lyr.GetFeatureCount(), len(cases))
            for f, c in zip(feats, cases):
                self.assertEqual(wkb(f.GetGeometryRef()), W.dumps(expected(c)), c['string'])

    def test_mixed(self):
        p = G.encode({'type': 'Point', 'coordinates': [1, 2]})
        mp = G.encode({'type': 'MultiPoint', 'coordinates': [[1, 2], [3, 4]]})
        pz = G.encode({'type': 'Point', 'coordinates': [5, 6, 7]})
        line = G.encode({'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]})
        ds, lyr, feats = features(self.file('a.geotini', [p, mp, pz]))
        self.assertEqual(lyr.GetGeomType(), ogr.wkbMultiPoint25D)
        self.assertEqual([f.GetGeometryRef().ExportToIsoWkt() for f in feats],
                         ['MULTIPOINT Z ((1 2 0))', 'MULTIPOINT Z ((1 2 0),(3 4 0))', 'MULTIPOINT Z ((5 6 7))'])
        ds, lyr, feats = features(self.file('b.geotini', [p, line]))
        self.assertEqual(lyr.GetGeomType(), ogr.wkbUnknown)
        self.assertEqual([f.GetGeometryRef().ExportToIsoWkt() for f in feats], ['POINT (1 2)', 'LINESTRING (1 2,3 4)'])
        # A type given: no scan, nothing changed.
        ds, lyr, feats = features(self.file('c.geotini', [p, mp, pz]), GEOMETRY_TYPE='GEOMETRY')
        self.assertEqual([f.GetGeometryRef().ExportToIsoWkt() for f in feats],
                         ['POINT (1 2)', 'MULTIPOINT ((1 2),(3 4))', 'POINT Z (5 6 7)'])

    def test_refused(self):
        bad = [c for c in load('invalid.json') if c['kind'] == 'geometry' and not c.get('options')
               and c['string'] and '\n' not in c['string'] and '\r' not in c['string']
               and c['string'].strip() == c['string'] and not c['string'].startswith('#')]
        path = os.path.join(self.tmp, 'bad.geotini')
        with open(path, 'wb') as f:
            for c in bad:
                f.write(c['string'].encode('utf-8', 'surrogatepass') + b'\n')
        ds, lyr, feats = features(path)
        self.assertEqual(len(feats), len(bad))
        for f, c in zip(feats, bad):
            self.assertIsNone(f.GetGeometryRef())
            if c['code'] == 'BAD_CHARACTER' or all(ord(ch) < 128 for ch in c['string']):
                self.assertEqual(f.GetField('geotini_error'), c['code'], repr(c['string']))
        self.assertGreater(len(bad), 1800)

    def test_options(self):
        s = G.encode({'type': 'LineString', 'coordinates': [[i, i] for i in range(50)]}, checksum=True)
        plain = G.encode({'type': 'Point', 'coordinates': [1, 2]})
        path = self.file('o.geotini', [s, plain])
        ds, lyr, feats = features(path, CHECKSUM='YES', MAX_POSITIONS='10')
        self.assertEqual([f.GetField('geotini_error') for f in feats], ['LIMIT_EXCEEDED', 'CHECKSUM'])
        ds, lyr, feats = features(path, MAX_LENGTH='12')
        self.assertEqual([f.GetField('geotini_error') for f in feats], ['LIMIT_EXCEEDED', None])
        with self.assertRaises(RuntimeError):
            features(path, MAX_LENGTH='-1')

    def test_header_comments_and_blank_lines(self):
        path = os.path.join(self.tmp, 'h.geotini')
        with open(path, 'wb') as f:
            f.write(b'#geotini crs=EPSG:4326\r\nDZqSC6hPP\r\n\r\n# a comment\n  U6-EgwypdYOSOLEubRTJXU  \n')
        ds, lyr, feats = features(path)
        self.assertEqual(lyr.GetSpatialRef().GetAuthorityCode(None), '4326')
        self.assertEqual(lyr.GetName(), 'h')
        self.assertEqual([f.GetFID() for f in feats], [2, 5])
        self.assertEqual(feats[0].GetGeometryRef().ExportToIsoWkt(), 'POINT (13.40495 52.52001)')
        self.assertEqual(lyr.GetMetadata_Dict().get('GEOTINI_CRS'), 'EPSG:4326')
        # The open option wins over the header.
        ds, lyr, feats = features(path, CRS='EPSG:3857')
        self.assertEqual(lyr.GetSpatialRef().GetAuthorityCode(None), '3857')
        # No header, no CRS.
        ds, lyr, feats = features(self.file('n.geotini', ['DZqSC6hPP']))
        self.assertIsNone(lyr.GetSpatialRef())
        # checksum=required refuses a string without a check.
        checked = G.encode({'type': 'Point', 'coordinates': [1, 2]}, checksum=True)
        ds, lyr, feats = features(self.file('c.geotini', ['DZqSC6hPP', checked], '#geotini checksum=required'))
        self.assertEqual([f.GetField('geotini_error') for f in feats], ['CHECKSUM', None])
        # A header this reader doesn't know is refused, so nothing is read wrong.
        for header in ('#geotini order=latlng', '#geotini crs', '#geotini checksum=maybe', '#geotini crs=A crs=B',
                       '#geotini crs=NOT:A_CRS'):
            with self.assertRaises(RuntimeError, msg=header):
                features(self.file('x.geotini', ['DZqSC6hPP'], header))
        # '#geotinix' isn't a header: it's a comment.
        ds, lyr, feats = features(self.file('y.geotini', ['DZqSC6hPP'], '#geotinix crs=EPSG:4326'))
        self.assertIsNone(lyr.GetSpatialRef())
        self.assertEqual(len(feats), 1)

    def test_parse_header(self):
        self.assertEqual(ogr_geotini.parse_header('#geotini'), {})
        self.assertEqual(ogr_geotini.parse_header('#geotini  crs=OGC:CRS84   checksum=required'),
                         {'crs': 'OGC:CRS84', 'checksum': 'required'})
        self.assertRaises(ValueError, ogr_geotini.parse_header, '#geotini crs=')

    def test_read_only(self):
        path = self.file('r.geotini', ['DZqSC6hPP'])
        with self.assertRaises(RuntimeError):
            gdal.OpenEx(path, gdal.OF_VECTOR | gdal.OF_UPDATE, allowed_drivers=['GEOTINI'])


class Source(Base):
    def test_csv(self):
        csv = os.path.join(self.tmp, 'places.csv')
        with open(csv, 'w') as f:
            f.write('id,name,shape\n1,berlin,DZqSC6hPP\n2,"prague, old town",U6-EgwypdYOSOLEubRTJXU\n3,none,\n4,bad,x!\n')
        ds, lyr, feats = features('GEOTINI:' + csv, COLUMN='shape', CRS='EPSG:4326')
        self.assertEqual(lyr.GetName(), 'places')
        self.assertEqual(lyr.GetSpatialRef().GetAuthorityCode(None), '4326')
        self.assertEqual(ogr.GeometryTypeToName(lyr.GetGeomType()), ogr.GeometryTypeToName(ogr.wkbUnknown))
        self.assertEqual([f.GetField('name') for f in feats], ['berlin', 'prague, old town', 'none', 'bad'])
        self.assertEqual([f.GetField('geotini_error') for f in feats], [None, None, None, 'BAD_CHARACTER'])
        self.assertEqual([f.GetGeometryRef().ExportToIsoWkt() if f.GetGeometryRef() else None for f in feats][:3],
                         ['POINT (13.40495 52.52001)', 'POLYGON ((14.42267 50.085635,14.422729 50.085679,'
                          '14.42269 50.085718,14.422664 50.085719,14.422621 50.085681,14.42267 50.085635))', None])
        with self.assertRaises(RuntimeError):
            features('GEOTINI:' + csv)  # no column named geotini
        with self.assertRaises(RuntimeError):
            features('GEOTINI:' + csv, COLUMN='id', LAYER='nope')

    def test_geopackage_with_fields(self):
        path = os.path.join(self.tmp, 't.gpkg')
        ds = ogr.GetDriverByName('GPKG').CreateDataSource(path)
        lyr = ds.CreateLayer('parcels', None, ogr.wkbPoint)
        for name, t in (('geotini', ogr.OFTString), ('n', ogr.OFTInteger), ('big', ogr.OFTInteger64),
                        ('area', ogr.OFTReal), ('day', ogr.OFTDate), ('blob', ogr.OFTBinary)):
            lyr.CreateField(ogr.FieldDefn(name, t))
        ok = ogr.FieldDefn('ok', ogr.OFTInteger)
        ok.SetSubType(ogr.OFSTBoolean)
        lyr.CreateField(ok)
        zm = G.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        for i, s in enumerate(['DZqSC6hPP', zm]):
            f = ogr.Feature(lyr.GetLayerDefn())
            f.SetField('geotini', s)
            f.SetField('n', i)
            f.SetField('big', 2 ** 40 + i)
            f.SetField('area', 1.5 * i)
            f.SetField('day', '2026/12/0%d' % (i + 1))
            f.SetFieldBinaryFromHexString('blob', '00ff%02x' % i)
            f.SetField('ok', i)
            f.SetGeometry(ogr.CreateGeometryFromWkt('POINT (0 0)'))
            lyr.CreateFeature(f)
        ds = None
        ds, lyr, feats = features('GEOTINI:' + path, LAYER='parcels')
        defn = lyr.GetLayerDefn()
        self.assertEqual([defn.GetFieldDefn(i).GetName() for i in range(defn.GetFieldCount())],
                         ['geotini', 'n', 'big', 'area', 'day', 'blob', 'ok', 'geotini_error'])
        self.assertEqual(defn.GetFieldDefn(2).GetType(), ogr.OFTInteger64)
        self.assertEqual(defn.GetFieldDefn(4).GetType(), ogr.OFTDate)
        self.assertEqual(defn.GetFieldDefn(6).GetSubType(), ogr.OFSTBoolean)
        self.assertEqual(defn.GetGeomFieldCount(), 1)
        # A Point and a LineString ZM: any type, with Z and M.
        self.assertEqual(lyr.GetGeomType(), ogr.GT_SetM(ogr.GT_SetZ(ogr.wkbUnknown)))
        f = feats[1]
        self.assertEqual((f.GetField('n'), f.GetField('big'), f.GetField('area'), f.GetField('ok')),
                         (1, 2 ** 40 + 1, 1.5, 1))
        self.assertEqual(f.GetFieldAsString('day'), '2026/12/02')
        self.assertEqual(f.GetFieldAsBinary('blob'), b'\x00\xff\x01')
        # The source's own geometry is replaced by the decoded one.
        self.assertEqual(f.GetGeometryRef().ExportToIsoWkt(), 'LINESTRING ZM (1 2 3 4,5 6 7 8)')
        self.assertEqual(feats[0].GetGeometryRef().ExportToIsoWkt(), 'POINT ZM (13.40495 52.52001 0 0)')


class Tools(Base):
    def test_ogrinfo(self):
        path = self.file('a.geotini', ['DZqSC6hPP'], '#geotini crs=EPSG:4326')
        out = run('ogrinfo', '-al', '-so', path)
        self.assertIn("using driver `GEOTINI'", out)
        self.assertIn('Geometry: Point', out)
        self.assertIn('Feature Count: 1', out)
        out = run('ogrinfo', '--format', 'GEOTINI')
        self.assertIn('Supports: Vector', out)

    def test_round_trip_with_ogr2ogr(self):
        """.geotini -> ogr2ogr -> GeoPackage -> ogr2geotini.py: the file holds
        the exact geometries, and writing them again at each string's own
        settings with favor='size' gives the canonical strings."""
        groups = {}
        for c in load('decode.json'):
            g = expected(c)
            if c.get('options') or empty_point_in_multipoint(g):
                continue
            groups.setdefault((g['type'], max(W._dim_of(g), 2)), []).append(c)
        checked = 0
        for (t, d), cases in sorted(groups.items()):
            src = self.file('%s%d.geotini' % (t, d), [c['string'] for c in cases], '#geotini crs=EPSG:4326')
            gpkg = os.path.join(self.tmp, '%s%d.gpkg' % (t, d))
            run('ogr2ogr', '-f', 'GPKG', '-preserve_fid', gpkg, src)
            ds = gdal.OpenEx(gpkg, gdal.OF_VECTOR)
            lyr = ds.GetLayer(0)
            self.assertEqual(lyr.GetSpatialRef().GetAuthorityCode(None), '4326')
            by_line = dict((i + 2, c) for i, c in enumerate(cases))
            for f in lyr:
                self.assertEqual(wkb(f.GetGeometryRef()), W.dumps(expected(by_line[f.GetFID()])))
            ds = None
            settings = {}
            for line, c in by_line.items():
                p = c['precision']
                settings.setdefault((p, c.get('zPrecision', p), c.get('mPrecision', p)), []).append(line)
            for (p, zp, mp), lines in sorted(settings.items()):
                out = os.path.join(self.tmp, 'again.geotini')
                ogr2geotini.write(gpkg, out, where='fid IN (%s)' % ','.join(map(str, lines)), precision=p,
                                  z_precision=zp, m_precision=mp, favor='size', keep_crs=True)
                with open(out) as f:
                    got = f.read().splitlines()
                self.assertEqual(got[0], '#geotini crs=EPSG:4326')
                want = [G.canonical(by_line[n]['string'], to={'precision': p, 'z_precision': zp, 'm_precision': mp})
                        for n in sorted(lines)]
                self.assertEqual(got[1:], want)
                checked += len(lines)
        self.assertGreater(checked, 4300)

    def test_cache(self):
        """GEOTINI_OGR_CACHE_MB=0 decodes each string again when it's read:
        the same features either way."""
        p = G.encode({'type': 'Point', 'coordinates': [1, 2]})
        lines = [c['string'] for c in load('decode.json') if c['kind'] == 'geometry' and not c.get('options')
                 and c['geometry']['type'] in ('Point', 'MultiPoint')] + [p, 'x!']
        path = self.file('c.geotini', lines)
        a = run('ogrinfo', '-al', '-q', path)
        b = run('ogrinfo', '-al', '-q', path, env={'GEOTINI_OGR_CACHE_MB': '0'})
        self.assertEqual(a, b)
        self.assertIn('MULTIPOINT', a)

    def test_ogr2geotini(self):
        gpkg = os.path.join(self.tmp, 'm.gpkg')
        ds = ogr.GetDriverByName('GPKG').CreateDataSource(gpkg)
        from osgeo import osr
        srs = osr.SpatialReference()
        srs.ImportFromEPSG(3857)
        lyr = ds.CreateLayer('m', srs, ogr.wkbUnknown)
        for w in ('POINT (1492237.7 6894026.4)', None, 'CIRCULARSTRING (0 0,1 1,2 0)', 'LINESTRING M (1 2 3,4 5 6)'):
            f = ogr.Feature(lyr.GetLayerDefn())
            if w:
                f.SetGeometry(ogr.CreateGeometryFromWkt(w))
            lyr.CreateFeature(f)
        ds = None
        out = os.path.join(self.tmp, 'm.geotini')
        with self.assertRaises(SystemExit):  # XYM needs --drop-m
            ogr2geotini.write(gpkg, out)
        n, skipped = ogr2geotini.write(gpkg, out, drop_m=True, checksum='full')
        self.assertEqual((n, skipped), (3, 1))
        with open(out) as f:
            lines = f.read().splitlines()
        self.assertEqual(lines[0], '#geotini crs=EPSG:4326 checksum=required')
        lng, lat = G.decode(lines[1], checksum=True)['coordinates']
        self.assertEqual((round(lng, 3), round(lat, 3)), (13.405, 52.516))
        self.assertEqual(G.decode(lines[2], checksum=True)['type'], 'LineString')
        # Through the driver, which now requires the check.
        ds, lyr, feats = features(out)
        self.assertEqual([f.GetField('geotini_error') for f in feats], [None, None, None])
        out2 = os.path.join(self.tmp, 'k.geotini')
        run(sys.executable, os.path.join(DRIVER, 'ogr2geotini.py'), gpkg, out2, '--keep-crs', '--drop-m',
            '--precision', '1')
        with open(out2) as f:
            lines = f.read().splitlines()
        self.assertEqual(lines[0], '#geotini crs=EPSG:3857')
        self.assertEqual(G.decode(lines[1])['coordinates'], [1492237.7, 6894026.4])


@unittest.skipIf(not SQLITE_EXT, 'GEOTINI_SQLITE_EXT is not set')
class SqlRoute(Base):
    """The SQLite extension in GDAL's SQL: OGR_SQLITE_LOAD_EXTENSIONS loads
    it into the SQLite dialect and into GeoPackage connections."""

    def env(self):
        return {'OGR_SQLITE_LOAD_EXTENSIONS': SQLITE_EXT}

    def test_decode_from_csv_and_geopackage(self):
        cases = [c for c in load('decode.json') if c['kind'] == 'geometry' and not c.get('options')]
        by_dims = {}
        for i, c in enumerate(cases):
            by_dims.setdefault(max(W._dim_of(c['geometry']), 2), []).append(i)
        csv = os.path.join(self.tmp, 's.csv')
        with open(csv, 'w') as f:
            f.write('n,s,p,zp,mp\n')
            for i, c in enumerate(cases):
                p = c['precision']
                f.write('%d,%s,%d,%d,%d\n' % (i, c['string'], p, c.get('zPrecision', p), c.get('mPrecision', p)))
        gpkg = os.path.join(self.tmp, 's.gpkg')
        run('ogr2ogr', '-f', 'GPKG', gpkg, csv, '-nln', 's', '-oo', 'AUTODETECT_TYPE=YES')
        for d, idx in sorted(by_dims.items()):
            dim = {2: 'XY', 3: 'XYZ', 4: 'XYZM'}[d]
            where = 'n IN (%s)' % ','.join(map(str, idx))
            # A GeoPackage's own SQL: geometries as GeoPackage blobs.
            out = os.path.join(self.tmp, 'g%d.gpkg' % d)
            run('ogr2ogr', '-f', 'GPKG', out, gpkg, '-nln', 'g', '-nlt', 'GEOMETRY', '-dim', dim, '-sql',
                'SELECT n, p, zp, mp, geotini_decode_gpkg(s, 4326) AS geom FROM s WHERE %s' % where, env=self.env())
            ds = gdal.OpenEx(out, gdal.OF_VECTOR)
            got = dict((f.GetField('n'), wkb(f.GetGeometryRef())) for f in ds.GetLayer(0))
            ds = None
            self.assertEqual(len(got), len(idx))
            for i in idx:
                g = cases[i]['geometry']
                if empty_point_in_multipoint(g):
                    continue  # OGR has no empty Point in a MultiPoint
                self.assertEqual(got[i], W.dumps(g), cases[i]['string'])
            # Encoding them back in the same SQL, at each string's own
            # precisions, gives the canonical strings.
            res = run('ogr2ogr', '-f', 'CSV', '/vsistdout/', out, '-sql',
                      "SELECT n, geotini_encode_gpkg(geom, p, zp, mp, NULL, 'size') AS s FROM g", env=self.env())
            rows = dict((r['n'], r['s']) for r in csv_rows(res))
            for i in idx:
                g = cases[i]['geometry']
                if empty_point_in_multipoint(g):
                    continue
                self.assertEqual(rows[str(i)], G.canonical(cases[i]['string'], to={
                    'precision': cases[i]['precision'], 'z_precision': cases[i].get('zPrecision', cases[i]['precision']),
                    'm_precision': cases[i].get('mPrecision', cases[i]['precision'])}), cases[i]['string'])

    def test_any_source_through_the_sqlite_dialect(self):
        # A CSV source: the strings to geometries, refused ones left without.
        csv = os.path.join(self.tmp, 'b.csv')
        zm = G.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        with open(csv, 'w') as f:
            f.write('id,name,geotini\n1,berlin,DZqSC6hPP\n2,zm,%s\n3,bad,x\n' % zm)
        out = os.path.join(self.tmp, 'b.gpkg')
        run('ogr2ogr', '-f', 'GPKG', out, csv, '-nln', 'b', '-nlt', 'GEOMETRY', '-dim', 'XYZM', '-dialect', 'SQLite',
            '-sql', 'SELECT id, name, geotini_error(geotini) AS error, CASE WHEN geotini_error(geotini) IS NULL '
                    'THEN geotini_decode_spatialite(geotini, 4326) END AS geom FROM b', env=self.env())
        ds = gdal.OpenEx(out, gdal.OF_VECTOR)
        feats = list(ds.GetLayer(0))
        self.assertEqual([f.GetField('error') for f in feats], [None, None, 'TRUNCATED'])
        self.assertEqual(feats[1].GetGeometryRef().ExportToIsoWkt(), 'LINESTRING ZM (1 2 3 4,5 6 7 8)')
        self.assertIsNone(feats[2].GetGeometryRef())
        ds = None
        # Any other source, FlatGeobuf here, through the SQLite dialect's
        # SpatiaLite blobs.
        fgb = os.path.join(self.tmp, 'b.fgb')
        run('ogr2ogr', '-f', 'FlatGeobuf', fgb, out, '-where', 'error IS NULL')
        res = run('ogr2ogr', '-f', 'CSV', '/vsistdout/', fgb, '-dialect', 'SQLite', '-sql',
                  'SELECT name, geotini_encode_spatialite(geometry, 5, 5, 5) AS s FROM b', env=self.env())
        rows = dict((r['name'], r['s']) for r in csv_rows(res))
        # -dim XYZM above gave the point a Z and an M of 0.
        self.assertEqual(G.decode(rows['berlin'])['coordinates'], [13.40495, 52.52001, 0, 0])
        self.assertEqual(G.decode(rows['zm'])['coordinates'], [[1, 2, 3, 4], [5, 6, 7, 8]])


if __name__ == '__main__':
    unittest.main(verbosity=2)
