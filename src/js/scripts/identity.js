// Checks that geotini writes exactly the strings the research codec (Cairn)
// writes, and decodes every one of them to the same numbers. Geotini format
// version 1 is Cairn's format renamed, so this must hold for every input and
// every option. The published package doesn't depend on the research folder;
// only this script reads it.
//
//   node scripts/identity.js [path to polytini-research/encoding-cairn]
//
// The default path is the research checkout next to this repository. The
// research datasets load through its data/datasets.mjs, which also needs
// encoding-geo next to it. Prints the number of strings compared.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import * as G from '../src/geotini.js';
import * as GR from '../src/reference.js';
import { corpus, lines } from '../test/corpus.js';
import { diff } from '../test/lib.js';

const arg = (globalThis.Deno ? Deno.args : process.argv.slice(2))[0];
const dir = resolve(arg || fileURLToPath(new URL('../../../../polytini-research/encoding-cairn', import.meta.url)));
if (!existsSync(resolve(dir, 'src/cairn.js'))) {
  console.error(`No research codec at ${dir}. Pass the path to encoding-cairn.`);
  process.exit(2);
}
const load = (p) => import(pathToFileURL(resolve(dir, p)).href);
const C = await load('src/cairn.js');
const CR = await load('src/reference.js');

let strings = 0, refusals = 0;
const counts = {};
const fail = (what, detail) => {
  console.error(`MISMATCH ${what}\n  ${detail}`);
  process.exit(1);
};

// Encodes with both codecs, then decodes each string with both decoders.
// A refusal to encode must be the same kind of error on both sides.
function same(label, enc, encC, dec, decC, input, options) {
  let a, b, ea, eb;
  try { a = enc(input, options); } catch (e) { ea = e; }
  try { b = encC(input, options); } catch (e) { eb = e; }
  if (ea || eb) {
    if (!ea || !eb || ea.constructor.name !== eb.constructor.name) fail(label, `geotini ${ea ? ea : 'ok'} / Cairn ${eb ? eb : 'ok'}`);
    refusals++;
    return null;
  }
  if (a !== b) fail(label, `geotini ${a}\n  Cairn   ${b}\n  options ${JSON.stringify(options)}`);
  const d = diff(dec(a), decC(b));
  if (d) fail(label + ' decode', d);
  strings++;
  counts[label.split(' ')[0]] = (counts[label.split(' ')[0]] || 0) + 1;
  return a;
}
const geo = (label, g, o) => same(label, G.encode, C.encode, G.decode, C.decode, g, o);
const geoRef = (label, g, o) => same(label, GR.encode, CR.encode, GR.decode, CR.decode, g, o);
const line = (label, l, o) => same(label, G.encodeLine, C.encodeLine, G.decodeLine, C.decodeLine, l, o);
const lineRef = (label, l, o) => same(label, GR.encodeLine, CR.encodeLine, GR.decodeLine, CR.decodeLine, l, o);
// Cairn's encodeLine takes zPrecision and mPrecision from precision, a bug
// geotini fixed: its encodeLine writes what encode writes for the same
// LineString, so lines with Z or M are compared with Cairn's encode.
const asGeo = (pts) => ({ type: 'LineString', coordinates: pts.map(([a, b, ...r]) => [b, a, ...r]) });
const lineZM = (label, l, o) => same(label, G.encodeLine, (pts, opt) => C.encode(asGeo(pts), opt), G.decodeLine, C.decodeLine, l, o);
const FAVORS = [undefined, 'size', 'speed'];
const withOpts = (o, extra) => (typeof o === 'number' ? { precision: o, ...extra } : { ...o, ...extra });

// 1. Every geometry type and the empties, at every precision, every favor
//    setting, with and without the checksum, on both codecs.
const core = [
  { type: 'Point', coordinates: [] },
  { type: 'Point', coordinates: [0, 0] },
  { type: 'Point', coordinates: [-180, -90] },
  { type: 'Point', coordinates: [180, 90] },
  { type: 'Point', coordinates: [13.404954, 52.520008] },
  { type: 'Point', coordinates: [500, -1000] },
  { type: 'MultiPoint', coordinates: [] },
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
  { type: 'MultiPolygon', coordinates: [] },
  { type: 'MultiPolygon', coordinates: [[], [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 0.5]]]] },
  { type: 'GeometryCollection', geometries: [] },
  { type: 'GeometryCollection', geometries: [
    { type: 'Point', coordinates: [] },
    { type: 'Point', coordinates: [13.4, 52.5] },
    { type: 'LineString', coordinates: [[13.4, 52.5], [13.41, 52.51]] },
    { type: 'Polygon', coordinates: [[[13.4, 52.5], [13.401, 52.5], [13.401, 52.501], [13.4, 52.501], [13.4, 52.5]]] },
    { type: 'GeometryCollection', geometries: [{ type: 'MultiPoint', coordinates: [[13.4, 52.5], [13.41, 52.51]] }] },
  ] },
  { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 2] } },
];
for (const g of core) {
  for (let p = 0; p <= 15; p++) {
    for (const checksum of [false, true]) {
      for (const favor of FAVORS) geo(`core ${g.type} p${p}`, g, { precision: p, checksum, favor });
      geoRef(`core-ref ${g.type} p${p}`, g, { precision: p, checksum });
    }
  }
  geo(`core ${g.type} number`, g, 6);
  geo(`core ${g.type} none`, g);
}

// 2. Z and M: every extra precision, with and without the checksum.
const z3 = { type: 'Polygon', coordinates: [[[13.4, 52.5, 34.5], [13.401, 52.5, 34.5], [13.401, 52.501, 35.2], [13.4, 52.501, 35.2], [13.4, 52.5, 34.5]]] };
const m4 = { type: 'LineString', coordinates: Array.from({ length: 40 }, (_, i) => [13.4 + i * 0.0001, 52.5 + i * 0.00005, 100 + (i < 20 ? 0 : i * 0.5), 1700000000 + i * 5]) };
const zp = { type: 'Point', coordinates: [13.404954, 52.520008, 34.5] };
for (const [g, extra] of [[z3, {}], [zp, {}], [m4, { mPrecision: 0 }]]) {
  for (let x = 0; x <= 15; x++) {
    for (const checksum of [false, true]) {
      const o = { precision: 6, zPrecision: x, ...extra, checksum };
      for (const favor of FAVORS) geo(`zm ${g.type} z${x}`, g, { ...o, favor });
      geoRef(`zm-ref ${g.type} z${x}`, g, o);
    }
  }
}
for (let mode = 0; mode <= 5; mode++) geoRef(`zm-ref mode ${mode}`, z3, { precision: 6, zPrecision: 1, mode });

// 3. Every predictor mode at the block boundaries, open and closed, on the
//    reference encoder, which takes a forced mode.
for (const m of [1, 2, 3, 4, 5, 6, 15, 16, 17, 18, 19, 32, 33, 34, 35, 50]) {
  for (const closed of [false, true]) {
    if (closed && m < 2) continue;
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
    const g = { type: 'LineString', coordinates: pts };
    for (let mode = 0; mode <= 5; mode++) geoRef(`modes-ref m${m} mode ${mode}`, g, { precision: 6, mode });
    for (const favor of FAVORS) geo(`modes m${m}`, g, { precision: 6, favor });
  }
}

// 4. Lines at every precision, ties, poles and the antimeridian.
const edge = [[0, 0], [-0, -0], [0.000005, -0.000005], [0.000015, -0.000015], [0.000004999999999, -0.000004999999999], [90, 180], [-90, -180], [89.99999, -179.99999], [-89.99999, 179.99999], [0.5, -0.5], [1.5, -1.5], [2.5, -2.5], [12.345678901234, -98.765432109876], [51.500005, -0.100005], [-33.868825, 151.209295], [0, 180], [0, -180]];
for (let p = 0; p <= 15; p++) {
  for (const checksum of [false, true]) {
    for (const favor of FAVORS) line(`edge p${p}`, edge, { precision: p, checksum, favor });
    lineRef(`edge-ref p${p}`, edge, { precision: p, checksum });
  }
}
line('edge empty', [], 5);
lineZM('edge 3d', [[1, 2, 3], [4, 5, 6]], { precision: 5, zPrecision: 2 });

// 5. The synthetic corpus of the test suite.
for (const { name, options, geometry } of corpus()) {
  for (const checksum of [false, true]) for (const favor of FAVORS) geo(`corpus ${name}`, geometry, withOpts(options, { checksum, favor }));
  geoRef(`corpus-ref ${name}`, geometry, options);
}
for (const { name, precision, points } of lines()) for (const favor of FAVORS) line(`corpus-line ${name}`, points, { precision, favor });

// 6. The research datasets: every geometry and every line, tune and held-out.
let datasets, lineDatasets;
try {
  ({ datasets, lineDatasets } = await load('data/datasets.mjs'));
} catch (e) {
  console.error(`Couldn't load the research datasets (${e.message}); checked the built-in cases only.`);
}
if (datasets) {
  for (const d of datasets({ includeExtra: true, include3D: true })) {
    const opts = d.dims === 4 ? { precision: d.precision, zPrecision: 1, mPrecision: 0 } : d.dims === 3 ? { precision: d.precision, zPrecision: 1 } : { precision: d.precision };
    d.geometries.forEach((g, i) => {
      geo(`data ${d.name}`, g, opts);
      if (i % 3 === 0) geo(`data ${d.name}`, g, { ...opts, favor: 'speed' });
      if (i % 3 === 1) geo(`data ${d.name}`, g, { ...opts, favor: 'size' });
      if (i % 7 === 2) geo(`data ${d.name}`, g, { ...opts, checksum: true });
      if (i % 50 === 3) geoRef(`data-ref ${d.name}`, g, opts);
    });
  }
  for (const d of await lineDatasets({ judge: true })) {
    d.lines.forEach((l, i) => {
      line(`lines ${d.name}`, l, d.precision);
      if (i % 2 === 0) line(`lines ${d.name}`, l, { precision: d.precision, favor: 'speed' });
      if (i % 2 === 1) line(`lines ${d.name}`, l, { precision: d.precision, favor: 'size' });
      if (i % 40 === 5) lineRef(`lines-ref ${d.name}`, l, d.precision);
    });
  }
}

console.log(Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', '));
console.log(`PASS: ${strings} strings byte-identical to Cairn and decoded to the same numbers, ${refusals} inputs refused by both`);
