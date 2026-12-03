"""geotini: a compact, URL-safe text encoding for GeoJSON geometries.

    encode(geometry, precision=5, ...)   -> str     GeoJSON geometry, [lng, lat(, z(, m))]
    decode(s, *, checksum=False, ...)    -> dict    the geometry back
    encode_line(points, precision=5)     -> str     [[lat, lng], ...] as a LineString
    decode_line(s, *, checksum=False)    -> list    [[lat, lng], ...]
    canonical(s, *, to=None, ...)        -> str     the canonical string for s's geometry

The format is SPEC.md at https://github.com/Duoquote/geotini.
"""

import os

from . import _pure
from ._error import GeotiniError

__version__ = '0.1.0'
__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'canonical', 'GeotiniError', 'implementation']

# Which implementation runs.
#
# The pure-Python one in _pure.py always works. The compiled one,
# geotini._native (PyO3 bindings over the Rust crate, in the platform
# wheels), is tried first: it provides encode, decode, encode_line,
# decode_line and canonical with the same signatures and results, and raises
# geotini._error.GeotiniError with the same codes. Whatever it doesn't
# provide comes from _pure. Setting GEOTINI_PURE=1 skips it and uses pure
# Python only, which is how the tests check both.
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


def _pick(name):
    return getattr(_compiled, name, None) or getattr(_pure, name)


encode = _pick('encode')
decode = _pick('decode')
encode_line = _pick('encode_line')
decode_line = _pick('decode_line')
canonical = _pick('canonical')

#: 'native' when any function comes from geotini._native, else 'pure'.
implementation = 'native' if _compiled is not None else 'pure'
