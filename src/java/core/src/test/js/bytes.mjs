// The binary form (SPEC.md section 23) with both JavaScript codecs, for
// JsDifferentialTest.
//
//   node bytes.mjs <src/js/src> cases.json out.json
//
// Values are in hexadecimal. cases.json is an array of:
//
// - {op: 'encode', kind, input, options}: out gets {fast, ref}, the value
//   encodeBytes or encodeLineBytes writes, or {error} where encoding threw.
// - {op: 'decode', kind, binary, options?, to?}: out gets {ref, fast}, what
//   decodeBytes or decodeLineBytes gives, {fromRef, fromFast}, what fromBytes
//   gives, and {canonRef, canonFast}, what canonicalBytes gives with to as its
//   target. A refusal is {code}, and an encoder's own error {code: 'ENCODER'}.
// - {op: 'toBytes', string, options?}: out gets {ref, fast}, the value or {code}.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , src, input, output] = process.argv;
const Fast = await import(pathToFileURL(join(src, 'geotini.js')).href);
const Ref = await import(pathToFileURL(join(src, 'reference.js')).href);
const cases = JSON.parse(readFileSync(input, 'utf8'));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
const attempt = (f) => {
  try {
    const v = f();
    return v instanceof Uint8Array ? hex(v) : v;
  } catch (e) {
    return { code: e.code || 'ENCODER' };
  }
};
const encodeWith = (M, c) => {
  try {
    return hex(c.kind === 'line' ? M.encodeLineBytes(c.input, c.options) : M.encodeBytes(c.input, c.options));
  } catch (e) {
    return { error: String(e && e.message) };
  }
};
const run = (c) => {
  if (c.op === 'encode') return { fast: encodeWith(Fast, c), ref: c.options.favor === 'size' ? encodeWith(Ref, c) : null };
  if (c.op === 'toBytes') return { ref: attempt(() => Ref.toBytes(c.string, c.options)), fast: attempt(() => Fast.toBytes(c.string, c.options)) };
  const v = unhex(c.binary);
  const decode = (M) => attempt(() => (c.kind === 'line' ? M.decodeLineBytes(v, c.options) : M.decodeBytes(v, c.options)));
  const canon = (M) => attempt(() => M.canonicalBytes(v, c.to ? { ...c.options, to: c.to } : c.options));
  return {
    ref: decode(Ref),
    fast: decode(Fast),
    fromRef: attempt(() => Ref.fromBytes(v, c.options)),
    fromFast: attempt(() => Fast.fromBytes(v, c.options)),
    canonRef: canon(Ref),
    canonFast: canon(Fast),
  };
};
writeFileSync(output, JSON.stringify(cases.map(run)));
