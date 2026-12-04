"""The decoder that follows SPEC.md field by field.

Based on reimpl/decode.py, the clean-room decoder written from the spec
alone. It reads the string one field at a time in the order SPEC.md gives,
so the first rule a string breaks is the one it reports. The fast decoder in
_dec.py hands every string it doesn't take, and every string it refuses, to
this one: wide strings, and all the error codes come from here. It has the
caller's options of SPEC.md sections 12 and 14 too: a required check, and
the limits on characters and on what a string holds.
"""

import binascii

from ._error import GeotiniError

# int.from_bytes and int.to_bytes, big-endian, which every decoder and the
# encoder use to move between bytes and the one int a chunk of bits is held
# in. Python 3.2 added them; 3.1 gets the same through hex strings (big-
# endian only, and the callers never pass a value too wide for length).
# Where the methods exist these names are the methods themselves, and no
# slower: bytes_to_int(b, 'big') is one global lookup where
# int.from_bytes(b, 'big') is a builtin and an attribute lookup, 15 to 40%
# less per call on 3.8 to 3.14 for 64 bytes; int_to_bytes(v, n, 'big') and
# v.to_bytes(n, 'big') time the same.
try:
    bytes_to_int = int.from_bytes
    int_to_bytes = int.to_bytes
except AttributeError:  # Python 3.1
    def bytes_to_int(data, order):
        return int(binascii.hexlify(data), 16) if data else 0

    def int_to_bytes(value, length, order):
        return binascii.unhexlify('%0*x' % (2 * length, value)) if length else b''

# The default limits of SPEC.md section 14: 2^24 characters, 2^20 positions.
DEFAULT_MAX_LENGTH = 1 << 24
DEFAULT_MAX_POSITIONS = 1 << 20

_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
_ALPHABET_BYTES = _ALPHABET.encode('ascii')
_TO_STD = bytes.maketrans(b'-_', b'+/')
_POW10 = tuple(10 ** _p for _p in range(16))
_KI = (0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36)
_LIMIT = 1 << 50
_M32 = 0xFFFFFFFF
_B32 = 0x80000000

# Where the short codes of a first position start, in whole degrees, for
# precisions 0 to 7 (SPEC.md section 7): (startLat, startLng). The offsets
# are -start * 10^p.
ANCHOR_START = ((-10, -10), (29, -5), (-65, -125), (-15, -10), (23, -10), (-65, -140), (-15, -30), (19, -10))

# Rotated truncated binary anchors, precisions 0 to 7: (b, T, off, max, N)
# for latitude, then for longitude.
_ANCHOR = []
for _p in range(8):
    _f = _POW10[_p]
    _row = []
    for _max, _start in ((90 * _f, ANCHOR_START[_p][0]), (180 * _f, ANCHOR_START[_p][1])):
        _n = 2 * _max + 1
        _b = _n.bit_length() - 1
        _row.append((_b, (1 << (_b + 1)) - _n, -_start * _f, _max, _n))
    _ANCHOR.append(tuple(_row))
_ANCHOR = tuple(_ANCHOR)

_INV = (0,) + tuple((16777216 + (_d >> 1)) // _d for _d in range(1, 512))
_COS2 = (4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16)

_CRC = []
for _i in range(256):
    _c = _i
    for _ in range(8):
        _c = ((_c >> 1) ^ 0x82F63B78) if (_c & 1) else (_c >> 1)
    _CRC.append(_c)
_CRC = tuple(_CRC)

_TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
_SHORT_T2 = (0, 1, 2, 5)
_SHORT_S2 = (3, 4, 6)
_SHORT_S3 = (0, 3, 4, 5, 6)


def crc32c(data):
    """CRC-32C (Castagnoli) of bytes, as SPEC.md section 12 defines it."""
    c = 0xFFFFFFFF
    t = _CRC
    for b in data:
        c = t[(c ^ b) & 0xFF] ^ (c >> 8)
    return c ^ 0xFFFFFFFF


def _i32(x):
    return ((x + _B32) & _M32) - _B32


def _div32(a, b):
    a = _i32(a)
    b = _i32(b)
    if b == 0:
        return 0
    q = abs(a) // abs(b)
    return _i32(-q if (a < 0) ^ (b < 0) else q)


def div_slope(a, b):
    """divSlope of SPEC.md section 9.2."""
    if b == 0:
        return 0
    ad = -b if b < 0 else b
    if ad < 512:
        q = _i32(a * _INV[ad]) >> 12
        return _i32(-q) if b < 0 else q
    return _div32(_i32(a << 12), b)


def cos2_int(lat0, prec):
    """c2 of SPEC.md section 9.4, in exact integers: 4096 * cos^2(latitude)
    by table, and 4096 for a path that doesn't start on the globe."""
    a = -lat0 if lat0 < 0 else lat0
    if a > 90 * _POW10[prec]:
        return 4096
    u = (a * 256) // (90 * _POW10[prec])
    i = u >> 4
    if i >= 16:
        return 16
    r = u & 15
    return (_COS2[i] * (16 - r) + _COS2[i + 1] * r + 8) >> 4


def _zig(v):
    return (v << 1) if v >= 0 else ((-v << 1) - 1)


def _unzig(z):
    return (z >> 1) ^ -(z & 1)


def _unzig32(z):
    return _i32((z >> 1) ^ -(z & 1))


def _refuse(code):
    raise GeotiniError(code)


class _Reader(object):
    """Bits, most significant first, out of a chunk of the string held as one int.

    The chunk slides along the string, so a read costs the same at the end of
    a long string as at its start.
    """

    __slots__ = ('data', 'total', 'pos', 'big', 'base', 'top')

    def __init__(self, data, total):
        self.data = data
        self.total = total
        self.pos = 0
        self.big = 0
        self.base = 0
        self.top = 0

    def _peek(self, n):
        p = self.pos
        if p < self.base or p + n > self.top or p - self.base > 2048:
            q = p >> 3
            chunk = self.data[q:q + 512]
            self.big = bytes_to_int(chunk, 'big')
            self.base = q << 3
            self.top = (q + len(chunk)) << 3
        return (self.big >> (self.top - p - n)) & ((1 << n) - 1)

    def bits_left(self):
        return self.total - self.pos

    def read(self, n):
        if n == 0:
            return 0
        if self.pos + n > self.total:
            _refuse('TRUNCATED')
        v = self._peek(n)
        self.pos += n
        return v

    def unary(self, max_zeros, code):
        """Zero bits up to a 1. Refuses with code on reading zero number max_zeros + 1."""
        c = 0
        while True:
            avail = self.total - self.pos
            if avail <= 0:
                _refuse('TRUNCATED')
            take = avail if avail < 32 else 32
            w = self._peek(take)
            z = take - w.bit_length()
            if c + z > max_zeros:
                _refuse(code)
            if w:
                self.pos += z + 1
                return c + z
            c += z
            self.pos += take


def _read_count(r):
    z = r.unary(23, 'COUNT_TOO_LARGE')
    return ((1 << (z + 3)) | r.read(z + 3)) - 8


def _read_sized(r):
    n = r.read(6)
    if n > 53:
        _refuse('OUT_OF_RANGE')
    if n == 0:
        return 0
    z = r.read(n)
    if z < (1 << (n - 1)):
        _refuse('NON_CANONICAL')
    return z


def _read_param(r, prev, width, k_max, min_target):
    """param(prev, width, kMax, minTarget) of SPEC.md section 8.1."""
    avail = r.total - r.pos
    take = avail if avail < 8 else 8
    w = r._peek(take) if take > 0 else 0
    if w:
        zeros = take - w.bit_length()
        r.pos += zeros + 1
        target = prev + _unzig(zeros)
        if target < min_target or target > k_max:
            _refuse('OUT_OF_RANGE')
        return target
    if take < 8:
        _refuse('TRUNCATED')
    r.pos += 8
    # The long form, its four steps in order. The two codes above kMax are
    # the negative parameters: kMax + 1 is -1 and kMax + 2 is -2.
    t = r.read(width)
    if t > k_max + 2:
        _refuse('OUT_OF_RANGE')
    target = t if t <= k_max else k_max - t
    if _zig(target - prev) < 8:
        _refuse('NON_CANONICAL')
    if target < min_target:
        _refuse('OUT_OF_RANGE')
    return target


def _quotient(r, c, k, max_bits):
    # A class below 6 has no extra part; its check is made where the extra
    # part would be. The unary read stopped every class whose extra part
    # couldn't fit, so n + k < max_bits here.
    if c < 6:
        q = c
    else:
        n = c - 4
        q = (1 << n) + r.read(n) + 2
    if q >= (1 << (max_bits - k)):
        _refuse('OUT_OF_RANGE')
    return q


def _rice_single(r, k, max_bits):
    c = r.unary(max_bits + 3 - k, 'OUT_OF_RANGE')
    f = r.read(k)
    return (_quotient(r, c, k, max_bits) << k) | f


def _rice_pair(r, k1, k2, max_bits):
    c1 = r.unary(max_bits + 3 - k1, 'OUT_OF_RANGE')
    c2 = r.unary(max_bits + 3 - k2, 'OUT_OF_RANGE')
    f1 = r.read(k1)
    f2 = r.read(k2)
    z1 = (_quotient(r, c1, k1, max_bits) << k1) | f1
    z2 = (_quotient(r, c2, k2, max_bits) << k2) | f2
    return z1, z2


def _read_mode(r):
    # All six modes are valid in ordinary and in wide strings (section 9).
    if r.read(1) == 0:
        return r.read(1)
    if r.read(1) == 0:
        return 2
    if r.read(1) == 0:
        return 3
    return 4 + r.read(1)


def _read_anchor(r, b, t, off, mx, n):
    v = r.read(b)
    if v < t:
        u = v
    else:
        u = (v << 1) + r.read(1) - t
        if u >= n:  # a guard of section 7 that never fires
            _refuse('OUT_OF_RANGE')
    val = u - off
    if val > mx:
        val -= n
    elif val < -mx:
        val += n
    return val


class _State(object):
    __slots__ = ('prec', 'f', 'wide', 'open_rings', 'k_max', 'max_bits', 'nx', 'xf', 'xpred',
                 'started', 'lat', 'lng', 'k1', 'k2', 'xv', 'xk', 'geo',
                 'steps', 'open_ring', 'needs_wide', 'left')

    def __init__(self, prec, wide, open_rings, xprec, xpred, geo, left):
        self.prec = prec
        self.f = _POW10[prec]
        self.wide = wide
        self.open_rings = open_rings
        self.k_max = 52 if wide else 24
        self.max_bits = 53 if wide else 32
        self.nx = len(xprec)
        self.xf = [_POW10[p] for p in xprec]
        self.xpred = xpred
        self.started = False
        self.lat = 0
        self.lng = 0
        self.k1 = _KI[prec]
        self.k2 = 0
        self.xv = [0] * self.nx
        self.xk = [0] * self.nx
        self.geo = geo
        # What section 13 asks about at the end: paths with a step, an open
        # ring, and whether the string needed to be wide (section 10).
        self.steps = 0
        self.open_ring = False
        self.needs_wide = prec > 7
        # What the string may still hold (section 14), or None for no limit.
        self.left = left

    def count(self, n):
        if self.left is not None:
            self.left -= n
            if self.left < 0:
                _refuse('LIMIT_EXCEEDED')


def _point(st, lat, lng):
    f = st.f
    return [lng / f, lat / f] if st.geo else [lat / f, lng / f]


def _wide_point(st, lat, lng):
    # A wide string's coordinates stay within 2^50, and it needed to be wide
    # if one of them doesn't fit 32 bits (section 10).
    if lat > _LIMIT or lat < -_LIMIT or lng > _LIMIT or lng < -_LIMIT:
        _refuse('OUT_OF_RANGE')
    if not (-_B32 <= lat < _B32 and -_B32 <= lng < _B32):
        st.needs_wide = True


def _read_position(r, st):
    first = not st.started
    if first:
        st.started = True
        if st.wide:
            st.lat = _unzig(_read_sized(r))
            st.lng = _unzig(_read_sized(r))
        else:
            a, b = _ANCHOR[st.prec]
            st.lat = _read_anchor(r, *a)
            st.lng = _read_anchor(r, *b)
    elif r.read(1) == 1:
        if st.wide:
            n = r.read(6) + 1
            if n > 53:
                _refuse('OUT_OF_RANGE')
        else:
            n = r.read(5) + 1
        a = r.read(n)
        b = r.read(n)
        top = 1 << (n - 1)
        if a < top and b < top:
            _refuse('NON_CANONICAL')
        if st.wide:
            st.lat += _unzig(a)
            st.lng += _unzig(b)
        else:
            st.lat = _i32(st.lat + _unzig32(a))
            st.lng = _i32(st.lng + _unzig32(b))
    # The extra coordinates come before a wide position's range check, so a
    # string cut inside them is TRUNCATED (section 7).
    extra = []
    for d in range(st.nx):
        v = st.xv[d] + _unzig(_read_sized(r))
        if abs(v) > _LIMIT:
            _refuse('OUT_OF_RANGE')
        st.xv[d] = v
        extra.append(v / st.xf[d])
    if st.wide:
        _wide_point(st, st.lat, st.lng)
        # A first position off the globe has no code in an ordinary string.
        if first and (abs(st.lat) > 90 * st.f or abs(st.lng) > 180 * st.f):
            st.needs_wide = True
    pt = _point(st, st.lat, st.lng)
    pt.extend(extra)
    return pt


def _decode_path(r, st, mode, kind):
    # open_bit: the path's closed bit was read, as 0 (section 6, steps 1 and 5).
    if kind == 'line':
        closed = r.read(1)
        open_bit = not closed
    elif kind == 'ring':
        closed = r.read(1) if st.open_rings else 1
        open_bit = not closed
        if open_bit:
            st.open_ring = True
    else:
        closed = 0
        open_bit = False
    m = _read_count(r)
    if m == 0:
        if closed:
            _refuse('EMPTY_CLOSED_PATH')
        st.count(1)
        return []
    n = m - 1
    left = r.bits_left()
    if n > (left if mode in (2, 3, 5) else 4 * left):
        _refuse('TRUNCATED')
    # The path counts once its count has passed the bounds rule: 1 for itself
    # and 1 for each position, a closed path's repeated first one included.
    st.count(1 + m + closed)

    p0 = _read_position(r, st)
    pts = [p0]
    if n == 0:
        if closed:
            pts.append(list(p0))
        return pts
    st.steps += 1
    lat = lat0 = st.lat
    lng = lng0 = st.lng
    xv0 = list(st.xv)
    wide = st.wide
    max_bits = st.max_bits
    k_max = st.k_max
    width = 6 if wide else 5
    max_z = (1 << max_bits) - 1
    nx = st.nx
    ve = [0] * nx

    va = vb = 0
    sw = -1
    s = g = pm = 0
    c2 = c2s = 0
    frame = [0, 0, 0, 0]  # swU, sU, swV, sV
    max_l1 = 0
    next_v = 1
    da1 = db1 = 0
    if mode == 3:
        c2 = cos2_int(lat0, st.prec)
        c2s = c2 >> 4

    def set_frame(ua, ub):
        while abs(ua) >= 262144 or abs(ub) >= 262144:
            ua >>= 1
            ub >>= 1
        fva = _i32(-(_i32(_i32(c2 * ub) + 2048) >> 12))
        fvb = ua
        if abs(ub) >= abs(ua):
            frame[0] = 1
            frame[1] = div_slope(ua, ub)
        else:
            frame[0] = 0
            frame[1] = div_slope(ub, ua)
        if abs(fvb) >= abs(fva):
            frame[2] = 1
            frame[3] = div_slope(fva, fvb)
        else:
            frame[2] = 0
            frame[3] = div_slope(fvb, fva)

    closing = mode == 3 and closed == 1 and m >= 4
    i = 0
    while i < n:
        cnt = 16 if n - i >= 16 else n - i
        block = []
        if mode in (0, 1, 4):
            k = _read_param(r, st.k1, width, k_max, -2)
            st.k1 = k if k > 0 else 0
            mask = 0
            if k == -1:
                mask = r.read(cnt)
                if mask == 0:
                    _refuse('NON_CANONICAL')
            for j in range(cnt):
                # Each pair is read just before its point, so that a wide point
                # out of range is refused before the next pair is read.
                if k >= 0:
                    z1, z2 = _rice_pair(r, k, k, max_bits)
                elif k == -1 and (mask >> (cnt - 1 - j)) & 1:
                    z1, z2 = _rice_pair(r, 0, 0, max_bits)
                    if z1 == 0:
                        if z2 == max_z:
                            _refuse('OUT_OF_RANGE')
                        z2 += 1
                else:
                    z1 = z2 = 0
                if wide:
                    ra = _unzig(z1)
                    rb = _unzig(z2)
                    if mode == 0:
                        da, db = ra, rb
                    else:
                        da = va + ra
                        db = vb + rb
                        if mode == 1 or i + j == 0:
                            va, vb = da, db
                        else:
                            va = (va + da) >> 1
                            vb = (vb + db) >> 1
                    lat += da
                    lng += db
                    _wide_point(st, lat, lng)
                else:
                    ra = _unzig32(z1)
                    rb = _unzig32(z2)
                    if mode == 0:
                        da, db = ra, rb
                    else:
                        da = _i32(va + ra)
                        db = _i32(vb + rb)
                        if mode == 1 or i + j == 0:
                            va, vb = da, db
                        else:
                            va = _i32(va + da) >> 1
                            vb = _i32(vb + db) >> 1
                    lat = _i32(lat + da)
                    lng = _i32(lng + db)
                block.append(_point(st, lat, lng))
        else:
            # Split modes are the same in ordinary and wide strings (section
            # 8.3): width 5, kMax 24, 32-bit values and steps. A wide string
            # only adds the step to the position exactly.
            has_k1 = not (closing and i == n - 1)
            has_k2 = not (i == 0 and n == 1)
            k1 = k2 = 0
            if has_k1:
                k1 = _read_param(r, st.k1, 5, 24, 0)
                st.k1 = k1
            if has_k2:
                k2 = _read_param(r, st.k2, 5, 24, -1)
                st.k2 = k2 if k2 > 0 else 0
            for j in range(cnt):
                idx = i + j
                if idx == 0:
                    z1, z2 = _rice_pair(r, k1, k1, 32)
                elif closing and idx == n - 1:
                    z1, z2 = (0, 0) if k2 == -1 else _rice_pair(r, k2, k2, 32)
                elif k2 == -1:
                    z1 = _rice_single(r, k1, 32)
                    z2 = 0
                else:
                    z1, z2 = _rice_pair(r, k1, k2, 32)

                if mode != 3:
                    if idx == 0:
                        da = _unzig32(z1)
                        db = _unzig32(z2)
                        sw = -1 if abs(db) >= abs(da) else 0
                        dM = db if sw else da
                        dm = da if sw else db
                        s = div_slope(dm, dM) if dM != 0 else 0
                        pm = dM
                        g = (dM >> 31) if dM != 0 else 0
                    else:
                        if mode == 2:
                            u = _i32(~(z1 >> 3)) if (z1 & 7) == 7 else _i32(z1 - (z1 >> 3))
                            dM = _i32((u ^ g) - g)
                        else:
                            dM = _i32(pm + _unzig32(z1))
                        e = _unzig32(z2)
                        dm = _i32((_i32(_i32(dM * s) + 2048) >> 12) + e)
                        da = dm if sw else dM
                        db = dM if sw else dm
                        pm = dM
                        if abs(dm) > abs(dM):
                            sw = ~sw
                            s = div_slope(dM, dm)
                            pm = dm
                        elif e != 0 and dM != 0:
                            ds = div_slope(e, dM)
                            if abs(dM) < 4:
                                ds >>= 1
                            s = _i32(s + ds)
                        if pm != 0:
                            g = pm >> 31
                elif idx == 0:
                    da = _unzig32(z1)
                    db = _unzig32(z2)
                    da1, db1 = da, db
                    set_frame(da, db)
                    max_l1 = abs(da) + abs(db)
                    next_v = 1
                elif closing and idx == n - 1:
                    ea = _unzig32(z1)
                    eb = _unzig32(z2)
                    if m == 4:
                        pda = _i32(-da1)
                        pdb = _i32(-db1)
                    else:
                        cw = frame[2] if next_v else frame[0]
                        cs = frame[3] if next_v else frame[1]
                        pa = (cs >> 4) if cw else 256
                        pb = 256 if cw else (cs >> 4)
                        wb = (c2s * pb + 128) >> 8
                        den = pa * pa + wb * pb
                        num = _i32(lat0 - lat) * pa + _i32(lng0 - lng) * wb
                        # trunc(num * pa / den) in exact integers
                        qa = abs(num * pa) // den
                        qb = abs(num * pb) // den
                        pda = _i32(-qa if num * pa < 0 else qa)
                        pdb = _i32(-qb if num * pb < 0 else qb)
                    da = _i32(pda + ea)
                    db = _i32(pdb + eb)
                else:
                    cw = frame[2] if next_v else frame[0]
                    cs = frame[3] if next_v else frame[1]
                    dM = _unzig32(z1)
                    e = _unzig32(z2)
                    dm = _i32((_i32(_i32(dM * cs) + 2048) >> 12) + e)
                    da = dm if cw else dM
                    db = dM if cw else dm
                    ow = frame[0] if next_v else frame[2]
                    os_ = frame[1] if next_v else frame[3]
                    o_major = db if ow else da
                    o_minor = da if ow else db
                    oerr = _i32(o_minor - (_i32(_i32(o_major * os_) + 2048) >> 12))
                    stayed = abs(e) <= abs(oerr)
                    was_u = (not stayed) if next_v else stayed
                    next_v = 1 if was_u else 0
                    if abs(da) < 262144 and abs(db) < 262144 and abs(da) + abs(db) > max_l1:
                        max_l1 = abs(da) + abs(db)
                        if was_u:
                            set_frame(da, db)
                        else:
                            set_frame(db, _i32(-_div32(_i32(da << 12), c2)))
                if wide:
                    lat += da
                    lng += db
                    _wide_point(st, lat, lng)
                else:
                    lat = _i32(lat + da)
                    lng = _i32(lng + db)
                block.append(_point(st, lat, lng))

        for d in range(nx):
            ke = _read_param(r, st.xk[d], 6, 52, -1)
            st.xk[d] = ke if ke > 0 else 0
            pred = st.xpred[d]
            fac = st.xf[d]
            for j in range(cnt):
                rv = 0 if ke == -1 else _unzig(_rice_single(r, ke, 53))
                dv = ve[d] + rv if pred else rv
                ve[d] = dv
                v = st.xv[d] + dv
                if abs(v) > _LIMIT:
                    _refuse('OUT_OF_RANGE')
                st.xv[d] = v
                block[j].append(v / fac)
        pts.extend(block)
        i += cnt

    st.lat = lat
    st.lng = lng
    # An open path can't end where it started (section 6, step 5), judged
    # once its last block, extra coordinates included, has been read.
    if open_bit and lat == lat0 and lng == lng0 and st.xv == xv0:
        _refuse('NON_CANONICAL')
    if closed:
        pts.append(list(pts[0]))
    return pts


def _decode_rings(r, st, mode):
    st.count(1)  # a polygon counts where it begins (section 14)
    if r.read(1) == 1:
        n = 1
    else:
        n = _read_count(r)
        if n * 4 > r.bits_left():
            _refuse('TRUNCATED')
        if n == 1:
            _refuse('NON_CANONICAL')
    return [_decode_path(r, st, mode, 'ring') for _ in range(n)]


def _decode_body(r, st, gtype, depth):
    st.count(1)  # a geometry counts where it begins, before its depth is judged
    if gtype == 0:
        if r.read(1) == 0:
            return {'type': 'Point', 'coordinates': []}
        st.count(1)
        return {'type': 'Point', 'coordinates': _read_position(r, st)}
    if gtype == 6:
        if depth >= 32:
            _refuse('TOO_DEEP')
        n = _read_count(r)
        if n * 4 > r.bits_left():
            _refuse('TRUNCATED')
        members = []
        for _ in range(n):
            t = r.read(3)
            if t == 7:
                _refuse('UNSUPPORTED_VERSION')
            members.append(_decode_body(r, st, t, depth + 1))
        return {'type': 'GeometryCollection', 'geometries': members}
    mode = _read_mode(r)
    before = st.steps
    if gtype == 1:
        c = _decode_path(r, st, mode, 'line')
    elif gtype == 2:
        c = _decode_rings(r, st, mode)
    elif gtype == 3:
        c = _decode_path(r, st, mode, 'points')
    else:
        n = _read_count(r)
        if n * 4 > r.bits_left():
            _refuse('TRUNCATED')
        if gtype == 4:
            c = [_decode_path(r, st, mode, 'line') for _ in range(n)]
        else:
            c = [_decode_rings(r, st, mode) for _ in range(n)]
    # A mode needs a step (section 4).
    if mode and st.steps == before:
        _refuse('NON_CANONICAL')
    return {'type': _TYPES[gtype], 'coordinates': c}


def to_bytes(s):
    """The bits of a base64url string as bytes, with zero bytes after them.

    Refuses anything outside the alphabet with BAD_CHARACTER, and the empty
    string with TRUNCATED.
    """
    if not s:
        _refuse('TRUNCATED')
    try:
        raw = s.encode('ascii')
    except UnicodeEncodeError:
        _refuse('BAD_CHARACTER')
    # Deleting the alphabet leaves nothing in a valid string. bytes.translate
    # is a C loop: 2 to 12 times faster here than str.strip(alphabet).
    if raw.translate(None, _ALPHABET_BYTES):
        _refuse('BAD_CHARACTER')
    return binascii.a2b_base64(raw.translate(_TO_STD) + b'AAAAAAAAAAAAAAAAAAAA'[:(-len(raw)) % 4 + 16])


def read(s, line=False, require=False, max_length=DEFAULT_MAX_LENGTH, max_positions=DEFAULT_MAX_POSITIONS):
    """Decode s: (geometry, (precision, z precision, m precision, check)).

    line=True asks for a LineString (WRONG_TYPE for any other type).
    require=True refuses a string without a check. max_length and
    max_positions are the limits of SPEC.md section 14, None for no limit.
    The geometry is a GeoJSON dict, or with line=True its points in
    [lat, lng] order. check is 0 (none), 1 (short) or 2 (full).
    """
    out, prec, check, _, _ = read_form(s, False, line, require, max_length, max_positions)
    return out, prec + (check,)


def read_form(src, binary, line=False, require=False, max_length=DEFAULT_MAX_LENGTH,
              max_positions=DEFAULT_MAX_POSITIONS):
    """Decode a string, or with binary=True a value (SPEC.md section 23):
    (geometry, (precision, z precision, m precision), check, B, data).

    A value is bytes, 8 bits a byte where a string has 6 a character. Only
    what counts units differs (section 23): max_length counts bytes, the
    check is over the bytes and takes whole ones, and fewer than 8 bits of
    padding may follow the geometry. B is the number of payload bits, from
    the first one to the last bit of the geometry (section 23.5), and data
    holds them, most significant bit first: the value itself, or the bytes
    of the string's characters.
    """
    if max_length is not None:
        n = len(src)
        # A string's length is its UTF-8 bytes (section 14), at most 4 a
        # character, so only a string within 4 times the limit is encoded to
        # count them. Only here: the fast decoder in _dec.py takes nothing but
        # ASCII, where bytes are characters, and leaves the rest to this one.
        # An unpaired surrogate counts 3, the bytes of the U+FFFD that stands
        # for it in UTF-8.
        if not binary and n <= max_length < 4 * n:
            n = len(src.encode('utf-8', 'surrogatepass'))
        if n > max_length:
            _refuse('LIMIT_EXCEEDED')
    if binary:
        # Every byte can occur, so there's nothing to check before reading.
        if not src:
            _refuse('TRUNCATED')
        data = src
        r = _Reader(data, len(src) * 8)
    else:
        data = to_bytes(src)
        r = _Reader(data, len(src) * 6)
    wide = open_rings = has_z = has_m = False
    check = 0
    if r.read(1) == 0:
        gtype = _SHORT_T2[r.read(2)]
        prec = 5 + r.read(1)
    elif r.read(1) == 0:
        s2 = r.read(2)
        p6 = r.read(1)
        if s2 < 3:
            gtype = _SHORT_S2[s2]
            prec = 5 + p6
        else:
            gtype = 2 if p6 else 1
            prec = 7
    elif r.read(1) == 0:
        s3 = r.read(3)
        if s3 >= 5:
            _refuse('UNSUPPORTED_VERSION')
        gtype = _SHORT_S3[s3]
        prec = 7
    elif r.read(1) == 0:
        # The extended header: all 13 bits are read before any is judged,
        # then the checks of section 3 in its order. Its 17 bits end in the
        # third unit of either form, so fewer than 3 is TRUNCATED here.
        gtype = r.read(3)
        prec = r.read(4)
        o = r.read(6)
        wide = bool(o & 32)
        open_rings = bool(o & 16)
        has_z = bool(o & 8)
        has_m = bool(o & 4)
        check = o & 3
        if check == 3:
            _refuse('UNSUPPORTED_VERSION')
        if check:
            # Verify the check and take its units off (sections 12 and 23.2).
            if binary:
                # The CRC of the bytes before it: all 32 bits in 4 bytes, or
                # the 16 high ones in 2, most significant byte first.
                nb = 4 if check == 2 else 2
                if len(src) < 3 + nb:
                    _refuse('TRUNCATED')
                crc = crc32c(src[:-nb])
                if bytes_to_int(src[-nb:], 'big') != (crc if check == 2 else crc >> 16):
                    _refuse('CHECKSUM')
                r.total -= 8 * nb
            else:
                chars = 6 if check == 2 else 2
                if len(src) < 3 + chars:
                    _refuse('TRUNCATED')
                tail = 0
                for ch in src[-chars:]:
                    tail = (tail << 6) | _ALPHABET.index(ch)
                crc = crc32c(src[:-chars].encode('ascii'))
                if check == 2:
                    if (tail & 15) or (tail >> 4) != crc:
                        _refuse('CHECKSUM')
                elif tail != crc >> 20:
                    _refuse('CHECKSUM')
                r.total -= 6 * chars
            if r.pos > r.total:
                _refuse('TRUNCATED')
        elif require:
            _refuse('CHECKSUM')
        if gtype == 7:
            _refuse('UNSUPPORTED_VERSION')
        if has_m and not has_z:
            _refuse('UNSUPPORTED_VERSION')
        if prec > 7 and not wide:
            _refuse('BAD_HEADER')
        if o == 0 and 5 <= prec <= 7:
            _refuse('NON_CANONICAL')
        if open_rings and gtype in (0, 1, 3, 4):
            _refuse('NON_CANONICAL')
    else:
        _refuse('UNSUPPORTED_VERSION')

    # Then, for any header (section 3).
    if require and not check:
        _refuse('CHECKSUM')
    if line and gtype != 1:
        _refuse('WRONG_TYPE')
    xprec = []
    xpred = []
    if has_z:
        xprec.append(r.read(4))
        xpred.append(r.read(1))
    if has_m:
        xprec.append(r.read(4))
        xpred.append(r.read(1))

    st = _State(prec, wide, open_rings, xprec, xpred, not line, max_positions)
    out = _decode_body(r, st, gtype, 0)
    # The payload ends here: what follows reads nothing until the padding.
    payload = r.pos

    # The end of the string (section 13): the options it didn't need, in
    # this order, then the padding: fewer than 6 bits after a string's
    # geometry and fewer than 8 after a value's (section 23.3), all 0.
    if wide and not st.needs_wide:
        _refuse('NON_CANONICAL')
    if open_rings and not st.open_ring:
        _refuse('NON_CANONICAL')
    if has_z and not st.started:
        _refuse('NON_CANONICAL')
    if 1 in xpred and not st.steps:
        _refuse('NON_CANONICAL')
    left = r.bits_left()
    if left >= (8 if binary else 6) or (left > 0 and r.read(left) != 0):
        _refuse('TRAILING_DATA')
    if line:
        out = out['coordinates']
    return out, (prec, xprec[0] if has_z else prec, xprec[1] if has_m else prec), check, payload, data


def settings(s):
    """The precisions and the kind of check in the header of a valid string:
    (precision, z precision, m precision, check), the z and m precisions
    the precision when the string has no Z or M."""
    v = 0
    for ch in s[:5]:
        v = (v << 6) | _ALPHABET.index(ch)
    v <<= 6 * (5 - len(s[:5]))

    def bits(at, n):
        return (v >> (30 - at - n)) & ((1 << n) - 1)

    if not bits(0, 1):
        prec = 5 + bits(3, 1)
    elif not bits(1, 1):
        prec = 5 + bits(4, 1) if bits(2, 2) < 3 else 7
    elif not bits(2, 1):
        prec = 7
    else:
        prec = bits(7, 4)
        o = bits(11, 6)
        zp = bits(17, 4) if o & 8 else prec
        mp = bits(22, 4) if o & 4 else prec
        return prec, zp, mp, o & 3
    return prec, prec, prec, 0


def value_settings(b):
    """settings() for a valid value, whose header is the same bits 8 to a byte."""
    # The first 30 bits, as settings() has the first 5 characters.
    v = bytes_to_int((b[:4] + b'\0\0\0\0')[:4], 'big') >> 2
    if v >> 26 != 14:
        return settings(_ALPHABET[v >> 24] + _ALPHABET[(v >> 18) & 63])
    prec = (v >> 19) & 15
    o = (v >> 13) & 63
    return prec, (v >> 9) & 15 if o & 8 else prec, (v >> 4) & 15 if o & 4 else prec, o & 3


def decode(s, line=False, require=False, max_length=DEFAULT_MAX_LENGTH, max_positions=DEFAULT_MAX_POSITIONS):
    """Decode s into a GeoJSON geometry, or with line=True into [lat, lng] points.

    The other arguments are those of read().
    """
    return read(s, line, require, max_length, max_positions)[0]
