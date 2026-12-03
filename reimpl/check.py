"""Runs the clean-room Python decoder (decode.py) against ../vectors/.

    py reimpl/check.py        (or python3 reimpl/check.py)

Every case in decode.json must decode to its geometry or line, double for
double, and to its integers divided by 10^precision. Every case in
invalid.json must be refused with its error code, and keep that code with
more characters appended when the code doesn't depend on the length (below).
A case can carry `options` for the decoder: a required check and the two
limits of SPEC.md section 14. They're passed on, each under its Python name.
The `canonical` field of decode.json and the two encode files are skipped:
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
# (SPEC.md section 14), so appending characters keeps its code. TRUNCATED
# and TRAILING_DATA depend on the length (the bounds rule of section 15
# refuses with TRUNCATED too), and a check, short or full, moves with the
# end of the string, so those are left out. COUNT_TOO_LARGE stays in: it's
# a count with more than 23 leading zeros, whatever follows it.
LENGTH_CODES = {'TRUNCATED', 'TRAILING_DATA'}
ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
TAILS = ('A', 'AAAAAAAAAAAA', '_', 'gAAAAAAAAAAAAAAAAAAA')


OPTIONS = {'checksum': 'checksum', 'maxLength': 'max_length', 'maxPositions': 'max_positions'}


def options(case):
    """The decoder options of a case as keyword arguments."""
    return {OPTIONS[k]: v for k, v in case.get('options', {}).items()}


def has_checksum(s):
    """An extended header (first character 4 to 7) whose 2-bit check field,
    bits 15 and 16 of the string, says short (01) or full (10): SPEC.md
    section 3. The reserved value 11 is refused before any check is looked at."""
    return len(s) >= 3 and '4' <= s[0] <= '7' and s[2] in ALPHABET and (ALPHABET.index(s[2]) >> 1) & 3 in (1, 2)


def main():
    decoded = refused = appended = optioned = 0
    for case in json.loads((VECTORS / 'decode.json').read_text(encoding='utf-8'))['cases']:
        s, line = case['string'], case['kind'] == 'line'
        want = case['line'] if line else case['geometry']
        opts = options(case)
        optioned += bool(opts)
        try:
            got = decode_line(s, **opts) if line else decode(s, **opts)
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
        opts = options(case)
        optioned += bool(opts)
        try:
            got = decode_line(s, **opts) if case['kind'] == 'line' else decode(s, **opts)
        except GeotiniError as e:
            if e.code != case['code']:
                print(f'FAIL {case["kind"]} {s!r} {opts}: refused with {e.code}, expected {case["code"]}', file=sys.stderr)
                sys.exit(1)
            refused += 1
            # A limit on length is about the length, so it's left out as well.
            # One on positions isn't: a string over it is over it with more appended.
            if e.code not in LENGTH_CODES and not has_checksum(s) and 'max_length' not in opts:
                for tail in TAILS:
                    try:
                        decode_line(s + tail, **opts) if case['kind'] == 'line' else decode(s + tail, **opts)
                        code = None
                    except GeotiniError as e2:
                        code = e2.code
                    if code != e.code:
                        print(f'FAIL {case["kind"]} {s!r} + {tail!r}: {code}, expected {e.code} as without it', file=sys.stderr)
                        sys.exit(1)
                    appended += 1
            continue
        print(f'FAIL {case["kind"]} {s!r} {opts}: accepted, expected {case["code"]}: {got!r}', file=sys.stderr)
        sys.exit(1)
    if optioned < 60:
        print(f'FAIL only {optioned} cases with decoder options', file=sys.stderr)
        sys.exit(1)
    print(f'PASS: {decoded} strings decoded exactly, {refused} invalid strings refused with the expected code, '
          f'{appended} with characters appended still refused with it; {optioned} of the cases set a decoder option')
    allocation()


def allocation(chars=100_000):
    """Counts that pass the bounds rule at every level at once, with data
    refused right after them: 32 nested collections of 15,000 members each,
    a MultiPolygon, its rings and a path of 2.4 million points all fit in
    100,000 characters, so a decoder that sized its output from each count
    would take far more than the string; tracemalloc checks this one doesn't.
    That's with the limit on positions lifted. With the default one, every
    string whose path claims more than 2^20 positions is LIMIT_EXCEEDED at
    the count."""
    import tracemalloc

    def eg3(n):
        b = format(n + 8, 'b')
        return '0' * (len(b) - 4) + b

    def forge(steps):
        """Bits, and in place of 'n', 'm' and 's' the largest container count,
        paired-mode point count and split-mode point count that pass."""
        total, bits = 6 * chars, ''

        def most(s, c):
            left = total - len(bits) - len(c)
            return {'n': left // 4, 'm': 4 * left + 1, 's': left + 1}[s]

        for s in steps:
            if s in ('n', 'm', 's'):
                n = 4 * total
                while n > most(s, eg3(n)):
                    n = most(s, eg3(n))
                bits += eg3(n)
            else:
                bits += s.replace(' ', '')
        bits += '1' * (total - len(bits))
        return ''.join(ALPHABET[int(bits[i:i + 6], 2)] for i in range(0, total, 6))

    fail = '0' * 49 + '00000000 00011'  # p5 first position, then a long-form parameter
    gcs = ['10100', 'n'] + ['110', 'n'] * 31
    cases = [
        ('path', ['0010 00 0', 'm', fail], 'NON_CANONICAL'),
        ('split path', ['0010 10 0', 's', fail], 'NON_CANONICAL'),
        ('wide path with Z', ['1110 001 0101 101000 0101 0 00 0', 'm', '0' * 18 + '00000000 000011'], 'NON_CANONICAL'),
        ('MultiLineString', ['10010 00', 'n', '0', 'm', fail], 'NON_CANONICAL'),
        ('MultiPolygon', ['0110 00', 'n', '0', 'n', 'm', fail], 'NON_CANONICAL'),
        ('32 collections', gcs + ['111'], 'UNSUPPORTED_VERSION'),
        ('32 collections, MultiPolygon', gcs + ['101 00', 'n', '0', 'n', 'm', fail], 'NON_CANONICAL'),
    ]
    limited = 0
    for name, steps, code in cases:
        s = forge(steps)
        for lifted in (True, False):
            tracemalloc.start()
            try:
                decode(s, max_positions=None) if lifted else decode(s)
                got = 'accepted'
            except GeotiniError as e:
                got = e.code
            peak = tracemalloc.get_traced_memory()[1]
            tracemalloc.stop()
            limited += got == 'LIMIT_EXCEEDED'
            if (got != code and (lifted or got != 'LIMIT_EXCEEDED')) or peak > 4 * chars + (1 << 20):
                print(f'FAIL {name}: {got} (expected {code}), {peak} bytes at the peak', file=sys.stderr)
                sys.exit(1)
    if limited != 5:
        print(f'FAIL {limited} of the strings were over the default limit on positions, expected 5', file=sys.stderr)
        sys.exit(1)
    print(f'PASS: {len(cases)} strings with counts at the bounds rule refused, in little memory, '
          f'{limited} of them at the count with the default limit on positions')


if __name__ == '__main__':
    main()
