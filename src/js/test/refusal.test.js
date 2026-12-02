// Every refusal rule of SPEC.md section 14, each with its code, on both
// codecs and through decode and decodeLine, plus the decompression bombs,
// the check required by the caller, and the decoder's own limit.
import { test, ok, bitsToB64 } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { GeotiniError } from '../src/error.js';

const codeOf = (fn, s, o) => {
  try {
    fn(s, o);
  } catch (e) {
    ok(e instanceof GeotiniError, `${s}: not a GeotiniError: ${e}`);
    return e.code;
  }
  return 'accepted';
};

function refused(str, code, why) {
  for (const [name, fn] of [['Fast.decode', Fast.decode], ['Ref.decode', Ref.decode]]) {
    const got = codeOf(fn, str);
    ok(got === code, `${name} ${why} (${str}): got ${got}, expected ${code}`);
  }
}
// The 17 bits of an extended header: 1110, type, precision, then wide,
// openRings, hasZ, hasM and the two bits that say which check follows.
const bin = (v, n) => v.toString(2).padStart(n, '0');
const ext = (type, prec, o = {}) => '1110' + bin(type, 3) + bin(prec, 4) + (o.wide ? 1 : 0) + (o.open ? 1 : 0) + (o.z ? 1 : 0) + (o.m ? 1 : 0) + bin(o.check || 0, 2);
const A = Ref.ALPHABET;
const sum = (s, kind) => { const c = Ref.crc32c(s), t = A[c >>> 26] + A[(c >>> 20) & 63]; return s + (kind === 1 ? t : t + A[(c >>> 14) & 63] + A[(c >>> 8) & 63] + A[(c >>> 2) & 63] + A[(c << 4) & 63]); };
const p5 = '0'.repeat(49); // a first position at precision 5, both codes 0

test('the refusal rules, each with its code', () => {
  refused('', 'TRUNCATED', 'empty string');
  refused('DZqSC6hP.', 'BAD_CHARACTER', '.');
  refused('DZqSC6hP+', 'BAD_CHARACTER', '+');
  refused('DZqSC6hP/', 'BAD_CHARACTER', '/');
  refused('DZqSC6hP=', 'BAD_CHARACTER', '= padding');
  refused('DZqSC6hPP ', 'BAD_CHARACTER', 'trailing space');
  refused('DZqSC6hPő', 'BAD_CHARACTER', 'non-ASCII');
  refused('A'.repeat(400) + 'é', 'BAD_CHARACTER', 'non-ASCII in a long string');
  refused('DZqSC6hP', 'TRUNCATED', 'cut Point');
  refused('DZqSC6hPPA', 'TRAILING_DATA', 'a character too many');
  refused('B', 'TRAILING_DATA', 'empty Point with a 1 in the padding');
  refused('AA', 'TRAILING_DATA', 'empty Point with a character too many');
  for (const c of '89-_') refused(c + 'A', 'UNSUPPORTED_VERSION', 'reserved 1111 header');
  for (const c of '123') refused(c + 'A', 'UNSUPPORTED_VERSION', 'reserved 1101xx header');
  // the extended header: all 17 bits are read before any is judged
  refused(bitsToB64('1110 111'), 'TRUNCATED', 'type 7 in a cut header');
  refused('4', 'TRUNCATED', 'one character of an extended header');
  refused(bitsToB64(ext(7, 5) + '0'), 'UNSUPPORTED_VERSION', 'extended type 7');
  refused(bitsToB64(ext(0, 5, { check: 3 }) + '0'), 'UNSUPPORTED_VERSION', 'check field 11');
  refused(bitsToB64(ext(0, 5, { m: 1 }) + '0101 0 0'), 'UNSUPPORTED_VERSION', 'M without Z');
  for (const p of [5, 6, 7]) refused(bitsToB64(ext(0, p) + '0'), 'NON_CANONICAL', 'extended header for a short one');
  refused(bitsToB64(ext(0, 8) + '0'), 'BAD_HEADER', 'precision 8 without wide');
  // the check, before anything else the header says
  refused(sum(bitsToB64(ext(7, 5, { check: 2 }) + '0'), 2), 'UNSUPPORTED_VERSION', 'type 7 under a check that holds');
  refused(bitsToB64(ext(7, 5, { check: 2 }) + '0') + 'AAAAAA', 'CHECKSUM', 'type 7 under a check that fails');
  refused(bitsToB64(ext(0, 8, { check: 1 }) + '0') + 'AA', 'CHECKSUM', 'precision 8 without wide under a short check that fails');
  refused(sum(bitsToB64(ext(0, 8, { check: 1 }) + '0'), 1), 'BAD_HEADER', 'precision 8 without wide under a short check that holds');
  refused(sum(bitsToB64(ext(0, 5, { check: 2 }) + '0'), 2).slice(0, 8), 'TRUNCATED', 'full check in a string under 9 characters');
  refused(sum(bitsToB64(ext(0, 5, { check: 1 }) + '0'), 1).slice(0, 4), 'TRUNCATED', 'short check in a string under 5 characters');
  // options the string doesn't need
  refused(bitsToB64(ext(1, 5, { open: 1 }) + '00 0 1000'), 'NON_CANONICAL', 'openRings on a LineString');
  refused(bitsToB64(ext(2, 5, { open: 1 }) + '00 0 1000'), 'NON_CANONICAL', 'openRings on a Polygon without an open ring');
  refused(bitsToB64(ext(0, 5, { wide: 1 }) + '1 000000 000000'), 'NON_CANONICAL', 'wide Point at (0, 0)');
  refused(bitsToB64(ext(0, 5, { z: 1 }) + '0101 0 0'), 'NON_CANONICAL', 'Z on an empty Point');
  for (const m of ['01', '10', '110', '1110', '1111']) {
    refused(bitsToB64('0010' + m + '0 1000'), 'NON_CANONICAL', `mode ${m} on an empty LineString`);
    refused(bitsToB64('0010' + m + '0 1001' + p5), 'NON_CANONICAL', `mode ${m} on a LineString of one point`);
  }
  refused(Ref.encode({ type: 'LineString', coordinates: [[1, 2], [3, 4], [1, 2]] }, { force: { open: true } }), 'NON_CANONICAL', 'an open line that ends on its first point');
  // paths, counts and values
  refused(bitsToB64('0010 00 1 1000'), 'EMPTY_CLOSED_PATH', 'closed LineString with no points');
  refused(bitsToB64('0100 00 0 1001 1000'), 'NON_CANONICAL', 'ring count 1 written as a count');
  refused(bitsToB64('0100 00 0 1001'), 'TRUNCATED', 'ring count 1 with no bits left for the ring');
  refused(bitsToB64('10010 00 1010 0 1001 ' + p5 + ' 0 1001 1 00011 0001 0010'), 'NON_CANONICAL', 'jump with neither top bit set');
  refused(bitsToB64('0010 00 0 1010 ' + p5 + ' 00000000 00011 1 1 000 000'), 'NON_CANONICAL', 'Rice parameter in the long form');
  refused(bitsToB64('0010 00 0 1010 ' + p5 + ' 00000000 11001 1 1'), 'NON_CANONICAL', 'Rice parameter -1 in the long form, in reach of the short one');
  refused(bitsToB64('0010 00 0 1010 ' + p5 + ' 00000000 11011 1 1'), 'OUT_OF_RANGE', 'long-form parameter code 27');
  refused(bitsToB64(ext(1, 0) + '00 0 1011 ' + '0'.repeat(15) + ' 01 00'), 'NON_CANONICAL', 'empty sparse mask');
  refused(bitsToB64('10100 ' + '1001 110 '.repeat(32) + '1000'), 'TOO_DEEP', '33 nested collections');
  refused(bitsToB64('10100 1001 111 0'), 'UNSUPPORTED_VERSION', 'collection member type 7');
  refused(bitsToB64(ext(1, 8, { wide: 1 }) + '00 0 1010 000000 000000 00000000 110100 001 1 ' + '0'.repeat(104)), 'OUT_OF_RANGE', 'wide value 2^53');
  refused(bitsToB64(ext(1, 0) + '00 0 1010 ' + '0'.repeat(15) + ' 1 ' + '0'.repeat(35) + '1 1 ' + '1'.repeat(30) + '0'), 'OUT_OF_RANGE', 'ordinary value 2^32');
  refused(bitsToB64('0010 00 0 ' + '0'.repeat(24) + '1'), 'COUNT_TOO_LARGE', 'count with 24 leading zeros');
  refused(bitsToB64('0010 00 0 ' + '0'.repeat(20)), 'TRUNCATED', 'count cut inside its leading zeros');
});

test('a split mode is valid in a wide string, and BAD_MODE is gone', () => {
  for (let mode = 0; mode <= 5; mode++) {
    const s = Ref.encode({ type: 'LineString', coordinates: [[400, 10], [400.001, 10.002], [400.003, 10.003], [400.004, 10.007]] }, { precision: 6, mode });
    ok(Ref.inspect(s).wide && codeOf(Fast.decode, s) === 'accepted' && codeOf(Ref.decode, s) === 'accepted', `mode ${mode} in a wide string`);
  }
});

test('decodeLine refuses other types with WRONG_TYPE, after the header and the check', () => {
  for (const s of ['A', 'DZqSC6hPP', 'QQ', 'pA', Fast.encode({ type: 'Point', coordinates: [1, 2] }, { checksum: true }), Fast.encode({ type: 'Polygon', coordinates: [] }, { checksum: 'short' })]) {
    ok(codeOf(Fast.decodeLine, s) === 'WRONG_TYPE', `Fast ${s}: ${codeOf(Fast.decodeLine, s)}`);
    ok(codeOf(Ref.decodeLine, s) === 'WRONG_TYPE', `Ref ${s}: ${codeOf(Ref.decodeLine, s)}`);
  }
  // a Point whose check fails is CHECKSUM, and one whose header is wrong gets the header's code
  const good = Fast.encode({ type: 'Point', coordinates: [1, 2] }, { checksum: true }), bad = good.slice(0, -6) + (good[good.length - 6] === 'A' ? 'B' : 'A') + good.slice(-5);
  ok(codeOf(Fast.decodeLine, bad) === 'CHECKSUM' && codeOf(Ref.decodeLine, bad) === 'CHECKSUM', 'a Point whose check fails');
  const p8 = bitsToB64(ext(0, 8) + '0');
  ok(codeOf(Fast.decodeLine, p8) === 'BAD_HEADER' && codeOf(Ref.decodeLine, p8) === 'BAD_HEADER', 'a Point with precision 8 and no wide');
  for (const s of ['', 'I']) ok(codeOf(Fast.decodeLine, s) === 'TRUNCATED' && codeOf(Ref.decodeLine, s) === 'TRUNCATED', s);
  ok(codeOf(Fast.decodeLine, '8') === 'UNSUPPORTED_VERSION', 'reserved header');
});

test('every prefix of a valid string is TRUNCATED', () => {
  const g = { type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] };
  for (const o of [6, 0, 9, { precision: 6, favor: 'size' }]) {
    const s = Fast.encode(g, o);
    for (let cut = 1; cut < s.length; cut++) {
      const t = s.slice(0, cut), a = codeOf(Fast.decode, t), b = codeOf(Ref.decode, t);
      ok(a === b && a === 'TRUNCATED', `cut ${cut} of ${s}: ${a} / ${b}`);
    }
  }
});

test('decompression bombs: a count of 134,217,719 in a few characters is refused at once, as a string cut short', () => {
  const most = '0'.repeat(23) + '1' + '1'.repeat(26);
  const bombs = [
    '0010 00 0 ' + most, // LineString, delta
    '0010 10 0 ' + most, // LineString, slope-fold
    '0010 110 1 ' + most, // LineString, ortho
    '0100 00 0 ' + most, // Polygon rings
    '10010 00 ' + most, // MultiLineString lines
    '0110 00 ' + most, // MultiPolygon polygons
    '10100 ' + most, // GeometryCollection members
    ext(1, 8, { wide: 1 }) + '110 0 ' + most, // wide LineString, ortho
  ].map(bitsToB64);
  const t0 = performance.now();
  for (const b of bombs) {
    refused(b, 'TRUNCATED', 'bomb');
    ok(codeOf(Fast.decodeLine, b) === codeOf(Ref.decodeLine, b), 'bomb through decodeLine');
  }
  ok(performance.now() - t0 < 100, 'bombs took too long to refuse');
});

// The bits that say a string has a check are in its header, which the check
// can't protect from becoming a header without one. A caller that only
// writes checked strings says so, and a string without a check is refused.
test('decode(str, { checksum: true }) refuses a string that carries no check', () => {
  const g = { type: 'LineString', coordinates: [[13.4, 52.5], [13.41, 52.51], [13.43, 52.5]] };
  const plain = Fast.encode(g), full = Fast.encode(g, { checksum: true }), short = Fast.encode(g, { checksum: 'short' });
  for (const [name, mod] of [['Fast', Fast], ['Ref', Ref]]) {
    for (const s of [full, short]) {
      ok(codeOf(mod.decode, s, { checksum: true }) === 'accepted' && codeOf(mod.decodeLine, s, { checksum: true }) === 'accepted', `${name}: ${s} has a check`);
      ok(codeOf(mod.decode, s, {}) === 'accepted' && codeOf(mod.decode, s, undefined) === 'accepted', `${name}: no requirement`);
    }
    ok(codeOf(mod.decode, plain, { checksum: true }) === 'CHECKSUM' && codeOf(mod.decodeLine, plain, { checksum: true }) === 'CHECKSUM', `${name}: a string without a check, when one is required`);
    ok(codeOf(mod.decode, 'A', { checksum: true }) === 'CHECKSUM', `${name}: the shortest string`);
    ok(codeOf(mod.decodeLine, 'A', { checksum: true }) === 'CHECKSUM', `${name}: a missing check comes before the wrong type`);
    for (const t of ['8A', '_A', '1A', '3A']) ok(codeOf(mod.decode, t, { checksum: true }) === 'UNSUPPORTED_VERSION' && codeOf(mod.decodeLine, t, { checksum: true }) === 'UNSUPPORTED_VERSION', `${name}: the reserved header of ${t} comes before a missing check`);
    ok(codeOf(mod.decode, bitsToB64(ext(0, 8, { wide: 1 }) + '0'), { checksum: true }) === 'CHECKSUM', `${name}: an extended header without a check`);
    // the two characters swapped at the front of a checked string: a short header, no check
    const swapped = full[1] + full[0] + full.slice(2);
    if (codeOf(mod.decode, swapped) === 'accepted') ok(codeOf(mod.decode, swapped, { checksum: true }) === 'CHECKSUM', `${name}: a swap that drops the check`);
  }
  // of every string one swap of neighbours away from a checked string, none decodes when the check is required
  let slipped = 0, caught = 0;
  for (const s of [full, short, Fast.encode({ type: 'Point', coordinates: [16.37, 48.2] }, { checksum: true }), Fast.encode({ type: 'Point', coordinates: [16.37, 48.2] }, { precision: 6, checksum: 'short' })]) {
    for (let i = 0; i + 1 < s.length; i++) {
      if (s[i] === s[i + 1]) continue;
      const t = s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2);
      if (codeOf(Fast.decode, t) === 'accepted') slipped++;
      ok(codeOf(Fast.decode, t, { checksum: true }) !== 'accepted' || codeOf(Fast.decode, t) === 'accepted' && Ref.inspect(t).checksum !== false, `${t} decodes although a check is required and it has none`);
      if (codeOf(Fast.decode, t, { checksum: true }) !== 'accepted') caught++;
    }
  }
  ok(caught > 50, `${caught} swaps refused, ${slipped} decode without the requirement`);
});

// The fast decoder keeps bit positions in 32-bit integers, so it takes
// strings of up to 2^28 characters and refuses longer ones with the code
// for a decoder's own limits. The length is checked before anything is read.
test('a string longer than this decoder takes is LIMIT_EXCEEDED', () => {
  let long;
  try { long = 'A'.repeat(2 ** 28 + 1); } catch { return; } // a runtime that can't hold it can't be handed it either
  ok(codeOf(Fast.decode, long) === 'LIMIT_EXCEEDED', 'decode');
  ok(codeOf(Fast.decodeLine, long) === 'LIMIT_EXCEEDED', 'decodeLine');
  // the reference decoder has the same limit; it used to throw a RangeError from 23 million characters on
  ok(codeOf(Ref.decode, long) === 'LIMIT_EXCEEDED', 'Ref.decode');
  ok(codeOf(Ref.decodeLine, long) === 'LIMIT_EXCEEDED', 'Ref.decodeLine');
});
