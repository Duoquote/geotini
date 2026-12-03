#!/usr/bin/env python3
"""geotini with DuckDB's spatial extension loaded.

    python src/duckdb/test/spatial.py --ext src/duckdb/build/release/geotini.duckdb_extension

INSTALL spatial needs the network the first time. Every geometry of the
decode vectors that DuckDB's GEOMETRY can hold goes from geotini into
spatial's functions and back: through ST_GeomFromWKB and ST_AsWKB, and as
a GEOMETRY both ways. Encoded again at the string's own precisions it must
be the same geometry, so the canonical strings (without a check) match.
Some spatial functions must also work on what geotini_decode_geometry
gives.
"""

import argparse
import os
import sys

import duckdb

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import run  # noqa: E402  (the vectors and the expected values)

SAME = "geotini_canonical(%s, p, zp, mpr, 'none')"
WANT = "geotini_canonical(s, p, zp, mpr, 'none', chk, ll, lp)"
DEC = 'chk, ll, lp'
CHECKS = [
    ('through ST_GeomFromWKB and ST_AsWKB',
     f'SELECT id FROM d WHERE depth <= 15 AND '
     f'{SAME % f"geotini_encode_wkb(ST_AsWKB(ST_GeomFromWKB(geotini_decode_wkb(s, {DEC}))), p, zp, mpr)"} '
     f'IS DISTINCT FROM {WANT}'),
    ('GEOMETRY from spatial into geotini_encode',
     f'SELECT id FROM d WHERE depth <= 15 AND '
     f'{SAME % f"geotini_encode(ST_GeomFromWKB(geotini_decode_wkb(s, {DEC})), p, zp, mpr)"} IS DISTINCT FROM {WANT}'),
    ('geotini_decode_geometry into ST_AsWKB',
     f'SELECT id FROM d WHERE depth <= 15 AND ST_AsWKB(geotini_decode_geometry(s, {DEC}))::BLOB IS DISTINCT FROM wkb'),
    ('ST_NPoints counts the positions',
     f'SELECT id FROM d WHERE depth <= 15 AND ST_NPoints(geotini_decode_geometry(s, {DEC})) IS DISTINCT FROM npoints'),
    ('ST_GeometryType is the type',
     f"SELECT id FROM d WHERE depth <= 15 AND ST_GeometryType(geotini_decode_geometry(s, {DEC}))::VARCHAR "
     f"IS DISTINCT FROM upper(gj::JSON->>'type')"),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ext', required=True)
    args = ap.parse_args()
    c = duckdb.connect(config={'allow_unsigned_extensions': 'true'})
    c.execute("LOAD '%s'" % os.path.abspath(args.ext).replace('\\', '/'))
    c.execute('INSTALL spatial')
    c.execute('LOAD spatial')
    print('duckdb %s, spatial %s' % (duckdb.__version__, c.execute(
        "SELECT extension_version FROM duckdb_extensions() WHERE extension_name = 'spatial'").fetchone()[0]))
    run.build(c, [])
    extra = []
    for i, k in enumerate(run.load('decode.json')):
        g = {'type': 'LineString', 'coordinates': run.swap(k['line'])} if k['kind'] == 'line' else k['geometry']
        extra.append((i, k['precision'], k.get('zPrecision', -1), k.get('mPrecision', -1),
                      sum(1 for _ in run.positions(g))))
    c.execute('CREATE TABLE extra(id INT, p INT, zp INT, mpr INT, npoints INT)')
    c.executemany('INSERT INTO extra VALUES (?, ?, ?, ?, ?)', extra)
    c.execute('CREATE TABLE d AS SELECT * FROM dec JOIN extra USING (id)')

    failures = []
    for label, sql in CHECKS:
        try:
            ids = [r[0] for r in c.execute(sql + ' ORDER BY id').fetchall()]
        except duckdb.Error as e:
            failures.append((label, str(e).splitlines()[0]))
            continue
        if ids:
            failures.append((label, '%d cases, the first ids %s' % (len(ids), ids[:5])))
    n = c.execute('SELECT count(*) FROM d WHERE depth <= 15').fetchone()[0]

    pt = "geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001,34.5]}', 5, 1)"
    values = [
        ("SELECT ST_AsText(geotini_decode_geometry('DZqSC6hPP'))", 'POINT (13.40495 52.52001)'),
        ("SELECT geotini_encode(ST_Point(13.40495, 52.52001))", 'DZqSC6hPP'),
        ("SELECT geotini_encode(ST_GeomFromText('POINT Z (13.40495 52.52001 34.5)'), 5, 1) = %s" % pt, True),
        ("SELECT ST_Intersects(geotini_decode_geometry('TKxjLqBqz8ABYgECRc8-ULQIUA'), ST_Point(0.0005, 0.0001))",
         True),
        # The polygon with a hole of SPEC.md section 20.3: 1e-6 minus the
        # hole's 2e-8.
        ("SELECT abs(ST_Area(geotini_decode_geometry('TKxjLqBqz8ABYgECRc8-ULQIUA')) - 9.8e-7) < 1e-18", True),
    ]
    for sql, want in values:
        try:
            got = c.execute(sql).fetchone()[0]
        except duckdb.Error as e:
            got = str(e).splitlines()[0]
        if got != want:
            failures.append(('values', '%s: %r, want %r' % (sql, got, want)))
    print('%d geometries through spatial' % n)
    for label, detail in failures:
        print('FAIL %s: %s' % (label, detail))
    if failures:
        sys.exit(1)
    print('every check passes')


if __name__ == '__main__':
    main()
