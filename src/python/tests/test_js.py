"""The pure module, and the compiled one when it's built, against the
JavaScript package, through Node.

The JavaScript package in src/js is the reference implementation. On random
geometries and lines (every type, Z and M, every precision, both kinds of
check) and on damaged copies of their strings, under random decoder options,
both of its codecs and each Python module must give the same strings, the
same values and the same error codes: decode, decode_line, canonical with
and without a target, and the canonical encoder. The default and 'speed'
encoders aren't normative, so their strings aren't compared with
JavaScript's (vectors/encode-informative.json is the parity check); they
must decode to the canonical string's geometry, and their canonical
string must be it.

The binary form (SPEC.md section 23) the same way: each geometry's value from
the canonical encoder, and the value of each string from the others, with
damaged copies of it, through decode_value, decode_line_value,
canonical_value and from_value, and every string through to_value. Random
bytes too.

Skipped without node on the PATH, or outside the source tree unless
GEOTINI_JS names src/js/src.
"""

import binascii
import json
import os
import random
import subprocess
import unittest

from geotini import _pure
from geotini._error import GeotiniError

try:
    from geotini import _native
except ImportError:  # pragma: no cover - the pure-only runs
    _native = None

from .helpers import diff
from .test_native import damaged, rand_geometry, rand_path

HERE = os.path.dirname(os.path.abspath(__file__))
# GEOTINI_JS is src/js/src for tests copied out of the source tree, as CI
# does to test an installed wheel.
SRC = os.environ.get('GEOTINI_JS') or os.path.join(HERE, '..', '..', 'js', 'src')
BRIDGE = os.path.join(HERE, 'js_bridge.mjs')


def _node():
    if not os.path.exists(os.path.join(SRC, 'reference.js')):
        return None
    try:
        out = subprocess.check_output(['node', '--version'], stderr=subprocess.STDOUT)
    except (OSError, subprocess.CalledProcessError):
        return None
    try:
        major = int(out.decode().strip().lstrip('v').split('.')[0])
    except ValueError:
        return None
    return 'node' if major >= 18 else None


NODE = _node()
INF = float('inf')
# GEOTINI_FUZZ=40000 for a run ten times as long.
SCALE = max(1, int(os.environ.get('GEOTINI_FUZZ') or 4000) // 4000)


# Requests per Node process. Node can't build a reply string over 512 MB,
# which a long run (GEOTINI_FUZZ=200000) passed in one batch.
CHUNK = 20000


def js(requests):
    results = []
    for i in range(0, len(requests), CHUNK):
        p = subprocess.Popen([NODE, BRIDGE, SRC], stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        out = p.communicate(json.dumps(requests[i:i + CHUNK]).encode('utf-8'))[0]
        if p.returncode:
            raise AssertionError('node exited with %d' % p.returncode)
        results.extend(json.loads(out.decode('utf-8')))
    return results


def outcome(fn, *args, **kw):
    """What JavaScript would report: {'ok': value}, {'code': code} or {'err': name}.
    Bytes are in hexadecimal, as the bridge gives them."""
    try:
        v = fn(*args, **kw)
        return {'ok': hexed(v) if isinstance(v, bytes) else v}
    except GeotiniError as e:
        return {'code': e.code}
    except ValueError:
        return {'err': 'RangeError'}
    except TypeError:
        return {'err': 'TypeError'}


def hexed(b):
    return binascii.hexlify(b).decode('ascii')


def damaged_bytes(r, b):
    """Cut, changed, shortened and lengthened copies of a value."""
    out = []
    for i in range(6):
        if not b:
            break
        pos = r.randrange(len(b))
        op = i % 6
        if op == 0:
            out.append(b[:pos] + bytes([r.randrange(256)]) + b[pos + 1:])
        elif op == 1:
            out.append(b[:pos] + b[pos + 1:])
        elif op == 2:
            out.append(b + bytes([r.choice((0, 0, r.randrange(256)))]))
        elif op == 3:
            out.append(b[:pos] + bytes([b[pos] ^ (1 << r.randrange(8))]) + b[pos + 1:])
        elif op == 4:
            out.append(b[:pos])
        else:
            out.append(b[:pos] + bytes([r.randrange(256)]) + b[pos:])
    return out


def js_encode_options(kw):
    out = {}
    for py, name in (('precision', 'precision'), ('z_precision', 'zPrecision'), ('m_precision', 'mPrecision'),
                     ('checksum', 'checksum'), ('favor', 'favor')):
        if kw.get(py) is not None:
            out[name] = kw[py]
    return out


def js_decode_options(kw):
    out = {}
    for py, name in (('checksum', 'checksum'), ('max_length', 'maxLength'), ('max_positions', 'maxPositions')):
        if py in kw:
            out[name] = 'Infinity' if kw[py] == INF else kw[py]
    if 'to' in kw:
        to = kw['to']
        out['to'] = to if isinstance(to, int) else js_encode_options(to)
    return out


def rand_encode_options(r):
    kw = {'precision': r.choice((0, 1, 2, 3, 4, 5, 5, 5, 6, 6, 7, 7, 8, 9, 12, 15))}
    if r.random() < 0.3:
        kw['z_precision'] = r.randint(0, 15)
    if r.random() < 0.3:
        kw['m_precision'] = r.randint(0, 15)
    c = r.random()
    if c < 0.15:
        kw['checksum'] = True
    elif c < 0.3:
        kw['checksum'] = 'short'
    return kw


def rand_decode_options(r, s):
    k = r.random()
    if k < 0.4:
        return {}
    kw = {}
    if r.random() < 0.3:
        kw['checksum'] = r.choice((True, 'short'))
    if r.random() < 0.5:
        kw['max_positions'] = r.choice((0, 1, 2, 3, 5, 10, 30, 100, 1000, INF))
    if r.random() < 0.3:
        kw['max_length'] = r.choice((0, 1, len(s) - 1, len(s), len(s) + 1, INF))
        if kw['max_length'] != INF and kw['max_length'] < 0:
            kw['max_length'] = 0
    return kw


def rand_target(r):
    k = r.random()
    if k < 0.3:
        return r.randint(0, 9)
    kw = rand_encode_options(r)
    del kw['precision']
    if r.random() < 0.7:
        kw['precision'] = r.randint(0, 9)
    return kw


@unittest.skipIf(NODE is None, 'node 18 or newer and src/js are needed')
class AgainstJavaScript(unittest.TestCase):
    M = _pure

    def compare(self, requests, mine):
        got = js(requests)
        self.assertEqual(len(got), len(requests))
        for req, a, b in zip(requests, got, mine):
            label = '%s %s %r' % (req['codec'], req['f'], req.get('s', req.get('b', req.get('g'))))
            self.assertEqual(sorted(a), sorted(b), '%s %s: js %r, python %r' % (label, req.get('options'), a, b))
            if 'ok' in a:
                d = diff(b['ok'], a['ok'])
                self.assertEqual(d, '', '%s %s: %s' % (label, req.get('options'), d))
            else:
                self.assertEqual(a, b, '%s %s' % (label, req.get('options')))

    def other_encoder(self, fn, g, favor, kw, size):
        """The default or 'speed' encoder: it takes what the canonical one
        takes, and its string decodes to the same geometry."""
        o = outcome(fn, g, favor=favor, **kw)
        self.assertEqual(sorted(o), sorted(size), (g, favor, kw))
        if 'ok' in o:
            self.assertEqual(self.M.canonical(o['ok']), size['ok'], (g, favor, kw))
            self.assertEqual(diff(self.M.decode(o['ok']), self.M.decode(size['ok'])), '', (g, favor, kw))
        else:
            self.assertEqual(o, size)
        return o

    def has_values(self):
        # A compiled module built before the binary form has the text functions only.
        return hasattr(self.M, 'to_value')

    def encode_value(self, fn, text_fn, name, g, kw, size, requests, mine):
        """The canonical encoder's value, against JavaScript's, and every
        encoder's value is the value of its string."""
        b = outcome(fn, g, favor='size', **kw)
        for codec in ('fast', 'ref'):
            requests.append({'f': name, 'codec': codec, 'g': g, 'options': js_encode_options(dict(kw, favor='size'))})
            mine.append(b)
        self.assertEqual(sorted(b), sorted(size), (g, kw))
        for favor in ('size', None, 'speed'):
            o = outcome(fn, g, favor=favor, **kw)
            if 'ok' in o:
                text = self.M.from_value(binascii.unhexlify(o['ok'].encode('ascii')))
                self.assertEqual(text, text_fn(g, favor=favor, **kw), (g, favor, kw))
            else:
                self.assertEqual(o, size, (g, favor, kw))

    def strings(self, r, s, requests, mine, line):
        """s and its damaged copies through every decoder, and canonical."""
        for t in [s] + damaged(r, s):
            for f in ('decode', 'decodeLine'):
                kw = rand_decode_options(r, t)
                fn = self.M.decode_line if f == 'decodeLine' else self.M.decode
                b = outcome(fn, t, **kw)
                for codec in ('fast', 'ref'):
                    requests.append({'f': f, 'codec': codec, 's': t, 'options': js_decode_options(kw)})
                    mine.append(b)
            kw = rand_decode_options(r, t)
            if r.random() < 0.5:
                kw['to'] = rand_target(r)
            b = outcome(self.M.canonical, t, **kw)
            for codec in ('fast', 'ref'):
                requests.append({'f': 'canonical', 'codec': codec, 's': t, 'options': js_decode_options(kw)})
                mine.append(b)
            if not self.has_values():
                continue
            kw = rand_decode_options(r, t)
            b = outcome(self.M.to_value, t, **kw)
            for codec in ('fast', 'ref'):
                requests.append({'f': 'toValue', 'codec': codec, 's': t, 'options': js_decode_options(kw)})
                mine.append(b)
            if 'ok' in b and not kw:
                self.values(r, binascii.unhexlify(b['ok'].encode('ascii')), requests, mine, t == s)

    def values(self, r, v, requests, mine, damage=True):
        """A value and its damaged copies through every decoder of values,
        canonical_value and from_value."""
        for t in [v] + (damaged_bytes(r, v) if damage else []):
            for f, fn in (('decodeValue', self.M.decode_value), ('decodeLineValue', self.M.decode_line_value),
                          ('fromValue', self.M.from_value), ('canonicalValue', self.M.canonical_value)):
                kw = rand_decode_options(r, t)
                if f == 'canonicalValue' and r.random() < 0.5:
                    kw['to'] = rand_target(r)
                b = outcome(fn, t, **kw)
                for codec in ('fast', 'ref'):
                    requests.append({'f': f, 'codec': codec, 'b': hexed(t), 'options': js_decode_options(kw)})
                    mine.append(b)

    def test_random_geometries(self):
        r = random.Random(0x15)
        requests = []
        mine = []
        for _ in range(400 * SCALE):
            g = rand_geometry(r, r.choice((2, 2, 2, 3, 4)))
            kw = rand_encode_options(r)
            size = outcome(self.M.encode, g, favor='size', **kw)
            for codec in ('fast', 'ref'):
                requests.append({'f': 'encode', 'codec': codec, 'g': g,
                                 'options': js_encode_options(dict(kw, favor='size'))})
                mine.append(size)
            if self.has_values():
                self.encode_value(self.M.encode_value, self.M.encode, 'encodeValue', g, kw, size, requests, mine)
            for favor in (None, 'speed'):
                o = self.other_encoder(self.M.encode, g, favor, kw, size)
                if 'ok' in o and o['ok'] != size['ok'] and favor is None:
                    self.strings(r, o['ok'], requests, mine, False)
            if 'ok' in size:
                self.strings(r, size['ok'], requests, mine, False)
        self.compare(requests, mine)

    def test_random_lines(self):
        r = random.Random(0x16)
        requests = []
        mine = []
        for _ in range(400 * SCALE):
            dims = r.choice((2, 2, 2, 3, 4))
            pts = [[p[1], p[0]] + list(p[2:]) for p in rand_path(r, r.choice((0, 1, 2, 17, 18, 19, 64, 65, 120)),
                                                               dims, 90, r.random() < 0.2)]
            kw = rand_encode_options(r)
            size = outcome(self.M.encode_line, pts, favor='size', **kw)
            for codec in ('fast', 'ref'):
                requests.append({'f': 'encodeLine', 'codec': codec, 'g': pts,
                                 'options': js_encode_options(dict(kw, favor='size'))})
                mine.append(size)
            if self.has_values():
                self.encode_value(self.M.encode_line_value, self.M.encode_line, 'encodeLineValue', pts, kw, size,
                                  requests, mine)
            if 'ok' in size:
                self.strings(r, size['ok'], requests, mine, True)
            for favor in (None, 'speed'):
                o = self.other_encoder(self.M.encode_line, pts, favor, kw, size)
                if 'ok' in o and o['ok'] != size['ok'] and favor is None:
                    self.strings(r, o['ok'], requests, mine, True)
        self.compare(requests, mine)

    def test_random_bytes(self):
        # Values that are mostly refused, and some that decode: random bytes,
        # and random bytes behind a header with a check.
        if not self.has_values():
            self.skipTest('%s has no binary form' % self.M.__name__)
        r = random.Random(0x18)
        requests = []
        mine = []
        for _ in range(3000 * SCALE):
            n = r.randrange(0, 40)
            v = bytes(r.randrange(256) for _ in range(n))
            if n > 3 and r.random() < 0.1:
                v = bytes([0xe0 | r.randrange(16), r.randrange(256), r.randrange(256)]) + v[3:]
            self.values(r, v, requests, mine, False)
        self.compare(requests, mine)

    def test_random_strings(self):
        # Strings that are mostly refused, and some that decode.
        r = random.Random(0x17)
        alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
        requests = []
        mine = []
        for _ in range(3000 * SCALE):
            t = ''.join(r.choice(alphabet) for _ in range(r.randrange(1, 40)))
            self.strings(r, t, requests, mine, False)
        self.compare(requests, mine)


@unittest.skipIf(NODE is None, 'node 18 or newer and src/js are needed')
@unittest.skipIf(_native is None, 'geotini._native is not built')
class NativeAgainstJavaScript(AgainstJavaScript):
    """The same, for the compiled module."""

    M = _native


if __name__ == '__main__':
    unittest.main()
