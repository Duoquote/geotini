// Encodes cases with the normative JavaScript encoder, for tests/js_identity.rs.
//
//   node tests/js/encode.mjs cases.json out.json
//
// cases.json is an array of {kind: 'geometry' | 'line', input, options};
// out.json gets an array of strings, or {error} where encoding threw.
import { readFileSync, writeFileSync } from 'node:fs';
import { encode, encodeLine } from '../../../js/src/geotini.js';

const [, , input, output] = process.argv;
const cases = JSON.parse(readFileSync(input, 'utf8'));
const out = cases.map((c) => {
  try {
    return c.kind === 'line' ? encodeLine(c.input, c.options) : encode(c.input, c.options);
  } catch (e) {
    return { error: String(e && e.message) };
  }
});
writeFileSync(output, JSON.stringify(out));
