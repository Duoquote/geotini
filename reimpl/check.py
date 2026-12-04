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

The binary form (SPEC.md section 23) is decode_bin.py, written from that
section alone on top of decode.py. Every `binary` of decode.json and of
binary-decode.json must decode to the case's result and turn into the case's
string and back, every value in binary-invalid.json must be refused with its
code, by the decoder and by the conversion, and every string in invalid.json
must be refused by the conversion with the code the decoder gives it.
"""

import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from decode import GeotiniError, decode, decode_line  # noqa: E402
from decode_bin import decode_bytes, decode_line_bytes, from_bytes, to_bytes  # noqa: E402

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
    binary()
    allocation()
    linear()


def fail(message):
    print('FAIL ' + message, file=sys.stderr)
    sys.exit(1)


def code_of(fn, *args, **kwargs):
    """The code a call is refused with, or None when it returns."""
    try:
        fn(*args, **kwargs)
    except GeotiniError as e:
        return e.code
    return None


def has_checksum_bytes(v):
    """has_checksum for a value: the same two bits, the last of the second
    byte and the first of the third."""
    return len(v) >= 3 and v[0] >> 4 == 14 and ((v[1] & 1) << 1 | v[2] >> 7) in (1, 2)


# Appended to a refused value, as TAILS are to a refused string.
BYTE_TAILS = (b'\x00', b'\x00' * 12, b'\xff', b'\x80' + b'\x00' * 19)


def binary():
    """The binary form: decode_bin.py against the `binary` fields and the two
    files of values."""
    decoded = converted = refused = appended = optioned = 0
    for name in ('decode.json', 'binary-decode.json'):
        for case in json.loads((VECTORS / name).read_text(encoding='utf-8'))['cases']:
            v, s, line = bytes.fromhex(case['binary']), case['string'], case['kind'] == 'line'
            opts = options(case)
            optioned += bool(opts)
            try:
                got = decode_line_bytes(v, **opts) if line else decode_bytes(v, **opts)
            except GeotiniError as e:
                fail(f'{name}: refused the valid value {case["binary"]} {opts}: {e.code} {e}')
            for what, expected in (('value', case['line'] if line else case['geometry']), ('integers', divided(case))):
                d = same(got, expected)
                if d:
                    fail(f'{name}: {case["kind"]} {case["binary"]} {what}{d}')
            decoded += 1
            # The two forms correspond (section 23.5), and convert both ways
            # (section 23.6). In binary-decode.json the options are for the
            # value alone, so the string is converted without them.
            if from_bytes(v, **opts) != s:
                fail(f'{name}: from_bytes({case["binary"]}) is {from_bytes(v, **opts)!r}, expected {s!r}')
            if to_bytes(s, **(opts if name == 'decode.json' else {})) != v:
                fail(f'{name}: to_bytes({s!r}) is not {case["binary"]}')
            if case['canonical'] is not True and to_bytes(case['canonical']).hex() != case['canonicalBinary']:
                fail(f'{name}: to_bytes({case["canonical"]!r}) is not {case["canonicalBinary"]}')
            converted += 1
    for case in json.loads((VECTORS / 'binary-invalid.json').read_text(encoding='utf-8'))['cases']:
        v, line = bytes.fromhex(case['binary']), case['kind'] == 'line'
        opts = options(case)
        optioned += bool(opts)
        fn = decode_line_bytes if line else decode_bytes
        code = code_of(fn, v, **opts)
        if code != case['code']:
            fail(f'{case["kind"]} value {case["binary"]} {opts}: {code or "accepted"}, expected {case["code"]}')
        if not line and code_of(from_bytes, v, **opts) != code:
            fail(f'from_bytes({case["binary"]}) {opts}: {code_of(from_bytes, v, **opts)}, expected {code}')
        refused += 1
        if code not in LENGTH_CODES and not has_checksum_bytes(v) and 'max_length' not in opts:
            for tail in BYTE_TAILS:
                if code_of(fn, v + tail, **opts) != code:
                    fail(f'{case["kind"]} value {case["binary"]} + {tail.hex()}: {code_of(fn, v + tail, **opts)}, expected {code} as without it')
                appended += 1
    strings = 0
    for case in json.loads((VECTORS / 'invalid.json').read_text(encoding='utf-8'))['cases']:
        if case['kind'] == 'line':
            continue
        code = code_of(to_bytes, case['string'], **options(case))
        if code != case['code']:
            fail(f'to_bytes({case["string"]!r}) {options(case)}: {code or "accepted"}, expected {case["code"]}')
        strings += 1
    if optioned < 100:
        fail(f'only {optioned} cases of the binary form set a decoder option')
    print(f'PASS, the binary form: {decoded} values decoded exactly, {converted} turned into their string and back, '
          f'{refused} invalid values refused with the expected code, {appended} with bytes appended still refused with it, '
          f'{strings} invalid strings refused by to_bytes with their code; {optioned} of the cases set a decoder option')


def allocation(size=100_000):
    """Counts that pass the bounds rule at every level at once, with data
    refused right after them: 32 nested collections of 15,000 members each,
    a MultiPolygon, its rings and a path of 2.4 million points all fit in
    100,000 characters, so a decoder that sized its output from each count
    would take far more than the string; tracemalloc checks this one doesn't.
    That's with the limit on positions lifted. With the default one, every
    string whose path claims more than 2^20 positions is LIMIT_EXCEEDED at
    the count. The same bits as a value of 100,000 bytes hold a third more,
    up to 32 positions a byte (SPEC.md section 23.4), and are refused the
    same way."""
    import tracemalloc

    def eg3(n):
        b = format(n + 8, 'b')
        return '0' * (len(b) - 4) + b

    def forge(steps, total):
        """`total` bits, and in place of 'n', 'm' and 's' the largest container
        count, paired-mode point count and split-mode point count that pass."""
        bits = ''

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
        return bits + '1' * (total - len(bits))

    def as_string(bits):
        return ''.join(ALPHABET[int(bits[i:i + 6], 2)] for i in range(0, len(bits), 6))

    def as_value(bits):
        return int(bits, 2).to_bytes(len(bits) // 8, 'big')

    fail_bits = '0' * 49 + '00000000 00011'  # p5 first position, then a long-form parameter
    gcs = ['10100', 'n'] + ['110', 'n'] * 31
    cases = [
        ('path', ['0010 00 0', 'm', fail_bits], 'NON_CANONICAL'),
        ('split path', ['0010 10 0', 's', fail_bits], 'NON_CANONICAL'),
        ('wide path with Z', ['1110 001 0101 101000 0101 0 00 0', 'm', '0' * 18 + '00000000 000011'], 'NON_CANONICAL'),
        ('MultiLineString', ['10010 00', 'n', '0', 'm', fail_bits], 'NON_CANONICAL'),
        ('MultiPolygon', ['0110 00', 'n', '0', 'n', 'm', fail_bits], 'NON_CANONICAL'),
        ('32 collections', gcs + ['111'], 'UNSUPPORTED_VERSION'),
        ('32 collections, MultiPolygon', gcs + ['101 00', 'n', '0', 'n', 'm', fail_bits], 'NON_CANONICAL'),
    ]
    for form, unit, make, read in (('string', 6, as_string, decode), ('value', 8, as_value, decode_bytes)):
        limited = 0
        for name, steps, code in cases:
            s = make(forge(steps, unit * size))
            for lifted in (True, False):
                tracemalloc.start()
                try:
                    read(s, max_positions=None) if lifted else read(s)
                    got = 'accepted'
                except GeotiniError as e:
                    got = e.code
                peak = tracemalloc.get_traced_memory()[1]
                tracemalloc.stop()
                limited += got == 'LIMIT_EXCEEDED'
                if (got != code and (lifted or got != 'LIMIT_EXCEEDED')) or peak > 4 * size + (1 << 20):
                    fail(f'{form} {name}: {got} (expected {code}), {peak} bytes at the peak')
        if limited != 5:
            fail(f'{limited} of the {form}s were over the default limit on positions, expected 5')
        print(f'PASS: {len(cases)} {form}s of {size:,} {"characters" if unit == 6 else "bytes"} with counts at the bounds rule '
              f'refused, in little memory, {limited} of them at the count with the default limit on positions')


def linear(small=20_000, large=200_000):
    """Reading takes time in proportion to the length. A decoder in a language
    with integers of any size keeps the bits it has loaded and not yet read
    in one integer, and must drop the bits it has read: without the mask
    that does it, both decoders here pass every vector and take quadratic
    time, seconds for a few hundred kilobytes. So a LineString of random
    steps, 42 bits each, is read at two lengths, as a string and as a value,
    and the longer one must not take much more time per unit than the
    shorter."""
    import random
    import time

    def eg3(n):
        b = format(n + 8, 'b')
        return '0' * (len(b) - 4) + b

    def line(bits_wanted):
        r = random.Random(bits_wanted)
        blocks = []
        for i in range(bits_wanted // (16 * 42 + 1)):
            # k = 20, in the long form after the 3 of precision 5, then in the
            # short one; 16 pairs of class 0
            head = '00000000' + '10100' if i == 0 else '1'
            blocks.append(head + ''.join('11' + format(r.randrange(1 << 20), '020b') + format(r.randrange(1 << 20), '020b') for _ in range(16)))
        m = 1 + 16 * len(blocks)
        return '0010' + '00' + '0' + eg3(m) + '0' * 49 + ''.join(blocks), m

    for form, unit, read in (('string', 6, decode_line), ('value', 8, decode_line_bytes)):
        per = []
        for size in (small, large):
            bits, m = line(unit * size)
            bits += '0' * (-len(bits) % unit)
            src = (''.join(ALPHABET[int(bits[i:i + 6], 2)] for i in range(0, len(bits), 6)) if unit == 6
                   else int(bits, 2).to_bytes(len(bits) // 8, 'big'))
            best = float('inf')
            for _ in range(3):
                t = time.perf_counter()
                got = read(src, max_positions=None)
                best = min(best, time.perf_counter() - t)
            if len(got) != m:
                fail(f'a line of {m} points as a {form} gave {len(got)}')
            per.append(best / len(src))
        if per[1] > 3 * per[0]:
            fail(f'a {form} of {large:,} units took {per[1] / per[0]:.1f} times as long per unit as one of {small:,}: '
                 'reading is slower than linear')
        print(f'PASS: lines as {form}s of {small:,} and {large:,} units read in linear time '
              f'({per[1] / per[0]:.2f} times as long per unit for the longer one)')


if __name__ == '__main__':
    main()
