// Times the JavaScript package on the data examples/speed.rs writes, the
// same way: nanoseconds per point, median of 21 rounds of about 20 ms.
//
//   cargo run --release --example speed -- --js-data target/speed-data.json
//   node benches/js_speed.mjs target/speed-data.json
import { readFileSync } from 'node:fs';
import { encode, decode, encodeLine, decodeLine } from '../../js/src/geotini.js';

const data = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const ROUNDS = 21;
let sink = 0;

function time(points, f) {
  let t = process.hrtime.bigint();
  f();
  const once = Math.max(Number(process.hrtime.bigint() - t) / 1e9, 1e-7);
  const reps = Math.min(1e6, Math.max(1, Math.ceil(0.02 / once)));
  for (let i = 0; i < Math.min(reps, 50); i++) f();
  const v = [];
  for (let r = 0; r < ROUNDS; r++) {
    t = process.hrtime.bigint();
    for (let i = 0; i < reps; i++) f();
    v.push(Number(process.hrtime.bigint() - t) / (reps * points));
  }
  v.sort((a, b) => a - b);
  return [v[ROUNDS >> 1], v[Math.floor(ROUNDS / 10)], v[Math.floor((ROUNDS * 9) / 10)]];
}
const cell = ([m, lo, hi]) => `${m.toFixed(1)} (${lo.toFixed(1)}-${hi.toFixed(1)})`;

console.log(`Node ${process.version}. Nanoseconds per point, median of ${ROUNDS} rounds (10th to 90th percentile).\n`);
console.log('| Geometries | encode | encode speed | encode size | decode |');
console.log('|---|--:|--:|--:|--:|');
for (const s of data.sets) {
  for (let i = 0; i < s.geometries.length; i++) {
    if (encode(s.geometries[i]) !== s.strings[i]) throw new Error(`${s.name}: geometry ${i} encodes differently`);
  }
  const e = (favor) => time(s.points, () => { for (const g of s.geometries) sink += encode(g, { favor }).length; });
  const d = time(s.points, () => { for (const st of s.strings) sink += decode(st).type.length; });
  console.log(`| ${s.name} | ${cell(e(undefined))} | ${cell(e('speed'))} | ${cell(e('size'))} | ${cell(d)} |`);
}
console.log('\n| Lines | encodeLine | decodeLine |');
console.log('|---|--:|--:|');
for (const l of data.lines) {
  for (let i = 0; i < l.lines.length; i++) {
    if (encodeLine(l.lines[i]) !== l.strings[i]) throw new Error(`${l.name}: line ${i} encodes differently`);
  }
  const e = time(l.points, () => { for (const p of l.lines) sink += encodeLine(p).length; });
  const d = time(l.points, () => { for (const st of l.strings) sink += decodeLine(st).length; });
  console.log(`| ${l.name} | ${cell(e)} | ${cell(d)} |`);
}
if (sink === 0.5) console.log(sink);
