"""The fast decoder for ordinary strings: no wide coordinates, no Z or M.

It takes the strings real data produces and decodes them with as few Python
operations per point as it can. It never decides an error code: anything it
doesn't take (wide strings, Z and M) and anything that looks wrong goes to
the decoder in _ref.py, which reads SPEC.md field by field and reports the
first rule the string breaks. So a string this module accepts was checked
against every refusal rule, and a string it refuses gets its code from _ref.

How the bits are read: the base64 text becomes bytes in C (bytes.translate
and binascii.a2b_base64), and a chunk of them becomes one int with
int.from_bytes. Bits at position p are then ``(B >> (S - p)) & mask``;
CPython's right shift only copies the digits it keeps, so a read costs the
same anywhere in a chunk. The chunk moves forward every 1,024 bits or so, at
a path or block boundary.

The hot loops (paired modes 0, 1 and 4, a block at a time):

- A pair whose classes are both under 6 and fit in 11 bits (almost all of
  them) is one lookup on the next 11 bits, in a table made for the block's
  parameter k: both quotients, already shifted, and the bits it takes.
- Unzigzag is a list lookup for values under 2^13 (k up to 10).
- A block is checked once against the largest step its parameter allows;
  when no coordinate can leave 32 bits inside it, the loop skips the 32-bit
  wrapping, and only a pair outside the table sends the rest of the block
  to the general loop.
- Constants are literals, so the loops load no globals.
"""

import binascii

from ._ref import (ANCHOR_START, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS, bytes_to_int, cos2_int, crc32c,
                   div_slope)
from ._ref import decode as _ref_decode
from ._ref import read_form
from ._error import GeotiniError

_ALPHABET_BYTES = b'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
_TO_STD = bytes.maketrans(b'-_', b'+/')
# 'A' is 0 in base64: 32 of them after the text give 24 zero bytes, so a
# 64-bit read just past the end of the string reads zeros.
_PAD = b'A' * 40
_PADS = tuple(_PAD[:(-n) % 4 + 32] for n in range(4))  # by len(s) & 3: whole groups of 4
_POW = tuple(float(10 ** p) for p in range(16))
_KI = (0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36)
_TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
_T2 = (0, 1, 2, 5)
_S2 = (3, 4, 6)
_S3 = (0, 3, 4, 5, 6)

M64 = (1 << 64) - 1
_CHUNK = 512      # bytes per chunk
_REFILL = 1024    # bits read from a chunk before it moves, at the next boundary

# Anchors for precisions 0 to 7: latitude at [p], longitude at [8 + p],
# as (N, b, T, offset, max).
_AN = [None] * 16
for _p in range(8):
    _f = 10 ** _p
    for _s, _max in enumerate((90 * _f, 180 * _f)):
        _n = 2 * _max + 1
        _b = _n.bit_length() - 1
        _AN[8 * _s + _p] = (_n, _b, (1 << (_b + 1)) - _n, -ANCHOR_START[_p][_s] * _f, _max)
_AN = tuple(_AN)


def _pair_table():
    """For each 11-bit prefix: (c1, c2, bits) when it holds two unary classes under 6."""
    t = [None] * 2048
    for a in range(6):
        for b in range(6):
            n = a + b + 2
            if n > 11:
                continue
            code = ((1 << (b + 1)) | 1) << (11 - n)
            for r in range(1 << (11 - n)):
                t[code | r] = (a, b, n)
    return t


_TJ = _pair_table()
_TK = [None] * 25
_UZ = []
_UZK = 10  # the largest k whose table values (under 6 * 2^k) all fit in _UZ


def _k_table(k):
    """_TJ for parameter k: (c1 << k, c2 << k, bits with both fields)."""
    t = _TK[k]
    if t is None:
        kk = 2 * k
        t = _TK[k] = [None if e is None else (e[0] << k, e[1] << k, e[2] + kk) for e in _TJ]
    return t


def _unzig_table():
    # Built on first use (about 300 KB), then published in one assignment,
    # so another thread sees either no table or the whole of it.
    global _UZ
    t = [(z >> 1) ^ -(z & 1) for z in range(1 << 13)]
    _UZ = t
    return t


class _Bail(Exception):
    """Not for this decoder: _ref.py decides."""


def _bail():
    raise _Bail()


class _D(object):
    # steps: paths with a step so far; open_ring: whether a ring was open;
    # left: what the string may still hold, or None when it isn't counted.
    __slots__ = ('data', 'B', 'S', 'base', 'end', 'p', 'started', 'lat', 'lng', 'k1', 'k2', 'typ',
                 'prec', 'f', 'open_rings', 'nx', 'xf', 'xpred', 'xv', 'xk', 'steps', 'open_ring', 'left')

    def fill(self, p):
        q = p >> 3
        chunk = self.data[q:q + _CHUNK]
        self.B = bytes_to_int(chunk, 'big')
        self.S = ((q + len(chunk)) << 3) - 64
        self.base = q << 3


def _pair_slow(B, S, p, k1, k2):
    """A Rice-T6 pair the table doesn't cover, with the maxBits checks of an ordinary string."""
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    c1 = 64 - w.bit_length()
    if c1 > 35 - k1:
        _bail()
    p += c1 + 1
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    c2 = 64 - w.bit_length()
    if c2 > 35 - k2:
        _bail()
    p += c2 + 1
    t = S + 64
    f1 = (B >> (t - p - k1)) & ((1 << k1) - 1)
    p += k1
    f2 = (B >> (t - p - k2)) & ((1 << k2) - 1)
    p += k2
    if c1 >= 6:
        n = c1 - 4
        c1 = (1 << n) + ((B >> (t - p - n)) & ((1 << n) - 1)) + 2
        p += n
        if c1 >> (32 - k1):
            _bail()
    if c2 >= 6:
        n = c2 - 4
        c2 = (1 << n) + ((B >> (t - p - n)) & ((1 << n) - 1)) + 2
        p += n
        if c2 >> (32 - k2):
            _bail()
    return (c1 << k1) | f1, (c2 << k2) | f2, p


def _single(B, S, p, k):
    """A single Rice-T6 value with parameter k: (z, p)."""
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    c = 64 - w.bit_length()
    if c < 6:
        p += c + 1 + k
        return (c << k) | ((B >> (S + 64 - p)) & ((1 << k) - 1)), p
    if c > 35 - k:
        _bail()
    p += c + 1
    t = S + 64
    f = (B >> (t - p - k)) & ((1 << k) - 1)
    p += k
    n = c - 4
    q = (1 << n) + ((B >> (t - p - n)) & ((1 << n) - 1)) + 2
    p += n
    if q >> (32 - k):
        _bail()
    return (q << k) | f, p


def _param(B, S, p, prev, lo):
    """A Rice parameter of an ordinary string (width 5, kMax 24): (k, p)."""
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    x = 64 - w.bit_length()
    if x < 8:
        k = prev + ((x >> 1) ^ -(x & 1))
        p += x + 1
    else:
        # The long form. Codes 25 and 26 are -1 and -2; 27 and up are refused
        # below, since 24 - code is below -2.
        k = (w >> 51) & 31
        if k > 24:
            k = 24 - k
        dz = k - prev
        if (dz << 1 if dz >= 0 else -(dz << 1) - 1) < 8:
            _bail()
        p += 13
    if k < lo or k > 24:
        _bail()
    return k, p


def _position(d, p):
    """The next position into d.lat, d.lng; returns p."""
    B = d.B
    S = d.S
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    if d.started:
        if not w >> 63:
            return p + 1
        n = ((w >> 58) & 31) + 1
        a = (w >> (58 - n)) & ((1 << n) - 1)
        p += 6 + n
        b = (B >> (S + 64 - p - n)) & ((1 << n) - 1)
        p += n
        if not ((a | b) >> (n - 1)):
            _bail()
        d.lat = ((d.lat + ((a >> 1) ^ -(a & 1)) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
        d.lng = ((d.lng + ((b >> 1) ^ -(b & 1)) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
        return p
    d.started = 1
    d.lat, d.lng, p = _anchor(B, S, p, d.prec)
    return p


def _anchor(B, S, p, prec):
    """The first position of a string: (lat, lng, p)."""
    n, b, t, off, mx = _AN[prec]
    v = (B >> (S + 64 - p - b)) & ((1 << b) - 1)
    p += b
    if v >= t:
        v = (v << 1) + ((B >> (S + 63 - p)) & 1) - t
        p += 1
        if v >= n:
            _bail()
    v -= off
    lat = v - n if v > mx else v + n if v < -mx else v
    n, b, t, off, mx = _AN[8 + prec]
    v = (B >> (S + 64 - p - b)) & ((1 << b) - 1)
    p += b
    if v >= t:
        v = (v << 1) + ((B >> (S + 63 - p)) & 1) - t
        p += 1
        if v >= n:
            _bail()
    v -= off
    return lat, v - n if v > mx else v + n if v < -mx else v, p


def _count(d, p):
    w = (d.B >> (d.S - p)) & 0xFFFFFFFFFFFFFFFF
    z = 64 - w.bit_length()
    if z > 23:
        _bail()
    return ((w >> (60 - 2 * z)) & ((1 << (z + 4)) - 1)) - 8, p + 2 * z + 4


def _param6(B, S, p, prev):
    """The Rice parameter of a Z or M block (width 6, kMax 52, minTarget -1): (k, p)."""
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    x = 64 - w.bit_length()
    if x < 8:
        k = prev + ((x >> 1) ^ -(x & 1))
        p += x + 1
    else:
        k = (w >> 50) & 63
        if k > 52:
            k = 52 - k
        dz = k - prev
        if (dz << 1 if dz >= 0 else -(dz << 1) - 1) < 8:
            _bail()
        p += 14
    if k < -1 or k > 52:
        _bail()
    return k, p


def _single53(B, S, p, k):
    """A Rice-T6 value of a Z or M block, maxBits 53: (z, p)."""
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    c = 64 - w.bit_length()
    if c > 56 - k:
        _bail()
    p += c + 1 + k
    f = (B >> (S + 64 - p)) & ((1 << k) - 1)
    if c < 6:
        return (c << k) | f, p
    n = c - 4
    if n + k >= 53:
        _bail()
    q = (1 << n) + ((B >> (S + 64 - p - n)) & ((1 << n) - 1)) + 2
    if q >> (53 - k):
        _bail()
    return (q << k) | f, p + n


def _pos_extras(d, p, pt):
    """The Z and M of a position (one sized number each), appended to pt."""
    B = d.B
    S = d.S
    xv = d.xv
    for x in range(d.nx):
        n = (B >> (S + 58 - p)) & 63
        p += 6
        z = 0
        if n:
            if n > 53:
                _bail()
            z = (B >> (S + 64 - p - n)) & ((1 << n) - 1)
            p += n
            if not z >> (n - 1):
                _bail()
        v = xv[x] + ((z >> 1) ^ -(z & 1))
        if v > 1125899906842624 or v < -1125899906842624:
            _bail()
        xv[x] = v
        pt.append(v / d.xf[x])
    return p


def _block_extras(d, p, out, cnt, ve):
    """The Z and M of the last cnt points (SPEC.md section 11), appended to them."""
    at = len(out) - cnt
    for x in range(d.nx):
        if p - d.base > _REFILL:
            d.fill(p)
        B = d.B
        S = d.S
        ke, p = _param6(B, S, p, d.xk[x])
        d.xk[x] = ke if ke > 0 else 0
        pred = d.xpred[x]
        fac = d.xf[x]
        v = d.xv[x]
        e = ve[x]
        for j in range(at, at + cnt):
            if ke < 0:
                rv = 0
            else:
                z, p = _single53(B, S, p, ke)
                rv = (z >> 1) ^ -(z & 1)
            e = e + rv if pred else rv
            v += e
            if v > 1125899906842624 or v < -1125899906842624:
                _bail()
            out[j].append(v / fac)
        d.xv[x] = v
        ve[x] = e
    return p


# The mode's prefix code from the next 4 bits: (mode, bits).
_MODES = tuple((0, 2) if w < 4 else (1, 2) if w < 8 else (2, 2) if w < 12 else (3, 3) if w < 14
               else (4 + (w & 1), 4) for w in range(16))


def _path(d, mode, kind, geo):
    """A path at d.p: kind 0 line, 1 ring, 2 points. Returns the points; d.p moves past it."""
    p = d.p
    end = d.end
    if p > end:
        _bail()
    if p - d.base > _REFILL:
        d.fill(p)
    B = d.B
    S = d.S
    # opened: the path's closed bit was read as 0 (SPEC.md section 6).
    if kind == 0 or (kind == 1 and d.open_rings):
        closed = (B >> (S + 63 - p)) & 1
        p += 1
        opened = not closed
        if kind and opened:
            d.open_ring = 1
    else:
        closed = 1 if kind == 1 else 0
        opened = False
    # The count, inline: z zeros, then z + 4 bits holding count + 8.
    w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
    z = 64 - w.bit_length()
    if z > 23:
        _bail()
    m = ((w >> (60 - 2 * z)) & ((1 << (z + 4)) - 1)) - 8
    p += 2 * z + 4
    if m == 0:
        if closed:
            _bail()
        if d.left is not None:
            d.left -= 1
            if d.left < 0:
                _bail()
        d.p = p
        return []
    if m - 1 > ((end - p) if mode in (2, 3, 5) else 4 * (end - p)):
        _bail()
    if d.left is not None:
        d.left -= 1 + m + closed
        if d.left < 0:
            _bail()
    if d.started:
        p = _position(d, p)
    else:
        d.started = 1
        d.lat, d.lng, p = _anchor(B, S, p, d.prec)
    f = d.f
    out = [[d.lng / f, d.lat / f] if geo else [d.lat / f, d.lng / f]]
    if d.nx:
        p = _pos_extras(d, p, out[0])
    if m > 1:
        d.steps += 1
        lat0 = d.lat
        lng0 = d.lng
        if opened and d.nx:
            xv0 = d.xv[:]
        if mode < 2:
            p = _paired(d, p, out, m, -mode, geo)
        elif mode == 4:
            p = _ema(d, p, out, m, geo)
        elif mode == 3 and m == 4 and closed:
            p = _ortho4(d, p, out, geo)
        else:
            p = _split(d, p, out, m, closed, mode, geo)
        # An open path can't end where it started (SPEC.md section 6).
        if opened and d.lat == lat0 and d.lng == lng0 and (not d.nx or d.xv == xv0):
            _bail()
    if closed:
        out.append(out[0][:])
    d.p = p
    return out


def _paired(d, p, out, m, lin, geo):
    """Modes 0 (delta, lin 0) and 1 (d2, lin -1), points 1 to m - 1."""
    B = d.B
    S = d.S
    base = d.base
    end = d.end
    f = d.f
    lat = d.lat
    lng = d.lng
    k = d.k1
    va = vb = 0
    ap = out.append
    uz = _UZ or _unzig_table()
    tj = _TJ
    o = 1
    nx = d.nx
    ve = [0, 0]
    pend = 0  # points of the last block still waiting for their Z and M
    while o < m:
        if pend:
            p = _block_extras(d, p, out, pend, ve)
            B = d.B
            S = d.S
            base = d.base
        if p > end:
            _bail()
        if p - base > _REFILL:
            d.fill(p)
            B = d.B
            S = d.S
            base = d.base
        cnt = m - o if m - o < 16 else 16
        pend = cnt if nx else 0
        o += cnt
        k, p = _param(B, S, p, k, -2)
        j = 0
        if 0 <= k <= _UZK:
            tk = _TK[k] or _k_table(k)
            mk = (1 << k) - 1
            m2k = (1 << (k + k)) - 1
            e = S + 64
            s53 = S + 53
            # No coordinate can leave 32 bits in this block while every pair
            # comes from the table (|residual| < 3 * 2^k, k <= 10): 16 steps
            # of d2 move at most 16 |v| + 136 * 3 * 2^k, and
            # 2,012,000,000 + 16 * 2^23 + 408 * 2^10 < 2^31.
            if (-2012000000 < lat < 2012000000 and -2012000000 < lng < 2012000000
                    and -8388608 < va < 8388608 and -8388608 < vb < 8388608):
                if geo:
                    for j in range(cnt):
                        t = tk[(B >> (s53 - p)) & 2047]
                        if t is None:
                            # A pair outside the table: wrap this point, and
                            # stay in this loop if the bound still holds.
                            z1, z2, p = _pair_slow(B, S, p, k, k)
                            va = (va & lin) + ((z1 >> 1) ^ -(z1 & 1))
                            vb = (vb & lin) + ((z2 >> 1) ^ -(z2 & 1))
                            lat = ((lat + va + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            lng = ((lng + vb + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            ap([lng / f, lat / f])
                            if (-2012000000 < lat < 2012000000 and -2012000000 < lng < 2012000000
                                    and -8388608 < va < 8388608 and -8388608 < vb < 8388608):
                                continue
                            j += 1
                            break
                        a1, a2, used = t
                        p += used
                        w = (B >> (e - p)) & m2k
                        va = (va & lin) + uz[a1 | (w >> k)]
                        vb = (vb & lin) + uz[a2 | (w & mk)]
                        lat += va
                        lng += vb
                        ap([lng / f, lat / f])
                    else:
                        continue
                else:
                    for j in range(cnt):
                        t = tk[(B >> (s53 - p)) & 2047]
                        if t is None:
                            # A pair outside the table: wrap this point, and
                            # stay in this loop if the bound still holds.
                            z1, z2, p = _pair_slow(B, S, p, k, k)
                            va = (va & lin) + ((z1 >> 1) ^ -(z1 & 1))
                            vb = (vb & lin) + ((z2 >> 1) ^ -(z2 & 1))
                            lat = ((lat + va + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            lng = ((lng + vb + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            ap([lat / f, lng / f])
                            if (-2012000000 < lat < 2012000000 and -2012000000 < lng < 2012000000
                                    and -8388608 < va < 8388608 and -8388608 < vb < 8388608):
                                continue
                            j += 1
                            break
                        a1, a2, used = t
                        p += used
                        w = (B >> (e - p)) & m2k
                        va = (va & lin) + uz[a1 | (w >> k)]
                        vb = (vb & lin) + uz[a2 | (w & mk)]
                        lat += va
                        lng += vb
                        ap([lat / f, lng / f])
                    else:
                        continue
        if k >= 0:
            # The general loop: any pair, and 32-bit wrapping.
            mk = (1 << k) - 1
            m2k = (1 << (k + k)) - 1
            kk = k + k
            e = S + 64
            for _ in range(j, cnt):
                t = tj[(B >> (S + 53 - p)) & 2047]
                if t is None:
                    z1, z2, p = _pair_slow(B, S, p, k, k)
                else:
                    z1, z2, used = t
                    p += used + kk
                    w = (B >> (e - p)) & m2k
                    z1 = (z1 << k) | (w >> k)
                    z2 = (z2 << k) | (w & mk)
                va = (va & lin) + ((z1 >> 1) ^ -(z1 & 1))
                vb = (vb & lin) + ((z2 >> 1) ^ -(z2 & 1))
                lat = ((lat + va + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                lng = ((lng + vb + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                ap([lng / f, lat / f] if geo else [lat / f, lng / f])
            continue
        # k = -1, a sparse block, or k = -2, all zero.
        mask = 0
        if k == -1:
            mask = (B >> (S + 64 - p - cnt)) & ((1 << cnt) - 1)
            p += cnt
            if not mask:
                _bail()
        k = 0
        for j in range(cnt - 1, -1, -1):
            if (mask >> j) & 1:
                t = tj[(B >> (S + 53 - p)) & 2047]
                if t is None:
                    z1, z2, p = _pair_slow(B, S, p, 0, 0)
                else:
                    z1, z2, used = t
                    p += used
                if z1 == 0:
                    if z2 == 0xFFFFFFFF:
                        _bail()
                    z2 += 1
                va = (va & lin) + ((z1 >> 1) ^ -(z1 & 1))
                vb = (vb & lin) + ((z2 >> 1) ^ -(z2 & 1))
            else:
                va &= lin
                vb &= lin
            lat = ((lat + va + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            lng = ((lng + vb + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            ap([lng / f, lat / f] if geo else [lat / f, lng / f])
    if pend:
        p = _block_extras(d, p, out, pend, ve)
    d.lat = ((lat + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    d.lng = ((lng + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    d.k1 = k
    return p


def _ema(d, p, out, m, geo):
    """Mode 4 (ema), points 1 to m - 1."""
    B = d.B
    S = d.S
    base = d.base
    end = d.end
    f = d.f
    lat = d.lat
    lng = d.lng
    k = d.k1
    va = vb = 0
    ap = out.append
    uz = _UZ or _unzig_table()
    tj = _TJ
    o = 1
    nx = d.nx
    ve = [0, 0]
    pend = 0  # points of the last block still waiting for their Z and M
    while o < m:
        if pend:
            p = _block_extras(d, p, out, pend, ve)
            B = d.B
            S = d.S
            base = d.base
        if p > end:
            _bail()
        if p - base > _REFILL:
            d.fill(p)
            B = d.B
            S = d.S
            base = d.base
        cnt = m - o if m - o < 16 else 16
        pend = cnt if nx else 0
        k, p = _param(B, S, p, k, -2)
        first = o == 1
        o += cnt
        j = 0
        if 0 <= k <= _UZK:
            tk = _TK[k] or _k_table(k)
            mk = (1 << k) - 1
            m2k = (1 << (k + k)) - 1
            e = S + 64
            s53 = S + 53
            if first:
                # The path's first step starts the average at itself.
                z1, z2, p = _pair_at(B, S, p, k, k)
                x = (z1 >> 1) ^ -(z1 & 1)
                y = (z2 >> 1) ^ -(z2 & 1)
                va = x
                vb = y
                lat = ((lat + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                lng = ((lng + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                ap([lng / f, lat / f] if geo else [lat / f, lng / f])
                j = 1
            # The same bound as in _paired: ema moves less than d2.
            if (-2012000000 < lat < 2012000000 and -2012000000 < lng < 2012000000
                    and -8388608 < va < 8388608 and -8388608 < vb < 8388608):
                if geo:
                    for j in range(j, cnt):
                        t = tk[(B >> (s53 - p)) & 2047]
                        if t is None:
                            z1, z2, p = _pair_slow(B, S, p, k, k)
                            x = va + ((z1 >> 1) ^ -(z1 & 1))
                            y = vb + ((z2 >> 1) ^ -(z2 & 1))
                            va = (((va + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 1
                            vb = (((vb + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 1
                            lat = ((lat + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            lng = ((lng + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            ap([lng / f, lat / f])
                            if (-2012000000 < lat < 2012000000 and -2012000000 < lng < 2012000000
                                    and -8388608 < va < 8388608 and -8388608 < vb < 8388608):
                                continue
                            j += 1
                            break
                        a1, a2, used = t
                        p += used
                        w = (B >> (e - p)) & m2k
                        x = va + uz[a1 | (w >> k)]
                        y = vb + uz[a2 | (w & mk)]
                        va = (va + x) >> 1
                        vb = (vb + y) >> 1
                        lat += x
                        lng += y
                        ap([lng / f, lat / f])
                    else:
                        continue
                else:
                    for j in range(j, cnt):
                        t = tk[(B >> (s53 - p)) & 2047]
                        if t is None:
                            z1, z2, p = _pair_slow(B, S, p, k, k)
                            x = va + ((z1 >> 1) ^ -(z1 & 1))
                            y = vb + ((z2 >> 1) ^ -(z2 & 1))
                            va = (((va + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 1
                            vb = (((vb + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 1
                            lat = ((lat + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            lng = ((lng + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                            ap([lat / f, lng / f])
                            if (-2012000000 < lat < 2012000000 and -2012000000 < lng < 2012000000
                                    and -8388608 < va < 8388608 and -8388608 < vb < 8388608):
                                continue
                            j += 1
                            break
                        a1, a2, used = t
                        p += used
                        w = (B >> (e - p)) & m2k
                        x = va + uz[a1 | (w >> k)]
                        y = vb + uz[a2 | (w & mk)]
                        va = (va + x) >> 1
                        vb = (vb + y) >> 1
                        lat += x
                        lng += y
                        ap([lat / f, lng / f])
                    else:
                        continue
        else:
            j = 0
        # The general loop: any pair, sparse and zero blocks, 32-bit wrapping.
        mask = 0
        if k >= 0:
            mk = (1 << k) - 1
            m2k = (1 << (k + k)) - 1
            kk = k + k
            e = S + 64
            mask = (1 << cnt) - 1
        elif k == -1:
            mask = (B >> (S + 64 - p - cnt)) & ((1 << cnt) - 1)
            p += cnt
            if not mask:
                _bail()
        for i in range(cnt - 1 - j, -1, -1):
            if (mask >> i) & 1:
                t = tj[(B >> (S + 53 - p)) & 2047]
                if k > 0:
                    if t is None:
                        z1, z2, p = _pair_slow(B, S, p, k, k)
                    else:
                        z1, z2, used = t
                        p += used + kk
                        w = (B >> (e - p)) & m2k
                        z1 = (z1 << k) | (w >> k)
                        z2 = (z2 << k) | (w & mk)
                else:
                    if t is None:
                        z1, z2, p = _pair_slow(B, S, p, 0, 0)
                    else:
                        z1, z2, used = t
                        p += used
                    if k == -1 and z1 == 0:
                        if z2 == 0xFFFFFFFF:
                            _bail()
                        z2 += 1
                x = va + ((z1 >> 1) ^ -(z1 & 1))
                y = vb + ((z2 >> 1) ^ -(z2 & 1))
            else:
                x = va
                y = vb
            if o - cnt + (cnt - 1 - i) == 1:
                va = ((x + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                vb = ((y + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            else:
                va = (((va + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 1
                vb = (((vb + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000) >> 1
            lat = ((lat + x + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            lng = ((lng + y + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            ap([lng / f, lat / f] if geo else [lat / f, lng / f])
        if k < 0:
            k = 0
    if pend:
        p = _block_extras(d, p, out, pend, ve)
    d.lat = ((lat + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    d.lng = ((lng + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    d.k1 = k
    return p


def _frame(ua, ub, c2):
    """setFrame of SPEC.md section 9.4: (swU, sU, swV, sV)."""
    while ua >= 262144 or ua <= -262144 or ub >= 262144 or ub <= -262144:
        ua >>= 1
        ub >>= 1
    va = -((c2 * ub + 2048) >> 12)
    if abs(ub) >= abs(ua):
        sw_u = 1
        s_u = div_slope(ua, ub)
    else:
        sw_u = 0
        s_u = div_slope(ub, ua)
    if abs(ua) >= abs(va):
        return sw_u, s_u, 1, div_slope(va, ua)
    return sw_u, s_u, 0, div_slope(ua, va)


def _pair_at(B, S, p, ka, kb):
    """A Rice-T6 pair with parameters (ka, kb): (z1, z2, p)."""
    t = _TJ[(B >> (S + 53 - p)) & 2047]
    if t is None:
        return _pair_slow(B, S, p, ka, kb)
    c1, c2, used = t
    p += used + ka + kb
    w = (B >> (S + 64 - p)) & ((1 << (ka + kb)) - 1)
    return (c1 << ka) | (w >> kb), (c2 << kb) | (w & ((1 << kb) - 1)), p


def _ortho4(d, p, out, geo):
    """Mode 3 on a closed path of 4 coded points: the 5-point rectangle of most buildings."""
    B = d.B
    S = d.S
    f = d.f
    lat = d.lat
    lng = d.lng
    c2 = cos2_int(lat, d.prec)
    k1, p = _param(B, S, p, d.k1, 0)
    bk2, p = _param(B, S, p, d.k2, -1)
    z1, z2, p = _pair_at(B, S, p, k1, k1)
    da1 = (z1 >> 1) ^ -(z1 & 1)
    db1 = (z2 >> 1) ^ -(z2 & 1)
    ua = da1
    ub = db1
    while ua >= 262144 or ua <= -262144 or ub >= 262144 or ub <= -262144:
        ua >>= 1
        ub >>= 1
    va = -((c2 * ub + 2048) >> 12)
    if abs(ua) >= abs(va):
        sw_v = 1
        s_v = div_slope(va, ua)
    else:
        sw_v = 0
        s_v = div_slope(ua, va)
    if bk2 < 0:
        z1, p = _single(B, S, p, k1)
        e = ea = eb = 0
    else:
        z1, z2, p = _pair_at(B, S, p, k1, bk2)
        e = (z2 >> 1) ^ -(z2 & 1)
        za, zb, p = _pair_at(B, S, p, bk2, bk2)
        ea = (za >> 1) ^ -(za & 1)
        eb = (zb >> 1) ^ -(zb & 1)
    dM = (z1 >> 1) ^ -(z1 & 1)
    dm = ((((((dM * s_v + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF) - 0x80000000 >> 12) + e)
    dm = ((dm + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    if sw_v:
        da = dm
        db = dM
    else:
        da = dM
        db = dm
    lat = ((lat + da1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    lng = ((lng + db1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    p1 = [lng / f, lat / f] if geo else [lat / f, lng / f]
    lat = ((lat + da + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    lng = ((lng + db + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    p2 = [lng / f, lat / f] if geo else [lat / f, lng / f]
    lat = ((lat + ea - da1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    lng = ((lng + eb - db1 + 0x80000000) & 0xFFFFFFFF) - 0x80000000
    out.append(p1)
    out.append(p2)
    out.append([lng / f, lat / f] if geo else [lat / f, lng / f])
    if d.nx:
        p = _block_extras(d, p, out, 3, [0, 0])
    d.lat = lat
    d.lng = lng
    d.k1 = k1
    d.k2 = bk2 if bk2 > 0 else 0
    return p


def _split(d, p, out, m, closed, mode, geo):
    """Modes 2 (slope-fold), 3 (ortho) and 5 (slope-lin), points 1 to m - 1."""
    B = d.B
    S = d.S
    base = d.base
    end = d.end
    f = d.f
    lat = lat0 = d.lat
    lng = lng0 = d.lng
    k1 = d.k1
    k2 = d.k2
    n = m - 1
    ortho = mode == 3
    closing = ortho and closed == 1 and m >= 4
    tj = _TJ
    ap = out.append
    # slope state
    sw = -1
    s = g = pm = 0
    # ortho state
    c2 = cos2_int(lat0, d.prec) if ortho else 0
    c2s = c2 >> 4
    sw_u = s_u = sw_v = s_v = max_l1 = 0
    next_v = 1
    da1 = db1 = 0
    nx = d.nx
    ve = [0, 0]
    i = 0
    while i < n:
        if p > end:
            _bail()
        if p - base > _REFILL:
            d.fill(p)
            B = d.B
            S = d.S
            base = d.base
        cnt = n - i if n - i < 16 else 16
        if not (closing and i == n - 1):
            k1, p = _param(B, S, p, k1, 0)
        bk2 = k2
        if not (i == 0 and n == 1):
            bk2, p = _param(B, S, p, k2, -1)
            k2 = bk2 if bk2 > 0 else 0
        e64 = S + 64
        for idx in range(i, i + cnt):
            # The residuals of this step: (z1, z2) with their parameters.
            corner = closing and idx == n - 1
            if corner and bk2 < 0:
                z1 = z2 = 0
            elif idx and bk2 < 0:
                z1, p = _single(B, S, p, k1)
                z2 = 0
            else:
                ka = bk2 if corner else k1
                kb = k1 if idx == 0 else bk2
                t = tj[(B >> (S + 53 - p)) & 2047]
                if t is None:
                    z1, z2, p = _pair_slow(B, S, p, ka, kb)
                else:
                    z1, z2, used = t
                    p += used + ka + kb
                    w = (B >> (e64 - p)) & ((1 << (ka + kb)) - 1)
                    z1 = (z1 << ka) | (w >> kb)
                    z2 = (z2 << kb) | (w & ((1 << kb) - 1))
            if idx == 0:
                da = (z1 >> 1) ^ -(z1 & 1)
                db = (z2 >> 1) ^ -(z2 & 1)
                if ortho:
                    da1 = da
                    db1 = db
                    sw_u, s_u, sw_v, s_v = _frame(da, db, c2)
                    max_l1 = abs(da) + abs(db)
                    next_v = 1
                else:
                    sw = -1 if abs(db) >= abs(da) else 0
                    dM = db if sw else da
                    dm = da if sw else db
                    s = div_slope(dm, dM) if dM else 0
                    pm = dM
                    g = (dM >> 31) if dM else 0
            elif not ortho:
                if mode == 2:
                    dM = ~(z1 >> 3) if (z1 & 7) == 7 else z1 - (z1 >> 3)
                    dM = ((((dM ^ g) - g) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                else:
                    dM = ((pm + ((z1 >> 1) ^ -(z1 & 1)) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                e = (z2 >> 1) ^ -(z2 & 1)
                dm = (((dM * s + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF
                dm = ((((dm - 0x80000000) >> 12) + e + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                if sw:
                    da = dm
                    db = dM
                else:
                    da = dM
                    db = dm
                pm = dM
                adm = -dm if dm < 0 else dm
                adM = -dM if dM < 0 else dM
                if adm > adM:
                    sw = ~sw
                    s = div_slope(dM, dm)
                    pm = dm
                elif e and dM:
                    ds = div_slope(e, dM)
                    if adM < 4:
                        ds >>= 1
                    s = ((s + ds + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                if pm:
                    g = pm >> 31
            elif corner:
                ea = (z1 >> 1) ^ -(z1 & 1)
                eb = (z2 >> 1) ^ -(z2 & 1)
                cw = sw_v if next_v else sw_u
                cs = s_v if next_v else s_u
                pa = (cs >> 4) if cw else 256
                pb = 256 if cw else (cs >> 4)
                wb = (c2s * pb + 128) >> 8
                den = pa * pa + wb * pb
                num = ((((lat0 - lat) + 0x80000000) & 0xFFFFFFFF) - 0x80000000) * pa + \
                    ((((lng0 - lng) + 0x80000000) & 0xFFFFFFFF) - 0x80000000) * wb
                da = ((int(num * pa / den) + 0x80000000) & 0xFFFFFFFF) - 0x80000000 + ea
                db = ((int(num * pb / den) + 0x80000000) & 0xFFFFFFFF) - 0x80000000 + eb
            else:
                if next_v:
                    cw = sw_v
                    cs = s_v
                else:
                    cw = sw_u
                    cs = s_u
                dM = (z1 >> 1) ^ -(z1 & 1)
                e = (z2 >> 1) ^ -(z2 & 1)
                dm = (((dM * cs + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF
                dm = ((((dm - 0x80000000) >> 12) + e + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                if cw:
                    da = dm
                    db = dM
                else:
                    da = dM
                    db = dm
                if e:
                    if next_v:
                        ow = sw_u
                        os_ = s_u
                    else:
                        ow = sw_v
                        os_ = s_v
                    if ow:
                        oerr = (((db * os_ + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF
                        oerr = ((da - ((oerr - 0x80000000) >> 12) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                    else:
                        oerr = (((da * os_ + 0x80000000) & 0xFFFFFFFF) + 2048) & 0xFFFFFFFF
                        oerr = ((db - ((oerr - 0x80000000) >> 12) + 0x80000000) & 0xFFFFFFFF) - 0x80000000
                    stayed = abs(e) <= abs(oerr)
                    was_u = (not stayed) if next_v else stayed
                else:
                    was_u = not next_v
                next_v = 1 if was_u else 0
                ada = -da if da < 0 else da
                adb = -db if db < 0 else db
                if ada < 262144 and adb < 262144 and ada + adb > max_l1:
                    max_l1 = ada + adb
                    if was_u:
                        sw_u, s_u, sw_v, s_v = _frame(da, db, c2)
                    else:
                        # -div32(da << 12, c2): |da| < 2^18, so da << 12 stays in 32 bits.
                        q = (ada << 12) // c2
                        sw_u, s_u, sw_v, s_v = _frame(db, q if da < 0 else -q, c2)
            lat = ((lat + da + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            lng = ((lng + db + 0x80000000) & 0xFFFFFFFF) - 0x80000000
            ap([lng / f, lat / f] if geo else [lat / f, lng / f])
        if nx:
            p = _block_extras(d, p, out, cnt, ve)
            B = d.B
            S = d.S
            base = d.base
        i += cnt
    d.lat = lat
    d.lng = lng
    d.k1 = k1
    d.k2 = k2
    return p


def _rings(d, mode):
    p = d.p
    if p > d.end:
        _bail()
    if d.left is not None:
        d.left -= 1
        if d.left < 0:
            _bail()
    if p - d.base > _REFILL:
        d.fill(p)
    if (d.B >> (d.S + 63 - p)) & 1:
        d.p = p + 1
        return [_path(d, mode, 1, True)]
    n, p = _count(d, p + 1)
    if n * 4 > d.end - p or n == 1:
        _bail()
    d.p = p
    return [_path(d, mode, 1, True) for _ in range(n)]


def _body(d, typ, depth):
    p = d.p
    if p > d.end:
        _bail()
    if p - d.base > _REFILL:
        d.fill(p)
    if d.left is not None:
        # A geometry counts 1, and a Point's position 1 more (SPEC.md section 14).
        d.left -= 2 if typ == 0 and (d.B >> (d.S + 63 - p)) & 1 else 1
        if d.left < 0:
            _bail()
    if typ == 0:
        if not (d.B >> (d.S + 63 - p)) & 1:
            d.p = p + 1
            return {'type': 'Point', 'coordinates': []}
        p = _position(d, p + 1)
        f = d.f
        pt = [d.lng / f, d.lat / f]
        if d.nx:
            p = _pos_extras(d, p, pt)
        d.p = p
        return {'type': 'Point', 'coordinates': pt}
    if typ == 6:
        if depth >= 32:
            _bail()
        n, p = _count(d, p)
        if n * 4 > d.end - p:
            _bail()
        members = []
        for _ in range(n):
            if p > d.end:
                _bail()
            if p - d.base > _REFILL:
                d.fill(p)
            t = (d.B >> (d.S + 61 - p)) & 7
            if t == 7:
                _bail()
            d.p = p + 3
            members.append(_body(d, t, depth + 1))
            p = d.p
        d.p = p
        return {'type': 'GeometryCollection', 'geometries': members}
    mode, used = _MODES[(d.B >> (d.S + 60 - p)) & 15]
    d.p = p + used
    before = d.steps
    if typ == 1:
        c = _path(d, mode, 0, True)
    elif typ == 2:
        c = _rings(d, mode)
    elif typ == 3:
        c = _path(d, mode, 2, True)
    else:
        n, p = _count(d, d.p)
        if n * 4 > d.end - p:
            _bail()
        d.p = p
        if typ == 4:
            c = [_path(d, mode, 0, True) for _ in range(n)]
        else:
            c = [_rings(d, mode) for _ in range(n)]
    # A mode needs a step (SPEC.md section 4).
    if mode and d.steps == before:
        _bail()
    return {'type': _TYPES[typ], 'coordinates': c}


def _start(s, line, require):
    """Header of s into a new _D, or None when _ref.py should decode it."""
    n = len(s)
    raw = s.encode('ascii')
    if not n or raw.translate(None, _ALPHABET_BYTES):
        return None
    data = binascii.a2b_base64(raw.translate(_TO_STD) + _PADS[n & 3])
    nx = 0
    d = _D()
    d.data = data
    if len(data) <= _CHUNK:
        d.B = B = bytes_to_int(data, 'big')
        d.S = S = (len(data) << 3) - 64
        d.base = 0
    else:
        d.fill(0)
        B = d.B
        S = d.S
    w = B >> S
    end = 6 * n
    open_rings = 0
    check = 0
    if not w >> 63:
        typ = _T2[(w >> 61) & 3]
        prec = 5 + ((w >> 60) & 1)
        p = 4
    elif not (w >> 62) & 1:
        s2 = (w >> 60) & 3
        p6 = (w >> 59) & 1
        p = 5
        if s2 < 3:
            typ = _S2[s2]
            prec = 5 + p6
        else:
            typ = 2 if p6 else 1
            prec = 7
    elif not (w >> 61) & 1:
        s3 = (w >> 58) & 7
        if s3 >= 5:
            return None
        typ = _S3[s3]
        prec = 7
        p = 6
    elif not (w >> 60) & 1:
        typ = (w >> 57) & 7
        prec = (w >> 53) & 15
        o = (w >> 47) & 63
        p = 17
        check = o & 3
        # Wide strings and every header refusal go to _ref: type 7, the check
        # field 11, wide, the short header written long, a precision above 7,
        # hasM without hasZ, and openRings on a type without rings.
        if (typ == 7 or check == 3 or o & 32 or (o == 0 and 5 <= prec <= 7) or prec > 7 or (o & 12) == 4
                or (o & 16 and typ in (0, 1, 3, 4))):
            return None
        open_rings = (o >> 4) & 1
        if check == 2:
            if n < 9:
                return None
            at = (n - 6) * 6
            tail = (bytes_to_int(data[at >> 3:(at >> 3) + 6], 'big') >> (12 - (at & 7))) & 0xFFFFFFFFF
            if tail & 15 or (tail >> 4) != crc32c(raw[:-6]):
                return None
            end -= 36
        elif check:
            # The short check: the 12 high bits of the CRC in 2 characters.
            if n < 5:
                return None
            at = (n - 2) * 6
            tail = (bytes_to_int(data[at >> 3:(at >> 3) + 3], 'big') >> (12 - (at & 7))) & 0xFFF
            if tail != crc32c(raw[:-2]) >> 20:
                return None
            end -= 12
        if o & 8:
            # Z, then M: a 4-bit precision and a predictor bit each.
            w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
            nx = 2 if o & 4 else 1
            d.xf = [_POW[w >> 60], _POW[(w >> 55) & 15]]
            d.xpred = [(w >> 59) & 1, (w >> 54) & 1]
            d.xv = [0, 0]
            d.xk = [0, 0]
            p += 5 * nx
    else:
        return None
    if (line and typ != 1) or (require and not check):
        return None
    d.end = end
    d.p = p
    d.started = 0
    d.steps = 0
    d.open_ring = 0
    d.lat = d.lng = 0
    d.k1 = _KI[prec]
    d.k2 = 0
    d.prec = prec
    d.f = _POW[prec]
    d.open_rings = open_rings
    d.typ = typ
    d.nx = nx
    return d


_ZEROS = b'\0' * 24


def _start_bytes(b, line, require):
    """_start for a value (SPEC.md section 23): the same header, 8 bits a
    byte, with the check over the bytes and in whole bytes. None when _ref.py
    should decode it."""
    n = len(b)
    if not n:
        return None
    # 24 zero bytes after the value, as the padding of _start gives 24 after
    # a string's bytes, so a 64-bit read just past the end reads zeros.
    data = b + _ZEROS
    nx = 0
    d = _D()
    d.data = data
    if len(data) <= _CHUNK:
        d.B = B = bytes_to_int(data, 'big')
        d.S = S = (len(data) << 3) - 64
        d.base = 0
    else:
        d.fill(0)
        B = d.B
        S = d.S
    w = B >> S
    end = 8 * n
    open_rings = 0
    check = 0
    if not w >> 63:
        typ = _T2[(w >> 61) & 3]
        prec = 5 + ((w >> 60) & 1)
        p = 4
    elif not (w >> 62) & 1:
        s2 = (w >> 60) & 3
        p6 = (w >> 59) & 1
        p = 5
        if s2 < 3:
            typ = _S2[s2]
            prec = 5 + p6
        else:
            typ = 2 if p6 else 1
            prec = 7
    elif not (w >> 61) & 1:
        s3 = (w >> 58) & 7
        if s3 >= 5:
            return None
        typ = _S3[s3]
        prec = 7
        p = 6
    elif not (w >> 60) & 1:
        if n < 3:
            return None
        typ = (w >> 57) & 7
        prec = (w >> 53) & 15
        o = (w >> 47) & 63
        p = 17
        check = o & 3
        if (typ == 7 or check == 3 or o & 32 or (o == 0 and 5 <= prec <= 7) or prec > 7 or (o & 12) == 4
                or (o & 16 and typ in (0, 1, 3, 4))):
            return None
        open_rings = (o >> 4) & 1
        if check:
            # The full check is the 32 bits of the CRC of the bytes before it,
            # the short one its 16 high bits. The value then ends before them,
            # and they're dropped, so that zero bytes follow it.
            nb = 2 * check
            if n < 3 + nb:
                return None
            n -= nb
            crc = crc32c(b[:n])
            if bytes_to_int(b[n:], 'big') != (crc if check == 2 else crc >> 16):
                return None
            end = 8 * n
            d.data = data = b[:n] + _ZEROS
            if len(data) <= _CHUNK:
                d.B = B = bytes_to_int(data, 'big')
                d.S = S = (len(data) << 3) - 64
            else:
                d.fill(0)
                B = d.B
                S = d.S
        if o & 8:
            w = (B >> (S - p)) & 0xFFFFFFFFFFFFFFFF
            nx = 2 if o & 4 else 1
            d.xf = [_POW[w >> 60], _POW[(w >> 55) & 15]]
            d.xpred = [(w >> 59) & 1, (w >> 54) & 1]
            d.xv = [0, 0]
            d.xk = [0, 0]
            p += 5 * nx
    else:
        return None
    if (line and typ != 1) or (require and not check):
        return None
    d.end = end
    d.p = p
    d.started = 0
    d.steps = 0
    d.open_ring = 0
    d.lat = d.lng = 0
    d.k1 = _KI[prec]
    d.k2 = 0
    d.prec = prec
    d.f = _POW[prec]
    d.open_rings = open_rings
    d.typ = typ
    d.nx = nx
    return d


def fast_decode(s, line, require=False, left=None):
    """The fast decoder alone: the value, or _Bail when it leaves s to _ref.py.

    require: the string must have a check. left: the most it may hold
    (SPEC.md section 14), or None not to count.
    """
    d = _start(s, line, require)
    if d is None:
        _bail()
    d.left = left
    if line:
        # The line is a geometry, and counts 1 like any other.
        if left is not None:
            d.left = left - 1
            if left < 1:
                _bail()
        p = d.p
        mode, used = _MODES[(d.B >> (d.S + 60 - p)) & 15]
        d.p = p + used
        g = _path(d, mode, 0, False)
        if mode and not d.steps:
            _bail()
    else:
        g = _body(d, d.typ, 0)
    # The end of the string (SPEC.md section 13): openRings without an open
    # ring, Z without a position, a predictor bit without a step.
    if d.open_rings and not d.open_ring:
        _bail()
    nx = d.nx
    if nx and (not d.started or (not d.steps and (d.xpred[0] or (nx > 1 and d.xpred[1])))):
        _bail()
    # Then fewer than 6 bits, all zero.
    p = d.p
    left = d.end - p
    if left < 0 or left > 5 or (left and (d.B >> (d.S + 64 - p - left)) & ((1 << left) - 1)):
        _bail()
    return g


# fast_decode from its header on, for a value and for the conversions: pad
# is the most zero bits after the geometry, 5 in a string and 7 in a value.
# It's a copy so that decoding a string pays nothing for values: calling
# this from fast_decode made 10-point lines 1 to 2% slower to decode on 3.12,
# in paired runs where the old code against itself moved under 1.2%.
# tests/test_bytes.py compares the two texts.
def _run(d, line, left, pad):
    d.left = left
    if line:
        # The line is a geometry, and counts 1 like any other.
        if left is not None:
            d.left = left - 1
            if left < 1:
                _bail()
        p = d.p
        mode, used = _MODES[(d.B >> (d.S + 60 - p)) & 15]
        d.p = p + used
        g = _path(d, mode, 0, False)
        if mode and not d.steps:
            _bail()
    else:
        g = _body(d, d.typ, 0)
    # The end of the string (SPEC.md section 13): openRings without an open
    # ring, Z without a position, a predictor bit without a step.
    if d.open_rings and not d.open_ring:
        _bail()
    nx = d.nx
    if nx and (not d.started or (not d.steps and (d.xpred[0] or (nx > 1 and d.xpred[1])))):
        _bail()
    # Then fewer than 6 bits, all zero.
    p = d.p
    left = d.end - p
    if left < 0 or left > pad or (left and (d.B >> (d.S + 64 - p - left)) & ((1 << left) - 1)):
        _bail()
    return g


_INF = float('inf')
# The longest string the default max_positions needn't count: nothing holds
# more than 24 positions to a character. decode and decode_line have it as
# a literal, 43690, so that the shortest strings load no global for it.
_FREE = DEFAULT_MAX_POSITIONS // 24
assert _FREE == 43690


def _limit(name, v, default):
    if v is None:
        return default
    if type(v) is float and v == _INF:
        return None
    if type(v) is bool or not isinstance(v, int) or v < 0:
        raise ValueError("%s must be an integer from 0 up, float('inf') for no limit, or None for the default, "
                         "got %r" % (name, v))
    return int(v)


def decode_options(checksum, max_length, max_positions):
    """The decoder options, checked: (require, max_length, max_positions).

    checksum is False or None (no check required), True or 'short' (a check
    of either kind required). A limit is None for its default, an int from 0
    up, or float('inf'); it comes back as an int, or None for no limit.
    Anything else is a ValueError.
    """
    if checksum is None or checksum is False:
        require = False
    elif checksum is True or (isinstance(checksum, str) and checksum == 'short'):
        require = True
    else:
        raise ValueError("checksum must be False, True or 'short', got %r" % (checksum,))
    return (require, _limit('max_length', max_length, DEFAULT_MAX_LENGTH),
            _limit('max_positions', max_positions, DEFAULT_MAX_POSITIONS))


def _decode(s, line, require, max_length, max_positions):
    n = len(s)
    try:
        if max_length is not None and n > max_length:
            _bail()
        return fast_decode(s, line, require, None if max_positions is None or 24 * n <= max_positions
                           else max_positions)
    except Exception:
        # _ref.py decides: wide strings, and the code of a refusal.
        return _ref_decode(s, line, require, max_length, max_positions)


def decode(s, *, checksum=False, max_length=None, max_positions=None):
    """Decode a geotini string to a GeoJSON geometry dict.

    Coordinates come back in GeoJSON order, [lng, lat], then z and m when the
    string has them, each the integer in the string divided by 10^precision.

    checksum=True (or 'short') requires a check: a string without one is
    refused with code CHECKSUM. max_length is the most characters the
    string may have, 2^24 by default, and max_positions the most it may
    hold, 2^20 by default: its positions, plus one for each line, ring,
    polygon and geometry. A string over either is refused with code
    LIMIT_EXCEEDED. float('inf') is no limit.

    Raises GeotiniError, with a ``code`` from SPEC.md section 14, for a string
    that isn't valid, TypeError for anything that isn't a str, and
    ValueError for an option that isn't one of its values.
    """
    if not isinstance(s, str):
        raise TypeError('Expected a str, got %s' % type(s).__name__)
    if checksum is False and max_length is None and max_positions is None:
        n = len(s)
        if n <= 43690:
            try:
                if n <= 11 and 'A' <= s[:1] <= 'H':
                    return _point(s)
                return fast_decode(s, False)
            except Exception:
                return _ref_decode(s, False)
        return _decode(s, False, False, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS)
    require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
    return _decode(s, False, require, max_length, max_positions)


def _point(s):
    """A Point at precision 5 or 6 with the short header: first character A to H."""
    n = len(s)
    raw = s.encode('ascii')
    if raw.translate(None, _ALPHABET_BYTES):
        _bail()
    data = binascii.a2b_base64(raw.translate(_TO_STD) + _PADS[n & 3])
    B = bytes_to_int(data, 'big')
    S = (len(data) << 3) - 64
    w = B >> S
    end = 6 * n
    if not (w >> 59) & 1:
        p = 5
        coordinates = []
    else:
        prec = 5 + ((w >> 60) & 1)
        lat, lng, p = _anchor(B, S, 5, prec)
        f = _POW[prec]
        coordinates = [lng / f, lat / f]
    left = end - p
    if left < 0 or left > 5 or (left and (B >> (S + 64 - p - left)) & ((1 << left) - 1)):
        _bail()
    return {'type': 'Point', 'coordinates': coordinates}


def decode_line(s, *, checksum=False, max_length=None, max_positions=None):
    """Decode a geotini LineString to [[lat, lng], ...], polyline order.

    Any other geometry type is refused with GeotiniError code WRONG_TYPE. The
    options are those of decode(), and a line counts against max_positions
    as its LineString does: its positions, plus 2.
    """
    if not isinstance(s, str):
        raise TypeError('Expected a str, got %s' % type(s).__name__)
    if checksum is False and max_length is None and max_positions is None:
        if len(s) <= 43690:
            try:
                return fast_decode(s, True)
            except Exception:
                return _ref_decode(s, True)
        return _decode(s, True, False, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS)
    require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
    return _decode(s, True, require, max_length, max_positions)


# ---------------------------------------------------------------- the binary form (SPEC.md section 23)
#
# The same bits, 8 to a byte. Both decoders read bytes already: a string is
# turned into them first. So a value goes to the same functions without
# that step. What differs is in _start_bytes and _ref.read_form: the check,
# over the bytes and in whole bytes; the padding, fewer than 8 zero bits;
# and max_length, which counts bytes.

def value_bytes(b):
    """A value given as bytes, bytearray or memoryview, as bytes of its own.

    A bytearray or a memoryview is copied, so that nothing the caller does
    to it later, or from another thread, reaches the decoder. A memoryview
    is read as its raw bytes, whatever its format and shape, and must be
    C-contiguous. Anything else, a str included, is a TypeError.
    """
    if type(b) is bytes:
        return b
    if isinstance(b, (bytes, bytearray)):
        return bytes(b)
    if isinstance(b, memoryview):
        # c_contiguous is there from Python 3.3. Before it, tobytes() reads any view.
        if not getattr(b, 'c_contiguous', True):
            raise TypeError('Expected a C-contiguous memoryview')
        return b.tobytes()
    raise TypeError('Expected bytes, bytearray or memoryview, got %s' % type(b).__name__)


def as_value(e):
    """A refusal's message says "value" for a value, where it says "string" for a string."""
    e.args = ('Invalid geotini value: ' + e.code,)


def value_bits(b, line, require, max_length, max_positions):
    """Decode a value: (geometry, B), B the number of payload bits (SPEC.md
    section 23.5). The fast decoder first, and _ref.py for what it leaves.
    A value of at most max_positions / 32 bytes isn't counted: nothing holds
    more than 4 positions to a bit."""
    n = len(b)
    try:
        if max_length is not None and n > max_length:
            _bail()
        d = _start_bytes(b, line, require)
        if d is None:
            _bail()
        g = _run(d, line, None if max_positions is None or 32 * n <= max_positions else max_positions, 7)
        return g, d.p
    except Exception:
        r = read_form(b, True, line, require, max_length, max_positions)
        return r[0], r[3]


def string_bits(s, require, max_length, max_positions):
    """Decode a string: (data, B), data the bytes of its characters and B
    the number of payload bits. Refuses what decode() refuses."""
    n = len(s)
    try:
        if max_length is not None and n > max_length:
            _bail()
        d = _start(s, False, require)
        if d is None:
            _bail()
        _run(d, False, None if max_positions is None or 24 * n <= max_positions else max_positions, 5)
        return d.data, d.p
    except Exception:
        r = read_form(s, False, False, require, max_length, max_positions)
        return r[4], r[3]


def decode_bytes(b, *, checksum=False, max_length=None, max_positions=None):
    """Decode a binary value (SPEC.md section 23) to a GeoJSON geometry dict.

    b is bytes, a bytearray or a memoryview. The geometry is the one decode()
    gives for the value's string. The options are those of decode(), and
    max_length counts bytes. Raises GeotiniError, TypeError for anything
    that isn't bytes (a str included), and ValueError for an option that
    isn't one of its values.
    """
    b = value_bytes(b)
    try:
        if checksum is False and max_length is None and max_positions is None:
            n = len(b)
            # 32768: the longest value the default max_positions needn't count.
            if n <= 32768:
                try:
                    if n <= 8 and b[0] < 32:
                        return _point_bytes(b)
                    d = _start_bytes(b, False, False)
                    if d is None:
                        _bail()
                    return _run(d, False, None, 7)
                except Exception:
                    return read_form(b, True)[0]
            return value_bits(b, False, False, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS)[0]
        require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
        return value_bits(b, False, require, max_length, max_positions)[0]
    except GeotiniError as e:
        as_value(e)
        raise


def _point_bytes(b):
    """A Point at precision 5 or 6 with the short header: first byte under 0x20."""
    S = len(b) << 3
    B = bytes_to_int(b + _ZEROS[:8], 'big')
    w = B >> S
    if not (w >> 59) & 1:
        p = 5
        coordinates = []
    else:
        prec = 5 + ((w >> 60) & 1)
        lat, lng, p = _anchor(B, S, 5, prec)
        f = _POW[prec]
        coordinates = [lng / f, lat / f]
    left = S - p
    if left < 0 or left > 7 or (left and (B >> (S + 64 - p - left)) & ((1 << left) - 1)):
        _bail()
    return {'type': 'Point', 'coordinates': coordinates}


def decode_line_bytes(b, *, checksum=False, max_length=None, max_positions=None):
    """Decode a binary LineString value to [[lat, lng], ...], as decode_line()
    does its string. Any other type is refused with WRONG_TYPE."""
    b = value_bytes(b)
    try:
        if checksum is False and max_length is None and max_positions is None:
            if len(b) <= 32768:
                try:
                    d = _start_bytes(b, True, False)
                    if d is None:
                        _bail()
                    return _run(d, True, None, 7)
                except Exception:
                    return read_form(b, True, True)[0]
            return value_bits(b, True, False, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS)[0]
        require, max_length, max_positions = decode_options(checksum, max_length, max_positions)
        return value_bits(b, True, require, max_length, max_positions)[0]
    except GeotiniError as e:
        as_value(e)
        raise


