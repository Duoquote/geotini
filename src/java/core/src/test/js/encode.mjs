// Encodes cases with the normative JavaScript encoder, for JsDifferentialTest.
//
//   node encode.mjs <src/js/src> cases.json out.json
//
// cases.json is an array of {kind: 'geometry' | 'line', input, options};
// out.json gets an array of strings, or {error} where encoding threw.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , src, input, output] = process.argv;
const { encode, encodeLine } = await import(pathToFileURL(join(src, 'geotini.js')).href);
const cases = JSON.parse(readFileSync(input, 'utf8'));
const out = cases.map((c) => {
  try {
    return c.kind === 'line' ? encodeLine(c.input, c.options) : encode(c.input, c.options);
  } catch (e) {
    return { error: String(e && e.message) };
  }
});
writeFileSync(output, JSON.stringify(out));
