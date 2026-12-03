"""The pure-Python implementation of geotini.

- _enc.py: the encoders. favor='size' is the canonical encoder of SPEC.md
  section 16.4, which also writes every wide string and every string with Z
  or M; the default and 'speed' are a port of the JavaScript ones.
- _dec.py: the fast decoder for ordinary strings.
- _ref.py: the decoder that follows SPEC.md field by field. It decodes wide
  strings, and gives every refusal its error code.

A compiled implementation (geotini._native) exposes the same functions with
the same signatures; geotini/__init__.py picks one.
"""

import sys

from ._dec import _decode, decode, decode_line, decode_options
from ._enc import canonical_encode, encode, encode_line, target
from ._error import GeotiniError
from ._ref import settings

__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'canonical', 'GeotiniError']


def canonical(s, *, to=None, checksum=False, max_length=None, max_positions=None):
    """The canonical string for the geometry s decodes to (SPEC.md section 16.5).

    Without to, it's what the canonical encoder (favor='size') writes for
    that geometry at the string's own precisions and its own kind of check,
    and canonical(s) == s says whether s is canonical already. That's one
    string per geometry only among strings written at the same settings.

    With to, a precision or a dict of the options of encode() (precision,
    z_precision, m_precision, checksum), the string is written at those
    settings and takes nothing from s but its geometry: it's
    encode(decode(s), favor='size', **to). One geometry has one string at a
    target the application fixes, whatever it arrived as, so that's the key
    for strings from elsewhere.

    checksum, max_length and max_positions are those of decode(), for s.
    Raises what decode() raises for s, ValueError for a target that isn't
    one (before s is read), and what encode() raises for a geometry the
    target can't hold.
    """
    if not isinstance(s, str):
        raise TypeError('Expected a str, got %s' % type(s).__name__)
    require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
    if to is not None:
        to = target(to)
    g = _decode(s, False, require, max_length, max_positions)
    if to is None:
        to = settings(s)
    return canonical_encode(g, to[0], to[1], to[2], to[3])


# decode returns dicts with 'type' first, then 'coordinates' or 'geometries',
# so json.dumps writes the same text on every run and every version. Dicts
# keep insertion order from Python 3.7, and in CPython and PyPy 3.6. Before
# that, and with hash randomization from 3.3 on, a plain dict's key order
# can change from one run to the next, so there decode returns OrderedDicts:
# still dicts, and equal to the same plain dict. Only those versions pay for
# the copy; 3.6 and newer keep _dec.decode itself.
if sys.version_info < (3, 6):
    from collections import OrderedDict

    _decode_dict = decode

    def _ordered(g):
        if g['type'] == 'GeometryCollection':
            return OrderedDict((('type', g['type']), ('geometries', [_ordered(m) for m in g['geometries']])))
        return OrderedDict((('type', g['type']), ('coordinates', g['coordinates'])))

    def decode(s, *, checksum=False, max_length=None, max_positions=None):
        return _ordered(_decode_dict(s, checksum=checksum, max_length=max_length, max_positions=max_positions))

    decode.__doc__ = _decode_dict.__doc__
