"""Decompression bombs: forged counts are refused before anything is allocated.

SPEC.md section 15: every count is checked against the bits left, so a
decoder's output and its time are linear in the string, at most 24 points
per character.
"""

import time
import unittest

import geotini

from .helpers import bits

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


if __name__ == '__main__':
    unittest.main()
