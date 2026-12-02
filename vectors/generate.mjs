// Writes the conformance vectors in this folder from the JavaScript
// implementation in src/js, or checks that the committed files match.
//
//   node vectors/generate.mjs           rewrite encode.json, decode.json, invalid.json
//   node vectors/generate.mjs --check   exit 1 if any file would change
//
// Encode strings come from the default codec (src/js/src/geotini.js), whose
// choices are normative (README.md here, SPEC.md section 16). Decoded values
// and error codes come from the reference codec (src/js/src/reference.js),
// and the default codec must agree with it on every case, or this fails.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../src/js/src/geotini.js';
import * as Ref from '../src/js/src/reference.js';
import { corpus, lines } from '../src/js/test/corpus.js';
import { rng, diff, bitsToB64 } from '../src/js/test/lib.js';

const check = process.argv.includes('--check');
const FAVORS = [undefined, 'size', 'speed'];
const POW = (p) => 10 ** p;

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
  { type: 'LineString', coordinates: [] },
  { type: 'LineString', coordinates: [[1, 2]] },
  { type: 'LineString', coordinates: [[1, 2], [1, 2]] },
  { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] },
  { type: 'MultiLineString', coordinates: [] },
  { type: 'MultiLineString', coordinates: [[], [[0, 0], [1, 1]], [[1, 1], [2, 2], [2, 3]], [[5, 5]]] },
  { type: 'Polygon', coordinates: [] },
  { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
  { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] },
  { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] },
  { type: 'Polygon', coordinates: [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]] },
  { type: 'MultiPolygon', coordinates: [] },
  { type: 'MultiPolygon', coordinates: [[], [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 0.5]]]] },
  { type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] },
  { type: 'GeometryCollection', geometries: [] },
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

const zm = [
  [{ type: 'Point', coordinates: [13.404954, 52.520008, 34.5] }, { zPrecision: 1 }],
  [{ type: 'Polygon', coordinates: [[[13.4, 52.5, 34.5], [13.401, 52.5, 34.5], [13.401, 52.501, 35.2], [13.4, 52.501, 35.2], [13.4, 52.5, 34.5]]] }, { zPrecision: 1 }],
  [{ type: 'LineString', coordinates: Array.from({ length: 40 }, (_, i) => [13.4 + i * 0.0001, 52.5 + i * 0.00005, 100 + (i < 20 ? 0 : i * 0.5), 1700000000 + i * 5]) }, { zPrecision: 1, mPrecision: 0 }],
  [{ type: 'MultiPoint', coordinates: [[1, 2, 3, 4], [5, 6, 7, 8], [1, 2, 3, 4]] }, { zPrecision: 2, mPrecision: 3 }],
];

const edge = [[0, 0], [0.000005, -0.000005], [0.000015, -0.000015], [0.000004999999999, -0.000004999999999], [90, 180], [-90, -180], [89.99999, -179.99999], [0.5, -0.5], [1.5, -1.5], [2.5, -2.5], [12.345678901234, -98.765432109876], [51.500005, -0.100005], [0, 180], [0, -180]];

// ---------------------------------------------------------------- helpers

const opts = (o) => {
  const out = {};
  for (const k of ['precision', 'zPrecision', 'mPrecision', 'checksum', 'favor']) if (o[k] !== undefined && o[k] !== false) out[k] = o[k];
  return out;
};
const tryEnc = (fn, x, o) => { try { return fn(x, o); } catch { return null; } };

// The integer behind each decoded double: decoding divides the integer by
// 10^p, and for |integer| <= 2^50 exactly one integer gives each double.
function integer(x, p) {
  const f = POW(p), q = Math.round(x * f);
  for (const c of [q, q - 1, q + 1]) if (c / f === x) return c + 0;
  throw new Error(`no integer for ${x} at ${p}`);
}

// The precisions a string carries in its header (SPEC.md section 3), read
// from the string itself and never from the options that wrote it: an
// encoder that ignored an option would otherwise get integers that don't
// match its string. zPrecision and mPrecision are null without Z or M.
function headerOf(str) {
  const bits = [...str].map((c) => Ref.ALPHABET.indexOf(c).toString(2).padStart(6, '0')).join('');
  const read = (at, n) => parseInt(bits.slice(at, at + n), 2);
  if (bits[0] === '0') return { precision: 5 + read(3, 1), zPrecision: null, mPrecision: null };
  if (bits[1] === '0') return { precision: read(2, 2) === 3 ? 7 : 5 + read(4, 1), zPrecision: null, mPrecision: null };
  if (bits[2] === '0') return { precision: 7, zPrecision: null, mPrecision: null };
  const options = read(11, 6), hasZ = options & 8, hasM = options & 4;
  return { precision: read(7, 4), zPrecision: hasZ ? read(17, 4) : null, mPrecision: hasM ? read(22, 4) : null };
}
const ints = (pos, o) => pos.map((v, i) => integer(v, i < 2 ? o.precision : i === 2 ? o.zPrecision : o.mPrecision));
function integersOf(g, o) {
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((x) => integersOf(x, o)) };
  const walk = (c) => (c.length && typeof c[0] === 'number' ? ints(c, o) : c.map(walk));
  return { type: g.type, coordinates: walk(g.coordinates) };
}

// Values per position: 2, or 3 and 4 with Z and M. 2 when there are none.
function dimsOf(g) {
  if (g.geometries) return Math.max(2, ...g.geometries.map(dimsOf));
  const walk = (c) => (c.length === 0 ? 2 : typeof c[0] === 'number' ? c.length : Math.max(...c.map(walk)));
  return walk(g.coordinates);
}

// ---------------------------------------------------------------- cases

const encodeCases = [], decodeCases = [], invalidCases = [];
const seen = new Set();

function addDecode(str, kind) {
  const key = kind + ' ' + str;
  if (seen.has(key)) return;
  seen.add(key);
  const p = headerOf(str);
  const g = kind === 'line' ? Ref.decodeLine(str) : Ref.decode(str);
  const d = diff(kind === 'line' ? Fast.decodeLine(str) : Fast.decode(str), g);
  if (d) throw new Error(`the codecs disagree on ${str}: ${d}`);
  const dims = dimsOf(kind === 'line' ? { coordinates: g } : g);
  const header = 2 + (p.zPrecision !== null) + (p.mPrecision !== null);
  if (dims !== header && !(dims === 2 && header > 2)) throw new Error(`${str}: ${dims} values per position, the header says ${header}`);
  const c = { kind, string: str, precision: p.precision };
  if (header > 2) c.zPrecision = p.zPrecision;
  if (header > 3) c.mPrecision = p.mPrecision;
  if (kind === 'line') Object.assign(c, { line: g, integers: g.map((pt) => ints(pt, p)) });
  else Object.assign(c, { geometry: g, integers: integersOf(g, p) });
  decodeCases.push(c);
}

function addEncode(kind, input, o, alsoLine = false) {
  const string = tryEnc(kind === 'line' ? Fast.encodeLine : Fast.encode, input, o);
  if (string === null) return null;
  encodeCases.push({ kind, input, options: opts(o), string });
  addDecode(string, kind);
  if (alsoLine) addDecode(string, 'line');
  return string;
}

// Every type and empty at every precision; every favor setting with and
// without the checksum at the precisions where the header or anchor changes.
const EDGES = [0, 5, 6, 7, 8, 15];
for (const g of core) {
  for (let p = 0; p <= 15; p++) {
    for (const checksum of EDGES.includes(p) ? [false, true] : [false]) {
      for (const favor of EDGES.includes(p) ? FAVORS : [undefined]) addEncode('geometry', g, { precision: p, checksum, favor }, g.type === 'LineString' && !favor);
    }
  }
}
addEncode('geometry', deep, { precision: 5 });
// Z and M at every extra precision.
for (const [g, extra] of zm) {
  for (let x = 0; x <= 15; x++) {
    for (const favor of [0, 1, 7, 15].includes(x) ? FAVORS : [undefined]) addEncode('geometry', g, { precision: 6, ...extra, zPrecision: x, favor, checksum: x % 4 === 3 });
  }
}
// Lines, in [lat, lng] order, at every precision.
for (let p = 0; p <= 15; p++) for (const favor of FAVORS) addEncode('line', edge, { precision: p, favor, checksum: p % 5 === 0 });
addEncode('line', [], { precision: 5 });
addEncode('line', [[1, 2]], { precision: 6 });
addEncode('line', [[1, 2, 3], [4, 5, 6], [1, 2, 3]], { precision: 5, zPrecision: 2 });
// Half the synthetic corpus, each with one favor setting in turn, and some
// of its lines through encodeLine.
corpus().forEach(({ geometry, options }, i) => {
  if (i % 2) return;
  const o = typeof options === 'number' ? { precision: options } : options;
  addEncode('geometry', geometry, { ...o, favor: FAVORS[(i >> 1) % 3], checksum: i % 22 === 0 });
});
lines().forEach(({ precision, points }, i) => {
  if (i % 3 === 0) addEncode('line', points, { precision, favor: FAVORS[(i / 3) % 3] });
});

// Decode-only: the reference encoder's own choices, and every mode forced,
// so all six predictors and all block escapes are covered.
for (const m of [2, 3, 4, 5, 6, 16, 17, 18, 19, 33, 34, 35]) {
  for (const closed of [false, true]) {
    const pts = [];
    let lat = 51.5, lng = -0.1;
    for (let i = 0; i < m; i++) {
      pts.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
      if (i % 5 === 0) lng += 0.0004;
      else if (i % 5 === 1) lat += 0.0003;
      else if (i % 5 === 3) lng -= 0.0002;
      else if (i % 5 === 4) lat -= 0.0001;
    }
    if (closed) pts.push(pts[0].slice());
    for (let mode = 0; mode <= 5; mode++) {
      const s = Ref.encode({ type: 'LineString', coordinates: pts }, { precision: 6, mode });
      addDecode(s, 'geometry');
      addDecode(s, 'line');
    }
  }
}
const flat = { type: 'LineString', coordinates: Array.from({ length: 64 }, (_, i) => [10 + (i === 20 || i === 45 ? 0.00001 : 0), 50]) };
for (const mode of [0, 1, 4]) addDecode(Ref.encode(flat, { precision: 5, mode }), 'geometry');
for (let mode = 0; mode <= 5; mode++) addDecode(Ref.encode(zm[1][0], { precision: 6, zPrecision: 1, mode }), 'geometry');
corpus().forEach(({ geometry, options }, i) => {
  if (i % 7) return;
  const o = typeof options === 'number' ? { precision: options } : options;
  const s = tryEnc(Ref.encode, geometry, o);
  if (s) addDecode(s, 'geometry');
});

// Regression cases, added after the sets above so that the invalid
// strings below, cut and mutated from the cases before this point, stay
// the same.
const sampled = encodeCases.length;

// encodeLine with Z and M at their own precisions, which it must honour
// exactly like encode. It used to take both from precision.
const lineZ = [[50, 14, 300], [50.001, 14.001, 301], [50.002, 14.0015, 299.75]];
const lineZM = Array.from({ length: 70 }, (_, i) => [52.5 + i * 0.00005, 13.4 + i * 0.0001, 34.5 + (i % 9) * 0.25, 1700000000 + i * 5]);
for (const [x, favor] of [[0, undefined], [2, undefined], [2, 'size'], [3, 'speed'], [9, undefined], [15, undefined]]) {
  addEncode('line', lineZ, { precision: 5, zPrecision: x, favor, checksum: x === 3 });
}
for (const [z, m] of [[1, 0], [2, 3], [0, 0], [6, 1]]) addEncode('line', lineZM, { precision: 6, zPrecision: z, mPrecision: m });
addEncode('line', lineZM.slice(0, 5), { precision: 7, zPrecision: 2, mPrecision: 0, favor: 'size' });
addEncode('line', lineZM.slice(0, 3).map((p) => p.slice(0, 3)), { precision: 12, zPrecision: 3 });

// Ortho at precision 0 with a ring's first latitude from 754,974,720 up,
// where |lat0| * 256 / 90 passes 2^31 (SPEC.md section 9.4). An encoder or
// decoder that truncates it to 32 bits gets a cos² scale of 0 instead of 16.
for (const [L, sign] of [[754974719, 1], [754974720, 1], [754974721, -1], [1e9, 1], [1509949440, -1], [1.5e9, 1], [2147470000, -1]]) {
  const y = sign * L, d = sign * 7000;
  const g = { type: 'MultiPolygon', coordinates: [
    [[[10, 10], [13, 10], [13, 13], [10, 13], [10, 10]]],
    [[[0, y], [7000, y], [7000, y + d], [0, y + d], [0, y]]],
    [[[0, y], [3000, y], [3000, y + d / 7], [1000, y + d / 7], [1000, y + (3 * d) / 7], [0, y + (3 * d) / 7], [0, y]]],
  ] };
  for (const favor of FAVORS) addEncode('geometry', g, { precision: 0, favor });
  addDecode(Ref.encode(g, { precision: 0, mode: 3 }), 'geometry');
}
addDecode('6gBr5X1UsQXP7LQXeYAAAATAGtAAWsG1h63avAABZAB3D9B8--g', 'geometry');

// Products that land within an ulp of .5. The product x * 10^p must be
// rounded to a double before 0.49999999999999994 is added (SPEC.md section
// 17). A fused multiply-add skips that rounding: Go on arm64 encoded 48.05
// at precision 1 as 480 instead of 481.
const halves = [[48.05, 1], [-48.05, 1], [0.15, 1], [1.005, 2], [-2.675, 2], [8.345, 2], [1.0000005, 6], [-50.000005, 6], [14.000005, 5], [0.0000125, 6], [123.4567895, 6], [-0.5, 0], [2.5, 0]];
for (const [x, p] of halves) {
  addEncode('line', [[x, x / 2], [x / 3, x], [x, x / 2]], { precision: p });
  addEncode('geometry', { type: 'Point', coordinates: [x, x / 2] }, { precision: p });
}
addEncode('line', [[0, 48.05], ...Array.from({ length: 351 }, () => [0, 0]), [0, 48.05]], { precision: 1, checksum: true });

// ---------------------------------------------------------------- invalid

const codeOf = (fn, s) => { try { fn(s); return null; } catch (e) { return e.code; } };
// The default codec keeps decoder state in module variables. A code must not
// depend on what the previous call read, so each one is taken three times:
// as it comes, after a long valid string and after a one-character one.
const longValid = Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) });
const stateless = (fn, s) => {
  const a = codeOf(fn, s);
  Fast.decode(longValid);
  const b = codeOf(fn, s);
  Fast.decode('A');
  if (codeOf(fn, s) !== a || b !== a) throw new Error(`the default codec's code for ${JSON.stringify(s)} depends on the previous call`);
  return a;
};
let wrongType = 0;
function addInvalid(str, why) {
  for (const [kind, f, r] of [['geometry', Fast.decode, Ref.decode], ['line', Fast.decodeLine, Ref.decodeLine]]) {
    const key = 'x' + kind + ' ' + str;
    if (seen.has(key)) continue;
    const a = stateless(f, str), b = codeOf(r, str);
    if (a !== b) throw new Error(`the codecs refuse ${JSON.stringify(str)} differently: ${a} / ${b}`);
    if (b === null) continue; // valid after all, as a geometry or a line
    // Every string that isn't a LineString is WRONG_TYPE for decodeLine; keep a sample.
    if (b === 'WRONG_TYPE' && !why && wrongType++ % 20) continue;
    seen.add(key);
    invalidCases.push({ kind, string: str, code: b, ...(why ? { why } : {}) });
  }
}
const most = '0'.repeat(23) + '1' + '1'.repeat(26);
const built = [
  ['', 'empty string'], ['DZqSC6hP.', 'character outside the alphabet'], ['DZqSC6hP+', 'base64 +'], ['DZqSC6hP/', 'base64 /'],
  ['DZqSC6hP=', 'padding ='], ['DZqSC6hPP ', 'space'], ['DZqSC6hPő', 'non-ASCII'], ['DZqSC6hP', 'cut Point'],
  ['DZqSC6hPPA', 'a character too many'], ['B', 'a 1 in the padding'], ['AA', 'empty Point and a character too many'],
  ['8A', 'reserved 1111 header'], ['9A', 'reserved 1111 header'], ['-A', 'reserved 1111 header'], ['_A', 'reserved 1111 header'],
  ['1A', 'reserved 110101 header'], ['2A', 'reserved 110110 header'], ['3A', 'reserved 110111 header'],
  [bitsToB64('1110 111 0101 000000 0'), 'extended type 7'], [bitsToB64('1110 000 0101 000001 0'), 'option bit 6'],
  [bitsToB64('1110 000 0101 000000 0'), 'extended header for p5 without options'], [bitsToB64('1110 000 0110 000000 0'), 'extended header for p6 without options'],
  [bitsToB64('1110 000 0111 000000 0'), 'extended header for p7 without options'], [bitsToB64('1110 000 0101 000100 0'), 'M without Z'],
  [bitsToB64('1110 000 1000 000000 0'), 'precision 8 without wide'], ['4MFgMjBBSydNAh6svhh', 'checksum mismatch'],
  ['4MFgMjBBSydNAh6svhw', 'checksum padding bit set'], ['4MFgMjBB', 'checksum string under 9 characters'],
  [bitsToB64('0010 00 1 1000'), 'closed LineString with no points'], [bitsToB64('0100 00 0 1001 1000'), 'ring count 1 as a count'],
  [bitsToB64('1110 001 0101 100000 10 0 1000'), 'mode 2 in a wide string'], [bitsToB64('1110 001 0101 100000 110 0 1000'), 'mode 3 in a wide string'],
  [bitsToB64('1110 001 0101 100000 1111 0 1000'), 'mode 5 in a wide string'],
  [bitsToB64('10010 00 1010 0 1001 ' + '0'.repeat(49) + ' 0 1001 1 00011 0001 0010'), 'jump with neither top bit set'],
  [bitsToB64('0010 00 0 1010 ' + '0'.repeat(49) + ' 00000000 00011 1 1 000 000'), 'Rice parameter in the long form'],
  [bitsToB64('1110 001 0000 000000 00 0 1011 ' + '0'.repeat(15) + ' 01 00'), 'empty sparse mask'],
  [bitsToB64('10100 ' + '1001 110 '.repeat(32) + '1000'), '33 nested collections'], [bitsToB64('10100 1001 111 0'), 'member type 7'],
  [bitsToB64('1110 001 1000 100000 00 0 1010 000000 000000 00000000 110100 001 1 ' + '0'.repeat(104)), 'wide value 2^53'],
  [bitsToB64('1110 001 0000 000000 00 0 1010 ' + '0'.repeat(15) + ' 1 ' + '0'.repeat(35) + '1 1 ' + '1'.repeat(30) + '0'), 'ordinary value 2^32'],
  [bitsToB64('1110 000 0101 100000 0 000001 1 111111'), 'wide Point, sized number not in its shortest form'],
  [bitsToB64('1110 000 0101 100000 1 111111'), 'wide Point, sized number longer than 53 bits'],
  [bitsToB64('0010 00 0 ' + '0'.repeat(24) + '1'), 'count with 24 leading zeros'],
  [bitsToB64('0010 00 0 ' + most), 'bomb: LineString, 134,217,719 points'], [bitsToB64('0010 10 0 ' + most), 'bomb: slope-fold LineString'],
  [bitsToB64('0010 110 1 ' + most), 'bomb: ortho LineString'], [bitsToB64('0100 00 0 ' + most), 'bomb: Polygon rings'],
  [bitsToB64('10010 00 ' + most), 'bomb: MultiLineString lines'], [bitsToB64('0110 00 ' + most), 'bomb: MultiPolygon polygons'],
  [bitsToB64('10100 ' + most), 'bomb: GeometryCollection members'], [bitsToB64('1110 001 0101 100000 00 0 ' + most), 'bomb: wide LineString'],
];
for (const [s, why] of built) addInvalid(s, why);
// Every cut of some valid strings, and random, mutated and extended ones.
const r = rng(0x6e07);
const A = Ref.ALPHABET;
const valid = encodeCases.slice(0, sampled).map((c) => c.string).filter((s) => s.length < 300);
for (let i = 0; i < valid.length; i += 40) for (let cut = 0; cut < valid[i].length; cut += Math.max(1, Math.floor(valid[i].length / 12))) addInvalid(valid[i].slice(0, cut));
for (let i = 0; i < 600; i++) {
  const s = valid[Math.floor(r() * valid.length)], pos = Math.floor(r() * s.length), op = i % 4;
  addInvalid(op === 0 ? s.slice(0, pos) + A[Math.floor(r() * 64)] + s.slice(pos + 1)
    : op === 1 ? s.slice(0, pos) + s.slice(pos + 1)
    : op === 2 ? s + A[1 + Math.floor(r() * 63)]
    : s.slice(0, pos) + A[A.indexOf(s[pos]) ^ (1 << Math.floor(r() * 6))] + s.slice(pos + 1));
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
  const big = '110100 1' + '0'.repeat(49) + '10'; // a sized number: zig(2^50 + 1), 52 bits
  const zero = '000000', one = '000001 1'; // sized numbers 0 and -1; | marks where the extra coordinates start
  const wide = [
    ['wide Point with Z', '1110 000 0101 101000 0001 0 1 ' + big + zero + '|' + one],
    ['wide Point with Z and M', '1110 000 0101 101100 0001 0 0010 0 1 ' + zero + big + '|' + one + one],
    ['wide LineString with Z', '1110 001 0101 101000 0000 0 00 0 1001 ' + big + zero + '|' + one],
    ['wide MultiLineString with Z, second line jumping out', '1110 100 0101 101000 0000 0 00 1010 0 1001 ' + zero + zero + one + ' 0 1001 1 110011 1' + '0'.repeat(49) + '10 ' + '0'.repeat(52) + '|' + one],
  ];
  addInvalid('4BQDpAAAAAAAAQGo', 'wide Point outside 2^50, cut inside its Z');
  for (const [why, bits] of wide) {
    const full = bitsToB64(bits), from = Math.ceil(bits.split('|')[0].replace(/ /g, '').length / 6);
    for (let cut = from; cut <= full.length; cut++) addInvalid(full.slice(0, cut), cut === full.length ? why + ', outside 2^50' : why + ', outside 2^50 and cut');
  }
}
// A Rice-T6 class is too large at its (maxBits + 4 - k)th zero (SPEC.md
// section 8.4). In each of these that zero is inside the string and the
// string ends soon after, so the code is OUT_OF_RANGE; the default codec
// found the refusal past the end and said TRUNCATED. The first was found
// by a Java port, IX2q8J... by hand, the others by a differential fuzz of
// the two codecs.
for (const [why, list] of [
  ['the run of zeros was read 24 bits at a time, checking for the end of the string first (wide strings, Z and M)', [
    '45APvluqyCgfhZIwnOU__qgB0AAAAEAAGLKnYeLqHQAAAAAA', '4rAcAAAJwAAA', '6ZAUu743epAAAAEAAAAA', '5CQo-9AAAAAQAAAAA', '7EYyFNIO_kAAAAABAAAAAA',
  ]],
  ["x's class too large, then a run of 36 zeros for y's class that reaches the end", [
    'I5ihcAAAAAgAAAAB', '4mAG7ZTwAAACAAAB', 'KU9oMS0uRMAIAAAC', 'LKLRfCF_y7wAAAAB', 'Q6aqFZ7zHAhAAAAAB', 'gIznKje1ZIIAwAAAC', 'OUPKfSGkp3wgAAAAI',
  ]],
  ["y's class too large, then x's quotient too large once the bit after the end is read", [
    'IX2q8JAAAAAGGAAAAAAAAACABAAAAAAAA_', 'IdDPdLieA2gAAAAEAAAAANH____', 'Q634QOKQHZgAAAAEAAAAAK_____', 'j9JNwJC6YvSABEAACAAAjl6y5X__', 'sdyhzB5jaT3RAIAAAIAAABnrLW___',
  ]],
  ["y's class too large after x's quotient of 2^31 or more, with k1 = 0", [
    'LMOvttYGgzggCgAGlMvAAAAAAQAAAAAX', 'Lw6iZD5iZY2AQBAAAAgACWe3UAAAAAAIAAAAEpK',
  ]],
]) for (const s of list) addInvalid(s, 'class too large inside the string, not TRUNCATED: ' + why);
// The same kind of string from two audits of the spec, with the default
// codec and reimpl/decode.py. reimpl capped the class limit at 5 zeros, so
// with maxBits 53 and k 52 it read one zero too many (4xAKDgUAaA), and it
// checked a wide block point's range after the whole block, not right after
// its pair (5jA6VP-kAAAAAAAAMgEAMkAAAA): both were TRUNCATED there.
for (const s of ['4rAKAABAAAAAAAAAA', 'IUAAAAAAAAgAAAAC', 'XWzg-YwAAAAKEAAAABA', '4rAKAAANCA', '4xAKDgUAaA', 'IUAAAAAAAAAMAAQ', 'KWAAAAAAAABAMYAAAAAIAE']) {
  addInvalid(s, 'class too large inside the string, not TRUNCATED: from a spec audit');
}
addInvalid('5jA6VP-kAAAAAAAAMgEAMkAAAA', 'wide block point outside 2^50, refused right after its pair, before the rest of the block is read');

// ---------------------------------------------------------------- write

const header = (what) => ({ format: 1, generated: 'node vectors/generate.mjs, from src/js', what });
const write = (name, what, cases) => {
  const text = JSON.stringify(header(what)).slice(0, -1) + ',"cases":[\n' + cases.map((c) => JSON.stringify(c)).join(',\n') + '\n]}\n';
  const file = new URL(name, import.meta.url);
  let old = '';
  try { old = readFileSync(file, 'utf8').replace(/\r\n/g, '\n'); } catch {}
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
write('encode.json', 'input and options to the exact string the encoder must write', encodeCases);
write('decode.json', 'string to the geometry or line a decoder must return', decodeCases);
write('invalid.json', 'string to the error code a decoder must refuse it with', invalidCases);
