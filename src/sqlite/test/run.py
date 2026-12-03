#!/usr/bin/env python3
"""Every conformance vector, and random cases from the JavaScript package,
through the SQL API of the SQLite extension.

    python src/sqlite/test/run.py --ext dist/geotini
    python src/sqlite/test/run.py --ext dist/geotini --cli sqlite3
    python src/sqlite/test/run.py --ext dist/geotini --jsdiff 1500 --seed 7

The cases go into a database first, with what each function must return,
built here in Python from the vectors: GeoJSON text with the numbers as
JavaScript writes them, little-endian ISO WKB, GeoPackage and SpatiaLite
blobs. The checks are then plain SQL, so they run the same through
Python's sqlite3 module and through the sqlite3 shell (--cli), which is
how an old SQLite gets tested. Each check returns the cases that fail.

Through Python's module the errors get checked too, one statement each:
every invalid string must raise its code from every decoder, and the
options must be refused with theirs. The shell can't catch an error inside
a query, so there it only runs a few statements that must fail.

--jsdiff N runs test/jsdiff.mjs with Node for N random geometries: their
canonical strings, the strings of the JavaScript default encoder, and
damaged copies of both with random decoder options, compared with what the
JavaScript package gives for each.
"""

import argparse
import json
import math
import os
import re
import sqlite3
import struct
import subprocess
import sys
import tempfile
from decimal import Decimal

HERE = os.path.dirname(os.path.abspath(__file__))
VECTORS = os.path.join(HERE, '..', '..', '..', 'vectors')

# ---------------------------------------------------------------- expected values


def js_num(x):
    """A double as JavaScript's JSON.stringify writes it."""
    x = float(x)
    if x == 0:
        return '0'
    sign, digits, exp = Decimal(repr(abs(x))).normalize().as_tuple()
    d = ''.join(map(str, digits))
    k, n = len(d), exp + len(d)
    s = '-' if x < 0 else ''
    if k <= n <= 21:
        return s + d + '0' * (n - k)
    if 0 < n <= 21:
        return s + d[:n] + '.' + d[n:]
    if -6 < n <= 0:
        return s + '0.' + '0' * -n + d
    e = n - 1
    return s + d[0] + ('.' + d[1:] if k > 1 else '') + 'e' + ('-' if e < 0 else '+') + str(abs(e))


def nested(c):
    return '[' + ','.join(nested(x) for x in c) + ']' if isinstance(c, list) else js_num(c)


def geojson(g):
    """GeoJSON text as the extension writes it: no spaces, type first."""
    if g['type'] == 'GeometryCollection':
        return '{"type":"GeometryCollection","geometries":[' + ','.join(geojson(m) for m in g['geometries']) + ']}'
    return '{"type":"%s","coordinates":%s}' % (g['type'], nested(g['coordinates']))


def positions(g):
    t = g['type']
    if t == 'GeometryCollection':
        for m in g['geometries']:
            yield from positions(m)
        return
    c = g['coordinates']
    if t == 'Point':
        if c:
            yield c
    elif t in ('MultiPoint', 'LineString'):
        yield from c
    elif t in ('MultiLineString', 'Polygon'):
        for r in c:
            yield from r
    else:
        for p in c:
            for r in p:
                yield from r


def dim_of(g):
    for p in positions(g):
        return len(p)
    return 2


def wkb(g, d):
    """Little-endian ISO WKB, every part with dimension d."""
    add = {2: 0, 3: 1000, 4: 3000}[d]
    out = bytearray()
    f = '<%dd' % d

    def head(t):
        out.extend(struct.pack('<BI', 1, t + add))

    def seq(c):
        out.extend(struct.pack('<I', len(c)))
        for p in c:
            out.extend(struct.pack(f, *p))

    def rings(r):
        out.extend(struct.pack('<I', len(r)))
        for c in r:
            seq(c)

    def put(g):
        t, c = g['type'], g.get('coordinates')
        if t == 'Point':
            head(1)
            out.extend(struct.pack(f, *(c if c else [math.nan] * d)))
        elif t == 'LineString':
            head(2)
            seq(c)
        elif t == 'Polygon':
            head(3)
            rings(c)
        elif t == 'MultiPoint':
            head(4)
            out.extend(struct.pack('<I', len(c)))
            for p in c:
                head(1)
                out.extend(struct.pack(f, *p))
        elif t == 'MultiLineString':
            head(5)
            out.extend(struct.pack('<I', len(c)))
            for l in c:
                head(2)
                seq(l)
        elif t == 'MultiPolygon':
            head(6)
            out.extend(struct.pack('<I', len(c)))
            for p in c:
                head(3)
                rings(p)
        else:
            head(7)
            out.extend(struct.pack('<I', len(g['geometries'])))
            for m in g['geometries']:
                put(m)

    put(g)
    return bytes(out)


def gpkg(g, d, srs_id=4326):
    """A GeoPackage geometry blob: no envelope for a Point or an empty
    geometry, XY for 2D, XYZ with Z (GDAL's choice)."""
    ps = list(positions(g))
    env = 0 if not ps or g['type'] == 'Point' else 1 if d == 2 else 2
    out = bytearray(b'GP')
    out.extend(bytes([0, 1 | env << 1 | (0 if ps else 0x10)]))
    out.extend(struct.pack('<i', srs_id))
    for i in range((0, 2, 3)[env]):
        out.extend(struct.pack('<dd', min(p[i] for p in ps), max(p[i] for p in ps)))
    return bytes(out) + wkb(g, d)


def spatialite_ok(g):
    """Whether SpatiaLite can hold g: no empties, nothing but points, lines
    and polygons in a collection."""
    t, c = g['type'], g.get('coordinates')
    if t == 'Point':
        return bool(c)
    if t in ('LineString', 'MultiPoint'):
        return bool(c)
    if t == 'Polygon':
        return bool(c) and all(c)
    if t == 'MultiLineString':
        return bool(c) and all(c)
    if t == 'MultiPolygon':
        return bool(c) and all(p and all(p) for p in c)
    return bool(g['geometries']) and all(
        m['type'] in ('Point', 'LineString', 'Polygon') and spatialite_ok(m) for m in g['geometries'])


def spatialite(g, d, srid=4326):
    """A little-endian SpatiaLite blob, for a geometry spatialite_ok takes."""
    add = {2: 0, 3: 1000, 4: 3000}[d]
    ps = list(positions(g))
    f = '<%dd' % d
    out = bytearray(b'\x00\x01')
    out.extend(struct.pack('<i', srid))
    out.extend(struct.pack('<4d', min(p[0] for p in ps), min(p[1] for p in ps),
                           max(p[0] for p in ps), max(p[1] for p in ps)))
    out.append(0x7c)
    types = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon',
             'GeometryCollection']

    def body(t, c):
        if t == 'Point':
            out.extend(struct.pack(f, *c))
        elif t == 'LineString':
            out.extend(struct.pack('<I', len(c)))
            for p in c:
                out.extend(struct.pack(f, *p))
        else:
            out.extend(struct.pack('<I', len(c)))
            for r in c:
                body('LineString', r)

    def entity(t, c):
        out.append(0x69)
        out.extend(struct.pack('<I', types.index(t) + 1 + add))
        body(t, c)

    t = g['type']
    out.extend(struct.pack('<I', types.index(t) + 1 + add))
    if t in ('Point', 'LineString', 'Polygon'):
        body(t, g['coordinates'])
    elif t == 'GeometryCollection':
        out.extend(struct.pack('<I', len(g['geometries'])))
        for m in g['geometries']:
            entity(m['type'], m['coordinates'])
    else:
        part = {'MultiPoint': 'Point', 'MultiLineString': 'LineString', 'MultiPolygon': 'Polygon'}[t]
        out.extend(struct.pack('<I', len(g['coordinates'])))
        for c in g['coordinates']:
            entity(part, c)
    out.append(0xfe)
    return bytes(out)


def swap(points):
    return [[p[1], p[0]] + p[2:] for p in points]


def checksum_word(v):
    return {None: None, False: None, True: 'full', 'short': 'short'}[v]


def limits(o):
    o = o or {}
    return (1 if o.get('checksum') else None, o.get('maxLength'), o.get('maxPositions'))


# ---------------------------------------------------------------- the case database


def load(name):
    with open(os.path.join(VECTORS, name), encoding='utf-8') as f:
        return json.load(f)['cases']


def build(path, jsdiff_lines):
    if os.path.exists(path):
        os.remove(path)
    db = sqlite3.connect(path)
    db.executescript('''
        CREATE TABLE dec(id INTEGER PRIMARY KEY, kind TEXT, s TEXT, chk INT, ll INT, lp INT,
                         p INT, zp INT, mpr INT, gj TEXT, wkb BLOB, gpkg BLOB, spl BLOB, line TEXT, canon TEXT);
        CREATE TABLE inv(id INTEGER PRIMARY KEY, kind TEXT, s TEXT, code TEXT, chk INT, ll INT, lp INT);
        CREATE TABLE enc(id INTEGER PRIMARY KEY, kind TEXT, gj TEXT, pts TEXT, wkb BLOB, gpkg BLOB, spl BLOB,
                         p INT, zp INT, mpr INT, chk TEXT, s TEXT);
        CREATE TABLE jdec(id INTEGER PRIMARY KEY, s TEXT, chk INT, ll INT, lp INT, gj TEXT, wkb BLOB, code TEXT,
                          line TEXT, line_code TEXT, canon TEXT, canon_code TEXT,
                          to_p INT, to_zp INT, to_mp INT, to_chk TEXT, canon_to TEXT, canon_to_code TEXT);
    ''')
    for i, c in enumerate(load('decode.json')):
        if c['kind'] == 'line':
            g = {'type': 'LineString', 'coordinates': swap(c['line'])}
        else:
            g = c['geometry']
        d = 2 + ('zPrecision' in c) + ('mPrecision' in c)
        line = nested(swap(g['coordinates'])) if g['type'] == 'LineString' else None
        canon = c['string'] if c['canonical'] is True else c['canonical']
        db.execute('INSERT INTO dec VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
            i, c['kind'], c['string'], *limits(c.get('options')), c['precision'], c.get('zPrecision'),
            c.get('mPrecision'), geojson(g), wkb(g, d), gpkg(g, d),
            spatialite(g, d) if spatialite_ok(g) else None, line, canon))
    for i, c in enumerate(load('invalid.json')):
        db.execute('INSERT INTO inv VALUES (?,?,?,?,?,?,?)',
                   (i, c['kind'], c['string'], c['code'], *limits(c.get('options'))))
    for i, c in enumerate(load('encode.json')):
        o = c['options']
        if c['kind'] == 'line':
            g = {'type': 'LineString', 'coordinates': swap(c['input'])}
            pts = json.dumps(c['input'])
        else:
            g, pts = c['input'], None
        d = dim_of(g)
        db.execute('INSERT INTO enc VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', (
            i, c['kind'], json.dumps(g), pts, wkb(g, d), gpkg(g, d),
            spatialite(g, d) if spatialite_ok(g) else None, o['precision'], o.get('zPrecision'),
            o.get('mPrecision'), checksum_word(o.get('checksum')), c['string']))
    for i, line in enumerate(jsdiff_lines):
        c = json.loads(line)
        if c['k'] == 'enc':
            o, g = c['options'], c['input']
            d = dim_of(g)
            db.execute('INSERT INTO enc VALUES (?,?,?,?,?,?,?,?,?,?,?,?)', (
                100000 + i, 'jsdiff', json.dumps(g), None, wkb(g, d), gpkg(g, d),
                spatialite(g, d) if spatialite_ok(g) else None, o['precision'], o.get('zPrecision'),
                o.get('mPrecision'), checksum_word(o.get('checksum')), c['string']))
            continue
        g, to = c['geometry'], c['to']
        has = g is not None and any(True for _ in positions(g))
        db.execute('INSERT INTO jdec VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
            i, c['string'], *limits(c['options']), geojson(g) if g else None,
            wkb(g, dim_of(g)) if has else None, c['code'],
            nested(c['line']) if c['line'] is not None else None, c['lineCode'],
            c['canonical'], c['canonicalCode'], to['precision'], to.get('zPrecision'), to.get('mPrecision'),
            checksum_word(to.get('checksum')), c['canonicalTo'], c['canonicalToCode']))
    db.commit()
    db.close()


DEC = 'chk, ll, lp'
ENC = "p, zp, mpr, chk, 'size'"
CHECKS = [
    ('decode: GeoJSON text', f'SELECT id FROM dec WHERE geotini_decode(s, {DEC}) IS NOT gj'),
    ('decode: WKB', f'SELECT id FROM dec WHERE geotini_decode_wkb(s, {DEC}) IS NOT wkb'),
    ('decode: GeoPackage', f'SELECT id FROM dec WHERE geotini_decode_gpkg(s, 4326, {DEC}) IS NOT gpkg'),
    ('decode: SpatiaLite',
     f'SELECT id FROM dec WHERE spl IS NOT NULL AND geotini_decode_spatialite(s, 4326, {DEC}) IS NOT spl'),
    ('decode: line', f'SELECT id FROM dec WHERE line IS NOT NULL AND geotini_decode_line(s, {DEC}) IS NOT line'),
    ('decode: canonical', f'SELECT id FROM dec WHERE geotini_canonical(s, NULL, NULL, NULL, NULL, {DEC}) IS NOT canon'),
    ('decode: canonical is its own canonical',
     'SELECT id FROM dec WHERE geotini_canonical(canon) IS NOT canon AND chk IS NULL'),
    ('decode: try_decode', f'SELECT id FROM dec WHERE geotini_try_decode(s, {DEC}) IS NOT gj'),
    ('decode: geotini_error is NULL', f'SELECT id FROM dec WHERE geotini_error(s, {DEC}) IS NOT NULL'),
    ('invalid: geotini_error', f"SELECT id FROM inv WHERE kind = 'geometry' AND geotini_error(s, {DEC}) IS NOT code"),
    ('invalid: try_decode', f"SELECT id FROM inv WHERE kind = 'geometry' AND geotini_try_decode(s, {DEC}) IS NOT NULL"),
    ('encode: GeoJSON text', f'SELECT id FROM enc WHERE geotini_encode(gj, {ENC}) IS NOT s'),
    ('encode: WKB', f'SELECT id FROM enc WHERE geotini_encode_wkb(wkb, {ENC}) IS NOT s'),
    ('encode: GeoPackage', f'SELECT id FROM enc WHERE geotini_encode_gpkg(gpkg, {ENC}) IS NOT s'),
    ('encode: SpatiaLite', f'SELECT id FROM enc WHERE spl IS NOT NULL AND geotini_encode_spatialite(spl, {ENC}) IS NOT s'),
    ('encode: line', f'SELECT id FROM enc WHERE pts IS NOT NULL AND geotini_encode_line(pts, {ENC}) IS NOT s'),
    # The other encoders aren't normative: their strings must be valid and
    # stand for the same geometry, so their canonical string is s.
    ('encode: favor default, canonical of it',
     "SELECT id FROM enc WHERE geotini_canonical(geotini_encode(gj, p, zp, mpr, chk)) IS NOT s"),
    ('encode: favor speed, canonical of it',
     "SELECT id FROM enc WHERE geotini_canonical(geotini_encode(gj, p, zp, mpr, chk, 'speed')) IS NOT s"),
    ('jsdiff: geotini_error', f'SELECT id FROM jdec WHERE geotini_error(s, {DEC}) IS NOT code'),
    ('jsdiff: decode', f'SELECT id FROM jdec WHERE code IS NULL AND geotini_decode(s, {DEC}) IS NOT gj'),
    ('jsdiff: decode WKB', f'SELECT id FROM jdec WHERE wkb IS NOT NULL AND geotini_decode_wkb(s, {DEC}) IS NOT wkb'),
    ('jsdiff: decode line', f'SELECT id FROM jdec WHERE line IS NOT NULL AND geotini_decode_line(s, {DEC}) IS NOT line'),
    ('jsdiff: canonical',
     f'SELECT id FROM jdec WHERE canon IS NOT NULL AND geotini_canonical(s, NULL, NULL, NULL, NULL, {DEC}) IS NOT canon'),
    ('jsdiff: canonical at a target',
     f'SELECT id FROM jdec WHERE canon_to IS NOT NULL AND '
     f'geotini_canonical(s, to_p, to_zp, to_mp, to_chk, {DEC}) IS NOT canon_to'),
]

# Statements that must fail with a code, for --cli, where a failure can't be
# caught inside a query.
MUST_FAIL = [
    ("SELECT geotini_decode('DZqSC6hP')", 'TRUNCATED'),
    ("SELECT geotini_decode('DZqSC6hPP', 1)", 'CHECKSUM'),
    ("SELECT geotini_decode_line('DZqSC6hPP')", 'WRONG_TYPE'),
    ("SELECT geotini_encode('{\"type\":\"Point\",\"coordinates\":[1,2]}', 16)", 'INVALID_PRECISION'),
    ("SELECT geotini_encode('[1,2]')", 'INVALID_GEOJSON'),
    ("SELECT geotini_decode('DZqSC6hPP', 0, 3)", 'LIMIT_EXCEEDED'),
]

# ---------------------------------------------------------------- running


class Module:
    """The checks through Python's sqlite3 module."""

    def __init__(self, ext, path):
        self.db = sqlite3.connect(path)
        self.db.enable_load_extension(True)
        self.db.load_extension(ext)
        self.db.enable_load_extension(False)

    def version(self):
        return self.db.execute('SELECT sqlite_version(), geotini_version()').fetchone()

    def check(self, sql):
        return [r[0] for r in self.db.execute(sql)]

    def code(self, sql, args=()):
        try:
            self.db.execute(sql, args).fetchall()
        except sqlite3.Error as e:
            m = re.match(r'geotini: ([A-Z_0-9]+): ', str(e))
            return m.group(1) if m else 'OTHER ' + str(e)
        return None

    def one(self, sql, args=()):
        return self.db.execute(sql, args).fetchone()[0]


class Shell:
    """The checks through the sqlite3 shell, one run for all of them."""

    def __init__(self, cli, ext, path):
        self.cli, self.ext, self.path = cli, ext.replace('\\', '/'), path

    def run(self, sql):
        script = ".load '%s'\n.mode list\n.separator |\n%s\n" % (self.ext, sql)
        r = subprocess.run([self.cli, self.path], input=script, capture_output=True, text=True)
        return r.stdout, r.stderr

    def version(self):
        out, err = self.run('SELECT sqlite_version(), geotini_version();')
        if not out.strip():
            raise SystemExit('the shell could not load the extension: ' + err)
        return tuple(out.strip().split('|'))

    def checks(self, checks):
        sql = '\n'.join("SELECT '%d', count(*), group_concat(id) FROM (%s);" % (i, q) for i, (_, q) in enumerate(checks))
        out, err = self.run(sql)
        if err.strip():
            raise SystemExit('the shell failed: ' + err)
        got = {}
        for line in out.splitlines():
            i, n, ids = (line.split('|') + ['', ''])[:3]
            got[int(i)] = [int(x) for x in ids.split(',')] if n != '0' else []
        return [got.get(i) for i in range(len(checks))]

    def codes(self, statements):
        out = []
        for sql, _ in statements:
            _, err = self.run(sql + ';')
            m = re.search(r'geotini: ([A-Z_0-9]+): ', err)
            out.append(m.group(1) if m else 'NO ERROR: ' + err)
        return out


def per_statement(m, failures):
    """The errors, through Python's module: one statement per call."""
    def expect(label, sql, args, want):
        got = m.code(sql, args)
        if got != want:
            failures.append((label, '%s %r: %s, want %s' % (sql, args, got, want)))

    db = m.db
    for i, kind, s, code, chk, ll, lp in db.execute('SELECT * FROM inv').fetchall():
        a = (s, chk, ll, lp)
        if kind == 'geometry':
            expect('invalid: decode', 'SELECT geotini_decode(?, ?, ?, ?)', a, code)
            expect('invalid: decode_wkb', 'SELECT geotini_decode_wkb(?, ?, ?, ?)', a, code)
            expect('invalid: decode_gpkg', 'SELECT geotini_decode_gpkg(?, 4326, ?, ?, ?)', a, code)
            expect('invalid: decode_spatialite', 'SELECT geotini_decode_spatialite(?, 4326, ?, ?, ?)', a, code)
            expect('invalid: canonical', 'SELECT geotini_canonical(?, NULL, NULL, NULL, NULL, ?, ?, ?)', a, code)
            expect('invalid: canonical at a target', 'SELECT geotini_canonical(?, 6, NULL, NULL, NULL, ?, ?, ?)', a, code)
        else:
            expect('invalid: decode_line', 'SELECT geotini_decode_line(?, ?, ?, ?)', a, code)
    for s, chk, ll, lp in db.execute("SELECT s, chk, ll, lp FROM dec WHERE line IS NULL").fetchall():
        expect('decode: decode_line of another type', 'SELECT geotini_decode_line(?, ?, ?, ?)', (s, chk, ll, lp),
               'WRONG_TYPE')
    for s, chk, ll, lp in db.execute("SELECT s, chk, ll, lp FROM dec WHERE spl IS NULL").fetchall():
        expect('decode: SpatiaLite refuses what it cannot hold', 'SELECT geotini_decode_spatialite(?, 4326, ?, ?, ?)',
               (s, chk, ll, lp), 'UNSUPPORTED_GEOMETRY')
    rows = db.execute('SELECT s, chk, ll, lp, line_code, canon_code, to_p, to_zp, to_mp, to_chk, canon_to_code '
                      'FROM jdec').fetchall()
    for s, chk, ll, lp, line_code, canon_code, tp, tzp, tmp, tchk, canon_to_code in rows:
        if line_code:
            expect('jsdiff: decode_line code', 'SELECT geotini_decode_line(?, ?, ?, ?)', (s, chk, ll, lp), line_code)
        if canon_code:
            expect('jsdiff: canonical code', 'SELECT geotini_canonical(?, NULL, NULL, NULL, NULL, ?, ?, ?)',
                   (s, chk, ll, lp), canon_code)
        if canon_to_code:
            expect('jsdiff: canonical at a target, code', 'SELECT geotini_canonical(?, ?, ?, ?, ?, ?, ?, ?)',
                   (s, tp, tzp, tmp, tchk, chk, ll, lp), canon_to_code)

    # Options, NULLs, and what each function refuses before it looks at
    # its input.
    pt = '{"type":"Point","coordinates":[13.404954,52.520008]}'
    values = [
        ("SELECT geotini_encode(?)", (pt,), 'DZqSC6hPP'),
        ("SELECT geotini_encode(?, 6)", (pt,), 'HAZGCClk6a'),
        ("SELECT geotini_encode(?, 6.0)", (pt,), 'HAZGCClk6a'),
        ("SELECT geotini_encode(?, NULL)", (pt,), 'DZqSC6hPP'),
        ("SELECT geotini_encode(NULL, 99)", (), None),
        ("SELECT geotini_decode(NULL, 'nonsense')", (), None),
        ("SELECT geotini_decode('DZqSC6hPP', NULL, NULL, NULL)", (),
         '{"type":"Point","coordinates":[13.40495,52.52001]}'),
        ("SELECT geotini_decode('DZqSC6hPP', 0, -1, -1)", (), '{"type":"Point","coordinates":[13.40495,52.52001]}'),
        ("SELECT geotini_decode('DZqSC6hPP', FALSE, 9, 2)", (), '{"type":"Point","coordinates":[13.40495,52.52001]}'),
        ("SELECT geotini_decode('DZqSC6hPP', 'false')", (), '{"type":"Point","coordinates":[13.40495,52.52001]}'),
        ("SELECT geotini_error('DZqSC6hPP', 0, 8)", (), 'LIMIT_EXCEEDED'),
        ("SELECT geotini_error('DZqSC6hPP', 0, NULL, 1)", (), 'LIMIT_EXCEEDED'),
        ("SELECT geotini_error('DZqSC6hPP', TRUE)", (), 'CHECKSUM'),
        ("SELECT geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA')", (), 'TKxjLqBqz8ABYgECRc8-ULQIUA'),
        ("SELECT geotini_canonical('4MDgMjBBSydNArK', 6)", (), 'HAZGCClk6a'),
        ("SELECT geotini_encode_line('[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]')", (),
         'JXO9tgHjZgAJOtsCSe-KJgFAo4'),
        ("SELECT geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4')", (), '[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]'),
        ("SELECT json_object('g', json(geotini_decode('DZqSC6hPP')))", (),
         '{"g":{"type":"Point","coordinates":[13.40495,52.52001]}}'),
        ("SELECT geotini_encode(json_extract(?, '$.geometry'), 6)", ('{"type":"Feature","geometry":%s}' % pt,),
         'HAZGCClk6a'),
        ("SELECT hex(substr(geotini_decode_gpkg('DZqSC6hPP', 3857), 5, 4))", (), '110F0000'),
        ("SELECT hex(substr(geotini_decode_spatialite('DZqSC6hPP', 0), 3, 4))", (), '00000000'),
        # What the JavaScript package writes for them.
        ("SELECT geotini_encode(?, 6, NULL, NULL, 'full')", (pt,), '4MFgMjBBSydNAh6svhg'),
        ("SELECT geotini_encode(?, 6, NULL, NULL, 'short')", (pt,), '4MDgMjBBSydNArK'),
        ("SELECT geotini_encode(?, 6, NULL, NULL, TRUE)", (pt,), '4MFgMjBBSydNAh6svhg'),
        ("SELECT geotini_encode(?, 6, NULL, NULL, 'true')", (pt,), '4MFgMjBBSydNAh6svhg'),
        ("SELECT geotini_decode(geotini_encode(?, 6, NULL, NULL, 'short'), 1)", (pt,),
         '{"type":"Point","coordinates":[13.404954,52.520008]}'),
    ]
    for sql, args, want in values:
        got = m.one(sql, args)
        if got != want:
            failures.append(('values', '%s %r: %r, want %r' % (sql, args, got, want)))
    errors = [
        ("SELECT geotini_encode(?, 16)", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, -1)", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, 5.5)", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, '5')", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, 5, 16)", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, 5, -2)", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, 5, NULL, NULL, 'crc')", (pt,), 'INVALID_OPTION'),
        ("SELECT geotini_encode(?, 5, NULL, NULL, NULL, 'fast')", (pt,), 'INVALID_OPTION'),
        # Options first, then the input, as in PostgreSQL.
        ("SELECT geotini_encode('nonsense', 16)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_encode('nonsense')", (), 'INVALID_GEOJSON'),
        ("SELECT geotini_encode('{\"type\":\"Point\",\"coordinates\":[1,2,3,4,5]}')", (), 'INVALID_GEOJSON'),
        ("SELECT geotini_encode('{\"type\":\"LineString\",\"coordinates\":[[1,2],[1,2,3]]}')", (), 'DIMENSION_MISMATCH'),
        ("SELECT geotini_encode('{\"type\":\"Point\",\"coordinates\":[1e300,2]}')", (), 'COORDINATE_TOO_LARGE'),
        ("SELECT geotini_encode_wkb(X'0102')", (), 'INVALID_WKB'),
        ("SELECT geotini_encode_wkb(X'010800000000000000')", (), 'UNSUPPORTED_GEOMETRY'),
        ("SELECT geotini_encode_wkb(X'01D1070000000000000000F03F00000000000000400000000000001040')", (),
         'UNSUPPORTED_GEOMETRY'),
        ("SELECT geotini_encode_gpkg(X'4750')", (), 'INVALID_GPKG'),
        ("SELECT geotini_encode_gpkg(geotini_decode_wkb('DZqSC6hPP'))", (), 'INVALID_GPKG'),
        ("SELECT geotini_encode_spatialite(geotini_decode_wkb('DZqSC6hPP'))", (), 'INVALID_SPATIALITE'),
        ("SELECT geotini_decode_spatialite(geotini_encode('{\"type\":\"LineString\",\"coordinates\":[]}'))", (),
         'UNSUPPORTED_GEOMETRY'),
        ("SELECT geotini_encode_line('[[1,2],[1]]')", (), 'INVALID_ARRAY'),
        ("SELECT geotini_encode_line('{}')", (), 'INVALID_ARRAY'),
        ("SELECT geotini_decode('DZqSC6hPP', 2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode('DZqSC6hPP', 0, -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode('DZqSC6hPP', 0, NULL, 'x')", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode('nonsense!', 0, -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_try_decode('DZqSC6hPP', 0, -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode_gpkg('DZqSC6hPP', 3e10)", (), 'INVALID_OPTION'),
        ("SELECT geotini_canonical('DZqSC6hPP', NULL, 3)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_canonical('DZqSC6hPP', 16)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_canonical('DZqSC6hPP', 5, NULL, NULL, 'crc')", (), 'INVALID_OPTION'),
        ("SELECT geotini_canonical('DZqSC6hPP', 5, NULL, NULL, NULL, 0, -5)", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode(?)", (b'DZq\xffhPP',), 'BAD_CHARACTER'),
    ]
    for sql, args, want in errors:
        expect('errors', sql, args, want)
    for sql, want in MUST_FAIL:
        expect('errors', sql, (), want)
    # Too many arguments is SQLite's own error.
    if m.code("SELECT geotini_decode('A', 0, 1, 2, 3)") is None:
        failures.append(('errors', 'geotini_decode with 5 arguments did not fail'))
    # Deterministic and innocuous: in an expression index, a generated
    # column and a view of the database's own schema, with trusted_schema
    # off (SQLite 3.31 and newer).
    if tuple(int(x) for x in m.one('SELECT sqlite_version()').split('.')) >= (3, 31):
        try:
            db.executescript('''
                PRAGMA trusted_schema = OFF;
                CREATE TABLE u(s TEXT, k TEXT GENERATED ALWAYS AS (geotini_canonical(s, 6)) VIRTUAL);
                CREATE UNIQUE INDEX u_key ON u(geotini_canonical(s, 6));
                CREATE VIEW uv AS SELECT geotini_decode(s) AS g, k FROM u;
                INSERT INTO u(s) VALUES ('4MDgMjBBSydNArK');
            ''')
            if db.execute('SELECT k FROM uv').fetchone()[0] != 'HAZGCClk6a':
                failures.append(('schema', 'the generated column'))
            if m.code("INSERT INTO u(s) VALUES ('HAZGCClk6a')") is None:
                failures.append(('schema', 'the unique index let the same geometry in twice'))
        except sqlite3.Error as e:
            failures.append(('schema', str(e)))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ext', required=True, help='the extension, with or without its suffix')
    ap.add_argument('--cli', help='run the checks through this sqlite3 shell instead of Python')
    ap.add_argument('--jsdiff', type=int, default=0, help='random geometries from jsdiff.mjs (needs node)')
    ap.add_argument('--seed', type=int, default=12345)
    ap.add_argument('--db', help='keep the case database here')
    args = ap.parse_args()

    lines = []
    if args.jsdiff:
        r = subprocess.run(['node', os.path.join(HERE, 'jsdiff.mjs'), str(args.jsdiff), str(args.seed)],
                           capture_output=True, text=True, check=True)
        lines = [l for l in r.stdout.splitlines() if l]
        sys.stderr.write(r.stderr)
    tmp = None
    path = args.db
    if not path:
        tmp = tempfile.TemporaryDirectory()
        path = os.path.join(tmp.name, 'cases.db')
    build(path, lines)
    counts = sqlite3.connect(path)
    n = {t: counts.execute('SELECT count(*) FROM %s' % t).fetchone()[0] for t in ('dec', 'inv', 'enc', 'jdec')}
    counts.close()

    failures = []
    if args.cli:
        cli = os.path.abspath(args.cli) if os.path.exists(args.cli) else args.cli
        runner = Shell(cli, os.path.abspath(args.ext), path)
        print('sqlite %s, geotini %s, through %s' % (*runner.version(), args.cli))
        results = runner.checks(CHECKS)
        for (label, _), ids in zip(CHECKS, results):
            if ids is None:
                failures.append((label, 'no result'))
            elif ids:
                failures.append((label, '%d cases, the first ids %s' % (len(ids), ids[:5])))
        for (sql, want), got in zip(MUST_FAIL, runner.codes(MUST_FAIL)):
            if got != want:
                failures.append(('errors', '%s: %s, want %s' % (sql, got, want)))
    else:
        m = Module(args.ext, path)
        print('sqlite %s, geotini %s, through Python %s' % (*m.version(), sys.version.split()[0]))
        for label, sql in CHECKS:
            ids = m.check(sql)
            if ids:
                failures.append((label, '%d cases, the first ids %s' % (len(ids), ids[:5])))
        per_statement(m, failures)
        m.db.close()

    print('%d decode, %d invalid and %d encode cases (vectors and jsdiff), %d jsdiff strings' %
          (n['dec'], n['inv'], n['enc'], n['jdec']))
    for label, detail in failures[:40]:
        print('FAIL %s: %s' % (label, detail))
    if tmp:
        tmp.cleanup()
    if failures:
        print('%d checks failed' % len(failures))
        sys.exit(1)
    print('every check passes')


if __name__ == '__main__':
    main()
