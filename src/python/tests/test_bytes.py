"""The binary form (SPEC.md section 23): its vectors, and the API of the
functions that take or give bytes."""

import array
import binascii
import random
import sys
import unittest

import geotini
from geotini import _dec, _pure, _ref
from geotini._error import GeotiniError

from .helpers import decode_options, diff, key_order, load, options, raised, ref_options
from .test_native import rand_geometry, rand_path

try:
    from geotini import _native
except ImportError:  # pragma: no cover - the pure-only runs
    _native = None

# geotini, the pure module, and the compiled one where it has the binary
# form, imported directly so GEOTINI_PURE=1 runs check it too.
IMPLS = (geotini, _pure) + ((_native,) if _native is not None and hasattr(_native, 'to_value') else ())
INF = float('inf')


def unhex(h):
    return binascii.unhexlify(h.encode('ascii'))


def tohex(b):
    return binascii.hexlify(b).decode('ascii')


def fast_value(b, line, require, left):
    """The fast decoder alone on a value: (geometry, B), or None when it leaves it to _ref.py."""
    d = _dec._start_value(b, line, require)
    if d is None:
        return None
    try:
        return _dec._run(d, line, left, 7), d.p
    except _dec._Bail:
        return None


class Vectors(unittest.TestCase):
    """What each case says of its string, it says of its value (vectors/README.md)."""

    def test_decode(self):
        cases = [c for c in load('decode.json') if 'binary' in c]
        self.assertGreater(len(cases), 4000)
        for c in cases:
            line = c['kind'] == 'line'
            want = c['line'] if line else c['geometry']
            b = unhex(c['binary'])
            kw = decode_options(c.get('options'))
            for impl in IMPLS:
                got = impl.decode_line_value(b, **kw) if line else impl.decode_value(b, **kw)
                d = diff(got, want)
                self.assertEqual(d, '', '%s: %s' % (c['binary'], d))
                if not line:
                    self.assertEqual(key_order(got), '', c['binary'])
                # Converting works both ways, under the case's options.
                self.assertEqual(impl.from_value(b, **kw), c['string'], c['binary'])
                self.assertEqual(tohex(impl.to_value(c['string'], **kw)), c['binary'], c['string'])
                # The canonical value: the value itself, or canonicalBinary.
                want_c = c['binary'] if c['canonical'] is True else c['canonicalBinary']
                self.assertEqual(tohex(impl.canonical_value(b, **kw)), want_c, c['binary'])

    def test_decode_both_decoders(self):
        # The fast decoder and the spec decoder each return every value on
        # their own, and the same payload length B.
        fast = 0
        for name in ('decode.json', 'binary-decode.json'):
            for c in load(name):
                if 'binary' not in c:
                    continue
                line = c['kind'] == 'line'
                want = c['line'] if line else c['geometry']
                b = unhex(c['binary'])
                o = ref_options(c.get('options'))
                got = _ref.read_form(b, True, line, *o)
                self.assertEqual(diff(got[0], want), '', 'spec decoder, %s' % c['binary'])
                for left in (None, o[2]):
                    if o[1] is not None and len(b) > o[1]:
                        continue
                    f = fast_value(b, line, o[0], left)
                    if f is None:
                        continue
                    fast += 1
                    self.assertEqual(diff(f[0], want), '', 'fast decoder, %s' % c['binary'])
                    self.assertEqual(f[1], got[3], 'B of %s' % c['binary'])
        self.assertGreater(fast, 5000)

    def test_encode(self):
        cases = load('encode.json')
        self.assertGreater(len(cases), 1000)
        for impl in IMPLS:
            for c in cases:
                fn = impl.encode_line_value if c['kind'] == 'line' else impl.encode_value
                got = fn(c['input'], **options(c['options']))
                self.assertEqual(type(got), bytes)
                self.assertEqual(tohex(got), c['binary'], '%s %s' % (c['kind'], c['options']))

    def test_encode_informative(self):
        # Not normative: the default and 'speed' encoders, which the pure ones match.
        for c in load('encode-informative.json'):
            fn = _pure.encode_line_value if c['kind'] == 'line' else _pure.encode_value
            got = fn(c['input'], **options(c['options']))
            self.assertEqual(tohex(got), c['binary'], '%s %s' % (c['kind'], c['options']))

    def test_binary_decode(self):
        # A case decodes, converts to its string and gives its canonical
        # value under its options, which are for the value alone; its string
        # converts back without them. A case with a target gives the
        # canonical string and value at it.
        cases = load('binary-decode.json')
        self.assertGreater(len(cases), 20)
        targets = 0
        for c in cases:
            line = c['kind'] == 'line'
            want = c['line'] if line else c['geometry']
            b = unhex(c['binary'])
            kw = decode_options(c.get('options'))
            for impl in IMPLS:
                got = impl.decode_line_value(b, **kw) if line else impl.decode_value(b, **kw)
                self.assertEqual(diff(got, want), '', c['binary'])
                self.assertEqual(impl.from_value(b, **kw), c['string'], c['binary'])
                self.assertEqual(tohex(impl.to_value(c['string'])), c['binary'], c['string'])
                want_c = c['binary'] if c['canonical'] is True else c['canonicalBinary']
                self.assertEqual(tohex(impl.canonical_value(b, **kw)), want_c, c['binary'])
                if 'to' in c:
                    to = options(c['to'])
                    del to['favor']
                    self.assertEqual(impl.canonical(c['string'], to=to), c['canonicalTo'], c['binary'])
                    self.assertEqual(tohex(impl.canonical_value(b, to=to, **kw)), c['canonicalBinaryTo'], c['binary'])
                    targets += 1
        self.assertGreater(targets, 5)

    def test_binary_invalid(self):
        cases = load('binary-invalid.json')
        self.assertGreater(len(cases), 5000)
        for c in cases:
            line = c['kind'] == 'line'
            b = unhex(c['binary'])
            kw = decode_options(c.get('options'))
            why = '%s (%s) %r' % (c['binary'], c.get('why', ''), kw)
            for impl in IMPLS:
                e = raised(GeotiniError, impl.decode_line_value if line else impl.decode_value, b, **kw)
                self.assertEqual(e.code, c['code'], why)
                self.assertEqual(str(e), 'Invalid geotini value: ' + c['code'])
                if not line:
                    for fn in (impl.from_value, impl.canonical_value):
                        e = raised(GeotiniError, fn, b, **kw)
                        self.assertEqual(e.code, c['code'], '%s: %s' % (fn.__name__, why))
            o = ref_options(c.get('options'))
            e = raised(GeotiniError, _ref.read_form, b, True, line, *o)
            self.assertEqual(e.code, c['code'], 'spec decoder, ' + why)
            # The fast decoder must never take a value the spec refuses.
            if o[1] is not None and len(b) > o[1]:
                continue
            for left in (None, o[2]):
                if left is None and o[2] < 32 * len(b):
                    continue
                self.assertTrue(fast_value(b, line, o[0], left) is None, 'fast decoder, ' + why)

    def test_invalid_to_value(self):
        # A string decode() refuses has no value: the same code.
        n = 0
        for c in load('invalid.json'):
            if c['kind'] == 'line':
                continue
            n += 1
            kw = decode_options(c.get('options'))
            for impl in IMPLS:
                e = raised(GeotiniError, impl.to_value, c['string'], **kw)
                self.assertEqual(e.code, c['code'], '%r (%s) %r' % (c['string'], c.get('why', ''), kw))
        self.assertGreater(n, 1000)


class Api(unittest.TestCase):
    G = {'type': 'LineString', 'coordinates': [[13.4, 52.5], [13.41, 52.51], [13.43, 52.49]]}

    def test_input_types(self):
        v = geotini.encode_value(self.G, checksum=True)
        want = geotini.decode(geotini.encode(self.G, checksum=True))
        for impl in IMPLS:
            for b in (v, bytearray(v), memoryview(v), memoryview(bytearray(v)), memoryview(b'xx' + v + b'yy')[2:-2],
                      type('B', (bytes,), {})(v)):
                self.assertEqual(diff(impl.decode_value(b), want), '', repr(b))
                self.assertEqual(impl.from_value(b), geotini.encode(self.G, checksum=True))
                self.assertEqual(impl.canonical_value(b), v)
                self.assertEqual(diff(impl.decode_line_value(b), [[p[1], p[0]] for p in want['coordinates']]), '')

    def test_memoryview_raw_bytes(self):
        # A memoryview is read as its raw bytes, whatever its format.
        v = geotini.encode_value({'type': 'Point', 'coordinates': [1, 2]})  # 7 bytes
        want = {'type': 'Point', 'coordinates': [1, 2]}
        for impl in IMPLS:
            self.assertEqual(impl.decode_value(memoryview(array.array('B', [0]))), {'type': 'Point', 'coordinates': []})
            # Two zero bytes, an empty Point and too many bits after it.
            self.assertEqual(raised(GeotiniError, impl.decode_value, memoryview(array.array('H', [0]))).code,
                             'TRAILING_DATA')
            if hasattr(memoryview, 'cast'):  # Python 3.3
                self.assertEqual(impl.decode_value(memoryview(v).cast('B', [1, 7])), want)
                self.assertEqual(impl.from_value(memoryview(v).cast('c')), impl.from_value(v))
            if hasattr(memoryview, 'c_contiguous'):  # Python 3.3
                e = raised(TypeError, impl.decode_value, memoryview(v)[::2])
                self.assertEqual(str(e), 'Expected a C-contiguous memoryview')

    def test_type_errors(self):
        s = geotini.encode(self.G)
        for impl in IMPLS:
            for fn in (impl.decode_value, impl.decode_line_value, impl.canonical_value, impl.from_value):
                for x in (s, None, 5, [1, 2], array.array('B', [0])):
                    e = raised(TypeError, fn, x)
                    self.assertEqual(str(e), 'Expected bytes, bytearray or memoryview, got %s' % type(x).__name__)
                # The input is judged before the options.
                raised(TypeError, fn, s, checksum='full')
            for x in (b'IQ', bytearray(b'IQ'), None, 5):
                e = raised(TypeError, impl.to_value, x)
                self.assertEqual(str(e), 'Expected a str, got %s' % type(x).__name__)
            for fn in (impl.encode_value, impl.encode_line_value):
                raised(TypeError, fn, 5)

    def test_value_errors(self):
        v = geotini.encode_value(self.G)
        s = geotini.encode(self.G)
        for impl in IMPLS:
            for fn, x in ((impl.decode_value, v), (impl.decode_line_value, v), (impl.canonical_value, v),
                          (impl.from_value, v), (impl.to_value, s)):
                for kw in ({'checksum': 'full'}, {'checksum': 1}, {'max_length': -1}, {'max_positions': 1.5},
                           {'max_length': True}):
                    e = raised(ValueError, fn, x, **kw)
                    self.assertFalse(isinstance(e, GeotiniError), (fn, kw))
                    self.assertEqual(str(e), str(raised(ValueError, impl.decode, s, **kw)))
            for to in (16, -1, True, '5', {'favor': 'speed'}, {'precision': 16}, {'x': 1}):
                e = raised(ValueError, impl.canonical_value, v, to=to)
                self.assertEqual(str(e), str(raised(ValueError, impl.canonical, s, to=to)))
            # The target is judged before the value is read.
            raised(ValueError, impl.canonical_value, b'', to=16)
            for kw in ({'precision': 16}, {'checksum': 'full'}, {'favor': 'fast'}):
                self.assertEqual(str(raised(ValueError, impl.encode_value, self.G, **kw)),
                                 str(raised(ValueError, impl.encode, self.G, **kw)))
            e = raised(ValueError, impl.encode_value, {'type': 'Point', 'coordinates': [INF, 0]})
            self.assertEqual(str(e), str(raised(ValueError, impl.encode, {'type': 'Point', 'coordinates': [INF, 0]})))

    def test_return_types(self):
        for impl in IMPLS:
            for favor in (None, 'size', 'speed'):
                for checksum in (False, True, 'short'):
                    kw = {'favor': favor, 'checksum': checksum}
                    self.assertEqual(type(impl.encode_value(self.G, **kw)), bytes)
                    self.assertEqual(type(impl.encode_line_value([[1, 2], [3, 4]], **kw)), bytes)
            v = impl.encode_value(self.G)
            self.assertEqual(type(impl.canonical_value(bytearray(v))), bytes)
            self.assertEqual(type(impl.to_value(impl.encode(self.G))), bytes)
            self.assertEqual(type(impl.from_value(memoryview(v))), str)
            self.assertTrue(isinstance(impl.decode_value(v), dict))
            self.assertEqual(type(impl.decode_line_value(v)), list)

    def test_messages(self):
        for impl in IMPLS:
            for fn in (impl.decode_value, impl.decode_line_value, impl.canonical_value, impl.from_value):
                e = raised(GeotiniError, fn, b'')
                self.assertEqual((e.code, str(e)), ('TRUNCATED', 'Invalid geotini value: TRUNCATED'))
                e = raised(GeotiniError, fn, b'\0', checksum=True)
                self.assertEqual((e.code, str(e)), ('CHECKSUM', 'Invalid geotini value: CHECKSUM'))
            # A string keeps its message.
            e = raised(GeotiniError, impl.to_value, 'DZqSC6hP')
            self.assertEqual((e.code, str(e)), ('TRUNCATED', 'Invalid geotini string: TRUNCATED'))
            e = raised(GeotiniError, impl.decode, 'DZqSC6hP')
            self.assertEqual(str(e), 'Invalid geotini string: TRUNCATED')

    def test_spec_examples(self):
        # SPEC.md section 23.9.
        for impl in IMPLS:
            self.assertEqual(tohex(impl.to_value('DZqSC6hPP')), '0d9a920ba84f3c')
            self.assertEqual(impl.from_value(unhex('00')), 'A')
            self.assertEqual(impl.from_value(unhex('c0')), 'wA')
            self.assertEqual(impl.from_value(unhex('e02076f032')), '4CB28DI')
            self.assertEqual(impl.from_value(unhex('e0205ad49500')), '4CBa1JU')
            self.assertEqual(tohex(impl.to_value('4MFgMjBBSydNAh6svhg')), 'e0c16032304' '14b274d00803f65f9')
            self.assertEqual(tohex(impl.to_value('4MDgMjBBSydNArK')), 'e0c0e03230414b274d004000')
            for v, code in (('', 'TRUNCATED'), ('01', 'TRAILING_DATA'), ('0000', 'TRAILING_DATA'),
                            ('e000', 'TRUNCATED'), ('e00080', 'TRUNCATED'), ('445a7153433668505' '0', 'TRUNCATED')):
                self.assertEqual(raised(GeotiniError, impl.decode_value, unhex(v)).code, code, v)
            # max_length counts bytes: the value of 7 bytes passes at 7, its string of 9 characters doesn't.
            v = impl.to_value('DZqSC6hPP')
            self.assertEqual(impl.from_value(v, max_length=7), 'DZqSC6hPP')
            self.assertEqual(raised(GeotiniError, impl.to_value, 'DZqSC6hPP', max_length=7).code, 'LIMIT_EXCEEDED')
            self.assertEqual(raised(GeotiniError, impl.decode_value, v, max_length=6).code, 'LIMIT_EXCEEDED')

    def test_not_retained(self):
        # A bytearray is copied before it's read, and nothing keeps it.
        v = bytearray(geotini.encode_value(self.G))
        before = sys.getrefcount(v) if hasattr(sys, 'getrefcount') else None
        for impl in IMPLS:
            g = impl.decode_value(v)
            impl.from_value(v)
            impl.canonical_value(memoryview(v))
            v[0] ^= 0xFF
            self.assertEqual(diff(g, geotini.decode(geotini.encode(self.G))), '')
            v[0] ^= 0xFF
        if before is not None:
            self.assertEqual(sys.getrefcount(v), before)

    def test_encoder_state(self):
        # An encoder that refuses a value leaves the shared state writing strings.
        bad = {'type': 'LineString', 'coordinates': [[0, 0], [float('nan'), 1]]}
        for impl in IMPLS:
            for favor in (None, 'size', 'speed'):
                raised(ValueError, impl.encode_value, bad, favor=favor)
                self.assertEqual(type(impl.encode(self.G, favor=favor)), str)
                self.assertEqual(type(impl.encode_line([[0, 0], [1, 1]], favor=favor)), str)
            # A target the geometry doesn't fit: 2^50 at precision 15.
            big = impl.encode_value({'type': 'Point', 'coordinates': [100, 50]}, precision=8)
            raised(ValueError, impl.canonical_value, big, to=15)
            self.assertEqual(type(impl.canonical(impl.encode(self.G))), str)

    def test_round_trip(self):
        # Every encoder's value is the value of its string, at every setting,
        # and the value decodes to what the string does.
        for m in IMPLS[1:]:
            self.round_trip(m)

    def round_trip(self, m):
        r = random.Random(0x23)
        for _ in range(300):
            g = rand_geometry(r, r.choice((2, 2, 2, 3, 4)))
            kw = {'precision': r.choice((0, 3, 5, 6, 7, 8, 12)), 'checksum': r.choice((False, True, 'short'))}
            for favor in (None, 'size', 'speed'):
                try:
                    s = m.encode(g, favor=favor, **kw)
                except ValueError:
                    raised(ValueError, m.encode_value, g, favor=favor, **kw)
                    continue
                v = m.encode_value(g, favor=favor, **kw)
                self.assertEqual(v, m.to_value(s), (g, favor, kw))
                self.assertEqual(m.from_value(v), s)
                self.assertEqual(diff(m.decode_value(v), m.decode(s)), '')
                self.assertEqual(m.canonical_value(v), m.to_value(m.canonical(s)))
                self.assertLessEqual(len(v), len(s))
            pts = [[p[1], p[0]] + list(p[2:]) for p in rand_path(r, r.choice((0, 1, 2, 17, 40)), 2, 90, False)]
            s = m.encode_line(pts, **kw)
            v = m.encode_line_value(pts, **kw)
            self.assertEqual(v, m.to_value(s))
            self.assertEqual(v, m.encode_value({'type': 'LineString', 'coordinates': [[p[1], p[0]] for p in pts]},
                                                   **kw))
            self.assertEqual(diff(m.decode_line_value(v), m.decode_line(s)), '')

    def test_copy_of_fast_decode(self):
        # _dec._run is fast_decode from the header on, with the padding as a
        # parameter: a change to one goes into the other.
        import inspect
        a = inspect.getsource(_dec.fast_decode)
        b = inspect.getsource(_dec._run)
        a = a[a.index('    d.left = left\n'):]
        b = b[b.index('    d.left = left\n'):].replace('left > pad', 'left > 5')
        self.assertEqual(a, b)

    def test_dispatch(self):
        # The binary functions come from the compiled module only when it has all seven.
        names = ('encode_value', 'decode_value', 'encode_line_value', 'decode_line_value', 'canonical_value',
                 'to_value', 'from_value')
        compiled = geotini._compiled
        whole = compiled is not None and all(hasattr(compiled, n) for n in names)
        for n in names:
            self.assertTrue(getattr(geotini, n) is getattr(compiled if whole else _pure, n), n)
            self.assertTrue(n in geotini.__all__)


if __name__ == '__main__':
    unittest.main()
