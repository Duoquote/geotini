// Encodes cases with the canonical encoders of the JavaScript package, for
// tests/js_identity.rs: favor 'size' of the fast codec, and the reference
// codec's encoder, which must agree.
//
//   node tests/js/encode.mjs cases.json out.json
//
// cases.json is an array of {kind: 'geometry' | 'line', input, options};
// out.json gets an array of strings, or {error} where encoding threw. The
// options' favor is ignored: both write the canonical string.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../../../js/src/geotini.js';
import * as Ref from '../../../js/src/reference.js';

const [, , input, output] = process.argv;
const cases = JSON.parse(readFileSync(input, 'utf8'));
const run = (codec, c) => {
  const o = { ...c.options, favor: 'size' };
  try {
    return c.kind === 'line' ? codec.encodeLine(c.input, o) : codec.encode(c.input, o);
  } catch (e) {
    return { error: String(e && e.message) };
  }
};
const out = cases.map((c) => {
  const a = run(Fast, c), b = run(Ref, c);
  if (typeof a === 'string' && a !== b) return { error: 'the two JavaScript encoders differ: ' + a + ' ' + JSON.stringify(b) };
  return a;
});
writeFileSync(output, JSON.stringify(out));
