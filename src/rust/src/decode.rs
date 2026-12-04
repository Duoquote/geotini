//! The decoder, written from SPEC.md.
//!
//! Errors follow the spec's rule of a decoder that reads one bit at a time:
//! the first rule broken, in reading order, gives the code, and a read past
//! the end is `TRUNCATED`. This decoder reads up to 64 bits at once from a
//! zero-padded buffer instead, and gets the same codes by tracking the bit
//! position at which each rule is broken: a rule broken at a position past
//! the end means a one-bit-at-a-time reader would have run out first.

use crate::geometry::{Coords, Dim, Geometry, GeometryType, Position};
use crate::tables::*;
use crate::text::{crc32c, decode_bits, DECODE, SLACK};
use crate::{Checksum, DecodeOptions, Error};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Kind {
    Line,
    Ring,
    Points,
}

/// What the header says.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Header {
    pub ty: u32,
    pub prec: u8,
    pub zp: Option<u8>,
    pub mp: Option<u8>,
    pub check: Checksum,
}

pub(crate) struct Dec<'a> {
    buf: &'a [u8],
    pos: usize,
    end: usize,
    wide: bool,
    open: bool,
    prec: usize,
    f: f64,
    nx: usize,
    xf: [f64; 2],
    xpred: [bool; 2],
    xv: [i64; 2],
    xk: [i32; 2],
    started: bool,
    lat: i64,
    lng: i64,
    k1: i32,
    k2: i32,
    /// Output order: `[lng, lat]` when true, `[lat, lng]` for lines.
    geo: bool,
    /// What the end checks of SPEC.md section 13 ask about: the six option
    /// bits of an extended header (0 for a short one), the steps of every
    /// path so far, whether a ring was open, and whether a wide string
    /// needed to be wide. `steps` also tells whether a geometry's mode
    /// predicted anything (section 4).
    opts: u32,
    steps: u64,
    opened: bool,
    big: bool,
    /// maxPositions (SPEC.md section 14): whether this string is counted,
    /// and what's left. A string of at most maxPositions / 24 characters
    /// can't hold more, so it isn't counted.
    counted: bool,
    left: u64,
    /// The most padding bits after the geometry: 5 in a string, 7 in a
    /// binary value (SPEC.md sections 13 and 23.3).
    pad: usize,
}

/// The most elements a container count reserves up front. The bounds rule
/// lets a refused string pass a count at every level at once (32 nested
/// collections of 1.5 million members each in a megabyte, before any member
/// is read), so a count only sizes the first part, and the vector grows with
/// the members that are really there.
const RESERVE_PARTS: usize = 1 << 10;
/// The same for the positions of a path: 1 MB of 2D doubles.
const RESERVE_POINTS: usize = 1 << 16;

#[inline(always)]
fn reserve(n: u64) -> usize {
    (n as usize).min(RESERVE_PARTS)
}

#[inline(always)]
fn take(w: u64, n: u32) -> u64 {
    (w >> 1) >> (63 - n)
}

/// The 64 bits at bit `pos`, at least 57 of them valid; zeros past the
/// buffer.
#[inline(always)]
fn peek_at(buf: &[u8], pos: usize) -> u64 {
    match buf.get(pos >> 3..).and_then(|s| s.first_chunk::<8>()) {
        Some(b) => u64::from_be_bytes(*b) << (pos & 7),
        None => peek_tail(buf, pos),
    }
}

#[cold]
#[inline(never)]
fn peek_tail(buf: &[u8], pos: usize) -> u64 {
    let i = pos >> 3;
    let mut b = [0u8; 8];
    for (k, x) in b.iter_mut().enumerate() {
        if let Some(&v) = buf.get(i.wrapping_add(k)) {
            *x = v;
        }
    }
    u64::from_be_bytes(b) << (pos & 7)
}

/// Like [`pair_fast`] with `k1 = k2 = k`, for a bit buffer whose top `have`
/// bits are valid: None unless the whole pair lies within them.
#[inline(always)]
fn pair_have(bits: u64, k: u32, have: u32) -> Option<(u32, u32, u32)> {
    let c1 = bits.leading_zeros();
    if c1 >= 6 {
        return None;
    }
    let c2 = (bits << (c1 + 1)).leading_zeros();
    let used = c1 + c2 + 2 + 2 * k;
    if c2 >= 6 || used > have {
        return None;
    }
    let rest = bits << (c1 + c2 + 2);
    Some((
        (c1 << k) | take(rest, k) as u32,
        (c2 << k) | take(rest << k, k) as u32,
        used,
    ))
}

/// A Rice-T6 pair with maxBits 32 whose classes are both below 6 and whose
/// fields fit the same 64-bit load: (z1, z2, bits used). None otherwise,
/// for the general reader.
#[inline(always)]
fn pair_fast(w: u64, k1: u32, k2: u32) -> Option<(u32, u32, u32)> {
    let c1 = w.leading_zeros();
    if c1 >= 6 {
        return None;
    }
    let c2 = (w << (c1 + 1)).leading_zeros();
    let used = c1 + c2 + 2;
    if c2 >= 6 || used + k1 + k2 > 57 {
        return None;
    }
    let rest = w << used;
    Some((
        (c1 << k1) | take(rest, k1) as u32,
        (c2 << k2) | take(rest << k1, k2) as u32,
        used + k1 + k2,
    ))
}

impl<'a> Dec<'a> {
    // ------------------------------------------------------------ bits

    #[inline(always)]
    fn peek(&self, pos: usize) -> u64 {
        peek_at(self.buf, pos)
    }

    /// Reads `n <= 57` bits.
    #[inline(always)]
    fn read(&mut self, n: u32) -> u64 {
        let v = take(self.peek(self.pos), n);
        self.pos += n as usize;
        v
    }

    #[inline(always)]
    fn bit(&mut self) -> bool {
        self.read(1) != 0
    }

    /// The error for a rule broken once `at` bits have been read.
    #[cold]
    fn fail(&self, code: Error, at: usize) -> Error {
        if at > self.end {
            Error::Truncated
        } else {
            code
        }
    }

    #[inline(always)]
    fn left(&self) -> i64 {
        self.end as i64 - self.pos as i64
    }

    // ------------------------------------------------------------ fields

    /// An Exp-Golomb count of order 3 (section 5).
    fn count(&mut self) -> Result<u64, Error> {
        let w = self.peek(self.pos);
        let z = w.leading_zeros();
        if z > 23 {
            return Err(self.fail(Error::CountTooLarge, self.pos + 24));
        }
        let v = take(w << (z + 1), z + 3);
        self.pos += 2 * z as usize + 4;
        Ok((1u64 << (z + 3)) + v - 8)
    }

    /// A container count with the bounds rule (section 15).
    pub(crate) fn container_count(&mut self) -> Result<u64, Error> {
        let n = self.count()?;
        if (n as i64) * 4 > self.left() {
            return Err(Error::Truncated);
        }
        Ok(n)
    }

    pub(crate) fn mode(&mut self) -> Result<u32, Error> {
        let w = self.peek(self.pos);
        let (m, len) = match w >> 60 {
            0..=3 => (0, 2),
            4..=7 => (1, 2),
            8..=11 => (2, 2),
            12 | 13 => (3, 3),
            14 => (4, 4),
            _ => (5, 4),
        };
        self.pos += len;
        Ok(m)
    }

    /// Counts `n` against maxPositions. A count past the end of the string
    /// is never reached by a decoder that reads one bit at a time: that one
    /// stopped at TRUNCATED first.
    #[inline(always)]
    fn hold(&mut self, n: u64) -> Result<(), Error> {
        if self.counted {
            return self.hold_counted(n);
        }
        Ok(())
    }

    #[cold]
    #[inline(never)]
    fn hold_counted(&mut self, n: u64) -> Result<(), Error> {
        if self.pos > self.end {
            return Err(Error::Truncated);
        }
        if n > self.left {
            return Err(Error::LimitExceeded);
        }
        self.left -= n;
        Ok(())
    }

    /// Where a geometry begins: the string's own one, or a collection member
    /// once its type is known.
    #[inline]
    pub(crate) fn begin(&mut self) -> Result<(), Error> {
        self.hold(1)
    }

    /// A mode that predicted nothing must be 0 (SPEC.md section 4): checked
    /// once the geometry has been read, `steps` being the count before it.
    #[inline]
    pub(crate) fn mode_used(&self, mode: u32, steps: u64) -> Result<(), Error> {
        if mode != 0 && self.steps == steps {
            return Err(self.fail(Error::NonCanonical, self.pos));
        }
        Ok(())
    }

    /// A Rice parameter (section 8.1).
    #[inline(always)]
    fn param(&mut self, prev: i32, width: u32, kmax: i32, min: i32) -> Result<i32, Error> {
        let w = self.peek(self.pos);
        let z = w.leading_zeros();
        let k;
        if z < 8 {
            self.pos += z as usize + 1;
            k = prev + unzig32(z);
        } else {
            let t = take(w << 8, width) as i32;
            self.pos += 8 + width as usize;
            // kMax + 1 and kMax + 2 are the negative parameters -1 and -2.
            if t > kmax + 2 {
                return Err(self.fail(Error::OutOfRange, self.pos));
            }
            k = if t > kmax { kmax - t } else { t };
            if zig32(k - prev) < 8 {
                return Err(self.fail(Error::NonCanonical, self.pos));
            }
        }
        if k < min || k > kmax {
            return Err(self.fail(Error::OutOfRange, self.pos));
        }
        Ok(k)
    }

    /// A unary class, refused once the run reaches `limit` zeros.
    #[inline]
    fn unary(&mut self, limit: u32) -> Result<u32, Error> {
        let start = self.pos;
        let mut c = 0u32;
        loop {
            let z = self.peek(self.pos).leading_zeros();
            if z < 56 {
                c += z;
                if c >= limit {
                    return Err(self.fail(Error::OutOfRange, start + limit as usize));
                }
                self.pos += z as usize + 1;
                return Ok(c);
            }
            c += 56;
            self.pos += 56;
            if c >= limit {
                return Err(self.fail(Error::OutOfRange, start + limit as usize));
            }
        }
    }

    /// The quotient for class `c` (section 8.4).
    #[inline]
    fn quotient(&mut self, c: u32, k: u32, max_bits: u32) -> Result<u64, Error> {
        if c < 6 {
            // Too large only when k is within 2 of maxBits (52 with 53
            // bits: classes 2 to 5).
            if k + 3 > max_bits && (c as u64) >> (max_bits - k) != 0 {
                return Err(self.fail(Error::OutOfRange, self.pos));
            }
            return Ok(c as u64);
        }
        // The unary limit keeps n + k below max_bits.
        let n = c - 4;
        let q = (1u64 << n) + self.read(n) + 2;
        if q >> (max_bits - k) != 0 {
            return Err(self.fail(Error::OutOfRange, self.pos));
        }
        Ok(q)
    }

    #[inline(never)]
    fn pair_slow(&mut self, k1: u32, k2: u32, max_bits: u32) -> Result<(u64, u64), Error> {
        let c1 = self.unary(max_bits + 4 - k1)?;
        let c2 = self.unary(max_bits + 4 - k2)?;
        let f1 = self.read(k1);
        let f2 = self.read(k2);
        let q1 = self.quotient(c1, k1, max_bits)?;
        let q2 = self.quotient(c2, k2, max_bits)?;
        Ok((q1 << k1 | f1, q2 << k2 | f2))
    }

    /// A Rice-T6 pair with `maxBits = 32`: both classes and fields come out
    /// of one 64-bit load when they're small, which they almost always are.
    #[inline(always)]
    fn pair32(&mut self, k1: u32, k2: u32) -> Result<(u32, u32), Error> {
        if let Some((z1, z2, used)) = pair_fast(self.peek(self.pos), k1, k2) {
            self.pos += used as usize;
            return Ok((z1, z2));
        }
        let (a, b) = self.pair_slow(k1, k2, 32)?;
        Ok((a as u32, b as u32))
    }

    #[inline]
    fn pair(&mut self, k1: u32, k2: u32, max_bits: u32) -> Result<(u64, u64), Error> {
        if max_bits == 32 {
            let (a, b) = self.pair32(k1, k2)?;
            Ok((a as u64, b as u64))
        } else {
            self.pair_slow(k1, k2, max_bits)
        }
    }

    fn single(&mut self, k: u32, max_bits: u32) -> Result<u64, Error> {
        let c = self.unary(max_bits + 4 - k)?;
        let f = self.read(k);
        let q = self.quotient(c, k, max_bits)?;
        Ok(q << k | f)
    }

    /// A sized number (section 10).
    fn sized(&mut self) -> Result<u64, Error> {
        let n = self.read(6) as u32;
        if n > 53 {
            return Err(self.fail(Error::OutOfRange, self.pos));
        }
        let z = self.read(n);
        if n > 0 && z < 1u64 << (n - 1) {
            return Err(self.fail(Error::NonCanonical, self.pos));
        }
        Ok(z)
    }

    // ------------------------------------------------------------ positions

    fn anchor(&mut self) -> Result<(), Error> {
        let mut val = [0i64; 2];
        for (axis, out) in val.iter_mut().enumerate() {
            let a = ANCHORS[self.prec][axis];
            let v = self.read(a.b) as i64;
            let u = if v < a.t { v } else { 2 * v + self.read(1) as i64 - a.t };
            if u >= a.n {
                return Err(self.fail(Error::OutOfRange, self.pos));
            }
            let mut x = u - a.off;
            if x > a.max {
                x -= a.n;
            }
            if x < -a.max {
                x += a.n;
            }
            *out = x;
        }
        self.lat = val[0];
        self.lng = val[1];
        Ok(())
    }

    /// A position (section 7), left in `lat`, `lng` and `xv`.
    fn position(&mut self) -> Result<(), Error> {
        if !self.started {
            self.started = true;
            if self.wide {
                self.lat = unzig64(self.sized()?);
                self.lng = unzig64(self.sized()?);
                // Off the globe, it has no code in an ordinary string.
                let f = POW_I[self.prec];
                if self.lat.abs() > 90 * f || self.lng.abs() > 180 * f {
                    self.big = true;
                }
            } else {
                self.anchor()?;
            }
        } else if self.bit() {
            let l = self.read(if self.wide { 6 } else { 5 }) as u32 + 1;
            if l > 53 {
                return Err(self.fail(Error::OutOfRange, self.pos));
            }
            let a = self.read(l);
            let b = self.read(l);
            let top = 1u64 << (l - 1);
            if a < top && b < top {
                return Err(self.fail(Error::NonCanonical, self.pos));
            }
            if self.wide {
                self.lat += unzig64(a);
                self.lng += unzig64(b);
            } else {
                self.lat = (self.lat as i32).wrapping_add(unzig32(a as u32)) as i64;
                self.lng = (self.lng as i32).wrapping_add(unzig32(b as u32)) as i64;
            }
        }
        for d in 0..self.nx {
            let z = self.sized()?;
            self.extra_step(d, unzig64(z))?;
        }
        self.check_wide()?;
        if self.wide && self.outside32() {
            self.big = true;
        }
        Ok(())
    }

    #[inline]
    fn extra_step(&mut self, d: usize, v: i64) -> Result<(), Error> {
        self.xv[d] += v;
        if self.xv[d].abs() > LIMIT {
            return Err(self.fail(Error::OutOfRange, self.pos));
        }
        Ok(())
    }

    /// In a wide string, a position's integers must be within 2^50.
    ///
    /// It takes `&self` on purpose. A version that also noted a position
    /// outside 32 bits (`self.big = true`) made Z tracks, which aren't
    /// wide, decode 37% slower; the wide paths keep that in a local and
    /// store it once, through [`Dec::outside32`].
    #[inline(always)]
    fn check_wide(&self) -> Result<(), Error> {
        if self.wide && (self.lat.abs() > LIMIT || self.lng.abs() > LIMIT) {
            return Err(self.fail(Error::OutOfRange, self.pos));
        }
        Ok(())
    }

    /// Whether the position is outside 32 bits, which is what makes a
    /// string need to be wide.
    #[inline(always)]
    fn outside32(&self) -> bool {
        self.lat != self.lat as i32 as i64 || self.lng != self.lng as i32 as i64
    }

    #[inline(always)]
    fn push_point(&self, out: &mut Vec<f64>) {
        let (lat, lng) = (self.lat as f64 / self.f, self.lng as f64 / self.f);
        if self.geo {
            out.extend_from_slice(&[lng, lat]);
        } else {
            out.extend_from_slice(&[lat, lng]);
        }
        for d in 0..self.nx {
            out.push(self.xv[d] as f64 / self.xf[d]);
        }
    }

    // ------------------------------------------------------------ paths

    /// A path (section 6), appended to `out`. Returns the number of
    /// positions written, the closing copy included.
    pub(crate) fn path(&mut self, mode: u32, kind: Kind, out: &mut Vec<f64>) -> Result<usize, Error> {
        // open: the path has a closed bit and it's 0, so it can't end on its
        // first point (SPEC.md section 6).
        let (closed, open) = match kind {
            Kind::Line => {
                let c = self.bit();
                (c, !c)
            }
            Kind::Ring if self.open => {
                let c = self.bit();
                if !c {
                    self.opened = true;
                }
                (c, !c)
            }
            Kind::Ring => (true, false),
            Kind::Points => (false, false),
        };
        let m = self.count()?;
        if m == 0 {
            if closed {
                return Err(self.fail(Error::EmptyClosedPath, self.pos));
            }
            self.hold(1)?;
            return Ok(0);
        }
        let split = matches!(mode, 2 | 3 | 5);
        let left = self.left();
        if (m - 1) as i64 > if split { left } else { 4 * left } {
            return Err(Error::Truncated);
        }
        self.hold(1 + m + closed as u64)?;
        self.steps += m - 1;
        let m = m as usize;
        let dims = 2 + self.nx;
        let first = out.len();
        // Bounded by the bounds rule, but a forged count can still be large,
        // so reserve a part and let the vector grow if the points are real.
        // That's within SPEC.md section 15 for every dimension.
        out.reserve((m + closed as usize).min(RESERVE_POINTS) * dims);
        self.position()?;
        self.push_point(out);
        if m > 1 {
            let (lat0, lng0, xv0) = (self.lat, self.lng, self.xv);
            if split {
                self.path_split(mode, m, closed, out)?;
            } else if self.wide || self.nx > 0 {
                if self.wide {
                    self.path_paired_general::<true>(mode, m, out)?;
                } else {
                    self.path_paired_general::<false>(mode, m, out)?;
                }
            } else {
                match (mode, self.geo) {
                    (0, true) => self.path_paired::<0, true>(m, out)?,
                    (1, true) => self.path_paired::<1, true>(m, out)?,
                    (_, true) => self.path_paired::<4, true>(m, out)?,
                    (0, false) => self.path_paired::<0, false>(m, out)?,
                    (1, false) => self.path_paired::<1, false>(m, out)?,
                    (_, false) => self.path_paired::<4, false>(m, out)?,
                }
            }
            if open && self.lat == lat0 && self.lng == lng0 && self.xv[..self.nx] == xv0[..self.nx] {
                return Err(self.fail(Error::NonCanonical, self.pos));
            }
        }
        if closed {
            out.extend_from_within(first..first + dims);
        }
        Ok(m + closed as usize)
    }

    /// Modes 0, 1 and 4 in an ordinary string without Z or M: the hot loop.
    fn path_paired<const MODE: u32, const GEO: bool>(&mut self, m: usize, out: &mut Vec<f64>) -> Result<(), Error> {
        let f = self.f;
        let (mut a, mut b) = (self.lat as i32, self.lng as i32);
        let (mut va, mut vb) = (0i32, 0i32);
        let mut k1 = self.k1;
        let n = m - 1;
        let mut i = 0;
        // A block's points go to the stack first and into `out` at once:
        // one capacity check per block instead of one per point.
        let mut tmp = [0f64; 2 * BLOCK];
        // The step for residuals (ra, rb) at index idx, into tmp[j].
        macro_rules! step {
            ($ra:expr, $rb:expr, $idx:expr, $j:expr) => {{
                let (ra, rb): (i32, i32) = ($ra, $rb);
                let (da, db) = if MODE == 0 {
                    (ra, rb)
                } else {
                    (va.wrapping_add(ra), vb.wrapping_add(rb))
                };
                if MODE == 1 {
                    va = da;
                    vb = db;
                } else if MODE == 4 {
                    if $idx == 0 {
                        va = da;
                        vb = db;
                    } else {
                        va = va.wrapping_add(da) >> 1;
                        vb = vb.wrapping_add(db) >> 1;
                    }
                }
                a = a.wrapping_add(da);
                b = b.wrapping_add(db);
                let pair = if GEO {
                    [b as f64 / f, a as f64 / f]
                } else {
                    [a as f64 / f, b as f64 / f]
                };
                if let Some(t) = tmp.get_mut(2 * $j..2 * $j + 2) {
                    t.copy_from_slice(&pair);
                }
            }};
        }
        while i < n {
            let cnt = (n - i).min(BLOCK);
            let k = self.param(k1, 5, KMAX, -2)?;
            k1 = k.max(0);
            if k >= 0 {
                let k = k as u32;
                // The hot loop. The next bits wait in a 64-bit buffer that's
                // refilled every few points, so the chain from one point to
                // the next is two bit scans and a shift, not a load. The
                // position lives in a register; the slow path syncs it.
                let buf = self.buf;
                let mut pos = self.pos;
                let (mut bits, mut have) = (0u64, 0u32);
                for j in 0..cnt {
                    if have < 32 {
                        bits = peek_at(buf, pos);
                        have = 64 - (pos & 7) as u32;
                    }
                    let (z1, z2) = if let Some((z1, z2, used)) = pair_have(bits, k, have) {
                        bits <<= used;
                        have -= used;
                        pos += used as usize;
                        (z1, z2)
                    } else {
                        self.pos = pos;
                        let (x, y) = self.pair_slow(k, k, 32)?;
                        pos = self.pos;
                        have = 0;
                        (x as u32, y as u32)
                    };
                    step!(unzig32(z1), unzig32(z2), i + j, j);
                }
                self.pos = pos;
            } else if k == -2 {
                for j in 0..cnt {
                    step!(0, 0, i + j, j);
                }
            } else {
                let mask = self.read(cnt as u32) as u32;
                if mask == 0 {
                    return Err(self.fail(Error::NonCanonical, self.pos));
                }
                for j in 0..cnt {
                    let (mut z1, mut z2) = (0u32, 0u32);
                    if mask >> (cnt - 1 - j) & 1 != 0 {
                        (z1, z2) = self.pair32(0, 0)?;
                        if z1 == 0 {
                            if z2 == u32::MAX {
                                return Err(self.fail(Error::OutOfRange, self.pos));
                            }
                            z2 += 1;
                        }
                    }
                    step!(unzig32(z1), unzig32(z2), i + j, j);
                }
            }
            out.extend_from_slice(&tmp[..2 * cnt]);
            i += cnt;
        }
        self.k1 = k1;
        self.lat = a as i64;
        self.lng = b as i64;
        Ok(())
    }

    /// Modes 0, 1 and 4 in a wide string or with Z and M.
    /// Modes 0, 1 and 4 with Z or M, or in a wide string. WIDE is
    /// `self.wide`, a constant so that Z tracks don't carry the wide
    /// branch: 10% faster than with the test inside the loop.
    fn path_paired_general<const WIDE: bool>(&mut self, mode: u32, m: usize, out: &mut Vec<f64>) -> Result<(), Error> {
        let wide = WIDE;
        let (width, kmax, max_bits) = if wide { (6, KWIDE, 53) } else { (5, KMAX, 32) };
        let max_val = (1u64 << max_bits) - 1;
        let mut big = false;
        let (mut va, mut vb) = (0i64, 0i64);
        let mut ve = [0i64; 2];
        let n = m - 1;
        let mut i = 0;
        while i < n {
            let cnt = (n - i).min(BLOCK);
            let block_start = out.len();
            let k = self.param(self.k1, width, kmax, -2)?;
            self.k1 = k.max(0);
            let mut mask = 0u32;
            if k == -1 {
                mask = self.read(cnt as u32) as u32;
                if mask == 0 {
                    return Err(self.fail(Error::NonCanonical, self.pos));
                }
            }
            for j in 0..cnt {
                let idx = i + j;
                let (mut z1, mut z2) = (0u64, 0u64);
                if k >= 0 {
                    (z1, z2) = self.pair(k as u32, k as u32, max_bits)?;
                } else if k == -1 && mask >> (cnt - 1 - j) & 1 != 0 {
                    (z1, z2) = self.pair(0, 0, max_bits)?;
                    if z1 == 0 {
                        if z2 >= max_val {
                            return Err(self.fail(Error::OutOfRange, self.pos));
                        }
                        z2 += 1;
                    }
                }
                if wide {
                    let (ra, rb) = (unzig64(z1), unzig64(z2));
                    let (da, db) = if mode == 0 { (ra, rb) } else { (va + ra, vb + rb) };
                    if mode == 1 || (mode == 4 && idx == 0) {
                        va = da;
                        vb = db;
                    } else if mode == 4 {
                        va = (va + da) >> 1;
                        vb = (vb + db) >> 1;
                    }
                    self.lat += da;
                    self.lng += db;
                    self.check_wide()?;
                    big |= self.outside32();
                } else {
                    let (ra, rb) = (unzig32(z1 as u32), unzig32(z2 as u32));
                    let (va32, vb32) = (va as i32, vb as i32);
                    let (da, db) = if mode == 0 {
                        (ra, rb)
                    } else {
                        (va32.wrapping_add(ra), vb32.wrapping_add(rb))
                    };
                    if mode == 1 || (mode == 4 && idx == 0) {
                        va = da as i64;
                        vb = db as i64;
                    } else if mode == 4 {
                        va = (va32.wrapping_add(da) >> 1) as i64;
                        vb = (vb32.wrapping_add(db) >> 1) as i64;
                    }
                    self.lat = (self.lat as i32).wrapping_add(da) as i64;
                    self.lng = (self.lng as i32).wrapping_add(db) as i64;
                }
                self.push_point(out);
            }
            self.block_extras(cnt, block_start, &mut ve, out)?;
            i += cnt;
        }
        self.big |= big;
        Ok(())
    }

    /// The extra coordinates of a block's points (section 11).
    fn block_extras(
        &mut self,
        cnt: usize,
        block_start: usize,
        ve: &mut [i64; 2],
        out: &mut [f64],
    ) -> Result<(), Error> {
        let dims = 2 + self.nx;
        for d in 0..self.nx {
            let ke = self.param(self.xk[d], 6, KWIDE, -1)?;
            self.xk[d] = ke.max(0);
            for j in 0..cnt {
                let z = if ke < 0 { 0 } else { self.single(ke as u32, 53)? };
                let rv = unzig64(z);
                let dv = if self.xpred[d] { ve[d] + rv } else { rv };
                ve[d] = dv;
                self.extra_step(d, dv)?;
                if let Some(x) = out.get_mut(block_start + j * dims + 2 + d) {
                    *x = self.xv[d] as f64 / self.xf[d];
                }
            }
        }
        Ok(())
    }

    /// Mode 3 on a closed ring of 4 coded points without Z or M: the
    /// rectangle every building footprint is, so it gets its own path, as in
    /// the JavaScript decoder. Same fields in the same order as path_split.
    fn path_ortho4(&mut self, out: &mut Vec<f64>) -> Result<(), Error> {
        let (lat0, lng0) = (self.lat as i32, self.lng as i32);
        let k1 = self.param(self.k1, 5, KMAX, 0)?;
        self.k1 = k1;
        let k2 = self.param(self.k2, 5, KMAX, -1)?;
        self.k2 = k2.max(0);
        let (z1, z2) = self.pair32(k1 as u32, k1 as u32)?;
        let (da1, db1) = (unzig32(z1), unzig32(z2));
        // Step 2 is predicted along V, the perpendicular of step 1.
        let (mut ua, mut ub) = (da1, db1);
        while abs32(ua) >= 262_144 || abs32(ub) >= 262_144 {
            ua >>= 1;
            ub >>= 1;
        }
        let c2 = cos2_int(lat0 as i64, self.prec);
        let va = (c2.wrapping_mul(ub).wrapping_add(2048) >> 12).wrapping_neg();
        let vb = ua;
        let swv = abs32(vb) >= abs32(va);
        let sv = if swv { div_slope(va, vb) } else { div_slope(vb, va) };
        let (z1, z2) = if k2 < 0 {
            (self.single(k1 as u32, 32)? as u32, 0)
        } else {
            self.pair32(k1 as u32, k2 as u32)?
        };
        let big = unzig32(z1);
        let small = slope_mul(big, sv).wrapping_add(unzig32(z2));
        let (da2, db2) = if swv { (small, big) } else { (big, small) };
        // The corner closes a parallelogram.
        let (mut ea, mut eb) = (0, 0);
        if k2 >= 0 {
            let (z1, z2) = self.pair32(k2 as u32, k2 as u32)?;
            (ea, eb) = (unzig32(z1), unzig32(z2));
        }
        let (lat1, lng1) = (lat0.wrapping_add(da1), lng0.wrapping_add(db1));
        let (lat2, lng2) = (lat1.wrapping_add(da2), lng1.wrapping_add(db2));
        let (lat3, lng3) = (
            lat2.wrapping_add(ea.wrapping_sub(da1)),
            lng2.wrapping_add(eb.wrapping_sub(db1)),
        );
        let f = self.f;
        let p = |lat: i32, lng: i32| (lat as f64 / f, lng as f64 / f);
        let pts = [p(lat1, lng1), p(lat2, lng2), p(lat3, lng3)];
        for (lat, lng) in pts {
            out.extend_from_slice(&if self.geo { [lng, lat] } else { [lat, lng] });
        }
        self.lat = lat3 as i64;
        self.lng = lng3 as i64;
        Ok(())
    }

    /// Modes 2, 3 and 5, Z and M included. Their steps are 32-bit in every
    /// string; a wide string only adds them to the position exactly.
    fn path_split(&mut self, mode: u32, m: usize, closed: bool, out: &mut Vec<f64>) -> Result<(), Error> {
        if mode == 3 && closed && m == 4 && self.nx == 0 && !self.wide {
            return self.path_ortho4(out);
        }
        let n = m - 1;
        let closing_k2 = mode == 3 && closed && m >= 4;
        let mut slope = Slope::new();
        let c2 = if mode == 3 { cos2_int(self.lat, self.prec) } else { 0 };
        let mut ortho = Ortho::new(self.lat, self.lng, c2);
        let mut ve = [0i64; 2];
        // The position in locals: reading it back from self costs Z tracks
        // a third of their decode time.
        let (mut lat, mut lng) = (self.lat, self.lng);
        let wide = self.wide;
        let mut big = false;
        let mut i = 0;
        while i < n {
            let cnt = (n - i).min(BLOCK);
            let block_start = out.len();
            let has_k1 = !(closing_k2 && cnt == 1 && i == n - 1);
            let has_k2 = n > 1;
            let mut k1 = self.k1;
            let mut k2 = self.k2;
            if has_k1 {
                k1 = self.param(self.k1, 5, KMAX, 0)?;
                self.k1 = k1;
            }
            if has_k2 {
                k2 = self.param(self.k2, 5, KMAX, -1)?;
                self.k2 = k2.max(0);
            }
            for idx in i..i + cnt {
                let (da, db);
                if idx == 0 {
                    let (z1, z2) = self.pair32(k1 as u32, k1 as u32)?;
                    (da, db) = (unzig32(z1), unzig32(z2));
                    if mode == 3 {
                        ortho.step1(da, db);
                    } else {
                        slope.step1(da, db);
                    }
                } else if closing_k2 && idx == n - 1 {
                    let (mut ea, mut eb) = (0, 0);
                    if k2 >= 0 {
                        let (z1, z2) = self.pair32(k2 as u32, k2 as u32)?;
                        (ea, eb) = (unzig32(z1), unzig32(z2));
                    }
                    let (pa, pb) = ortho.closing(lat, lng, m);
                    (da, db) = (pa.wrapping_add(ea), pb.wrapping_add(eb));
                } else {
                    let (z1, z2) = if k2 < 0 {
                        (self.single(k1 as u32, 32)? as u32, 0)
                    } else {
                        self.pair32(k1 as u32, k2 as u32)?
                    };
                    let err = unzig32(z2);
                    if mode == 3 {
                        let (sw, s) = ortho.axis();
                        let dm_ = unzig32(z1);
                        let dm = slope_mul(dm_, s).wrapping_add(err);
                        (da, db) = if sw { (dm, dm_) } else { (dm_, dm) };
                        ortho.update(da, db, err);
                    } else {
                        let big = if mode == 5 {
                            slope.pm.wrapping_add(unzig32(z1))
                        } else {
                            let u = if z1 & 7 == 7 {
                                !((z1 >> 3) as i32)
                            } else {
                                z1.wrapping_sub(z1 >> 3) as i32
                            };
                            (u ^ slope.g).wrapping_sub(slope.g)
                        };
                        let small = slope_mul(big, slope.s).wrapping_add(err);
                        (da, db) = if slope.sw { (small, big) } else { (big, small) };
                        slope.update(big, small, err);
                    }
                }
                if wide {
                    lat += da as i64;
                    lng += db as i64;
                    (self.lat, self.lng) = (lat, lng);
                    self.check_wide()?;
                    big |= self.outside32();
                } else {
                    lat = (lat as i32).wrapping_add(da) as i64;
                    lng = (lng as i32).wrapping_add(db) as i64;
                    (self.lat, self.lng) = (lat, lng);
                }
                self.push_point(out);
            }
            if self.nx > 0 {
                self.block_extras(cnt, block_start, &mut ve, out)?;
            }
            i += cnt;
        }
        self.big |= big;
        Ok(())
    }

    // ------------------------------------------------------------ structure

    /// A polygon's ring count. The polygon counts one against maxPositions
    /// before the bit that says whether a count follows.
    fn ring_count(&mut self) -> Result<u64, Error> {
        self.hold(1)?;
        if self.bit() {
            return Ok(1);
        }
        let n = self.container_count()?;
        if n == 1 {
            return Err(self.fail(Error::NonCanonical, self.pos));
        }
        Ok(n)
    }

    pub(crate) fn rings(&mut self, mode: u32, out: &mut Vec<Coords>) -> Result<(), Error> {
        let n = self.ring_count()?;
        out.reserve(reserve(n));
        for _ in 0..n {
            out.push(self.coords(mode, Kind::Ring)?);
        }
        Ok(())
    }

    fn coords(&mut self, mode: u32, kind: Kind) -> Result<Coords, Error> {
        let mut v = Vec::new();
        self.path(mode, kind, &mut v)?;
        Ok(Coords::from_parts_unchecked(self.dim(), v))
    }

    pub(crate) fn dim(&self) -> Dim {
        match self.nx {
            0 => Dim::Xy,
            1 => Dim::Xyz,
            _ => Dim::Xyzm,
        }
    }

    pub(crate) fn point(&mut self) -> Result<Option<Position>, Error> {
        if !self.bit() {
            return Ok(None);
        }
        self.hold(1)?;
        self.position()?;
        let mut v = [0.0; 4];
        v[0] = self.lng as f64 / self.f;
        v[1] = self.lat as f64 / self.f;
        for d in 0..self.nx {
            v[2 + d] = self.xv[d] as f64 / self.xf[d];
        }
        Ok(Position::from_slice(&v[..2 + self.nx]))
    }

    /// The 3-bit type of a collection member, judged and counted. A member
    /// that begins past the end is TRUNCATED here, whether the string is
    /// counted or not. Read on, the zero bits there are an empty Point every
    /// 4 bits: a refused value of 32 nested collections made the decoder
    /// build 84 MB of them before it reached the end.
    fn member_type(&mut self) -> Result<u32, Error> {
        let t = self.read(3) as u32;
        if self.pos > self.end {
            return Err(Error::Truncated);
        }
        if t == 7 {
            return Err(Error::UnsupportedVersion);
        }
        self.begin()?;
        Ok(t)
    }

    /// The body of a geometry of type `ty`, which has been counted already.
    pub(crate) fn body(&mut self, ty: u32, depth: u32) -> Result<Geometry, Error> {
        match ty {
            0 => Ok(Geometry::Point(self.point()?)),
            6 => {
                if depth >= MAX_DEPTH {
                    return Err(self.fail(Error::TooDeep, self.pos));
                }
                let n = self.container_count()?;
                let mut members = Vec::with_capacity(reserve(n));
                for _ in 0..n {
                    let t = self.member_type()?;
                    members.push(self.body(t, depth + 1)?);
                }
                Ok(Geometry::GeometryCollection(members))
            }
            _ => {
                let mode = self.mode()?;
                let steps = self.steps;
                let g = match ty {
                    1 => Geometry::LineString(self.coords(mode, Kind::Line)?),
                    3 => Geometry::MultiPoint(self.coords(mode, Kind::Points)?),
                    2 => {
                        let mut rings = Vec::new();
                        self.rings(mode, &mut rings)?;
                        Geometry::Polygon(rings)
                    }
                    4 => {
                        let n = self.container_count()?;
                        let mut lines = Vec::with_capacity(reserve(n));
                        for _ in 0..n {
                            lines.push(self.coords(mode, Kind::Line)?);
                        }
                        Geometry::MultiLineString(lines)
                    }
                    _ => {
                        let n = self.container_count()?;
                        let mut polys = Vec::with_capacity(reserve(n));
                        for _ in 0..n {
                            let mut rings = Vec::new();
                            self.rings(mode, &mut rings)?;
                            polys.push(rings);
                        }
                        Geometry::MultiPolygon(polys)
                    }
                };
                self.mode_used(mode, steps)?;
                Ok(g)
            }
        }
    }

    /// The end of the string (SPEC.md section 13): an option the string
    /// didn't need is a second spelling of it, then at most 5 zero bits, or
    /// 7 in a binary value (section 23.3).
    pub(crate) fn finish(&self) -> Result<(), Error> {
        if self.pos > self.end {
            return Err(Error::Truncated);
        }
        if self.opts != 0 {
            let pred = self.xpred[0] || self.xpred[1];
            if (self.wide && !self.big)
                || (self.open && !self.opened)
                || (self.nx > 0 && !self.started)
                || (pred && self.steps == 0)
            {
                return Err(Error::NonCanonical);
            }
        }
        let left = self.end - self.pos;
        if left > self.pad || take(self.peek(self.pos), left as u32) != 0 {
            return Err(Error::TrailingData);
        }
        Ok(())
    }

    // ------------------------------------------------------------ ragged output

    /// A Polygon body into `coords`, with the end of each ring in `rings`
    /// counted in positions of `dims` values, the array's dimension.
    pub(crate) fn ragged_rings(
        &mut self,
        mode: u32,
        dims: usize,
        coords: &mut Vec<f64>,
        rings: &mut Vec<i64>,
    ) -> Result<(), Error> {
        let n = self.ring_count()?;
        for _ in 0..n {
            self.path(mode, Kind::Ring, coords)?;
            rings.push((coords.len() / dims) as i64);
        }
        Ok(())
    }

    /// A Point body into `coords`: `nan_empty` NaN values for the empty
    /// point (the array's dimension, or 0 for nothing).
    pub(crate) fn ragged_point(&mut self, coords: &mut Vec<f64>, nan_empty: usize) -> Result<(), Error> {
        if !self.bit() {
            coords.extend(core::iter::repeat(f64::NAN).take(nan_empty));
            return Ok(());
        }
        self.hold(1)?;
        self.position()?;
        self.push_point(coords);
        Ok(())
    }

    // ------------------------------------------------------------ WKB output

    /// `body` written as WKB: the same reads in the same order, so the same
    /// refusals and the same counts against maxPositions. A change to
    /// `body` goes here too; `tests/wkb.rs` compares the two on every
    /// vector. `tmp` holds one path's values at a time.
    pub(crate) fn body_wkb(
        &mut self,
        ty: u32,
        depth: u32,
        top: bool,
        w: &mut crate::wkb::Out<'_>,
        tmp: &mut Vec<f64>,
    ) -> Result<(), Error> {
        // Geotini's type numbers are WKB's minus one.
        w.head(ty + 1, top);
        match ty {
            0 => match self.point()? {
                Some(p) => w.values(p.as_slice()),
                None => w.empty_point(),
            },
            6 => {
                if depth >= MAX_DEPTH {
                    return Err(self.fail(Error::TooDeep, self.pos));
                }
                let n = self.container_count()?;
                wkb_count(w, n)?;
                for _ in 0..n {
                    let t = self.member_type()?;
                    self.body_wkb(t, depth + 1, false, w, tmp)?;
                }
            }
            _ => {
                let mode = self.mode()?;
                let steps = self.steps;
                match ty {
                    1 => self.path_wkb(mode, Kind::Line, w, tmp)?,
                    3 => {
                        tmp.clear();
                        let n = self.path(mode, Kind::Points, tmp)?;
                        wkb_count(w, n as u64)?;
                        let d = w.dim();
                        for p in tmp.chunks_exact(d) {
                            w.head(1, false);
                            w.values(p);
                        }
                    }
                    2 => self.rings_wkb(mode, w, tmp)?,
                    4 => {
                        let n = self.container_count()?;
                        wkb_count(w, n)?;
                        for _ in 0..n {
                            w.head(2, false);
                            self.path_wkb(mode, Kind::Line, w, tmp)?;
                        }
                    }
                    _ => {
                        let n = self.container_count()?;
                        wkb_count(w, n)?;
                        for _ in 0..n {
                            w.head(3, false);
                            self.rings_wkb(mode, w, tmp)?;
                        }
                    }
                }
                self.mode_used(mode, steps)?;
            }
        }
        Ok(())
    }

    fn path_wkb(
        &mut self,
        mode: u32,
        kind: Kind,
        w: &mut crate::wkb::Out<'_>,
        tmp: &mut Vec<f64>,
    ) -> Result<(), Error> {
        tmp.clear();
        let n = self.path(mode, kind, tmp)?;
        wkb_count(w, n as u64)?;
        w.values(tmp);
        Ok(())
    }

    /// `rings` written as WKB.
    fn rings_wkb(&mut self, mode: u32, w: &mut crate::wkb::Out<'_>, tmp: &mut Vec<f64>) -> Result<(), Error> {
        let n = self.ring_count()?;
        wkb_count(w, n)?;
        for _ in 0..n {
            self.path_wkb(mode, Kind::Ring, w, tmp)?;
        }
        Ok(())
    }
}

/// A count into WKB. Never more than 2^27 from a string, which WKB holds.
fn wkb_count(w: &mut crate::wkb::Out<'_>, n: u64) -> Result<(), Error> {
    if usize::try_from(n).is_ok_and(|n| w.count(n)) {
        Ok(())
    } else {
        Err(Error::CountTooLarge)
    }
}

// ---------------------------------------------------------------- split-mode predictors

/// Modes 2 and 5 (section 9.3).
pub(crate) struct Slope {
    pub sw: bool,
    pub s: i32,
    pub g: i32,
    pub pm: i32,
}

impl Slope {
    pub(crate) fn new() -> Self {
        Slope {
            sw: true,
            s: 0,
            g: 0,
            pm: 0,
        }
    }
    pub(crate) fn step1(&mut self, da: i32, db: i32) {
        self.sw = abs32(db) >= abs32(da);
        let (big, small) = if self.sw { (db, da) } else { (da, db) };
        self.s = div_slope(small, big);
        self.pm = big;
        self.g = if big != 0 { big >> 31 } else { 0 };
    }
    pub(crate) fn update(&mut self, big: i32, small: i32, err: i32) {
        self.pm = big;
        if abs32(small) > abs32(big) {
            self.sw = !self.sw;
            self.s = div_slope(big, small);
            self.pm = small;
        } else if err != 0 && big != 0 {
            let mut ds = div_slope(err, big);
            if abs32(big) < 4 {
                ds >>= 1;
            }
            self.s = self.s.wrapping_add(ds);
        }
        if self.pm != 0 {
            self.g = self.pm >> 31;
        }
    }
}

/// Mode 3 (section 9.4).
pub(crate) struct Ortho {
    lat0: i64,
    lng0: i64,
    c2: i32,
    swu: bool,
    su: i32,
    swv: bool,
    sv: i32,
    max_l1: i64,
    next_v: bool,
    da1: i32,
    db1: i32,
}

/// `4096 cos²(lat)` from the table, exactly as SPEC.md section 9.4 defines it.
///
/// A path that doesn't start on the globe gets 4096: its coordinates are
/// taken as planar.
pub(crate) fn cos2_int(lat0: i64, prec: usize) -> i32 {
    let a = lat0.unsigned_abs();
    let d = 90 * POW_I[prec] as u64;
    if a > d {
        return 4096;
    }
    // From here a <= d, and a * 256 needs 128 bits only past precision 12.
    let u = if prec <= 12 {
        (a * 256 / d) as usize
    } else {
        (a as u128 * 256 / d as u128) as usize
    };
    let (i, rem) = (u >> 4, (u & 15) as i32);
    if i >= 16 {
        return 16;
    }
    (COS2[i] * (16 - rem) + COS2[i + 1] * rem + 8) >> 4
}

impl Ortho {
    pub(crate) fn new(lat0: i64, lng0: i64, c2: i32) -> Self {
        Ortho {
            lat0,
            lng0,
            c2,
            swu: false,
            su: 0,
            swv: false,
            sv: 0,
            max_l1: 0,
            next_v: true,
            da1: 0,
            db1: 0,
        }
    }
    fn set_frame(&mut self, mut ua: i32, mut ub: i32) {
        while abs32(ua) >= 262_144 || abs32(ub) >= 262_144 {
            ua >>= 1;
            ub >>= 1;
        }
        let va = (self.c2.wrapping_mul(ub).wrapping_add(2048) >> 12).wrapping_neg();
        let vb = ua;
        if abs32(ub) >= abs32(ua) {
            self.swu = true;
            self.su = div_slope(ua, ub);
        } else {
            self.swu = false;
            self.su = div_slope(ub, ua);
        }
        if abs32(vb) >= abs32(va) {
            self.swv = true;
            self.sv = div_slope(va, vb);
        } else {
            self.swv = false;
            self.sv = div_slope(vb, va);
        }
    }
    pub(crate) fn step1(&mut self, da: i32, db: i32) {
        self.da1 = da;
        self.db1 = db;
        self.set_frame(da, db);
        self.max_l1 = abs32(da) + abs32(db);
        self.next_v = true;
    }
    pub(crate) fn axis(&self) -> (bool, i32) {
        if self.next_v {
            (self.swv, self.sv)
        } else {
            (self.swu, self.su)
        }
    }
    /// The closing corner's prediction from the current position: what's
    /// left to the first point, exact and then wrapped to 32 bits.
    pub(crate) fn closing(&self, lat: i64, lng: i64, m: usize) -> (i32, i32) {
        if m == 4 {
            return (self.da1.wrapping_neg(), self.db1.wrapping_neg());
        }
        let (sw, s) = self.axis();
        let (pa, pb) = if sw {
            ((s >> 4) as i64, 256)
        } else {
            (256, (s >> 4) as i64)
        };
        let wb = ((self.c2 >> 4) as i64 * pb + 128) >> 8;
        let denom = pa * pa + wb * pb;
        if denom <= 0 {
            return (0, 0);
        }
        let ra = (self.lat0 - lat) as i32 as i64;
        let rb = (self.lng0 - lng) as i32 as i64;
        let num = ra * pa + rb * wb;
        // |num * pa| < 2^53, so this equals JavaScript's double division.
        (((num * pa) / denom) as i32, ((num * pb) / denom) as i32)
    }
    pub(crate) fn update(&mut self, da: i32, db: i32, err: i32) {
        let (osw, os) = if self.next_v {
            (self.swu, self.su)
        } else {
            (self.swv, self.sv)
        };
        let (om_, om) = if osw { (db, da) } else { (da, db) };
        let oerr = om.wrapping_sub(slope_mul(om_, os));
        let stayed = abs32(err) <= abs32(oerr);
        let was_u = if self.next_v { !stayed } else { stayed };
        self.next_v = was_u;
        let l1 = abs32(da) + abs32(db);
        if abs32(da) < 262_144 && abs32(db) < 262_144 && l1 > self.max_l1 {
            self.max_l1 = l1;
            if was_u {
                self.set_frame(da, db);
            } else {
                self.set_frame(db, div32(da.wrapping_shl(12), self.c2).wrapping_neg());
            }
        }
    }
}

// ---------------------------------------------------------------- entry points

/// A value of up to this many bytes is copied to the buffer before its
/// header is read.
const COPY_FIRST: usize = 256;

/// The first `n` bytes of a value into `buf`, and zero bytes after them, as
/// the bits of a string have, so that the reader never loads past the end of
/// its buffer.
fn copy_value(s: &[u8], buf: &mut Vec<u8>, n: usize) {
    let n = n.min(s.len());
    buf.clear();
    buf.reserve(n + SLACK);
    buf.extend_from_slice(&s[..n]);
    buf.resize(n + SLACK, 0);
}

/// Reads the header of `s` into a fresh decoder over `buf`, in the order of
/// SPEC.md section 3, after the caller's limit on length. `line` asks for a
/// LineString (decodeLine). `BIN` says `s` is a binary value (section 23)
/// and not a string: 8 bits a byte instead of 6 a character, and its own
/// check, padding and limits. Everything after the header reads bits and
/// is the same for both. With `head`, only the header will be read.
pub(crate) fn start<'b, const BIN: bool>(
    s: &[u8],
    buf: &'b mut Vec<u8>,
    line: bool,
    head: bool,
    o: &DecodeOptions,
) -> Result<(Dec<'b>, Header), Error> {
    // maxLength comes first of all, before the characters are looked at.
    if o.max_length.is_some_and(|m| s.len() > m) {
        return Err(Error::LimitExceeded);
    }
    if s.is_empty() {
        return Err(Error::Truncated);
    }
    // Bits per unit: a character or a byte.
    let unit = if BIN { 8 } else { 6 };
    // Every character of a string is judged before any bit is read, so its
    // bits go to the buffer first. Every byte of a value can occur, so a
    // long value's header is read from the value itself, and the value is
    // copied to the buffer only once the header and the check have passed:
    // a value refused there costs no copy. (A 16 MB value with the reserved
    // first byte f0 was copied whole, and the thread's decoder kept the
    // copy.) A short value is copied first, as before: reading its header
    // from the value made Points 8% slower to decode.
    let early = BIN && s.len() <= COPY_FIRST;
    let h = if BIN && !early {
        peek_at(s, 0)
    } else {
        if BIN {
            copy_value(s, buf, s.len());
        } else {
            decode_bits(s, buf)?;
        }
        peek_at(buf, 0)
    };
    let all = s.len() * unit;
    // A rule broken once `at` bits have been read: TRUNCATED if that's past
    // the end, as for Dec::fail.
    let fail = |code: Error, at: usize| if at > all { Error::Truncated } else { code };
    let need = o.require_checksum;
    let mut end = all;
    let mut big = false;
    let pos;
    let ty: u32;
    let prec: usize;
    let mut opts = 0u32;
    if h >> 63 == 0 {
        ty = [0, 1, 2, 5][(h >> 61 & 3) as usize];
        prec = 5 + (h >> 60 & 1) as usize;
        pos = 4;
    } else if h >> 62 == 2 {
        let s2 = (h >> 60 & 3) as usize;
        let p6 = (h >> 59 & 1) as usize;
        if s2 < 3 {
            ty = [3, 4, 6][s2];
            prec = 5 + p6;
        } else {
            ty = if p6 == 1 { 2 } else { 1 };
            prec = 7;
        }
        pos = 5;
    } else if h >> 61 == 6 {
        let s3 = (h >> 58 & 7) as usize;
        pos = 6;
        if s3 >= 5 {
            return Err(fail(Error::UnsupportedVersion, 6));
        }
        ty = [0, 3, 4, 5, 6][s3];
        prec = 7;
    } else {
        if h >> 60 == 15 {
            return Err(fail(Error::UnsupportedVersion, 4));
        }
        // The extended header: all 13 bits before any is judged, and the
        // check before the rest, so damage anywhere else in it is CHECKSUM.
        if s.len() < 3 {
            return Err(Error::Truncated);
        }
        ty = (h >> 57 & 7) as u32;
        prec = (h >> 53 & 15) as usize;
        opts = (h >> 47 & 63) as u32;
        pos = 17;
        let check = opts & 3;
        if check == 3 {
            return Err(Error::UnsupportedVersion);
        }
        if check != 0 {
            // A value's check is whole bytes: the CRC's 32 bits in 4, or
            // its 16 high bits in 2 (SPEC.md section 23.2).
            let tail = match (BIN, check) {
                (false, 2) => 6,
                (true, 2) => 4,
                _ => 2,
            };
            if s.len() < 3 + tail {
                return Err(Error::Truncated);
            }
            let body = s.len() - tail;
            let crc = crc32c(&s[..body]) as u64;
            let ok = if BIN {
                let raw = s[body..].iter().fold(0u64, |a, &b| a << 8 | b as u64);
                raw == if check == 2 { crc } else { crc >> 16 }
            } else {
                let mut bits = 0u64;
                for &c in &s[body..] {
                    bits = bits << 6 | DECODE[c as usize] as u64;
                }
                if check == 2 {
                    bits >> 4 == crc && bits & 15 == 0
                } else {
                    bits == crc >> 20
                }
            };
            if !ok {
                return Err(Error::Checksum);
            }
            end = body * unit;
        } else if need {
            return Err(Error::Checksum);
        }
        if ty == 7 || opts & 12 == 4 {
            return Err(Error::UnsupportedVersion);
        }
        if prec > 7 {
            if opts & 32 == 0 {
                return Err(Error::BadHeader);
            }
            big = true;
        }
        if opts == 0 && (5..=7).contains(&prec) {
            return Err(Error::NonCanonical);
        }
        // These types can't hold a ring.
        if opts & 16 != 0 && matches!(ty, 0 | 1 | 3 | 4) {
            return Err(Error::NonCanonical);
        }
    }
    if need && opts & 3 == 0 {
        return Err(Error::Checksum);
    }
    if line && ty != 1 {
        return Err(Error::WrongType);
    }
    if BIN && !early {
        // `head` reads nothing past the header's fields, which end within
        // 4 bytes.
        copy_value(s, buf, if head { 8 } else { s.len() });
    }
    let mut d = Dec {
        buf: &buf[..],
        pos,
        end,
        wide: opts & 32 != 0,
        open: opts & 16 != 0,
        prec: 5,
        f: 1e5,
        nx: 0,
        xf: [1.0; 2],
        xpred: [false; 2],
        xv: [0; 2],
        xk: [0; 2],
        started: false,
        lat: 0,
        lng: 0,
        k1: 0,
        k2: 0,
        geo: !line,
        opts,
        steps: 0,
        opened: false,
        big,
        counted: false,
        left: 0,
        pad: unit - 1,
    };
    let nx = (opts >> 3 & 1) as usize + (opts >> 2 & 1) as usize;
    let mut xp = [None; 2];
    for i in 0..nx {
        let p = d.read(4) as usize;
        xp[i] = Some(p as u8);
        d.xf[i] = POW[p];
        d.xpred[i] = d.bit();
    }
    d.nx = nx;
    d.prec = prec;
    d.f = POW[prec];
    d.k1 = KI[prec];
    // Nothing holds more than 4 positions a bit, 24 a character or 32 a
    // byte, so a string of at most maxPositions / 24 characters, or a value
    // of at most maxPositions / 32 bytes, isn't counted.
    if let Some(max) = o.max_positions {
        if (s.len() as u64).saturating_mul(4 * unit as u64) > max {
            d.counted = true;
            d.left = max;
        }
    }
    let header = Header {
        ty,
        prec: prec as u8,
        zp: xp[0],
        mp: xp[1],
        check: match opts & 3 {
            0 => Checksum::None,
            1 => Checksum::Short,
            _ => Checksum::Full,
        },
    };
    Ok((d, header))
}

/// Decodes a geometry: a string, or with `BIN` a binary value.
pub(crate) fn decode_geometry<const BIN: bool>(
    s: &[u8],
    buf: &mut Vec<u8>,
    o: &DecodeOptions,
) -> Result<Geometry, Error> {
    let (mut d, h) = start::<BIN>(s, buf, false, false, o)?;
    d.begin()?;
    let g = d.body(h.ty, 0)?;
    d.finish()?;
    Ok(g)
}

/// Decodes a geometry and gives its header too, for canonical().
pub(crate) fn decode_with_header<const BIN: bool>(
    s: &[u8],
    buf: &mut Vec<u8>,
    o: &DecodeOptions,
) -> Result<(Geometry, Header), Error> {
    let (mut d, h) = start::<BIN>(s, buf, false, false, o)?;
    d.begin()?;
    let g = d.body(h.ty, 0)?;
    d.finish()?;
    Ok((g, h))
}

/// Decodes a LineString into `out` as `[lat, lng(, z(, m))]`, appended.
/// Returns the number of positions. It counts against maxPositions like
/// the LineString it is.
pub(crate) fn decode_line<const BIN: bool>(
    s: &[u8],
    buf: &mut Vec<u8>,
    out: &mut Vec<f64>,
    o: &DecodeOptions,
) -> Result<(usize, Dim), Error> {
    let (mut d, _) = start::<BIN>(s, buf, true, false, o)?;
    d.begin()?;
    let mode = d.mode()?;
    let n = d.path(mode, Kind::Line, out)?;
    d.mode_used(mode, 0)?;
    d.finish()?;
    Ok((n, d.dim()))
}

/// Decodes a geometry as WKB into `w`, at the dimension its header says.
pub(crate) fn decode_wkb<const BIN: bool>(
    s: &[u8],
    buf: &mut Vec<u8>,
    o: &DecodeOptions,
    w: &mut crate::wkb::Out<'_>,
    tmp: &mut Vec<f64>,
) -> Result<(), Error> {
    let (mut d, h) = start::<BIN>(s, buf, false, false, o)?;
    d.begin()?;
    w.set_dim(d.dim());
    d.body_wkb(h.ty, 0, true, w, tmp)?;
    d.finish()
}

/// Decodes `s`, a string or with `BIN` a binary value, by every rule, and
/// gives `B`, the number of payload bits (SPEC.md section 23.5): where the
/// reader is after the geometry, before the checks of section 13, which
/// read nothing. The bits are in `buf` from its start, 8 to a byte, and
/// the header's check field comes with them.
///
/// The geometry goes to `scratch` as WKB, through [`Dec::body_wkb`], which
/// makes the reads of [`Dec::body`] in the same order: the same refusals,
/// without a tree of vectors for a geometry nobody keeps.
pub(crate) fn payload<const BIN: bool>(
    s: &[u8],
    buf: &mut Vec<u8>,
    o: &DecodeOptions,
    scratch: &mut Vec<u8>,
    tmp: &mut Vec<f64>,
) -> Result<(usize, Checksum), Error> {
    scratch.clear();
    let wo = crate::wkb::WriteOptions::iso();
    let mut w = crate::wkb::Out::new(scratch, &wo);
    let (mut d, h) = start::<BIN>(s, buf, false, false, o)?;
    d.begin()?;
    w.set_dim(d.dim());
    d.body_wkb(h.ty, 0, true, &mut w, tmp)?;
    let b = d.pos;
    d.finish()?;
    Ok((b, h.check))
}

/// Reads only the header.
pub(crate) fn peek_header<const BIN: bool>(
    s: &[u8],
    buf: &mut Vec<u8>,
    o: &DecodeOptions,
) -> Result<crate::Info, Error> {
    let (d, h) = start::<BIN>(s, buf, false, true, o)?;
    if d.pos > d.end {
        return Err(Error::Truncated);
    }
    Ok(crate::Info {
        geometry_type: GeometryType::from_code(h.ty).ok_or(Error::UnsupportedVersion)?,
        dim: d.dim(),
        precision: h.prec,
        z_precision: h.zp,
        m_precision: h.mp,
        checksum: h.check,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// cos2Int as the JavaScript codec computes it: 4096 off the globe, and
    /// otherwise the double quotient a / (d / 256), floored.
    fn js_cos2(lat0: i64, prec: usize) -> i32 {
        let a = (lat0 as f64).abs();
        let d = 90.0 * 10f64.powi(prec as i32);
        if a > d {
            return 4096;
        }
        let u = (a / (d / 256.0)).floor() as i32;
        let i = (u >> 4) as usize;
        if i >= 16 {
            return 16;
        }
        (COS2[i] * (16 - (u & 15)) + COS2[i + 1] * (u & 15) + 8) >> 4
    }

    /// The exact integer floor and the double quotient agree: checked at
    /// every step of u, around the edge of the globe and at the ends of the
    /// range, at every precision (wide strings reach 2^50 at any of them).
    #[test]
    fn cos2_int_matches_the_double_rule() {
        for prec in 0..=15usize {
            let d = 90 * POW_I[prec];
            let mut lats: Vec<i64> = vec![0, 1, i32::MAX as i64, i32::MIN as i64, LIMIT, -LIMIT, LIMIT - 1];
            for k in 0..=260i64 {
                let edge = (k as u128 * d as u128).div_ceil(256) as i64; // smallest a with a * 256 >= k * d
                lats.extend((edge - 3..=edge + 3).filter(|&a| a >= 0));
            }
            lats.extend(d - 3..=d + 3);
            let mut r: u64 = 0x9e37_79b9_7f4a_7c15 ^ prec as u64;
            for _ in 0..200_000 {
                r ^= r << 13;
                r ^= r >> 7;
                r ^= r << 17;
                lats.push((r as u32) as i32 as i64);
                lats.push((r >> 13) as i64 % LIMIT);
            }
            for a in lats {
                if a.abs() > LIMIT {
                    continue;
                }
                for lat in [a, -a] {
                    assert_eq!(cos2_int(lat, prec), js_cos2(lat, prec), "lat0 {lat} precision {prec}");
                }
            }
        }
    }

    /// Every i32 at every ordinary precision. About a minute in release.
    #[test]
    #[ignore = "slow; run with --ignored"]
    fn cos2_int_matches_the_double_rule_everywhere() {
        for prec in 0..=7usize {
            for lat in i32::MIN..=i32::MAX {
                if cos2_int(lat as i64, prec) != js_cos2(lat as i64, prec) {
                    panic!("lat0 {lat} precision {prec}");
                }
            }
        }
    }
}
