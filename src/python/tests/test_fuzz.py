"""Random, mutated and cut strings: decoding raises GeotiniError and nothing else.

Every string also goes through both decoders on their own. The fast one may
leave a string to the spec decoder, but whenever it returns a value, the
spec decoder must return the same one.
"""

import random
import unittest

import geotini
from geotini import _dec, _ref

from .helpers import ALPHABET, diff, load

ROUNDS = 4000


def _outcome(fn, s):
    try:
        return 'ok', fn(s)
    except geotini.GeotiniError as e:
        return 'refused', e.code


_SEEDS = []


class Fuzz(unittest.TestCase):
    # Loaded once for the class, without setUpClass (Python 3.2 and newer).
    def setUp(self):
        if not _SEEDS:
            _SEEDS.extend([c['string'] for c in load('encode.json')] + [c['string'] for c in load('decode.json')])
        self.seeds = _SEEDS

    def check(self, s):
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
                self.check(s)

    def test_random(self):
        r = random.Random(1)
        for _ in range(ROUNDS):
            self.check(''.join(r.choice(ALPHABET) for _ in range(r.randrange(1, 80))))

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
