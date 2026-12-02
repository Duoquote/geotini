//! slowEncode of src/js/src/geotini.js: the general exact encoder, used for
//! wide strings, Z and M, precisions above 7 and anything the fast paths
//! turn down. It also validates the input and reports what's wrong with it.

use crate::encode::{class_of, Enc, Opts};
use crate::geometry::GeometryType;
use crate::source::{Seq, Source};
use crate::tables::*;
use crate::text::push_checksum;
use crate::Error;

const MODE_LEN: [u32; 6] = [2, 2, 2, 3, 4, 4];
const MODE_VAL: [u64; 6] = [0, 1, 2, 6, 14, 15];
const P53: u64 = 1 << 53;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Line,
    Ring,
    Points,
    /// A Point's position: not a path, and not part of the Z/M predictor test.
    Point,
}

#[derive(Clone, Copy)]
struct Entry {
    kind: Kind,
    start: usize,
    m: usize,
    closed: bool,
}

#[derive(Clone, Copy)]
struct Block {
    at: usize,
    cnt: usize,
    k: i32,
}

/// Buffers kept between calls.
#[derive(Default)]
pub(crate) struct SlowBufs {
    /// Quantized values, `dims` per position: lat, lng, then Z and M.
    q: Vec<i64>,
    entries: Vec<Entry>,
    blocks: Vec<Block>,
    zs: Vec<u64>,
    ex: Vec<u64>,
}

/// Rounds half away from zero, like `x < 0 ? -Math.round(-x * sc) : Math.round(x * sc)`.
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

#[inline]
fn cost_big(z: u64, k: i32) -> i64 {
    let q = z >> k;
    if q < 6 {
        q as i64 + 1 + k as i64
    } else {
        2 * (bitlen(q - 2) - 1) + 5 + k as i64
    }
}

/// bestKBig: the cheapest Rice parameter by exact cost, the smaller on a tie.
fn best_k_big(vals: &[u64], pk: i32, kmax: i32, far: i64, is_paired: bool, allow_zero_minor: bool) -> (i32, i64) {
    let n = vals.len();
    let all_zero = vals.iter().all(|&v| v == 0);
    let mut best = i64::MAX;
    let mut bk = 0;
    let pk64 = pk as i64;
    if all_zero {
        if allow_zero_minor && pk <= 3 {
            best = 2 * (pk64 + 1);
            bk = -1;
        }
        if is_paired && pk <= 2 {
            let c = 2 * (pk64 + 2);
            if c < best {
                best = c;
                bk = -2;
            }
        }
    }
    if is_paired && !all_zero && pk <= 2 {
        let cnt = n >> 1;
        let mut c = 2 * (pk64 + 1) + cnt as i64;
        for i in 0..cnt {
            let (a, b) = (vals[i], vals[cnt + i]);
            if a != 0 || b != 0 {
                c += cost_big(a, 0) + cost_big(if a == 0 { b - 1 } else { b }, 0);
            }
        }
        if c < best {
            best = c;
            bk = -1;
        }
    }
    for k in 0..=kmax {
        // Each value costs at least k + 1 bits and the parameter at least 1:
        // past this point no larger k can win, so stopping changes nothing.
        if 1 + n as i64 * (k as i64 + 1) >= best {
            break;
        }
        let dz = if k < pk { 2 * (pk - k) - 1 } else { 2 * (k - pk) };
        let mut c = if dz < 8 { dz as i64 + 1 } else { far };
        for &v in vals {
            if c >= best {
                break;
            }
            c += cost_big(v, k);
        }
        if c < best {
            best = c;
            bk = k;
        }
    }
    (bk, best)
}

struct Slow<'e> {
    e: &'e mut Enc,
    prec: usize,
    f: f64,
    xf: [f64; 2],
    la: usize,
    lo: usize,
    dims: usize,
    big: i64,
    open: bool,
    // emission
    wide: bool,
    nx: usize,
    width: u32,
    kmax: i32,
    xpred: [bool; 2],
    started: bool,
    lat: i64,
    lng: i64,
    k1: i32,
    xv: [i64; 2],
    xk: [i32; 2],
    cursor: usize,
}

impl Slow<'_> {
    fn prep_pos(&mut self, c: &[f64]) -> Result<(), Error> {
        if self.dims != 0 && self.dims != c.len() {
            return Err(Error::DimensionMismatch);
        }
        self.dims = c.len();
        let q = &mut self.e.slow.q;
        let lat = quant(c[self.la], self.f)?;
        let lng = quant(c[self.lo], self.f)?;
        q.push(lat);
        q.push(lng);
        for x in 2..c.len() {
            q.push(quant(c[x], self.xf[x - 2])?);
        }
        self.big = self.big.max(lat.abs()).max(lng.abs());
        Ok(())
    }

    fn prep_path(&mut self, s: Seq<'_>, kind: Kind) -> Result<(), Error> {
        let n = s.len();
        let start = self.e.slow.q.len().checked_div(self.dims).unwrap_or(0);
        for p in s.data.chunks_exact(s.dim) {
            self.prep_pos(p)?;
        }
        let d = self.dims.max(1);
        let q = &self.e.slow.q;
        let closed = kind != Kind::Points
            && kind != Kind::Point
            && n > 1
            && q[start * d..start * d + d] == q[(start + n - 1) * d..(start + n) * d];
        if kind == Kind::Ring && !closed {
            self.open = true;
        }
        self.e.slow.entries.push(Entry {
            kind,
            start,
            m: n - closed as usize,
            closed,
        });
        Ok(())
    }

    fn prep<'a, S: Source<'a>>(&mut self, g: S, depth: u32) -> Result<(), Error> {
        match g.ty() {
            GeometryType::Point => {
                if let Some(p) = g.point() {
                    self.prep_path(p, Kind::Point)?;
                }
            }
            GeometryType::LineString => self.prep_path(g.seq(), Kind::Line)?,
            GeometryType::MultiPoint => self.prep_path(g.seq(), Kind::Points)?,
            GeometryType::MultiLineString => {
                for i in 0..g.len() {
                    self.prep_path(g.part(i), Kind::Line)?;
                }
            }
            GeometryType::Polygon => {
                for i in 0..g.len() {
                    self.prep_path(g.part(i), Kind::Ring)?;
                }
            }
            GeometryType::MultiPolygon => {
                for i in 0..g.len() {
                    for r in 0..g.rings(i) {
                        self.prep_path(g.ring(i, r), Kind::Ring)?;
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

    fn put_param(&mut self, k: i32, pk: i32, width: u32) {
        let dz = if k < pk { 2 * (pk - k) - 1 } else { 2 * (k - pk) };
        if dz < 8 {
            self.put(dz as u32 + 1, 1);
        } else {
            self.put(8 + width, k as u64);
        }
    }

    fn put_sized(&mut self, z: u64) {
        let n = bitlen64(z);
        self.put(6, n as u64);
        self.put(n, z);
    }

    /// putValsBig: every class, then every field, then every extra part.
    fn put_vals(&mut self, vals: &[(u64, i32)]) {
        for &(z, k) in vals {
            let (c, _, _) = class_of(z >> k);
            self.e.w.put_unary(c);
        }
        for &(z, k) in vals {
            if k > 0 {
                self.put(k as u32, z & ((1u64 << k) - 1));
            }
        }
        for &(z, k) in vals {
            let (_, n, e) = class_of(z >> k);
            self.put(n, e);
        }
    }

    #[inline]
    fn val(&self, pos: usize, x: usize) -> i64 {
        self.e.slow.q[pos * self.dims + x]
    }

    fn put_pos(&mut self, pos: usize) {
        let (qlat, qlng) = (self.val(pos, 0), self.val(pos, 1));
        if !self.started {
            self.started = true;
            if self.wide {
                self.put_sized(zig64(qlat));
                self.put_sized(zig64(qlng));
            } else {
                self.e.put_trunc_anchor(qlat, qlng, self.prec);
            }
        } else {
            let (a, b) = if self.wide {
                (zig64(qlat - self.lat), zig64(qlng - self.lng))
            } else {
                (
                    zig32((qlat - self.lat) as i32) as u64,
                    zig32((qlng - self.lng) as i32) as u64,
                )
            };
            let l = bitlen64(a).max(bitlen64(b));
            if l == 0 {
                self.put(1, 0);
            } else {
                self.put(1, 1);
                self.put(self.width, l as u64 - 1);
                self.put(l, a);
                self.put(l, b);
            }
        }
        self.lat = qlat;
        self.lng = qlng;
        for x in 0..self.nx {
            let v = self.val(pos, 2 + x);
            self.put_sized(zig64(v - self.xv[x]));
            self.xv[x] = v;
        }
    }

    /// plan: the residuals and Rice parameters of a path's blocks for
    /// `mode`, starting from parameter `pk`. None if a wide residual reaches
    /// 2^53. Leaves the blocks in `blocks` and `zs`.
    fn plan(&mut self, p: Entry, mode: u32, mut pk: i32) -> Option<(i64, i32)> {
        let wide = self.wide;
        let dims = self.dims;
        let far = 8 + self.width as i64;
        let kmax = self.kmax;
        let bufs = &mut self.e.slow;
        bufs.blocks.clear();
        bufs.zs.clear();
        let mut bits = 0i64;
        let (mut va, mut vb) = (0i64, 0i64);
        let mut i = 1;
        while i < p.m {
            let cnt = (p.m - i).min(BLOCK);
            let at = bufs.zs.len();
            bufs.zs.resize(at + 2 * cnt, 0);
            for j in 0..cnt {
                let idx = i + j;
                let cur = (p.start + idx) * dims;
                let prev = cur - dims;
                let (mut da, mut db) = (bufs.q[cur] - bufs.q[prev], bufs.q[cur + 1] - bufs.q[prev + 1]);
                let (za, zb);
                if wide {
                    let (ra, rb) = if mode != 0 { (da - va, db - vb) } else { (da, db) };
                    if mode == 1 || (mode == 4 && idx == 1) {
                        va = da;
                        vb = db;
                    } else if mode == 4 {
                        va = (va + da) >> 1;
                        vb = (vb + db) >> 1;
                    }
                    (za, zb) = (zig64(ra), zig64(rb));
                    if za >= P53 || zb >= P53 {
                        return None;
                    }
                } else {
                    da = da as i32 as i64;
                    db = db as i32 as i64;
                    let (d32a, d32b, v32a, v32b) = (da as i32, db as i32, va as i32, vb as i32);
                    let (ra, rb) = if mode != 0 {
                        (d32a.wrapping_sub(v32a), d32b.wrapping_sub(v32b))
                    } else {
                        (d32a, d32b)
                    };
                    if mode == 1 || (mode == 4 && idx == 1) {
                        va = da;
                        vb = db;
                    } else if mode == 4 {
                        va = (v32a.wrapping_add(d32a) >> 1) as i64;
                        vb = (v32b.wrapping_add(d32b) >> 1) as i64;
                    }
                    (za, zb) = (zig32(ra) as u64, zig32(rb) as u64);
                }
                bufs.zs[at + j] = za;
                bufs.zs[at + cnt + j] = zb;
            }
            let (rk, kb) = best_k_big(&bufs.zs[at..at + 2 * cnt], pk, kmax, far, true, false);
            pk = rk.max(0);
            bits += kb;
            bufs.blocks.push(Block { at, cnt, k: rk });
            i += BLOCK;
        }
        Some((bits, pk))
    }

    fn pick_mode(&mut self, first: usize, n: usize) -> u32 {
        let mut best = i64::MAX;
        let mut best_m = 0;
        for m in [0u32, 1, 4] {
            let mut c = MODE_LEN[m as usize] as i64;
            let mut pk = self.k1;
            let mut ok = true;
            for t in first..first + n {
                let p = self.e.slow.entries[t];
                match self.plan(p, m, pk) {
                    Some((bits, k)) => {
                        c += bits;
                        pk = k;
                    }
                    None => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok && c < best {
                best = c;
                best_m = m;
            }
        }
        best_m
    }

    fn emit_path(&mut self, t: usize, mode: u32) {
        let p = self.e.slow.entries[t];
        if p.kind == Kind::Line || (p.kind == Kind::Ring && self.open) {
            self.put(1, p.closed as u64);
        }
        self.put_count(p.m);
        if p.m == 0 {
            return;
        }
        self.put_pos(p.start);
        // The mode was checked by pick_mode, so the plan exists.
        if self.plan(p, mode, self.k1).is_none() {
            return;
        }
        let blocks = core::mem::take(&mut self.e.slow.blocks);
        let zs = core::mem::take(&mut self.e.slow.zs);
        let mut ex = core::mem::take(&mut self.e.slow.ex);
        let mut ve = [0i64; 2];
        for (t, blk) in blocks.iter().enumerate() {
            self.put_param(blk.k, self.k1, self.width);
            self.k1 = blk.k.max(0);
            let (z1, z2) = (
                &zs[blk.at..blk.at + blk.cnt],
                &zs[blk.at + blk.cnt..blk.at + 2 * blk.cnt],
            );
            if blk.k == -1 {
                let mut mask = 0u64;
                for j in 0..blk.cnt {
                    mask = mask << 1 | (z1[j] != 0 || z2[j] != 0) as u64;
                }
                self.put(blk.cnt as u32, mask);
                for j in 0..blk.cnt {
                    let (a, b) = (z1[j], z2[j]);
                    if a != 0 || b != 0 {
                        self.put_vals(&[(a, 0), (if a == 0 { b - 1 } else { b }, 0)]);
                    }
                }
            } else if blk.k >= 0 {
                for j in 0..blk.cnt {
                    self.put_vals(&[(z1[j], blk.k), (z2[j], blk.k)]);
                }
            }
            for x in 0..self.nx {
                ex.clear();
                let from = 1 + t * BLOCK;
                let to = p.m.min(1 + (t + 1) * BLOCK);
                for j in from..to {
                    let cur = self.val(p.start + j, 2 + x);
                    let dv = cur - self.val(p.start + j - 1, 2 + x);
                    let rv = if self.xpred[x] { dv - ve[x] } else { dv };
                    ve[x] = dv;
                    ex.push(zig64(rv));
                    self.xv[x] = cur;
                }
                let (ek, _) = best_k_big(&ex, self.xk[x], KWIDE, 14, false, true);
                self.put_param(ek, self.xk[x], 6);
                self.xk[x] = ek.max(0);
                if ek >= 0 {
                    for &v in &ex {
                        self.put_vals(&[(v, ek)]);
                    }
                }
            }
        }
        self.e.slow.blocks = blocks;
        self.e.slow.zs = zs;
        self.e.slow.ex = ex;
        let last = p.start + p.m - 1;
        self.lat = self.val(last, 0);
        self.lng = self.val(last, 1);
    }

    fn put_mode(&mut self, m: u32) {
        self.put(MODE_LEN[m as usize], MODE_VAL[m as usize]);
    }

    fn rings(&mut self, n: usize, mode: u32) {
        if n == 1 {
            self.put(1, 1);
        } else {
            self.put(1, 0);
            self.put_count(n);
        }
        for _ in 0..n {
            let t = self.cursor;
            self.cursor += 1;
            self.emit_path(t, mode);
        }
    }

    fn emit_body<'a, S: Source<'a>>(&mut self, g: S, line: bool) {
        let c = self.cursor;
        let ty = if line { GeometryType::LineString } else { g.ty() };
        match ty {
            GeometryType::Point => {
                let has = g.point().is_some();
                self.put(1, has as u64);
                if has {
                    let start = self.e.slow.entries[c].start;
                    self.cursor += 1;
                    self.put_pos(start);
                }
            }
            GeometryType::GeometryCollection => {
                self.put_count(g.len());
                for i in 0..g.len() {
                    let m = g.member(i);
                    self.put(3, m.ty() as u64);
                    self.emit_body(m, false);
                }
            }
            GeometryType::LineString | GeometryType::MultiPoint => {
                let m = self.pick_mode(c, 1);
                self.put_mode(m);
                self.cursor += 1;
                self.emit_path(c, m);
            }
            GeometryType::MultiLineString => {
                let n = g.len();
                let m = self.pick_mode(c, n);
                self.put_mode(m);
                self.put_count(n);
                for _ in 0..n {
                    let t = self.cursor;
                    self.cursor += 1;
                    self.emit_path(t, m);
                }
            }
            GeometryType::Polygon => {
                let n = g.len();
                let m = self.pick_mode(c, n);
                self.put_mode(m);
                self.rings(n, m);
            }
            GeometryType::MultiPolygon => {
                let n = g.len();
                let total: usize = (0..n).map(|i| g.rings(i)).sum();
                let m = self.pick_mode(c, total);
                self.put_mode(m);
                self.put_count(n);
                for i in 0..n {
                    self.rings(g.rings(i), m);
                }
            }
        }
    }
}

/// slowEncode. With `line`, encodes those `[lat, lng]` points as a
/// LineString (encodeLine's fallback) and ignores `g`.
pub(crate) fn encode<'a, S: Source<'a>>(
    e: &mut Enc,
    g: S,
    line: Option<Seq<'a>>,
    o: &Opts,
    out: &mut String,
) -> Result<(), Error> {
    e.slow.q.clear();
    e.slow.entries.clear();
    e.too_many = false;
    let (la, lo) = if line.is_some() { (0, 1) } else { (1, 0) };
    let mut s = Slow {
        e,
        prec: o.prec,
        f: POW[o.prec],
        xf: [POW[o.zp], POW[o.mp]],
        la,
        lo,
        dims: 0,
        big: 0,
        open: false,
        wide: false,
        nx: 0,
        width: 5,
        kmax: KMAX,
        xpred: [false; 2],
        started: false,
        lat: 0,
        lng: 0,
        k1: KI[o.prec],
        xv: [0; 2],
        xk: [0; 2],
        cursor: 0,
    };
    match line {
        Some(seq) => s.prep_path(seq, Kind::Line)?,
        None => s.prep(g, 0)?,
    }
    let dims = s.dims.max(2);
    s.dims = dims;
    let nx = dims - 2;
    let f = s.f;
    // The first position of the string, wherever it is.
    let first = (s.e.slow.q.len() >= 2).then(|| (s.e.slow.q[0], s.e.slow.q[1]));
    let wide = o.prec > 7
        || s.big > i32::MAX as i64
        || first.is_some_and(|(a, b)| a.abs() as f64 > 90.0 * f || b.abs() as f64 > 180.0 * f);
    s.wide = wide;
    s.nx = nx;
    s.width = if wide { 6 } else { 5 };
    s.kmax = if wide { KWIDE } else { KMAX };

    for d in 0..nx {
        let (mut c0, mut c1, mut safe) = (0i64, 0i64, true);
        for p in &s.e.slow.entries {
            if p.kind == Kind::Point {
                continue;
            }
            let mut pv = 0i64;
            for i in 1..p.m {
                let dv = s.e.slow.q[(p.start + i) * dims + 2 + d] - s.e.slow.q[(p.start + i - 1) * dims + 2 + d];
                let d2 = dv - pv;
                pv = dv;
                c0 += bitlen(zig64(dv));
                if zig64(d2) >= P53 {
                    safe = false;
                }
                c1 += bitlen(zig64(d2));
            }
        }
        s.xpred[d] = safe && c1 < c0;
    }

    let ty = if line.is_some() { 1 } else { g.ty() as u32 };
    let opts = (wide as u32) << 5
        | (s.open as u32) << 4
        | if nx > 0 { 8 } else { 0 }
        | if nx > 1 { 4 } else { 0 }
        | if o.checksum { 2 } else { 0 };
    let (xp0, xp1) = (s.xpred[0] as u32, s.xpred[1] as u32);
    s.e.put_header(ty, o.prec, opts, o.zp, xp0, o.mp, xp1);
    s.emit_body(g, line.is_some());
    if s.e.too_many {
        return Err(Error::CountTooLarge);
    }
    let start = out.len();
    s.e.w.write_text(out);
    if o.checksum {
        push_checksum(out, start);
    }
    Ok(())
}
