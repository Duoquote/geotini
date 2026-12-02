"""Shared helpers for the tests: the vectors, exact comparison and bit strings."""

import json
import math
import os

HERE = os.path.dirname(os.path.abspath(__file__))
VECTORS = os.environ.get('GEOTINI_VECTORS') or os.path.join(HERE, '..', '..', '..', 'vectors')
ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'


def load(name):
    with open(os.path.join(VECTORS, name), encoding='utf-8') as fh:
        return json.load(fh)['cases']


def options(o):
    """The keyword arguments for a vector's options."""
    return {
        'precision': o.get('precision', 5),
        'z_precision': o.get('zPrecision'),
        'm_precision': o.get('mPrecision'),
        'checksum': o.get('checksum', False),
        'favor': o.get('favor'),
    }


def diff(a, b, path=''):
    """'' when a and b are equal, numbers compared as doubles with the sign of zero."""
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        fa, fb = float(a), float(b)
        if fa != fb or math.copysign(1.0, fa) != math.copysign(1.0, fb):
            return '%s: %r != %r' % (path, fa, fb)
        return ''
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return '%s: length %d != %d' % (path, len(a), len(b))
        for i, (x, y) in enumerate(zip(a, b)):
            d = diff(x, y, '%s[%d]' % (path, i))
            if d:
                return d
        return ''
    if isinstance(a, dict) and isinstance(b, dict):
        if sorted(a) != sorted(b):
            return '%s: keys %s != %s' % (path, sorted(a), sorted(b))
        for k in a:
            d = diff(a[k], b[k], '%s.%s' % (path, k))
            if d:
                return d
        return ''
    return '' if a == b else '%s: %r != %r' % (path, a, b)


def raised(exc, fn, *args):
    """The exception fn(*args) raises, which must be an exc.

    For `with self.assertRaises(exc) as cm`, whose cm is None on Python 3.1.
    """
    try:
        fn(*args)
    except exc as e:
        return e
    raise AssertionError('%s not raised by %r' % (exc.__name__, args))


def key_order(g, path=''):
    """'' when every dict in a decoded geometry lists 'type' first, then
    'coordinates' or 'geometries', so json.dumps gives the same text on
    every run and every Python version."""
    keys = list(g)
    if keys not in (['type', 'coordinates'], ['type', 'geometries']):
        return '%s: keys in the order %s' % (path, keys)
    for i, m in enumerate(g.get('geometries', ())):
        d = key_order(m, '%s.geometries[%d]' % (path, i))
        if d:
            return d
    return ''


def bits(text):
    """A string of 0s and 1s (spaces ignored) as base64url, zero-padded."""
    b = text.replace(' ', '')
    b += '0' * (-len(b) % 6)
    return ''.join(ALPHABET[int(b[i:i + 6], 2)] for i in range(0, len(b), 6))


def numbers_in(value):
    """Every number in a decoded value, flattened."""
    if isinstance(value, dict):
        out = []
        for v in value.values():
            out.extend(numbers_in(v))
        return out
    if isinstance(value, list):
        out = []
        for v in value:
            out.extend(numbers_in(v))
        return out
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return [value]
    return []
