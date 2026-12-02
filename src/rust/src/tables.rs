//! Constants and small integer helpers shared by the decoder and encoder.
//! The helpers mirror JavaScript's number semantics where the normative
//! encoder (src/js/src/geotini.js) depends on them.

pub(crate) const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// 10^p as an exact double, for p = 0 to 15.
pub(crate) const POW: [f64; 16] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15,
];
pub(crate) const POW_I: [i64; 16] = [
    1,
    10,
    100,
    1_000,
    10_000,
    100_000,
    1_000_000,
    10_000_000,
    100_000_000,
    1_000_000_000,
    10_000_000_000,
    100_000_000_000,
    1_000_000_000_000,
    10_000_000_000_000,
    100_000_000_000_000,
    1_000_000_000_000_000,
];
/// The initial Rice parameter per precision (SPEC.md section 4).
pub(crate) const KI: [i32; 16] = [0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36];
pub(crate) const COS2: [i32; 17] = [
    4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16,
];
pub(crate) const KMAX: i32 = 24;
pub(crate) const KWIDE: i32 = 52;
pub(crate) const BLOCK: usize = 16;
pub(crate) const MAX_DEPTH: u32 = 32;
pub(crate) const MAXN: u64 = 134_217_719;
pub(crate) const LIMIT: i64 = 1 << 50;

pub(crate) const INV: [i32; 512] = {
    let mut t = [0i32; 512];
    let mut d = 1;
    while d < 512 {
        t[d] = (16_777_216 + (d as i32 >> 1)) / d as i32;
        d += 1;
    }
    t
};

/// Truncated-binary anchor parameters per precision 0..7 and axis (0 lat, 1 lng):
/// (N, b, T, offset, max).
#[derive(Clone, Copy)]
pub(crate) struct Anchor {
    pub n: i64,
    pub b: u32,
    pub t: i64,
    pub off: i64,
    pub max: i64,
}

pub(crate) const fn anchor(prec: usize, axis: usize) -> Anchor {
    let f = POW_I[prec];
    let (span, max, off) = if axis == 0 {
        (
            180 * f,
            90 * f,
            if prec == 5 {
                65 * f
            } else if prec == 6 {
                15 * f
            } else {
                90 * f
            },
        )
    } else {
        (
            360 * f,
            180 * f,
            if prec == 5 {
                140 * f
            } else if prec == 6 {
                30 * f
            } else {
                180 * f
            },
        )
    };
    let n = span + 1;
    let b = 63 - n.leading_zeros();
    Anchor {
        n,
        b,
        t: (1i64 << (b + 1)) - n,
        off,
        max,
    }
}

pub(crate) const ANCHORS: [[Anchor; 2]; 8] = {
    let mut t = [[Anchor {
        n: 0,
        b: 0,
        t: 0,
        off: 0,
        max: 0,
    }; 2]; 8];
    let mut p = 0;
    while p < 8 {
        t[p] = [anchor(p, 0), anchor(p, 1)];
        p += 1;
    }
    t
};

#[inline(always)]
pub(crate) const fn zig32(v: i32) -> u32 {
    ((v << 1) ^ (v >> 31)) as u32
}
#[inline(always)]
pub(crate) const fn unzig32(z: u32) -> i32 {
    ((z >> 1) as i32) ^ -((z & 1) as i32)
}
#[inline(always)]
pub(crate) const fn zig64(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}
#[inline(always)]
pub(crate) const fn unzig64(z: u64) -> i64 {
    ((z >> 1) as i64) ^ -((z & 1) as i64)
}
#[inline(always)]
pub(crate) const fn bitlen64(x: u64) -> u32 {
    64 - x.leading_zeros()
}

/// `div32(a, b)` of SPEC.md section 1: truncating division, 0 for b = 0,
/// wrapped to 32 bits. JavaScript's `(a / b) | 0` gives the same for every
/// pair of 32-bit integers.
#[inline]
pub(crate) const fn div32(a: i32, b: i32) -> i32 {
    if b == 0 {
        0
    } else {
        (a as i64 / b as i64) as i32
    }
}

/// `divSlope(a, b)` of SPEC.md section 9.2.
#[inline]
pub(crate) const fn div_slope(a: i32, b: i32) -> i32 {
    if b == 0 {
        return 0;
    }
    let ad = b.unsigned_abs();
    if ad < 512 {
        let q = a.wrapping_mul(INV[ad as usize]) >> 12;
        if b < 0 {
            q.wrapping_neg()
        } else {
            q
        }
    } else {
        div32(a.wrapping_shl(12), b)
    }
}

/// `(imul(x, s) + 2048) >> 12`, the slope prediction, with JavaScript's
/// wrap of the sum to 32 bits.
#[inline(always)]
pub(crate) const fn slope_mul(x: i32, s: i32) -> i32 {
    x.wrapping_mul(s).wrapping_add(2048) >> 12
}

/// `|x|` without wrapping, as SPEC.md section 1 defines it.
#[inline(always)]
pub(crate) const fn abs32(x: i32) -> i64 {
    (x as i64).abs()
}

/// JavaScript's ToUint32: truncate toward zero and wrap modulo 2^32, with
/// NaN and the infinities giving 0.
#[inline]
pub(crate) fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() {
        return 0;
    }
    let t = x.trunc();
    if t.abs() < 9.007_199_254_740_992e15 {
        (t as i64) as u32
    } else {
        let m = t % 4_294_967_296.0;
        let m = if m < 0.0 { m + 4_294_967_296.0 } else { m };
        m as u32
    }
}

/// `Math.clz32(x)` for a double.
#[inline]
pub(crate) fn clz32f(x: f64) -> i32 {
    to_uint32(x).leading_zeros() as i32
}
