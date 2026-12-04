// Writes the conformance vectors in this folder from the JavaScript
// implementation in src/js, or checks that the committed files match.
//
//   node vectors/generate.mjs           rewrite the six files
//   node vectors/generate.mjs --check   exit 1 if any file would change
//   node vectors/generate.mjs --text    with either: the four files as they were before
//                                       the binary form, without its fields
//
// encode.json holds what the canonical encoder writes (SPEC.md section 16.4).
// Its strings come from the reference codec (src/js/src/reference.js), and
// the fast codec's favor: 'size' (src/js/src/geotini.js) must write the same
// ones, or this fails. decode.json and invalid.json come from the reference
// decoder, and the fast decoder must agree on every case.
//
// encode-informative.json holds what the fast codec's default and
// favor: 'speed' encoders write. It isn't normative: for those settings any
// valid string that decodes to the same values is as good (README.md here).
//
// The binary form (SPEC.md section 23) is in the same cases: `binary` is the
// value of a case's string, in hexadecimal. binary-decode.json and
// binary-invalid.json hold the cases a string can't carry: values that are
// refused, and limits that count bytes.
//
// Cases are added at the end of a file. A case that's there keeps its string
// and its answer: that's what version 1 means.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../src/js/src/geotini.js';
import * as Ref from '../src/js/src/reference.js';
import { corpus, lines } from '../src/js/test/corpus.js';
import { rng, diff, bitsToB64, counts } from '../src/js/test/lib.js';

const check = process.argv.includes('--check');
// --text leaves the binary form out of the four files a string has: what
// they held before it was added. With --check against such files, it shows
// that adding the binary form changed nothing about a string.
const textOnly = process.argv.includes('--text');
const POW = (p) => 10 ** p;
const A = Ref.ALPHABET;
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// ---------------------------------------------------------------- inputs

const core = [
  { type: 'Point', coordinates: [] },
  { type: 'Point', coordinates: [0, 0] },
  { type: 'Point', coordinates: [-180, -90] },
  { type: 'Point', coordinates: [180, 90] },
  { type: 'Point', coordinates: [13.404954, 52.520008] },
  { type: 'Point', coordinates: [0.000005, -0.000015] },
  { type: 'Point', coordinates: [500, -1000] },
  { type: 'MultiPoint', coordinates: [] },
  { type: 'MultiPoint', coordinates: [[0, 0]] },
  { type: 'MultiPoint', coordinates: [[0, 0], [10, 20], [-10, -20], [10, 20], [10, 20]] },
  { type: 'MultiPoint', coordinates: [[3, 4], [5, 6], [3, 4]] },
  { type: 'LineString', coordinates: [] },
  { type: 'LineString', coordinates: [[1, 2]] },
  { type: 'LineString', coordinates: [[1, 2], [1, 2]] },
  { type: 'LineString', coordinates: [[1, 2], [3, 4], [1, 2]] },
  { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] },
  { type: 'MultiLineString', coordinates: [] },
  { type: 'MultiLineString', coordinates: [[], [[7, 8]], [[7, 8]]] },
  { type: 'MultiLineString', coordinates: [[], [[0, 0], [1, 1]], [[1, 1], [2, 2], [2, 3]], [[5, 5]]] },
  { type: 'Polygon', coordinates: [] },
  { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
  { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] },
  { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]], [], [[0.2, 0.1], [0.4, 0.1], [0.4, 0.3]]] },
  { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] },
  { type: 'Polygon', coordinates: [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]] },
  { type: 'MultiPolygon', coordinates: [] },
  { type: 'MultiPolygon', coordinates: [[], [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 0.5]]]] },
  { type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] },
  { type: 'GeometryCollection', geometries: [] },
  { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [] }, { type: 'LineString', coordinates: [] }, { type: 'Polygon', coordinates: [[]] }, { type: 'GeometryCollection', geometries: [] }] },
  { type: 'GeometryCollection', geometries: [
    { type: 'Point', coordinates: [] },
    { type: 'Point', coordinates: [13.4, 52.5] },
    { type: 'LineString', coordinates: [[13.4, 52.5], [13.41, 52.51]] },
    { type: 'Polygon', coordinates: [[[13.4, 52.5], [13.401, 52.5], [13.401, 52.501], [13.4, 52.501], [13.4, 52.5]]] },
    { type: 'GeometryCollection', geometries: [{ type: 'MultiPoint', coordinates: [[13.4, 52.5], [13.41, 52.51]] }] },
  ] },
];
let deep = { type: 'Point', coordinates: [1, 2] };
for (let i = 0; i < 32; i++) deep = { type: 'GeometryCollection', geometries: [deep] };

const track = (n, lat, lng, z, t) => Array.from({ length: n }, (_, i) => [lng + i * 0.0001 + (i % 3) * 0.00002, lat + i * 0.00005 - (i % 4) * 0.00001, z + (i < n / 2 ? 0 : i * 0.5) + (i % 5) * 0.1, t + i * 5 + (i % 7 === 0 ? 1 : 0)]);
const zm = [
  [{ type: 'Point', coordinates: [13.404954, 52.520008, 34.5] }, { zPrecision: 1 }],
  [{ type: 'Polygon', coordinates: [[[13.4, 52.5, 34.5], [13.401, 52.5, 34.5], [13.401, 52.501, 35.2], [13.4, 52.501, 35.2], [13.4, 52.5, 34.5]]] }, { zPrecision: 1 }],
  [{ type: 'LineString', coordinates: Array.from({ length: 40 }, (_, i) => [13.4 + i * 0.0001, 52.5 + i * 0.00005, 100 + (i < 20 ? 0 : i * 0.5), 1700000000 + i * 5]) }, { zPrecision: 1, mPrecision: 0 }],
  [{ type: 'MultiPoint', coordinates: [[1, 2, 3, 4], [5, 6, 7, 8], [1, 2, 3, 4]] }, { zPrecision: 2, mPrecision: 3 }],
  // Z and M in more than one path: what's carried through the string and what starts again in each path
  [{ type: 'MultiLineString', coordinates: [track(21, 52.5, 13.4, 617.3, 1700817826), track(1, 52.6, 13.5, 20, 1700900000), [], track(37, 48.2, 16.3, 151.2, 1700950199), track(18, 48.3, 16.4, 888.3, 1700646115)] }, { zPrecision: 1, mPrecision: 0 }],
  [{ type: 'GeometryCollection', geometries: [
    { type: 'Point', coordinates: [16.37, 48.2, 171, 5] },
    { type: 'Polygon', coordinates: [track(5, 48.21, 16.37, 180, 9).concat([track(5, 48.21, 16.37, 180, 9)[0]]), track(4, 48.2101, 16.3701, 181, 60)] },
    { type: 'LineString', coordinates: track(19, 48.22, 16.38, 190, 100) },
    { type: 'Point', coordinates: [] },
    { type: 'MultiPoint', coordinates: track(3, 48.23, 16.39, 200, 200) },
  ] }, { zPrecision: 1, mPrecision: 0 }],
  // a line that comes back to its first position but not its first Z: open
  [{ type: 'LineString', coordinates: [[1, 2, 3], [4, 5, 6], [1, 2, 7]] }, { zPrecision: 0 }],
  [{ type: 'LineString', coordinates: [[1, 2, 3], [4, 5, 6], [1, 2, 3]] }, { zPrecision: 0 }],
];

const edge = [[0, 0], [0.000005, -0.000005], [0.000015, -0.000015], [0.000004999999999, -0.000004999999999], [90, 180], [-90, -180], [89.99999, -179.99999], [0.5, -0.5], [1.5, -1.5], [2.5, -2.5], [12.345678901234, -98.765432109876], [48.2, 16.37]];

// ---------------------------------------------------------------- helpers

const opts = (o) => {
  const out = {};
  for (const k of ['precision', 'zPrecision', 'mPrecision', 'checksum', 'favor']) if (o[k] !== undefined && o[k] !== false) out[k] = o[k];
  return out;
};
// What an encoder refuses is a TypeError or a RangeError; anything else is a bug here.
// For the calls that force a mode or a form, where a refusal says the mode
// can't write the geometry. The cases an encoder writes on its own go
// through fits() below.
const tryEnc = (fn, x, o) => { try { return fn(x, o); } catch (e) { if (e instanceof TypeError || e instanceof RangeError) return null; throw e; } };
// Whether every coordinate of an input fits its precision: the rounded
// integer within 2^50 either way (SPEC.md section 16.2). The loops below run
// the same inputs over every precision, and at the high ones most of them
// don't fit. Those are skipped here, by this rule and counted, and anything
// else an encoder refuses stops the run. They used to be dropped by catching
// the encoder's error, whatever it was, and that hid that no case had Z at
// precision 15.
const LIMIT = 2 ** 50;
const fitsAt = (x, p) => { const v = x * 10 ** p, r = v < 0 ? -Math.round(-v) : Math.round(v); return r >= -LIMIT && r <= LIMIT; };
function fits(input, o) {
  const p = o.precision ?? 5, ps = [p, p, o.zPrecision ?? p, o.mPrecision ?? p];
  const walk = (c) => (typeof c[0] === 'number' ? c.every((x, i) => fitsAt(x, ps[i])) : c.every(walk));
  const geo = (g) => (g.type === 'Feature' ? geo(g.geometry) : g.type === 'GeometryCollection' ? g.geometries.every(geo) : walk(g.coordinates));
  return Array.isArray(input) ? walk(input) : geo(input);
}
const skipped = new Set();
const skip = (kind, input, o) => { skipped.add(kind + JSON.stringify(o) + JSON.stringify(input).slice(0, 300)); };
const swapped = (pts) => pts.map(([a, b, ...e]) => [b, a, ...e]);

// The integer behind each decoded double: decoding divides the integer by
// 10^p, and for |integer| <= 2^50 exactly one integer gives each double.
function integer(x, p) {
  const f = POW(p), q = Math.round(x * f);
  for (const c of [q, q - 1, q + 1]) if (c / f === x) return c + 0;
  throw new Error(`no integer for ${x} at ${p}`);
}
const ints = (pos, o) => pos.map((v, i) => integer(v, i < 2 ? o.precision : i === 2 ? o.zPrecision : o.mPrecision));
function integersOf(g, o) {
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((x) => integersOf(x, o)) };
  const walk = (c) => (c.length && typeof c[0] === 'number' ? ints(c, o) : c.map(walk));
  return { type: g.type, coordinates: walk(g.coordinates) };
}

// Bits for strings no encoder writes. ext is the extended header, count a
// count, sized a sized number, and fields the bits the reference encoder
// writes for a geometry, one entry per field with its label.
const bin = (v, n) => v.toString(2).padStart(n, '0');
const ext = (type, prec, o = {}) => '1110' + bin(type, 3) + bin(prec, 4) + (o.wide ? 1 : 0) + (o.open ? 1 : 0) + (o.z ? 1 : 0) + (o.m ? 1 : 0) + bin(o.check || 0, 2);
const count = (n) => bin(n + 8, 2 * (((n >>> 3) + 1).toString(2).length - 1) + 4);
const sized = (v) => { const z = v < 0 ? -2 * v - 1 : 2 * v, n = z === 0 ? 0 : z.toString(2).length; return bin(n, 6) + (n ? bin(z, n) : ''); };
const fields = (g, o) => { const out = []; Ref.encode(g, o, (label, bits) => out.push({ label, bits })); return out; };
const joined = (fs) => fs.map((f) => f.bits).join('');
// The string for some bits, with a check over its characters when asked: 1
// is the short one (2 characters), 2 the full one (6).
const sum = (s, kind) => { const c = Ref.crc32c(s), t = A[c >>> 26] + A[(c >>> 20) & 63]; return s + (kind === 1 ? t : t + A[(c >>> 14) & 63] + A[(c >>> 8) & 63] + A[(c >>> 2) & 63] + A[(c << 4) & 63]); };
const b64 = (bits, kind = 0) => (kind ? sum(bitsToB64(bits), kind) : bitsToB64(bits));
// The Rice-T6 bits of a pair: both classes, both remainders, both tails (SPEC.md section 8).
const rice = (z, k) => { const q = Math.floor(z / 2 ** k), n = q < 6 ? 0 : (q - 2).toString(2).length - 1; return { c: '0'.repeat(q < 6 ? q : n + 4) + '1', f: k ? bin(z % 2 ** k, k) : '', e: n ? bin(q - 2 - 2 ** n, n) : '' }; };
const pairBits = (z1, z2, k1, k2) => { const a = rice(z1, k1), b = rice(z2, k2); return a.c + b.c + a.f + b.f + a.e + b.e; };

// ---------------------------------------------------------------- cases

const encodeCases = [], informativeCases = [], decodeCases = [], invalidCases = [];
const seen = new Set();

// The value of a string that decodes (SPEC.md section 23.6): what a case
// says of its string, it says of this value too. Both codecs must convert
// the string to it and back, decode it to the same result under the same
// options, write it again from its geometry and coding choices, and give
// the value of the canonical string as its canonical value. A value is never
// longer than its string, so a maxLength the string passes, the value passes.
const paddings = new Set();
function valueOf(str, kind, g, h, options, canonical) {
  const value = Ref.toValue(str, options), x = hex(value), canon = hex(Ref.toValue(canonical));
  paddings.add(h.checksum + ' ' + ((value.length - (h.checksum === true ? 4 : h.checksum === 'short' ? 2 : 0)) * 8 - h.bits));
  if (hex(Fast.toValue(str, options)) !== x) throw new Error(`the codecs disagree on the value of ${str}`);
  for (const [name, M] of [['reference', Ref], ['fast', Fast]]) {
    const d = diff(kind === 'line' ? M.decodeLineValue(value, options) : M.decodeValue(value, options), g);
    if (d) throw new Error(`the ${name} codec decodes the value of ${str} differently: ${d}`);
    if (M.fromValue(value, options) !== str) throw new Error(`the ${name} codec doesn't turn the value of ${str} back into it`);
    if (hex(M.canonicalValue(value, options)) !== canon) throw new Error(`the ${name} codec's canonical value for ${str} isn't the value of its canonical string`);
  }
  const hb = Ref.inspectValue(value, options);
  if (hb.bits !== h.bits || JSON.stringify(hb.choices) !== JSON.stringify(h.choices)) throw new Error(`${str} and its value differ in their bits or their coding choices`);
  const same = { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum };
  if (hex(Ref.encodeValue(h.geometry, { ...same, choices: h.choices })) !== x) throw new Error(`the value of ${str} isn't what its geometry and coding choices give`);
  return value;
}

// options, when given, are the decoder's: a required check and the limits
// of SPEC.md section 14. The case then says that the string decodes with
// them.
function addDecode(str, kind, why, options) {
  const key = kind + ' ' + (options ? JSON.stringify(options) + ' ' : '') + str;
  if (seen.has(key)) return;
  seen.add(key);
  const h = Ref.inspect(str, options);
  const g = kind === 'line' ? Ref.decodeLine(str, options) : h.geometry;
  const d = diff(kind === 'line' ? Fast.decodeLine(str, options) : Fast.decode(str, options), g);
  if (d) throw new Error(`the codecs disagree on ${str}: ${d}`);
  // A valid string is its geometry, its header options and its coding
  // choices, and nothing else: written again from those, it's the same
  // string (SPEC.md section 16.3).
  const same = { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum };
  if (Ref.encode(h.geometry, { ...same, choices: h.choices }) !== str) throw new Error(`${str} isn't what its geometry and coding choices give`);
  const canonical = Ref.canonical(str);
  if (Fast.canonical(str) !== canonical) throw new Error(`the codecs disagree on the canonical form of ${str}`);
  const p = { precision: h.precision, zPrecision: h.zPrecision ?? null, mPrecision: h.mPrecision ?? null };
  const c = { kind, string: str, binary: hex(valueOf(str, kind, g, h, options, canonical)), precision: h.precision };
  if (p.zPrecision !== null) c.zPrecision = p.zPrecision;
  if (p.mPrecision !== null) c.mPrecision = p.mPrecision;
  if (kind === 'line') Object.assign(c, { line: g, integers: g.map((pt) => ints(pt, p)) });
  else Object.assign(c, { geometry: g, integers: integersOf(g, p) });
  c.canonical = canonical === str ? true : canonical;
  if (canonical !== str) c.canonicalBinary = hex(Ref.toValue(canonical));
  if (why) c.why = why;
  if (options) c.options = options;
  decodeCases.push(c);
}

// A normative case: the canonical string for an input. A LineString also
// goes through encodeLine, which must write the same string.
function addEncode(kind, input, o, why) {
  const base = { ...o };
  delete base.favor;
  if (!fits(input, base)) { skip(kind, input, base); return null; }
  const string = (kind === 'line' ? Ref.encodeLine : Ref.encode)(input, base);
  const fast = (kind === 'line' ? Fast.encodeLine : Fast.encode)(input, { ...base, favor: 'size' });
  if (fast !== string) throw new Error(`the codecs write different canonical strings: ${fast} / ${string}`);
  if (kind === 'geometry' && input.type === 'LineString') {
    const pts = swapped(input.coordinates);
    if (Ref.encodeLine(pts, base) !== string || Fast.encodeLine(pts, { ...base, favor: 'size' }) !== string) throw new Error(`encodeLine and encode differ for ${string}`);
  }
  // The canonical value: what the canonical encoder writes in binary, which
  // is the value of its string.
  const binary = hex((kind === 'line' ? Ref.encodeLineValue : Ref.encodeValue)(input, base));
  if (hex((kind === 'line' ? Fast.encodeLineValue : Fast.encodeValue)(input, { ...base, favor: 'size' })) !== binary) throw new Error(`the codecs write different canonical values for ${string}`);
  if (hex(Ref.toValue(string)) !== binary) throw new Error(`the canonical value isn't the value of the canonical string ${string}`);
  if (kind === 'geometry' && input.type === 'LineString') {
    const pts = swapped(input.coordinates);
    if (hex(Ref.encodeLineValue(pts, base)) !== binary || hex(Fast.encodeLineValue(pts, { ...base, favor: 'size' })) !== binary) throw new Error(`encodeLineValue and encodeValue differ for ${string}`);
  }
  const c = { kind, input, options: { ...opts(base), favor: 'size' }, string, binary };
  if (why) c.why = why;
  encodeCases.push(c);
  addDecode(string, kind);
  if (kind === 'geometry' && input.type === 'LineString' && string.length < 60) addDecode(string, 'line');
  return string;
}
// An informative case: what the fast codec's default or 'speed' encoder writes.
function addInformative(kind, input, o, favors = [undefined, 'speed']) {
  const base = { ...o };
  delete base.favor;
  if (!fits(input, base)) { skip(kind, input, base); return; }
  const canonical = (kind === 'line' ? Ref.encodeLine : Ref.encode)(input, base);
  for (const favor of favors) {
    const string = (kind === 'line' ? Fast.encodeLine : Fast.encode)(input, { ...base, favor });
    if (Ref.canonical(string) !== canonical) throw new Error(`favor ${favor} wrote ${string}, which isn't the same geometry as ${canonical}`);
    if (kind === 'geometry' && input.type === 'LineString' && Fast.encodeLine(swapped(input.coordinates), { ...base, favor }) !== string) throw new Error(`encodeLine and encode differ at favor ${favor} for ${string}`);
    const binary = hex((kind === 'line' ? Fast.encodeLineValue : Fast.encodeValue)(input, { ...base, favor }));
    if (hex(Fast.toValue(string)) !== binary) throw new Error(`favor ${favor} writes a value that isn't the value of its string ${string}`);
    if (kind === 'geometry' && input.type === 'LineString' && hex(Fast.encodeLineValue(swapped(input.coordinates), { ...base, favor })) !== binary) throw new Error(`encodeLineValue and encodeValue differ at favor ${favor} for ${string}`);
    informativeCases.push({ kind, input, options: opts({ ...base, favor }), string, binary });
    addDecode(string, kind);
  }
}
const both = (kind, input, o, why) => { addEncode(kind, input, o, why); addInformative(kind, input, o); };

// Every type and empty at every precision, with each kind of check at the
// precisions where the header or the anchor changes.
const EDGES = [0, 5, 6, 7, 8, 15];
for (const g of core) {
  for (let p = 0; p <= 15; p++) {
    for (const checksum of EDGES.includes(p) ? [false, true, 'short'] : [false]) {
      addEncode('geometry', g, { precision: p, checksum });
      if (EDGES.includes(p) && checksum !== 'short') addInformative('geometry', g, { precision: p, checksum });
    }
  }
}
both('geometry', deep, { precision: 5 });
// Z and M at every extra precision.
for (const [g, extra] of zm) {
  for (let x = 0; x <= 15; x++) {
    const o = { precision: 6, ...extra, zPrecision: x, checksum: x % 4 === 3 ? true : x % 4 === 1 ? 'short' : false };
    addEncode('geometry', g, o);
    if ([0, 1, 7, 15].includes(x)) addInformative('geometry', g, o);
  }
}
// Lines, in [lat, lng] order, at every precision.
for (let p = 0; p <= 15; p++) both('line', edge, { precision: p, checksum: p % 5 === 0 ? true : p % 5 === 1 ? 'short' : false });
both('line', [], { precision: 5 });
both('line', [[1, 2]], { precision: 6 });
both('line', [[1, 2, 3], [4, 5, 6], [1, 2, 3]], { precision: 5, zPrecision: 2 });
// encodeLine with Z and M at their own precisions, which it must honour
// exactly like encode. It once took both from precision.
{
  const lineZ = [[50, 14, 300], [50.001, 14.001, 301], [50.002, 14.0015, 299.75]];
  const lineZM = Array.from({ length: 70 }, (_, i) => [52.5 + i * 0.00005, 13.4 + i * 0.0001, 34.5 + (i % 9) * 0.25, 1700000000 + i * 5]);
  for (const x of [0, 2, 3, 9, 15]) both('line', lineZ, { precision: 5, zPrecision: x, checksum: x === 3 });
  for (const [z, m] of [[1, 0], [2, 3], [0, 0], [6, 1]]) both('line', lineZM, { precision: 6, zPrecision: z, mPrecision: m });
  both('line', lineZM.slice(0, 5), { precision: 7, zPrecision: 2, mPrecision: 0 });
  both('line', lineZM.slice(0, 3).map((p) => p.slice(0, 3)), { precision: 12, zPrecision: 3 });
}
// Half the synthetic corpus, and some of its lines through encodeLine.
corpus().forEach(({ geometry, options }, i) => {
  if (i % 2) return;
  const o = typeof options === 'number' ? { precision: options } : options;
  const checksum = i % 22 === 0 ? true : i % 22 === 2 ? 'short' : false;
  addEncode('geometry', geometry, { ...o, checksum });
  if (i % 8 === 0) addInformative('geometry', geometry, { ...o, checksum }, [i % 16 ? 'speed' : undefined]);
});
lines().forEach(({ precision, points }, i) => {
  if (i % 3 === 0) { addEncode('line', points, { precision }); addInformative('line', points, { precision }, [i % 2 ? 'speed' : undefined]); }
});

// Decode-only: every mode forced on the same paths, ordinary and wide, so
// all six predictors and all block escapes are read in strings the canonical
// encoder wouldn't write.
const forced = (g, o, why) => { for (let mode = 0; mode <= 5; mode++) { const s = tryEnc(Ref.encode, g, { ...o, mode }); if (s !== null) { addDecode(s, 'geometry', why); if (g.type === 'LineString' && s.length < 80) addDecode(s, 'line', why); } } };
const stairs = (m, closed, lat, lng, k = 1) => {
  const pts = [];
  for (let i = 0; i < m; i++) {
    pts.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
    if (i % 5 === 0) lng += 0.0004 * k;
    else if (i % 5 === 1) lat += 0.0003 * k;
    else if (i % 5 === 3) lng -= 0.0002 * k;
    else if (i % 5 === 4) lat -= 0.0001 * k;
  }
  if (closed) pts.push(pts[0].slice());
  return pts;
};
for (const m of [2, 3, 4, 5, 6, 16, 17, 18, 19, 33, 34, 35]) {
  for (const closed of [false, true]) {
    forced({ type: 'LineString', coordinates: stairs(m, closed, 51.5, -0.1) }, { precision: 6 });
    // wide by its precision, by a first position off the globe, and by integers beyond 32 bits
    if ([2, 4, 5, 17, 18, 34].includes(m)) {
      forced({ type: 'LineString', coordinates: stairs(m, closed, 51.5, -0.1) }, { precision: 9 }, 'wide: precision 9');
      forced({ type: 'LineString', coordinates: stairs(m, closed, 51.5, 359.9) }, { precision: 6 }, 'wide: the first position is off the globe');
      forced({ type: 'LineString', coordinates: stairs(m, closed, 5000000.5, 400000.1, 1000) }, { precision: 3 }, 'wide: integers beyond 32 bits');
    }
  }
}
const flat = { type: 'LineString', coordinates: Array.from({ length: 64 }, (_, i) => [10 + (i === 20 || i === 45 ? 0.00001 : 0), 50]) };
forced(flat, { precision: 5 });
for (const [g, o] of zm) forced(g, { precision: 6, ...o });
corpus().forEach(({ geometry, options }, i) => {
  if (i % 7) return;
  const o = typeof options === 'number' ? { precision: options } : options;
  const s = tryEnc(Ref.encode, geometry, { ...o, mode: (i / 7) % 6 });
  if (s) addDecode(s, 'geometry');
});
// Other coding choices for the same geometries: parameters one off the
// cheapest and the other predictor for Z and M. All valid, none canonical.
{
  const r = rng(0xc0d1);
  corpus().forEach(({ geometry, options }, i) => {
    if (i % 9 !== 4) return;
    const o = typeof options === 'number' ? { precision: options } : options;
    const h = Ref.inspect(Ref.encode(geometry, o));
    const k = h.choices.k.map((v) => (v >= 0 && r() < 0.3 ? (v < 24 && r() < 0.6 ? v + 1 : v > 0 ? v - 1 : v) : v));
    const pred = h.choices.pred.map((v) => (h.choices.k.length && r() < 0.5 ? 1 - v : v));
    const s = Ref.encode(geometry, { ...o, choices: { pred, modes: h.choices.modes, k } });
    addDecode(s, 'geometry', 'coding choices that are not the canonical ones');
  });
}

// ---------------------------------------------------------------- rules pinned one by one

// Rounding. Products that land within an ulp of .5: x * 10^p must be rounded
// to a double before the half is added (SPEC.md section 17). A fused
// multiply-add skips that rounding: Go on arm64 encoded 48.05 at precision 1
// as 480 instead of 481.
const halves = [[48.05, 1], [-48.05, 1], [0.15, 1], [1.005, 2], [-2.675, 2], [8.345, 2], [1.0000005, 6], [-50.000005, 6], [14.000005, 5], [0.0000125, 6], [123.4567895, 6], [-0.5, 0], [2.5, 0]];
for (const [x, p] of halves) {
  both('line', [[x, x / 2], [x / 3, x], [x, x / 2]], { precision: p });
  both('geometry', { type: 'Point', coordinates: [x, x / 2] }, { precision: p });
}
both('line', [[0, 48.05], ...Array.from({ length: 351 }, () => [0, 0]), [0, 48.05]], { precision: 1, checksum: true });
both('geometry', { type: 'Point', coordinates: [0.49999999999999994, 0] }, { precision: 0 }, 'rounds to 0: adding 0.5 in doubles gives 1');
both('geometry', { type: 'Point', coordinates: [-0.49999999999999994, -0.4] }, { precision: 0 }, 'rounds to 0, never -0');

// The edges of 32 bits: -2^31 is an ordinary integer, 2^31 needs a wide string.
for (const v of [2147483647, 2147483648, -2147483648, -2147483649]) {
  for (const g of [{ type: 'LineString', coordinates: [[0, 0], [v, 0]] }, { type: 'LineString', coordinates: [[0, 0], [0, v], [5, 5]] }, { type: 'MultiPoint', coordinates: [[1, 1], [v, v]] }]) {
    both('geometry', g, { precision: 0 }, 'the edge of 32 bits: ' + v);
    forced(g, { precision: 0 }, 'the edge of 32 bits: ' + v);
  }
}
// The edges of 2^50, which a wide string holds and nothing passes.
both('geometry', { type: 'Point', coordinates: [2 ** 50, -(2 ** 50)] }, { precision: 0 }, 'the bound 2^50 is inclusive');
both('geometry', { type: 'LineString', coordinates: [[-(2 ** 50), 2 ** 50], [2 ** 50, -(2 ** 50)], [0, 0], [2 ** 50, 2 ** 50]] }, { precision: 0 }, 'steps of 2^51');
forced({ type: 'LineString', coordinates: [[-(2 ** 50), 2 ** 50], [2 ** 50, -(2 ** 50)], [0, 0], [2 ** 50, 2 ** 50], [-(2 ** 50), 2 ** 50], [2 ** 50 - 3, 7]] }, { precision: 0 }, 'steps of 2^51: second differences that reach 2^53 are not a mode');
both('geometry', { type: 'LineString', coordinates: [[0, 0, -(2 ** 50), 2 ** 50], [0, 1, 2 ** 50, -(2 ** 50)], [1, 1, -(2 ** 50), 2 ** 50], [1, 2, 2 ** 50, 0]] }, { precision: 0, zPrecision: 0, mPrecision: 0 }, 'Z and M at the bound 2^50');
// Integers that fit 32 bits but sit outside the old fast-path circle x^2 + y^2 < 4.6e18.
for (const base of [1516000000, 1516575000, 2147480000]) {
  const sq = (x) => ({ type: 'Polygon', coordinates: [[[x, base], [x + 1000, base], [x + 1000, base + 600], [x, base + 600], [x, base]]] });
  both('geometry', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, sq(base), sq(base + 3000 > 2147483647 ? base - 3000 : base + 3000), sq(base + 6000 > 2147483647 ? base - 6000 : base + 6000)] }, { precision: 0 }, 'integers near the edge of 32 bits');
}
// One string per line: encodeLine and encode once wrote two for this one.
{
  const line = [[-9.765351, -36.147461], [-9.765371, -36.147468], [-9.765396, -36.147461], [-9.765424, -36.147465], [-9.765434, -36.14746], [-9.765443, -36.147458], [-9.76543, -36.147453], [-9.765422, -36.147461], [-9.765407, -36.147469], [-9.765376, -36.14748], [-9.765333, -36.147501], [-9.765286, -36.147535], [-9.76526, -36.147582], [-9.765252, -36.147643], [-9.765247, -36.147702], [-9.765263, -36.147746], [-9.76529, -36.147801], [-9.765351, -36.147461]];
  for (const n of [17, 18]) {
    const pts = n === 18 ? line : line.slice(0, 16).concat([line[0]]);
    both('line', pts, { precision: 5 }, 'a closed line through encodeLine');
    both('geometry', { type: 'LineString', coordinates: swapped(pts) }, { precision: 5 }, 'the same line through encode: the same string');
  }
}

// Arithmetic that only large steps show: products and sums that wrap, |x| of
// -2^31, the first wall's length past 32 bits.
both('geometry', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'LineString', coordinates: [[1073741824, 10], [1073741924, 20], [-1073741724, 25], [-1073741624, 40], [-1073741524, 60]] }] }, { precision: 0 });
forced({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'LineString', coordinates: [[1073741824, 10], [1073741924, 20], [-1073741724, 25], [-1073741624, 40], [-1073741524, 60]] }] }, { precision: 0 }, 'a step of -2^31: |x| is 2^31');
forced({ type: 'Polygon', coordinates: [[[0, 0], [2000000000, 2000000000], [2000000000, 2000000269], [2000000399, 2000000269], [2000000399, 2000000559], [0, 0]]] }, { precision: 0 }, 'a first wall of 2e9 + 2e9 units: its length is not a 32-bit sum');
for (const [coordinates, why] of [
  [[[0, 0], [5, -2147483648], [905, -2147483000], [1500, -2147482000], [1400, -2147481000]], 'a first step of -2^31 north: |x| is 2^31 when the frame is halved'],
  [[[0, 0], [-2147483648, 7], [-2147483000, 300], [-2147482000, 900], [-2147480000, 1000]], 'a first step of -2^31 east'],
  [[[0, 0], [-2147483648, 524288], [-2147383648, 524295], [-2147283648, 524300], [-2147183648, 524400]], 'a slope of 2^19 over -2^31: the divisor is not below 512'],
  [[[0, 0], [0, 1000], [5, -2147482648], [305, -2147482608], [400, -2147482000], [900, -2147481000]], 'a minor step of -2^31: its size is 2^31 when two frames are compared'],
  [[[0, 0], [10, 0], [13, -2], [8205, -2734], [16400, -5460]], 'a slope correction of -2731 halved: an arithmetic shift, -1366'],
  [[[0, 0], [10, 0], [13, 2], [8205, 2734], [16400, 5460]], 'a slope correction of 2730 halved'],
  [[[0, 0], [4096, 1], [-2147480552, 7], [-2147480000, 9]], 'a product 2048 below 2^31: adding the rounding term wraps'],
  [[[0, 0], [511, 511], [4607, 4607], [9000, 9001]], 'a slope over 511: the table, 4095'], [[[0, 0], [-511, 511], [-4607, 4607], [-9000, 9001]], 'a slope over -511'],
  [[[0, 0], [512, 512], [4608, 4608], [9000, 9001]], 'a slope over 512: the division, 4096'],
]) forced({ type: 'LineString', coordinates }, { precision: 0 }, why);
for (const [coordinates, why] of [
  [[[0, 0], [5000, 0], [5777, 262144], [777, 262150], [640, 131000], [0, 0]], 'a wall of exactly 2^18 units north: too long to become the frame'],
  [[[0, 0], [5000, 0], [5777, 262143], [777, 262150], [640, 131000], [0, 0]], 'a wall of 2^18 - 1 units north: the new frame'],
  [[[0, 0], [-63, 262144], [99937, 262200], [100000, 300], [50000, 150], [0, 0]], 'a first wall of exactly 2^18 units: halved once'],
  [[[0, 0], [-63, 262143], [99937, 262200], [100000, 300], [50000, 150], [0, 0]], 'a first wall of 2^18 - 1 units: not halved'],
]) forced({ type: 'Polygon', coordinates: [coordinates] }, { precision: 0 }, why);
// Closing corners whose distance back to the first point passes 32 bits: it wraps, in ordinary and wide strings.
forced({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'Polygon', coordinates: [[[0, -2000000000], [10, -2000000000], [10, 2000000000], [3, 2000000000], [3, 1999999990], [0, -2000000000]]] }] }, { precision: 0 }, 'a closing corner 4e9 units from the first point');
forced({ type: 'Polygon', coordinates: [[[0, 0], [0, 2000000000], [5, 4000000000], [9, 4000000000], [9, 3999999990], [0, 0]]] }, { precision: 0 }, 'wide: a closing corner 4e9 units from the first point');
forced({ type: 'Polygon', coordinates: [[[0, 0], [2000000000, 7], [4000000000, 5], [4000000000, 9000], [3999999990, 9000], [0, 0]]] }, { precision: 0 }, 'wide: a closing corner 4e9 units east of the first point');
// the same from a slanted first wall, so the corner is a projection and not a copy
forced({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'Polygon', coordinates: [[[0, -2000000000], [400, -1999999700], [100, 2000000000], [3, 2000000300], [50, 1999999990], [0, -2000000000]]] }] }, { precision: 0 }, 'a slanted closing corner 4e9 units from the first point');
forced({ type: 'Polygon', coordinates: [[[0, 0], [400, 300], [100, 2000000000], [90, 4000000000], [3, 4000000300], [50, 3999999990], [0, 0]]] }, { precision: 0 }, 'wide: a slanted closing corner 4e9 units from the first point');
{
  // tracks with glitches: mostly small steps, some across the globe
  const r = rng(0x911c);
  for (let t = 0; t < 12; t++) {
    const p = [5, 6, 7][t % 3], n = [9, 20, 40, 70][t % 4], pts = [];
    let lat = (r() - 0.5) * 100, lng = (r() - 0.5) * 300;
    for (let i = 0; i < n; i++) {
      if (r() < 0.12) { lat = (r() - 0.5) * 170; lng = (r() - 0.5) * 350; } else { lat += (r() - 0.3) * 0.0004; lng += (r() - 0.3) * 0.0007; }
      pts.push([Number(lng.toFixed(p)), Number(lat.toFixed(p))]);
    }
    if (t % 4 === 1) pts.push(pts[0].slice());
    const g = t % 3 === 2 ? { type: 'Polygon', coordinates: [pts.concat([pts[0]])] } : { type: 'LineString', coordinates: pts };
    forced(g, { precision: p }, 'steps across the globe: products and sums wrap');
    if (t < 4) both('geometry', g, { precision: p });
    // the same far outside the globe, in a wide string
    const far = g.type === 'Polygon' ? { type: 'Polygon', coordinates: [g.coordinates[0].map(([x, y]) => [x + 720, y - 360])] } : { type: 'LineString', coordinates: pts.map(([x, y]) => [x + 720, y - 360]) };
    forced(far, { precision: p }, 'wide, steps across the globe');
  }
}
// Ortho: 4096 cos² along the table, at the pole, and planar beyond 90
// degrees; closing corners of every kind; frames that halve.
{
  const r = rng(0x0c05);
  const walls = (lat, lng, n, size, turn, closed) => {
    const pts = [[lng, lat]];
    let a = turn, x = lng, y = lat;
    for (let i = 1; i < n; i++) { const len = size * (0.4 + r()); x += Math.cos(a) * len * 1.3; y += Math.sin(a) * len; pts.push([x, y]); a += (i % 2 ? 1 : -1) * Math.PI / 2 * (r() < 0.8 ? 1 : 0.5) + (r() - 0.5) * 0.02; }
    if (closed) pts.push(pts[0].slice());
    return pts;
  };
  // a path that starts beyond 90 degrees in an ordinary string: planar there too
  for (const p of [5, 6]) for (const n of [5, 9, 18]) {
    forced({ type: 'MultiPolygon', coordinates: [[walls(45, 13, n, 0.0003, r() * 3, true)], [walls(95.5, 13, n, 0.0003, r() * 3, true)], [walls(-120, 14, n, 0.0003, r() * 3, true), walls(-90.00001, 14, 5, 0.0002, r() * 3, true)]] }, { precision: p }, 'ortho from a path that starts beyond 90 degrees');
  }
  for (const lat of [0, 5.624, 5.626, 30, 44.99, 45, 60, 84.37, 84.38, 89.9, 89.99999, 90, -90, -89.99999, -45.5, -5.63]) {
    for (const p of [5, 7]) {
      for (const n of [4, 5, 9, 17, 18, 34]) {
        const g = { type: 'Polygon', coordinates: [walls(lat, 13 + lat / 10, n, lat > 89 || lat < -89 ? 0.000004 : 0.0003, r() * 3, true), walls(lat > 0 ? lat - 0.0001 : lat + 0.0001, 13.0001, 4, 0.00004, r() * 3, n % 2 === 0)] };
        const s = tryEnc(Ref.encode, g, { precision: p, mode: 3 });
        if (s) addDecode(s, 'geometry', 'ortho at latitude ' + lat);
        if (n === 9) addEncode('geometry', g, { precision: p });
      }
    }
  }
  // at precision 0 to 3, and paths that start beyond 90 degrees: the scale is 4096 there
  for (const [L, sign] of [[89, 1], [90, 1], [91, -1], [754974719, 1], [754974720, 1], [754974721, -1], [1e9, 1], [1509949440, -1], [1.5e9, 1], [2147470000, -1]]) {
    const y = sign * L, d = sign * (L > 1000 ? 7000 : -7);
    const g = { type: 'MultiPolygon', coordinates: [
      [[[10, 10], [13, 10], [13, 13], [10, 13], [10, 10]]],
      [[[0, y], [7000, y], [7000, y + d], [0, y + d], [0, y]]],
      [[[0, y], [3000, y], [3000, y + d / 7], [1000, y + d / 7], [1000, y + (3 * d) / 7], [0, y + (3 * d) / 7], [0, y]]],
    ] };
    both('geometry', g, { precision: 0 });
    forced(g, { precision: 0 }, 'ortho from a first latitude of ' + y + ' units at precision 0');
    forced({ type: 'Polygon', coordinates: [g.coordinates[2][0].map(([x, yy]) => [x / 1000, yy / 1000])] }, { precision: 3 }, 'ortho beyond 90 degrees at precision 3: wide and planar');
  }
  // walls of 2^18 units and more: the frame halves them; longest-wall updates at the limit
  for (const size of [262143, 262144, 262145, 524288, 3000000]) {
    const g = { type: 'Polygon', coordinates: [[[0, 0], [size, 0], [size, 100], [size + 262143, 100], [size + 262143, 262244], [size - 5, 262244], [size - 5, 300], [0, 300], [0, 0]]] };
    forced(g, { precision: 0 }, 'ortho walls around 2^18 units');
  }
}
// Wide ema: the smoothed step is a floor, also below zero.
{
  const r = rng(0xe3a);
  for (const [p, shift] of [[8, 0], [10, 0], [6, 720]]) {
    const pts = [];
    let lat = -12.73867094, lng = -4.71418616 + shift;
    for (let i = 0; i < 23; i++) { pts.push([Number(lng.toFixed(p)), Number(lat.toFixed(p))]); lat -= (r() - 0.45) * 0.0000031; lng -= (r() - 0.55) * 0.0000029; }
    forced({ type: 'LineString', coordinates: pts }, { precision: p }, 'wide: the ema step is floor((v + d) / 2)');
  }
}
// What the canonical encoder may and may not choose.
{
  const modeOf = (g, o) => Ref.inspect(Ref.encode(g, o)).choices.modes[0];
  const expectMode = (g, o, mode, why) => { if (modeOf(g, o) !== mode) throw new Error(`${why}: the canonical mode is ${modeOf(g, o)}, and this case is here for mode ${mode}`); both('geometry', g, o, why); };
  const r = rng(0xca70);
  // slope-fold with a step back of 60 degrees: below -2^29 the fold is that of the step plus 2^32
  {
    const pts = [];
    let lat = 400000000, lng = 1000000000;
    for (let i = 0; i < 60; i++) {
      pts.push([lng / 1e7, lat / 1e7]);
      const d = i === 30 ? -600000000 : 200 + Math.floor(r() * r() * 40000);
      lng += d; lat += Math.round(d / 2) + Math.floor(r() * 5) - 2;
    }
    expectMode({ type: 'LineString', coordinates: pts }, { precision: 7 }, 2, 'slope-fold with a step below -2^29');
  }
  // a noisy walk that stands still for a whole block: the parameter -2 through the long form
  for (const p of [5, 6]) {
    const pts = [];
    let lat = 48.2, lng = 16.3;
    for (let i = 0; i < 52; i++) { pts.push([Number(lng.toFixed(p)), Number(lat.toFixed(p))]); if (i < 16 || i >= 33) { lat += ((r() - 0.5) * 600) / 10 ** p; lng += ((r() - 0.5) * 600) / 10 ** p; } }
    expectMode({ type: 'LineString', coordinates: pts }, { precision: p }, 0, 'a noisy walk that stands still for a whole block');
  }
  // ema in a wide string, with steps below zero: the smoothed step is a floor
  for (const [p, shift] of [[8, 0], [9, 0], [6, 400]]) {
    const pts = [];
    let lat = 48.2, lng = 16.3 + shift;
    for (let i = 0; i < 70; i++) { pts.push([Number(lng.toFixed(p)), Number(lat.toFixed(p))]); lat -= (300 + (r() - 0.5) * 90) / 10 ** p; lng -= (500 + (r() - 0.5) * 90) / 10 ** p; }
    expectMode({ type: 'LineString', coordinates: pts }, { precision: p }, 4, 'ema in a wide string');
  }
  // a wide string whose second differences would reach 2^53: d2 and ema can't write it, however cheap the rest
  {
    const lat = [2 ** 50, -(2 ** 50), 2 ** 50], pts = [];
    for (let i = 0; i < 50; i++) pts.push([i * 777, i < 3 ? lat[i] : 2 ** 50 - (i - 2) * 12345]);
    both('geometry', { type: 'LineString', coordinates: pts }, { precision: 0 }, 'a second difference of 2^52: delta is the only mode left');
    // the same for Z: second differences only when every one fits
    both('geometry', { type: 'LineString', coordinates: pts.map(([x, y], i) => [i, i, y]) }, { precision: 0, zPrecision: 0 }, 'a second difference of 2^52 in Z: first differences');
  }
  // Z's predictor is chosen over the whole string, and every path starts from a step of 0
  both('geometry', { type: 'MultiLineString', coordinates: [[[0, 0, 0], [1, 1, 5000]], [[2, 2, 0], [3, 3, 5000]]] }, { precision: 5, zPrecision: 0 }, 'Z predictor: a tie, so first differences');
  both('geometry', { type: 'MultiLineString', coordinates: [[[0, 0, 0], [1, 1, 10], [2, 2, 0], [3, 3, 10], [4, 4, 0]], Array.from({ length: 21 }, (_, i) => [5 + i, 5 + i, i * 100])] }, { precision: 5, zPrecision: 0 }, 'Z predictor: second differences win over the whole string, not in its first path');
  // a first position off the globe by its longitude only
  both('geometry', { type: 'Point', coordinates: [180.00001, 45] }, { precision: 5 }, 'a first position off the globe by its longitude');
  both('geometry', { type: 'LineString', coordinates: [[-200, 10], [-199.9, 10.1], [-199.7, 10.1]] }, { precision: 5 }, 'a first position off the globe by its longitude');
  both('geometry', { type: 'Point', coordinates: [45, -90.00001] }, { precision: 5 }, 'a first position off the globe by its latitude');
  // projected coordinates: buildings in metres, far beyond 90 "degrees", where ortho takes its scale as planar
  const building = (x, y, w, h, a, notch) => {
    const c = Math.cos(a), s = Math.sin(a), shape = notch ? [[0, 0], [w, 0], [w, h * 0.4], [w * 0.4, h * 0.4], [w * 0.4, h], [0, h]] : [[0, 0], [w, 0], [w, h], [0, h]];
    const ring = shape.map(([u, v]) => [Number((x + u * c - v * s).toFixed(2)), Number((y + u * s + v * c).toFixed(2))]);
    return ring.concat([ring[0]]);
  };
  for (const [x, y, p] of [[500000, 5340000, 2], [1823456.7, 6141234.5, 2], [2000, 1000, 2], [-73000, 4100000, 0]]) {
    const g = { type: 'MultiPolygon', coordinates: Array.from({ length: 4 }, (_, i) => [building(x + i * 40, y + i * 15, 12 + i * 3, 8 + i, 0.3 + i * 0.4, i % 2)]) };
    expectMode(g, { precision: p }, 3, 'buildings in projected metres: ortho in a wide string, planar');
  }
}
// Parameters that only the long form reaches: -2 and -1 after a large one.
{
  const stop = (n, at, len, p) => Array.from({ length: n }, (_, i) => { const j = i < at ? i : i < at + len ? at : i - len; return [Number((16.3 + j * 0.00071 + (j % 3) * 0.00013).toFixed(p)), Number((48.2 + j * 0.00043 - (j % 4) * 0.00009).toFixed(p))]; });
  for (const p of [5, 6, 7]) {
    for (const [n, at, len] of [[90, 17, 40], [70, 1, 33], [100, 33, 50], [60, 20, 17], [80, 16, 33], [64, 32, 20]]) {
      const g = { type: 'LineString', coordinates: stop(n, at, len, p) };
      both('geometry', g, { precision: p }, 'a stop: blocks of zeros after a large parameter');
      forced(g, { precision: p }, 'a stop, every mode');
      forced({ type: 'LineString', coordinates: g.coordinates.map(([x, y]) => [x + 400, y]) }, { precision: p }, 'a stop in a wide string');
      // one point moves inside the stop: a sparse block through the long form
      const s = g.coordinates.map((c) => c.slice()); s[at + 9][0] = Number((s[at + 9][0] + 2 / 10 ** p).toFixed(p));
      both('geometry', { type: 'LineString', coordinates: s }, { precision: p }, 'a stop with one move: a sparse block after a large parameter');
    }
  }
  // Z that stops changing after it changed a lot, and M that never changes
  const z = Array.from({ length: 70 }, (_, i) => [16.3 + i * 0.0001, 48.2 + i * 0.00007, i < 20 ? 300 + i * i * 3.7 : 1783.3, 5]);
  both('geometry', { type: 'LineString', coordinates: z }, { precision: 6, zPrecision: 1, mPrecision: 0 }, 'Z stops changing: its parameter -1 through the long form');
  forced({ type: 'MultiLineString', coordinates: [z.slice(0, 30), z.slice(30)] }, { precision: 6, zPrecision: 1, mPrecision: 0 }, 'Z stops changing, every mode');
}
// The largest values each field holds.
{
  const o = { precision: 0 };
  // a step of -2^31 and of 2^31 - 1 on both axes, in every mode that can write it
  forced({ type: 'LineString', coordinates: [[0, 0], [-2147483648, 0], [-1, 2147483647], [-2147483648, -2147483648], [2147483647, 2147483647], [0, 0], [7, 7]] }, o, 'the largest 32-bit steps');
  forced({ type: 'MultiPoint', coordinates: [[0, 0], [2147483647, 2147483647], [-2147483648, -2147483648], [-2147483648, -2147483648], [2147483647, -2147483648]] }, o, 'the largest 32-bit steps');
  // sparse: a point that keeps its latitude and moves 2^31 east wraps to -2^31
  forced({ type: 'LineString', coordinates: [[0, 0], [0, 0], [0, 0], [-2147483648, 0], [-2147483648, 0], [-2147483648, 0], [-2147483647, 0]] }, o, 'a sparse block whose longitude value is the largest');
  const zmax = [[-140, -65, -(2 ** 50)], [-140, -65, 2 ** 50], [-140, -65, -(2 ** 50) + 1], [-140.00001, -65, 2 ** 50 - 1], [-140.00001, -65.00001, 0]];
  both('geometry', { type: 'LineString', coordinates: zmax }, { precision: 5, zPrecision: 0 }, 'Z from -2^50 to 2^50 and back');
  // the same with second differences and the parameter 0: the largest Rice classes there are
  const h = Ref.inspect(Ref.encode({ type: 'LineString', coordinates: zmax }, { precision: 5, zPrecision: 0 }));
  for (const pred of [0, 1]) for (const ke of [0, 1, 52]) {
    const k = h.choices.k.slice(); k[k.length - 1] = ke;
    const s = Ref.encode({ type: 'LineString', coordinates: zmax }, { precision: 5, zPrecision: 0, choices: { pred: [pred], modes: h.choices.modes, k } });
    addDecode(s, 'geometry', 'the largest values of an extra coordinate, parameter ' + ke);
  }
}

// ---------------------------------------------------------------- invalid

const codeOf = (fn, s, o) => { try { fn(s, o); return null; } catch (e) { if (!e.code) throw e; return e.code; } };
// The fast codec keeps decoder state in module variables. A code must not
// depend on what the previous call read, so each one is taken three times:
// as it comes, after a long valid string and after a one-character one.
const longValid = Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) });
const stateless = (fn, s, o) => {
  const a = codeOf(fn, s, o);
  Fast.decode(longValid);
  const b = codeOf(fn, s, o);
  Fast.decode('A');
  if (codeOf(fn, s, o) !== a || b !== a) throw new Error(`the fast codec's code for ${JSON.stringify(s)} depends on the previous call`);
  return a;
};
let wrongType = 0;
// expect, when given, is the code the case is there to show for decode().
// options are the decoder's, as in addDecode. only, 'geometry' or 'line',
// keeps the case to one entry point, and expect is then for that one.
function addInvalid(str, why, expect, options, only) {
  for (const [kind, f, r] of [['geometry', Fast.decode, Ref.decode], ['line', Fast.decodeLine, Ref.decodeLine]]) {
    if (only && kind !== only) continue;
    const key = 'x' + kind + ' ' + (options ? JSON.stringify(options) + ' ' : '') + str;
    if (seen.has(key)) continue;
    const a = stateless(f, str, options), b = codeOf(r, str, options);
    if (a !== b) throw new Error(`the codecs refuse ${JSON.stringify(str)} differently: ${a} / ${b}`);
    if (expect !== undefined && kind === (only ?? 'geometry') && b !== expect) throw new Error(`${JSON.stringify(str)} (${why}) is ${b}, not ${expect}`);
    if (b === null) continue; // valid after all, as a geometry or a line
    // Every string that isn't a LineString is WRONG_TYPE for decodeLine; keep a sample.
    if (b === 'WRONG_TYPE' && !why && wrongType++ % 20) continue;
    seen.add(key);
    invalidCases.push({ kind, string: str, code: b, ...(why ? { why } : {}), ...(options ? { options } : {}) });
  }
}
// A string built to be valid: it goes to decode.json, and this fails if it isn't.
const addValid = (str, why) => { addDecode(str, 'geometry', why); };

const pt = Ref.encode({ type: 'Point', coordinates: [13.404954, 52.520008] });
const most = '0'.repeat(23) + '1' + '1'.repeat(26); // the count 134,217,719
const p5 = '0'.repeat(49), p6 = '0'.repeat(55); // the first position at precision 5 and 6 with both short codes 0: (-65, -140) and (-15, -30)
const TR = 'TRUNCATED', NC = 'NON_CANONICAL', OR = 'OUT_OF_RANGE', UV = 'UNSUPPORTED_VERSION', BH = 'BAD_HEADER', CS = 'CHECKSUM';
const built = [
  // characters and the end of the string
  ['', 'empty string', TR], [pt.slice(0, -1) + '.', 'character outside the alphabet', 'BAD_CHARACTER'], [pt.slice(0, -1) + '+', 'base64 +', 'BAD_CHARACTER'], [pt.slice(0, -1) + '/', 'base64 /', 'BAD_CHARACTER'],
  [pt.slice(0, -1) + '=', 'padding =', 'BAD_CHARACTER'], [pt + ' ', 'space', 'BAD_CHARACTER'], [pt.slice(0, -1) + 'ő', 'non-ASCII', 'BAD_CHARACTER'], [pt.slice(0, -1), 'cut Point', TR],
  [pt + 'A', 'a character too many', 'TRAILING_DATA'], ['B', 'a 1 in the padding', 'TRAILING_DATA'], ['AA', 'empty Point and a character too many', 'TRAILING_DATA'],
  // headers
  ['8A', 'reserved 1111 header', UV], ['9A', 'reserved 1111 header', UV], ['-A', 'reserved 1111 header', UV], ['_A', 'reserved 1111 header', UV],
  ['1A', 'reserved 110101 header', UV], ['2A', 'reserved 110110 header', UV], ['3A', 'reserved 110111 header', UV],
  ['4', 'extended header cut after 6 bits', TR], ['4A', 'extended header cut after 12 bits', TR], [b64(ext(7, 5).slice(0, 12)), 'extended header with type 7, cut after 12 bits', TR],
  [b64(ext(7, 5) + '0'), 'extended type 7', UV], [b64(ext(7, 8) + '0'), 'extended type 7, and precision 8 without wide', UV],
  [b64(ext(0, 5, { check: 3 }) + '0'), 'check field 11', UV], [b64(ext(7, 5, { check: 3 }) + '0'), 'check field 11 and type 7', UV],
  [b64(ext(0, 5) + '0'), 'extended header for p5 without options', NC], [b64(ext(0, 6) + '0'), 'extended header for p6 without options', NC], [b64(ext(0, 7) + '0'), 'extended header for p7 without options', NC],
  [b64(ext(0, 5, { m: 1 }) + '0101 0 0'), 'M without Z is reserved', UV], [b64(ext(0, 9, { m: 1 }) + '0101 0 0'), 'M without Z, and precision 9 without wide', UV],
  [b64(ext(0, 8) + '0'), 'precision 8 without wide', BH], [b64(ext(0, 15, { z: 1 }) + '0101 0 0'), 'precision 15 without wide', BH], [b64(ext(1, 8, { open: 1 }) + '00 0 1000'), 'precision 8 without wide, and openRings on a LineString', BH],
  // the check comes before everything else the header says
  [b64(ext(7, 5, { check: 2 }) + '0', 2), 'type 7 under a full check that holds', UV], [b64(ext(7, 5, { check: 1 }) + '0', 1), 'type 7 under a short check that holds', UV],
  [b64(ext(7, 5, { check: 2 }) + '0') + 'AAAAAA', 'type 7 under a full check that fails', CS], [b64(ext(7, 5, { check: 1 }) + '0') + 'AA', 'type 7 under a short check that fails', CS],
  [b64(ext(0, 5, { m: 1, check: 2 }) + '0101 0 0', 2), 'M without Z under a check that holds', UV], [b64(ext(0, 5, { m: 1, check: 2 }) + '0101 0 0') + 'AAAAAA', 'M without Z under a check that fails', CS],
  [b64(ext(0, 8, { check: 1 }) + '0', 1), 'precision 8 without wide under a check that holds', BH], [b64(ext(0, 8, { check: 1 }) + '0') + 'AA', 'precision 8 without wide under a check that fails', CS],
  [b64(ext(1, 5, { open: 1, check: 2 }) + '00 0 1000', 2), 'openRings on a LineString under a check that holds', NC], [b64(ext(1, 5, { open: 1, check: 2 }) + '00 0 1000') + 'AAAAAA', 'openRings on a LineString under a check that fails', CS],
  [b64(ext(0, 5, { check: 2 }) + '0', 2).slice(0, 8), 'full check: a string under 9 characters', TR], [b64(ext(0, 5, { check: 1 }) + '0', 1).slice(0, 4), 'short check: a string under 5 characters', TR],
  [b64(ext(7, 5, { check: 2 }) + '0').padEnd(8, 'A'), 'full check and type 7: a string under 9 characters', TR], [b64(ext(0, 5, { check: 3 }) + '0').padEnd(4, 'A'), 'check field 11 in a string of 4 characters', UV],
  // options a string doesn't need
  [b64(ext(0, 5, { open: 1 }) + '0'), 'openRings on a Point', NC], [b64(ext(1, 5, { open: 1 }) + '00 0 1000'), 'openRings on a LineString', NC],
  [b64(ext(3, 5, { open: 1 }) + '00 1000'), 'openRings on a MultiPoint', NC], [b64(ext(4, 5, { open: 1 }) + '00 1000'), 'openRings on a MultiLineString', NC],
  [b64(ext(2, 5, { open: 1 }) + '00 0 1000'), 'openRings on a Polygon without rings', NC], [b64(ext(6, 5, { open: 1 }) + '1000'), 'openRings on an empty GeometryCollection', NC],
  [b64(ext(0, 5, { wide: 1 }) + '1' + sized(0) + sized(0)), 'wide Point at (0, 0)', NC], [b64(ext(0, 5, { wide: 1 }) + '0'), 'wide empty Point', NC],
  [b64(ext(0, 0, { wide: 1 }) + '1' + sized(-90) + sized(180)), 'wide Point at the corner of the globe', NC],
  [b64(ext(0, 5, { z: 1 }) + '0101 0 0'), 'Z on an empty Point', NC], [b64(ext(6, 5, { z: 1, m: 1 }) + '0101 0 0000 0 1000'), 'Z and M on an empty GeometryCollection', NC],
  [b64(ext(1, 5, { z: 1 }) + '0101 0 00 0 1000'), 'Z on an empty LineString', NC], [b64(ext(5, 6, { z: 1 }) + '0001 0 00 1000'), 'Z on an empty MultiPolygon', NC],
  // modes that predict nothing
  ...[['01', 1], ['10', 2], ['110', 3], ['1110', 4], ['1111', 5]].flatMap(([bits, md]) => [
    [b64('0010' + bits + '0 1000'), `mode ${md} on an empty LineString`, NC], [b64('0010' + bits + '0 1001' + p5), `mode ${md} on a LineString of one point`, NC],
    [b64('0100' + bits + '0 1000'), `mode ${md} on a Polygon without rings`, NC], [b64('10000' + bits + '1001' + p5), `mode ${md} on a MultiPoint of one point`, NC],
    [b64('10010' + bits + '1010 0 1001' + p5 + '0 1001 0'), `mode ${md} on a MultiLineString of two single points`, NC], [b64('0110' + bits + '1000'), `mode ${md} on an empty MultiPolygon`, NC],
  ]),
  // paths
  [b64('0010 00 1 1000'), 'closed LineString with no points', 'EMPTY_CLOSED_PATH'], [b64('0100 00 0 1001 1000'), 'ring count 1 as a count', NC],
  [b64('10010 00 1010 0 1001 ' + p5 + ' 0 1001 1 00011 0001 0010'), 'jump with neither top bit set', NC],
  [b64(ext(4, 8, { wide: 1 }) + '00 1010 0 1001' + sized(0) + sized(0) + '0 1001 1 110101' + '1'.repeat(108)), 'wide jump of 54 bits', OR],
  [b64(ext(4, 8, { wide: 1 }) + '00 1010 0 1001' + sized(0) + sized(0) + '0 1001 1 110101'), 'wide jump of 54 bits, cut after its length: refused at the length', OR],
  // Rice parameters
  [b64('0010 00 0 1010 ' + p5 + ' 00000000 00011 1 1 000 000'), 'Rice parameter 3 in the long form after 3', NC],
  [b64('0010 00 0 1010 ' + p5 + ' 00000000 11001 1 1'), 'Rice parameter -1 in the long form, which the short form reaches', NC],
  [b64('0010 00 0 1010 ' + p5 + ' 00000000 11011 1 1'), 'long-form parameter code 27', OR], [b64('0010 00 0 1010 ' + p5 + ' 00000000 11111 1 1'), 'long-form parameter code 31', OR],
  [b64('0010 10 0 1010 ' + p5 + ' 00000000 11001 1 1'), 'slope-fold k1 = -1 in the long form after 3: the short form reaches it', NC],
  [b64('0011 10 0 1010 ' + p6 + ' 00000000 11001 1 1'), 'slope-fold k1 = -1 in the long form after 6: below what k1 can be', OR],
  [b64('0011 10 0 1010 ' + p6 + ' 00000000 11010 1 1'), 'slope-fold k1 = -2 in the long form after 6', OR],
  [b64('0010 10 0 1010 ' + p5 + ' 00000001'), 'slope-fold k1 = 3 - 4 in the short form: below what k1 can be', OR],
  [b64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 000001'), 'paired parameter 0 - 3 in the short form', OR],
  [b64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 00000000 11011'), 'long-form parameter code 27 after 0: out of range, whatever it would stand for', OR],
  // values: a class or a quotient too large is refused where it's read
  [b64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 1 ' + '0'.repeat(35) + '1 ' + '0'.repeat(10) + '1 ' + '1'.repeat(31)), 'first value of a pair 2^32 + 1, cut inside the second: refused before the second is read', OR],
  [b64(ext(1, 5, { z: 1 }) + '0000 0 00 0 1010 ' + '1'.repeat(24) + '0' + '1'.repeat(25) + '0' + sized(0) + ' 1 ' + pairBits(0, 0, 3, 3) + ' 00000000 110100 00000'), 'Z value with parameter 52: a fifth zero in its class, at the last bit of the string', OR],
  [b64(ext(1, 8, { wide: 1 }) + '10 0 1010' + sized(0) + sized(0) + ' 1 ' + pairBits(2 ** 32, 0, 13, 13)), 'wide slope-fold: a first step value of 2^32, which a split mode never holds', OR],
  [b64(ext(1, 8, { wide: 1 }) + '10 0 1011' + sized(0) + sized(0) + ' 1 1 ' + pairBits(2, 4, 13, 13) + pairBits(2 ** 32, 0, 13, 0)), 'wide slope-fold: a later step value of 2^32', OR],
  [b64(ext(1, 8, { wide: 1 }) + '00 0 1010' + sized(0) + sized(0) + '00000000 110111 1 1'), 'wide long-form parameter code 55', OR],
  [b64(ext(1, 8, { wide: 1 }) + '00 0 1010' + sized(0) + sized(0) + '00000000 111111 1 1'), 'wide long-form parameter code 63', OR],
  [b64(ext(1, 0) + '00 0 1011 ' + '0'.repeat(15) + ' 01 00'), 'empty sparse mask', NC], [b64(ext(3, 0) + '00 1011 ' + '0'.repeat(15) + ' 01 00'), 'empty sparse mask in a MultiPoint', NC],
  [b64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 01 1 1' + '0'.repeat(35) + '1' + bin(2 ** 31 - 3, 31)), 'sparse block: longitude value 2^32 - 1 plus one', OR],
  // values and sized numbers
  [b64(ext(1, 8, { wide: 1 }) + '00 0 1010 000000 000000 00000000 110100 001 1 ' + '0'.repeat(104)), 'wide value 2^53', OR],
  [b64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 1 ' + '0'.repeat(35) + '1 1 ' + '1'.repeat(30) + '0'), 'ordinary value 2^32', OR],
  [b64(ext(0, 5, { wide: 1 }) + '1 000010 01' + sized(0)), 'wide Point, sized number not in its shortest form', NC],
  [b64(ext(0, 5, { wide: 1 }) + '1 110110' + '1'.repeat(54) + sized(0)), 'wide Point, sized number of 54 bits', OR],
  [b64(ext(0, 5, { wide: 1 }) + '1' + sized(2 ** 50 + 1) + sized(0)), 'wide Point past 2^50', OR], [b64(ext(0, 5, { wide: 1 }) + '1' + sized(0) + sized(-(2 ** 50) - 1)), 'wide Point past -2^50', OR],
  // collections
  [b64('10100 ' + '1001 110 '.repeat(32) + '1000'), '33 nested collections', 'TOO_DEEP'], [b64('10100 ' + '1001 110 '.repeat(32) + most), '33 nested collections: TOO_DEEP before the count of the 33rd is read', 'TOO_DEEP'],
  [b64('10100 1001 111 0'), 'member type 7', UV],
  // counts, and the bounds rule: more than the rest of the string can hold is a string cut short
  [b64('0010 00 0 ' + '0'.repeat(24) + '1'), 'count with 24 leading zeros', 'COUNT_TOO_LARGE'], [b64('10100 ' + '0'.repeat(24) + '1' + '0'.repeat(60)), 'collection count with 24 leading zeros', 'COUNT_TOO_LARGE'],
  [b64('0010 00 0 ' + most), 'bomb: LineString, 134,217,719 points', TR], [b64('0010 10 0 ' + most), 'bomb: slope-fold LineString', TR],
  [b64('0010 110 1 ' + most), 'bomb: ortho LineString', TR], [b64('0100 00 0 ' + most), 'bomb: Polygon rings', TR],
  [b64('10010 00 ' + most), 'bomb: MultiLineString lines', TR], [b64('0110 00 ' + most), 'bomb: MultiPolygon polygons', TR],
  [b64('10100 ' + most), 'bomb: GeometryCollection members', TR], [b64(ext(1, 8, { wide: 1 }) + '00 0 ' + most), 'bomb: wide LineString', TR],
  [b64('0100 00 0 1001'), 'ring count 1 as a count, with no bits left: the bounds rule first', TR],
];
for (const [s, why, expect] of built) addInvalid(s, why, expect);

// The bounds rule at its edge. A count that needs more than the bits left is
// TRUNCATED where it's read; one that needs exactly them is read on, and
// each of these then meets something else that's wrong. The bits left
// include the padding.
{
  const bad = ' 00000000 11011'; // a long-form parameter code 27
  for (const [bits, why, expect] of [
    // 84 bits: 63 are left after the count, which hold 4 * 63 steps of a paired mode
    ['0010 00 0' + count(253) + p5 + bad, 'paired, 253 points with 63 bits left: read on', OR], ['0010 00 0' + count(254) + p5 + bad, 'paired, 254 points with 63 bits left', TR],
    // 84 bits: 67 are left, which hold 67 steps of a split mode
    ['0010 10 0' + count(68) + p5 + bad, 'split, 68 points with 67 bits left: read on', OR], ['0010 10 0' + count(69) + p5 + bad, 'split, 69 points with 67 bits left', TR],
    // 30 bits: 20 are left, which hold 5 polygons
    ['0110 00' + count(5) + '0 1001' + '0'.repeat(15), '5 polygons with 20 bits left: read on', NC], ['0110 00' + count(6) + '0 1001' + '0'.repeat(15), '6 polygons with 20 bits left', TR],
  ]) addInvalid(b64(bits), 'bounds rule: ' + why, expect);
}

// Options the string doesn't need, modes that predict nothing and paths left
// open, on real geometries: each of these decoded before version 1 was fixed.
{
  let i = 0;
  for (const { geometry, options } of corpus()) {
    if (i++ % 23) continue;
    const o = typeof options === 'number' ? { precision: options } : options, t = geometry.type;
    if (JSON.stringify(geometry).length > 1500) continue;
    const add = (force, why) => {
      const s = tryEnc(Ref.encode, geometry, { ...o, force });
      if (s === null || s === Ref.encode(geometry, o)) return;
      if (codeOf(Ref.decode, s) === null) addValid(s, why + ': needed here'); else addInvalid(s, why, NC);
    };
    add({ wide: true }, 'wide on a string that would be ordinary');
    if (t === 'Polygon' || t === 'MultiPolygon' || t === 'GeometryCollection') add({ openRings: true }, 'openRings with every ring closed');
    add({ open: true }, 'a path left open whose last point repeats its first');
  }
  // -2^31 is an ordinary integer, so wide isn't needed for it; 2^31 needs it
  for (const g of [{ type: 'LineString', coordinates: [[0, 0], [-2147483648, 0]] }, { type: 'LineString', coordinates: [[0, 0], [0, -2147483648], [3, 3]] }, { type: 'MultiPoint', coordinates: [[1, 1], [-2147483648, -2147483648]] }]) {
    addInvalid(Ref.encode(g, { precision: 0, force: { wide: true } }), 'wide on a string whose integers reach -2^31 and no further', NC);
  }
  // on a type that can't hold a ring: the same strings with the bit set
  for (const g of [{ type: 'LineString', coordinates: [[1, 2], [3, 4], [1, 2]] }, { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] }, { type: 'MultiPoint', coordinates: [[3, 4], [5, 6], [3, 4]] }, { type: 'MultiLineString', coordinates: [[], [[0, 0], [1, 1]], [[1, 1], [2, 2], [2, 3]], [[5, 5]]] }]) {
    const fs = fields(g, { precision: 5, checksum: false });
    addInvalid(b64(ext(Ref.TYPES.indexOf(g.type), 5, { open: 1 }) + joined(fs.slice(1))), 'openRings on a ' + g.type, NC);
  }
  // a mode on real geometries with no step to predict
  for (const g of [{ type: 'LineString', coordinates: [[1, 2]] }, { type: 'MultiLineString', coordinates: [[], [[7, 8]], [[7, 8]]] }, { type: 'MultiPoint', coordinates: [[0, 0]] }, { type: 'Polygon', coordinates: [[[1, 2]], []] }, { type: 'MultiPolygon', coordinates: [[[[1, 2]]], [], [[[3, 4]], []]] }]) {
    const fs = fields(g, { precision: 5 }), at = fs.findIndex((f) => f.label.startsWith('mode'));
    for (const bits of ['01', '10', '110', '1110', '1111']) { const c = fs.slice(); c[at] = { label: 'mode', bits }; addInvalid(b64(joined(c)), 'mode on a ' + g.type + ' with no step to predict', NC); }
  }
  // the same in a collection, after a member that had steps: the rule is per geometry
  for (const second of [{ type: 'LineString', coordinates: [[5, 6]] }, { type: 'MultiPoint', coordinates: [[5, 6]] }, { type: 'Polygon', coordinates: [] }]) {
    const fs = fields({ type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 5]] }, second] }, { precision: 5 });
    const at = fs.findIndex((f, i) => f.label.startsWith('mode') && fs.slice(0, i).some((x) => x.label.startsWith('mode')));
    for (const bits of ['01', '10', '110', '1110', '1111']) { const c = fs.slice(); c[at] = { label: 'mode', bits }; addInvalid(b64(joined(c)), 'mode on a ' + second.type + ' with no step to predict, after a member with steps', NC); }
  }
  // a line whose last point repeats the first, written open, in each mode; with Z, only when Z repeats too
  for (let mode = 0; mode <= 5; mode++) {
    for (const g of [{ type: 'LineString', coordinates: [[1, 2], [1, 2]] }, { type: 'LineString', coordinates: [[1, 2], [3, 4], [1, 2]] }, { type: 'LineString', coordinates: stairs(18, true, 51.5, -0.1) }, { type: 'Polygon', coordinates: [stairs(5, true, 51.5, -0.1), stairs(5, false, 51.5, -0.1)] }]) {
      addInvalid(Ref.encode(g, { precision: 6, mode, force: { open: true } }), 'a path left open whose last point repeats its first, mode ' + mode, NC);
    }
    addInvalid(Ref.encode({ type: 'LineString', coordinates: [[1, 2, 3], [4, 5, 6], [1, 2, 3]] }, { precision: 5, zPrecision: 0, mode, force: { open: true } }), 'an open line with Z whose last position repeats its first', NC);
    addValid(Ref.encode({ type: 'LineString', coordinates: [[1, 2, 3], [4, 5, 6], [1, 2, 7]] }, { precision: 5, zPrecision: 0, mode }), 'an open line that comes back to its first position at another Z');
  }
  // the predictor bit of Z or M with no step to use it on
  for (const g of [{ type: 'Point', coordinates: [1, 2, 3] }, { type: 'MultiPoint', coordinates: [[1, 2, 3]] }, { type: 'MultiLineString', coordinates: [[[1, 2, 3]], [[4, 5, 6]]] }, { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2, 3] }, { type: 'Point', coordinates: [4, 5, 6] }] }]) {
    const fs = fields(g, { precision: 5, zPrecision: 0 }), at = fs.findIndex((f) => f.label.startsWith('z pred'));
    const c = fs.slice(); c[at] = { label: 'z pred', bits: '1' };
    addInvalid(b64(joined(c)), 'Z predictor bit on a ' + g.type + ' with no step', NC);
  }
  {
    const g = { type: 'Point', coordinates: [1, 2, 3, 4] }, fs = fields(g, { precision: 5, zPrecision: 0, mPrecision: 0 }), at = fs.findIndex((f) => f.label.startsWith('m pred'));
    const c = fs.slice(); c[at] = { label: 'm pred', bits: '1' };
    addInvalid(b64(joined(c)), 'M predictor bit on a Point', NC);
  }
  // with a step, either bit is a coding choice
  for (const pred of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
    const g = { type: 'LineString', coordinates: [[1, 2, 3, 4], [1.1, 2.1, 5, 4], [1.2, 2.2, 9, 5]] }, h = Ref.inspect(Ref.encode(g, { precision: 5, zPrecision: 0, mPrecision: 0 }));
    addValid(Ref.encode(g, { precision: 5, zPrecision: 0, mPrecision: 0, choices: { ...h.choices, pred } }), 'Z and M predictor bits ' + pred.join(''));
  }
  // the largest sparse value that fits: one less than the refused one above
  addValid(b64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 01 1 1' + '0'.repeat(35) + '1' + bin(2 ** 31 - 4, 31)), 'sparse block: longitude value 2^32 - 2 plus one, a step of -2^31');
  // the long form's two new codes, where the short form doesn't reach
  addValid(b64('10000 00 1010 ' + p5 + ' 00000000 11010'), 'parameter -2 in the long form after 3: the point repeats');
  addValid(b64('0011 00 0 1010 ' + p6 + ' 00000000 11001 1 1 1'), 'parameter -1 in the long form after 6: a sparse block');
  addValid(b64(ext(3, 8, { wide: 1 }) + '00 1010' + sized(0) + sized(0) + '00000000 110110'), 'wide parameter -2 in the long form after 13');
  addValid(b64(ext(1, 8, { wide: 1 }) + '00 0 1010' + sized(0) + sized(0) + '00000000 110101 1 1 01'), 'wide parameter -1 in the long form after 13');
}

// Every cut of some valid strings, and random, mutated and extended ones.
const r = rng(0x6e07);
const valid = encodeCases.concat(informativeCases).map((c) => c.string).filter((s) => s.length < 300);
for (let i = 0; i < valid.length; i += 60) for (let cut = 0; cut < valid[i].length; cut += Math.max(1, Math.floor(valid[i].length / 12))) addInvalid(valid[i].slice(0, cut));
for (let i = 0; i < 900; i++) {
  const s = valid[Math.floor(r() * valid.length)], pos = Math.floor(r() * s.length), op = i % 6;
  addInvalid(op === 0 ? s.slice(0, pos) + A[Math.floor(r() * 64)] + s.slice(pos + 1)
    : op === 1 ? s.slice(0, pos) + s.slice(pos + 1)
    : op === 2 ? s + A[1 + Math.floor(r() * 63)]
    : op === 3 ? s.slice(0, pos) + A[A.indexOf(s[pos]) ^ (1 << Math.floor(r() * 6))] + s.slice(pos + 1)
    : op === 4 ? s.slice(0, pos % 3) + A[A.indexOf(s[pos % 3]) ^ (1 << Math.floor(r() * 6))] + s.slice((pos % 3) + 1) // the header
    : pos + 1 < s.length ? s.slice(0, pos) + s[pos + 1] + s[pos] + s.slice(pos + 2) : s.slice(1));
}
for (let i = 0; i < 300; i++) {
  let s = '';
  for (let j = 0, len = 1 + Math.floor(r() * 40); j < len; j++) s += A[Math.floor(r() * 64)];
  addInvalid(s);
}

// Regression cases, after the sampled ones above so those stay the same.
// decodeLine's loops once took the end of the string from the last call to
// decode, so these got TRUNCATED or another code depending on what was
// decoded before. Found by a Go port and by test/fuzz.test.js.
for (const s of [
  'LeGIYzfctW8plg2n', 'KJFuthpsuMgB', 'In4Eh8bMtidj2YhU44CreHNCJ4o', 'L-ICqLPO_RCAFj2E', 'LzJaL6Qv-XVACgAAgACfi0V9tJoTGmUkZMxI62plJ',
  'KK0xUvufFMQBIQZaAEAIWYG0YNuIOajOKobBaBhnAeJIACKDA', 'KMV8rMvxCZ4BwAeGZuYQCwPGcsGTzJhGQJYWj2WG16kxAAEsST7LFI8Sxa30sY11LGu_SxzvMse37LIM8w',
  'O2wJiRTU4xDCMWDDK', 'L1G_SlJwDlAE8kR-GdA', 'OegERyQ1NjMjDHsf2fzkigxeax0ZIha', 'O4lqmIaANvSRizUt', 'L6BvzXK-8NI', 'OER1Z7bGuc3wA',
  'KEh2iacvFtsAg', 'Oodj_u_tRRlY', 'KFdMVLTnxTmZqdocepdNN2zZusJpwlkzg',
  'MExYqNc2FzR2A13abuFM_CitCpy70ao_AAMAAwABFubRwiyKsWjnco5QKc_Ekb1o1zKOUGjXIkUaFGmbR7oyTvvAAMAAwAAmXFJG_SX9E',
]) addInvalid(s, 'decodeLine once took this code from the previous call');
// A wide position outside [-2^50, 2^50] is refused after its Z and M are
// read (SPEC.md sections 7 and 10), so one cut inside them is TRUNCATED.
// A Python port checked the range first.
{
  const big = sized(2 ** 50 + 1), zero = sized(0), one = sized(-1); // | marks where the extra coordinates start
  const wide = [
    ['wide Point with Z', ext(0, 5, { wide: 1, z: 1 }) + '0001 0 1 ' + big + zero + '|' + one],
    ['wide Point with Z and M', ext(0, 5, { wide: 1, z: 1, m: 1 }) + '0001 0 0010 0 1 ' + zero + big + '|' + one + one],
    ['wide LineString with Z', ext(1, 5, { wide: 1, z: 1 }) + '0000 0 00 0 1001 ' + big + zero + '|' + one],
    ['wide MultiLineString with Z, second line jumping out', ext(4, 5, { wide: 1, z: 1 }) + '0000 0 00 1010 0 1001 ' + zero + zero + one + ' 0 1001 1 110011 1' + '0'.repeat(49) + '10 ' + '0'.repeat(52) + '|' + one],
  ];
  for (const [why, bits] of wide) {
    const full = bitsToB64(bits), from = Math.ceil(bits.split('|')[0].replace(/ /g, '').length / 6);
    for (let cut = from; cut <= full.length; cut++) addInvalid(full.slice(0, cut), cut === full.length ? why + ', outside 2^50' : why + ', outside 2^50 and cut', cut === full.length ? OR : TR);
  }
}
// A Rice-T6 class is too large at its (maxBits + 4 - k)th zero (SPEC.md
// section 8.4). In each of these that zero is inside the string and the
// string ends soon after, so the code is OUT_OF_RANGE; decoders that looked
// for the end of the string first said TRUNCATED. Found by a Java port, by
// hand, by a differential fuzz of the two codecs and by two audits of the
// spec. A wide block point outside 2^50 is refused right after its pair.
for (const s of [
  '45APvluqyCgfhZIwnOU__qgB0AAAAEAAGLKnYeLqHQAAAAAA', '4rAcAAAJwAAA', '6ZAUu743epAAAAEAAAAA', '5CQo-9AAAAAQAAAAA', '7EYyFNIO_kAAAAABAAAAAA',
  'I5ihcAAAAAgAAAAB', '4mAG7ZTwAAACAAAB', 'KU9oMS0uRMAIAAAC', 'LKLRfCF_y7wAAAAB', 'Q6aqFZ7zHAhAAAAAB', 'gIznKje1ZIIAwAAAC', 'OUPKfSGkp3wgAAAAI',
  'IX2q8JAAAAAGGAAAAAAAAACABAAAAAAAA_', 'IdDPdLieA2gAAAAEAAAAANH____', 'Q634QOKQHZgAAAAEAAAAAK_____', 'j9JNwJC6YvSABEAACAAAjl6y5X__', 'sdyhzB5jaT3RAIAAAIAAABnrLW___',
  'LMOvttYGgzggCgAGlMvAAAAAAQAAAAAX', 'Lw6iZD5iZY2AQBAAAAgACWe3UAAAAAAIAAAAEpK',
  '4rAKAABAAAAAAAAAA', 'IUAAAAAAAAgAAAAC', 'XWzg-YwAAAAKEAAAABA', '4rAKAAANCA', '4xAKDgUAaA', 'IUAAAAAAAAAMAAQ', 'KWAAAAAAAABAMYAAAAAIAE', '4rAKAAANC', '4rAKAAANDAAAAAAAAAAAAAAAAAA',
  '5jA6VP-kAAAAAAAAMgEAMkAAAA',
]) addInvalid(s, 'a value too large inside the string: refused where it is, not as a cut string');

// Rules that a decoder written from SPEC.md alone could drop or move and
// still pass every case above: the range of Z and M, the quotient check on
// the second value of a pair and on a value on its own, WRONG_TYPE before
// the Z precision, and the range of each kind of parameter.
{
  const L = 2 ** 50, zHead = '0000 0', zmHead = '0000 0 0000 0';
  // Z and M outside [-2^50, 2^50]: in a first position, in a later one and
  // in a block. 2^50 itself is fine.
  const point = (z) => ext(0, 5, { z: 1 }) + zHead + '1' + p5 + z;
  addValid(b64(point(sized(L))), 'Z of 2^50 in a Point');
  addValid(b64(point(sized(-L))), 'Z of -2^50 in a Point');
  addInvalid(b64(point(sized(L + 1))), 'Z of 2^50 + 1 in a Point', OR);
  addInvalid(b64(point(sized(-L - 1))), 'Z of -2^50 - 1 in a Point', OR);
  addInvalid(b64(point('110101' + '1'.repeat(53))), 'Z of -2^52 in a Point, the largest sized number', OR);
  addInvalid(b64(point('110110')), 'Z as a sized number of 54 bits: refused at its length', OR);
  addInvalid(b64(point('000010' + '01')), 'Z as a sized number with a leading zero bit', NC);
  const pointM = (m) => ext(0, 5, { z: 1, m: 1 }) + zmHead + '1' + p5 + sized(0) + sized(m);
  addValid(b64(pointM(-L)), 'M of -2^50 in a Point');
  addInvalid(b64(pointM(-L - 1)), 'M of -2^50 - 1 in a Point', OR);
  addInvalid(b64(pointM(L + 1)), 'M of 2^50 + 1 in a Point', OR);
  // a later position: the second Point of a collection keeps its place and moves Z by one
  const two = (dz) => ext(6, 5, { z: 1 }) + zHead + count(2) + '000' + '1' + p5 + sized(L) + '000' + '1' + '0' + sized(dz);
  addValid(b64(two(-1)), 'a second Point one below a Z of 2^50');
  addInvalid(b64(two(1)), 'a second Point one above a Z of 2^50', OR);
  // a block: one step, then its Z with the parameter 0
  const line = (pred, z) => ext(1, 5, { z: 1 }) + '0000' + pred + '00 0' + count(2) + p5 + sized(L) + '1' + pairBits(2, 2, 3, 3) + '1' + z;
  for (const pred of [0, 1]) {
    addValid(b64(line(pred, '01')), 'a step down from a Z of 2^50, predictor bit ' + pred);
    addInvalid(b64(line(pred, '001')), 'a step up from a Z of 2^50, predictor bit ' + pred, OR);
  }
  const lineM = (m) => ext(1, 5, { z: 1, m: 1 }) + zmHead + '00 0' + count(2) + p5 + sized(0) + sized(-L) + '1' + pairBits(2, 2, 3, 3) + '1 1' + '1' + m;
  addValid(b64(lineM('001')), 'a step up from an M of -2^50');
  addInvalid(b64(lineM('01')), 'a step down from an M of -2^50', OR);

  // The quotient check (SPEC.md section 8.4) on the second value of a pair
  // and on a value on its own. The top class with one of its two largest
  // extra parts is 2^32 or 2^32 + 1; one less is 2^32 - 1, the largest value.
  const top = (e) => '0'.repeat(35) + '1' + bin(2 ** 31 - e, 31);
  const pair2 = (v) => '0010' + '00 0' + count(2) + p5 + '000001' + '1' + v;
  addValid(b64(pair2(top(3))), 'second value of a pair 2^32 - 1, the largest');
  addInvalid(b64(pair2(top(2))), 'second value of a pair 2^32', OR);
  addInvalid(b64(pair2(top(1))), 'second value of a pair 2^32 + 1', OR);
  addInvalid(b64(pair2(top(2))).slice(0, -1), 'second value of a pair 2^32, cut inside its extra part', TR);
  addInvalid(b64(pair2('0'.repeat(36))), 'second value of a pair with a class of 36 zeros', OR);
  for (const [mode, name] of [['10', 'slope-fold'], ['110', 'ortho'], ['1111', 'slope-lin']]) {
    const alone = (v) => '0010' + mode + '0' + count(3) + p5 + '000001' + '01' + '1 1' + v;
    addValid(b64(alone(top(3))), name + ': a value on its own of 2^32 - 1, the largest');
    addInvalid(b64(alone(top(2))), name + ': a value on its own of 2^32', OR);
    addInvalid(b64(alone(top(2))).slice(0, -1), name + ': a value on its own of 2^32, cut inside its extra part', TR);
    addInvalid(b64(alone('0'.repeat(36))), name + ': a value on its own with a class of 36 zeros', OR);
  }
  // With the parameter 52 a wide value has one bit of quotient: classes 2,
  // 3 and 4 are refused, but only after the fields are read.
  const w52 = (c1, c2, lng0) => ext(1, 8, { wide: 1 }) + '00 0' + count(2) + sized(0) + sized(lng0) + '00000000' + bin(52, 6) + c1 + c2 + bin(0, 52) + bin(0, 52);
  addValid(b64(w52('1', '01', -L)), 'wide: a second value of 2^52 with the parameter 52, from -2^50 to 2^50');
  addInvalid(b64(w52('1', '001', -L)), 'wide: second value of a pair with class 2 and the parameter 52, refused after the fields', OR);
  addInvalid(b64(w52('1', '00001', -L)), 'wide: second value of a pair with class 4 and the parameter 52', OR);
  addInvalid(b64(w52('001', '1', 0)), 'wide: first value of a pair with class 2 and the parameter 52, refused after the fields', OR);
  addInvalid(b64(w52('001', '1', 0)).slice(0, -3), 'wide: first value of a pair with class 2 and the parameter 52, cut inside the fields', TR);
  const z52 = (v) => ext(1, 5, { z: 1 }) + zHead + '00 0' + count(2) + p5 + sized(0) + '1' + pairBits(2, 2, 3, 3) + '00000000' + bin(52, 6) + v;
  addInvalid(b64(z52('001' + bin(0, 52))), 'Z value with class 2 and the parameter 52, refused after its field', OR);
  addInvalid(b64(z52('001' + bin(0, 40))), 'Z value with class 2 and the parameter 52, cut inside its field', TR);

  // decodeLine refuses another type before it reads the Z and M precisions.
  addInvalid(b64(ext(0, 5, { z: 1 }) + '0'), 'a Point with Z, cut inside its Z precision: WRONG_TYPE as a line', TR);
  addInvalid(b64(ext(2, 5, { z: 1, m: 1 }) + '0000 0 00'), 'a Polygon with Z and M, cut inside its M precision: WRONG_TYPE as a line', TR);

  // Each kind of parameter outside its range.
  addInvalid(b64('0010' + '10 0' + count(3) + p5 + '1' + '0001'), 'slope-fold k2 = 0 - 2 in the short form: below what k2 can be', OR);
  const first16 = '1' + '0000001' + pairBits(2, 2, 3, 3) + pairBits(0, 0, 3, 3).repeat(15); // a block that leaves k2 at 3
  addInvalid(b64('0010' + '10 0' + count(18) + p5 + first16 + '1' + '00000000' + bin(26, 5)), 'slope-fold k2 = -2 in the long form after 3', OR);
  const zk = (v) => ext(1, 5, { z: 1 }) + zHead + '00 0' + count(2) + p5 + sized(0) + '1' + pairBits(2, 2, 3, 3) + v;
  addInvalid(b64(zk('0001')), 'Z parameter 0 - 2 in the short form: below what it can be', OR);
  addInvalid(b64(zk('00000000' + bin(55, 6))), 'Z long-form parameter code 55', OR);
  // two lines, so the second starts from the parameter the first left
  const zLines = (ke, v, tail) => ext(4, 5, { z: 1 }) + zHead + '00' + count(2) + '0' + count(2) + p5 + sized(0) + '1' + pairBits(2, 2, 3, 3) + ke + v + '0' + count(2) + '0' + sized(0) + '1' + pairBits(2, 2, 3, 3) + tail;
  addInvalid(b64(zLines('0000001', '1000', '00000000' + bin(54, 6))), 'Z parameter -2 in the long form after 3', OR);
  addValid(b64(zLines('00000000' + bin(52, 6), '1' + bin(2, 52), '1' + '1' + bin(2, 52))), 'a Z parameter kept at 52 in a second line');
  addInvalid(b64(zLines('00000000' + bin(52, 6), '1' + bin(2, 52), '001')), 'Z parameter 52 + 1 in the short form', OR);
  const k24 = (tail) => '10010' + '00' + count(2) + '0' + count(2) + p5 + '00000000' + bin(24, 5) + pairBits(0, 2 ** 24, 24, 24) + '0' + count(2) + '0' + tail;
  addValid(b64(k24('1' + pairBits(2 ** 24, 0, 24, 24))), 'a second line that keeps the parameter 24');
  addInvalid(b64(k24('001')), 'paired parameter 24 + 1 in the short form', OR);
  const k52 = (tail) => ext(4, 8, { wide: 1 }) + '00' + count(2) + '0' + count(2) + sized(0) + sized(0) + '00000000' + bin(52, 6) + '1 1' + bin(2, 52) + bin(2, 52) + '0' + count(2) + '0' + tail;
  addValid(b64(k52('1' + '1 1' + bin(2, 52) + bin(2, 52))), 'wide: a second line that keeps the parameter 52');
  addInvalid(b64(k52('001')), 'wide paired parameter 52 + 1 in the short form', OR);
  // A split block after a parameter above 24: precision 12 starts at 26. The
  // short form still reaches 24, 23 and 22, and its other targets are out of range.
  const s12 = (k1bits, k1) => ext(1, 12, { wide: 1 }) + '10 0' + count(2) + sized(0) + sized(0) + k1bits + (k1 === null ? '' : pairBits(2, 4, k1, k1));
  addValid(b64(s12('0001', 24)), 'wide slope-fold at precision 12: k1 = 26 - 2 in the short form');
  addValid(b64(s12('00000001', 22)), 'wide slope-fold at precision 12: k1 = 26 - 4 in the short form');
  addValid(b64(s12('00000000' + bin(21, 5), 21)), 'wide slope-fold at precision 12: k1 = 21 in the long form');
  addInvalid(b64(s12('1', null)), 'wide slope-fold at precision 12: k1 stays 26, above what a split mode holds', OR);
  addInvalid(b64(s12('01', null)), 'wide slope-fold at precision 12: k1 = 26 - 1 in the short form', OR);
  addInvalid(b64(s12('00000000' + bin(24, 5), null)), 'wide slope-fold at precision 12: k1 = 24 in the long form, which the short form reaches', NC);
  // What makes a string need wide after its first position: an integer
  // outside 32 bits, also when a jump lands on it. A later position off the
  // globe that fits 32 bits doesn't.
  const pair0 = ext(6, 0, { wide: 1 }) + count(2) + '000' + '1' + sized(0) + sized(0) + '000' + '1';
  addInvalid(b64(pair0 + '1' + bin(7, 6) + bin(200, 8) + bin(0, 8)), 'wide: only a later Point is off the globe, at latitude 100, and it fits 32 bits', NC);
  addValid(b64(pair0 + '1' + bin(32, 6) + bin(0, 33) + bin(2 ** 32, 33)), 'wide: only a jump lands outside 32 bits');
  both('geometry', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'Point', coordinates: [2147483648, 0] }] }, { precision: 0 }, 'a second Point at 2^31: wide');
  both('geometry', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'Point', coordinates: [0, 100] }] }, { precision: 0 }, 'a second Point off the globe that fits 32 bits: not wide');
  both('geometry', { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[5, -2147483649]]] }, { precision: 0 }, 'a second line that starts below -2^31: wide');
  // A split-mode point of a wide string is held to 2^50 like any other.
  for (const [mode, name] of [['10', 'slope-fold'], ['110', 'ortho'], ['1111', 'slope-lin']]) {
    const first = (z2) => ext(1, 8, { wide: 1 }) + mode + '0' + count(2) + sized(0) + sized(L) + '1' + pairBits(0, z2, 13, 13);
    addValid(b64(first(1)), 'wide ' + name + ': a first step from 2^50 back by one');
    addInvalid(b64(first(2)), 'wide ' + name + ': a first step past 2^50', OR);
  }
  const later = (z1) => ext(1, 8, { wide: 1 }) + '10 0' + count(3) + sized(0) + sized(L) + '1' + '1' + pairBits(2, 1, 13, 13) + pairBits(z1, 2, 13, 0);
  addValid(b64(later(7)), 'wide slope-fold: a second step that turns back to 2^50');
  addInvalid(b64(later(15)), 'wide slope-fold: a second step past 2^50', OR);
  // Split modes keep their 32-bit arithmetic in a wide string; only the sum
  // with the position is exact. With the largest steps there are, a wrap
  // left out inside a predictor shows as a position 2^32 away.
  {
    const walk = (steps) => { let a = 0, b = 0; const out = [[0, 0]]; for (const [da, db] of steps) { a += da; b += db; out.push([b / 1e8, a / 1e8]); } return out; };
    const big = 2147483647, low = -2147483648;
    forced({ type: 'LineString', coordinates: walk([[0, -5], [0, low], [big, big], [low, low], [big, low], [1, 1], [low, big], [5, -7], [big, 0], [low, 3], [-3, low], [2, big]]) }, { precision: 8 }, 'wide: the largest 32-bit steps, every mode');
    forced({ type: 'Polygon', coordinates: [walk([[big, 0], [0, big], [low, 5], [7, low], [-6, -4]])] }, { precision: 8 }, 'wide: a ring of four corners with the largest steps, every mode');
    forced({ type: 'Polygon', coordinates: [walk([[big, 0], [0, big], [low, 5], [7, low], [3, 3], [-9, -7]])] }, { precision: 8 }, 'wide: a ring of five corners with the largest steps, every mode');
    // a minor step at the edge of 32 bits against a prediction of the other sign: prediction plus error wraps
    for (const [i, steps] of [[[-3, 3], [big, 5], [2, 2]], [[3, -3], [5, big], [2, 2]], [[3, 3], [low, 5], [2, 2]], [[3, 3], [5, low], [2, 2]], [[-3, 3], [7, 5], [big, 6], [1, 1]], [[3, 3], [7, 5], [6, low], [1, 1]]].entries()) {
      forced({ type: 'LineString', coordinates: walk(steps) }, { precision: 8 }, 'wide: a minor step whose prediction and error wrap, path ' + (i + 1));
      forced({ type: 'LineString', coordinates: walk(steps).map(([x, y]) => [Math.round(x * 1e8), Math.round(y * 1e8)]) }, { precision: 0 }, 'a minor step whose prediction and error wrap, path ' + (i + 1));
    }
  }
  // Jumps wrap at 32 bits like steps do: from 2^31 - 1 to -2^31 is a jump of one.
  both('geometry', { type: 'MultiLineString', coordinates: [[[0, 0]], [[2147483647, 2147483647]], [[-2147483648, -2147483648]], [[2147483647, -2147483648]]] }, { precision: 0 }, 'jumps that wrap at 32 bits');
  both('geometry', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [0, 0] }, { type: 'Point', coordinates: [-2147483648, 2147483647] }, { type: 'Point', coordinates: [2147483647, -2147483648] }] }, { precision: 0 }, 'jumps that wrap at 32 bits, between Points');
  // and what the canonical encoder writes from there, at 26 and at 36
  for (const p of [12, 15]) {
    const u = 10 ** -p, sq = { type: 'Polygon', coordinates: [[[0, 0], [4000 * u, 0], [4000 * u, 3000 * u], [0, 3000 * u], [0, 0]]] };
    both('geometry', sq, { precision: p }, 'a rectangle at precision ' + p + ': a split mode after a parameter above 24');
    forced(sq, { precision: p }, 'a rectangle at precision ' + p + ', every mode');
  }
}

// ---------------------------------------------------------------- Z and M at every precision of their own

// The two 4-bit precision fields are read apart from the header's, and each
// had values no case used: M was only ever at 0, 1 and 3, and Z never at 15.
// These coordinates are small enough to fit at 15 decimals.
{
  const small = [[0.1, 0.2, 0.3, 0.4], [0.11, 0.21, 0.35, 0.5], [0.12, 0.2, 0.4, 0.625], [0.13, 0.22, 0.45, 0.75], [0.1, 0.2, 0.3, 1]];
  const ring = [[0.5, 0.5, 0.25], [0.51, 0.5, 0.5], [0.51, 0.51, 1], [0.5, 0.51, 0.125], [0.5, 0.5, 0.25]];
  for (let x = 0; x <= 15; x++) {
    both('geometry', { type: 'LineString', coordinates: small }, { precision: 5, zPrecision: 3, mPrecision: x }, x === 0 ? 'M at every precision, 0 to 15, with Z at 3' : undefined);
    both('geometry', { type: 'MultiPoint', coordinates: small }, { precision: 6, zPrecision: x, mPrecision: 2, checksum: x % 3 === 1 ? 'short' : x % 3 === 2 }, x === 0 ? 'Z at every precision, 0 to 15, with M at 2' : undefined);
    both('geometry', { type: 'Polygon', coordinates: [ring] }, { precision: 7, zPrecision: x }, x === 0 ? 'Z alone at every precision, 0 to 15' : undefined);
    both('line', swapped(small), { precision: x, zPrecision: 15 - x, mPrecision: x }, x === 0 ? 'a line with the three precisions apart' : undefined);
  }
  // and left out: both take the header's precision
  both('geometry', { type: 'LineString', coordinates: small }, { precision: 9 }, 'Z and M left to the precision, 9');
  both('line', swapped(small), { precision: 4 }, 'a line with Z and M left to the precision, 4');
}

// ---------------------------------------------------------------- found by the audits of December 2026

// Two independent audits of the release candidate changed one rule at a
// time, in a decoder or in the canonical encoder, and kept every change that
// no case noticed. Each case here tells one of those changes from the
// format. The strings and inputs are theirs, found by search. What they
// decode to, their codes and their canonical strings are computed here like
// everything else, and the string of each encoder case is compared with the
// one the audits' own implementations wrote.
const AUDIT_ENCODE = [
  ["geometry", {"type":"Point","coordinates":[171.08863,-89.4557]}, {"precision":5}, "D2q7-7Vd_g", "first position: latitude and longitude are both the first long code (u = T)"],
  ["geometry", {"type":"Point","coordinates":[171.08862,-89.45571]}, {"precision":5}, "D2q792q7-", "first position: latitude and longitude are both the last short code (u = T - 1)"],
  ["geometry", {"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[0,0,-1125899906842624]},{"type":"Point","coordinates":[0,0,1125899906842624]}]}, {"precision":5,"zPrecision":0}, "7KQChYy6gas_AZ________8WsAAAAAAAAA", "Z from -2^50 to 2^50 between two positions: a sized number of 53 bits"],
  ["geometry", {"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[-1125899906842624,0]},{"type":"Point","coordinates":[1125899906842624,0]}]}, {"precision":0}, "7BBQgZ________8egAAAAAAAAIAAAAAAAAA", "a wide jump from -2^50 to 2^50: width 53"],
  ["geometry", {"type":"Polygon","coordinates":[[[0,0,0],[1,0,2000],[1,1,1000],[0,0,0]]]}, {"precision":5,"zPrecision":0}, "5KQDbYy6gas_AAAEWgAAhqAw1AAC30H54", "predictor bit of Z on a closed ring: the closing step is not counted (it would turn the bit to 1)"],
  ["geometry", {"type":"LineString","coordinates":[[13.93566,27.75903],[13.94698,27.75371],[13.95844,27.74832],[13.98104,27.73769],[13.98353,27.73651],[14.00122,27.72819],[14.01065,27.72375],[14.0272,27.71597],[14.04017,27.70987],[14.06329,27.69899],[14.08521,27.68868],[14.09605,27.68358],[14.11451,27.6749],[14.12927,27.66796],[14.13662,27.6645],[14.16091,27.65308],[14.16278,27.6522],[14.17148,27.64811],[14.19574,27.63671],[14.21869,27.62591],[14.23107,27.62009],[14.24386,27.61407],[14.25464,27.609],[14.27892,27.59758],[14.28932,27.59269],[14.30883,27.58351],[14.33046,27.57334],[14.33748,27.57004],[14.35669,27.561],[14.37768,27.55113],[14.38876,27.54591],[14.41366,27.5342],[14.42107,27.53071],[14.42443,27.52914],[14.44938,27.5174],[14.47169,27.50691],[14.49038,27.49812],[14.5136,27.4872],[14.53726,27.47607],[14.54097,27.47432],[14.55279,27.46876],[14.55735,27.46662],[14.57205,27.4597],[14.5806,27.45568],[14.59115,27.45072],[14.59285,27.44992],[14.61484,27.43959],[14.63882,27.42831],[14.65255,27.42185],[14.67055,27.41338],[14.67406,27.41173],[-5354.03506,2552.79384]]}, {"precision":5}, "KHkbE_7q4x4AVSE5sKjpwtUcQH5coaodjblFlI3JZrGHrpb0gm2M1f-Im1Cx82GVtUmgdrMpClqS1HkRkmavKeRDjvp3LAEByOkvqYsHLp0htQ1GmCUGkP0WWuYRC6JGtHEOYE7IgAAAIAAAAB____-8PbWI", "mode 2 with a major step that folds from exactly -2^29"],
  ["geometry", {"type":"Polygon","coordinates":[[[29.304761,68.243683],[29.304635,68.243792],[29.304472,68.243765],[29.304598,68.243656],[29.304761,68.243683]]]}, {"precision":6}, "XcnsZUZxHWclW17MU", "a building at Lapland, 68.24 N: COS2_17[12] decides what the canonical encoder writes and what the string decodes to"],
  ["geometry", {"type":"Polygon","coordinates":[[[20.959169,73.423272],[20.958831,73.423306],[20.958755,73.423243],[20.959093,73.423209],[20.959169,73.423272]]]}, {"precision":6}, "XcqKdtBhMmglgxEaX", "a building at 73.42 N: COS2_17[13] decides what the canonical encoder writes and what the string decodes to"],
  ["geometry", {"type":"Polygon","coordinates":[[[27.441456,78.538262],[27.441541,78.538619],[27.441009,78.538624],[27.440924,78.538267],[27.441456,78.538262]]]}, {"precision":6}, "XcrYstU2x8sAp5VUEn", "a building at 78.54 N: COS2_17[14] decides what the canonical encoder writes and what the string decodes to"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":0,"mPrecision":15}, "4qYDyuzUkF1CeeBhlDhJO8cdIch-TAMmUOEk7xxwVUPfcpv_0", "Z at precision 0 and M at precision 15: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":1,"mPrecision":14}, "4qYLiuzUkF1CeeFW0NgOpY46Q5D8CGKAXGGwHUscciQ2TFuv_4", "Z at precision 1 and M at precision 14: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":2,"mPrecision":13}, "4qYTSuzUkF1CeeLiqBWbEI46Q5D8ABjcwgFZBWbEI45NpHWr7_8", "Z at precision 2 and M at precision 13: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":3,"mPrecision":12}, "4qYbCuzUkF1CeeR7TZ3r0Bx0hyH4AFNhfPAKGd69AccldPveX_w", "Z at precision 3 and M at precision 12: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":4,"mPrecision":11}, "4qYiyuzUkF1CeeZNNHSyMM46Q5D8ADSOETDIBIZZGGcciXZZLf-", "Z at precision 4 and M at precision 11: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":5,"mPrecision":10}, "4qYqiuzUkF1CeefgdIIR0a46Q5D8AEDRky-fIBCRHRrjk34R1f8", "Z at precision 5 and M at precision 10: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":6,"mPrecision":9}, "4qYySuzUkF1Ceel4kE5p9rx0hyH4AKNL8V7hywB5p9rxyWWgu_w", "Z at precision 6 and M at precision 9: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":7,"mPrecision":8}, "4qY6CuzUkF1CeetLWiDNTFY6Q5D8AFyHu25KaP6ANGmKxyJ4aL-", "Z at precision 7 and M at precision 8: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":8,"mPrecision":7}, "4qZByuzUkF1CeezeMKeWh6I6Q5D8AGjJqkpLoGfeALkeiOTk4b8", "Z at precision 8 and M at precision 7: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":9,"mPrecision":6}, "4qZJiuzUkF1Cee51vNFSWyB0hyH4APM4KbnHoiB2EAUbIHJbjXw", "Z at precision 9 and M at precision 6: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":10,"mPrecision":5}, "4qZRSuzUkF1CefBJlgLSH1s6Q5D8AISBjQoMkiqiTqgCBtnIpPe", "Z at precision 10 and M at precision 5: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":11,"mPrecision":4}, "4qZZCuzUkF1CefHb-4OGoyK6Q5D8AJDB8EyPktapXEtgBpK5Opc", "Z at precision 11 and M at precision 4: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":12,"mPrecision":3}, "4qZgyuzUkF1CefNy-mRoUEb0hyH4AUMk2L9m3eMU7NeVACm8l2w", "Z at precision 12 and M at precision 3: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":13,"mPrecision":2}, "4qZoiuzUkF1CefVH3H7BMsLaQ5D8AK33B3egSEje0UBr1wAY5FU", "Z at precision 13 and M at precision 2: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":14,"mPrecision":1}, "4qZwSuzUkF1CefbZ055xf5gqQ5D8ALi6ZKrELQixaFkIbNIQwo", "Z at precision 14 and M at precision 1: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,0.123456789012345,0.111111111111111],[13.40512,52.52012,0.987654321098765,0.999999999999999],[13.40531,52.52007,0.5,0.25]]}, {"precision":5,"zPrecision":15,"mPrecision":0}, "4qZ4CuzUkF1CefhwSIYN33kBIch-AGTEfuq6nCUd3Cb0qIBmU", "Z at precision 15 and M at precision 0: every value of the two 4-bit precision fields"],
  ["geometry", {"type":"LineString","coordinates":[[13.40495,52.52001,34.5,1764700000],[13.40512,52.52012,35.25,1764700060]]}, {"precision":5}, "4qYpQqzUkF1CeevpSSDGgf5-p3ABIcgBApPgALHcbAA", "Z and M at the default precisions (both 5): Unix seconds as M"],
  ["geometry", {"type":"GeometryCollection","geometries":[{"type":"LineString","coordinates":[[1.82368,45.25458],[1.82313,45.25504],[1.82224,45.25582],[1.82177,45.2562]]},{"type":"MultiPoint","coordinates":[[1.8285,45.25836],[1.82047,45.25772],[1.82137,45.25802]]},{"type":"LineString","coordinates":[[1.82369,45.27325],[1.82311,45.2725],[1.8227,45.27193],[1.82209,45.27113]]}]}, {"precision":5}, "pZmVB4ZNhn4AkjxohKTWy6jYVCKAfxXnzQzK75h0MquaIJLc", "a road, three points and a road in one collection (modes 2, 0, 2): k2 is carried across the paired geometry"],
  ["geometry", {"type":"LineString","coordinates":[[1,2,3,4],[4,5,6,7],[1,2,3,9]]}, {"precision":5,"zPrecision":0,"mPrecision":0}, "4qYAMtmO-BrkxAHhIAKPJPgST4BSe_yIyL", "a line with Z and M that comes back to its first longitude, latitude and Z with another M: written open"],
  ["geometry", {"type":"GeometryCollection","geometries":[{"type":"LineString","coordinates":[[50410,0],[101182,1],[151828,1],[202124,1],[252838,1],[303466,2],[353608,2],[404472,3],[454938,5],[505830,7],[556532,9],[606700,9],[656846,10],[707330,10],[757480,11],[807816,11],[858506,-2868],[909038,-2521],[959508,-3988],[1010180,-853]]},{"type":"LineString","coordinates":[[1010180,-853],[1018053,2599],[1026880,853],[1033061,-2299],[1029380,-5097],[1030285,-3605],[1035152,-2527]]}]}, {"precision":0}, "7BBR84AjidQATgAgJURN9tduiSq3yydIhjaGqQ3sxXIrakSm-6IAAWIz2gDFO5Et74nTKH_HPADKNfGwUdo-_ExPrAPMGUHuowumGybY", "a collection where the k2 carried from its first member decides the mode of the second"],
  ["geometry", {"type":"LineString","coordinates":[[0,0,0],[1,0,1],[1,1,3],[0,0,0]]}, {"precision":5,"zPrecision":0}, "4qQHbYy6gas_AAAEWgAAhqAw1Akg", "a closed ring with Z: the closing step is not counted for the predictor bit of Z, which it would turn to 1"],
  ["geometry", {"type":"LineString","coordinates":[[0,0,0,1125899906842624],[1,0,0,-1125899906842624],[2,0,0,1125899906842624],[3,0,0,1125899906842524],[4,0,0,1125899906842424],[5,0,0,1125899906842324],[6,0,0,1125899906842224],[7,0,0,1125899906842124],[8,0,0,1125899906842024],[9,0,0,1125899906841924],[10,0,0,1125899906841824],[11,0,0,1125899906841724],[12,0,0,1125899906841624],[13,0,0,1125899906841524],[14,0,0,1125899906841424],[15,0,0,1125899906841324],[16,0,0,1125899906841224],[17,0,0,1125899906841124],[18,0,0,1125899906841024],[19,0,0,1125899906840924],[20,0,0,1125899906840824],[21,0,0,1125899906840724],[22,0,0,1125899906840624],[23,0,0,1125899906840524],[24,0,0,1125899906840424],[25,0,0,1125899906840324],[26,0,0,1125899906840224],[27,0,0,1125899906840124],[28,0,0,1125899906840024],[29,0,0,1125899906839924],[30,0,0,1125899906839824],[31,0,0,1125899906839724],[32,0,0,1125899906839624]]}, {"precision":0,"zPrecision":0,"mPrecision":0}, "4gYACKRQUBpAAAAAAAADAAFQAgAAAAAAAH_______-gAAAAAAAgH______7j8fj8fj8fj8fj8fj8fj8cXx-Px-Px-Px-Px-Px-Px-Px-O", "a second difference of M that reaches 2^53: the predictor bit of M stays 0"],
  ["geometry", {"type":"LineString","coordinates":[[0,0,-1125899906842624],[1,0,1125899906842624],[2,0,-1125899906842624],[3,0,-1125899906832624],[4,0,-1125899906822624],[5,0,-1125899906812624],[6,0,-1125899906802624],[7,0,-1125899906792624],[8,0,-1125899906782624],[9,0,-1125899906772624],[10,0,-1125899906762624],[11,0,-1125899906752624],[12,0,-1125899906742624],[13,0,-1125899906732624],[14,0,-1125899906722624],[15,0,-1125899906712624],[16,0,-1125899906702624],[17,0,-1125899906692624],[18,0,-1125899906682624],[19,0,-1125899906672624],[20,0,-1125899906662624],[21,0,-1125899906652624],[22,0,-1125899906642624],[23,0,-1125899906632624],[24,0,-1125899906622624],[25,0,-1125899906612624],[26,0,-1125899906602624],[27,0,-1125899906592624],[28,0,-1125899906582624],[29,0,-1125899906572624],[30,0,-1125899906562624],[31,0,-1125899906552624],[32,0,-1125899906542624],[33,0,-1125899906532624],[34,0,-1125899906522624],[35,0,-1125899906512624],[36,0,-1125899906502624],[37,0,-1125899906492624],[38,0,-1125899906482624],[39,0,-1125899906472624],[40,0,-1125899906462624],[41,0,-1125899906452624],[42,0,-1125899906442624]]}, {"precision":0,"zPrecision":0}, "4gQFGYoKz________7AAFgAAAAAAAAP_______-AAAAAAAAAP_______-gAAAAAAAAEAAAAABOHv_4oo", "a second difference of Z from 2^52 up to 2^53 - 1 fits: the predictor bit of Z is 1"],
  ["geometry", {"type":"LineString","coordinates":[[1125899906842624,0],[-1125899906842624,1],[1125899906842624,2],[1125899906832624,3],[1125899906822624,4],[1125899906812624,5],[1125899906802624,6],[1125899906792624,7],[1125899906782624,8],[1125899906772624,9],[1125899906762624,10],[1125899906752624,11],[1125899906742624,12],[1125899906732624,13],[1125899906722624,14],[1125899906712624,15],[1125899906702624,16],[1125899906692624,17],[1125899906682624,18],[1125899906672624,19],[1125899906662624,20],[1125899906652624,21],[1125899906642624,22],[1125899906632624,23],[1125899906622624,24],[1125899906612624,25],[1125899906602624,26],[1125899906592624,27],[1125899906582624,28],[1125899906572624,29],[1125899906562624,30],[1125899906552624,31],[1125899906542624,32],[1125899906532624,33],[1125899906522624,34],[1125899906512624,35],[1125899906502624,36],[1125899906492624,37],[1125899906482624,38],[1125899906472624,39],[1125899906462624,40],[1125899906452624,41],[1125899906442624,42]]}, {"precision":0}, "4hADMDSAAAAAAAAAAyAAAAAAAgBf_______2AAAAAAAgBAAf_____6EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh-EALh_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_CAFw_hAC4fhAC4fhAC4fhAC4fhAC4fhAC4fhAC4fhAC4fhAC4fhAC4f", "a wide string where a second difference of the longitude reaches 2^53: modes 1 and 4 cannot write it"],
  ["geometry", {"type":"LineString","coordinates":[[-22,0],[-22,11],[-12,11],[-12,16],[-24,16],[-24,-5],[-34,-5],[-34,-4],[-16,-4],[-22,0]]}, {"precision":0}, "4gBURX0gQDSZVPgmXqGA", "modes 2 and 3 cost the same: the lower one, mode 2, is written"],
  ["geometry", {"type":"LineString","coordinates":[[59,22],[108,46],[151,68],[208,96],[251,122]]}, {"precision":0}, "4gBzUCKBAgIQq2larg", "modes 4 and 5 cost the same: the lower one, mode 4, is written"],
  ["geometry", {"type":"LineString","coordinates":[[0,100],[3,100],[3,100]]}, {"precision":0}, "4hALIyAGgg", "a wide sparse block: the cost of a point with z1 = 0 is that of z2 - 1"],
  ["geometry", {"type":"LineString","coordinates":[[100,40],[100.0003687,40.0001846],[100.0021835,40.0010919],[100.0024449,40.0012225],[100.0024875,40.0012437],[100.0030029,40.0015013],[100.0037634,40.0018817],[100.0041806,40.0020904],[100.0042067,40.0021033],[100.0070341,40.0035172],[100.0072951,40.0036475],[100.008075,40.0040375],[100.0081689,40.0040845],[100.0096254,40.0048127],[100.0106826,40.0053414],[100.0113795,40.0056897],[100.0117018,40.005851],[100.012292,40.0061461],[100.0129508,40.0064755],[100.0131391,40.0065697],[100.0144678,40.0072343],[100.0146861,40.0073436],[100.0147961,40.0073985],[100.0168119,40.0084063],[100.0191687,40.0095849],[100.0197665,40.0098839],[100.0198467,40.0099241],[100.0222625,40.0111319],[100.0255229,40.0127621],[100.0261307,40.0130658],[100.0262113,40.0131062],[46.33912,13.1695605],[46.3396714,13.1698361],[46.3419588,13.1709797],[46.342269,13.1711349],[46.342706,13.1713534],[46.3430367,13.1715188],[46.3441653,13.1720833],[46.3444976,13.1722495],[46.3459255,13.1729636],[46.3472716,13.1736366],[46.3474249,13.1737131],[46.3479208,13.1739611],[46.348847,13.174424],[46.3489573,13.1744791],[46.3499839,13.1749922],[46.3534709,13.1767356],[46.3537562,13.1768785],[46.355089,13.177545],[46.3559191,13.1779602],[46.3562605,13.178131],[46.3569042,13.1784527],[46.3595375,13.1797695],[46.3617365,13.1808692],[46.3648082,13.1824049],[46.3648473,13.1824243],[46.3649906,13.182496],[46.3671147,13.183558],[46.3686075,13.1843046],[46.371406,13.1857039]]}, {"precision":7}, "tBEMhFiAav0G_wIbzZmcCEQT7q3HmUC4FBR85lQWJVgQA8czb3TZEtE0MQMQVPzKfjneYw_Sy_Wn0NAu1E031k6Uhz-whSbHqwscpCAr2eBxjT2ReOZgAAAgAAAAP_7__9AH__oIWJ_jMOu3ZucE7sMcmJ3ao_32vBjzbHGxHNKz5OxRbqAQ7qysvJDuAdlDneel5eI6x0KIrA0kPhvuEzKE-08oqQHzuA", "mode 2: a major step that folds from -2^29 - 1, one below the boundary"],
  ["geometry", {"type":"LineString","coordinates":[[100,40],[100.0003687,40.0001846],[100.0021835,40.0010919],[100.0024449,40.0012225],[100.0024875,40.0012437],[100.0030029,40.0015013],[100.0037634,40.0018817],[100.0041806,40.0020904],[100.0042067,40.0021033],[100.0070341,40.0035172],[100.0072951,40.0036475],[100.008075,40.0040375],[100.0081689,40.0040845],[100.0096254,40.0048127],[100.0106826,40.0053414],[100.0113795,40.0056897],[100.0117018,40.005851],[100.012292,40.0061461],[100.0129508,40.0064755],[100.0131391,40.0065697],[100.0144678,40.0072343],[100.0146861,40.0073436],[100.0147961,40.0073985],[100.0168119,40.0084063],[100.0191687,40.0095849],[100.0197665,40.0098839],[100.0198467,40.0099241],[100.0222625,40.0111319],[100.0255229,40.0127621],[100.0261307,40.0130658],[100.0262113,40.0131062],[46.3391201,13.1695605],[46.3396715,13.1698361],[46.3419589,13.1709797],[46.3422691,13.1711349],[46.3427061,13.1713534],[46.3430368,13.1715188],[46.3441654,13.1720833],[46.3444977,13.1722495],[46.3459256,13.1729636],[46.3472717,13.1736366],[46.347425,13.1737131],[46.3479209,13.1739611],[46.3488471,13.174424],[46.3489574,13.1744791],[46.349984,13.1749922],[46.353471,13.1767356],[46.3537563,13.1768785],[46.3550891,13.177545],[46.3559192,13.1779602],[46.3562606,13.178131],[46.3569043,13.1784527],[46.3595376,13.1797695],[46.3617366,13.1808692],[46.3648083,13.1824049],[46.3648474,13.1824243],[46.3649907,13.182496],[46.3671148,13.183558],[46.3686076,13.1843046],[46.3714061,13.1857039]]}, {"precision":7}, "tBEMhFiAav0G_wIbzZmcCEQT7q3HmUC4FBR85lQWJVgQA8czb3TZEtE0MQMQVPzKfjneYw_Sy_Wn0NAu1E031k6Uhz-whSbHqwscpCAr2eBxjT2ReOZgAAAgAAAAf_7__7_f__A2J_jMOu3ZucE7sMcmJ3ao_32vBjzbHGxHNKz5OxRbqAQ7qysvJDuAdlDneel5eI6x0KIrA0kPhvuEzKE-08oqQHzuA", "mode 2: a major step that folds from exactly -2^29"],
];
const AUDIT_VALID = [
  ["geometry", "pQA", "a collection of two empty Points: every member takes exactly 4 bits, so the count passes the bounds rule with nothing to spare"],
  ["geometry", "LLYy6gas_AQCcABQ_wAAAABNAOIf___6", "ortho: dM * s + 2048 passes 2^31 and wraps before the shift"],
  ["geometry", "LLyi3QcnDgAC8Rkf-IAD2-VA", "ortho at latitude 67.5: COS2_17[12] alone sets the scale"],
  ["geometry", "LL0sMUcnDgAC8Rkf-IAe3jA", "ortho at latitude 73.125: COS2_17[13] alone sets the scale"],
  ["geometry", "LL21hYcnDgACwBURkf-L2_8w", "ortho at latitude 78.75: COS2_17[14] alone sets the scale"],
  ["geometry", "4gB5YUFAEACeAAAPoaNFg-uQJfMQHuvBIMpgstyRzdAbgiS3ZAVbJm5AAWLObRgODJIoYAqVREu_9m0Itv_Y-ExTK3nE04AAA", "slope-lin: the slope grows past 2^21 and a * INV[|b|] wraps in divSlope"],
  ["geometry", "7ABQigpbv4AAAA33NZPXgQDAa3QAABkASU2CeEHNuJD-KYO", "ortho closing corner with the longitude 4e9 units from the first point: remB wraps"],
  ["geometry", "pZ9le88Dk4cAAQAFnIWKKCiUTIrDCLl_SAAdwPsunDU4YAEZyFiigolEw", "k2 is carried across a paired geometry: modes 5, 0, 5 in one collection"],
  ["geometry", "4gBnCgoAWAJF4mKkAAQAAY6A85Ac3vsw6ESATlLuA", "ortho: in the prediction on the other axis (oerr), oM * os + 2048 passes 2^31 and wraps before the shift; the wall the step is given to depends on it"],
  ["geometry", "4gBnCgoAQAKJvncAAAAQAAAGATj__9H__6HqWBbND7Ks8", "ortho: om minus the prediction on the other axis passes 2^31 and wraps; |err| lies between the wrapped and the exact value"],
  ["geometry", "5BBvl_QK-gAWAKAAAA6NgY0j20ivg8tjAQ95XsQ7ORYAAADG4Y1tFM", "ortho closing corner in a wide string: the predicted step plus the residual passes 2^31 and wraps before it is added to a position that is not wrapped"],
  ["geometry", "4hAKIyAHAAAAAB_____A", "a wide sparse block with z1 = 0 and z2 = 2^32: more than 32 bits, and valid in a wide string"],
  ["geometry", "4gB5QUFADwCeEAAgAAX4Bf__tAX_f___KBQAf__4goAT__4FABv__BQAL__AsAD__gVAA__gM_9gH_8BgDHgw", "divSlope with |b| below 512 (a major step of 4) where a * INV[|b|] wraps at 32 bits"],
  ["geometry", "4gB5QUFADwCeEAAgAAX4Bf__tAX_f___KBQAf__4goAT__4FABv__BQAL__AsAD__gVAA__gM4Bv_f8GbgAZA", "divSlope with |b| = 512 and |a| of 65536 or more: the division, not the table"],
  ["geometry", "4gBmCgoASASX_f0AAhgAAAH_bIAGQ", "ortho: dM * s + 2048 wraps at 32 bits before the shift"],
  ["geometry", "4gBmCgoAUAT_-_0ABCf4AAD_P0AF3A", "ortho: on the other axis, oM * os + 2048 wraps at 32 bits before the shift, and the wall the step is given to changes"],
  ["geometry", "5ABuigoAYAJNxAAAAIgABL43DwZAAxG4fo", "ortho: a wall of exactly 2^18 units east is too long to set the frame"],
  ["geometry", "5BBvAAACADAkgWAAAAB1AfTDO5rI4AIm1lAds60AAtoBAdpv2ZL8Jcg", "ortho: a slanted closing corner where the longitude left to close passes 32 bits and wB is not 0"],
  ["geometry", "6KYELS2MuoGrPwAAAIAONzAEWGoHDUC58gACksNQIAONzv3oIAAA", "a MultiLineString with Z and M: the parameter of M is carried from one line to the next"],
];
const AUDIT_INVALID = [
  ["geometry", "YlI", "TRUNCATED", "a ring count of 1 with 3 bits left: the bounds rule comes before NON_CANONICAL"],
  ["geometry", "4RBBAA", "NON_CANONICAL", "a sized number of length 1 whose bit is 0: a second spelling of zero"],
  ["geometry", "4hAr0gAAAAAAAAAA0_________AAAAAAAAIwAAAAAAAAAAAAAAAAA", "OUT_OF_RANGE", "class 2 with k = 52 in a wide d2 line: the value is 2^53, although the position it leads to is in range"],
  ["geometry", "0vQH", "UNSUPPORTED_VERSION", "a collection member of type 7 in the last 3 bits of the string"],
  ["geometry", "JSzHfA1yY", "TRUNCATED", "mode 1 on a one-point LineString, cut inside the position: the mode is judged at the end of the geometry"],
  ["geometry", "A", "CHECKSUM", "check required: a short header has none", {"checksum":true}],
  ["geometry", "4AA", "CHECKSUM", "check required: an extended header with check = 00", {"checksum":true}],
  ["geometry", "1", "UNSUPPORTED_VERSION", "check required: a reserved short header is refused before the missing check", {"checksum":true}],
  ["geometry", "4AG", "UNSUPPORTED_VERSION", "check required: check = 11 is refused before the missing check", {"checksum":true}],
  ["geometry", "4A", "TRUNCATED", "check required: an extended header of 2 characters is TRUNCATED first", {"checksum":true}],
  ["line", "A", "CHECKSUM", "check required, line asked for: CHECKSUM comes before WRONG_TYPE", {"checksum":true}],
  ["geometry", "4MQLAZGCClk6aKrI", "CHECKSUM", "check required: a valid string with options and no check", {"checksum":true}],
  ["geometry", "7gA", "CHECKSUM", "check required: an extended header with check = 00 and type 7: the missing check is judged before the type", {"checksum":true}],
  ["geometry", "7gA", "UNSUPPORTED_VERSION", "the same string without the requirement: type 7"],
  ["geometry", "QVA", "TRUNCATED", "a Polygon with a ring count of 2 and 7 bits left: 2 * 4 is more than 7, so the bounds rule refuses it"],
  ["geometry", "0rg", "UNSUPPORTED_VERSION", "a collection with 2 members and 8 bits left: the count passes the bounds rule, and the member of type 7 is read"],
  ["geometry", "kVg", "TRUNCATED", "a MultiLineString with 2 lines and 7 bits left: the bounds rule refuses it"],
  ["geometry", "6AAXgA", "EMPTY_CLOSED_PATH", "a MultiLineString with 2 lines and 8 bits left: the count passes the bounds rule, and the closed line of no points is read"],
  ["geometry", "4xAmgAADUAAQAAAAAAAAP_______-E", "OUT_OF_RANGE", "a wide d2 line: an all-zero block (k = -2) keeps the step and takes the position past 2^50"],
  ["geometry", "4xArAAANYAAAAAAAAD________g", "OUT_OF_RANGE", "a wide d2 line: a point of a sparse block whose mask bit is 0 keeps the step and takes the position past 2^50"],
  ["geometry", "5RBuaQAAAAAAAAAAAgGIBkY", "OUT_OF_RANGE", "a wide ortho ring: the closing corner takes the position past 2^50"],
  ["geometry", "4xQAVpAAAAAAAAAAAAAY", "OUT_OF_RANGE", "a wide paired block with Z, cut before the Z values: the position past 2^50 is refused before they are read"],
  ["geometry", "4qQAUAAAAAAAAA6QBs", "NON_CANONICAL", "the Z parameter in the long form with code 54 (-2) after 0: the short form reaches -2, so it is NON_CANONICAL before it is out of range"],
  ["geometry", "KWAAAAAAAAgGg", "NON_CANONICAL", "k2 of a split block in the long form with code 26 (-2) after 0: the short form reaches -2, so it is NON_CANONICAL before it is out of range"],
  ["geometry", "4hArA0gAAAAAAAB4AAAAAAAAD________IAAAAAAAAB________0", "OUT_OF_RANGE", "a wide d2 line: a sparse value with z1 = 0 and z2 = 2^53 - 1 overflows 53 bits although the position stays in range"],
];
for (const [kind, input, o, string, why] of AUDIT_ENCODE) {
  const got = addEncode(kind, input, o, why);
  if (got !== string) throw new Error(`the canonical encoder writes ${got} where the audits have ${string} (${why})`);
  addInformative(kind, input, o);
}
for (const [kind, string, why] of AUDIT_VALID) addDecode(string, kind, why);
// the cases for one entry point first, so that they keep their own note
for (const [kind, string, code, why, options] of AUDIT_INVALID) if (kind === 'line') addInvalid(string, why, code, options, 'line');
for (const [kind, string, code, why, options] of AUDIT_INVALID) if (kind !== 'line') addInvalid(string, why, code, options);

// ---------------------------------------------------------------- what a caller can ask of a decoder

// A required check (SPEC.md section 12) and the two limits (section 14) are
// the caller's, so these cases carry them in `options`. A decoder that has
// no such option skips the case.
{
  const LX = 'LIMIT_EXCEEDED', need = { checksum: true };
  // A check that's there satisfies the requirement, short or full.
  addDecode('4MFgMjBBSydNAh6svhg', 'geometry', 'a check is required and the full one is there', need);
  addDecode('4MDgMjBBSydNArK', 'geometry', 'a check is required and the short one is there', need);
  const checkedLine = Ref.encode({ type: 'LineString', coordinates: [[13.4, 52.5], [13.41, 52.51], [13.43, 52.5]] }, { precision: 5, checksum: true });
  addDecode(checkedLine, 'line', 'a line, with a check required and the full one there', need);
  addInvalid(checkedLine.slice(0, -1) + (checkedLine.endsWith('A') ? 'Q' : 'A'), 'a check is required, and the one that is there fails', CS, need);

  // maxPositions. Every type, with every kind of empty part: at what the
  // string holds it decodes, and at one under it it's LIMIT_EXCEEDED.
  const square = [[0, 0], [1, 0], [1, 1], [0, 0]];
  const shapes = [
    { type: 'Point', coordinates: [] },
    { type: 'Point', coordinates: [1, 2] },
    { type: 'Point', coordinates: [1, 2, 3, 4] },
    { type: 'LineString', coordinates: [] },
    { type: 'LineString', coordinates: [[1, 2]] },
    { type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] },
    { type: 'LineString', coordinates: [[1, 2], [3, 4], [1, 2]] },
    { type: 'MultiPoint', coordinates: [] },
    { type: 'MultiPoint', coordinates: [[1, 2], [1, 2], [3, 4]] },
    { type: 'Polygon', coordinates: [] },
    { type: 'Polygon', coordinates: [[]] },
    { type: 'Polygon', coordinates: [square, [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], []] },
    { type: 'MultiLineString', coordinates: [] },
    { type: 'MultiLineString', coordinates: [[], [[1, 2]], [[1, 2], [3, 4]], []] },
    { type: 'MultiPolygon', coordinates: [] },
    { type: 'MultiPolygon', coordinates: [[], [[]], [square], [[[5, 5], [6, 5], [6, 6], [5, 5]], [[5.1, 5.1], [5.2, 5.1], [5.2, 5.2], [5.1, 5.1]]]] },
    { type: 'GeometryCollection', geometries: [] },
    { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [] }, { type: 'Point', coordinates: [1, 2] }, { type: 'GeometryCollection', geometries: [{ type: 'GeometryCollection', geometries: [] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] }, { type: 'MultiPolygon', coordinates: [[square]] }] },
  ];
  for (const g of shapes) {
    const s = Ref.encode(g, { precision: 5, zPrecision: 0, mPrecision: 0 }), n = counts(Ref.decode(s)), what = `${g.type} that holds ${n}`;
    addDecode(s, 'geometry', `a ${what}, at maxPositions ${n}`, { maxPositions: n });
    if (g.type === 'LineString') addDecode(s, 'line', `a line that holds ${n}, at maxPositions ${n}`, { maxPositions: n });
    addInvalid(s, `a ${what}, at maxPositions ${n - 1}`, LX, { maxPositions: n - 1 }, g.type === 'LineString' ? undefined : 'geometry');
  }
  // Where the count falls among the other rules.
  const cap = (n) => ({ maxPositions: n });
  const rest = p5 + '00000000 00011' + '1'.repeat(250); // a first position, then a parameter in the long form that the short one reaches
  const open = '0010 00 0' + count(1000), closed = '0010 00 1' + count(1000);
  addInvalid(b64(open), 'a count of 1,000 that the string cannot hold: the bounds rule comes before the limit', TR, cap(10));
  addInvalid(b64(open), 'the same with nothing allowed: the geometry counts before its path is read', LX, cap(0));
  addInvalid(b64(open + rest), 'a path of 1,000 points counts when its count is read, before any position: 1,002 with the path and the geometry', LX, cap(1001));
  addInvalid(b64(open + rest), 'the same at 1,002: judged for what follows the count', NC, cap(1002));
  addInvalid(b64(closed + rest), 'a closed path of 1,000 coded points counts 1,001 positions: 1,003 in all', LX, cap(1002));
  addInvalid(b64(closed + rest), 'the same at 1,003', NC, cap(1003));
  addInvalid(b64('0010 00 1' + count(0)), 'a closed path of no points is refused for itself: a path counts only when its count has been read and judged', 'EMPTY_CLOSED_PATH', cap(1));
  addInvalid(b64('0010 00 1' + count(0)), 'the same with nothing allowed: the geometry counts first', LX, cap(0));
  addInvalid(b64('0010 00 0' + '0'.repeat(24) + '1'.repeat(30)), 'a count with 24 leading zeros is COUNT_TOO_LARGE before the path counts', 'COUNT_TOO_LARGE', cap(1));
  addInvalid(b64('0100 00 0' + count(1) + '1111 1111'), 'a ring count of 1, in a string the limit allows', NC, cap(2), 'geometry');
  addInvalid(b64('0100 00 0' + count(1) + '1111 1111'), 'the same at 1: a polygon counts before its ring count is read', LX, cap(1), 'geometry');
  addInvalid(b64('0100 00 0' + count(9)), 'a ring count the string cannot hold is TRUNCATED at any limit', TR, cap(2), 'geometry');
  addInvalid(b64('10100' + count(1) + '111 000000'), 'a member of type 7 is judged before it counts', UV, cap(1), 'geometry');
  addInvalid(b64('10100' + count(1) + '111 000000'), 'the same with nothing allowed: the collection counts first', LX, cap(0), 'geometry');
  addInvalid(b64('10100' + count(1) + '000 0'), 'a collection of one empty Point holds 2', LX, cap(1), 'geometry');
  addDecode(b64('10100' + count(1) + '000 0'), 'geometry', 'the same at 2', cap(2));
  const deepest = '10100' + (count(1) + '110').repeat(32) + count(0);
  addInvalid(b64(deepest), '33 nested collections, at 33', 'TOO_DEEP', cap(33), 'geometry');
  addInvalid(b64(deepest), 'the same at 32: a collection counts before its depth is judged', LX, cap(32), 'geometry');
  addInvalid(pt, 'a line is asked for and the string is a Point: WRONG_TYPE comes before any count', 'WRONG_TYPE', cap(0), 'line');
  addInvalid(pt, 'a check is required and missing: CHECKSUM comes before any count', CS, { maxPositions: 0, checksum: true });
  addInvalid(b64('1111'), 'a reserved header comes before any count', UV, cap(0));
  // A count of 0 whose bits run past the end is TRUNCATED, not charged to the
  // budget first (a fast decoder once did that).
  addInvalid('5gYAB', 'a cut path count of 0 under a tight limit: TRUNCATED comes before the count is charged', TR, cap(1), 'geometry');
  addInvalid('pJE', 'the same inside a collection', TR, cap(2), 'geometry');
  addInvalid('Pk', 'the same for a ring count', TR, cap(1), 'geometry');
  // A count comes before the read behind it. With the limit reached, a string
  // that ends right there is LIMIT_EXCEEDED, and TRUNCATED only when the
  // limit allows one more. A decoder that counted after the read passed
  // every other case here.
  const cutPath = b64('0010 00 0' + count(3)); // a path of 3 points, and the string ends inside its first position
  addInvalid(cutPath, 'a path of 3 points whose first position is cut short: the path and its points count before a position is read', LX, cap(4));
  addInvalid(cutPath, 'the same at 5: now the cut is found', TR, cap(5));
  const cutPolygon = b64('10100' + (count(1) + '110').repeat(2) + count(1) + '010' + '1110'); // three collections around a Polygon, whose mode is the last bits of the string
  addInvalid(cutPolygon, 'a polygon that begins where the string ends: it counts before its first bit is read', LX, cap(4), 'geometry');
  addInvalid(cutPolygon, 'the same at 5', TR, cap(5), 'geometry');
  addInvalid('C', 'a Point whose position is cut short: the position counts before it is read', LX, cap(1), 'geometry');
  addInvalid('C', 'the same at 2', TR, cap(2), 'geometry');
  addInvalid('L', 'a LineString cut inside its mode: the geometry counts before the mode is read', LX, cap(0));
  addInvalid('L', 'the same at 1', TR, cap(1));

  // maxLength: judged first of all.
  for (const s of [pt, checkedLine, 'A']) {
    addDecode(s, 'geometry', `${s.length} characters at maxLength ${s.length}`, { maxLength: s.length });
    addInvalid(s, `${s.length} characters at maxLength ${s.length - 1}`, LX, { maxLength: s.length - 1 });
  }
  addDecode(checkedLine, 'line', 'both limits and a required check, each just met', { checksum: true, maxLength: checkedLine.length, maxPositions: 5 });
  addInvalid(checkedLine, 'both limits, and the positions one too many', LX, { maxLength: checkedLine.length, maxPositions: 4 });
  addInvalid('!'.repeat(9), 'the length is judged before the characters are', LX, { maxLength: 8 });
  addInvalid('!'.repeat(9), 'the same at its length: now the characters are judged', 'BAD_CHARACTER', { maxLength: 9 });
  addInvalid('', 'the empty string is TRUNCATED at any limit', TR, { maxLength: 0 });
  addInvalid(pt, 'the length comes before a missing check', LX, { maxLength: pt.length - 1, checksum: true });
  addInvalid(b64('1111') + 'A', 'the length comes before a reserved header', LX, { maxLength: 1 });

  // The default maxPositions, 2^20, with no option given: one string that
  // holds one more and one that holds exactly that. Each is a count and then
  // a string too short for it by far, but long enough for the bounds rule
  // (a point for every 4 bits left), so it's 43,700 characters and no
  // geometry has to be written out. The default maxLength, 2^24, has no
  // case: the string would be 16 million characters.
  const N = 2 ** 20, filler = '1'.repeat(N / 4);
  const holds = (units) => b64('0010 00 0' + count(units - 2) + p5 + '00000000 00011' + filler);
  addInvalid(holds(N + 1), 'the default maxPositions is 2^20: a path whose count brings the string to 2^20 + 1 is refused at the count', LX);
  addInvalid(holds(N), 'the same with one point fewer holds exactly 2^20, and is judged for what follows the count', NC);
  addInvalid(holds(N + 1), 'a limit that is given replaces the default', NC, cap(N + 1), 'geometry');
}

// ---------------------------------------------------------------- the binary form (SPEC.md section 23)

// Every string above that decodes has its value in its case. What follows
// are the cases a string can't carry: values that are refused, and limits
// that count bytes. They go to binary-invalid.json and binary-decode.json.
const binaryInvalidCases = [], binaryDecodeCases = [];
const unhex = (h) => Uint8Array.from(h.replace(/\s/g, '').match(/../g) || [], (x) => parseInt(x, 16));
const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));
const be = (v, bytes) => Uint8Array.from({ length: bytes }, (_, i) => (v >>> (8 * (bytes - 1 - i))) & 255);
const flipped = (v, bit) => { const c = v.slice(); c[bit >> 3] ^= 128 >> (bit & 7); return c; };
// A code must not depend on what the fast codec decoded before, a string or a value.
const longValue = Fast.toValue(longValid);
const statelessValue = (fn, v, o) => {
  const a = codeOf(fn, v, o);
  Fast.decodeValue(longValue);
  const b = codeOf(fn, v, o);
  Fast.decodeValue(Uint8Array.of(0));
  const c = codeOf(fn, v, o);
  Fast.decode(longValid);
  if (codeOf(fn, v, o) !== a || b !== a || c !== a) throw new Error(`the fast codec's code for the value ${hex(v)} depends on the previous call`);
  return a;
};
let wrongTypeValues = 0;
// A value both decoders refuse, like addInvalid for a string. A value that
// decodes after all is left out. What a decoder refuses, the conversion to a
// string and canonicalValue refuse with the same code.
function addBinInvalid(value, why, expect, options, only) {
  for (const [kind, f, r] of [['geometry', Fast.decodeValue, Ref.decodeValue], ['line', Fast.decodeLineValue, Ref.decodeLineValue]]) {
    if (only && kind !== only) continue;
    const key = 'b' + kind + ' ' + (options ? JSON.stringify(options) + ' ' : '') + hex(value);
    if (seen.has(key)) continue;
    const a = statelessValue(f, value, options), b = codeOf(r, value, options);
    if (a !== b) throw new Error(`the codecs refuse the value ${hex(value)} differently: ${a} / ${b}`);
    if (expect !== undefined && kind === (only ?? 'geometry') && b !== expect) throw new Error(`the value ${hex(value)} (${why}) is ${b}, not ${expect}`);
    if (b === null) continue;
    if (kind === 'geometry') {
      for (const fn of [Fast.fromValue, Ref.fromValue, Fast.canonicalValue, Ref.canonicalValue]) {
        if (codeOf(fn, value, options) !== b) throw new Error(`${fn.name} doesn't refuse the value ${hex(value)} with ${b}`);
      }
    }
    if (b === 'WRONG_TYPE' && !why && !only && wrongTypeValues++ % 20) continue;
    seen.add(key);
    binaryInvalidCases.push({ kind, binary: hex(value), code: b, ...(why ? { why } : {}), ...(options ? { options } : {}) });
  }
}
// A value that decodes, as a case of its own: its options are the decoder's
// for the value, and say nothing about its string. The fields are those of
// decode.json, and the generator checks the same things.
function addBinValid(value, kind, why, options, to) {
  const key = 'B' + kind + ' ' + (options ? JSON.stringify(options) + ' ' : '') + (to ? JSON.stringify(to) + ' ' : '') + hex(value);
  if (seen.has(key)) return;
  seen.add(key);
  const h = Ref.inspectValue(value, options);
  const g = kind === 'line' ? Ref.decodeLineValue(value, options) : h.geometry;
  const d = diff(kind === 'line' ? Fast.decodeLineValue(value, options) : Fast.decodeValue(value, options), g);
  if (d) throw new Error(`the codecs disagree on the value ${hex(value)}: ${d}`);
  const str = Ref.fromValue(value, options);
  if (Fast.fromValue(value, options) !== str) throw new Error(`the codecs disagree on the string of the value ${hex(value)}`);
  if (hex(Ref.toValue(str)) !== hex(value) || hex(Fast.toValue(str)) !== hex(value)) throw new Error(`the string of the value ${hex(value)} doesn't give it back`);
  const same = { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum };
  if (hex(Ref.encodeValue(h.geometry, { ...same, choices: h.choices })) !== hex(value)) throw new Error(`the value ${hex(value)} isn't what its geometry and coding choices give`);
  const canonical = Ref.canonical(str), canon = hex(Ref.toValue(canonical));
  if (hex(Fast.canonicalValue(value, options)) !== canon || hex(Ref.canonicalValue(value, options)) !== canon) throw new Error(`the codecs disagree on the canonical value of ${hex(value)}`);
  const p = { precision: h.precision, zPrecision: h.zPrecision ?? null, mPrecision: h.mPrecision ?? null };
  const c = { kind, binary: hex(value), string: str, precision: h.precision };
  if (p.zPrecision !== null) c.zPrecision = p.zPrecision;
  if (p.mPrecision !== null) c.mPrecision = p.mPrecision;
  if (kind === 'line') Object.assign(c, { line: g, integers: g.map((pt) => ints(pt, p)) });
  else Object.assign(c, { geometry: g, integers: integersOf(g, p) });
  c.canonical = canonical === str ? true : canonical;
  if (canonical !== str) c.canonicalBinary = canon;
  // canonical and canonicalValue at a target: the canonical string and
  // value for the geometry at those settings, with the decoder's options.
  if (to) {
    const t = Ref.canonical(str, { to }), tb = hex(Ref.toValue(t));
    if (Fast.canonical(str, { to }) !== t) throw new Error(`the codecs disagree on the canonical string of ${str} at ${JSON.stringify(to)}`);
    for (const M of [Fast, Ref]) if (hex(M.canonicalValue(value, { ...options, to })) !== tb) throw new Error(`the codecs disagree on the canonical value of ${hex(value)} at ${JSON.stringify(to)}`);
    Object.assign(c, { to, canonicalTo: t, canonicalBinaryTo: tb });
  }
  if (why) c.why = why;
  if (options) c.options = options;
  binaryDecodeCases.push(c);
}

// The bits of a string that's refused, 8 to a byte: what its mistake looks
// like in a value. Null when it has none: a character outside the alphabet
// isn't bits. A check is carried as a check: when the header names one and
// the string is long enough to hold it, the characters before it are packed
// and the value's own check is put after them, right where the string's was
// right and with its last bit wrong where the string's was wrong.
function packed(str) {
  const bits = [];
  for (const ch of str) { const v = A.indexOf(ch); if (v < 0) return null; for (let b = 5; b >= 0; b--) bits.push((v >> b) & 1); }
  const pack = (n) => { const out = new Uint8Array(Math.ceil(n / 8)); for (let i = 0; i < n; i++) if (bits[i]) out[i >> 3] |= 128 >> (i & 7); return out; };
  const kind = str.length >= 3 && bits.slice(0, 4).join('') === '1110' ? bits[15] * 2 + bits[16] : 0, tail = kind === 2 ? 6 : 2;
  if (kind !== 1 && kind !== 2 || str.length < 3 + tail) return pack(bits.length);
  const body = str.length - tail, crc = Ref.crc32c(str, body), at = body * 6, read = (from, n) => bits.slice(from, from + n).reduce((v, b) => v * 2 + b, 0);
  const right = kind === 2 ? read(at, 32) === crc && read(at + 32, 4) === 0 : read(at, 12) === crc >>> 20;
  const payload = pack(at), sum = Ref.crc32c(payload), wrong = right ? 0 : 1;
  return cat(payload, kind === 2 ? be(sum ^ wrong, 4) : be((sum >>> 16) ^ wrong, 2));
}
// Every refused string above, as a value. Most keep their code. A few get
// another one, because a value pads to 8 bits where a string pads to 6, and
// the bounds rule, TRUNCATED and TRAILING_DATA look at the length. A few
// decode: those go to binary-decode.json. A limit on length isn't carried
// over, because it counts another unit, and the empty string is left to the
// cases about no bytes below.
const carried = { kept: 0, moved: 0, valid: 0, none: 0 };
for (const c of invalidCases.slice()) {
  const value = c.string === '' || (c.options && 'maxLength' in c.options) ? null : packed(c.string);
  if (value === null) { carried.none++; continue; }
  const code = codeOf(c.kind === 'line' ? Ref.decodeLineValue : Ref.decodeValue, value, c.options);
  if (code === null) {
    carried.valid++;
    addBinValid(value, c.kind, `the bits of the string ${c.string}, which is ${c.code}: 8 to a byte they are a value`, c.options);
    continue;
  }
  if (code === c.code) carried.kept++; else carried.moved++;
  addBinInvalid(value, code === c.code ? c.why : (c.why ? c.why + '. ' : '') + `The string ${c.string} is ${c.code}`, undefined, c.options, c.kind);
}
console.log(`refused strings as values: ${carried.kept} keep their code, ${carried.moved} get another, ${carried.valid} decode, ${carried.none} have no value`);

{
  const LX = 'LIMIT_EXCEEDED', TD = 'TRAILING_DATA';
  const point5 = Ref.encodeValue({ type: 'Point', coordinates: [13.40495, 52.52001] }); // 54 bits in 7 bytes
  const pointG = { type: 'Point', coordinates: [13.404954, 52.520008] };
  const full = Ref.encodeValue(pointG, { precision: 6, checksum: true }), short = Ref.encodeValue(pointG, { precision: 6, checksum: 'short' }); // 73 bits in 10 bytes, and the check
  const fullStr = Ref.encode(pointG, { precision: 6, checksum: true }), shortStr = Ref.encode(pointG, { precision: 6, checksum: 'short' });
  // the bytes, and the end of a value
  addBinInvalid(new Uint8Array(0), 'no bytes', TR);
  addBinInvalid(unhex('01'), 'an empty Point with a 1 in the last bit of its padding', TD);
  addBinInvalid(unhex('04'), 'an empty Point with a 1 in the first bit of its padding', TD);
  addBinInvalid(unhex('0000'), 'an empty Point and a byte too many: 11 bits left', TD);
  addBinInvalid(point5.slice(0, -1), 'cut Point', TR);
  addBinInvalid(cat(point5, [0]), 'a Point with 2 bits of padding, and a byte too many: 10 bits left', TD);
  addBinInvalid(cat(point5, [128]), 'a Point and a byte too many that is not zero', TD);
  addBinInvalid(flipped(point5, 54), 'a Point with a 1 in the first bit of its padding', TD);
  addBinInvalid(flipped(point5, 55), 'a Point with a 1 in the last bit of its padding', TD);
  // A value of each padding, 0 to 7 bits: with a byte more, 8 to 15 bits
  // are left, and with a 1 in each padding bit the padding isn't zero.
  const byPadding = [];
  for (const c of decodeCases) {
    if (c.options || c.kind !== 'geometry' || c.binary.length > 60) continue;
    const h = Ref.inspect(c.string), left = c.binary.length * 4 - h.bits;
    if (h.checksum === false && !byPadding[left]) byPadding[left] = [unhex(c.binary), h.bits, c.string];
  }
  for (let left = 0; left < 8; left++) {
    if (!byPadding[left]) throw new Error(`no short value with ${left} bits of padding`);
    const [value, bits, str] = byPadding[left];
    addBinInvalid(cat(value, [0]), `the value of ${str}, which has ${left} bits of padding, and a zero byte: ${left + 8} bits left`, TD);
    for (let b = bits; b < value.length * 8; b++) addBinInvalid(flipped(value, b), `the value of ${str} with a 1 in bit ${b - bits + 1} of its ${left} bits of padding`, TD);
    for (let cut = 1; cut < value.length; cut++) addBinInvalid(value.slice(0, cut), `the value of ${str}, cut to ${cut} of its ${value.length} bytes`, TR, undefined, 'geometry');
  }
  // A payload that fills its last byte, and then a zero byte: exactly 8 bits
  // are left, one more than padding can be. A decoder with a path of its own
  // for a Point or for a line has the comparison in each of them, so there's
  // one of these for each: a Point at precision 5 in 7 bytes, lines at each
  // short-header precision as a geometry and as a line, a line of more than
  // one block, a Polygon, and a line with each kind of check, where the
  // zero byte comes before a check that's right. (A mutation test found the
  // gap: with only the one case above, a decoder that allowed 8 bits in its
  // Point path or its line path passed every vector.)
  {
    const tail = (checksum) => (checksum === true ? 4 : checksum === 'short' ? 2 : 0);
    // The first of a row of geometries whose payload is a whole number of bytes.
    const whole = (what, make, options) => {
      for (let i = 0; i < 4000; i++) {
        let v;
        try { v = Ref.encodeValue(make(i), options); } catch (e) { if (e instanceof RangeError) continue; throw e; }
        if (Ref.inspectValue(v).bits === (v.length - tail(options.checksum)) * 8) return v;
      }
      throw new Error(`no ${what} whose payload fills its last byte`);
    };
    const step = (i) => [(i % 61) * 0.00137, Math.floor(i / 61) * 0.00211];
    // A line of n points and up, a point more every 61 tries, with its last point moved about.
    const lineOf = (n0) => (i) => { const n = n0 + Math.floor(i / 61) % 9; return { type: 'LineString', coordinates: Array.from({ length: n }, (_, k) => [13.4 + k * 0.0011 + (k === n - 1 ? step(i)[0] : 0), 52.5 + k * 0.0007 * (k % 3) + (k === n - 1 ? step(i)[1] : 0)]) }; };
    const found = [
      // 56 bits: both coordinates outside the short codes of the first position. At precisions 6 and 7 a Point has 60 to 62 and 68 to 70 bits, never whole bytes.
      ['a Point at precision 5', 'geometry', whole('Point', (i) => ({ type: 'Point', coordinates: [171.5 + (i % 40) * 0.2113, -66 - Math.floor(i / 40) * 0.3371] }), { precision: 5 })],
      ...[5, 6, 7].flatMap((precision) => { const v = whole('line', lineOf(3), { precision }); return [[`a short LineString at precision ${precision}`, 'geometry', v], [`a short line at precision ${precision}`, 'line', v]]; }),
      ...(() => { const v = whole('line', lineOf(36), { precision: 5 }); return [['a LineString of more than two blocks', 'geometry', v], ['a line of more than two blocks', 'line', v]]; })(),
      ['a Polygon', 'geometry', whole('Polygon', (i) => ({ type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001 + step(i)[0], 0.001 + step(i)[1]], [0, 0]]] }), { precision: 5 })],
    ];
    for (const [what, kind, v] of found) addBinInvalid(cat(v, [0]), `${what} whose payload fills its ${v.length} bytes, and a zero byte: 8 bits left`, TD, undefined, kind);
    if (found[0][2].length !== 7) throw new Error('the Point at precision 5 that fills its bytes is not 7 bytes');
    for (const checksum of ['short', true]) {
      const v = whole('checked line', lineOf(3), { precision: 6, checksum }), n = v.length - tail(checksum);
      const body = cat(v.slice(0, n), [0]), sum = Ref.crc32c(body);
      addBinInvalid(cat(body, checksum === true ? be(sum, 4) : be(sum >>> 16, 2)), `a LineString with the ${checksum === true ? 'full' : 'short'} check whose payload fills its ${n} bytes, a zero byte, and the check of all ${n + 1}: 8 bits left`, TD);
    }
  }
  // headers
  for (const h of ['f0', 'ff', 'f000', 'd4', 'dc', 'df00']) addBinInvalid(unhex(h), 'a reserved header', UV);
  addBinInvalid(unhex('e0'), 'an extended header cut after 8 bits', TR);
  addBinInvalid(unhex('e000'), 'an extended header cut after 16 bits: the 17th is missing', TR);
  addBinInvalid(unhex('efff'), 'an extended header with type 7, cut after 16 bits: all 13 bits are read before any is judged', TR);
  addBinInvalid(unhex('e00180'), 'check = 11', UV);
  addBinInvalid(unhex('ee0000'), 'extended type 7', UV);
  addBinInvalid(unhex('e0a000'), 'the extended header for a Point at precision 5 with no option: the short header must be used', NC);
  // the check
  addBinValid(full, 'geometry', 'a Point with the full check: the 4 bytes after the 10 of the payload');
  addBinValid(short, 'geometry', 'a Point with the short check: the 2 bytes after the 10 of the payload');
  for (let b = 0; b < 32; b++) addBinInvalid(flipped(full, 80 + b), `the full check with bit ${b + 1} of its 32 changed`, CS, undefined, 'geometry');
  for (let b = 0; b < 16; b++) addBinInvalid(flipped(short, 80 + b), `the short check with bit ${b + 1} of its 16 changed`, CS, undefined, 'geometry');
  for (const [name, v] of [['full', full], ['short', short]]) {
    const need = name === 'full' ? 7 : 5;
    for (let cut = 1; cut < v.length; cut++) addBinInvalid(v.slice(0, cut), `a Point with the ${name} check cut to ${cut} bytes: ${cut < 3 ? 'the header is cut' : cut < need ? `fewer than the ${need} a value with this check has` : 'the last bytes are taken for the check'}`, cut < need ? TR : CS, undefined, 'geometry');
    addBinInvalid(cat(v, [0]), `a Point with the ${name} check and a byte after it: the check is the last bytes`, CS);
    for (const bit of [4, 9, 14, 17, 40, 79]) addBinInvalid(flipped(v, bit), `a Point with the ${name} check and bit ${bit + 1} of its payload changed: the check comes before anything else is judged`, CS, undefined, 'geometry');
    // One bit of the check field changed: it names no check (and this header then needs no extended form), or the reserved kind.
    addBinInvalid(flipped(v, 15), `a Point with the ${name} check and bit 16 changed, the first of the check field: check = ${name === 'full' ? '00' : '11'}`, name === 'full' ? NC : UV, undefined, 'geometry');
    addBinInvalid(flipped(v, 16), `a Point with the ${name} check and bit 17 changed, the second of the check field: check = ${name === 'full' ? '11' : '00'}`, name === 'full' ? UV : NC, undefined, 'geometry');
    addBinInvalid(v, `a Point with the ${name} check, as a line: the check is verified before the type is judged`, 'WRONG_TYPE', undefined, 'line');
    addBinInvalid(flipped(v, 85), `the same with a wrong check, as a line`, CS, undefined, 'line');
  }
  const payload = full.slice(0, 10), crc = Ref.crc32c(payload), shortPayload = short.slice(0, 10), shortCrc = Ref.crc32c(shortPayload);
  addBinInvalid(cat(payload, be(crc, 4).reverse()), 'the full check with its 4 bytes in the opposite order', CS);
  addBinInvalid(cat(payload, be(Ref.crc32c(fullStr, fullStr.length - 6), 4)), `the 32 bits of the check of its string ${fullStr}, which covers the characters`, CS);
  addBinInvalid(cat(payload, be(crc, 4), [0]), 'the full check and a zero byte, as a string has 4 zero bits after it', CS);
  addBinInvalid(cat(payload, be(crc >>> 16, 2)), 'the header names the full check and the value ends in the short one', CS);
  addBinInvalid(cat(shortPayload, be(shortCrc >>> 16, 2).reverse()), 'the short check with its 2 bytes in the opposite order', CS);
  addBinInvalid(cat(shortPayload, be(shortCrc & 65535, 2)), 'the 16 least significant bits of the CRC in place of the 16 most significant', CS);
  // The short check of that Point is 40 00, which 12 bits and 4 zero bits
  // would give too. So the cases about the 12 bits a string keeps use
  // another Point, whose check is e5 81.
  {
    const other = { type: 'Point', coordinates: [13.40495, 52.52001] }, v = Ref.encodeValue(other, { precision: 5, checksum: 'short' }), s = Ref.encode(other, { precision: 5, checksum: 'short' });
    const body = v.slice(0, -2), sum = Ref.crc32c(body);
    if ((sum >>> 16) % 16 === 0) throw new Error('this Point has a short check that ends in 4 zero bits too');
    addBinValid(v, 'geometry', 'a Point at precision 5 with the short check');
    addBinInvalid(cat(body, be((sum >>> 20) << 4, 2)), 'the 12 most significant bits of the CRC and 4 zero bits, where a value has 16', CS);
    addBinInvalid(cat(body, be((Ref.crc32c(s, s.length - 2) >>> 20) << 4, 2)), `the 12 bits of the check of its string ${s}, which covers the characters`, CS);
  }
  addBinInvalid(cat(shortPayload, be(shortCrc, 4)), 'the header names the short check and the value ends in the full one', CS);
  addBinInvalid(cat(shortPayload, be(Ref.crc32c(short, 12) >>> 16, 2)), 'a short check that covers the check bytes too', CS);
  addBinInvalid(unhex('e00080'), 'the header names the short check, and 3 bytes cannot hold one', TR);
  addBinInvalid(unhex('e00100'), 'the header names the full check, and 3 bytes cannot hold one', TR);
  // a required check
  const need = { checksum: true };
  addBinValid(full, 'geometry', 'a check is required, and the full check passes', need);
  addBinValid(short, 'geometry', 'a check is required, and the short check passes', need);
  addBinInvalid(unhex('00'), 'check required: a short header has none', CS, need);
  addBinInvalid(unhex('e00000'), 'check required: an extended header with check = 00', CS, need);
  addBinInvalid(unhex('f0'), 'check required: a reserved header is refused before the missing check', UV, need);
  addBinInvalid(unhex('e000'), 'check required: an extended header of 2 bytes is TRUNCATED first', TR, need);
  addBinInvalid(flipped(full, 100), 'a check is required, and the one that is there fails', CS, need);
  addBinInvalid(new Uint8Array(0), 'check required: no bytes', TR, need);
  // maxLength counts bytes. Each of these values is shorter than its string.
  const line = Ref.toValue('JXO9tgHjZgAJOtsCSe-KJgFAo4'), multi = Ref.toValue('bVutuzxsmyoBYgEPHJye0tAkZA');
  for (const [v, kind, what] of [[point5, 'geometry', 'a Point'], [line, 'geometry', 'a LineString'], [line, 'line', 'a line'], [full, 'geometry', 'a Point with the full check'], [short, 'geometry', 'a Point with the short check'], [multi, 'geometry', 'a MultiPolygon']]) {
    const chars = Ref.fromValue(v).length;
    addBinValid(v, kind, `${what} of ${v.length} bytes at maxLength ${v.length}: the limit counts bytes, and its string has ${chars} characters`, { maxLength: v.length });
    addBinInvalid(v, `${what} of ${v.length} bytes at maxLength ${v.length - 1}`, LX, { maxLength: v.length - 1 }, kind);
  }
  addBinValid(unhex('00'), 'geometry', 'one byte at maxLength 1', { maxLength: 1 });
  addBinInvalid(unhex('00'), 'one byte at maxLength 0', LX, { maxLength: 0 });
  addBinInvalid(new Uint8Array(0), 'no bytes is TRUNCATED at any limit', TR, { maxLength: 0 });
  addBinInvalid(unhex('ff'.repeat(9)), 'the length is judged before anything is read', LX, { maxLength: 8 });
  addBinInvalid(unhex('ff'.repeat(9)), 'the same at its length: now the header is judged', UV, { maxLength: 9 });
  addBinInvalid(point5, 'the length comes before a missing check', LX, { maxLength: 6, checksum: true });
  addBinInvalid(point5, 'a line is asked for: the length comes before the type', LX, { maxLength: 6 }, 'line');
  addBinValid(line, 'geometry', 'both limits, each exactly what the value has: 20 bytes, and a LineString of 3 positions holds 5', { maxLength: 20, maxPositions: 5 });
  addBinInvalid(line, 'both limits, and the positions one too many', LX, { maxLength: 20, maxPositions: 4 });
  // What isn't a value. These are here to be refused, so one that decodes stops the run.
  const foreign = (v, why, expect) => {
    if (codeOf(Ref.decodeValue, v) === null) throw new Error(`${why} decodes as a value`);
    addBinInvalid(v, why, expect, undefined, 'geometry');
  };
  const ascii = (s) => Uint8Array.from(s, (ch) => ch.charCodeAt(0));
  for (const s of ['A', 'IQ', 'DZqSC6hPP', 'JXO9tgHjZgAJOtsCSe-KJgFAo4', fullStr]) foreign(ascii(s), `the characters of the string ${s} as bytes: a string is not its value`);
  const f64 = (x, little) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, x, little); return b; };
  const wkbLE = cat([1, 1, 0, 0, 0], f64(13.40495, true), f64(52.52001, true)), wkbBE = cat([0, 0, 0, 0, 1], f64(13.40495, false), f64(52.52001, false));
  foreign(wkbLE, 'a WKB Point, little endian: no value starts with the byte 01', TD);
  foreign(wkbBE, 'a WKB Point, big endian: a value that starts with the byte 00 is that one byte', TD);
  foreign(cat([1, 1, 0, 0, 0x20, 0xe6, 0x10, 0, 0], f64(13.40495, true), f64(52.52001, true)), 'an EWKB Point with SRID 4326', TD);
  foreign(unhex('010700000000000000'), 'a WKB GeometryCollection of nothing', TD);
  foreign(cat(ascii('GP'), [0, 1, 0xe6, 0x10, 0, 0], wkbLE), 'a GeoPackage Point: the header GP, version 0, flags, SRID 4326, then WKB');
  foreign(ascii('{"type":"Point","coordinates":[13.40495,52.52001]}'), 'GeoJSON text');
}
// Every value of one byte. Three decode: 00, 10 and c0, the empty Points at
// precisions 5, 6 and 7.
for (let b = 0; b < 256; b++) addBinInvalid(Uint8Array.of(b), undefined, undefined, undefined, 'geometry');
// Every cut of some values, and changed, random and extended ones, as for strings.
{
  const rb = rng(0xb17e5);
  const values = encodeCases.concat(informativeCases).map((c) => c.binary).filter((x) => x.length < 450).map(unhex);
  for (let i = 0; i < values.length; i += 60) for (let cut = 0; cut < values[i].length; cut += Math.max(1, Math.floor(values[i].length / 12))) addBinInvalid(values[i].slice(0, cut));
  for (let i = 0; i < 900; i++) {
    const v = values[Math.floor(rb() * values.length)], pos = Math.floor(rb() * v.length), op = i % 6, c = Array.from(v);
    if (op === 0) c[pos] = Math.floor(rb() * 256);
    else if (op === 1) c.splice(pos, 1);
    else if (op === 2) c.push(1 + Math.floor(rb() * 255));
    else if (op === 3) c[pos] ^= 1 << Math.floor(rb() * 8);
    else if (op === 4) c[pos % 3] ^= 1 << Math.floor(rb() * 8); // the header
    else if (pos + 1 < c.length) { const t = c[pos]; c[pos] = c[pos + 1]; c[pos + 1] = t; } else c.shift();
    addBinInvalid(Uint8Array.from(c));
  }
  for (let i = 0; i < 300; i++) addBinInvalid(Uint8Array.from({ length: 1 + Math.floor(rb() * 30) }, () => Math.floor(rb() * 256)));
}

// ---------------------------------------------------------------- found by the audits of the binary form, December 2026

// Four audits of the binary form changed one rule at a time in a decoder,
// and kept every change that no case noticed: one more point or part than
// the bounds rule allows at each count, bitsLeft that runs on through the
// check, a 1 in the padding before a check that holds, a read into the
// check, and the counts against maxPositions around a check and the
// precisions of Z and M. The values and strings are theirs. What they're
// refused with is computed here like everything else, and must be the code
// the audits gave.
const BIN_AUDIT_INVALID = [
  ['geometry', '2008b3197503567e0003e0', 'TRUNCATED', 'a LineString of 270 points with 67 bits left in a paired mode: one over the bounds rule, where 269 is the most'],
  ['line', '2008b3197503567e0003e0', 'TRUNCATED', 'a LineString of 270 points with 67 bits left in a paired mode: one over the bounds rule, where 269 is the most'],
  ['geometry', '2008ab197503567e0003e0', 'OUT_OF_RANGE', 'a LineString of 269 points with 67 bits left: exactly at the bounds rule, then a long-form Rice parameter of 31'],
  ['line', '2008ab197503567e0003e0', 'OUT_OF_RANGE', 'a LineString of 269 points with 67 bits left: exactly at the bounds rule, then a long-form Rice parameter of 31'],
  ['geometry', '2824b197503567e0003e', 'TRUNCATED', 'a slope-fold LineString of 65 points with 63 bits left: one over the bounds rule of the split modes'],
  ['line', '2824b197503567e0003e', 'TRUNCATED', 'a slope-fold LineString of 65 points with 63 bits left: one over the bounds rule of the split modes'],
  ['geometry', '28243197503567e0003e', 'OUT_OF_RANGE', 'a slope-fold LineString of 64 points with 63 bits left: exactly at the bounds rule, then a long-form Rice parameter of 31'],
  ['line', '28243197503567e0003e', 'OUT_OF_RANGE', 'a slope-fold LineString of 64 points with 63 bits left: exactly at the bounds rule, then a long-form Rice parameter of 31'],
  ['geometry', 'e2a0804058cba81ab3f0001fda93', 'OUT_OF_RANGE', 'a LineString of 249 points with the short check: 62 bits left before the check, exactly at the bounds rule; the 16 bits of the check are not left'],
  ['line', 'e2a0804058cba81ab3f0001fda93', 'OUT_OF_RANGE', 'a LineString of 249 points with the short check: 62 bits left before the check, exactly at the bounds rule; the 16 bits of the check are not left'],
  ['geometry', 'e2a0804098cba81ab3f0001ff492', 'TRUNCATED', 'a LineString of 250 points with the short check: 62 bits left before the check, one over the bounds rule; the 16 bits of the check are not left'],
  ['geometry', 'e2a0804098cba81ab3f0001ff492', 'TRUNCATED', 'a LineString of 250 points with the short check: 62 bits left before the check, one over the bounds rule; the 16 bits of the check are not left, counted', { maxPositions: 64 }],
  ['line', 'e2a0804098cba81ab3f0001ff492', 'TRUNCATED', 'a LineString of 250 points with the short check: 62 bits left before the check, one over the bounds rule; the 16 bits of the check are not left'],
  ['geometry', 'e2a1004058cba81ab3f0001f37fd9b83', 'OUT_OF_RANGE', 'a LineString of 249 points with the full check: 62 bits left before the check, exactly at the bounds rule; the 32 bits of the check are not left'],
  ['line', 'e2a1004058cba81ab3f0001f37fd9b83', 'OUT_OF_RANGE', 'a LineString of 249 points with the full check: 62 bits left before the check, exactly at the bounds rule; the 32 bits of the check are not left'],
  ['geometry', 'e2a1004098cba81ab3f0001f19fcc6d5', 'TRUNCATED', 'a LineString of 250 points with the full check: 62 bits left before the check, one over the bounds rule; the 32 bits of the check are not left'],
  ['geometry', 'e2a1004098cba81ab3f0001f19fcc6d5', 'TRUNCATED', 'a LineString of 250 points with the full check: 62 bits left before the check, one over the bounds rule; the 32 bits of the check are not left, counted', { maxPositions: 64 }],
  ['line', 'e2a1004098cba81ab3f0001f19fcc6d5', 'TRUNCATED', 'a LineString of 250 points with the full check: 62 bits left before the check, one over the bounds rule; the 32 bits of the check are not left'],
  ['geometry', 'a67000', 'TRUNCATED', 'a GeometryCollection of 4 members with 15 bits left: one over the bounds rule (the first member would be type 7)'],
  ['geometry', 'a67000', 'TRUNCATED', 'a GeometryCollection of 4 members with 15 bits left: one over the bounds rule (the first member would be type 7), counted', { maxPositions: 64 }],
  ['geometry', '908e00000000', 'TRUNCATED', 'a MultiLineString of 9 lines with 35 bits left: one over the bounds rule (the first line would be a closed empty path)'],
  ['geometry', '908e00000000', 'TRUNCATED', 'a MultiLineString of 9 lines with 35 bits left: one over the bounds rule (the first line would be a closed empty path), counted', { maxPositions: 64 }],
  ['geometry', 'ea000824000000', 'TRUNCATED', 'a MultiPolygon of 8 polygons with 31 bits left: one over the bounds rule (the first polygon would have a ring count of 1)'],
  ['geometry', 'ea000824000000', 'TRUNCATED', 'a MultiPolygon of 8 polygons with 31 bits left: one over the bounds rule (the first polygon would have a ring count of 1), counted', { maxPositions: 64 }],
  ['geometry', '408c00000000', 'TRUNCATED', 'a Polygon of 9 rings with 35 bits left: one over the bounds rule (the first ring would be closed and empty)'],
  ['geometry', '408c00000000', 'TRUNCATED', 'a Polygon of 9 rings with 35 bits left: one over the bounds rule (the first ring would be closed and empty), counted', { maxPositions: 64 }],
  ['geometry', 'e00081bdff', 'TRAILING_DATA', 'an empty Point with the short check, right over its bytes, and a 1 in the last bit of its padding: the padding is judged in a value with a check too'],
  ['geometry', 'e000a06f29', 'TRAILING_DATA', 'the same with the 1 in the first bit of the padding'],
  ['geometry', 'e001012cabb480', 'TRAILING_DATA', 'an empty Point with the full check, right over its bytes, and a 1 in its padding'],
  ['geometry', 'e8009195f0', 'TRAILING_DATA', 'an empty MultiLineString with the short check and a 1 in its one bit of padding'],
  ['geometry', 'e40089a9f8', 'TRUNCATED', 'a ring count of 1 as a count with no bit between it and the short check: bitsLeft is 0, not the 16 bits of the check (which would let the count pass and make this NON_CANONICAL)'],
  ['geometry', 'e4010938ac4855', 'TRUNCATED', 'the same before the full check: bitsLeft is 0, not 32'],
  ['geometry', 'ec00cff673', 'TRUNCATED', 'a collection of 1 member with 3 bits left before the short check, and a member of type 7: the count needs 4 bits and has 3, so it is TRUNCATED before the type is read'],
  ['geometry', 'e2008f5ee8', 'TRUNCATED', 'a LineString of 7 points with no bit left before the short check, at maxPositions 3: the bounds rule comes before the limit and does not count the check', { maxPositions: 3 }],
  ['geometry', 'e000dc53f2', 'TRUNCATED', 'a Point whose latitude starts in the last byte before the short check: reading on into the check is reading past the end'],
  ['geometry', 'e0015cc2a62280', 'TRUNCATED', 'the same before the full check, whose 32 bits could hold the rest of the Point'],
  ['geometry', 'e001409fbb2a3f', 'TRUNCATED', 'the same with another first byte of latitude'],
  ['geometry', 'e00600', 'TRUNCATED', 'hasZ and hasM in 3 bytes, at maxPositions 0: mPrecision runs off the end before the geometry is counted', { maxPositions: 0 }],
  ['geometry', 'e0060000', 'LIMIT_EXCEEDED', 'the same with its fields complete, at maxPositions 0: the geometry is counted before the first bit of the body', { maxPositions: 0 }],
  ['geometry', 'e0060000', 'NON_CANONICAL', 'the same without a limit: an empty Point with hasZ'],
  ['geometry', 'e0c0e03230414b274d40017b', 'TRAILING_DATA', 'a Point with the short check, right over its bytes, and a 1 in the first bit of its padding'],
  ['geometry', 'e0c0e03230414b274d01b26b', 'TRAILING_DATA', 'a Point with the short check, right over its bytes, and a 1 in the last bit of its padding'],
  ['geometry', 'e0c1603230414b274d40c1447845', 'TRAILING_DATA', 'a Point with the full check, right over its bytes, and a 1 in the first bit of its padding'],
  ['geometry', 'e0c1603230414b274d017254e6fa', 'TRAILING_DATA', 'a Point with the full check, right over its bytes, and a 1 in the last bit of its padding'],
  ['line', 'e2a089663be06b931040bc90', 'TRAILING_DATA', 'a line with the short check, right over its bytes, and a 1 in the first bit of its padding'],
  ['line', 'e2a089663be06b9310010f80', 'TRAILING_DATA', 'a line with the short check, right over its bytes, and a 1 in the last bit of its padding'],
  ['line', 'e2a109663be06b9310407caf982e', 'TRAILING_DATA', 'a line with the full check, right over its bytes, and a 1 in the first bit of its padding'],
  ['line', 'e2a109663be06b931001cfbf0691', 'TRAILING_DATA', 'a line with the full check, right over its bytes, and a 1 in the last bit of its padding'],
  ['geometry', 'e000804f94', 'LIMIT_EXCEEDED', 'an empty Point with the short check, at maxPositions 0: a value whose check holds still counts its geometry', { maxPositions: 0 }],
  ['geometry', 'e00100dec03783', 'LIMIT_EXCEEDED', 'an empty Point with the full check, at maxPositions 0: a value whose check holds still counts its geometry', { maxPositions: 0 }],
];
const BIN_AUDIT_VALID = [
  ['geometry', 'e000804f94', 'an empty Point with the short check, at maxPositions 1: the check counts nothing, the geometry 1', { maxPositions: 1 }],
  ['geometry', 'e00100dec03783', 'an empty Point with the full check, at maxPositions 1: the check counts nothing, the geometry 1', { maxPositions: 1 }],
];
// The same rules in strings, where a string can show them.
const TEXT_AUDIT_INVALID = [
  ['geometry', '6ACRq6', 'TRAILING_DATA', 'an empty MultiLineString with the short check, right over its characters, and a 1 in its one bit of padding'],
  ['geometry', '6AERwmZ7Lw', 'TRAILING_DATA', 'the same with the full check'],
  ['geometry', '5ACJUw', 'TRUNCATED', 'a ring count of 1 as a count with no bit between it and the short check: bitsLeft is 0, not the 12 bits of the check'],
  ['geometry', '5AEJOsNttg', 'TRUNCATED', 'the same before the full check'],
  ['geometry', '4gCPxQ', 'TRUNCATED', 'a LineString of 7 points with no bit left before the short check, at maxPositions 3: the bounds rule comes first and does not count the check', { maxPositions: 3 }],
  ['geometry', '4AF5DMl2Q', 'TRUNCATED', 'a Point with nothing of its position before the full check, whose 36 bits could hold it: reading on into the check is reading past the end'],
  ['geometry', '4AY', 'TRUNCATED', 'hasZ and hasM in 3 characters, at maxPositions 0: zPrecision runs off the end before the geometry is counted', { maxPositions: 0 }],
  ['geometry', '4AYAA', 'LIMIT_EXCEEDED', 'the same with its fields complete, at maxPositions 0', { maxPositions: 0 }],
];
for (const [kind, string, code, why, options] of TEXT_AUDIT_INVALID) addInvalid(string, why, code, options, kind);
for (const [kind, binary, code, why, options] of BIN_AUDIT_INVALID) addBinInvalid(unhex(binary), why, code, options, kind);
for (const [kind, binary, why, options] of BIN_AUDIT_VALID) addBinValid(unhex(binary), kind, why, options);

// maxLength counts the UTF-8 bytes of a string (SPEC.md section 14). The
// decoders counted UTF-16 units, code points or bytes, and only a string
// with a character outside ASCII could tell them apart: é is 1 unit, 1
// code point and 2 bytes, U+1F600 is 2 units, 1 code point and 4 bytes.
{
  const LX = 'LIMIT_EXCEEDED', BC = 'BAD_CHARACTER';
  for (const [s, what] of [['é', 'é, 2 bytes in UTF-8'], ['\u{1F600}', 'U+1F600, 4 bytes in UTF-8, 2 units in UTF-16'], [pt + 'é', `the Point ${pt} and é: ${pt.length + 2} bytes in UTF-8`]]) {
    const bytes = new TextEncoder().encode(s).length;
    addInvalid(s, `${what}, at maxLength ${bytes - 1}: maxLength counts UTF-8 bytes`, LX, { maxLength: bytes - 1 });
    addInvalid(s, `${what}, at maxLength ${bytes}: now the characters are judged`, BC, { maxLength: bytes });
  }
}

// canonical and canonicalValue at a target (SPEC.md section 16.5): what the
// canonical encoder writes for the geometry at the target's settings,
// whatever the value arrived with. These cases have `to`, the target, and
// canonicalTo and canonicalBinaryTo, the canonical string and value there.
{
  const targets = [
    [Ref.encodeValue({ type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6 }), 'geometry', { precision: 7, checksum: true }, 'a Point at precision 6, to precision 7 with the full check'],
    [Ref.encodeValue({ type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6, checksum: 'short' }), 'geometry', { precision: 5 }, 'a Point with the short check, to precision 5 without one: the check is the target\'s'],
    [Ref.encodeValue({ type: 'LineString', coordinates: [[1.5, 2.25, 100.5], [1.75, 2.5, 101], [2, 2, 99.25]] }, { precision: 5, zPrecision: 2, mode: 1 }), 'geometry', { precision: 6, zPrecision: 1, checksum: 'short' }, 'a LineString with Z in mode 1, to precision 6, Z at 1 and the short check'],
    [Ref.encodeValue({ type: 'LineString', coordinates: [[1.5, 2.25], [1.75, 2.5], [2, 2]] }, { precision: 5, checksum: true }), 'line', { precision: 5 }, 'a line with the full check, to its own precision without a check'],
    [Ref.encodeValue({ type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0]]] }, { precision: 9 }), 'geometry', { precision: 5, zPrecision: 3, mPrecision: 3 }, 'a wide Polygon at precision 9, to precision 5: zPrecision and mPrecision of a target without Z or M change nothing'],
  ];
  for (const [value, kind, to, why] of targets) addBinValid(value, kind, why, undefined, to);
  addBinValid(targets[1][0], 'geometry', 'the Point with the short check, to precision 7 with the full check, with a check required of the value', { checksum: true }, { precision: 7, checksum: true });
}

// ---------------------------------------------------------------- coverage that's checked

// Every value of each precision field, in a string that decodes and in an
// input the canonical encoder writes, and every option a caller can set.
for (const [file, cases, of] of [['decode.json', decodeCases, (c) => c], ['encode.json', encodeCases, (c) => c.options]]) {
  for (const field of ['precision', 'zPrecision', 'mPrecision']) {
    const have = new Set(cases.map((c) => of(c)[field]));
    for (let x = 0; x <= 15; x++) if (!have.has(x)) throw new Error(`${file} has no case with ${field} ${x}`);
  }
}
for (const [file, cases] of [['decode.json', decodeCases], ['invalid.json', invalidCases]]) {
  for (const option of ['checksum', 'maxLength', 'maxPositions']) if (!cases.some((c) => c.options && option in c.options)) throw new Error(`${file} has no case with the option ${option}`);
}
// The binary form: among the values of decode.json every padding from 0 to 7
// bits with each kind of check, and in binary-invalid.json every code a
// value can be refused with (BAD_CHARACTER is the one it can't) and every
// option.
for (const kind of [false, 'short', true]) for (let left = 0; left < 8; left++) if (!paddings.has(kind + ' ' + left)) throw new Error(`decode.json has no value with ${left} bits of padding and checksum ${kind}`);
for (const code of ['TRUNCATED', 'UNSUPPORTED_VERSION', 'BAD_HEADER', 'NON_CANONICAL', 'CHECKSUM', 'COUNT_TOO_LARGE', 'OUT_OF_RANGE', 'EMPTY_CLOSED_PATH', 'TOO_DEEP', 'TRAILING_DATA', 'WRONG_TYPE', 'LIMIT_EXCEEDED']) {
  if (!binaryInvalidCases.some((c) => c.code === code)) throw new Error(`binary-invalid.json has no case with the code ${code}`);
}
if (binaryInvalidCases.some((c) => c.code === 'BAD_CHARACTER')) throw new Error('a value was refused with BAD_CHARACTER');
for (const [file, cases] of [['binary-decode.json', binaryDecodeCases], ['binary-invalid.json', binaryInvalidCases]]) {
  for (const option of ['checksum', 'maxLength', 'maxPositions']) if (!cases.some((c) => c.options && option in c.options)) throw new Error(`${file} has no case with the option ${option}`);
}
console.log(`${skipped.size} inputs don't fit their precision and were skipped`);

// ---------------------------------------------------------------- write

// The four files a string has, without the fields of the binary form: what
// --text writes and checks.
const withoutBinary = (text) => text.replace(/,"(?:binary|canonicalBinary)":"[0-9a-f]*"/g, '');
const write = (name, head, cases) => {
  let text = JSON.stringify({ format: 1, generated: 'node vectors/generate.mjs, from src/js', ...head }).slice(0, -1) + ',"cases":[\n' + cases.map((c) => JSON.stringify(c)).join(',\n') + '\n]}\n';
  const file = new URL(name, import.meta.url);
  let old = '';
  try { old = readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); } catch {}
  if (textOnly) { text = withoutBinary(text); old = withoutBinary(old); }
  if (check) {
    if (old !== text) {
      console.error(`vectors/${name} is out of date; run node vectors/generate.mjs`);
      process.exitCode = 1;
    }
  } else writeFileSync(file, text);
  const counts = {};
  for (const c of cases) counts[c.code || c.kind] = (counts[c.code || c.kind] || 0) + 1;
  console.log(`${name}: ${cases.length} cases, ${(text.length / 1024).toFixed(0)} KB`, JSON.stringify(counts));
};
write('encode.json', { normative: true, what: 'input and options to the string the canonical encoder writes (favor: "size")' }, encodeCases);
write('encode-informative.json', { normative: false, what: 'input and options to the string the JavaScript default and favor: "speed" encoders write; any valid string that decodes to the same values conforms' }, informativeCases);
write('decode.json', { normative: true, what: 'string to the geometry or line a decoder must return, and to the canonical string for it' }, decodeCases);
write('invalid.json', { normative: true, what: 'string to the error code a decoder must refuse it with' }, invalidCases);
if (!textOnly) {
  write('binary-decode.json', { normative: true, what: 'binary value, in hexadecimal, to the geometry or line a decoder of values must return under the options given, with its string' }, binaryDecodeCases);
  write('binary-invalid.json', { normative: true, what: 'binary value, in hexadecimal, to the error code a decoder of values must refuse it with' }, binaryInvalidCases);
}
