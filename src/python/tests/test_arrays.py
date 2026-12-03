"""geotini._arrays, the column machinery under the array adapters: the
header peek against decode on every vector, and the WKB column decoder
against the scalar one."""

import unittest

import geotini

from .adapters import geometry_vectors, optional, same, without_compiled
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

    def test_wkb_column_reader(self):
        # The vectors' WKB, read as a column, takes the fast path for all
        # but collections and MultiPoints with an empty Point, and gives
        # what the scalar reader gives.
        from geotini import _wkb, _wkbcol
        strings = geometry_vectors()
        geoms = [geotini.decode(s) for s in strings]
        wkbs = [_wkb.dumps(g) for g in geoms]
        found, rest = _wkbcol.read(wkbs)
        slow = [i for i, g in enumerate(geoms) if g['type'] == 'GeometryCollection']
        self.assertTrue(set(slow) <= set(rest.tolist()))
        self.assertLess(len(rest), len(slow) + 20)
        for name, kind, idx, coords, offsets in found:
            for i, g in zip(idx.tolist(), _arrays.dicts_from_ragged(name, coords, offsets)):
                self.assertEqual(same(g, _wkb.loads(wkbs[i])[0]), '', strings[i])

    def test_wkb_column_reader_damage(self):
        # Damaged WKB: the column reader gives what a loop over the scalar
        # reader gives, the same string or the same kind of error.
        import random
        from geotini import _wkb
        r = random.Random(7)
        strings = [s for s in geometry_vectors() if geotini.decode(s)['type'] != 'GeometryCollection']
        r.shuffle(strings)
        opts = _arrays.encode_opts(precision=7, z_precision=7, m_precision=7)
        wkbs = []
        for s in strings[:800]:
            g = geotini.decode(s)
            try:
                geotini.encode(g, **opts)
            except ValueError:
                continue
            wkbs.append(_wkb.dumps(g))
        for trial in range(300):
            w = bytearray(r.choice(wkbs))
            how = r.random()
            if how < 0.4:
                w[r.randrange(len(w))] = r.randrange(256)
            elif how < 0.7:
                del w[r.randrange(len(w)):]
            else:
                w += bytes([r.randrange(256)])
            col = [r.choice(wkbs), bytes(w), r.choice(wkbs)]
            try:
                want = [geotini.encode(_wkb.geojson(b), **opts) for b in col]
            except Exception as e:
                want = type(e)
            try:
                got = _arrays.encode_wkb(col, opts)
            except Exception as e:
                got = type(e)
                self.assertEqual(getattr(e, 'index', None), 1)
            self.assertEqual(got, want, (trial, bytes(w)))

    def test_groups_cover_every_string(self):
        strings = geometry_vectors()
        ragged, scalar = _arrays.groups(strings)
        seen = sorted(scalar.tolist() + [i for _, _, idx in ragged for i in idx.tolist()])
        self.assertEqual(seen, list(range(len(strings))))


if __name__ == '__main__':
    unittest.main()
