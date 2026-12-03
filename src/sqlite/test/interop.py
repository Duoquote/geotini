#!/usr/bin/env python3
"""geotini against SpatiaLite and GDAL, the two tools that read and write
SQLite geometry blobs.

    python src/sqlite/test/interop.py --ext dist/geotini [--spatialite mod_spatialite] [--gdal]

SpatiaLite (--spatialite, the module to load): every decode vector that a
SpatiaLite blob can hold goes from geotini into SpatiaLite's functions and
back. geotini_decode_spatialite's blob must be one SpatiaLite reads as the
same geometry: its WKB (AsBinary, AsEWKB for Z and M) encodes to the same
canonical string. The other way, blobs SpatiaLite makes from WKB
(GeomFromWKB) and from GeoPackage blobs (GeomFromGPB) must encode to it
too, and AsGPB of a geotini blob must read back as the same geometry.

GDAL (--gdal, needs ogr2ogr on PATH): geotini_decode_gpkg writes the
geometries into GeoPackage layers that ogr2ogr made, ogr2ogr copies them
into a new GeoPackage, where GDAL wrote every blob itself, and geotini
reads those back. Every geometry must survive both ways exactly, Z
included. M isn't tested here, since GDAL's GeoJSON input can't declare
it; the SpatiaLite part covers M.
"""

import argparse
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import run  # noqa: E402  (the vectors and the expected values)


def cases():
    """Every decode vector's geometry, with the string's own precisions."""
    out = []
    for i, k in enumerate(run.load('decode.json')):
        g = {'type': 'LineString', 'coordinates': run.swap(k['line'])} if k['kind'] == 'line' else k['geometry']
        d = 2 + ('zPrecision' in k) + ('mPrecision' in k)
        o = k.get('options') or {}
        out.append((i, k['string'], g, d, k['precision'], k.get('zPrecision'), k.get('mPrecision'),
                    1 if o.get('checksum') else None, o.get('maxLength'), o.get('maxPositions')))
    return out


# The canonical string without a check, at the string's own precisions: the
# same for two geotini strings exactly when their geometries are the same.
KEY = "geotini_canonical(%s, p, zp, mp, 'none')"
WANT = "geotini_canonical(s, p, zp, mp, 'none', chk, ll, lp)"


def connect(path, ext, spatialite=None):
    db = sqlite3.connect(path)
    db.enable_load_extension(True)
    if spatialite:
        db.load_extension(spatialite)
    db.load_extension(ext)
    return db


def spatialite_part(ext, module, failures):
    db = connect(':memory:', ext, module)
    print('SpatiaLite %s on SQLite %s' % db.execute('SELECT spatialite_version(), sqlite_version()').fetchone())
    db.execute('CREATE TABLE c(id INT, s TEXT, p INT, zp INT, mp INT, chk INT, ll INT, lp INT, d INT, np INT)')
    n = 0
    for i, s, g, d, p, zp, mp, chk, ll, lp in cases():
        if run.spatialite_ok(g):
            db.execute('INSERT INTO c VALUES (?,?,?,?,?,?,?,?,?,?)',
                       (i, s, p, zp, mp, chk, ll, lp, d, sum(1 for _ in run.positions(g))))
            n += 1
    dec = 'chk, ll, lp'
    blob = f'geotini_decode_spatialite(s, 4326, {dec})'
    checks = [
        # SpatiaLite reads the blob: its point count and SRID.
        ('ST_NPoints of geotini_decode_spatialite', f'SELECT id FROM c WHERE ST_NPoints({blob}) IS NOT np'),
        ('ST_SRID of geotini_decode_spatialite', f'SELECT id FROM c WHERE ST_SRID({blob}) IS NOT 4326'),
        ('ST_IsEmpty of geotini_decode_spatialite', f'SELECT id FROM c WHERE ST_IsEmpty({blob}) IS NOT 0'),
        # ... and writes the same geometry out again as WKB. AsBinary is 2D
        # only; AsEWKB, hex text, keeps Z and M.
        ('AsBinary of geotini_decode_spatialite, 2D',
         f"SELECT id FROM c WHERE d = 2 AND {KEY % f'geotini_encode_wkb(AsBinary({blob}), p, zp, mp)'} IS NOT {WANT}"),
        ('AsEWKB of geotini_decode_spatialite',
         f"SELECT id FROM c WHERE {KEY % f'geotini_encode_wkb(unhex(AsEWKB({blob})), p, zp, mp)'} IS NOT {WANT}"),
        # Blobs SpatiaLite made itself.
        ('geotini_encode_spatialite of GeomFromWKB',
         f"SELECT id FROM c WHERE {KEY % f'geotini_encode_spatialite(GeomFromWKB(geotini_decode_wkb(s, {dec}), 4326), p, zp, mp)'} IS NOT {WANT}"),
        ('geotini_encode_spatialite of GeomFromGPB',
         f"SELECT id FROM c WHERE {KEY % f'geotini_encode_spatialite(GeomFromGPB(geotini_decode_gpkg(s, 4326, {dec})), p, zp, mp)'} IS NOT {WANT}"),
        ('geotini_encode_gpkg of AsGPB',
         f"SELECT id FROM c WHERE {KEY % f'geotini_encode_gpkg(AsGPB({blob}), p, zp, mp)'} IS NOT {WANT}"),
    ]
    for label, sql in checks:
        try:
            ids = [r[0] for r in db.execute(sql)]
        except sqlite3.Error as e:
            failures.append((label, str(e)))
            continue
        if ids:
            failures.append((label, '%d of %d cases, the first ids %s' % (len(ids), n, ids[:5])))
    print('%d geometries through SpatiaLite' % n)


def gdal_part(ext, failures):
    version = subprocess.run(['ogr2ogr', '--version'], capture_output=True, text=True).stdout.strip()
    print(version)
    tmp = tempfile.mkdtemp()
    try:
        seed = os.path.join(tmp, 'seed.geojson')
        with open(seed, 'w') as f:
            json.dump({'type': 'FeatureCollection', 'features': [
                {'type': 'Feature', 'properties': {'case_id': -1}, 'geometry': {'type': 'Point', 'coordinates': [0, 0]}}]}, f)
        src = os.path.join(tmp, 'src.gpkg')
        # A layer for 2D and one for Z, without the R-tree, whose triggers
        # call GDAL's own SQL functions.
        for layer, nlt, update in (('xy', 'GEOMETRY', []), ('xyz', 'GEOMETRYZ', ['-update'])):
            subprocess.run(['ogr2ogr', '-f', 'GPKG', *update, '-nln', layer, '-nlt', nlt, '-lco', 'SPATIAL_INDEX=NO',
                            src, seed], check=True)
        db = connect(src, ext)
        ids = {}
        for i, s, g, d, p, zp, mp, chk, ll, lp in cases():
            if d == 4:
                continue
            layer = 'xy' if d == 2 else 'xyz'
            db.execute('INSERT INTO %s(geom, case_id) VALUES (geotini_decode_gpkg(?, 4326, ?, ?, ?), ?)' % layer,
                       (s, chk, ll, lp, i))
            ids[i] = (s, p, zp, mp, chk, ll, lp)
        db.commit()
        db.close()
        out = os.path.join(tmp, 'out.gpkg')
        r = subprocess.run(['ogr2ogr', '-f', 'GPKG', out, src], capture_output=True, text=True)
        if r.returncode != 0:
            failures.append(('ogr2ogr', r.stderr[-2000:]))
            return
        if 'ERROR' in r.stderr:
            failures.append(('ogr2ogr warned', r.stderr[-2000:]))
        db = connect(out, ext)
        seen = 0
        for layer in ('xy', 'xyz'):
            for case_id, got in db.execute(
                    'SELECT case_id, geom FROM %s WHERE case_id >= 0' % layer).fetchall():
                s, p, zp, mp, chk, ll, lp = ids[case_id]
                a = db.execute("SELECT geotini_canonical(geotini_encode_gpkg(?, ?, ?, ?), ?, ?, ?, 'none')",
                               (got, p, zp, mp, p, zp, mp)).fetchone()[0]
                b = db.execute("SELECT geotini_canonical(?, ?, ?, ?, 'none', ?, ?, ?)",
                               (s, p, zp, mp, chk, ll, lp)).fetchone()[0]
                seen += 1
                if a != b:
                    failures.append(('GDAL round trip', 'case %d: %s, want %s' % (case_id, a, b)))
        if seen != len(ids):
            failures.append(('GDAL round trip', '%d geometries came back of %d' % (seen, len(ids))))
        print('%d geometries through GDAL' % seen)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ext', required=True)
    ap.add_argument('--spatialite', help='the SpatiaLite module to load, such as mod_spatialite')
    ap.add_argument('--gdal', action='store_true')
    args = ap.parse_args()
    failures = []
    if args.spatialite:
        spatialite_part(args.ext, args.spatialite, failures)
    if args.gdal:
        gdal_part(args.ext, failures)
    for label, detail in failures[:40]:
        print('FAIL %s: %s' % (label, detail))
    if failures:
        sys.exit(1)
    print('every check passes')


if __name__ == '__main__':
    main()
