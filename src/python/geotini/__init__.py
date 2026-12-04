"""geotini: a compact, URL-safe text encoding for GeoJSON geometries.

    encode(geometry, precision=5, ...)   -> str     GeoJSON geometry, [lng, lat(, z(, m))]
    decode(s, *, checksum=False, ...)    -> dict    the geometry back
    encode_line(points, precision=5)     -> str     [[lat, lng], ...] as a LineString
    decode_line(s, *, checksum=False)    -> list    [[lat, lng], ...]
    canonical(s, *, to=None, ...)        -> str     the canonical string for s's geometry

The binary form holds the same bits 8 to a byte, in three quarters of the room:

    encode_bytes, encode_line_bytes      -> bytes   as encode and encode_line
    decode_bytes, decode_line_bytes      <- bytes   as decode and decode_line
    canonical_bytes(b, *, to=None, ...)  -> bytes   as canonical
    to_bytes(s, ...)                     -> bytes   a string's value
    from_bytes(b, ...)                   -> str     a value's string

The format is SPEC.md at https://github.com/Duoquote/geotini.
"""

import os

from . import _pure
from ._error import GeotiniError

__version__ = '0.1.0'
__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'canonical', 'encode_bytes', 'decode_bytes',
           'encode_line_bytes', 'decode_line_bytes', 'canonical_bytes', 'to_bytes', 'from_bytes', 'GeotiniError',
           'implementation']

# Which implementation runs.
#
# The pure-Python one in _pure.py always works. The compiled one,
# geotini._native (PyO3 bindings over the Rust crate, or a C extension over
# libgeotini, in the platform wheels), is tried first: it provides encode,
# decode, encode_line, decode_line and canonical with the same signatures
# and results, and raises geotini._error.GeotiniError with the same codes.
# It's used whole or not at all: a module that lacks any of the five (one
# built from older sources) is left alone, so one format never mixes with
# another. Setting GEOTINI_PURE=1 skips it and uses pure Python only, which
# is how the tests check both.
#
# The module is bound as _compiled, never as a package attribute `_native`
# set to None: `from . import _native` (or `from geotini import _native`
# elsewhere) takes an existing attribute of that name instead of importing
# the submodule.
_compiled = None
if os.environ.get('GEOTINI_PURE', '') in ('', '0'):
    try:
        from . import _native as _compiled
    except ImportError:
        pass
    else:
        for _name in ('encode', 'decode', 'encode_line', 'decode_line', 'canonical'):
            if not hasattr(_compiled, _name):
                _compiled = None
                break
        del _name

_impl = _compiled if _compiled is not None else _pure
encode = _impl.encode
decode = _impl.decode
encode_line = _impl.encode_line
decode_line = _impl.decode_line
canonical = _impl.canonical

# The binary form (SPEC.md section 23), the same way and on its own: from
# the compiled module when it has all seven functions, from _pure.py
# otherwise. A compiled module built before the binary form gives the text
# functions, and pure Python the binary ones.
_BYTES = ('encode_bytes', 'decode_bytes', 'encode_line_bytes', 'decode_line_bytes', 'canonical_bytes',
          'to_bytes', 'from_bytes')
_bytes_impl = _pure
if _compiled is not None:
    for _name in _BYTES:
        if not hasattr(_compiled, _name):
            break
    else:
        _bytes_impl = _compiled
    del _name
encode_bytes = _bytes_impl.encode_bytes
decode_bytes = _bytes_impl.decode_bytes
encode_line_bytes = _bytes_impl.encode_line_bytes
decode_line_bytes = _bytes_impl.decode_line_bytes
canonical_bytes = _bytes_impl.canonical_bytes
to_bytes = _bytes_impl.to_bytes
from_bytes = _bytes_impl.from_bytes

#: 'native' when the functions come from geotini._native, else 'pure'.
implementation = 'native' if _compiled is not None else 'pure'
