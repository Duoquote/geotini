"""Decompression bombs: forged counts are refused before anything is allocated.

SPEC.md section 15: every count is checked against the bits left, and one
the rest of the string can't hold is TRUNCATED, so a decoder's output and
its time are linear in the string, at most 24 points per character. Section
14: with the default max_positions a string that holds more than 2^20 is
refused at the count that says so.
"""

import time
import unittest

import geotini
from geotini import _dec, _ref

from .helpers import ALPHABET, bits

# time.perf_counter is Python 3.3 and newer.
_clock = getattr(time, 'perf_counter', time.time)

MOST = '0' * 23 + '1' + '1' * 26  # count 134,217,719, the largest there is


NO_LIMIT = float('inf')


def _refused(s, line=False, **kw):
    t = _clock()
    try:
        geotini.decode_line(s, **kw) if line else geotini.decode(s, **kw)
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
            # points: refused at the count, in microseconds, whatever the
            # tail and the limits. The bounds rule comes before the limit.
            for tail in ('', 'A' * 50000, '_' * 50000):
                for kw in ({}, {'max_positions': NO_LIMIT}, {'max_positions': 0}):
                    code, took = _refused(bits(prefix + MOST) + tail, line, **kw)
                    self.assertEqual(code, 'LIMIT_EXCEEDED' if kw.get('max_positions') == 0 else 'TRUNCATED',
                                     (prefix, kw))
                    self.assertLess(took, 0.05, '%s took %.3f s' % (prefix, took))
            # More than 23 leading zeros is more than the format can count.
            code, _ = _refused(bits(prefix + '0' * 24 + '1') + 'A' * 50, line)
            self.assertEqual(code, 'COUNT_TOO_LARGE', prefix)

    def test_count_at_the_bound(self):
        # A paired-mode path may claim m - 1 = 4 * bitsLeft points, and no
        # more. Past the bound it's TRUNCATED at the count, whatever the
        # limit. At the bound the count passes, so a limit of 1 refuses it
        # there, and without one the string runs out of blocks later.
        anchor = '011000110010111010100000 0110101011001111110000000'  # P0 = (0, 0) at p5
        body = anchor + ' 0001' * 64  # then 64 all-zero blocks of 16 points
        for extra, codes in ((1, ('TRUNCATED', 'TRUNCATED')), (0, ('TRUNCATED', 'LIMIT_EXCEEDED'))):
            count_bits = 4
            for _ in range(5):
                total = 7 + count_bits + len(body.replace(' ', ''))
                left = total + (-total % 6) - 7 - count_bits
                v = 4 * left + extra + 1 + 8
                count = '0' * (v.bit_length() - 4) + format(v, 'b')
                count_bits = len(count)
            s = bits('0010 00 0 ' + count + ' ' + body)
            self.assertEqual(len(s) * 6 - 7 - len(count), left)
            self.assertEqual(_refused(s)[0], codes[0])
            self.assertEqual(_refused(s, max_positions=1)[0], codes[1])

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


def _paths_with_z(chars, values, past):
    """A LineString with Z (values 3) or Z and M (4) at p5 whose count is the
    most with values * m <= bitsLeft, or one more (past), and zero bits after
    it: a first position of zeros, then a block parameter in the long form
    the short one could write, refused as NON_CANONICAL."""
    head = '1110 001 0101 001000 0101 0' if values == 3 else '1110 001 0101 001100 0101 0 0101 0'
    f = _Forge(chars).put(head + ' 00 0')
    m = f.left(_eg3(f.total)) // values
    while values * m > f.left(_eg3(m)):
        m = f.left(_eg3(m)) // values
    f.put(_eg3(m + past))
    f.put('0' * (49 + 6 * (values - 2)) + '00000000 00011')
    return f, m + past


class CountsWithNothingBehind(unittest.TestCase):
    """A string can pass the bounds rule at every level at once: 32 nested
    collections of 1.5 million members each fit in a megabyte, and so does a
    path of 24 million points. A decoder that sized its output from each
    count would take gigabytes before it read the first member. The pure
    decoders build lists as they go; tracemalloc checks they still do. With
    the default max_positions a count above 2^20 is refused where it's read.
    The compiled one allocates outside Python's view: the Rust crate's
    tests/bombs.rs counts its bytes."""

    def check(self, s, code, limits, label):
        try:
            import tracemalloc
        except ImportError:  # Python 3.3 and older
            tracemalloc = None
        if limits:
            decoders = [
                ('decode', lambda s: geotini.decode(s)),
                ('_dec.decode', lambda s: _dec.decode(s)),
                ('_ref.decode', lambda s: _ref.decode(s, False)),
            ]
        else:
            decoders = [
                ('decode', lambda s: geotini.decode(s, max_positions=NO_LIMIT)),
                ('_dec.decode', lambda s: _dec.decode(s, max_positions=NO_LIMIT)),
                ('_ref.decode', lambda s: _ref.decode(s, False, False, None, None)),
            ]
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
                self.assertLess(peak, 8 * len(s) + (1 << 20), '%s %s' % (dname, label))
            self.assertEqual(got, code, '%s %s' % (dname, label))
            self.assertLess(took, 1.0, '%s %s: %.3f s' % (dname, label, took))

    def test_little_memory_and_refused_at_once(self):
        for chars in (100000, 1000000):
            for name, forge, code in _adversarial(chars):
                s = forge.text()
                self.assertEqual(len(s), chars)
                label = '%s (%d)' % (name, chars)
                self.check(s, code, False, label)
                # With the default limits, refused at the count that holds too
                # much, if one does: every path here does at a million.
                with_limits = 'accepted'
                try:
                    _ref.decode(s, False)
                except geotini.GeotiniError as e:
                    with_limits = e.code
                if chars == 1000000 and name != '32 collections':
                    self.assertEqual(with_limits, 'LIMIT_EXCEEDED', label)
                self.assertIn(with_limits, (code, 'LIMIT_EXCEEDED'), label)
                self.check(s, with_limits, True, label + ', default limits')

    def test_paths_with_z_and_m(self):
        # SPEC.md section 15 lets a decoder size a path exactly when its
        # values fit the bits left, v * m <= bitsLeft with v = 3 for Z and 4
        # for Z and M. The pure decoders never size from a count; a path just
        # under that and one just past it cost a little memory, and the
        # default limit refuses either at its count once it's above 2^20.
        for chars in (200000, 1000000):
            for values in (3, 4):
                for past in (0, 1):
                    forge, m = _paths_with_z(chars, values, past)
                    s = forge.text()
                    label = 'v=%d m=%d chars=%d' % (values, m, chars)
                    self.check(s, 'NON_CANONICAL', False, label)
                    self.check(s, 'LIMIT_EXCEEDED' if m + 2 > 1 << 20 else 'NON_CANONICAL', True, label)


if __name__ == '__main__':
    unittest.main()
