// Counts that pass the bounds rule but whose data is refused right after
// them. SPEC.md section 15 checks every count against the bits left, but a
// string can pass it at every level at once: 32 nested collections of 1.5
// million members each fit in a megabyte, and so does a path of 24 million
// points. A decoder that sized an array from each count took hundreds of
// megabytes before it read the first member; these check it stays small.
import { test, ok, bitsToB64 } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

// Exp-Golomb of order 3: z zeros, then count + 8 in z + 4 bits.
const eg3 = (n) => { const b = (n + 8).toString(2); return '0'.repeat(b.length - 4) + b; };

// Bits of a string `chars` characters long, every count the largest the
// bounds rule lets through at that point, and 1 bits after the last field.
function builder(chars) {
  const total = chars * 6;
  let bits = '';
  const left = (c) => total - bits.length - c.length;
  return {
    put(s) { bits += s.replace(/ /g, ''); },
    // per: bits left per part; 4 is the bounds rule.
    container(per = 4) {
      for (let n = total >> 2; ;) { const c = eg3(n), lim = Math.floor(left(c) / per); if (n <= lim) { bits += c; return; } n = lim; }
    },
    // perBit: points per bit left; 4 is the bounds rule in a paired mode.
    path(split, perBit = 4) {
      for (let n = 4 * total; ;) { const c = eg3(n), l = left(c), lim = split ? l + 1 : Math.floor(perBit * l) + 1; if (n <= lim) { bits += c; return; } n = lim; }
    },
    text: () => bitsToB64(bits + '1'.repeat(total - bits.length)),
  };
}

// After a path's count: the first position of a p5 string (all zero bits),
// then a block parameter in the long form the short one could write.
const FAIL = '0'.repeat(49) + '00000000 00011';

export function adversarial(chars) {
  const make = (f) => { const b = builder(chars); f(b); return b.text(); };
  return [
    ['path', 'NON_CANONICAL', make((b) => { b.put('0010 00 0'); b.path(); b.put(FAIL); })],
    ['split path', 'NON_CANONICAL', make((b) => { b.put('0010 10 0'); b.path(true); b.put(FAIL); })],
    ['wide path with Z', 'NON_CANONICAL', make((b) => { b.put('1110 001 0101 101000 0101 0 00 0'); b.path(); b.put('0'.repeat(18) + '00000000 000011'); })],
    ['MultiLineString', 'NON_CANONICAL', make((b) => { b.put('10010 00'); b.container(); b.put('0'); b.path(); b.put(FAIL); })],
    ['MultiPolygon', 'NON_CANONICAL', make((b) => { b.put('0110 00'); b.container(); b.put('0'); b.container(); b.path(); b.put(FAIL); })],
    // Just under the most the decoder sizes exactly: one part per 32 bits
    // left, one point per 2 bits left.
    ['MultiPolygon at the exact-size limits', 'NON_CANONICAL', make((b) => { b.put('0110 00'); b.container(33); b.put('0'); b.container(); b.path(false, 0.49); b.put(FAIL); })],
    ['32 collections', 'UNSUPPORTED_VERSION', make((b) => { b.put('10100'); b.container(); for (let i = 0; i < 31; i++) { b.put('110'); b.container(); } b.put('111'); })],
    ['32 collections, MultiPolygon', 'NON_CANONICAL', make((b) => {
      b.put('10100'); b.container();
      for (let i = 0; i < 31; i++) { b.put('110'); b.container(); }
      b.put('101 00'); b.container(); b.put('0'); b.container(); b.path(); b.put(FAIL);
    })],
  ];
}

// Collect the garbage of building the strings first where the runtime lets
// a script ask (Bun, and Node or Deno with --expose-gc), so it isn't counted.
const memory = () => {
  globalThis.Bun?.gc(true);
  globalThis.gc?.();
  const m = globalThis.process?.memoryUsage?.();
  return m ? [m.heapUsed, m.rss] : null;
};

test('counts at the bounds rule with nothing behind them: little memory, refused at once', () => {
  for (const chars of [100_000, 1_000_000]) {
    for (const [name, code, s] of adversarial(chars)) {
      ok(s.length === chars, `${name}: ${s.length} characters`);
      const fns = [['decode', Fast.decode]];
      if (name.includes('path')) fns.push(['decodeLine', Fast.decodeLine]);
      for (const [fname, fn] of fns) {
        const m0 = memory(), t0 = performance.now();
        let got = 'accepted';
        try { fn(s); } catch (e) { got = e.code; }
        const took = performance.now() - t0, m1 = memory();
        ok(got === code, `${fname} ${name} (${chars}): got ${got}, expected ${code}`);
        ok(took < 100, `${fname} ${name} (${chars}): ${took.toFixed(1)} ms`);
        // Before the fix: 190 MB for the path and 380 MB for the
        // collections at 1,000,000 characters, on Node, Bun and Deno. Now
        // 2 MB, and 26 MB at the exact-size limits.
        if (m0 && m1) {
          const grew = Math.max(m1[0] - m0[0], m1[1] - m0[1]);
          ok(grew < 2e6 + 40 * chars, `${fname} ${name} (${chars}): memory grew ${(grew / 1e6).toFixed(1)} MB`);
        }
      }
      // The reference decoder reads its bits from the string as it goes.
      // When it unpacked them into an array first, every string of
      // 1,000,000 characters cost it 104 MB before the header was read.
      const m0 = memory();
      let got = 'accepted';
      try { Ref.decode(s); } catch (e) { got = e.code; }
      const m1 = memory();
      ok(got === code, `Ref.decode ${name} (${chars}): got ${got}, expected ${code}`);
      if (m0 && m1) {
        const grew = Math.max(m1[0] - m0[0], m1[1] - m0[1]);
        ok(grew < 2e6 + 40 * chars, `Ref.decode ${name} (${chars}): memory grew ${(grew / 1e6).toFixed(1)} MB`);
      }
    }
  }
});

test('the reference decoder: a long string with a check costs no second copy of it', () => {
  const chars = 1_000_000, A = Ref.ALPHABET, body = '4KE' + 'A'.repeat(chars - 9), c = Ref.crc32c(body);
  const s = body + A[c >>> 26] + A[(c >>> 20) & 63] + A[(c >>> 14) & 63] + A[(c >>> 8) & 63] + A[(c >>> 2) & 63] + A[(c << 4) & 63];
  const m0 = memory();
  let got = 'accepted';
  try { Ref.decode(s); } catch (e) { got = e.code; }
  const m1 = memory();
  ok(got === 'TRAILING_DATA', `got ${got}`);
  if (m0 && m1) {
    const grew = Math.max(m1[0] - m0[0], m1[1] - m0[1]);
    ok(grew < 2e6 + 40 * chars, `memory grew ${(grew / 1e6).toFixed(1)} MB`);
  }
  ok(Ref.crc32c(s, chars - 6) === c && Ref.crc32c('123456789') === 0xe3069283, 'crc32c of a prefix');
});
