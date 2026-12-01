// Geotini format, version 1: reference codec written directly from SPEC.md, one bit at a time.
//
//   encode(geometry, options = 5, trace?)  ->  string    GeoJSON geometry, [lng, lat(, z(, m))]
//   decode(string)                         ->  geometry
//   encodeLine(points, options = 5)        ->  string    [[lat, lng], ...] as LineString
//   decodeLine(string)                     ->  [[lat, lng], ...]
//
// options: precision (0..15) or { precision, zPrecision, mPrecision, checksum, mode }
// trace(label, bits): optional callback used by scripts/example.js to print worked examples.

export const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const TYPES = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'];
export const KI = [0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36];
export const COS2_17 = [4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16];

const BLOCK = 16;
const MAX_DEPTH = 32;
const MAX_ZEROS = 23;
const MAX_COUNT = 134217719;
const LIMIT = 2 ** 50;
const POW = Array.from({ length: 16 }, (_, p) => 10 ** p);

export class GeotiniError extends Error {
  constructor(message, code = 'INVALID') {
    super(message);
    this.name = 'GeotiniError';
    this.code = code;
  }
}

const invalid = (why, code = 'INVALID') => {
  throw new GeotiniError('Invalid geotini string: ' + why, code);
};

// Pure-integer helpers
const i32 = (x) => x | 0;
const bitLength = (x) => {
  let n = 0;
  for (; x >= 1; x = Math.floor(x / 2)) n++;
  return n;
};
const zig32 = (v) => ((v << 1) ^ (v >> 31)) >>> 0;
const unzig32 = (z) => (z >>> 1) ^ -(z & 1);
const zigBig = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
const unzigBig = (z) => (z % 2 ? -(z + 1) / 2 : z / 2);
const fold7 = (u) => (u < 0 ? (-u - 1) * 8 + 7 : u + Math.floor(u / 7));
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

export function cos2Int(lat0, prec) {
  const a = Math.abs(lat0);
  const u = Math.min(256, Math.floor((a * 256) / (90 * POW[prec])));
  const idx = u >> 4;
  if (idx >= 16) return 16;
  const rem = u & 15;
  return (COS2_17[idx] * (16 - rem) + COS2_17[idx + 1] * rem + 8) >> 4;
}

// Truncated binary anchor parameters for precisions 0..7
export const ANCHOR = POW.slice(0, 8).map((f, p) => {
  const NA = 180 * f + 1, NB = 360 * f + 1;
  const bA = bitLength(NA) - 1, bB = bitLength(NB) - 1;
  const TA = 2 ** (bA + 1) - NA, TB = 2 ** (bB + 1) - NB;
  const offA = p === 5 ? 65 * f : p === 6 ? 15 * f : 90 * f;
  const offB = p === 5 ? 140 * f : p === 6 ? 30 * f : 180 * f;
  return { NA, NB, bA, bB, TA, TB, offA, offB, maxA: 90 * f, maxB: 180 * f };
});

// CRC-32C (Castagnoli) over ASCII bytes of str
export function crc32c(str) {
  let crc = 0xffffffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i);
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

class Reader {
  constructor(str, pos = 0) {
    if (str.length === 0) invalid('empty string', 'TRUNCATED');
    this.bits = [];
    for (let i = 0; i < str.length; i++) {
      const v = ALPHABET.indexOf(str[i]);
      if (v < 0) invalid('character outside base64url alphabet', 'INVALID_CHAR');
      for (let b = 5; b >= 0; b--) this.bits.push((v >> b) & 1);
    }
    this.pos = pos;
  }
  get left() {
    return this.bits.length - this.pos;
  }
  bit() {
    if (this.pos >= this.bits.length) invalid('truncated', 'TRUNCATED');
    return this.bits[this.pos++];
  }
  read(n) {
    let v = 0;
    while (n-- > 0) v = v * 2 + this.bit();
    return v;
  }
  unary(max) {
    let c = 0;
    while (this.bit() === 0) {
      if (++c > max) invalid('value too large', 'OVERFLOW');
    }
    return c;
  }
  count() {
    let zeros = 0;
    while (this.bit() === 0) {
      if (++zeros > MAX_ZEROS) invalid('count too large', 'COUNT_BOUNDS');
    }
    return (2 ** zeros + this.read(zeros) - 1) * 8 + this.read(3);
  }
  bounded(each) {
    const n = this.count();
    if (n * each > this.left) invalid('count exceeds remaining input', 'COUNT_BOUNDS');
    return n;
  }
  sized() {
    const n = this.read(6);
    if (n > 53) invalid('sized number length above 53', 'OVERFLOW');
    const z = this.read(n);
    if (n > 0 && z < 2 ** (n - 1)) invalid('sized number not canonical', 'NON_CANONICAL');
    return z;
  }
  param(prev, width, max, minTarget) {
    let zeros = 0;
    while (zeros < 8 && this.bit() === 0) zeros++;
    let k;
    if (zeros < 8) {
      k = prev + unzigBig(zeros);
    } else {
      k = this.read(width);
      if (zigBig(k - prev) < 8) invalid('Rice parameter not in shortest form', 'NON_CANONICAL');
    }
    if (k < minTarget || k > max) invalid('Rice parameter out of range', 'OUT_OF_RANGE');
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
      if (n + k >= maxBits) invalid('value too large', 'OVERFLOW');
      q = 2 ** n + this.read(n) + 2;
    }
    if (q >= maxQ) invalid('value too large', 'OVERFLOW');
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
  mode(wide) {
    const b0 = this.bit(), b1 = this.bit();
    let m;
    if (b0 === 0) m = b1; // 00 -> 0 (delta), 01 -> 1 (d2)
    else if (b1 === 0) m = 2; // 10 -> 2 (slope-fold)
    else if (this.bit() === 0) m = 3; // 110 -> 3 (ortho)
    else m = 4 + this.bit(); // 1110 -> 4 (ema), 1111 -> 5 (slope-lin)
    if (wide && (m === 2 || m === 3 || m === 5)) invalid('split mode not allowed in wide string', 'INVALID_MODE');
    return m;
  }
  finish() {
    if (this.left > 5) invalid('trailing data', 'TRAILING');
    while (this.left > 0) if (this.bit() !== 0) invalid('non-zero padding', 'TRAILING');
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

function decodeCore(str, expectLine) {
  if (typeof str !== 'string') throw new TypeError('Expected a string');
  let r = new Reader(str);

  // Header
  let type, prec;
  const o = { wide: 0, open: 0, z: 0, m: 0, checksum: 0 };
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
    // 1110: extended header
    type = r.read(3);
    if (type === 7) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
    prec = r.read(4);
    o.wide = r.bit();
    o.open = r.bit();
    o.z = r.bit();
    o.m = r.bit();
    o.checksum = r.bit();
    if (r.bit() === 1) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
    const anyOpt = o.wide || o.open || o.z || o.m || o.checksum;
    if (!anyOpt && prec >= 5 && prec <= 7) invalid('header not in shortest form', 'NON_CANONICAL');
    if (o.m && !o.z) invalid('fourth coordinate without third', 'INVALID_HEADER');
    if (prec > 7 && !o.wide) invalid('precision above 7 requires wide option', 'INVALID_HEADER');
  }

  if (expectLine && type !== 1) invalid('expected a LineString', 'WRONG_TYPE');

  if (o.checksum) {
    if (str.length < 9) invalid('truncated checksum', 'TRUNCATED');
    const bodyStr = str.slice(0, -6);
    const tail = new Reader(str.slice(-6));
    if (tail.read(32) !== crc32c(bodyStr) || tail.read(4) !== 0) invalid('checksum mismatch', 'CHECKSUM');
    r = new Reader(bodyStr, r.pos);
  }

  const extraF = [], extraPred = [];
  if (o.z) { extraF.push(POW[r.read(4)]); extraPred.push(r.bit()); }
  if (o.m) { extraF.push(POW[r.read(4)]); extraPred.push(r.bit()); }

  const f = POW[prec];
  const kMax = o.wide ? 52 : 24;
  const maxBits = o.wide ? 53 : 32;
  const maxVal = 2 ** maxBits - 1;
  const st = { started: false, lat: 0, lng: 0, k1: KI[prec], k2: 0, extra: extraF.map(() => 0), ke: extraF.map(() => 0) };

  const makePoint = (geoOrder) => {
    if (o.wide && (Math.abs(st.lat) > LIMIT || Math.abs(st.lng) > LIMIT)) invalid('coordinate exceeds 2^50', 'OUT_OF_RANGE');
    const pt = geoOrder ? [st.lng / f, st.lat / f] : [st.lat / f, st.lng / f];
    for (let d = 0; d < extraF.length; d++) pt.push(st.extra[d] / extraF[d]);
    return pt;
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
      } else {
        const anc = ANCHOR[prec];
        st.lat = readTruncCoord(r, anc.NA, anc.bA, anc.TA, anc.offA, anc.maxA);
        st.lng = readTruncCoord(r, anc.NB, anc.bB, anc.TB, anc.offB, anc.maxB);
      }
    } else if (r.bit() === 1) {
      const L = r.read(o.wide ? 6 : 5) + 1;
      if (L > maxBits) invalid('jump length too large', 'OVERFLOW');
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
    const closed = kind === 2 ? 0 : kind === 1 && !o.open ? 1 : r.bit();
    const m = r.count();
    if (closed && m === 0) invalid('closed path with zero points', 'INVALID');
    const isSplit = mode === 2 || mode === 3 || mode === 5;
    if (m > 0) {
      if (isSplit) {
        if (m - 1 > r.left) invalid('point count exceeds remaining bits', 'COUNT_BOUNDS');
      } else {
        if (m - 1 > 4 * r.left) invalid('point count exceeds remaining bits', 'COUNT_BOUNDS');
      }
    }
    if (m === 0) return [];
    const out = [position(geoOrder)];
    const n = m - 1;
    let va = 0, vb = 0;
    const slope = isSplit && mode !== 3 ? slopeInit() : null;
    const ortho = mode === 3 ? orthoInit(st.lat, st.lng, prec) : null;
    const ve = extraF.map(() => 0);

    for (let i = 0; i < n; i += BLOCK) {
      const cnt = Math.min(BLOCK, n - i);
      if (!isSplit) {
        const k = r.param(st.k1, o.wide ? 6 : 5, kMax, -2);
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
                if (z2 >= maxVal) invalid('sparse value overflow', 'OVERFLOW');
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
        // Split mode: 2 (slope-fold), 3 (ortho), 5 (slope-lin)
        const closingK2 = mode === 3 && closed === 1 && m >= 4;
        let hasK1 = false, hasK2 = false;
        for (let j = 0; j < cnt; j++) {
          const idx = i + j;
          if (idx === 0) hasK1 = true;
          else if (closingK2 && idx === n - 1) hasK2 = true;
          else { hasK1 = true; hasK2 = true; }
        }
        let k1 = st.k1, k2 = st.k2;
        if (hasK1) { k1 = r.param(st.k1, 5, 24, 0); st.k1 = k1; }
        if (hasK2) { k2 = r.param(st.k2, 5, 24, -1); st.k2 = k2 < 0 ? 0 : k2; }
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
          st.lat = i32(st.lat + da);
          st.lng = i32(st.lng + db);
          out.push(makePoint(geoOrder));
        }
      }
      // Extra coordinates for this block
      for (let d = 0; d < extraF.length; d++) {
        const ke = r.param(st.ke[d], 6, 52, -1);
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
    if (closed) out.push(out[0].slice());
    return out;
  };

  const polygon = (mode) => {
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
    if (t === 0) {
      if (r.bit() === 0) return { type: 'Point', coordinates: [] };
      return { type: 'Point', coordinates: position(true) };
    }
    if (t === 6) {
      if (depth >= MAX_DEPTH) invalid('collection nesting exceeds 32', 'MAX_DEPTH');
      const n = r.bounded(4);
      const geometries = [];
      for (let i = 0; i < n; i++) {
        const mt = r.read(3);
        if (mt === 7) invalid('a later version of the format', 'UNSUPPORTED_VERSION');
        geometries.push(body(mt, depth + 1));
      }
      return { type: 'GeometryCollection', geometries };
    }
    const md = r.mode(o.wide);
    if (t === 1) return { type: 'LineString', coordinates: path(md, 0, true) };
    if (t === 2) return { type: 'Polygon', coordinates: polygon(md) };
    if (t === 3) return { type: 'MultiPoint', coordinates: path(md, 2, true) };
    const n = r.bounded(4);
    const coordinates = [];
    if (t === 4) { for (let i = 0; i < n; i++) coordinates.push(path(md, 0, true)); return { type: 'MultiLineString', coordinates }; }
    for (let i = 0; i < n; i++) coordinates.push(polygon(md));
    return { type: 'MultiPolygon', coordinates };
  };

  let res;
  if (expectLine) {
    const md = r.mode(o.wide);
    res = path(md, 0, false);
  } else {
    res = body(type, 0);
  }
  r.finish();
  return res;
}

export function decode(str) { return decodeCore(str, false); }
export function decodeLine(str) { return decodeCore(str, true); }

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
    if (this.trace && label) this.trace(label, s);
  }
  unary(c, label) {
    let s = '';
    for (let i = 0; i < c; i++) { this.bits.push(0); if (this.trace) s += '0'; }
    this.bits.push(1);
    if (this.trace) { s += '1'; if (label) this.trace(label, s); }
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
  param(k, prev, width, label) {
    const dz = zigBig(k - prev);
    if (dz < 8) {
      this.unary(dz, label);
    } else {
      this.put(8, 0, label ? label + ' (far)' : null);
      this.put(width, k, label ? label + ' value' : null);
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
}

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

function bestKExact(vals, prev, kMax, far, isPaired, allowZeroMinor) {
  const n = vals.length;
  const allZero = vals.every((v) => v === 0);
  let best = Infinity, bk = 0;
  if (allZero) {
    if (allowZeroMinor && prev <= 3) {
      const c = paramCost(-1, prev, far);
      if (c < best) { best = c; bk = -1; }
    }
    if (isPaired && prev <= 2) {
      const c = paramCost(-2, prev, far);
      if (c < best) { best = c; bk = -2; }
    }
  }
  if (isPaired && !allZero && prev <= 3) {
    const cnt = n >> 1;
    let c = paramCost(-1, prev, far) + cnt;
    for (let i = 0; i < cnt; i++) {
      const a = vals[i], b = vals[cnt + i];
      if (a === 0 && b === 0) continue;
      c += valCost(a, 0) + valCost(a === 0 ? b - 1 : b, 0);
    }
    if (c < best) { best = c; bk = -1; }
  }
  for (let k = 0; k <= kMax; k++) {
    let c = paramCost(k, prev, far);
    for (let i = 0; i < n && c < best; i++) c += valCost(vals[i], k);
    if (c < best) { best = c; bk = k; }
  }
  return [bk, best];
}

function residualsRef(pts, m, closed, prec, mode, wide) {
  const n = m - 1, z1 = [], z2 = [];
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
  if (mode === 2 || mode === 5) {
    const st = slopeInit();
    for (let i = 1; i < m; i++) {
      const da = i32(pts[i][0] - pts[i - 1][0]), db = i32(pts[i][1] - pts[i - 1][1]);
      if (i === 1) {
        z1.push(zig32(da)); z2.push(zig32(db));
        slopeStep1(st, da, db);
        continue;
      }
      const dM = st.sw ? db : da, dm = st.sw ? da : db;
      const err = i32(dm - ((Math.imul(dM, st.s) + 2048) >> 12));
      if (mode === 5) {
        z1.push(zig32(i32(dM - st.pM)));
      } else {
        const u = i32((dM ^ st.g) - st.g);
        if (u < -536870912) return null;
        z1.push(fold7(u));
      }
      z2.push(zig32(err));
      slopeUpdate(st, dM, dm, err);
    }
    return { z1, z2, split: true, closingK2: false };
  }
  // mode === 3: ortho
  const st = orthoInit(pts[0][0], pts[0][1], prec);
  const closingK2 = closed === 1 && m >= 4;
  for (let i = 1; i < m; i++) {
    const da = i32(pts[i][0] - pts[i - 1][0]), db = i32(pts[i][1] - pts[i - 1][1]);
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

export function encode(geometry, options, trace) {
  let prec = 5, zp = -1, mp = -1, checksum = false, forcedMode = -1;
  if (options != null && typeof options !== 'object') prec = options;
  else if (options != null) {
    if (options.precision != null) prec = options.precision;
    if (options.zPrecision != null) zp = options.zPrecision;
    if (options.mPrecision != null) mp = options.mPrecision;
    checksum = !!options.checksum;
    if (options.mode != null) forcedMode = options.mode;
  }
  if (!Number.isInteger(prec) || prec < 0 || prec > 15) throw new RangeError('precision must be 0..15');
  if (zp < 0) zp = prec;
  if (mp < 0) mp = prec;
  if (!Number.isInteger(zp) || zp < 0 || zp > 15 || !Number.isInteger(mp) || mp < 0 || mp > 15) throw new RangeError('extra precision must be 0..15');
  if (geometry != null && geometry.type === 'Feature') geometry = geometry.geometry;

  const f = POW[prec], xf = [POW[zp], POW[mp]];
  let dims = 0, big = 0, first = null, openRings = 0;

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
    big = Math.max(big, Math.abs(q[0]), Math.abs(q[1]));
    if (!first) first = q;
    return q;
  };
  const prepPath = (coords, kind) => {
    if (!Array.isArray(coords)) throw new TypeError('Expected array of positions');
    const pts = coords.map(prepPos), n = pts.length;
    const closed = kind !== 2 && n > 1 && pts[0].every((v, i) => v === pts[n - 1][i]) ? 1 : 0;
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
  const nx = dims > 2 ? dims - 2 : 0;
  const wide = prec > 7 || big > 2147483647 || (first != null && (Math.abs(first[0]) > 90 * f || Math.abs(first[1]) > 180 * f));
  const kMax = wide ? 52 : 24, width = wide ? 6 : 5, far = 8 + width;

  // Choose extra-coordinate predictors (0=delta, 1=d2) over all paths in the geometry
  const allPaths = [];
  const collectPaths = (node) => {
    if (node.paths) allPaths.push(...node.paths);
    else if (node.polygons) for (const p of node.polygons) allPaths.push(...p);
    else if (node.members) for (const m of node.members) collectPaths(m);
  };
  collectPaths(tree);
  const extraPred = [];
  for (let d = 0; d < nx; d++) {
    let c0 = 0, c1 = 0;
    for (const p of allPaths) {
      let pv = 0;
      for (let i = 1; i < p.m; i++) {
        const dv = p.pts[i][2 + d] - p.pts[i - 1][2 + d];
        c0 += bitLength(zigBig(dv));
        c1 += bitLength(zigBig(dv - pv));
        pv = dv;
      }
    }
    // Check wide safe range for d2
    let safeD2 = true;
    for (const p of allPaths) {
      let pv = 0;
      for (let i = 1; i < p.m; i++) {
        const dv = p.pts[i][2 + d] - p.pts[i - 1][2 + d];
        if (zigBig(dv - pv) >= 2 ** 53) safeD2 = false;
        pv = dv;
      }
    }
    extraPred.push(safeD2 && c1 < c0 ? 1 : 0);
  }

  const w = new Writer(trace);
  const optsBits = (wide ? 32 : 0) | (openRings ? 16 : 0) | (nx > 0 ? 8 : 0) | (nx > 1 ? 4 : 0) | (checksum ? 2 : 0);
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

  const plan = (p, mode, ck1, ck2) => {
    if (p.m <= 1) return { res: null, blocks: [], bits: 0, k1: ck1, k2: ck2 };
    const res = residualsRef(p.pts, p.m, p.closed, prec, mode, wide);
    if (!res) return null;
    const n = p.m - 1, blocks = [];
    let bits = 0;
    for (let i = 0; i < n; i += BLOCK) {
      const cnt = Math.min(BLOCK, n - i);
      if (!res.split) {
        const both = [];
        for (let j = 0; j < cnt; j++) both.push(res.z1[i + j]);
        for (let j = 0; j < cnt; j++) both.push(res.z2[i + j]);
        const [k, c] = bestKExact(both, ck1, kMax, far, true, false);
        ck1 = k < 0 ? 0 : k; bits += c;
        blocks.push({ i, cnt, rk1: k, rk2: k });
      } else {
        const v1 = [], v2 = [];
        for (let j = 0; j < cnt; j++) {
          const idx = i + j;
          if (idx === 0) v1.push(res.z1[0], res.z2[0]);
          else if (res.closingK2 && idx === n - 1) v2.push(res.z1[idx], res.z2[idx]);
          else { v1.push(res.z1[idx]); v2.push(res.z2[idx]); }
        }
        let rk1 = null, rk2 = null;
        if (v1.length) { const [k, c] = bestKExact(v1, ck1, 24, 13, false, false); rk1 = k; ck1 = k; bits += c; }
        if (v2.length) { const [k, c] = bestKExact(v2, ck2, 24, 13, false, true); rk2 = k; ck2 = k < 0 ? 0 : k; bits += c; }
        blocks.push({ i, cnt, rk1, rk2 });
      }
    }
    return { res, blocks, bits, k1: ck1, k2: ck2 };
  };

  const chooseMode = (paths) => {
    if (forcedMode >= 0) {
      if (wide && (forcedMode === 2 || forcedMode === 3 || forcedMode === 5)) throw new RangeError('Split mode not allowed in wide string');
      return forcedMode;
    }
    if (!paths.some((p) => p.m > 1)) return 0;
    const cands = wide ? [0, 1, 4] : [0, 1, 2, 3, 4, 5];
    const mbits = [2, 2, 2, 3, 4, 4];
    let best = Infinity, bestM = 0;
    for (const m of cands) {
      let c = mbits[m], ck1 = k1, ck2 = k2, ok = true;
      for (const p of paths) {
        const pl = plan(p, m, ck1, ck2);
        if (!pl) { ok = false; break; }
        c += pl.bits; ck1 = pl.k1; ck2 = pl.k2;
      }
      if (ok && c < best) { best = c; bestM = m; }
    }
    return bestM;
  };

  const putPath = (p, mode, label) => {
    if (p.kind === 0 || (p.kind === 1 && openRings)) w.put(1, p.closed, `${label} closed=${p.closed}`);
    w.count(p.m, `${label} count=${p.m}`);
    if (p.m === 0) return;
    putPos(p.pts[0], `${label} P0`);
    const pl = plan(p, mode, k1, k2);
    const ve = [0, 0];
    if (p.m > 1) {
      const res = pl.res, n = p.m - 1;
      for (const blk of pl.blocks) {
        if (!res.split) {
          w.param(blk.rk1, k1, width, `k ${k1} -> ${blk.rk1}`);
          k1 = blk.rk1 < 0 ? 0 : blk.rk1;
          if (blk.rk1 === -1) {
            let mask = 0;
            for (let j = 0; j < blk.cnt; j++) mask = (mask << 1) | (res.z1[blk.i + j] !== 0 || res.z2[blk.i + j] !== 0 ? 1 : 0);
            w.put(blk.cnt, mask, 'sparse mask');
            for (let j = 0; j < blk.cnt; j++) {
              const idx = blk.i + j, a = res.z1[idx], b = res.z2[idx];
              if (a === 0 && b === 0) continue;
              w.pair(a, a === 0 ? b - 1 : b, 0, 0, `pt ${idx + 1}`);
            }
          } else if (blk.rk1 >= 0) {
            for (let j = 0; j < blk.cnt; j++) {
              const idx = blk.i + j;
              w.pair(res.z1[idx], res.z2[idx], blk.rk1, blk.rk1, `pt ${idx + 1}`);
            }
          }
        } else {
          if (blk.rk1 !== null) { w.param(blk.rk1, k1, 5, `k1 ${k1} -> ${blk.rk1}`); k1 = blk.rk1; }
          if (blk.rk2 !== null) { w.param(blk.rk2, k2, 5, `k2 ${k2} -> ${blk.rk2}`); k2 = blk.rk2 < 0 ? 0 : blk.rk2; }
          for (let j = 0; j < blk.cnt; j++) {
            const idx = blk.i + j;
            if (idx === 0) w.pair(res.z1[0], res.z2[0], blk.rk1, blk.rk1, 'pt 1');
            else if (res.closingK2 && idx === n - 1) {
              if (blk.rk2 >= 0) w.pair(res.z1[idx], res.z2[idx], blk.rk2, blk.rk2, `pt ${idx + 1} (close)`);
            } else {
              if (blk.rk2 < 0) w.single(res.z1[idx], blk.rk1, `pt ${idx + 1} (z2=0)`);
              else w.pair(res.z1[idx], res.z2[idx], blk.rk1, blk.rk2, `pt ${idx + 1}`);
            }
          }
        }
        // Extra coords for this block
        for (let d = 0; d < nx; d++) {
          const ex = [];
          for (let j = 0; j < blk.cnt; j++) {
            const idx = 1 + blk.i + j;
            const dv = p.pts[idx][2 + d] - p.pts[idx - 1][2 + d];
            const rv = extraPred[d] ? dv - ve[d] : dv;
            ve[d] = dv;
            ex.push(zigBig(rv));
            xv[d] = p.pts[idx][2 + d];
          }
          const [ek] = bestKExact(ex, xk[d], 52, 14, false, true);
          w.param(ek, xk[d], 6, `ke[${d}] ${xk[d]} -> ${ek}`);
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
    const modeNames = ['delta', 'd2', 'slope-fold', 'ortho', 'ema', 'slope-lin'];
    w.mode(md, `mode ${md} (${modeNames[md]})`);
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
  let out = w.toString();
  if (checksum) {
    const c = crc32c(out);
    out += ALPHABET[c >>> 26] + ALPHABET[(c >>> 20) & 63] + ALPHABET[(c >>> 14) & 63] + ALPHABET[(c >>> 8) & 63] + ALPHABET[(c >>> 2) & 63] + ALPHABET[(c << 4) & 63];
  }
  return out;
}

export function encodeLine(points, options) {
  if (!Array.isArray(points)) throw new TypeError('Expected array of [lat, lng] points');
  const coordinates = points.map((p) => {
    if (p == null || !(p.length >= 2)) throw new TypeError('Expected [lat, lng] point');
    return p.length === 2 ? [p[1], p[0]] : [p[1], p[0], ...p.slice(2)];
  });
  return encode({ type: 'LineString', coordinates }, options);
}
