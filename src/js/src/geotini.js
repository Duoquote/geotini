// Geotini format, version 1: fast, compact, URL-safe text codec for GeoJSON geometries.
// Specified in SPEC.md; src/reference.js is the bit-by-bit reference.
//
//   encode(geometry, options = 5)      -> string   GeoJSON geometry, [lng, lat(, z(, m))]
//   decode(string)                     -> geometry
//   encodeLine(points, options = 5)    -> string   [[lat, lng], ...] as LineString
//   decodeLine(string)                 -> [[lat, lng], ...]
/* @ts-self-types="../types/index.d.ts" */
import { GeotiniError } from './error.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const TYPES = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'];
const POW = /* @__PURE__ */ Array.from({ length: 16 }, (_, p) => 10 ** p);
const P2 = /* @__PURE__ */ Float64Array.from({ length: 64 }, (_, i) => 2 ** i);
const KI = [0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36];
const COS2 = [4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16];
const KMAX = 24, KWIDE = 52, BLOCK = 16, MAX_DEPTH = 32, MAXN = 134217719, LIMIT = 2 ** 50, H = 0.49999999999999994, KEEP = 1 << 20;
// The parameter a 5-bit long-form code stands for: 25 and 26 are -1 and -2,
// and 99 is outside every range, so the range check after it refuses 27 to
// 31. A table and not a branch on purpose: the decode loops seldom read a
// long form, but with the branch written out in them routes decoded 3 to 4%
// slower on Node and Deno. The loops came out compiled differently.
const LK = /* @__PURE__ */ Int8Array.from({ length: 32 }, (_, i) => (i <= KMAX ? i : i <= KMAX + 2 ? KMAX - i : 99));
// The longest string this decoder takes: bit positions are 32-bit integers.
// A longer one is refused with LIMIT_EXCEEDED (SPEC.md section 14), whatever
// the caller allows.
const MAX_LEN = 2 ** 28;
// What a caller allows when it says nothing: maxLength and maxPositions
// (SPEC.md section 14). A string can hold 24 positions a character, so
// without a cap a megabyte of characters is 1.8 GB of arrays, and a megabyte
// and a half with Z aborted Node. With 2^20 positions and parts, a call
// builds at most 93 MB on Node and Deno and 114 MB on Bun, whatever the
// string (76 MB for a line of [x, y], 93 with Z and M, 88 to 114 for empty
// geometries). The default length is 16 times that many characters, which no
// real geometry of 2^20 positions needs: it bounds what a string costs to
// read before it's refused. A string of at most DEF_FREE characters can't
// hold more than DEF_POS (nothing holds more than 4 to a bit), so it's
// decoded without being counted.
const DEF_LEN = 2 ** 24, DEF_POS = 2 ** 20, DEF_FREE = 43690;
// This call's caps and what's left of maxPositions (more where they're used
// below). Declared here because CUT, when the module loads, reaches
// badChar, which reads CAPL.
let CAPL = DEF_LEN, CAPP = DEF_POS, LEFT = 0;
// How much a count sizes up front. The bounds rule lets a refused string pass
// a count at every level at once: 32 nested collections of 1.5 million
// members fit in a megabyte, and Array(n) for each took 380 MB on Node before
// the first member was read. So a collection or a polygon reserves at most RP
// parts, a MultiLineString or MultiPolygon at most RP or one per 32 bits
// left, and a path at most RPT points or one value per bit left (a point is 2
// values, 3 with Z, 4 with Z and M: SPEC.md section 15); the arrays grow if
// more are written. Real strings take more bits than that per part and per
// point and keep their exact Array(n): growing cost 12% on a MultiPolygon of
// 3,000 buildings and 20 to 35% on lines of 200,000 points on Node.
const RP = 1024, RPT = 65536;

export { GeotiniError };
// The error codes of SPEC.md section 14. A refusal found at bit p, after a
// read past the end of the string (SEND), is TRUNCATED: a decoder that reads
// one bit at a time runs out of input before it can see the other problem.
// SEND is only read when there's a position: the self-test below runs before
// SEND is declared, and a ReferenceError there would quietly turn off every
// fast string-to-bytes route (long strings decoded 15 to 23% slower on V8).
// decodeLine passes its own end (e) instead of storing SEND on every call:
// the store cost about 3% on 3-point lines on Node. The body* loops pass
// their end argument too. They used SEND, which decodeLine doesn't set, so
// a refusal inside them took its code from whatever string decode had read
// last (TRUNCATED in a fresh process, OUT_OF_RANGE after a long string).
// A Rice-T6 pair reads both classes before it checks the first, so a refusal
// for y's class (a run of 36 zeros) or for x's quotient takes the position
// of x's or y's too-large class when that one comes first in the string.
const T = 'TRUNCATED', R = 'OUT_OF_RANGE', NC = 'NON_CANONICAL', CT = 'COUNT_TOO_LARGE', BH = 'BAD_HEADER', TD = 'TRAILING_DATA', CS = 'CHECKSUM';
const err = (c, p, e) => new GeotiniError(p === undefined ? c : p > (e === undefined ? SEND : e) ? T : c);
const verErr = () => err('UNSUPPORTED_VERSION');
// maxLength counts the UTF-8 bytes of a string (SPEC.md section 14), and
// str.length counts UTF-16 units, which are never more. They differ only
// for a string with a character outside ASCII, which is refused anyway, so
// its bytes are counted here, where it's refused, and a string over the
// limit in bytes is LIMIT_EXCEEDED as in every other implementation. A unit
// is at most 3 bytes, so most refused strings aren't counted at all. A lone
// surrogate counts the 3 bytes of the U+FFFD TextEncoder writes for it.
const badChar = (str) => (str.length * 3 > CAPL && new TextEncoder().encode(str).length > CAPL ? over(0) : err('BAD_CHARACTER'));

// ---------------------------------------------------------------- lookup tables

// The short codes of a first position start at SHORT_A degrees of latitude
// and SHORT_B of longitude, for precisions 0 to 7 (SPEC.md section 7).
const SHORT_A = [-10, 29, -65, -15, 23, -65, -15, 19], SHORT_B = [-10, -5, -125, -10, -10, -140, -30, -10];
const AN_N = new Float64Array(16), AN_B = new Int32Array(16), AN_T = new Float64Array(16), AN_O = new Float64Array(16), AN_M = new Float64Array(16);
for (let p = 0; p < 8; p++) {
  const f = POW[p], nA = 180 * f + 1, bA = 31 - Math.clz32(nA), nB = 360 * f + 1, bB = nB < 4294967296 ? 31 - Math.clz32(nB) : 32;
  AN_N[p] = nA; AN_B[p] = bA; AN_T[p] = P2[bA + 1] - nA; AN_O[p] = -SHORT_A[p] * f; AN_M[p] = 90 * f;
  AN_N[8 + p] = nB; AN_B[8 + p] = bB; AN_T[8 + p] = P2[bB + 1] - nB; AN_O[8 + p] = -SHORT_B[p] * f; AN_M[8 + p] = 180 * f;
}
const INV = /* @__PURE__ */ Int32Array.from({ length: 512 }, (_, d) => (d ? ((16777216 + (d >> 1)) / d) | 0 : 0));
const TJ = /* @__PURE__ */ (() => {
  const t = new Uint16Array(2048);
  for (let a = 0; a < 6; a++)
    for (let b = 0; b < 6 && a + b < 10; b++) {
      const n = a + b + 2, code = (1 << (b + 1)) | 1;
      for (let r = 0; r < 1 << (11 - n); r++) t[(code << (11 - n)) | r] = a | (b << 4) | (n << 8);
    }
  return t;
})();
const TR = /* @__PURE__ */ (() => {
  const t = new Int32Array(2048), un = (c) => ((c >>> 1) ^ -(c & 1)) & 255;
  for (let i = 0; i < 2048; i++) if (TJ[i]) t[i] = un(TJ[i] & 15) | (un((TJ[i] >> 4) & 15) << 8) | ((TJ[i] >> 8) << 16);
  return t;
})();
// Character code to its 6 bits, shifted into place for each character of a
// 4-character group, and -1 for anything outside base64url. Built by pure
// calls, so a bundle that only encodes leaves them out.
const b64 = (shift) => { const t = new Int32Array(256).fill(-1); for (let i = 0; i < 64; i++) t[ALPHABET.charCodeAt(i)] = i << shift; return t; };
const E0 = /* @__PURE__ */ b64(18), E1 = /* @__PURE__ */ b64(12), E2 = /* @__PURE__ */ b64(6), E3 = /* @__PURE__ */ b64(0);

let CRC;
function crc32c(str, len) {
  if (!CRC) {
    CRC = new Int32Array(256);
    for (let i = 0; i < 256; i++) { let c = i; for (let b = 0; b < 8; b++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; CRC[i] = c; }
  }
  let crc = -1;
  for (let i = 0; i < len; i++) crc = CRC[(crc ^ str.charCodeAt(i)) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}

// ---------------------------------------------------------------- base64url -> bytes

const SLACK = 512, BufferCtor = globalThis.Buffer, TC39 = { alphabet: 'base64url', lastChunkHandling: 'stop-before-partial' };
let BUF = /* @__PURE__ */ new Uint8Array(0), DV = /* @__PURE__ */ new DataView(BUF.buffer), RAW = BUF;
let COPY_FROM = Infinity, NATIVE = 0, NATIVE_FROM = Infinity;

function allocBuf(size) { const b = BufferCtor ? BufferCtor.allocUnsafeSlow(size) : new Uint8Array(size); return [b, new DataView(b.buffer, b.byteOffset, size)]; }
function ensureDecBuf(bytes) {
  const need = bytes + SLACK;
  if (need <= BUF.length) return DV;
  if (need <= KEEP) {
    const size = Math.min(KEEP, Math.max(need, BUF.length * 2));
    [BUF, DV] = allocBuf(size);
    if (BufferCtor) RAW = BufferCtor.allocUnsafeSlow(Math.min(KEEP * 2, size * 2));
    return DV;
  }
  return allocBuf(need)[1];
}
function shortBytes(str, len, dv) {
  const whole = len & ~3;
  let i = 0, w = 0, bad = 0, hi = 0, v = 0, c = 0, c1 = 0, c2 = 0, c3 = 0;
  for (; i < whole; i += 4, w += 3) {
    c = str.charCodeAt(i); c1 = str.charCodeAt(i + 1); c2 = str.charCodeAt(i + 2); c3 = str.charCodeAt(i + 3);
    hi |= c | c1 | c2 | c3; v = E0[c & 255] | E1[c1 & 255] | E2[c2 & 255] | E3[c3 & 255]; bad |= v; dv.setInt32(w, v << 8);
  }
  for (v = 0, c1 = 18; i < len; i++, c1 -= 6) { c = str.charCodeAt(i); hi |= c; c2 = E3[c & 255]; bad |= c2; v |= c2 << c1; }
  if (bad < 0 || hi > 127) throw badChar(str);
  dv.setInt32(w, v << 8); dv.setInt32(w + 4, 0); dv.setInt32(w + 8, 0);
  return dv;
}
function toBytes(str, len) {
  const bytes = (len * 3 + 3) >> 2, dv = ensureDecBuf(bytes);
  const b = dv === DV ? BUF : new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength), whole = len & ~3;
  let w = (whole >> 2) * 3, i = whole, bad = 0, v = 0;
  if (len >= NATIVE_FROM) {
    // Cut only for the characters before a check, which were judged whole
    // first, so badChar never sees a cut string.
    if (len !== str.length) str = str.slice(0, len);
    if (NATIVE === 1) {
      const s = len - whole === 1 ? str.slice(0, whole) : str;
      const nb = dv === DV ? b : BufferCtor.from(b.buffer, b.byteOffset, b.byteLength);
      if (nb.base64urlWrite(s, 0) !== (s.length * 3) >> 2 || str.includes('+') || str.includes('/')) throw badChar(str);
    } else {
      let r; try { r = b.setFromBase64(str, TC39); } catch { throw badChar(str); }
      if (r.read !== whole || r.written !== w) throw badChar(str);
    }
  } else if (len >= COPY_FROM && len === str.length && len <= RAW.length) {
    const r = RAW; if (r.utf8Write(str, 0) !== len) throw badChar(str);
    for (i = 0, w = 0; i < whole; i += 4, w += 3) { v = E0[r[i]] | E1[r[i + 1]] | E2[r[i + 2]] | E3[r[i + 3]]; bad |= v; dv.setInt32(w, v << 8); }
    if (bad < 0) throw badChar(str);
  } else return shortBytes(str, len, dv);
  for (v = 0, bad = 18; i < len; i++, bad -= 6) { const c = str.charCodeAt(i), x = c < 128 ? E3[c] : -1; if (x < 0) throw badChar(str); v |= x << bad; }
  dv.setInt32(w, v << 8); dv.setInt32(w + 4, 0); dv.setInt32(w + 8, 0);
  return dv;
}
// Picks the fastest way this runtime has to turn a string into bytes, after
// checking that each one gives the same bytes and refuses the same strings.
// CUT is the length from which toBytes is worth calling. A pure call that
// runs when the module loads, as before, but a bundle without the decoder
// can drop it.
const CUT = /* @__PURE__ */ (() => {
  const good = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVotXzAxMjM0NTY3ODk';
  const bad = ['QUJD*EVGR0hJSktM', 'QUJD EVGR0hJSktM', 'QUJD=EVGR0hJSktM', 'QUJD+EVGR0hJSktM', 'QUJD/EVGR0hJSktM', 'QUJDREVGR0hJSłtM', 'QUJDREVGR0hJSétM', 'QUJDR\nVGR0hJSktMT', 'QUJDREVGR0hJSktMT='];
  const bytesOf = (s) => { const dv = toBytes(s, s.length); return new Uint8Array(dv.buffer, dv.byteOffset, ((s.length * 3 + 3) >> 2) + 8).join(); };
  const works = (want) => {
    try {
      for (let cut = 0; cut < 4; cut++) if (bytesOf(good.slice(0, good.length - cut)) !== want[cut]) return false;
      for (const s of bad) { try { bytesOf(s); return false; } catch (e) { if (!(e instanceof GeotiniError)) return false; } }
      return true;
    } catch { return false; }
  };
  ensureDecBuf(300);
  const want = [0, 1, 2, 3].map((cut) => bytesOf(good.slice(0, good.length - cut)));
  const deno = !!globalThis.Deno, bun = !!globalThis.Bun, P = BufferCtor && BufferCtor.prototype;
  const tryRoute = (set) => { set(0); const ok = works(want); set(Infinity); return ok; };
  if (P && typeof P.utf8Write === 'function' && tryRoute((v) => (COPY_FROM = v))) COPY_FROM = deno ? 80 : 96;
  if (!deno && P && typeof P.base64urlWrite === 'function') { NATIVE = 1; if (tryRoute((v) => (NATIVE_FROM = v))) NATIVE_FROM = bun ? 200 : 232; }
  if (NATIVE_FROM === Infinity && typeof BUF.setFromBase64 === 'function') { NATIVE = 2; if (tryRoute((v) => (NATIVE_FROM = v))) NATIVE_FROM = 300; }
  if (NATIVE_FROM === Infinity) NATIVE = 0;
  return Math.min(COPY_FROM, NATIVE_FROM, 300);
})();

// ---------------------------------------------------------------- shared decode helpers

let DD = DV, SP = 0, SEND = 0, SLAT = 0, SLNG = 0, SK1 = 0, SK2 = 0, WIDE = 0, OPEN = 0, STARTED = 0, PREC = 5, NX = 0;
// What the canonical-form checks need. It's kept off the ordinary path on
// purpose: counting steps per path and resetting four more variables per
// string made small geometries decode 2 to 5% slower on all three runtimes.
// OPTS is the six option bits of an extended header, 0 for a short one, so
// the end checks cost one test when there's nothing to check. STEPS, the
// block-coded points so far, BIG, that a wide string needed to be wide, and
// OPENED, that a ring was open, are only kept for strings with options.
// LOW counts paths without a step and polygons without a ring, and is never
// reset: a geometry is without a step when LOW grew by all it holds.
let STEPS = 0, BIG = 0, OPENED = 0, OPTS = 0, LOW = 0;
// maxLength and maxPositions. CAPL and CAPP are this call's: the defaults,
// except inside a call that was given others. LEFT is what's left of
// maxPositions in a string that's counted.
//
// A string that's too short to hold more than maxPositions isn't counted,
// and is decoded by decodeBody, decodePolygon and decodePath, which know
// nothing of the limit. A string that is counted goes through bodyCounted,
// polygonCounted and pathCounted below them. They're separate on purpose.
// With the counting written into the three hot functions, behind branches
// that a short string never takes, short geometries still decoded 1 to 2%
// slower on Node, and a call to a helper in those branches cost the same.
// LIMIT_EXCEEDED isn't about the string, which may be valid, so the message
// names the option that decides.
const over = (positions) => new GeotiniError('LIMIT_EXCEEDED', 'The string ' + (positions ? 'holds more than maxPositions' : 'is longer than maxLength') + ' allows');
const XF = [1, 1], XP = [0, 0], XV = [0, 0], XK = [0, 0];
let RA = 0, RB = 0, RK1 = 0, RK2 = 0;

const bits32 = (d, p, n) =>
  n > 16
    ? (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)) * 65536 + ((d.getInt32((p + n - 16) >> 3) << ((p + n - 16) & 7)) >>> 16)
    : ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n);

function bitsBig(d, p, n) {
  let v = 0;
  for (; n > 24; n -= 24, p += 24) v = v * 16777216 + ((d.getInt32(p >> 3) << (p & 7)) >>> 8);
  return v * P2[n] + (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n));
}
function readCount(d) {
  const p = SP, w = d.getInt32(p >> 3) << (p & 7), z = Math.clz32(w);
  SP = p + 2 * z + 4;
  if (z < 11) return ((w << z) >>> (28 - z)) - 8;
  if (z > 23) throw err(CT, p + 24);
  return bitsBig(d, p + z, z + 4) - 8;
}
function readMode(d) {
  const p = SP, w = d.getInt32(p >> 3) << (p & 7);
  if (w >= 0) { SP = p + 2; return (w >>> 30) & 1; }
  if ((w & 0x40000000) === 0) { SP = p + 2; return 2; }
  if ((w & 0x20000000) === 0) { SP = p + 3; return 3; }
  SP = p + 4; return 4 + ((w >>> 28) & 1);
}
function readParam(d, p, prev, width, kMax, minT) {
  const w = d.getInt32(p >> 3) << (p & 7), z = Math.clz32(w);
  let k;
  if (z < 8) { SP = p + z + 1; k = prev + ((z >>> 1) ^ -(z & 1)); if (k > kMax) throw err(R, SP); }
  else {
    k = (w << 8) >>> (32 - width); SP = p + 8 + width;
    if (k > kMax) { if (k > kMax + 2) throw err(R, SP); k = kMax - k; }
    const df = k - prev; if ((df < 0 ? -2 * df - 1 : 2 * df) < 8) throw err(NC, SP);
  }
  if (k < minT) throw err(R, SP);
  return k;
}
function divSlope(a, b) {
  if (b === 0) return 0;
  const ad = b < 0 ? -b : b;
  if (ad < 512) { const q = Math.imul(a, INV[ad]) >> 12; return b < 0 ? -q | 0 : q; }
  return ((a << 12) / b) | 0;
}
// SPEC.md section 9.4: 4096 when lat0 isn't a latitude, and otherwise from
// u = floor(|lat0| * 256 / (90 * 10^p)). a / (d / 256) is that floor exactly:
// d / 256 is exact in a double, and the quotient is never within an ulp of
// the next integer (256 a < 2^53 below precision 7; d / 256 is an integer
// from 7 on, and a < 2^53).
function cos2Int(lat0, prec) {
  const a = lat0 < 0 ? -lat0 : lat0, d = 90 * POW[prec];
  if (a > d) return 4096;
  const u = Math.floor(a / (d / 256)), i = u >> 4;
  return i >= 16 ? 16 : (COS2[i] * (16 - (u & 15)) + COS2[i + 1] * (u & 15) + 8) >> 4;
}
function readTruncAnchor(d, p, prec) {
  if (prec === 5) {
    let v = (d.getInt32(p >> 3) << (p & 7)) >>> 8; p += 24;
    if (v >= 15554431) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 15554431; p++; }
    SLAT = v > 15500000 ? v - 24500001 : v - 6500000;
    v = (d.getInt32(p >> 3) << (p & 7)) >>> 7; p += 25;
    if (v >= 31108863) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 31108863; p++; }
    SLNG = v > 32000000 ? v - 50000001 : v - 14000000;
    return p;
  }
  if (prec === 6) {
    let v = (((d.getInt32(p >> 3) << (p & 7)) >>> 16) << 11) | ((d.getInt32((p + 16) >> 3) << ((p + 16) & 7)) >>> 21); p += 27;
    if (v >= 88435455) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 88435455; p++; }
    SLAT = v > 105000000 ? v - 195000001 : v - 15000000;
    v = (((d.getInt32(p >> 3) << (p & 7)) >>> 16) << 12) | ((d.getInt32((p + 16) >> 3) << ((p + 16) & 7)) >>> 20); p += 28;
    if (v >= 176870911) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 176870911; p++; }
    SLNG = v > 210000000 ? v - 390000001 : v - 30000000;
    return p;
  }
  for (let s = 0; s < 2; s++) {
    const idx = (s << 3) + prec, b = AN_B[idx], t = AN_T[idx], N = AN_N[idx];
    let v = bits32(d, p, b); p += b;
    if (v >= t) { v = v * 2 + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - t; p++; if (v >= N) throw err(R, p); }
    let c = v - AN_O[idx]; if (c > AN_M[idx]) c -= N; if (c < -AN_M[idx]) c += N;
    if (s) SLNG = c | 0; else SLAT = c | 0;
  }
  return p;
}
function readPositionFast(d, prec) {
  const p = SP;
  if (STARTED) {
    const w = d.getInt32(p >> 3) << (p & 7);
    if (w >= 0) { SP = p + 1; return; }
    const L = ((w << 1) >>> 27) + 1, a = bits32(d, p + 6, L), b = bits32(d, p + 6 + L, L);
    if (!(((a >>> (L - 1)) | (b >>> (L - 1))) & 1)) throw err(NC, p + 6 + (L << 1));
    SLAT = (SLAT + ((a >>> 1) ^ -(a & 1))) | 0; SLNG = (SLNG + ((b >>> 1) ^ -(b & 1))) | 0;
    SP = p + 6 + (L << 1);
  } else { STARTED = 1; SP = readTruncAnchor(d, p, prec); }
}

// ---------------------------------------------------------------- hot decode loops (100% pure Int32, ZERO calls inside loops!)

// Modes 0 (delta) and 1 (d2)
function bodyCoord(d, p, end, out, o, m, lin, geo, a, b, f, k) {
  p |= 0; end |= 0; o |= 0; m |= 0; lin |= 0; geo |= 0; a |= 0; b |= 0; f = +f; k |= 0;
  const tj = TJ, tr = TR;
  const sa = geo ? 16 : 24, sb = 40 - sa, ca = geo ? 4 : 0, cb = 4 - ca, ba = geo ? 0 : 1, bb = 1 - ba;
  let va = 0, vb = 0, w = 0, e = 0, x = 0, y = 0, n = 0, z1 = 0, z2 = 0;

  while (o < m) {
    if (p > end) throw err(T);
    const stop = o + BLOCK < m ? o + BLOCK : m;
    w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
    if (x < 8) { p += x + 1; k = (k + ((x >>> 1) ^ -(x & 1))) | 0; }
    else { x = LK[(w << 8) >>> 27]; n = x - k; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); k = x; p += 13; }
    if (k < -2 || k > KMAX) throw err(R, p, end);

    if (k === -2) {
      k = 0;
      if (lin === 0) { const fa = a / f, fb = b / f; for (; o < stop; o++) out[o] = [fa, fb]; }
      else for (; o < stop; o++) { a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f]; }
      continue;
    }
    if (k === -1) {
      k = 0; const cnt = stop - o, mask = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - cnt); p += cnt;
      if (mask === 0) throw err(NC, p, end);
      for (let bit = 1 << (cnt - 1); o < stop; o++, bit >>>= 1) {
        if (mask & bit) {
          w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
          if (e !== 0) { x = e & 15; y = (e >> 4) & 15; p += e >> 8; }
          else {
            x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12, end); p += x + 1; x += 24; } else p += x + 1;
            y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, p + 12, end); p += y + 1; y += 24; } else p += y + 1;
            if (x >= 6) { n = x - 4; if (n > 31) throw err(R, p - x - y + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2) throw err(R, p, end); }
            if (y >= 6) { n = y - 4; if (n > 31) throw err(R, p - y + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2) throw err(R, p, end); }
          }
          if (x === 0) { if (y === -1) throw err(R, p, end); y = (y + 1) | 0; }
          n = (x ^ y) & geo; x ^= n; y ^= n;
          va = ((va & lin) + ((x >>> 1) ^ -(x & 1))) | 0; vb = ((vb & lin) + ((y >>> 1) ^ -(y & 1))) | 0;
        } else { va &= lin; vb &= lin; }
        a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f];
      }
      continue;
    }

    const kk = k + k, mk = (1 << k) - 1, one = kk < 15;
    if (k === 0) {
      for (; o < stop; o++) {
        e = tr[(d.getInt32(p >> 3) << (p & 7)) >>> 21]; if (e === 0) break; p += e >> 16;
        va = ((va & lin) + ((e << sa) >> 24)) | 0; vb = ((vb & lin) + ((e << sb) >> 24)) | 0;
        a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f];
      }
    } else if (k === 1) {
      for (; o < stop; o++) {
        w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21]; if (e === 0) break;
        n = e >> 8; w = (w << n) >>> 30; p += n + 2;
        va = ((va & lin) + (((e >> ca) & 15) ^ -((w >> ba) & 1))) | 0;
        vb = ((vb & lin) + (((e >> cb) & 15) ^ -((w >> bb) & 1))) | 0;
        a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f];
      }
    }
    for (; o < stop; o++) {
      w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
      if (e !== 0) {
        if (one) {
          n = e >> 8; w = ((w << n) >>> 1) >>> (31 - kk);
          z1 = ((e & 15) << k) | (w >>> k); z2 = (((e >> 4) & 15) << k) | (w & mk); p += n + kk;
        } else {
          p += e >> 8;
          z1 = ((e & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k;
          z2 = (((e >> 4) & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k;
        }
      } else {
        x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k, end); p += x + 1; x += 24; } else p += x + 1;
        y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k > 35 ? p - x + 11 - k : p + 12 - k, end); p += y + 1; y += 24; } else p += y + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
        z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
        if (x >= 6) { n = x - 4; if (n + k > 31) throw err(R, p - x - y - k - 2 * k + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k && (x >>> (32 - k)))) throw err(R, y + k > 35 ? p - y - k - 2 * k + 35 - (31 - Math.clz32(x - 2)) : p, end); }
        if (y >= 6) { n = y - 4; if (n + k > 31) throw err(R, p - y - k - 2 * k + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k && (y >>> (32 - k)))) throw err(R, p, end); }
        z1 |= x << k; z2 |= y << k;
      }
      n = (z1 ^ z2) & geo; z1 ^= n; z2 ^= n;
      va = ((va & lin) + ((z1 >>> 1) ^ -(z1 & 1))) | 0; vb = ((vb & lin) + ((z2 >>> 1) ^ -(z2 & 1))) | 0;
      a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f];
    }
  }
  RA = a; RB = b; RK1 = k;
  return p;
}

// Mode 4 (ema) — hoisted o === 1, ZERO calls inside loop!
function bodyEma(d, p, end, out, o, m, geo, a, b, f, k) {
  p |= 0; end |= 0; o |= 0; m |= 0; geo |= 0; a |= 0; b |= 0; f = +f; k |= 0;
  const tj = TJ, tr = TR, sa = geo ? 16 : 24, sb = 40 - sa, ca = geo ? 4 : 0, cb = 4 - ca, ba = geo ? 0 : 1, bb = 1 - ba;
  let va = 0, vb = 0, w = 0, e = 0, x = 0, y = 0, n = 0, z1 = 0, z2 = 0;

  while (o < m) {
    if (p > end) throw err(T);
    const stop = o + BLOCK < m ? o + BLOCK : m;
    w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
    if (x < 8) { p += x + 1; k = (k + ((x >>> 1) ^ -(x & 1))) | 0; }
    else { x = LK[(w << 8) >>> 27]; n = x - k; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); k = x; p += 13; }
    if (k < -2 || k > KMAX) throw err(R, p, end);

    if (k < 0) {
      let mask = 0; const cnt = stop - o;
      if (k === -1) { mask = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - cnt); p += cnt; if (mask === 0) throw err(NC, p, end); }
      k = 0;
      for (let bit = 1 << (cnt - 1); o < stop; o++, bit >>>= 1) {
        if (mask & bit) {
          w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
          if (e !== 0) { x = e & 15; y = (e >> 4) & 15; p += e >> 8; }
          else {
            x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12, end); p += x + 1; x += 24; } else p += x + 1;
            y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, p + 12, end); p += y + 1; y += 24; } else p += y + 1;
            if (x >= 6) { n = x - 4; if (n > 31) throw err(R, p - x - y + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2) throw err(R, p, end); }
            if (y >= 6) { n = y - 4; if (n > 31) throw err(R, p - y + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2) throw err(R, p, end); }
          }
          if (x === 0) { if (y === -1) throw err(R, p, end); y = (y + 1) | 0; }
          n = (x ^ y) & geo; x ^= n; y ^= n; z1 = (x >>> 1) ^ -(x & 1); z2 = (y >>> 1) ^ -(y & 1);
        } else { z1 = 0; z2 = 0; }
        x = (va + z1) | 0; y = (vb + z2) | 0; va = o === 1 ? x : (va + x) >> 1; vb = o === 1 ? y : (vb + y) >> 1;
        a = (a + x) | 0; b = (b + y) | 0; out[o] = [a / f, b / f];
      }
      continue;
    }

    const kk = k + k, mk = (1 << k) - 1, one = kk < 15;
    if (o === 1) {
      w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
      if (e !== 0) {
        if (one) { n = e >> 8; w = ((w << n) >>> 1) >>> (31 - kk); z1 = ((e & 15) << k) | (w >>> k); z2 = (((e >> 4) & 15) << k) | (w & mk); p += n + kk; }
        else { p += e >> 8; z1 = ((e & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k; z2 = (((e >> 4) & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k; }
      } else {
        x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k, end); p += x + 1; x += 24; } else p += x + 1;
        y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k > 35 ? p - x + 11 - k : p + 12 - k, end); p += y + 1; y += 24; } else p += y + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
        z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
        if (x >= 6) { n = x - 4; if (n + k > 31) throw err(R, p - x - y - k - 2 * k + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k && (x >>> (32 - k)))) throw err(R, y + k > 35 ? p - y - k - 2 * k + 35 - (31 - Math.clz32(x - 2)) : p, end); }
        if (y >= 6) { n = y - 4; if (n + k > 31) throw err(R, p - y - k - 2 * k + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k && (y >>> (32 - k)))) throw err(R, p, end); }
        z1 |= x << k; z2 |= y << k;
      }
      n = (z1 ^ z2) & geo; z1 ^= n; z2 ^= n;
      va = (z1 >>> 1) ^ -(z1 & 1); vb = (z2 >>> 1) ^ -(z2 & 1);
      a = (a + va) | 0; b = (b + vb) | 0; out[1] = [a / f, b / f]; o = 2;
      if (o >= stop) continue;
    }
    if (k === 0) {
      for (; o < stop; o++) {
        e = tr[(d.getInt32(p >> 3) << (p & 7)) >>> 21]; if (e === 0) break; p += e >> 16;
        x = (va + ((e << sa) >> 24)) | 0; y = (vb + ((e << sb) >> 24)) | 0;
        va = (va + x) >> 1; vb = (vb + y) >> 1;
        a = (a + x) | 0; b = (b + y) | 0; out[o] = [a / f, b / f];
      }
    } else if (k === 1) {
      for (; o < stop; o++) {
        w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21]; if (e === 0) break;
        n = e >> 8; w = (w << n) >>> 30; p += n + 2;
        x = (va + (((e >> ca) & 15) ^ -((w >> ba) & 1))) | 0; y = (vb + (((e >> cb) & 15) ^ -((w >> bb) & 1))) | 0;
        va = (va + x) >> 1; vb = (vb + y) >> 1;
        a = (a + x) | 0; b = (b + y) | 0; out[o] = [a / f, b / f];
      }
    }
    for (; o < stop; o++) {
      w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
      if (e !== 0) {
        if (one) { n = e >> 8; w = ((w << n) >>> 1) >>> (31 - kk); z1 = ((e & 15) << k) | (w >>> k); z2 = (((e >> 4) & 15) << k) | (w & mk); p += n + kk; }
        else { p += e >> 8; z1 = ((e & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k; z2 = (((e >> 4) & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k; }
      } else {
        x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k, end); p += x + 1; x += 24; } else p += x + 1;
        y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k > 35 ? p - x + 11 - k : p + 12 - k, end); p += y + 1; y += 24; } else p += y + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
        z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
        if (x >= 6) { n = x - 4; if (n + k > 31) throw err(R, p - x - y - k - 2 * k + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k && (x >>> (32 - k)))) throw err(R, y + k > 35 ? p - y - k - 2 * k + 35 - (31 - Math.clz32(x - 2)) : p, end); }
        if (y >= 6) { n = y - 4; if (n + k > 31) throw err(R, p - y - k - 2 * k + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k && (y >>> (32 - k)))) throw err(R, p, end); }
        z1 |= x << k; z2 |= y << k;
      }
      n = (z1 ^ z2) & geo; z1 ^= n; z2 ^= n;
      x = (va + ((z1 >>> 1) ^ -(z1 & 1))) | 0; y = (vb + ((z2 >>> 1) ^ -(z2 & 1))) | 0;
      va = (va + x) >> 1; vb = (vb + y) >> 1;
      a = (a + x) | 0; b = (b + y) | 0; out[o] = [a / f, b / f];
    }
  }
  RA = a; RB = b; RK1 = k;
  return p;
}

// Modes 2 (slope-fold) and 5 (slope-lin): ZERO calls inside loop, fast !one (p=6) path!
function bodySlope(d, p, end, out, o, m, lin, geo, a, b, f, k1, k2) {
  p |= 0; end |= 0; o |= 0; m |= 0; lin |= 0; geo |= 0; a |= 0; b |= 0; f = +f; k1 |= 0; k2 |= 0;
  const tj = TJ, inv = INV;
  let sw = ~geo, s = 0, g = 0, pM = 0, w = 0, e = 0, x = 0, y = 0, n = 0, z1 = 0, z2 = 0, dM = 0, dm = 0;

  while (o < m) {
    if (p > end) throw err(T);
    const stop = o + BLOCK < m ? o + BLOCK : m;
    w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
    if (x < 8) { p += x + 1; k1 = (k1 + ((x >>> 1) ^ -(x & 1))) | 0; }
    else { x = LK[(w << 8) >>> 27]; n = x - k1; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); k1 = x; p += 13; }
    if (k1 >>> 0 > KMAX) throw err(R, p, end);

    let bk2 = k2;
    if (!(o === 1 && m === 2)) {
      w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
      if (x < 8) { p += x + 1; bk2 = (k2 + ((x >>> 1) ^ -(x & 1))) | 0; }
      else { x = LK[(w << 8) >>> 27]; n = x - k2; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); bk2 = x; p += 13; }
      if (bk2 < -1 || bk2 > KMAX) throw err(R, p, end);
      k2 = bk2 < 0 ? 0 : bk2;
    }

    if (o === 1) {
      w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
      if (e !== 0) {
        p += e >> 8;
        z1 = ((e & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1;
        z2 = (((e >> 4) & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1;
      } else {
        x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
        y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k1 > 35 ? p - x + 11 - k1 : p + 12 - k1, end); p += y + 1; y += 24; } else p += y + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - y - k1 - 2 * k1 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, y + k1 > 35 ? p - y - k1 - 2 * k1 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
        if (y >= 6) { n = y - 4; if (n + k1 > 31) throw err(R, p - y - k1 - 2 * k1 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k1 && (y >>> (32 - k1)))) throw err(R, p, end); }
        z1 |= x << k1; z2 |= y << k1;
      }
      const da = (z1 >>> 1) ^ -(z1 & 1), db = (z2 >>> 1) ^ -(z2 & 1);
      const lm = (db < 0 ? -db : db) >= (da < 0 ? -da : da);
      sw = lm ? ~geo : geo; dM = lm ? db : da; dm = lm ? da : db;
      x = dM < 0 ? -dM : dM;
      s = x === 0 ? 0 : x < 512 ? ((y = Math.imul(dm, inv[x]) >> 12), dM < 0 ? -y | 0 : y) : ((dm << 12) / dM) | 0;
      pM = dM; g = dM !== 0 ? (dM >> 31) : 0;
      if (geo) { a = (a + db) | 0; b = (b + da) | 0; } else { a = (a + da) | 0; b = (b + db) | 0; }
      out[1] = [a / f, b / f]; o = 2;
      if (o >= stop) continue;
    }

    if (bk2 < 0) {
      for (; o < stop; o++) {
        w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
        if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - 2 * k1 + 35, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, p, end); }
        z1 |= x << k1;
        if (lin) dM = (pM + ((z1 >>> 1) ^ -(z1 & 1))) | 0;
        else { x = z1 >>> 3; dM = (z1 & 7) === 7 ? ~x : (z1 - x) | 0; dM = ((dM ^ g) - g) | 0; }
        dm = (Math.imul(dM, s) + 2048) >> 12;
        if (sw) { b = (b + dM) | 0; a = (a + dm) | 0; } else { a = (a + dM) | 0; b = (b + dm) | 0; }
        out[o] = [a / f, b / f]; pM = dM;
        const adm = dm < 0 ? -dm : dm, adM = dM < 0 ? -dM : dM;
        if (adm > adM) { sw = ~sw; s = adm < 512 ? ((x = Math.imul(dM, inv[adm]) >> 12), dm < 0 ? -x | 0 : x) : ((dM << 12) / dm) | 0; pM = dm; }
        if (pM !== 0) g = pM >> 31;
      }
      continue;
    }

    const kk = k1 + bk2, m2 = (1 << bk2) - 1, one = kk < 15;
    for (; o < stop; o++) {
      w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
      if (e !== 0) {
        if (one) {
          n = e >> 8; w = ((w << n) >>> 1) >>> (31 - kk);
          z1 = ((e & 15) << k1) | (w >>> bk2); z2 = (((e >> 4) & 15) << bk2) | (w & m2); p += n + kk;
        } else {
          p += e >> 8;
          z1 = ((e & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1;
          z2 = (((e >> 4) & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2;
        }
      } else {
        x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
        y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k1 > 35 ? p - x + 11 - k1 : p + 12 - bk2, end); p += y + 1; y += 24; } else p += y + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
        if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - y - bk2 - 2 * k1 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, y + bk2 > 35 ? p - y - k1 - 2 * bk2 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
        if (y >= 6) { n = y - 4; if (n + bk2 > 31) throw err(R, p - y - k1 - 2 * bk2 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (bk2 && (y >>> (32 - bk2)))) throw err(R, p, end); }
        z1 |= x << k1; z2 |= y << bk2;
      }
      if (lin) dM = (pM + ((z1 >>> 1) ^ -(z1 & 1))) | 0;
      else { x = z1 >>> 3; dM = (z1 & 7) === 7 ? ~x : (z1 - x) | 0; dM = ((dM ^ g) - g) | 0; }
      y = (z2 >>> 1) ^ -(z2 & 1);
      dm = (((Math.imul(dM, s) + 2048) >> 12) + y) | 0;
      if (sw) { b = (b + dM) | 0; a = (a + dm) | 0; } else { a = (a + dM) | 0; b = (b + dm) | 0; }
      out[o] = [a / f, b / f]; pM = dM;
      const adm = dm < 0 ? -dm : dm, adM = dM < 0 ? -dM : dM;
      if (adm > adM) {
        sw = ~sw;
        if (adm < 512) { x = Math.imul(dM, inv[adm]) >> 12; n = dm >> 31; s = ((x ^ n) - n) | 0; }
        else s = ((dM << 12) / dm) | 0;
        pM = dm;
      } else {
        if (adM < 512) { x = Math.imul(y, inv[adM]) >> 12; n = dM >> 31; x = ((x ^ n) - n) | 0; if (adM < 4) x >>= 1; }
        else x = ((y << 12) / dM) | 0;
        s = (s + x) | 0;
      }
      if (pM !== 0) g = pM >> 31;
    }
  }
  RA = a; RB = b; RK1 = k1; RK2 = k2;
  return p;
}

// Mode 3 (ortho): dedicated sleek function for 5-point building rectangles (m === 4, closed === 1)
function bodyOrtho4(d, p, end, out, geo, a, b, f, prec, k1, k2) {
  p |= 0; end |= 0; geo |= 0; a |= 0; b |= 0; f = +f; k1 |= 0; k2 |= 0;
  if (p > end) throw err(T);
  const tj = TJ, inv = INV, c2 = cos2Int(geo ? b : a, prec);
  let w = d.getInt32(p >> 3) << (p & 7), x = Math.clz32(w), y = 0, n = 0, e = 0, z1 = 0, z2 = 0;
  if (x < 8) { p += x + 1; k1 = (k1 + ((x >>> 1) ^ -(x & 1))) | 0; }
  else { x = LK[(w << 8) >>> 27]; n = x - k1; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); k1 = x; p += 13; }
  if (k1 >>> 0 > KMAX) throw err(R, p, end);
  w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
  let bk2 = k2;
  if (x < 8) { p += x + 1; bk2 = (k2 + ((x >>> 1) ^ -(x & 1))) | 0; }
  else { x = LK[(w << 8) >>> 27]; n = x - k2; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); bk2 = x; p += 13; }
  if (bk2 < -1 || bk2 > KMAX) throw err(R, p, end);
  k2 = bk2 < 0 ? 0 : bk2;

  // Step 1
  w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
  if (e !== 0) {
    if (k1 < 8) { n = e >> 8; w = ((w << n) >>> 1) >>> (31 - (k1 << 1)); z1 = ((e & 15) << k1) | (w >>> k1); z2 = (((e >> 4) & 15) << k1) | (w & ((1 << k1) - 1)); p += n + (k1 << 1); }
    else { p += e >> 8; z1 = ((e & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1; z2 = (((e >> 4) & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1; }
  } else {
    x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
    y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k1 > 35 ? p - x + 11 - k1 : p + 12 - k1, end); p += y + 1; y += 24; } else p += y + 1;
    z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
    z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
    if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - y - k1 - 2 * k1 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, y + k1 > 35 ? p - y - k1 - 2 * k1 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
    if (y >= 6) { n = y - 4; if (n + k1 > 31) throw err(R, p - y - k1 - 2 * k1 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k1 && (y >>> (32 - k1)))) throw err(R, p, end); }
    z1 |= x << k1; z2 |= y << k1;
  }
  const da1 = (z1 >>> 1) ^ -(z1 & 1), db1 = (z2 >>> 1) ^ -(z2 & 1);
  let ua = da1, ub = db1;
  while ((ua < 0 ? -ua : ua) >= 262144 || (ub < 0 ? -ub : ub) >= 262144) { ua >>= 1; ub >>= 1; }
  const fva = -((Math.imul(c2, ub) + 2048) >> 12) | 0, fvb = ua;
  const ava = fva < 0 ? -fva : fva, avb = fvb < 0 ? -fvb : fvb;
  const swV = avb >= ava ? 1 : 0;
  const sV = swV ? (avb === 0 ? 0 : avb < 512 ? ((x = Math.imul(fva, inv[avb]) >> 12), fvb < 0 ? -x | 0 : x) : ((fva << 12) / fvb) | 0)
    : (ava < 512 ? ((x = Math.imul(fvb, inv[ava]) >> 12), fva < 0 ? -x | 0 : x) : ((fvb << 12) / fva) | 0);
  if (geo) { a = (a + db1) | 0; b = (b + da1) | 0; } else { a = (a + da1) | 0; b = (b + db1) | 0; }
  out[1] = [a / f, b / f];

  // Steps 2 and 3
  let ev = 0, ea = 0, eb = 0;
  if (bk2 < 0) {
    w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
    if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
    z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
    if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - 2 * k1 + 35, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, p, end); }
    z1 |= x << k1;
  } else {
    const kk = k1 + bk2, m2 = (1 << bk2) - 1;
    w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
    if (e !== 0) {
      if (kk < 15) { n = e >> 8; w = ((w << n) >>> 1) >>> (31 - kk); z1 = ((e & 15) << k1) | (w >>> bk2); z2 = (((e >> 4) & 15) << bk2) | (w & m2); p += n + kk; }
      else { p += e >> 8; z1 = ((e & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1; z2 = (((e >> 4) & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2; }
    } else {
      x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
      y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k1 > 35 ? p - x + 11 - k1 : p + 12 - bk2, end); p += y + 1; y += 24; } else p += y + 1;
      z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
      z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
      if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - y - bk2 - 2 * k1 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, y + bk2 > 35 ? p - y - k1 - 2 * bk2 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
      if (y >= 6) { n = y - 4; if (n + bk2 > 31) throw err(R, p - y - k1 - 2 * bk2 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (bk2 && (y >>> (32 - bk2)))) throw err(R, p, end); }
      z1 |= x << k1; z2 |= y << bk2;
    }
    ev = (z2 >>> 1) ^ -(z2 & 1);
    w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
    if (e !== 0) {
      if (bk2 < 8) { n = e >> 8; w = ((w << n) >>> 1) >>> (31 - (bk2 << 1)); z2 = ((e & 15) << bk2) | (w >>> bk2); x = (((e >> 4) & 15) << bk2) | (w & m2); p += n + (bk2 << 1); }
      else { p += e >> 8; z2 = ((e & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2; x = (((e >> 4) & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2; }
    } else {
      x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - bk2, end); p += x + 1; x += 24; } else p += x + 1;
      y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + bk2 > 35 ? p - x + 11 - bk2 : p + 12 - bk2, end); p += y + 1; y += 24; } else p += y + 1;
      z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
      const zb = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
      if (x >= 6) { n = x - 4; if (n + bk2 > 31) throw err(R, p - x - y - bk2 - 2 * bk2 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (bk2 && (x >>> (32 - bk2)))) throw err(R, y + bk2 > 35 ? p - y - bk2 - 2 * bk2 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
      if (y >= 6) { n = y - 4; if (n + bk2 > 31) throw err(R, p - y - bk2 - 2 * bk2 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (bk2 && (y >>> (32 - bk2)))) throw err(R, p, end); }
      z2 |= x << bk2; x = zb | (y << bk2);
    }
    ea = (z2 >>> 1) ^ -(z2 & 1); eb = (x >>> 1) ^ -(x & 1);
  }
  const dM = (z1 >>> 1) ^ -(z1 & 1), dm = (((Math.imul(dM, sV) + 2048) >> 12) + ev) | 0;
  const da = swV ? dm : dM, db = swV ? dM : dm;
  if (geo) { a = (a + db) | 0; b = (b + da) | 0; out[2] = [a / f, b / f]; a = (a + eb - db1) | 0; b = (b + ea - da1) | 0; out[3] = [a / f, b / f]; }
  else { a = (a + da) | 0; b = (b + db) | 0; out[2] = [a / f, b / f]; a = (a + ea - da1) | 0; b = (b + eb - db1) | 0; out[3] = [a / f, b / f]; }
  RA = a; RB = b; RK1 = k1; RK2 = k2;
  return p;
}

// Mode 3 (ortho): general m != 4 (or open) path, ZERO calls inside loop!
let OF_SWU = 0, OF_SU = 0, OF_SWV = 0, OF_SV = 0;
function setOrthoFrame(ua, ub, c2) {
  ua |= 0; ub |= 0;
  while ((ua < 0 ? -ua : ua) >= 262144 || (ub < 0 ? -ub : ub) >= 262144) { ua >>= 1; ub >>= 1; }
  const va = -((Math.imul(c2, ub) + 2048) >> 12) | 0, vb = ua;
  if ((ub < 0 ? -ub : ub) >= (ua < 0 ? -ua : ua)) { OF_SWU = 1; OF_SU = divSlope(ua, ub); } else { OF_SWU = 0; OF_SU = divSlope(ub, ua); }
  if ((vb < 0 ? -vb : vb) >= (va < 0 ? -va : va)) { OF_SWV = 1; OF_SV = divSlope(va, vb); } else { OF_SWV = 0; OF_SV = divSlope(vb, va); }
}

function bodyOrtho(d, p, end, out, o, m, closed, geo, a, b, f, prec, k1, k2) {
  p |= 0; end |= 0; o |= 0; m |= 0; closed |= 0; geo |= 0; a |= 0; b |= 0; f = +f; k1 |= 0; k2 |= 0;
  const tj = TJ, inv = INV, lat0 = geo ? b : a, lng0 = geo ? a : b;
  const c2 = cos2Int(lat0, prec), closingK2 = closed === 1 && m >= 4;
  let swU = 0, sU = 0, swV = 0, sV = 0, maxL1 = 0, nextV = 1;
  let w = 0, e = 0, x = 0, y = 0, n = 0, z1 = 0, z2 = 0, da = 0, db = 0;

  while (o < m) {
    if (p > end) throw err(T);
    const stop = o + BLOCK < m ? o + BLOCK : m;
    if (!(closingK2 && o === m - 1)) {
      w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
      if (x < 8) { p += x + 1; k1 = (k1 + ((x >>> 1) ^ -(x & 1))) | 0; }
      else { x = LK[(w << 8) >>> 27]; n = x - k1; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); k1 = x; p += 13; }
      if (k1 >>> 0 > KMAX) throw err(R, p, end);
    }
    let bk2 = k2;
    if (!(o === 1 && m === 2)) {
      w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
      if (x < 8) { p += x + 1; bk2 = (k2 + ((x >>> 1) ^ -(x & 1))) | 0; }
      else { x = LK[(w << 8) >>> 27]; n = x - k2; if ((n < 0 ? -2 * n - 1 : 2 * n) < 8) throw err(NC, p + 13, end); bk2 = x; p += 13; }
      if (bk2 < -1 || bk2 > KMAX) throw err(R, p, end);
      k2 = bk2 < 0 ? 0 : bk2;
    }

    if (o === 1) {
      w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
      if (e !== 0) {
        p += e >> 8;
        z1 = ((e & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1;
        z2 = (((e >> 4) & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1;
      } else {
        x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
        y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k1 > 35 ? p - x + 11 - k1 : p + 12 - k1, end); p += y + 1; y += 24; } else p += y + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - y - k1 - 2 * k1 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, y + k1 > 35 ? p - y - k1 - 2 * k1 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
        if (y >= 6) { n = y - 4; if (n + k1 > 31) throw err(R, p - y - k1 - 2 * k1 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k1 && (y >>> (32 - k1)))) throw err(R, p, end); }
        z1 |= x << k1; z2 |= y << k1;
      }
      const da1 = (z1 >>> 1) ^ -(z1 & 1), db1 = (z2 >>> 1) ^ -(z2 & 1);
      let ua = da1, ub = db1;
      while ((ua < 0 ? -ua : ua) >= 262144 || (ub < 0 ? -ub : ub) >= 262144) { ua >>= 1; ub >>= 1; }
      const fva = -((Math.imul(c2, ub) + 2048) >> 12) | 0, fvb = ua;
      const aua = ua < 0 ? -ua : ua, aub = ub < 0 ? -ub : ub;
      if (aub >= aua) { swU = 1; sU = aub === 0 ? 0 : aub < 512 ? ((x = Math.imul(ua, inv[aub]) >> 12), ub < 0 ? -x | 0 : x) : ((ua << 12) / ub) | 0; }
      else { swU = 0; sU = aua < 512 ? ((x = Math.imul(ub, inv[aua]) >> 12), ua < 0 ? -x | 0 : x) : ((ub << 12) / ua) | 0; }
      const ava = fva < 0 ? -fva : fva, avb = fvb < 0 ? -fvb : fvb;
      if (avb >= ava) { swV = 1; sV = avb === 0 ? 0 : avb < 512 ? ((x = Math.imul(fva, inv[avb]) >> 12), fvb < 0 ? -x | 0 : x) : ((fva << 12) / fvb) | 0; }
      else { swV = 0; sV = ava < 512 ? ((x = Math.imul(fvb, inv[ava]) >> 12), fva < 0 ? -x | 0 : x) : ((fvb << 12) / fva) | 0; }
      if (geo) { a = (a + db1) | 0; b = (b + da1) | 0; } else { a = (a + da1) | 0; b = (b + db1) | 0; }
      out[1] = [a / f, b / f]; o = 2;
      maxL1 = (da1 < 0 ? -da1 : da1) + (db1 < 0 ? -db1 : db1); nextV = 1;
      if (o >= stop) continue;
    }

    const endInt = closingK2 && stop === m ? m - 1 : stop;
    if (bk2 < 0) {
      for (; o < endInt; o++) {
        w = d.getInt32(p >> 3) << (p & 7); x = Math.clz32(w);
        if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
        z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
        if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - 2 * k1 + 35, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, p, end); }
        z1 |= x << k1;
        const sw = nextV ? swV : swU, cs = nextV ? sV : sU, dM = (z1 >>> 1) ^ -(z1 & 1), dm = (Math.imul(dM, cs) + 2048) >> 12;
        da = sw ? dm : dM; db = sw ? dM : dm;
        const wasU = nextV === 0; nextV ^= 1;
        const ada = da < 0 ? -da : da, adb = db < 0 ? -db : db;
        if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
          maxL1 = ada + adb;
          let ua = wasU ? da : db, ub = wasU ? db : -(((da << 12) / c2) | 0) | 0;
          while ((ua < 0 ? -ua : ua) >= 262144 || (ub < 0 ? -ub : ub) >= 262144) { ua >>= 1; ub >>= 1; }
          const fva = -((Math.imul(c2, ub) + 2048) >> 12) | 0, fvb = ua;
          const aua = ua < 0 ? -ua : ua, aub = ub < 0 ? -ub : ub;
          if (aub >= aua) { swU = 1; sU = aub === 0 ? 0 : aub < 512 ? ((x = Math.imul(ua, inv[aub]) >> 12), ub < 0 ? -x | 0 : x) : ((ua << 12) / ub) | 0; }
          else { swU = 0; sU = aua < 512 ? ((x = Math.imul(ub, inv[aua]) >> 12), ua < 0 ? -x | 0 : x) : ((ub << 12) / ua) | 0; }
          const ava = fva < 0 ? -fva : fva, avb = fvb < 0 ? -fvb : fvb;
          if (avb >= ava) { swV = 1; sV = avb === 0 ? 0 : avb < 512 ? ((x = Math.imul(fva, inv[avb]) >> 12), fvb < 0 ? -x | 0 : x) : ((fva << 12) / fvb) | 0; }
          else { swV = 0; sV = ava < 512 ? ((x = Math.imul(fvb, inv[ava]) >> 12), fva < 0 ? -x | 0 : x) : ((fvb << 12) / fva) | 0; }
        }
        if (geo) { a = (a + db) | 0; b = (b + da) | 0; } else { a = (a + da) | 0; b = (b + db) | 0; }
        out[o] = [a / f, b / f];
      }
    } else {
      const kk = k1 + bk2, m2 = (1 << bk2) - 1, one = kk < 15;
      for (; o < endInt; o++) {
        w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
        if (e !== 0) {
          if (one) { n = e >> 8; w = ((w << n) >>> 1) >>> (31 - kk); z1 = ((e & 15) << k1) | (w >>> bk2); z2 = (((e >> 4) & 15) << bk2) | (w & m2); p += n + kk; }
          else { p += e >> 8; z1 = ((e & 15) << k1) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1)); p += k1; z2 = (((e >> 4) & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2; }
        } else {
          x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k1, end); p += x + 1; x += 24; } else p += x + 1;
          y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k1 > 35 ? p - x + 11 - k1 : p + 12 - bk2, end); p += y + 1; y += 24; } else p += y + 1;
          z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k1); p += k1;
          z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
          if (x >= 6) { n = x - 4; if (n + k1 > 31) throw err(R, p - x - y - bk2 - 2 * k1 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k1 && (x >>> (32 - k1)))) throw err(R, y + bk2 > 35 ? p - y - k1 - 2 * bk2 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
          if (y >= 6) { n = y - 4; if (n + bk2 > 31) throw err(R, p - y - k1 - 2 * bk2 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (bk2 && (y >>> (32 - bk2)))) throw err(R, p, end); }
          z1 |= x << k1; z2 |= y << bk2;
        }
        const sw = nextV ? swV : swU, cs = nextV ? sV : sU, dM = (z1 >>> 1) ^ -(z1 & 1), ev = (z2 >>> 1) ^ -(z2 & 1);
        const dm = (((Math.imul(dM, cs) + 2048) >> 12) + ev) | 0;
        da = sw ? dm : dM; db = sw ? dM : dm;
        let wasU = nextV === 0;
        if (ev !== 0) {
          const osw = nextV ? swU : swV, os = nextV ? sU : sV, oerr = ((osw ? da : db) - ((Math.imul(osw ? db : da, os) + 2048) >> 12)) | 0;
          const st = (ev < 0 ? -ev : ev) <= (oerr < 0 ? -oerr : oerr); wasU = nextV ? !st : st;
        }
        nextV = wasU ? 1 : 0;
        const ada = da < 0 ? -da : da, adb = db < 0 ? -db : db;
        if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
          maxL1 = ada + adb;
          let ua = wasU ? da : db, ub = wasU ? db : -(((da << 12) / c2) | 0) | 0;
          while ((ua < 0 ? -ua : ua) >= 262144 || (ub < 0 ? -ub : ub) >= 262144) { ua >>= 1; ub >>= 1; }
          const fva = -((Math.imul(c2, ub) + 2048) >> 12) | 0, fvb = ua;
          const aua = ua < 0 ? -ua : ua, aub = ub < 0 ? -ub : ub;
          if (aub >= aua) { swU = 1; sU = aub === 0 ? 0 : aub < 512 ? ((x = Math.imul(ua, inv[aub]) >> 12), ub < 0 ? -x | 0 : x) : ((ua << 12) / ub) | 0; }
          else { swU = 0; sU = aua < 512 ? ((x = Math.imul(ub, inv[aua]) >> 12), ua < 0 ? -x | 0 : x) : ((ub << 12) / ua) | 0; }
          const ava = fva < 0 ? -fva : fva, avb = fvb < 0 ? -fvb : fvb;
          if (avb >= ava) { swV = 1; sV = avb === 0 ? 0 : avb < 512 ? ((x = Math.imul(fva, inv[avb]) >> 12), fvb < 0 ? -x | 0 : x) : ((fva << 12) / fvb) | 0; }
          else { swV = 0; sV = ava < 512 ? ((x = Math.imul(fvb, inv[ava]) >> 12), fva < 0 ? -x | 0 : x) : ((fvb << 12) / fva) | 0; }
        }
        if (geo) { a = (a + db) | 0; b = (b + da) | 0; } else { a = (a + da) | 0; b = (b + db) | 0; }
        out[o] = [a / f, b / f];
      }
    }

    if (o < stop) {
      let ea = 0, eb = 0;
      if (bk2 >= 0) {
        w = d.getInt32(p >> 3) << (p & 7); e = tj[w >>> 21];
        if (e !== 0) {
          p += e >> 8;
          z1 = ((e & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2;
          z2 = (((e >> 4) & 15) << bk2) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2)); p += bk2;
        } else {
          x = Math.clz32(w); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - bk2, end); p += x + 1; x += 24; } else p += x + 1;
          y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + bk2 > 35 ? p - x + 11 - bk2 : p + 12 - bk2, end); p += y + 1; y += 24; } else p += y + 1;
          z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
          z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - bk2); p += bk2;
          if (x >= 6) { n = x - 4; if (n + bk2 > 31) throw err(R, p - x - y - bk2 - 2 * bk2 + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (bk2 && (x >>> (32 - bk2)))) throw err(R, y + bk2 > 35 ? p - y - bk2 - 2 * bk2 + 35 - (31 - Math.clz32(x - 2)) : p, end); }
          if (y >= 6) { n = y - 4; if (n + bk2 > 31) throw err(R, p - y - bk2 - 2 * bk2 + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (bk2 && (y >>> (32 - bk2)))) throw err(R, p, end); }
          z1 |= x << bk2; z2 |= y << bk2;
        }
        ea = (z1 >>> 1) ^ -(z1 & 1); eb = (z2 >>> 1) ^ -(z2 & 1);
      }
      const sw = nextV ? swV : swU, cs = nextV ? sV : sU, pA = sw ? cs >> 4 : 256, pB = sw ? 256 : cs >> 4;
      const wB = ((c2 >> 4) * pB + 128) >> 8, denom = pA * pA + wB * pB, num = ((lat0 - (geo ? b : a)) | 0) * pA + ((lng0 - (geo ? a : b)) | 0) * wB;
      da = ((Math.trunc((num * pA) / denom) | 0) + ea) | 0; db = ((Math.trunc((num * pB) / denom) | 0) + eb) | 0;
      if (geo) { a = (a + db) | 0; b = (b + da) | 0; } else { a = (a + da) | 0; b = (b + db) | 0; }
      out[o++] = [a / f, b / f];
    }
  }
  RA = a; RB = b; RK1 = k1; RK2 = k2;
  return p;
}

// ---------------------------------------------------------------- slow decode (wide + Z/M, compact)

const take = (d, n) => { const v = bitsBig(d, SP, n); SP += n; return v; };
const unzigBig = (z) => (z % 2 ? -(z + 1) / 2 : z / 2);
function readSized(d) { const n = take(d, 6); if (n > 53) throw err(R, SP); const z = take(d, n); if (n && z < P2[n - 1]) throw err(NC, SP); return z; }
// The class is too large at its (max + 1)th zero, so that is where the
// refusal is found: checking for the end of the string first, a chunk at a
// time, made a run that reached it inside the string TRUNCATED. Only the
// first 25 bits of the shifted window are the string's, so z counts to 24.
function readUnaryBig(d, max) {
  const p = SP;
  for (let c = 0; ; c += 24, SP += 24) {
    if (SP > SEND) throw err(T);
    const z = Math.min(24, Math.clz32(d.getInt32(SP >> 3) << (SP & 7)));
    if (c + z > max) throw err(R, p + max + 1);
    if (z < 24) { SP += z + 1; return c + z; }
  }
}
function readQuotBig(d, c, k, maxBits) {
  let q = c;
  if (c >= 6) { const n = c - 4; if (n + k >= maxBits) throw err(R, SP); q = P2[n] + take(d, n) + 2; }
  if (q >= P2[maxBits - k]) throw err(R, SP);
  return q;
}
function readPairBig(d, k1, k2, maxBits) {
  const c1 = readUnaryBig(d, maxBits + 3 - k1), c2 = readUnaryBig(d, maxBits + 3 - k2), f1 = take(d, k1), f2 = take(d, k2);
  return [readQuotBig(d, c1, k1, maxBits) * P2[k1] + f1, readQuotBig(d, c2, k2, maxBits) * P2[k2] + f2];
}
function readSingleBig(d, k, maxBits) { const c = readUnaryBig(d, maxBits + 3 - k), f = take(d, k); return readQuotBig(d, c, k, maxBits) * P2[k] + f; }
function extraStep(x, v) { const nv = (XV[x] += v); if (!(nv >= -LIMIT && nv <= LIMIT)) throw err(R, SP); }
function slowPosition(d, prec) {
  if (!WIDE) readPositionFast(d, prec);
  else if (STARTED) {
    if (take(d, 1)) {
      const L = take(d, 6) + 1; if (L > 53) throw err(R, SP);
      const a = take(d, L), b = take(d, L); if (a < P2[L - 1] && b < P2[L - 1]) throw err(NC, SP);
      SLAT += unzigBig(a); SLNG += unzigBig(b);
    }
  } else {
    STARTED = 1; SLAT = unzigBig(readSized(d)); SLNG = unzigBig(readSized(d));
    if (Math.abs(SLAT) > 90 * POW[prec] || Math.abs(SLNG) > 180 * POW[prec]) BIG = 1; // no anchor code: wide was needed
  }
  if (WIDE && BIG === 0 && (SLAT < -2147483648 || SLAT > 2147483647 || SLNG < -2147483648 || SLNG > 2147483647)) BIG = 1;
  for (let x = 0; x < NX; x++) extraStep(x, unzigBig(readSized(d)));
}
// Keep this function small. The test for "wide was needed" was in here, and
// at 291 bytes of bytecode against 222 V8 stopped inlining it into slowPath:
// strings with Z decoded 2 to 3% slower on Node and Deno. The test is now
// where the position changes, in slowPosition and slowPath, and only made
// until it's known, which at precision 8 or more is from the header on.
//
// A position with Z or M is written at its final length, in a function of
// its own to keep this one small. It used to be [a, b] with Z and M pushed
// on, and an array that grows by push keeps room for 17 more numbers: 216
// bytes a position on V8, where 3 values written at once take 80 and 4
// take 88.
function slowPoint(geo, f) {
  if (WIDE && !(SLAT >= -LIMIT && SLAT <= LIMIT && SLNG >= -LIMIT && SLNG <= LIMIT)) throw err(R, SP);
  if (NX) return geo ? pointX(SLNG / f, SLAT / f) : pointX(SLAT / f, SLNG / f);
  return geo ? [SLNG / f, SLAT / f] : [SLAT / f, SLNG / f];
}
function pointX(a, b) { return NX === 1 ? [a, b, XV[0] / XF[0]] : [a, b, XV[0] / XF[0], XV[1] / XF[1]]; }
function slowPath(d, mode, m, closed, open, geo, f, prec) {
  const out = Array(m + closed <= RPT || (2 + NX) * m <= SEND - SP ? m + closed : RPT), wide = WIDE, maxBits = wide ? 53 : 32, maxVal = P2[maxBits] - 1;
  const isSplit = mode === 2 || mode === 3 || mode === 5, n = m - 1, ve = [0, 0];
  slowPosition(d, prec); out[0] = slowPoint(geo, f);
  const unsure = wide && BIG === 0; // wide, and nothing so far needed it
  let va = 0, vb = 0, sw = -1, s = 0, g = 0, pM = 0, maxL1 = 0, nextV = 1, da1 = 0, db1 = 0, swU = 0, sU = 0, swV = 0, sV = 0;
  const lat0 = SLAT, lng0 = SLNG, x0 = XV[0], x1 = XV[1], c2 = mode === 3 ? cos2Int(lat0, prec) : 0, c2s = c2 >> 4, closingK2 = mode === 3 && closed === 1 && m >= 4;

  for (let i = 0; i < n; i += BLOCK) {
    if (SP > SEND) throw err(T);
    const cnt = Math.min(BLOCK, n - i);
    let k1 = SK1, bk2 = SK2, mask = 0;
    if (!isSplit) {
      k1 = readParam(d, SP, SK1, wide ? 6 : 5, wide ? KWIDE : KMAX, -2); SK1 = k1 < 0 ? 0 : k1;
      if (k1 === -1) { mask = take(d, cnt); if (mask === 0) throw err(NC, SP); }
    } else {
      if (!(closingK2 && i === n - 1)) { k1 = readParam(d, SP, SK1, 5, KMAX, 0); SK1 = k1; }
      if (!(i === 0 && n === 1)) { bk2 = readParam(d, SP, SK2, 5, KMAX, -1); SK2 = bk2 < 0 ? 0 : bk2; }
    }
    for (let j = 0; j < cnt; j++) {
      const idx = i + j; let z1 = 0, z2 = 0, da = 0, db = 0;
      if (!isSplit) {
        if (k1 === -1) { if ((mask >>> (cnt - 1 - j)) & 1) { [z1, z2] = readPairBig(d, 0, 0, maxBits); if (z1 === 0) { if (z2 >= maxVal) throw err(R, SP); z2 += 1; } } }
        else if (k1 >= 0) [z1, z2] = readPairBig(d, k1, k1, maxBits);
        const ra = wide ? unzigBig(z1) : (z1 >>> 1) ^ -(z1 & 1), rb = wide ? unzigBig(z2) : (z2 >>> 1) ^ -(z2 & 1);
        da = mode ? (wide ? va + ra : (va + ra) | 0) : ra; db = mode ? (wide ? vb + rb : (vb + rb) | 0) : rb;
        if (mode === 1) { va = da; vb = db; }
        else if (mode === 4) { va = idx ? (wide ? Math.floor((va + da) / 2) : (va + da) >> 1) : da; vb = idx ? (wide ? Math.floor((vb + db) / 2) : (vb + db) >> 1) : db; }
        SLAT = wide ? SLAT + da : (SLAT + da) | 0; SLNG = wide ? SLNG + db : (SLNG + db) | 0;
      } else {
        const isCl = closingK2 && idx === n - 1;
        if (idx === 0) [z1, z2] = readPairBig(d, k1, k1, 32);
        else if (isCl) { if (bk2 >= 0) [z1, z2] = readPairBig(d, bk2, bk2, 32); }
        else if (bk2 < 0) z1 = readSingleBig(d, k1, 32);
        else [z1, z2] = readPairBig(d, k1, bk2, 32);
        if (idx === 0) {
          da = (z1 >>> 1) ^ -(z1 & 1); db = (z2 >>> 1) ^ -(z2 & 1);
          if (mode === 3) { da1 = da; db1 = db; setOrthoFrame(da, db, c2); swU = OF_SWU; sU = OF_SU; swV = OF_SWV; sV = OF_SV; maxL1 = Math.abs(da) + Math.abs(db); nextV = 1; }
          else { sw = Math.abs(db) >= Math.abs(da) ? -1 : 0; const dM = sw ? db : da, dm = sw ? da : db; s = dM ? divSlope(dm, dM) : 0; pM = dM; g = dM ? dM >> 31 : 0; }
        } else if (isCl) {
          const ea = (z1 >>> 1) ^ -(z1 & 1), eb = (z2 >>> 1) ^ -(z2 & 1);
          if (m === 4) { da = (ea - da1) | 0; db = (eb - db1) | 0; }
          else {
            const cw = nextV ? swV : swU, cs = nextV ? sV : sU, pA = cw ? cs >> 4 : 256, pB = cw ? 256 : cs >> 4;
            const wB = (c2s * pB + 128) >> 8, denom = pA * pA + wB * pB, num = ((lat0 - SLAT) | 0) * pA + ((lng0 - SLNG) | 0) * wB;
            da = ((Math.trunc((num * pA) / denom) | 0) + ea) | 0; db = ((Math.trunc((num * pB) / denom) | 0) + eb) | 0;
          }
        } else if (mode === 3) {
          const cw = nextV ? swV : swU, cs = nextV ? sV : sU, dM = (z1 >>> 1) ^ -(z1 & 1), ev = (z2 >>> 1) ^ -(z2 & 1);
          const dm = (((Math.imul(dM, cs) + 2048) >> 12) + ev) | 0; da = cw ? dm : dM; db = cw ? dM : dm;
          const ow = nextV ? swU : swV, os = nextV ? sU : sV, oerr = ((ow ? da : db) - ((Math.imul(ow ? db : da, os) + 2048) >> 12)) | 0;
          const wasU = nextV ? !(Math.abs(ev) <= Math.abs(oerr)) : (Math.abs(ev) <= Math.abs(oerr)); nextV = wasU ? 1 : 0;
          if (Math.abs(da) < 262144 && Math.abs(db) < 262144 && Math.abs(da) + Math.abs(db) > maxL1) {
            maxL1 = Math.abs(da) + Math.abs(db);
            if (wasU) setOrthoFrame(da, db, c2); else setOrthoFrame(db, -(((da << 12) / c2) | 0) | 0, c2);
            swU = OF_SWU; sU = OF_SU; swV = OF_SWV; sV = OF_SV;
          }
        } else {
          const dM = mode === 5 ? (pM + ((z1 >>> 1) ^ -(z1 & 1))) | 0 : ((((z1 & 7) === 7 ? ~(z1 >>> 3) : (z1 - (z1 >>> 3)) | 0) ^ g) - g) | 0;
          const ev = (z2 >>> 1) ^ -(z2 & 1), dm = (((Math.imul(dM, s) + 2048) >> 12) + ev) | 0;
          da = sw ? dm : dM; db = sw ? dM : dm; pM = dM;
          if (Math.abs(dm) > Math.abs(dM)) { sw = ~sw; s = divSlope(dM, dm); pM = dm; }
          else if (ev && dM) { let ds = divSlope(ev, dM); if (Math.abs(dM) < 4) ds >>= 1; s = (s + ds) | 0; }
          if (pM) g = pM >> 31;
        }
        // The steps of a split mode are 32-bit in a wide string too; only the sum is exact.
        if (wide) { SLAT += da; SLNG += db; } else { SLAT = (SLAT + da) | 0; SLNG = (SLNG + db) | 0; }
      }
      if (unsure && (SLAT < -2147483648 || SLAT > 2147483647 || SLNG < -2147483648 || SLNG > 2147483647)) BIG = 1;
      out[1 + idx] = slowPoint(geo, f);
    }
    for (let x = 0; x < NX; x++) {
      const ke = readParam(d, SP, XK[x], 6, KWIDE, -1); XK[x] = ke < 0 ? 0 : ke;
      for (let j = 0; j < cnt; j++) {
        const rv = unzigBig(ke < 0 ? 0 : readSingleBig(d, ke, 53)), dv = XP[x] ? ve[x] + rv : rv;
        ve[x] = dv; extraStep(x, dv); out[1 + i + j][2 + x] = XV[x] / XF[x];
      }
    }
  }
  if (open && m > 1 && SLAT === lat0 && SLNG === lng0 && (NX < 1 || XV[0] === x0) && (NX < 2 || XV[1] === x1)) throw err(NC, SP);
  if (closed) out[m] = out[0].slice();
  return out;
}

// ---------------------------------------------------------------- structure decode

// open: the path has a closed bit and it's 0. Such a path can't end on its
// first point: closed is how that's written (SPEC.md section 6).
function decodePath(d, mode, kind, geo, f, prec) {
  let p = SP, closed = kind === 2 ? 0 : 1, open = 0, lat0 = 0, lng0 = 0;
  if (p > SEND) throw err(T);
  if (kind === 0 || (kind === 1 && OPEN)) { closed = (d.getInt32(p >> 3) << (p & 7)) >>> 31; SP = p + 1; open = closed ^ 1; if (kind === 1 && open) OPENED = 1; }
  const m = readCount(d);
  if (m === 0) { if (SP > SEND) throw err(T); if (closed) throw err('EMPTY_CLOSED_PATH', SP); LOW++; return []; }
  const isSplit = mode === 2 || mode === 3 || mode === 5;
  if (m - 1 > (isSplit ? SEND - SP : 4 * (SEND - SP))) throw err(T);
  if (WIDE | NX) { STEPS += m - 1; if (m === 1) LOW++; return slowPath(d, mode, m, closed, open, geo, f, prec); }
  readPositionFast(d, prec);
  if (open) { lat0 = SLAT; lng0 = SLNG; }
  const out = Array(m + closed <= RPT || 2 * m <= SEND - SP ? m + closed : RPT), first = (out[0] = geo ? [SLNG / f, SLAT / f] : [SLAT / f, SLNG / f]);
  if (m > 1) {
    const a = geo ? SLNG : SLAT, b = geo ? SLAT : SLNG;
    if (mode < 2) { SP = bodyCoord(d, SP, SEND, out, 1, m, -mode, -geo, a, b, f, SK1); SK1 = RK1; }
    else if (mode === 4) { SP = bodyEma(d, SP, SEND, out, 1, m, -geo, a, b, f, SK1); SK1 = RK1; }
    else if (mode === 3) { SP = m === 4 && closed === 1 ? bodyOrtho4(d, SP, SEND, out, -geo, a, b, f, prec, SK1, SK2) : bodyOrtho(d, SP, SEND, out, 1, m, closed, -geo, a, b, f, prec, SK1, SK2); SK1 = RK1; SK2 = RK2; }
    else { SP = bodySlope(d, SP, SEND, out, 1, m, mode === 5 ? -1 : 0, -geo, a, b, f, SK1, SK2); SK1 = RK1; SK2 = RK2; }
    if (geo) { SLNG = RA; SLAT = RB; } else { SLAT = RA; SLNG = RB; }
    if (open && SLAT === lat0 && SLNG === lng0) throw err(NC, SP);
  } else LOW++;
  if (closed) out[m] = [first[0], first[1]];
  return out;
}
function decodePolygon(d, mode, f, prec) {
  const p = SP; let n = 1;
  if (p > SEND) throw err(T);
  SP = p + 1;
  if (d.getInt32(p >> 3) << (p & 7) >= 0) { n = readCount(d); if (n * 4 > SEND - SP) throw err(T); if (n === 1) throw err(NC, SP); if (n === 0) LOW++; }
  const rings = Array(n < RP ? n : RP);
  for (let i = 0; i < n; i++) rings[i] = decodePath(d, mode, 1, 1, f, prec);
  return rings;
}
function decodeBody(d, type, depth, f, prec) {
  let p = SP;
  if (p > SEND) throw err(T);
  if (type === 0) {
    SP = p + 1;
    if (d.getInt32(p >> 3) << (p & 7) >= 0) return { type: 'Point', coordinates: [] };
    if (WIDE | NX) { slowPosition(d, prec); return { type: 'Point', coordinates: slowPoint(1, f) }; }
    readPositionFast(d, prec);
    return { type: 'Point', coordinates: [SLNG / f, SLAT / f] };
  }
  if (type === 6) {
    if (depth >= MAX_DEPTH) throw err('TOO_DEEP');
    const n = readCount(d); if (n * 4 > SEND - SP) throw err(T);
    const geometries = Array(n < RP ? n : RP);
    for (let i = 0; i < n; i++) {
      p = SP; if (p > SEND) throw err(T);
      const t = (d.getInt32(p >> 3) << (p & 7)) >>> 29; if (t === 7) throw verErr();
      SP = p + 3; geometries[i] = decodeBody(d, t, depth + 1, f, prec);
    }
    return { type: 'GeometryCollection', geometries };
  }
  const mode = readMode(d), before = LOW;
  let coordinates, n = 1;
  if (type === 1) coordinates = decodePath(d, mode, 0, 1, f, prec);
  else if (type === 2) coordinates = decodePolygon(d, mode, f, prec);
  else if (type === 3) coordinates = decodePath(d, mode, 2, 1, f, prec);
  else {
    n = readCount(d); if (n * 4 > SEND - SP) throw err(T);
    coordinates = Array(n <= RP || 32 * n <= SEND - SP ? n : RP);
    if (type === 4) for (let i = 0; i < n; i++) coordinates[i] = decodePath(d, mode, 0, 1, f, prec);
    else for (let i = 0; i < n; i++) coordinates[i] = decodePolygon(d, mode, f, prec);
  }
  // A mode that predicted nothing must be 0 (SPEC.md section 4): the
  // geometry holds nothing, or everything it holds is without a step.
  if (mode !== 0 && (LOW !== before || n === 0) && LOW - before === held(type, coordinates, n)) throw err(NC, SP);
  return { type: TYPES[type], coordinates };
}
// How many paths a geometry holds, a polygon without a ring counting as one.
function held(type, c, n) {
  if (type === 2) return c.length || 1;
  if (type !== 5) return type === 4 ? n : 1;
  let u = 0;
  for (let i = 0; i < c.length; i++) u += c[i].length || 1;
  return u;
}

// The same three for a string that's counted against maxPositions (SPEC.md
// section 14). Every geometry and every polygon counts one where it begins,
// a Point's position one more, and a path counts when its count has been
// read and judged: one for itself and one for each of its positions, the
// closing one included. So a string that holds too much is refused at the
// count that says so, before anything is built for it.
//
// Each is its original with those counts and nothing else, line for line. A
// change to one belongs in the other: test/limits.test.js compares their
// text, and the fuzz test decodes every string both ways. pathCounted was a
// wrapper once, which read a path's count ahead and let decodePath read it
// again. A MultiPolygon of many small rings then decoded 2.5 to 4% slower on
// Node, so it's a copy too.
function pathCounted(d, mode, kind, geo, f, prec) {
  let p = SP, closed = kind === 2 ? 0 : 1, open = 0, lat0 = 0, lng0 = 0;
  if (p > SEND) throw err(T);
  if (kind === 0 || (kind === 1 && OPEN)) { closed = (d.getInt32(p >> 3) << (p & 7)) >>> 31; SP = p + 1; open = closed ^ 1; if (kind === 1 && open) OPENED = 1; }
  const m = readCount(d);
  if (m === 0) { if (SP > SEND) throw err(T); if (closed) throw err('EMPTY_CLOSED_PATH', SP); if (--LEFT < 0) throw over(1); LOW++; return []; }
  const isSplit = mode === 2 || mode === 3 || mode === 5;
  if (m - 1 > (isSplit ? SEND - SP : 4 * (SEND - SP))) throw err(T);
  if ((LEFT -= m + closed + 1) < 0) throw over(1);
  if (WIDE | NX) { STEPS += m - 1; if (m === 1) LOW++; return slowPath(d, mode, m, closed, open, geo, f, prec); }
  readPositionFast(d, prec);
  if (open) { lat0 = SLAT; lng0 = SLNG; }
  const out = Array(m + closed <= RPT || 2 * m <= SEND - SP ? m + closed : RPT), first = (out[0] = geo ? [SLNG / f, SLAT / f] : [SLAT / f, SLNG / f]);
  if (m > 1) {
    const a = geo ? SLNG : SLAT, b = geo ? SLAT : SLNG;
    if (mode < 2) { SP = bodyCoord(d, SP, SEND, out, 1, m, -mode, -geo, a, b, f, SK1); SK1 = RK1; }
    else if (mode === 4) { SP = bodyEma(d, SP, SEND, out, 1, m, -geo, a, b, f, SK1); SK1 = RK1; }
    else if (mode === 3) { SP = m === 4 && closed === 1 ? bodyOrtho4(d, SP, SEND, out, -geo, a, b, f, prec, SK1, SK2) : bodyOrtho(d, SP, SEND, out, 1, m, closed, -geo, a, b, f, prec, SK1, SK2); SK1 = RK1; SK2 = RK2; }
    else { SP = bodySlope(d, SP, SEND, out, 1, m, mode === 5 ? -1 : 0, -geo, a, b, f, SK1, SK2); SK1 = RK1; SK2 = RK2; }
    if (geo) { SLNG = RA; SLAT = RB; } else { SLAT = RA; SLNG = RB; }
    if (open && SLAT === lat0 && SLNG === lng0) throw err(NC, SP);
  } else LOW++;
  if (closed) out[m] = [first[0], first[1]];
  return out;
}
function polygonCounted(d, mode, f, prec) {
  const p = SP; let n = 1;
  if (p > SEND) throw err(T);
  if (--LEFT < 0) throw over(1);
  SP = p + 1;
  if (d.getInt32(p >> 3) << (p & 7) >= 0) { n = readCount(d); if (n * 4 > SEND - SP) throw err(T); if (n === 1) throw err(NC, SP); if (n === 0) LOW++; }
  const rings = Array(n < RP ? n : RP);
  for (let i = 0; i < n; i++) rings[i] = pathCounted(d, mode, 1, 1, f, prec);
  return rings;
}
function bodyCounted(d, type, depth, f, prec) {
  let p = SP;
  if (p > SEND) throw err(T);
  if (--LEFT < 0) throw over(1);
  if (type === 0) {
    SP = p + 1;
    if (d.getInt32(p >> 3) << (p & 7) >= 0) return { type: 'Point', coordinates: [] };
    if (--LEFT < 0) throw over(1); // its position
    if (WIDE | NX) { slowPosition(d, prec); return { type: 'Point', coordinates: slowPoint(1, f) }; }
    readPositionFast(d, prec);
    return { type: 'Point', coordinates: [SLNG / f, SLAT / f] };
  }
  if (type === 6) {
    if (depth >= MAX_DEPTH) throw err('TOO_DEEP');
    const n = readCount(d); if (n * 4 > SEND - SP) throw err(T);
    const geometries = Array(n < RP ? n : RP);
    for (let i = 0; i < n; i++) {
      p = SP; if (p > SEND) throw err(T);
      const t = (d.getInt32(p >> 3) << (p & 7)) >>> 29; if (t === 7) throw verErr();
      SP = p + 3; geometries[i] = bodyCounted(d, t, depth + 1, f, prec);
    }
    return { type: 'GeometryCollection', geometries };
  }
  const mode = readMode(d), before = LOW;
  let coordinates, n = 1;
  if (type === 1) coordinates = pathCounted(d, mode, 0, 1, f, prec);
  else if (type === 2) coordinates = polygonCounted(d, mode, f, prec);
  else if (type === 3) coordinates = pathCounted(d, mode, 2, 1, f, prec);
  else {
    n = readCount(d); if (n * 4 > SEND - SP) throw err(T);
    coordinates = Array(n <= RP || 32 * n <= SEND - SP ? n : RP);
    if (type === 4) for (let i = 0; i < n; i++) coordinates[i] = pathCounted(d, mode, 0, 1, f, prec);
    else for (let i = 0; i < n; i++) coordinates[i] = polygonCounted(d, mode, f, prec);
  }
  // A mode that predicted nothing must be 0 (SPEC.md section 4): the
  // geometry holds nothing, or everything it holds is without a step.
  if (mode !== 0 && (LOW !== before || n === 0) && LOW - before === held(type, coordinates, n)) throw err(NC, SP);
  return { type: TYPES[type], coordinates };
}

const T2_MAP = [0, 1, 2, 5], S2_MAP = [3, 4, 6], S3_MAP = [0, 3, 4, 5, 6];
// need: the caller requires a check, and a string without one is refused
// like one whose check fails.
// maxLength isn't judged here: the callers that can have one a string
// reaches judge it first, before anything of the string is read.
function decodeHeader(str, len, line, need) {
  if (len === 0) throw err(T);
  let d = len < CUT ? shortBytes(str, len, DV) : toBytes(str, len);
  const h = d.getInt32(0); WIDE = OPEN = NX = STARTED = OPTS = 0;
  let type = 0, prec = 5, p = 4;
  if (h >= 0) { type = T2_MAP[(h >>> 29) & 3]; prec = 5 + ((h >>> 28) & 1); }
  else if ((h & 0x40000000) === 0) {
    const s2 = (h >>> 28) & 3, p6 = (h >>> 27) & 1; p = 5;
    if (s2 < 3) { type = S2_MAP[s2]; prec = 5 + p6; } else { type = p6 ? 2 : 1; prec = 7; }
  } else if ((h & 0x20000000) === 0) {
    const s3 = (h >>> 26) & 7; if (s3 >= 5) throw verErr();
    type = S3_MAP[s3]; prec = 7; p = 6;
  } else {
    if (h & 0x10000000) throw verErr();
    // The extended header: all 17 bits before any is judged, and the check
    // before the rest, so a damaged header is CHECKSUM whatever it says.
    if (len < 3) throw err(T);
    type = (h >>> 25) & 7; prec = (h >>> 21) & 15; const o = (h >>> 15) & 63, check = o & 3; p = 17;
    OPTS = o; STEPS = BIG = OPENED = 0;
    if (check === 3) throw verErr();
    if (check) {
      const tail = check === 2 ? 6 : 2;
      if (len < 3 + tail) throw err(T);
      const at = (len - tail) * 6, crc = crc32c(str, len - tail);
      if (check === 2 ? bitsBig(d, at, 32) !== crc || bits32(d, at + 32, 4) : bits32(d, at, 12) !== crc >>> 20) throw err(CS);
      len -= tail; d = len < CUT ? shortBytes(str, len, DV) : toBytes(str, len);
    } else if (need) throw err(CS);
    if (type === 7 || (o & 12) === 4) throw verErr();
    WIDE = o >> 5; OPEN = (o >> 4) & 1;
    if (prec > 7) { if (!WIDE) throw err(BH); BIG = 1; }
    if (o === 0 && prec >= 5 && prec <= 7) throw err(NC);
    if (OPEN && (type < 2 || type === 3 || type === 4)) throw err(NC);
    if (o & 8) { XF[0] = POW[(d.getInt32(p >> 3) << (p & 7)) >>> 28]; XP[0] = (d.getInt32((p + 4) >> 3) << ((p + 4) & 7)) >>> 31; XV[0] = XK[0] = 0; NX = 1; p += 5; }
    if (o & 4) { XF[1] = POW[(d.getInt32(p >> 3) << (p & 7)) >>> 28]; XP[1] = (d.getInt32((p + 4) >> 3) << ((p + 4) & 7)) >>> 31; XV[1] = XK[1] = 0; NX = 2; p += 5; }
  }
  if (need && (OPTS & 3) === 0) throw err(CS);
  if (line && type !== 1) throw err('WRONG_TYPE');
  DD = d; PREC = prec; SP = p; SEND = len * 6; SK1 = KI[prec]; SK2 = 0;
  return type;
}
// The end of the body: an option the string didn't need is another spelling
// of it (SPEC.md section 13), then at most 5 zero bits.
function checkEnded(d) {
  const p = SP;
  if (p > SEND) throw err(T);
  if (OPTS !== 0 && ((WIDE && !BIG) || (OPEN && !OPENED) || (NX && (!STARTED || (STEPS === 0 && (XP[0] || (NX > 1 && XP[1]))))))) throw err(NC);
  if (SEND - p > 5 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);
}

// What decode, decodeLine and canonical take as options: nothing, or an
// object. Sets this call's caps and returns whether a check is required.
// 'short' is accepted for checksum so that one options object can go to
// encode and to decode; either kind of check satisfies the requirement.
const isCap = (v) => typeof v === 'number' && v >= 0 && (v === Infinity || Number.isInteger(v));
function decodeOptions(options) {
  if (options === null) return false;
  if (typeof options !== 'object') throw new TypeError('options must be an object');
  const l = options.maxLength, n = options.maxPositions, c = options.checksum;
  if ((l != null && !isCap(l)) || (n != null && !isCap(n))) throw new RangeError('maxLength and maxPositions must be integers from 0 up, or Infinity');
  if (c != null && c !== false && c !== true && c !== 'short') throw new RangeError("checksum must be true, false or 'short'");
  CAPL = l == null ? DEF_LEN : l < MAX_LEN ? l : MAX_LEN; CAPP = n == null ? DEF_POS : n;
  return c === true || c === 'short';
}
// decode and decodeLine with options, or without them for a string long
// enough to hold more than the default maxPositions. The caps hold for this
// call only. A string of at most maxPositions / 24 characters can't hold
// more than maxPositions (nothing holds more than 4 to a bit), so it's
// decoded without being counted. They are two functions so that a bundle
// with one of decode and decodeLine doesn't carry the other's decoder.
function decodeWith(str, len, options) {
  try {
    const need = options !== undefined && decodeOptions(options);
    if (len > CAPL) throw over(0);
    const type = decodeHeader(str, len, 0, need), d = DD;
    let g;
    if (len > CAPP / 24) { LEFT = CAPP; g = bodyCounted(d, type, 0, POW[PREC], PREC); } else g = decodeBody(d, type, 0, POW[PREC], PREC);
    checkEnded(d);
    return g;
  } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}
function lineWith(str, len, options) {
  try {
    const need = options !== undefined && decodeOptions(options);
    if (len > CAPL) throw over(0);
    decodeHeader(str, len, 1, need);
    const d = DD, counted = len > CAPP / 24;
    if (counted) { if (SP > SEND) throw err(T); LEFT = CAPP - 1; if (LEFT < 0) throw over(1); } // the line is a geometry, and counts one like any other
    const mode = readMode(d), before = LOW, line = counted ? pathCounted(d, mode, 0, 0, POW[PREC], PREC) : decodePath(d, mode, 0, 0, POW[PREC], PREC);
    if (mode !== 0 && LOW !== before) throw err(NC, SP);
    checkEnded(d);
    return line;
  } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}

export function decode(str, options) {
  if (typeof str !== 'string') throw new TypeError('Expected a string');
  const len = str.length;
  // Three kinds of call leave here for decodeWith: one with options, a string
  // of more than DEF_FREE characters, which could pass a default limit, and
  // the empty string, which decodeHeader refuses there. One test covers the
  // last two: (len - 1) >>> 0 turns a length of 0 into 2^32 - 1.
  //
  // How these lines are written matters to the engines more than it should.
  // Both inline this function into a caller's loop, and Points decode a
  // quarter to a third slower where they don't. V8 inlines up to 460 bytes
  // of bytecode, and this is 444. With the test below the Points and one of
  // its own for the empty string, Points were 23% slower on Node.
  // JavaScriptCore ranks the whole call tree before it inlines. With
  // `options !== undefined` in this test it left the function out, and
  // Points were 33% slower on Bun 1.4. With `options != null` it's in. null
  // means no options anyway (decodeOptions).
  if (options != null || (len - 1) >>> 0 >= DEF_FREE) return decodeWith(str, len, options);
  if (len <= 11) {
    const c0 = str.charCodeAt(0);
    if (c0 >= 65 && c0 <= 72) {
      const d = shortBytes(str, len, DV), h = d.getInt32(0), prec = 5 + ((h >>> 28) & 1), end = len * 6;
      if ((h & 0x08000000) === 0) { if (end > 10 || (h << 5) !== 0) throw err(TD); return { type: 'Point', coordinates: [] }; }
      const p = readTruncAnchor(d, 5, prec), f = POW[prec];
      if (p > end) throw err(T);
      if (end - p > 5 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);
      return { type: 'Point', coordinates: [SLNG / f, SLAT / f] };
    }
  }
  const type = decodeHeader(str, len, 0, false), d = DD, g = decodeBody(d, type, 0, POW[PREC], PREC);
  checkEnded(d);
  return g;
}

export function decodeLine(str, options) {
  if (typeof str !== 'string') throw new TypeError('Expected a string');
  const len = str.length;
  // Up to DEF_FREE characters nothing can pass a default cap. A longer
  // string's length is judged before it's turned into bytes, so that one
  // over the limit costs nothing and is LIMIT_EXCEEDED whatever its
  // characters are.
  if (options !== undefined || len > DEF_FREE) return lineWith(str, len, options);
  const d = len < CUT ? shortBytes(str, len, DV) : toBytes(str, len);
  const h = d.getInt32(0);
  // Any other header. This block is written out here and not a call to
  // lineWith, which does the same: as a call, short lines and rings decoded
  // 1 to 1.7% slower on Node, though the call is never made for them.
  if (len < 2 || (h >>> 29) !== 1) {
    decodeHeader(str, len, 1, false);
    const dd = DD, mode = readMode(dd), before = LOW;
    const line = decodePath(dd, mode, 0, 0, POW[PREC], PREC);
    if (mode !== 0 && LOW !== before) throw err(NC, SP);
    checkEnded(dd);
    return line;
  }
  const prec = 5 + ((h >>> 28) & 1), f = POW[prec], end = len * 6;
  let p = 6, mode = 0;
  const mb = (h >>> 24) & 15;
  if (mb < 8) mode = mb >> 2; else if (mb < 12) mode = 2; else if (mb < 14) { mode = 3; p = 7; } else { mode = 4 + (mb & 1); p = 8; }
  const closed = (h << p) >>> 31; p++;
  let w = h << p, z = Math.clz32(w), m = 0;
  if (z < 10) { m = ((w << z) >>> (28 - z)) - 8; p += 4 + (z << 1); } else { SP = p; SEND = end; m = readCount(d); p = SP; }
  // The bounds rule before the allocation: on JavaScriptCore, Array(n) for a
  // forged count of 134 million took 140 ms and the memory with it.
  if (m === 0) { if (closed) throw err('EMPTY_CLOSED_PATH', p, end); }
  else if (m - 1 > (mode === 2 || mode === 3 || mode === 5 ? end - p : 4 * (end - p))) throw err(T);
  const out = Array(m + closed <= RPT || 2 * m <= end - p ? m + closed : RPT);
  if (m > 0) {
    let lat = 0, lng = 0;
    if (prec === 5) {
      let v = (d.getInt32(p >> 3) << (p & 7)) >>> 8; p += 24;
      if (v >= 15554431) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 15554431; p++; }
      lat = v > 15500000 ? v - 24500001 : v - 6500000;
      v = (d.getInt32(p >> 3) << (p & 7)) >>> 7; p += 25;
      if (v >= 31108863) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 31108863; p++; }
      lng = v > 32000000 ? v - 50000001 : v - 14000000;
    } else if (prec === 6) {
      let v = (((d.getInt32(p >> 3) << (p & 7)) >>> 16) << 11) | ((d.getInt32((p + 16) >> 3) << ((p + 16) & 7)) >>> 21); p += 27;
      if (v >= 88435455) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 88435455; p++; }
      lat = v > 105000000 ? v - 195000001 : v - 15000000;
      v = (((d.getInt32(p >> 3) << (p & 7)) >>> 16) << 12) | ((d.getInt32((p + 16) >> 3) << ((p + 16) & 7)) >>> 20); p += 28;
      if (v >= 176870911) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 176870911; p++; }
      lng = v > 210000000 ? v - 390000001 : v - 30000000;
    } else { p = readTruncAnchor(d, p, prec); lat = SLAT; lng = SLNG; }
    out[0] = [lat / f, lng / f];
    if (m > 1) {
      let o = 1;
      if (m < 18 && mode < 2) {
        const tj = TJ, lin = -mode, p0 = p;
        let kw = d.getInt32(p >> 3) << (p & 7), k = KI[prec], e = Math.clz32(kw), n = 0, z1 = 0, z2 = 0, va = 0, vb = 0, a = lat, b = lng;
        if (e < 8) { p += e + 1; k = (k + ((e >>> 1) ^ -(e & 1))) | 0; }
        else { e = (kw << 8) >>> 27; n = e - k; k = e > KMAX || (n < 0 ? -2 * n - 1 : 2 * n) < 8 ? -9 : e; p += 13; }
        if (k >>> 0 <= KMAX) {
          const kk = k + k, mk = (1 << k) - 1, one = kk < 15;
          let x = 0, y = 0;
          for (; o < m; o++) {
            kw = d.getInt32(p >> 3) << (p & 7); e = tj[kw >>> 21];
            if (e !== 0) {
              if (one) {
                n = e >> 8; kw = ((kw << n) >>> 1) >>> (31 - kk);
                z1 = ((e & 15) << k) | (kw >>> k); z2 = (((e >> 4) & 15) << k) | (kw & mk); p += n + kk;
              } else {
                p += e >> 8;
                z1 = ((e & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k;
                z2 = (((e >> 4) & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k;
              }
            } else {
              x = Math.clz32(kw); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k, end); p += x + 1; x += 24; } else p += x + 1;
              y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k > 35 ? p - x + 11 - k : p + 12 - k, end); p += y + 1; y += 24; } else p += y + 1;
              z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
              z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
              if (x >= 6) { n = x - 4; if (n + k > 31) throw err(R, p - x - y - k - 2 * k + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k && (x >>> (32 - k)))) throw err(R, y + k > 35 ? p - y - k - 2 * k + 35 - (31 - Math.clz32(x - 2)) : p, end); }
              if (y >= 6) { n = y - 4; if (n + k > 31) throw err(R, p - y - k - 2 * k + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k && (y >>> (32 - k)))) throw err(R, p, end); }
              z1 |= x << k; z2 |= y << k;
            }
            va = ((va & lin) + ((z1 >>> 1) ^ -(z1 & 1))) | 0; vb = ((vb & lin) + ((z2 >>> 1) ^ -(z2 & 1))) | 0;
            a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f];
          }
          RA = a; RB = b;
        }
        if (o < m) { o = 1; p = p0; }
      }
      if (o < m) {
        if (mode < 2) p = bodyCoord(d, p, end, out, 1, m, -mode, 0, lat, lng, f, KI[prec]);
        else if (mode === 4) p = bodyEma(d, p, end, out, 1, m, 0, lat, lng, f, KI[prec]);
        else if (mode === 3) p = m === 4 && closed === 1 ? bodyOrtho4(d, p, end, out, 0, lat, lng, f, prec, KI[prec], 0) : bodyOrtho(d, p, end, out, 1, m, closed, 0, lat, lng, f, prec, KI[prec], 0);
        else p = bodySlope(d, p, end, out, 1, m, mode === 5 ? -1 : 0, 0, lat, lng, f, KI[prec], 0);
      }
      // An open line can't end on its first point: closed is how that's written.
      if (closed === 0 && RA === lat && RB === lng) throw err(NC, p, end);
    } else if (mode !== 0) throw err(NC, p, end); // a mode that predicted nothing must be 0
    if (closed) out[m] = [lat / f, lng / f];
  } else if (mode !== 0) throw err(NC, p, end);
  if (p > end) throw err(T);
  if (end - p > 5 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);
  return out;
}

// ---------------------------------------------------------------- encoder: branchless bit writer + hybrid toText

let OUT = null, ODV = null, WO = 0, WACC = 0, WN = 0;
// Set while an encoder writes a binary value (SPEC.md section 23): toText and
// addSum then give the bits as bytes, through it. The encoders are the same
// ones. It's a function and not a flag so that the code for values is named
// only by the exports that write them: with a flag, toText named it, and
// import { encode } alone grew by 282 bytes gzipped.
let BIN = null;
function outBuffer(size) { const b = BufferCtor ? BufferCtor.allocUnsafeSlow(size) : new Uint8Array(size); if (OUT) b.set(OUT.subarray(0, WO)); OUT = b; ODV = new DataView(b.buffer, b.byteOffset, size); }
function room(bytes) { if (WO + bytes + 8 > OUT.length) outBuffer(OUT.length * 2 + bytes); }
function put(n, v) { const nb = WN + n, acc = (WACC << n) | v; ODV.setInt32(WO, acc << (32 - nb)); WACC = acc; WO += nb >> 3; WN = nb & 7; }
function putBig(n, v) {
  if (n > 32) { const lo = v % 4294967296; putBig(n - 32, (v - lo) / 4294967296); v = lo; n = 32; }
  if (n > 16) { put(n - 16, v >>> 16); put(16, v & 65535); } else if (n > 0) put(n, v);
}
function putUnary(c) { for (; c > 23; c -= 24) put(24, 0); put(c + 1, 1); }
function putCount(n) { if (n > MAXN) throw new RangeError('Too many points'); const bits = 66 - 2 * Math.clz32((n >>> 3) + 1); if (bits < 25) put(bits, n + 8); else putBig(bits, n + 8); }
function putParam(k, pk, width) { const dz = k < pk ? 2 * (pk - k) - 1 : 2 * (k - pk); if (dz < 8) put(dz + 1, 1); else put(8 + width, k < 0 ? (width === 6 ? KWIDE : KMAX) - k : k); }
const MODE_LEN = [2, 2, 2, 3, 4, 4], MODE_VAL = [0, 1, 2, 6, 14, 15];

const C12 = /* @__PURE__ */ (() => {
  const t = new Uint16Array(4096), little = new Uint8Array(new Uint16Array([1]).buffer)[0];
  for (let v = 0; v < 4096; v++) { const a = ALPHABET.charCodeAt(v >> 6), b = ALPHABET.charCodeAt(v & 63); t[v] = little ? a | (b << 8) : (a << 8) | b; }
  return t;
})();
let T12 = null, TEXT_CUT = Infinity, CAT_BELOW = Infinity, LONG = 0, TXT = null, T16 = null;
const B64 = { alphabet: 'base64url', omitPadding: true };

function concatText(chars) {
  const t = T12 || (T12 = Array.from({ length: 4096 }, (_, v) => ALPHABET[v >> 6] + ALPHABET[v & 63])), dv = ODV, whole = chars >> 2;
  let s = '', i = 0, v = 0;
  for (; i < whole; i++) { v = dv.getInt32(i * 3) >>> 8; s += t[v >>> 12]; s += t[v & 4095]; }
  v = dv.getInt32(i * 3) >>> 8; i = chars & 3;
  if (i > 1) s += t[v >>> 12]; if (i & 1) s += ALPHABET[(v >>> (i === 1 ? 18 : 6)) & 63];
  return s;
}
function setupEncoder() {
  outBuffer(4096);
  const deno = !!globalThis.Deno, bun = !!globalThis.Bun, node = BufferCtor && !deno;
  for (let i = 0; i < 48; i++) OUT[i] = (i * 151 + 7) & 255;
  OUT[48] = OUT[49] = OUT[50] = OUT[51] = 0;
  const want = concatText(64), same = (mk) => { try { return mk() === want; } catch { return false; } };
  if (node && typeof OUT.base64urlSlice === 'function' && same(() => OUT.base64urlSlice(0, 48))) LONG = 1;
  else if (typeof OUT.toBase64 === 'function' && same(() => OUT.subarray(0, 48).toBase64(B64))) LONG = 2;
  if (LONG) TEXT_CUT = 96;
  if (LONG === 1 && typeof OUT.latin1Slice === 'function') {
    TXT = BufferCtor.allocUnsafeSlow(256); T16 = new Uint16Array(TXT.buffer, TXT.byteOffset, 128);
    WO = 48; CAT_BELOW = 0;
    if (same(() => toText())) { TEXT_CUT = bun ? 64 : 120; CAT_BELOW = bun ? 0 : 13; } else CAT_BELOW = Infinity;
    WO = 0;
  }
}
function toText() {
  if (BIN !== null) return BIN(null, 0);
  const b = OUT, total = WO * 8 + WN, chars = ((total + 5) / 6) | 0;
  let n = WO; if (WN) b[n++] = WACC << (8 - WN);
  b[n] = b[n + 1] = b[n + 2] = b[n + 3] = 0;
  let s;
  if (chars < TEXT_CUT) {
    if (chars < CAT_BELOW) s = concatText(chars);
    else {
      const t = T16, c = C12, dv = ODV;
      for (let i = 0, o = 0, v = 0; i < n; i += 3, o += 2) { v = dv.getInt32(i) >>> 8; t[o] = c[v >>> 12]; t[o + 1] = c[v & 4095]; }
      s = TXT.latin1Slice(0, chars);
    }
  } else { s = LONG === 1 ? b.base64urlSlice(0, n) : b.subarray(0, n).toBase64(B64); if (s.length > chars) s = s.slice(0, chars); }
  // A buffer that grew past KEEP goes back to a small one. Nothing is kept
  // from it: outBuffer copies the WO bytes written so far, and with WO left
  // at the length of a long string that copy didn't fit the small buffer.
  // Every encode whose output passed 4,096 bytes then threw a RangeError,
  // from the first one past KEEP (about 0.7 million characters) on.
  if (OUT.length > KEEP) { WO = 0; outBuffer(4096); }
  return s;
}
// kind 1: the 12 high bits of the CRC in 2 characters. 2: all 32 in 6.
function addSum(s, kind) {
  if (BIN !== null) return BIN(s, kind);
  const c = crc32c(s, s.length);
  s += ALPHABET[c >>> 26] + ALPHABET[(c >>> 20) & 63];
  return kind === 1 ? s : s + ALPHABET[(c >>> 14) & 63] + ALPHABET[(c >>> 8) & 63] + ALPHABET[(c >>> 2) & 63] + ALPHABET[(c << 4) & 63];
}
function putHeader(type, prec, o, zp, zpred, mp, mpred) {
  WO = WACC = WN = 0;
  if (!o && (prec === 5 || prec === 6)) {
    const p6 = prec - 5;
    if (type < 3) put(4, (type << 1) | p6); else if (type === 5) put(4, 6 | p6);
    else put(5, (type === 3 ? 16 : type === 4 ? 18 : 20) | p6);
  } else if (!o && prec === 7) {
    if (type === 1 || type === 2) put(5, 21 + type);
    else put(6, 48 | (type === 0 ? 0 : type === 3 ? 1 : type === 4 ? 2 : type === 5 ? 3 : 4));
  } else {
    put(17, (14 << 13) | (type << 10) | (prec << 6) | o);
    if (o & 8) put(5, (zp << 1) | zpred); if (o & 4) put(5, (mp << 1) | mpred);
  }
}
function putTruncAnchor(lat, lng, prec) {
  if (prec === 5) {
    let u = lat + 6500000; if (u < 0) u += 18000001;
    if (u < 15554431) put(24, u); else { u += 15554431; put(9, u >>> 16); put(16, u & 65535); }
    u = lng + 14000000; if (u < 0) u += 36000001;
    if (u < 31108863) { put(9, u >>> 16); put(16, u & 65535); } else { u += 31108863; put(10, u >>> 16); put(16, u & 65535); }
    return;
  }
  if (prec === 6) {
    let u = lat + 15000000; if (u < 0) u += 180000001;
    if (u < 88435455) { put(11, u >>> 16); put(16, u & 65535); } else { u += 88435455; put(12, u >>> 16); put(16, u & 65535); }
    u = lng + 30000000; if (u < 0) u += 360000001;
    if (u < 176870911) { put(12, u >>> 16); put(16, u & 65535); } else { u += 176870911; put(13, u >>> 16); put(16, u & 65535); }
    return;
  }
  for (let s = 0; s < 2; s++) {
    const idx = (s << 3) + prec, N = AN_N[idx], t = AN_T[idx], b = AN_B[idx];
    let u = (s ? lng : lat) + AN_O[idx]; if (u < 0) u += N; if (u >= N) u -= N;
    if (u < t) putBig(b, u); else putBig(b + 1, u + t);
  }
}

// ---------------------------------------------------------------- encoder: values, k selection & emit

const Z = /* @__PURE__ */ new Int32Array(192), ST = /* @__PURE__ */ new Int32Array(8), LS = /* @__PURE__ */ new Int32Array(6);
const QC6 = /* @__PURE__ */ Uint8Array.from({ length: 256 }, (_, q) => (q < 6 ? q : 2 * (31 - Math.clz32(q - 2)) + 4));
const INV_N = /* @__PURE__ */ Int32Array.from({ length: 33 }, (_, n) => (n ? Math.ceil(65536 / n) : 0));
const SEVENTH = 1 / 7;
// The fast encoders take a coordinate whose integer is within 32 bits:
// |x * 10^p| below this rounds to at most 2^31 - 1.
const I32H = 2147483647.5;
let QA = /* @__PURE__ */ new Int32Array(1024), QB = /* @__PURE__ */ new Int32Array(1024), QN = 0;
let PS = /* @__PURE__ */ new Int32Array(64), PM = /* @__PURE__ */ new Int32Array(64), PC = /* @__PURE__ */ new Int32Array(64), PN = 0;
let EOPEN = 0, ESTART = 0, ELAT = 0, ELNG = 0, EK1 = 0, EK2 = 0, PI = 0, KBITS = 0, READY = 0, OR_N1 = 0, OR_N2 = 0, OR_K1 = 0, OR_K2 = 0, OR_STEPS = 0;

function pairedValues(i, cnt, isFirst, withEma) {
  const qa = QA, qb = QB, z = Z, st = ST;
  let va = st[0], vb = st[1], ea = st[2], eb = st[3], pa = qa[i - 1], pb = qb[i - 1], l0 = 0, l1 = 0, l4 = 0;
  for (let j = 0; j < cnt; j++, i++) {
    const a = qa[i], b = qb[i], da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
    let x = (da << 1) ^ (da >> 31), y = (db << 1) ^ (db >> 31);
    z[j] = x; z[cnt + j] = y; l0 += 64 - Math.clz32(x) - Math.clz32(y);
    x = (da - va) | 0; y = (db - vb) | 0; va = da; vb = db;
    x = (x << 1) ^ (x >> 31); y = (y << 1) ^ (y >> 31);
    z[32 + j] = x; z[32 + cnt + j] = y; l1 += 64 - Math.clz32(x) - Math.clz32(y);
    if (withEma) {
      x = (da - ea) | 0; y = (db - eb) | 0;
      if (isFirst && j === 0) { ea = da; eb = db; } else { ea = (ea + da) >> 1; eb = (eb + db) >> 1; }
      x = (x << 1) ^ (x >> 31); y = (y << 1) ^ (y >> 31);
      z[64 + j] = x; z[64 + cnt + j] = y; l4 += 64 - Math.clz32(x) - Math.clz32(y);
    }
  }
  st[0] = va; st[1] = vb; st[2] = ea; st[3] = eb; LS[0] = l0; LS[1] = l1; LS[4] = l4;
}
function pairedOne(o, mode, i, cnt, isFirst) {
  const qa = QA, qb = QB, z = Z, st = ST, o2 = o + cnt;
  let va = st[0], vb = st[1], pa = qa[i - 1], pb = qb[i - 1], l = 0;
  if (mode === 4) {
    for (let j = 0; j < cnt; j++, i++) {
      const a = qa[i], b = qb[i], da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
      let x = (da - va) | 0, y = (db - vb) | 0;
      if (isFirst && j === 0) { va = da; vb = db; } else { va = (va + da) >> 1; vb = (vb + db) >> 1; }
      x = (x << 1) ^ (x >> 31); y = (y << 1) ^ (y >> 31);
      z[o + j] = x; z[o2 + j] = y; l += 64 - Math.clz32(x) - Math.clz32(y);
    }
  } else {
    const lin = -mode;
    for (let j = 0; j < cnt; j++, i++) {
      const a = qa[i], b = qb[i], da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
      let x = (da - (va & lin)) | 0, y = (db - (vb & lin)) | 0; va = da; vb = db;
      x = (x << 1) ^ (x >> 31); y = (y << 1) ^ (y >> 31);
      z[o + j] = x; z[o2 + j] = y; l += 64 - Math.clz32(x) - Math.clz32(y);
    }
  }
  st[0] = va; st[1] = vb; LS[mode] = l;
}
function slopeValues(i, cnt, isFirst) {
  const qa = QA, qb = QB, z = Z, st = ST, inv = INV;
  let sw = st[4], s = st[5], g = st[6], pM = st[7], pa = qa[i - 1], pb = qb[i - 1], l2 = 0, l5 = 0, lm = 0;
  for (let j = 0; j < cnt; j++, i++) {
    const a = qa[i], b = qb[i], da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
    if (isFirst && j === 0) {
      const x = (da << 1) ^ (da >> 31), y = (db << 1) ^ (db >> 31);
      z[96] = z[112] = x; z[128] = y;
      sw = Math.abs(db) >= Math.abs(da) ? -1 : 0; const dM = sw ? db : da, dm = sw ? da : db;
      s = divSlope(dm, dM); pM = dM; g = dM !== 0 ? (dM >> 31) : 0; continue;
    }
    const dM = sw ? db : da, dm = sw ? da : db, ev = (dm - ((Math.imul(dM, s) + 2048) >> 12)) | 0, ez = (ev << 1) ^ (ev >> 31);
    z[128 + j] = ez; lm += 32 - Math.clz32(ez);
    // Below -2^29 the fold is that of u + 2^32, which the decoder wraps back.
    const u = ((dM ^ g) - g) | 0, w = u >>> 0;
    const fz = u < -536870912 ? w + Math.floor(w / 7) : u < 0 ? (~u) * 8 + 7 : u + ((u * SEVENTH) | 0);
    z[96 + j] = fz; l2 += 32 - Math.clz32(fz);
    const lz = (((dM - pM) | 0) << 1) ^ (((dM - pM) | 0) >> 31);
    z[112 + j] = lz; l5 += 32 - Math.clz32(lz);
    pM = dM; const adm = dm < 0 ? -dm : dm, adM = dM < 0 ? -dM : dM;
    if (adm > adM) { sw = ~sw; s = adm < 512 ? ((adm ? Math.imul(dM, inv[adm]) >> 12 : 0) * (dm < 0 ? -1 : 1)) | 0 : ((dM << 12) / dm) | 0; pM = dm; }
    else if (ev !== 0 && dM !== 0) { let ds = adM < 512 ? ((Math.imul(ev, inv[adM]) >> 12) * (dM < 0 ? -1 : 1)) | 0 : ((ev << 12) / dM) | 0; if (adM < 4) ds >>= 1; s = (s + ds) | 0; }
    if (pM !== 0) g = pM >> 31;
  }
  st[4] = sw; st[5] = s; st[6] = g; st[7] = pM; LS[2] = l2; LS[5] = l5; LS[3] = lm;
}
let QB_K = 0;
function quickBits(off, n, len, isPaired, allowZero) {
  if (len === 0) { QB_K = isPaired ? -2 : allowZero ? -1 : 0; return isPaired ? 4 : allowZero ? 2 : n + 1; }
  const z = Z, qc = QC6, end = off + n;
  let k = (((len + (n >> 1)) * INV_N[n]) >> 16) - 1, ca = 0, cb = 0, q = 0;
  k = k < 0 ? 0 : k > KMAX - 1 ? KMAX - 1 : k;
  for (let i = off; i < end; i++) {
    q = z[i] >>> k; ca = (ca + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0;
    q >>>= 1; cb = (cb + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0;
  }
  if (cb + n < ca) { QB_K = k + 1; return n * (k + 2) + cb; }
  QB_K = k; return n * (k + 1) + ca;
}
function chooseK(off, n, pk, len, isPaired, allowZeroMinor, mf) {
  const z = Z, qc = QC6, end = off + n;
  if (len === 0) {
    const cK0 = (pk === 0 ? 1 : pk <= 4 ? 2 * pk : 13) + n, c2 = pk <= 2 ? 2 * (pk + 2) : 13, c1 = pk <= 3 ? 2 * (pk + 1) : 13;
    if (isPaired && c2 < cK0) { KBITS = c2; return -2; }
    if (allowZeroMinor && c1 < cK0) { KBITS = c1; return -1; }
    KBITS = cK0; return 0;
  }
  let best = 1e9, bk = 0, q = 0, ca = 0, cb = 0, all = 0, total = 0, v = 0;
  let k0 = (((len + (n >> 1)) * INV_N[n]) >> 16) - 1;
  k0 = k0 < 0 ? 0 : k0 > KMAX - 1 ? KMAX - 1 : k0;
  if (mf === 1) {
    for (let i = off; i < end; i++) {
      v = z[i]; q = v >>> k0; ca = (ca + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0;
      q >>>= 1; cb = (cb + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0;
    }
    q = k0 < pk ? 2 * (pk - k0) - 1 : 2 * (k0 - pk); ca += n * (k0 + 1) + (q < 8 ? q + 1 : 13);
    q = k0 + 1 < pk ? 2 * (pk - k0) - 3 : 2 * (k0 + 1 - pk); cb += n * (k0 + 2) + (q < 8 ? q + 1 : 13);
    if (cb < ca) { KBITS = cb; return k0 + 1; }
    KBITS = ca; return k0;
  } else {
    for (let i = off; i < end; i++) {
      v = z[i]; all |= v; total = (total + v) | 0;
      q = v >>> k0; ca = (ca + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0;
      q >>>= 1; cb = (cb + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0;
    }
    q = k0 < pk ? 2 * (pk - k0) - 1 : 2 * (k0 - pk); ca += n * (k0 + 1) + (q < 8 ? q + 1 : 13);
    q = k0 + 1 < pk ? 2 * (pk - k0) - 3 : 2 * (k0 + 1 - pk); cb += n * (k0 + 2) + (q < 8 ? q + 1 : 13);
    if (cb < ca) { best = cb; bk = k0 + 1; } else { best = ca; bk = k0; }
    if ((all >>> (k0 + 4)) !== 0) {
      let mean = total / n;
      if (all >>> 26) { for (mean = 0, v = off; v < end; v++) mean += z[v] >>> 0; mean /= n; }
      let kv = mean < 1 ? 0 : 31 - Math.clz32(mean); if (kv > KMAX) kv = KMAX;
      if (kv > k0 + 1) {
        q = kv < pk ? 2 * (pk - kv) - 1 : 2 * (kv - pk); cb = n * (kv + 1) + (q < 8 ? q + 1 : 13);
        for (let i = off; i < end && cb < best; i++) { q = z[i] >>> kv; cb = (cb + (q < 256 ? qc[q] : 2 * (31 - Math.clz32(q - 2)) + 4)) | 0; }
        if (cb < best) { best = cb; bk = kv; }
      }
    }
  }
  if (isPaired && pk <= 2 && len <= (n >> 2)) {
    const cnt = n >> 1; let cSp = 2 * (pk + 1) + cnt;
    for (let i = 0; i < cnt && cSp < best; i++) {
      const a = z[off + i] >>> 0, b = z[off + cnt + i] >>> 0;
      if ((a | b) === 0) continue;
      const b2 = a === 0 ? b - 1 : b;
      cSp += 2 + (a < 256 ? qc[a] : 2 * (31 - Math.clz32(a - 2)) + 4) + (b2 < 256 ? qc[b2] : 2 * (31 - Math.clz32(b2 - 2)) + 4);
    }
    if (cSp + 3 < best) { best = cSp; bk = -1; }
  }
  KBITS = best; return bk;
}
function putPairSlow(z1, z2, k1, k2) {
  const q1 = z1 >>> k1, q2 = z2 >>> k2;
  let c1 = q1, n1 = 0, e1 = 0, c2 = q2, n2 = 0, e2 = 0;
  if (q1 >= 6) { const v = q1 - 2; n1 = 31 - Math.clz32(v); c1 = n1 + 4; e1 = v - (1 << n1); }
  if (q2 >= 6) { const v = q2 - 2; n2 = 31 - Math.clz32(v); c2 = n2 + 4; e2 = v - (1 << n2); }
  putUnary(c1); putUnary(c2);
  if (k1) put(k1, z1 & ((1 << k1) - 1)); if (k2) put(k2, z2 & ((1 << k2) - 1));
  if (n1) putBig(n1, e1); if (n2) putBig(n2, e2);
}
function putSingleSlow(z, k) {
  const q = z >>> k; let c = q, n = 0, e = 0;
  if (q >= 6) { const v = q - 2; n = 31 - Math.clz32(v); c = n + 4; e = v - (1 << n); }
  putUnary(c); if (k) put(k, z & ((1 << k) - 1)); if (n) putBig(n, e);
}
function putPairFast(z1, z2, k1, k2) {
  const q1 = (z1 >>> k1) | 0, q2 = (z2 >>> k2) | 0;
  if ((q1 | q2) >>> 0 < 6) {
    const n = (q1 + q2 + 2) | 0, kk = k1 + k2;
    if (n + kk < 25) { put(n + kk, (((1 << (q2 + 1)) | 1) << kk) | ((z1 & ((1 << k1) - 1)) << k2) | (z2 & ((1 << k2) - 1))); return; }
  }
  putPairSlow(z1, z2, k1, k2);
}
function putBlockFast(o1, o2, cnt, k1, k2) {
  if (k1 === -2) return;
  const z = Z, dv = ODV; let acc = WACC, nb = WN, o = WO;
  if (k1 === -1) {
    let mask = 0; for (let j = 0; j < cnt; j++) mask = (mask << 1) | ((z[o1 + j] | z[o2 + j]) ? 1 : 0);
    nb += cnt; acc = (acc << cnt) | mask; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
    WACC = acc; WN = nb; WO = o;
    for (let j = 0; j < cnt; j++) { let a = z[o1 + j] >>> 0, b = z[o2 + j] >>> 0; if (a | b) putPairFast(a, a === 0 ? (b - 1) >>> 0 : b, 0, 0); }
    return;
  }
  if (k2 < 0) { for (let j = 0; j < cnt; j++) putSingleSlow(z[o1 + j], k1); return; }
  const kk = k1 + k2, m1 = (1 << k1) - 1, m2 = (1 << k2) - 1;
  for (let j = 0; j < cnt; j++) {
    const z1 = z[o1 + j], z2 = z[o2 + j], q1 = (z1 >>> k1) | 0, q2 = (z2 >>> k2) | 0;
    if ((q1 | q2) >>> 0 < 6) {
      let n = (q1 + q2 + 2) | 0;
      if (n + kk < 25) { n += kk; acc = (acc << n) | (((1 << (q2 + 1)) | 1) << kk) | ((z1 & m1) << k2) | (z2 & m2); }
      else {
        acc = (acc << n) | (1 << (q2 + 1)) | 1; nb += n; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
        acc = (acc << k1) | (z1 & m1); nb += k1; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
        acc = (acc << k2) | (z2 & m2); n = k2;
      }
      nb += n; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
    } else { WACC = acc; WN = nb; WO = o; putPairSlow(z1, z2, k1, k2); acc = WACC; nb = WN; o = WO; }
  }
  WACC = acc; WN = nb; WO = o;
}

// Mode 3 (ortho) residual builder + pricer/emitter (inlined ODV bit writer + m === 4 fast path!)
function emitOrthoBlock(cnt, i, n, closingK2, rk1, rk2) {
  const z = Z, dv = ODV;
  let acc = WACC, nb = WN, o = WO, p1 = 0, p2 = 0;
  const m1 = (1 << rk1) - 1, m2 = rk2 >= 0 ? (1 << rk2) - 1 : 0, kk12 = rk1 + rk2;
  for (let j = 0; j < cnt; j++) {
    const idx = i + j;
    let z1 = 0, z2 = 0, k1 = rk1, k2 = rk2, mk1 = m1, mk2 = m2, kk = kk12;
    if (idx === 0) { z1 = z[144 + p1++]; z2 = z[144 + p1++]; k2 = rk1; mk2 = m1; kk = rk1 + rk1; }
    else if (closingK2 && idx === n - 1) {
      if (rk2 < 0) { p2 += 2; continue; }
      z1 = z[162 + p2++]; z2 = z[162 + p2++]; k1 = rk2; mk1 = m2; kk = rk2 + rk2;
    } else if (rk2 < 0) {
      WACC = acc; WN = nb; WO = o; putSingleSlow(z[144 + p1++], rk1); p2++; acc = WACC; nb = WN; o = WO; continue;
    } else { z1 = z[144 + p1++]; z2 = z[162 + p2++]; }
    const q1 = (z1 >>> k1) | 0, q2 = (z2 >>> k2) | 0;
    if ((q1 | q2) >>> 0 < 6) {
      let b = (q1 + q2 + 2) | 0;
      if (b + kk < 25) { b += kk; acc = (acc << b) | (((1 << (q2 + 1)) | 1) << kk) | ((z1 & mk1) << k2) | (z2 & mk2); }
      else {
        acc = (acc << b) | (1 << (q2 + 1)) | 1; nb += b; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
        acc = (acc << k1) | (z1 & mk1); nb += k1; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
        acc = (acc << k2) | (z2 & mk2); b = k2;
      }
      nb += b; dv.setInt32(o, acc << (32 - nb)); o += nb >> 3; nb &= 7;
    } else { WACC = acc; WN = nb; WO = o; putPairSlow(z1, z2, k1, k2); acc = WACC; nb = WN; o = WO; }
  }
  WACC = acc; WN = nb; WO = o;
}
function orthoHope(at, m, prec) {
  const qa = QA, qb = QB, c2 = cos2Int(qa[at], prec) * (1 / 4096);
  const da1 = qa[at + 1] - qa[at], db1 = qb[at + 1] - qb[at];
  const da2 = qa[at + 2] - qa[at + 1], db2 = qb[at + 2] - qb[at + 1];
  if ((da1 | db1) === 0 || Math.abs(da1 * da2 + db1 * db2 * c2) <= Math.abs(da1 * db2 - db1 * da2) * 0.7) return true;
  if (m >= 5) {
    const da3 = qa[at + 3] - qa[at + 2], db3 = qb[at + 3] - qb[at + 2];
    if (Math.abs(da2 * da3 + db2 * db3 * c2) <= Math.abs(da2 * db3 - db2 * da3) * 0.7) return true;
  }
  return false;
}
function orthoPath(at, m, closed, prec, ck1, ck2, mf, emit, quickOnly, maxSteps) {
  const qa = QA, qb = QB, z = Z, n = m - 1, lat0 = qa[at], lng0 = qb[at], c2 = cos2Int(lat0, prec), c2s = c2 >> 4;
  // Ultra-fast path for 5-point building rectangles (m === 4, closed === 1): ZERO swU, oerr, maxL1, Math.trunc!
  if (m === 4 && closed === 1) {
    OR_STEPS = 3;
    const da1 = (qa[at + 1] - lat0) | 0, db1 = (qb[at + 1] - lng0) | 0;
    const da2 = (qa[at + 2] - qa[at + 1]) | 0, db2 = (qb[at + 2] - qb[at + 1]) | 0;
    const da3 = (qa[at + 3] - qa[at + 2]) | 0, db3 = (qb[at + 3] - qb[at + 2]) | 0;
    let ua = da1, ub = db1;
    while ((ua < 0 ? -ua : ua) >= 262144 || (ub < 0 ? -ub : ub) >= 262144) { ua >>= 1; ub >>= 1; }
    const fva = -((Math.imul(c2, ub) + 2048) >> 12) | 0, fvb = ua;
    const swV = (fvb < 0 ? -fvb : fvb) >= (fva < 0 ? -fva : fva) ? 1 : 0;
    const sV = swV ? divSlope(fva, fvb) : divSlope(fvb, fva);
    const dM = swV ? db2 : da2, dm = swV ? da2 : db2, ev = (dm - ((Math.imul(dM, sV) + 2048) >> 12)) | 0;
    const ea = (da3 + da1) | 0, eb = (db3 + db1) | 0;
    const z0a = (da1 << 1) ^ (da1 >> 31), z0b = (db1 << 1) ^ (db1 >> 31), z1a = (dM << 1) ^ (dM >> 31);
    const z1b = (ev << 1) ^ (ev >> 31), z2a = (ea << 1) ^ (ea >> 31), z2b = (eb << 1) ^ (eb >> 31);
    z[144] = z0a; z[145] = z0b; z[146] = z1a; z[162] = z1b; z[163] = z2a; z[164] = z2b;
    const l1 = 96 - Math.clz32(z0a) - Math.clz32(z0b) - Math.clz32(z1a), l2 = 96 - Math.clz32(z1b) - Math.clz32(z2a) - Math.clz32(z2b);
    if (quickOnly) return quickBits(144, 3, l1, false, false) + quickBits(162, 3, l2, false, true) + 2;
    const rk1 = chooseK(144, 3, ck1, l1, false, false, mf); let bits = KBITS;
    const rk2 = chooseK(162, 3, ck2, l2, false, true, mf); bits += KBITS;
    OR_N1 = 3; OR_N2 = 3; OR_K1 = rk1; OR_K2 = rk2; RK1 = rk1; RK2 = rk2 < 0 ? 0 : rk2;
    if (emit) { if (WO + 128 > OUT.length) room(128); putParam(rk1, ck1, 5); putParam(rk2, ck2, 5); emitOrthoBlock(3, 0, 3, true, rk1, rk2); }
    return bits;
  }
  const closingK2 = closed === 1 && m >= 4, lim = maxSteps < n ? maxSteps : n;
  let swU = 0, sU = 0, swV = 0, sV = 0, maxL1 = 0, nextV = 1, da1 = 0, db1 = 0, bits = 0, k1 = ck1, k2 = ck2;
  OR_STEPS = 0;
  for (let i = 0; i < lim; i += BLOCK) {
    const cnt = Math.min(BLOCK, n - i); OR_STEPS += cnt;
    let n1 = 0, n2 = 0, l1 = 0, l2 = 0;
    for (let j = 0; j < cnt; j++) {
      const idx = i + j, pi = at + 1 + idx, da = (qa[pi] - qa[pi - 1]) | 0, db = (qb[pi] - qb[pi - 1]) | 0;
      if (idx === 0) {
        const za = (da << 1) ^ (da >> 31), zb = (db << 1) ^ (db >> 31);
        z[144 + n1++] = za; z[144 + n1++] = zb; l1 += 64 - Math.clz32(za) - Math.clz32(zb);
        da1 = da; db1 = db; setOrthoFrame(da, db, c2); swU = OF_SWU; sU = OF_SU; swV = OF_SWV; sV = OF_SV;
        maxL1 = (da < 0 ? -da : da) + (db < 0 ? -db : db); nextV = 1;
      } else if (closingK2 && idx === n - 1) {
        const cw = nextV ? swV : swU, cs = nextV ? sV : sU, pA = cw ? cs >> 4 : 256, pB = cw ? 256 : cs >> 4;
        const wB = (c2s * pB + 128) >> 8, denom = pA * pA + wB * pB, num = ((lat0 - qa[pi - 1]) | 0) * pA + ((lng0 - qb[pi - 1]) | 0) * wB;
        const ea = (da - (Math.trunc((num * pA) / denom) | 0)) | 0, eb = (db - (Math.trunc((num * pB) / denom) | 0)) | 0;
        const za = (ea << 1) ^ (ea >> 31), zb = (eb << 1) ^ (eb >> 31);
        z[162 + n2++] = za; z[162 + n2++] = zb; l2 += 64 - Math.clz32(za) - Math.clz32(zb);
      } else {
        const cw = nextV ? swV : swU, cs = nextV ? sV : sU, dM = cw ? db : da, dm = cw ? da : db;
        const ev = (dm - ((Math.imul(dM, cs) + 2048) >> 12)) | 0, za = (dM << 1) ^ (dM >> 31), zb = (ev << 1) ^ (ev >> 31);
        z[144 + n1++] = za; z[162 + n2++] = zb; l1 += 32 - Math.clz32(za); l2 += 32 - Math.clz32(zb);
        let wasU = nextV === 0;
        if (ev !== 0) {
          const ow = nextV ? swU : swV, os = nextV ? sU : sV, oerr = ((ow ? da : db) - ((Math.imul(ow ? db : da, os) + 2048) >> 12)) | 0;
          const st = (ev < 0 ? -ev : ev) <= (oerr < 0 ? -oerr : oerr); wasU = nextV ? !st : st;
        }
        nextV = wasU ? 1 : 0;
        const ada = da < 0 ? -da : da, adb = db < 0 ? -db : db;
        if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
          maxL1 = ada + adb;
          if (wasU) setOrthoFrame(da, db, c2); else setOrthoFrame(db, -(((da << 12) / c2) | 0) | 0, c2);
          swU = OF_SWU; sU = OF_SU; swV = OF_SWV; sV = OF_SV;
        }
      }
    }
    if (quickOnly) {
      if (n1 > 0) bits += quickBits(144, n1, l1, false, false) + 1;
      if (n2 > 0) bits += quickBits(162, n2, l2, false, true) + 1;
    } else {
      let rk1 = k1, rk2 = k2;
      if (n1 > 0) { rk1 = chooseK(144, n1, k1, l1, false, false, mf); bits += KBITS; }
      if (n2 > 0) { rk2 = chooseK(162, n2, k2, l2, false, true, mf); bits += KBITS; }
      OR_N1 = n1; OR_N2 = n2; OR_K1 = rk1; OR_K2 = rk2;
      if (emit) {
        if (WO + 400 > OUT.length) room(400);
        if (n1 > 0) putParam(rk1, k1, 5); if (n2 > 0) putParam(rk2, k2, 5);
        emitOrthoBlock(cnt, i, n, closingK2, rk1, rk2);
      }
      if (n1 > 0) k1 = rk1; if (n2 > 0) k2 = rk2 < 0 ? 0 : rk2;
    }
  }
  RK1 = k1; RK2 = k2;
  return bits;
}

// ---------------------------------------------------------------- mode picker + slopeHope gate

let HM = 0, HL = 0, HR = 0;
function slopeHope(i, end, warm) {
  const qa = QA, qb = QB;
  let pa = qa[i - 1], pb = qb[i - 1], sa = 0, sb = 0, hm = 0, hl = 0, hr = 0;
  if (warm) { sa = pa - qa[i - 2]; sb = pb - qb[i - 2]; }
  for (; i < end; i++) {
    const da = qa[i] - pa, db = qb[i] - pb; pa += da; pb += db;
    let x = sa < 0 ? -sa : sa, y = sb < 0 ? -sb : sb, r = x > y ? x : y;
    x = da < 0 ? -da : da; y = db < 0 ? -db : db; if (y > x) { const c = x; x = y; y = c; }
    if (x > 0) hm += 33 - Math.clz32(x);
    if (x !== r) hl += 33 - Math.clz32(x > r ? x - r : r - x);
    if (r > 0) { const c = Math.abs(da * sb - db * sa); if (c > 0) { y = (c < 4294967296 ? 33 - Math.clz32(c) : 65 - Math.clz32(c / 4294967296)) - (32 - Math.clz32(r)); hr += y < 1 ? 1 : y; } }
    else if (y > 0) hr += 33 - Math.clz32(y);
    sa = da; sb = db;
  }
  HM += hm; HL += hl; HR += hr;
}

const SLOPE_MIN = 0.08, ORTHO_MIN = 0.05, EMA_MIN = 0.015, SAMPLE_MIN = 64, SAMPLE_MAX = 160, SLOPE_FROM = 4, HOPE = 0.06, HOPE1 = 0.08, CLEAR = 0.02;
let WIN = /* @__PURE__ */ new Int32Array(3 * 64);

function pickModeGeo(first, last, prec, favor) {
  const speed = favor === 'speed', mf = speed ? 1 : 0;
  let total = 0, hasClosed4 = false, nw = 0, pts = 0;
  READY = 0;
  for (let t = first; t < last; t++) {
    if (PM[t] > 1) total += PM[t] - 1;
    if (PC[t] && PM[t] >= 4 && PM[t] <= 64 && orthoHope(PS[t], PM[t], prec)) hasClosed4 = true;
  }
  if (total === 0) return 0;

  const sample = Math.max(SAMPLE_MIN, Math.min(SAMPLE_MAX, total >> 2));
  const need = 3 * (sample < total ? (sample >> 4) : last - first);
  if (need > WIN.length) WIN = new Int32Array(need + (need >> 1));
  const win = WIN;
  if (sample >= total) {
    for (let t = first; t < last; t++) if (PM[t] > 1) { win[nw++] = PS[t] + 1; win[nw++] = PS[t] + PM[t]; win[nw++] = 0; }
    pts = total;
  } else {
    const windows = sample >> 4;
    for (let w = 0, t = first, before = 0; w < windows; w++) {
      const g = Math.floor(((total - BLOCK) * w) / (windows - 1));
      for (; PM[t] < 2 || g >= before + PM[t] - 1; t++) if (PM[t] > 1) before += PM[t] - 1;
      const from = PS[t] + 1, at = from + g - before, end = PS[t] + PM[t], stop = at + BLOCK < end ? at + BLOCK : end;
      win[nw++] = at; win[nw++] = stop; win[nw++] = at > from ? 1 : 0; pts += stop - at;
    }
  }

  const one = last - first === 1 && PM[first] - 1 <= BLOCK, withEma = !speed && total >= 48;
  let c0 = 2, c1 = 2, c4 = 4, l0 = 0, l1 = 0;
  for (let w = 0; w < nw; w += 3) {
    const start = win[w], end = win[w + 1], inside = win[w + 2];
    ST[0] = ST[1] = ST[2] = ST[3] = 0;
    if (inside) pairedValues(start - 1, 1, false, withEma);
    for (let i = start; i < end; i += BLOCK) {
      const cnt = end - i < BLOCK ? end - i : BLOCK;
      pairedValues(i, cnt, !inside && i === start, withEma);
      if (one) { l0 = LS[0]; l1 = LS[1]; }
      else {
        c0 += quickBits(0, cnt << 1, LS[0], true, false) + 1;
        c1 += quickBits(32, cnt << 1, LS[1], true, false) + 1;
        if (withEma) c4 += quickBits(64, cnt << 1, LS[4], true, false) + 1;
      }
    }
  }
  let coord = 0, best = 0;
  if (one) {
    READY = 1; coord = l1 < l0 ? 1 : 0;
    if ((coord ? l0 - l1 : l1 - l0) > CLEAR * ((coord ? l1 : l0) + 3 * pts)) {
      if (speed || (!hasClosed4 && pts + 1 < SLOPE_FROM)) return coord;
      best = 2 + quickBits(coord << 5, pts << 1, coord ? l1 : l0, true, false) + 1;
    } else {
      c0 = 2 + quickBits(0, pts << 1, l0, true, false) + 1; c1 = 2 + quickBits(32, pts << 1, l1, true, false) + 1;
      coord = c1 < c0 ? 1 : 0; best = coord ? c1 : c0;
    }
  } else { best = c0; coord = 0; if (c1 < best) { best = c1; coord = 1; } if (withEma && c4 < best * (1 - EMA_MIN)) { best = c4; coord = 4; } }
  if (speed) return coord;

  let bestSplit = 1e9, splitMode = -1;
  if (hasClosed4) {
    const budget = 32;
    let co = 0, ok1 = EK1, ok2 = EK2, checked = 0;
    for (let t = first; t < last && checked < budget; t++) {
      if (PM[t] <= 1) continue;
      co += orthoPath(PS[t], PM[t], PC[t], prec, ok1, ok2, mf, false, true, budget - checked);
      ok1 = RK1; ok2 = RK2; checked += OR_STEPS;
      if (checked >= 16 && co * pts > best * checked) break;
    }
    if (checked > 0) { const sc = 3 + co * (pts / checked); if (sc < bestSplit) { bestSplit = sc; splitMode = 3; } }
  }

  if (pts + 1 >= SLOPE_FROM) {
    HM = HL = HR = 0;
    for (let w = 0; w < nw; w += 3) slopeHope(win[w], win[w + 1], win[w + 2]);
    if ((HL < HM ? HL : HM) + HR + 3 * pts < best * (1 - (one ? HOPE1 : HOPE))) {
      let c2 = 2, c5 = 4;
      for (let w = 0; w < nw; w += 3) {
        const start = win[w], end = win[w + 1], inside = win[w + 2];
        ST[4] = -1; ST[5] = ST[6] = ST[7] = 0;
        if (inside) slopeValues(start - 1, 1, false);
        for (let i = start; i < end; i += BLOCK) {
          const cnt = end - i < BLOCK ? end - i : BLOCK, firstBlk = !inside && i === start;
          slopeValues(i, cnt, firstBlk);
          if (firstBlk) {
            const z0a = Z[96], z0b = Z[128], l0ab = 64 - Math.clz32(z0a) - Math.clz32(z0b);
            Z[144] = z0a; Z[145] = z0b; for (let j = 1; j < cnt; j++) Z[145 + j] = Z[96 + j];
            c2 += quickBits(144, cnt + 1, LS[2] + l0ab, false, false) + 1;
            for (let j = 1; j < cnt; j++) Z[145 + j] = Z[112 + j];
            c5 += quickBits(144, cnt + 1, LS[5] + l0ab, false, false) + 1;
            if (cnt > 1) { const cm = quickBits(129, cnt - 1, LS[3], false, true) + 1; c2 += cm; c5 += cm; }
          } else {
            const cm = quickBits(128, cnt, LS[3], false, true) + 2;
            c2 += quickBits(96, cnt, LS[2], false, false) + cm; c5 += quickBits(112, cnt, LS[5], false, false) + cm;
          }
        }
      }
      if (c2 < bestSplit) { bestSplit = c2; splitMode = 2; }
      if (c5 < bestSplit) { bestSplit = c5; splitMode = 5; }
    }
  }
  const thresh = splitMode === 3 ? ORTHO_MIN : SLOPE_MIN;
  return splitMode >= 0 && bestSplit < best * (1 - thresh) ? splitMode : coord;
}

// ---------------------------------------------------------------- encoder: path/geometry emission

function growQ(n) { const a = new Int32Array(n + (n >> 1) + 64), b = new Int32Array(a.length); a.set(QA.subarray(0, QN)); b.set(QB.subarray(0, QN)); QA = a; QB = b; }
function addEntry(at, n, kind) {
  if (PN === PS.length) { const s = new Int32Array(PN * 2), m = new Int32Array(PN * 2), c = new Int32Array(PN * 2); s.set(PS); m.set(PM); c.set(PC); PS = s; PM = m; PC = c; }
  const closed = kind !== 2 && n > 1 && QA[at] === QA[at + n - 1] && QB[at] === QB[at + n - 1] ? 1 : 0;
  if (kind === 1 && !closed) EOPEN = 1;
  PS[PN] = at; PM[PN] = n - closed; PC[PN++] = closed;
}
function addPath(points, kind, la, lo, two, f) {
  if (!Array.isArray(points)) return false;
  const n = points.length, at = QN; if (at + n > QA.length) growQ(at + n);
  const qa = QA, qb = QB; let pt, x = 0, y = 0;
  try {
    for (let i = 0; i < n; i++) {
      pt = points[i]; x = pt[la]; y = pt[lo];
      if (typeof x !== 'number' || typeof y !== 'number' || (two && pt.length !== 2) || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return false;
      qa[at + i] = (x < 0 ? x - H : x + H) | 0; qb[at + i] = (y < 0 ? y - H : y + H) | 0;
    }
  } catch { return false; }
  QN = at + n; addEntry(at, n, kind); return true;
}
function collectGeo(g, depth, f) {
  if (g == null) return false;
  const c = g.coordinates;
  switch (g.type) {
    case 'Point': return Array.isArray(c) && (c.length === 0 || addPath([c], 2, 1, 0, true, f));
    case 'LineString': return addPath(c, 0, 1, 0, true, f);
    case 'MultiPoint': return addPath(c, 2, 1, 0, true, f);
    case 'MultiLineString': if (!Array.isArray(c)) return false; for (let i = 0; i < c.length; i++) if (!addPath(c[i], 0, 1, 0, true, f)) return false; return true;
    case 'Polygon': if (!Array.isArray(c)) return false; for (let i = 0; i < c.length; i++) if (!addPath(c[i], 1, 1, 0, true, f)) return false; return true;
    case 'MultiPolygon': if (!Array.isArray(c)) return false; for (let i = 0; i < c.length; i++) { const r = c[i]; if (!Array.isArray(r)) return false; for (let j = 0; j < r.length; j++) if (!addPath(r[j], 1, 1, 0, true, f)) return false; } return true;
    case 'GeometryCollection': { const l = g.geometries; if (depth >= MAX_DEPTH || !Array.isArray(l)) return false; for (let i = 0; i < l.length; i++) if (!collectGeo(l[i], depth + 1, f)) return false; return true; }
  }
  return false;
}

function putPathBlocks(at, m, closed, mode, prec, mf) {
  const end = at + m, z = Z;
  if (mode === 3) { orthoPath(at, m, closed, prec, EK1, EK2, mf, true, false, 1e9); EK1 = RK1; EK2 = RK2; READY = 0; return; }
  if (mode === 0 || mode === 1 || mode === 4) {
    const o1 = mode === 1 ? 32 : mode === 4 ? 64 : 0; let k1 = EK1;
    if (!READY) ST[0] = ST[1] = 0;
    for (let i = at + 1; i < end; i += BLOCK) {
      const cnt = end - i < BLOCK ? end - i : BLOCK;
      if (WO + 400 > OUT.length) room(400);
      if (!READY) pairedOne(o1, mode, i, cnt, i === at + 1);
      READY = 0;
      const k = chooseK(o1, cnt << 1, k1, LS[mode], true, false, mf);
      putParam(k, k1, 5); k1 = k < 0 ? 0 : k; putBlockFast(o1, o1 + cnt, cnt, k, k);
    }
    EK1 = k1; return;
  }
  const isLin = mode === 5, z1Off = isLin ? 112 : 96, stIdx = isLin ? 5 : 2;
  ST[4] = -1; ST[5] = ST[6] = ST[7] = 0; READY = 0;
  let k1 = EK1, k2 = EK2;
  for (let i = at + 1; i < end; i += BLOCK) {
    const cnt = end - i < BLOCK ? end - i : BLOCK, firstBlk = i === at + 1;
    if (WO + 400 > OUT.length) room(400);
    slopeValues(i, cnt, firstBlk);
    if (firstBlk) {
      const z0a = z[96], z0b = z[128], l0ab = 64 - Math.clz32(z0a) - Math.clz32(z0b);
      z[144] = z0a; z[145] = z0b; for (let j = 1; j < cnt; j++) z[145 + j] = z[z1Off + j];
      const rk1 = chooseK(144, cnt + 1, k1, LS[stIdx] + l0ab, false, false, mf);
      putParam(rk1, k1, 5); k1 = rk1;
      let rk2 = k2;
      if (cnt > 1) { rk2 = chooseK(129, cnt - 1, k2, LS[3], false, true, mf); putParam(rk2, k2, 5); k2 = rk2 < 0 ? 0 : rk2; }
      putPairFast(z0a, z0b, rk1, rk1);
      if (cnt > 1) putBlockFast(z1Off + 1, 129, cnt - 1, rk1, rk2);
    } else {
      const rk1 = chooseK(z1Off, cnt, k1, LS[stIdx], false, false, mf), rk2 = chooseK(128, cnt, k2, LS[3], false, true, mf);
      putParam(rk1, k1, 5); putParam(rk2, k2, 5); k1 = rk1; k2 = rk2 < 0 ? 0 : rk2;
      putBlockFast(z1Off, 128, cnt, rk1, rk2);
    }
  }
  EK1 = k1; EK2 = k2;
}
function putPositionFast(lat, lng, prec) {
  room(32);
  if (ESTART) {
    const a = (((lat - ELAT) << 1) ^ ((lat - ELAT) >> 31)) >>> 0, b = (((lng - ELNG) << 1) ^ ((lng - ELNG) >> 31)) >>> 0, L = 32 - Math.clz32(a | b);
    if (L === 0) return put(1, 0);
    put(6, 31 + L); putBig(L, a); putBig(L, b);
  } else { ESTART = 1; putTruncAnchor(lat, lng, prec); }
}
function putPathGeo(t, kind, mode, prec, mf) {
  const m = PM[t], at = PS[t]; room(64);
  if (kind === 0 || (kind === 1 && EOPEN)) put(1, PC[t]);
  putCount(m); if (m === 0) return;
  putPositionFast(QA[at], QB[at], prec);
  if (m > 1) putPathBlocks(at, m, PC[t], mode, prec, mf);
  ELAT = QA[at + m - 1]; ELNG = QB[at + m - 1];
}
function putRingsGeo(n, mode, prec, mf) {
  room(16); if (n === 1) put(1, 1); else { put(1, 0); putCount(n); }
  for (let i = 0; i < n; i++) putPathGeo(PI++, 1, mode, prec, mf);
}
function emitGeo(g, prec, favor) {
  const c = g.coordinates, mf = favor === 'speed' ? 1 : 0; room(32);
  switch (g.type) {
    case 'Point': if (c.length === 0) put(1, 0); else { const at = PS[PI++]; put(1, 1); putPositionFast(QA[at], QB[at], prec); ELAT = QA[at]; ELNG = QB[at]; } return;
    case 'GeometryCollection': { const l = g.geometries; putCount(l.length); for (let i = 0; i < l.length; i++) { room(8); put(3, TYPES.indexOf(l[i].type)); emitGeo(l[i], prec, favor); } return; }
    case 'LineString': case 'MultiPoint': { const md = PM[PI] > 1 ? pickModeGeo(PI, PI + 1, prec, favor) : 0; put(MODE_LEN[md], MODE_VAL[md]); putPathGeo(PI++, g.type === 'LineString' ? 0 : 2, md, prec, mf); return; }
    case 'MultiLineString': { const md = pickModeGeo(PI, PI + c.length, prec, favor); put(MODE_LEN[md], MODE_VAL[md]); putCount(c.length); for (let i = 0; i < c.length; i++) putPathGeo(PI++, 0, md, prec, mf); return; }
    case 'Polygon': { const md = pickModeGeo(PI, PI + c.length, prec, favor); put(MODE_LEN[md], MODE_VAL[md]); putRingsGeo(c.length, md, prec, mf); return; }
    default: { let rings = 0; for (let i = 0; i < c.length; i++) rings += c[i].length; const md = pickModeGeo(PI, PI + rings, prec, favor); put(MODE_LEN[md], MODE_VAL[md]); putCount(c.length); for (let i = 0; i < c.length; i++) putRingsGeo(c[i].length, md, prec, mf); }
  }
}

function shortEncode(points, ring, la, lo, two, prec, favor) {
  const n = points.length, f = POW[prec], z = Z, qa = QA, qb = QB, speed = favor === 'speed', mf = speed ? 1 : 0;
  let pt, x = 0, y = 0, lat = 0, lng = 0, m = n, cnt = 0, mode = 0, l0 = 0, l1 = 0, hm = 0, hl = 0, hr = 0, slope = false;
  try {
    pt = points[0]; x = pt[la]; y = pt[lo];
    if (typeof x !== 'number' || typeof y !== 'number' || (two && pt.length !== 2) || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
    lat = (x < 0 ? x - H : x + H) | 0; lng = (y < 0 ? y - H : y + H) | 0;
    if (!(lat >= -90 * f && lat <= 90 * f && lng >= -180 * f && lng <= 180 * f)) return null;
    if (n > 1) {
      pt = points[n - 1]; x = pt[la]; y = pt[lo];
      if (typeof x !== 'number' || typeof y !== 'number' || (two && pt.length !== 2) || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
      if (((x < 0 ? x - H : x + H) | 0) === lat && ((y < 0 ? y - H : y + H) | 0) === lng) m = n - 1;
    }
    if (ring && m === n) return null;
    if (m > 17) return null;
    cnt = m - 1; slope = !speed && !ring && m >= SLOPE_FROM && !(m <= 5 && m < n);
    let pa = lat, pb = lng, va = 0, vb = 0, a = 0, b = 0, da = 0, db = 0, r = 0, t = 0;
    qa[0] = lat; qb[0] = lng;
    for (let i = 1, j = 0; i < m; i++, j++) {
      pt = points[i]; x = pt[la]; y = pt[lo];
      if (typeof x !== 'number' || typeof y !== 'number' || (two && pt.length !== 2) || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
      a = (x < 0 ? x - H : x + H) | 0; b = (y < 0 ? y - H : y + H) | 0;
      qa[i] = a; qb[i] = b; da = (a - pa) | 0; db = (b - pb) | 0; pa = a; pb = b;
      a = (da << 1) ^ (da >> 31); b = (db << 1) ^ (db >> 31);
      z[j] = a; z[cnt + j] = b; l0 += 64 - Math.clz32(a) - Math.clz32(b);
      a = ((da - va) << 1) ^ ((da - va) >> 31); b = ((db - vb) << 1) ^ ((db - vb) >> 31);
      z[32 + j] = a; z[32 + cnt + j] = b; l1 += 64 - Math.clz32(a) - Math.clz32(b);
      if (slope) {
        a = da < 0 ? -da : da; b = db < 0 ? -db : db; if (b > a) { t = a; a = b; b = t; }
        if (a > 0) hm += 33 - Math.clz32(a);
        r = va < 0 ? -va : va; t = vb < 0 ? -vb : vb; if (t > r) r = t;
        if (a !== r) hl += 33 - Math.clz32(a > r ? a - r : r - a);
        if (r > 0) { x = Math.abs(da * vb - db * va); if (x > 0) { t = (x < 4294967296 ? 33 - Math.clz32(x) : 65 - Math.clz32(x / 4294967296)) - (32 - Math.clz32(r)); hr += t < 1 ? 1 : t; } }
        else if (b > 0) hr += 33 - Math.clz32(b);
      }
      va = da; vb = db;
    }
  } catch { return null; }

  const closed = n - m;
  let k1 = KI[prec], k2 = 0, best = 0, orthoReady = false, knownK = -9, sk2 = 0, sk5 = 0, skm = 0;
  if (cnt > 1) {
    mode = l1 < l0 ? 1 : 0;
    const needOrtho = !speed && closed === 1 && m >= 4 && (m === 4 || orthoHope(0, m, prec));
    if ((mode ? l0 - l1 : l1 - l0) > CLEAR * ((mode ? l1 : l0) + 3 * cnt)) {
      if (slope || needOrtho) { best = 2 + quickBits(mode << 5, cnt << 1, mode ? l1 : l0, true, false) + 1; knownK = QB_K; }
    } else {
      const c0 = 2 + quickBits(0, cnt << 1, l0, true, false) + 1, k0q = QB_K;
      const c1 = 2 + quickBits(32, cnt << 1, l1, true, false) + 1, k1q = QB_K;
      if (c1 < c0) { mode = 1; best = c1; knownK = k1q; } else { mode = 0; best = c0; knownK = k0q; }
    }
    let bestSplit = 1e9, sm = -1;
    if (needOrtho) {
      const co = 3 + orthoPath(0, m, 1, prec, k1, 0, 1, false, false, 1e9);
      if (co < bestSplit) { bestSplit = co; sm = 3; orthoReady = true; }
    }
    if (slope && !(sm === 3 && bestSplit < best * 0.94) && (hl < hm ? hl : hm) + hr + 3 * cnt < best * (1 - HOPE1)) {
      ST[4] = -1; ST[5] = ST[6] = ST[7] = 0;
      slopeValues(1, cnt, true);
      const z0a = z[96], z0b = z[128], l0ab = 64 - Math.clz32(z0a) - Math.clz32(z0b);
      z[144] = z0a; z[145] = z0b; for (let j = 1; j < cnt; j++) z[145 + j] = z[96 + j];
      const cm = quickBits(129, cnt - 1, LS[3], false, true) + 1; skm = QB_K;
      const c2 = 2 + quickBits(144, cnt + 1, LS[2] + l0ab, false, false) + 1 + cm; sk2 = QB_K;
      for (let j = 1; j < cnt; j++) z[145 + j] = z[112 + j];
      const c5 = 4 + quickBits(144, cnt + 1, LS[5] + l0ab, false, false) + 1 + cm; sk5 = QB_K;
      orthoReady = false;
      if (c2 < bestSplit) { bestSplit = c2; sm = 2; }
      if (c5 < bestSplit) { bestSplit = c5; sm = 5; }
    }
    if (sm >= 0 && bestSplit < best * (1 - (sm === 3 ? ORTHO_MIN : SLOPE_MIN))) mode = sm;
  }

  if (prec < 7) {
    WO = WACC = WN = 0;
    const ml = MODE_LEN[mode], cl = m < 8 ? 4 : 6;
    put(5 + ml + cl, ((((((((ring ? 2 : 1) << 1) | (prec - 5)) << ml) | MODE_VAL[mode]) << 1) | (ring ? 1 : closed)) << cl) | (m + 8));
  } else {
    putHeader(ring ? 2 : 1, prec, 0, 0, 0, 0, 0);
    put(MODE_LEN[mode], MODE_VAL[mode]);
    put(1, ring ? 1 : closed);
    putCount(m);
  }
  putTruncAnchor(lat, lng, prec);
  if (cnt > 0) {
    if (mode < 2) {
      const o1 = mode << 5, ml = mode ? l1 : l0;
      const k = knownK >= 0 && ml > 0 ? knownK : chooseK(o1, cnt << 1, k1, ml, true, false, mf);
      putParam(k, k1, 5); putBlockFast(o1, o1 + cnt, cnt, k, k);
    } else if (mode === 3) {
      if (orthoReady) {
        if (OR_N1 > 0) putParam(OR_K1, k1, 5); if (OR_N2 > 0) putParam(OR_K2, 0, 5);
        emitOrthoBlock(cnt, 0, cnt, true, OR_K1, OR_K2);
      } else orthoPath(0, m, 1, prec, k1, 0, 1, true, false, 1e9);
    } else {
      const isLin = mode === 5, z1Off = isLin ? 112 : 96;
      const rk1 = isLin ? sk5 : sk2, rk2 = LS[3] === 0 ? -1 : skm;
      putParam(rk1, k1, 5); putParam(rk2, k2, 5);
      putPairFast(z[96], z[128], rk1, rk1); putBlockFast(z1Off + 1, 129, cnt - 1, rk1, rk2);
    }
  }
  return toText();
}

// Fused 1-pass streaming line encoder for lines > 161 points (ZERO QA/QB allocation/pass!)
function streamEncodeLine(points, la, lo, prec, favor) {
  const n = points.length, f = POW[prec], speed = favor === 'speed', mf = speed ? 1 : 0;
  let pt, x = 0, y = 0, lat0 = 0, lng0 = 0, m = n;
  try {
    pt = points[0]; x = pt[la]; y = pt[lo];
    if (typeof x !== 'number' || typeof y !== 'number' || pt.length !== 2 || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
    lat0 = (x < 0 ? x - H : x + H) | 0; lng0 = (y < 0 ? y - H : y + H) | 0;
    if (!(lat0 >= -90 * f && lat0 <= 90 * f && lng0 >= -180 * f && lng0 <= 180 * f)) return null;
    pt = points[n - 1]; x = pt[la]; y = pt[lo];
    if (typeof x !== 'number' || typeof y !== 'number' || pt.length !== 2 || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
    if (((x < 0 ? x - H : x + H) | 0) === lat0 && ((y < 0 ? y - H : y + H) | 0) === lng0) m = n - 1;
  } catch { return null; }
  if (m <= 64) return null;

  // Sample 4..10 windows of 16 steps directly from points[] into QA[0..199], QB[0..199]
  const total = m - 1, windows = Math.max(4, Math.min(10, total >> 6)), qa = QA, qb = QB, z = Z, inv = INV;
  let c0 = 2, c1 = 2, c4 = 4, nw = 0, pts = 0, q = 0;
  const win = WIN;
  try {
    for (let w = 0; w < windows; w++) {
      const g = Math.floor(((total - BLOCK) * w) / (windows - 1));
      const at = 1 + g, stop = at + BLOCK, inside = at > 1 ? 1 : 0;
      const from = inside ? at - 2 : 0;
      const qStart = q;
      for (let i = from; i < stop; i++) {
        pt = points[i]; x = pt[la]; y = pt[lo];
        if (typeof x !== 'number' || typeof y !== 'number' || pt.length !== 2 || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
        qa[q] = (x < 0 ? x - H : x + H) | 0; qb[q++] = (y < 0 ? y - H : y + H) | 0;
      }
      const wStart = qStart + (inside ? 2 : 1);
      win[nw++] = wStart; win[nw++] = q; win[nw++] = inside; pts += BLOCK;
      ST[0] = ST[1] = ST[2] = ST[3] = 0;
      if (inside) pairedValues(wStart - 1, 1, false, !speed);
      pairedValues(wStart, BLOCK, !inside, !speed);
      c0 += quickBits(0, 32, LS[0], true, false) + 1;
      c1 += quickBits(32, 32, LS[1], true, false) + 1;
      if (!speed) c4 += quickBits(64, 32, LS[4], true, false) + 1;
    }
  } catch { return null; }

  let mode = 0, best = c0;
  if (c1 < best) { best = c1; mode = 1; }
  if (!speed && c4 < best * (1 - EMA_MIN)) { best = c4; mode = 4; }
  if (!speed) {
    HM = HL = HR = 0;
    for (let w = 0; w < nw; w += 3) slopeHope(win[w], win[w + 1], win[w + 2]);
    if ((HL < HM ? HL : HM) + HR + 3 * pts < best * (1 - HOPE)) {
      let c2 = 2, c5 = 4;
      for (let w = 0; w < nw; w += 3) {
        const start = win[w], inside = win[w + 2];
        ST[4] = -1; ST[5] = ST[6] = ST[7] = 0;
        if (inside) slopeValues(start - 1, 1, false);
        slopeValues(start, BLOCK, !inside);
        if (!inside) {
          const z0a = z[96], z0b = z[128], l0ab = 64 - Math.clz32(z0a) - Math.clz32(z0b);
          z[144] = z0a; z[145] = z0b; for (let j = 1; j < BLOCK; j++) z[145 + j] = z[96 + j];
          const cm = quickBits(129, 15, LS[3], false, true) + 1;
          c2 += quickBits(144, 17, LS[2] + l0ab, false, false) + 1 + cm;
          for (let j = 1; j < BLOCK; j++) z[145 + j] = z[112 + j];
          c5 += quickBits(144, 17, LS[5] + l0ab, false, false) + 1 + cm;
        } else {
          const cm = quickBits(128, BLOCK, LS[3], false, true) + 2;
          c2 += quickBits(96, BLOCK, LS[2], false, false) + cm;
          c5 += quickBits(112, BLOCK, LS[5], false, false) + cm;
        }
      }
      const sm = c5 < c2 ? 5 : 2, sb = c5 < c2 ? c5 : c2;
      if (sb < best * (1 - SLOPE_MIN)) mode = sm;
    }
  }

  // Emit header, mode, closed, count, anchor, then stream ALL points in 1 fused pass!
  putHeader(1, prec, 0, 0, 0, 0, 0);
  put(MODE_LEN[mode], MODE_VAL[mode]);
  put(1, n - m);
  putCount(m);
  putTruncAnchor(lat0, lng0, prec);

  let pa = lat0, pb = lng0, va = 0, vb = 0, k1 = KI[prec], k2 = 0;
  try {
    if (mode === 0 || mode === 1 || mode === 4) {
      const lin = mode === 1 ? -1 : 0, isEma = mode === 4;
      for (let i = 1; i < m; i += BLOCK) {
        const cnt = m - i < BLOCK ? m - i : BLOCK;
        if (WO + 400 > OUT.length) room(400);
        let len = 0;
        if (isEma) {
          for (let j = 0, idx = i; j < cnt; j++, idx++) {
            pt = points[idx]; x = pt[la]; y = pt[lo];
            if (typeof x !== 'number' || typeof y !== 'number' || pt.length !== 2 || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
            const a = (x < 0 ? x - H : x + H) | 0, b = (y < 0 ? y - H : y + H) | 0;
            const da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
            let ra = (da - va) | 0, rb = (db - vb) | 0;
            if (idx === 1) { va = da; vb = db; } else { va = (va + da) >> 1; vb = (vb + db) >> 1; }
            ra = (ra << 1) ^ (ra >> 31); rb = (rb << 1) ^ (rb >> 31);
            z[j] = ra; z[cnt + j] = rb; len += 64 - Math.clz32(ra) - Math.clz32(rb);
          }
        } else {
          for (let j = 0, idx = i; j < cnt; j++, idx++) {
            pt = points[idx]; x = pt[la]; y = pt[lo];
            if (typeof x !== 'number' || typeof y !== 'number' || pt.length !== 2 || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
            const a = (x < 0 ? x - H : x + H) | 0, b = (y < 0 ? y - H : y + H) | 0;
            const da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
            let ra = (da - (va & lin)) | 0, rb = (db - (vb & lin)) | 0; va = da; vb = db;
            ra = (ra << 1) ^ (ra >> 31); rb = (rb << 1) ^ (rb >> 31);
            z[j] = ra; z[cnt + j] = rb; len += 64 - Math.clz32(ra) - Math.clz32(rb);
          }
        }
        const rk = chooseK(0, cnt << 1, k1, len, true, false, mf);
        putParam(rk, k1, 5); k1 = rk < 0 ? 0 : rk; putBlockFast(0, cnt, cnt, rk, rk);
      }
    } else {
      const isLin = mode === 5;
      let sw = -1, s = 0, g = 0, pM = 0;
      for (let i = 1; i < m; i += BLOCK) {
        const cnt = m - i < BLOCK ? m - i : BLOCK, firstBlk = i === 1;
        if (WO + 400 > OUT.length) room(400);
        let l1 = 0, l2 = 0, z0a = 0, z0b = 0;
        for (let j = 0, idx = i; j < cnt; j++, idx++) {
          pt = points[idx]; x = pt[la]; y = pt[lo];
          if (typeof x !== 'number' || typeof y !== 'number' || pt.length !== 2 || !(Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H)) return null;
          const a = (x < 0 ? x - H : x + H) | 0, b = (y < 0 ? y - H : y + H) | 0;
          const da = (a - pa) | 0, db = (b - pb) | 0; pa = a; pb = b;
          if (idx === 1) {
            z0a = (da << 1) ^ (da >> 31); z0b = (db << 1) ^ (db >> 31);
            z[144] = z0a; z[145] = z0b; l1 += 64 - Math.clz32(z0a) - Math.clz32(z0b);
            sw = (db < 0 ? -db : db) >= (da < 0 ? -da : da) ? -1 : 0;
            const dM = sw ? db : da, dm = sw ? da : db;
            s = divSlope(dm, dM); pM = dM; g = dM !== 0 ? (dM >> 31) : 0;
            continue;
          }
          const dM = sw ? db : da, dm = sw ? da : db, ev = (dm - ((Math.imul(dM, s) + 2048) >> 12)) | 0, ez = (ev << 1) ^ (ev >> 31);
          z[128 + j] = ez; l2 += 32 - Math.clz32(ez);
          let mz;
          if (isLin) { const d = (dM - pM) | 0; mz = (d << 1) ^ (d >> 31); }
          else { const u = ((dM ^ g) - g) | 0; if (u < -536870912) return null; mz = u < 0 ? (~u) * 8 + 7 : u + ((u * SEVENTH) | 0); }
          if (firstBlk) z[145 + j] = mz; else z[96 + j] = mz;
          l1 += 32 - Math.clz32(mz);
          pM = dM; const adm = dm < 0 ? -dm : dm, adM = dM < 0 ? -dM : dM;
          if (adm > adM) {
            sw = ~sw;
            if (adm < 512) { const qv = Math.imul(dM, inv[adm]) >> 12, sg = dm >> 31; s = ((qv ^ sg) - sg) | 0; }
            else s = ((dM << 12) / dm) | 0;
            pM = dm;
          } else {
            let ds;
            if (adM < 512) { const qv = Math.imul(ev, inv[adM]) >> 12, sg = dM >> 31; ds = ((qv ^ sg) - sg) | 0; if (adM < 4) ds >>= 1; }
            else ds = ((ev << 12) / dM) | 0;
            s = (s + ds) | 0;
          }
          if (pM !== 0) g = pM >> 31;
        }
        if (firstBlk) {
          const rk1 = chooseK(144, cnt + 1, k1, l1, false, false, mf);
          const rk2 = chooseK(129, cnt - 1, k2, l2, false, true, mf);
          putParam(rk1, k1, 5); putParam(rk2, k2, 5); k1 = rk1; k2 = rk2 < 0 ? 0 : rk2;
          putPairFast(z0a, z0b, rk1, rk1);
          putBlockFast(146, 129, cnt - 1, rk1, rk2);
        } else {
          const rk1 = chooseK(96, cnt, k1, l1, false, false, mf);
          const rk2 = chooseK(128, cnt, k2, l2, false, true, mf);
          putParam(rk1, k1, 5); putParam(rk2, k2, 5); k1 = rk1; k2 = rk2 < 0 ? 0 : rk2;
          putBlockFast(96, 128, cnt, rk1, rk2);
        }
      }
    }
  } catch { return null; }
  return toText();
}

// The default and favor: 'speed' encoders for a string that's ordinary and
// 2D. Null when it isn't: the canonical encoder below writes it. check is 0,
// 1 (2 characters) or 2 (6).
function fastEncodeGeo(g, prec, check, favor, isLine, la, lo) {
  const f = POW[prec], mf = favor === 'speed' ? 1 : 0;
  QN = PN = PI = EOPEN = ESTART = READY = 0;
  if (!(isLine ? addPath(g, 0, la, lo, true, f) : collectGeo(g, 0, f))) return null;
  if (QN > 0 && !(QA[0] >= -90 * f && QA[0] <= 90 * f && QB[0] >= -180 * f && QB[0] <= 180 * f)) return null;
  putHeader(isLine ? 1 : TYPES.indexOf(g.type), prec, (EOPEN << 4) | check, 0, 0, 0, 0);
  EK1 = KI[prec]; EK2 = 0;
  if (isLine) { const md = PM[0] > 1 ? pickModeGeo(0, 1, prec, favor) : 0; put(MODE_LEN[md], MODE_VAL[md]); putPathGeo(0, 0, md, prec, mf); }
  else emitGeo(g, prec, favor);
  const s = toText(); if (QA.length > (KEEP >> 2)) { QA = new Int32Array(1024); QB = new Int32Array(1024); }
  return check ? addSum(s, check) : s;
}

// ---------------------------------------------------------------- canonical encoder (SPEC.md section 16.4)
//
// The encoder the format defines, and what favor: 'size' means. It also
// writes every string the fast paths above don't: wide ones and ones with Z
// or M. For each geometry it costs every mode exactly, block by block with
// the carried parameters, and for each block every parameter; a tie goes to
// the lowest. Integers only, so every implementation writes the same string.

const bitLenBig = (x) => (x <= 0 ? 0 : x < 4294967296 ? 32 - Math.clz32(x) : 64 - Math.clz32(x / 4294967296));
const zigBig = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
const costBig = (z, k) => { const q = k < 32 && z < 4294967296 ? z >>> k : Math.floor(z / P2[k]); return q < 6 ? q + 1 + k : 2 * (bitLenBig(q - 2) - 1) + 5 + k; };
// The parameter of a block of n values after pk, and its bits in KBITS.
// kind 0: a paired block (every z1, then every z2), which can be -2 (all
// zero) or -1 (sparse). kind 1: k1. kind 2: k2 or an extra coordinate, which
// can be -1 (all zero).
//
// The choice is the cheapest of every parameter, and the lowest of those that
// cost the same. Not every one is costed, though. A value of bit length L
// takes at least k + 1 bits at k, and at least 2L - k - 1, so with s the sum
// of the bit lengths a block of n values takes more than n(k + 1) and more
// than 2s - n(k + 1). Once one parameter near s / n is costed, those two
// bounds rule out most of the others. This made favor: 'size' 2.3 times
// faster on building polygons and 3.6 times on country outlines, for the
// same strings.
function bestKBig(v, n, pk, kMax, far, kind) {
  let best = Infinity, bk = 0, c = 0, dz = 0, s = 0;
  for (let i = 0; i < n; i++) s += bitLenBig(v[i]);
  if (s === 0) { if (kind !== 1) { bk = kind ? -1 : -2; dz = 2 * (pk - bk) - 1; best = dz < 8 ? dz + 1 : far; } }
  else if (kind === 0) {
    const cnt = n >> 1; dz = 2 * pk + 1; c = (dz < 8 ? dz + 1 : far) + cnt;
    for (let i = 0; i < cnt; i++) { const a = v[i], b = v[cnt + i]; if (a !== 0 || b !== 0) c += costBig(a, 0) + costBig(a === 0 ? b - 1 : b, 0); }
    best = c; bk = -1;
  }
  let kg = (s / n) | 0; if (kg > kMax) kg = kMax;
  dz = kg < pk ? 2 * (pk - kg) - 1 : 2 * (kg - pk); let cg = dz < 8 ? dz + 1 : far;
  for (let i = 0; i < n; i++) cg += costBig(v[i], kg);
  // kg or a parameter below it takes this over: nothing from here on is
  // accepted unless it costs less than best.
  if (cg < best) best = cg + 1;
  for (let k = 0; k <= kMax; k++) {
    const low = n * (k + 1);
    if (low + 1 >= best) break;
    if (2 * s - low + 1 >= best) continue;
    if (k === kg) c = cg;
    else {
      dz = k < pk ? 2 * (pk - k) - 1 : 2 * (k - pk); c = dz < 8 ? dz + 1 : far;
      for (let i = 0; i < n && c < best; i++) c += costBig(v[i], k);
    }
    if (c < best) { best = c; bk = k; }
  }
  KBITS = best; return bk;
}
function putSized(z) { const n = bitLenBig(z); put(6, n); if (n) putBig(n, z); }
// Rice-T6 (SPEC.md section 8): one value, or a pair with its two codes, two
// remainders and two tails in that order.
function putRice(z1, z2, k1, k2, pair) {
  room(48);
  const q1 = k1 < 32 && z1 < 4294967296 ? z1 >>> k1 : Math.floor(z1 / P2[k1]), n1 = q1 >= 6 ? bitLenBig(q1 - 2) - 1 : 0;
  let q2 = 0, n2 = 0;
  putUnary(q1 < 6 ? q1 : n1 + 4);
  if (pair) { q2 = k2 < 32 && z2 < 4294967296 ? z2 >>> k2 : Math.floor(z2 / P2[k2]); n2 = q2 >= 6 ? bitLenBig(q2 - 2) - 1 : 0; putUnary(q2 < 6 ? q2 : n2 + 4); }
  if (k1) putBig(k1, z1 - q1 * P2[k1]);
  if (pair && k2) putBig(k2, z2 - q2 * P2[k2]);
  if (n1) putBig(n1, q1 - 2 - P2[n1]);
  if (n2) putBig(n2, q2 - 2 - P2[n2]);
}

// Every position of the geometry as integers, in the order they're written,
// and the values of one path under one mode.
let CA = /* @__PURE__ */ new Float64Array(256), CB = /* @__PURE__ */ new Float64Array(256), CE0 = /* @__PURE__ */ new Float64Array(256), CE1 = /* @__PURE__ */ new Float64Array(256);
let R1 = /* @__PURE__ */ new Float64Array(256), R2 = /* @__PURE__ */ new Float64Array(256);
const BV = /* @__PURE__ */ new Float64Array(34), BW = /* @__PURE__ */ new Float64Array(34);
function growC() { const g = (a) => { const b = new Float64Array(a.length * 2); b.set(a); return b; }; CA = g(CA); CB = g(CB); CE0 = g(CE0); CE1 = g(CE1); }

function canonEncode(g, prec, zp, mp, check, isLine) {
  const f = POW[prec], f0 = POW[zp], f1 = POW[mp], paths = [], la = isLine ? 0 : 1, lo = 1 - la;
  let dims = 0, big = 0, open = 0, cn = 0, longest = 0;
  const quant = (x, sc) => {
    const v = x * sc; if (typeof x !== 'number' || !Number.isFinite(v)) throw new RangeError('Invalid coordinate');
    const r = v < 0 ? -Math.round(-v) : Math.round(v); if (!(r >= -LIMIT && r <= LIMIT)) throw new RangeError('Coordinate too large');
    return r + 0;
  };
  const pos = (c) => {
    if (c == null || !(c.length >= 2 && c.length <= 4)) throw new TypeError('Invalid position');
    if (dims && dims !== c.length) throw new TypeError('Dimension mismatch');
    dims = c.length; if (cn === CA.length) growC();
    const a = quant(c[la], f), b = quant(c[lo], f); CA[cn] = a; CB[cn] = b;
    if (a < -2147483648 || a > 2147483647 || b < -2147483648 || b > 2147483647) big = 1;
    if (dims > 2) { CE0[cn] = quant(c[2], f0); if (dims > 3) CE1[cn] = quant(c[3], f1); }
    return cn++;
  };
  const list = (v) => { if (!Array.isArray(v)) throw new TypeError('Expected array'); return v; };
  // kind 0: a line, 1: a ring, 2: the points of a MultiPoint. A line or ring
  // whose last position repeats its first is closed, and the repeat isn't written.
  const path = (coords, kind) => {
    const at = cn, n = coords.length; for (let i = 0; i < n; i++) pos(coords[i]);
    const e = cn - 1, closed = kind !== 2 && n > 1 && CA[at] === CA[e] && CB[at] === CB[e] && (dims < 3 || CE0[at] === CE0[e]) && (dims < 4 || CE1[at] === CE1[e]) ? 1 : 0;
    if (kind === 1 && !closed) open = 1;
    if (n > longest) longest = n;
    paths.push({ kind, at, closed, m: n - closed });
  };
  const prep = (node, depth) => {
    const type = TYPES.indexOf(node == null ? node : node.type);
    if (type < 0) throw new TypeError('Invalid geometry');
    if (type === 6) { if (depth >= MAX_DEPTH) throw new RangeError('Depth exceeded'); return { type, members: list(node.geometries).map((m) => prep(m, depth + 1)) }; }
    const c = list(node.coordinates);
    if (type === 0) return { type, at: c.length ? pos(c) : -1 };
    const from = paths.length; let polys = null;
    if (type === 1 || type === 3) path(c, type === 1 ? 0 : 2);
    else if (type === 4) for (let i = 0; i < c.length; i++) path(list(c[i]), 0);
    else {
      polys = [];
      for (const rings of type === 2 ? [c] : c) { list(rings); for (let i = 0; i < rings.length; i++) path(list(rings[i]), 1); polys.push(rings.length); }
    }
    return { type, from, to: paths.length, polys };
  };
  let tree;
  if (isLine) { if (g == null || !(g.length >= 0)) throw new TypeError('Expected array of points'); path(g, 0); tree = { type: 1, from: 0, to: 1, polys: null }; }
  else tree = prep(g, 0);

  // Wide when the string can't be ordinary: the precision, an integer
  // outside 32 bits, or a first position with no anchor code.
  const nx = dims > 2 ? dims - 2 : 0, wide = prec > 7 || big || (cn > 0 && (Math.abs(CA[0]) > 90 * f || Math.abs(CB[0]) > 180 * f)) ? 1 : 0;
  const kMax = wide ? KWIDE : KMAX, width = wide ? 6 : 5, far = 8 + width, xpred = [0, 0];
  if (R1.length < longest) { R1 = new Float64Array(longest + (longest >> 1)); R2 = new Float64Array(R1.length); }
  // An extra coordinate takes second differences when their bit lengths add up to less.
  for (let d = 0; d < nx; d++) {
    const E = d ? CE1 : CE0; let c0 = 0, c1 = 0, fits = 1;
    for (const p of paths) {
      let pv = 0;
      for (let i = p.at + 1, e = p.at + p.m; i < e; i++) { const dv = E[i] - E[i - 1], z = zigBig(dv - pv); c0 += bitLenBig(zigBig(dv)); c1 += bitLenBig(z); if (z >= P2[53]) fits = 0; pv = dv; }
    }
    xpred[d] = fits && c1 < c0 ? 1 : 0;
  }

  // The values `mode` writes for the steps of path p, into R1 and R2. False
  // when it can't: a value of 2^53 or more in a wide string, or, for a split
  // mode in a wide string, a step outside 32 bits.
  const resid = (p, mode) => {
    const at = p.at, m = p.m, r1 = R1, r2 = R2, a = CA, b = CB;
    if (mode < 2 || mode === 4) {
      let va = 0, vb = 0;
      for (let i = 1; i < m; i++) {
        let da = a[at + i] - a[at + i - 1], db = b[at + i] - b[at + i - 1], ra = 0, rb = 0;
        if (wide) {
          ra = mode ? da - va : da; rb = mode ? db - vb : db;
          if (mode === 1) { va = da; vb = db; } else if (mode === 4) { va = i === 1 ? da : Math.floor((va + da) / 2); vb = i === 1 ? db : Math.floor((vb + db) / 2); }
          ra = zigBig(ra); rb = zigBig(rb); if (ra >= P2[53] || rb >= P2[53]) return false;
        } else {
          da |= 0; db |= 0; ra = mode ? (da - va) | 0 : da; rb = mode ? (db - vb) | 0 : db;
          if (mode === 1) { va = da; vb = db; } else if (mode === 4) { va = i === 1 ? da : (va + da) >> 1; vb = i === 1 ? db : (vb + db) >> 1; }
          ra = ((ra << 1) ^ (ra >> 31)) >>> 0; rb = ((rb << 1) ^ (rb >> 31)) >>> 0;
        }
        r1[i - 1] = ra; r2[i - 1] = rb;
      }
      return true;
    }
    const lat0 = a[at], lng0 = b[at], c2 = mode === 3 ? cos2Int(lat0, prec) : 0, c2s = c2 >> 4, closing = mode === 3 && p.closed === 1 && m >= 4;
    let sw = -1, s = 0, sg = 0, pM = 0, swU = 0, sU = 0, swV = 0, sV = 0, maxL1 = 0, nextV = 1, da1 = 0, db1 = 0;
    for (let i = 1; i < m; i++) {
      let da = a[at + i] - a[at + i - 1], db = b[at + i] - b[at + i - 1];
      if (wide && (da < -2147483648 || da > 2147483647 || db < -2147483648 || db > 2147483647)) return false;
      da |= 0; db |= 0;
      if (i === 1) {
        r1[0] = ((da << 1) ^ (da >> 31)) >>> 0; r2[0] = ((db << 1) ^ (db >> 31)) >>> 0;
        if (mode === 3) { da1 = da; db1 = db; setOrthoFrame(da, db, c2); swU = OF_SWU; sU = OF_SU; swV = OF_SWV; sV = OF_SV; maxL1 = Math.abs(da) + Math.abs(db); }
        else { sw = Math.abs(db) >= Math.abs(da) ? -1 : 0; const dM = sw ? db : da; s = divSlope(sw ? da : db, dM); pM = dM; sg = dM ? dM >> 31 : 0; }
      } else if (mode !== 3) {
        const dM = sw ? db : da, dm = sw ? da : db, ev = (dm - ((Math.imul(dM, s) + 2048) >> 12)) | 0;
        if (mode === 5) { const u = (dM - pM) | 0; r1[i - 1] = ((u << 1) ^ (u >> 31)) >>> 0; }
        else { const u = ((dM ^ sg) - sg) | 0, w = u >>> 0; r1[i - 1] = u < -536870912 ? w + Math.floor(w / 7) : u < 0 ? (-u - 1) * 8 + 7 : u + Math.floor(u / 7); }
        r2[i - 1] = ((ev << 1) ^ (ev >> 31)) >>> 0; pM = dM;
        if (Math.abs(dm) > Math.abs(dM)) { sw = ~sw; s = divSlope(dM, dm); pM = dm; }
        else if (ev && dM) { let ds = divSlope(ev, dM); if (Math.abs(dM) < 4) ds >>= 1; s = (s + ds) | 0; }
        if (pM) sg = pM >> 31;
      } else if (closing && i === m - 1) {
        // The closing corner: what's left to the first point along the next edge direction.
        let pa = -da1 | 0, pb = -db1 | 0;
        if (m !== 4) {
          const cw = nextV ? swV : swU, cs = nextV ? sV : sU, pA = cw ? cs >> 4 : 256, pB = cw ? 256 : cs >> 4;
          const wB = (c2s * pB + 128) >> 8, denom = pA * pA + wB * pB, num = ((lat0 - a[at + i - 1]) | 0) * pA + ((lng0 - b[at + i - 1]) | 0) * wB;
          pa = Math.trunc((num * pA) / denom) | 0; pb = Math.trunc((num * pB) / denom) | 0;
        }
        const ea = (da - pa) | 0, eb = (db - pb) | 0;
        r1[i - 1] = ((ea << 1) ^ (ea >> 31)) >>> 0; r2[i - 1] = ((eb << 1) ^ (eb >> 31)) >>> 0;
      } else {
        const cw = nextV ? swV : swU, cs = nextV ? sV : sU, dM = cw ? db : da, ev = ((cw ? da : db) - ((Math.imul(dM, cs) + 2048) >> 12)) | 0;
        r1[i - 1] = ((dM << 1) ^ (dM >> 31)) >>> 0; r2[i - 1] = ((ev << 1) ^ (ev >> 31)) >>> 0;
        const ow = nextV ? swU : swV, os = nextV ? sU : sV, oerr = ((ow ? da : db) - ((Math.imul(ow ? db : da, os) + 2048) >> 12)) | 0;
        const stayed = Math.abs(ev) <= Math.abs(oerr), wasU = nextV ? !stayed : stayed; nextV = wasU ? 1 : 0;
        if (Math.abs(da) < 262144 && Math.abs(db) < 262144 && Math.abs(da) + Math.abs(db) > maxL1) {
          maxL1 = Math.abs(da) + Math.abs(db);
          if (wasU) setOrthoFrame(da, db, c2); else setOrthoFrame(db, -(((da << 12) / c2) | 0) | 0, c2);
          swU = OF_SWU; sU = OF_SU; swV = OF_SWV; sV = OF_SV;
        }
      }
    }
    return true;
  };

  // The parameters of the block of cnt steps from step i of a path of n
  // steps, after ck1 and ck2: bk1 and bk2 (-9 when the block doesn't read
  // one), and their bits with the values they code.
  let bk1 = 0, bk2 = 0;
  const block = (split, closing, n, i, cnt, ck1, ck2) => {
    if (!split) {
      for (let j = 0; j < cnt; j++) { BV[j] = R1[i + j]; BV[cnt + j] = R2[i + j]; }
      bk1 = bk2 = bestKBig(BV, 2 * cnt, ck1, kMax, far, 0); return KBITS;
    }
    let n1 = 0, n2 = 0, bits = 0;
    for (let j = i; j < i + cnt; j++) {
      if (j === 0) { BV[n1++] = R1[0]; BV[n1++] = R2[0]; }
      else if (closing && j === n - 1) { BW[n2++] = R1[j]; BW[n2++] = R2[j]; }
      else { BV[n1++] = R1[j]; BW[n2++] = R2[j]; }
    }
    bk1 = bk2 = -9;
    if (n1) { bk1 = bestKBig(BV, n1, ck1, KMAX, 13, 1); bits = KBITS; }
    if (n2) { bk2 = bestKBig(BW, n2, ck2, KMAX, 13, 2); bits += KBITS; }
    return bits;
  };

  let started = 0, lat = 0, lng = 0, k1 = KI[prec], k2 = 0;
  const xv = [0, 0], xk = [0, 0];
  // The mode of the geometry whose paths are from..to: the cheapest, and
  // the lowest of those. 0 when it has no step to predict.
  const pickMode = (from, to) => {
    let best = Infinity, bm = 0, steps = 0;
    for (let t = from; t < to; t++) if (paths[t].m > 1) steps = 1;
    for (let md = 0; steps && md < 6; md++) {
      const split = md === 2 || md === 3 || md === 5; let c = MODE_LEN[md], ck1 = k1, ck2 = k2;
      for (let t = from; t < to && c < Infinity; t++) {
        const p = paths[t], n = p.m - 1; if (n < 1) continue;
        if (!resid(p, md)) { c = Infinity; break; }
        const closing = md === 3 && p.closed === 1 && p.m >= 4;
        for (let i = 0; i < n; i += BLOCK) {
          c += block(split, closing, n, i, n - i < BLOCK ? n - i : BLOCK, ck1, ck2);
          if (bk1 !== -9) ck1 = bk1 < 0 ? 0 : bk1;
          if (split && bk2 !== -9) ck2 = bk2 < 0 ? 0 : bk2;
        }
      }
      if (c < best) { best = c; bm = md; }
    }
    return bm;
  };
  const putPos = (i) => {
    room(64);
    const a = CA[i], b = CB[i];
    if (!started) { started = 1; if (wide) { putSized(zigBig(a)); putSized(zigBig(b)); } else putTruncAnchor(a, b, prec); }
    else {
      const za = wide ? zigBig(a - lat) : (((a - lat) << 1) ^ ((a - lat) >> 31)) >>> 0, zb = wide ? zigBig(b - lng) : (((b - lng) << 1) ^ ((b - lng) >> 31)) >>> 0;
      const L = Math.max(bitLenBig(za), bitLenBig(zb));
      if (L === 0) put(1, 0); else { put(1, 1); put(width, L - 1); putBig(L, za); putBig(L, zb); }
    }
    lat = a; lng = b;
    if (nx) { putSized(zigBig(CE0[i] - xv[0])); xv[0] = CE0[i]; if (nx > 1) { putSized(zigBig(CE1[i] - xv[1])); xv[1] = CE1[i]; } }
  };
  const putPath = (p, mode) => {
    room(32); if (p.kind === 0 || (p.kind === 1 && open)) put(1, p.closed);
    putCount(p.m); if (p.m === 0) return;
    putPos(p.at);
    const n = p.m - 1, split = mode === 2 || mode === 3 || mode === 5, closing = mode === 3 && p.closed === 1 && p.m >= 4, ve = [0, 0];
    if (n > 0) resid(p, mode);
    for (let i = 0; i < n; i += BLOCK) {
      const cnt = n - i < BLOCK ? n - i : BLOCK; block(split, closing, n, i, cnt, k1, k2);
      const a = bk1, b = bk2; room(16);
      if (!split) {
        putParam(a, k1, width); k1 = a < 0 ? 0 : a;
        if (a === -1) {
          let mask = 0; for (let j = i; j < i + cnt; j++) mask = (mask << 1) | (R1[j] !== 0 || R2[j] !== 0 ? 1 : 0);
          put(cnt, mask);
          for (let j = i; j < i + cnt; j++) { const u = R1[j], v = R2[j]; if (u !== 0 || v !== 0) putRice(u, u === 0 ? v - 1 : v, 0, 0, 1); }
        } else if (a >= 0) for (let j = i; j < i + cnt; j++) putRice(R1[j], R2[j], a, a, 1);
      } else {
        if (a !== -9) { putParam(a, k1, 5); k1 = a; }
        if (b !== -9) { putParam(b, k2, 5); k2 = b < 0 ? 0 : b; }
        for (let j = i; j < i + cnt; j++) {
          if (j === 0) putRice(R1[0], R2[0], a, a, 1);
          else if (closing && j === n - 1) { if (b >= 0) putRice(R1[j], R2[j], b, b, 1); }
          else if (b < 0) putRice(R1[j], 0, a, 0, 0);
          else putRice(R1[j], R2[j], a, b, 1);
        }
      }
      for (let d = 0; d < nx; d++) {
        const E = d ? CE1 : CE0;
        for (let j = 0, x = p.at + 1 + i; j < cnt; j++, x++) { const dv = E[x] - E[x - 1]; BV[j] = zigBig(xpred[d] ? dv - ve[d] : dv); ve[d] = dv; }
        const ek = bestKBig(BV, cnt, xk[d], KWIDE, 14, 2); room(16); putParam(ek, xk[d], 6); xk[d] = ek < 0 ? 0 : ek;
        if (ek >= 0) for (let j = 0; j < cnt; j++) putRice(BV[j], 0, ek, 0, 0);
      }
    }
    const e = p.at + n; lat = CA[e]; lng = CB[e]; xv[0] = CE0[e]; xv[1] = CE1[e];
  };
  const putNode = (node) => {
    room(32);
    if (node.type === 0) { put(1, node.at < 0 ? 0 : 1); if (node.at >= 0) putPos(node.at); return; }
    if (node.type === 6) { putCount(node.members.length); for (const mb of node.members) { room(16); put(3, mb.type); putNode(mb); } return; }
    const md = pickMode(node.from, node.to); let t = node.from;
    put(MODE_LEN[md], MODE_VAL[md]);
    if (node.polys === null) { if (node.type === 4) putCount(node.to - t); for (; t < node.to; t++) putPath(paths[t], md); return; }
    if (node.type === 5) putCount(node.polys.length);
    for (const rings of node.polys) {
      room(16); if (rings === 1) put(1, 1); else { put(1, 0); putCount(rings); }
      for (let r = 0; r < rings; r++) putPath(paths[t++], md);
    }
  };
  putHeader(tree.type, prec, (wide << 5) | (open << 4) | (nx > 0 ? 8 : 0) | (nx > 1 ? 4 : 0) | check, zp, xpred[0], mp, xpred[1]);
  putNode(tree);
  const s = toText();
  if (CA.length > (KEEP >> 2)) { CA = new Float64Array(256); CB = new Float64Array(256); CE0 = new Float64Array(256); CE1 = new Float64Array(256); R1 = new Float64Array(256); R2 = new Float64Array(256); }
  return check ? addSum(s, check) : s;
}

// ---------------------------------------------------------------- public encoders (zero-alloc option parsing!)

// OP_ZP and OP_MP are -1 when the option was left out, and precision then
// stands in. The -1 is never what a caller passed: every value that's given
// is checked where it's read. It once was the test for "left out" as well, so
// zPrecision: -1 quietly meant the default (SPEC.md section 16.2 refuses it).
// An option that's given must be one of its values: checksum: 'none' used to
// turn the full check on, and favor: 'fast' was the default encoder.
let OP_P = 5, OP_ZP = -1, OP_MP = -1, OP_CS = 0, OP_FV;
const badPrecision = () => new RangeError('precision, zPrecision and mPrecision must be integers from 0 to 15');
function parseOpts(options) {
  OP_P = 5; OP_ZP = -1; OP_MP = -1; OP_CS = 0; OP_FV = undefined;
  if (options != null) {
    if (typeof options !== 'object') OP_P = options;
    else {
      let v = options.precision; if (v != null) OP_P = v;
      v = options.zPrecision; if (v != null) { if (typeof v !== 'number' || POW[v] === undefined) throw badPrecision(); OP_ZP = v; }
      v = options.mPrecision; if (v != null) { if (typeof v !== 'number' || POW[v] === undefined) throw badPrecision(); OP_MP = v; }
      v = options.checksum; if (v != null && v !== false) { if (v === true) OP_CS = 2; else if (v === 'short') OP_CS = 1; else throw new RangeError("checksum must be true, false or 'short'"); }
      v = options.favor; if (v != null) { if (v !== 'size' && v !== 'speed') throw new RangeError("favor must be 'size' or 'speed'"); OP_FV = v; }
    }
  }
  if (typeof OP_P !== 'number' || POW[OP_P] === undefined) throw badPrecision();
  if (OUT === null) setupEncoder();
}

// The fast encoders for a line, whichever function it came through:
// encodeLine(points) and encode({ type: 'LineString' }) write the same string
// at every setting. la and lo are where a point keeps its latitude and
// longitude. Null when the line needs the canonical encoder: wide, Z or M.
function lineFast(points, la, lo, prec, check, favor) {
  if (points.length === 0) { putHeader(1, prec, check, 0, 0, 0, 0); put(7, 8); const s = toText(); return check ? addSum(s, check) : s; }
  if (prec >= 5 && !check) {
    if (points.length <= 18) { const s = shortEncode(points, false, la, lo, true, prec, favor); if (s !== null) return s; }
    else if (points.length > 64) { const s = streamEncodeLine(points, la, lo, prec, favor); if (s !== null) return s; }
  }
  return fastEncodeGeo(points, prec, check, favor, true, la, lo);
}

export function encode(geometry, options) {
  parseOpts(options);
  const prec = OP_P, check = OP_CS, favor = OP_FV;
  if (geometry != null && geometry.type === 'Feature') geometry = geometry.geometry;
  if (prec < 8 && favor !== 'size' && geometry != null) {
    const t = geometry.type, c = geometry.coordinates;
    if (t === 'LineString') {
      if (Array.isArray(c)) { const s = lineFast(c, 1, 0, prec, check, favor); if (s !== null) return s; }
    } else {
      if (prec >= 5 && !check) {
        if (t === 'Point' && Array.isArray(c)) {
          if (c.length === 0) { putHeader(0, prec, 0, 0, 0, 0, 0); put(1, 0); return toText(); }
          if (c.length === 2) {
            const f = POW[prec]; let x = c[1], y = c[0];
            if (typeof x === 'number' && typeof y === 'number' && Math.abs(x *= f) < I32H && Math.abs(y *= f) < I32H) {
              const lat = (x < 0 ? x - H : x + H) | 0, lng = (y < 0 ? y - H : y + H) | 0;
              if (lat >= -90 * f && lat <= 90 * f && lng >= -180 * f && lng <= 180 * f) { putHeader(0, prec, 0, 0, 0, 0, 0); put(1, 1); putTruncAnchor(lat, lng, prec); return toText(); }
            }
          }
        } else if (t === 'Polygon' && Array.isArray(c) && c.length === 1 && Array.isArray(c[0]) && c[0].length > 1 && c[0].length <= 18) {
          const s = shortEncode(c[0], true, 1, 0, true, prec, favor); if (s !== null) return s;
        }
      }
      const s = fastEncodeGeo(geometry, prec, check, favor, false, 0, 1); if (s !== null) return s;
    }
  }
  return canonEncode(geometry, prec, OP_ZP < 0 ? prec : OP_ZP, OP_MP < 0 ? prec : OP_MP, check, false);
}

export function encodeLine(points, options) {
  parseOpts(options);
  const prec = OP_P, check = OP_CS;
  if (prec < 8 && OP_FV !== 'size' && Array.isArray(points)) { const s = lineFast(points, 0, 1, prec, check, OP_FV); if (s !== null) return s; }
  return canonEncode(points, prec, OP_ZP < 0 ? prec : OP_ZP, OP_MP < 0 ? prec : OP_MP, check, true);
}

// The canonical string for what str decodes to: what favor: 'size' writes
// for it (SPEC.md section 16.5).
//
// Without a target that's at str's own precisions and with its kind of
// check. A string is canonical when this returns the string itself, and two
// canonical strings with the same precisions and the same kind of check are
// equal exactly when their geometries are. The precisions and the check are
// the sender's, though: one Point has a canonical string at each of the 16
// precisions and with each kind of check.
//
// With options.to, a precision or the options of encode, the string is
// written at those and nothing is taken from str but its geometry: exactly
// encode(decode(str, options), { ...to, favor: 'size' }). At a target the
// application fixes, one geometry has one string.
//
// The target is judged before the string is read, so that a wrong one is
// the caller's RangeError whatever the string is.
export function canonical(str, options) {
  if (typeof str !== 'string') throw new TypeError('Expected a string');
  try {
    let need = false, to;
    if (options !== undefined) { need = decodeOptions(options); if (options !== null) to = options.to; }
    if (to != null) { parseOpts(to); if (OP_FV === 'speed') throw new RangeError("canonical writes with favor 'size'"); }
    if (str.length > CAPL) throw over(0);
    const type = decodeHeader(str, str.length, 0, need), d = DD, prec = PREC, check = OPTS & 3, zp = NX > 0 ? POW.indexOf(XF[0]) : prec, mp = NX > 1 ? POW.indexOf(XF[1]) : prec;
    let g;
    if (str.length > CAPP / 24) { LEFT = CAPP; g = bodyCounted(d, type, 0, POW[prec], prec); } else g = decodeBody(d, type, 0, POW[prec], prec);
    checkEnded(d);
    if (OUT === null) setupEncoder();
    if (to != null) return canonEncode(g, OP_P, OP_ZP < 0 ? OP_P : OP_ZP, OP_MP < 0 ? OP_P : OP_MP, OP_CS, false);
    return canonEncode(g, prec, zp, mp, check, false);
  } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}

// ---------------------------------------------------------------- the binary form (SPEC.md section 23)
//
// The same bits, 8 to a byte. The decoder above works on bytes already: a
// string is turned into them first. So a value is copied into the same
// buffer and read by the same functions, without the base64url step, and
// the encoders give their bytes as they are. What differs is here: the
// check, which is over the bytes and takes whole bytes, the padding, fewer
// than 8 zero bits, and what the limits count.

// The longest value this decoder takes: as many bits as MAX_LEN characters.
// A value of at most FREE_BYTES bytes can't hold more than DEF_POS (nothing
// holds more than 4 to a bit), so it's decoded without being counted.
const MAX_BYTES = 3 * 2 ** 26, FREE_BYTES = 32768;
const notBytes = () => new TypeError('Expected a Uint8Array');
// Whether b isn't a Uint8Array. instanceof is false for one made in another
// realm (a vm context, an iframe), so that one is asked for the name of its
// typed array, through this realm's getter: the internal name, which a
// property can't fake, and undefined for anything else.
const TA_NAME = /* @__PURE__ */ Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag).get;
const notU8 = (b) => !(b instanceof Uint8Array) && TA_NAME.call(b) !== 'Uint8Array';
// The message of a refusal says "string". For a value it says "value".
const asValue = (e) => { if (e instanceof GeotiniError) e.message = e.message.replace('string', 'value'); return e; };

function crcBytes(b, len) {
  if (!CRC) crc32c('', 0);
  let crc = -1;
  for (let i = 0; i < len; i++) crc = CRC[(crc ^ b[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
// kind 1: the 16 high bits of the CRC of the n bytes before it, in 2 bytes. 2: all 32 in 4.
function putCrc(out, n, kind) {
  const c = crcBytes(out, n);
  out[n] = c >>> 24; out[n + 1] = c >>> 16;
  if (kind === 2) { out[n + 2] = c >>> 8; out[n + 3] = c; }
}
// The first n bytes of a buffer into an array: a loop for a few bytes, and
// set from a plain view of the buffer for more. Under 64 bytes, making the
// array and filling it took 47 to 74 ns with the loop on Node 26 and 90 to
// 102 with set. From 65 bytes on the array is what costs, 0.6 to 1.9
// microseconds for 65 to 1,000 bytes there, whichever way it's filled.
function copyTo(out, b, n) {
  if (n < 64) for (let i = 0; i < n; i++) out[i] = b[i]; else out.set(new Uint8Array(b.buffer, b.byteOffset, n));
}
// The decode buffer as bytes: the one that's kept, or the one made for a long input.
const bufOf = (dv) => (dv === DV ? BUF : new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength));
// A value in the decode buffer, with zero bytes after it as there are after a string's.
function loadBytes(bytes, len) {
  const dv = ensureDecBuf(len), b = bufOf(dv);
  if (len < 64) for (let i = 0; i < len; i++) b[i] = bytes[i]; else b.set(bytes);
  dv.setInt32(len, 0); dv.setInt32(len + 4, 0); dv.setInt32(len + 8, 0);
  return dv;
}

// decodeHeader for a value: the same lines, but for the bytes and the check.
// test/binary.test.js compares their text. The check is the CRC of the bytes
// before it, and once it's verified it's cleared from the buffer, so that
// the bytes after the payload are zero as they are after a string's.
function headerBytes(bytes, len, line, need) {
  if (len === 0) throw err(T);
  const d = loadBytes(bytes, len);
  const h = d.getInt32(0); WIDE = OPEN = NX = STARTED = OPTS = 0;
  let type = 0, prec = 5, p = 4;
  if (h >= 0) { type = T2_MAP[(h >>> 29) & 3]; prec = 5 + ((h >>> 28) & 1); }
  else if ((h & 0x40000000) === 0) {
    const s2 = (h >>> 28) & 3, p6 = (h >>> 27) & 1; p = 5;
    if (s2 < 3) { type = S2_MAP[s2]; prec = 5 + p6; } else { type = p6 ? 2 : 1; prec = 7; }
  } else if ((h & 0x20000000) === 0) {
    const s3 = (h >>> 26) & 7; if (s3 >= 5) throw verErr();
    type = S3_MAP[s3]; prec = 7; p = 6;
  } else {
    if (h & 0x10000000) throw verErr();
    // The extended header: all 17 bits before any is judged, and the check
    // before the rest, so a damaged header is CHECKSUM whatever it says.
    if (len < 3) throw err(T);
    type = (h >>> 25) & 7; prec = (h >>> 21) & 15; const o = (h >>> 15) & 63, check = o & 3; p = 17;
    OPTS = o; STEPS = BIG = OPENED = 0;
    if (check === 3) throw verErr();
    if (check) {
      const tail = check << 1;
      if (len < 3 + tail) throw err(T);
      len -= tail; const crc = crcBytes(bytes, len);
      if (check === 2 ? d.getInt32(len) !== (crc | 0) : d.getUint16(len) !== crc >>> 16) throw err(CS);
      d.setInt32(len, 0);
    } else if (need) throw err(CS);
    if (type === 7 || (o & 12) === 4) throw verErr();
    WIDE = o >> 5; OPEN = (o >> 4) & 1;
    if (prec > 7) { if (!WIDE) throw err(BH); BIG = 1; }
    if (o === 0 && prec >= 5 && prec <= 7) throw err(NC);
    if (OPEN && (type < 2 || type === 3 || type === 4)) throw err(NC);
    if (o & 8) { XF[0] = POW[(d.getInt32(p >> 3) << (p & 7)) >>> 28]; XP[0] = (d.getInt32((p + 4) >> 3) << ((p + 4) & 7)) >>> 31; XV[0] = XK[0] = 0; NX = 1; p += 5; }
    if (o & 4) { XF[1] = POW[(d.getInt32(p >> 3) << (p & 7)) >>> 28]; XP[1] = (d.getInt32((p + 4) >> 3) << ((p + 4) & 7)) >>> 31; XV[1] = XK[1] = 0; NX = 2; p += 5; }
  }
  if (need && (OPTS & 3) === 0) throw err(CS);
  if (line && type !== 1) throw err('WRONG_TYPE');
  DD = d; PREC = prec; SP = p; SEND = len * 8; SK1 = KI[prec]; SK2 = 0;
  return type;
}
// checkEnded for a value: at most 7 zero bits.
function endedBytes(d) {
  const p = SP;
  if (p > SEND) throw err(T);
  if (OPTS !== 0 && ((WIDE && !BIG) || (OPEN && !OPENED) || (NX && (!STARTED || (STEPS === 0 && (XP[0] || (NX > 1 && XP[1]))))))) throw err(NC);
  if (SEND - p > 7 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);
}
// A value's geometry, built or not: decodeWith's lines after its options.
// A value of at most maxPositions / 32 bytes can't hold more than
// maxPositions, so it isn't counted.
function bodyBytes(bytes, len, need) {
  if (len > (CAPL < MAX_BYTES ? CAPL : MAX_BYTES)) throw over(0);
  const type = headerBytes(bytes, len, 0, need), d = DD;
  let g;
  if (len > CAPP / 32) { LEFT = CAPP; g = bodyCounted(d, type, 0, POW[PREC], PREC); } else g = decodeBody(d, type, 0, POW[PREC], PREC);
  endedBytes(d);
  return g;
}

// decode and decodeLine with options, or for a value long enough to hold more
// than the default maxPositions, as decodeWith and lineWith are for a string.
function bytesWith(bytes, len, options) {
  try { return bodyBytes(bytes, len, options != null && decodeOptions(options)); } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}
function lineBytesWith(bytes, len, options) {
  try {
    const need = options != null && decodeOptions(options);
    if (len > (CAPL < MAX_BYTES ? CAPL : MAX_BYTES)) throw over(0);
    headerBytes(bytes, len, 1, need);
    const d = DD, counted = len > CAPP / 32;
    if (counted) { if (SP > SEND) throw err(T); LEFT = CAPP - 1; if (LEFT < 0) throw over(1); } // the line is a geometry, and counts one like any other
    const mode = readMode(d), before = LOW, line = counted ? pathCounted(d, mode, 0, 0, POW[PREC], PREC) : decodePath(d, mode, 0, 0, POW[PREC], PREC);
    if (mode !== 0 && LOW !== before) throw err(NC, SP);
    endedBytes(d);
    return line;
  } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}

export function decodeBytes(bytes, options) { try { return valueGeometry(bytes, options); } catch (e) { throw asValue(e); } }
function valueGeometry(bytes, options) {
  if (notU8(bytes)) throw notBytes();
  const len = bytes.length;
  // As in decode: a call with options, a value long enough to pass a default
  // limit and the empty value leave here. Not with decode's (len - 1) >>> 0,
  // because a Uint8Array can have 2^32 bytes or more, and a length wrapped
  // to 32 bits took a value of 2^32 + 1 bytes for one of 1, past every limit.
  if (options != null || len > FREE_BYTES || len === 0) return bytesWith(bytes, len, options);
  // A Point at precision 5 or 6 with a position: 7 or 8 bytes that start
  // with 0000 1 or 0001 1. Its bytes go to the buffer as two integers, with
  // zero bytes after them.
  if (len < 9) {
    const b0 = bytes[0];
    if (len > 6 && (b0 & 0xe8) === 8) {
      const d = BUF.length < 32 ? ensureDecBuf(32) : DV;
      d.setInt32(0, (b0 << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]); d.setInt32(4, (bytes[4] << 24) | (bytes[5] << 16) | (bytes[6] << 8) | (len > 7 ? bytes[7] : 0)); d.setInt32(8, 0); d.setInt32(12, 0);
      const prec = 5 + (b0 >> 4), end = len * 8, p = readTruncAnchor(d, 5, prec), f = POW[prec];
      if (p > end) throw err(T);
      if (end - p > 7 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);
      return { type: 'Point', coordinates: [SLNG / f, SLAT / f] };
    }
  }
  const type = headerBytes(bytes, len, 0, false), d = DD, g = decodeBody(d, type, 0, POW[PREC], PREC);
  endedBytes(d);
  return g;
}

export function decodeLineBytes(bytes, options) { try { return valueLine(bytes, options); } catch (e) { throw asValue(e); } }
// decodeLine for a value. From the line that sets prec on, this is
// decodeLine's text with 8 bits a byte and at most 7 bits of padding:
// test/binary.test.js compares the two.
function valueLine(bytes, options) {
  if (notU8(bytes)) throw notBytes();
  const len = bytes.length;
  if (options !== undefined || len > FREE_BYTES) return lineBytesWith(bytes, len, options);
  const d = loadBytes(bytes, len);
  const h = d.getInt32(0);
  // Any other header.
  if (len < 2 || (h >>> 29) !== 1) {
    headerBytes(bytes, len, 1, false);
    const dd = DD, mode = readMode(dd), before = LOW;
    const line = decodePath(dd, mode, 0, 0, POW[PREC], PREC);
    if (mode !== 0 && LOW !== before) throw err(NC, SP);
    endedBytes(dd);
    return line;
  }
  const prec = 5 + ((h >>> 28) & 1), f = POW[prec], end = len * 8;
  let p = 6, mode = 0;
  const mb = (h >>> 24) & 15;
  if (mb < 8) mode = mb >> 2; else if (mb < 12) mode = 2; else if (mb < 14) { mode = 3; p = 7; } else { mode = 4 + (mb & 1); p = 8; }
  const closed = (h << p) >>> 31; p++;
  let w = h << p, z = Math.clz32(w), m = 0;
  if (z < 10) { m = ((w << z) >>> (28 - z)) - 8; p += 4 + (z << 1); } else { SP = p; SEND = end; m = readCount(d); p = SP; }
  // The bounds rule before the allocation: on JavaScriptCore, Array(n) for a
  // forged count of 134 million took 140 ms and the memory with it.
  if (m === 0) { if (closed) throw err('EMPTY_CLOSED_PATH', p, end); }
  else if (m - 1 > (mode === 2 || mode === 3 || mode === 5 ? end - p : 4 * (end - p))) throw err(T);
  const out = Array(m + closed <= RPT || 2 * m <= end - p ? m + closed : RPT);
  if (m > 0) {
    let lat = 0, lng = 0;
    if (prec === 5) {
      let v = (d.getInt32(p >> 3) << (p & 7)) >>> 8; p += 24;
      if (v >= 15554431) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 15554431; p++; }
      lat = v > 15500000 ? v - 24500001 : v - 6500000;
      v = (d.getInt32(p >> 3) << (p & 7)) >>> 7; p += 25;
      if (v >= 31108863) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 31108863; p++; }
      lng = v > 32000000 ? v - 50000001 : v - 14000000;
    } else if (prec === 6) {
      let v = (((d.getInt32(p >> 3) << (p & 7)) >>> 16) << 11) | ((d.getInt32((p + 16) >> 3) << ((p + 16) & 7)) >>> 21); p += 27;
      if (v >= 88435455) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 88435455; p++; }
      lat = v > 105000000 ? v - 195000001 : v - 15000000;
      v = (((d.getInt32(p >> 3) << (p & 7)) >>> 16) << 12) | ((d.getInt32((p + 16) >> 3) << ((p + 16) & 7)) >>> 20); p += 28;
      if (v >= 176870911) { v = (v << 1) + ((d.getInt32(p >> 3) << (p & 7)) >>> 31) - 176870911; p++; }
      lng = v > 210000000 ? v - 390000001 : v - 30000000;
    } else { p = readTruncAnchor(d, p, prec); lat = SLAT; lng = SLNG; }
    out[0] = [lat / f, lng / f];
    if (m > 1) {
      let o = 1;
      if (m < 18 && mode < 2) {
        const tj = TJ, lin = -mode, p0 = p;
        let kw = d.getInt32(p >> 3) << (p & 7), k = KI[prec], e = Math.clz32(kw), n = 0, z1 = 0, z2 = 0, va = 0, vb = 0, a = lat, b = lng;
        if (e < 8) { p += e + 1; k = (k + ((e >>> 1) ^ -(e & 1))) | 0; }
        else { e = (kw << 8) >>> 27; n = e - k; k = e > KMAX || (n < 0 ? -2 * n - 1 : 2 * n) < 8 ? -9 : e; p += 13; }
        if (k >>> 0 <= KMAX) {
          const kk = k + k, mk = (1 << k) - 1, one = kk < 15;
          let x = 0, y = 0;
          for (; o < m; o++) {
            kw = d.getInt32(p >> 3) << (p & 7); e = tj[kw >>> 21];
            if (e !== 0) {
              if (one) {
                n = e >> 8; kw = ((kw << n) >>> 1) >>> (31 - kk);
                z1 = ((e & 15) << k) | (kw >>> k); z2 = (((e >> 4) & 15) << k) | (kw & mk); p += n + kk;
              } else {
                p += e >> 8;
                z1 = ((e & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k;
                z2 = (((e >> 4) & 15) << k) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k)); p += k;
              }
            } else {
              x = Math.clz32(kw); if (x > 23) { p += 24; x = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (x > 11) throw err(R, p + 12 - k, end); p += x + 1; x += 24; } else p += x + 1;
              y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 23) { p += 24; y = Math.clz32(d.getInt32(p >> 3) << (p & 7)); if (y > 11) throw err(R, x + k > 35 ? p - x + 11 - k : p + 12 - k, end); p += y + 1; y += 24; } else p += y + 1;
              z1 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
              z2 = ((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - k); p += k;
              if (x >= 6) { n = x - 4; if (n + k > 31) throw err(R, p - x - y - k - 2 * k + 34, end); x = 1; if (n > 16) { x = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } x = (((x << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((x >>> 0) < 2 || (k && (x >>> (32 - k)))) throw err(R, y + k > 35 ? p - y - k - 2 * k + 35 - (31 - Math.clz32(x - 2)) : p, end); }
              if (y >= 6) { n = y - 4; if (n + k > 31) throw err(R, p - y - k - 2 * k + 35 - ((x >>> 0) >= 6 ? 31 - Math.clz32(x - 2) : 0), end); y = 1; if (n > 16) { y = (1 << (n - 16)) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (47 - n)); p += n - 16; n = 16; } y = (((y << n) | (((d.getInt32(p >> 3) << (p & 7)) >>> 1) >>> (31 - n))) + 2) | 0; p += n; if ((y >>> 0) < 2 || (k && (y >>> (32 - k)))) throw err(R, p, end); }
              z1 |= x << k; z2 |= y << k;
            }
            va = ((va & lin) + ((z1 >>> 1) ^ -(z1 & 1))) | 0; vb = ((vb & lin) + ((z2 >>> 1) ^ -(z2 & 1))) | 0;
            a = (a + va) | 0; b = (b + vb) | 0; out[o] = [a / f, b / f];
          }
          RA = a; RB = b;
        }
        if (o < m) { o = 1; p = p0; }
      }
      if (o < m) {
        if (mode < 2) p = bodyCoord(d, p, end, out, 1, m, -mode, 0, lat, lng, f, KI[prec]);
        else if (mode === 4) p = bodyEma(d, p, end, out, 1, m, 0, lat, lng, f, KI[prec]);
        else if (mode === 3) p = m === 4 && closed === 1 ? bodyOrtho4(d, p, end, out, 0, lat, lng, f, prec, KI[prec], 0) : bodyOrtho(d, p, end, out, 1, m, closed, 0, lat, lng, f, prec, KI[prec], 0);
        else p = bodySlope(d, p, end, out, 1, m, mode === 5 ? -1 : 0, 0, lat, lng, f, KI[prec], 0);
      }
      // An open line can't end on its first point: closed is how that's written.
      if (closed === 0 && RA === lat && RB === lng) throw err(NC, p, end);
    } else if (mode !== 0) throw err(NC, p, end); // a mode that predicted nothing must be 0
    if (closed) out[m] = [lat / f, lng / f];
  } else if (mode !== 0) throw err(NC, p, end);
  if (p > end) throw err(T);
  if (end - p > 7 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);
  return out;
}

// The encoders' bytes as a value of its own: toText in binary.
function toBin() {
  const b = OUT; let n = WO; if (WN) b[n++] = WACC << (8 - WN);
  const out = new Uint8Array(n);
  copyTo(out, b, n);
  if (OUT.length > KEEP) { WO = 0; outBuffer(4096); }
  return out;
}
// addSum in binary: the value with its check after it.
function sumBin(b, kind) {
  const n = b.length, out = new Uint8Array(n + (kind << 1));
  out.set(b); putCrc(out, n, kind);
  return out;
}

// What BIN is while a value is written: toText (no bytes yet) or addSum.
function binOut(b, kind) { return b === null ? toBin() : sumBin(b, kind); }

// The same encoders, every one of them: what they'd write as a string comes
// out as its value (SPEC.md section 23.5). The encoder is set up first,
// because setting up tries toText and must get text.
export function encodeBytes(geometry, options) {
  if (OUT === null) setupEncoder();
  BIN = binOut;
  try { return encode(geometry, options); } finally { BIN = null; }
}
export function encodeLineBytes(points, options) {
  if (OUT === null) setupEncoder();
  BIN = binOut;
  try { return encodeLine(points, options); } finally { BIN = null; }
}

// canonical() for a value: the canonical value for what it decodes to, at
// its own settings or at options.to.
export function canonicalBytes(bytes, options) {
  if (notU8(bytes)) throw notBytes();
  try {
    let need = false, to;
    if (options !== undefined) { need = decodeOptions(options); if (options !== null) to = options.to; }
    if (to != null) { parseOpts(to); if (OP_FV === 'speed') throw new RangeError("canonical writes with favor 'size'"); }
    const g = bodyBytes(bytes, bytes.length, need), prec = PREC, check = OPTS & 3, zp = NX > 0 ? POW.indexOf(XF[0]) : prec, mp = NX > 1 ? POW.indexOf(XF[1]) : prec;
    if (OUT === null) setupEncoder();
    BIN = binOut;
    if (to != null) return canonEncode(g, OP_P, OP_ZP < 0 ? OP_P : OP_ZP, OP_MP < 0 ? OP_P : OP_MP, OP_CS, false);
    return canonEncode(g, prec, zp, mp, check, false);
  } catch (e) { throw asValue(e); } finally { BIN = null; CAPL = DEF_LEN; CAPP = DEF_POS; }
}

// The value for a string (SPEC.md section 23.6). How many bytes it has
// depends on where the string's geometry ends, and only decoding says where,
// so the string is decoded, with decode's options, and what decode refuses
// this refuses with the same code. Its bits are in the decode buffer by
// then, 8 to a byte with zero bits after them: the value, but for its check.
function valueFor(str, options) {
  if (typeof str !== 'string') throw new TypeError('Expected a string');
  try {
    const need = options != null && decodeOptions(options), len = str.length;
    if (len > CAPL) throw over(0);
    const type = decodeHeader(str, len, 0, need), d = DD, check = OPTS & 3;
    if (len > CAPP / 24) { LEFT = CAPP; bodyCounted(d, type, 0, POW[PREC], PREC); } else decodeBody(d, type, 0, POW[PREC], PREC);
    checkEnded(d);
    const n = (SP + 7) >> 3, src = bufOf(d), out = new Uint8Array(n + (check << 1));
    copyTo(out, src, n);
    if (check) putCrc(out, n, check);
    return out;
  } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}
export { valueFor as toBytes };

// The string for a value: the same the other way. The value's bits go to
// the encoder's buffer, and toText writes them as it writes any string.
export function fromBytes(bytes, options) {
  if (notU8(bytes)) throw notBytes();
  try {
    bodyBytes(bytes, bytes.length, options != null && decodeOptions(options));
    const n = SP >> 3, bits = SP & 7, check = OPTS & 3, src = bufOf(DD);
    if (OUT === null) setupEncoder();
    WO = 0; room(n);
    const o = OUT;
    copyTo(o, src, n);
    WO = n; WN = bits; WACC = bits ? src[n] >>> (8 - bits) : 0;
    const s = toText();
    return check ? addSum(s, check) : s;
  } catch (e) { throw asValue(e); } finally { CAPL = DEF_LEN; CAPP = DEF_POS; }
}
