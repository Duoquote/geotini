// Random, mutated and cut strings: nothing but GeotiniError comes out, the
// two codecs agree on every string (the same geometry, or the same error
// code), and the output stays linear in the input.
import { test, ok, exact, rng, counts } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { GeotiniError } from '../src/error.js';
import { corpus, lines } from './corpus.js';

const A = Ref.ALPHABET;
const run = (fn, s, options) => {
  try {
    return { value: fn(s, options) };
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

// A refusal found inside the string doesn't depend on what follows it, so
// the string with anything appended must get the same code (SPEC.md section
// 14). This needs no second decoder. Codes that depend on the length are
// left out: TRUNCATED (the bounds rule counts the bits left) and
// TRAILING_DATA, and so are strings with a check, which moves with the end.
const LENGTH_CODES = new Set(['TRUNCATED', 'TRAILING_DATA']);
const hasChecksum = (s) => s.length >= 3 && s[0] >= '4' && s[0] <= '7' && ((A.indexOf(s[2]) >> 1) & 3) !== 0;
function appendKeeps(s, r) {
  if (hasChecksum(s)) return;
  for (const [name, fn] of [['Fast.decode', Fast.decode], ['Fast.decodeLine', Fast.decodeLine], ['Ref.decode', Ref.decode], ['Ref.decodeLine', Ref.decodeLine]]) {
    const { code } = run(fn, s);
    if (!code || LENGTH_CODES.has(code)) continue;
    for (const tail of ['A', 'AAAAAAAAAAAA', '_', A[Math.floor(r() * 64)] + A[Math.floor(r() * 64)] + 'A'.repeat(Math.floor(r() * 20))]) {
      const got = run(fn, s + tail).code;
      ok(got === code, `${name} ${JSON.stringify(s)} is ${code}, but with ${tail} appended ${got ?? 'accepted'}`);
    }
  }
}

// With caps too. maxPositions is drawn from the string, small enough to fall
// inside it: the codecs must then refuse at the same count, and a string is
// LIMIT_EXCEEDED exactly when what it decodes to counts more than the cap,
// by the count of the result that test/lib.js makes on its own. Now and then
// maxLength is the string's length, or one under it.
function agree(s) {
  let h = 7;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  const cap = { maxPositions: (h >>> 8) % 48 };
  if ((h & 7) === 0) cap.maxLength = s.length - ((h >>> 3) & 1);
  for (const [f, r] of [[Fast.decode, Ref.decode], [Fast.decodeLine, Ref.decodeLine]]) {
    const a = run(f, s), b = run(r, s);
    ok(a.code === b.code, `codes differ on ${JSON.stringify(s)}: ${a.code} / ${b.code}`);
    if (!a.code) {
      exact(a.value, b.value, `values differ on ${s}`);
      if (f === Fast.decode) ok(points(a.value) <= 24 * s.length + 2, `${points(a.value)} points from ${s.length} characters`);
      ok(counts(a.value) <= 24 * s.length, `${counts(a.value)} positions and parts from ${s.length} characters`);
    }
    const c = run(f, s, cap), d = run(r, s, cap);
    ok(c.code === d.code, `codes differ on ${JSON.stringify(s)} with ${JSON.stringify(cap)}: ${c.code} / ${d.code}`);
    if (!c.code) exact(c.value, d.value, `values differ on ${s} with ${JSON.stringify(cap)}`);
    if (cap.maxLength < s.length) ok(c.code === 'LIMIT_EXCEEDED', `${JSON.stringify(s)} is longer than maxLength ${cap.maxLength}: ${c.code}`);
    else if (!a.code) ok(counts(a.value) > cap.maxPositions ? c.code === 'LIMIT_EXCEEDED' : !c.code, `${JSON.stringify(s)} counts ${counts(a.value)} and at ${cap.maxPositions} is ${c.code ?? 'accepted'}`);
    else ok(c.code === a.code || c.code === 'LIMIT_EXCEEDED', `${JSON.stringify(s)} is ${a.code}, and with ${JSON.stringify(cap)} ${c.code ?? 'accepted'}`);
    // And with a cap that no string of this length reaches, one under 24 a
    // character. The fast decoder counts a string against such a cap, so it
    // reads it through its counting copies of the decoder, and those must
    // give what the others give: the same value, or the same refusal.
    const most = { maxPositions: Math.max(0, 24 * s.length - 1) }, e = run(f, s, most);
    ok(e.code === a.code, `${JSON.stringify(s)} is ${a.code ?? 'accepted'}, and counted ${e.code ?? 'accepted'}`);
    if (!e.code) exact(e.value, a.value, `values differ on ${s} when it's counted`);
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
    for (const checksum of [false, true, 'short']) {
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
  // Strings from the reference encoder, cut where a Rice-T6 value starts,
  // with the value's k parameters read from the encoder's trace (a field of
  // k bits, absent when k is 0).
  const bitsOf = (s) => { const b = []; for (const c of s) for (let v = A.indexOf(c), i = 5; i >= 0; i--) b.push((v >> i) & 1); return b; };
  const textOf = (b) => { let s = ''; for (let i = 0; i < b.length; i += 6) s += A[parseInt(b.slice(i, i + 6).join('').padEnd(6, '0'), 2)]; return s; };
  const riceSeeds = [];
  for (const { geometry, options } of corpus()) {
    if (typeof options !== 'number') continue;
    for (const mode of [undefined, 0, 2, 3, 5]) {
      const trace = [];
      let s;
      try { s = Ref.encode(geometry, { precision: options, mode }, (label, bits) => trace.push([label, bits])); } catch { continue; }
      const bits = bitsOf(s), traced = trace.map((t) => t[1]).join('');
      if (s.length > 400 || bits.length - traced.length >= 6 || bits.slice(0, traced.length).join('') !== traced) continue;
      const starts = [], maxBits = trace.some(([l, b]) => l === 'options' && b[0] === '1') ? 53 : 32;
      for (let i = 0, at = 0; i < trace.length; at += trace[i][1].length, i++) {
        const l = trace[i][0], single = l.endsWith(': c');
        if (!single && !l.endsWith(': c1')) continue;
        const name = l.slice(0, l.lastIndexOf(':')), k = (f) => trace.slice(i, i + 6).find((t) => t[0] === `${name}: ${f}`)?.[1].length ?? 0;
        starts.push(single ? [at, k('f'), -1] : [at, k('f1'), k('f2')]);
      }
      if (starts.length) riceSeeds.push({ bits, starts, maxBits });
    }
  }
  ok(riceSeeds.length > 100, `${riceSeeds.length} traced seeds`);
  // A class is too large at its (maxBits + 4 - k)th zero. The fast decoder
  // reads both classes of a pair before checking either, and reads a run of
  // zeros 24 bits at a time, so the refusal can be found after the end of
  // the string although the rule broke before it: then the code must still
  // be OUT_OF_RANGE, not TRUNCATED. These end the string inside such a value.
  const riceTail = () => {
    const { bits, starts, maxBits } = pick(riceSeeds), [at, kx, ky] = pick(starts), out = bits.slice(0, at);
    const limX = maxBits + 4 - kx, limY = maxBits + 4 - ky, below = (n) => Math.floor(r() * n);
    const put = (n, bit) => { for (let i = 0; i < n; i++) out.push(bit < 0 ? below(2) : bit); };
    const v = below(ky < 0 ? 2 : 4);
    if (v === 0) put(limX - 2 + below(4), 0); // x's class runs to the end
    else if (v === 1) { put(limX - 1 + below(4), 0); put(1, 1); put(ky < 0 ? below(maxBits) : limY - 2 + below(6), 0); } // x's class too large
    else {
      put(limX - 1, 0); put(1, 1); put(limY + below(3), 0); put(1, 1); put(kx + ky, -1); // x's largest class, y's too large
      if (v === 2) put(limX - 6 + below(3), 1); // x's extra part, cut so its quotient is too large too
      else put(below(limX), -1);
    }
    while (out.length % 6) out.push(below(2));
    return textOf(out);
  };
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
    () => { const s = pick(seeds), p = Math.floor(r() * s.length), n = 1 + Math.floor(r() * 12); return s.slice(0, p) + 'A'.repeat(n) + s.slice(p + n); },
    riceTail,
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
    if (i % 4 === 0) appendKeeps(s, r);
  }
  ok(refused > total / 4 && refused < total, `${refused} of ${total} refused`);
});

// Strings built field by field: a valid header (short or extended, wide or
// not, with or without Z and M), a mode, a count, a first position inside
// the globe, then Rice parameters anywhere in their range, including ones no
// encoder picks (k = 52 in a wide string), and runs of zeros, ones and
// random bits around each class limit. Each is cut at every length. Random
// strings rarely end in 30 or more zero bits right after a Rice parameter,
// which is where a decoder that reads ahead finds a refusal past the end.
test('strings built field by field and cut at every length: the same codes as the reference, and the same code with more appended', () => {
  const r = rng(0xf1e1d), below = (n) => Math.floor(r() * n);
  const builds = Math.max(1500, Math.round(envCount() / 25));
  let strings = 0, outOfRange = 0;
  for (let i = 0; i < builds; i++) {
    const b = [];
    const put = (v, n) => { for (let j = n - 1; j >= 0; j--) b.push(Math.floor(v / 2 ** j) % 2); };
    const unary = (c) => { put(0, c); b.push(1); };
    const count = (n) => { const v = n + 8, len = v.toString(2).length; put(0, len - 4); put(v, len); };
    // The long form writes -1 and -2 as kMax + 1 and kMax + 2; now and then a code past those.
    const param = (k, prev, width) => { const d = k >= prev ? 2 * (k - prev) : 2 * (prev - k) - 1, top = width === 6 ? 52 : 24; if (d < 8 && r() < 0.97) unary(d); else { put(0, 8); put(r() < 0.03 ? top + 3 + below(3) : k < 0 ? top - k : k, width); } };
    const ext = r() < 0.6, type = r() < 0.8 ? 1 : 3;
    let prec, wide = 0, z = 0, m = 0;
    if (!ext) {
      prec = 5 + below(3);
      if (prec === 7) put(type === 1 ? 0b10110 : 0b110001, type === 1 ? 5 : 6);
      else if (type === 1) put(0b0010 | (prec - 5), 4);
      else put(0b10000 | (prec - 5), 5);
    } else {
      prec = below(16); wide = prec > 7 || r() < 0.4 ? 1 : 0; z = r() < 0.3 ? 1 : 0; m = z && r() < 0.5 ? 1 : 0;
      if (!wide && !z && prec >= 5 && prec <= 7) wide = 1;
      put(0b1110, 4); put(type, 3); put(prec, 4); put(wide, 1); put(0, 1); put(z, 1); put(m, 1); put(0, 2);
      for (let d = 0; d < z + m; d++) { put(below(16), 4); put(below(2), 1); }
    }
    const mode = below(6), split = mode === 2 || mode === 3 || mode === 5;
    put([0, 1, 2, 6, 14, 15][mode], [2, 2, 2, 3, 4, 4][mode]);
    const closed = type === 1 && mode === 3 && r() < 0.5 ? 1 : 0;
    if (type === 1) put(closed, 1);
    const n = 2 + below(40);
    count(n);
    if (wide) for (let d = 0; d < 2; d++) { const len = below(20); put(len, 6); if (len) put(2 ** (len - 1) + below(2 ** (len - 1)), len); }
    else { const a = Ref.ANCHOR[prec]; put(below(a.TA), a.bA); put(below(a.TB), a.bB); }
    for (let d = 0; d < z + m; d++) put(0, 6);
    // A split mode keeps 32-bit values and 5-bit parameters in a wide string too.
    const maxBits = wide && !split ? 53 : 32, kMax = wide && !split ? 52 : 24, pick = () => (r() < 0.5 ? kMax - below(4) : below(kMax + 1));
    const from = Math.ceil(b.length / 6);
    let kx, ky;
    if (split) {
      kx = r() < 0.3 ? 0 : pick(); ky = below(26) - 1;
      param(kx, Ref.KI[prec], 5); if (n > 2) param(ky, 0, 5);
      if (ky < 0) ky = kx;
    } else { kx = r() < 0.2 ? below(3) - 2 : pick(); param(kx, Ref.KI[prec], wide ? 6 : 5); ky = kx; }
    kx = Math.max(0, kx); ky = Math.max(0, ky);
    const rand = (n) => { for (let j = 0; j < n; j++) b.push(below(2)); };
    const ones = (n) => { for (let j = 0; j < n; j++) b.push(1); };
    if (r() < 0.5) {
      // A pair: x's class at its limit, y's over it, the fields and x's extra
      // part, all ones or random; in a split mode, after a valid first pair.
      const limX = maxBits + 4 - kx, limY = maxBits + 4 - ky;
      if (r() < 0.5) { b.push(1, 1); rand(2 * kx); }
      unary(limX - 1); unary(limY + below(3)); rand(kx + ky);
      if (r() < 0.5) ones(limX - 5); else rand(limX - 5);
    }
    for (let seg = below(3); seg-- > 0;) {
      const lim = maxBits + 4 - (r() < 0.5 ? kx : ky), v = below(4);
      if (v === 0) unary(lim - 3 + below(6));
      else if (v === 1) unary(below(8));
      else if (v === 2) ones(below(20));
      else for (let j = below(30); j-- > 0;) b.push(below(2));
    }
    put(0, 30 + below(40));
    while (b.length % 6) b.push(0);
    let s = '';
    for (let j = 0; j < b.length; j += 6) s += A[parseInt(b.slice(j, j + 6).join(''), 2)];
    for (let len = from; len <= s.length; len++) {
      const t = s.slice(0, len);
      agree(t);
      appendKeeps(t, r);
      strings++;
      if (run(Ref.decode, t).code === 'OUT_OF_RANGE') outOfRange++;
    }
  }
  ok(outOfRange > strings / 20, `only ${outOfRange} of ${strings} strings reach OUT_OF_RANGE`);
});
