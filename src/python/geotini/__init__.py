"""geotini: a compact, URL-safe text encoding for GeoJSON geometries.

    encode(geometry, precision=5, ...)   -> str     GeoJSON geometry, [lng, lat(, z(, m))]
    decode(s)                            -> dict    the geometry back
    encode_line(points, precision=5)     -> str     [[lat, lng], ...] as a LineString
    decode_line(s)                       -> list    [[lat, lng], ...]

The format is SPEC.md at https://github.com/Duoquote/geotini.
"""

import os

from . import _pure
from ._error import GeotiniError

__version__ = '0.1.0'
__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'GeotiniError', 'implementation']

# Which implementation runs.
#
# The pure-Python one in _pure.py always works. A compiled accelerator,
# geotini._native (the Rust layer, not written yet), will be tried first
# once it ships: it may provide any of encode, decode, encode_line and
# decode_line, with the same signatures, and must raise
# geotini._error.GeotiniError with the same codes. Whatever it doesn't
# provide comes from _pure. Setting GEOTINI_PURE=1 skips it and uses pure
# Python only, which is how the tests check both.
#
# Today there's no _native module, so this always picks pure Python.
_native = None
if os.environ.get('GEOTINI_PURE', '') in ('', '0'):
    try:
        from . import _native
    except ImportError:
        _native = None


def _pick(name):
    return getattr(_native, name, None) or getattr(_pure, name)


encode = _pick('encode')
decode = _pick('decode')
encode_line = _pick('encode_line')
decode_line = _pick('decode_line')

#: 'native' when any function comes from geotini._native, else 'pure'.
implementation = 'native' if _native is not None else 'pure'
