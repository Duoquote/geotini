//! The normative encoders: a port of the default codec in
//! src/js/src/geotini.js, choice for choice, so that every input and option
//! set gives the same string as JavaScript, byte for byte.
//!
//! The JavaScript keeps its state in module globals; here it lives in
//! [`Enc`], which also keeps its buffers between calls. Function and
//! variable names follow the JavaScript so the two can be read side by side.
//! Where JavaScript computes with doubles, so does this file; where it
//! computes with 32-bit integers (`| 0`, `>>`, `Math.imul`), this file uses
//! wrapping `i32` arithmetic.

use crate::geometry::GeometryType;
use crate::source::{Seq, Source};
use crate::tables::*;
use crate::text::push_checksum;
use crate::{Error, Favor, Options};

/// Rounding offset: `(v Â± H) | 0` rounds half away from zero for |v| < 2^31.
const H: f64 = 0.499_999_999_999_999_94;
const SEVENTH: f64 = 1.0 / 7.0;
const SLOPE_MIN: f64 = 0.08;
const ORTHO_MIN: f64 = 0.05;
const EMA_MIN: f64 = 0.015;
const SAMPLE_MIN: usize = 64;
const SAMPLE_MAX: usize = 160;
const SLOPE_FROM: usize = 4;
const HOPE: f64 = 0.06;
const HOPE1: f64 = 0.08;
const CLEAR: f64 = 0.02;
const MODE_LEN: [u32; 6] = [2, 2, 2, 3, 4, 4];
const MODE_VAL: [u64; 6] = [0, 1, 2, 6, 14, 15];

const QC6: [u8; 256] = {
    let mut t = [0u8; 256];
    let mut q = 0;
    while q < 256 {
        t[q] = if q < 6 {
            q as u8
        } else {
            (2 * (31 - ((q - 2) as u32).leading_zeros()) + 4) as u8
        };
        q += 1;
    }
    t
};
const INV_N: [i32; 33] = {
    let mut t = [0i32; 33];
    let mut n = 1;
    while n < 33 {
        t[n] = (65536 + n as i32 - 1) / n as i32;
        n += 1;
    }
    t
};

/// Class cost of a quotient: `q` for q < 6, else the unary and extra bits
/// past the first.
#[inline(always)]
fn qc(q: u32) -> i32 {
    if q < 256 {
        QC6[q as usize] as i32
    } else {
        2 * (31 - (q - 2).leading_zeros() as i32) + 4
    }
}

#[inline(always)]
fn clz(x: u32) -> i32 {
    x.leading_zeros() as i32
}

/// Fast-path rounding of an already scaled coordinate, `(x Â± H) | 0`.
#[inline(always)]
fn qh(x: f64) -> i32 {
    (if x < 0.0 { x - H } else { x + H }) as i32
}

/// The fast path's test that a scaled position fits 32 bits.
#[inline(always)]
fn fits(x: f64, y: f64) -> bool {
    x * x + y * y < 4.6e18
}

/// `cos2Int` as the JavaScript encoder computes it: the quotient goes
/// through ToInt32, and a negative result (|lat0| past 7.5e8 at precision 0)
/// reads outside the table, which JavaScript turns into 0.
fn enc_cos2(lat0: i32, prec: usize) -> i32 {
    let a = abs32(lat0);
    let u = ((a * 256 / (90 * POW_I[prec])) as i32).min(256);
    if u < 0 {
        return 0;
    }
    let i = (u >> 4) as usize;
    if i >= 16 {
        return 16;
    }
    let rem = u & 15;
    (COS2[i] * (16 - rem) + COS2[i + 1] * rem + 8) >> 4
}

/// Bits, most significant first, with a 64-bit accumulator.
#[derive(Default)]
pub(crate) struct Writer {
    buf: Vec<u8>,
    acc: u64,
    n: u32,
    /// The base64url text, before it goes into the caller's String.
    text: Vec<u8>,
}

impl Writer {
    #[inline]
    pub fn reset(&mut self) {
        self.buf.clear();
        self.acc = 0;
        self.n = 0;
    }

    /// Writes the low `bits <= 56` bits of `v`. Fewer than 32 bits wait in
    /// the accumulator, so the buffer grows 4 bytes at a time.
    #[inline(always)]
    pub fn put(&mut self, bits: u32, v: u64) {
        debug_assert!(bits <= 56 && v >> bits == 0, "put({bits}, {v})");
        if bits > 32 {
            self.put32(bits - 32, v >> 32);
            self.put32(32, v & 0xffff_ffff);
        } else {
            self.put32(bits, v);
        }
    }

    #[inline(always)]
    fn put32(&mut self, bits: u32, v: u64) {
        // n < 32 and bits <= 32, so nothing is shifted out.
        self.acc = (self.acc << bits) | v;
        self.n += bits;
        if self.n >= 32 {
            self.n -= 32;
            self.buf.extend_from_slice(&((self.acc >> self.n) as u32).to_be_bytes());
        }
    }

    pub fn put_unary(&mut self, mut c: u32) {
        while c > 23 {
            self.put(24, 0);
            c -= 24;
        }
        self.put(c + 1, 1);
    }

    /// Appends the bits as base64url to `out`.
    pub fn write_text(&mut self, out: &mut String) {
        let total = self.buf.len() * 8 + self.n as usize;
        let chars = total.div_ceil(6);
        // The last 0 to 31 bits, padded with zeros to whole bytes.
        let tail = ((self.acc << (32 - self.n)) as u32).to_be_bytes();
        self.buf.extend_from_slice(&tail[..(self.n as usize).div_ceil(8)]);
        self.n = 0;
        let len = self.buf.len();
        self.buf.extend_from_slice(&[0, 0]);
        self.text.clear();
        self.text.resize(len.div_ceil(3) * 4, 0);
        for (b, t) in self.buf.chunks_exact(3).zip(self.text.chunks_exact_mut(4)) {
            let v = (b[0] as u32) << 16 | (b[1] as u32) << 8 | b[2] as u32;
            t.copy_from_slice(&[
                ALPHABET[(v >> 18) as usize],
                ALPHABET[(v >> 12 & 63) as usize],
                ALPHABET[(v >> 6 & 63) as usize],
                ALPHABET[(v & 63) as usize],
            ]);
        }
        self.text.truncate(chars);
        // The alphabet is ASCII, so this never fails.
        out.push_str(core::str::from_utf8(&self.text).unwrap_or_default());
        self.buf.truncate(len);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PathKind {
    Line = 0,
    Ring = 1,
    Points = 2,
}

/// Encoder state and buffers, kept between calls.
pub(crate) struct Enc {
    pub w: Writer,
    z: [u32; 192],
    pub qa: Vec<i32>,
    pub qb: Vec<i32>,
    ps: Vec<usize>,
    pm: Vec<usize>,
    pc: Vec<bool>,
    st: [i32; 8],
    ls: [i32; 6],
    over: bool,
    eopen: bool,
    estart: bool,
    elat: i32,
    elng: i32,
    ek1: i32,
    ek2: i32,
    pi: usize,
    fail: bool,
    kbits: i32,
    ready: bool,
    or_n1: usize,
    or_n2: usize,
    or_k1: i32,
    or_k2: i32,
    or_steps: usize,
    rk1: i32,
    rk2: i32,
    qb_k: i32,
    hm: i64,
    hl: i64,
    hr: i64,
    win: Vec<(usize, usize, bool)>,
    of_swu: bool,
    of_su: i32,
    of_swv: bool,
    of_sv: i32,
    /// putCount saw more than MAXN; JavaScript throws there.
    pub too_many: bool,
    pub slow: crate::slow::SlowBufs,
}

impl Default for Enc {
    fn default() -> Self {
        Enc {
            w: Writer::default(),
            z: [0; 192],
            qa: Vec::new(),
            qb: Vec::new(),
            ps: Vec::new(),
            pm: Vec::new(),
            pc: Vec::new(),
            st: [0; 8],
            ls: [0; 6],
            over: false,
            eopen: false,
            estart: false,
            elat: 0,
            elng: 0,
            ek1: 0,
            ek2: 0,
            pi: 0,
            fail: false,
            kbits: 0,
            ready: false,
            or_n1: 0,
            or_n2: 0,
            or_k1: 0,
            or_k2: 0,
            or_steps: 0,
            rk1: 0,
            rk2: 0,
            qb_k: 0,
            hm: 0,
            hl: 0,
            hr: 0,
            win: Vec::new(),
            of_swu: false,
            of_su: 0,
            of_swv: false,
            of_sv: 0,
            too_many: false,
            slow: Default::default(),
        }
    }
}

/// Validated options.
#[derive(Clone, Copy)]
pub(crate) struct Opts {
    pub prec: usize,
    pub zp: usize,
    pub mp: usize,
    pub checksum: bool,
    pub favor: Favor,
}

impl Opts {
    pub fn from(o: &Options) -> Result<Opts, Error> {
        let ok = |p: u8| {
            if p <= 15 {
                Ok(p as usize)
            } else {
                Err(Error::InvalidPrecision)
            }
        };
        let prec = ok(o.precision)?;
        Ok(Opts {
            prec,
            zp: o.z_precision.map_or(Ok(prec), ok)?,
            mp: o.m_precision.map_or(Ok(prec), ok)?,
            checksum: o.checksum,
            favor: o.favor,
        })
    }
}

fn mf_of(f: Favor) -> u32 {
    match f {
        Favor::Size => 2,
        Favor::Speed => 1,
        Favor::Default => 0,
    }
}

impl Enc {
    // ------------------------------------------------------------ bit writing

    #[inline(always)]
    fn put(&mut self, n: u32, v: u64) {
        self.w.put(n, v);
    }

    fn put_count(&mut self, n: usize) {
        if n as u64 > MAXN {
            self.too_many = true;
            return;
        }
        let v = n as u64 + 8;
        let bits = 2 * bitlen64(v) - 4;
        self.put(bits, v);
    }

    #[inline]
    fn put_param(&mut self, k: i32, pk: i32, width: u32) {
        let dz = if k < pk { 2 * (pk - k) - 1 } else { 2 * (k - pk) };
        if dz < 8 {
            self.put(dz as u32 + 1, 1);
        } else {
            self.put(8 + width, k as u64);
        }
    }

    pub(crate) fn put_header(&mut self, ty: u32, prec: usize, o: u32, zp: usize, zpred: u32, mp: usize, mpred: u32) {
        self.w.reset();
        if o == 0 && (prec == 5 || prec == 6) {
            let p6 = (prec - 5) as u64;
            if ty < 3 {
                self.put(4, (ty as u64) << 1 | p6);
            } else if ty == 5 {
                self.put(4, 6 | p6);
            } else {
                self.put(
                    5,
                    (if ty == 3 {
                        16
                    } else if ty == 4 {
                        18
                    } else {
                        20
                    }) | p6,
                );
            }
        } else if o == 0 && prec == 7 {
            if ty == 1 || ty == 2 {
                self.put(5, 21 + ty as u64);
            } else {
                let s3 = match ty {
                    0 => 0,
                    3 => 1,
                    4 => 2,
                    5 => 3,
                    _ => 4,
                };
                self.put(6, 48 | s3);
            }
        } else {
            self.put(17, (14 << 13 | ty << 10 | (prec as u32) << 6 | o) as u64);
            if o & 8 != 0 {
                self.put(5, (zp as u64) << 1 | zpred as u64);
            }
            if o & 4 != 0 {
                self.put(5, (mp as u64) << 1 | mpred as u64);
            }
        }
    }

    pub(crate) fn put_trunc_anchor(&mut self, lat: i64, lng: i64, prec: usize) {
        for (axis, val) in [lat, lng].into_iter().enumerate() {
            let a = ANCHORS[prec][axis];
            let mut u = val + a.off;
            if u < 0 {
                u += a.n;
            }
            if u >= a.n {
                u -= a.n;
            }
            if u < a.t {
                self.put(a.b, u as u64);
            } else {
                self.put(a.b + 1, (u + a.t) as u64);
            }
        }
    }

    /// A Rice-T6 pair (z1 with k1, z2 with k2), in the order of section 8.4.
    #[inline]
    fn put_pair(&mut self, z1: u32, z2: u32, k1: i32, k2: i32) {
        let (k1, k2) = (k1 as u32, k2 as u32);
        let (q1, q2) = ((z1 as u64) >> k1, (z2 as u64) >> k2);
        if q1 < 6 && q2 < 6 && q1 + q2 + 2 + (k1 + k2) as u64 <= 56 {
            // Both classes, then both fields, in one write.
            let n = (q1 + q2 + 2) as u32;
            let v = ((1u64 << (q2 + 1)) | 1) << (k1 + k2)
                | ((z1 as u64) & ((1u64 << k1) - 1)) << k2
                | (z2 as u64) & ((1u64 << k2) - 1);
            self.put(n + k1 + k2, v);
            return;
        }
        let (c1, n1, e1) = class_of(q1);
        let (c2, n2, e2) = class_of(q2);
        self.w.put_unary(c1);
        self.w.put_unary(c2);
        self.put(k1, (z1 as u64) & ((1u64 << k1) - 1));
        self.put(k2, (z2 as u64) & ((1u64 << k2) - 1));
        self.put(n1, e1);
        self.put(n2, e2);
    }

    #[inline]
    fn put_single(&mut self, z: u32, k: i32) {
        let k = k as u32;
        let q = (z as u64) >> k;
        let (c, n, e) = class_of(q);
        self.w.put_unary(c);
        self.put(k, (z as u64) & ((1u64 << k) - 1));
        self.put(n, e);
    }

    fn put_block(&mut self, o1: usize, o2: usize, cnt: usize, k1: i32, k2: i32) {
        if k1 == -2 {
            return;
        }
        if k1 == -1 {
            let mut mask = 0u64;
            for j in 0..cnt {
                mask = mask << 1 | ((self.z[o1 + j] | self.z[o2 + j]) != 0) as u64;
            }
            self.put(cnt as u32, mask);
            for j in 0..cnt {
                let (a, b) = (self.z[o1 + j], self.z[o2 + j]);
                if a | b != 0 {
                    self.put_pair(a, if a == 0 { b.wrapping_sub(1) } else { b }, 0, 0);
                }
            }
            return;
        }
        if k2 < 0 {
            for j in 0..cnt {
                self.put_single(self.z[o1 + j], k1);
            }
            return;
        }
        for j in 0..cnt {
            self.put_pair(self.z[o1 + j], self.z[o2 + j], k1, k2);
        }
    }

    // ------------------------------------------------------------ residuals

    fn paired_values(&mut self, mut i: usize, cnt: usize, is_first: bool, with_ema: bool) {
        let (mut va, mut vb, mut ea, mut eb) = (self.st[0], self.st[1], self.st[2], self.st[3]);
        let (mut pa, mut pb) = (self.qa[i - 1], self.qb[i - 1]);
        let (mut l0, mut l1, mut l4) = (0, 0, 0);
        for j in 0..cnt {
            let (a, b) = (self.qa[i], self.qb[i]);
            let (da, db) = (a.wrapping_sub(pa), b.wrapping_sub(pb));
            pa = a;
            pb = b;
            let (x, y) = (zig32(da), zig32(db));
            self.z[j] = x;
            self.z[cnt + j] = y;
            l0 += 64 - clz(x) - clz(y);
            let (x, y) = (zig32(da.wrapping_sub(va)), zig32(db.wrapping_sub(vb)));
            va = da;
            vb = db;
            self.z[32 + j] = x;
            self.z[32 + cnt + j] = y;
            l1 += 64 - clz(x) - clz(y);
            if with_ema {
                let (x, y) = (zig32(da.wrapping_sub(ea)), zig32(db.wrapping_sub(eb)));
                if is_first && j == 0 {
                    ea = da;
                    eb = db;
                } else {
                    ea = ea.wrapping_add(da) >> 1;
                    eb = eb.wrapping_add(db) >> 1;
                }
                self.z[64 + j] = x;
                self.z[64 + cnt + j] = y;
                l4 += 64 - clz(x) - clz(y);
            }
            i += 1;
        }
        self.st[0] = va;
        self.st[1] = vb;
        self.st[2] = ea;
        self.st[3] = eb;
        self.ls[0] = l0;
        self.ls[1] = l1;
        self.ls[4] = l4;
    }

    fn paired_one(&mut self, o: usize, mode: u32, mut i: usize, cnt: usize, is_first: bool) {
        let o2 = o + cnt;
        let (mut va, mut vb) = (self.st[0], self.st[1]);
        let (mut pa, mut pb) = (self.qa[i - 1], self.qb[i - 1]);
        let mut l = 0;
        for j in 0..cnt {
            let (a, b) = (self.qa[i], self.qb[i]);
            let (da, db) = (a.wrapping_sub(pa), b.wrapping_sub(pb));
            pa = a;
            pb = b;
            let (x, y);
            if mode == 4 {
                (x, y) = (da.wrapping_sub(va), db.wrapping_sub(vb));
                if is_first && j == 0 {
                    va = da;
                    vb = db;
                } else {
                    va = va.wrapping_add(da) >> 1;
                    vb = vb.wrapping_add(db) >> 1;
                }
            } else {
                let lin = if mode == 1 { -1 } else { 0 };
                (x, y) = (da.wrapping_sub(va & lin), db.wrapping_sub(vb & lin));
                va = da;
                vb = db;
            }
            let (x, y) = (zig32(x), zig32(y));
            self.z[o + j] = x;
            self.z[o2 + j] = y;
            l += 64 - clz(x) - clz(y);
            i += 1;
        }
        self.st[0] = va;
        self.st[1] = vb;
        self.ls[mode as usize] = l;
    }

    fn slope_values(&mut self, mut i: usize, cnt: usize, is_first: bool) {
        let (mut sw, mut s, mut g, mut p_m) = (self.st[4], self.st[5], self.st[6], self.st[7]);
        let (mut pa, mut pb) = (self.qa[i - 1], self.qb[i - 1]);
        let (mut l2, mut l5, mut lm) = (0, 0, 0);
        for j in 0..cnt {
            let (a, b) = (self.qa[i], self.qb[i]);
            i += 1;
            let (da, db) = (a.wrapping_sub(pa), b.wrapping_sub(pb));
            pa = a;
            pb = b;
            if is_first && j == 0 {
                let (x, y) = (zig32(da), zig32(db));
                self.z[96] = x;
                self.z[112] = x;
                self.z[128] = y;
                sw = if abs32(db) >= abs32(da) { -1 } else { 0 };
                let (big, small) = if sw != 0 { (db, da) } else { (da, db) };
                s = div_slope(small, big);
                p_m = big;
                g = if big != 0 { big >> 31 } else { 0 };
                continue;
            }
            let (big, small) = if sw != 0 { (db, da) } else { (da, db) };
            let ev = small.wrapping_sub(slope_mul(big, s));
            let ez = zig32(ev);
            self.z[128 + j] = ez;
            lm += 32 - clz(ez);
            let u = (big ^ g).wrapping_sub(g);
            if u < -536_870_912 {
                self.over = true;
            }
            let fz = if u < 0 {
                ((!u) as i64 * 8 + 7) as u32
            } else {
                (u as i64 + ((u as f64 * SEVENTH) as i64)) as u32
            };
            self.z[96 + j] = fz;
            l2 += 32 - clz(fz);
            let lz = zig32(big.wrapping_sub(p_m));
            self.z[112 + j] = lz;
            l5 += 32 - clz(lz);
            p_m = big;
            let (adm, ad_m) = (abs32(small), abs32(big));
            if adm > ad_m {
                sw = !sw;
                s = if adm < 512 {
                    let q = big.wrapping_mul(INV[adm as usize]) >> 12;
                    if small < 0 {
                        q.wrapping_neg()
                    } else {
                        q
                    }
                } else {
                    div32(big.wrapping_shl(12), small)
                };
                p_m = small;
            } else if ev != 0 && big != 0 {
                let mut ds = if ad_m < 512 {
                    let q = ev.wrapping_mul(INV[ad_m as usize]) >> 12;
                    if big < 0 {
                        q.wrapping_neg()
                    } else {
                        q
                    }
                } else {
                    div32(ev.wrapping_shl(12), big)
                };
                if ad_m < 4 {
                    ds >>= 1;
                }
                s = s.wrapping_add(ds);
            }
            if p_m != 0 {
                g = p_m >> 31;
            }
        }
        self.st[4] = sw;
        self.st[5] = s;
        self.st[6] = g;
        self.st[7] = p_m;
        self.ls[2] = l2;
        self.ls[5] = l5;
        self.ls[3] = lm;
    }

    // ------------------------------------------------------------ Rice parameters

    fn quick_bits(&mut self, off: usize, n: usize, len: i32, is_paired: bool, allow_zero: bool) -> i32 {
        if len == 0 {
            self.qb_k = if is_paired {
                -2
            } else if allow_zero {
                -1
            } else {
                0
            };
            return if is_paired {
                4
            } else if allow_zero {
                2
            } else {
                n as i32 + 1
            };
        }
        let ni = n as i32;
        let k = (((len + (ni >> 1)) * INV_N[n]) >> 16) - 1;
        let k = k.clamp(0, KMAX - 1) as u32;
        let (mut ca, mut cb) = (0, 0);
        for &v in &self.z[off..off + n] {
            let q = v >> k;
            ca += qc(q);
            cb += qc(q >> 1);
        }
        let k = k as i32;
        if cb + ni < ca {
            self.qb_k = k + 1;
            return ni * (k + 2) + cb;
        }
        self.qb_k = k;
        ni * (k + 1) + ca
    }

    fn choose_k(
        &mut self,
        off: usize,
        n: usize,
        pk: i32,
        len: i32,
        is_paired: bool,
        allow_zero_minor: bool,
        mf: u32,
    ) -> i32 {
        let ni = n as i32;
        let end = off + n;
        if len == 0 {
            let ck0 = (if pk == 0 {
                1
            } else if pk <= 4 {
                2 * pk
            } else {
                13
            }) + ni;
            if is_paired && pk <= 2 && 2 * (pk + 2) < ck0 {
                self.kbits = 2 * (pk + 2);
                return -2;
            }
            if allow_zero_minor && pk <= 3 && 2 * (pk + 1) < ck0 {
                self.kbits = 2 * (pk + 1);
                return -1;
            }
            self.kbits = ck0;
            return 0;
        }
        let param_cost = |k: i32| {
            let q = if k < pk { 2 * (pk - k) - 1 } else { 2 * (k - pk) };
            if q < 8 {
                q + 1
            } else {
                13
            }
        };
        let mut best = 1_000_000_000i32;
        let mut bk = 0;
        let k0 = ((((len + (ni >> 1)) * INV_N[n]) >> 16) - 1).clamp(0, KMAX - 1);
        if mf == 2 {
            for k in 0..=KMAX {
                // Every value costs at least k + 1 bits and the parameter at
                // least 1, so once that reaches the best, no larger k can
                // beat it: stopping changes nothing but the time.
                if 1 + ni * (k + 1) >= best {
                    break;
                }
                let mut c = param_cost(k) + ni * (k + 1);
                for &v in &self.z[off..end] {
                    if c >= best {
                        break;
                    }
                    c += qc(v >> k);
                }
                if c < best {
                    best = c;
                    bk = k;
                }
            }
        } else {
            let (mut ca, mut cb) = (0, 0);
            let mut all = 0u32;
            let mut total = 0i32;
            for &v in &self.z[off..end] {
                all |= v;
                total = total.wrapping_add(v as i32);
                let q = v >> k0;
                ca += qc(q);
                cb += qc(q >> 1);
            }
            ca += ni * (k0 + 1) + param_cost(k0);
            cb += ni * (k0 + 2) + param_cost(k0 + 1);
            if mf == 1 {
                if cb < ca {
                    self.kbits = cb;
                    return k0 + 1;
                }
                self.kbits = ca;
                return k0;
            }
            if cb < ca {
                best = cb;
                bk = k0 + 1;
            } else {
                best = ca;
                bk = k0;
            }
            if all >> (k0 + 4) != 0 {
                let mut mean = total as f64 / ni as f64;
                if all >> 26 != 0 {
                    mean = 0.0;
                    for &v in &self.z[off..end] {
                        mean += v as f64;
                    }
                    mean /= ni as f64;
                }
                let kv = if mean < 1.0 {
                    0
                } else {
                    (31 - clz(to_uint32(mean))).min(KMAX)
                };
                if kv > k0 + 1 {
                    let mut c = ni * (kv + 1) + param_cost(kv);
                    for &v in &self.z[off..end] {
                        c += qc(v >> kv);
                    }
                    if c < best {
                        best = c;
                        bk = kv;
                    }
                }
            }
        }
        if is_paired && pk <= 2 && (mf == 2 || len <= ni >> 2) {
            let cnt = n >> 1;
            let mut c_sp = 2 * (pk + 1) + cnt as i32;
            for i in 0..cnt {
                let (a, b) = (self.z[off + i], self.z[off + cnt + i]);
                if a | b == 0 {
                    continue;
                }
                let b2 = if a == 0 { b - 1 } else { b };
                c_sp += 2 + qc(a) + qc(b2);
            }
            if c_sp + if mf == 2 { 0 } else { 3 } < best {
                best = c_sp;
                bk = -1;
            }
        }
        self.kbits = best;
        bk
    }

    // ------------------------------------------------------------ mode 3 (ortho)

    fn set_ortho_frame(&mut self, mut ua: i32, mut ub: i32, c2: i32) {
        while abs32(ua) >= 262_144 || abs32(ub) >= 262_144 {
            ua >>= 1;
            ub >>= 1;
        }
        let va = (c2.wrapping_mul(ub).wrapping_add(2048) >> 12).wrapping_neg();
        let vb = ua;
        if abs32(ub) >= abs32(ua) {
            self.of_swu = true;
            self.of_su = div_slope(ua, ub);
        } else {
            self.of_swu = false;
            self.of_su = div_slope(ub, ua);
        }
        if abs32(vb) >= abs32(va) {
            self.of_swv = true;
            self.of_sv = div_slope(va, vb);
        } else {
            self.of_swv = false;
            self.of_sv = div_slope(vb, va);
        }
    }

    fn emit_ortho_block(&mut self, cnt: usize, i: usize, n: usize, closing_k2: bool, rk1: i32, rk2: i32) {
        let (mut p1, mut p2) = (0, 0);
        for j in 0..cnt {
            let idx = i + j;
            if idx == 0 {
                let (a, b) = (self.z[144 + p1], self.z[145 + p1]);
                p1 += 2;
                self.put_pair(a, b, rk1, rk1);
            } else if closing_k2 && idx == n - 1 {
                if rk2 < 0 {
                    p2 += 2;
                    continue;
                }
                let (a, b) = (self.z[162 + p2], self.z[163 + p2]);
                p2 += 2;
                self.put_pair(a, b, rk2, rk2);
            } else if rk2 < 0 {
                let a = self.z[144 + p1];
                p1 += 1;
                p2 += 1;
                self.put_single(a, rk1);
            } else {
                let (a, b) = (self.z[144 + p1], self.z[162 + p2]);
                p1 += 1;
                p2 += 1;
                self.put_pair(a, b, rk1, rk2);
            }
        }
    }

    fn ortho_hope(&self, at: usize, m: usize, prec: usize) -> bool {
        let (qa, qb) = (&self.qa, &self.qb);
        let c2 = enc_cos2(qa[at], prec) as f64 * (1.0 / 4096.0);
        let d = |i: usize, q: &Vec<i32>| q[at + i] as f64 - q[at + i - 1] as f64;
        let (da1, db1) = (d(1, qa), d(1, qb));
        let (da2, db2) = (d(2, qa), d(2, qb));
        if (da1 == 0.0 && db1 == 0.0) || (da1 * da2 + db1 * db2 * c2).abs() <= (da1 * db2 - db1 * da2).abs() * 0.7 {
            return true;
        }
        if m >= 5 {
            let (da3, db3) = (d(3, qa), d(3, qb));
            if (da2 * da3 + db2 * db3 * c2).abs() <= (da2 * db3 - db2 * da3).abs() * 0.7 {
                return true;
            }
        }
        false
    }

    #[allow(clippy::too_many_arguments)]
    fn ortho_path(
        &mut self,
        at: usize,
        m: usize,
        closed: bool,
        prec: usize,
        ck1: i32,
        ck2: i32,
        mf: u32,
        emit: bool,
        quick_only: bool,
        max_steps: usize,
    ) -> i32 {
        let n = m - 1;
        let (lat0, lng0) = (self.qa[at], self.qb[at]);
        let c2 = enc_cos2(lat0, prec);
        let c2s = c2 >> 4;
        if m == 4 && closed {
            self.or_steps = 3;
            let q = |v: &Vec<i32>, i: usize| v[at + i].wrapping_sub(v[at + i - 1]);
            let (da1, db1) = (q(&self.qa, 1), q(&self.qb, 1));
            let (da2, db2) = (q(&self.qa, 2), q(&self.qb, 2));
            let (da3, db3) = (q(&self.qa, 3), q(&self.qb, 3));
            let (mut ua, mut ub) = (da1, db1);
            while abs32(ua) >= 262_144 || abs32(ub) >= 262_144 {
                ua >>= 1;
                ub >>= 1;
            }
            let fva = (c2.wrapping_mul(ub).wrapping_add(2048) >> 12).wrapping_neg();
            let fvb = ua;
            let swv = abs32(fvb) >= abs32(fva);
            let sv = if swv { div_slope(fva, fvb) } else { div_slope(fvb, fva) };
            let (big, small) = if swv { (db2, da2) } else { (da2, db2) };
            let ev = small.wrapping_sub(slope_mul(big, sv));
            let (ea, eb) = (da3.wrapping_add(da1), db3.wrapping_add(db1));
            let (z0a, z0b, z1a) = (zig32(da1), zig32(db1), zig32(big));
            let (z1b, z2a, z2b) = (zig32(ev), zig32(ea), zig32(eb));
            self.z[144] = z0a;
            self.z[145] = z0b;
            self.z[146] = z1a;
            self.z[162] = z1b;
            self.z[163] = z2a;
            self.z[164] = z2b;
            let l1 = 96 - clz(z0a) - clz(z0b) - clz(z1a);
            let l2 = 96 - clz(z1b) - clz(z2a) - clz(z2b);
            if quick_only {
                return self.quick_bits(144, 3, l1, false, false) + self.quick_bits(162, 3, l2, false, true) + 2;
            }
            let rk1 = self.choose_k(144, 3, ck1, l1, false, false, mf);
            let mut bits = self.kbits;
            let rk2 = self.choose_k(162, 3, ck2, l2, false, true, mf);
            bits += self.kbits;
            self.or_n1 = 3;
            self.or_n2 = 3;
            self.or_k1 = rk1;
            self.or_k2 = rk2;
            self.rk1 = rk1;
            self.rk2 = rk2.max(0);
            if emit {
                self.put_param(rk1, ck1, 5);
                self.put_param(rk2, ck2, 5);
                self.emit_ortho_block(3, 0, 3, true, rk1, rk2);
            }
            return bits;
        }
        let closing_k2 = closed && m >= 4;
        let lim = max_steps.min(n);
        let (mut swu, mut su, mut swv, mut sv) = (false, 0, false, 0);
        let (mut max_l1, mut next_v) = (0i64, true);
        let (mut bits, mut k1, mut k2) = (0, ck1, ck2);
        self.or_steps = 0;
        let mut i = 0;
        while i < lim {
            let cnt = (n - i).min(BLOCK);
            self.or_steps += cnt;
            let (mut n1, mut n2, mut l1, mut l2) = (0usize, 0usize, 0, 0);
            for j in 0..cnt {
                let idx = i + j;
                let pi = at + 1 + idx;
                let da = self.qa[pi].wrapping_sub(self.qa[pi - 1]);
                let db = self.qb[pi].wrapping_sub(self.qb[pi - 1]);
                if idx == 0 {
                    let (za, zb) = (zig32(da), zig32(db));
                    self.z[144 + n1] = za;
                    self.z[145 + n1] = zb;
                    n1 += 2;
                    l1 += 64 - clz(za) - clz(zb);
                    self.set_ortho_frame(da, db, c2);
                    (swu, su, swv, sv) = (self.of_swu, self.of_su, self.of_swv, self.of_sv);
                    max_l1 = abs32(da) + abs32(db);
                    next_v = true;
                } else if closing_k2 && idx == n - 1 {
                    let (cw, cs) = if next_v { (swv, sv) } else { (swu, su) };
                    let (pa, pb) = if cw {
                        ((cs >> 4) as i64, 256i64)
                    } else {
                        (256, (cs >> 4) as i64)
                    };
                    let wb = ((c2s as i64) * pb + 128) >> 8;
                    let denom = pa * pa + wb * pb;
                    let num =
                        lat0.wrapping_sub(self.qa[pi - 1]) as i64 * pa + lng0.wrapping_sub(self.qb[pi - 1]) as i64 * wb;
                    // Exact: |num * pa| < 2^53, and JavaScript's x / 0 | 0 is 0.
                    let pred = |p: i64| if denom == 0 { 0 } else { ((num * p) / denom) as i32 };
                    let ea = da.wrapping_sub(pred(pa));
                    let eb = db.wrapping_sub(pred(pb));
                    let (za, zb) = (zig32(ea), zig32(eb));
                    self.z[162 + n2] = za;
                    self.z[163 + n2] = zb;
                    n2 += 2;
                    l2 += 64 - clz(za) - clz(zb);
                } else {
                    let (cw, cs) = if next_v { (swv, sv) } else { (swu, su) };
                    let (big, small) = if cw { (db, da) } else { (da, db) };
                    let ev = small.wrapping_sub(slope_mul(big, cs));
                    let (za, zb) = (zig32(big), zig32(ev));
                    self.z[144 + n1] = za;
                    self.z[162 + n2] = zb;
                    n1 += 1;
                    n2 += 1;
                    l1 += 32 - clz(za);
                    l2 += 32 - clz(zb);
                    let mut was_u = !next_v;
                    if ev != 0 {
                        let (ow, os) = if next_v { (swu, su) } else { (swv, sv) };
                        let (om_, om) = if ow { (db, da) } else { (da, db) };
                        let oerr = om.wrapping_sub(slope_mul(om_, os));
                        let st = abs32(ev) <= abs32(oerr);
                        was_u = if next_v { !st } else { st };
                    }
                    next_v = was_u;
                    let (ada, adb) = (abs32(da), abs32(db));
                    if ada < 262_144 && adb < 262_144 && ada + adb > max_l1 {
                        max_l1 = ada + adb;
                        if was_u {
                            self.set_ortho_frame(da, db, c2);
                        } else {
                            self.set_ortho_frame(db, div32(da.wrapping_shl(12), c2).wrapping_neg(), c2);
                        }
                        (swu, su, swv, sv) = (self.of_swu, self.of_su, self.of_swv, self.of_sv);
                    }
                }
            }
            if quick_only {
                if n1 > 0 {
                    bits += self.quick_bits(144, n1, l1, false, false) + 1;
                }
                if n2 > 0 {
                    bits += self.quick_bits(162, n2, l2, false, true) + 1;
                }
            } else {
                let (mut rk1, mut rk2) = (k1, k2);
                if n1 > 0 {
                    rk1 = self.choose_k(144, n1, k1, l1, false, false, mf);
                    bits += self.kbits;
                }
                if n2 > 0 {
                    rk2 = self.choose_k(162, n2, k2, l2, false, true, mf);
                    bits += self.kbits;
                }
                self.or_n1 = n1;
                self.or_n2 = n2;
                self.or_k1 = rk1;
                self.or_k2 = rk2;
                if emit {
                    if n1 > 0 {
                        self.put_param(rk1, k1, 5);
                    }
                    if n2 > 0 {
                        self.put_param(rk2, k2, 5);
                    }
                    self.emit_ortho_block(cnt, i, n, closing_k2, rk1, rk2);
                }
                if n1 > 0 {
                    k1 = rk1;
                }
                if n2 > 0 {
                    k2 = rk2.max(0);
                }
            }
            i += BLOCK;
        }
        self.rk1 = k1;
        self.rk2 = k2;
        bits
    }

    // ------------------------------------------------------------ mode picking

    fn slope_hope(&mut self, mut i: usize, end: usize, warm: bool) {
        let (qa, qb) = (&self.qa, &self.qb);
        let (mut pa, mut pb) = (qa[i - 1] as f64, qb[i - 1] as f64);
        let (mut sa, mut sb) = (0.0f64, 0.0f64);
        let (mut hm, mut hl, mut hr) = (0i64, 0i64, 0i64);
        if warm {
            sa = pa - qa[i - 2] as f64;
            sb = pb - qb[i - 2] as f64;
        }
        while i < end {
            let da = qa[i] as f64 - pa;
            let db = qb[i] as f64 - pb;
            pa += da;
            pb += db;
            let r = sa.abs().max(sb.abs());
            let (mut x, mut y) = (da.abs(), db.abs());
            if y > x {
                core::mem::swap(&mut x, &mut y);
            }
            if x > 0.0 {
                hm += 33 - clz32f(x) as i64;
            }
            if x != r {
                hl += 33 - clz32f((x - r).abs()) as i64;
            }
            if r > 0.0 {
                let c = (da * sb - db * sa).abs();
                if c > 0.0 {
                    let bits = if c < 4_294_967_296.0 {
                        33 - clz32f(c)
                    } else {
                        65 - clz32f(c / 4_294_967_296.0)
                    };
                    let t = (bits - (32 - clz32f(r))) as i64;
                    hr += t.max(1);
                }
            } else if y > 0.0 {
                hr += 33 - clz32f(y) as i64;
            }
            sa = da;
            sb = db;
            i += 1;
        }
        self.hm += hm;
        self.hl += hl;
        self.hr += hr;
    }

    fn pick_mode_geo(&mut self, first: usize, last: usize, prec: usize, favor: Favor) -> u32 {
        let exact = favor == Favor::Size;
        let speed = favor == Favor::Speed;
        let mf = mf_of(favor);
        let mut total = 0usize;
        let mut has_closed4 = false;
        self.over = false;
        self.ready = false;
        for t in first..last {
            if self.pm[t] > 1 {
                total += self.pm[t] - 1;
            }
            if self.pc[t]
                && self.pm[t] >= 4
                && (exact || (self.pm[t] <= 64 && self.ortho_hope(self.ps[t], self.pm[t], prec)))
            {
                has_closed4 = true;
            }
        }
        if total == 0 {
            return 0;
        }
        let sample = if exact {
            total
        } else {
            SAMPLE_MIN.max(SAMPLE_MAX.min(total >> 2))
        };
        self.win.clear();
        let mut pts = 0usize;
        if sample >= total {
            for t in first..last {
                if self.pm[t] > 1 {
                    self.win.push((self.ps[t] + 1, self.ps[t] + self.pm[t], false));
                }
            }
            pts = total;
        } else {
            let windows = sample >> 4;
            let (mut t, mut before) = (first, 0usize);
            for w in 0..windows {
                let g = (total - BLOCK) * w / (windows - 1);
                while t < last && (self.pm[t] < 2 || g >= before + self.pm[t] - 1) {
                    if self.pm[t] > 1 {
                        before += self.pm[t] - 1;
                    }
                    t += 1;
                }
                if t >= last {
                    break;
                }
                let from = self.ps[t] + 1;
                let at = from + g - before;
                let end = self.ps[t] + self.pm[t];
                let stop = (at + BLOCK).min(end);
                self.win.push((at, stop, at > from));
                pts += stop - at;
            }
        }

        let one = last - first == 1 && self.pm[first] - 1 <= BLOCK;
        let with_ema = !speed && (exact || total >= 48);
        let (mut c0, mut c1, mut c4) = (2i32, 2i32, 4i32);
        let (mut l0, mut l1) = (0, 0);
        let (mut k0, mut k1, mut k4) = (self.ek1, self.ek1, self.ek1);
        for w in 0..self.win.len() {
            let (start, end, inside) = self.win[w];
            self.st[..4].fill(0);
            if inside {
                self.paired_values(start - 1, 1, false, with_ema);
            }
            let mut i = start;
            while i < end {
                let cnt = (end - i).min(BLOCK);
                self.paired_values(i, cnt, !inside && i == start, with_ema);
                if one && !exact {
                    l0 = self.ls[0];
                    l1 = self.ls[1];
                } else if exact {
                    k0 = self.choose_k(0, cnt << 1, k0, self.ls[0], true, false, 2);
                    c0 += self.kbits;
                    k0 = k0.max(0);
                    k1 = self.choose_k(32, cnt << 1, k1, self.ls[1], true, false, 2);
                    c1 += self.kbits;
                    k1 = k1.max(0);
                    k4 = self.choose_k(64, cnt << 1, k4, self.ls[4], true, false, 2);
                    c4 += self.kbits;
                    k4 = k4.max(0);
                } else {
                    c0 += self.quick_bits(0, cnt << 1, self.ls[0], true, false) + 1;
                    c1 += self.quick_bits(32, cnt << 1, self.ls[1], true, false) + 1;
                    if with_ema {
                        c4 += self.quick_bits(64, cnt << 1, self.ls[4], true, false) + 1;
                    }
                }
                i += BLOCK;
            }
        }
        let (mut coord, best): (u32, i32);
        if one && !exact {
            self.ready = true;
            coord = (l1 < l0) as u32;
            let (diff, base) = if coord == 1 { (l0 - l1, l1) } else { (l1 - l0, l0) };
            if diff as f64 > CLEAR * (base + 3 * pts as i32) as f64 {
                if speed || (!has_closed4 && pts + 1 < SLOPE_FROM) {
                    return coord;
                }
                best = 2 + self.quick_bits((coord as usize) << 5, pts << 1, base, true, false) + 1;
            } else {
                c0 = 2 + self.quick_bits(0, pts << 1, l0, true, false) + 1;
                c1 = 2 + self.quick_bits(32, pts << 1, l1, true, false) + 1;
                coord = (c1 < c0) as u32;
                best = if coord == 1 { c1 } else { c0 };
            }
        } else {
            let mut b = c0;
            coord = 0;
            if c1 < b {
                b = c1;
                coord = 1;
            }
            if with_ema && (c4 as f64) < b as f64 * if exact { 1.0 } else { 1.0 - EMA_MIN } {
                b = c4;
                coord = 4;
            }
            best = b;
        }
        if speed {
            return coord;
        }

        let mut best_split = 1e9f64;
        let mut split_mode = -1i32;
        if has_closed4 {
            let budget: usize = if exact { 1_000_000_000 } else { 32 };
            let (mut co, mut ok1, mut ok2, mut checked) = (0i64, self.ek1, self.ek2, 0usize);
            let mut t = first;
            while t < last && checked < budget {
                if self.pm[t] > 1 {
                    co += self.ortho_path(
                        self.ps[t],
                        self.pm[t],
                        self.pc[t],
                        prec,
                        ok1,
                        ok2,
                        mf,
                        false,
                        !exact,
                        budget - checked,
                    ) as i64;
                    ok1 = self.rk1;
                    ok2 = self.rk2;
                    checked += self.or_steps;
                    if !exact && checked >= 16 && (co as f64) * (pts as f64) > (best as f64) * (checked as f64) {
                        break;
                    }
                }
                t += 1;
            }
            if checked > 0 {
                let sc = 3.0 + co as f64 * (pts as f64 / checked as f64);
                if sc < best_split {
                    best_split = sc;
                    split_mode = 3;
                }
            }
        }

        if exact || pts + 1 >= SLOPE_FROM {
            let mut hope = true;
            if !exact {
                self.hm = 0;
                self.hl = 0;
                self.hr = 0;
                for w in 0..self.win.len() {
                    let (s, e, inside) = self.win[w];
                    self.slope_hope(s, e, inside);
                }
                let h = self.hl.min(self.hm) + self.hr + 3 * pts as i64;
                hope = (h as f64) < best as f64 * (1.0 - if one { HOPE1 } else { HOPE });
            }
            if hope {
                let (mut c2, mut c5) = (2i32, 4i32);
                let (mut sk2, mut sk5, mut sm2, mut sm5) = (self.ek1, self.ek1, self.ek2, self.ek2);
                for w in 0..self.win.len() {
                    let (start, end, inside) = self.win[w];
                    self.st[4] = -1;
                    self.st[5..8].fill(0);
                    if inside {
                        self.slope_values(start - 1, 1, false);
                    }
                    let mut i = start;
                    while i < end {
                        let cnt = (end - i).min(BLOCK);
                        let first_blk = !inside && i == start;
                        self.slope_values(i, cnt, first_blk);
                        if first_blk {
                            let (z0a, z0b) = (self.z[96], self.z[128]);
                            let l0ab = 64 - clz(z0a) - clz(z0b);
                            self.z[144] = z0a;
                            self.z[145] = z0b;
                            for j in 1..cnt {
                                self.z[145 + j] = self.z[96 + j];
                            }
                            if exact {
                                sk2 = self.choose_k(144, cnt + 1, sk2, self.ls[2] + l0ab, false, false, 2);
                                c2 += self.kbits;
                            } else {
                                c2 += self.quick_bits(144, cnt + 1, self.ls[2] + l0ab, false, false) + 1;
                            }
                            for j in 1..cnt {
                                self.z[145 + j] = self.z[112 + j];
                            }
                            if exact {
                                sk5 = self.choose_k(144, cnt + 1, sk5, self.ls[5] + l0ab, false, false, 2);
                                c5 += self.kbits;
                            } else {
                                c5 += self.quick_bits(144, cnt + 1, self.ls[5] + l0ab, false, false) + 1;
                            }
                            if cnt > 1 {
                                if exact {
                                    sm2 = self.choose_k(129, cnt - 1, sm2, self.ls[3], false, true, 2);
                                    c2 += self.kbits;
                                    sm2 = sm2.max(0);
                                    sm5 = self.choose_k(129, cnt - 1, sm5, self.ls[3], false, true, 2);
                                    c5 += self.kbits;
                                    sm5 = sm5.max(0);
                                } else {
                                    let cm = self.quick_bits(129, cnt - 1, self.ls[3], false, true) + 1;
                                    c2 += cm;
                                    c5 += cm;
                                }
                            }
                        } else if exact {
                            sk2 = self.choose_k(96, cnt, sk2, self.ls[2], false, false, 2);
                            c2 += self.kbits;
                            sk5 = self.choose_k(112, cnt, sk5, self.ls[5], false, false, 2);
                            c5 += self.kbits;
                            sm2 = self.choose_k(128, cnt, sm2, self.ls[3], false, true, 2);
                            c2 += self.kbits;
                            sm2 = sm2.max(0);
                            sm5 = self.choose_k(128, cnt, sm5, self.ls[3], false, true, 2);
                            c5 += self.kbits;
                            sm5 = sm5.max(0);
                        } else {
                            let cm = self.quick_bits(128, cnt, self.ls[3], false, true) + 2;
                            c2 += self.quick_bits(96, cnt, self.ls[2], false, false) + cm;
                            c5 += self.quick_bits(112, cnt, self.ls[5], false, false) + cm;
                        }
                        i += BLOCK;
                    }
                }
                let c2f = if self.over { f64::INFINITY } else { c2 as f64 };
                if c2f < best_split {
                    best_split = c2f;
                    split_mode = 2;
                }
                if (c5 as f64) < best_split {
                    best_split = c5 as f64;
                    split_mode = 5;
                }
            }
        }
        let thresh = if exact {
            0.0
        } else if split_mode == 3 {
            ORTHO_MIN
        } else {
            SLOPE_MIN
        };
        if split_mode >= 0 && best_split < best as f64 * (1.0 - thresh) {
            split_mode as u32
        } else {
            coord
        }
    }

    // ------------------------------------------------------------ geometry path

    /// Quantizes a path into qa/qb; false if it isn't fast-path input.
    fn add_path(&mut self, s: Seq<'_>, kind: PathKind, la: usize, lo: usize, f: f64) -> bool {
        if s.dim != 2 {
            return false;
        }
        let n = s.len();
        let at = self.qa.len();
        self.qa.reserve(n + 1);
        self.qb.reserve(n + 1);
        for p in s.data.chunks_exact(2) {
            let (x, y) = (p[la] * f, p[lo] * f);
            if !fits(x, y) {
                self.qa.truncate(at);
                self.qb.truncate(at);
                return false;
            }
            self.qa.push(qh(x));
            self.qb.push(qh(y));
        }
        let closed = kind != PathKind::Points
            && n > 1
            && self.qa[at] == self.qa[at + n - 1]
            && self.qb[at] == self.qb[at + n - 1];
        if kind == PathKind::Ring && !closed {
            self.eopen = true;
        }
        self.ps.push(at);
        self.pm.push(n - closed as usize);
        self.pc.push(closed);
        true
    }

    fn collect_geo<'a, S: Source<'a>>(&mut self, g: S, depth: u32, f: f64) -> bool {
        match g.ty() {
            GeometryType::Point => match g.point() {
                None => true,
                Some(p) => self.add_path(p, PathKind::Points, 1, 0, f),
            },
            GeometryType::LineString => self.add_path(g.seq(), PathKind::Line, 1, 0, f),
            GeometryType::MultiPoint => self.add_path(g.seq(), PathKind::Points, 1, 0, f),
            GeometryType::MultiLineString => (0..g.len()).all(|i| self.add_path(g.part(i), PathKind::Line, 1, 0, f)),
            GeometryType::Polygon => (0..g.len()).all(|i| self.add_path(g.part(i), PathKind::Ring, 1, 0, f)),
            GeometryType::MultiPolygon => {
                (0..g.len()).all(|i| (0..g.rings(i)).all(|r| self.add_path(g.ring(i, r), PathKind::Ring, 1, 0, f)))
            }
            GeometryType::GeometryCollection => {
                depth < MAX_DEPTH && (0..g.len()).all(|i| self.collect_geo(g.member(i), depth + 1, f))
            }
        }
    }

    fn put_path_blocks(&mut self, at: usize, m: usize, closed: bool, mode: u32, prec: usize, mf: u32) {
        let end = at + m;
        if mode == 3 {
            self.ortho_path(at, m, closed, prec, self.ek1, self.ek2, mf, true, false, 1_000_000_000);
            self.ek1 = self.rk1;
            self.ek2 = self.rk2;
            self.ready = false;
            return;
        }
        if mode == 0 || mode == 1 || mode == 4 {
            let o1 = match mode {
                1 => 32,
                4 => 64,
                _ => 0,
            };
            let mut k1 = self.ek1;
            if !self.ready {
                self.st[0] = 0;
                self.st[1] = 0;
            }
            let mut i = at + 1;
            while i < end {
                let cnt = (end - i).min(BLOCK);
                if !self.ready {
                    self.paired_one(o1, mode, i, cnt, i == at + 1);
                }
                self.ready = false;
                let k = self.choose_k(o1, cnt << 1, k1, self.ls[mode as usize], true, false, mf);
                self.put_param(k, k1, 5);
                k1 = k.max(0);
                self.put_block(o1, o1 + cnt, cnt, k, k);
                i += BLOCK;
            }
            self.ek1 = k1;
            return;
        }
        let is_lin = mode == 5;
        let z1_off = if is_lin { 112 } else { 96 };
        let st_idx = if is_lin { 5 } else { 2 };
        self.st[4] = -1;
        self.st[5..8].fill(0);
        self.over = false;
        self.ready = false;
        let (mut k1, mut k2) = (self.ek1, self.ek2);
        let mut i = at + 1;
        while i < end {
            let cnt = (end - i).min(BLOCK);
            let first_blk = i == at + 1;
            self.slope_values(i, cnt, first_blk);
            if !is_lin && self.over {
                self.fail = true;
            }
            if first_blk {
                let (z0a, z0b) = (self.z[96], self.z[128]);
                let l0ab = 64 - clz(z0a) - clz(z0b);
                self.z[144] = z0a;
                self.z[145] = z0b;
                for j in 1..cnt {
                    self.z[145 + j] = self.z[z1_off + j];
                }
                let rk1 = self.choose_k(144, cnt + 1, k1, self.ls[st_idx] + l0ab, false, false, mf);
                self.put_param(rk1, k1, 5);
                k1 = rk1;
                let mut rk2 = k2;
                if cnt > 1 {
                    rk2 = self.choose_k(129, cnt - 1, k2, self.ls[3], false, true, mf);
                    self.put_param(rk2, k2, 5);
                    k2 = rk2.max(0);
                }
                self.put_pair(z0a, z0b, rk1, rk1);
                if cnt > 1 {
                    self.put_block(z1_off + 1, 129, cnt - 1, rk1, rk2);
                }
            } else {
                let rk1 = self.choose_k(z1_off, cnt, k1, self.ls[st_idx], false, false, mf);
                let rk2 = self.choose_k(128, cnt, k2, self.ls[3], false, true, mf);
                self.put_param(rk1, k1, 5);
                self.put_param(rk2, k2, 5);
                k1 = rk1;
                k2 = rk2.max(0);
                self.put_block(z1_off, 128, cnt, rk1, rk2);
            }
            i += BLOCK;
        }
        self.ek1 = k1;
        self.ek2 = k2;
    }

    fn put_position_fast(&mut self, lat: i32, lng: i32, prec: usize) {
        if self.estart {
            let a = zig32(lat.wrapping_sub(self.elat));
            let b = zig32(lng.wrapping_sub(self.elng));
            let l = 32 - (a | b).leading_zeros();
            if l == 0 {
                self.put(1, 0);
                return;
            }
            self.put(6, 31 + l as u64);
            self.put(l, a as u64);
            self.put(l, b as u64);
        } else {
            self.estart = true;
            self.put_trunc_anchor(lat as i64, lng as i64, prec);
        }
    }

    fn put_path_geo(&mut self, t: usize, kind: PathKind, mode: u32, prec: usize, mf: u32) {
        let (m, at) = (self.pm[t], self.ps[t]);
        if kind == PathKind::Line || (kind == PathKind::Ring && self.eopen) {
            self.put(1, self.pc[t] as u64);
        }
        self.put_count(m);
        if m == 0 {
            return;
        }
        self.put_position_fast(self.qa[at], self.qb[at], prec);
        if m > 1 {
            self.put_path_blocks(at, m, self.pc[t], mode, prec, mf);
        }
        self.elat = self.qa[at + m - 1];
        self.elng = self.qb[at + m - 1];
    }

    fn put_rings_geo(&mut self, n: usize, mode: u32, prec: usize, mf: u32) {
        if n == 1 {
            self.put(1, 1);
        } else {
            self.put(1, 0);
            self.put_count(n);
        }
        for _ in 0..n {
            let t = self.pi;
            self.pi += 1;
            self.put_path_geo(t, PathKind::Ring, mode, prec, mf);
        }
    }

    fn put_mode(&mut self, md: u32) {
        self.put(MODE_LEN[md as usize], MODE_VAL[md as usize]);
    }

    fn emit_geo<'a, S: Source<'a>>(&mut self, g: S, prec: usize, favor: Favor) {
        let mf = mf_of(favor);
        let pi = self.pi;
        match g.ty() {
            GeometryType::Point => {
                if g.point().is_none() {
                    self.put(1, 0);
                } else {
                    let at = self.ps[pi];
                    self.pi += 1;
                    self.put(1, 1);
                    let (lat, lng) = (self.qa[at], self.qb[at]);
                    self.put_position_fast(lat, lng, prec);
                    self.elat = lat;
                    self.elng = lng;
                }
            }
            GeometryType::GeometryCollection => {
                self.put_count(g.len());
                for i in 0..g.len() {
                    let m = g.member(i);
                    self.put(3, m.ty() as u64);
                    self.emit_geo(m, prec, favor);
                }
            }
            GeometryType::LineString | GeometryType::MultiPoint => {
                let md = if self.pm[pi] > 1 {
                    self.pick_mode_geo(pi, pi + 1, prec, favor)
                } else {
                    0
                };
                self.put_mode(md);
                self.pi += 1;
                let kind = if g.ty() == GeometryType::LineString {
                    PathKind::Line
                } else {
                    PathKind::Points
                };
                self.put_path_geo(pi, kind, md, prec, mf);
            }
            GeometryType::MultiLineString => {
                let n = g.len();
                let md = self.pick_mode_geo(pi, pi + n, prec, favor);
                self.put_mode(md);
                self.put_count(n);
                for _ in 0..n {
                    let t = self.pi;
                    self.pi += 1;
                    self.put_path_geo(t, PathKind::Line, md, prec, mf);
                }
            }
            GeometryType::Polygon => {
                let n = g.len();
                let md = self.pick_mode_geo(pi, pi + n, prec, favor);
                self.put_mode(md);
                self.put_rings_geo(n, md, prec, mf);
            }
            GeometryType::MultiPolygon => {
                let n = g.len();
                let rings: usize = (0..n).map(|i| g.rings(i)).sum();
                let md = self.pick_mode_geo(pi, pi + rings, prec, favor);
                self.put_mode(md);
                self.put_count(n);
                for i in 0..n {
                    self.put_rings_geo(g.rings(i), md, prec, mf);
                }
            }
        }
    }

    fn reset_collect(&mut self) {
        self.qa.clear();
        self.qb.clear();
        self.ps.clear();
        self.pm.clear();
        self.pc.clear();
        self.pi = 0;
        self.eopen = false;
        self.estart = false;
        self.ready = false;
        self.fail = false;
        self.too_many = false;
    }

    /// fastEncodeGeo: the geometry path for ordinary strings without Z or
    /// M. False if the input isn't for it.
    fn fast_encode_geo<'a, S: Source<'a>>(&mut self, g: S, line: Option<Seq<'a>>, o: &Opts, out: &mut String) -> bool {
        let (prec, f) = (o.prec, POW[o.prec]);
        let mf = mf_of(o.favor);
        let mut favor = o.favor;
        loop {
            self.reset_collect();
            let ok = match line {
                Some(s) => self.add_path(s, PathKind::Line, 0, 1, f),
                None => self.collect_geo(g, 0, f),
            };
            if !ok {
                return false;
            }
            if !self.qa.is_empty() {
                let (lat, lng) = (self.qa[0] as f64, self.qb[0] as f64);
                if !(lat >= -90.0 * f && lat <= 90.0 * f && lng >= -180.0 * f && lng <= 180.0 * f) {
                    return false;
                }
            }
            let ty = if line.is_some() { 1 } else { g.ty() as u32 };
            self.put_header(
                ty,
                prec,
                (self.eopen as u32) << 4 | if o.checksum { 2 } else { 0 },
                0,
                0,
                0,
                0,
            );
            self.ek1 = KI[prec];
            self.ek2 = 0;
            if line.is_some() {
                let md = if self.pm[0] > 1 {
                    self.pick_mode_geo(0, 1, prec, favor)
                } else {
                    0
                };
                self.put_mode(md);
                // JavaScript keeps the first favor's mf here, even on the retry.
                self.put_path_geo(0, PathKind::Line, md, prec, mf);
            } else {
                self.emit_geo(g, prec, favor);
            }
            if !self.fail {
                break;
            }
            favor = Favor::Speed;
        }
        let start = out.len();
        self.w.write_text(out);
        if o.checksum {
            push_checksum(out, start);
        }
        true
    }

    // ------------------------------------------------------------ short lines and rings

    /// shortEncode: a LineString or a one-ring Polygon of at most 17 coded
    /// points, without checksum. False if it isn't for this path.
    #[allow(clippy::too_many_arguments)]
    fn short_encode(
        &mut self,
        points: Seq<'_>,
        ring: bool,
        la: usize,
        lo: usize,
        prec: usize,
        favor: Favor,
        out: &mut String,
    ) -> bool {
        if points.dim != 2 {
            return false;
        }
        let n = points.len();
        let f = POW[prec];
        let speed = favor == Favor::Speed;
        let mf = speed as u32;
        let pt = |i: usize| {
            let p = points.at(i);
            (p[la] * f, p[lo] * f)
        };
        let (x, y) = pt(0);
        if !fits(x, y) {
            return false;
        }
        let (lat, lng) = (qh(x), qh(y));
        if !((lat as f64) >= -90.0 * f
            && (lat as f64) <= 90.0 * f
            && (lng as f64) >= -180.0 * f
            && (lng as f64) <= 180.0 * f)
        {
            return false;
        }
        let mut m = n;
        if n > 1 {
            let (x, y) = pt(n - 1);
            if !fits(x, y) {
                return false;
            }
            if qh(x) == lat && qh(y) == lng {
                m = n - 1;
            }
        }
        if ring && m == n {
            return false;
        }
        if m > 17 {
            return false;
        }
        let cnt = m - 1;
        let slope = !(speed || ring || m < SLOPE_FROM || (m <= 5 && m < n));
        let (mut pa, mut pb, mut va, mut vb) = (lat, lng, 0i32, 0i32);
        let (mut l0, mut l1) = (0i32, 0i32);
        let (mut hm, mut hl, mut hr) = (0i64, 0i64, 0i64);
        self.qa.clear();
        self.qb.clear();
        self.qa.push(lat);
        self.qb.push(lng);
        for i in 1..m {
            let j = i - 1;
            let (x, y) = pt(i);
            if !fits(x, y) {
                return false;
            }
            let (a, b) = (qh(x), qh(y));
            self.qa.push(a);
            self.qb.push(b);
            let (da, db) = (a.wrapping_sub(pa), b.wrapping_sub(pb));
            pa = a;
            pb = b;
            let (za, zb) = (zig32(da), zig32(db));
            self.z[j] = za;
            self.z[cnt + j] = zb;
            l0 += 64 - clz(za) - clz(zb);
            let (za, zb) = (zig32(da.wrapping_sub(va)), zig32(db.wrapping_sub(vb)));
            self.z[32 + j] = za;
            self.z[32 + cnt + j] = zb;
            l1 += 64 - clz(za) - clz(zb);
            if slope {
                let (mut a, mut b) = (abs32(da), abs32(db));
                if b > a {
                    core::mem::swap(&mut a, &mut b);
                }
                if a > 0 {
                    hm += 33 - clz32f(a as f64) as i64;
                }
                let r = abs32(va).max(abs32(vb));
                if a != r {
                    hl += 33 - clz32f((a - r).abs() as f64) as i64;
                }
                if r > 0 {
                    let c = (da as f64 * vb as f64 - db as f64 * va as f64).abs();
                    if c > 0.0 {
                        let bits = if c < 4_294_967_296.0 {
                            33 - clz32f(c)
                        } else {
                            65 - clz32f(c / 4_294_967_296.0)
                        };
                        let t = (bits - (32 - clz32f(r as f64))) as i64;
                        hr += t.max(1);
                    }
                } else if b > 0 {
                    hr += 33 - clz32f(b as f64) as i64;
                }
            }
            va = da;
            vb = db;
        }
        // The closing point was checked but isn't a coded point.
        if m < n {
            let (x, y) = pt(n - 1);
            self.qa.push(qh(x));
            self.qb.push(qh(y));
        }

        let closed = n - m;
        let (k1, k2) = (KI[prec], 0);
        let mut mode = 0u32;
        let mut best = 0i32;
        let mut ortho_ready = false;
        let mut known_k = -9;
        let (mut sk2, mut sk5, mut skm) = (0, 0, 0);
        if cnt > 1 {
            mode = (l1 < l0) as u32;
            let need_ortho = !speed && closed == 1 && m >= 4 && (m == 4 || self.ortho_hope(0, m, prec));
            let (diff, base) = if mode == 1 { (l0 - l1, l1) } else { (l1 - l0, l0) };
            if diff as f64 > CLEAR * (base + 3 * cnt as i32) as f64 {
                if slope || need_ortho {
                    best = 2 + self.quick_bits((mode as usize) << 5, cnt << 1, base, true, false) + 1;
                    known_k = self.qb_k;
                }
            } else {
                let c0 = 2 + self.quick_bits(0, cnt << 1, l0, true, false) + 1;
                let k0q = self.qb_k;
                let c1 = 2 + self.quick_bits(32, cnt << 1, l1, true, false) + 1;
                let k1q = self.qb_k;
                if c1 < c0 {
                    mode = 1;
                    best = c1;
                    known_k = k1q;
                } else {
                    mode = 0;
                    best = c0;
                    known_k = k0q;
                }
            }
            let mut best_split = 1e9f64;
            let mut sm = -1i32;
            if need_ortho {
                let co = 3 + self.ortho_path(0, m, true, prec, k1, 0, 1, false, false, 1_000_000_000);
                if (co as f64) < best_split {
                    best_split = co as f64;
                    sm = 3;
                    ortho_ready = true;
                }
            }
            if slope
                && !(sm == 3 && best_split < best as f64 * 0.94)
                && ((hl.min(hm) + hr + 3 * cnt as i64) as f64) < best as f64 * (1.0 - HOPE1)
            {
                self.st[4] = -1;
                self.st[5..8].fill(0);
                self.over = false;
                self.slope_values(1, cnt, true);
                let (z0a, z0b) = (self.z[96], self.z[128]);
                let l0ab = 64 - clz(z0a) - clz(z0b);
                self.z[144] = z0a;
                self.z[145] = z0b;
                for j in 1..cnt {
                    self.z[145 + j] = self.z[96 + j];
                }
                let cm = self.quick_bits(129, cnt - 1, self.ls[3], false, true) + 1;
                skm = self.qb_k;
                let c2 = if self.over {
                    f64::INFINITY
                } else {
                    (2 + self.quick_bits(144, cnt + 1, self.ls[2] + l0ab, false, false) + 1 + cm) as f64
                };
                sk2 = self.qb_k;
                for j in 1..cnt {
                    self.z[145 + j] = self.z[112 + j];
                }
                let c5 = (4 + self.quick_bits(144, cnt + 1, self.ls[5] + l0ab, false, false) + 1 + cm) as f64;
                sk5 = self.qb_k;
                ortho_ready = false;
                if c2 < best_split {
                    best_split = c2;
                    sm = 2;
                }
                if c5 < best_split {
                    best_split = c5;
                    sm = 5;
                }
            }
            if sm >= 0 && best_split < best as f64 * (1.0 - if sm == 3 { ORTHO_MIN } else { SLOPE_MIN }) {
                mode = sm as u32;
            }
        }

        let ty = if ring { 2 } else { 1 };
        let flag = if ring { 1 } else { closed as u64 };
        if prec < 7 {
            self.w.reset();
            let ml = MODE_LEN[mode as usize];
            let cl = if m < 8 { 4 } else { 6 };
            let v =
                ((((ty << 1 | (prec as u64 - 5)) << ml | MODE_VAL[mode as usize]) << 1 | flag) << cl) | (m as u64 + 8);
            self.put(5 + ml + cl, v);
        } else {
            self.put_header(ty as u32, prec, 0, 0, 0, 0, 0);
            self.put_mode(mode);
            self.put(1, flag);
            self.put_count(m);
        }
        self.put_trunc_anchor(lat as i64, lng as i64, prec);
        if cnt > 0 {
            if mode < 2 {
                let o1 = (mode as usize) << 5;
                let ml = if mode == 1 { l1 } else { l0 };
                let k = if known_k >= 0 && ml > 0 {
                    known_k
                } else {
                    self.choose_k(o1, cnt << 1, k1, ml, true, false, mf)
                };
                self.put_param(k, k1, 5);
                self.put_block(o1, o1 + cnt, cnt, k, k);
            } else if mode == 3 {
                if ortho_ready {
                    if self.or_n1 > 0 {
                        self.put_param(self.or_k1, k1, 5);
                    }
                    if self.or_n2 > 0 {
                        self.put_param(self.or_k2, 0, 5);
                    }
                    let (ok1, ok2) = (self.or_k1, self.or_k2);
                    self.emit_ortho_block(cnt, 0, cnt, true, ok1, ok2);
                } else {
                    self.ortho_path(0, m, true, prec, k1, 0, 1, true, false, 1_000_000_000);
                }
            } else {
                let z1_off = if mode == 5 { 112 } else { 96 };
                let rk1 = if mode == 5 { sk5 } else { sk2 };
                let rk2 = if self.ls[3] == 0 { -1 } else { skm };
                self.put_param(rk1, k1, 5);
                self.put_param(rk2, k2, 5);
                self.put_pair(self.z[96], self.z[128], rk1, rk1);
                self.put_block(z1_off + 1, 129, cnt - 1, rk1, rk2);
            }
        }
        self.w.write_text(out);
        true
    }

    // ------------------------------------------------------------ long lines

    /// streamEncodeLine: encodeLine for more than 64 points, sampled and
    /// written in one pass. False if it isn't for this line.
    fn stream_encode_line(&mut self, points: Seq<'_>, prec: usize, favor: Favor, out: &mut String) -> bool {
        if points.dim != 2 {
            return false;
        }
        let n = points.len();
        let f = POW[prec];
        let speed = favor == Favor::Speed;
        let mf = speed as u32;
        let pt = |i: usize| {
            let p = points.at(i);
            (p[0] * f, p[1] * f)
        };
        let (x, y) = pt(0);
        if !fits(x, y) {
            return false;
        }
        let (lat0, lng0) = (qh(x), qh(y));
        if !((lat0 as f64) >= -90.0 * f
            && (lat0 as f64) <= 90.0 * f
            && (lng0 as f64) >= -180.0 * f
            && (lng0 as f64) <= 180.0 * f)
        {
            return false;
        }
        let (x, y) = pt(n - 1);
        if !fits(x, y) {
            return false;
        }
        let m = if qh(x) == lat0 && qh(y) == lng0 { n - 1 } else { n };
        if m <= 64 {
            return false;
        }

        let total = m - 1;
        let windows = 4usize.max(10usize.min(total >> 6));
        let (mut c0, mut c1, mut c4) = (2i32, 2i32, 4i32);
        let mut pts = 0usize;
        self.qa.clear();
        self.qb.clear();
        self.win.clear();
        for w in 0..windows {
            let g = (total - BLOCK) * w / (windows - 1);
            let at = 1 + g;
            let stop = at + BLOCK;
            let inside = at > 1;
            let from = if inside { at - 2 } else { 0 };
            let q_start = self.qa.len();
            for i in from..stop {
                let (x, y) = pt(i);
                if !fits(x, y) {
                    return false;
                }
                self.qa.push(qh(x));
                self.qb.push(qh(y));
            }
            let w_start = q_start + if inside { 2 } else { 1 };
            self.win.push((w_start, self.qa.len(), inside));
            pts += BLOCK;
            self.st[..4].fill(0);
            if inside {
                self.paired_values(w_start - 1, 1, false, !speed);
            }
            self.paired_values(w_start, BLOCK, !inside, !speed);
            c0 += self.quick_bits(0, 32, self.ls[0], true, false) + 1;
            c1 += self.quick_bits(32, 32, self.ls[1], true, false) + 1;
            if !speed {
                c4 += self.quick_bits(64, 32, self.ls[4], true, false) + 1;
            }
        }

        let mut mode = 0u32;
        let mut best = c0;
        if c1 < best {
            best = c1;
            mode = 1;
        }
        if !speed && (c4 as f64) < best as f64 * (1.0 - EMA_MIN) {
            best = c4;
            mode = 4;
        }
        if !speed {
            self.hm = 0;
            self.hl = 0;
            self.hr = 0;
            for w in 0..self.win.len() {
                let (s, e, inside) = self.win[w];
                self.slope_hope(s, e, inside);
            }
            if (((self.hl.min(self.hm)) + self.hr + 3 * pts as i64) as f64) < best as f64 * (1.0 - HOPE) {
                let (mut c2, mut c5) = (2i32, 4i32);
                self.over = false;
                for w in 0..self.win.len() {
                    let (start, _, inside) = self.win[w];
                    self.st[4] = -1;
                    self.st[5..8].fill(0);
                    if inside {
                        self.slope_values(start - 1, 1, false);
                    }
                    self.slope_values(start, BLOCK, !inside);
                    if !inside {
                        let (z0a, z0b) = (self.z[96], self.z[128]);
                        let l0ab = 64 - clz(z0a) - clz(z0b);
                        self.z[144] = z0a;
                        self.z[145] = z0b;
                        for j in 1..BLOCK {
                            self.z[145 + j] = self.z[96 + j];
                        }
                        let cm = self.quick_bits(129, 15, self.ls[3], false, true) + 1;
                        c2 += self.quick_bits(144, 17, self.ls[2] + l0ab, false, false) + 1 + cm;
                        for j in 1..BLOCK {
                            self.z[145 + j] = self.z[112 + j];
                        }
                        c5 += self.quick_bits(144, 17, self.ls[5] + l0ab, false, false) + 1 + cm;
                    } else {
                        let cm = self.quick_bits(128, BLOCK, self.ls[3], false, true) + 2;
                        c2 += self.quick_bits(96, BLOCK, self.ls[2], false, false) + cm;
                        c5 += self.quick_bits(112, BLOCK, self.ls[5], false, false) + cm;
                    }
                }
                let c2f = if self.over { f64::INFINITY } else { c2 as f64 };
                let (sm, sb) = if (c5 as f64) < c2f { (5, c5 as f64) } else { (2, c2f) };
                if sb < best as f64 * (1.0 - SLOPE_MIN) {
                    mode = sm;
                }
            }
        }

        self.too_many = false;
        self.put_header(1, prec, 0, 0, 0, 0, 0);
        self.put_mode(mode);
        self.put(1, (n - m) as u64);
        self.put_count(m);
        self.put_trunc_anchor(lat0 as i64, lng0 as i64, prec);

        let (mut pa, mut pb, mut va, mut vb) = (lat0, lng0, 0i32, 0i32);
        let (mut k1, mut k2) = (KI[prec], 0);
        if mode == 0 || mode == 1 || mode == 4 {
            let lin = if mode == 1 { -1 } else { 0 };
            let mut i = 1;
            while i < m {
                let cnt = (m - i).min(BLOCK);
                let mut len = 0;
                for j in 0..cnt {
                    let idx = i + j;
                    let (x, y) = pt(idx);
                    if !fits(x, y) {
                        return false;
                    }
                    let (a, b) = (qh(x), qh(y));
                    let (da, db) = (a.wrapping_sub(pa), b.wrapping_sub(pb));
                    pa = a;
                    pb = b;
                    let (ra, rb);
                    if mode == 4 {
                        (ra, rb) = (da.wrapping_sub(va), db.wrapping_sub(vb));
                        if idx == 1 {
                            va = da;
                            vb = db;
                        } else {
                            va = va.wrapping_add(da) >> 1;
                            vb = vb.wrapping_add(db) >> 1;
                        }
                    } else {
                        (ra, rb) = (da.wrapping_sub(va & lin), db.wrapping_sub(vb & lin));
                        va = da;
                        vb = db;
                    }
                    let (ra, rb) = (zig32(ra), zig32(rb));
                    self.z[j] = ra;
                    self.z[cnt + j] = rb;
                    len += 64 - clz(ra) - clz(rb);
                }
                let rk = self.choose_k(0, cnt << 1, k1, len, true, false, mf);
                self.put_param(rk, k1, 5);
                k1 = rk.max(0);
                self.put_block(0, cnt, cnt, rk, rk);
                i += BLOCK;
            }
        } else {
            let is_lin = mode == 5;
            let (mut sw, mut s, mut g, mut p_m) = (-1i32, 0i32, 0i32, 0i32);
            let mut i = 1;
            while i < m {
                let cnt = (m - i).min(BLOCK);
                let first_blk = i == 1;
                let (mut l1, mut l2, mut z0a, mut z0b) = (0, 0, 0u32, 0u32);
                for j in 0..cnt {
                    let idx = i + j;
                    let (x, y) = pt(idx);
                    if !fits(x, y) {
                        return false;
                    }
                    let (a, b) = (qh(x), qh(y));
                    let (da, db) = (a.wrapping_sub(pa), b.wrapping_sub(pb));
                    pa = a;
                    pb = b;
                    if idx == 1 {
                        z0a = zig32(da);
                        z0b = zig32(db);
                        self.z[144] = z0a;
                        self.z[145] = z0b;
                        l1 += 64 - clz(z0a) - clz(z0b);
                        sw = if abs32(db) >= abs32(da) { -1 } else { 0 };
                        let (big, small) = if sw != 0 { (db, da) } else { (da, db) };
                        s = div_slope(small, big);
                        p_m = big;
                        g = if big != 0 { big >> 31 } else { 0 };
                        continue;
                    }
                    let (big, small) = if sw != 0 { (db, da) } else { (da, db) };
                    let ev = small.wrapping_sub(slope_mul(big, s));
                    let ez = zig32(ev);
                    self.z[128 + j] = ez;
                    l2 += 32 - clz(ez);
                    let mz = if is_lin {
                        zig32(big.wrapping_sub(p_m))
                    } else {
                        let u = (big ^ g).wrapping_sub(g);
                        if u < -536_870_912 {
                            return false;
                        }
                        if u < 0 {
                            ((!u) as i64 * 8 + 7) as u32
                        } else {
                            (u as i64 + ((u as f64 * SEVENTH) as i64)) as u32
                        }
                    };
                    if first_blk {
                        self.z[145 + j] = mz;
                    } else {
                        self.z[96 + j] = mz;
                    }
                    l1 += 32 - clz(mz);
                    p_m = big;
                    let (adm, ad_m) = (abs32(small), abs32(big));
                    if adm > ad_m {
                        sw = !sw;
                        s = if adm < 512 {
                            let qv = big.wrapping_mul(INV[adm as usize]) >> 12;
                            let sg = small >> 31;
                            (qv ^ sg).wrapping_sub(sg)
                        } else {
                            div32(big.wrapping_shl(12), small)
                        };
                        p_m = small;
                    } else {
                        let ds = if ad_m < 512 {
                            let qv = ev.wrapping_mul(INV[ad_m as usize]) >> 12;
                            let sg = big >> 31;
                            let d = (qv ^ sg).wrapping_sub(sg);
                            if ad_m < 4 {
                                d >> 1
                            } else {
                                d
                            }
                        } else {
                            div32(ev.wrapping_shl(12), big)
                        };
                        s = s.wrapping_add(ds);
                    }
                    if p_m != 0 {
                        g = p_m >> 31;
                    }
                }
                if first_blk {
                    let rk1 = self.choose_k(144, cnt + 1, k1, l1, false, false, mf);
                    let rk2 = self.choose_k(129, cnt - 1, k2, l2, false, true, mf);
                    self.put_param(rk1, k1, 5);
                    self.put_param(rk2, k2, 5);
                    k1 = rk1;
                    k2 = rk2.max(0);
                    self.put_pair(z0a, z0b, rk1, rk1);
                    self.put_block(146, 129, cnt - 1, rk1, rk2);
                } else {
                    let rk1 = self.choose_k(96, cnt, k1, l1, false, false, mf);
                    let rk2 = self.choose_k(128, cnt, k2, l2, false, true, mf);
                    self.put_param(rk1, k1, 5);
                    self.put_param(rk2, k2, 5);
                    k1 = rk1;
                    k2 = rk2.max(0);
                    self.put_block(96, 128, cnt, rk1, rk2);
                }
                i += BLOCK;
            }
        }
        if self.too_many {
            return false;
        }
        self.w.write_text(out);
        true
    }

    // ------------------------------------------------------------ entry points

    /// `encode(geometry, options)`.
    pub(crate) fn encode<'a, S: Source<'a>>(&mut self, g: S, o: &Opts, out: &mut String) -> Result<(), Error> {
        let start = out.len();
        let (prec, f) = (o.prec, POW[o.prec]);
        if prec < 8 {
            if prec >= 5 && !o.checksum && o.favor != Favor::Size {
                match g.ty() {
                    GeometryType::Point => match g.point() {
                        None => {
                            self.put_header(0, prec, 0, 0, 0, 0, 0);
                            self.put(1, 0);
                            self.w.write_text(out);
                            return Ok(());
                        }
                        Some(p) if p.dim == 2 => {
                            let (x, y) = (p.data[1] * f, p.data[0] * f);
                            if fits(x, y) {
                                let (lat, lng) = (qh(x), qh(y));
                                let (la, ln) = (lat as f64, lng as f64);
                                if la >= -90.0 * f && la <= 90.0 * f && ln >= -180.0 * f && ln <= 180.0 * f {
                                    self.put_header(0, prec, 0, 0, 0, 0, 0);
                                    self.put(1, 1);
                                    self.put_trunc_anchor(lat as i64, lng as i64, prec);
                                    self.w.write_text(out);
                                    return Ok(());
                                }
                            }
                        }
                        _ => {}
                    },
                    GeometryType::LineString => {
                        let s = g.seq();
                        if s.len() > 0 && s.len() <= 17 && self.short_encode(s, false, 1, 0, prec, o.favor, out) {
                            return Ok(());
                        }
                    }
                    GeometryType::Polygon if g.len() == 1 => {
                        let r = g.part(0);
                        if r.len() > 1 && r.len() <= 18 && self.short_encode(r, true, 1, 0, prec, o.favor, out) {
                            return Ok(());
                        }
                    }
                    _ => {}
                }
            }
            if self.fast_encode_geo(g, None, o, out) {
                return self.finish(out, start);
            }
        }
        out.truncate(start);
        crate::slow::encode(self, g, None, o, out)
    }

    /// `encodeLine(points, options)`: `[lat, lng]` points as a LineString.
    pub(crate) fn encode_line<'a, S: Source<'a>>(
        &mut self,
        dummy: S,
        s: Seq<'a>,
        o: &Opts,
        out: &mut String,
    ) -> Result<(), Error> {
        let start = out.len();
        let prec = o.prec;
        if prec < 8 {
            if s.len() == 0 {
                self.put_header(1, prec, if o.checksum { 2 } else { 0 }, 0, 0, 0, 0);
                self.put(7, 8);
                self.w.write_text(out);
                if o.checksum {
                    push_checksum(out, start);
                }
                return Ok(());
            }
            if prec >= 5 && !o.checksum && o.favor != Favor::Size {
                if s.len() <= 18 {
                    if self.short_encode(s, false, 0, 1, prec, o.favor, out) {
                        return Ok(());
                    }
                } else if s.len() > 64 && self.stream_encode_line(s, prec, o.favor, out) {
                    return Ok(());
                }
                out.truncate(start);
            }
            if self.fast_encode_geo(dummy, Some(s), o, out) {
                return self.finish(out, start);
            }
        }
        out.truncate(start);
        // encodeLine's slow path keeps every extra value at the main precision.
        let o = Opts {
            zp: prec,
            mp: prec,
            ..*o
        };
        crate::slow::encode(self, dummy, Some(s), &o, out)
    }

    fn finish(&mut self, out: &mut String, start: usize) -> Result<(), Error> {
        if self.too_many {
            out.truncate(start);
            return Err(Error::CountTooLarge);
        }
        Ok(())
    }
}

/// Class, extra-part width and extra part of a Rice-T6 quotient.
#[inline]
pub(crate) fn class_of(q: u64) -> (u32, u32, u64) {
    if q < 6 {
        (q as u32, 0, 0)
    } else {
        let v = q - 2;
        let n = bitlen64(v) - 1;
        (n + 4, n, v - (1 << n))
    }
}
