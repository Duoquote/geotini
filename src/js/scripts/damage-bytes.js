// How often a damaged binary value still decodes, by kind of damage and by
// kind of check: the table in SPEC.md section 23.2. scripts/damage.js is the
// same for strings.
//   node scripts/damage-bytes.js           the table, as Markdown
//   node scripts/damage-bytes.js --json    the counts
// The values are those of the geometries scripts/damage.js takes: the test
// corpus (test/corpus.js), where the canonical string has fewer than 400
// characters. Each is written three times by the canonical encoder: without
// a check, with the short one and with the full one. Each is damaged in
// every way there is of six kinds:
//   replaced  every byte by each of the 255 others
//   flipped   every bit
//   dropped   every byte
//   added     each of the 256 bytes, at every place, the end included
//   swapped   every two neighbours that differ
//   cut       at every length from 1 up
// A damaged value passes when decodeBytes returns a geometry, and passes with
// the check required when decodeBytes(value, { checksum: true }) does.
// Nothing is random, so every run prints the same numbers. It takes a few
// minutes.
//
// The last part needs no values. One replaced byte changes a CRC by an
// amount that depends only on the two bytes and on how many bytes follow
// before the check, so where the short check can miss one is computed for
// every value at once.
import { decodeBytes, encode, encodeBytes } from '../src/geotini.js';
import { corpus } from '../test/corpus.js';

Error.stackTraceLimit = 0; // nearly every call throws, and a stack trace is most of what a throw costs
const REQUIRED = { checksum: true };
const passes = (v, options) => { try { decodeBytes(v, options); return true; } catch (e) { if (!e.code) throw e; return false; } };

const KINDS = ['replaced', 'flipped', 'dropped', 'added', 'swapped', 'cut'];
const CHECKS = [['none', false], ['short', 'short'], ['full', true]];
// counts[check][kind] = { damaged, pass, required, head }: head counts the
// passes whose damage was in the first three bytes, where the header of a
// value with a check is.
const counts = {};
for (const [name] of CHECKS) { counts[name] = {}; for (const k of KINDS) counts[name][k] = { damaged: 0, pass: 0, required: 0, head: 0 }; }
// The fewest bytes between a replaced byte and the short check, among the
// replacements that passed with the check required.
let nearest = Infinity;

let values = 0, bytes = 0;
for (const { geometry, precision, options } of corpus()) {
  const base = { precision, ...options, favor: 'size' };
  if (encode(geometry, base).length >= 400) continue;
  values++;
  for (const [name, checksum] of CHECKS) {
    const v = encodeBytes(geometry, { ...base, checksum }), n = v.length, c = counts[name];
    if (name === 'none') bytes += n;
    const tally = (kind, t, at) => {
      const k = c[kind];
      k.damaged++;
      if (!passes(t)) return;
      k.pass++;
      if (at < 3) k.head++;
      if (!checksum || !passes(t, REQUIRED)) return;
      k.required++;
      if (name === 'short' && kind === 'replaced' && n - 3 - at < nearest) nearest = n - 3 - at;
    };
    const t = new Uint8Array(n), less = new Uint8Array(n - 1), more = new Uint8Array(n + 1);
    for (let i = 0; i < n; i++) {
      t.set(v);
      for (let b = 0; b < 256; b++) if (b !== v[i]) { t[i] = b; tally('replaced', t, i); }
      for (let b = 0; b < 8; b++) { t[i] = v[i] ^ (1 << b); tally('flipped', t, i); }
      t[i] = v[i];
      less.set(v.subarray(0, i)); less.set(v.subarray(i + 1), i); tally('dropped', less, i);
      if (i + 1 < n && v[i] !== v[i + 1]) { t[i] = v[i + 1]; t[i + 1] = v[i]; tally('swapped', t, i); }
      if (i > 0) tally('cut', v.slice(0, i), i);
    }
    for (let i = 0; i <= n; i++) {
      more.set(v.subarray(0, i)); more.set(v.subarray(i), i + 1);
      for (let b = 0; b < 256; b++) { more[i] = b; tally('added', more, i); }
    }
  }
}

// The difference between the CRCs of two values that differ in one byte is
// the CRC register after the XOR of the two bytes and one zero byte for each
// byte that follows, started from zero and without the final XOR. The short
// check misses the replacement when the 16 most significant bits of that are
// zero. A flipped bit is the same with a difference of one bit.
const TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; TABLE[i] = c >>> 0; }
const FAR = 100000, missedAt = new Uint32Array(FAR + 1);
let closestBit = Infinity;
for (let d = 1; d < 256; d++) {
  let c = TABLE[d];
  for (let j = 0; j <= FAR; j++) { if (c >>> 16 === 0) { missedAt[j]++; if ((d & (d - 1)) === 0 && j < closestBit) closestBit = j; } c = (TABLE[c & 255] ^ (c >>> 8)) >>> 0; }
}
const DIFFS = 255;
let closest = 0;
while (missedAt[closest] === 0) closest++;
const missedWithin = (n) => { let m = 0; for (let j = 0; j < n; j++) m += missedAt[j]; return m; };

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ values, bytes, counts, nearest, closest, differencesAtClosest: missedAt[closest], closestBit }, null, 1));
} else {
  const num = (x) => x.toLocaleString('en-US');
  // a share as a percentage, a rare event as "1 in n", and a handful as the count itself
  const rate = (pass, damaged) => (pass === 0 ? 'none' : pass * 200 >= damaged ? `${(100 * pass / damaged).toFixed(1)}%` : pass < 100 ? `${pass} of ${num(damaged)}` : `1 in ${num(Math.round(damaged / pass))}`);
  const LABEL = { replaced: 'One byte replaced', flipped: 'One bit flipped', dropped: 'One byte dropped', added: 'One byte added', swapped: 'Two neighbours swapped', cut: 'Cut short' };
  const total = (name) => KINDS.reduce((s, k) => s + counts[name][k].damaged, 0);
  console.log(`${values} values, ${num(bytes)} bytes without a check; damaged values: ${num(total('none'))} without a check, ${num(total('short'))} with the short check, ${num(total('full'))} with the full one\n`);
  console.log('| Damage | No check | Short check | Short check, required | Full check | Full check, required |');
  console.log('|---|--:|--:|--:|--:|--:|');
  for (const k of KINDS) {
    const n = counts.none[k], s = counts.short[k], f = counts.full[k];
    console.log(`| ${LABEL[k]} | ${rate(n.pass, n.damaged)} | ${rate(s.pass, s.damaged)} | ${rate(s.required, s.damaged)} | ${rate(f.pass, f.damaged)} | ${rate(f.required, f.damaged)} |`);
  }
  console.log('\nPasses, and how many of them had the damage in the first three bytes:');
  for (const [name] of CHECKS) for (const k of KINDS) { const x = counts[name][k]; console.log(`  ${name.padEnd(5)} ${k.padEnd(8)} ${String(x.pass).padStart(9)} of ${String(x.damaged).padStart(9)}, ${x.head} in the first three bytes, ${x.required} with the check required`); }
  const req = (name) => KINDS.reduce((s, k) => s + counts[name][k].required, 0), all = (name) => KINDS.reduce((s, k) => s + counts[name][k].pass, 0), head = (name) => KINDS.reduce((s, k) => s + counts[name][k].head, 0);
  for (const name of ['short', 'full']) console.log(`\n${name} check: ${all(name)} of ${num(total(name))} got past, ${head(name)} of them with the damage in the first three bytes; with the check required ${req(name)}${req(name) ? ` (1 in ${num(Math.round(total(name) / req(name)))})` : ''}`);
  console.log(`\nOne replaced byte and the short check, for any value:`);
  console.log(`  it is caught whenever fewer than ${closest} bytes lie between it and the check; with exactly ${closest}, ${missedAt[closest]} of the ${DIFFS} differences between two bytes are missed`);
  console.log(`  so every single replaced byte is caught in a value of up to ${closest + 2} bytes, check included, whose header still announces the short check`);
  console.log(`  one flipped bit is caught whenever fewer than ${closestBit} bytes follow its byte: in every value of up to ${closestBit + 2} bytes`);
  console.log(`  nearest miss among the values above: ${nearest === Infinity ? 'none' : nearest + ' bytes before the check'}`);
  for (const n of [1000, 10000, FAR]) console.log(`  within ${num(n)} bytes of the check: ${num(missedWithin(n))} of ${num(DIFFS * n)} replacements are missed${missedWithin(n) ? `, 1 in ${num(Math.round(DIFFS * n / missedWithin(n)))}` : ''}`);
}
