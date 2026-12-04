// Geotini format, version 1: reference codec written directly from SPEC.md, one bit at a time.
//
//   encode(geometry, options = 5, trace?)  ->  string    GeoJSON geometry, [lng, lat(, z(, m))]
//   decode(string)                         ->  geometry
//   encodeLine(points, options = 5)        ->  string    [[lat, lng], ...] as LineString
//   decodeLine(string)                     ->  [[lat, lng], ...]
//   inspect(string)                        ->  { type, precision, ..., choices, geometry }
//   canonical(string)                      ->  the canonical string for the same geometry and options
//
// The binary form (SPEC.md section 23) holds the same bits, 8 to a byte:
//
//   encodeBytes, decodeBytes, encodeLineBytes, decodeLineBytes, inspectBytes
//   and canonicalBytes are the six above for a Uint8Array
//   toBytes(string) -> Uint8Array and fromBytes(Uint8Array) -> string convert
//
// options: precision (0..15) or { precision, zPrecision, mPrecision, checksum, mode, choices }
// trace(label, bits): optional callback used by scripts/example.js to print worked examples.
//
// The encoder is the canonical encoder of SPEC.md section 16.4: it prices every
// mode and every Rice parameter in whole bits and keeps the cheapest, so the
// same geometry and options give the same string in every implementation.
/* @ts-self-types="../types/reference.d.ts" */
import { GeotiniError } from './error.js';

export const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const TYPES = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'];
export const KI = [0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36];
export const COS2_17 = [4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16];

const BLOCK = 16;
const MAX_DEPTH = 32;
const MAX_ZEROS = 23;
const MAX_COUNT = 134217719;
// A decoder's own limits (SPEC.md section 14), the same as the fast codec's.
// No string of more than MAX_LENGTH characters is taken. Below that the
// caller says how long a string may be and how much it may hold, with
// maxLength and maxPositions, and these are what holds when it doesn't.
const MAX_LENGTH = 2 ** 28;
// The same for a binary value, in bytes: as many bits as MAX_LENGTH characters.
const MAX_BYTES = 3 * 2 ** 26;
const DEFAULT_MAX_LENGTH = 2 ** 24, DEFAULT_MAX_POSITIONS = 2 ** 20;
const LIMIT = 2 ** 50;
const I32_MIN = -(2 ** 31), I32_MAX = 2 ** 31 - 1;
const POW = Array.from({ length: 16 }, (_, p) => 10 ** p);
const MODE_NAMES = ['delta', 'd2', 'slope-fold', 'ortho', 'ema', 'slope-lin'];

export { GeotiniError };

// What's being decoded, for the messages: a string, or a binary value.
let WHAT = 'string';
const invalid = (why, code) => {
  throw new GeotiniError(code, `Invalid geotini ${WHAT}: ` + why);
};
// LIMIT_EXCEEDED isn't about the string, which may be valid, so the message
// names the option that decides.
const overLimit = (what) => {
  throw new GeotiniError('LIMIT_EXCEEDED', `The ${WHAT} ` + what + ' allows');
};

// A Uint8Array, from this realm or another one (a vm context, an iframe),
// where instanceof is false: the internal name of a typed array, through
// this realm's getter, which a property can't fake.
const TA_NAME = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
const isBytes = (b) => b instanceof Uint8Array || TA_NAME.call(b) === 'Uint8Array';

// Pure-integer helpers
const i32 = (x) => x | 0;
const bitLength = (x) => {
  let n = 0;
  for (; x >= 1; x = Math.floor(x / 2)) n++;
  return n;
};
const fitsI32 = (x) => x >= I32_MIN && x <= I32_MAX;
const zig32 = (v) => ((v << 1) ^ (v >> 31)) >>> 0;
const unzig32 = (z) => (z >>> 1) ^ -(z & 1);
const zigBig = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
const unzigBig = (z) => (z % 2 ? -(z + 1) / 2 : z / 2);
// Every int32 has a fold: below -2^29 it's the fold of u + 2^32, which
// unfold7 wraps back to u.
const fold7 = (u) => {
  if (u < -536870912) u += 4294967296;
  return u < 0 ? (-u - 1) * 8 + 7 : u + Math.floor(u / 7);
};
const unfold7 = (z) => (z % 8 === 7 ? i32(~(z >>> 3)) : i32(z - (z >>> 3)));
const div32 = (a, b) => (b === 0 ? 0 : i32(Math.trunc(i32(a) / i32(b))));

// Pure-integer reciprocal table for |b| in 1..511
export const INV = Int32Array.from({ length: 512 }, (_, d) => (d ? Math.floor((16777216 + (d >> 1)) / d) : 0));

export function divSlope(a, b) {
  a = i32(a);
  b = i32(b);
  if (b === 0) return 0;
  const ad = Math.abs(b);
  if (ad < 512) {
    const q = Math.imul(a, INV[ad]) >> 12;
    return b < 0 ? i32(-q) : q;
  }
  return div32(i32(a << 12), b);
}

// 4096 cos²(latitude) for a path that starts at the integer latitude lat0, or
// 4096 when lat0 isn't a latitude (beyond 90 degrees): the coordinates are
// then taken as planar. a / (d / 256) is floor(256 a / d) exactly: d / 256
// is exact in a double, and the quotient is never within an ulp of the next
// integer (256 a < 2^53 below precision 7, and d / 256 is an integer from 7).
export function cos2Int(lat0, prec) {
  const a = Math.abs(lat0), d = 90 * POW[prec];
  if (a > d) return 4096;
  const u = Math.floor(a / (d / 256));
  const idx = u >> 4;
  if (idx >= 16) return 16;
  const rem = u & 15;
  return (COS2_17[idx] * (16 - rem) + COS2_17[idx + 1] * rem + 8) >> 4;
}

// Where the short codes of the first position start, in whole degrees of
// latitude and longitude, for precisions 0 to 7 (SPEC.md section 7).
const SHORT_FROM = [[-10, -10], [29, -5], [-65, -125], [-15, -10], [23, -10], [-65, -140], [-15, -30], [19, -10]];

// Truncated binary anchor parameters for precisions 0..7
export const ANCHOR = POW.slice(0, 8).map((f, p) => {
  const NA = 180 * f + 1, NB = 360 * f + 1;
  const bA = bitLength(NA) - 1, bB = bitLength(NB) - 1;
  const TA = 2 ** (bA + 1) - NA, TB = 2 ** (bB + 1) - NB;
  return { NA, NB, bA, bB, TA, TB, offA: -SHORT_FROM[p][0] * f, offB: -SHORT_FROM[p][1] * f, maxA: 90 * f, maxB: 180 * f };
});

// CRC-32C (Castagnoli) over the ASCII bytes of a string or over the bytes of
// a Uint8Array, or over the first `length` of them
export function crc32c(str, length = str.length) {
  const text = typeof str === 'string';
  let crc = 0xffffffff;
  for (let i = 0; i < length; i++) {
    crc ^= text ? str.charCodeAt(i) : str[i];
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0x82f63b78 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------- predictors (32-bit exact)

function slopeInit() {
  return { sw: -1, s: 0, g: 0, pM: 0 };
}

function slopeStep1(st, da, db) {
  st.sw = Math.abs(db) >= Math.abs(da) ? -1 : 0;
  const dM = st.sw ? db : da, dm = st.sw ? da : db;
  st.s = dM !== 0 ? divSlope(dm, dM) : 0;
  st.pM = dM;
  st.g = dM !== 0 ? (dM >> 31) : 0;
}

function slopeUpdate(st, dM, dm, err) {
  st.pM = dM;
  if (Math.abs(dm) > Math.abs(dM)) {
    st.sw = ~st.sw;
    st.s = divSlope(dM, dm);
    st.pM = dm;
  } else if (err !== 0 && dM !== 0) {
    let ds = divSlope(err, dM);
    if (Math.abs(dM) < 4) ds >>= 1;
    st.s = i32(st.s + ds);
  }
  if (st.pM !== 0) st.g = st.pM >> 31;
}

function orthoInit(lat0, lng0, prec) {
  const c2 = cos2Int(lat0, prec);
  return { lat0, lng0, c2, c2s: c2 >> 4, swU: 0, sU: 0, swV: 0, sV: 0, maxL1: 0, nextV: 1, da1: 0, db1: 0 };
}

function orthoSetFrame(st, ua, ub) {
  ua = i32(ua);
  ub = i32(ub);
  while (Math.abs(ua) >= 262144 || Math.abs(ub) >= 262144) {
    ua >>= 1;
    ub >>= 1;
  }
  const va = i32(-((Math.imul(st.c2, ub) + 2048) >> 12));
  const vb = ua;
  if (Math.abs(ub) >= Math.abs(ua)) { st.swU = 1; st.sU = divSlope(ua, ub); }
  else { st.swU = 0; st.sU = divSlope(ub, ua); }
  if (Math.abs(vb) >= Math.abs(va)) { st.swV = 1; st.sV = divSlope(va, vb); }
  else { st.swV = 0; st.sV = divSlope(vb, va); }
}

function orthoStep1(st, da, db) {
  st.da1 = da;
  st.db1 = db;
  orthoSetFrame(st, da, db);
  st.maxL1 = Math.abs(da) + Math.abs(db);
  st.nextV = 1;
}

// curLat and curLng can be past 32 bits in a wide string: i32 wraps the
// exact difference.
function orthoClosingPred(st, curLat, curLng, m) {
  if (m === 4) return [i32(-st.da1), i32(-st.db1)];
  const sw = st.nextV ? st.swV : st.swU;
  const s = st.nextV ? st.sV : st.sU;
  const pA = sw ? (s >> 4) : 256;
  const pB = sw ? 256 : (s >> 4);
  const wB = (st.c2s * pB + 128) >> 8;
  const denom = pA * pA + wB * pB;
  if (denom <= 0) return [0, 0];
  const remA = i32(st.lat0 - curLat);
  const remB = i32(st.lng0 - curLng);
  const num = remA * pA + remB * wB;
  return [i32(Math.trunc((num * pA) / denom)), i32(Math.trunc((num * pB) / denom))];
}

function orthoUpdate(st, da, db, err) {
  const osw = st.nextV ? st.swU : st.swV;
  const os = st.nextV ? st.sU : st.sV;
  const oM = osw ? db : da, om = osw ? da : db;
  const oerr = i32(om - ((Math.imul(oM, os) + 2048) >> 12));
  const stayed = Math.abs(err) <= Math.abs(oerr);
  const wasU = st.nextV ? !stayed : stayed;
  st.nextV = wasU ? 1 : 0;
  const l1 = Math.abs(da) + Math.abs(db);
  if (Math.abs(da) < 262144 && Math.abs(db) < 262144 && l1 > st.maxL1) {
    st.maxL1 = l1;
    if (wasU) orthoSetFrame(st, da, db);
    else orthoSetFrame(st, db, i32(-div32(i32(da << 12), st.c2)));
  }
}

// ---------------------------------------------------------------- decoding

// The 6 bits of each character, by character code, and -1 for a character
// outside the alphabet.
const VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) VALUE[ALPHABET.charCodeAt(i)] = i;

// The UTF-8 bytes of a string, what maxLength counts (SPEC.md section 14).
// A lone surrogate counts the 3 bytes of the U+FFFD that stands for it.
function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

// Reads a string one bit at a time, the most significant bit of each
// character first. A bit is taken from its character when it's asked for, so
// reading takes no memory of its own, however long the string is. (It once
// unpacked the whole string into an array of bits before the header was
// read: 100 MB for a megabyte of characters, valid or not.)
//
// With `binary` the source is a Uint8Array, the binary form of SPEC.md
// section 23: the same bits, 8 to a byte. `unit` is how many bits one
// character or one byte gives. Nothing else about reading differs, and the
// three places that count characters or bytes are here: the length, the
// check, and the padding at the end.
class Reader {
  constructor(src, maxLength, binary) {
    // The length is judged before anything is read, whatever the string holds:
    // its bytes, or the UTF-8 bytes of its characters.
    if ((binary ? src.length : utf8Length(src)) > maxLength) overLimit('is longer than maxLength');
    if (src.length === 0) invalid(binary ? 'no bytes' : 'empty string', 'TRUNCATED');
    // Every character is checked before any bit is read (SPEC.md section 2).
    // A byte can have any value, so a binary value has nothing to check here.
    if (!binary) {
      for (let i = 0; i < src.length; i++) {
        const c = src.charCodeAt(i);
        if (c > 127 || VALUE[c] < 0) invalid('character outside base64url alphabet', 'BAD_CHARACTER');
      }
    }
    this.src = src;
    this.unit = binary ? 8 : 6;
    this.pos = 0; // the next bit to read
    this.end = src.length * this.unit; // one past the last bit: the end of the string, or the start of its check
  }
  get left() {
    return this.end - this.pos;
  }
  bit() {
    if (this.pos >= this.end) invalid('truncated', 'TRUNCATED');
    const unit = this.unit, at = Math.floor(this.pos / unit);
    const value = unit === 8 ? this.src[at] : VALUE[this.src.charCodeAt(at)];
    return (value >> (unit - 1 - (this.pos++ % unit))) & 1;
  }
  // The check at the end of the string, against the CRC-32C of everything
  // before it. kind is the header's field: 1 short, 2 full. A string keeps
  // 12 bits of the CRC in 2 characters, or all 32 and 4 zero bits in 6
  // (SPEC.md section 12). A binary value keeps 16 bits in 2 bytes, or all 32
  // in 4 (section 23.2). From then on the string ends where the check starts.
  verifyCheck(kind) {
    const binary = this.unit === 8, tailLen = kind === 1 ? 2 : binary ? 4 : 6;
    if (this.src.length < 3 + tailLen) invalid('truncated checksum', 'TRUNCATED');
    const body = this.src.length - tailLen, crc = crc32c(this.src, body), resume = this.pos;
    this.pos = body * this.unit;
    let matches;
    if (binary) matches = kind === 2 ? this.read(32) === crc : this.read(16) === crc >>> 16;
    else matches = kind === 2 ? this.read(32) === crc && this.read(4) === 0 : this.read(12) === crc >>> 20;
    if (!matches) invalid('checksum mismatch', 'CHECKSUM');
    this.pos = resume;
    this.end = body * this.unit;
  }
  read(n) {
    let v = 0;
    while (n-- > 0) v = v * 2 + this.bit();
    return v;
  }
  unary(max) {
    let c = 0;
    while (this.bit() === 0) {
      if (++c > max) invalid('value too large', 'OUT_OF_RANGE');
    }
    return c;
  }
  count() {
    let zeros = 0;
    while (this.bit() === 0) {
      if (++zeros > MAX_ZEROS) invalid('count too large', 'COUNT_TOO_LARGE');
    }
    return (2 ** zeros + this.read(zeros) - 1) * 8 + this.read(3);
  }
  // A container count: every part takes at least `each` bits, so a count
  // that needs more than are left is a string cut short.
  bounded(each) {
    const n = this.count();
    if (n * each > this.left) invalid('count exceeds remaining input', 'TRUNCATED');
    return n;
  }
  sized() {
    const n = this.read(6);
    if (n > 53) invalid('sized number length above 53', 'OUT_OF_RANGE');
    const z = this.read(n);
    if (n > 0 && z < 2 ** (n - 1)) invalid('sized number not canonical', 'NON_CANONICAL');
    return z;
  }
  // The long form's codes max + 1 and max + 2 are the parameters -1 and -2.
  param(prev, width, max, minTarget) {
    let zeros = 0;
    while (zeros < 8 && this.bit() === 0) zeros++;
    let k;
    if (zeros < 8) {
      k = prev + unzigBig(zeros);
      if (k < minTarget || k > max) invalid('Rice parameter out of range', 'OUT_OF_RANGE');
    } else {
      const t = this.read(width);
      if (t > max + 2) invalid('Rice parameter out of range', 'OUT_OF_RANGE');
      k = t > max ? max - t : t;
      if (zigBig(k - prev) < 8) invalid('Rice parameter not in shortest form', 'NON_CANONICAL');
      if (k < minTarget) invalid('Rice parameter out of range', 'OUT_OF_RANGE');
    }
    return k;
  }
  // Rice-T6 quotient given class c and k, enforcing z < 2^maxBits
  quotient(c, k, maxBits) {
    const maxQ = 2 ** (maxBits - k);
    let q;
    if (c < 6) {
      q = c;
    } else {
      const n = c - 4;
      if (n + k >= maxBits) invalid('value too large', 'OUT_OF_RANGE');
      q = 2 ** n + this.read(n) + 2;
    }
    if (q >= maxQ) invalid('value too large', 'OUT_OF_RANGE');
    return q;
  }
  pair(k1, k2, maxBits) {
    const c1 = this.unary(maxBits + 3 - k1);
    const c2 = this.unary(maxBits + 3 - k2);
    const f1 = this.read(k1);
    const f2 = this.read(k2);
    const q1 = this.quotient(c1, k1, maxBits);
    const q2 = this.quotient(c2, k2, maxBits);
    return [q1 * 2 ** k1 + f1, q2 * 2 ** k2 + f2];
  }
  single(k, maxBits) {
    const c = this.unary(maxBits + 3 - k);
    const f = this.read(k);
    const q = this.quotient(c, k, maxBits);
    return q * 2 ** k + f;
  }
  mode() {
    const b0 = this.bit(), b1 = this.bit();
    if (b0 === 0) return b1; // 00 -> 0 (delta), 01 -> 1 (d2)
    if (b1 === 0) return 2; // 10 -> 2 (slope-fold)
    if (this.bit() === 0) return 3; // 110 -> 3 (ortho)
    return 4 + this.bit(); // 1110 -> 4 (ema), 1111 -> 5 (slope-lin)
  }
  // Fewer bits than one character or one byte gives may be left, all zero.
  finish() {
    if (this.left > this.unit - 1) invalid('trailing data', 'TRAILING_DATA');
    while (this.left > 0) if (this.bit() !== 0) invalid('non-zero padding', 'TRAILING_DATA');
  }
}

function readTruncCoord(r, N, b, T, off, maxVal) {
  const v = r.read(b);
  let u;
  if (v < T) {
    u = v;
  } else {
    u = v * 2 + r.bit() - T;
    if (u >= N) invalid('first position out of globe bounds', 'OUT_OF_RANGE');
  }
  let val = u - off;
  if (val > maxVal) val -= N;
  if (val < -maxVal) val += N;
  return val;
}

// rec, when given, collects the header fields and the coding choices: the
// mode of each geometry (modes) and every Rice parameter (k), each in the
// order they're read, and the predictor bit of each extra coordinate (pred).
// With needCheck, a string that carries no check is refused like one whose
// check fails: damage to the first characters can turn a checked string into
// an unchecked one, and only the reader knows a check was meant to be there.
// With binary, str is a Uint8Array: the binary form (SPEC.md section 23).
function decodeCore(str, expectLine, rec, options, binary = false) {
  if (binary ? !isBytes(str) : typeof str !== 'string') throw new TypeError(binary ? 'Expected a Uint8Array' : 'Expected a string');
  WHAT = binary ? 'value' : 'string';
  const { needCheck, maxLength, maxPositions } = decodeOptions(options, binary);
  const r = new Reader(str, maxLength, binary);
  // What the string has put in the result so far, against maxPositions: one
  // for every geometry and every polygon where it begins, and for a path,
  // when its count is read, one for itself and one for every position. So a
  // string that holds too much is refused at the count, before the work.
  let counted = 0;
  const count = (n) => {
    counted += n;
    if (counted > maxPositions) overLimit('holds more than maxPositions');
  };

  // Header
  let type, prec;
  const o = { wide: 0, open: 0, z: 0, m: 0, check: 0 };
  if (r.bit() === 0) {
    // 0 t2(2) p6(1)
    const t2 = r.read(2), p6 = r.bit();
    type = [0, 1, 2, 5][t2];
    prec = 5 + p6;
  } else if (r.bit() === 0) {
    // 10 s2(2) p6(1)
    const s2 = r.read(2), p6 = r.bit();
    if (s2 < 3) {
      type = [3, 4, 6][s2];
      prec = 5 + p6;
    } else {
      type = p6 ? 2 : 1;
      prec = 7;
    }
  } else if (r.bit() === 0) {
    // 110 s3(3)
    const s3 = r.read(3);
    if (s3 >= 5) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
    type = [0, 3, 4, 5, 6][s3];
    prec = 7;
  } else {
    if (r.bit() === 1) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
    // 1110: the extended header. All 13 bits are read before any is judged,
    // and the check, when there is one, is verified first: a damaged header
    // is then a CHECKSUM refusal, whatever its other bits say.
    type = r.read(3);
    prec = r.read(4);
    o.wide = r.bit();
    o.open = r.bit();
    o.z = r.bit();
    o.m = r.bit();
    o.check = r.read(2);
    if (o.check === 3) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
    if (needCheck && !o.check) invalid(`a check was required and the ${WHAT} has none`, 'CHECKSUM');
    if (o.check) r.verifyCheck(o.check);
    if (type === 7) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
    if (o.m && !o.z) invalid('a fourth coordinate without a third is reserved for a later version', 'UNSUPPORTED_VERSION');
    if (prec > 7 && !o.wide) invalid('precision above 7 requires wide option', 'BAD_HEADER');
    const anyOpt = o.wide || o.open || o.z || o.m || o.check;
    if (!anyOpt && prec >= 5 && prec <= 7) invalid('header not in shortest form', 'NON_CANONICAL');
    if (o.open && (type === 0 || type === 1 || type === 3 || type === 4)) invalid('openRings on a type without rings', 'NON_CANONICAL');
  }

  if (needCheck && !o.check) invalid(`a check was required and the ${WHAT} has none`, 'CHECKSUM');
  if (expectLine && type !== 1) invalid('expected a LineString', 'WRONG_TYPE');

  const extraP = [], extraF = [], extraPred = [];
  if (o.z) { extraP.push(r.read(4)); extraPred.push(r.bit()); }
  if (o.m) { extraP.push(r.read(4)); extraPred.push(r.bit()); }
  for (const p of extraP) extraF.push(POW[p]);

  const f = POW[prec];
  const kMax = o.wide ? 52 : 24;
  const maxBits = o.wide ? 53 : 32;
  const maxVal = 2 ** maxBits - 1;
  // steps counts the block-coded points of the string so far. needWide and
  // openRing say whether the wide and openRings options were needed.
  const st = { started: false, lat: 0, lng: 0, k1: KI[prec], k2: 0, extra: extraF.map(() => 0), ke: extraF.map(() => 0), steps: 0, needWide: prec > 7, openRing: false };
  const choice = (v, list) => { if (rec) rec.choices[list || 'k'].push(v); };

  const makePoint = (geoOrder) => {
    if (o.wide) {
      if (Math.abs(st.lat) > LIMIT || Math.abs(st.lng) > LIMIT) invalid('coordinate exceeds 2^50', 'OUT_OF_RANGE');
      if (!fitsI32(st.lat) || !fitsI32(st.lng)) st.needWide = true;
    }
    // Written at its final length. A position that grows by push keeps room
    // for 17 more numbers: 216 bytes on V8, where this one takes 80.
    const first = geoOrder ? st.lng / f : st.lat / f, second = geoOrder ? st.lat / f : st.lng / f;
    if (extraF.length === 0) return [first, second];
    if (extraF.length === 1) return [first, second, st.extra[0] / extraF[0]];
    return [first, second, st.extra[0] / extraF[0], st.extra[1] / extraF[1]];
  };

  const extraStep = (d, v) => {
    st.extra[d] += v;
    if (Math.abs(st.extra[d]) > LIMIT) invalid('extra coordinate exceeds 2^50', 'OUT_OF_RANGE');
  };

  const position = (geoOrder) => {
    if (!st.started) {
      st.started = true;
      if (o.wide) {
        st.lat = unzigBig(r.sized());
        st.lng = unzigBig(r.sized());
        if (Math.abs(st.lat) > 90 * f || Math.abs(st.lng) > 180 * f) st.needWide = true;
      } else {
        const anc = ANCHOR[prec];
        st.lat = readTruncCoord(r, anc.NA, anc.bA, anc.TA, anc.offA, anc.maxA);
        st.lng = readTruncCoord(r, anc.NB, anc.bB, anc.TB, anc.offB, anc.maxB);
      }
    } else if (r.bit() === 1) {
      const L = r.read(o.wide ? 6 : 5) + 1;
      if (L > maxBits) invalid('jump length too large', 'OUT_OF_RANGE');
      const a = r.read(L), b = r.read(L);
      const top = 2 ** (L - 1);
      if (a < top && b < top) invalid('jump not in shortest form', 'NON_CANONICAL');
      if (o.wide) { st.lat += unzigBig(a); st.lng += unzigBig(b); }
      else { st.lat = i32(st.lat + unzig32(a)); st.lng = i32(st.lng + unzig32(b)); }
    }
    for (let d = 0; d < extraF.length; d++) extraStep(d, unzigBig(r.sized()));
    return makePoint(geoOrder);
  };

  const path = (mode, kind, geoOrder) => {
    const hasBit = kind === 0 || (kind === 1 && o.open);
    const closed = kind === 2 ? 0 : hasBit ? r.bit() : 1;
    if (kind === 1 && !closed) st.openRing = true;
    const m = r.count();
    if (closed && m === 0) invalid('closed path with zero points', 'EMPTY_CLOSED_PATH');
    const isSplit = mode === 2 || mode === 3 || mode === 5;
    // The bounds rule: more points than the bits left can hold is a string cut short.
    if (m > 0 && m - 1 > (isSplit ? r.left : 4 * r.left)) invalid('point count exceeds remaining bits', 'TRUNCATED');
    // The path counts now: one for itself, and its positions, with the
    // first one again at the end of a closed path.
    count(m === 0 ? 1 : 1 + m + closed);
    if (m === 0) return [];
    const out = [position(geoOrder)];
    const lat0 = st.lat, lng0 = st.lng, extra0 = st.extra.slice();
    const n = m - 1;
    let va = 0, vb = 0;
    const slope = isSplit && mode !== 3 ? slopeInit() : null;
    const ortho = mode === 3 ? orthoInit(st.lat, st.lng, prec) : null;
    const ve = extraF.map(() => 0);
    st.steps += n;

    for (let i = 0; i < n; i += BLOCK) {
      const cnt = Math.min(BLOCK, n - i);
      if (!isSplit) {
        const k = r.param(st.k1, o.wide ? 6 : 5, kMax, -2);
        choice(k);
        st.k1 = k < 0 ? 0 : k;
        let mask = 0;
        if (k === -1) {
          mask = r.read(cnt);
          if (mask === 0) invalid('empty sparse block', 'NON_CANONICAL');
        }
        for (let j = 0; j < cnt; j++) {
          const idx = i + j;
          let z1 = 0, z2 = 0;
          if (k === -2) {
            // (0, 0)
          } else if (k === -1) {
            if ((mask >>> (cnt - 1 - j)) & 1) {
              [z1, z2] = r.pair(0, 0, maxBits);
              if (z1 === 0) {
                if (z2 >= maxVal) invalid('sparse value overflow', 'OUT_OF_RANGE');
                z2 += 1;
              }
            }
          } else {
            [z1, z2] = r.pair(k, k, maxBits);
          }
          if (o.wide) {
            const ra = unzigBig(z1), rb = unzigBig(z2);
            const da = mode === 0 ? ra : va + ra;
            const db = mode === 0 ? rb : vb + rb;
            if (mode === 1) { va = da; vb = db; }
            else if (mode === 4) { va = idx === 0 ? da : Math.floor((va + da) / 2); vb = idx === 0 ? db : Math.floor((vb + db) / 2); }
            st.lat += da;
            st.lng += db;
          } else {
            const ra = unzig32(z1), rb = unzig32(z2);
            const da = mode === 0 ? ra : i32(va + ra);
            const db = mode === 0 ? rb : i32(vb + rb);
            if (mode === 1) { va = da; vb = db; }
            else if (mode === 4) { va = idx === 0 ? da : (va + da) >> 1; vb = idx === 0 ? db : (vb + db) >> 1; }
            st.lat = i32(st.lat + da);
            st.lng = i32(st.lng + db);
          }
          out.push(makePoint(geoOrder));
        }
      } else {
        // Split mode: 2 (slope-fold), 3 (ortho), 5 (slope-lin). The steps are
        // 32-bit in ordinary and wide strings alike; a wide string only adds
        // them to the position exactly.
        const closingK2 = mode === 3 && closed === 1 && m >= 4;
        let hasK1 = false, hasK2 = false;
        for (let j = 0; j < cnt; j++) {
          const idx = i + j;
          if (idx === 0) hasK1 = true;
          else if (closingK2 && idx === n - 1) hasK2 = true;
          else { hasK1 = true; hasK2 = true; }
        }
        let k1 = st.k1, k2 = st.k2;
        if (hasK1) { k1 = r.param(st.k1, 5, 24, 0); choice(k1); st.k1 = k1; }
        if (hasK2) { k2 = r.param(st.k2, 5, 24, -1); choice(k2); st.k2 = k2 < 0 ? 0 : k2; }
        for (let j = 0; j < cnt; j++) {
          const idx = i + j;
          let da, db;
          if (idx === 0) {
            const [z1, z2] = r.pair(k1, k1, 32);
            da = unzig32(z1); db = unzig32(z2);
            if (mode === 3) orthoStep1(ortho, da, db);
            else slopeStep1(slope, da, db);
          } else if (closingK2 && idx === n - 1) {
            let ea = 0, eb = 0;
            if (k2 >= 0) {
              const [z1, z2] = r.pair(k2, k2, 32);
              ea = unzig32(z1); eb = unzig32(z2);
            }
            const [pda, pdb] = orthoClosingPred(ortho, st.lat, st.lng, m);
            da = i32(pda + ea); db = i32(pdb + eb);
          } else {
            let z1, z2 = 0;
            if (k2 < 0) z1 = r.single(k1, 32);
            else [z1, z2] = r.pair(k1, k2, 32);
            if (mode === 3) {
              const sw = ortho.nextV ? ortho.swV : ortho.swU;
              const s = ortho.nextV ? ortho.sV : ortho.sU;
              const dM = unzig32(z1), err = unzig32(z2);
              const dm = i32(((Math.imul(dM, s) + 2048) >> 12) + err);
              da = sw ? dm : dM; db = sw ? dM : dm;
              orthoUpdate(ortho, da, db, err);
            } else {
              let dM;
              if (mode === 5) dM = i32(slope.pM + unzig32(z1));
              else {
                const u = unfold7(z1);
                dM = i32((u ^ slope.g) - slope.g);
              }
              const err = unzig32(z2);
              const dm = i32(((Math.imul(dM, slope.s) + 2048) >> 12) + err);
              da = slope.sw ? dm : dM; db = slope.sw ? dM : dm;
              slopeUpdate(slope, dM, dm, err);
            }
          }
          st.lat = o.wide ? st.lat + da : i32(st.lat + da);
          st.lng = o.wide ? st.lng + db : i32(st.lng + db);
          out.push(makePoint(geoOrder));
        }
      }
      // Extra coordinates for this block
      for (let d = 0; d < extraF.length; d++) {
        const ke = r.param(st.ke[d], 6, 52, -1);
        choice(ke);
        st.ke[d] = ke < 0 ? 0 : ke;
        for (let j = 0; j < cnt; j++) {
          const z = ke < 0 ? 0 : r.single(ke, 53);
          const rv = unzigBig(z);
          const dv = extraPred[d] ? ve[d] + rv : rv;
          ve[d] = dv;
          extraStep(d, dv);
          out[out.length - cnt + j][2 + d] = st.extra[d] / extraF[d];
        }
      }
    }
    // A path that could have been written closed must be.
    if (hasBit && !closed && m >= 2 && st.lat === lat0 && st.lng === lng0 && st.extra.every((v, d) => v === extra0[d])) invalid('open path whose last point repeats the first', 'NON_CANONICAL');
    if (closed) out.push(out[0].slice());
    return out;
  };

  const polygon = (mode) => {
    count(1);
    let n = 1;
    if (r.bit() === 0) {
      n = r.bounded(4);
      if (n === 1) invalid('ring count 1 written as count', 'NON_CANONICAL');
    }
    const rings = [];
    for (let i = 0; i < n; i++) rings.push(path(mode, 1, true));
    return rings;
  };

  const body = (t, depth) => {
    count(1);
    if (t === 0) {
      if (r.bit() === 0) return { type: 'Point', coordinates: [] };
      count(1);
      return { type: 'Point', coordinates: position(true) };
    }
    if (t === 6) {
      if (depth >= MAX_DEPTH) invalid('collection nesting exceeds 32', 'TOO_DEEP');
      const n = r.bounded(4);
      const geometries = [];
      for (let i = 0; i < n; i++) {
        const mt = r.read(3);
        if (mt === 7) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
        geometries.push(body(mt, depth + 1));
      }
      return { type: 'GeometryCollection', geometries };
    }
    const md = r.mode();
    choice(md, 'modes');
    const before = st.steps;
    let coordinates;
    if (t === 1) coordinates = path(md, 0, true);
    else if (t === 2) coordinates = polygon(md);
    else if (t === 3) coordinates = path(md, 2, true);
    else {
      const n = r.bounded(4);
      coordinates = [];
      for (let i = 0; i < n; i++) coordinates.push(t === 4 ? path(md, 0, true) : polygon(md));
    }
    // A mode that predicted nothing must be 0.
    if (md !== 0 && st.steps === before) invalid('mode on a geometry with no block-coded point', 'NON_CANONICAL');
    return { type: TYPES[t], coordinates };
  };

  if (rec) rec.choices = { pred: extraPred.slice(), modes: [], k: [] };
  let res;
  if (expectLine) {
    count(1); // the line is a geometry like any other
    const md = r.mode();
    choice(md, 'modes');
    res = path(md, 0, false);
    if (md !== 0 && st.steps === 0) invalid('mode on a geometry with no block-coded point', 'NON_CANONICAL');
  } else {
    res = body(type, 0);
  }
  // Options that this string didn't need are another spelling of it.
  if (o.wide && !st.needWide) invalid('wide without a coordinate that needs it', 'NON_CANONICAL');
  if (o.open && !st.openRing) invalid('openRings without an open ring', 'NON_CANONICAL');
  if (o.z && !st.started) invalid('Z or M without a position', 'NON_CANONICAL');
  if (st.steps === 0 && extraPred.some((p) => p === 1)) invalid('extra predictor without a block-coded point', 'NON_CANONICAL');
  // The header and the body end here. What's left is padding, then the check.
  const bits = r.pos;
  r.finish();
  if (rec) {
    Object.assign(rec, { type: TYPES[type], precision: prec, checksum: o.check === 2 ? true : o.check === 1 ? 'short' : false, wide: !!o.wide, openRings: !!o.open, bits });
    if (o.z) rec.zPrecision = extraP[0];
    if (o.m) rec.mPrecision = extraP[1];
  }
  return res;
}

// The options of decode, decodeLine, inspect and canonical: nothing, or an
// object.
// - checksum says that the string must carry a check: true, or 'short' so
//   that one options object can go to encode and to decode. Either kind of
//   check satisfies it.
// - maxLength is the most characters a string may have, or the most bytes a
//   binary value may have, and maxPositions the most it may put in the
//   result. Each is an integer from 0 up, or Infinity.
function decodeOptions(options, binary) {
  const out = { needCheck: false, maxLength: DEFAULT_MAX_LENGTH, maxPositions: DEFAULT_MAX_POSITIONS };
  if (options == null) return out;
  if (typeof options !== 'object') throw new TypeError('options must be an object');
  for (const key of ['maxLength', 'maxPositions']) {
    const v = options[key];
    if (v == null) continue;
    if (typeof v !== 'number' || !(v >= 0) || (v !== Infinity && !Number.isInteger(v))) throw new RangeError('maxLength and maxPositions must be integers from 0 up, or Infinity');
    out[key] = v;
  }
  out.maxLength = Math.min(out.maxLength, binary ? MAX_BYTES : MAX_LENGTH);
  out.needCheck = checkKind(options.checksum) !== 0;
  return out;
}

export function decode(str, options) { return decodeCore(str, false, null, options); }
export function decodeLine(str, options) { return decodeCore(str, true, null, options); }

// The header fields of a string, its coding choices (the mode of each
// geometry and every Rice parameter, in the order they're read, and the
// predictor bit of each extra coordinate) and its geometry.
export function inspect(str, options) {
  const rec = {};
  rec.geometry = decodeCore(str, false, rec, options);
  return rec;
}

// ---------------------------------------------------------------- the binary form (SPEC.md section 23)

export function decodeBytes(bytes, options) { return decodeCore(bytes, false, null, options, true); }
export function decodeLineBytes(bytes, options) { return decodeCore(bytes, true, null, options, true); }
export function inspectBytes(bytes, options) {
  const rec = {};
  rec.geometry = decodeCore(bytes, false, rec, options, true);
  return rec;
}

// The check of a binary value: the 16 most significant bits of the CRC-32C
// of the bytes before it in 2 bytes (kind 1), or all 32 in 4 (kind 2), most
// significant byte first. `payload` is how many bytes come before it.
function putCheck(bytes, payload, kind) {
  const crc = crc32c(bytes, payload);
  bytes[payload] = crc >>> 24;
  bytes[payload + 1] = (crc >>> 16) & 255;
  if (kind === 2) { bytes[payload + 2] = (crc >>> 8) & 255; bytes[payload + 3] = crc & 255; }
}
const checkBytes = (kind) => (kind === 2 ? 4 : kind === 1 ? 2 : 0);
const kindOf = (checksum) => (checksum === true ? 2 : checksum === 'short' ? 1 : 0);

// The binary value for a string (SPEC.md section 23.6). The string is
// decoded first, with decode's options, and what decode refuses this refuses
// with the same code: only a decoder knows where the geometry of a string
// ends, and the number of bytes depends on it. Then the header and body bits
// are written 8 to a byte, and the check is computed again, over the bytes.
export function toBytes(str, options) {
  const rec = {};
  decodeCore(str, false, rec, options);
  const kind = kindOf(rec.checksum), payload = Math.ceil(rec.bits / 8);
  const out = new Uint8Array(payload + checkBytes(kind));
  for (let i = 0; i < rec.bits; i++) {
    if ((VALUE[str.charCodeAt(Math.floor(i / 6))] >> (5 - (i % 6))) & 1) out[i >> 3] |= 128 >> (i & 7);
  }
  if (kind) putCheck(out, payload, kind);
  return out;
}

// The string for a binary value: the same the other way.
export function fromBytes(bytes, options) {
  const rec = {};
  decodeCore(bytes, false, rec, options, true);
  const kind = kindOf(rec.checksum);
  let out = '';
  for (let i = 0; i < rec.bits; i += 6) {
    let v = 0;
    for (let b = i; b < i + 6; b++) v = v * 2 + (b < rec.bits ? (bytes[b >> 3] >> (7 - (b & 7))) & 1 : 0);
    out += ALPHABET[v];
  }
  return kind ? withCheck(out, kind) : out;
}

// The canonical binary value for what a binary value decodes to: the binary
// form of canonical()'s string, with the same options.
export function canonicalBytes(bytes, options) {
  if (!isBytes(bytes)) throw new TypeError('Expected a Uint8Array');
  const to = options == null ? null : options.to;
  if (to == null) {
    const h = inspectBytes(bytes, options);
    return encodeBytes(h.geometry, { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum });
  }
  const target = typeof to === 'object' ? { precision: to.precision, zPrecision: to.zPrecision, mPrecision: to.mPrecision, checksum: to.checksum, favor: to.favor } : to;
  decodeOptions(options, true);
  encode({ type: 'Point', coordinates: [] }, target);
  return encodeBytes(decodeBytes(bytes, options), target);
}

// The canonical string for what str decodes to.
//
// Without a target that's at str's own precisions and with its kind of
// check, and str is canonical when this returns str itself. Those settings
// are the sender's: the same geometry has another canonical string at each
// precision and with each kind of check.
//
// With options.to, a precision or the options of encode, nothing is taken
// from str but its geometry, and the result is encode(decode(str, options),
// to). That's the string to use as a key for strings from elsewhere: at a
// target the application fixes, one geometry has one string.
export function canonical(str, options) {
  if (typeof str !== 'string') throw new TypeError('Expected a string');
  const to = options == null ? null : options.to;
  if (to == null) {
    const h = inspect(str, options);
    return encode(h.geometry, { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum });
  }
  const target = typeof to === 'object' ? { precision: to.precision, zPrecision: to.zPrecision, mPrecision: to.mPrecision, checksum: to.checksum, favor: to.favor } : to;
  // The target is judged first, by encoding nothing at it, so that a wrong
  // one is the caller's RangeError whatever the string is.
  decodeOptions(options);
  encode({ type: 'Point', coordinates: [] }, target);
  return encode(decode(str, options), target);
}

// ---------------------------------------------------------------- encoding

class Writer {
  constructor(trace) {
    this.bits = [];
    this.trace = trace || null;
  }
  put(n, v, label) {
    let s = '';
    for (let i = n - 1; i >= 0; i--) {
      const b = Math.floor(v / 2 ** i) % 2;
      this.bits.push(b);
      if (this.trace) s += b;
    }
    if (this.trace) this.trace(label || '', s);
  }
  unary(c, label) {
    let s = '';
    for (let i = 0; i < c; i++) { this.bits.push(0); if (this.trace) s += '0'; }
    this.bits.push(1);
    if (this.trace) this.trace(label || '', s + '1');
  }
  count(n, label) {
    if (n > MAX_COUNT) throw new RangeError('Count exceeds maximum');
    const z = bitLength((n >>> 3) + 1) - 1;
    this.put(2 * z + 4, n + 8, label);
  }
  sized(z, label) {
    const n = z ? bitLength(z) : 0;
    this.put(6, n, label ? label + ' length' : null);
    if (n) this.put(n, z, label ? label + ' bits' : null);
  }
  // The long form writes -1 as max + 1 and -2 as max + 2.
  param(k, prev, width, max, label) {
    const dz = zigBig(k - prev);
    if (dz < 8) {
      this.unary(dz, label);
    } else {
      this.put(8, 0, label ? label + ' (far)' : null);
      this.put(width, k < 0 ? max - k : k, label ? label + ' value' : null);
    }
  }
  pair(z1, z2, k1, k2, label) {
    const p1 = 2 ** k1, p2 = 2 ** k2;
    const q1 = Math.floor(z1 / p1), q2 = Math.floor(z2 / p2);
    const f1 = z1 - q1 * p1, f2 = z2 - q2 * p2;
    let c1 = q1, n1 = 0, e1 = 0;
    if (q1 >= 6) { const v = q1 - 2; n1 = bitLength(v) - 1; c1 = n1 + 4; e1 = v - 2 ** n1; }
    let c2 = q2, n2 = 0, e2 = 0;
    if (q2 >= 6) { const v = q2 - 2; n2 = bitLength(v) - 1; c2 = n2 + 4; e2 = v - 2 ** n2; }
    this.unary(c1, label ? label + ': c1' : null);
    this.unary(c2, label ? label + ': c2' : null);
    if (k1) this.put(k1, f1, label ? label + ': f1' : null);
    if (k2) this.put(k2, f2, label ? label + ': f2' : null);
    if (n1) this.put(n1, e1, label ? label + ': e1' : null);
    if (n2) this.put(n2, e2, label ? label + ': e2' : null);
  }
  single(z, k, label) {
    const p = 2 ** k;
    const q = Math.floor(z / p), f = z - q * p;
    let c = q, n = 0, e = 0;
    if (q >= 6) { const v = q - 2; n = bitLength(v) - 1; c = n + 4; e = v - 2 ** n; }
    this.unary(c, label ? label + ': c' : null);
    if (k) this.put(k, f, label ? label + ': f' : null);
    if (n) this.put(n, e, label ? label + ': e' : null);
  }
  mode(m, label) {
    const map = [[2, 0], [2, 1], [2, 2], [3, 6], [4, 14], [4, 15]];
    this.put(map[m][0], map[m][1], label);
  }
  toString() {
    let out = '';
    for (let i = 0; i < this.bits.length; i += 6) {
      let v = 0;
      for (let b = 0; b < 6; b++) v = (v << 1) | (this.bits[i + b] || 0);
      out += ALPHABET[v];
    }
    return out;
  }
  // The bits 8 to a byte, with room after them for a check of `extra` bytes.
  toBytes(extra) {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8) + extra);
    for (let i = 0; i < this.bits.length; i++) if (this.bits[i]) out[i >> 3] |= 128 >> (i & 7);
    return out;
  }
}

// A string with its check: the 12 most significant bits of the CRC-32C of
// its characters in 2 characters (kind 1), or all 32 and 4 zero bits in 6.
function withCheck(out, kind) {
  const c = crc32c(out);
  out += ALPHABET[c >>> 26] + ALPHABET[(c >>> 20) & 63];
  if (kind === 2) out += ALPHABET[(c >>> 14) & 63] + ALPHABET[(c >>> 8) & 63] + ALPHABET[(c >>> 2) & 63] + ALPHABET[(c << 4) & 63];
  return out;
}

// The bits of a Rice-T6 value z with parameter k, and of a parameter k after prev.
const valCost = (z, k) => {
  const q = Math.floor(z / 2 ** k);
  if (q < 6) return q + 1 + k;
  const n = bitLength(q - 2) - 1;
  return 2 * n + 5 + k;
};
const paramCost = (k, prev, far) => {
  const dz = zigBig(k - prev);
  return dz < 8 ? dz + 1 : far;
};
const MODE_BITS = [2, 2, 2, 3, 4, 4];

// The canonical parameter of a block: the cheapest of every parameter the
// block can use, and the smallest of those on a tie. `kind` is 'paired'
// (vals holds every z1, then every z2), 'k1', or 'zeroable' for a k2 or an
// extra coordinate, which can be -1 when every value is 0.
function bestK(vals, prev, kMax, far, kind) {
  const n = vals.length;
  const allZero = vals.every((v) => v === 0);
  let best = Infinity, bk = 0;
  if (kind === 'paired' && allZero) { best = paramCost(-2, prev, far); bk = -2; }
  if (kind === 'paired' && !allZero) {
    // Sparse: a mask bit per point, then the points that aren't (0, 0).
    const cnt = n >> 1;
    let c = paramCost(-1, prev, far) + cnt;
    for (let i = 0; i < cnt; i++) {
      const a = vals[i], b = vals[cnt + i];
      if (a === 0 && b === 0) continue;
      c += valCost(a, 0) + valCost(a === 0 ? b - 1 : b, 0);
    }
    best = c; bk = -1;
  }
  if (kind === 'zeroable' && allZero) { best = paramCost(-1, prev, far); bk = -1; }
  for (let k = 0; k <= kMax; k++) {
    let c = paramCost(k, prev, far);
    for (let i = 0; i < n && c < best; i++) c += valCost(vals[i], k);
    if (c < best) { best = c; bk = k; }
  }
  return [bk, best];
}

// The values a mode writes for the m - 1 steps of a path, or null when the
// mode can't write them: a value of 2^53 or more in a wide string, or, for a
// split mode in a wide string, a step outside 32 bits.
function residuals(pts, m, closed, prec, mode, wide) {
  const z1 = [], z2 = [];
  if (mode === 0 || mode === 1 || mode === 4) {
    let va = 0, vb = 0;
    for (let i = 1; i < m; i++) {
      let da = pts[i][0] - pts[i - 1][0], db = pts[i][1] - pts[i - 1][1];
      if (!wide) { da = i32(da); db = i32(db); }
      const ra = mode === 0 ? da : (wide ? da - va : i32(da - va));
      const rb = mode === 0 ? db : (wide ? db - vb : i32(db - vb));
      if (mode === 1) { va = da; vb = db; }
      else if (mode === 4) {
        va = i === 1 ? da : (wide ? Math.floor((va + da) / 2) : (va + da) >> 1);
        vb = i === 1 ? db : (wide ? Math.floor((vb + db) / 2) : (vb + db) >> 1);
      }
      const za = wide ? zigBig(ra) : zig32(ra), zb = wide ? zigBig(rb) : zig32(rb);
      if (wide && (za >= 2 ** 53 || zb >= 2 ** 53)) return null;
      z1.push(za); z2.push(zb);
    }
    return { z1, z2, split: false };
  }
  const steps = [];
  for (let i = 1; i < m; i++) {
    const da = pts[i][0] - pts[i - 1][0], db = pts[i][1] - pts[i - 1][1];
    if (wide && !(fitsI32(da) && fitsI32(db))) return null;
    steps.push([i32(da), i32(db)]);
  }
  if (mode === 2 || mode === 5) {
    const st = slopeInit();
    for (let i = 1; i < m; i++) {
      const [da, db] = steps[i - 1];
      if (i === 1) {
        z1.push(zig32(da)); z2.push(zig32(db));
        slopeStep1(st, da, db);
        continue;
      }
      const dM = st.sw ? db : da, dm = st.sw ? da : db;
      const err = i32(dm - ((Math.imul(dM, st.s) + 2048) >> 12));
      if (mode === 5) z1.push(zig32(i32(dM - st.pM)));
      else z1.push(fold7(i32((dM ^ st.g) - st.g)));
      z2.push(zig32(err));
      slopeUpdate(st, dM, dm, err);
    }
    return { z1, z2, split: true, closingK2: false };
  }
  // mode === 3: ortho
  const st = orthoInit(pts[0][0], pts[0][1], prec);
  const closingK2 = closed === 1 && m >= 4;
  for (let i = 1; i < m; i++) {
    const [da, db] = steps[i - 1];
    if (i === 1) {
      z1.push(zig32(da)); z2.push(zig32(db));
      orthoStep1(st, da, db);
      continue;
    }
    if (closingK2 && i === m - 1) {
      const [pda, pdb] = orthoClosingPred(st, pts[i - 1][0], pts[i - 1][1], m);
      z1.push(zig32(i32(da - pda))); z2.push(zig32(i32(db - pdb)));
      continue;
    }
    const sw = st.nextV ? st.swV : st.swU, s = st.nextV ? st.sV : st.sU;
    const dM = sw ? db : da, dm = sw ? da : db;
    const err = i32(dm - ((Math.imul(dM, s) + 2048) >> 12));
    z1.push(zig32(dM)); z2.push(zig32(err));
    orthoUpdate(st, da, db, err);
  }
  return { z1, z2, split: true, closingK2 };
}

// The values of the block of cnt steps from step i that each parameter codes.
function blockValues(res, n, i, cnt) {
  if (!res.split) return { both: [...res.z1.slice(i, i + cnt), ...res.z2.slice(i, i + cnt)] };
  const v1 = [], v2 = [];
  for (let j = 0; j < cnt; j++) {
    const idx = i + j;
    if (idx === 0) v1.push(res.z1[0], res.z2[0]);
    else if (res.closingK2 && idx === n - 1) v2.push(res.z1[idx], res.z2[idx]);
    else { v1.push(res.z1[idx]); v2.push(res.z2[idx]); }
  }
  return { v1, v2 };
}

// The checksum option: true is the full check, 'short' the short one, and
// false or nothing is no check. Anything else is refused: a value like
// 'none' must not turn a check on.
const checkKind = (v) => {
  if (v == null || v === false) return 0;
  if (v === true) return 2;
  if (v === 'short') return 1;
  throw new RangeError("checksum must be true, false or 'short'");
};

export function encode(geometry, options, trace) { return encodeCore(geometry, options, trace, false); }
// The same geometry and options as a binary value: the same bits, 8 to a
// byte, with the binary form's check (SPEC.md section 23).
export function encodeBytes(geometry, options, trace) { return encodeCore(geometry, options, trace, true); }

function encodeCore(geometry, options, trace, binary) {
  // An option that's left out (undefined or null) takes its default. One
  // that's given must be one of its values (SPEC.md section 16.2).
  let prec = 5, zp = null, mp = null, check = 0, forcedMode = null, replay = null, force = {};
  if (options != null && typeof options !== 'object') prec = options;
  else if (options != null) {
    if (options.precision != null) prec = options.precision;
    if (options.zPrecision != null) zp = options.zPrecision;
    if (options.mPrecision != null) mp = options.mPrecision;
    check = checkKind(options.checksum);
    if (options.favor != null && options.favor !== 'size') throw new RangeError("the reference encoder is the canonical one: favor can only be 'size'");
    if (options.mode != null) forcedMode = options.mode;
    if (options.choices != null) replay = { pred: options.choices.pred, modes: options.choices.modes, k: options.choices.k, mi: 0, at: 0 };
    if (options.force != null) force = options.force;
  }
  if (zp === null) zp = prec;
  if (mp === null) mp = prec;
  for (const p of [prec, zp, mp]) {
    if (!Number.isInteger(p) || p < 0 || p > 15) throw new RangeError('precision, zPrecision and mPrecision must be integers from 0 to 15');
  }
  if (forcedMode !== null && !(Number.isInteger(forcedMode) && forcedMode >= 0 && forcedMode <= 5)) throw new RangeError('mode must be an integer from 0 to 5');
  if (geometry != null && geometry.type === 'Feature') geometry = geometry.geometry;

  const f = POW[prec], xf = [POW[zp], POW[mp]];
  let dims = 0, big = false, first = null, openRings = 0;

  const quant = (x, scale) => {
    const v = x * scale;
    if (typeof x !== 'number' || !Number.isFinite(v)) throw new RangeError('Invalid coordinate');
    const r = v < 0 ? -Math.round(-v) : Math.round(v);
    if (!(r >= -LIMIT && r <= LIMIT)) throw new RangeError('Coordinate exceeds 2^50');
    return r + 0;
  };
  const prepPos = (c) => {
    if (c == null || !(c.length >= 2 && c.length <= 4)) throw new TypeError('Position must have 2 to 4 numbers');
    if (dims && dims !== c.length) throw new TypeError('Inconsistent position dimensions');
    dims = c.length;
    const q = [quant(c[1], f), quant(c[0], f)];
    for (let d = 2; d < dims; d++) q.push(quant(c[d], xf[d - 2]));
    if (!fitsI32(q[0]) || !fitsI32(q[1])) big = true;
    if (!first) first = q;
    return q;
  };
  const prepPath = (coords, kind) => {
    if (!Array.isArray(coords)) throw new TypeError('Expected array of positions');
    const pts = coords.map(prepPos), n = pts.length;
    const closed = kind !== 2 && n > 1 && !force.open && pts[0].every((v, i) => v === pts[n - 1][i]) ? 1 : 0;
    if (kind === 1 && !closed) openRings = 1;
    return { kind, pts, closed, m: n - closed };
  };
  const prep = (node, depth) => {
    const type = TYPES.indexOf(node == null ? node : node.type);
    if (type < 0) throw new TypeError('Expected a GeoJSON geometry');
    if (type === 6) {
      if (depth >= MAX_DEPTH) throw new RangeError('Collections nested too deep');
      if (!Array.isArray(node.geometries)) throw new TypeError('Expected geometries array');
      return { type, members: node.geometries.map((m) => prep(m, depth + 1)) };
    }
    const c = node.coordinates;
    if (!Array.isArray(c)) throw new TypeError('Expected coordinates array');
    if (type === 0) return { type, point: c.length ? prepPos(c) : null };
    if (type === 1 || type === 3) return { type, paths: [prepPath(c, type === 1 ? 0 : 2)] };
    if (type === 4) return { type, paths: c.map((l) => prepPath(l, 0)) };
    const prepRings = (p) => { if (!Array.isArray(p)) throw new TypeError('Expected rings array'); return p.map((r) => prepPath(r, 1)); };
    return type === 2 ? { type, polygons: [prepRings(c)] } : { type, polygons: c.map(prepRings) };
  };

  const tree = prep(geometry, 0);
  if (force.openRings) openRings = 1;
  const nx = dims > 2 ? dims - 2 : 0;
  // Wide when the string can't be ordinary: the precision, an integer
  // outside 32 bits, or a first position that has no anchor code.
  const wide = prec > 7 || big || (first != null && (Math.abs(first[0]) > 90 * f || Math.abs(first[1]) > 180 * f)) || !!force.wide;
  const kMax = wide ? 52 : 24, width = wide ? 6 : 5, far = 8 + width;

  // The predictor of each extra coordinate, over every path of the string:
  // second differences when their bit lengths add up to less.
  const allPaths = [];
  // One push for each path: a spread of every path at once overflowed the
  // stack from about 125,000 lines or rings.
  const collectPaths = (node) => {
    if (node.paths) for (const p of node.paths) allPaths.push(p);
    else if (node.polygons) for (const rings of node.polygons) for (const p of rings) allPaths.push(p);
    else if (node.members) for (const m of node.members) collectPaths(m);
  };
  collectPaths(tree);
  const extraPred = [];
  for (let d = 0; d < nx; d++) {
    let c0 = 0, c1 = 0, fits = true;
    for (const p of allPaths) {
      let pv = 0;
      for (let i = 1; i < p.m; i++) {
        const dv = p.pts[i][2 + d] - p.pts[i - 1][2 + d], z = zigBig(dv - pv);
        c0 += bitLength(zigBig(dv));
        c1 += bitLength(z);
        if (z >= 2 ** 53) fits = false;
        pv = dv;
      }
    }
    extraPred.push(replay ? replay.pred[d] : fits && c1 < c0 ? 1 : 0);
  }

  const w = new Writer(trace);
  const optsBits = (wide ? 32 : 0) | (openRings ? 16 : 0) | (nx > 0 ? 8 : 0) | (nx > 1 ? 4 : 0) | check;
  if (!optsBits && (prec === 5 || prec === 6)) {
    const p6 = prec - 5;
    const t = tree.type;
    if (t === 0) w.put(4, 0 | p6, `header: Point, p${prec}`);
    else if (t === 1) w.put(4, 2 | p6, `header: LineString, p${prec}`);
    else if (t === 2) w.put(4, 4 | p6, `header: Polygon, p${prec}`);
    else if (t === 5) w.put(4, 6 | p6, `header: MultiPolygon, p${prec}`);
    else if (t === 3) w.put(5, 16 | p6, `header: MultiPoint, p${prec}`);
    else if (t === 4) w.put(5, 18 | p6, `header: MultiLineString, p${prec}`);
    else w.put(5, 20 | p6, `header: GeometryCollection, p${prec}`);
  } else if (!optsBits && prec === 7) {
    const t = tree.type;
    if (t === 1) w.put(5, 22, 'header: LineString, p7');
    else if (t === 2) w.put(5, 23, 'header: Polygon, p7');
    else {
      const m7 = { 0: 0, 3: 1, 4: 2, 5: 3, 6: 4 }[t];
      w.put(6, 48 | m7, `header: ${TYPES[t]}, p7`);
    }
  } else {
    w.put(4, 14, 'header: extended');
    w.put(3, tree.type, `type: ${TYPES[tree.type]}`);
    w.put(4, prec, `precision ${prec}`);
    w.put(6, optsBits, 'options');
  }
  if (nx > 0) { w.put(4, zp, `z precision ${zp}`); w.put(1, extraPred[0], `z pred ${extraPred[0]}`); }
  if (nx > 1) { w.put(4, mp, `m precision ${mp}`); w.put(1, extraPred[1], `m pred ${extraPred[1]}`); }

  let started = false, lat = 0, lng = 0, k1 = KI[prec], k2 = 0;
  const xv = [0, 0], xk = [0, 0];

  const putTrunc = (val, N, b, T, off, label) => {
    let u = val + off;
    if (u < 0) u += N;
    if (u >= N) u -= N;
    if (u < T) w.put(b, u, `${label} (short ${b}b)`);
    else w.put(b + 1, u + T, `${label} (long ${b + 1}b)`);
  };

  const putPos = (q, label) => {
    if (!started) {
      started = true;
      if (wide) {
        w.sized(zigBig(q[0]), label + ' lat');
        w.sized(zigBig(q[1]), label + ' lng');
      } else {
        const anc = ANCHOR[prec];
        putTrunc(q[0], anc.NA, anc.bA, anc.TA, anc.offA, `${label} lat ${q[0]}`);
        putTrunc(q[1], anc.NB, anc.bB, anc.TB, anc.offB, `${label} lng ${q[1]}`);
      }
    } else {
      const a = wide ? zigBig(q[0] - lat) : zig32(i32(q[0] - lat));
      const b = wide ? zigBig(q[1] - lng) : zig32(i32(q[1] - lng));
      const L = Math.max(bitLength(a), bitLength(b));
      if (L === 0) w.put(1, 0, `${label}: same as last`);
      else {
        w.put(1, 1, `${label}: jump`);
        w.put(width, L - 1, `jump width ${L}`);
        w.put(L, a, `jump dlat zig=${a}`);
        w.put(L, b, `jump dlng zig=${b}`);
      }
    }
    lat = q[0]; lng = q[1];
    for (let d = 0; d < nx; d++) {
      w.sized(zigBig(q[2 + d] - xv[d]), `${label} extra${d}`);
      xv[d] = q[2 + d];
    }
  };

  // The parameters of one block, chosen after the carried ck1 and ck2, with
  // their bits. A parameter the block doesn't read is null.
  const chooseBlock = (res, n, i, cnt, ck1, ck2) => {
    const v = blockValues(res, n, i, cnt);
    if (!res.split) {
      const [k, c] = bestK(v.both, ck1, kMax, far, 'paired');
      return { rk1: k, rk2: k, bits: c };
    }
    let rk1 = null, rk2 = null, bits = 0;
    if (v.v1.length) { const [k, c] = bestK(v.v1, ck1, 24, 13, 'k1'); rk1 = k; bits += c; }
    if (v.v2.length) { const [k, c] = bestK(v.v2, ck2, 24, 13, 'zeroable'); rk2 = k; bits += c; }
    return { rk1, rk2, bits };
  };
  const carry = (rk, ck) => (rk === null ? ck : rk < 0 ? 0 : rk);

  // What a mode costs for the paths of one geometry, from the parameters
  // carried so far, or null when it can't write them.
  const modeCost = (paths, mode) => {
    let c = MODE_BITS[mode], ck1 = k1, ck2 = k2;
    for (const p of paths) {
      if (p.m <= 1) continue;
      const res = residuals(p.pts, p.m, p.closed, prec, mode, wide);
      if (!res) return null;
      const n = p.m - 1;
      for (let i = 0; i < n; i += BLOCK) {
        const blk = chooseBlock(res, n, i, Math.min(BLOCK, n - i), ck1, ck2);
        c += blk.bits;
        ck1 = carry(blk.rk1, ck1);
        if (res.split) ck2 = carry(blk.rk2, ck2);
      }
    }
    return c;
  };

  // A geometry with no block-coded point has nothing to predict: mode 0.
  const chooseMode = (paths) => {
    if (replay) return replay.modes[replay.mi++];
    if (!paths.some((p) => p.m > 1)) return 0;
    if (forcedMode !== null) return forcedMode;
    let best = Infinity, bestM = 0;
    for (let m = 0; m <= 5; m++) {
      const c = modeCost(paths, m);
      if (c !== null && c < best) { best = c; bestM = m; }
    }
    return bestM;
  };

  const putPath = (p, mode, label) => {
    if (p.kind === 0 || (p.kind === 1 && openRings)) w.put(1, p.closed, `${label} closed=${p.closed}`);
    w.count(p.m, `${label} count=${p.m}`);
    if (p.m === 0) return;
    putPos(p.pts[0], `${label} P0`);
    const ve = [0, 0];
    if (p.m > 1) {
      const res = residuals(p.pts, p.m, p.closed, prec, mode, wide), n = p.m - 1;
      if (!res) throw new RangeError(`mode ${mode} can't write this path`);
      for (let i = 0; i < n; i += BLOCK) {
        const cnt = Math.min(BLOCK, n - i);
        let { rk1, rk2 } = chooseBlock(res, n, i, cnt, k1, k2);
        if (replay) {
          if (!res.split) rk1 = rk2 = replay.k[replay.at++];
          else { if (rk1 !== null) rk1 = replay.k[replay.at++]; if (rk2 !== null) rk2 = replay.k[replay.at++]; }
        }
        if (!res.split) {
          w.param(rk1, k1, width, kMax, `k ${k1} -> ${rk1}`);
          k1 = rk1 < 0 ? 0 : rk1;
          if (rk1 === -1) {
            let mask = 0;
            for (let j = 0; j < cnt; j++) mask = mask * 2 + (res.z1[i + j] !== 0 || res.z2[i + j] !== 0 ? 1 : 0);
            w.put(cnt, mask, 'sparse mask');
            for (let j = 0; j < cnt; j++) {
              const idx = i + j, a = res.z1[idx], b = res.z2[idx];
              if (a === 0 && b === 0) continue;
              w.pair(a, a === 0 ? b - 1 : b, 0, 0, `pt ${idx + 1}`);
            }
          } else if (rk1 >= 0) {
            for (let j = 0; j < cnt; j++) {
              const idx = i + j;
              w.pair(res.z1[idx], res.z2[idx], rk1, rk1, `pt ${idx + 1}`);
            }
          }
        } else {
          if (rk1 !== null) { w.param(rk1, k1, 5, 24, `k1 ${k1} -> ${rk1}`); k1 = rk1; }
          if (rk2 !== null) { w.param(rk2, k2, 5, 24, `k2 ${k2} -> ${rk2}`); k2 = rk2 < 0 ? 0 : rk2; }
          for (let j = 0; j < cnt; j++) {
            const idx = i + j;
            if (idx === 0) w.pair(res.z1[0], res.z2[0], rk1, rk1, 'pt 1');
            else if (res.closingK2 && idx === n - 1) {
              if (rk2 >= 0) w.pair(res.z1[idx], res.z2[idx], rk2, rk2, `pt ${idx + 1} (close)`);
            } else {
              if (rk2 < 0) w.single(res.z1[idx], rk1, `pt ${idx + 1} (z2=0)`);
              else w.pair(res.z1[idx], res.z2[idx], rk1, rk2, `pt ${idx + 1}`);
            }
          }
        }
        // Extra coords for this block
        for (let d = 0; d < nx; d++) {
          const ex = [];
          for (let j = 0; j < cnt; j++) {
            const idx = 1 + i + j;
            const dv = p.pts[idx][2 + d] - p.pts[idx - 1][2 + d];
            const rv = extraPred[d] ? dv - ve[d] : dv;
            ve[d] = dv;
            ex.push(zigBig(rv));
            xv[d] = p.pts[idx][2 + d];
          }
          let [ek] = bestK(ex, xk[d], 52, 14, 'zeroable');
          if (replay) ek = replay.k[replay.at++];
          w.param(ek, xk[d], 6, 52, `ke[${d}] ${xk[d]} -> ${ek}`);
          xk[d] = ek < 0 ? 0 : ek;
          if (ek >= 0) for (const v of ex) w.single(v, ek);
        }
      }
    }
    lat = p.pts[p.m - 1][0];
    lng = p.pts[p.m - 1][1];
  };

  const putNode = (node) => {
    if (node.type === 0) {
      w.put(1, node.point ? 1 : 0, node.point ? 'point present' : 'empty point');
      if (node.point) putPos(node.point, 'Point');
      return;
    }
    if (node.type === 6) {
      w.count(node.members.length, `collection count=${node.members.length}`);
      for (const m of node.members) {
        w.put(3, m.type, `member type: ${TYPES[m.type]}`);
        putNode(m);
      }
      return;
    }
    const paths = node.paths || node.polygons.flat();
    const md = chooseMode(paths);
    w.mode(md, `mode ${md} (${MODE_NAMES[md]})`);
    if (node.paths) {
      if (node.type === 4) w.count(node.paths.length, `lines=${node.paths.length}`);
      node.paths.forEach((p, i) => putPath(p, md, `line ${i + 1}`));
    } else {
      if (node.type === 5) w.count(node.polygons.length, `polygons=${node.polygons.length}`);
      node.polygons.forEach((rings, pi) => {
        if (rings.length === 1) w.put(1, 1, `poly ${pi + 1}: single ring`);
        else { w.put(1, 0, `poly ${pi + 1}: multi ring`); w.count(rings.length, `rings=${rings.length}`); }
        rings.forEach((r, ri) => putPath(r, md, `p${pi + 1}r${ri + 1}`));
      });
    }
  };

  putNode(tree);
  if (binary) {
    const out = w.toBytes(checkBytes(check));
    if (check) putCheck(out, out.length - checkBytes(check), check);
    return out;
  }
  const out = w.toString();
  return check ? withCheck(out, check) : out;
}

const lineString = (points) => {
  if (!Array.isArray(points)) throw new TypeError('Expected array of [lat, lng] points');
  const coordinates = points.map((p) => {
    if (p == null || !(p.length >= 2)) throw new TypeError('Expected [lat, lng] point');
    return p.length === 2 ? [p[1], p[0]] : [p[1], p[0], ...p.slice(2)];
  });
  return { type: 'LineString', coordinates };
};
export function encodeLine(points, options) { return encode(lineString(points), options); }
export function encodeLineBytes(points, options) { return encodeBytes(lineString(points), options); }
