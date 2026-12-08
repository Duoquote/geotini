// What one string for a whole document costs, by the size of the document:
// the numbers behind WHOLE_POSITIONS in src/data/types.ts and the table in
// DESIGN.md, "One string for the document". It runs the worker's own code
// in Node, on features of scripts/gen.mjs.
//
//   node scripts/whole.mjs            the table
//   node scripts/whole.mjs --quick    without the two biggest documents
//
// The 100 MB file's rows want memory: node --max-old-space-size=8000.

import { features } from './gen.mjs';
import { Builder, geometryAt } from '../src/data/model.ts';
import { DEFAULTS } from '../src/data/options.ts';
import { Sizer, writing } from '../src/data/text.ts';
import { plan } from '../src/data/whole.ts';

const codec = await import(new URL('../../src/js/src/geotini.js', import.meta.url).href);
const quick = process.argv.includes('--quick');
const UNLIMITED = { maxLength: Infinity, maxPositions: Infinity };

function model(kind, count) {
  const builder = new Builder();
  let n = 0;
  for (const f of features(kind, 1)) {
    if (n++ >= count) break;
    builder.add(f.geometry);
  }
  return builder.finish('collection');
}

/** The shortest of a few runs, in ms. */
function best(f, runs = 3) {
  let least = Infinity;
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    f();
    least = Math.min(least, performance.now() - t);
  }
  return least;
}

function row(kind, count, options, label) {
  const m = model(kind, count);
  const w = writing(codec, options, 'options');
  const p = plan(m);
  let geometry;
  // The three things the worker does in one go each: the features into
  // one geometry, the encoder, and the size of the string as a value.
  const collect = best(() => {
    const parts = [];
    for (let r = 0; r < m.count; r++) {
      const g = geometryAt(m, r);
      if (p.asIs) parts.push(g);
      else if (g.type.startsWith('Multi')) for (const part of g.coordinates) parts.push(part);
      else parts.push(g.coordinates);
    }
    geometry = p.asIs
      ? { type: 'GeometryCollection', geometries: parts }
      : { type: p.type, coordinates: parts };
  });
  let string = '';
  const encode = best(() => (string = codec.encode(geometry, w.encode)), m.count > 200_000 ? 1 : 3);
  const value = best(() => codec.toValue(string, UNLIMITED), m.count > 200_000 ? 1 : 3);
  // The features' own strings, for the lengths next to each other.
  const sizer = new Sizer(m, w, 'count');
  sizer.run(0, m.count);
  // Whether a decoder that is told nothing reads the string (SPEC.md section 14).
  let reads = 'yes';
  try {
    codec.decode(string);
  } catch (e) {
    reads = e.code ?? String(e);
  }
  const n = (v) => v.toLocaleString('en-US');
  const ms = (v) => (v < 10 ? v.toFixed(1) : String(Math.round(v)));
  console.log(
    `| ${label} | ${n(m.count)} | ${n(m.stats.positions)} | ${p.type} | ${n(string.length)} | ${n(sizer.sizes.chars)} | ${ms(collect)} | ${ms(encode)} | ${ms(value)} | ${reads} |`,
  );
}

console.log(
  '| Document | Features | Positions | One geometry | Characters as one string | Characters a string per feature | Collected, ms | Encoded, ms | As a value, ms | A decoder at its defaults reads it |',
);
console.log('|---|--:|--:|---|--:|--:|--:|--:|--:|---|');
const size = { ...DEFAULTS, encoder: 'size' };
for (const count of [1_000, 30_000, 300_000, 1_000_000]) {
  if (quick && count > 300_000) continue;
  row('points', count, DEFAULTS, 'points');
}
for (const count of [3_000, 10_000, 41_795, 74_000, 100_000, 414_500]) {
  if (quick && count > 100_000) continue;
  row('mixed', count, DEFAULTS, 'mixed');
  if (count >= 41_795) row('mixed', count, size, 'mixed, size encoder');
}
for (const kind of ['lines', 'polygons']) {
  for (const count of [3_000, 30_000, 100_000]) row(kind, count, DEFAULTS, kind);
}
