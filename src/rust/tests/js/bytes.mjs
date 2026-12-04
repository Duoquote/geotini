// The binary form (SPEC.md section 23) through both JavaScript codecs, for
// tests/js_identity.rs.
//
//   node tests/js/bytes.mjs in.json out.json
//
// in.json is {mode, cases}, with bytes in hexadecimal:
//
// - mode 'encode': cases are {kind, input, options}, as for encode.mjs. Out
//   is, for each, the value favor 'size' writes, or {error}; the fast codec
//   and the reference codec must write the same one.
// - mode 'decode': cases are {kind, value, options, to} or {kind, string,
//   options}. For a value, out is {ref, fast, from, canon}: what
//   decodeBytes (or decodeLineBytes) gives, fromBytes, and canonicalBytes
//   with `to`, each as a value or {code}. For a string, out is {to}:
//   toBytes(string, options), as hex or {code}.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../../../js/src/geotini.js';
import * as Ref from '../../../js/src/reference.js';

const [, , input, output] = process.argv;
const { mode, cases } = JSON.parse(readFileSync(input, 'utf8'));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
// A refusal is its code. An encoder's refusal at a target has none, and its
// message differs between the codecs, so it's the kind of error.
const attempt = (f) => {
  try {
    return f();
  } catch (e) {
    return { code: e.code || `thrown ${e && e.constructor && e.constructor.name}` };
  }
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let out;
if (mode === 'encode') {
  out = cases.map((c) => {
    const o = { ...c.options, favor: 'size' };
    const run = (M) => attempt(() => hex(c.kind === 'line' ? M.encodeLineBytes(c.input, o) : M.encodeBytes(c.input, o)));
    const a = run(Fast), b = run(Ref);
    if (typeof a === 'string' && a !== b) return { error: 'the two JavaScript encoders differ: ' + a + ' ' + JSON.stringify(b) };
    return typeof a === 'string' ? a : { error: a.code };
  });
} else {
  out = cases.map((c) => {
    if (c.string !== undefined) {
      const a = attempt(() => hex(Ref.toBytes(c.string, c.options))), b = attempt(() => hex(Fast.toBytes(c.string, c.options)));
      return same(a, b) ? { to: a } : { to: { code: 'the two JavaScript codecs differ: ' + JSON.stringify([a, b]) } };
    }
    const v = unhex(c.value);
    const dec = (M) => attempt(() => (c.kind === 'line' ? M.decodeLineBytes(v, c.options) : M.decodeBytes(v, c.options)));
    const from = (M) => attempt(() => M.fromBytes(v, c.options));
    const canon = (M) => attempt(() => hex(M.canonicalBytes(v, c.to === undefined ? c.options : { ...c.options, to: c.to })));
    const f = from(Ref), cr = canon(Ref);
    if (!same(f, from(Fast)) || !same(cr, canon(Fast))) return { ref: { code: 'the two JavaScript codecs differ on fromBytes or canonicalBytes' } };
    return { ref: dec(Ref), fast: dec(Fast), from: f, canon: cr };
  });
}
writeFileSync(output, JSON.stringify(out));
