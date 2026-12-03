"""The conformance vectors in ../../vectors/, the same files every implementation must pass."""

import unittest

import geotini
from geotini import _dec, _ref, _pure

from .helpers import decode_options, diff, key_order, load, options, raised, ref_options


def _divided(case):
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


class Vectors(unittest.TestCase):
    def test_encode(self):
        # Every case is the canonical encoder, favor 'size', with checksum
        # False, True or 'short'.
        cases = load('encode.json')
        self.assertGreater(len(cases), 1000)
        for impl in (geotini, _pure):
            for c in cases:
                fn = impl.encode_line if c['kind'] == 'line' else impl.encode
                got = fn(c['input'], **options(c['options']))
                self.assertEqual(got, c['string'], '%s %s' % (c['kind'], c['options']))

    def test_encode_informative(self):
        # What the JavaScript default and favor 'speed' encoders write today.
        # Not normative; the pure encoders are a port of them, so they match.
        cases = load('encode-informative.json')
        self.assertGreater(len(cases), 100)
        for c in cases:
            fn = _pure.encode_line if c['kind'] == 'line' else _pure.encode
            got = fn(c['input'], **options(c['options']))
            self.assertEqual(got, c['string'], '%s %s' % (c['kind'], c['options']))

    def test_decode(self):
        cases = load('decode.json')
        self.assertGreater(len(cases), 1000)
        with_options = 0
        for c in cases:
            line = c['kind'] == 'line'
            want = c['line'] if line else c['geometry']
            kw = decode_options(c.get('options'))
            with_options += bool(kw)
            for impl in (geotini, _pure):
                got = impl.decode_line(c['string'], **kw) if line else impl.decode(c['string'], **kw)
                d = diff(got, want)
                self.assertEqual(d, '', '%s: %s' % (c['string'], d))
                if not line:
                    self.assertTrue(isinstance(got, dict))
                    d = key_order(got)
                    self.assertEqual(d, '', '%s: %s' % (c['string'], d))
            d = diff(want, _divided(c))
            self.assertEqual(d, '', 'integers of %s: %s' % (c['string'], d))
        self.assertGreater(with_options, 20)

    def test_decode_both_decoders(self):
        # The fast decoder and the spec decoder each return every value on
        # their own; the fast one leaves wide strings to the other.
        fast = 0
        for c in load('decode.json'):
            line = c['kind'] == 'line'
            want = c['line'] if line else c['geometry']
            o = ref_options(c.get('options'))
            d = diff(_ref.decode(c['string'], line, *o), want)
            self.assertEqual(d, '', 'spec decoder, %s: %s' % (c['string'], d))
            for left in (None, o[2]):
                try:
                    got = _dec.fast_decode(c['string'], line, o[0], left)
                except _dec._Bail:
                    continue
                fast += 1
                d = diff(got, want)
                self.assertEqual(d, '', 'fast decoder, %s: %s' % (c['string'], d))
        self.assertGreater(fast, 5000)

    def test_canonical(self):
        # decode.json gives the canonical string of each one: the string
        # itself (true) or another.
        for c in load('decode.json'):
            want = c['string'] if c['canonical'] is True else c['canonical']
            kw = decode_options(c.get('options'))
            for impl in (geotini, _pure):
                self.assertEqual(impl.canonical(c['string'], **kw), want, c['string'])

    def test_invalid(self):
        cases = load('invalid.json')
        self.assertGreater(len(cases), 1000)
        for c in cases:
            line = c['kind'] == 'line'
            kw = decode_options(c.get('options'))
            for impl in (geotini, _pure):
                e = raised(geotini.GeotiniError, impl.decode_line if line else impl.decode, c['string'], **kw)
                self.assertEqual(e.code, c['code'], '%r (%s) %r' % (c['string'], c.get('why', ''), kw))
                if not line:
                    e = raised(geotini.GeotiniError, impl.canonical, c['string'], **kw)
                    self.assertEqual(e.code, c['code'], 'canonical %r (%s)' % (c['string'], c.get('why', '')))
            o = ref_options(c.get('options'))
            e = raised(geotini.GeotiniError, _ref.decode, c['string'], line, *o)
            self.assertEqual(e.code, c['code'], 'spec decoder, %r' % (c['string'],))
            # The fast decoder must never take a string the spec refuses.
            if len(c['string']) > o[1]:
                continue  # decode checks max_length before the fast decoder
            for left in (None, o[2]):
                if left is None and o[2] < 24 * len(c['string']):
                    continue  # only a string too short to pass the limit is left uncounted
                with self.assertRaises(Exception):
                    _dec.fast_decode(c['string'], line, o[0], left)


if __name__ == '__main__':
    unittest.main()
