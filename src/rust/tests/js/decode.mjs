// Decodes strings with both JavaScript decoders, for tests/js_identity.rs.
//
//   node tests/js/decode.mjs strings.json out.json
//
// strings.json is an array of {kind: 'geometry' | 'line', string}; out.json
// gets, for each, {ref, fast}: the decoded value or {code}.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../../../js/src/geotini.js';
import * as Ref from '../../../js/src/reference.js';

const [, , input, output] = process.argv;
const cases = JSON.parse(readFileSync(input, 'utf8'));
const run = (codec, c) => {
  try {
    return c.kind === 'line' ? codec.decodeLine(c.string) : codec.decode(c.string);
  } catch (e) {
    return { code: e.code || String(e) };
  }
};
writeFileSync(output, JSON.stringify(cases.map((c) => ({ ref: run(Ref, c), fast: run(Fast, c) }))));
