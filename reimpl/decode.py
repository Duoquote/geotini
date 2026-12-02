"""Independent clean-room Python 3 decoder for Geotini format version 1 (from SPEC.md).

Written from the specification alone, without the JavaScript source, to show
that SPEC.md is complete. check.py runs it against ../vectors/. Error codes are
the stable codes of SPEC.md section 14.
"""

from __future__ import annotations


class GeotiniError(ValueError):
    """Error raised when decoding an invalid or unsupported geotini string."""

    def __init__(self, code: str, message: str = '') -> None:
        super().__init__(message or code)
        self.code = code


# Base64url alphabet (RFC 4648): A-Z, a-z, 0-9, -, _
_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
_B64_LUT = [-1] * 128
for _idx, _ch in enumerate(_ALPHABET):
    _B64_LUT[ord(_ch)] = _idx

# Powers of 10 for precisions 0..15
_POW10 = tuple(10 ** _p for _p in range(16))

# Initial k1 by precision 0..15 (Section 4)
_KI = (0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36)

# Anchor parameters for ordinary strings p = 0..7 (Section 7):
# (bA, TA, offA, maxA, NA, bB, TB, offB, maxB, NB)
_ANCHOR = []
for _p in range(8):
    _f = _POW10[_p]
    _maxA = 90 * _f
    _maxB = 180 * _f
    _NA = 2 * _maxA + 1
    _NB = 2 * _maxB + 1
    _bA = _NA.bit_length() - 1
    _bB = _NB.bit_length() - 1
    _TA = (1 << (_bA + 1)) - _NA
    _TB = (1 << (_bB + 1)) - _NB
    if _p == 5:
        _offA, _offB = 65 * _f, 140 * _f
    elif _p == 6:
        _offA, _offB = 15 * _f, 30 * _f
    else:
        _offA, _offB = 90 * _f, 180 * _f
    _ANCHOR.append((_bA, _TA, _offA, _maxA, _NA, _bB, _TB, _offB, _maxB, _NB))
_ANCHOR = tuple(_ANCHOR)

# 511-entry reciprocal table for divSlope (Section 9.2)
_INV = (0,) + tuple((16777216 + (_d >> 1)) // _d for _d in range(1, 512))

# 17-entry 4096 * cos^2(theta) table for mode 3 ortho (Section 9.4)
_COS2_17 = (
    4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048,
    1658, 1270, 913, 601, 345, 156, 39, 16,
)

# CRC-32C (Castagnoli) lookup table (Section 12)
_CRC32C_TABLE = []
for _i in range(256):
    _c = _i
    for _ in range(8):
        _c = ((_c >> 1) ^ 0x82F63B78) if (_c & 1) else (_c >> 1)
    _CRC32C_TABLE.append(_c)
_CRC32C_TABLE = tuple(_CRC32C_TABLE)

_WIDE_LIMIT = 1 << 50

# Geometry type IDs matching extended header (Section 3 & 4)
_T_POINT = 0
_T_LINESTRING = 1
_T_POLYGON = 2
_T_MULTIPOINT = 3
_T_MULTILINESTRING = 4
_T_MULTIPOLYGON = 5
_T_GEOMETRYCOLLECTION = 6

# Short prefix 0 + t2(2) mapping
_SHORT_T2 = (_T_POINT, _T_LINESTRING, _T_POLYGON, _T_MULTIPOLYGON)
# Short prefix 110 + s3(3) mapping (0..4 valid, 5..7 reserved)
_SHORT_S3 = (
    _T_POINT,
    _T_MULTIPOINT,
    _T_MULTILINESTRING,
    _T_MULTIPOLYGON,
    _T_GEOMETRYCOLLECTION,
)


def _i32(x: int) -> int:
    x &= 0xFFFFFFFF
    return x - 0x100000000 if x >= 0x80000000 else x


def _mul32(a: int, b: int) -> int:
    return _i32(a * b)


def _trunc_div(a: int, b: int) -> int:
    if b == 0:
        return 0
    q = abs(a) // abs(b)
    return -q if (a < 0) ^ (b < 0) else q


def _div32(a: int, b: int) -> int:
    a = _i32(a)
    b = _i32(b)
    if b == 0:
        return 0
    q = abs(a) // abs(b)
    return _i32(-q if (a < 0) ^ (b < 0) else q)


def _div_slope(a: int, b: int) -> int:
    if b == 0:
        return 0
    ad = abs(b)
    if ad < 512:
        q = _mul32(a, _INV[ad]) >> 12
        return _i32(-q) if b < 0 else q
    return _div32(_i32(a << 12), b)


def _zig(v: int) -> int:
    return (v << 1) if v >= 0 else ((-v << 1) - 1)


def _unzig(z: int) -> int:
    return (z >> 1) ^ -(z & 1)


def _unzig32(z: int) -> int:
    return _i32((z >> 1) ^ -(z & 1))


def _crc32c(data: bytes) -> int:
    c = 0xFFFFFFFF
    tbl = _CRC32C_TABLE
    for b in data:
        c = tbl[(c ^ b) & 0xFF] ^ (c >> 8)
    return (c ^ 0xFFFFFFFF) & 0xFFFFFFFF


class _BitReader:
    __slots__ = ('vals', 'char_idx', 'total_bits', 'pos', 'buf', 'avail')

    def __init__(self, s: str) -> None:
        if not isinstance(s, str) or len(s) == 0:
            raise GeotiniError('TRUNCATED', 'geotini string must be a non-empty string')
        vals = bytearray(len(s))
        lut = _B64_LUT
        for i, ch in enumerate(s):
            o = ord(ch)
            v = lut[o] if o < 128 else -1
            if v < 0:
                raise GeotiniError('BAD_CHARACTER', f'Invalid base64url character at index {i}')
            vals[i] = v
        self.vals = vals
        self.char_idx = 0
        self.total_bits = len(s) * 6
        self.pos = 0
        self.buf = 0
        self.avail = 0

    def bits_left(self) -> int:
        return self.total_bits - self.pos

    def strip_checksum(self) -> tuple[int, int]:
        vals = self.vals
        n = len(vals)
        raw = 0
        for i in range(n - 6, n):
            raw = (raw << 6) | vals[i]
        self.total_bits -= 36
        if self.pos > self.total_bits:
            raise GeotiniError('TRUNCATED', 'Unexpected end of bitstream')
        return raw >> 4, raw & 0xF

    def read_bits(self, n: int) -> int:
        if n == 0:
            return 0
        if self.pos + n > self.total_bits:
            raise GeotiniError('TRUNCATED', 'Unexpected end of bitstream')
        buf = self.buf
        avail = self.avail
        vals = self.vals
        ci = self.char_idx
        while avail < n:
            buf = (buf << 6) | vals[ci]
            ci += 1
            avail += 6
        self.char_idx = ci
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


class _DecodeState:
    __slots__ = (
        'precision', 'factor', 'wide', 'open_rings',
        'k_max', 'max_bits',
        'num_extra', 'extra_prec', 'extra_pred', 'extra_factor',
        'started', 'lat', 'lng', 'k1', 'k2', 'last_extra', 'ke',
    )

    def __init__(
        self,
        precision: int,
        wide: bool,
        open_rings: bool,
        extra_prec: list[int],
        extra_pred: list[int],
    ) -> None:
        self.precision = precision
        self.factor = _POW10[precision]
        self.wide = wide
        self.open_rings = open_rings
        self.k_max = 52 if wide else 24
        self.max_bits = 53 if wide else 32
        self.num_extra = len(extra_prec)
        self.extra_prec = extra_prec
        self.extra_pred = extra_pred
        self.extra_factor = [_POW10[p] for p in extra_prec]
        self.started = False
        self.lat = 0
        self.lng = 0
        self.k1 = _KI[precision]
        self.k2 = 0
        self.last_extra = [0] * self.num_extra
        self.ke = [0] * self.num_extra


def _read_count(reader: _BitReader) -> int:
    z = 0
    while reader.read_bits(1) == 0:
        z += 1
        if z > 23:
            raise GeotiniError('COUNT_TOO_LARGE', 'Count leading zeros exceed 23')
    rem = reader.read_bits(z + 3)
    return ((1 << (z + 3)) | rem) - 8


def _read_sized(reader: _BitReader) -> int:
    length = reader.read_bits(6)
    if length > 53:
        raise GeotiniError('OUT_OF_RANGE', f'Sized number bit length {length} exceeds 53')
    if length == 0:
        return 0
    z = reader.read_bits(length)
    if z < (1 << (length - 1)):
        raise GeotiniError('NON_CANONICAL', 'Non-canonical sized number (MSB is 0)')
    return z


def _read_param(
    reader: _BitReader, prev: int, width: int, k_max: int, min_target: int
) -> int:
    zeros = 0
    while zeros < 8:
        if reader.read_bits(1) == 1:
            break
        zeros += 1
    if zeros < 8:
        target = prev + _unzig(zeros)
    else:
        target = reader.read_bits(width)
        if _zig(target - prev) < 8:
            raise GeotiniError(
                'NON_CANONICAL',
                'Long Rice parameter form used where short unary form applies',
            )
    if target < min_target or target > k_max:
        raise GeotiniError(
            'OUT_OF_RANGE',
            f'Rice parameter {target} out of range [{min_target}, {k_max}]',
        )
    return target


def _read_rice_single(reader: _BitReader, k: int, max_bits: int) -> int:
    c = reader.read_unary(max_bits - k + 3)
    field = reader.read_bits(k)
    if c < 6:
        q = c
    else:
        n = c - 4
        if n + k >= max_bits:
            raise GeotiniError('OUT_OF_RANGE', 'Rice-T6 value exceeds maxBits')
        extra = reader.read_bits(n)
        q = (1 << n) + extra + 2
    if q >= (1 << (max_bits - k)):
        raise GeotiniError('OUT_OF_RANGE', 'Rice-T6 value exceeds maxBits')
    return (q << k) | field


def _read_rice_pair(
    reader: _BitReader, k1: int, k2: int, max_bits: int
) -> tuple[int, int]:
    c1 = reader.read_unary(max_bits - k1 + 3)
    c2 = reader.read_unary(max_bits - k2 + 3)
    f1 = reader.read_bits(k1)
    f2 = reader.read_bits(k2)
    if c1 < 6:
        q1 = c1
    else:
        n1 = c1 - 4
        if n1 + k1 >= max_bits:
            raise GeotiniError('OUT_OF_RANGE', 'Rice-T6 value exceeds maxBits')
        e1 = reader.read_bits(n1)
        q1 = (1 << n1) + e1 + 2
    if q1 >= (1 << (max_bits - k1)):
        raise GeotiniError('OUT_OF_RANGE', 'Rice-T6 value exceeds maxBits')
    if c2 < 6:
        q2 = c2
    else:
        n2 = c2 - 4
        if n2 + k2 >= max_bits:
            raise GeotiniError('OUT_OF_RANGE', 'Rice-T6 value exceeds maxBits')
        e2 = reader.read_bits(n2)
        q2 = (1 << n2) + e2 + 2
    if q2 >= (1 << (max_bits - k2)):
        raise GeotiniError('OUT_OF_RANGE', 'Rice-T6 value exceeds maxBits')
    return (q1 << k1) | f1, (q2 << k2) | f2


def _read_mode(reader: _BitReader, wide: bool) -> int:
    b0 = reader.read_bits(1)
    b1 = reader.read_bits(1)
    if b0 == 0:
        mode = b1
    elif b1 == 0:
        mode = 2
    else:
        if reader.read_bits(1) == 0:
            mode = 3
        else:
            mode = 4 + reader.read_bits(1)
    if wide and mode in (2, 3, 5):
        raise GeotiniError('BAD_MODE', f'Split mode {mode} is not allowed in wide strings')
    return mode


def _decode_rtb(reader: _BitReader, b: int, t: int, off: int, max_val: int, n: int) -> int:
    v = reader.read_bits(b)
    if v < t:
        u = v
    else:
        bit = reader.read_bits(1)
        u = (v << 1) + bit - t
        if u >= n:
            raise GeotiniError('OUT_OF_RANGE', 'Ordinary anchor coordinate out of range')
    val = u - off
    if val > max_val:
        val -= n
    elif val < -max_val:
        val += n
    return val


def _read_position(reader: _BitReader, st: _DecodeState) -> list[float]:
    if not st.started:
        st.started = True
        if st.wide:
            st.lat = _unzig(_read_sized(reader))
            st.lng = _unzig(_read_sized(reader))
        else:
            bA, TA, offA, maxA, NA, bB, TB, offB, maxB, NB = _ANCHOR[st.precision]
            st.lat = _decode_rtb(reader, bA, TA, offA, maxA, NA)
            st.lng = _decode_rtb(reader, bB, TB, offB, maxB, NB)
    else:
        if reader.read_bits(1) == 1:
            if st.wide:
                L = reader.read_bits(6) + 1
                if L > 53:
                    raise GeotiniError('OUT_OF_RANGE', f'Wide jump width {L} exceeds 53')
            else:
                L = reader.read_bits(5) + 1
            a = reader.read_bits(L)
            b = reader.read_bits(L)
            msb = 1 << (L - 1)
            if a < msb and b < msb:
                raise GeotiniError('NON_CANONICAL', 'Non-canonical jump (neither MSB set)')
            if st.wide:
                st.lat += _unzig(a)
                st.lng += _unzig(b)
            else:
                st.lat = _i32(st.lat + _unzig32(a))
                st.lng = _i32(st.lng + _unzig32(b))

    # Section 7: the extra coordinates come first, then a wide position's
    # range check (section 10), so a string cut inside them is TRUNCATED.
    extras = []
    for d in range(st.num_extra):
        val = st.last_extra[d] + _unzig(_read_sized(reader))
        if abs(val) > _WIDE_LIMIT:
            raise GeotiniError('OUT_OF_RANGE', 'Extra coordinate outside [-2^50, 2^50]')
        st.last_extra[d] = val
        extras.append(val / st.extra_factor[d])
    if st.wide and (abs(st.lat) > _WIDE_LIMIT or abs(st.lng) > _WIDE_LIMIT):
        raise GeotiniError('OUT_OF_RANGE', 'Wide coordinate outside [-2^50, 2^50]')
    return [st.lng / st.factor, st.lat / st.factor] + extras


def _decode_path(
    reader: _BitReader, st: _DecodeState, mode: int, kind: str
) -> list[list[float]]:
    if kind == 'line':
        closed = reader.read_bits(1)
    elif kind == 'ring':
        closed = reader.read_bits(1) if st.open_rings else 1
    else:
        closed = 0

    m = _read_count(reader)
    if closed and m == 0:
        raise GeotiniError('EMPTY_CLOSED_PATH', 'Closed path cannot have 0 coded points')
    if m == 0:
        return []

    n = m - 1
    bits_left = reader.bits_left()
    if mode in (2, 3, 5):
        if n > bits_left:
            raise GeotiniError('COUNT_TOO_LARGE', 'Path point count exceeds split-mode bit bound')
    else:
        if n > 4 * bits_left:
            raise GeotiniError('COUNT_TOO_LARGE', 'Path point count exceeds paired-mode bit bound')

    p0 = _read_position(reader, st)
    pts: list[list[float]] = [p0]
    if n == 0:
        if closed:
            pts.append(list(p0))
        return pts

    lat = st.lat
    lng = st.lng
    lat0 = lat
    lng0 = lng
    factor = st.factor
    wide = st.wide
    max_bits = st.max_bits
    k_max = st.k_max
    param_width = 6 if wide else 5
    max_z = (1 << max_bits) - 1

    # Fresh per-path predictor state
    va = 0
    vb = 0
    sw = -1
    s_slope = 0
    g = 0
    pM = 0

    # Mode 3 (ortho) state
    c2 = 0
    c2s = 0
    swU = 0
    sU = 0
    swV = 0
    sV = 0
    maxL1 = 0
    nextV = 1
    da1 = 0
    db1 = 0
    if mode == 3:
        u = min(256, (abs(lat0) * 256) // (90 * factor))
        cidx = u >> 4
        rem = u & 15
        if cidx >= 16:
            c2 = 16
        else:
            c2 = (_COS2_17[cidx] * (16 - rem) + _COS2_17[cidx + 1] * rem + 8) >> 4
        c2s = c2 >> 4

    def set_frame(ua: int, ub: int) -> None:
        nonlocal swU, sU, swV, sV
        while abs(ua) >= 262144 or abs(ub) >= 262144:
            ua >>= 1
            ub >>= 1
        fva = _i32(-(_i32(_mul32(c2, ub) + 2048) >> 12))
        fvb = ua
        if abs(ub) >= abs(ua):
            swU = 1
            sU = _div_slope(ua, ub)
        else:
            swU = 0
            sU = _div_slope(ub, ua)
        if abs(fvb) >= abs(fva):
            swV = 1
            sV = _div_slope(fva, fvb)
        else:
            swV = 0
            sV = _div_slope(fvb, fva)

    num_extra = st.num_extra
    ve = [0] * num_extra
    is_closing_ortho = (mode == 3 and closed == 1 and m >= 4)

    i = 0
    while i < n:
        cnt = 16 if (n - i) >= 16 else (n - i)
        block_pts: list[list[float]] = []

        if mode in (0, 1, 4):
            k = _read_param(reader, st.k1, param_width, k_max, -2)
            st.k1 = k if k > 0 else 0
            mask = 0
            if k == -1:
                mask = reader.read_bits(cnt)
                if mask == 0:
                    raise GeotiniError('NON_CANONICAL', 'Sparse bitmask cannot be 0')

            # Pairs are read one point at a time: a wide point's range is
            # checked right after its pair (SPEC.md section 10), before the
            # next pair is read.
            def block_pairs(k=k, mask=mask):
                for j in range(cnt):
                    if k >= 0:
                        yield _read_rice_pair(reader, k, k, max_bits)
                    elif k == -1 and (mask >> (cnt - 1 - j)) & 1:
                        z1, z2 = _read_rice_pair(reader, 0, 0, max_bits)
                        if z1 == 0:
                            if z2 == max_z:
                                raise GeotiniError('OUT_OF_RANGE', 'Sparse increment exceeds maxBits')
                            z2 += 1
                        yield z1, z2
                    else:
                        yield 0, 0

            pairs = block_pairs()

            if wide:
                for j in range(cnt):
                    idx = i + j
                    z1, z2 = next(pairs)
                    ra = _unzig(z1)
                    rb = _unzig(z2)
                    if mode == 0:
                        da, db = ra, rb
                    elif mode == 1:
                        da = va + ra
                        db = vb + rb
                        va, vb = da, db
                    else:  # mode == 4 (ema)
                        da = va + ra
                        db = vb + rb
                        if idx == 0:
                            va, vb = da, db
                        else:
                            va = (va + da) >> 1
                            vb = (vb + db) >> 1
                    lat += da
                    lng += db
                    if abs(lat) > _WIDE_LIMIT or abs(lng) > _WIDE_LIMIT:
                        raise GeotiniError('OUT_OF_RANGE', 'Wide coordinate outside [-2^50, 2^50]')
                    block_pts.append([lng / factor, lat / factor])
            else:
                for j in range(cnt):
                    idx = i + j
                    z1, z2 = next(pairs)
                    ra = _unzig32(z1)
                    rb = _unzig32(z2)
                    if mode == 0:
                        da, db = ra, rb
                    elif mode == 1:
                        da = _i32(va + ra)
                        db = _i32(vb + rb)
                        va, vb = da, db
                    else:  # mode == 4 (ema)
                        da = _i32(va + ra)
                        db = _i32(vb + rb)
                        if idx == 0:
                            va, vb = da, db
                        else:
                            va = _i32(va + da) >> 1
                            vb = _i32(vb + db) >> 1
                    lat = _i32(lat + da)
                    lng = _i32(lng + db)
                    block_pts.append([lng / factor, lat / factor])
        else:
            # Split modes: 2 (slope-fold), 3 (ortho), 5 (slope-lin)
            has_k1 = not (is_closing_ortho and cnt == 1 and i == n - 1)
            has_k2 = not (i == 0 and cnt == 1)
            k1 = 0
            k2 = 0
            if has_k1:
                k1 = _read_param(reader, st.k1, 5, 24, 0)
                st.k1 = k1
            if has_k2:
                k2 = _read_param(reader, st.k2, 5, 24, -1)
                st.k2 = k2 if k2 > 0 else 0

            for j in range(cnt):
                idx = i + j
                if idx == 0:
                    z1, z2 = _read_rice_pair(reader, k1, k1, 32)
                elif is_closing_ortho and idx == n - 1:
                    if k2 == -1:
                        z1, z2 = 0, 0
                    else:
                        z1, z2 = _read_rice_pair(reader, k2, k2, 32)
                else:
                    if k2 == -1:
                        z1 = _read_rice_single(reader, k1, 32)
                        z2 = 0
                    else:
                        z1, z2 = _read_rice_pair(reader, k1, k2, 32)

                if mode == 2 or mode == 5:
                    if idx == 0:
                        da = _unzig32(z1)
                        db = _unzig32(z2)
                        sw = -1 if abs(db) >= abs(da) else 0
                        dM = db if sw else da
                        dm = da if sw else db
                        s_slope = _div_slope(dm, dM) if dM != 0 else 0
                        pM = dM
                        g = (dM >> 31) if dM != 0 else 0
                    else:
                        if mode == 2:
                            if (z1 & 7) == 7:
                                u_val = _i32(~(z1 >> 3))
                            else:
                                u_val = _i32(z1 - (z1 >> 3))
                            dM = _i32((u_val ^ g) - g)
                        else:
                            dM = _i32(pM + _unzig32(z1))
                        err = _unzig32(z2)
                        dm = _i32((_i32(_mul32(dM, s_slope) + 2048) >> 12) + err)
                        da = dm if sw else dM
                        db = dM if sw else dm
                        pM = dM
                        if abs(dm) > abs(dM):
                            sw = ~sw
                            s_slope = _div_slope(dM, dm)
                            pM = dm
                        elif err != 0 and dM != 0:
                            ds = _div_slope(err, dM)
                            if abs(dM) < 4:
                                ds >>= 1
                            s_slope = _i32(s_slope + ds)
                        if pM != 0:
                            g = pM >> 31
                else:
                    # mode == 3 (ortho)
                    if idx == 0:
                        da = _unzig32(z1)
                        db = _unzig32(z2)
                        da1 = da
                        db1 = db
                        set_frame(da, db)
                        maxL1 = abs(da) + abs(db)
                        nextV = 1
                    elif is_closing_ortho and idx == n - 1:
                        ea = _unzig32(z1)
                        eb = _unzig32(z2)
                        if m == 4:
                            pda = _i32(-da1)
                            pdb = _i32(-db1)
                        else:
                            osw_c = swV if nextV else swU
                            os_c = sV if nextV else sU
                            pA = (os_c >> 4) if osw_c else 256
                            pB = 256 if osw_c else (os_c >> 4)
                            wB = (c2s * pB + 128) >> 8
                            denom = pA * pA + wB * pB
                            remA = _i32(lat0 - lat)
                            remB = _i32(lng0 - lng)
                            num = remA * pA + remB * wB
                            pda = _i32(_trunc_div(num * pA, denom))
                            pdb = _i32(_trunc_div(num * pB, denom))
                        da = _i32(pda + ea)
                        db = _i32(pdb + eb)
                    else:
                        csw = swV if nextV else swU
                        cs = sV if nextV else sU
                        dM = _unzig32(z1)
                        err = _unzig32(z2)
                        dm = _i32((_i32(_mul32(dM, cs) + 2048) >> 12) + err)
                        da = dm if csw else dM
                        db = dM if csw else dm
                        osw = swU if nextV else swV
                        os_ = sU if nextV else sV
                        oM = db if osw else da
                        om = da if osw else db
                        oerr = _i32(om - (_i32(_mul32(oM, os_) + 2048) >> 12))
                        stayed = abs(err) <= abs(oerr)
                        wasU = (not stayed) if nextV else stayed
                        nextV = 1 if wasU else 0
                        l1 = abs(da) + abs(db)
                        if abs(da) < 262144 and abs(db) < 262144 and l1 > maxL1:
                            maxL1 = l1
                            if wasU:
                                set_frame(da, db)
                            else:
                                set_frame(db, _i32(-_div32(_i32(da << 12), c2)))

                lat = _i32(lat + da)
                lng = _i32(lng + db)
                block_pts.append([lng / factor, lat / factor])

        # Extra coordinates Z, M for this block (Section 11)
        for d in range(num_extra):
            ke = _read_param(reader, st.ke[d], 6, 52, -1)
            st.ke[d] = ke if ke > 0 else 0
            pred_d = st.extra_pred[d]
            fac_d = st.extra_factor[d]
            for j in range(cnt):
                z = 0 if ke == -1 else _read_rice_single(reader, ke, 53)
                rv = _unzig(z)
                dv = (ve[d] + rv) if pred_d else rv
                ve[d] = dv
                val = st.last_extra[d] + dv
                if abs(val) > _WIDE_LIMIT:
                    raise GeotiniError('OUT_OF_RANGE', 'Extra coordinate outside [-2^50, 2^50]')
                st.last_extra[d] = val
                block_pts[j].append(val / fac_d)

        pts.extend(block_pts)
        i += cnt

    st.lat = lat
    st.lng = lng
    if closed:
        pts.append(list(pts[0]))
    return pts


def _decode_rings(reader: _BitReader, st: _DecodeState, mode: int) -> list[list[list[float]]]:
    if reader.read_bits(1) == 1:
        n = 1
    else:
        n = _read_count(reader)
        if n * 4 > reader.bits_left():
            raise GeotiniError('COUNT_TOO_LARGE', 'Ring count exceeds bitstream bound')
        if n == 1:
            raise GeotiniError('NON_CANONICAL', 'Single-ring polygon must use 1-bit flag')
    return [_decode_path(reader, st, mode, 'ring') for _ in range(n)]


def _decode_body(reader: _BitReader, st: _DecodeState, gtype: int, depth: int) -> dict:
    if gtype == _T_POINT:
        if reader.read_bits(1) == 0:
            return {'type': 'Point', 'coordinates': []}
        return {'type': 'Point', 'coordinates': _read_position(reader, st)}

    if gtype == _T_LINESTRING:
        mode = _read_mode(reader, st.wide)
        return {'type': 'LineString', 'coordinates': _decode_path(reader, st, mode, 'line')}

    if gtype == _T_POLYGON:
        mode = _read_mode(reader, st.wide)
        return {'type': 'Polygon', 'coordinates': _decode_rings(reader, st, mode)}

    if gtype == _T_MULTIPOINT:
        mode = _read_mode(reader, st.wide)
        return {'type': 'MultiPoint', 'coordinates': _decode_path(reader, st, mode, 'points')}

    if gtype == _T_MULTILINESTRING:
        mode = _read_mode(reader, st.wide)
        n = _read_count(reader)
        if n * 4 > reader.bits_left():
            raise GeotiniError('COUNT_TOO_LARGE', 'MultiLineString count exceeds bitstream bound')
        return {
            'type': 'MultiLineString',
            'coordinates': [_decode_path(reader, st, mode, 'line') for _ in range(n)],
        }

    if gtype == _T_MULTIPOLYGON:
        mode = _read_mode(reader, st.wide)
        n = _read_count(reader)
        if n * 4 > reader.bits_left():
            raise GeotiniError('COUNT_TOO_LARGE', 'MultiPolygon count exceeds bitstream bound')
        return {
            'type': 'MultiPolygon',
            'coordinates': [_decode_rings(reader, st, mode) for _ in range(n)],
        }

    if gtype == _T_GEOMETRYCOLLECTION:
        if depth >= 32:
            raise GeotiniError('TOO_DEEP', 'GeometryCollection nesting depth exceeds 32')
        n = _read_count(reader)
        if n * 4 > reader.bits_left():
            raise GeotiniError('COUNT_TOO_LARGE', 'GeometryCollection count exceeds bitstream bound')
        geometries = []
        for _ in range(n):
            mtype = reader.read_bits(3)
            if mtype == 7:
                raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved GeometryCollection member type 7')
            geometries.append(_decode_body(reader, st, mtype, depth + 1))
        return {'type': 'GeometryCollection', 'geometries': geometries}

    raise GeotiniError('UNSUPPORTED_VERSION', f'Reserved geometry type {gtype}')


def decode(s: str) -> dict:
    """Decode a Geotini format version 1 string into a GeoJSON geometry dict."""
    return _decode(s, False)


def _decode(s: str, expect_line: bool) -> dict:
    reader = _BitReader(s)

    wide = False
    open_rings = False
    has_z = False
    has_m = False
    has_checksum = False

    if reader.read_bits(1) == 0:
        t2 = reader.read_bits(2)
        p6 = reader.read_bits(1)
        gtype = _SHORT_T2[t2]
        precision = 5 + p6
    elif reader.read_bits(1) == 0:
        s2 = reader.read_bits(2)
        p6 = reader.read_bits(1)
        if s2 == 0:
            gtype, precision = _T_MULTIPOINT, 5 + p6
        elif s2 == 1:
            gtype, precision = _T_MULTILINESTRING, 5 + p6
        elif s2 == 2:
            gtype, precision = _T_GEOMETRYCOLLECTION, 5 + p6
        else:
            gtype = _T_LINESTRING if p6 == 0 else _T_POLYGON
            precision = 7
    elif reader.read_bits(1) == 0:
        s3 = reader.read_bits(3)
        if s3 >= 5:
            raise GeotiniError('UNSUPPORTED_VERSION', f'Reserved short p7 header code {s3}')
        gtype = _SHORT_S3[s3]
        precision = 7
    elif reader.read_bits(1) == 0:
        # Extended header (1110)
        gtype = reader.read_bits(3)
        if gtype == 7:
            raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved extended geometry type 7')
        precision = reader.read_bits(4)
        options = reader.read_bits(6)
        wide = bool(options & 0x20)
        open_rings = bool(options & 0x10)
        has_z = bool(options & 0x08)
        has_m = bool(options & 0x04)
        has_checksum = bool(options & 0x02)
        if options & 0x01:
            raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved extended option bit 6 is set')
        if has_m and not has_z:
            raise GeotiniError('BAD_HEADER', 'Option hasM requires hasZ')
        if options == 0 and precision in (5, 6, 7):
            raise GeotiniError('NON_CANONICAL', 'Short header must be used when options=0 and precision in 5..7')
        if precision > 7 and not wide:
            raise GeotiniError('BAD_HEADER', 'Precision > 7 requires wide=1')
    else:
        raise GeotiniError('UNSUPPORTED_VERSION', 'Reserved version prefix 1111')

    if expect_line and gtype != _T_LINESTRING:
        raise GeotiniError('WRONG_TYPE', 'Expected a LineString')

    if has_checksum:
        if len(s) < 9:
            raise GeotiniError('TRUNCATED', 'Checksummed string must be at least 9 characters')
        expected_crc, pad = reader.strip_checksum()
        if pad != 0:
            raise GeotiniError('CHECKSUM', 'Non-zero trailing padding bits in checksum')
        computed_crc = _crc32c(s[:-6].encode('ascii'))
        if computed_crc != expected_crc:
            raise GeotiniError('CHECKSUM', 'CRC-32C checksum mismatch')

    extra_prec: list[int] = []
    extra_pred: list[int] = []
    if has_z:
        extra_prec.append(reader.read_bits(4))
        extra_pred.append(reader.read_bits(1))
    if has_m:
        extra_prec.append(reader.read_bits(4))
        extra_pred.append(reader.read_bits(1))

    st = _DecodeState(precision, wide, open_rings, extra_prec, extra_pred)
    geom = _decode_body(reader, st, gtype, 0)

    rem = reader.bits_left()
    if rem < 0 or rem >= 6:
        raise GeotiniError('TRAILING_DATA', f'Unexpected {rem} trailing bits at end of string')
    if rem > 0 and reader.read_bits(rem) != 0:
        raise GeotiniError('TRAILING_DATA', 'Non-zero padding bits at end of string')

    return geom


def decode_line(s: str) -> list[list[float]]:
    """Decode a Geotini format version 1 LineString into [[lat, lng(, z(, m))], ...] polyline order."""
    geom = _decode(s, True)
    return [[pt[1], pt[0], *pt[2:]] for pt in geom['coordinates']]


if __name__ == '__main__':
    # 1. Verify CRC-32C check value (Section 12)
    assert _crc32c(b'123456789') == 0xE3069283, 'CRC-32C check value mismatch'

    # 2. Verify all 4 worked examples (Section 20)
    worked_examples = [
        (
            '20.1 Point',
            'DZqSC6hPP',
            {'type': 'Point', 'coordinates': [13.40495, 52.52001]},
        ),
        (
            '20.2 LineString',
            'JXO9tgHjZgAJOtsCSe-KJgFAo4',
            {
                'type': 'LineString',
                'coordinates': [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]],
            },
        ),
        (
            '20.3 Polygon with hole (ortho)',
            'TKxjLqBqz8ABYgECRc8-ULQIUA',
            {
                'type': 'Polygon',
                'coordinates': [
                    [[0.0, 0.0], [0.001, 0.0], [0.001, 0.001], [0.0, 0.001], [0.0, 0.0]],
                    [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]],
                ],
            },
        ),
        (
            '20.4 MultiPolygon (ortho)',
            'bVutuzxsmyoBYgEPHJye0tAkZA',
            {
                'type': 'MultiPolygon',
                'coordinates': [
                    [[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]],
                    [[
                        [2.3541, 48.857],
                        [2.3546, 48.857],
                        [2.3546, 48.8575],
                        [2.3541, 48.8575],
                        [2.3541, 48.857],
                    ]],
                ],
            },
        ),
    ]
    for label, enc, expected in worked_examples:
        got = decode(enc)
        assert got == expected, f'{label} failed:\n  got:      {got}\n  expected: {expected}'
        print(f'PASS {label}: {enc}')

    # Verify decode_line on 20.2
    assert decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4') == [
        [38.5, -120.2],
        [40.7, -120.95],
        [43.252, -126.453],
    ]
    assert decode_line('IQ') == []

    # 3. Verify all 20 conformance test strings (Section 21)
    conformance = [
        ('A', {'type': 'Point', 'coordinates': []}),
        ('Cxl1A1Z-A', {'type': 'Point', 'coordinates': [0.0, 0.0]}),
        ('D2QXD4XuAA', {'type': 'Point', 'coordinates': [-180.0, -90.0]}),
        ('w__________8', {'type': 'Point', 'coordinates': [180.0, 90.0]}),
        ('DZqSC6hPP', {'type': 'Point', 'coordinates': [13.40495, 52.52001]}),
        ('HAZGCClk6a', {'type': 'Point', 'coordinates': [13.404954, 52.520008]}),
        ('4EB3qpcY', {'type': 'Point', 'coordinates': [13.4, 52.5]}),
        ('4LBbvrwgDd9eEA', {'type': 'Point', 'coordinates': [500.0, 500.0]}),
        ('4MQLAZGCClk6aKrI', {'type': 'Point', 'coordinates': [13.404954, 52.520008, 34.5]}),
        ('4MFgMjBBSydNAh6svhg', {'type': 'Point', 'coordinates': [13.404954, 52.520008]}),
        ('IQ', {'type': 'LineString', 'coordinates': []}),
        ('ISzHfA1yYg', {'type': 'LineString', 'coordinates': [[1.0, 2.0]]}),
        ('IyzHfA1yYg', {'type': 'LineString', 'coordinates': [[1.0, 2.0], [1.0, 2.0]]}),
        ('IUxl1A1Z-Aeg', {'type': 'LineString', 'coordinates': [[0.0, 0.0], [0.00001, 0.00001]]}),
        ('QQ', {'type': 'Polygon', 'coordinates': []}),
        ('TcscPQarw4FggA4', None),  # 5-point London building rectangle (ortho)
        ('5Khq2MuoGrPwABFoAAIagMNQA', {'type': 'Polygon', 'coordinates': [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]]}),
        ('kUljLqBqz8AmHg', {'type': 'MultiLineString', 'coordinates': [[[0.0, 0.0]], [[0.00001, -0.00002]]]}),
        ('pA', {'type': 'GeometryCollection', 'geometries': []}),
        (
            'pQsx3wNcmICKAElhqAhqA',
            {
                'type': 'GeometryCollection',
                'geometries': [
                    {'type': 'Point', 'coordinates': [1.0, 2.0]},
                    {'type': 'LineString', 'coordinates': [[1.0, 2.0], [3.0, 4.0]]},
                ],
            },
        ),
    ]
    for i, (enc, expected) in enumerate(conformance, 1):
        got = decode(enc)
        if expected is not None:
            assert got == expected, f'Conformance #{i} ({enc}) failed:\n  got:      {got}\n  expected: {expected}'
            print(f'PASS Conformance #{i:02d}: {enc}')
        else:
            # Verify 5-point closed London building rectangle
            assert got['type'] == 'Polygon'
            assert len(got['coordinates']) == 1
            ring = got['coordinates'][0]
            assert len(ring) == 5 and ring[0] == ring[4]
            assert -1.0 < ring[0][0] < 1.0 and 51.0 < ring[0][1] < 52.0
            print(f'PASS Conformance #{i:02d}: {enc} -> {got}')

    # 4. Verify refusal rules & edge cases (Sections 4-15, 19)
    def assert_refused(fn, arg, expected_code=None):
        try:
            res = fn(arg)
        except GeotiniError as err:
            if expected_code is not None:
                assert err.code == expected_code, f'Expected {expected_code}, got {err.code} for {arg!r}'
            return
        raise AssertionError(f'Expected GeotiniError for {arg!r}, got {res!r}')

    def pack_bits(bitstr: str) -> str:
        bits = bitstr.replace(' ', '').replace('_', '')
        pad = (-len(bits)) % 6
        bits += '0' * pad
        return ''.join(_ALPHABET[int(bits[i:i + 6], 2)] for i in range(0, len(bits), 6))

    def with_crc(payload_str: str) -> str:
        crc = _crc32c(payload_str.encode('ascii'))
        tail_bits = f'{crc:032b}0000'
        return payload_str + pack_bits(tail_bits)

    def eg3(n: int) -> str:
        v = n + 8
        bl = v.bit_length()
        z = bl - 4
        return '0' * z + f'{v:0{bl}b}'

    def sized(z: int) -> str:
        if z == 0:
            return '000000'
        bl = z.bit_length()
        return f'{bl:06b}{z:0{bl}b}'

    # Rule 1: empty, non-str, invalid chars, premature EOF
    assert_refused(decode, '')
    assert_refused(decode, None)
    assert_refused(decode, 'A=')
    assert_refused(decode, 'A+')
    assert_refused(decode, 'A/')
    assert_refused(decode, 'A ')
    assert_refused(decode, 'A\n')
    assert_refused(decode, 'Aé')
    assert_refused(decode, 'D')  # Point present, truncated anchor

    # Rule 2 & Sec 19: reserved headers -> UNSUPPORTED_VERSION
    for ch in ('8', '9', '-', '_', '1', '2', '3'):
        assert_refused(decode, ch, 'UNSUPPORTED_VERSION')
    assert_refused(decode, pack_bits('1110 111 0000 000000'), 'UNSUPPORTED_VERSION')  # ext type 7
    assert_refused(decode, pack_bits('1110 000 0101 000001'), 'UNSUPPORTED_VERSION')  # opt bit 6
    assert_refused(decode, pack_bits('10100 1001 111 0'), 'UNSUPPORTED_VERSION')  # GC member type 7

    # Rule 3: canonicality & header validity
    for p in (5, 6, 7):
        assert_refused(decode, pack_bits(f'1110 000 {p:04b} 000000 0'))
    assert_refused(decode, pack_bits('1110 000 0101 000100 0'))  # hasM without hasZ
    assert_refused(decode, pack_bits('1110 000 1000 000000 0'))  # p8 without wide

    # Rule 4: checksum
    min_crc_empty_pt = with_crc(pack_bits('1110 000 0101 000010 0'))
    assert len(min_crc_empty_pt) == 9
    assert decode(min_crc_empty_pt) == {'type': 'Point', 'coordinates': []}
    assert_refused(decode, '4MFgMjBBSydNAh6svhh')  # mismatch
    assert_refused(decode, '4MFgMjBB')  # < 9 chars
    # Non-zero 4-bit checksum padding
    bad_pad_crc = pack_bits('1110 000 0101 000010 0')
    crc_val = _crc32c(bad_pad_crc.encode('ascii'))
    assert_refused(decode, bad_pad_crc + pack_bits(f'{crc_val:032b}0001'))
    # Trailing zero char before checksum
    assert_refused(decode, with_crc(pack_bits('1110 000 0101 000010 0') + 'A'))
    # Geometry trying to read into checksum characters (Point present=1 with no coords)
    assert_refused(decode, with_crc(pack_bits('1110 000 0101 000010 1')))

    # Rule 5: split modes in wide string
    for mode_bits in ('10', '110', '1111'):
        assert_refused(decode, pack_bits(f'1110 001 0101 100000 {mode_bits} 0 1000'))

    # Rule 6: GeometryCollection nesting depth (32 allowed, 33 refused)
    def nested_gc(levels: int) -> str:
        # Outermost GC (depth 0) + (levels - 1) nested GCs + empty Point leaf
        bits = '10100'  # GC p5
        for _ in range(levels - 1):
            bits += '1001 110'  # n=1, member type=6 (GC)
        bits += '1001 000 0'  # n=1, member type=0 (Point), empty
        return pack_bits(bits)

    d32 = decode(nested_gc(32))
    cur = d32
    for _ in range(32):
        assert cur['type'] == 'GeometryCollection' and len(cur['geometries']) == 1
        cur = cur['geometries'][0]
    assert cur == {'type': 'Point', 'coordinates': []}
    assert_refused(decode, nested_gc(33))

    # Rule 7: counts, ring count 1 via count, closed m=0, bounds rule
    assert_refused(decode, pack_bits('0010 00 0 ' + '0' * 24 + '1'))  # z > 23
    assert_refused(decode, pack_bits('0100 00 0 1001'))  # Polygon ring count = 1 via count
    assert_refused(decode, pack_bits('0010 00 1 1000'))  # closed LineString m=0
    assert_refused(decode, pack_bits('0010 10 0 ' + eg3(20)))  # split bounds exceeded
    assert_refused(decode, pack_bits('0010 00 0 ' + eg3(100)))  # paired bounds exceeded
    assert_refused(decode, pack_bits('10010 00 ' + eg3(10)))  # MultiLineString bounds exceeded

    # Rule 8: ordinary anchor u >= N (p0: bA=7, TA=75, NA=181; v=127, bit=1 -> u=255-75=180 OK;
    # wait: for p0, 2*127+1-75 = 180 = NA-1, so u < NA always holds when 2^(b+1)-T == N!
    # Check: 2*(2^b - 1) + 1 - (2^(b+1) - N) = 2^(b+1) - 1 - 2^(b+1) + N = N - 1!
    # So u >= N is actually unreachable for b = bitlen(N)-1, T = 2^(b+1)-N!)

    # Rule 9: non-canonical jump, wide jump L>53, bad sized numbers
    # MultiPoint p0, mode 0, m=2, P0=(0,0) -> lat u=90 (75+90=165 in 8 bits: 10100101), lng u=180 (151+180=331 in 9 bits: 101001011)
    # Use wide LineString to test sized numbers & jumps cleanly
    assert_refused(decode, pack_bits('1110 000 0000 100000 1 ' + '110110'))  # sized len=54 > 53
    assert_refused(decode, pack_bits('1110 000 0000 100000 1 000010 01 000000'))  # non-canonical sized MSB=0
    # Wide GC: Point(0,0) then Point with jump L=1, a=0, b=0 (non-canonical)
    assert_refused(decode, pack_bits('1110 110 0000 100000 1010 000 1 000000 000000 000 1 1 000000 0 0'))
    # Wide GC: Point(0,0) then Point with jump L=54 (L-1=53 = 110101)
    assert_refused(decode, pack_bits('1110 110 0000 100000 1010 000 1 000000 000000 000 1 1 110101'))

    # Rule 10: non-canonical param, out-of-range param, sparse mask=0
    # Wide LineString p0, mode 0 (delta), open, m=2, P0=(0,0)
    # prev k1=0; long form 00000000 + target=3 (000011) -> zig(3)=6 < 8 -> non-canonical!
    assert_refused(decode, pack_bits('1110 001 0000 100000 00 0 1010 000000 000000 00000000 000011 1 1'))
    # prev k1=0; target=53 (> kMax=52)
    assert_refused(decode, pack_bits('1110 001 0000 100000 00 0 1010 000000 000000 00000000 110101'))
    # prev k1=0; target=-3 (zeros=5 -> 000001, unzig(5)=-3 < minTarget=-2)
    assert_refused(decode, pack_bits('1110 001 0000 100000 00 0 1010 000000 000000 000001'))
    # Sparse mask = 0 (k = -1 via zeros=1 -> '01', cnt=1, mask='0')
    assert_refused(decode, pack_bits('1110 001 0000 100000 00 0 1010 000000 000000 01 0'))

    # Rule 11: Rice-T6 overflow & sparse increment overflow
    # Wide LineString p0, mode 0, open, m=2, P0=(0,0), k=52 (long form 110100), c1=2 (001) -> q=2 >= 2^1!
    assert_refused(decode, pack_bits('1110 001 0000 100000 00 0 1010 000000 000000 00000000 110100 001 1 ' + '0' * 104))
    # Sparse z1=0, z2=2^32-1 (ordinary p0, mode 0, open, m=2, P0=(0,0), k=-1, mask=1)
    # p0 anchor (0,0): lat u=90 (bA=7, TA=75 -> 90+75=165 = 10100101), lng u=180 (bB=8, TB=151 -> 180+151=331 = 101001011)
    # sparse k=-1 ('01'), mask='1', z1=0 (c1=0 -> '1'), z2=2^32-1 (q=2^32-1, v=2^32-3, n=31, c2=35, extra=2^31-3)
    z2_max32_extra = f'{(1 << 31) - 3:031b}'
    assert_refused(
        decode,
        pack_bits('1110 001 0000 000000 00 0 1010 10100101 101001011 01 1 1 ' + '0' * 35 + '1' + z2_max32_extra),
    )

    # Rule 12: wide lat/lng and extra coords outside [-2^50, 2^50]
    ok_wide_pt = pack_bits('1110 000 0000 100000 1 ' + sized(_zig(1 << 50)) + sized(_zig(-(1 << 50))))
    assert decode(ok_wide_pt) == {'type': 'Point', 'coordinates': [float(-(1 << 50)), float(1 << 50)]}
    bad_wide_pt = pack_bits('1110 000 0000 100000 1 ' + sized(_zig((1 << 50) + 1)) + sized(0))
    assert_refused(decode, bad_wide_pt)
    bad_z_pt = pack_bits('1110 000 0000 101000 0000 0 1 ' + sized(0) + sized(0) + sized(_zig((1 << 50) + 1)))
    assert_refused(decode, bad_z_pt)

    # Rule 13: trailing chars & non-zero padding
    assert_refused(decode, 'AA')
    assert_refused(decode, 'B')
    assert_refused(decode_line, 'DZqSC6hPP', 'WRONG_TYPE')

    # Synthetic positive tests: Z+M with closed path & jump, mode 2 (slope-fold), mode 4 (ema), mode 5 (slope-lin),
    # and mode 3 (ortho) m=18 omitting k1 on block 2!
    # 1) MultiLineString p0, wide, hasZ (p0, pred=1 d2), hasM (p1, pred=0 delta), mode 4 (ema):
    #    Line 1: closed, m=2: P0=(0,0,10,1.0), P1=(2,4,15,1.5) -> closing P2=(0,0,10,1.0)
    #    Line 2: open, m=1: jump=0 (reuses P1=(2,4) NOT P0!), dZ=+5 -> Z=20, dM=-5 -> M=1.0
    bits_zm = (
        '1110 100 0000 101100'  # MultiLineString, p0, wide+hasZ+hasM
        ' 0000 1'  # zPrec=0, zPred=1 (d2)
        ' 0001 0'  # mPrec=1, mPred=0 (delta)
        ' 1110'  # mode 4 (ema)
        ' 1010'  # n=2 lines
        # Line 1: closed=1, m=2
        ' 1 1010'
        + sized(0) + sized(0) + sized(_zig(10)) + sized(_zig(10))  # P0: lat=0, lng=0, z=10, m=10 (1.0)
        + '1'  # lat/lng k=0 (prev=0)
        + '00001' + '0000001' + '00'  # step 1: z1=zig(2)=4 (c=4), z2=zig(4)=8 (v=6, n=2, c=6, extra=00)
        + '1' + '0000001 010'  # Z: ke=0, rv=+5 -> z=10 (v=8, n=3, c=7, extra=000? Wait: 8=2^3+0 -> extra=000!)
    )
    # Build Z and M Rice-T6 helper cleanly:
    def rice_single_bits(z: int, k: int) -> str:
        q = z >> k
        f = z & ((1 << k) - 1)
        f_bits = f'{f:0{k}b}' if k > 0 else ''
        if q < 6:
            return '0' * q + '1' + f_bits
        v = q - 2
        n = v.bit_length() - 1
        c = n + 4
        extra = v - (1 << n)
        return '0' * c + '1' + f_bits + f'{extra:0{n}b}'

    def rice_pair_bits(z1: int, z2: int, k1: int, k2: int) -> str:
        def parts(z: int, k: int):
            q = z >> k
            f = z & ((1 << k) - 1)
            fb = f'{f:0{k}b}' if k > 0 else ''
            if q < 6:
                return '0' * q + '1', fb, ''
            v = q - 2
            n = v.bit_length() - 1
            return '0' * (n + 4) + '1', fb, f'{v - (1 << n):0{n}b}'
        u1, f1, e1 = parts(z1, k1)
        u2, f2, e2 = parts(z2, k2)
        return u1 + u2 + f1 + f2 + e1 + e2

    bits_zm = (
        '1110 100 0000 101100'  # MultiLineString, p0, wide+hasZ+hasM
        ' 0000 1'  # zPrec=0, zPred=1 (d2)
        ' 0001 0'  # mPrec=1, mPred=0 (delta)
        ' 1110'  # mode 4 (ema)
        ' 1010'  # n=2 lines
        # Line 1: closed=1, m=3: P0=(0,0,10,1.0), P1=(2,4,15,1.5), P2=(3,7,21,2.0), close=P0
        # ema step 1: da=2,db=4 -> va=2,vb=4. step 2: want da=1,db=3 -> ra=-1,rb=-1!
        # Z d2: step 1: dv=5 -> rv=5, ve=5. step 2: want dv=6 -> rv=+1!
        # M delta: step 1: dv=5. step 2: dv=5.
        ' 1 1011'
        + sized(0) + sized(0) + sized(_zig(10)) + sized(_zig(10))
        + '1'  # k=0
        + rice_pair_bits(_zig(2), _zig(4), 0, 0)
        + rice_pair_bits(_zig(-1), _zig(-1), 0, 0)
        + '1' + rice_single_bits(_zig(5), 0) + rice_single_bits(_zig(1), 0)  # Z block
        + '1' + rice_single_bits(_zig(5), 0) + rice_single_bits(_zig(5), 0)  # M block
        # Line 2: open=0, m=1: jump=0 -> reuses last coded P2=(3,7), dZ=+2 -> 23, dM=-5 -> 1.5
        + '0 1001 0' + sized(_zig(2)) + sized(_zig(-5))
    )
    assert decode(pack_bits(bits_zm)) == {
        'type': 'MultiLineString',
        'coordinates': [
            [[0.0, 0.0, 10.0, 1.0], [4.0, 2.0, 15.0, 1.5], [7.0, 3.0, 21.0, 2.0], [0.0, 0.0, 10.0, 1.0]],
            [[7.0, 3.0, 23.0, 1.5]],
        ],
    }

    # 2) Mode 3 (ortho) closed Polygon p0 with m=18 coded points (so block 2 has ONLY the closing corner -> omits k1!)
    # Simple rectangle traced with 18 coded points along its perimeter at equator (lat0=0 -> c2=4096):
    # P0=(0,0), step 1: (0, +10), steps 2..15: (0,+1) along U? Better: step 1=(0,+10) [U=(0,10), V=(-10,0), nextV=1]
    # Wait: let's make step 1=(0,+10) -> P1=(0,10); step 2=(+1,0) [along V, dM=+1, err=0 -> wasU=False, nextV=0] -> P2=(1,10)...
    # Even simpler: alternating 90-deg zigzag of 16 steps + closing corner!
    # P0=(0,0): uA=90 (10100101), uB=180 (101001011)
    # Block 1 (16 steps, idx=0..15): k1=0 (prev=0 -> '1'), k2=-1 (prev=0 -> '01')
    #   idx=0: (da=0, db=10) -> P1=(0,10), U=(0,10), V=(-10,0), swU=1,sU=0, swV=0,sV=0, nextV=1
    #   idx=1..15 (15 steps): alternate V (sw=0 -> da=dM, db=0) and U (sw=1 -> da=0, db=dM) with dM=+1, err=0!
    #   After idx=1 (V): P2=(1,10), nextV=0
    #   After idx=2 (U): P3=(1,11), nextV=1
    #   ...
    #   After idx=15 (V, 8th V step, 7th U step): P16=(8, 17), nextV=0 (so predicted axis for closing corner is U: sw=1, s=0 -> pA=0, pB=256!)
    # Block 2 (1 step, idx=16 = closing corner! m=18, (m-1)%16=1 -> k1 OMITTED, only k2 read!):
    #   k2=-1 (prev st.k2=0 -> '01') -> ea=0, eb=0!
    #   remA = 0 - 8 = -8, remB = 0 - 17 = -17
    #   pA=0, pB=256, c2s=256, wB=256, denom=65536, num=-17*256 -> pda=0, pdb=-17!
    #   So P17 = (8, 0), and closing vertex = P0 = (0, 0)!
    ortho18_bits = (
        '1110 010 0000 000000'  # Polygon, p0, options=0
        ' 110'  # mode 3 (ortho)
        ' 1'  # single ring
        + eg3(18)  # m = 18 coded points
        + '10100101' + '101001011'  # P0 = (lat=0, lng=0) at p0
        + '1'  # Block 1: k1 = 0
        + '01'  # Block 1: k2 = -1
        + rice_pair_bits(_zig(0), _zig(10), 0, 0)  # idx=0: (0, 10)
        + ''.join(rice_single_bits(_zig(1), 0) for _ in range(15))  # idx=1..15: dM=+1, z2 omitted
        + '01'  # Block 2: k1 OMITTED! k2 = -1 -> closing corner reads 0 bits!
    )
    ortho18 = decode(pack_bits(ortho18_bits))
    assert ortho18['type'] == 'Polygon'
    ring18 = ortho18['coordinates'][0]
    assert len(ring18) == 19
    assert ring18[0] == [0.0, 0.0]
    assert ring18[1] == [10.0, 0.0]
    assert ring18[16] == [17.0, 8.0]
    assert ring18[17] == [0.0, 8.0]
    assert ring18[18] == [0.0, 0.0]

    # 3) Mode 2 (slope-fold) and Mode 5 (slope-lin)
    # p0 LineString open m=4: P0=(0,0), step1=(0, 10) [sw=-1, s=0, pM=10, g=0]
    # step2: dM=10, err=0 -> P2=(0,20); step3: dM=-5, err=10 -> |dm|=10 > |dM|=5 flips sw to 0! P3=(10,15)
    # Mode 2 fold7(10) = 10 + 1 = 11; fold7(-5) = 4*8 + 7 = 39
    sf_bits = (
        '1110 001 0000 000000 10 0 ' + eg3(4)
        + '10100101' + '101001011'
        + '1 1'  # k1=0, k2=0
        + rice_pair_bits(_zig(0), _zig(10), 0, 0)
        + rice_pair_bits(11, _zig(0), 0, 0)
        + rice_pair_bits(39, _zig(10), 0, 0)
    )
    assert decode(pack_bits(sf_bits)) == {
        'type': 'LineString',
        'coordinates': [[0.0, 0.0], [10.0, 0.0], [20.0, 0.0], [15.0, 10.0]],
    }
    # Same line in Mode 5 (slope-lin): step2 dM=10 -> delta=0; step3 dM=-5 -> delta=-15
    sl_bits = (
        '1110 001 0000 000000 1111 0 ' + eg3(4)
        + '10100101' + '101001011'
        + '1 1'  # k1=0, k2=0
        + rice_pair_bits(_zig(0), _zig(10), 0, 0)
        + rice_pair_bits(_zig(0), _zig(0), 0, 0)
        + rice_pair_bits(_zig(-15), _zig(10), 0, 0)
    )
    assert decode(pack_bits(sl_bits)) == {
        'type': 'LineString',
        'coordinates': [[0.0, 0.0], [10.0, 0.0], [20.0, 0.0], [15.0, 10.0]],
    }

    print('All self-tests passed!')
