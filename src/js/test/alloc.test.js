// Counts that pass the bounds rule but whose data is refused right after
// them. SPEC.md section 15 checks every count against the bits left, but a
// string can pass it at every level at once: 32 nested collections of 1.5
// million members each fit in a megabyte, and so does a path of 24 million
// points. A decoder that sized an array from each count took hundreds of
// megabytes before it read the first member; these check it stays small.
//
// Since the decoders count what a string holds against maxPositions, most of
// these strings are refused with LIMIT_EXCEEDED at the count itself. The
// allocation rule is what's left for a caller that lifts the cap, so it's
// tested with maxPositions: Infinity, and the cap in a test of its own.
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
// The same after a position with Z, and with Z and M: each is one more
// sized number, 6 zero bits.
const FAIL_Z = '0'.repeat(6) + FAIL, FAIL_ZM = '0'.repeat(12) + FAIL;
// The headers of a LineString at precision 5 with Z, and with Z and M, both
// at precision 5 and without a predictor, then mode 0 and an open path.
const LINE_Z = '1110 001 0101 001000 0101 0 00 0', LINE_ZM = '1110 001 0101 001100 0101 0 0101 0 00 0';

// Each case: a name, the code it's refused with when positions aren't capped,
// the string, and the most bytes a character of it may cost a decoder (2
// when nothing is said: the arrays stay at their caps).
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
    ['MultiPolygon at the exact-size limits', 'NON_CANONICAL', make((b) => { b.put('0110 00'); b.container(33); b.put('0'); b.container(); b.path(false, 0.49); b.put(FAIL); }), 27],
    // A path is sized exactly when its values fit the bits left, one bit a
    // value: a position with Z is 3 values and with Z and M 4, so their
    // limits are a third and a quarter of the bits. The rule was 2 points
    // per bit whatever a position held, and these two "past" strings then
    // reserved 16 and 12 MB at 1,000,000 characters (twice that where a
    // position is stored in the array itself).
    ['path with Z just under its exact-size limit', 'NON_CANONICAL', make((b) => { b.put(LINE_Z); b.path(false, 0.333); b.put(FAIL_Z); }), 17],
    ['path with Z past its exact-size limit', 'NON_CANONICAL', make((b) => { b.put(LINE_Z); b.path(false, 0.34); b.put(FAIL_Z); })],
    ['path with Z and M just under its exact-size limit', 'NON_CANONICAL', make((b) => { b.put(LINE_ZM); b.path(false, 0.249); b.put(FAIL_ZM); }), 13],
    ['path with Z and M past its exact-size limit', 'NON_CANONICAL', make((b) => { b.put(LINE_ZM); b.path(false, 0.26); b.put(FAIL_ZM); })],
    ['32 collections', 'UNSUPPORTED_VERSION', make((b) => { b.put('10100'); b.container(); for (let i = 0; i < 31; i++) { b.put('110'); b.container(); } b.put('111'); })],
    ['32 collections, MultiPolygon', 'NON_CANONICAL', make((b) => {
      b.put('10100'); b.container();
      for (let i = 0; i < 31; i++) { b.put('110'); b.container(); }
      b.put('101 00'); b.container(); b.put('0'); b.container(); b.path(); b.put(FAIL);
    })],
  ];
}

// Memory in use, as [heap, resident], or null where the runtime doesn't say.
const usage = () => {
  const m = globalThis.process?.memoryUsage?.();
  return m ? [m.heapUsed, m.rss] : null;
};
// What a call that's refused costs: its code, its time, and how much memory
// was in use when it threw over what was before it began. The second reading
// is taken in the catch, before anything is collected: an array sized from a
// count is garbage as soon as the string is refused, and a reading after a
// collection doesn't see it. The first is taken after a collection where
// the runtime lets a script ask (Bun, and Node or Deno with --expose-gc), so
// that the garbage of building the strings isn't counted.
function refusal(fn) {
  globalThis.Bun?.gc(true);
  globalThis.gc?.();
  const m0 = usage(), t0 = performance.now();
  let code = 'accepted', m1 = null;
  try { fn(); } catch (e) { m1 = usage(); code = e.code; }
  return { code, took: performance.now() - t0, grew: m0 && m1 ? Math.max(m1[0] - m0[0], m1[1] - m0[1]) : 0 };
}
const MB = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;

const NO_CAP = { maxPositions: Infinity };

test('counts at the bounds rule with nothing behind them: little memory, refused at once', () => {
  for (const chars of [100_000, 1_000_000]) {
    for (const [name, code, s, most = 2] of adversarial(chars)) {
      ok(s.length === chars, `${name}: ${s.length} characters`);
      const fns = [['decode', Fast.decode]];
      if (name.includes('path')) fns.push(['decodeLine', Fast.decodeLine]);
      for (const [fname, fn] of fns) {
        const r = refusal(() => fn(s, NO_CAP));
        ok(r.code === code, `${fname} ${name} (${chars}): got ${r.code}, expected ${code}`);
        ok(r.took < 100, `${fname} ${name} (${chars}): ${r.took.toFixed(1)} ms`);
        // Before the first fix: 190 MB for the path and 380 MB for the
        // collections at 1,000,000 characters, on Node, Bun and Deno. Now
        // 2 MB, and 13 to 26 MB at the exact-size limits.
        ok(r.grew < 2e6 + most * chars, `${fname} ${name} (${chars}): memory grew ${MB(r.grew)}`);
      }
      // The reference decoder reads its bits from the string as it goes.
      // When it unpacked them into an array first, every string of
      // 1,000,000 characters cost it 104 MB before the header was read.
      const r = refusal(() => Ref.decode(s, NO_CAP));
      ok(r.code === code, `Ref.decode ${name} (${chars}): got ${r.code}, expected ${code}`);
      ok(r.grew < 2e6 + 2 * chars, `Ref.decode ${name} (${chars}): memory grew ${MB(r.grew)}`);
    }
  }
});

test('the same strings as they come, with the default maxPositions: refused at the count, with nothing reserved', () => {
  for (const chars of [100_000, 1_000_000]) {
    let over = 0;
    for (const [name, code, s, most = 2] of adversarial(chars)) {
      // The reference decoder counts in the plainest way there is, so it
      // says which of the two codes a string gets.
      const want = refusal(() => Ref.decode(s)).code;
      ok(want === code || want === 'LIMIT_EXCEEDED', `${name} (${chars}): the reference decoder says ${want}`);
      if (want === 'LIMIT_EXCEEDED') over++;
      const fns = [['decode', Fast.decode], ['canonical', Fast.canonical]];
      if (name.includes('path')) fns.push(['decodeLine', Fast.decodeLine]);
      for (const [fname, fn] of fns) {
        const r = refusal(() => fn(s));
        ok(r.code === want, `${fname} ${name} (${chars}): got ${r.code}, expected ${want}`);
        ok(r.took < 100, `${fname} ${name} (${chars}): ${r.took.toFixed(1)} ms`);
        ok(r.grew < 2e6 + (want === code ? most : 2) * chars, `${fname} ${name} (${chars}): memory grew ${MB(r.grew)}`);
      }
    }
    // At 1,000,000 characters every path is over 2^20 positions. At 100,000
    // the split path and the paths at an exact-size limit stay under it.
    ok(over === (chars === 100_000 ? 5 : 11), `${chars} characters: ${over} strings over the cap`);
  }
});

test('the reference decoder: a long string with a check costs no second copy of it', () => {
  const chars = 1_000_000, A = Ref.ALPHABET, body = '4KE' + 'A'.repeat(chars - 9), c = Ref.crc32c(body);
  const s = body + A[c >>> 26] + A[(c >>> 20) & 63] + A[(c >>> 14) & 63] + A[(c >>> 8) & 63] + A[(c >>> 2) & 63] + A[(c << 4) & 63];
  const r = refusal(() => Ref.decode(s));
  ok(r.code === 'TRAILING_DATA', `got ${r.code}`);
  ok(r.grew < 2e6 + 2 * chars, `memory grew ${MB(r.grew)}`);
  ok(Ref.crc32c(s, chars - 6) === c && Ref.crc32c('123456789') === 0xe3069283, 'crc32c of a prefix');
});
