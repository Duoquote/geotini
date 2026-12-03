"""Random, mutated and cut strings: decoding raises GeotiniError and nothing else.

Every string also goes through both decoders on their own. The fast one may
leave a string to the spec decoder, but whenever it returns a value, the
spec decoder must return the same one. And each string goes through again
with decoder options drawn for it: a required check and the two limits.
"""

import os
import random
import unittest

import geotini
from geotini import _dec, _ref

from .helpers import ALPHABET, diff, load, ref_options

# GEOTINI_FUZZ=100000 for a longer run.
ROUNDS = int(os.environ.get('GEOTINI_FUZZ') or 4000)
INF = float('inf')


def _outcome(fn, s, **kw):
    try:
        return 'ok', fn(s, **kw)
    except geotini.GeotiniError as e:
        return 'refused', e.code


def _options(r, s):
    """Decoder options for s, and the same as _ref.decode's arguments."""
    kw = {}
    if r.random() < 0.3:
        kw['checksum'] = r.choice((True, 'short'))
    if r.random() < 0.7:
        kw['max_positions'] = r.choice((0, 1, 2, 3, 4, 5, 7, 10, 20, 50, 100, INF))
    if r.random() < 0.2:
        kw['max_length'] = max(0, len(s) + r.randint(-2, 1))
    o = {}
    for py, js in (('checksum', 'checksum'), ('max_length', 'maxLength'), ('max_positions', 'maxPositions')):
        if py in kw:
            o[js] = kw[py]
    args = list(ref_options(o))
    for i in (1, 2):
        if args[i] == INF:
            args[i] = None
    return kw, args


_SEEDS = []


class Fuzz(unittest.TestCase):
    # Loaded once for the class, without setUpClass (Python 3.2 and newer).
    def setUp(self):
        if not _SEEDS:
            _SEEDS.extend([c['string'] for c in load('encode.json')] + [c['string'] for c in load('decode.json')])
        self.seeds = _SEEDS

    def check(self, s, r=None):
        if r is not None:
            self.check_options(s, r)
        for line in (False, True):
            fn = geotini.decode_line if line else geotini.decode
            try:
                public = _outcome(fn, s)
            except Exception as e:  # noqa: BLE001 - anything else is the bug this test looks for
                self.fail('%r raised %r' % (s, e))
            spec = _outcome(lambda x: _ref.decode(x, line), s)
            self.assertEqual(public[0], spec[0], repr(s))
            if spec[0] == 'ok':
                self.assertEqual(diff(public[1], spec[1]), '', repr(s))
            else:
                self.assertEqual(public[1], spec[1], repr(s))
            try:
                fast = _dec.fast_decode(s, line)
            except _dec._Bail:
                continue
            except Exception as e:  # noqa: BLE001
                # Out-of-range shifts and the like are fine: decode() hands
                # the string to the spec decoder. Accepting is what matters.
                continue
            self.assertEqual(spec[0], 'ok', 'the fast decoder took %r, which is refused with %s' % (s, spec[1]))
            self.assertEqual(diff(fast, spec[1]), '', repr(s))

    def check_options(self, s, r):
        for line in (False, True):
            kw, args = _options(r, s)
            fn = geotini.decode_line if line else geotini.decode
            public = _outcome(fn, s, **kw)
            spec = _outcome(lambda x: _ref.decode(x, line, *args), s)
            self.assertEqual(public[0], spec[0], (s, kw))
            if spec[0] == 'ok':
                self.assertEqual(diff(public[1], spec[1]), '', (s, kw))
            else:
                self.assertEqual(public[1], spec[1], (s, kw))
            if args[1] is not None and len(s) > args[1]:
                continue
            try:
                fast = _dec.fast_decode(s, line, args[0], args[2])
            except Exception:  # noqa: BLE001 - a bail, or anything the spec decoder then decides
                continue
            self.assertEqual(spec[0], 'ok', 'the fast decoder took %r %r, which is refused with %s' % (s, kw, spec[1]))
            self.assertEqual(diff(fast, spec[1]), '', (s, kw))

    def test_mutated(self):
        r = random.Random(0x6e07)
        seeds = self.seeds
        for i in range(ROUNDS):
            s = r.choice(seeds)
            pos = r.randrange(len(s))
            op = i % 5
            if op == 0:
                s = s[:pos] + r.choice(ALPHABET) + s[pos + 1:]
            elif op == 1:
                s = s[:pos] + s[pos + 1:]
            elif op == 2:
                s = s + r.choice(ALPHABET)
            elif op == 3:
                s = s[:pos] + ALPHABET[ALPHABET.index(s[pos]) ^ (1 << r.randrange(6))] + s[pos + 1:]
            else:
                s = s[:pos]
            if s:
                self.check(s, r)

    def test_random(self):
        r = random.Random(1)
        for _ in range(ROUNDS):
            self.check(''.join(r.choice(ALPHABET) for _ in range(r.randrange(1, 80))), r)

    def test_random_bytes(self):
        r = random.Random(2)
        chars = ALPHABET + '+/= \n.\x00éő\U0001F600'
        for _ in range(500):
            s = ''.join(r.choice(chars) for _ in range(r.randrange(0, 30)))
            try:
                geotini.decode(s)
                geotini.decode_line(s)
            except geotini.GeotiniError:
                pass

    def test_not_a_string(self):
        for x in (None, b'DZqSC6hPP', 5, ['A']):
            with self.assertRaises(TypeError):
                geotini.decode(x)
            with self.assertRaises(TypeError):
                geotini.decode_line(x)


if __name__ == '__main__':
    unittest.main()
