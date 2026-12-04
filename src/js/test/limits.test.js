// A decoder's own limits (SPEC.md section 14): maxLength, the most
// characters a string may have, and maxPositions, the most it may put in the
// result. Both codecs take them on decode, decodeLine and canonical, refuse
// with LIMIT_EXCEEDED, and have the same defaults: 2^24 characters and 2^20
// positions and parts.
import { readFileSync } from 'node:fs';
import { test, ok, exact, throws, bitsToB64, counts } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { corpus, lines } from './corpus.js';

const codeOf = (fn, s, o) => {
  try { fn(s, o); return 'accepted'; } catch (e) { if (!e.code) throw e; return e.code; }
};
const LX = 'LIMIT_EXCEEDED';
// Exp-Golomb of order 3: z zeros, then count + 8 in z + 4 bits.
const eg3 = (n) => { const b = (n + 8).toString(2); return '0'.repeat(b.length - 4) + b; };

const APIS = [['Fast', Fast], ['Ref', Ref]];

test('maxLength and maxPositions must be integers from 0 up or Infinity, on both codecs', () => {
  const s = Fast.encode({ type: 'LineString', coordinates: [[1, 2], [3, 4]] });
  for (const [name, api] of APIS) {
    for (const key of ['maxLength', 'maxPositions']) {
      for (const bad of [-1, 1.5, NaN, -Infinity, '10', true, {}, [], 10n]) {
        for (const fn of ['decode', 'decodeLine', 'canonical']) throws(() => api[fn](s, { [key]: bad }), (e) => e instanceof RangeError && !e.code, `${name}.${fn} ${key}: ${String(bad)}`);
        if (api === Ref) throws(() => api.inspect(s, { [key]: bad }), (e) => e instanceof RangeError && !e.code, `Ref.inspect ${key}: ${String(bad)}`);
      }
      // left out, undefined and null are the default; Infinity and a number past 2^53 are no cap
      for (const good of [undefined, null, Infinity, 1e300, 2 ** 31, 2 ** 32 + 1, 1000]) {
        exact(api.decode(s, { [key]: good }), api.decode(s), `${name}.decode ${key}: ${good}`);
        exact(api.decodeLine(s, { [key]: good }), api.decodeLine(s), `${name}.decodeLine ${key}: ${good}`);
        ok(api.canonical(s, { [key]: good }) === api.canonical(s), `${name}.canonical ${key}: ${good}`);
      }
    }
    // a string that isn't one is a TypeError before the options are looked at
    throws(() => api.decode(5, { maxLength: -1 }), (e) => e instanceof TypeError, `${name}.decode(5)`);
  }
});

test('maxLength: a longer string is LIMIT_EXCEEDED before anything of it is read', () => {
  const g = { type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] };
  for (const [name, api] of APIS) {
    for (const opts of [5, { precision: 7, checksum: true }, { precision: 9 }]) {
      const s = Fast.encode(g, opts), n = s.length;
      for (const fn of ['decode', 'decodeLine', 'canonical']) {
        ok(codeOf(api[fn], s, { maxLength: n }) === 'accepted', `${name}.${fn} at its length`);
        ok(codeOf(api[fn], s, { maxLength: n - 1 }) === LX, `${name}.${fn} one under its length`);
        ok(codeOf(api[fn], s, { maxLength: 0 }) === LX, `${name}.${fn} maxLength 0`);
        // whatever it holds: characters outside the alphabet, a wrong type, a missing check
        ok(codeOf(api[fn], '!'.repeat(n), { maxLength: n - 1 }) === LX, `${name}.${fn} bad characters`);
        ok(codeOf(api[fn], '!'.repeat(n), { maxLength: n }) === 'BAD_CHARACTER', `${name}.${fn} bad characters at the length`);
        ok(codeOf(api[fn], s, { maxLength: n - 1, checksum: true }) === LX, `${name}.${fn} with a check required`);
        // the empty string is TRUNCATED at any limit
        ok(codeOf(api[fn], '', { maxLength: 0 }) === 'TRUNCATED', `${name}.${fn} empty`);
      }
    }
  }
});

test('the default maxLength is 2^24 characters, and 2^28 holds whatever the caller allows', () => {
  // A valid Point, then padding that makes it TRAILING_DATA: what a string
  // of this length gets when its length is allowed.
  const point = Fast.encode({ type: 'Point', coordinates: [1, 2] });
  const at = point + 'A'.repeat(2 ** 24 - point.length), over = at + 'A';
  for (const [name, api] of APIS) {
    for (const fn of ['decode', 'decodeLine', 'canonical']) {
      const judged = fn === 'decodeLine' ? 'WRONG_TYPE' : 'TRAILING_DATA';
      ok(codeOf(api[fn], at) === judged, `${name}.${fn} at 2^24: ${codeOf(api[fn], at)}`);
      ok(codeOf(api[fn], over) === LX, `${name}.${fn} at 2^24 + 1: ${codeOf(api[fn], over)}`);
      ok(codeOf(api[fn], over, { maxLength: 2 ** 24 + 1 }) === judged, `${name}.${fn} at 2^24 + 1, allowed`);
      ok(codeOf(api[fn], over, { maxLength: Infinity }) === judged, `${name}.${fn} at 2^24 + 1, no cap`);
    }
  }
  let long;
  try { long = 'A'.repeat(2 ** 28 + 1); } catch { return; } // a runtime that can't hold it can't be handed it either
  for (const [name, api] of APIS) {
    for (const fn of ['decode', 'decodeLine', 'canonical']) {
      for (const o of [undefined, { maxLength: Infinity }, { maxLength: 2 ** 30, maxPositions: Infinity }]) ok(codeOf(api[fn], long, o) === LX, `${name}.${fn} past 2^28`);
    }
  }
});

// A JavaScript string counts UTF-16 units, Python code points, and Rust,
// C and SQL count bytes. maxLength is in UTF-8 bytes everywhere (SPEC.md
// section 14), so a string with a character outside ASCII, which is
// BAD_CHARACTER at any length it's allowed, is LIMIT_EXCEEDED when its
// bytes are more than the limit: the same code in every implementation.
test('maxLength counts the UTF-8 bytes of a string, so a character outside ASCII can put it over', () => {
  const pt = Fast.encode({ type: 'Point', coordinates: [13.40495, 52.52001] });
  // [string, its UTF-8 bytes]: a lone surrogate counts as the 3 bytes of U+FFFD
  const cases = [['é', 2], ['\u{1F600}', 4], [pt + 'é', pt.length + 2], ['ő' + pt, pt.length + 2], ['\ud800', 3], ['\udc00' + pt, pt.length + 3], ['€!', 4]];
  for (const [name, api] of APIS) {
    const fns = ['decode', 'decodeLine', 'canonical', 'toValue', ...(api === Ref ? ['inspect'] : [])];
    for (const [s, bytes] of cases) {
      for (const fn of fns) {
        ok(codeOf(api[fn], s, { maxLength: bytes - 1 }) === LX, `${name}.${fn}(${JSON.stringify(s)}) at maxLength ${bytes - 1}: ${codeOf(api[fn], s, { maxLength: bytes - 1 })}`);
        ok(codeOf(api[fn], s, { maxLength: bytes }) === 'BAD_CHARACTER', `${name}.${fn}(${JSON.stringify(s)}) at maxLength ${bytes}: ${codeOf(api[fn], s, { maxLength: bytes })}`);
        ok(codeOf(api[fn], s, { maxLength: bytes, checksum: true }) === 'BAD_CHARACTER', `${name}.${fn}(${JSON.stringify(s)}) with a check required`);
      }
      ok(codeOf(api.decode, s) === 'BAD_CHARACTER' && codeOf(api.decodeLine, s) === 'BAD_CHARACTER', `${name}: ${JSON.stringify(s)} without options`);
    }
  }
  // The default maxLength counts bytes too: 2^23 + 1 characters of 2 bytes
  // each are fewer than 2^24 characters and more than 2^24 bytes.
  const wide = 'é'.repeat(2 ** 23 + 1);
  for (const [name, api] of APIS) {
    for (const fn of ['decode', 'decodeLine', 'canonical', 'toValue']) {
      ok(codeOf(api[fn], wide) === LX, `${name}.${fn} of 2^24 + 2 bytes in 2^23 + 1 characters: ${codeOf(api[fn], wide)}`);
      ok(codeOf(api[fn], wide, { maxLength: 2 ** 24 + 2 }) === 'BAD_CHARACTER', `${name}.${fn} of the same at its bytes`);
    }
  }
});

test('maxPositions counts every position, path, polygon and geometry: at the count a string decodes, one under it is LIMIT_EXCEEDED', () => {
  const geometries = [
    { type: 'Point', coordinates: [] },
    { type: 'Point', coordinates: [1, 2] },
    { type: 'Point', coordinates: [1, 2, 3] },
    { type: 'LineString', coordinates: [] },
    { type: 'LineString', coordinates: [[1, 2]] },
    { type: 'LineString', coordinates: [[1, 2], [3, 4], [1, 2]] },
    { type: 'MultiPoint', coordinates: [] },
    { type: 'MultiPoint', coordinates: [[1, 2], [1, 2], [1, 2]] },
    { type: 'Polygon', coordinates: [] },
    { type: 'Polygon', coordinates: [[]] },
    { type: 'Polygon', coordinates: [[], []] },
    { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.1, 0.1], [0.2, 0.1], [0.2, 0.2]], []] },
    { type: 'MultiLineString', coordinates: [] },
    { type: 'MultiLineString', coordinates: [[], [[1, 2]], [[1, 2], [3, 4]], []] },
    { type: 'MultiPolygon', coordinates: [] },
    { type: 'MultiPolygon', coordinates: [[], [[]], [[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [6, 5], [6, 6], [5, 5]], [[5.1, 5.1], [5.2, 5.1], [5.2, 5.2], [5.1, 5.1]]]] },
    { type: 'GeometryCollection', geometries: [] },
    { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [] }, { type: 'Point', coordinates: [1, 2] }, { type: 'GeometryCollection', geometries: [{ type: 'GeometryCollection', geometries: [] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] }, { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] }] },
  ];
  const expected = [1, 2, 2, 2, 3, 5, 2, 5, 2, 3, 4, 12, 1, 8, 1, 21, 1, 17];
  const cases = geometries.map((geometry, i) => ({ name: `${geometry.type} ${i}`, geometry, options: 5, want: expected[i] }));
  for (const c of corpus()) cases.push({ name: c.name, geometry: c.geometry, options: { precision: c.precision, ...c.options } });
  let checked = 0;
  for (const { name, geometry, options, want } of cases) {
    for (const favor of [undefined, 'size']) {
      const s = Fast.encode(geometry, typeof options === 'object' ? { ...options, favor } : { precision: options, favor });
      const g = Fast.decode(s, { maxPositions: Infinity }), n = counts(g);
      if (want !== undefined) ok(n === want, `${name}: counts ${n}, expected ${want}`);
      for (const [api, mod] of APIS) {
        exact(mod.decode(s, { maxPositions: n }), g, `${api}.decode ${name} at its count ${n}`);
        ok(mod.canonical(s, { maxPositions: n }) === mod.canonical(s, { maxPositions: Infinity }), `${api}.canonical ${name} at its count`);
        for (const under of [n - 1, n >> 1, 0]) {
          if (under < 0 || under === n) continue;
          ok(codeOf(mod.decode, s, { maxPositions: under }) === LX, `${api}.decode ${name}: ${under} of ${n} allowed, got ${codeOf(mod.decode, s, { maxPositions: under })}`);
          ok(codeOf(mod.canonical, s, { maxPositions: under }) === LX, `${api}.canonical ${name}: ${under} of ${n} allowed`);
        }
        if (g.type === 'LineString') {
          // a line counts the same through decodeLine: a geometry, a path, its positions
          ok(mod.decodeLine(s, { maxPositions: n }).length === g.coordinates.length, `${api}.decodeLine ${name} at its count`);
          ok(codeOf(mod.decodeLine, s, { maxPositions: n - 1 }) === LX, `${api}.decodeLine ${name} one under its count`);
        }
      }
      checked++;
    }
  }
  for (const l of lines()) {
    const s = Fast.encodeLine(l.points, l.precision), n = 2 + Fast.decodeLine(s, { maxPositions: Infinity }).length;
    for (const [api, mod] of APIS) {
      exact(mod.decodeLine(s, { maxPositions: n }), Fast.decodeLine(s, { maxPositions: Infinity }), `${api}.decodeLine ${l.name}`);
      ok(codeOf(mod.decodeLine, s, { maxPositions: n - 1 }) === LX && codeOf(mod.decode, s, { maxPositions: n - 1 }) === LX, `${api} ${l.name} one under its count`);
    }
    checked++;
  }
  ok(checked > 100, `${checked} strings`);
});

test('where the count falls among the other refusals', () => {
  const both = (bits, options, code, what) => {
    const s = bitsToB64(bits);
    for (const [name, api] of APIS) {
      const got = codeOf(api.decode, s, options);
      ok(got === code, `${name}.decode ${what} (${s}, ${JSON.stringify(options)}): got ${got}, expected ${code}`);
    }
    return s;
  };
  const cap = (n) => ({ maxPositions: n });
  // A path's count is judged by the bounds rule first: a count that the
  // string can't hold is TRUNCATED at any cap.
  both('0010 00 0' + eg3(1000), cap(10), 'TRUNCATED', 'a count past the bounds rule');
  both('0010 00 0' + eg3(1000), cap(0), LX, 'the same with nothing allowed: the geometry counts first');
  // Then it counts, before any position is read: what follows it doesn't matter.
  // Here: a first position, then a block parameter in a form that isn't the shortest.
  const rest = '0'.repeat(49) + '00000000 00011' + '1'.repeat(250), junk = '0010 00 0' + eg3(1000) + rest;
  const uncapped = codeOf(Ref.decode, bitsToB64(junk), cap(Infinity));
  ok(uncapped !== 'accepted' && uncapped !== LX && uncapped !== 'TRUNCATED', `the string behind the count is refused for itself: ${uncapped}`);
  both(junk, cap(1001), LX, '1,000 positions, a path and a geometry at 1,001');
  both(junk, cap(1002), uncapped, 'the same at 1,002');
  // A closed path adds its first position at the end: one more.
  const closed = '0010 00 1' + eg3(1000) + rest;
  both(closed, cap(1002), LX, 'a closed path of 1,000 coded points at 1,002');
  both(closed, cap(1003), uncapped, 'the same at 1,003');
  // A path counts when its count has been read and judged, so what's wrong
  // with the count itself comes first.
  both('0010 00 1' + eg3(0), cap(1), 'EMPTY_CLOSED_PATH', 'a closed path of no points, before the path counts');
  both('0010 00 1' + eg3(0), cap(0), LX, 'the same with nothing allowed: the geometry counts first');
  both('0010 00 0' + '0'.repeat(24) + '1'.repeat(30), cap(1), 'COUNT_TOO_LARGE', 'a count with 24 leading zeros, before the path counts');
  both('0010 00 0' + eg3(0), cap(1), LX, 'an empty line counts 2: the geometry and the path');
  both('0010 00 0' + eg3(0), cap(2), 'accepted', 'the same at 2');
  // A polygon counts one where it begins, before its ring count is read.
  both('0100 00 0' + eg3(1) + '1111 1111', cap(2), 'NON_CANONICAL', 'a ring count of 1');
  both('0100 00 0' + eg3(1) + '1111 1111', cap(1), LX, 'the same when the polygon is one too many');
  both('0100 00 0' + eg3(9), cap(2), 'TRUNCATED', 'a ring count past the bounds rule');
  // A member of a collection counts one after its type is read and judged.
  both('10100' + eg3(1) + '111 000000', cap(1), 'UNSUPPORTED_VERSION', 'a member of type 7');
  both('10100' + eg3(1) + '111 000000', cap(0), LX, 'the same when the collection is one too many');
  both('10100' + eg3(1) + '000 0', cap(1), LX, 'a member that is one too many');
  both('10100' + eg3(1) + '000 0', cap(2), 'accepted', 'the same when it fits');
  // A collection counts before its depth is judged.
  const deep = '10100' + (eg3(1) + '110').repeat(32) + eg3(0);
  both(deep, cap(33), 'TOO_DEEP', '33 nested collections');
  both(deep, cap(32), LX, 'the same when the last one is one too many');
  // A Point counts one, and its position one more.
  both('0000 0', cap(1), 'accepted', 'an empty Point');
  both('0000 0', cap(0), LX, 'an empty Point with nothing allowed');
  const point = Fast.encode({ type: 'Point', coordinates: [1, 2] });
  for (const [name, api] of APIS) {
    ok(codeOf(api.decode, point, cap(2)) === 'accepted' && codeOf(api.decode, point, cap(1)) === LX, `${name}: a Point with a position counts 2`);
    // The header comes before any count: a wrong type and a missing check keep their codes.
    ok(codeOf(api.decodeLine, point, cap(0)) === 'WRONG_TYPE', `${name}: WRONG_TYPE before the count`);
    ok(codeOf(api.decode, point, { maxPositions: 0, checksum: true }) === 'CHECKSUM', `${name}: CHECKSUM before the count`);
    ok(codeOf(api.decode, bitsToB64('1111'), cap(0)) === 'UNSUPPORTED_VERSION', `${name}: the header before the count`);
  }
});

test('the default maxPositions is 2^20, in decode, decodeLine and canonical', () => {
  // A straight line with even steps is 4 bits for 16 points: the smallest
  // strings that can hold 2^20 positions, just past the length under which
  // the fast decoder doesn't count at all.
  const line = (n) => ({ type: 'LineString', coordinates: Array.from({ length: n }, (_, i) => [i / 1e5, i / 1e5]) });
  const at = Fast.encode(line(2 ** 20 - 2), { favor: 'size' }), over = Fast.encode(line(2 ** 20 - 1), { favor: 'size' });
  ok(at.length < 45000 && over.length < 45000, `${at.length} and ${over.length} characters`);
  for (const [name, api] of APIS) {
    ok(api.decode(at).coordinates.length === 2 ** 20 - 2, `${name}.decode at 2^20`);
    ok(api.decodeLine(at).length === 2 ** 20 - 2, `${name}.decodeLine at 2^20`);
    ok(codeOf(api.decode, over) === LX && codeOf(api.decodeLine, over) === LX, `${name} one past 2^20`);
    ok(api.decode(over, { maxPositions: 2 ** 20 + 1 }).coordinates.length === 2 ** 20 - 1, `${name}.decode one past 2^20, allowed`);
    ok(api.decodeLine(over, { maxPositions: Infinity }).length === 2 ** 20 - 1, `${name}.decodeLine one past 2^20, no cap`);
  }
  ok(Fast.canonical(at) === at, 'canonical at 2^20');
  ok(codeOf(Fast.canonical, over) === LX, 'canonical one past 2^20');
  ok(Fast.canonical(over, { maxPositions: Infinity }) === over, 'canonical one past 2^20, no cap');
  // The caps of one call don't stay for the next one, whether it returned or threw.
  ok(codeOf(Fast.decode, over) === LX && codeOf(Fast.decodeLine, over) === LX && codeOf(Fast.canonical, over) === LX, 'the default again after a call without a cap');
  ok(codeOf(Fast.decode, at, { maxPositions: 5 }) === LX && codeOf(Fast.decodeLine, at, { maxLength: 5 }) === LX && codeOf(Fast.canonical, at, { maxPositions: 5 }) === LX, 'a low cap');
  ok(Fast.decode(at).coordinates.length === 2 ** 20 - 2 && Fast.decodeLine(at).length === 2 ** 20 - 2 && Fast.canonical(at) === at, 'the default again after a call that was refused');
  // An option that's read through a getter can decode on its own account.
  const sly = { get maxPositions() { Fast.decode(at); return 5; } };
  ok(codeOf(Fast.decode, at, sly) === LX && Fast.decode(at).coordinates.length === 2 ** 20 - 2, 'a getter that decodes');
});

test('no string holds more than 24 positions and parts per character', () => {
  // The fast decoder doesn't count a string too short to pass the cap, at 24
  // a character. The densest strings there are: a line that stands still
  // (16 points for 4 bits), and the same as a ring, as parts, as Points.
  const still = (n) => Array.from({ length: n }, () => [1, 2]);
  const dense = [
    { type: 'LineString', coordinates: [...still(100000), [1, 3]] },
    { type: 'MultiPoint', coordinates: still(100000) },
    { type: 'Polygon', coordinates: [[...still(50000), [1, 3], [1, 2]]] },
    { type: 'MultiLineString', coordinates: Array.from({ length: 20000 }, () => []) },
    { type: 'MultiLineString', coordinates: Array.from({ length: 2000 }, () => still(17)) },
    { type: 'MultiPolygon', coordinates: Array.from({ length: 20000 }, () => []) },
    { type: 'MultiPolygon', coordinates: Array.from({ length: 20000 }, () => [[[1, 2], [1, 2]]]) },
    { type: 'GeometryCollection', geometries: Array.from({ length: 20000 }, () => ({ type: 'Point', coordinates: [] })) },
    { type: 'GeometryCollection', geometries: Array.from({ length: 20000 }, () => ({ type: 'GeometryCollection', geometries: [] })) },
  ];
  let most = 0;
  for (const g of dense) {
    for (const favor of ['size', undefined, 'speed']) {
      const s = Fast.encode(g, { favor }), n = counts(Fast.decode(s, { maxPositions: Infinity }));
      ok(n <= 24 * s.length, `${g.type}: ${n} in ${s.length} characters`);
      most = Math.max(most, n / s.length);
      // counted or not, the same answer: allowed at its count, refused one under it
      ok(codeOf(Fast.decode, s, { maxPositions: n }) === 'accepted' && codeOf(Fast.decode, s, { maxPositions: n - 1 }) === LX, `${g.type} at its count`);
      ok(codeOf(Ref.decode, s, { maxPositions: n }) === 'accepted' && codeOf(Ref.decode, s, { maxPositions: n - 1 }) === LX, `Ref ${g.type} at its count`);
    }
  }
  ok(most > 23.9 && most <= 24, `the densest string holds ${most.toFixed(3)} per character`);
});

// A string long enough to be counted is decoded by copies of three functions
// that count (bodyCounted, polygonCounted, pathCounted), so that the
// originals stay free of it for every other string. The copies must stay
// what they are: the original and its counts, nothing else. The tests above
// compare what they decode. This one compares their text, so a fix to one
// that misses the other fails here by name.
test("the fast decoder's counting copies are their originals with the counts and nothing else", () => {
  const src = readFileSync(new URL('../src/geotini.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const text = (name) => {
    const i = src.indexOf(`\nfunction ${name}(`);
    ok(i > 0, `${name} isn't in src/geotini.js`);
    return src.slice(i + 1, src.indexOf('\n}\n', i) + 2);
  };
  const charge = /^\s*if \((--LEFT|\(LEFT -= m \+ closed \+ 1\)) < 0\) throw over\(1\);( \/\/ .*)?$/;
  for (const [plain, counted, charges] of [['decodePath', 'pathCounted', 2], ['decodePolygon', 'polygonCounted', 1], ['decodeBody', 'bodyCounted', 2]]) {
    const lines = text(counted).split('\n'), places = lines.filter((l) => l.includes('LEFT')).length;
    ok(places === charges, `${counted} counts in ${places} places, expected ${charges}`);
    const without = lines.filter((l) => !charge.test(l)).join('\n')
      .replace(' if (--LEFT < 0) throw over(1);', '') // the empty path's, which shares a line
      .replace(/\bpathCounted\b/g, 'decodePath').replace(/\bpolygonCounted\b/g, 'decodePolygon').replace(/\bbodyCounted\b/g, 'decodeBody');
    ok(!without.includes('LEFT'), `${counted} uses LEFT outside its counts`);
    ok(without === text(plain), `${counted} is no longer ${plain} with the counts: change both`);
  }
  // and the originals know nothing of the limits
  for (const name of ['decodePath', 'decodePolygon', 'decodeBody', 'decodeHeader']) ok(!/LEFT|CAPP|CAPL/.test(text(name)), `${name} reads a limit`);
});
