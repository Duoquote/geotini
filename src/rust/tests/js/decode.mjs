// Decodes strings with both JavaScript decoders, for tests/js_identity.rs,
// and gives the reference codec's canonical string.
//
//   node tests/js/decode.mjs strings.json out.json
//
// strings.json is an array of {kind: 'geometry' | 'line', string, options,
// to}: options are the decoder's (checksum, maxLength, maxPositions), and
// to, when present, the target of canonical(). out.json gets, for each,
// {ref, fast, canon}: the decoded value or {code}, and canonical(string)
// as a geometry or {code}.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../../../js/src/geotini.js';
import * as Ref from '../../../js/src/reference.js';

const [, , input, output] = process.argv;
const cases = JSON.parse(readFileSync(input, 'utf8'));
const attempt = (f) => {
  try {
    return f();
  } catch (e) {
    return { code: e.code || String(e) };
  }
};
const run = (codec, c) => attempt(() => (c.kind === 'line' ? codec.decodeLine(c.string, c.options) : codec.decode(c.string, c.options)));
const canon = (c) => attempt(() => Ref.canonical(c.string, c.to === undefined ? c.options : { ...c.options, to: c.to }));
writeFileSync(output, JSON.stringify(cases.map((c) => ({ ref: run(Ref, c), fast: run(Fast, c), canon: canon(c) }))));
