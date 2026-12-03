"""The options of every function: what each takes, and that anything else is a
ValueError before any string or geometry is looked at. And canonical()."""

import unittest

import geotini
from geotini import _pure

from .helpers import load, raised

P = {'type': 'Point', 'coordinates': [13.404954, 52.520008]}
INF = float('inf')

# Given values that aren't one of an option's values. None is never here:
# it's the default.
BAD_PRECISION = (-1, 16, 99, 5.0, True, False, '5', b'5', [5], 2 ** 70, float('nan'))
BAD_CHECKSUM = ('none', 'full', 'SHORT', 'short ', b'short', 1, 0, 2, 1.0, [], {}, 'true')
BAD_FAVOR = ('fast', 'SIZE', '', b'size', 0, True)
BAD_LIMIT = (-1, -INF, float('nan'), 5.0, 1e30, True, False, '5', b'5', [5])


def _value_error(test, fn, *args, **kw):
    e = raised(ValueError, fn, *args, **kw)
    test.assertIs(type(e), ValueError, '%r %r gave %r' % (args, kw, e))


class EncoderOptions(unittest.TestCase):
    def test_none_is_the_default(self):
        s = geotini.encode(P)
        for kw in ({'precision': None}, {'z_precision': None}, {'m_precision': None}, {'checksum': None},
                   {'favor': None}, {'precision': 5, 'checksum': False}):
            self.assertEqual(geotini.encode(P, **kw), s, kw)
            self.assertEqual(geotini.encode_line([[1, 2]], **kw), geotini.encode_line([[1, 2]]), kw)
        z = {'type': 'Point', 'coordinates': [1, 2, 3, 4]}
        self.assertEqual(geotini.encode(z, precision=6, z_precision=None, m_precision=None),
                         geotini.encode(z, precision=6, z_precision=6, m_precision=6))

    def test_bad_values(self):
        for impl in (geotini, _pure):
            for name, bad in (('precision', BAD_PRECISION), ('z_precision', BAD_PRECISION),
                              ('m_precision', BAD_PRECISION), ('checksum', BAD_CHECKSUM), ('favor', BAD_FAVOR)):
                for v in bad:
                    _value_error(self, impl.encode, P, **{name: v})
                    _value_error(self, impl.encode_line, [[1, 2]], **{name: v})
                    # Before the geometry is looked at.
                    _value_error(self, impl.encode, None, **{name: v})

    def test_checksum(self):
        plain = geotini.encode(P, precision=6)
        full = geotini.encode(P, precision=6, checksum=True)
        short = geotini.encode(P, precision=6, checksum='short')
        self.assertEqual(full, '4MFgMjBBSydNAh6svhg')
        self.assertEqual(short, '4MDgMjBBSydNArK')
        self.assertEqual(len(full) - len(short), 4)
        for s in (plain, full, short):
            self.assertEqual(geotini.decode(s), geotini.decode(plain))
        # Either kind satisfies a required check; none doesn't.
        for v in (True, 'short'):
            self.assertEqual(geotini.decode(full, checksum=v), geotini.decode(short, checksum=v))
            self.assertEqual(raised(geotini.GeotiniError, geotini.decode, plain, checksum=v).code, 'CHECKSUM')
        for favor in (None, 'size', 'speed'):
            for check in (True, 'short'):
                for p in (0, 5, 7, 9):
                    s = geotini.encode(P, precision=p, checksum=check, favor=favor)
                    self.assertEqual(geotini.encode(geotini.decode(s), precision=p, checksum=check, favor='size'),
                                     geotini.canonical(s))


class DecoderOptions(unittest.TestCase):
    def test_bad_values_before_the_string(self):
        for impl in (geotini, _pure):
            for fn in (impl.decode, impl.decode_line, impl.canonical):
                for s in ('', '!', 'DZqSC6hPP', 'A' * 100):
                    for v in BAD_CHECKSUM:
                        _value_error(self, fn, s, checksum=v)
                    for v in BAD_LIMIT:
                        _value_error(self, fn, s, max_length=v)
                        _value_error(self, fn, s, max_positions=v)
                # Not a string is a TypeError, whatever the options.
                with self.assertRaises(TypeError):
                    fn(None, checksum='bad')

    def test_keywords_only(self):
        for fn in (geotini.decode, geotini.decode_line, geotini.canonical):
            with self.assertRaises(TypeError):
                fn('DZqSC6hPP', True)

    def test_defaults(self):
        s = geotini.encode(P)
        for kw in ({}, {'checksum': None}, {'checksum': False}, {'max_length': None}, {'max_positions': None},
                   {'max_length': INF, 'max_positions': INF}, {'max_length': 9, 'max_positions': 2}):
            self.assertEqual(geotini.decode(s, **kw), geotini.decode(s), kw)
        self.assertEqual(raised(geotini.GeotiniError, geotini.decode, s, max_length=8).code, 'LIMIT_EXCEEDED')
        self.assertEqual(raised(geotini.GeotiniError, geotini.decode, s, max_positions=1).code, 'LIMIT_EXCEEDED')


class Canonical(unittest.TestCase):
    def test_spec_examples(self):
        # SPEC.md section 20.3: the default encoder's string and its canonical one.
        self.assertEqual(geotini.canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA'), 'TKxjLqBqz8ABYgECRc8-ULQIUA')
        self.assertEqual(geotini.canonical('TKxjLqBqz8ABYgECRc8-ULQIUA'), 'TKxjLqBqz8ABYgECRc8-ULQIUA')
        self.assertEqual(geotini.canonical('JXO9tgHjZgAJOtsCSe-KJgFAo4', to=5), 'JXO9tgHjZgAJOtsCSe-KJgFAo4')

    def test_bad_targets_before_the_string(self):
        for impl in (geotini, _pure):
            for to in (16, -1, 5.0, True, '5', [5], {'favor': 'speed'}, {'precision': 16}, {'checksum': 'none'},
                       {'zPrecision': 1}, {'bogus': 1}, {'z_precision': True}):
                for s in ('', '!', 'DZqSC6hPP'):
                    _value_error(self, impl.canonical, s, to=to)

    def test_targets(self):
        r = __import__('random').Random(8)
        strings = [c['string'] for c in load('decode.json') if c['kind'] == 'geometry' and not c.get('options')]
        targets = [0, 5, 7, 9, {}, {'precision': 6}, {'precision': 6, 'checksum': True},
                   {'precision': 3, 'z_precision': 1, 'm_precision': 0, 'checksum': 'short'},
                   {'favor': 'size', 'precision': 7}, {'precision': None, 'checksum': None}]
        for s in r.sample(strings, 400):
            g = geotini.decode(s)
            for to in targets:
                kw = {'precision': to} if isinstance(to, int) else dict((k, v) for k, v in to.items() if k != 'favor')
                try:
                    want = geotini.encode(g, favor='size', **kw)
                except ValueError:
                    # A geometry the target can't hold fails like encode does.
                    with self.assertRaises(ValueError):
                        geotini.canonical(s, to=to)
                    continue
                self.assertEqual(geotini.canonical(s, to=to), want, (s, to))
                # The canonical string of a canonical string is itself.
                self.assertEqual(geotini.canonical(want), want)

    def test_one_string_per_geometry_at_fixed_settings(self):
        # Point [0, 0] has 48 canonical strings, at 16 precisions and 3 kinds
        # of check. At a target, all of them are one.
        point = {'type': 'Point', 'coordinates': [0, 0]}
        strings = set()
        for p in range(16):
            for check in (False, True, 'short'):
                s = geotini.encode(point, precision=p, checksum=check)
                self.assertEqual(geotini.canonical(s), s)
                strings.add(s)
        self.assertEqual(len(strings), 48)
        self.assertEqual(set(geotini.canonical(s, to=6) for s in strings), set([geotini.encode(point, precision=6)]))

    def test_options_read_the_string(self):
        s = geotini.encode(P)
        self.assertEqual(raised(geotini.GeotiniError, geotini.canonical, s, checksum=True).code, 'CHECKSUM')
        self.assertEqual(raised(geotini.GeotiniError, geotini.canonical, s, max_positions=1, to=6).code,
                         'LIMIT_EXCEEDED')
        self.assertEqual(geotini.canonical(geotini.encode(P, checksum='short'), checksum=True, to=5), s)


if __name__ == '__main__':
    unittest.main()
