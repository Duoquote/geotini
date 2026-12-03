"""geotini._arrays, the column machinery under the array adapters: the
header peek against decode on every vector, and the WKB column decoder
against the scalar one."""

import unittest

import geotini

from .adapters import geometry_vectors, optional, without_compiled
from .helpers import load

numpy = optional('numpy')
_arrays = optional('geotini._arrays') if numpy is not None else None


@unittest.skipIf(_arrays is None, 'numpy is not installed')
class Peek(unittest.TestCase):
    def test_every_vector(self):
        # Every valid string: the type and the dimension its header says.
        strings = [c['string'] for c in load('decode.json') if c['kind'] == 'geometry']
        types, dims = _arrays.peek(strings)
        from geotini._wkb import _dim_of
        for s, t, d in zip(strings, types.tolist(), dims.tolist()):
            g = geotini.decode(s, max_length=float('inf'), max_positions=float('inf'))
            self.assertEqual(_arrays.TYPES[t], g['type'], s)
            # An empty geometry's header is 2D whatever its column.
            self.assertTrue(_dim_of(g) in (0, d), s)

    def test_unreadable(self):
        types, _ = _arrays.peek(['', '!', 'éAAA', '_AAA'])
        self.assertEqual(types.tolist(), [-1, -1, -1, -1])

    def test_invalid_strings_keep_their_codes(self):
        # Whatever the peek reads, a string is decoded in full, so an
        # invalid one raises its own code from the column decoder too.
        cases = load('invalid.json')
        for c in cases[:400]:
            s = c['string']
            try:
                geotini.decode(s, **_opts(c.get('options')))
            except geotini.GeotiniError as e:
                code = e.code
            else:  # pragma: no cover
                self.fail(s)
            try:
                _arrays.decode_wkb([s], _arrays.decode_opts(**_opts(c.get('options'))))
            except geotini.GeotiniError as e:
                self.assertEqual(e.code, code, s)
                self.assertEqual(e.index, 0)
            except TypeError:
                self.assertFalse(isinstance(s, str))
            else:
                self.fail('accepted %r' % (s,))


def _opts(o):
    out = {}
    for key, name in (('checksum', 'checksum'), ('maxLength', 'max_length'), ('maxPositions', 'max_positions')):
        if o and key in o:
            out[name] = o[key]
    return out


@unittest.skipIf(_arrays is None, 'numpy is not installed')
class DecodeWkb(unittest.TestCase):
    def test_same_bytes_as_scalar(self):
        from geotini import _wkb
        strings = geometry_vectors()
        want = [_wkb.dumps(geotini.decode(s)) for s in strings]
        self.assertEqual(_arrays.decode_wkb(strings, {}), want)
        with without_compiled():
            self.assertEqual(_arrays.decode_wkb(strings, {}), want)

    def test_groups_cover_every_string(self):
        strings = geometry_vectors()
        ragged, scalar = _arrays.groups(strings)
        seen = sorted(scalar.tolist() + [i for _, _, idx in ragged for i in idx.tolist()])
        self.assertEqual(seen, list(range(len(strings))))


if __name__ == '__main__':
    unittest.main()
