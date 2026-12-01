// Random, mutated and cut strings: nothing but GeotiniError comes out, the
// two codecs agree on every string (the same geometry, or the same error
// code), and the output stays linear in the input.
import { test, ok, exact, rng } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { GeotiniError } from '../src/error.js';
import { corpus } from './corpus.js';

const A = Ref.ALPHABET;
const run = (fn, s) => {
  try {
    return { value: fn(s) };
  } catch (e) {
    if (!(e instanceof GeotiniError)) throw new Error(`not a GeotiniError on ${JSON.stringify(s)}: ${e?.stack ?? e}`);
    return { code: e.code };
  }
};
const points = (g) => {
  if (g.type === 'GeometryCollection') return g.geometries.reduce((a, m) => a + points(m), 0);
  const w = (c) => (c.length === 0 ? 0 : typeof c[0] === 'number' ? 1 : c.reduce((a, x) => a + w(x), 0));
  return w(g.coordinates);
};

function agree(s) {
  for (const [f, r] of [[Fast.decode, Ref.decode], [Fast.decodeLine, Ref.decodeLine]]) {
    const a = run(f, s), b = run(r, s);
    ok(a.code === b.code, `codes differ on ${JSON.stringify(s)}: ${a.code} / ${b.code}`);
    if (!a.code) {
      exact(a.value, b.value, `values differ on ${s}`);
      if (f === Fast.decode) ok(points(a.value) <= 24 * s.length + 2, `${points(a.value)} points from ${s.length} characters`);
    }
  }
  return !run(Fast.decode, s).code;
}

test('30,000 random strings', () => {
  const r = rng(0x12345678);
  let accepted = 0;
  for (let i = 0; i < 30000; i++) {
    let s = '';
    for (let j = 0, len = 1 + Math.floor(r() * 80); j < len; j++) s += A[Math.floor(r() * 64)];
    if (agree(s)) accepted++;
  }
  ok(accepted > 0, 'no random string was accepted, so the comparison checked only errors');
});

test('mutated and cut corpus strings: swaps, inserts, deletes, bit flips and prefixes', () => {
  const r = rng(0xcafe);
  const seeds = [];
  for (const { geometry, options } of corpus()) {
    for (const checksum of [false, true]) {
      const s = Fast.encode(geometry, typeof options === 'number' ? { precision: options, checksum } : { ...options, checksum });
      if (s.length < 600) seeds.push(s);
    }
  }
  for (const s of seeds) {
    for (let k = 0; k < 8; k++) {
      const pos = Math.floor(r() * s.length), c = A[Math.floor(r() * 64)];
      const op = k % 5;
      const t = op === 0 ? s.slice(0, pos) + c + s.slice(pos + 1)
        : op === 1 ? s.slice(0, pos) + s.slice(pos + 1)
        : op === 2 ? s.slice(0, pos) + c + s.slice(pos)
        : op === 3 ? s.slice(0, pos) + A[A.indexOf(s[pos]) ^ (1 << Math.floor(r() * 6))] + s.slice(pos + 1)
        : s.slice(0, Math.max(1, pos));
      agree(t);
    }
  }
});
