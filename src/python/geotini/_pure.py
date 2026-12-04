"""The pure-Python implementation of geotini.

- _enc.py: the encoders. favor='size' is the canonical encoder of SPEC.md
  section 16.4, which also writes every wide string and every string with Z
  or M; the default and 'speed' are a port of the JavaScript ones.
- _dec.py: the fast decoder for ordinary strings.
- _ref.py: the decoder that follows SPEC.md field by field. It decodes wide
  strings, and gives every refusal its error code.

Each has a binary form too (SPEC.md section 23): encode_bytes,
decode_bytes, encode_line_bytes, decode_line_bytes and canonical_bytes take
or give the same bits 8 to a byte, and to_bytes and from_bytes convert.

A compiled implementation (geotini._native) exposes the same functions with
the same signatures; geotini/__init__.py picks one.
"""

import binascii
import sys

from ._dec import (_decode, as_value, decode, decode_bytes, decode_line, decode_line_bytes, decode_options,
                   string_bits, value_bits, value_bytes)
from ._enc import (bytes_sum, canonical_encode, encode, encode_bytes, encode_line, encode_line_bytes,
                   string_sum, target)
from ._error import GeotiniError
from ._ref import settings, settings_bytes

__all__ = ['encode', 'decode', 'encode_line', 'decode_line', 'canonical', 'encode_bytes', 'decode_bytes',
           'encode_line_bytes', 'decode_line_bytes', 'canonical_bytes', 'to_bytes', 'from_bytes', 'GeotiniError']

_URLSAFE = bytes.maketrans(b'+/', b'-_')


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


def canonical_bytes(b, *, to=None, checksum=False, max_length=None, max_positions=None):
    """canonical() for a binary value: the canonical value for the geometry b
    decodes to, at b's own settings or at to (SPEC.md section 23.5). It's
    the value of canonical() of b's string. b is bytes, a bytearray or a
    memoryview, and max_length counts its bytes. Returns bytes.
    """
    b = value_bytes(b)
    require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
    if to is not None:
        to = target(to)
    try:
        g = value_bits(b, False, require, max_length, max_positions)[0]
    except GeotiniError as e:
        as_value(e)
        raise
    if to is None:
        to = settings_bytes(b)
    return canonical_encode(g, to[0], to[1], to[2], to[3], True)


def to_bytes(s, *, checksum=False, max_length=None, max_positions=None):
    """The binary value of a string (SPEC.md section 23.6): bytes.

    The string is decoded first, with these options (those of decode(),
    max_length counting its characters), and a string decode() refuses is
    refused here with the same GeotiniError. Its payload bits, those from
    the first one to the last bit of the geometry, go 8 to a byte with zero
    bits after them, then the value's check if the string has a check.
    Raises TypeError for anything that isn't a str.
    """
    if not isinstance(s, str):
        raise TypeError('Expected a str, got %s' % type(s).__name__)
    require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
    data, nbits = string_bits(s, require, max_length, max_positions)
    n = (nbits + 7) >> 3
    out = bytearray(data[:n])
    # The string's bits go on after the payload: its padding, then its check.
    if nbits & 7:
        out[n - 1] &= (0xFF00 >> (nbits & 7)) & 0xFF
    check = settings(s)[3]
    return bytes_sum(out, check) if check else bytes(out)


def from_bytes(b, *, checksum=False, max_length=None, max_positions=None):
    """The string of a binary value (SPEC.md section 23.6): a str.

    The value is decoded first, with these options (those of decode(),
    max_length counting its bytes), and a value decode_bytes() refuses is
    refused here with the same GeotiniError. Its payload bits go 6 to a
    character with zero bits after them, then the string's check if the
    value has a check. b is bytes, a bytearray or a memoryview.
    """
    b = value_bytes(b)
    require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
    try:
        nbits = value_bits(b, False, require, max_length, max_positions)[1]
    except GeotiniError as e:
        as_value(e)
        raise
    # A valid value's bits after the payload, to the end of its byte, are
    # zero padding; base64 fills the last character with zero bits too.
    s = binascii.b2a_base64(b[:(nbits + 7) >> 3])[:(nbits + 5) // 6].translate(_URLSAFE).decode('ascii')
    check = settings_bytes(b)[3]
    return string_sum(s, check) if check else s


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

    _decode_bytes_dict = decode_bytes

    def decode_bytes(b, *, checksum=False, max_length=None, max_positions=None):
        return _ordered(_decode_bytes_dict(b, checksum=checksum, max_length=max_length, max_positions=max_positions))

    decode_bytes.__doc__ = _decode_bytes_dict.__doc__
