// Every refusal rule of SPEC.md section 14, each with its code, on both
// codecs and through decode and decodeLine, plus the decompression bombs.
import { test, ok, bitsToB64 } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { GeotiniError } from '../src/error.js';

const codeOf = (fn, s) => {
  try {
    fn(s);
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
  refused(bitsToB64('1110 111 0101 000000 0'), 'UNSUPPORTED_VERSION', 'extended type 7');
  refused(bitsToB64('1110 000 0101 000001 0'), 'UNSUPPORTED_VERSION', 'option bit 6');
  refused(bitsToB64('1110 111'), 'UNSUPPORTED_VERSION', 'type 7 in a cut header');
  for (const p of ['0101', '0110', '0111']) refused(bitsToB64(`1110 000 ${p} 000000 0`), 'NON_CANONICAL', 'extended header for a short one');
  refused(bitsToB64('1110 000 0101 000100 0'), 'BAD_HEADER', 'M without Z');
  refused(bitsToB64('1110 000 1000 000000 0'), 'BAD_HEADER', 'precision 8 without wide');
  refused('4MFgMjBBSydNAh6svhh', 'CHECKSUM', 'checksum mismatch');
  refused('4MFgMjBB', 'TRUNCATED', 'checksum string under 9 characters');
  refused(bitsToB64('0010 00 1 1000'), 'EMPTY_CLOSED_PATH', 'closed LineString with no points');
  refused(bitsToB64('0100 00 0 1001 1000'), 'NON_CANONICAL', 'ring count 1 written as a count');
  refused(bitsToB64('0100 00 0 1001'), 'COUNT_TOO_LARGE', 'ring count 1 with no bits left for the ring');
  for (const m of ['10', '110', '1111']) refused(bitsToB64(`1110 001 0101 100000 ${m} 0 1000`), 'BAD_MODE', `split mode ${m} in a wide string`);
  refused(bitsToB64('10010 00 1010 0 1001 ' + '0'.repeat(49) + ' 0 1001 1 00011 0001 0010'), 'NON_CANONICAL', 'jump with neither top bit set');
  refused(bitsToB64('0010 00 0 1010 ' + '0'.repeat(49) + ' 00000000 00011 1 1 000 000'), 'NON_CANONICAL', 'Rice parameter in the long form');
  refused(bitsToB64('1110 001 0000 000000 00 0 1011 ' + '0'.repeat(15) + ' 01 00'), 'NON_CANONICAL', 'empty sparse mask');
  refused(bitsToB64('10100 ' + '1001 110 '.repeat(32) + '1000'), 'TOO_DEEP', '33 nested collections');
  refused(bitsToB64('10100 1001 111 0'), 'UNSUPPORTED_VERSION', 'collection member type 7');
  refused(bitsToB64('1110 001 1000 100000 00 0 1010 000000 000000 00000000 110100 001 1 ' + '0'.repeat(104)), 'OUT_OF_RANGE', 'wide value 2^53');
  refused(bitsToB64('1110 001 0000 000000 00 0 1010 ' + '0'.repeat(15) + ' 1 ' + '0'.repeat(35) + '1 1 ' + '1'.repeat(30) + '0'), 'OUT_OF_RANGE', 'ordinary value 2^32');
  refused(bitsToB64('0010 00 0 ' + '0'.repeat(24) + '1'), 'COUNT_TOO_LARGE', 'count with 24 leading zeros');
  refused(bitsToB64('0010 00 0 ' + '0'.repeat(20)), 'TRUNCATED', 'count cut inside its leading zeros');
});

test('decodeLine refuses other types with WRONG_TYPE, before checking the checksum', () => {
  for (const s of ['A', 'DZqSC6hPP', 'QQ', 'pA', '4MFgMjBBSydNAh6svhg', '4MFgMjBBSydNAh6svhh', bitsToB64('1110 000 0010 000010')]) {
    ok(codeOf(Fast.decodeLine, s) === 'WRONG_TYPE', `Fast ${s}: ${codeOf(Fast.decodeLine, s)}`);
    ok(codeOf(Ref.decodeLine, s) === 'WRONG_TYPE', `Ref ${s}: ${codeOf(Ref.decodeLine, s)}`);
  }
  for (const s of ['', 'I']) ok(codeOf(Fast.decodeLine, s) === 'TRUNCATED' && codeOf(Ref.decodeLine, s) === 'TRUNCATED', s);
  ok(codeOf(Fast.decodeLine, '8') === 'UNSUPPORTED_VERSION', 'reserved header');
});

test('every prefix of a valid string is refused as TRUNCATED or COUNT_TOO_LARGE', () => {
  const s = Fast.encode({ type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] }, 6);
  for (let cut = 1; cut < s.length; cut++) {
    const t = s.slice(0, cut), a = codeOf(Fast.decode, t), b = codeOf(Ref.decode, t);
    ok(a === b && (a === 'TRUNCATED' || a === 'COUNT_TOO_LARGE'), `cut ${cut}: ${a} / ${b}`);
  }
});

test('decompression bombs: a count of 134,217,719 in a few characters is refused at once', () => {
  const most = '0'.repeat(23) + '1' + '1'.repeat(26);
  const bombs = [
    '0010 00 0 ' + most, // LineString, delta
    '0010 10 0 ' + most, // LineString, slope-fold
    '0010 110 1 ' + most, // LineString, ortho
    '0100 00 0 ' + most, // Polygon rings
    '10010 00 ' + most, // MultiLineString lines
    '0110 00 ' + most, // MultiPolygon polygons
    '10100 ' + most, // GeometryCollection members
  ].map(bitsToB64);
  const t0 = performance.now();
  for (const b of bombs) {
    refused(b, 'COUNT_TOO_LARGE', 'bomb');
    ok(codeOf(Fast.decodeLine, b) === codeOf(Ref.decodeLine, b), 'bomb through decodeLine');
  }
  ok(performance.now() - t0 < 100, 'bombs took too long to refuse');
});
