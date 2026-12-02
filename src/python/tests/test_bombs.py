"""Decompression bombs: forged counts are refused before anything is allocated.

SPEC.md section 15: every count is checked against the bits left, so a
decoder's output and its time are linear in the string, at most 24 points
per character.
"""

import time
import unittest

import geotini
from geotini import _dec, _ref

from .helpers import ALPHABET, bits

# time.perf_counter is Python 3.3 and newer.
_clock = getattr(time, 'perf_counter', time.time)

MOST = '0' * 23 + '1' + '1' * 26  # count 134,217,719, the largest there is


def _refused(s, line=False):
    t = _clock()
    try:
        geotini.decode_line(s) if line else geotini.decode(s)
    except geotini.GeotiniError as e:
        return e.code, _clock() - t
    raise AssertionError('accepted %r' % s[:40])


class Bombs(unittest.TestCase):
    def test_forged_counts(self):
        cases = [
            ('0010 00 0 ', False),        # LineString, paired mode
            ('0010 10 0 ', False),        # slope-fold
            ('0010 110 1 ', False),       # ortho, closed
            ('0010 00 0 ', True),         # through decode_line
            ('0100 00 0 ', False),        # rings of a Polygon
            ('10010 00 ', False),         # lines of a MultiLineString
            ('0110 00 ', False),          # polygons of a MultiPolygon
            ('10100 ', False),            # members of a GeometryCollection
            ('1110 001 0101 100000 00 0 ', False),  # wide LineString
            ('1110 001 0101 001000 0000 0 00 0 ', False),  # LineString with Z
        ]
        for prefix, line in cases:
            # A forged count, then a long tail that could hold a few
            # points: refused at the count, in microseconds, whatever the tail.
            for tail in ('', 'A' * 50000, '_' * 50000):
                code, took = _refused(bits(prefix + MOST) + tail, line)
                self.assertEqual(code, 'COUNT_TOO_LARGE', prefix)
                self.assertLess(took, 0.05, '%s took %.3f s' % (prefix, took))

    def test_count_at_the_bound(self):
        # A paired-mode path may claim m - 1 = 4 * bitsLeft points, and no
        # more. Past the bound it's COUNT_TOO_LARGE; at the bound the count
        # passes, and the string runs out of blocks later (TRUNCATED).
        anchor = '011000110010111010100000 0110101011001111110000000'  # P0 = (0, 0) at p5
        body = anchor + ' 0001' * 64  # then 64 all-zero blocks of 16 points
        for extra, code in ((1, 'COUNT_TOO_LARGE'), (0, 'TRUNCATED')):
            count_bits = 4
            for _ in range(5):
                total = 7 + count_bits + len(body.replace(' ', ''))
                left = total + (-total % 6) - 7 - count_bits
                v = 4 * left + extra + 1 + 8
                count = '0' * (v.bit_length() - 4) + format(v, 'b')
                count_bits = len(count)
            s = bits('0010 00 0 ' + count + ' ' + body)
            self.assertEqual(len(s) * 6 - 7 - len(count), left)
            code_got, took = _refused(s)
            self.assertEqual(code_got, code)

    def test_at_most_24_points_per_character(self):
        # The densest a real string gets: identical points, all-zero blocks.
        for n in (1000, 50000):
            pts = [[52.5, 13.4]] * n
            for favor in (None, 'size', 'speed'):
                s = geotini.encode_line(pts, favor=favor)
                self.assertLessEqual(n, 24 * len(s) + 1)
                t = _clock()
                self.assertEqual(len(geotini.decode_line(s)), n)
                self.assertLess(_clock() - t, 5.0)

    def test_deep_collections(self):
        # 32 nested collections decode; the 33rd is refused.
        s = bits('10100 ' + '1001 110 ' * 31 + '1000')
        self.assertEqual(geotini.decode(s)['type'], 'GeometryCollection')
        code, _ = _refused(bits('10100 ' + '1001 110 ' * 32 + '1000'))
        self.assertEqual(code, 'TOO_DEEP')
        # Deeper still, with a long tail: refused at depth 32, no recursion limit.
        code, took = _refused(bits('10100 ' + '1001 110 ' * 5000 + '1000'))
        self.assertEqual(code, 'TOO_DEEP')


def _eg3(n):
    """A count in Exp-Golomb of order 3, as bits."""
    b = bin(n + 8)[2:]
    return '0' * (len(b) - 4) + b


class _Forge(object):
    """A string of a given length whose every count is the largest the bounds
    rule lets through at that point, and 1 bits after the last field."""

    def __init__(self, chars):
        self.total = 6 * chars
        self.bits = ''

    def put(self, s):
        self.bits += s.replace(' ', '')
        return self

    def left(self, c):
        return self.total - len(self.bits) - len(c)

    def container(self):
        n = self.total // 4
        while n > self.left(_eg3(n)) // 4:
            n = self.left(_eg3(n)) // 4
        return self.put(_eg3(n))

    def path(self, split=False):
        k = 1 if split else 4
        n = 4 * self.total
        while n > k * self.left(_eg3(n)) + 1:
            n = k * self.left(_eg3(n)) + 1
        return self.put(_eg3(n))

    def collections(self):
        self.put('10100').container()
        for _ in range(31):
            self.put('110').container()
        return self

    def text(self):
        b = self.bits + '1' * (-len(self.bits) % 6)
        head = ''.join(ALPHABET[int(b[i:i + 6], 2)] for i in range(0, len(b), 6))
        return head + '_' * (self.total // 6 - len(head))


# After a path's count: a p5 first position of zero bits, then a block
# parameter in the long form the short one could write.
_FAIL = '0' * 49 + '00000000 00011'


def _adversarial(chars):
    F = _Forge
    return [
        ('path', F(chars).put('0010 00 0').path().put(_FAIL), 'NON_CANONICAL'),
        ('split path', F(chars).put('0010 10 0').path(True).put(_FAIL), 'NON_CANONICAL'),
        ('wide path with Z', F(chars).put('1110 001 0101 101000 0101 0 00 0').path()
         .put('0' * 18 + '00000000 000011'), 'NON_CANONICAL'),
        ('MultiLineString', F(chars).put('10010 00').container().put('0').path().put(_FAIL), 'NON_CANONICAL'),
        ('MultiPolygon', F(chars).put('0110 00').container().put('0').container().path().put(_FAIL),
         'NON_CANONICAL'),
        ('32 collections', F(chars).collections().put('111'), 'UNSUPPORTED_VERSION'),
        ('32 collections, MultiPolygon', F(chars).collections().put('101 00').container().put('0')
         .container().path().put(_FAIL), 'NON_CANONICAL'),
    ]


class CountsWithNothingBehind(unittest.TestCase):
    """A string can pass the bounds rule at every level at once: 32 nested
    collections of 1.5 million members each fit in a megabyte, and so does a
    path of 24 million points. A decoder that sized its output from each
    count would take gigabytes before it read the first member. The pure
    decoders build lists as they go; tracemalloc checks they still do. The
    compiled one allocates outside Python's view: the Rust crate's
    tests/bombs.rs counts its bytes."""

    def test_little_memory_and_refused_at_once(self):
        try:
            import tracemalloc
        except ImportError:  # Python 3.3 and older
            tracemalloc = None
        decoders = [
            ('decode', geotini.decode),
            ('_dec.decode', _dec.decode),
            ('_ref.decode', lambda s: _ref.decode(s, False)),
        ]
        for chars in (100000, 1000000):
            for name, forge, code in _adversarial(chars):
                s = forge.text()
                self.assertEqual(len(s), chars)
                for dname, fn in decoders:
                    if tracemalloc and dname != 'decode':
                        tracemalloc.start()
                    t = _clock()
                    try:
                        fn(s)
                        got = 'accepted'
                    except geotini.GeotiniError as e:
                        got = e.code
                    took = _clock() - t
                    if tracemalloc and dname != 'decode':
                        peak = tracemalloc.get_traced_memory()[1]
                        tracemalloc.stop()
                        # The string as bits in one integer, and a little.
                        self.assertLess(peak, 8 * chars + (1 << 20), '%s %s (%d)' % (dname, name, chars))
                    self.assertEqual(got, code, '%s %s (%d)' % (dname, name, chars))
                    self.assertLess(took, 1.0, '%s %s (%d): %.3f s' % (dname, name, chars, took))


if __name__ == '__main__':
    unittest.main()
