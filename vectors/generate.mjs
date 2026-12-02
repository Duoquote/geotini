// Writes the conformance vectors in this folder from the JavaScript
// implementation in src/js, or checks that the committed files match.
//
//   node vectors/generate.mjs           rewrite the four files
//   node vectors/generate.mjs --check   exit 1 if any file would change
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
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../src/js/src/geotini.js';
import * as Ref from '../src/js/src/reference.js';
import { corpus, lines } from '../src/js/test/corpus.js';
import { rng, diff, bitsToB64 } from '../src/js/test/lib.js';

const check = process.argv.includes('--check');
const POW = (p) => 10 ** p;
const A = Ref.ALPHABET;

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
const tryEnc = (fn, x, o) => { try { return fn(x, o); } catch (e) { if (e instanceof TypeError || e instanceof RangeError) return null; throw e; } };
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

function addDecode(str, kind, why) {
  const key = kind + ' ' + str;
  if (seen.has(key)) return;
  seen.add(key);
  const h = Ref.inspect(str);
  const g = kind === 'line' ? Ref.decodeLine(str) : h.geometry;
  const d = diff(kind === 'line' ? Fast.decodeLine(str) : Fast.decode(str), g);
  if (d) throw new Error(`the codecs disagree on ${str}: ${d}`);
  // A valid string is its geometry, its header options and its coding
  // choices, and nothing else: written again from those, it's the same
  // string (SPEC.md section 16.3).
  const same = { precision: h.precision, zPrecision: h.zPrecision, mPrecision: h.mPrecision, checksum: h.checksum };
  if (Ref.encode(h.geometry, { ...same, choices: h.choices }) !== str) throw new Error(`${str} isn't what its geometry and coding choices give`);
  const canonical = Ref.canonical(str);
  if (Fast.canonical(str) !== canonical) throw new Error(`the codecs disagree on the canonical form of ${str}`);
  const p = { precision: h.precision, zPrecision: h.zPrecision ?? null, mPrecision: h.mPrecision ?? null };
  const c = { kind, string: str, precision: h.precision };
  if (p.zPrecision !== null) c.zPrecision = p.zPrecision;
  if (p.mPrecision !== null) c.mPrecision = p.mPrecision;
  if (kind === 'line') Object.assign(c, { line: g, integers: g.map((pt) => ints(pt, p)) });
  else Object.assign(c, { geometry: g, integers: integersOf(g, p) });
  c.canonical = canonical === str ? true : canonical;
  if (why) c.why = why;
  decodeCases.push(c);
}

// A normative case: the canonical string for an input. A LineString also
// goes through encodeLine, which must write the same string.
function addEncode(kind, input, o, why) {
  const base = { ...o };
  delete base.favor;
  const string = tryEnc(kind === 'line' ? Ref.encodeLine : Ref.encode, input, base);
  if (string === null) return null;
  const fast = (kind === 'line' ? Fast.encodeLine : Fast.encode)(input, { ...base, favor: 'size' });
  if (fast !== string) throw new Error(`the codecs write different canonical strings: ${fast} / ${string}`);
  if (kind === 'geometry' && input.type === 'LineString') {
    const pts = swapped(input.coordinates);
    if (Ref.encodeLine(pts, base) !== string || Fast.encodeLine(pts, { ...base, favor: 'size' }) !== string) throw new Error(`encodeLine and encode differ for ${string}`);
  }
  const c = { kind, input, options: { ...opts(base), favor: 'size' }, string };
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
  const canonical = tryEnc(kind === 'line' ? Ref.encodeLine : Ref.encode, input, base);
  if (canonical === null) return;
  for (const favor of favors) {
    const string = (kind === 'line' ? Fast.encodeLine : Fast.encode)(input, { ...base, favor });
    if (Ref.canonical(string) !== canonical) throw new Error(`favor ${favor} wrote ${string}, which isn't the same geometry as ${canonical}`);
    if (kind === 'geometry' && input.type === 'LineString' && Fast.encodeLine(swapped(input.coordinates), { ...base, favor }) !== string) throw new Error(`encodeLine and encode differ at favor ${favor} for ${string}`);
    informativeCases.push({ kind, input, options: opts({ ...base, favor }), string });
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

const codeOf = (fn, s) => { try { fn(s); return null; } catch (e) { return e.code; } };
// The fast codec keeps decoder state in module variables. A code must not
// depend on what the previous call read, so each one is taken three times:
// as it comes, after a long valid string and after a one-character one.
const longValid = Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) });
const stateless = (fn, s) => {
  const a = codeOf(fn, s);
  Fast.decode(longValid);
  const b = codeOf(fn, s);
  Fast.decode('A');
  if (codeOf(fn, s) !== a || b !== a) throw new Error(`the fast codec's code for ${JSON.stringify(s)} depends on the previous call`);
  return a;
};
let wrongType = 0;
// expect, when given, is the code the case is there to show for decode().
function addInvalid(str, why, expect) {
  for (const [kind, f, r] of [['geometry', Fast.decode, Ref.decode], ['line', Fast.decodeLine, Ref.decodeLine]]) {
    const key = 'x' + kind + ' ' + str;
    if (seen.has(key)) continue;
    const a = stateless(f, str), b = codeOf(r, str);
    if (a !== b) throw new Error(`the codecs refuse ${JSON.stringify(str)} differently: ${a} / ${b}`);
    if (expect !== undefined && kind === 'geometry' && b !== expect) throw new Error(`${JSON.stringify(str)} (${why}) is ${b}, not ${expect}`);
    if (b === null) continue; // valid after all, as a geometry or a line
    // Every string that isn't a LineString is WRONG_TYPE for decodeLine; keep a sample.
    if (b === 'WRONG_TYPE' && !why && wrongType++ % 20) continue;
    seen.add(key);
    invalidCases.push({ kind, string: str, code: b, ...(why ? { why } : {}) });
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

// ---------------------------------------------------------------- write

const write = (name, head, cases) => {
  const text = JSON.stringify({ format: 1, generated: 'node vectors/generate.mjs, from src/js', ...head }).slice(0, -1) + ',"cases":[\n' + cases.map((c) => JSON.stringify(c)).join(',\n') + '\n]}\n';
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
write('encode.json', { normative: true, what: 'input and options to the string the canonical encoder writes (favor: "size")' }, encodeCases);
write('encode-informative.json', { normative: false, what: 'input and options to the string the JavaScript default and favor: "speed" encoders write; any valid string that decodes to the same values conforms' }, informativeCases);
write('decode.json', { normative: true, what: 'string to the geometry or line a decoder must return, and to the canonical string for it' }, decodeCases);
write('invalid.json', { normative: true, what: 'string to the error code a decoder must refuse it with' }, invalidCases);
