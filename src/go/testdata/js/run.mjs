// The JavaScript side of js_test.go: runs a list of jobs through both
// JavaScript codecs (src/js/src/geotini.js and the reference codec) and
// writes what each gives.
//
//   node testdata/js/run.mjs jobs.json out.json
//
// A job is one of
//   {op: 'encode', kind: 'geometry' | 'line', input, options}
//   {op: 'decode', kind: 'geometry' | 'line', string, options}
//   {op: 'canonical', string, options}
// or, for binary values (SPEC.md section 23), given in hexadecimal,
//   {op: 'encodeBytes', kind: 'geometry' | 'line', input, options}
//   {op: 'decodeBytes', kind: 'geometry' | 'line', hex, options}
//   {op: 'canonicalBytes', hex, options}
//   {op: 'toBytes', string, options}
//   {op: 'fromBytes', hex, options}
// and gets {fast, ref}: the result, or {code} for a GeotiniError and
// {error} for any other exception. A value comes back as {hex}. Options
// pass through as they are, with maxLength or maxPositions of -1 meaning
// Infinity, which JSON can't hold.
import { readFileSync, writeFileSync } from 'node:fs';
import * as Fast from '../../../js/src/geotini.js';
import * as Ref from '../../../js/src/reference.js';

const [, , input, output] = process.argv;
const jobs = JSON.parse(readFileSync(input, 'utf8'));

const options = (o) => {
  if (o == null) return o;
  const out = { ...o };
  for (const k of ['maxLength', 'maxPositions']) if (out[k] === -1) out[k] = Infinity;
  if (out.to != null && typeof out.to === 'object') out.to = { ...out.to };
  return out;
};

const unhex = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
const hex = (b) => ({ hex: Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('') });

const run = (codec, j) => {
  try {
    const o = options(j.options);
    switch (j.op) {
      case 'encode': return j.kind === 'line' ? codec.encodeLine(j.input, o) : codec.encode(j.input, o);
      case 'decode': return j.kind === 'line' ? codec.decodeLine(j.string, o) : codec.decode(j.string, o);
      case 'canonical': return codec.canonical(j.string, o);
      case 'encodeBytes': return hex(j.kind === 'line' ? codec.encodeLineBytes(j.input, o) : codec.encodeBytes(j.input, o));
      case 'decodeBytes': return j.kind === 'line' ? codec.decodeLineBytes(unhex(j.hex), o) : codec.decodeBytes(unhex(j.hex), o);
      case 'canonicalBytes': return hex(codec.canonicalBytes(unhex(j.hex), o));
      case 'toBytes': return hex(codec.toBytes(j.string, o));
      case 'fromBytes': return codec.fromBytes(unhex(j.hex), o);
    }
    return { error: 'unknown op ' + j.op };
  } catch (e) {
    return e && e.code ? { code: e.code } : { error: String(e) };
  }
};

writeFileSync(output, JSON.stringify(jobs.map((j) => ({ fast: run(Fast, j), ref: run(Ref, j) }))));
