#!/usr/bin/env python3
"""Every conformance vector, and random cases from the JavaScript package,
through the SQL API of the DuckDB extension.

    python src/duckdb/test/run.py --ext src/duckdb/build/release/geotini.duckdb_extension
    python src/duckdb/test/run.py --ext ... --jsdiff 1500 --seed 7

Needs the duckdb Python package of the DuckDB version the extension was
built for. The cases go into tables first, with what each function must
return, built here in Python from the vectors: GeoJSON text with the
numbers as JavaScript writes them, little-endian ISO WKB, and DOUBLE[][]
points. The checks are SQL over whole tables, so they go through the
vectorized path, 2,048 rows a call, with options that change from row to
row. Then the errors, one statement each with constant options: every
invalid string must raise its code from every decoder, and options must be
refused with theirs. A sample of cases also runs one row a statement and
must give what the whole-table queries gave.

The binary form (SPEC.md section 23) runs the same way: each case's value,
from the vectors' `binary` fields, through every function ending in _value
as a BLOB, binary-decode.json and binary-invalid.json, the conversions both
ways, and NOT_A_BLOB for a string where a value goes.

--jsdiff N runs test/jsdiff.mjs with Node for N random geometries: their
canonical strings and values, the strings of the JavaScript default
encoder, the values of those strings, and damaged copies of each with
random decoder options, compared with what the JavaScript package gives for
each.
"""

import argparse
import json
import math
import os
import random
import re
import struct
import subprocess
import sys
from decimal import Decimal

import duckdb

HERE = os.path.dirname(os.path.abspath(__file__))
VECTORS = os.path.join(HERE, '..', '..', '..', 'vectors')
MAX_LENGTH, MAX_POSITIONS = 16777216, 1048576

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


def depth(g):
    """How many GeometryCollections deep g goes. DuckDB's GEOMETRY holds
    15 at most."""
    if g['type'] != 'GeometryCollection':
        return 0
    return 1 + max((depth(m) for m in g['geometries']), default=0)


def swap(points):
    return [[p[1], p[0]] + p[2:] for p in points]


def floats(points):
    return [[float(x) for x in p] for p in points]


def checksum_word(v):
    return {None: 'none', False: 'none', True: 'full', 'short': 'short'}[v]


def limits(o):
    o = o or {}
    return (bool(o.get('checksum')), o.get('maxLength', MAX_LENGTH), o.get('maxPositions', MAX_POSITIONS))


def load(name):
    with open(os.path.join(VECTORS, name), encoding='utf-8') as f:
        return json.load(f)['cases']


# ---------------------------------------------------------------- the case tables


def build(c, jsdiff_lines):
    c.execute('''
        CREATE TABLE dec(id INT, kind VARCHAR, s VARCHAR, chk BOOLEAN, ll BIGINT, lp BIGINT,
                         gj VARCHAR, wkb BLOB, line DOUBLE[][], canon VARCHAR, depth INT,
                         b BLOB, cb BLOB, own BOOLEAN);
        CREATE TABLE inv(id INT, kind VARCHAR, s VARCHAR, code VARCHAR, chk BOOLEAN, ll BIGINT, lp BIGINT);
        CREATE TABLE binv(id INT, kind VARCHAR, b BLOB, code VARCHAR, chk BOOLEAN, ll BIGINT, lp BIGINT);
        CREATE TABLE enc(id INT, kind VARCHAR, gj VARCHAR, pts DOUBLE[][], wkb BLOB, depth INT,
                         p INT, zp INT, mpr INT, chk VARCHAR, s VARCHAR, b BLOB);
        CREATE TABLE jbdec(id INT, b BLOB, chk BOOLEAN, ll BIGINT, lp BIGINT, gj VARCHAR, wkb BLOB, code VARCHAR,
                           line DOUBLE[][], line_code VARCHAR, s VARCHAR, canon BLOB, canon_code VARCHAR);
        CREATE TABLE jdec(id INT, s VARCHAR, chk BOOLEAN, ll BIGINT, lp BIGINT, gj VARCHAR, wkb BLOB, code VARCHAR,
                          line DOUBLE[][], line_code VARCHAR, canon VARCHAR, canon_code VARCHAR,
                          to_p INT, to_zp INT, to_mp INT, to_chk VARCHAR, canon_to VARCHAR, canon_to_code VARCHAR);
        CREATE TABLE bto(id INT, s VARCHAR, b BLOB, chk BOOLEAN, ll BIGINT, lp BIGINT,
                         to_p INT, to_zp INT, to_mp INT, to_chk VARCHAR, canon_to VARCHAR, canon_bin_to BLOB);
    ''')
    dec, inv, binv, enc, jdec, jbdec = [], [], [], [], [], []
    # binary-decode.json's cases come after decode.json's, and its options
    # are for the value alone (own false): its string is converted without
    # them.
    cases = [(k, True) for k in load('decode.json')] + [(k, False) for k in load('binary-decode.json')]
    for i, (k, own) in enumerate(cases):
        g = {'type': 'LineString', 'coordinates': swap(k['line'])} if k['kind'] == 'line' else k['geometry']
        d = 2 + ('zPrecision' in k) + ('mPrecision' in k)
        line = floats(swap(g['coordinates'])) if g['type'] == 'LineString' else None
        canon = k['string'] if k['canonical'] is True else k['canonical']
        b = bytes.fromhex(k['binary'])
        cb = b if k['canonical'] is True else bytes.fromhex(k['canonicalBinary'])
        dec.append((i, k['kind'], k['string'], *limits(k.get('options')), geojson(g), wkb(g, d), line, canon,
                    depth(g), b, cb, own))
    for i, k in enumerate(load('invalid.json')):
        inv.append((i, k['kind'], k['string'], k['code'], *limits(k.get('options'))))
    for i, k in enumerate(load('binary-invalid.json')):
        binv.append((i, k['kind'], bytes.fromhex(k['binary']), k['code'], *limits(k.get('options'))))

    def encode_row(i, kind, g, pts, o, s, b):
        enc.append((i, kind, json.dumps(g), pts, wkb(g, dim_of(g)), depth(g), o['precision'], o.get('zPrecision', -1),
                    o.get('mPrecision', -1), checksum_word(o.get('checksum')), s, bytes.fromhex(b)))

    for i, k in enumerate(load('encode.json')):
        if k['kind'] == 'line':
            encode_row(i, 'line', {'type': 'LineString', 'coordinates': swap(k['input'])}, floats(k['input']),
                       k['options'], k['string'], k['binary'])
        else:
            encode_row(i, 'geometry', k['input'], None, k['options'], k['string'], k['binary'])
    for i, line in enumerate(jsdiff_lines):
        k = json.loads(line)
        if k['k'] == 'enc':
            encode_row(100000 + i, 'jsdiff', k['input'], None, k['options'], k['string'], k['binary'])
            continue
        if k['k'] == 'bdec':
            g = k['geometry']
            has = g is not None and any(True for _ in positions(g))
            jbdec.append((i, bytes.fromhex(k['value']), *limits(k['options']), geojson(g) if g else None,
                          wkb(g, dim_of(g)) if has else None, k['code'],
                          floats(k['line']) if k['line'] is not None else None, k['lineCode'], k['string'],
                          bytes.fromhex(k['canonical']) if k['canonical'] is not None else None, k['canonicalCode']))
            continue
        g, to = k['geometry'], k['to']
        has = g is not None and any(True for _ in positions(g))
        jdec.append((i, k['string'], *limits(k['options']), geojson(g) if g else None,
                     wkb(g, dim_of(g)) if has else None, k['code'],
                     floats(k['line']) if k['line'] is not None else None, k['lineCode'],
                     k['canonical'], k['canonicalCode'], to['precision'], to.get('zPrecision', -1),
                     to.get('mPrecision', -1), checksum_word(to.get('checksum')), k['canonicalTo'],
                     k['canonicalToCode']))
    # The cases of binary-decode.json with a target: the canonical string at
    # it, of the string read without options, and the canonical value at it,
    # of the value read with the case's options.
    bto = []
    for i, k in enumerate(load('binary-decode.json')):
        to = k.get('to')
        if to is not None:
            bto.append((i, k['string'], bytes.fromhex(k['binary']), *limits(k.get('options')), to['precision'],
                        to.get('zPrecision', -1), to.get('mPrecision', -1), checksum_word(to.get('checksum')),
                        k['canonicalTo'], bytes.fromhex(k['canonicalBinaryTo'])))
    tables = (('dec', dec), ('inv', inv), ('binv', binv), ('enc', enc), ('jdec', jdec), ('jbdec', jbdec),
              ('bto', bto))
    for table, rows in tables:
        if rows:
            c.executemany('INSERT INTO %s VALUES (%s)' % (table, ','.join('?' * len(rows[0]))), rows)
    return {t: len(r) for t, r in tables}


DEC = 'chk, ll, lp'
ENC = "p, zp, mpr, chk, 'size'"
OWN = "NULL, -1, -1, 'none'"
CHECKS = [
    ('decode: GeoJSON text', f'SELECT id FROM dec WHERE own AND geotini_decode(s, {DEC}) IS DISTINCT FROM gj'),
    ('decode: WKB', f'SELECT id FROM dec WHERE own AND geotini_decode_wkb(s, {DEC}) IS DISTINCT FROM wkb'),
    ('decode: GEOMETRY',
     f'SELECT id FROM dec WHERE own AND depth <= 15 AND geotini_decode_geometry(s, {DEC})::BLOB IS DISTINCT FROM wkb'),
    ('decode: line',
     f'SELECT id FROM dec WHERE own AND line IS NOT NULL AND geotini_decode_line(s, {DEC}) IS DISTINCT FROM line'),
    ('decode: canonical', f'SELECT id FROM dec WHERE own AND geotini_canonical(s, {OWN}, {DEC}) IS DISTINCT FROM canon'),
    ('decode: canonical, named options',
     'SELECT id FROM dec WHERE own AND geotini_canonical(s, checksum := chk, max_length := ll, max_positions := lp) '
     'IS DISTINCT FROM canon'),
    ('decode: try_decode', f'SELECT id FROM dec WHERE own AND geotini_try_decode(s, {DEC}) IS DISTINCT FROM gj'),
    ('decode: geotini_error is NULL', f'SELECT id FROM dec WHERE own AND geotini_error(s, {DEC}) IS NOT NULL'),
    # The binary form: each case's value, under the same options, and in
    # binary-decode.json under options for the value alone.
    ('bytes: GeoJSON text', f'SELECT id FROM dec WHERE geotini_decode_value(b, {DEC}) IS DISTINCT FROM gj'),
    ('bytes: WKB', f'SELECT id FROM dec WHERE geotini_decode_wkb_value(b, {DEC}) IS DISTINCT FROM wkb'),
    ('bytes: GEOMETRY',
     f'SELECT id FROM dec WHERE depth <= 15 AND geotini_decode_geometry_value(b, {DEC})::BLOB IS DISTINCT FROM wkb'),
    ('bytes: line',
     f'SELECT id FROM dec WHERE line IS NOT NULL AND geotini_decode_line_value(b, {DEC}) IS DISTINCT FROM line'),
    ('bytes: canonical', f'SELECT id FROM dec WHERE geotini_canonical_value(b, {OWN}, {DEC}) IS DISTINCT FROM cb'),
    ('bytes: canonical at a target',
     'SELECT id FROM bto WHERE geotini_canonical(s, to_p, to_zp, to_mp, to_chk) IS DISTINCT FROM canon_to'),
    ('bytes: canonical value at a target',
     f'SELECT id FROM bto WHERE geotini_canonical_value(b, to_p, to_zp, to_mp, to_chk, {DEC}) '
     'IS DISTINCT FROM canon_bin_to'),
    ('bytes: every target case is there', 'SELECT 0 AS id WHERE (SELECT count(*) FROM bto) < 6'),
    ('bytes: try_decode', f'SELECT id FROM dec WHERE geotini_try_decode_value(b, {DEC}) IS DISTINCT FROM gj'),
    ('bytes: geotini_error_value is NULL', f'SELECT id FROM dec WHERE geotini_error_value(b, {DEC}) IS NOT NULL'),
    ('bytes: from_value', f'SELECT id FROM dec WHERE geotini_from_value(b, {DEC}) IS DISTINCT FROM s'),
    ('bytes: to_value', f'SELECT id FROM dec WHERE own AND geotini_to_value(s, {DEC}) IS DISTINCT FROM b'),
    ('bytes: to_value without options', 'SELECT id FROM dec WHERE NOT own AND geotini_to_value(s) IS DISTINCT FROM b'),
    ('bytes: invalid, geotini_error_value',
     f"SELECT id FROM binv WHERE kind = 'geometry' AND geotini_error_value(b, {DEC}) IS DISTINCT FROM code"),
    ('bytes: invalid, try_decode',
     f"SELECT id FROM binv WHERE kind = 'geometry' AND geotini_try_decode_value(b, {DEC}) IS NOT NULL"),
    ('invalid: geotini_error',
     f"SELECT id FROM inv WHERE kind = 'geometry' AND geotini_error(s, {DEC}) IS DISTINCT FROM code"),
    ('invalid: try_decode', f"SELECT id FROM inv WHERE kind = 'geometry' AND geotini_try_decode(s, {DEC}) IS NOT NULL"),
    ('encode: GeoJSON text', f'SELECT id FROM enc WHERE geotini_encode(gj, {ENC}) IS DISTINCT FROM s'),
    ('encode: WKB', f'SELECT id FROM enc WHERE geotini_encode_wkb(wkb, {ENC}) IS DISTINCT FROM s'),
    ('encode: GEOMETRY',
     f'SELECT id FROM enc WHERE depth <= 15 AND geotini_encode(wkb::GEOMETRY, {ENC}) IS DISTINCT FROM s'),
    ('encode: line', f'SELECT id FROM enc WHERE pts IS NOT NULL AND geotini_encode_line(pts, {ENC}) IS DISTINCT FROM s'),
    ('encode bytes: GeoJSON text', f'SELECT id FROM enc WHERE geotini_encode_value(gj, {ENC}) IS DISTINCT FROM b'),
    ('encode bytes: WKB', f'SELECT id FROM enc WHERE geotini_encode_wkb_value(wkb, {ENC}) IS DISTINCT FROM b'),
    ('encode bytes: GEOMETRY',
     f'SELECT id FROM enc WHERE depth <= 15 AND geotini_encode_value(wkb::GEOMETRY, {ENC}) IS DISTINCT FROM b'),
    ('encode bytes: line',
     f'SELECT id FROM enc WHERE pts IS NOT NULL AND geotini_encode_line_value(pts, {ENC}) IS DISTINCT FROM b'),
    ('encode bytes: the value of the string', 'SELECT id FROM enc WHERE geotini_to_value(s) IS DISTINCT FROM b'),
    ('encode bytes: the string of the value', 'SELECT id FROM enc WHERE geotini_from_value(b) IS DISTINCT FROM s'),
    ('encode bytes: favor default, the value of its string',
     'SELECT id FROM enc WHERE geotini_encode_value(gj, p, zp, mpr, chk) IS DISTINCT FROM '
     'geotini_to_value(geotini_encode(gj, p, zp, mpr, chk))'),
    ('encode bytes: favor speed, canonical of it',
     "SELECT id FROM enc WHERE geotini_canonical_value(geotini_encode_value(gj, p, zp, mpr, chk, 'speed')) "
     "IS DISTINCT FROM b"),
    ('encode: named options',
     "SELECT id FROM enc WHERE geotini_encode(gj, precision := p, z_precision := zp, m_precision := mpr, "
     "checksum := chk, favor := 'size') IS DISTINCT FROM s"),
    # The other encoders aren't normative: their strings must be valid and
    # stand for the same geometry, so their canonical string is s.
    ('encode: favor default, canonical of it',
     'SELECT id FROM enc WHERE geotini_canonical(geotini_encode(gj, p, zp, mpr, chk)) IS DISTINCT FROM s'),
    ('encode: favor speed, canonical of it',
     "SELECT id FROM enc WHERE geotini_canonical(geotini_encode(gj, p, zp, mpr, chk, 'speed')) IS DISTINCT FROM s"),
    ('jsdiff: geotini_error', f'SELECT id FROM jdec WHERE geotini_error(s, {DEC}) IS DISTINCT FROM code'),
    ('jsdiff: decode', f'SELECT id FROM jdec WHERE code IS NULL AND geotini_decode(s, {DEC}) IS DISTINCT FROM gj'),
    ('jsdiff: decode WKB',
     f'SELECT id FROM jdec WHERE wkb IS NOT NULL AND geotini_decode_wkb(s, {DEC}) IS DISTINCT FROM wkb'),
    ('jsdiff: decode line',
     f'SELECT id FROM jdec WHERE line IS NOT NULL AND geotini_decode_line(s, {DEC}) IS DISTINCT FROM line'),
    ('jsdiff: canonical',
     f'SELECT id FROM jdec WHERE canon IS NOT NULL AND geotini_canonical(s, {OWN}, {DEC}) IS DISTINCT FROM canon'),
    ('jsdiff: canonical at a target',
     f'SELECT id FROM jdec WHERE canon_to IS NOT NULL AND '
     f'geotini_canonical(s, to_p, to_zp, to_mp, to_chk, {DEC}) IS DISTINCT FROM canon_to'),
    ('jsdiff bytes: geotini_error_value',
     f'SELECT id FROM jbdec WHERE geotini_error_value(b, {DEC}) IS DISTINCT FROM code'),
    ('jsdiff bytes: decode',
     f'SELECT id FROM jbdec WHERE code IS NULL AND geotini_decode_value(b, {DEC}) IS DISTINCT FROM gj'),
    ('jsdiff bytes: decode WKB',
     f'SELECT id FROM jbdec WHERE wkb IS NOT NULL AND geotini_decode_wkb_value(b, {DEC}) IS DISTINCT FROM wkb'),
    ('jsdiff bytes: decode line',
     f'SELECT id FROM jbdec WHERE line IS NOT NULL AND geotini_decode_line_value(b, {DEC}) IS DISTINCT FROM line'),
    ('jsdiff bytes: from_value',
     f'SELECT id FROM jbdec WHERE s IS NOT NULL AND geotini_from_value(b, {DEC}) IS DISTINCT FROM s'),
    ('jsdiff bytes: canonical',
     f'SELECT id FROM jbdec WHERE canon IS NOT NULL AND geotini_canonical_value(b, {OWN}, {DEC}) IS DISTINCT FROM canon'),
]


def code_of(c, sql, args=()):
    try:
        c.execute(sql, list(args)).fetchall()
    except duckdb.Error as e:
        m = re.search(r'geotini: ([A-Z_0-9]+): ', str(e))
        return m.group(1) if m else 'OTHER ' + str(e).splitlines()[0]
    return None


def per_statement(c, failures):
    def expect(label, sql, args, want):
        got = code_of(c, sql, args)
        if got != want:
            failures.append((label, '%s %r: %s, want %s' % (sql, args, got, want)))

    for i, kind, s, code, chk, ll, lp in c.execute('SELECT * FROM inv ORDER BY id').fetchall():
        a = (s, chk, ll, lp)
        if kind == 'geometry':
            expect('invalid: decode', 'SELECT geotini_decode(?, ?, ?, ?)', a, code)
            expect('invalid: decode_wkb', 'SELECT geotini_decode_wkb(?, ?, ?, ?)', a, code)
            expect('invalid: decode_geometry', 'SELECT geotini_decode_geometry(?, ?, ?, ?)', a, code)
            expect('invalid: canonical', 'SELECT geotini_canonical(?, checksum := ?, max_length := ?, max_positions := ?)',
                   a, code)
            expect('invalid: canonical at a target',
                   'SELECT geotini_canonical(?, 6, checksum := ?, max_length := ?, max_positions := ?)', a, code)
        else:
            expect('invalid: decode_line', 'SELECT geotini_decode_line(?, ?, ?, ?)', a, code)
    for i, kind, b, code, chk, ll, lp in c.execute('SELECT * FROM binv ORDER BY id').fetchall():
        a = (b, chk, ll, lp)
        if kind == 'geometry':
            expect('invalid bytes: decode', 'SELECT geotini_decode_value(?, ?, ?, ?)', a, code)
            expect('invalid bytes: decode_wkb', 'SELECT geotini_decode_wkb_value(?, ?, ?, ?)', a, code)
            expect('invalid bytes: decode_geometry', 'SELECT geotini_decode_geometry_value(?, ?, ?, ?)', a, code)
            expect('invalid bytes: canonical',
                   'SELECT geotini_canonical_value(?, checksum := ?, max_length := ?, max_positions := ?)', a, code)
            expect('invalid bytes: from_value', 'SELECT geotini_from_value(?, ?, ?, ?)', a, code)
        else:
            expect('invalid bytes: decode_line', 'SELECT geotini_decode_line_value(?, ?, ?, ?)', a, code)
    for i, kind, s, code, chk, ll, lp in c.execute("SELECT * FROM inv WHERE kind = 'geometry' ORDER BY id").fetchall():
        expect('invalid: to_value', 'SELECT geotini_to_value(?, ?, ?, ?)', (s, chk, ll, lp), code)
    for b, chk, ll, lp, code, line_code, canon_code in c.execute(
            'SELECT b, chk, ll, lp, code, line_code, canon_code FROM jbdec').fetchall():
        a = (b, chk, ll, lp)
        if code:
            expect('jsdiff bytes: from_value code', 'SELECT geotini_from_value(?, ?, ?, ?)', a, code)
        if line_code:
            expect('jsdiff bytes: decode_line code', 'SELECT geotini_decode_line_value(?, ?, ?, ?)', a, line_code)
        if canon_code:
            expect('jsdiff bytes: canonical code',
                   'SELECT geotini_canonical_value(?, checksum := ?, max_length := ?, max_positions := ?)', a,
                   canon_code)
    for s, chk, ll, lp in c.execute('SELECT s, chk, ll, lp FROM dec WHERE own AND line IS NULL').fetchall():
        expect('decode: decode_line of another type', 'SELECT geotini_decode_line(?, ?, ?, ?)', (s, chk, ll, lp),
               'WRONG_TYPE')
    rows = c.execute('SELECT s, chk, ll, lp, line_code, canon_code, to_p, to_zp, to_mp, to_chk, canon_to_code '
                     'FROM jdec').fetchall()
    for s, chk, ll, lp, line_code, canon_code, tp, tzp, tmp, tchk, canon_to_code in rows:
        if line_code:
            expect('jsdiff: decode_line code', 'SELECT geotini_decode_line(?, ?, ?, ?)', (s, chk, ll, lp), line_code)
        if canon_code:
            expect('jsdiff: canonical code', 'SELECT geotini_canonical(?, NULL, -1, -1, \'none\', ?, ?, ?)',
                   (s, chk, ll, lp), canon_code)
        if canon_to_code:
            expect('jsdiff: canonical at a target, code', 'SELECT geotini_canonical(?, ?, ?, ?, ?, ?, ?, ?)',
                   (s, tp, tzp, tmp, tchk, chk, ll, lp), canon_to_code)

    pt = '{"type":"Point","coordinates":[13.404954,52.520008]}'
    point5 = '{"type":"Point","coordinates":[13.40495,52.52001]}'
    values = [
        ('SELECT geotini_encode(?)', (pt,), 'DZqSC6hPP'),
        ('SELECT geotini_encode(?, 6)', (pt,), 'HAZGCClk6a'),
        ('SELECT geotini_encode(?, precision := 6)', (pt,), 'HAZGCClk6a'),
        ('SELECT geotini_encode(?::JSON, precision := 6)', (pt,), 'HAZGCClk6a'),
        ("SELECT geotini_encode(?, 6, checksum := 'full')", (pt,), '4MFgMjBBSydNAh6svhg'),
        ("SELECT geotini_encode(?, 6, checksum := 'true')", (pt,), '4MFgMjBBSydNAh6svhg'),
        ("SELECT geotini_encode(?, 6, checksum := 'short')", (pt,), '4MDgMjBBSydNArK'),
        ('SELECT geotini_encode(NULL::VARCHAR, 99)', (), None),
        ('SELECT geotini_encode(?, NULL)', (pt,), None),
        ('SELECT geotini_decode(NULL)', (), None),
        # NULL in, NULL out, before the options are looked at.
        ('SELECT geotini_decode(NULL, max_length := -5)', (), None),
        ('SELECT geotini_encode(NULL::VARCHAR, 99)', (), None),
        ("SELECT geotini_canonical(NULL, 99, to_checksum := 'crc')", (), None),
        ("SELECT geotini_decode('DZqSC6hPP', max_length := -1, max_positions := -1)", (), point5),
        ("SELECT geotini_decode('DZqSC6hPP', max_length := 9, max_positions := 2)", (), point5),
        ("SELECT geotini_decode('DZqSC6hPP')::JSON->>'type'", (), 'Point'),
        ("SELECT geotini_error('DZqSC6hPP', max_length := 8)", (), 'LIMIT_EXCEEDED'),
        ("SELECT geotini_error('DZqSC6hPP', max_positions := 1)", (), 'LIMIT_EXCEEDED'),
        ("SELECT geotini_error('DZqSC6hPP', checksum := true)", (), 'CHECKSUM'),
        ("SELECT geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA')", (), 'TKxjLqBqz8ABYgECRc8-ULQIUA'),
        ("SELECT geotini_canonical('4MDgMjBBSydNArK', 6)", (), 'HAZGCClk6a'),
        ("SELECT geotini_canonical('4MDgMjBBSydNArK', to_precision := 6)", (), 'HAZGCClk6a'),
        ("SELECT geotini_canonical('4MDgMjBBSydNArK', to_precision := 6, to_checksum := 'short')", (),
         '4MDgMjBBSydNArK'),
        ("SELECT geotini_canonical(NULL)", (), None),
        ("SELECT geotini_canonical('DZqSC6hPP', checksum := NULL)", (), None),
        ('SELECT geotini_encode_line([[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]])', (),
         'JXO9tgHjZgAJOtsCSe-KJgFAo4'),
        ('SELECT geotini_encode_line([]::DOUBLE[][])', (), 'IQ'),
        ("SELECT geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4')", (),
         [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]),
        ("SELECT geotini_decode_geometry('DZqSC6hPP')::VARCHAR", (), 'POINT (13.40495 52.52001)'),
        ("SELECT geotini_encode('POINT Z (1 2 3)'::GEOMETRY, 5, 1)", (), None),
        ("SELECT geotini_decode(geotini_encode('POINT ZM (1 2 3 4)'::GEOMETRY))", (),
         '{"type":"Point","coordinates":[1,2,3,4]}'),
        ("SELECT geotini_decode(geotini_encode('LINESTRING EMPTY'::GEOMETRY))", (),
         '{"type":"LineString","coordinates":[]}'),
        # Lines of different dimensions in one chunk (a bug in the crate's
        # decode_line_into, worked around in the extension).
        ("SELECT list(geotini_decode_line(s) ORDER BY i) FROM (VALUES (1, 'IUyWqA2KzAAJLDUBDUA'), "
         "(2, '4qQuWyWqA2KzAUknwACSSk-Ak-Ap2kwAAAST30'), (3, 'IUyWqA2KzAAJLDUBDUA')) t(i, s)", (),
         [[[1, 2], [3, 4]], [[1, 2, 3], [4, 5, 6], [7, 8, 9]], [[1, 2], [3, 4]]]),
        ("SELECT count(*) FROM read_geotini(?)", (os.path.join(HERE, 'shapes.txt'),), 3),
        # The binary form, with SPEC.md section 23.9's values.
        ('SELECT hex(geotini_encode_value(?))', (pt,), '0D9A920BA84F3C'),
        ("SELECT hex(geotini_encode_value(?, 6, checksum := 'full'))", (pt,), 'E0C1603230414B274D00803F65F9'),
        ("SELECT hex(geotini_encode_value(?, 6, checksum := 'short'))", (pt,), 'E0C0E03230414B274D004000'),
        ("SELECT hex(geotini_to_value('4MFgMjBBSydNAh6svhg'))", (), 'E0C1603230414B274D00803F65F9'),
        ("SELECT geotini_from_value(from_hex('0d9a920ba84f3c'))", (), 'DZqSC6hPP'),
        ("SELECT geotini_decode_value(from_hex('0d9a920ba84f3c'))", (), point5),
        ("SELECT geotini_decode_value(from_hex('0d9a920ba84f3c'), max_length := 7)", (), point5),
        ("SELECT geotini_error_value(from_hex('0d9a920ba84f3c'), max_length := 6)", (), 'LIMIT_EXCEEDED'),
        ("SELECT geotini_error_value(from_hex('00'), checksum := true)", (), 'CHECKSUM'),
        ("SELECT geotini_error_value(''::BLOB)", (), 'TRUNCATED'),
        ("SELECT geotini_error_value(from_hex('0000'))", (), 'TRAILING_DATA'),
        ("SELECT geotini_error_value(from_hex('445a71534336685050'))", (), 'TRUNCATED'),
        ("SELECT geotini_error_value(encode('DZqSC6hPP'))", (), 'TRUNCATED'),
        ("SELECT geotini_decode_value(NULL)", (), None),
        ("SELECT geotini_decode_value(NULL::VARCHAR)", (), None),
        ("SELECT geotini_decode_value(NULL, max_length := -5)", (), None),
        ("SELECT geotini_canonical_value(NULL)", (), None),
        ("SELECT geotini_canonical_value(NULL::VARCHAR, 99)", (), None),
        ("SELECT geotini_from_value(NULL)", (), None),
        ("SELECT geotini_to_value(NULL)", (), None),
        ("SELECT hex(geotini_canonical_value(geotini_to_value('4MDgMjBBSydNArK'), 6))", (), '1C0646082964E9A0'),
        ("SELECT geotini_decode_line_value(geotini_encode_line_value([[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]))",
         (), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]),
        ("SELECT geotini_decode_geometry_value(from_hex('0d9a920ba84f3c'))::VARCHAR", (), 'POINT (13.40495 52.52001)'),
        ("SELECT hex(geotini_encode_value('POINT (13.40495 52.52001)'::GEOMETRY))", (), '0D9A920BA84F3C'),
        ('SELECT octet_length(geotini_encode_value(?)) * 9 = length(geotini_encode(?)) * 7', (pt, pt), True),
        ("SELECT string_agg(geotini_decode_geometry(s)::VARCHAR, '; ') FROM read_geotini(?)",
         (os.path.join(HERE, 'shapes.txt'),), None),
    ]
    for sql, args, want in values:
        try:
            got = c.execute(sql, list(args)).fetchone()[0]
        except duckdb.Error as e:
            failures.append(('values', '%s %r: %s' % (sql, args, str(e).splitlines()[0])))
            continue
        if 'POINT Z (' in sql:
            want = c.execute("SELECT geotini_encode('{\"type\":\"Point\",\"coordinates\":[1,2,3]}', 5, 1)").fetchone()[0]
        if 'string_agg' in sql:
            want = c.execute("SELECT string_agg(geotini_decode_geometry(column0)::VARCHAR, '; ') "
                             "FROM read_csv(?, header = false)", [os.path.join(HERE, 'shapes.txt')]).fetchone()[0]
        if got != want:
            failures.append(('values', '%s %r: %r, want %r' % (sql, args, got, want)))
    errors = [
        ('SELECT geotini_encode(?, 16)', (pt,), 'INVALID_PRECISION'),
        ('SELECT geotini_encode(?, -1)', (pt,), 'INVALID_PRECISION'),
        ('SELECT geotini_encode(?, 5, 16)', (pt,), 'INVALID_PRECISION'),
        ('SELECT geotini_encode(?, 5, -2)', (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_encode(?, checksum := 'crc')", (pt,), 'INVALID_OPTION'),
        ("SELECT geotini_encode(?, favor := 'fast')", (pt,), 'INVALID_OPTION'),
        ("SELECT geotini_encode('nonsense', 16)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_encode('nonsense')", (), 'INVALID_GEOJSON'),
        ('SELECT geotini_encode(\'{"type":"LineString","coordinates":[[1,2],[1,2,3]]}\')', (), 'DIMENSION_MISMATCH'),
        ('SELECT geotini_encode(\'{"type":"Point","coordinates":[1e300,2]}\')', (), 'COORDINATE_TOO_LARGE'),
        ("SELECT geotini_encode_wkb('\\x01\\x02'::BLOB)", (), 'INVALID_WKB'),
        ("SELECT geotini_encode_wkb('\\x01\\x08\\x00\\x00\\x00\\x00\\x00\\x00\\x00'::BLOB)", (), 'UNSUPPORTED_GEOMETRY'),
        ("SELECT geotini_encode('POINT M (1 2 3)'::GEOMETRY)", (), 'UNSUPPORTED_GEOMETRY'),
        ('SELECT geotini_encode_line([[1,2],[1]])', (), 'INVALID_ARRAY'),
        ('SELECT geotini_encode_line([[1,2],NULL])', (), 'INVALID_ARRAY'),
        ('SELECT geotini_encode_line([[1,NULL]])', (), 'INVALID_ARRAY'),
        ("SELECT geotini_decode('DZqSC6hPP', max_length := -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode('nonsense!', max_positions := -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_try_decode('DZqSC6hPP', max_length := -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_canonical('DZqSC6hPP', to_z_precision := 3)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_canonical('DZqSC6hPP', 16)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_canonical('DZqSC6hPP', 5, to_checksum := 'crc')", (), 'INVALID_OPTION'),
        ("SELECT geotini_decode('DZqSC6hP')", (), 'TRUNCATED'),
        ("SELECT geotini_decode_line('DZqSC6hPP')", (), 'WRONG_TYPE'),
        # A string where a value goes (SPEC.md section 23.7). DuckDB would
        # cast a string literal to BLOB, and a string's characters as a
        # value can decode: CYlrU1wjl's are a Polygon nobody wrote.
        ("SELECT geotini_decode_value('CYlrU1wjl')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_decode_value(?)", ('CYlrU1wjl',), 'NOT_A_BLOB'),
        ("SELECT geotini_decode_value(s) FROM (VALUES ('DZqSC6hPP')) t(s)", (), 'NOT_A_BLOB'),
        ("SELECT geotini_try_decode_value('DZqSC6hPP')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_error_value('DZqSC6hPP')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_decode_line_value('JXO9tgHjZgAJOtsCSe-KJgFAo4')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_decode_wkb_value('DZqSC6hPP')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_canonical_value('DZqSC6hPP')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_canonical_value('DZqSC6hPP', 6)", (), 'NOT_A_BLOB'),
        ("SELECT geotini_from_value('DZqSC6hPP')", (), 'NOT_A_BLOB'),
        ("SELECT geotini_from_value('DZqSC6hPP', max_length := -5)", (), 'NOT_A_BLOB'),
        ("SELECT geotini_decode_value(from_hex('0d9a920ba84f3c'), max_length := -2)", (), 'INVALID_OPTION'),
        ("SELECT geotini_canonical_value(from_hex('0d9a920ba84f3c'), 16)", (), 'INVALID_PRECISION'),
        ("SELECT geotini_encode_value(?, 16)", (pt,), 'INVALID_PRECISION'),
        ("SELECT geotini_to_value('DZqSC6hPP', max_length := 8)", (), 'LIMIT_EXCEEDED'),
        ("SELECT geotini_decode_line_value(from_hex('0d9a920ba84f3c'))", (), 'WRONG_TYPE'),
    ]
    for sql, args, want in errors:
        expect('errors', sql, args, want)
    # The macro's parameter is BLOB, and DuckDB refuses a string literal for
    # it when it binds: a string never gets read as a value there either.
    got = code_of(c, "SELECT geotini_decode_geometry_value('DZqSC6hPP')")
    if not (got or '').startswith('OTHER Binder Error'):
        failures.append(('errors', 'geotini_decode_geometry_value of a string literal: %s' % got))
    # GEOMETRY holds collections 15 deep at most; deeper ones fail in
    # DuckDB's own cast, as the README says.
    deep = c.execute("SELECT min_by(s, id) FROM dec WHERE depth > 15").fetchone()[0]
    if deep is not None:
        got = code_of(c, 'SELECT geotini_decode_geometry(?)', (deep,))
        if not (got or '').startswith('OTHER Conversion Error'):
            failures.append(('errors', 'a GEOMETRY 16 deep: %s' % got))
        if code_of(c, 'SELECT geotini_decode_wkb(?)', (deep,)) is not None:
            failures.append(('errors', 'geotini_decode_wkb of a geometry 16 deep failed'))


def same_as_one_row(c, failures, sample):
    """Rows of the whole-table queries, against the same rows one query each."""
    random.seed(1)
    queries = [
        ('dec WHERE own', f'geotini_decode(s, {DEC})', 'SELECT geotini_decode(?, ?, ?, ?)', ('s', 'chk', 'll', 'lp')),
        ('dec WHERE own', f'geotini_decode_wkb(s, {DEC})', 'SELECT geotini_decode_wkb(?, ?, ?, ?)',
         ('s', 'chk', 'll', 'lp')),
        ('enc', f'geotini_encode(gj, {ENC})', "SELECT geotini_encode(?, ?, ?, ?, ?, 'size')",
         ('gj', 'p', 'zp', 'mpr', 'chk')),
        ('enc', 'geotini_encode(gj, p, zp, mpr, chk)', 'SELECT geotini_encode(?, ?, ?, ?, ?)',
         ('gj', 'p', 'zp', 'mpr', 'chk')),
        ('dec', f'geotini_decode_value(b, {DEC})', 'SELECT geotini_decode_value(?, ?, ?, ?)', ('b', 'chk', 'll', 'lp')),
        ('dec', f'geotini_from_value(b, {DEC})', 'SELECT geotini_from_value(?, ?, ?, ?)', ('b', 'chk', 'll', 'lp')),
        ('enc', f'geotini_encode_value(gj, {ENC})', "SELECT geotini_encode_value(?, ?, ?, ?, ?, 'size')",
         ('gj', 'p', 'zp', 'mpr', 'chk')),
    ]
    for table, expr, one, cols in queries:
        rows = c.execute('SELECT id, %s, %s FROM %s' % (expr, ', '.join(cols), table)).fetchall()
        for row in random.sample(rows, min(sample, len(rows))):
            got = c.execute(one, list(row[2:])).fetchone()[0]
            if got != row[1]:
                failures.append(('one row against the whole table', '%s id %s' % (expr, row[0])))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ext', required=True)
    ap.add_argument('--jsdiff', type=int, default=0)
    ap.add_argument('--seed', type=int, default=12345)
    ap.add_argument('--sample', type=int, default=300, help='cases run one row a statement as well')
    args = ap.parse_args()

    lines = []
    if args.jsdiff:
        r = subprocess.run(['node', os.path.join(HERE, 'jsdiff.mjs'), str(args.jsdiff), str(args.seed)],
                           capture_output=True, text=True, check=True)
        lines = [l for l in r.stdout.splitlines() if l]
        sys.stderr.write(r.stderr)

    c = duckdb.connect(config={'allow_unsigned_extensions': 'true'})
    c.execute("LOAD '%s'" % os.path.abspath(args.ext).replace('\\', '/'))
    print('duckdb %s, geotini %s, through Python %s' % (
        duckdb.__version__, c.execute('SELECT geotini_version()').fetchone()[0], sys.version.split()[0]))
    n = build(c, lines)
    failures = []
    for label, sql in CHECKS:
        try:
            ids = [r[0] for r in c.execute(sql + ' ORDER BY id').fetchall()]
        except duckdb.Error as e:
            failures.append((label, str(e).splitlines()[0]))
            continue
        if ids:
            failures.append((label, '%d cases, the first ids %s' % (len(ids), ids[:5])))
    per_statement(c, failures)
    same_as_one_row(c, failures, args.sample)

    print('%d decode, %d invalid and %d encode cases (vectors and jsdiff), %d invalid values, '
          '%d jsdiff strings and %d jsdiff values' % (n['dec'], n['inv'], n['enc'], n['binv'], n['jdec'], n['jbdec']))
    for label, detail in failures[:40]:
        print('FAIL %s: %s' % (label, detail))
    if failures:
        print('%d checks failed' % len(failures))
        sys.exit(1)
    print('every check passes')


if __name__ == '__main__':
    main()
