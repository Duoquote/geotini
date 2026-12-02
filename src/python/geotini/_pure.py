"""The pure-Python implementation of geotini.

- _enc.py: the normative encoders, a port of src/js/src/geotini.js.
- _dec.py: the fast decoder for ordinary strings.
- _ref.py: the decoder that follows SPEC.md field by field. It decodes wide
  strings and Z and M, and gives every refusal its error code.

A compiled implementation (geotini._native) exposes the same four functions
with the same signatures; geotini/__init__.py picks one.
"""

import sys

from ._dec import decode, decode_line
from ._enc import encode, encode_line
from ._error import GeotiniError

__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'GeotiniError']

# decode returns dicts with 'type' first, then 'coordinates' or 'geometries',
# so json.dumps writes the same text on every run and every version. Dicts
# keep insertion order from Python 3.7, and in CPython and PyPy 3.6. Before
# that, and with hash randomization from 3.3 on, a plain dict's key order
# can change from one run to the next, so there decode returns OrderedDicts:
# still dicts, and equal to the same plain dict. Only those versions pay for
# the copy; 3.6 and newer keep _dec.decode itself.
if sys.version_info < (3, 6):
    from collections import OrderedDict

    _decode = decode

    def _ordered(g):
        if g['type'] == 'GeometryCollection':
            return OrderedDict((('type', g['type']), ('geometries', [_ordered(m) for m in g['geometries']])))
        return OrderedDict((('type', g['type']), ('coordinates', g['coordinates'])))

    def decode(s):
        return _ordered(_decode(s))

    decode.__doc__ = _decode.__doc__
