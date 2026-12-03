"""The binary form of geotini format version 1 (SPEC.md section 23), on top of decode.py.

A binary value holds the bits a string holds, 8 to a byte where a string has 6
to a character. This module reads values and converts between the two forms.

It was written from SPEC.md section 23 and builds on decode.py, the decoder of
the text form. The body of a geometry (sections 4 to 11, with the bounds rule
of section 15 and the max_positions count of section 14) is bits only, so it's
read by decode.py's own functions through a reader of bytes. What counts
characters is restated here for bytes, as section 23 does: the length of an
extended header, the check, the padding after the geometry, and max_length.

The header and the end of a string are welded to the string in decode.py's
_decode(), so _decode_form() below is that function again, taking either form.
The conversions need it for strings too, because they need B, the number of
payload bits, which decode.py doesn't return.
"""

from __future__ import annotations

import os
import sys

try:
    import decode as _text
except ImportError:  # loaded by its path: decode.py is the file next to this one
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import decode as _text

from decode import GeotiniError, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS

__all__ = [
    'GeotiniError',
    'DEFAULT_MAX_LENGTH',
    'DEFAULT_MAX_POSITIONS',
    'decode_bytes',
    'decode_line_bytes',
    'to_bytes',
    'from_bytes',
]

_ALPHABET = _text._ALPHABET
_crc32c = _text._crc32c

# How many units the check takes, by the header's check field: 0 none, 1 short, 2 full
_CHECK_CHARS = (0, 2, 6)  # Section 12: 12 bits of the CRC, or its 32 bits and 4 zero bits
_CHECK_BYTES = (0, 2, 4)  # Section 23.2: 16 bits of the CRC, or its 32 bits


class _ByteReader:
    """The bits of a value, most significant bit of each byte first (Section 23.1).

    It has the interface of decode._BitReader, which is all the functions of
    decode.py that read a body use: read_bits, read_unary and bits_left.
    """

    __slots__ = ('data', 'byte_idx', 'total_bits', 'pos', 'buf', 'avail')

    def __init__(self, b, max_length: int | None = None) -> None:
        is_bytes = isinstance(b, (bytes, bytearray, memoryview))
        size = (b.nbytes if isinstance(b, memoryview) else len(b)) if is_bytes else 0
        # Section 23.4: the length limit comes first of all, before a byte is looked at
        if is_bytes and max_length is not None and size > max_length:
            raise GeotiniError('LIMIT_EXCEEDED', 'The value has more bytes than max_length allows')
        # Every byte from 0 to 255 can occur, so there's nothing else to check
        # before reading. Something that isn't bytes is refused like the empty
        # value, as decode.py refuses something that isn't a string.
        if size == 0:
            raise GeotiniError('TRUNCATED', 'geotini value must be a non-empty bytes object')
        self.data = b.tobytes() if isinstance(b, memoryview) else bytes(b)
        self.byte_idx = 0
        self.total_bits = size * 8
        self.pos = 0
        self.buf = 0
        self.avail = 0

    def bits_left(self) -> int:
        return self.total_bits - self.pos

    def strip_check(self, nbytes: int) -> int:
        # Section 23.2: the last `nbytes` bytes are the check, most significant
        # byte first. From here on the value ends before them.
        raw = int.from_bytes(self.data[-nbytes:], 'big')
        self.total_bits -= 8 * nbytes
        return raw

    def read_bits(self, n: int) -> int:
        if n == 0:
            return 0
        if self.pos + n > self.total_bits:
            raise GeotiniError('TRUNCATED', 'Unexpected end of bitstream')
        buf = self.buf
        avail = self.avail
        data = self.data
        bi = self.byte_idx
        while avail < n:
            buf = (buf << 8) | data[bi]
            bi += 1
            avail += 8
        self.byte_idx = bi
        avail -= n
        out = (buf >> avail) & ((1 << n) - 1)
        self.buf = buf & ((1 << avail) - 1)
        self.avail = avail
        self.pos += n
        return out

    def read_unary(self, max_val: int) -> int:
        c = 0
        while self.read_bits(1) == 0:
            c += 1
            if c > max_val:
                raise GeotiniError('OUT_OF_RANGE', 'Unary prefix exceeds limit')
        return c


def _decode_form(
    src,
    binary: bool,
    expect_line: bool,
    require_check: bool,
    max_length: int | None,
    max_positions: int | None,
):
    """Decode a value (binary) or a string (not binary).

    Returns (geometry, B, check, reader): B is the number of payload bits
    (Section 23.5), the bits from the first one to the last bit of the geometry,
    and check is the header's check field, 0 none, 1 short, 2 full.

    This is decode._decode() with the unit as a parameter. For a string it
    refuses what decode.decode() refuses, with the same codes.
    """
    if binary:
        reader = _ByteReader(src, max_length)
        unit_bits = 8
        check_units = _CHECK_BYTES
    else:
        reader = _text._BitReader(src, max_length)
        unit_bits = 6
        check_units = _CHECK_CHARS
    n_units = reader.total_bits // unit_bits

    wide = False
    open_rings = False
    has_z = False
    has_m = False
    check = 0

    if reader.read_bits(1) == 0:
        t2 = reader.read_bits(2)
        p6 = reader.read_bits(1)
        gtype = _text._SHORT_T2[t2]
        precision = 5 + p6
    elif reader.read_bits(1) == 0:
        s2 = reader.read_bits(2)
        p6 = reader.read_bits(1)
        if s2 == 0:
            gtype, precision = _text._T_MULTIPOINT, 5 + p6
        elif s2 == 1:
            gtype, precision = _text._T_MULTILINESTRING, 5 + p6
        elif s2 == 2:
            gtype, precision = _text._T_GEOMETRYCOLLECTION, 5 + p6
        else:
            gtype = _text._T_LINESTRING if p6 == 0 else _text._T_POLYGON
            precision = 7
    elif reader.read_bits(1) == 0:
        s3 = reader.read_bits(3)
        if s3 >= 5:
            raise GeotiniError('UNSUPPORTED_VERSION', f'Reserved short p7 header code {s3}')
        gtype = _text._SHORT_S3[s3]
        precision = 7
    elif reader.read_bits(1) == 0:
        # Extended header (1110). All 13 bits are read before any is judged,
        # and its 17 bits end in the third unit of either form, so fewer than
        # 3 bytes, like fewer than 3 characters, is TRUNCATED here.
        gtype = reader.read_bits(3)
        precision = reader.read_bits(4)
        options = reader.read_bits(6)
        wide = bool(options & 0x20)
        open_rings = bool(options & 0x10)
        has_z = bool(options & 0x08)
        has_m = bool(options & 0x04)
        check = options & 0x03
        # The seven checks of Section 3, in their order
        if check == 3:
            raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved check field 11')
        if check:
            # Step 2: verify the check and remove its units now
            n_check = check_units[check]
            if n_units < 3 + n_check:
                raise GeotiniError('TRUNCATED', f'With this check it must be at least {3 + n_check} long')
            raw = reader.strip_check(n_check)
            if binary:
                # Section 23.2: the CRC-32C of every byte before the check.
                # The full check is its 32 bits and the short one the 16 most
                # significant. Whole bytes, so there are no padding bits.
                crc = _crc32c(memoryview(reader.data)[:-n_check])
                if raw != (crc if check == 2 else crc >> 16):
                    raise GeotiniError('CHECKSUM', 'CRC-32C check mismatch')
            else:
                # Section 12: the CRC-32C of every character before the check
                crc = _crc32c(src[:-n_check].encode('ascii'))
                if check == 2:
                    if raw & 0xF:
                        raise GeotiniError('CHECKSUM', 'Non-zero trailing padding bits in the full check')
                    if raw >> 4 != crc:
                        raise GeotiniError('CHECKSUM', 'CRC-32C full check mismatch')
                elif raw != crc >> 20:
                    raise GeotiniError('CHECKSUM', 'CRC-32C short check mismatch')
        elif require_check:
            raise GeotiniError('CHECKSUM', 'A check is required and there is none')
        if gtype == 7:
            raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved extended geometry type 7')
        if has_m and not has_z:
            raise GeotiniError('UNSUPPORTED_VERSION', 'Option hasM without hasZ is reserved')
        if precision > 7 and not wide:
            raise GeotiniError('BAD_HEADER', 'Precision > 7 requires wide=1')
        if options == 0 and precision in (5, 6, 7):
            raise GeotiniError('NON_CANONICAL', 'Short header must be used when options=0 and precision in 5..7')
        if open_rings and gtype in (
            _text._T_POINT,
            _text._T_LINESTRING,
            _text._T_MULTIPOINT,
            _text._T_MULTILINESTRING,
        ):
            raise GeotiniError('NON_CANONICAL', 'Option openRings on a type that cannot hold a ring')
    else:
        raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved version prefix 1111')

    # Then, for any header (Section 3)
    if require_check and not check:
        raise GeotiniError('CHECKSUM', 'A check is required and there is none')
    if expect_line and gtype != _text._T_LINESTRING:
        raise GeotiniError('WRONG_TYPE', 'Expected a LineString')

    extra_prec: list[int] = []
    extra_pred: list[int] = []
    if has_z:
        extra_prec.append(reader.read_bits(4))
        extra_pred.append(reader.read_bits(1))
    if has_m:
        extra_prec.append(reader.read_bits(4))
        extra_pred.append(reader.read_bits(1))

    st = _text._DecodeState(precision, wide, open_rings, extra_prec, extra_pred, max_positions)
    geom = _text._decode_body(reader, st, gtype, 0)

    # The payload ends here, at the last bit of the geometry (Section 23.5).
    # The four checks of Section 13 read nothing.
    payload_bits = reader.pos

    if wide and not st.needs_wide:
        raise GeotiniError('NON_CANONICAL', 'Option wide on a geometry that does not need it')
    if open_rings and not st.has_open_ring:
        raise GeotiniError('NON_CANONICAL', 'Option openRings without an open ring')
    if has_z and not st.has_position:
        raise GeotiniError('NON_CANONICAL', 'Option hasZ without a position')
    if any(extra_pred) and st.step_paths == 0:
        raise GeotiniError('NON_CANONICAL', 'Predictor bit set and no path has a step')

    # Sections 13 and 23.3: less than one unit of padding, all of it 0
    rem = reader.bits_left()
    if rem >= unit_bits:
        raise GeotiniError('TRAILING_DATA', f'Unexpected {rem} trailing bits after the geometry')
    if rem > 0 and reader.read_bits(rem) != 0:
        raise GeotiniError('TRAILING_DATA', 'Non-zero padding bits after the geometry')

    return geom, payload_bits, check, reader


def _repack(units, width_in: int, nbits: int, width_out: int) -> bytearray:
    """Section 23.6: the first `nbits` bits of `units`, each `width_in` bits and
    most significant bit first, written into ceil(nbits / width_out) units of
    `width_out` bits, the last one filled with zero bits."""
    out = bytearray()
    acc = 0
    have = 0
    left = nbits
    for i in range((nbits + width_in - 1) // width_in):
        u = units[i]
        take = width_in
        if left < width_in:
            # The unit the payload ends in: what's after the payload is dropped
            take = left
            u >>= width_in - left
        acc = (acc << take) | u
        have += take
        left -= take
        while have >= width_out:
            have -= width_out
            out.append(acc >> have)
            acc &= (1 << have) - 1
    if have:
        out.append(acc << (width_out - have))
    return out


def decode_bytes(
    b: bytes,
    checksum: bool = False,
    max_length: int | None = DEFAULT_MAX_LENGTH,
    max_positions: int | None = DEFAULT_MAX_POSITIONS,
) -> dict:
    """Decode a binary value into a GeoJSON geometry dict, the one decode()
    gives for the string that corresponds to it.

    checksum=True requires a check, short or full. max_length is the most
    bytes the value may have and max_positions the most it may hold; None
    means no limit.
    """
    return _decode_form(b, True, False, checksum, max_length, max_positions)[0]


def decode_line_bytes(
    b: bytes,
    checksum: bool = False,
    max_length: int | None = DEFAULT_MAX_LENGTH,
    max_positions: int | None = DEFAULT_MAX_POSITIONS,
) -> list:
    """Decode a binary LineString value into [[lat, lng(, z(, m))], ...], like
    decode_line(). Any other type is refused with WRONG_TYPE."""
    geom = _decode_form(b, True, True, checksum, max_length, max_positions)[0]
    return [[pt[1], pt[0], *pt[2:]] for pt in geom['coordinates']]


def to_bytes(
    s: str,
    checksum: bool = False,
    max_length: int | None = DEFAULT_MAX_LENGTH,
    max_positions: int | None = DEFAULT_MAX_POSITIONS,
) -> bytes:
    """Turn a string into its value (Section 23.6).

    The string is decoded first, with these options (max_length counts its
    characters), and a string that's refused is refused here with the same code.
    """
    _geom, nbits, check, reader = _decode_form(s, False, False, checksum, max_length, max_positions)
    out = _repack(reader.vals, 6, nbits, 8)
    if check:
        crc = _crc32c(out)
        out += crc.to_bytes(4, 'big') if check == 2 else (crc >> 16).to_bytes(2, 'big')
    return bytes(out)


def from_bytes(
    b: bytes,
    checksum: bool = False,
    max_length: int | None = DEFAULT_MAX_LENGTH,
    max_positions: int | None = DEFAULT_MAX_POSITIONS,
) -> str:
    """Turn a value into its string (Section 23.6).

    The value is decoded first, with these options (max_length counts its
    bytes), and a value that's refused is refused here with the same code.
    """
    _geom, nbits, check, reader = _decode_form(b, True, False, checksum, max_length, max_positions)
    s = ''.join(_ALPHABET[v] for v in _repack(reader.data, 8, nbits, 6))
    if check:
        crc = _crc32c(s.encode('ascii'))
        if check == 2:
            raw, n_chars = crc << 4, 6  # the 32 CRC bits, then 4 zero bits
        else:
            raw, n_chars = crc >> 20, 2  # the 12 most significant bits
        s += ''.join(_ALPHABET[(raw >> (6 * i)) & 63] for i in range(n_chars - 1, -1, -1))
    return s
