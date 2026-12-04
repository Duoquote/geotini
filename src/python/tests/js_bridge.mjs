// For test_js.py: runs requests through the JavaScript package in src/js,
// both of its codecs, and prints what each gave. Reads a JSON array of
// requests from stdin and writes a JSON array of results to stdout.
//
// A request is { f, codec, s, b, g, options }: f one of decode, decodeLine,
// canonical, encode, encodeLine, or of the binary form decodeValue,
// decodeLineValue, canonicalValue, fromValue, toValue, encodeValue,
// encodeLineValue; codec 'fast' (src/geotini.js) or 'ref'
// (src/reference.js). b is a binary value in hexadecimal, given instead of
// the string s. A result is { ok: value }, with bytes in hexadecimal too,
// { code } for a GeotiniError, or { err: name } for any other error.
import { pathToFileURL } from 'node:url';

const src = process.argv[2];
const fast = await import(pathToFileURL(src + '/geotini.js'));
const ref = await import(pathToFileURL(src + '/reference.js'));

// JSON has no Infinity: the Python side sends 'Infinity' for no limit.
const limits = (o) => {
  if (o == null) return o;
  const out = { ...o };
  for (const k of ['maxLength', 'maxPositions']) if (out[k] === 'Infinity') out[k] = Infinity;
  return out;
};

// Read stdin as a stream: readFileSync(0) on a pipe fails on macOS with
// EAGAIN or EFAULT when the writer is slower than the read.
const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const requests = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const hex = (v) => (v instanceof Uint8Array ? Buffer.from(v.buffer, v.byteOffset, v.length).toString('hex') : v);
const results = requests.map(({ f, codec, s, b, g, options }) => {
  const lib = codec === 'ref' ? ref : fast;
  try {
    if (f.startsWith('encode')) return { ok: hex(lib[f](g, options)) };
    return { ok: hex(lib[f](b == null ? s : new Uint8Array(Buffer.from(b, 'hex')), limits(options))) };
  } catch (e) {
    return e && typeof e.code === 'string' ? { code: e.code } : { err: e && e.name };
  }
});
process.stdout.write(JSON.stringify(results));
