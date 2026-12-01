"""The conformance vectors in ../../vectors/, the same files every implementation must pass."""

import unittest

import geotini
from geotini import _dec, _ref, _pure

from .helpers import diff, load, options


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


# Vector strings written by a JavaScript bug that SPEC.md doesn't allow, and
# that this port doesn't copy: encodeLine ignored zPrecision and wrote Z at
# the precision instead. A fix to the JavaScript package and the vectors is
# on its way; once the vectors are regenerated, this set should be empty.
PENDING_JS_FIXES = {'4qQo0yWqA2KzAUknwACRKT4CT4AAkUnwA'}


class Vectors(unittest.TestCase):
    def test_encode(self):
        cases = load('encode.json')
        self.assertGreater(len(cases), 1000)
        for impl in (geotini, _pure):
            for c in cases:
                fn = impl.encode_line if c['kind'] == 'line' else impl.encode
                got = fn(c['input'], **options(c['options']))
                if c['string'] in PENDING_JS_FIXES:
                    # What SPEC.md says instead: Z at zPrecision, the same values back.
                    back = impl.decode_line(got) if c['kind'] == 'line' else impl.decode(got)
                    self.assertEqual(diff(back, [[float(v) for v in q] for q in c['input']]), '')
                    continue
                self.assertEqual(got, c['string'], '%s %s' % (c['kind'], c['options']))

    def test_decode(self):
        cases = load('decode.json')
        self.assertGreater(len(cases), 1000)
        for c in cases:
            line = c['kind'] == 'line'
            want = c['line'] if line else c['geometry']
            for impl in (geotini, _pure):
                got = impl.decode_line(c['string']) if line else impl.decode(c['string'])
                d = diff(got, want)
                self.assertEqual(d, '', '%s: %s' % (c['string'], d))
            d = diff(want, _divided(c))
            self.assertEqual(d, '', 'integers of %s: %s' % (c['string'], d))

    def test_decode_both_decoders(self):
        # The fast decoder and the spec decoder each return every value on
        # their own; the fast one leaves wide strings and Z/M to the other.
        fast = 0
        for c in load('decode.json'):
            line = c['kind'] == 'line'
            want = c['line'] if line else c['geometry']
            d = diff(_ref.decode(c['string'], line), want)
            self.assertEqual(d, '', 'spec decoder, %s: %s' % (c['string'], d))
            try:
                got = _dec.fast_decode(c['string'], line)
            except _dec._Bail:
                continue
            fast += 1
            d = diff(got, want)
            self.assertEqual(d, '', 'fast decoder, %s: %s' % (c['string'], d))
        self.assertGreater(fast, 1200)

    def test_invalid(self):
        cases = load('invalid.json')
        self.assertGreater(len(cases), 1000)
        for c in cases:
            line = c['kind'] == 'line'
            for impl in (geotini, _pure):
                with self.assertRaises(geotini.GeotiniError) as cm:
                    impl.decode_line(c['string']) if line else impl.decode(c['string'])
                self.assertEqual(cm.exception.code, c['code'], '%r (%s)' % (c['string'], c.get('why', '')))
            # The fast decoder must never take a string the spec refuses.
            with self.assertRaises(Exception):
                _dec.fast_decode(c['string'], line)


if __name__ == '__main__':
    unittest.main()
