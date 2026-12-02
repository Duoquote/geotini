"""Runs the clean-room Python decoder (decode.py) against ../vectors/.

    py reimpl/check.py        (or python3 reimpl/check.py)

Every case in decode.json must decode to its geometry or line, double for
double, and to its integers divided by 10^precision. Every case in
invalid.json must be refused with its error code, and keep that code with
more characters appended when the code doesn't depend on the length (below).
encode.json is skipped:
this is a decoder, written from SPEC.md alone to show the spec is enough.
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from decode import GeotiniError, decode, decode_line  # noqa: E402

VECTORS = Path(__file__).resolve().parent.parent / 'vectors'


def same(a, b, path=''):
    """Exact equality; numbers compare as IEEE doubles, with the sign of zero."""
    if isinstance(a, (int, float)) and isinstance(b, (int, float)):
        fa, fb = float(a), float(b)
        if fa != fb or math.copysign(1.0, fa) != math.copysign(1.0, fb):
            return f'{path}: {fa!r} != {fb!r}'
        return ''
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return f'{path}: length {len(a)} != {len(b)}'
        for i, (x, y) in enumerate(zip(a, b)):
            d = same(x, y, f'{path}[{i}]')
            if d:
                return d
        return ''
    if isinstance(a, dict) and isinstance(b, dict):
        if a.keys() != b.keys():
            return f'{path}: keys {sorted(a)} != {sorted(b)}'
        for k in a:
            d = same(a[k], b[k], f'{path}.{k}')
            if d:
                return d
        return ''
    return '' if a == b else f'{path}: {a!r} != {b!r}'


def divided(case):
    """The expected value rebuilt from the integers: each one divided by 10^p."""
    p = [case['precision'], case['precision'], case.get('zPrecision', 0), case.get('mPrecision', 0)]

    def pos(q):
        return [v / 10 ** p[i] for i, v in enumerate(q)]

    def walk(c):
        return pos(c) if c and not isinstance(c[0], list) else [walk(x) for x in c]

    def geom(g):
        if 'geometries' in g:
            return {'type': g['type'], 'geometries': [geom(x) for x in g['geometries']]}
        return {'type': g['type'], 'coordinates': walk(g['coordinates'])}

    return [pos(q) for q in case['integers']] if case['kind'] == 'line' else geom(case['integers'])


# A refusal found inside the string doesn't depend on what follows it
# (SPEC.md section 14), so appending characters keeps its code. TRUNCATED,
# TRAILING_DATA and COUNT_TOO_LARGE depend on the length, and a checksum
# moves with the end of the string, so those are left out.
LENGTH_CODES = {'TRUNCATED', 'TRAILING_DATA', 'COUNT_TOO_LARGE'}
ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
TAILS = ('A', 'AAAAAAAAAAAA', '_', 'gAAAAAAAAAAAAAAAAAAA')


def has_checksum(s):
    return len(s) >= 3 and '4' <= s[0] <= '7' and s[2] in ALPHABET and (ALPHABET.index(s[2]) >> 2) & 1


def main():
    decoded = refused = appended = 0
    for case in json.loads((VECTORS / 'decode.json').read_text(encoding='utf-8'))['cases']:
        s, line = case['string'], case['kind'] == 'line'
        want = case['line'] if line else case['geometry']
        try:
            got = decode_line(s) if line else decode(s)
        except GeotiniError as e:
            print(f'FAIL refused a valid {case["kind"]} {s!r}: {e.code} {e}', file=sys.stderr)
            sys.exit(1)
        for what, expected in (('value', want), ('integers', divided(case))):
            d = same(got, expected)
            if d:
                print(f'FAIL {case["kind"]} {s!r} {what}{d}', file=sys.stderr)
                sys.exit(1)
        decoded += 1
    for case in json.loads((VECTORS / 'invalid.json').read_text(encoding='utf-8'))['cases']:
        s = case['string']
        try:
            got = decode_line(s) if case['kind'] == 'line' else decode(s)
        except GeotiniError as e:
            if e.code != case['code']:
                print(f'FAIL {case["kind"]} {s!r}: refused with {e.code}, expected {case["code"]}', file=sys.stderr)
                sys.exit(1)
            refused += 1
            if e.code not in LENGTH_CODES and not has_checksum(s):
                for tail in TAILS:
                    try:
                        decode_line(s + tail) if case['kind'] == 'line' else decode(s + tail)
                        code = None
                    except GeotiniError as e2:
                        code = e2.code
                    if code != e.code:
                        print(f'FAIL {case["kind"]} {s!r} + {tail!r}: {code}, expected {e.code} as without it', file=sys.stderr)
                        sys.exit(1)
                    appended += 1
            continue
        print(f'FAIL {case["kind"]} {s!r}: accepted, expected {case["code"]}: {got!r}', file=sys.stderr)
        sys.exit(1)
    print(f'PASS: {decoded} strings decoded exactly, {refused} invalid strings refused with the expected code, '
          f'{appended} with characters appended still refused with it')


if __name__ == '__main__':
    main()
