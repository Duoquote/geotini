// Decodes strings with both JavaScript decoders, and writes their canonical
// strings with both canonical encoders, for JsDifferentialTest.
//
//   node decode.mjs <src/js/src> strings.json out.json
//
// strings.json is an array of {kind: 'geometry' | 'line', string, options?,
// to?}: options are the decoder's ({checksum, maxLength, maxPositions}), and
// to, when given, the target of canonical(string, {to}). out.json gets, for
// each, {ref, fast, canonRef, canonFast}: the decoded value or the canonical
// string, or {code} for a refusal. An encoder's own error (a geometry that
// doesn't fit the target) is {code: 'ENCODER'}.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , src, input, output] = process.argv;
const Fast = await import(pathToFileURL(join(src, 'geotini.js')).href);
const Ref = await import(pathToFileURL(join(src, 'reference.js')).href);
const cases = JSON.parse(readFileSync(input, 'utf8'));
const attempt = (f) => {
  try {
    return f();
  } catch (e) {
    return { code: e.code || 'ENCODER' };
  }
};
const decode = (codec, c) => attempt(() => (c.kind === 'line' ? codec.decodeLine(c.string, c.options) : codec.decode(c.string, c.options)));
const canonical = (codec, c) => attempt(() => codec.canonical(c.string, c.to ? { ...c.options, to: c.to } : c.options));
writeFileSync(output, JSON.stringify(cases.map((c) => ({
  ref: decode(Ref, c),
  fast: decode(Fast, c),
  canonRef: canonical(Ref, c),
  canonFast: canonical(Fast, c),
}))));
