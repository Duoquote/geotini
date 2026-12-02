// Decodes strings with both JavaScript decoders, for JsDifferentialTest.
//
//   node decode.mjs <src/js/src> strings.json out.json
//
// strings.json is an array of {kind: 'geometry' | 'line', string}; out.json
// gets, for each, {ref, fast}: the decoded value or {code}.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , src, input, output] = process.argv;
const Fast = await import(pathToFileURL(join(src, 'geotini.js')).href);
const Ref = await import(pathToFileURL(join(src, 'reference.js')).href);
const cases = JSON.parse(readFileSync(input, 'utf8'));
const run = (codec, c) => {
  try {
    return c.kind === 'line' ? codec.decodeLine(c.string) : codec.decode(c.string);
  } catch (e) {
    return { code: e.code || String(e) };
  }
};
writeFileSync(output, JSON.stringify(cases.map((c) => ({ ref: run(Ref, c), fast: run(Fast, c) }))));
