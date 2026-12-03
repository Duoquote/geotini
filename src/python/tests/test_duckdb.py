"""geotini.duckdb against DuckDB: the functions in SQL, on the vectors,
against the scalar Python ones, and with the spatial extension when it
loads."""

import json
import unittest

import geotini

from .adapters import by_settings, geometry_vectors, optional, same

duckdb = optional('duckdb')
gdb = optional('geotini.duckdb') if duckdb is not None and optional('pyarrow') is not None else None


def one(con, sql, params=()):
    """The one value a query gives."""
    return con.execute(sql, list(params)).fetchall()[0][0]


def _spatial(con):
    """True when the spatial extension loads (it may need a download)."""
    try:
        con.sql('INSTALL spatial')
        con.sql('LOAD spatial')
        return True
    except Exception:
        return False


@unittest.skipIf(gdb is None, 'DuckDB or pyarrow is not installed')
class DuckDB(unittest.TestCase):
    def test_vectors(self):
        from geotini import _wkb
        for key, strings in sorted(by_settings(geometry_vectors()).items(), key=repr):
            opts = dict(key)
            con = duckdb.connect()
            gdb.register(con, encode=dict(opts, favor='size'))
            con.execute('CREATE TABLE t (i INTEGER, s VARCHAR)')
            con.executemany('INSERT INTO t VALUES (?, ?)', [[i, s] for i, s in enumerate(strings)] + [[-1, None]])
            rows = con.sql('SELECT s, geotini_decode(s), geotini_decode_geojson(s), geotini_canonical(s), '
                           'geotini_encode(geotini_decode(s)), geotini_encode_geojson(geotini_decode_geojson(s)), '
                           'geotini_encode(geotini_decode_geojson(s)::BLOB) FROM t ORDER BY i').fetchall()
            self.assertEqual(rows[0][1:], (None,) * 6)
            for row in rows[1:]:
                s = row[0]
                self.assertEqual(row[1], _wkb.dumps(geotini.decode(s)), s)
                self.assertEqual(same(json.loads(row[2]), geotini.decode(s)), '', s)
                self.assertEqual(row[3:], (geotini.canonical(s),) * 4, s)

    def test_options(self):
        con = duckdb.connect()
        names = gdb.register(con, encode={'precision': 6, 'checksum': True}, decode={'checksum': True}, to=5)
        self.assertEqual(names, ['geotini_' + f for f in gdb.FUNCTIONS])
        s = one(con, '''SELECT geotini_encode('{"type": "Point", "coordinates": [13.404954, 52.520008]}')''')
        self.assertEqual(s, geotini.encode({'type': 'Point', 'coordinates': [13.404954, 52.520008]}, precision=6,
                                           checksum=True))
        self.assertEqual(one(con, 'SELECT geotini_canonical(?)', [s]), geotini.canonical(s, to=5))
        plain = geotini.encode({'type': 'Point', 'coordinates': [1, 2]})
        self.assertRaises(Exception, one, con, 'SELECT geotini_decode(?)', [plain])
        try:
            one(con, 'SELECT geotini_decode(?)', [plain])
        except Exception as e:
            self.assertTrue('CHECKSUM' in str(e), str(e))
        # Another set under another prefix; the same names again need replace.
        gdb.register(con, prefix='g5_')
        self.assertEqual(one(con, 'SELECT g5_decode_geojson(?)', [plain]),
                         '{"type":"Point","coordinates":[1.0,2.0]}')
        self.assertRaises(Exception, gdb.register, con)
        gdb.register(con, replace=True)
        self.assertRaises(TypeError, gdb.register, con, encode={'max_length': 3}, replace=True)
        self.assertRaises(ValueError, gdb.register, con, decode={'max_length': -1}, replace=True)
        self.assertRaises(ValueError, gdb.register, con, to=99, replace=True)

    def test_m(self):
        con = duckdb.connect()
        gdb.register(con)
        zm = geotini.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        self.assertEqual(one(con, 'SELECT geotini_encode(geotini_decode(?))', [zm]), zm)

    def test_builtin_geometry(self):
        # Where GEOMETRY is a built-in type whose BLOB is WKB (DuckDB 2.0
        # here), a cast is all it takes, both ways.
        con = duckdb.connect()
        try:
            wkb = one(con, "SELECT 'POINT (1 2)'::GEOMETRY::BLOB")
        except Exception:
            self.skipTest('no built-in GEOMETRY type')
        from geotini import _wkb
        if wkb != _wkb.dumps({'type': 'Point', 'coordinates': [1, 2]}):
            self.skipTest('GEOMETRY::BLOB is not WKB here')
        gdb.register(con)
        poly = geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]})
        self.assertEqual(one(con, 'SELECT geotini_encode(geotini_decode(?)::GEOMETRY::BLOB)', [poly]), poly)

    def test_spatial(self):
        con = duckdb.connect()
        if not _spatial(con):
            self.skipTest('the spatial extension did not load')
        gdb.register(con)
        poly = geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]})
        wkt = one(con, 'SELECT ST_AsText(ST_GeomFromWKB(geotini_decode(?)))', [poly])
        self.assertEqual(wkt, 'POLYGON ((0 0, 1 0, 1 1, 0 0))')
        back = one(con, "SELECT geotini_encode(ST_AsWKB(ST_GeomFromText('POLYGON ((0 0, 1 0, 1 1, 0 0))')))")
        self.assertEqual(back, poly)
        z = one(con, "SELECT geotini_encode(ST_AsWKB(ST_GeomFromText('POINT Z (1 2 3)')))")
        self.assertEqual(geotini.decode(z), {'type': 'Point', 'coordinates': [1.0, 2.0, 3.0]})


if __name__ == '__main__':
    unittest.main()
