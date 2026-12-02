// Random, mutated and cut strings: nothing but GeotiniError comes out, the
// two codecs agree on every string (the same geometry, or the same error
// code), and the output stays linear in the input.
import { test, ok, exact, rng } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { GeotiniError } from '../src/error.js';
import { corpus, lines } from './corpus.js';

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

// The fast decoder keeps its state in module variables. Every code it gives
// must depend only on the string (SPEC.md section 14), never on what an
// earlier call left behind, so this decodes random, mutated and cut strings
// in random order through decode and decodeLine, with valid long and short
// strings decoded in between, and compares each result with the reference.
// GEOTINI_FUZZ sets the number of strings (default 40,000); the claims in
// SPEC.md section 14 and the changelog were checked with 1,000,000.
const envCount = () => {
  try { return Number(globalThis.Deno ? Deno.env.get('GEOTINI_FUZZ') : globalThis.process?.env.GEOTINI_FUZZ) || 0; } catch { return 0; }
};

test('random order, with valid decodes in between: the same values and codes as the reference', () => {
  const total = envCount() || 40000, r = rng(0x5e4d);
  const pick = (a) => a[Math.floor(r() * a.length)];
  // Seeds: geometries, lines from encodeLine, and lines in every mode, so
  // decodeLine takes its inline loop and each of its fallback bodies.
  const seeds = [];
  for (const { geometry, options } of corpus()) {
    const s = Fast.encode(geometry, options);
    if (s.length < 400) seeds.push(s);
  }
  for (const { precision, points } of lines()) {
    for (const favor of [undefined, 'size']) {
      const s = Fast.encodeLine(points.slice(0, 1 + Math.floor(r() * 60)), { precision, favor });
      if (s.length < 400) seeds.push(s);
    }
    for (let mode = 0; mode <= 5; mode++) {
      const pts = points.slice(0, 2 + Math.floor(r() * 40)).map(([a, b]) => [b, a]);
      seeds.push(Ref.encode({ type: 'LineString', coordinates: pts }, { precision, mode }));
    }
  }
  // Valid strings to decode in between: long and short, geometries and lines.
  const track = lines().find((l) => l.points.length > 1000) ?? lines()[0];
  const fillers = [
    Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) }),
    Fast.encodeLine(track.points, track.precision),
    'DZqSC6hPP', 'JXO9tgHjZgAJOtsCSe-KJgFAo4', 'IUxl1A1Z-Aeg', 'TcscPQarw4FggA4', 'A',
    ...seeds.filter((_, i) => i % 50 === 0),
  ].map((s) => ({ s, geo: run(Ref.decode, s), line: run(Ref.decodeLine, s) }));
  const ops = [
    () => { let s = ''; for (let j = 0, n = 1 + Math.floor(r() * 80); j < n; j++) s += A[Math.floor(r() * 64)]; return s; },
    () => { const s = pick(seeds), p = Math.floor(r() * s.length); return s.slice(0, p) + A[Math.floor(r() * 64)] + s.slice(p + 1); },
    () => { const s = pick(seeds), p = Math.floor(r() * s.length); return s.slice(0, p) + s.slice(p + 1); },
    () => { const s = pick(seeds), p = Math.floor(r() * s.length); return s.slice(0, p) + A[Math.floor(r() * 64)] + s.slice(p); },
    () => { const s = pick(seeds), p = Math.floor(r() * s.length); return s.slice(0, p) + A[A.indexOf(s[p]) ^ (1 << Math.floor(r() * 6))] + s.slice(p + 1); },
    () => { const s = pick(seeds); return s.slice(0, Math.max(1, Math.floor(r() * s.length))); },
    () => pick(seeds),
  ];
  const same = (got, want, what) => {
    ok(got.code === want.code, `${what}: ${got.code ?? 'accepted'} / reference ${want.code ?? 'accepted'}`);
    if (!want.code) exact(got.value, want.value, what);
  };
  const filler = () => {
    const f = pick(fillers), line = r() < 0.5;
    same(run(line ? Fast.decodeLine : Fast.decode, f.s), line ? f.line : f.geo, `filler ${line ? 'decodeLine' : 'decode'} ${f.s.slice(0, 40)}`);
  };
  let refused = 0;
  for (let i = 0; i < total; i++) {
    const s = pick(ops)(), want = [run(Ref.decode, s), run(Ref.decodeLine, s)];
    const order = r() < 0.5 ? [0, 1] : [1, 0];
    for (const k of order) {
      if (r() < 0.7) filler();
      same(run(k ? Fast.decodeLine : Fast.decode, s), want[k], `${k ? 'decodeLine' : 'decode'} ${JSON.stringify(s)}`);
    }
    if (want[0].code) refused++;
  }
  ok(refused > total / 4 && refused < total, `${refused} of ${total} refused`);
});
