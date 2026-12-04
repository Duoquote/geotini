"""max_length and max_positions, counted exactly as SPEC.md section 14 says.

max_length is judged first of all, before the characters. max_positions is a
count from 0 that grows by 1 where each geometry begins, by 1 where each
polygon begins, by 1 for a Point's position, and by 1 + m (+1 if closed)
for each path once its count has passed the bounds rule; the string is
refused as soon as the count is above the limit. So a valid string decodes
at a limit equal to what it holds, and is refused one below it, on every
decoder: the public one, the fast one counting (it skips counting only a
string too short to pass the limit) and the spec decoder.
"""

import unittest

import geotini
from geotini import _dec, _ref

from .helpers import bits, decode_options, holds, load, raised

try:
    from geotini import _native
except ImportError:  # pragma: no cover - the pure-only runs
    _native = None

INF = float('inf')


def code(fn, *args, **kw):
    try:
        fn(*args, **kw)
    except geotini.GeotiniError as e:
        return e.code
    return 'ok'


class MaxLength(unittest.TestCase):
    def test_first_of_all(self):
        for fn in (geotini.decode, geotini.decode_line, geotini.canonical):
            self.assertEqual(code(fn, '!!!', max_length=2), 'LIMIT_EXCEEDED')
            self.assertEqual(code(fn, '!!', max_length=2), 'BAD_CHARACTER')
            self.assertEqual(code(fn, 'A', max_length=0), 'LIMIT_EXCEEDED')
            # The empty string is TRUNCATED at any limit.
            for limit in (0, 1, None, INF):
                self.assertEqual(code(fn, '', max_length=limit), 'TRUNCATED')
            self.assertEqual(code(fn, 'DZqSC6hPP', max_length=9, checksum=True), 'CHECKSUM')
            self.assertEqual(code(fn, 'DZqSC6hPP', max_length=8, checksum=True), 'LIMIT_EXCEEDED')

    def test_utf8_bytes(self):
        # max_length counts a string's UTF-8 bytes (SPEC.md section 14), and
        # an unpaired surrogate 3, the bytes of U+FFFD. In every module that
        # reads strings: the pure one, and the compiled one when it's built.
        import sys
        from geotini import _pure
        cases = [('\u00e9', 2), ('\U0001F600', 4), ('\ud800', 3), ('DZqSC6hPP\u00e9', 11), ('A\u20ac', 4),
                 ('\ud800DZqSC6hPP', 12), ('DZq\U0001F600SC6hPP', 13)]
        # Two surrogates that are a pair: on a narrow build (3.2 and older
        # built from source) that's the same string as U+1F600, 4 bytes.
        if sys.maxunicode > 0xFFFF:
            cases.append(('\ud83d\ude00', 6))
        fns = [_pure.decode, _pure.decode_line, _pure.canonical, _pure.to_value]
        if _native is not None:
            fns += [getattr(_native, n) for n in ('decode', 'decode_line', 'canonical', 'to_value')
                    if hasattr(_native, n)]
            fns.append(lambda s, **kw: _native.decode_ragged([s], **kw))
        for fn in fns:
            for s, n in cases:
                self.assertEqual(code(fn, s, max_length=n - 1), 'LIMIT_EXCEEDED', (fn, s))
                self.assertEqual(code(fn, s, max_length=n), 'BAD_CHARACTER', (fn, s))
                self.assertEqual(code(fn, s, max_length=n * 4), 'BAD_CHARACTER', (fn, s))
                self.assertEqual(code(fn, s), 'BAD_CHARACTER', (fn, s))
                self.assertEqual(code(_ref.decode, s, False, False, n - 1), 'LIMIT_EXCEEDED')

    def test_default(self):
        # 2^24 characters: one more is refused before anything is read.
        long = 'A' * (1 << 24)
        self.assertEqual(code(geotini.decode, long), 'TRAILING_DATA')
        self.assertEqual(code(geotini.decode, long + 'A'), 'LIMIT_EXCEEDED')
        self.assertEqual(code(geotini.decode, long + '!'), 'LIMIT_EXCEEDED')
        self.assertEqual(code(geotini.decode, long + '!', max_length=INF), 'BAD_CHARACTER')
        self.assertEqual(code(_ref.decode, long + 'A'), 'LIMIT_EXCEEDED')


class MaxPositions(unittest.TestCase):
    def test_every_vector_at_what_it_holds(self):
        n = 0
        for c in load('decode.json'):
            line = c['kind'] == 'line'
            s = c['string']
            want = c['line'] if line else c['geometry']
            h = holds(want, line)
            kw = decode_options(c.get('options'))
            kw.pop('max_positions', None)
            require = kw.get('checksum') in (True, 'short')
            fn = geotini.decode_line if line else geotini.decode
            self.assertEqual(fn(s, max_positions=h, **kw), want, s)
            self.assertEqual(code(fn, s, max_positions=h - 1, **kw), 'LIMIT_EXCEEDED', (s, h))
            self.assertEqual(code(geotini.canonical, s, max_positions=h - 1, **kw), 'LIMIT_EXCEEDED', s)
            self.assertEqual(_ref.decode(s, line, require, None, h), want, s)
            self.assertEqual(code(_ref.decode, s, line, require, None, h - 1), 'LIMIT_EXCEEDED', (s, h))
            # The fast decoder's counting copy, wherever it takes the string.
            try:
                got = _dec.fast_decode(s, line, require, h)
            except _dec._Bail:
                continue
            n += 1
            self.assertEqual(got, want, s)
            self.assertRaises(_dec._Bail, _dec.fast_decode, s, line, require, h - 1)
        self.assertGreater(n, 3000)

    def test_what_counts(self):
        def at(s, line=False):
            """The least max_positions the string decodes at."""
            fn = geotini.decode_line if line else geotini.decode
            lo = 0
            while code(fn, s, max_positions=lo) == 'LIMIT_EXCEEDED':
                lo += 1
            return lo
        e = geotini.encode
        line = [[1, 2], [3, 4], [5, 6]]
        self.assertEqual(at(e({'type': 'Point', 'coordinates': []})), 1)
        self.assertEqual(at(e({'type': 'Point', 'coordinates': [1, 2]})), 2)
        self.assertEqual(at(e({'type': 'LineString', 'coordinates': []})), 2)
        self.assertEqual(at(e({'type': 'LineString', 'coordinates': line})), 5)
        self.assertEqual(at(geotini.encode_line(line), True), 5)
        # A closed path counts its repeated first position.
        self.assertEqual(at(e({'type': 'LineString', 'coordinates': line + [line[0]]})), 6)
        self.assertEqual(at(e({'type': 'Polygon', 'coordinates': []})), 2)
        self.assertEqual(at(e({'type': 'Polygon', 'coordinates': [line + [line[0]], []]})), 1 + 1 + 5 + 1)
        self.assertEqual(at(e({'type': 'MultiPolygon', 'coordinates': [[], [[]]]})), 1 + 1 + 1 + 1)
        self.assertEqual(at(e({'type': 'MultiPoint', 'coordinates': line + [line[0]]})), 1 + 1 + 4)
        self.assertEqual(at(e({'type': 'MultiLineString', 'coordinates': [[], line]})), 1 + 1 + 4)
        self.assertEqual(at(e({'type': 'GeometryCollection', 'geometries': [
            {'type': 'Point', 'coordinates': [1, 2]}, {'type': 'GeometryCollection', 'geometries': []}]})), 1 + 2 + 1)
        # With Z and M, a position still counts 1.
        self.assertEqual(at(e({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})), 4)

    def test_collections_count_before_their_depth(self):
        # The 33rd nested collection is TOO_DEEP only if the limit allows 33.
        s = bits('10100 ' + '1001 110 ' * 32 + '1000')
        self.assertEqual(code(geotini.decode, s), 'TOO_DEEP')
        self.assertEqual(code(geotini.decode, s, max_positions=33), 'TOO_DEEP')
        self.assertEqual(code(geotini.decode, s, max_positions=32), 'LIMIT_EXCEEDED')
        # A member type 7 is judged before the member counts.
        s = bits('10100 1001 111 000000')
        self.assertEqual(code(geotini.decode, s, max_positions=1), 'UNSUPPORTED_VERSION')
        self.assertEqual(code(geotini.decode, s, max_positions=0), 'LIMIT_EXCEEDED')

    def test_a_path_counts_after_its_count_is_judged(self):
        # LineString p5, mode 0, closed, m = 0: EMPTY_CLOSED_PATH comes first.
        s = bits('0010 00 1 1000')
        self.assertEqual(code(geotini.decode, s, max_positions=1), 'EMPTY_CLOSED_PATH')
        # And before the first position is read: a path that would hold 4
        # with nothing after its count is refused at the count.
        s = bits('0010 00 0 1011')
        self.assertEqual(code(geotini.decode, s), 'TRUNCATED')
        self.assertEqual(code(geotini.decode, s, max_positions=4), 'LIMIT_EXCEEDED')
        self.assertEqual(code(geotini.decode, s, max_positions=5), 'TRUNCATED')

    def test_long_strings_are_counted(self):
        # A closed line of identical points: all-zero blocks, 4 bits for 16
        # points, so about 21 positions to a character. It holds m + 3.
        for m, limit in ((50000, None), ((1 << 20) - 3, None), ((1 << 20) - 2, None), (70000, 70002)):
            n = m - 1
            count = bin(m + 8)[2:]
            blocks = '00000000 11010 ' + '0001 ' * ((n + 15) // 16 - 1)
            anchor = '011000110010111010100000 0110101011001111110000000'
            s = bits('0010 00 1 ' + '0' * (len(count) - 4) + count + ' ' + anchor + ' ' + blocks)
            held = m + 3
            kw = {} if limit is None else {'max_positions': limit}
            refused = held > (limit or 1 << 20)
            for fn in (geotini.decode_line, geotini.decode):
                self.assertEqual(code(fn, s, **kw), 'LIMIT_EXCEEDED' if refused else 'ok', (m, limit))
                self.assertEqual(code(fn, s, max_positions=held), 'ok')
                self.assertEqual(code(fn, s, max_positions=held - 1), 'LIMIT_EXCEEDED')
            self.assertEqual(len(geotini.decode_line(s, max_positions=INF)), m + 1)
        self.assertEqual(raised(geotini.GeotiniError, _ref.decode, s, False, False, None, held - 1).code,
                         'LIMIT_EXCEEDED')


if __name__ == '__main__':
    unittest.main()
