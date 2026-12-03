// How often a damaged string still decodes, by kind of damage and by kind of
// check: the table in SPEC.md section 12.
//   node scripts/damage.js           the table, as Markdown
//   node scripts/damage.js --json    the counts
// The strings are those of the test corpus (test/corpus.js) whose canonical
// string has fewer than 400 characters, each written three times by the
// canonical encoder: without a check, with the short one and with the full
// one. Each is damaged in every way there is of five kinds:
//   replaced  every character by each of the 63 others
//   dropped   every character
//   added     each of the 64 characters, at every place, the end included
//   swapped   every two neighbours that differ
//   cut       at every length from 1 up
// A damaged string passes when decode returns a geometry, and passes with
// the check required when decode(str, { checksum: true }) does. Nothing is
// random, so every run prints the same numbers. It takes about a minute.
//
// The last part needs no strings. One replaced character changes a CRC by an
// amount that depends only on the two characters and on how many characters
// follow before the check, so where the short check can miss one is computed
// for every string at once.
import { decode, encode } from '../src/geotini.js';
import { corpus } from '../test/corpus.js';

Error.stackTraceLimit = 0; // nearly every call throws, and a stack trace is most of what a throw costs
const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const REQUIRED = { checksum: true };
const passes = (s, options) => { try { decode(s, options); return true; } catch (e) { if (!e.code) throw e; return false; } };

const KINDS = ['replaced', 'dropped', 'added', 'swapped', 'cut'];
const CHECKS = [['none', false], ['short', 'short'], ['full', true]];
// counts[check][kind] = { damaged, pass, required, head }: head counts the
// passes whose damage was in the first three characters, where the header of
// a string with a check is.
const counts = {};
for (const [name] of CHECKS) { counts[name] = {}; for (const k of KINDS) counts[name][k] = { damaged: 0, pass: 0, required: 0, head: 0 }; }
// The fewest characters between a replaced character and the short check,
// among the replacements that passed with the check required.
let nearest = Infinity;

let strings = 0, characters = 0;
for (const { geometry, precision, options } of corpus()) {
  const base = { precision, ...options, favor: 'size' };
  if (encode(geometry, base).length >= 400) continue;
  strings++;
  for (const [name, checksum] of CHECKS) {
    const s = encode(geometry, { ...base, checksum }), n = s.length, c = counts[name];
    if (name === 'none') characters += n;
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
    for (let i = 0; i < n; i++) {
      const before = s.slice(0, i), after = s.slice(i + 1);
      for (const ch of A) if (ch !== s[i]) tally('replaced', before + ch + after, i);
      tally('dropped', before + after, i);
      if (i + 1 < n && s[i] !== s[i + 1]) tally('swapped', before + s[i + 1] + s[i] + s.slice(i + 2), i);
      if (i > 0) tally('cut', before, i);
    }
    for (let i = 0; i <= n; i++) for (const ch of A) tally('added', s.slice(0, i) + ch + s.slice(i), i);
  }
}

// The difference between the CRCs of two strings that differ in one
// character is the CRC register after the XOR of the two characters and one
// zero byte for each character that follows, started from zero and without
// the final XOR. The short check misses the replacement when the 12 most
// significant bits of that are zero.
const TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0x82f63b78 : c >>> 1; TABLE[i] = c >>> 0; }
const FAR = 100000, missedAt = new Uint32Array(FAR + 1);
for (let a = 0; a < 64; a++) for (let b = 0; b < a; b++) {
  let c = TABLE[A.charCodeAt(a) ^ A.charCodeAt(b)];
  for (let j = 0; j <= FAR; j++) { if (c >>> 20 === 0) missedAt[j]++; c = (TABLE[c & 255] ^ (c >>> 8)) >>> 0; }
}
const PAIRS = 64 * 63 / 2;
let closest = 0;
while (missedAt[closest] === 0) closest++;
const missedWithin = (n) => { let m = 0; for (let j = 0; j < n; j++) m += missedAt[j]; return m; };

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ strings, characters, counts, nearest, closest, pairsAtClosest: missedAt[closest] }, null, 1));
} else {
  const num = (x) => x.toLocaleString('en-US');
  // a share as a percentage, a rare event as "1 in n", and a handful as the count itself
  const rate = (pass, damaged) => (pass === 0 ? 'none' : pass * 200 >= damaged ? `${(100 * pass / damaged).toFixed(1)}%` : pass < 100 ? `${pass} of ${num(damaged)}` : `1 in ${num(Math.round(damaged / pass))}`);
  const LABEL = { replaced: 'One character replaced', dropped: 'One character dropped', added: 'One character added', swapped: 'Two neighbours swapped', cut: 'Cut short' };
  const total = (name) => KINDS.reduce((s, k) => s + counts[name][k].damaged, 0);
  console.log(`${strings} strings, ${num(characters)} characters without a check; damaged strings: ${num(total('none'))} without a check, ${num(total('short'))} with the short check, ${num(total('full'))} with the full one\n`);
  console.log('| Damage | No check | Short check | Short check, required | Full check | Full check, required |');
  console.log('|---|--:|--:|--:|--:|--:|');
  for (const k of KINDS) {
    const n = counts.none[k], s = counts.short[k], f = counts.full[k];
    console.log(`| ${LABEL[k]} | ${rate(n.pass, n.damaged)} | ${rate(s.pass, s.damaged)} | ${rate(s.required, s.damaged)} | ${rate(f.pass, f.damaged)} | ${rate(f.required, f.damaged)} |`);
  }
  console.log('\nPasses, and how many of them had the damage in the first three characters:');
  for (const [name] of CHECKS) for (const k of KINDS) { const x = counts[name][k]; console.log(`  ${name.padEnd(5)} ${k.padEnd(8)} ${String(x.pass).padStart(9)} of ${String(x.damaged).padStart(9)}, ${x.head} in the first three characters, ${x.required} with the check required`); }
  const req = (name) => KINDS.reduce((s, k) => s + counts[name][k].required, 0);
  console.log(`\nWith the check required: ${req('short')} of ${num(total('short'))} got past the short check (1 in ${num(Math.round(total('short') / req('short')))}), ${req('full')} of ${num(total('full'))} past the full one`);
  console.log(`\nOne replaced character and the short check, for any string:`);
  console.log(`  it is caught whenever fewer than ${closest} characters lie between it and the check; with exactly ${closest}, ${missedAt[closest]} of the ${PAIRS} pairs of characters are missed`);
  console.log(`  so every single replaced character is caught in a string of up to ${closest + 2} characters, check included, whose header still announces the short check`);
  console.log(`  nearest miss among the strings above: ${nearest} characters before the check`);
  for (const n of [100, 400, 1000, 10000, FAR]) console.log(`  within ${num(n)} characters of the check: ${num(missedWithin(n))} of ${num(PAIRS * n)} replacements are missed, 1 in ${num(Math.round(PAIRS * n / missedWithin(n)))}`);
}
