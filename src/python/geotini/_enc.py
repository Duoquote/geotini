"""The normative geotini encoders, ported from src/js/src/geotini.js.

SPEC.md section 16 makes the encoder's choices part of the format: the same
input and options give the same string in every implementation. So this is a
line-by-line port of the JavaScript default codec, with its 32-bit integer
arithmetic and its double-precision estimates done the same way:

- ``| 0``, ``Math.imul`` and the Int32Array stores wrap to 32 bits: ``_i32``.
- The scratch array of residuals (``Z`` in JavaScript) holds them unsigned
  here, which is what every read of it (``>>> k``, ``>>> 0``) sees there.
- Products that can pass 2^53 are taken as floats, as JavaScript does.

Function names follow the JavaScript ones, in snake_case, so the two can be
read side by side.
"""

import binascii
import math
import numbers

try:
    from collections.abc import Mapping
except ImportError:  # pragma: no cover
    from collections import Mapping

from ._ref import crc32c, cos2_int as _cos2_int_exact

ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
_URLSAFE = bytes.maketrans(b'+/', b'-_')
_b2a = binascii.b2a_base64
TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
TYPE_INDEX = dict((t, i) for i, t in enumerate(TYPES))
POW = tuple(float(10 ** p) for p in range(16))
KI = (0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36)
KMAX = 24
KWIDE = 52
BLOCK = 16
MAX_DEPTH = 32
MAXN = 134217719
LIMIT = 1 << 50
H = 0.49999999999999994
INF = float('inf')

M32 = 0xFFFFFFFF
B32 = 0x80000000

MODE_LEN = (2, 2, 2, 3, 4, 4)
MODE_VAL = (0, 1, 2, 6, 14, 15)

SLOPE_MIN = 0.08
ORTHO_MIN = 0.05
EMA_MIN = 0.015
SAMPLE_MIN = 64
SAMPLE_MAX = 160
SLOPE_FROM = 4
HOPE = 0.06
HOPE1 = 0.08
CLEAR = 0.02
SEVENTH = 1 / 7

INV = (0,) + tuple((16777216 + (d >> 1)) // d for d in range(1, 512))
INV_N = (0,) + tuple(-(-65536 // n) for n in range(1, 33))
# Bits of a Rice-T6 quotient beyond the stop bit: the unary class, and the
# extra part for classes of 6 and up.
QC6 = tuple(q if q < 6 else 2 * (q - 2).bit_length() + 2 for q in range(256))

# Rotated truncated binary anchors for precisions 0 to 7 (SPEC.md section 7),
# latitude at [p] and longitude at [8 + p]: (N, b, T, offset).
AN = [None] * 16
for _p in range(8):
    _f = 10 ** _p
    for _s, (_max, _off) in enumerate(((90 * _f, (65 if _p == 5 else 15 if _p == 6 else 90) * _f),
                                       (180 * _f, (140 if _p == 5 else 30 if _p == 6 else 180) * _f))):
        _n = 2 * _max + 1
        _b = _n.bit_length() - 1
        AN[8 * _s + _p] = (_n, _b, (1 << (_b + 1)) - _n, _off)
AN = tuple(AN)


def _i32(x):
    return ((x + B32) & M32) - B32


def _cost(q):
    return QC6[q] if q < 256 else 2 * (q - 2).bit_length() + 2


def div_slope(a, b):
    if b == 0:
        return 0
    ad = -b if b < 0 else b
    if ad < 512:
        q = _i32(a * INV[ad]) >> 12
        return -q if b < 0 else q
    return int(_i32(a << 12) / b)


def cos2_int(lat0, prec):
    # The JavaScript default codec computes u with `| 0`, which wraps for
    # |lat0| above about 7.5e8 at precision 0. SPEC.md, the reference codec
    # and every decoder here use the exact floor, so this does too.
    return _cos2_int_exact(lat0, prec)


def _is_array(x):
    return type(x) is list or type(x) is tuple or isinstance(x, (list, tuple))


def _num(x):
    """x as a float if it's a number (not a bool), else None. JavaScript's typeof x === 'number'."""
    t = type(x)
    if t is float:
        return x
    if t is int:
        try:
            return float(x)
        except OverflowError:
            return None
    if t is bool or isinstance(x, (str, bytes)):
        return None
    try:
        if isinstance(x, numbers.Real) and not isinstance(x, bool):
            return float(x)
    except (TypeError, ValueError, OverflowError):
        return None
    return None


def _is_mapping(x):
    return isinstance(x, (dict, Mapping))


class _Enc(object):
    """Scratch state for one encode call: the JavaScript module globals."""

    __slots__ = ('acc', 'nb', 'parts', 'qa', 'qb', 'z', 'st', 'ls', 'ps', 'pm', 'pc',
                 'over', 'eopen', 'estart', 'elat', 'elng', 'ek1', 'ek2', 'pi', 'fail', 'ready',
                 'or_n1', 'or_n2', 'or_k1', 'or_k2', 'or_steps', 'rk1', 'rk2', 'hm', 'hl', 'hr', 'small')

    def __init__(self):
        self.z = [0] * 192
        self.st = [0] * 8
        self.ls = [0] * 6
        self.reset()
        self.rk1 = self.rk2 = 0

    def reset(self):
        self.acc = 0
        self.nb = 0
        self.parts = []
        self.qa = []
        self.qb = []
        self.ps = []
        self.pm = []
        self.pc = []
        self.over = False
        self.eopen = self.estart = self.elat = self.elng = 0
        self.ek1 = self.ek2 = 0
        self.pi = 0
        self.fail = False
        self.ready = 0
        self.or_n1 = self.or_n2 = self.or_k1 = self.or_k2 = self.or_steps = 0
        # True when every step between two coordinates is under 2^30, so the
        # paired residuals (deltas, second differences and the ema) can't
        # wrap 32 bits and the loops can skip the wrapping.
        self.small = False

    # ------------------------------------------------------------ bit writer

    def clear(self):
        self.acc = 0
        self.nb = 0
        self.parts = []

    def put(self, n, v):
        nb = self.nb + n
        acc = (self.acc << n) | v
        if nb > 256:
            r = nb & 7
            self.parts.append((acc >> r).to_bytes((nb - r) >> 3, 'big'))
            acc &= (1 << r) - 1
            nb = r
        self.acc = acc
        self.nb = nb

    def text(self):
        nb = self.nb
        pad = -nb & 7
        data = b''.join(self.parts) + (self.acc << pad).to_bytes((nb + pad) >> 3, 'big')
        # binascii and bytes.translate directly: base64.urlsafe_b64encode is
        # these two calls behind two Python-level wrappers.
        chars = (len(data) * 8 - pad + 5) // 6
        return _b2a(data, newline=False)[:chars].translate(_URLSAFE).decode('ascii')

    def put_count(self, n):
        if n > MAXN:
            raise ValueError('Too many points')
        v = n + 8
        self.put(2 * v.bit_length() - 4, v)

    def put_param(self, k, pk, width):
        dz = 2 * (pk - k) - 1 if k < pk else 2 * (k - pk)
        if dz < 8:
            self.put(dz + 1, 1)
        else:
            self.put(8 + width, k)

    def put_header(self, typ, prec, o, zp, zpred, mp, mpred):
        self.clear()
        if not o and (prec == 5 or prec == 6):
            p6 = prec - 5
            if typ < 3:
                self.put(4, (typ << 1) | p6)
            elif typ == 5:
                self.put(4, 6 | p6)
            else:
                self.put(5, (16 if typ == 3 else 18 if typ == 4 else 20) | p6)
        elif not o and prec == 7:
            if typ == 1 or typ == 2:
                self.put(5, 21 + typ)
            else:
                self.put(6, 48 | (0 if typ == 0 else 1 if typ == 3 else 2 if typ == 4 else 3 if typ == 5 else 4))
        else:
            self.put(17, (14 << 13) | (typ << 10) | (prec << 6) | o)
            if o & 8:
                self.put(5, (zp << 1) | zpred)
            if o & 4:
                self.put(5, (mp << 1) | mpred)

    def put_trunc_anchor(self, lat, lng, prec):
        for s in (0, 1):
            n, b, t, off = AN[(s << 3) + prec]
            u = (lng if s else lat) + off
            if u < 0:
                u += n
            if u >= n:
                u -= n
            if u < t:
                self.put(b, u)
            else:
                self.put(b + 1, u + t)

    def put_pair(self, z1, z2, k1, k2):
        """A Rice-T6 pair: both classes in unary, both fields, then both extra parts."""
        q1 = z1 >> k1
        q2 = z2 >> k2
        if q1 < 6 and q2 < 6:
            n = q1 + q2 + 2 + k1 + k2
            v = (((1 << (q2 + 1)) | 1) << (k1 + k2)) | ((z1 & ((1 << k1) - 1)) << k2) | (z2 & ((1 << k2) - 1))
            self.put(n, v)
            return
        if q1 >= 6:
            n1 = (q1 - 2).bit_length() - 1
            c1 = n1 + 4
            e1 = q1 - 2 - (1 << n1)
        else:
            n1 = e1 = 0
            c1 = q1
        if q2 >= 6:
            n2 = (q2 - 2).bit_length() - 1
            c2 = n2 + 4
            e2 = q2 - 2 - (1 << n2)
        else:
            n2 = e2 = 0
            c2 = q2
        tail = k1 + k2 + n1 + n2
        v = ((((1 << (c2 + 1)) | 1) << tail) | ((z1 & ((1 << k1) - 1)) << (k2 + n1 + n2))
             | ((z2 & ((1 << k2) - 1)) << (n1 + n2)) | (e1 << n2) | e2)
        self.put(c1 + c2 + 2 + tail, v)

    def put_single(self, z, k):
        q = z >> k
        if q < 6:
            self.put(q + 1 + k, (1 << k) | (z & ((1 << k) - 1)))
            return
        n = (q - 2).bit_length() - 1
        c = n + 4
        self.put(c + 1 + k + n, (((1 << k) | (z & ((1 << k) - 1))) << n) | (q - 2 - (1 << n)))

    def put_block(self, o1, o2, cnt, k1, k2):
        if k1 == -2:
            return
        z = self.z
        if k1 == -1:
            mask = 0
            for j in range(cnt):
                mask = (mask << 1) | (1 if (z[o1 + j] | z[o2 + j]) else 0)
            self.put(cnt, mask)
            for j in range(cnt):
                a = z[o1 + j]
                b = z[o2 + j]
                if a | b:
                    self.put_pair(a, b - 1 if a == 0 else b, 0, 0)
            return
        if k2 < 0:
            for j in range(cnt):
                self.put_single(z[o1 + j], k1)
            return
        kk = k1 + k2
        m1 = (1 << k1) - 1
        m2 = (1 << k2) - 1
        acc = self.acc
        nb = self.nb
        for j in range(cnt):
            z1 = z[o1 + j]
            z2 = z[o2 + j]
            q1 = z1 >> k1
            q2 = z2 >> k2
            if q1 < 6 and q2 < 6:
                n = q1 + q2 + 2 + kk
                acc = (acc << n) | (((2 << q2) | 1) << kk) | ((z1 & m1) << k2) | (z2 & m2)
                nb += n
                if nb > 256:
                    self.acc = acc
                    self.nb = nb
                    self.put(0, 0)
                    acc = self.acc
                    nb = self.nb
            else:
                self.acc = acc
                self.nb = nb
                self.put_pair(z1, z2, k1, k2)
                acc = self.acc
                nb = self.nb
        self.acc = acc
        self.nb = nb

    def add_sum(self, s):
        c = crc32c(s.encode('ascii'))
        a = ALPHABET
        return s + a[c >> 26] + a[(c >> 20) & 63] + a[(c >> 14) & 63] + a[(c >> 8) & 63] + a[(c >> 2) & 63] + a[(c << 4) & 63]

    # ------------------------------------------------------------ residuals and Rice parameters

    def paired_values(self, qa, qb, i, cnt, is_first, with_ema):
        z = self.z
        st = self.st
        va, vb, ea, eb = st[0], st[1], st[2], st[3]
        pa = qa[i - 1]
        pb = qb[i - 1]
        l0 = l1 = l4 = 0
        if self.small:
            for j in range(cnt):
                a = qa[i]
                b = qb[i]
                i += 1
                da = a - pa
                db = b - pb
                pa = a
                pb = b
                x = (da << 1) ^ (da >> 31)
                y = (db << 1) ^ (db >> 31)
                z[j] = x
                z[cnt + j] = y
                l0 += x.bit_length() + y.bit_length()
                x = da - va
                y = db - vb
                va = da
                vb = db
                x = (x << 1) ^ (x >> 31)
                y = (y << 1) ^ (y >> 31)
                z[32 + j] = x
                z[32 + cnt + j] = y
                l1 += x.bit_length() + y.bit_length()
                if with_ema:
                    x = da - ea
                    y = db - eb
                    if is_first and j == 0:
                        ea = da
                        eb = db
                    else:
                        ea = (ea + da) >> 1
                        eb = (eb + db) >> 1
                    x = (x << 1) ^ (x >> 31)
                    y = (y << 1) ^ (y >> 31)
                    z[64 + j] = x
                    z[64 + cnt + j] = y
                    l4 += x.bit_length() + y.bit_length()
            cnt = 0
        for j in range(cnt):
            a = qa[i]
            b = qb[i]
            i += 1
            da = ((a - pa + B32) & M32) - B32
            db = ((b - pb + B32) & M32) - B32
            pa = a
            pb = b
            x = (da << 1) ^ (da >> 31)
            y = (db << 1) ^ (db >> 31)
            z[j] = x
            z[cnt + j] = y
            l0 += x.bit_length() + y.bit_length()
            x = ((da - va + B32) & M32) - B32
            y = ((db - vb + B32) & M32) - B32
            va = da
            vb = db
            x = (x << 1) ^ (x >> 31)
            y = (y << 1) ^ (y >> 31)
            z[32 + j] = x
            z[32 + cnt + j] = y
            l1 += x.bit_length() + y.bit_length()
            if with_ema:
                x = ((da - ea + B32) & M32) - B32
                y = ((db - eb + B32) & M32) - B32
                if is_first and j == 0:
                    ea = da
                    eb = db
                else:
                    ea = (((ea + da + B32) & M32) - B32) >> 1
                    eb = (((eb + db + B32) & M32) - B32) >> 1
                x = (x << 1) ^ (x >> 31)
                y = (y << 1) ^ (y >> 31)
                z[64 + j] = x
                z[64 + cnt + j] = y
                l4 += x.bit_length() + y.bit_length()
        st[0] = va
        st[1] = vb
        st[2] = ea
        st[3] = eb
        ls = self.ls
        ls[0] = l0
        ls[1] = l1
        ls[4] = l4

    def paired_one(self, qa, qb, o, mode, i, cnt, is_first):
        z = self.z
        st = self.st
        o2 = o + cnt
        va = st[0]
        vb = st[1]
        pa = qa[i - 1]
        pb = qb[i - 1]
        ln = 0
        if self.small:
            # Steps under 2^30: second differences and averages stay in 32
            # bits, so no wrapping.
            if mode == 4:
                for j in range(cnt):
                    a = qa[i]
                    b = qb[i]
                    i += 1
                    da = a - pa
                    db = b - pb
                    pa = a
                    pb = b
                    x = da - va
                    y = db - vb
                    if is_first and j == 0:
                        va = da
                        vb = db
                    else:
                        va = (va + da) >> 1
                        vb = (vb + db) >> 1
                    x = (x << 1) ^ (x >> 31)
                    y = (y << 1) ^ (y >> 31)
                    z[o + j] = x
                    z[o2 + j] = y
                    ln += x.bit_length() + y.bit_length()
            elif mode == 1:
                for j in range(cnt):
                    a = qa[i]
                    b = qb[i]
                    i += 1
                    da = a - pa
                    db = b - pb
                    pa = a
                    pb = b
                    x = da - va
                    y = db - vb
                    va = da
                    vb = db
                    x = (x << 1) ^ (x >> 31)
                    y = (y << 1) ^ (y >> 31)
                    z[o + j] = x
                    z[o2 + j] = y
                    ln += x.bit_length() + y.bit_length()
            else:
                for j in range(cnt):
                    a = qa[i]
                    b = qb[i]
                    i += 1
                    x = a - pa
                    y = b - pb
                    pa = a
                    pb = b
                    va = x
                    vb = y
                    x = (x << 1) ^ (x >> 31)
                    y = (y << 1) ^ (y >> 31)
                    z[o + j] = x
                    z[o2 + j] = y
                    ln += x.bit_length() + y.bit_length()
        elif mode == 4:
            for j in range(cnt):
                a = qa[i]
                b = qb[i]
                i += 1
                da = ((a - pa + B32) & M32) - B32
                db = ((b - pb + B32) & M32) - B32
                pa = a
                pb = b
                x = ((da - va + B32) & M32) - B32
                y = ((db - vb + B32) & M32) - B32
                if is_first and j == 0:
                    va = da
                    vb = db
                else:
                    va = (((va + da + B32) & M32) - B32) >> 1
                    vb = (((vb + db + B32) & M32) - B32) >> 1
                x = (x << 1) ^ (x >> 31)
                y = (y << 1) ^ (y >> 31)
                z[o + j] = x
                z[o2 + j] = y
                ln += x.bit_length() + y.bit_length()
        else:
            lin = mode == 1
            for j in range(cnt):
                a = qa[i]
                b = qb[i]
                i += 1
                da = ((a - pa + B32) & M32) - B32
                db = ((b - pb + B32) & M32) - B32
                pa = a
                pb = b
                if lin:
                    x = ((da - va + B32) & M32) - B32
                    y = ((db - vb + B32) & M32) - B32
                else:
                    x = da
                    y = db
                va = da
                vb = db
                x = (x << 1) ^ (x >> 31)
                y = (y << 1) ^ (y >> 31)
                z[o + j] = x
                z[o2 + j] = y
                ln += x.bit_length() + y.bit_length()
        st[0] = va
        st[1] = vb
        self.ls[mode] = ln

    def slope_values(self, qa, qb, i, cnt, is_first):
        z = self.z
        st = self.st
        inv = INV
        sw, s, g, pm = st[4], st[5], st[6], st[7]
        pa = qa[i - 1]
        pb = qb[i - 1]
        l2 = l5 = lm = 0
        for j in range(cnt):
            a = qa[i]
            b = qb[i]
            i += 1
            da = ((a - pa + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            db = ((b - pb + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            pa = a
            pb = b
            if is_first and j == 0:
                x = (da << 1) ^ (da >> 31)
                y = (db << 1) ^ (db >> 31)
                z[96] = z[112] = x
                z[128] = y
                sw = -1 if abs(db) >= abs(da) else 0
                dM = db if sw else da
                dm = da if sw else db
                s = div_slope(dm, dM)
                pm = dM
                g = (dM >> 31) if dM != 0 else 0
                continue
            if sw:
                dM = db
                dm = da
            else:
                dM = da
                dm = db
            # ev = i32(dm - (i32(mul32(dM, s) + 2048) >> 12)), wrapping inline.
            ev = ((((dM * s + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF) - 0x80000000
            ev = ((dm - (ev >> 12) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            ez = (ev << 1) ^ (ev >> 31)
            z[128 + j] = ez
            lm += ez.bit_length()
            u = (((dM ^ g) - g + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            if u < -536870912:
                self.over = True
            fz = (((~u) * 8 + 7) if u < 0 else u + int(u * SEVENTH)) & 0xFFFFFFFF
            z[96 + j] = fz
            l2 += fz.bit_length()
            d = ((dM - pm + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            lz = (d << 1) ^ (d >> 31)
            z[112 + j] = lz
            l5 += lz.bit_length()
            pm = dM
            adm = -dm if dm < 0 else dm
            adM = -dM if dM < 0 else dM
            if adm > adM:
                sw = ~sw
                if adm < 512:
                    q = (((dM * inv[adm] + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 12
                    s = -q if dm < 0 else q
                else:
                    s = int(((((dM << 12) + 0x80000000) & 0xFFFFFFFF) - 0x80000000) / dm)
                pm = dm
            elif ev and dM:
                if adM < 512:
                    q = (((ev * inv[adM] + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 12
                    ds = -q if dM < 0 else q
                else:
                    ds = int(((((ev << 12) + 0x80000000) & 0xFFFFFFFF) - 0x80000000) / dM)
                if adM < 4:
                    ds >>= 1
                s = ((s + ds + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            if pm:
                g = pm >> 31
        st[4] = sw
        st[5] = s
        st[6] = g
        st[7] = pm
        ls = self.ls
        ls[2] = l2
        ls[5] = l5
        ls[3] = lm

    def quick_bits(self, off, n, ln, is_paired, allow_zero):
        """Estimated bits of a block, and its parameter: (bits, k). JavaScript's quickBits and QB_K."""
        if ln == 0:
            if is_paired:
                return 4, -2
            return (2, -1) if allow_zero else (n + 1, 0)
        z = self.z
        qc = QC6
        k = (((ln + (n >> 1)) * INV_N[n]) >> 16) - 1
        k = 0 if k < 0 else KMAX - 1 if k > KMAX - 1 else k
        ca = cb = 0
        for i in range(off, off + n):
            q = z[i] >> k
            ca += qc[q] if q < 256 else 2 * (q - 2).bit_length() + 2
            q >>= 1
            cb += qc[q] if q < 256 else 2 * (q - 2).bit_length() + 2
        if cb + n < ca:
            return n * (k + 2) + cb, k + 1
        return n * (k + 1) + ca, k

    def choose_k(self, off, n, pk, ln, is_paired, allow_zero_minor, mf):
        """The block's Rice parameter and its cost in bits: (k, bits). JavaScript's chooseK and KBITS."""
        z = self.z
        qc = QC6
        end = off + n
        if ln == 0:
            ck0 = (1 if pk == 0 else 2 * pk if pk <= 4 else 13) + n
            if is_paired and pk <= 2 and 2 * (pk + 2) < ck0:
                return -2, 2 * (pk + 2)
            if allow_zero_minor and pk <= 3 and 2 * (pk + 1) < ck0:
                return -1, 2 * (pk + 1)
            return 0, ck0
        k0 = (((ln + (n >> 1)) * INV_N[n]) >> 16) - 1
        k0 = 0 if k0 < 0 else KMAX - 1 if k0 > KMAX - 1 else k0
        if mf == 2:
            best = 1000000000
            bk = 0
            for k in range(KMAX + 1):
                q = 2 * (pk - k) - 1 if k < pk else 2 * (k - pk)
                c = (q + 1 if q < 8 else 13) + n * (k + 1)
                for i in range(off, end):
                    if c >= best:
                        break
                    q = z[i] >> k
                    c += qc[q] if q < 256 else 2 * (q - 2).bit_length() + 2
                if c < best:
                    best = c
                    bk = k
        else:
            ca = cb = 0
            al = total = 0
            for i in range(off, end):
                v = z[i]
                al |= v
                total += v
                q = v >> k0
                ca += qc[q] if q < 256 else 2 * (q - 2).bit_length() + 2
                q >>= 1
                cb += qc[q] if q < 256 else 2 * (q - 2).bit_length() + 2
            q = 2 * (pk - k0) - 1 if k0 < pk else 2 * (k0 - pk)
            ca += n * (k0 + 1) + (q + 1 if q < 8 else 13)
            q = 2 * (pk - k0) - 3 if k0 + 1 < pk else 2 * (k0 + 1 - pk)
            cb += n * (k0 + 2) + (q + 1 if q < 8 else 13)
            if mf == 1:
                if cb < ca:
                    return k0 + 1, cb
                return k0, ca
            if cb < ca:
                best = cb
                bk = k0 + 1
            else:
                best = ca
                bk = k0
            if al >> (k0 + 4):
                mean = total / n
                kv = 0 if mean < 1 else int(mean).bit_length() - 1
                if kv > KMAX:
                    kv = KMAX
                if kv > k0 + 1:
                    q = 2 * (pk - kv) - 1 if kv < pk else 2 * (kv - pk)
                    cb = n * (kv + 1) + (q + 1 if q < 8 else 13)
                    for i in range(off, end):
                        if cb >= best:
                            break
                        q = z[i] >> kv
                        cb += qc[q] if q < 256 else 2 * (q - 2).bit_length() + 2
                    if cb < best:
                        best = cb
                        bk = kv
        if is_paired and pk <= 2 and (mf == 2 or ln <= (n >> 2)):
            cnt = n >> 1
            csp = 2 * (pk + 1) + cnt
            for i in range(cnt):
                if csp >= best:
                    break
                a = z[off + i]
                b = z[off + cnt + i]
                if (a | b) == 0:
                    continue
                b2 = b - 1 if a == 0 else b
                csp += (2 + (qc[a] if a < 256 else 2 * (a - 2).bit_length() + 2)
                        + (qc[b2] if b2 < 256 else 2 * (b2 - 2).bit_length() + 2))
            if csp + (0 if mf == 2 else 3) < best:
                best = csp
                bk = -1
        return bk, best

    # ------------------------------------------------------------ mode 3 (ortho)

    def emit_ortho_block(self, cnt, i, n, closing_k2, rk1, rk2):
        z = self.z
        p1 = p2 = 0
        for j in range(cnt):
            idx = i + j
            k1 = rk1
            k2 = rk2
            if idx == 0:
                z1 = z[144 + p1]
                z2 = z[145 + p1]
                p1 += 2
                k2 = rk1
            elif closing_k2 and idx == n - 1:
                if rk2 < 0:
                    p2 += 2
                    continue
                z1 = z[162 + p2]
                z2 = z[163 + p2]
                p2 += 2
                k1 = rk2
            elif rk2 < 0:
                self.put_single(z[144 + p1], rk1)
                p1 += 1
                p2 += 1
                continue
            else:
                z1 = z[144 + p1]
                z2 = z[162 + p2]
                p1 += 1
                p2 += 1
            self.put_pair(z1, z2, k1, k2)

    def ortho_hope(self, qa, qb, at, m, prec):
        c2 = cos2_int(qa[at], prec) * (1 / 4096)
        da1 = float(qa[at + 1] - qa[at])
        db1 = float(qb[at + 1] - qb[at])
        da2 = float(qa[at + 2] - qa[at + 1])
        db2 = float(qb[at + 2] - qb[at + 1])
        if (da1 == 0 and db1 == 0) or abs(da1 * da2 + db1 * db2 * c2) <= abs(da1 * db2 - db1 * da2) * 0.7:
            return True
        if m >= 5:
            da3 = float(qa[at + 3] - qa[at + 2])
            db3 = float(qb[at + 3] - qb[at + 2])
            if abs(da2 * da3 + db2 * db3 * c2) <= abs(da2 * db3 - db2 * da3) * 0.7:
                return True
        return False

    def ortho_path(self, qa, qb, at, m, closed, prec, ck1, ck2, mf, emit, quick_only, max_steps):
        z = self.z
        n = m - 1
        lat0 = qa[at]
        lng0 = qb[at]
        c2 = cos2_int(lat0, prec)
        c2s = c2 >> 4
        if m == 4 and closed == 1:
            self.or_steps = 3
            a1 = qa[at + 1]
            b1 = qb[at + 1]
            a2 = qa[at + 2]
            b2 = qb[at + 2]
            da1 = ((a1 - lat0 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            db1 = ((b1 - lng0 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            da2 = ((a2 - a1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            db2 = ((b2 - b1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            da3 = ((qa[at + 3] - a2 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            db3 = ((qb[at + 3] - b2 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            ua = da1
            ub = db1
            while ua >= 262144 or ua <= -262144 or ub >= 262144 or ub <= -262144:
                ua >>= 1
                ub >>= 1
            fva = -((c2 * ub + 2048) >> 12)
            fvb = ua
            sw_v = 1 if abs(fvb) >= abs(fva) else 0
            s_v = div_slope(fva, fvb) if sw_v else div_slope(fvb, fva)
            dM = db2 if sw_v else da2
            dm = da2 if sw_v else db2
            ev = ((((dM * s_v + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF) - 0x80000000
            ev = ((dm - (ev >> 12) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            ea = ((da3 + da1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            eb = ((db3 + db1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            z0a = (da1 << 1) ^ (da1 >> 31)
            z0b = (db1 << 1) ^ (db1 >> 31)
            z1a = (dM << 1) ^ (dM >> 31)
            z1b = (ev << 1) ^ (ev >> 31)
            z2a = (ea << 1) ^ (ea >> 31)
            z2b = (eb << 1) ^ (eb >> 31)
            z[144] = z0a
            z[145] = z0b
            z[146] = z1a
            z[162] = z1b
            z[163] = z2a
            z[164] = z2b
            l1 = z0a.bit_length() + z0b.bit_length() + z1a.bit_length()
            l2 = z1b.bit_length() + z2a.bit_length() + z2b.bit_length()
            if quick_only:
                return self.quick_bits(144, 3, l1, False, False)[0] + self.quick_bits(162, 3, l2, False, True)[0] + 2
            rk1, bits = self.choose_k(144, 3, ck1, l1, False, False, mf)
            rk2, b2 = self.choose_k(162, 3, ck2, l2, False, True, mf)
            bits += b2
            self.or_n1 = 3
            self.or_n2 = 3
            self.or_k1 = rk1
            self.or_k2 = rk2
            self.rk1 = rk1
            self.rk2 = rk2 if rk2 > 0 else 0
            if emit:
                self.put_param(rk1, ck1, 5)
                self.put_param(rk2, ck2, 5)
                self.emit_ortho_block(3, 0, 3, True, rk1, rk2)
            return bits

        closing_k2 = closed == 1 and m >= 4
        lim = max_steps if max_steps < n else n
        sw_u = s_u = sw_v = s_v = max_l1 = 0
        next_v = 1
        bits = 0
        k1 = ck1
        k2 = ck2
        self.or_steps = 0
        i = 0
        while i < lim:
            cnt = BLOCK if n - i > BLOCK else n - i
            self.or_steps += cnt
            n1 = n2 = l1 = l2 = 0
            for j in range(cnt):
                idx = i + j
                pi = at + 1 + idx
                da = _i32(qa[pi] - qa[pi - 1])
                db = _i32(qb[pi] - qb[pi - 1])
                if idx == 0:
                    za = (da << 1) ^ (da >> 31)
                    zb = (db << 1) ^ (db >> 31)
                    z[144 + n1] = za
                    z[145 + n1] = zb
                    n1 += 2
                    l1 += za.bit_length() + zb.bit_length()
                    sw_u, s_u, sw_v, s_v = _set_frame(da, db, c2)
                    max_l1 = abs(da) + abs(db)
                    next_v = 1
                elif closing_k2 and idx == n - 1:
                    cw = sw_v if next_v else sw_u
                    cs = s_v if next_v else s_u
                    p_a = (cs >> 4) if cw else 256
                    p_b = 256 if cw else (cs >> 4)
                    w_b = (c2s * p_b + 128) >> 8
                    den = p_a * p_a + w_b * p_b
                    num = _i32(lat0 - qa[pi - 1]) * p_a + _i32(lng0 - qb[pi - 1]) * w_b
                    ea = _i32(da - _i32(int(num * p_a / den)))
                    eb = _i32(db - _i32(int(num * p_b / den)))
                    za = (ea << 1) ^ (ea >> 31)
                    zb = (eb << 1) ^ (eb >> 31)
                    z[162 + n2] = za
                    z[163 + n2] = zb
                    n2 += 2
                    l2 += za.bit_length() + zb.bit_length()
                else:
                    cw = sw_v if next_v else sw_u
                    cs = s_v if next_v else s_u
                    dM = db if cw else da
                    dm = da if cw else db
                    ev = _i32(dm - (_i32(_i32(dM * cs) + 2048) >> 12))
                    za = (dM << 1) ^ (dM >> 31)
                    zb = (ev << 1) ^ (ev >> 31)
                    z[144 + n1] = za
                    n1 += 1
                    z[162 + n2] = zb
                    n2 += 1
                    l1 += za.bit_length()
                    l2 += zb.bit_length()
                    was_u = next_v == 0
                    if ev != 0:
                        ow = sw_u if next_v else sw_v
                        os_ = s_u if next_v else s_v
                        oerr = _i32((da if ow else db) - (_i32(_i32((db if ow else da) * os_) + 2048) >> 12))
                        stay = abs(ev) <= abs(oerr)
                        was_u = (not stay) if next_v else stay
                    next_v = 1 if was_u else 0
                    ada = abs(da)
                    adb = abs(db)
                    if ada < 262144 and adb < 262144 and ada + adb > max_l1:
                        max_l1 = ada + adb
                        if was_u:
                            sw_u, s_u, sw_v, s_v = _set_frame(da, db, c2)
                        else:
                            sw_u, s_u, sw_v, s_v = _set_frame(db, _i32(-int(_i32(da << 12) / c2)), c2)
            if quick_only:
                if n1 > 0:
                    bits += self.quick_bits(144, n1, l1, False, False)[0] + 1
                if n2 > 0:
                    bits += self.quick_bits(162, n2, l2, False, True)[0] + 1
            else:
                rk1 = k1
                rk2 = k2
                if n1 > 0:
                    rk1, b = self.choose_k(144, n1, k1, l1, False, False, mf)
                    bits += b
                if n2 > 0:
                    rk2, b = self.choose_k(162, n2, k2, l2, False, True, mf)
                    bits += b
                self.or_n1 = n1
                self.or_n2 = n2
                self.or_k1 = rk1
                self.or_k2 = rk2
                if emit:
                    if n1 > 0:
                        self.put_param(rk1, k1, 5)
                    if n2 > 0:
                        self.put_param(rk2, k2, 5)
                    self.emit_ortho_block(cnt, i, n, closing_k2, rk1, rk2)
                if n1 > 0:
                    k1 = rk1
                if n2 > 0:
                    k2 = rk2 if rk2 > 0 else 0
            i += BLOCK
        self.rk1 = k1
        self.rk2 = k2
        return bits

    # ------------------------------------------------------------ mode picker

    def slope_hope(self, qa, qb, i, end, warm):
        pa = qa[i - 1]
        pb = qb[i - 1]
        sa = sb = 0
        hm = hl = hr = 0
        if warm:
            sa = pa - qa[i - 2]
            sb = pb - qb[i - 2]
        for i in range(i, end):
            da = qa[i] - pa
            db = qb[i] - pb
            pa += da
            pb += db
            x = -sa if sa < 0 else sa
            y = -sb if sb < 0 else sb
            r = x if x > y else y
            x = -da if da < 0 else da
            y = -db if db < 0 else db
            if y > x:
                x, y = y, x
            if x > 0:
                hm += x.bit_length() + 1
            if x != r:
                hl += (x - r if x > r else r - x).bit_length() + 1
            if r > 0:
                c = abs(float(da) * sb - float(db) * sa)
                if c > 0:
                    if c < 4294967296.0:
                        y = int(c).bit_length() + 1
                    else:
                        y = (int(c / 4294967296.0) & M32).bit_length() + 33
                    y -= r.bit_length()
                    hr += 1 if y < 1 else y
            elif y > 0:
                hr += y.bit_length() + 1
            sa = da
            sb = db
        self.hm += hm
        self.hl += hl
        self.hr += hr

    def pick_mode_geo(self, first, last, prec, favor):
        qa = self.qa
        qb = self.qb
        ps = self.ps
        pm = self.pm
        pc = self.pc
        st = self.st
        ls = self.ls
        z = self.z
        exact = favor == 'size'
        speed = favor == 'speed'
        mf = 2 if exact else 1 if speed else 0
        total = 0
        has_closed4 = False
        pts = 0
        self.over = False
        self.ready = 0
        for t in range(first, last):
            if pm[t] > 1:
                total += pm[t] - 1
            # JavaScript tests every ring; orthoHope has no side effects, so
            # once one ring passes, the others can't change the answer.
            if (not has_closed4 and pc[t] and pm[t] >= 4
                    and (exact or (pm[t] <= 64 and self.ortho_hope(qa, qb, ps[t], pm[t], prec)))):
                has_closed4 = True
        if total == 0:
            return 0

        sample = total if exact else max(SAMPLE_MIN, min(SAMPLE_MAX, total >> 2))
        win = []
        if sample >= total:
            for t in range(first, last):
                if pm[t] > 1:
                    win.append((ps[t] + 1, ps[t] + pm[t], 0))
            pts = total
        else:
            windows = sample >> 4
            t = first
            before = 0
            for w in range(windows):
                g = math.floor(((total - BLOCK) * w) / (windows - 1))
                while pm[t] < 2 or g >= before + pm[t] - 1:
                    if pm[t] > 1:
                        before += pm[t] - 1
                    t += 1
                frm = ps[t] + 1
                at = frm + g - before
                end = ps[t] + pm[t]
                stop = at + BLOCK if at + BLOCK < end else end
                win.append((at, stop, 1 if at > frm else 0))
                pts += stop - at

        one = last - first == 1 and pm[first] - 1 <= BLOCK
        with_ema = not speed and (exact or total >= 48)
        c0 = c1 = 2
        c4 = 4
        l0 = l1 = 0
        k0 = k1 = k4 = self.ek1
        for start, end, inside in win:
            st[0] = st[1] = st[2] = st[3] = 0
            if inside:
                self.paired_values(qa, qb, start - 1, 1, False, with_ema)
            i = start
            while i < end:
                cnt = end - i if end - i < BLOCK else BLOCK
                self.paired_values(qa, qb, i, cnt, not inside and i == start, with_ema)
                if one and not exact:
                    l0 = ls[0]
                    l1 = ls[1]
                elif exact:
                    k0, b = self.choose_k(0, cnt << 1, k0, ls[0], True, False, 2)
                    c0 += b
                    if k0 < 0:
                        k0 = 0
                    k1, b = self.choose_k(32, cnt << 1, k1, ls[1], True, False, 2)
                    c1 += b
                    if k1 < 0:
                        k1 = 0
                    k4, b = self.choose_k(64, cnt << 1, k4, ls[4], True, False, 2)
                    c4 += b
                    if k4 < 0:
                        k4 = 0
                else:
                    c0 += self.quick_bits(0, cnt << 1, ls[0], True, False)[0] + 1
                    c1 += self.quick_bits(32, cnt << 1, ls[1], True, False)[0] + 1
                    if with_ema:
                        c4 += self.quick_bits(64, cnt << 1, ls[4], True, False)[0] + 1
                i += BLOCK
        if one and not exact:
            self.ready = 1
            coord = 1 if l1 < l0 else 0
            if (l0 - l1 if coord else l1 - l0) > CLEAR * ((l1 if coord else l0) + 3 * pts):
                if speed or (not has_closed4 and pts + 1 < SLOPE_FROM):
                    return coord
                best = 2 + self.quick_bits(coord << 5, pts << 1, l1 if coord else l0, True, False)[0] + 1
            else:
                c0 = 2 + self.quick_bits(0, pts << 1, l0, True, False)[0] + 1
                c1 = 2 + self.quick_bits(32, pts << 1, l1, True, False)[0] + 1
                coord = 1 if c1 < c0 else 0
                best = c1 if coord else c0
        else:
            best = c0
            coord = 0
            if c1 < best:
                best = c1
                coord = 1
            if with_ema and c4 < best * (1 if exact else 1 - EMA_MIN):
                best = c4
                coord = 4
        if speed:
            return coord

        best_split = 1e9
        split_mode = -1
        if has_closed4:
            budget = 1e9 if exact else 32
            co = 0
            ok1 = self.ek1
            ok2 = self.ek2
            checked = 0
            for t in range(first, last):
                if checked >= budget:
                    break
                if pm[t] <= 1:
                    continue
                co += self.ortho_path(qa, qb, ps[t], pm[t], pc[t], prec, ok1, ok2, mf, False, not exact, budget - checked)
                ok1 = self.rk1
                ok2 = self.rk2
                checked += self.or_steps
                if not exact and checked >= 16 and co * pts > best * checked:
                    break
            if checked > 0:
                sc = 3 + co * (pts / checked)
                if sc < best_split:
                    best_split = sc
                    split_mode = 3

        if exact or pts + 1 >= SLOPE_FROM:
            hope = True
            if not exact:
                self.hm = self.hl = self.hr = 0
                for start, end, inside in win:
                    self.slope_hope(qa, qb, start, end, inside)
                hope = (self.hl if self.hl < self.hm else self.hm) + self.hr + 3 * pts < best * (1 - (HOPE1 if one else HOPE))
            if hope:
                c2 = 2
                c5 = 4
                sk2 = sk5 = self.ek1
                sm2 = sm5 = self.ek2
                for start, end, inside in win:
                    st[4] = -1
                    st[5] = st[6] = st[7] = 0
                    if inside:
                        self.slope_values(qa, qb, start - 1, 1, False)
                    i = start
                    while i < end:
                        cnt = end - i if end - i < BLOCK else BLOCK
                        first_blk = not inside and i == start
                        self.slope_values(qa, qb, i, cnt, first_blk)
                        if first_blk:
                            z0a = z[96]
                            z0b = z[128]
                            l0ab = z0a.bit_length() + z0b.bit_length()
                            z[144] = z0a
                            z[145] = z0b
                            for j in range(1, cnt):
                                z[145 + j] = z[96 + j]
                            if exact:
                                sk2, b = self.choose_k(144, cnt + 1, sk2, ls[2] + l0ab, False, False, 2)
                                c2 += b
                            else:
                                c2 += self.quick_bits(144, cnt + 1, ls[2] + l0ab, False, False)[0] + 1
                            for j in range(1, cnt):
                                z[145 + j] = z[112 + j]
                            if exact:
                                sk5, b = self.choose_k(144, cnt + 1, sk5, ls[5] + l0ab, False, False, 2)
                                c5 += b
                            else:
                                c5 += self.quick_bits(144, cnt + 1, ls[5] + l0ab, False, False)[0] + 1
                            if cnt > 1:
                                if exact:
                                    sm2, b = self.choose_k(129, cnt - 1, sm2, ls[3], False, True, 2)
                                    c2 += b
                                    if sm2 < 0:
                                        sm2 = 0
                                    sm5, b = self.choose_k(129, cnt - 1, sm5, ls[3], False, True, 2)
                                    c5 += b
                                    if sm5 < 0:
                                        sm5 = 0
                                else:
                                    cm = self.quick_bits(129, cnt - 1, ls[3], False, True)[0] + 1
                                    c2 += cm
                                    c5 += cm
                        elif exact:
                            sk2, b = self.choose_k(96, cnt, sk2, ls[2], False, False, 2)
                            c2 += b
                            sk5, b = self.choose_k(112, cnt, sk5, ls[5], False, False, 2)
                            c5 += b
                            sm2, b = self.choose_k(128, cnt, sm2, ls[3], False, True, 2)
                            c2 += b
                            if sm2 < 0:
                                sm2 = 0
                            sm5, b = self.choose_k(128, cnt, sm5, ls[3], False, True, 2)
                            c5 += b
                            if sm5 < 0:
                                sm5 = 0
                        else:
                            cm = self.quick_bits(128, cnt, ls[3], False, True)[0] + 2
                            c2 += self.quick_bits(96, cnt, ls[2], False, False)[0] + cm
                            c5 += self.quick_bits(112, cnt, ls[5], False, False)[0] + cm
                        i += BLOCK
                if self.over:
                    c2 = INF
                if c2 < best_split:
                    best_split = c2
                    split_mode = 2
                if c5 < best_split:
                    best_split = c5
                    split_mode = 5
        thresh = 0 if exact else (ORTHO_MIN if split_mode == 3 else SLOPE_MIN)
        return split_mode if split_mode >= 0 and best_split < best * (1 - thresh) else coord

    # ------------------------------------------------------------ collecting and writing a geometry

    def add_path(self, points, kind, la, lo, f):
        if not _is_array(points):
            return False
        qa = self.qa
        qb = self.qb
        at = len(qa)
        if _quantize_all(points, la, lo, f, qa, qb) is None:
            return False
        n = len(qa) - at
        closed = 1 if kind != 2 and n > 1 and qa[at] == qa[at + n - 1] and qb[at] == qb[at + n - 1] else 0
        if kind == 1 and not closed:
            self.eopen = 1
        self.ps.append(at)
        self.pm.append(n - closed)
        self.pc.append(closed)
        return True

    def collect_geo(self, g, depth, f):
        g = _geometry(g)
        if g is None:
            return False
        try:
            t = g.get('type')
            c = g.get('coordinates')
        except AttributeError:
            return False
        if t == 'Point':
            return _is_array(c) and (len(c) == 0 or self.add_path([c], 2, 1, 0, f))
        if t == 'LineString':
            return self.add_path(c, 0, 1, 0, f)
        if t == 'MultiPoint':
            return self.add_path(c, 2, 1, 0, f)
        if t == 'MultiLineString' or t == 'Polygon':
            if not _is_array(c):
                return False
            kind = 0 if t == 'MultiLineString' else 1
            for part in c:
                if not self.add_path(part, kind, 1, 0, f):
                    return False
            return True
        if t == 'MultiPolygon':
            if not _is_array(c):
                return False
            for r in c:
                if not _is_array(r):
                    return False
                for ring in r:
                    if not self.add_path(ring, 1, 1, 0, f):
                        return False
            return True
        if t == 'GeometryCollection':
            members = g.get('geometries')
            if depth >= MAX_DEPTH or not _is_array(members):
                return False
            for member in members:
                if not self.collect_geo(member, depth + 1, f):
                    return False
            return True
        return False

    def put_path_blocks(self, at, m, closed, mode, prec, mf):
        qa = self.qa
        qb = self.qb
        z = self.z
        st = self.st
        end = at + m
        if mode == 3:
            self.ortho_path(qa, qb, at, m, closed, prec, self.ek1, self.ek2, mf, True, False, 1e9)
            self.ek1 = self.rk1
            self.ek2 = self.rk2
            self.ready = 0
            return
        if mode == 0 or mode == 1 or mode == 4:
            o1 = 32 if mode == 1 else 64 if mode == 4 else 0
            k1 = self.ek1
            if not self.ready:
                st[0] = st[1] = 0
            i = at + 1
            while i < end:
                cnt = end - i if end - i < BLOCK else BLOCK
                if not self.ready:
                    self.paired_one(qa, qb, o1, mode, i, cnt, i == at + 1)
                self.ready = 0
                k, _ = self.choose_k(o1, cnt << 1, k1, self.ls[mode], True, False, mf)
                self.put_param(k, k1, 5)
                k1 = k if k > 0 else 0
                self.put_block(o1, o1 + cnt, cnt, k, k)
                i += BLOCK
            self.ek1 = k1
            return
        is_lin = mode == 5
        z1off = 112 if is_lin else 96
        st_idx = 5 if is_lin else 2
        st[4] = -1
        st[5] = st[6] = st[7] = 0
        self.over = False
        self.ready = 0
        k1 = self.ek1
        k2 = self.ek2
        ls = self.ls
        i = at + 1
        while i < end:
            cnt = end - i if end - i < BLOCK else BLOCK
            first_blk = i == at + 1
            self.slope_values(qa, qb, i, cnt, first_blk)
            if not is_lin and self.over:
                self.fail = True
            if first_blk:
                z0a = z[96]
                z0b = z[128]
                l0ab = z0a.bit_length() + z0b.bit_length()
                z[144] = z0a
                z[145] = z0b
                for j in range(1, cnt):
                    z[145 + j] = z[z1off + j]
                rk1, _ = self.choose_k(144, cnt + 1, k1, ls[st_idx] + l0ab, False, False, mf)
                self.put_param(rk1, k1, 5)
                k1 = rk1
                rk2 = k2
                if cnt > 1:
                    rk2, _ = self.choose_k(129, cnt - 1, k2, ls[3], False, True, mf)
                    self.put_param(rk2, k2, 5)
                    k2 = rk2 if rk2 > 0 else 0
                self.put_pair(z0a, z0b, rk1, rk1)
                if cnt > 1:
                    self.put_block(z1off + 1, 129, cnt - 1, rk1, rk2)
            else:
                rk1, _ = self.choose_k(z1off, cnt, k1, ls[st_idx], False, False, mf)
                rk2, _ = self.choose_k(128, cnt, k2, ls[3], False, True, mf)
                self.put_param(rk1, k1, 5)
                self.put_param(rk2, k2, 5)
                k1 = rk1
                k2 = rk2 if rk2 > 0 else 0
                self.put_block(z1off, 128, cnt, rk1, rk2)
            i += BLOCK
        self.ek1 = k1
        self.ek2 = k2

    def put_position_fast(self, lat, lng, prec):
        if self.estart:
            a = _i32(lat - self.elat)
            b = _i32(lng - self.elng)
            a = (a << 1) ^ (a >> 31)
            b = (b << 1) ^ (b >> 31)
            n = (a | b).bit_length()
            if n == 0:
                self.put(1, 0)
                return
            self.put(6 + 2 * n, (((32 + n - 1) << n | a) << n) | b)
        else:
            self.estart = 1
            self.put_trunc_anchor(lat, lng, prec)

    def put_path_geo(self, t, kind, mode, prec, mf):
        m = self.pm[t]
        at = self.ps[t]
        if kind == 0 or (kind == 1 and self.eopen):
            self.put(1, self.pc[t])
        self.put_count(m)
        if m == 0:
            return
        qa = self.qa
        qb = self.qb
        self.put_position_fast(qa[at], qb[at], prec)
        if m > 1:
            self.put_path_blocks(at, m, self.pc[t], mode, prec, mf)
        self.elat = qa[at + m - 1]
        self.elng = qb[at + m - 1]

    def put_rings_geo(self, n, mode, prec, mf):
        if n == 1:
            self.put(1, 1)
        else:
            self.put(1, 0)
            self.put_count(n)
        for _ in range(n):
            t = self.pi
            self.pi += 1
            self.put_path_geo(t, 1, mode, prec, mf)

    def put_mode(self, md):
        self.put(MODE_LEN[md], MODE_VAL[md])

    def emit_geo(self, g, prec, favor):
        g = _geometry(g)
        t = g.get('type')
        c = g.get('coordinates')
        mf = 2 if favor == 'size' else 1 if favor == 'speed' else 0
        if t == 'Point':
            if len(c) == 0:
                self.put(1, 0)
            else:
                at = self.ps[self.pi]
                self.pi += 1
                self.put(1, 1)
                self.put_position_fast(self.qa[at], self.qb[at], prec)
                self.elat = self.qa[at]
                self.elng = self.qb[at]
        elif t == 'GeometryCollection':
            members = g.get('geometries')
            self.put_count(len(members))
            for member in members:
                self.put(3, TYPE_INDEX[_geometry(member).get('type')])
                self.emit_geo(member, prec, favor)
        elif t == 'LineString' or t == 'MultiPoint':
            pi = self.pi
            md = self.pick_mode_geo(pi, pi + 1, prec, favor) if self.pm[pi] > 1 else 0
            self.put_mode(md)
            self.pi += 1
            self.put_path_geo(pi, 0 if t == 'LineString' else 2, md, prec, mf)
        elif t == 'MultiLineString':
            pi = self.pi
            md = self.pick_mode_geo(pi, pi + len(c), prec, favor)
            self.put_mode(md)
            self.put_count(len(c))
            for _ in range(len(c)):
                t2 = self.pi
                self.pi += 1
                self.put_path_geo(t2, 0, md, prec, mf)
        elif t == 'Polygon':
            pi = self.pi
            md = self.pick_mode_geo(pi, pi + len(c), prec, favor)
            self.put_mode(md)
            self.put_rings_geo(len(c), md, prec, mf)
        else:
            rings = 0
            for r in c:
                rings += len(r)
            pi = self.pi
            md = self.pick_mode_geo(pi, pi + rings, prec, favor)
            self.put_mode(md)
            self.put_count(len(c))
            for r in c:
                self.put_rings_geo(len(r), md, prec, mf)


def _set_frame(ua, ub, c2):
    """setOrthoFrame: (swU, sU, swV, sV) for a wall (ua, ub)."""
    while abs(ua) >= 262144 or abs(ub) >= 262144:
        ua >>= 1
        ub >>= 1
    va = -((c2 * ub + 2048) >> 12)
    vb = ua
    if abs(ub) >= abs(ua):
        sw_u = 1
        s_u = div_slope(ua, ub)
    else:
        sw_u = 0
        s_u = div_slope(ub, ua)
    if abs(vb) >= abs(va):
        return sw_u, s_u, 1, div_slope(va, vb)
    return sw_u, s_u, 0, div_slope(vb, va)


def _geometry(g):
    """A geometry mapping: g itself, or what its __geo_interface__ gives."""
    if g is None or isinstance(g, dict):
        return g
    gi = getattr(g, '__geo_interface__', None)
    if gi is not None:
        return gi
    return g


def _round_fast(x):
    """Half away from zero for |x| < 2^31: JavaScript's (x < 0 ? x - H : x + H) | 0."""
    return int(x - H) if x < 0 else int(x + H)


def _quantize_all(points, la, lo, f, qa=None, qb=None):
    """Every [x, y] position rounded at f, appended to qa and qb, or None.

    None where JavaScript's fast paths return null: a position that isn't 2
    numbers, or one whose rounded value could pass 32 bits.
    """
    if qa is None:
        qa = []
        qb = []
    ax = qa.append
    bx = qb.append
    try:
        for pt in points:
            if len(pt) != 2:
                return None
            x = pt[la]
            y = pt[lo]
            if type(x) is not float:
                x = _num(x)
                if x is None:
                    return None
            if type(y) is not float:
                y = _num(y)
                if y is None:
                    return None
            x *= f
            y *= f
            if not (x * x + y * y < 4.6e18):
                return None
            ax(int(x - 0.49999999999999994) if x < 0 else int(x + 0.49999999999999994))
            bx(int(y - 0.49999999999999994) if y < 0 else int(y + 0.49999999999999994))
    except (TypeError, IndexError, KeyError):
        return None
    return qa, qb


def _quantize_point(pt, la, lo, f):
    """(x * f, y * f) of a 2-value position, or None where JavaScript's fast paths return null."""
    if len(pt) != 2:
        return None
    x = _num(pt[la])
    y = _num(pt[lo])
    if x is None or y is None:
        return None
    x *= f
    y *= f
    if not (x * x + y * y < 4.6e18):
        return None
    return x, y


# ---------------------------------------------------------------- short lines and single rings

def short_encode(e, points, ring, la, lo, prec, favor):
    n = len(points)
    f = POW[prec]
    z = e.z
    speed = favor == 'speed'
    mf = 1 if speed else 0
    mode = 0
    l0 = l1 = hm = hl = hr = 0
    # JavaScript checks the first point, the last, then the rest, and gives
    # up (null) on the first bad one; any bad point gives None here too.
    q = _quantize_all(points, la, lo, f)
    if q is None:
        return None
    qa, qb = q
    lat = qa[0]
    lng = qb[0]
    if not (-90 * f <= lat <= 90 * f and -180 * f <= lng <= 180 * f):
        return None
    m = n - 1 if n > 1 and qa[n - 1] == lat and qb[n - 1] == lng else n
    if ring and m == n:
        return None
    if m > 17:
        return None
    cnt = m - 1
    slope = not speed and not ring and m >= SLOPE_FROM and not (m <= 5 and m < n)
    pa = lat
    pb = lng
    va = vb = 0
    if max(qa) - min(qa) < 67108864 and max(qb) - min(qb) < 67108864:
        # Steps under 2^26: no 32-bit wrapping, and the products JavaScript
        # takes in doubles (under 2^53) are exact, so plain ints agree.
        for i in range(1, m):
            j = i - 1
            a = qa[i]
            b = qb[i]
            da = a - pa
            db = b - pb
            pa = a
            pb = b
            a = (da << 1) ^ (da >> 31)
            b = (db << 1) ^ (db >> 31)
            z[j] = a
            z[cnt + j] = b
            l0 += a.bit_length() + b.bit_length()
            a = da - va
            b = db - vb
            a = (a << 1) ^ (a >> 31)
            b = (b << 1) ^ (b >> 31)
            z[32 + j] = a
            z[32 + cnt + j] = b
            l1 += a.bit_length() + b.bit_length()
            if slope:
                a = -da if da < 0 else da
                b = -db if db < 0 else db
                if b > a:
                    a, b = b, a
                if a:
                    hm += a.bit_length() + 1
                r = -va if va < 0 else va
                t = -vb if vb < 0 else vb
                if t > r:
                    r = t
                if a != r:
                    hl += (a - r if a > r else r - a).bit_length() + 1
                if r:
                    x = da * vb - db * va
                    if x:
                        t = (x if x > 0 else -x).bit_length() + 1 - r.bit_length()
                        hr += t if t > 1 else 1
                elif b:
                    hr += b.bit_length() + 1
            va = da
            vb = db
    else:
        for i in range(1, m):
            j = i - 1
            a = qa[i]
            b = qb[i]
            da = _i32(a - pa)
            db = _i32(b - pb)
            pa = a
            pb = b
            a = (da << 1) ^ (da >> 31)
            b = (db << 1) ^ (db >> 31)
            z[j] = a
            z[cnt + j] = b
            l0 += a.bit_length() + b.bit_length()
            a = _i32(da - va)
            b = _i32(db - vb)
            a = (a << 1) ^ (a >> 31)
            b = (b << 1) ^ (b >> 31)
            z[32 + j] = a
            z[32 + cnt + j] = b
            l1 += a.bit_length() + b.bit_length()
            if slope:
                a = -da if da < 0 else da
                b = -db if db < 0 else db
                if b > a:
                    a, b = b, a
                if a > 0:
                    hm += a.bit_length() + 1
                r = -va if va < 0 else va
                t = -vb if vb < 0 else vb
                if t > r:
                    r = t
                if a != r:
                    hl += (a - r if a > r else r - a).bit_length() + 1
                if r > 0:
                    x = abs(float(da) * vb - float(db) * va)
                    if x > 0:
                        if x < 4294967296.0:
                            t = int(x).bit_length() + 1
                        else:
                            t = (int(x / 4294967296.0) & M32).bit_length() + 33
                        t -= r.bit_length()
                        hr += 1 if t < 1 else t
                elif b > 0:
                    hr += b.bit_length() + 1
            va = da
            vb = db

    closed = n - m
    k1 = KI[prec]
    k2 = 0
    best = 0
    ortho_ready = False
    known_k = -9
    sk2 = sk5 = skm = 0
    if cnt > 1:
        mode = 1 if l1 < l0 else 0
        need_ortho = not speed and closed == 1 and m >= 4 and (m == 4 or e.ortho_hope(qa, qb, 0, m, prec))
        if (l0 - l1 if mode else l1 - l0) > CLEAR * ((l1 if mode else l0) + 3 * cnt):
            if slope or need_ortho:
                best, known_k = e.quick_bits(mode << 5, cnt << 1, l1 if mode else l0, True, False)
                best += 3
        else:
            c0, k0q = e.quick_bits(0, cnt << 1, l0, True, False)
            c1, k1q = e.quick_bits(32, cnt << 1, l1, True, False)
            c0 += 3
            c1 += 3
            if c1 < c0:
                mode = 1
                best = c1
                known_k = k1q
            else:
                mode = 0
                best = c0
                known_k = k0q
        best_split = 1e9
        sm = -1
        if need_ortho:
            co = 3 + e.ortho_path(qa, qb, 0, m, 1, prec, k1, 0, 1, False, False, 1e9)
            if co < best_split:
                best_split = co
                sm = 3
                ortho_ready = True
        if slope and not (sm == 3 and best_split < best * 0.94) and (hl if hl < hm else hm) + hr + 3 * cnt < best * (1 - HOPE1):
            st = e.st
            st[4] = -1
            st[5] = st[6] = st[7] = 0
            e.over = False
            e.slope_values(qa, qb, 1, cnt, True)
            ls = e.ls
            z0a = z[96]
            z0b = z[128]
            l0ab = z0a.bit_length() + z0b.bit_length()
            z[144] = z0a
            z[145] = z0b
            for j in range(1, cnt):
                z[145 + j] = z[96 + j]
            cm, skm = e.quick_bits(129, cnt - 1, ls[3], False, True)
            cm += 1
            if e.over:
                c2 = INF
                sk2 = skm
            else:
                c2, sk2 = e.quick_bits(144, cnt + 1, ls[2] + l0ab, False, False)
                c2 += 3 + cm
            for j in range(1, cnt):
                z[145 + j] = z[112 + j]
            c5, sk5 = e.quick_bits(144, cnt + 1, ls[5] + l0ab, False, False)
            c5 += 5 + cm
            ortho_ready = False
            if c2 < best_split:
                best_split = c2
                sm = 2
            if c5 < best_split:
                best_split = c5
                sm = 5
        if sm >= 0 and best_split < best * (1 - (ORTHO_MIN if sm == 3 else SLOPE_MIN)):
            mode = sm

    if prec < 7:
        e.clear()
        ml = MODE_LEN[mode]
        cl = 4 if m < 8 else 6
        e.put(5 + ml + cl, (((((((2 if ring else 1) << 1) | (prec - 5)) << ml) | MODE_VAL[mode]) << 1
                            | (1 if ring else closed)) << cl) | (m + 8))
    else:
        e.put_header(2 if ring else 1, prec, 0, 0, 0, 0, 0)
        e.put_mode(mode)
        e.put(1, 1 if ring else closed)
        e.put_count(m)
    e.put_trunc_anchor(lat, lng, prec)
    if cnt > 0:
        if mode < 2:
            o1 = mode << 5
            ml = l1 if mode else l0
            k = known_k if known_k >= 0 and ml > 0 else e.choose_k(o1, cnt << 1, k1, ml, True, False, mf)[0]
            e.put_param(k, k1, 5)
            e.put_block(o1, o1 + cnt, cnt, k, k)
        elif mode == 3:
            if ortho_ready:
                if e.or_n1 > 0:
                    e.put_param(e.or_k1, k1, 5)
                if e.or_n2 > 0:
                    e.put_param(e.or_k2, 0, 5)
                e.emit_ortho_block(cnt, 0, cnt, True, e.or_k1, e.or_k2)
            else:
                e.ortho_path(qa, qb, 0, m, 1, prec, k1, 0, 1, True, False, 1e9)
        else:
            is_lin = mode == 5
            z1off = 112 if is_lin else 96
            rk1 = sk5 if is_lin else sk2
            rk2 = -1 if e.ls[3] == 0 else skm
            e.put_param(rk1, k1, 5)
            e.put_param(rk2, k2, 5)
            e.put_pair(z[96], z[128], rk1, rk1)
            e.put_block(z1off + 1, 129, cnt - 1, rk1, rk2)
    return e.text()


# ---------------------------------------------------------------- long lines in one pass

def stream_encode_line(e, points, prec, favor):
    n = len(points)
    f = POW[prec]
    speed = favor == 'speed'
    mf = 1 if speed else 0
    # JavaScript rounds each point as it goes and gives up (null) on a bad
    # one; rounding them all first gives up in the same cases.
    q = _quantize_all(points, 0, 1, f)
    if q is None:
        return None
    qa, qb = q
    lat0 = qa[0]
    lng0 = qb[0]
    if not (-90 * f <= lat0 <= 90 * f and -180 * f <= lng0 <= 180 * f):
        return None
    m = n - 1 if qa[n - 1] == lat0 and qb[n - 1] == lng0 else n
    if m <= 64:
        return None

    # The sample: 4 to 10 windows of 16 steps. JavaScript copies them to a
    # scratch array; the residuals only depend on the points, so the windows
    # here index the whole line.
    total = m - 1
    windows = max(4, min(10, total >> 6))
    z = e.z
    st = e.st
    ls = e.ls
    c0 = c1 = 2
    c4 = 4
    pts = 0
    win = []
    for w in range(windows):
        at = 1 + math.floor(((total - BLOCK) * w) / (windows - 1))
        inside = 1 if at > 1 else 0
        win.append((at, at + BLOCK, inside))
        pts += BLOCK
        st[0] = st[1] = st[2] = st[3] = 0
        if inside:
            e.paired_values(qa, qb, at - 1, 1, False, not speed)
        e.paired_values(qa, qb, at, BLOCK, not inside, not speed)
        c0 += e.quick_bits(0, 32, ls[0], True, False)[0] + 1
        c1 += e.quick_bits(32, 32, ls[1], True, False)[0] + 1
        if not speed:
            c4 += e.quick_bits(64, 32, ls[4], True, False)[0] + 1

    mode = 0
    best = c0
    if c1 < best:
        best = c1
        mode = 1
    if not speed and c4 < best * (1 - EMA_MIN):
        best = c4
        mode = 4
    if not speed:
        e.hm = e.hl = e.hr = 0
        for start, end, inside in win:
            e.slope_hope(qa, qb, start, end, inside)
        if (e.hl if e.hl < e.hm else e.hm) + e.hr + 3 * pts < best * (1 - HOPE):
            c2 = 2
            c5 = 4
            e.over = False
            for start, end, inside in win:
                st[4] = -1
                st[5] = st[6] = st[7] = 0
                if inside:
                    e.slope_values(qa, qb, start - 1, 1, False)
                e.slope_values(qa, qb, start, BLOCK, not inside)
                if not inside:
                    z0a = z[96]
                    z0b = z[128]
                    l0ab = z0a.bit_length() + z0b.bit_length()
                    z[144] = z0a
                    z[145] = z0b
                    for j in range(1, BLOCK):
                        z[145 + j] = z[96 + j]
                    cm = e.quick_bits(129, 15, ls[3], False, True)[0] + 1
                    c2 += e.quick_bits(144, 17, ls[2] + l0ab, False, False)[0] + 1 + cm
                    for j in range(1, BLOCK):
                        z[145 + j] = z[112 + j]
                    c5 += e.quick_bits(144, 17, ls[5] + l0ab, False, False)[0] + 1 + cm
                else:
                    cm = e.quick_bits(128, BLOCK, ls[3], False, True)[0] + 2
                    c2 += e.quick_bits(96, BLOCK, ls[2], False, False)[0] + cm
                    c5 += e.quick_bits(112, BLOCK, ls[5], False, False)[0] + cm
            if e.over:
                c2 = INF
            sm = 5 if c5 < c2 else 2
            sb = c5 if c5 < c2 else c2
            if sb < best * (1 - SLOPE_MIN):
                mode = sm

    e.put_header(1, prec, 0, 0, 0, 0, 0)
    e.put_mode(mode)
    e.put(1, n - m)
    e.put_count(m)
    e.put_trunc_anchor(lat0, lng0, prec)

    k1 = KI[prec]
    k2 = 0
    if mode == 0 or mode == 1 or mode == 4:
        e.small = max(qa) - min(qa) < 0x40000000 and max(qb) - min(qb) < 0x40000000
        st[0] = st[1] = 0
        for i in range(1, m, BLOCK):
            cnt = m - i if m - i < BLOCK else BLOCK
            e.paired_one(qa, qb, 0, mode, i, cnt, i == 1)
            rk, _ = e.choose_k(0, cnt << 1, k1, ls[mode], True, False, mf)
            e.put_param(rk, k1, 5)
            k1 = rk if rk > 0 else 0
            e.put_block(0, cnt, cnt, rk, rk)
        return e.text()

    pa = lat0
    pb = lng0
    is_lin = mode == 5
    sw = -1
    s = g = p_m = 0
    inv = INV
    i = 1
    while i < m:
        cnt = m - i if m - i < BLOCK else BLOCK
        first_blk = i == 1
        l1 = l2 = 0
        z0a = z0b = 0
        for j in range(cnt):
            idx = i + j
            a = qa[idx]
            b = qb[idx]
            da = _i32(a - pa)
            db = _i32(b - pb)
            pa = a
            pb = b
            if idx == 1:
                z0a = (da << 1) ^ (da >> 31)
                z0b = (db << 1) ^ (db >> 31)
                z[144] = z0a
                z[145] = z0b
                l1 += z0a.bit_length() + z0b.bit_length()
                sw = -1 if abs(db) >= abs(da) else 0
                dM = db if sw else da
                dm = da if sw else db
                s = div_slope(dm, dM)
                p_m = dM
                g = (dM >> 31) if dM != 0 else 0
                continue
            dM = db if sw else da
            dm = da if sw else db
            ev = _i32(dm - (_i32(_i32(dM * s) + 2048) >> 12))
            ez = (ev << 1) ^ (ev >> 31)
            z[128 + j] = ez
            l2 += ez.bit_length()
            if is_lin:
                d = _i32(dM - p_m)
                mz = (d << 1) ^ (d >> 31)
            else:
                u = _i32((dM ^ g) - g)
                if u < -536870912:
                    return None
                mz = ((~u) * 8 + 7) if u < 0 else u + int(u * SEVENTH)
            if first_blk:
                z[145 + j] = mz
            else:
                z[96 + j] = mz
            l1 += mz.bit_length()
            p_m = dM
            adm = -dm if dm < 0 else dm
            adM = -dM if dM < 0 else dM
            if adm > adM:
                sw = ~sw
                if adm < 512:
                    q = _i32(dM * inv[adm]) >> 12
                    s = -q if dm < 0 else q
                else:
                    s = int(_i32(dM << 12) / dm)
                p_m = dm
            else:
                if adM < 512:
                    q = _i32(ev * inv[adM]) >> 12
                    ds = -q if dM < 0 else q
                    if adM < 4:
                        ds >>= 1
                else:
                    ds = int(_i32(ev << 12) / dM)
                s = _i32(s + ds)
            if p_m != 0:
                g = p_m >> 31
        if first_blk:
            rk1, _ = e.choose_k(144, cnt + 1, k1, l1, False, False, mf)
            rk2, _ = e.choose_k(129, cnt - 1, k2, l2, False, True, mf)
            e.put_param(rk1, k1, 5)
            e.put_param(rk2, k2, 5)
            k1 = rk1
            k2 = rk2 if rk2 > 0 else 0
            e.put_pair(z0a, z0b, rk1, rk1)
            e.put_block(146, 129, cnt - 1, rk1, rk2)
        else:
            rk1, _ = e.choose_k(96, cnt, k1, l1, False, False, mf)
            rk2, _ = e.choose_k(128, cnt, k2, l2, False, True, mf)
            e.put_param(rk1, k1, 5)
            e.put_param(rk2, k2, 5)
            k1 = rk1
            k2 = rk2 if rk2 > 0 else 0
            e.put_block(96, 128, cnt, rk1, rk2)
        i += BLOCK
    return e.text()


# ---------------------------------------------------------------- whole geometries

def fast_encode_geo(e, g, prec, checksum, favor, is_line):
    f = POW[prec]
    mf = 2 if favor == 'size' else 1 if favor == 'speed' else 0
    while True:
        e.reset()
        if not (e.add_path(g, 0, 0, 1, f) if is_line else e.collect_geo(g, 0, f)):
            return None
        qa = e.qa
        qb = e.qb
        if qa and not (-90 * f <= qa[0] <= 90 * f and -180 * f <= qb[0] <= 180 * f):
            return None
        e.small = bool(qa) and max(qa) - min(qa) < 0x40000000 and max(qb) - min(qb) < 0x40000000
        e.put_header(1 if is_line else TYPE_INDEX[_geometry(g).get('type')], prec,
                     (e.eopen << 4) | (2 if checksum else 0), 0, 0, 0, 0)
        e.ek1 = KI[prec]
        e.ek2 = 0
        if is_line:
            md = e.pick_mode_geo(0, 1, prec, favor) if e.pm[0] > 1 else 0
            e.put_mode(md)
            e.put_path_geo(0, 0, md, prec, mf)
        else:
            e.emit_geo(g, prec, favor)
        if not e.fail:
            break
        favor = 'speed'
    s = e.text()
    return e.add_sum(s) if checksum else s


# ---------------------------------------------------------------- wide strings, Z and M, and errors

def _zig(v):
    return (v << 1) if v >= 0 else -(v << 1) - 1


def _cost_big(z, k):
    q = z >> k
    return q + 1 + k if q < 6 else 2 * ((q - 2).bit_length() - 1) + 5 + k


def _best_k_big(vals, pk, k_max, far, is_paired, allow_zero_minor):
    n = len(vals)
    all_zero = not any(vals)
    best = INF
    bk = 0
    if all_zero:
        if allow_zero_minor and pk <= 3:
            best = 2 * (pk + 1)
            bk = -1
        if is_paired and pk <= 2:
            c = 2 * (pk + 2)
            if c < best:
                best = c
                bk = -2
    if is_paired and not all_zero and pk <= 2:
        cnt = n >> 1
        c = 2 * (pk + 1) + cnt
        for i in range(cnt):
            a = vals[i]
            b = vals[cnt + i]
            if a or b:
                c += _cost_big(a, 0) + _cost_big(b - 1 if a == 0 else b, 0)
        if c < best:
            best = c
            bk = -1
    for k in range(k_max + 1):
        dz = 2 * (pk - k) - 1 if k < pk else 2 * (k - pk)
        c = dz + 1 if dz < 8 else far
        for v in vals:
            if c >= best:
                break
            c += _cost_big(v, k)
        if c < best:
            best = c
            bk = k
    return bk, best


def _round_half_up(w):
    """Math.round for w >= 0: the nearest integer, ties up, with no rounding error."""
    fl = math.floor(w)
    return fl + 1 if w - fl >= 0.5 else fl


def _quant(x, sc):
    v = _num(x)
    if v is None:
        raise ValueError('Invalid coordinate: %r' % (x,))
    v *= sc
    if v != v or v in (INF, -INF):
        raise ValueError('Invalid coordinate: %r' % (x,))
    r = -_round_half_up(-v) if v < 0 else _round_half_up(v)
    if not (-LIMIT <= r <= LIMIT):
        raise ValueError('Coordinate too large: %r' % (x,))
    return r


def _list(v):
    if not _is_array(v):
        raise TypeError('Expected a list, got %s' % type(v).__name__)
    return v


class _SlowPath(object):
    __slots__ = ('kind', 'pts', 'closed', 'm')

    def __init__(self, kind, pts, closed, m):
        self.kind = kind
        self.pts = pts
        self.closed = closed
        self.m = m


def slow_encode(e, g, prec, zp, mp, checksum):
    f = POW[prec]
    xf = (POW[zp], POW[mp])
    state = {'dims': 0, 'big': 0, 'first': None, 'open': 0}

    def prep_pos(c):
        if c is None or not _is_array(c) or not (2 <= len(c) <= 4):
            raise TypeError('Invalid position: %r' % (c,))
        dims = state['dims']
        if dims and dims != len(c):
            raise TypeError('Positions have different numbers of values')
        dims = state['dims'] = len(c)
        q = [_quant(c[1], f), _quant(c[0], f)]
        for x in range(2, dims):
            q.append(_quant(c[x], xf[x - 2]))
        state['big'] = max(state['big'], abs(q[0]), abs(q[1]))
        if state['first'] is None:
            state['first'] = q
        return q

    def prep_path(coords, kind):
        pts = [prep_pos(c) for c in _list(coords)]
        n = len(pts)
        closed = 1 if kind != 2 and n > 1 and pts[0] == pts[n - 1] else 0
        if kind == 1 and not closed:
            state['open'] = 1
        return _SlowPath(kind, pts, closed, n - closed)

    def prep(node, depth):
        node = _geometry(node)
        try:
            t = node.get('type') if node is not None else None
        except AttributeError:
            t = None
        typ = TYPE_INDEX.get(t, -1) if isinstance(t, str) else -1
        if typ < 0:
            raise TypeError('Invalid geometry: %r' % (node,))
        if typ == 6:
            if depth >= MAX_DEPTH:
                raise ValueError('GeometryCollection nested more than 32 deep')
            return (typ, [prep(m, depth + 1) for m in _list(node.get('geometries'))])
        c = _list(node.get('coordinates'))
        if typ == 0:
            return (typ, prep_pos(c) if len(c) else None)
        if typ == 1 or typ == 3:
            return (typ, [prep_path(c, 0 if typ == 1 else 2)])
        if typ == 4:
            return (typ, [prep_path(x, 0) for x in c])

        def rings(p):
            return [prep_path(r, 1) for r in _list(p)]
        return (typ, [rings(c)] if typ == 2 else [rings(p) for p in c])

    tree = prep(g, 0)
    dims = state['dims']
    nx = dims - 2 if dims > 2 else 0
    first = state['first']
    wide = prec > 7 or state['big'] > 2147483647 or (
        first is not None and (abs(first[0]) > 90 * f or abs(first[1]) > 180 * f))
    kmax = KWIDE if wide else KMAX
    width = 6 if wide else 5
    far = 8 + width
    open_rings = state['open']

    all_paths = []

    def collect(node):
        typ, body = node
        if typ == 0:
            return
        if typ == 6:
            for member in body:
                collect(member)
        elif typ in (1, 3, 4):
            all_paths.extend(body)
        else:
            for rs in body:
                all_paths.extend(rs)
    collect(tree)

    xpred = [0, 0]
    for d in range(nx):
        c0 = c1 = 0
        safe = True
        for p in all_paths:
            pv = 0
            for i in range(1, p.m):
                dv = p.pts[i][2 + d] - p.pts[i - 1][2 + d]
                d2 = dv - pv
                pv = dv
                c0 += _zig(dv).bit_length()
                if _zig(d2) >= (1 << 53):
                    safe = False
                c1 += _zig(d2).bit_length()
        xpred[d] = 1 if safe and c1 < c0 else 0

    e.put_header(tree[0], prec, (32 if wide else 0) | (open_rings << 4) | (8 if nx > 0 else 0)
                 | (4 if nx > 1 else 0) | (2 if checksum else 0), zp, xpred[0], mp, xpred[1])
    cur = {'started': False, 'lat': 0, 'lng': 0, 'k1': KI[prec]}
    xv = [0, 0]
    xk = [0, 0]

    def put_sized(zz):
        n = zz.bit_length()
        e.put(6, n)
        if n:
            e.put(n, zz)

    def put_pos(q):
        if not cur['started']:
            cur['started'] = True
            if wide:
                put_sized(_zig(q[0]))
                put_sized(_zig(q[1]))
            else:
                e.put_trunc_anchor(q[0], q[1], prec)
        else:
            if wide:
                a = _zig(q[0] - cur['lat'])
                b = _zig(q[1] - cur['lng'])
            else:
                a = _i32(q[0] - cur['lat'])
                b = _i32(q[1] - cur['lng'])
                a = (a << 1) ^ (a >> 31)
                b = (b << 1) ^ (b >> 31)
            n = max(a.bit_length(), b.bit_length())
            if n == 0:
                e.put(1, 0)
            else:
                e.put(1, 1)
                e.put(width, n - 1)
                e.put(n, a)
                e.put(n, b)
        cur['lat'] = q[0]
        cur['lng'] = q[1]
        for x in range(nx):
            put_sized(_zig(q[2 + x] - xv[x]))
            xv[x] = q[2 + x]

    def plan(p, mode, pk):
        blocks = []
        pts = p.pts
        bits = 0
        va = vb = 0
        for i in range(1, p.m, BLOCK):
            cnt = min(BLOCK, p.m - i)
            z1 = []
            z2 = []
            for j in range(cnt):
                idx = i + j
                da = pts[idx][0] - pts[idx - 1][0]
                db = pts[idx][1] - pts[idx - 1][1]
                if not wide:
                    da = _i32(da)
                    db = _i32(db)
                if mode:
                    ra = da - va if wide else _i32(da - va)
                    rb = db - vb if wide else _i32(db - vb)
                else:
                    ra = da
                    rb = db
                if mode == 1:
                    va = da
                    vb = db
                elif mode == 4:
                    if idx == 1:
                        va = da
                        vb = db
                    elif wide:
                        va = (va + da) >> 1
                        vb = (vb + db) >> 1
                    else:
                        va = _i32(va + da) >> 1
                        vb = _i32(vb + db) >> 1
                if wide:
                    za = _zig(ra)
                    zb = _zig(rb)
                    if za >= (1 << 53) or zb >= (1 << 53):
                        return None
                else:
                    za = (ra << 1) ^ (ra >> 31)
                    zb = (rb << 1) ^ (rb >> 31)
                z1.append(za)
                z2.append(zb)
            rk, kb = _best_k_big(z1 + z2, pk, kmax, far, True, False)
            pk = rk if rk > 0 else 0
            bits += kb
            blocks.append((z1, z2, rk, cnt))
        return blocks, bits, pk

    def pick_mode_slow(paths):
        best = INF
        best_mode = 0
        for mode in (0, 1, 4):
            c = MODE_LEN[mode]
            pk = cur['k1']
            ok = True
            for p in paths:
                pl = plan(p, mode, pk)
                if pl is None:
                    ok = False
                    break
                c += pl[1]
                pk = pl[2]
            if ok and c < best:
                best = c
                best_mode = mode
        return best_mode

    def put_vals(vals, ks):
        qs = [v >> k for v, k in zip(vals, ks)]
        ns = [(q - 2).bit_length() - 1 if q >= 6 else 0 for q in qs]
        for q, n in zip(qs, ns):
            c = q if q < 6 else n + 4
            e.put(c + 1, 1)
        for v, k in zip(vals, ks):
            if k:
                e.put(k, v & ((1 << k) - 1))
        for q, n in zip(qs, ns):
            if n:
                e.put(n, q - 2 - (1 << n))

    def emit_path(p, mode):
        if p.kind == 0 or (p.kind == 1 and open_rings):
            e.put(1, p.closed)
        e.put_count(p.m)
        if p.m == 0:
            return
        put_pos(p.pts[0])
        blocks = plan(p, mode, cur['k1'])[0]
        ve = [0, 0]
        for t, (z1, z2, k, cnt) in enumerate(blocks):
            e.put_param(k, cur['k1'], width)
            cur['k1'] = k if k > 0 else 0
            if k == -1:
                mask = 0
                for j in range(cnt):
                    mask = (mask << 1) | (1 if z1[j] or z2[j] else 0)
                e.put(cnt, mask)
                for j in range(cnt):
                    a = z1[j]
                    b = z2[j]
                    if a or b:
                        put_vals([a, b - 1 if a == 0 else b], [0, 0])
            elif k >= 0:
                for j in range(cnt):
                    put_vals([z1[j], z2[j]], [k, k])
            for x in range(nx):
                ex = []
                for j in range(1 + t * BLOCK, min(p.m, 1 + (t + 1) * BLOCK)):
                    dv = p.pts[j][2 + x] - p.pts[j - 1][2 + x]
                    rv = dv - ve[x] if xpred[x] else dv
                    ve[x] = dv
                    ex.append(_zig(rv))
                    xv[x] = p.pts[j][2 + x]
                ek, _ = _best_k_big(ex, xk[x], KWIDE, 14, False, True)
                e.put_param(ek, xk[x], 6)
                xk[x] = ek if ek > 0 else 0
                if ek >= 0:
                    for v in ex:
                        put_vals([v], [ek])
        cur['lat'] = p.pts[p.m - 1][0]
        cur['lng'] = p.pts[p.m - 1][1]

    def emit_body(node):
        typ, body = node
        if typ == 0:
            e.put(1, 1 if body is not None else 0)
            if body is not None:
                put_pos(body)
        elif typ == 6:
            e.put_count(len(body))
            for member in body:
                e.put(3, member[0])
                emit_body(member)
        elif typ in (1, 3, 4):
            mode = pick_mode_slow(body)
            e.put_mode(mode)
            if typ == 4:
                e.put_count(len(body))
            for p in body:
                emit_path(p, mode)
        else:
            mode = pick_mode_slow([r for rs in body for r in rs])
            e.put_mode(mode)
            if typ == 5:
                e.put_count(len(body))
            for rs in body:
                if len(rs) == 1:
                    e.put(1, 1)
                else:
                    e.put(1, 0)
                    e.put_count(len(rs))
                for r in rs:
                    emit_path(r, mode)

    emit_body(tree)
    s = e.text()
    return e.add_sum(s) if checksum else s


# ---------------------------------------------------------------- public encoders

_POOL = []


def _take():
    try:
        return _POOL.pop()
    except IndexError:
        return _Enc()


def _give(e):
    if len(_POOL) < 4:
        e.qa = e.qb = None
        e.parts = None
        _POOL.append(e)


def _precision(name, v, default):
    if v is None:
        return default
    if type(v) is bool or not isinstance(v, int) or not 0 <= v <= 15:
        raise ValueError('%s must be an integer from 0 to 15, got %r' % (name, v))
    return int(v)


def _options(precision, z_precision, m_precision, favor):
    if type(precision) is int and 0 <= precision <= 15 and z_precision is None and m_precision is None             and favor is None:
        return precision, precision, precision
    prec = _precision('precision', precision, 5)
    zp = _precision('z_precision', z_precision, prec)
    mp = _precision('m_precision', m_precision, prec)
    if favor is not None and favor != 'size' and favor != 'speed':
        raise ValueError("favor must be None, 'size' or 'speed', got %r" % (favor,))
    return prec, zp, mp


def encode(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None):
    """Encode a GeoJSON geometry as a geotini string.

    geometry is a dict like {'type': 'Polygon', 'coordinates': [...]}, a
    Feature (its geometry is used), or any object with __geo_interface__.
    Coordinates are [lng, lat], then z and m; lists and tuples both work.

    precision is the number of decimals kept, 0 to 15 (5 is about a metre).
    z_precision and m_precision default to precision. checksum=True adds a
    CRC-32C in 6 more characters. favor is None, 'size' (about 1% smaller,
    slower) or 'speed' (faster, 3 to 4% larger); all three decode the same.

    The same input and options give the same string as the JavaScript
    package, byte for byte. Raises TypeError for input that isn't a
    geometry, and ValueError for a bad option or a coordinate that isn't a
    finite number or rounds past 2^50.
    """
    prec, zp, mp = _options(precision, z_precision, m_precision, favor)
    checksum = bool(checksum)
    if type(geometry) is not dict:
        geometry = _geometry(geometry)
    if _is_mapping(geometry) and geometry.get('type') == 'Feature':
        geometry = _geometry(geometry.get('geometry'))
    try:
        e = _POOL.pop()  # list.pop is atomic, so threads never share one
    except IndexError:
        e = _Enc()
    try:
        if prec < 8:
            if prec >= 5 and not checksum and favor != 'size' and _is_mapping(geometry):
                t = geometry.get('type')
                c = geometry.get('coordinates')
                if t == 'Point' and _is_array(c):
                    if len(c) == 0:
                        e.put_header(0, prec, 0, 0, 0, 0, 0)
                        e.put(1, 0)
                        return e.text()
                    if len(c) == 2:
                        f = POW[prec]
                        x = _num(c[1])
                        y = _num(c[0])
                        if x is not None and y is not None:
                            x *= f
                            y *= f
                            if x * x + y * y < 4.6e18:
                                lat = _round_fast(x)
                                lng = _round_fast(y)
                                if -90 * f <= lat <= 90 * f and -180 * f <= lng <= 180 * f:
                                    e.put_header(0, prec, 0, 0, 0, 0, 0)
                                    e.put(1, 1)
                                    e.put_trunc_anchor(lat, lng, prec)
                                    return e.text()
                elif t == 'LineString' and _is_array(c) and 0 < len(c) <= 17:
                    s = short_encode(e, c, False, 1, 0, prec, favor)
                    if s is not None:
                        return s
                elif (t == 'Polygon' and _is_array(c) and len(c) == 1 and _is_array(c[0])
                      and 1 < len(c[0]) <= 18):
                    s = short_encode(e, c[0], True, 1, 0, prec, favor)
                    if s is not None:
                        return s
            s = fast_encode_geo(e, geometry, prec, checksum, favor, False)
            if s is not None:
                return s
        e.reset()
        return slow_encode(e, geometry, prec, zp, mp, checksum)
    finally:
        _give(e)


def encode_line(points, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None):
    """Encode [[lat, lng], ...] points, polyline order, as a geotini LineString.

    The options are the ones of encode(). Like encodeLine in JavaScript, it
    writes Z and M values at precision: z_precision and m_precision are
    checked but not used, so the strings match the JavaScript encoder's.
    """
    prec, _, _ = _options(precision, z_precision, m_precision, favor)
    checksum = bool(checksum)
    e = _take()
    try:
        if prec < 8 and _is_array(points):
            if len(points) == 0:
                e.put_header(1, prec, 2 if checksum else 0, 0, 0, 0, 0)
                e.put(7, 8)
                s = e.text()
                return e.add_sum(s) if checksum else s
            if prec >= 5 and not checksum and favor != 'size':
                s = None
                if len(points) <= 18:
                    s = short_encode(e, points, False, 0, 1, prec, favor)
                elif len(points) > 64:
                    s = stream_encode_line(e, points, prec, favor)
                if s is not None:
                    return s
            s = fast_encode_geo(e, points, prec, checksum, favor, True)
            if s is not None:
                return s
        if points is None or not _is_array(points):
            raise TypeError('Expected a list of [lat, lng] points')
        coordinates = []
        for p in points:
            if not _is_array(p) or len(p) < 2:
                raise TypeError('Invalid point: %r' % (p,))
            coordinates.append([p[1], p[0]] + list(p[2:]))
        e.reset()
        return slow_encode(e, {'type': 'LineString', 'coordinates': coordinates}, prec, prec, prec, checksum)
    finally:
        _give(e)
