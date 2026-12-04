// What a decoder of binary values makes of bytes that aren't a value, and a
// decoder of strings of a value: the numbers of SPEC.md section 23.7.
//   node scripts/foreign-bytes.js
// A binary value isn't marked, so this asks how often the wrong thing
// decodes anyway:
//   - the characters of a valid string, given as bytes
//   - a valid value, given as a string, each byte a character
//   - WKB and EWKB in both byte orders, GeoPackage geometries, TWKB, encoded
//     polylines and GeoJSON text, all given as bytes
//   - random bytes, a million of each length
// The strings are every string of vectors/decode.json and the test corpus
// (test/corpus.js) written by both encoders with each kind of check. The
// other formats are written from the corpus's geometries. The random bytes
// come from a seeded generator, so every run prints the same numbers. It
// takes about half a minute.
import { readFileSync } from 'node:fs';
import { decode, decodeValue, encode, toValue } from '../src/geotini.js';
import { corpus, lines } from '../test/corpus.js';
import { rng } from '../test/lib.js';

Error.stackTraceLimit = 0; // nearly every call throws, and a stack trace is most of what a throw costs
const num = (x) => x.toLocaleString('en-US');
const big = { maxPositions: Infinity };
const codeOf = (fn, x, options) => { try { fn(x, options); return 'decode'; } catch (e) { if (!e.code) throw e; return e.code; } };
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const latin1 = (v) => { let s = ''; for (let i = 0; i < v.length; i++) s += String.fromCharCode(v[i]); return s; };
function tally(name, items, fn, options) {
  const h = {}; let n = 0, first = null;
  for (const x of items) { const c = codeOf(fn, x, options); h[c] = (h[c] || 0) + 1; n++; if (c === 'decode' && first === null) first = x; }
  const rest = Object.entries(h).filter(([k]) => k !== 'decode').sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${num(v)}`).join(', ');
  console.log(`- ${name}: ${num(h.decode || 0)} of ${num(n)} decode. Refused: ${rest}`);
  return first;
}

// ---------------------------------------------------------------- strings and values

const strings = new Set(), geometries = [];
for (const c of JSON.parse(readFileSync(new URL('../../../vectors/decode.json', import.meta.url), 'utf8')).cases) if (!c.options) strings.add(c.string);
for (const c of corpus()) {
  geometries.push(c.geometry);
  for (const checksum of [false, 'short', true]) for (const favor of [undefined, 'size']) strings.add(encode(c.geometry, { precision: c.precision, ...c.options, checksum, favor }));
}
const all = [...strings], values = all.map((s) => toValue(s, big));
console.log(`${num(all.length)} valid strings and their values, and ${num(geometries.length)} geometries for the other formats\n`);

const asValue = all.map(ascii);
const first = tally('the characters of a string, as a value', asValue, decodeValue, big);
if (first) { const s = latin1(first); console.log(`    the first is ${s}: as a string ${JSON.stringify(decode(s))}, as a value ${JSON.stringify(decodeValue(first)).slice(0, 140)}`); }
tally('the same, with a check required', asValue, decodeValue, { ...big, checksum: true });
const ALPHA = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_');
const inAlphabet = values.filter((v) => v.every((b) => ALPHA.has(String.fromCharCode(b))));
tally('a value, as a string', values.map(latin1), decode, big);
console.log(`    values whose bytes are all characters of the alphabet: ${num(inAlphabet.length)}` + (inAlphabet.length ? `, of ${[...new Set(inAlphabet.map((v) => v.length))].sort((a, b) => a - b).join(', ')} bytes` : ''));
// The short ones that could be: every value of 1 and 2 bytes made of alphabet characters.
{
  const found = [];
  for (const a of ALPHA) { if (codeOf(decodeValue, ascii(a)) === 'decode') found.push(a); for (const b of ALPHA) if (codeOf(decodeValue, ascii(a + b)) === 'decode') found.push(a + b); }
  console.log(`    values of 1 and 2 bytes that are alphabet characters: ${found.join(', ') || 'none'}; valid as strings too: ${found.filter((s) => codeOf(decode, s) === 'decode').join(', ') || 'none'}`);
}

// ---------------------------------------------------------------- other formats

// WKB: a byte for the byte order, the type, then counts and doubles.
// EWKB sets a flag in the type and puts the SRID after it.
function wkb(g, little, srid) {
  const out = [];
  const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v, little); out.push(...b); };
  const f64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, little); out.push(...b); };
  const dims = (c) => (typeof c[0] === 'number' ? c.length : c.length ? dims(c[0]) : 2);
  const TYPE = { Point: 1, LineString: 2, Polygon: 3, MultiPoint: 4, MultiLineString: 5, MultiPolygon: 6, GeometryCollection: 7 };
  const head = (type, d, top) => { out.push(little ? 1 : 0); u32((TYPE[type] + (d > 2 ? 1000 * (d === 3 ? 1 : 3) : 0) | (top && srid ? 0x20000000 : 0)) >>> 0); if (top && srid) u32(srid); };
  const pos = (p) => { for (const x of p) f64(x); };
  const write = (g, top) => {
    if (g.type === 'GeometryCollection') { head(g.type, 2, top); u32(g.geometries.length); for (const m of g.geometries) write(m, false); return; }
    const c = g.coordinates, d = dims(c);
    head(g.type, d, top);
    if (g.type === 'Point') { if (c.length) pos(c); else { f64(NaN); f64(NaN); } }
    else if (g.type === 'LineString') { u32(c.length); c.forEach(pos); }
    else if (g.type === 'Polygon') { u32(c.length); for (const ring of c) { u32(ring.length); ring.forEach(pos); } }
    else { u32(c.length); for (const part of c) write({ type: g.type.slice(5), coordinates: part }, false); }
  };
  write(g, true);
  return Uint8Array.from(out);
}
console.log('');
tally('WKB, little endian', geometries.map((g) => wkb(g, true)), decodeValue, big);
tally('WKB, big endian', geometries.map((g) => wkb(g, false)), decodeValue, big);
tally('EWKB with SRID 4326, little endian', geometries.map((g) => wkb(g, true, 4326)), decodeValue, big);
tally('EWKB with SRID 4326, big endian', geometries.map((g) => wkb(g, false, 4326)), decodeValue, big);

// GeoPackage: G, P, a version byte, a byte of flags (bit 0 little endian,
// bits 1 to 3 the kind of envelope, bit 4 an empty geometry), the SRS id,
// the envelope, then WKB. An empty geometry sets bit 4 and has no envelope
// (GeoPackage 1.4, requirement 152), so it's written once, without one:
// before, the 7 empty geometries of the corpus went in without the flag,
// and with an envelope too, 56 blobs GeoPackage doesn't allow.
const empty = (g) => (g.type === 'GeometryCollection' ? g.geometries.every(empty) : !JSON.stringify(g.coordinates).match(/\d/));
function gpkg(g, envelope, srs) {
  const head = [0x47, 0x50, 0, 1 | (envelope ? 2 : 0) | (empty(g) ? 16 : 0)];
  const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, srs, true); head.push(...b);
  if (envelope) {
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    const walk = (c) => { if (typeof c[0] === 'number') { minx = Math.min(minx, c[0]); maxx = Math.max(maxx, c[0]); miny = Math.min(miny, c[1]); maxy = Math.max(maxy, c[1]); } else c.forEach(walk); };
    const geo = (x) => (x.type === 'GeometryCollection' ? x.geometries.forEach(geo) : walk(x.coordinates));
    geo(g);
    for (const v of [minx, maxx, miny, maxy]) { const d = new Uint8Array(8); new DataView(d.buffer).setFloat64(0, Number.isFinite(v) ? v : 0, true); head.push(...d); }
  }
  return Uint8Array.from([...head, ...wkb(g, true)]);
}
const packages = [];
for (const srs of [4326, 3857, 0, -1]) for (const envelope of [false, true]) for (const g of geometries) if (!(envelope && empty(g))) packages.push(gpkg(g, envelope, srs));
tally('GeoPackage geometries, with and without an envelope, at SRS 4326, 3857, 0 and -1', packages, decodeValue, big);

// TWKB: type and precision, a byte of metadata, then zigzag varints.
function twkb(g, precision) {
  const out = [], f = 10 ** precision, zz = (v) => (v < 0 ? -2 * v - 1 : 2 * v);
  const varint = (v) => { while (v > 127) { out.push((v % 128) | 128); v = Math.floor(v / 128); } out.push(v); };
  out.push((g.type === 'Point' ? 1 : 2) | (zz(precision) << 4), 0);
  let px = 0, py = 0;
  const pos = (p) => { const x = Math.round(p[0] * f), y = Math.round(p[1] * f); varint(zz(x - px)); varint(zz(y - py)); px = x; py = y; };
  if (g.type === 'Point') pos(g.coordinates); else { varint(g.coordinates.length); g.coordinates.forEach(pos); }
  return Uint8Array.from(out);
}
const flat = geometries.filter((g) => (g.type === 'Point' && g.coordinates.length === 2) || (g.type === 'LineString' && g.coordinates.length && g.coordinates[0].length === 2));
tally('TWKB Points and LineStrings at precisions 5 and 6', [...flat.map((g) => twkb(g, 5)), ...flat.map((g) => twkb(g, 6))], decodeValue, big);
// Google's encoded polyline, as the bytes of its text.
function polyline(pts, f) {
  let s = '', pa = 0, pb = 0;
  const put = (v) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { s += String.fromCharCode((32 | (v & 31)) + 63); v >>>= 5; } s += String.fromCharCode(v + 63); };
  for (const [lat, lng] of pts) { const a = Math.round(lat * f), b = Math.round(lng * f); put(a - pa); put(b - pb); pa = a; pb = b; }
  return s;
}
tally('encoded polylines at precision 5, as bytes', lines().filter((l) => l.precision <= 6).map((l) => ascii(polyline(l.points, 1e5))), decodeValue, big);
tally('GeoJSON text, as bytes', geometries.map((g) => ascii(JSON.stringify(g))), decodeValue, big);

// ---------------------------------------------------------------- random bytes

const r = rng(0x5eed), N = 1000000;
console.log(`\nRandom bytes: how many of ${num(N)} decode as a value\n\n| Bytes | Decode | With a check required |\n|--:|--:|--:|`);
for (const len of [1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 24, 32, 48]) {
  let ok = 0, checked = 0; const v = new Uint8Array(len);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < len; j++) v[j] = (r() * 256) | 0;
    if (codeOf(decodeValue, v) === 'decode') { ok++; if (codeOf(decodeValue, v, { checksum: true }) === 'decode') checked++; }
  }
  console.log(`| ${len} | ${num(ok)} | ${num(checked)} |`);
}
