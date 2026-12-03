//! The canonical encoder of SPEC.md section 16.4, which `Favor::Size` means
//! (canonEncode in src/js/src/geotini.js). It also writes every string the
//! fast encoders in encode.rs don't: wide ones, ones with Z or M, and ones
//! with a check at precisions 0 to 4 and 8 and up. For each geometry it
//! costs every mode exactly, block by block with the carried parameters, and
//! for each block every parameter; a tie goes to the lowest. Integers only,
//! and the predictors are the decoder's own (decode.rs), so what it writes
//! is what the decoder reads back.
//!
//! It validates the input too, and reports what's wrong with it.

use crate::decode::{cos2_int, Ortho, Slope};
use crate::encode::{class_of, put_param, Enc, Opts};
use crate::geometry::GeometryType;
use crate::source::{Seq, Source};
use crate::tables::*;
use crate::text::push_check;
use crate::Error;

const MODE_LEN: [u32; 6] = [2, 2, 2, 3, 4, 4];
const MODE_VAL: [u64; 6] = [0, 1, 2, 6, 14, 15];
const P53: u64 = 1 << 53;
/// "The block doesn't read this parameter."
const NONE: i32 = -9;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Line,
    Ring,
    Points,
}

/// A path: where its positions start in the integer arrays, its coded
/// points (the closing copy left out) and whether it's closed.
#[derive(Clone, Copy)]
struct Path {
    kind: Kind,
    at: usize,
    m: usize,
    closed: bool,
}

/// Buffers kept between calls.
#[derive(Default)]
pub(crate) struct CanonBufs {
    /// Every position as integers, in the order they're written: latitude,
    /// longitude, Z and M (0 where there's none).
    ca: Vec<i64>,
    cb: Vec<i64>,
    ce: [Vec<i64>; 2],
    paths: Vec<Path>,
    /// The position of each Point that has one, in order.
    points: Vec<usize>,
    /// The values of one path under one mode.
    r1: Vec<u64>,
    r2: Vec<u64>,
}

/// Rounds half away from zero, exactly (SPEC.md section 17): the product is
/// one double operation, and `a - floor(a)` is exact.
pub(crate) fn quant(x: f64, sc: f64) -> Result<i64, Error> {
    let v = x * sc;
    if !v.is_finite() {
        return Err(Error::InvalidCoordinate);
    }
    let a = v.abs();
    let fl = a.floor();
    let r = if a - fl >= 0.5 { fl + 1.0 } else { fl };
    if r > LIMIT as f64 {
        return Err(Error::CoordinateTooLarge);
    }
    let r = r as i64;
    Ok(if v < 0.0 { -r } else { r })
}

#[inline]
fn bitlen(x: u64) -> i64 {
    bitlen64(x) as i64
}

/// `rbits(z, k)` of section 16.4.
#[inline]
fn cost(z: u64, k: i32) -> i64 {
    let q = z >> k;
    if q < 6 {
        q as i64 + 1 + k as i64
    } else {
        2 * (bitlen(q - 2) - 1) + 5 + k as i64
    }
}

/// `pbits(k, prev, far)` of section 16.4.
#[inline]
fn pbits(k: i32, pk: i32, far: i64) -> i64 {
    let dz = if k < pk { 2 * (pk - k) - 1 } else { 2 * (k - pk) };
    if dz < 8 {
        dz as i64 + 1
    } else {
        far
    }
}

/// The parameter of a block of values after `pk`, and its bits with the
/// values it codes. kind 0: a paired block (every z1, then every z2), which
/// can be -2 (all zero) or -1 (sparse). kind 1: k1 of a split block. kind 2:
/// k2, or an extra coordinate, which can be -1 (all zero).
///
/// The cheapest of every parameter, and the lowest of those that cost the
/// same. Not every one is costed: a value of bit length L takes at least
/// k + 1 bits at k, and at least 2L - k - 1, so with s the sum of the bit
/// lengths a block of n values takes more than n(k + 1) and more than
/// 2s - n(k + 1). Once one parameter near s / n is costed, those bounds rule
/// out most of the others, and the choice is the same as costing them all.
fn best_k(v: &[u64], pk: i32, kmax: i32, far: i64, kind: u32) -> (i32, i64) {
    let n = v.len() as i64;
    let s: i64 = v.iter().map(|&x| bitlen(x)).sum();
    let mut best = i64::MAX;
    let mut bk = 0;
    if s == 0 {
        if kind != 1 {
            bk = if kind == 0 { -2 } else { -1 };
            best = pbits(bk, pk, far);
        }
    } else if kind == 0 {
        let cnt = v.len() / 2;
        let mut c = pbits(-1, pk, far) + cnt as i64;
        for i in 0..cnt {
            let (a, b) = (v[i], v[cnt + i]);
            if a != 0 || b != 0 {
                c += cost(a, 0) + cost(if a == 0 { b - 1 } else { b }, 0);
            }
        }
        best = c;
        bk = -1;
    }
    let kg = ((s / n) as i32).min(kmax);
    let mut cg = pbits(kg, pk, far);
    for &x in v {
        cg += cost(x, kg);
    }
    // kg, or a parameter below it, is taken over the candidates so far:
    // nothing from here on is accepted unless it costs less than best.
    if cg < best {
        best = cg + 1;
    }
    for k in 0..=kmax {
        let low = n * (k as i64 + 1);
        if low + 1 >= best {
            break;
        }
        if 2 * s - low + 1 >= best {
            continue;
        }
        let c = if k == kg {
            cg
        } else {
            let mut c = pbits(k, pk, far);
            for &x in v {
                if c >= best {
                    break;
                }
                c += cost(x, k);
            }
            c
        };
        if c < best {
            best = c;
            bk = k;
        }
    }
    (bk, best)
}

/// `fold7` of section 9.3, in integers.
#[inline]
fn fold7(u: i32) -> u64 {
    if u >= 0 {
        let u = u as u64;
        u + u / 7
    } else if u >= -(1 << 29) {
        (-(u as i64) - 1) as u64 * 8 + 7
    } else {
        let w = u as u32 as u64;
        w + w / 7
    }
}

struct Canon<'e> {
    e: &'e mut Enc,
    prec: usize,
    f: f64,
    xf: [f64; 2],
    la: usize,
    lo: usize,
    dims: usize,
    big: bool,
    open: bool,
    // writing
    wide: bool,
    nx: usize,
    width: u32,
    kmax: i32,
    far: i64,
    xpred: [bool; 2],
    started: bool,
    lat: i64,
    lng: i64,
    k1: i32,
    k2: i32,
    xv: [i64; 2],
    xk: [i32; 2],
    path_at: usize,
    point_at: usize,
    // the block just costed: its parameters, NONE when it doesn't read one
    bk1: i32,
    bk2: i32,
    bv: [u64; 34],
    bw: [u64; 34],
}

impl Canon<'_> {
    // ------------------------------------------------------------ input

    fn pos(&mut self, c: &[f64]) -> Result<usize, Error> {
        if self.dims != 0 && self.dims != c.len() {
            return Err(Error::DimensionMismatch);
        }
        self.dims = c.len();
        let b = &mut self.e.canon;
        let lat = quant(c[self.la], self.f)?;
        let lng = quant(c[self.lo], self.f)?;
        if lat != lat as i32 as i64 || lng != lng as i32 as i64 {
            self.big = true;
        }
        let z = if c.len() > 2 { quant(c[2], self.xf[0])? } else { 0 };
        let m = if c.len() > 3 { quant(c[3], self.xf[1])? } else { 0 };
        b.ca.push(lat);
        b.cb.push(lng);
        b.ce[0].push(z);
        b.ce[1].push(m);
        Ok(b.ca.len() - 1)
    }

    /// A line or ring whose last position repeats its first is closed, and
    /// the repeat isn't a coded point. An empty ring isn't closed.
    fn path(&mut self, s: Seq<'_>, kind: Kind) -> Result<(), Error> {
        let at = self.e.canon.ca.len();
        for p in s.data.chunks_exact(s.dim) {
            self.pos(p)?;
        }
        let b = &self.e.canon;
        let n = b.ca.len() - at;
        let e = at + n.max(1) - 1;
        let same = |v: &Vec<i64>| v[at] == v[e];
        let closed = kind != Kind::Points
            && n > 1
            && same(&b.ca)
            && same(&b.cb)
            && (self.dims < 3 || same(&b.ce[0]))
            && (self.dims < 4 || same(&b.ce[1]));
        if kind == Kind::Ring && !closed {
            self.open = true;
        }
        self.e.canon.paths.push(Path {
            kind,
            at,
            m: n - closed as usize,
            closed,
        });
        Ok(())
    }

    fn prep<'a, S: Source<'a>>(&mut self, g: S, depth: u32) -> Result<(), Error> {
        match g.ty() {
            GeometryType::Point => {
                if let Some(p) = g.point() {
                    let at = self.pos(p.data)?;
                    self.e.canon.points.push(at);
                }
            }
            GeometryType::LineString => self.path(g.seq(), Kind::Line)?,
            GeometryType::MultiPoint => self.path(g.seq(), Kind::Points)?,
            GeometryType::MultiLineString => {
                for i in 0..g.len() {
                    self.path(g.part(i), Kind::Line)?;
                }
            }
            GeometryType::Polygon => {
                for i in 0..g.len() {
                    self.path(g.part(i), Kind::Ring)?;
                }
            }
            GeometryType::MultiPolygon => {
                for i in 0..g.len() {
                    for r in 0..g.rings(i) {
                        self.path(g.ring(i, r), Kind::Ring)?;
                    }
                }
            }
            GeometryType::GeometryCollection => {
                if depth >= MAX_DEPTH {
                    return Err(Error::TooDeep);
                }
                for i in 0..g.len() {
                    self.prep(g.member(i), depth + 1)?;
                }
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------ values

    /// The values `mode` writes for the steps of path `p`, into r1 and r2:
    /// for each step, the predictor run exactly as a decoder runs it, and the
    /// difference it leaves. False when the mode can't write the path: a
    /// value of 2^53 or more in a wide string, or, for a split mode in a wide
    /// string, a step outside 32 bits.
    fn resid(&mut self, p: Path, mode: u32) -> bool {
        let wide = self.wide;
        let prec = self.prec;
        let b = &mut self.e.canon;
        let (at, m) = (p.at, p.m);
        b.r1.clear();
        b.r2.clear();
        let (ca, cb) = (&b.ca, &b.cb);
        if matches!(mode, 0 | 1 | 4) {
            let (mut va, mut vb) = (0i64, 0i64);
            for i in 1..m {
                let (da, db) = (ca[at + i] - ca[at + i - 1], cb[at + i] - cb[at + i - 1]);
                let (za, zb);
                if wide {
                    let (ra, rb) = if mode != 0 { (da - va, db - vb) } else { (da, db) };
                    if mode == 1 || (mode == 4 && i == 1) {
                        (va, vb) = (da, db);
                    } else if mode == 4 {
                        // A floor, also for negative sums.
                        (va, vb) = ((va + da) >> 1, (vb + db) >> 1);
                    }
                    (za, zb) = (zig64(ra), zig64(rb));
                    if za >= P53 || zb >= P53 {
                        return false;
                    }
                } else {
                    let (da, db) = (da as i32, db as i32);
                    let (va32, vb32) = (va as i32, vb as i32);
                    let (ra, rb) = if mode != 0 {
                        (da.wrapping_sub(va32), db.wrapping_sub(vb32))
                    } else {
                        (da, db)
                    };
                    if mode == 1 || (mode == 4 && i == 1) {
                        (va, vb) = (da as i64, db as i64);
                    } else if mode == 4 {
                        va = (va32.wrapping_add(da) >> 1) as i64;
                        vb = (vb32.wrapping_add(db) >> 1) as i64;
                    }
                    (za, zb) = (zig32(ra) as u64, zig32(rb) as u64);
                }
                b.r1.push(za);
                b.r2.push(zb);
            }
            return true;
        }
        let (lat0, lng0) = (ca[at], cb[at]);
        let c2 = if mode == 3 { cos2_int(lat0, prec) } else { 0 };
        let closing = mode == 3 && p.closed && m >= 4;
        let mut slope = Slope::new();
        let mut ortho = Ortho::new(lat0, lng0, c2);
        for i in 1..m {
            let (da, db) = (ca[at + i] - ca[at + i - 1], cb[at + i] - cb[at + i - 1]);
            if wide && (da != da as i32 as i64 || db != db as i32 as i64) {
                return false;
            }
            // In an ordinary string the step is the difference wrapped.
            let (da, db) = (da as i32, db as i32);
            let (z1, z2);
            if i == 1 {
                (z1, z2) = (zig32(da), zig32(db));
                if mode == 3 {
                    ortho.step1(da, db);
                } else {
                    slope.step1(da, db);
                }
            } else if mode != 3 {
                let (big, small) = if slope.sw { (db, da) } else { (da, db) };
                let ev = small.wrapping_sub(slope_mul(big, slope.s));
                let f = if mode == 5 {
                    zig32(big.wrapping_sub(slope.pm)) as u64
                } else {
                    fold7((big ^ slope.g).wrapping_sub(slope.g))
                };
                z1 = f as u32;
                z2 = zig32(ev);
                slope.update(big, small, ev);
            } else if closing && i == m - 1 {
                // The closing corner: what's left to the first point along
                // the next edge, from the point before it.
                let (pa, pb) = ortho.closing(ca[at + i - 1], cb[at + i - 1], m);
                (z1, z2) = (zig32(da.wrapping_sub(pa)), zig32(db.wrapping_sub(pb)));
            } else {
                let (sw, s) = ortho.axis();
                let (big, small) = if sw { (db, da) } else { (da, db) };
                let ev = small.wrapping_sub(slope_mul(big, s));
                (z1, z2) = (zig32(big), zig32(ev));
                ortho.update(da, db, ev);
            }
            b.r1.push(z1 as u64);
            b.r2.push(z2 as u64);
        }
        true
    }

    /// The parameters of the block of `cnt` steps from step `i` of a path of
    /// `n` steps, after `ck1` and `ck2`, into bk1 and bk2, and their bits with
    /// the values they code.
    fn block(&mut self, split: bool, closing: bool, n: usize, i: usize, cnt: usize, ck1: i32, ck2: i32) -> i64 {
        let b = &self.e.canon;
        if !split {
            self.bv[..cnt].copy_from_slice(&b.r1[i..i + cnt]);
            self.bv[cnt..2 * cnt].copy_from_slice(&b.r2[i..i + cnt]);
            let (k, bits) = best_k(&self.bv[..2 * cnt], ck1, self.kmax, self.far, 0);
            self.bk1 = k;
            self.bk2 = k;
            return bits;
        }
        let (mut n1, mut n2) = (0, 0);
        for j in i..i + cnt {
            if j == 0 {
                self.bv[n1] = b.r1[0];
                self.bv[n1 + 1] = b.r2[0];
                n1 += 2;
            } else if closing && j == n - 1 {
                self.bw[n2] = b.r1[j];
                self.bw[n2 + 1] = b.r2[j];
                n2 += 2;
            } else {
                self.bv[n1] = b.r1[j];
                self.bw[n2] = b.r2[j];
                n1 += 1;
                n2 += 1;
            }
        }
        let mut bits = 0;
        (self.bk1, self.bk2) = (NONE, NONE);
        if n1 > 0 {
            let (k, c) = best_k(&self.bv[..n1], ck1, KMAX, 13, 1);
            self.bk1 = k;
            bits += c;
        }
        if n2 > 0 {
            let (k, c) = best_k(&self.bw[..n2], ck2, KMAX, 13, 2);
            self.bk2 = k;
            bits += c;
        }
        bits
    }

    /// The mode of the geometry whose paths are `from..to`: the cheapest,
    /// and the lowest of those, with the parameters carried into it. 0 when
    /// it has no step to predict. The sums are 64-bit: for a long geometry
    /// in a mode that doesn't suit it they pass 2^32.
    fn pick_mode(&mut self, from: usize, to: usize) -> u32 {
        if !self.e.canon.paths[from..to].iter().any(|p| p.m > 1) {
            return 0;
        }
        let (mut best, mut bm) = (i64::MAX, 0);
        'modes: for md in 0..6u32 {
            let split = matches!(md, 2 | 3 | 5);
            let mut c = MODE_LEN[md as usize] as i64;
            let (mut ck1, mut ck2) = (self.k1, self.k2);
            for t in from..to {
                let p = self.e.canon.paths[t];
                if p.m < 2 {
                    continue;
                }
                if !self.resid(p, md) {
                    continue 'modes;
                }
                let n = p.m - 1;
                let closing = md == 3 && p.closed && p.m >= 4;
                let mut i = 0;
                while i < n {
                    c += self.block(split, closing, n, i, (n - i).min(BLOCK), ck1, ck2);
                    if self.bk1 != NONE {
                        ck1 = self.bk1.max(0);
                    }
                    if split && self.bk2 != NONE {
                        ck2 = self.bk2.max(0);
                    }
                    i += BLOCK;
                }
                // Bits only add up, and a tie goes to the lower mode, so a
                // mode that has reached the best so far can't win.
                if c >= best {
                    continue 'modes;
                }
            }
            if c < best {
                best = c;
                bm = md;
            }
        }
        bm
    }

    // ------------------------------------------------------------ writing

    #[inline]
    fn put(&mut self, n: u32, v: u64) {
        self.e.w.put(n, v);
    }

    fn put_count(&mut self, n: usize) {
        if n as u64 > MAXN {
            self.e.too_many = true;
            return;
        }
        let v = n as u64 + 8;
        self.put(2 * bitlen64(v) - 4, v);
    }

    fn put_sized(&mut self, z: u64) {
        let n = bitlen64(z);
        self.put(6, n as u64);
        self.put(n, z);
    }

    /// A Rice-T6 value, or a pair: the classes, the fields, then the extra
    /// parts (SPEC.md section 8.4).
    fn put_rice(&mut self, z1: u64, z2: u64, k1: i32, k2: i32, pair: bool) {
        let (q1, q2) = (z1 >> k1, z2 >> k2);
        let (c1, n1, e1) = class_of(q1);
        let (c2, n2, e2) = class_of(q2);
        let w = &mut self.e.w;
        w.put_unary(c1);
        if pair {
            w.put_unary(c2);
        }
        w.put(k1 as u32, z1 & ((1u64 << k1) - 1));
        if pair {
            w.put(k2 as u32, z2 & ((1u64 << k2) - 1));
        }
        w.put(n1, e1);
        if pair {
            w.put(n2, e2);
        }
    }

    fn put_pos(&mut self, i: usize) {
        let b = &self.e.canon;
        let (a, bb) = (b.ca[i], b.cb[i]);
        let x = [b.ce[0][i], b.ce[1][i]];
        if !self.started {
            self.started = true;
            if self.wide {
                self.put_sized(zig64(a));
                self.put_sized(zig64(bb));
            } else {
                self.e.put_trunc_anchor(a, bb, self.prec);
            }
        } else {
            let (za, zb) = if self.wide {
                (zig64(a - self.lat), zig64(bb - self.lng))
            } else {
                (
                    zig32((a - self.lat) as i32) as u64,
                    zig32((bb - self.lng) as i32) as u64,
                )
            };
            let l = bitlen64(za).max(bitlen64(zb));
            if l == 0 {
                self.put(1, 0);
            } else {
                self.put(1, 1);
                self.put(self.width, l as u64 - 1);
                self.put(l, za);
                self.put(l, zb);
            }
        }
        self.lat = a;
        self.lng = bb;
        for d in 0..self.nx {
            self.put_sized(zig64(x[d] - self.xv[d]));
            self.xv[d] = x[d];
        }
    }

    fn put_path(&mut self, t: usize, mode: u32) {
        let p = self.e.canon.paths[t];
        if p.kind == Kind::Line || (p.kind == Kind::Ring && self.open) {
            self.put(1, p.closed as u64);
        }
        self.put_count(p.m);
        if p.m == 0 {
            return;
        }
        self.put_pos(p.at);
        let n = p.m - 1;
        let split = matches!(mode, 2 | 3 | 5);
        let closing = mode == 3 && p.closed && p.m >= 4;
        let mut ve = [0i64; 2];
        if n > 0 {
            // The mode was picked among those that can write the path.
            self.resid(p, mode);
        }
        let mut i = 0;
        while i < n {
            let cnt = (n - i).min(BLOCK);
            self.block(split, closing, n, i, cnt, self.k1, self.k2);
            let (a, bk) = (self.bk1, self.bk2);
            let r1 = core::mem::take(&mut self.e.canon.r1);
            let r2 = core::mem::take(&mut self.e.canon.r2);
            if !split {
                put_param(&mut self.e.w, a, self.k1, self.width);
                self.k1 = a.max(0);
                if a == -1 {
                    let mut mask = 0u64;
                    for j in i..i + cnt {
                        mask = mask << 1 | (r1[j] != 0 || r2[j] != 0) as u64;
                    }
                    self.put(cnt as u32, mask);
                    for j in i..i + cnt {
                        let (u, v) = (r1[j], r2[j]);
                        if u != 0 || v != 0 {
                            self.put_rice(u, if u == 0 { v - 1 } else { v }, 0, 0, true);
                        }
                    }
                } else if a >= 0 {
                    for j in i..i + cnt {
                        self.put_rice(r1[j], r2[j], a, a, true);
                    }
                }
            } else {
                if a != NONE {
                    put_param(&mut self.e.w, a, self.k1, 5);
                    self.k1 = a;
                }
                if bk != NONE {
                    put_param(&mut self.e.w, bk, self.k2, 5);
                    self.k2 = bk.max(0);
                }
                for j in i..i + cnt {
                    if j == 0 {
                        self.put_rice(r1[0], r2[0], a, a, true);
                    } else if closing && j == n - 1 {
                        if bk >= 0 {
                            self.put_rice(r1[j], r2[j], bk, bk, true);
                        }
                    } else if bk < 0 {
                        self.put_rice(r1[j], 0, a, 0, false);
                    } else {
                        self.put_rice(r1[j], r2[j], a, bk, true);
                    }
                }
            }
            self.e.canon.r1 = r1;
            self.e.canon.r2 = r2;
            for d in 0..self.nx {
                let e = &self.e.canon.ce[d];
                for j in 0..cnt {
                    let x = p.at + 1 + i + j;
                    let dv = e[x] - e[x - 1];
                    self.bv[j] = zig64(if self.xpred[d] { dv - ve[d] } else { dv });
                    ve[d] = dv;
                }
                let (ek, _) = best_k(&self.bv[..cnt], self.xk[d], KWIDE, 14, 2);
                put_param(&mut self.e.w, ek, self.xk[d], 6);
                self.xk[d] = ek.max(0);
                if ek >= 0 {
                    for j in 0..cnt {
                        self.put_rice(self.bv[j], 0, ek, 0, false);
                    }
                }
            }
            i += BLOCK;
        }
        let b = &self.e.canon;
        let e = p.at + n;
        self.lat = b.ca[e];
        self.lng = b.cb[e];
        self.xv = [b.ce[0][e], b.ce[1][e]];
    }

    fn put_mode(&mut self, m: u32) {
        self.put(MODE_LEN[m as usize], MODE_VAL[m as usize]);
    }

    fn put_rings(&mut self, n: usize, mode: u32) {
        if n == 1 {
            self.put(1, 1);
        } else {
            self.put(1, 0);
            self.put_count(n);
        }
        for _ in 0..n {
            let t = self.path_at;
            self.path_at += 1;
            self.put_path(t, mode);
        }
    }

    fn put_node<'a, S: Source<'a>>(&mut self, g: S, line: bool) {
        let from = self.path_at;
        let ty = if line { GeometryType::LineString } else { g.ty() };
        match ty {
            GeometryType::Point => {
                let has = g.point().is_some();
                self.put(1, has as u64);
                if has {
                    let at = self.e.canon.points[self.point_at];
                    self.point_at += 1;
                    self.put_pos(at);
                }
            }
            GeometryType::GeometryCollection => {
                self.put_count(g.len());
                for i in 0..g.len() {
                    let m = g.member(i);
                    self.put(3, m.ty() as u64);
                    self.put_node(m, false);
                }
            }
            GeometryType::LineString | GeometryType::MultiPoint => {
                let md = self.pick_mode(from, from + 1);
                self.put_mode(md);
                self.path_at += 1;
                self.put_path(from, md);
            }
            GeometryType::MultiLineString => {
                let n = g.len();
                let md = self.pick_mode(from, from + n);
                self.put_mode(md);
                self.put_count(n);
                for t in from..from + n {
                    self.put_path(t, md);
                }
                self.path_at += n;
            }
            GeometryType::Polygon => {
                let n = g.len();
                let md = self.pick_mode(from, from + n);
                self.put_mode(md);
                self.put_rings(n, md);
            }
            GeometryType::MultiPolygon => {
                let n = g.len();
                let total: usize = (0..n).map(|i| g.rings(i)).sum();
                let md = self.pick_mode(from, from + total);
                self.put_mode(md);
                self.put_count(n);
                for i in 0..n {
                    self.put_rings(g.rings(i), md);
                }
            }
        }
    }
}

#[inline(always)]
fn slope_mul(x: i32, s: i32) -> i32 {
    x.wrapping_mul(s).wrapping_add(2048) >> 12
}

/// The canonical string of `g`, or with `line` of those `[lat, lng]` points
/// as a LineString (and `g` isn't read), appended to `out`.
pub(crate) fn encode<'a, S: Source<'a>>(
    e: &mut Enc,
    g: S,
    line: Option<Seq<'a>>,
    o: &Opts,
    out: &mut String,
) -> Result<(), Error> {
    {
        let b = &mut e.canon;
        b.ca.clear();
        b.cb.clear();
        b.ce[0].clear();
        b.ce[1].clear();
        b.paths.clear();
        b.points.clear();
    }
    e.too_many = false;
    let (la, lo) = if line.is_some() { (0, 1) } else { (1, 0) };
    let mut c = Canon {
        e,
        prec: o.prec,
        f: POW[o.prec],
        xf: [POW[o.zp], POW[o.mp]],
        la,
        lo,
        dims: 0,
        big: false,
        open: false,
        wide: false,
        nx: 0,
        width: 5,
        kmax: KMAX,
        far: 13,
        xpred: [false; 2],
        started: false,
        lat: 0,
        lng: 0,
        k1: KI[o.prec],
        k2: 0,
        xv: [0; 2],
        xk: [0; 2],
        path_at: 0,
        point_at: 0,
        bk1: 0,
        bk2: 0,
        bv: [0; 34],
        bw: [0; 34],
    };
    match line {
        Some(seq) => c.path(seq, Kind::Line)?,
        None => c.prep(g, 0)?,
    }
    let nx = c.dims.saturating_sub(2);
    // Wide exactly when the string can't be ordinary: the precision, an
    // integer outside 32 bits, or a first position with no code.
    let fi = POW_I[o.prec];
    let off_globe = {
        let b = &c.e.canon;
        !b.ca.is_empty() && (b.ca[0].abs() > 90 * fi || b.cb[0].abs() > 180 * fi)
    };
    let wide = o.prec > 7 || c.big || off_globe;
    c.wide = wide;
    c.nx = nx;
    c.width = if wide { 6 } else { 5 };
    c.kmax = if wide { KWIDE } else { KMAX };
    c.far = 8 + c.width as i64;

    // An extra coordinate takes second differences when their bit lengths
    // add up to less, over every path of the string.
    for d in 0..nx {
        let (mut c0, mut c1, mut fits) = (0i64, 0i64, true);
        let b = &c.e.canon;
        for p in &b.paths {
            let mut pv = 0i64;
            for i in p.at + 1..p.at + p.m {
                let dv = b.ce[d][i] - b.ce[d][i - 1];
                let z = zig64(dv - pv);
                c0 += bitlen(zig64(dv));
                c1 += bitlen(z);
                if z >= P53 {
                    fits = false;
                }
                pv = dv;
            }
        }
        c.xpred[d] = fits && c1 < c0;
    }

    let ty = if line.is_some() { 1 } else { g.ty() as u32 };
    let opts =
        (wide as u32) << 5 | (c.open as u32) << 4 | if nx > 0 { 8 } else { 0 } | if nx > 1 { 4 } else { 0 } | o.check;
    let (xp0, xp1) = (c.xpred[0] as u32, c.xpred[1] as u32);
    c.e.put_header(ty, o.prec, opts, o.zp, xp0, o.mp, xp1);
    c.put_node(g, line.is_some());
    if c.e.too_many {
        return Err(Error::CountTooLarge);
    }
    let start = out.len();
    c.e.w.write_text(out);
    push_check(out, start, o.check);
    // Let a huge input's buffers go.
    let b = &mut c.e.canon;
    if b.ca.capacity() > 1 << 20 {
        *b = CanonBufs::default();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// best_k with its pruning chooses what costing every candidate does.
    #[test]
    fn best_k_prunes_nothing_that_could_win() {
        let full = |v: &[u64], pk: i32, kmax: i32, far: i64, kind: u32| {
            let mut cands: Vec<(i64, i32)> = Vec::new();
            let all_zero = v.iter().all(|&x| x == 0);
            if all_zero && kind != 1 {
                let k = if kind == 0 { -2 } else { -1 };
                cands.push((pbits(k, pk, far), k));
            }
            if !all_zero && kind == 0 {
                let cnt = v.len() / 2;
                let mut c = pbits(-1, pk, far) + cnt as i64;
                for i in 0..cnt {
                    let (a, b) = (v[i], v[cnt + i]);
                    if a != 0 || b != 0 {
                        c += cost(a, 0) + cost(if a == 0 { b - 1 } else { b }, 0);
                    }
                }
                cands.push((c, -1));
            }
            for k in 0..=kmax {
                cands.push((pbits(k, pk, far) + v.iter().map(|&x| cost(x, k)).sum::<i64>(), k));
            }
            cands.into_iter().min().map(|(c, k)| (k, c)).unwrap()
        };
        let mut r: u64 = 0x2545_f491_4f6c_dd1d;
        let mut next = || {
            r ^= r << 13;
            r ^= r >> 7;
            r ^= r << 17;
            r
        };
        for _ in 0..200_000 {
            let kind = (next() % 3) as u32;
            let n = 1 + (next() % 32) as usize;
            let n = if kind == 0 { n & !1 } else { n }.max(if kind == 0 { 2 } else { 1 });
            let bits = next() % 54;
            let zeros = next() % 4;
            let v: Vec<u64> = (0..n)
                .map(|_| {
                    if next() % 4 < zeros {
                        0
                    } else {
                        next() & ((1u64 << bits).wrapping_sub(1)) & (P53 - 1)
                    }
                })
                .collect();
            let (kmax, far) = if next() % 2 == 0 { (KMAX, 13) } else { (KWIDE, 14) };
            let v: Vec<u64> = if kmax == KMAX {
                v.iter().map(|&x| x & 0xffff_ffff).collect()
            } else {
                v
            };
            let pk = (next() % (kmax as u64 + 1)) as i32;
            assert_eq!(
                best_k(&v, pk, kmax, far, kind),
                full(&v, pk, kmax, far, kind),
                "{v:?} pk {pk} kind {kind}"
            );
        }
    }

    #[test]
    fn fold7_unfolds() {
        let unfold = |z: u32| -> i32 {
            if z & 7 == 7 {
                !((z >> 3) as i32)
            } else {
                z.wrapping_sub(z >> 3) as i32
            }
        };
        for u in [
            0,
            1,
            6,
            7,
            8,
            -1,
            -2,
            -(1 << 29),
            -(1 << 29) - 1,
            i32::MIN,
            i32::MAX,
            123_456_789,
            -987_654_321,
        ] {
            let z = fold7(u);
            assert!(z < 1 << 32, "{u}");
            assert_eq!(unfold(z as u32), u, "{u}");
        }
    }
}
