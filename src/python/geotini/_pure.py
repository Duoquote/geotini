"""The pure-Python implementation of geotini.

- _enc.py: the normative encoders, a port of src/js/src/geotini.js.
- _dec.py: the fast decoder for ordinary strings.
- _ref.py: the decoder that follows SPEC.md field by field. It decodes wide
  strings and Z and M, and gives every refusal its error code.

A compiled implementation (geotini._native) exposes the same four functions
with the same signatures; geotini/__init__.py picks one.
"""

from ._dec import decode, decode_line
from ._enc import encode, encode_line
from ._error import GeotiniError

__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'GeotiniError']
