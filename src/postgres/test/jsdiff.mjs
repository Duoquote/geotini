// Cases for jsdiff.sql: random geometries and damaged strings, with what
// the JavaScript package gives for each, one JSON object a line.
//
//   node src/postgres/test/jsdiff.mjs [geometries] [seed] > cases.ndjson
//
// For each random geometry and random options, the canonical string
// (favor 'size'), checked against the reference codec. Then that string, the
// JavaScript default encoder's string for the same geometry (valid, often
// not canonical) and damaged copies of both, each with random decoder
// options: what decode and decodeLine return or the code they refuse with,
// both JavaScript decoders agreeing, and canonical() of it, without a
// target and with a random one, and toBytes. The same for the binary value
// of each of those strings and damaged copies of it (SPEC.md section 23):
// decodeBytes, decodeLineBytes, fromBytes and canonicalBytes. Each case of
// an encoded geometry carries its canonical value too. Needs no npm
// install: src/js has no runtime dependencies.
import * as fast from '../../js/src/geotini.js';
import * as ref from '../../js/src/reference.js';

const geometries = Number(process.argv[2] || 1500);
let seed = Number(process.argv[3] || 12345) >>> 0;
// mulberry32
const rnd = () => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (n) => Math.floor(rnd() * n);
const pick = (a) => a[int(a.length)];

// A path of n positions in one of several shapes, so every mode gets used:
// a random walk, a smooth curve, a rotated rectangle, right angles,
// repeats, or steps with momentum. far puts it off the globe (wide).
function path(n, d, scale, closed, far) {
  const shape = int(6);
  let x = rnd() * 360 - 180, y = rnd() * 180 - 90, z = rnd() * 2000 - 100, m = rnd() * 1e4;
  if (far) { x *= 1 + rnd() * 1e6; y *= 1 + rnd() * 1e6; }
  let vx = 0, vy = 0;
  const a = rnd() * 6.283, r = scale * (5 + rnd() * 50), pts = [];
  for (let i = 0; i < n; i++) {
    if (shape === 0) { x += (rnd() - 0.5) * scale * 20; y += (rnd() - 0.5) * scale * 20; }
    else if (shape === 1) { x += Math.cos(a + i * 0.05) * r * 0.1; y += Math.sin(a + i * 0.05) * r * 0.1; }
    else if (shape === 2) {
      const c = Math.cos(a) * r, s = Math.sin(a) * r;
      x += [c, -s * 0.6, -c, s * 0.6][i % 4]; y += [s, c * 0.6, -s, -c * 0.6][i % 4];
    } else if (shape === 3) { if (rnd() < 0.5) x += (rnd() - 0.3) * r; else y += (rnd() - 0.3) * r; }
    else if (shape === 4) { if (rnd() < 0.3) x += (rnd() - 0.5) * scale * 3; }
    else { vx = vx * 0.9 + (rnd() - 0.5) * scale * 4; vy = vy * 0.9 + (rnd() - 0.5) * scale * 4; x += vx; y += vy; }
    z += rnd() < 0.05 ? (rnd() - 0.5) * 100 : rnd() - 0.5;
    m += rnd();
    pts.push(d === 2 ? [x, y] : d === 3 ? [x, y, z] : [x, y, z, m]);
  }
  if (closed && n > 0) pts.push(pts[0].slice());
  return pts;
}
const len = () => {
  const r = rnd();
  return r < 0.05 ? 0 : r < 0.15 ? 1 : r < 0.6 ? 2 + int(16) : r < 0.9 ? 18 + int(60) : 78 + int(300);
};
function geometry(t, d, scale, far, depth) {
  const n = int(4);
  const parts = (f) => Array.from({ length: n + 1 }, f);
  switch (t) {
    case 0: return { type: 'Point', coordinates: rnd() < 0.1 ? [] : path(1, d, scale, false, far)[0] };
    case 1: return { type: 'LineString', coordinates: path(len(), d, scale, rnd() < 0.15, far) };
    case 2: return { type: 'Polygon', coordinates: rnd() < 0.05 ? [] : parts(() => path(3 + len(), d, scale, rnd() < 0.9, far)) };
    case 3: return { type: 'MultiPoint', coordinates: path(len(), d, scale, false, far) };
    case 4: return { type: 'MultiLineString', coordinates: parts(() => path(len(), d, scale, rnd() < 0.1, far)) };
    case 5: return { type: 'MultiPolygon', coordinates: parts(() => Array.from({ length: 1 + int(3) }, () => path(3 + int(30), d, scale, rnd() < 0.9, far))) };
    default: return { type: 'GeometryCollection', geometries: parts(() => geometry(int(depth < 3 ? 7 : 6), d, scale, far, depth + 1)) };
  }
}

const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function damage(s) {
  const n = s.length, i = int(Math.max(n, 1)), c = A[int(64)];
  switch (int(9)) {
    case 0: return s.slice(0, i) + c + s.slice(i + 1);
    case 1: return s.slice(0, i) + s.slice(i + 1);
    case 2: return s.slice(0, int(n));
    case 3: return s.slice(0, i) + c + s.slice(i);
    case 4: return s + c;
    case 5: return s + 'AAAAAA';
    case 6: return s.slice(0, i) + A[int(64)] + c + s.slice(i + 2);
    case 7: return s.slice(0, i) + pick(['+', '/', '=', ' ', '.']) + s.slice(i + 1);
    default: return Array.from({ length: 1 + int(31) }, () => A[int(64)]).join('');
  }
}

// A refusal's code, or nothing for an encoder's RangeError (a target the
// geometry doesn't fit), which has no code.
const run = (f) => {
  try { return { v: f() }; } catch (e) { if (e.code) return { code: e.code }; if (e instanceof RangeError) return {}; throw e; }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const out = [];
const emit = (o) => out.push(JSON.stringify(o));

// Decoder options: mostly none, else a required check and limits near what
// the string holds, so LIMIT_EXCEEDED comes up on both sides of the edge.
function decodeOptions(s) {
  if (rnd() < 0.6) return null;
  const o = {};
  if (rnd() < 0.3) o.checksum = true;
  if (rnd() < 0.3) o.maxLength = Math.max(0, s.length - 2 + int(4));
  if (rnd() < 0.5) o.maxPositions = int(rnd() < 0.5 ? 8 : 400);
  return o;
}
function target() {
  const t = { precision: pick([0, 3, 5, 6, 7, 9, 12, 15]) };
  if (rnd() < 0.3) t.zPrecision = int(16);
  if (rnd() < 0.3) t.mPrecision = int(16);
  if (rnd() < 0.3) t.checksum = pick([true, 'short']);
  return t;
}
const hex = (b) => Buffer.from(b).toString('hex');
// A function that returns bytes, run on both codecs: the hex, or the code.
const runHex = (f, g, what) => {
  const a = run(f), b = run(g);
  const ah = a.v === undefined ? a : { v: hex(a.v) }, bh = b.v === undefined ? b : { v: hex(b.v) };
  if (!same(ah, bh)) throw new Error('the JavaScript codecs differ on ' + what);
  return ah;
};

function decodeCase(s) {
  const options = decodeOptions(s);
  const g = run(() => fast.decode(s, options)), gr = run(() => ref.decode(s, options));
  const l = run(() => fast.decodeLine(s, options)), lr = run(() => ref.decodeLine(s, options));
  if (!same(g, gr) || !same(l, lr)) throw new Error('the JavaScript decoders differ on ' + s);
  const c = run(() => fast.canonical(s, options)), cr = run(() => ref.canonical(s, options));
  if (!same(c, cr)) throw new Error('canonical differs on ' + s);
  const to = target(), withTo = { ...(options || {}), to };
  const ct = run(() => fast.canonical(s, withTo)), ctr = run(() => ref.canonical(s, withTo));
  if (ct.code !== ctr.code || ct.v !== ctr.v) throw new Error('canonical with to differs on ' + s);
  const b = runHex(() => fast.toBytes(s, options), () => ref.toBytes(s, options), 'toBytes of ' + s);
  emit({
    k: 'dec', string: s, options, geometry: g.v ?? null, code: g.code ?? null, line: l.v ?? null, lineCode: l.code ?? null,
    canonical: c.v ?? null, canonicalCode: c.code ?? null, to, canonicalTo: ct.v ?? null, canonicalToCode: ct.code ?? null,
    toBytes: b.v ?? null, toBytesCode: b.code ?? null,
  });
}

// A binary value with one random kind of damage: a byte replaced, dropped
// or added, a bit flipped, neighbours swapped, a cut, bytes appended, or
// random bytes.
function damageBytes(b) {
  const n = b.length, i = int(Math.max(n, 1)), c = int(256), a = Array.from(b);
  switch (int(9)) {
    case 0: if (n) a[i] = c; break;
    case 1: a.splice(i, 1); break;
    case 2: return Uint8Array.from(a.slice(0, int(n)));
    case 3: a.splice(i, 0, c); break;
    case 4: a.push(c); break;
    case 5: a.push(0, 0); break;
    case 6: if (n) a[i] ^= 1 << int(8); break;
    case 7: if (i + 1 < n) [a[i], a[i + 1]] = [a[i + 1], a[i]]; break;
    default: return Uint8Array.from({ length: int(24) }, () => int(256));
  }
  return Uint8Array.from(a);
}

// The same for a binary value: what decodeBytes, decodeLineBytes, fromBytes
// and canonicalBytes give, both codecs agreeing.
function valueCase(b) {
  const options = decodeOptions(b);
  const g = run(() => fast.decodeBytes(b, options)), gr = run(() => ref.decodeBytes(b, options));
  const l = run(() => fast.decodeLineBytes(b, options)), lr = run(() => ref.decodeLineBytes(b, options));
  if (!same(g, gr) || !same(l, lr)) throw new Error('the JavaScript decoders differ on ' + hex(b));
  const f = run(() => fast.fromBytes(b, options)), fr = run(() => ref.fromBytes(b, options));
  if (!same(f, fr)) throw new Error('fromBytes differs on ' + hex(b));
  const c = runHex(() => fast.canonicalBytes(b, options), () => ref.canonicalBytes(b, options), 'canonicalBytes of ' + hex(b));
  const to = target(), withTo = { ...(options || {}), to };
  const ct = runHex(() => fast.canonicalBytes(b, withTo), () => ref.canonicalBytes(b, withTo), 'canonicalBytes with to of ' + hex(b));
  emit({
    k: 'decb', value: hex(b), options, geometry: g.v ?? null, code: g.code ?? null, line: l.v ?? null, lineCode: l.code ?? null,
    string: f.v ?? null, stringCode: f.code ?? null, canonical: c.v ?? null, canonicalCode: c.code ?? null,
    to, canonicalTo: ct.v ?? null, canonicalToCode: ct.code ?? null,
  });
}

let encoded = 0, refused = 0, decoded = 0, values = 0;
for (let i = 0; i < geometries; i++) {
  const t = int(7), d = rnd() < 0.7 ? 2 : rnd() < 0.5 ? 3 : 4;
  const p = rnd() < 0.6 ? 5 + int(3) : rnd() < 0.95 ? int(13) : 13 + int(3);
  const options = { precision: p };
  if (rnd() < 0.5) options.zPrecision = int(13);
  if (rnd() < 0.5) options.mPrecision = int(13);
  if (rnd() < 0.15) options.checksum = pick([true, 'short']);
  const g = geometry(t, d, 10 ** -Math.min(p, 9), rnd() < 0.05, 0);
  let s;
  try { s = fast.encode(g, { ...options, favor: 'size' }); } catch (e) { if (!(e instanceof RangeError || e instanceof TypeError)) throw e; refused++; continue; }
  if (ref.encode(g, options) !== s) throw new Error('the JavaScript canonical encoders differ');
  const v = fast.encodeBytes(g, { ...options, favor: 'size' });
  if (hex(ref.encodeBytes(g, options)) !== hex(v) || hex(fast.toBytes(s)) !== hex(v)) throw new Error('the JavaScript canonical values differ');
  emit({ k: 'enc', input: g, options, string: s, binary: hex(v) });
  encoded++;
  const other = fast.encode(g, options);
  for (const base of other === s ? [s] : [s, other]) {
    decodeCase(base); decoded++;
    for (let k = 0; k < 4; k++) { decodeCase(damage(base)); decoded++; }
    const value = fast.toBytes(base);
    valueCase(value); values++;
    for (let k = 0; k < 4; k++) { valueCase(damageBytes(value)); values++; }
  }
}
process.stdout.write(out.join('\n') + '\n');
process.stderr.write(`jsdiff: ${encoded} geometries (${refused} refused), ${decoded} strings and ${values} values to decode\n`);
