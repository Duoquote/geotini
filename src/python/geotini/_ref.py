"""The decoder that follows SPEC.md field by field.

Based on reimpl/decode.py, the clean-room decoder written from the spec
alone. It reads the string one field at a time in the order SPEC.md gives,
so the first rule a string breaks is the one it reports. The fast decoder in
_pure.py hands every string it doesn't take, and every string it refuses, to
this one: wide strings, Z and M, and all the error codes come from here.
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

_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
_ALPHABET_BYTES = _ALPHABET.encode('ascii')
_TO_STD = bytes.maketrans(b'-_', b'+/')
_POW10 = tuple(10 ** _p for _p in range(16))
_KI = (0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36)
_LIMIT = 1 << 50
_M32 = 0xFFFFFFFF
_B32 = 0x80000000

# Rotated truncated binary anchors, precisions 0 to 7 (section 7):
# (b, T, off, max, N) for latitude, then for longitude.
_ANCHOR = []
for _p in range(8):
    _f = _POW10[_p]
    _row = []
    for _max, _off in ((90 * _f, (65 if _p == 5 else 15 if _p == 6 else 90) * _f),
                       (180 * _f, (140 if _p == 5 else 30 if _p == 6 else 180) * _f)):
        _n = 2 * _max + 1
        _b = _n.bit_length() - 1
        _row.append((_b, (1 << (_b + 1)) - _n, _off, _max, _n))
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
    """4096 * cos^2(latitude) by table, SPEC.md section 9.4, in exact integers."""
    u = ((-lat0 if lat0 < 0 else lat0) * 256) // (90 * _POW10[prec])
    if u > 256:
        u = 256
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
    avail = r.total - r.pos
    take = avail if avail < 8 else 8
    w = r._peek(take) if take > 0 else 0
    if w:
        zeros = take - w.bit_length()
        r.pos += zeros + 1
        target = prev + _unzig(zeros)
    else:
        if take < 8:
            _refuse('TRUNCATED')
        r.pos += 8
        target = r.read(width)
        if _zig(target - prev) < 8:
            _refuse('NON_CANONICAL')
    if target < min_target or target > k_max:
        _refuse('OUT_OF_RANGE')
    return target


def _quotient(r, c, k, max_bits):
    if c < 6:
        q = c
    else:
        n = c - 4
        if n + k >= max_bits:
            _refuse('OUT_OF_RANGE')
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


def _read_mode(r, wide):
    if r.read(1) == 0:
        mode = r.read(1)
    elif r.read(1) == 0:
        mode = 2
    elif r.read(1) == 0:
        mode = 3
    else:
        mode = 4 + r.read(1)
    if wide and mode in (2, 3, 5):
        _refuse('BAD_MODE')
    return mode


def _read_anchor(r, b, t, off, mx, n):
    v = r.read(b)
    if v < t:
        u = v
    else:
        u = (v << 1) + r.read(1) - t
        if u >= n:
            _refuse('OUT_OF_RANGE')
    val = u - off
    if val > mx:
        val -= n
    elif val < -mx:
        val += n
    return val


class _State(object):
    __slots__ = ('prec', 'f', 'wide', 'open_rings', 'k_max', 'max_bits', 'nx', 'xf', 'xpred',
                 'started', 'lat', 'lng', 'k1', 'k2', 'xv', 'xk', 'geo')

    def __init__(self, prec, wide, open_rings, xprec, xpred, geo):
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


def _point(st, lat, lng):
    f = st.f
    return [lng / f, lat / f] if st.geo else [lat / f, lng / f]


def _read_position(r, st):
    if not st.started:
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
    extra = []
    for d in range(st.nx):
        v = st.xv[d] + _unzig(_read_sized(r))
        if abs(v) > _LIMIT:
            _refuse('OUT_OF_RANGE')
        st.xv[d] = v
        extra.append(v / st.xf[d])
    if st.wide and (abs(st.lat) > _LIMIT or abs(st.lng) > _LIMIT):
        _refuse('OUT_OF_RANGE')
    pt = _point(st, st.lat, st.lng)
    pt.extend(extra)
    return pt


def _decode_path(r, st, mode, kind):
    if kind == 'line':
        closed = r.read(1)
    elif kind == 'ring':
        closed = r.read(1) if st.open_rings else 1
    else:
        closed = 0
    m = _read_count(r)
    if m == 0:
        if closed:
            _refuse('EMPTY_CLOSED_PATH')
        return []
    n = m - 1
    left = r.bits_left()
    if n > (left if mode in (2, 3, 5) else 4 * left):
        _refuse('COUNT_TOO_LARGE')

    p0 = _read_position(r, st)
    pts = [p0]
    lat = lat0 = st.lat
    lng = lng0 = st.lng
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
                # Read each pair just before its point, so that a wide point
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
                    if abs(lat) > _LIMIT or abs(lng) > _LIMIT:
                        _refuse('OUT_OF_RANGE')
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
                        pda = _i32(int(num * pa / den))
                        pdb = _i32(int(num * pb / den))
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
    if closed:
        pts.append(list(pts[0]))
    return pts


def _decode_rings(r, st, mode):
    if r.read(1) == 1:
        n = 1
    else:
        n = _read_count(r)
        if n * 4 > r.bits_left():
            _refuse('COUNT_TOO_LARGE')
        if n == 1:
            _refuse('NON_CANONICAL')
    return [_decode_path(r, st, mode, 'ring') for _ in range(n)]


def _decode_parts(r, st, n, fn, *args):
    return [fn(r, st, *args) for _ in range(n)]


def _decode_body(r, st, gtype, depth):
    if gtype == 0:
        if r.read(1) == 0:
            return {'type': 'Point', 'coordinates': []}
        return {'type': 'Point', 'coordinates': _read_position(r, st)}
    if gtype == 6:
        if depth >= 32:
            _refuse('TOO_DEEP')
        n = _read_count(r)
        if n * 4 > r.bits_left():
            _refuse('COUNT_TOO_LARGE')
        members = []
        for _ in range(n):
            t = r.read(3)
            if t == 7:
                _refuse('UNSUPPORTED_VERSION')
            members.append(_decode_body(r, st, t, depth + 1))
        return {'type': 'GeometryCollection', 'geometries': members}
    mode = _read_mode(r, st.wide)
    if gtype == 1:
        c = _decode_path(r, st, mode, 'line')
    elif gtype == 2:
        c = _decode_rings(r, st, mode)
    elif gtype == 3:
        c = _decode_path(r, st, mode, 'points')
    else:
        n = _read_count(r)
        if n * 4 > r.bits_left():
            _refuse('COUNT_TOO_LARGE')
        if gtype == 4:
            c = _decode_parts(r, st, n, _decode_path, mode, 'line')
        else:
            c = _decode_parts(r, st, n, _decode_rings, mode)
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


def decode(s, line=False):
    """Decode s into a GeoJSON geometry, or with line=True into [lat, lng] points."""
    r = _Reader(to_bytes(s), len(s) * 6)
    wide = open_rings = has_z = has_m = checksum = False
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
        gtype = r.read(3)
        if gtype == 7:
            _refuse('UNSUPPORTED_VERSION')
        prec = r.read(4)
        o = r.read(6)
        wide = bool(o & 32)
        open_rings = bool(o & 16)
        has_z = bool(o & 8)
        has_m = bool(o & 4)
        checksum = bool(o & 2)
        if o & 1:
            _refuse('UNSUPPORTED_VERSION')
        if o == 0 and 5 <= prec <= 7:
            _refuse('NON_CANONICAL')
        if has_m and not has_z:
            _refuse('BAD_HEADER')
        if prec > 7 and not wide:
            _refuse('BAD_HEADER')
    else:
        _refuse('UNSUPPORTED_VERSION')

    if line and gtype != 1:
        _refuse('WRONG_TYPE')

    if checksum:
        if len(s) < 9:
            _refuse('TRUNCATED')
        tail = 0
        for ch in s[-6:]:
            tail = (tail << 6) | _ALPHABET.index(ch)
        if (tail & 15) or (tail >> 4) != crc32c(s[:-6].encode('ascii')):
            _refuse('CHECKSUM')
        r.total -= 36
        if r.pos > r.total:
            _refuse('TRUNCATED')

    xprec = []
    xpred = []
    if has_z:
        xprec.append(r.read(4))
        xpred.append(r.read(1))
    if has_m:
        xprec.append(r.read(4))
        xpred.append(r.read(1))

    st = _State(prec, wide, open_rings, xprec, xpred, not line)
    if line:
        mode = _read_mode(r, wide)
        out = _decode_path(r, st, mode, 'line')
    else:
        out = _decode_body(r, st, gtype, 0)

    left = r.bits_left()
    if left >= 6 or (left > 0 and r.read(left) != 0):
        _refuse('TRAILING_DATA')
    return out
