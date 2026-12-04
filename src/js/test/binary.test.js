// The binary form (SPEC.md section 23): the bits of a string, 8 to a byte.
// A value and its string hold the same payload, so everything here compares
// the two forms and the two codecs: the same geometry or the same refusal,
// and each form turned into the other and back is itself. The vectors'
// `binary` fields are checked in vectors.test.js.
//
// GEOTINI_FUZZ sets the number of values in the larger tests (default
// 30,000). The claims in SPEC.md section 23 were checked with 3,000,000.
import { readFileSync } from 'node:fs';
import { test, ok, exact, throws, rng, counts, decoderOptions } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { GeotiniError } from '../src/error.js';
import { corpus, lines } from './corpus.js';

const A = Ref.ALPHABET;
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const envCount = () => {
  try { return Number(globalThis.Deno ? Deno.env.get('GEOTINI_FUZZ') : globalThis.process?.env.GEOTINI_FUZZ) || 0; } catch { return 0; }
};
const run = (fn, x, options) => {
  try {
    return { value: fn(x, options) };
  } catch (e) {
    if (!(e instanceof GeotiniError)) throw new Error(`not a GeotiniError on ${typeof x === 'string' ? JSON.stringify(x) : hex(x)}: ${e?.stack ?? e}`);
    return { code: e.code };
  }
};
const settings = ({ precision, options }, checksum) => ({ precision, ...options, checksum });

test('a value is its string\'s bits: every encoder writes it, both decoders read it, and each form gives the other', () => {
  let n = 0, chars = 0, bytes = 0;
  for (const c of corpus()) {
    for (const checksum of [false, 'short', true]) {
      for (const favor of [undefined, 'size', 'speed']) {
        const o = { ...settings(c, checksum), favor }, s = Fast.encode(c.geometry, o), v = Fast.encodeBytes(c.geometry, o);
        ok(v.constructor === Uint8Array, 'encodeBytes gives a plain Uint8Array');
        ok(same(Fast.toBytes(s), v) && same(Ref.toBytes(s), v), `encodeBytes isn't toBytes(encode) at ${JSON.stringify(o)}: ${hex(v)}`);
        ok(Fast.fromBytes(v) === s && Ref.fromBytes(v) === s, `fromBytes(${hex(v)}) isn't ${s}`);
        const g = Fast.decode(s);
        exact(Fast.decodeBytes(v), g, `Fast.decodeBytes ${hex(v)}`);
        exact(Ref.decodeBytes(v), g, `Ref.decodeBytes ${hex(v)}`);
        if (checksum) exact(Fast.decodeBytes(v, { checksum: true }), g, 'with the check required');
        if (favor === 'size') {
          ok(same(Ref.encodeBytes(c.geometry, settings(c, checksum)), v), `the reference writes another canonical value than ${hex(v)}`);
          ok(same(Fast.canonicalBytes(v), v) && same(Ref.canonicalBytes(v), v), `${hex(v)} isn't its own canonical value`);
        } else ok(same(Fast.canonicalBytes(v), Fast.encodeBytes(c.geometry, { ...o, favor: 'size' })), `canonicalBytes(${hex(v)})`);
        // 6 bits a character, 8 a byte, and a check of 2 or 4 bytes where a string's has 2 or 6 characters
        const tail = checksum === true ? [6, 4] : checksum ? [2, 2] : [0, 0], bits = Ref.inspect(s).bits;
        ok(s.length === Math.ceil(bits / 6) + tail[0] && v.length === Math.ceil(bits / 8) + tail[1], `${bits} bits in ${s.length} characters and ${v.length} bytes`);
        n++; chars += s.length; bytes += v.length;
      }
    }
  }
  ok(n > 5000, `only ${n} values`);
  ok(bytes < 0.76 * chars, `${bytes} bytes for ${chars} characters`);
});

// Every function a string has, a value has, on both codecs, and the type
// files declare each of them with a doc comment.
test('the functions for values are exported by both codecs and declared in the types', () => {
  const NAMES = ['encodeBytes', 'decodeBytes', 'encodeLineBytes', 'decodeLineBytes', 'canonicalBytes', 'toBytes', 'fromBytes'];
  for (const [name, mod, file] of [['the default codec', Fast, 'index'], ['the reference codec', Ref, 'reference']]) {
    const types = readFileSync(new URL(`../types/${file}.d.ts`, import.meta.url), 'utf8');
    for (const fn of [...NAMES, ...(mod === Ref ? ['inspectBytes'] : [])]) {
      ok(typeof mod[fn] === 'function', `${name} has no ${fn}`);
      ok(new RegExp(`\\*/\\r?\\nexport function ${fn}\\(`).test(types), `types/${file}.d.ts has no ${fn} with a doc comment`);
    }
  }
});

// A process whose first call into the package writes a value. Setting up the
// encoder tries toText, and that must give text even then.
test('encodeBytes as the first call of a process', async () => {
  const { spawnSync } = await import('node:child_process');
  const exe = globalThis.Deno ? Deno.execPath() : process.execPath;
  const src = new URL('../src/geotini.js', import.meta.url).href;
  const code = `const m = await import(${JSON.stringify(src)}); const v = m.encodeBytes({ type: 'Point', coordinates: [13.40495, 52.52001] }); const s = m.encode({ type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] }); console.log(Array.from(v).join(',') + ' ' + s + ' ' + m.fromBytes(m.encodeLineBytes([[2, 1], [4, 3], [7, 5]])));`;
  const r = spawnSync(exe, globalThis.Deno ? ['eval', code] : globalThis.Bun ? ['-e', code] : ['--input-type=module', '-e', code], { encoding: 'utf8' });
  const want = `13,154,146,11,168,79,60 ${Fast.encode({ type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] })} ${Fast.encodeLine([[2, 1], [4, 3], [7, 5]])}`;
  ok(r.status === 0 && r.stdout.trim() === want, `a fresh process printed ${JSON.stringify(r.stdout)} ${r.stderr}, expected ${want}`);
});

test('encodeLineBytes and decodeLineBytes: one value per line, in [lat, lng] order', () => {
  let n = 0;
  for (const { precision, points } of lines()) {
    for (const count of [0, 1, 2, 3, 17, 18, 65, points.length]) {
      const pts = points.slice(0, count), g = { type: 'LineString', coordinates: pts.map(([a, b, ...e]) => [b, a, ...e]) };
      for (const favor of [undefined, 'size', 'speed']) for (const checksum of [false, true]) {
        const o = { precision, favor, checksum }, v = Fast.encodeLineBytes(pts, o);
        ok(same(v, Fast.encodeBytes(g, o)), `encodeLineBytes and encodeBytes differ at ${JSON.stringify(o)} for ${count} points`);
        ok(same(v, Fast.toBytes(Fast.encodeLine(pts, o))), 'encodeLineBytes isn\'t toBytes(encodeLine)');
        const want = Fast.decodeLine(Fast.encodeLine(pts, o));
        exact(Fast.decodeLineBytes(v), want, 'Fast.decodeLineBytes');
        exact(Ref.decodeLineBytes(v), want, 'Ref.decodeLineBytes');
        if (favor === 'size') ok(same(v, Ref.encodeLineBytes(pts, { precision, checksum })), 'the reference writes another line');
        n++;
      }
    }
  }
  ok(n > 100, `only ${n} lines`);
  for (const M of [Fast, Ref]) {
    ok(throws(() => M.decodeLineBytes(M.encodeBytes({ type: 'Point', coordinates: [1, 2] })), null, 'a Point as a line').code === 'WRONG_TYPE', 'WRONG_TYPE');
    exact(M.decodeLineBytes(unhex('2100')), [], 'the empty line');
  }
});

test('what goes in and what comes out: a Uint8Array, a Buffer or a view; anything else is a TypeError', () => {
  const g = { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] }, v = Fast.encodeBytes(g);
  ok(hex(v) === '2573bdb601e36600093adb0249ef8a260140a380', hex(v));
  for (const M of [Fast, Ref]) {
    // a view into a larger buffer, at an offset
    const room = new Uint8Array(v.length + 9).fill(255); room.set(v, 5);
    const view = room.subarray(5, 5 + v.length);
    exact(M.decodeBytes(view), g, 'a view');
    ok(M.fromBytes(view) === 'JXO9tgHjZgAJOtsCSe-KJgFAo4', 'fromBytes of a view');
    ok(room.every((x, i) => (i >= 5 && i < 5 + v.length ? x === v[i - 5] : x === 255)), 'decoding wrote to its input');
    if (globalThis.Buffer) {
      exact(M.decodeBytes(Buffer.from(v)), g, 'a Buffer');
      exact(M.decodeLineBytes(Buffer.from(v)), g.coordinates.map(([x, y]) => [y, x]), 'a Buffer as a line');
    }
    for (const bad of ['JXO9tgHjZgAJOtsCSe-KJgFAo4', v.buffer, Array.from(v), null, undefined, 7, new Uint16Array(4), new DataView(v.buffer)]) {
      for (const fn of [M.decodeBytes, M.decodeLineBytes, M.fromBytes, M.canonicalBytes]) throws(() => fn(bad), (e) => e instanceof TypeError, `${fn.name} of ${Object.prototype.toString.call(bad)}`);
    }
    for (const bad of [v, null, undefined, 7, ['A']]) throws(() => M.toBytes(bad), (e) => e instanceof TypeError, `toBytes of ${Object.prototype.toString.call(bad)}`);
    // the options are decode's, and judged like decode's
    throws(() => M.decodeBytes(v, { maxPositions: -1 }), (e) => e instanceof RangeError, 'a bad limit');
    throws(() => M.fromBytes(v, { maxLength: 1.5 }), (e) => e instanceof RangeError, 'a bad limit');
    throws(() => M.toBytes('A', { checksum: 'none' }), (e) => e instanceof RangeError, 'a bad checksum option');
    throws(() => M.decodeBytes(v, 5), (e) => e instanceof TypeError, 'options that aren\'t an object');
    for (const fn of [M.encodeBytes, M.encodeLineBytes]) {
      throws(() => fn(fn === M.encodeBytes ? g : [[1, 2]], { precision: 16 }), (e) => e instanceof RangeError, 'a bad precision');
      throws(() => fn(fn === M.encodeBytes ? { type: 'Circle' } : 'x'), (e) => e instanceof TypeError, 'not a geometry');
    }
  }
  // Each result is an array of its own: nothing of the codec's buffers.
  const a = Fast.encodeBytes(g), b = Fast.encodeBytes({ type: 'Point', coordinates: [1, 2] });
  ok(same(a, v) && a.buffer !== b.buffer && a.byteOffset === 0 && a.buffer.byteLength === a.length, 'encodeBytes shares a buffer');
  a.fill(0);
  ok(same(Fast.encodeBytes(g), v), 'a result that was written to changed the next one');
  const t = Fast.toBytes('JXO9tgHjZgAJOtsCSe-KJgFAo4');
  ok(t.constructor === Uint8Array && t.byteOffset === 0 && t.buffer.byteLength === t.length, 'toBytes shares a buffer');
  // a Feature, as encode takes one
  ok(same(Fast.encodeBytes({ type: 'Feature', properties: {}, geometry: g }), v), 'a Feature');
});

// A Uint8Array made in another realm (an iframe, a worker's message, a vm
// context) has another Uint8Array as its constructor, and fails instanceof.
// It's still a Uint8Array, and every function for values takes it.
test('a Uint8Array from another realm is taken like one from this realm', async () => {
  let vm;
  try { vm = await import('node:vm'); } catch { return; }
  let point, line, view;
  try {
    point = vm.runInNewContext('Uint8Array.of(0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c)');
    line = vm.runInNewContext('Uint8Array.of(0x25, 0x73, 0xbd, 0xb6, 0x01, 0xe3, 0x66, 0x00, 0x09, 0x3a, 0xdb, 0x02, 0x49, 0xef, 0x8a, 0x26, 0x01, 0x40, 0xa3, 0x80)');
    view = vm.runInNewContext('new Uint8Array([255, 0x00, 255]).subarray(1, 2)');
  } catch { return; } // a runtime without vm contexts
  if (point instanceof Uint8Array) return; // the same realm after all: nothing to test here
  for (const M of [Fast, Ref]) {
    exact(M.decodeBytes(point), { type: 'Point', coordinates: [13.40495, 52.52001] }, 'decodeBytes');
    exact(M.decodeBytes(point, { checksum: false }), { type: 'Point', coordinates: [13.40495, 52.52001] }, 'decodeBytes with options');
    exact(M.decodeLineBytes(line), [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]], 'decodeLineBytes');
    ok(M.fromBytes(point) === 'DZqSC6hPP', 'fromBytes');
    ok(same(M.canonicalBytes(point), unhex('0d9a920ba84f3c')), 'canonicalBytes');
    exact(M.decodeBytes(view), { type: 'Point', coordinates: [] }, 'a view from another realm');
    // what another realm has that isn't a Uint8Array is still a TypeError
    for (const bad of ['new DataView(new ArrayBuffer(1))', 'Int8Array.of(0)', 'Uint8ClampedArray.of(0)', 'new Uint16Array(1)', '[0]', 'new ArrayBuffer(1)']) {
      const x = vm.runInNewContext(bad);
      for (const fn of [M.decodeBytes, M.decodeLineBytes, M.fromBytes, M.canonicalBytes]) throws(() => fn(x), (e) => e instanceof TypeError, `${fn.name} of ${bad} from another realm`);
    }
  }
  // Something that says it's a Uint8Array and isn't one.
  const fake = { length: 1, 0: 0, [Symbol.toStringTag]: 'Uint8Array' };
  for (const M of [Fast, Ref]) for (const fn of [M.decodeBytes, M.decodeLineBytes, M.fromBytes, M.canonicalBytes]) throws(() => fn(fake), (e) => e instanceof TypeError, `${fn.name} of an object tagged Uint8Array`);
});

// A Uint8Array can have 2^32 bytes or more on 64-bit Node and Deno. Its
// length must be compared as it is, not wrapped to 32 bits, or a value of
// 2^32 + 1 bytes is taken for one of 1 byte, decoded without a limit and
// copied whole. These arrays only say they're that long, so that the test
// doesn't need the memory: a decoder that judges the length first never
// reads past the first bytes.
test('a value of 2^32 bytes or more is over every limit', () => {
  const sized = (n, first) => {
    const a = new (class extends Uint8Array { get length() { return n; } })(64);
    a[0] = first;
    return a;
  };
  for (const n of [2 ** 32, 2 ** 32 + 1, 2 ** 32 + 7, 2 ** 32 + 8, 2 ** 32 + 32768, 2 ** 33 + 1, 2 ** 53 - 1]) {
    for (const first of [0x00, 0x0d, 0x21, 0xe0, 0xf0]) {
      for (const M of [Fast, Ref]) {
        for (const fn of [M.decodeBytes, M.decodeLineBytes, M.fromBytes, M.canonicalBytes]) {
          for (const o of [undefined, { maxLength: Infinity, maxPositions: Infinity }]) {
            const r = run(fn, sized(n, first), o);
            ok(r.code === 'LIMIT_EXCEEDED', `${fn.name} of ${n} bytes starting ${first.toString(16)}, ${JSON.stringify(o)}: ${r.code ?? 'decoded'}`);
          }
        }
      }
    }
  }
});

// The encoders are the text encoders with a switch set while they run. It
// must be off again whatever happens, or the next encode would return bytes.
test('an encoder that throws in binary leaves the text encoders as they were', () => {
  const g = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  for (const bad of [{ type: 'Point', coordinates: [NaN, 1] }, { type: 'LineString', coordinates: [[1, 2], [3]] }, { type: 'Nothing' }, null]) {
    throws(() => Fast.encodeBytes(bad), null, 'encodeBytes of a bad geometry');
    ok(typeof Fast.encode(g) === 'string' && typeof Fast.encode(g, { favor: 'size', checksum: true }) === 'string', 'encode returns something else after encodeBytes threw');
    throws(() => Fast.encodeLineBytes([[1, 2], ['x', 3]]), null, 'encodeLineBytes of a bad line');
    ok(typeof Fast.encodeLine([[1, 2], [3, 4]]) === 'string', 'encodeLine returns something else after encodeLineBytes threw');
  }
  const v = Fast.encodeBytes(g, { precision: 9 });
  throws(() => Fast.canonicalBytes(v, { to: { precision: 16 } }), (e) => e instanceof RangeError, 'a bad target');
  throws(() => Fast.canonicalBytes(Fast.encodeBytes({ type: 'Point', coordinates: [1e9, 1] }, 5), { to: 15 }), (e) => e instanceof RangeError, 'a geometry that doesn\'t fit the target');
  ok(typeof Fast.canonical(Fast.encode(g)) === 'string' && typeof Fast.encode(g) === 'string', 'the text encoders after canonicalBytes threw');
  ok(Fast.fromBytes(Fast.encodeBytes(g)) === Fast.encode(g), 'fromBytes after them');
});

test('a refusal says "value" where a string\'s says "string", with the same code', () => {
  for (const M of [Fast, Ref]) {
    for (const [fn, input, code] of [[M.decodeBytes, unhex('0000'), 'TRAILING_DATA'], [M.decodeLineBytes, unhex('00'), 'WRONG_TYPE'], [M.fromBytes, new Uint8Array(0), 'TRUNCATED'], [M.canonicalBytes, unhex('f0'), 'UNSUPPORTED_VERSION']]) {
      const e = throws(() => fn(input), (x) => x instanceof GeotiniError && x.code === code, fn.name);
      ok(/value/.test(e.message) && !/string/.test(e.message), `${fn.name}: ${e.message}`);
    }
    // a required check that's missing, after a short header and after an extended one
    for (const input of [unhex('00'), unhex('e00000')]) {
      for (const fn of [M.decodeBytes, M.fromBytes, M.canonicalBytes]) {
        const e = throws(() => fn(input, { checksum: true }), (x) => x instanceof GeotiniError && x.code === 'CHECKSUM', `${fn.name}(${hex(input)}) with a check required`);
        ok(/value/.test(e.message) && !/string/.test(e.message), `${fn.name}(${hex(input)}) with a check required: ${e.message}`);
      }
    }
    const over = throws(() => M.decodeBytes(unhex('2100'), { maxLength: 1 }), (x) => x.code === 'LIMIT_EXCEEDED', 'maxLength');
    ok(/value/.test(over.message) && /maxLength/.test(over.message), over.message);
    const e = throws(() => M.toBytes('AA'), (x) => x.code === 'TRAILING_DATA', 'toBytes');
    ok(/string/.test(e.message), `toBytes refuses a string: ${e.message}`);
    ok(/string/.test(throws(() => M.decode('AA'), null, 'decode').message), 'decode after a value was refused');
  }
});

test('canonicalBytes: the canonical value at the value\'s own settings, or at a target', () => {
  const r = rng(0xca11);
  let n = 0;
  for (const c of corpus()) {
    if (r() > 0.25) continue;
    const s = Fast.encode(c.geometry, settings(c, r() < 0.3 ? 'short' : r() < 0.5)), v = Fast.toBytes(s);
    for (const options of [undefined, { to: 6 }, { to: { precision: 7, checksum: true } }, { to: { precision: 5, zPrecision: 2, mPrecision: 0, checksum: 'short' } }, { maxPositions: 1e6, to: 9 }]) {
      // a geometry that doesn't fit the target is encode's RangeError, in both forms
      let text, refused = false;
      try { text = Fast.canonical(s, options); } catch (e) { ok(e instanceof RangeError, `canonical threw ${e}`); refused = true; }
      for (const M of [Fast, Ref]) {
        let got;
        try { got = M.canonicalBytes(v, options); } catch (e) { ok(e instanceof RangeError && refused, `canonicalBytes threw ${e} where canonical gave ${text}`); continue; }
        ok(!refused && same(got, Fast.toBytes(text)), `canonicalBytes(${hex(v)}, ${JSON.stringify(options)}) isn't the value of ${text}`);
      }
      n++;
    }
  }
  ok(n > 400, `only ${n} values`);
  throws(() => Fast.canonicalBytes(unhex('00'), { to: { favor: 'speed' } }), (e) => e instanceof RangeError, 'favor speed as a target');
});

// maxLength counts bytes, and a value holds at most 32 positions and parts a
// byte where a string holds 24 a character: 4 to a bit either way.
test('the limits: maxLength in bytes, maxPositions as for a string', () => {
  const line = unhex('2573bdb601e36600093adb0249ef8a260140a380'); // 20 bytes, a string of 26 characters, a LineString that holds 5
  for (const M of [Fast, Ref]) {
    decoderOptions((v, o) => M.decodeBytes(v, o), M.encodeBytes({ type: 'LineString', coordinates: [[1, 2], [3, 4]] }), M.encodeBytes({ type: 'LineString', coordinates: [[1, 2], [3, 4]] }, { checksum: true }), 'decodeBytes');
    for (const fn of [M.decodeBytes, M.decodeLineBytes, M.fromBytes, M.canonicalBytes]) {
      ok(!run(fn, line, { maxLength: 20 }).code && run(fn, line, { maxLength: 19 }).code === 'LIMIT_EXCEEDED', `${fn.name}: maxLength counts bytes`);
      ok(!run(fn, line, { maxPositions: 5 }).code && run(fn, line, { maxPositions: 4 }).code === 'LIMIT_EXCEEDED', `${fn.name}: maxPositions`);
      ok(run(fn, new Uint8Array(0), { maxLength: 0 }).code === 'TRUNCATED', `${fn.name}: no bytes at maxLength 0`);
      ok(run(fn, new Uint8Array(9).fill(255), { maxLength: 8 }).code === 'LIMIT_EXCEEDED' && run(fn, new Uint8Array(9).fill(255), { maxLength: 9 }).code === 'UNSUPPORTED_VERSION', `${fn.name}: the length before the bytes`);
    }
    // the string of the same line is 26 characters: a limit of 20 refuses it, and toBytes with it
    ok(run(M.decode, 'JXO9tgHjZgAJOtsCSe-KJgFAo4', { maxLength: 20 }).code === 'LIMIT_EXCEEDED' && run(M.toBytes, 'JXO9tgHjZgAJOtsCSe-KJgFAo4', { maxLength: 25 }).code === 'LIMIT_EXCEEDED', 'toBytes counts characters');
    ok(same(M.toBytes('JXO9tgHjZgAJOtsCSe-KJgFAo4', { maxLength: 26, maxPositions: 5 }), line), 'toBytes at its limits');
  }
});

test('the default maxLength is 2^24 bytes, and 3 * 2^26 bytes hold whatever the caller allows', () => {
  const point = Fast.encodeBytes({ type: 'Point', coordinates: [13.4, 52.5] });
  const at = new Uint8Array(2 ** 24); at.set(point);
  const over = new Uint8Array(2 ** 24 + 1); over.set(point);
  for (const M of [Fast, Ref]) {
    ok(run(M.decodeBytes, at).code === 'TRAILING_DATA', 'a value of 2^24 bytes is read');
    ok(run(M.decodeBytes, over).code === 'LIMIT_EXCEEDED', 'a value of 2^24 + 1 bytes is over the default');
    ok(run(M.decodeBytes, over, { maxLength: Infinity }).code === 'TRAILING_DATA', 'and read when the caller allows it');
    ok(run(M.decodeLineBytes, over).code === 'LIMIT_EXCEEDED' && run(M.fromBytes, over).code === 'LIMIT_EXCEEDED' && run(M.canonicalBytes, over).code === 'LIMIT_EXCEEDED', 'the other functions');
  }
  let long;
  try { long = new Uint8Array(3 * 2 ** 26 + 1); } catch { return; } // a runtime that can't hold it can't be handed it either
  long.set(point);
  for (const M of [Fast, Ref]) {
    for (const fn of [M.decodeBytes, M.decodeLineBytes, M.fromBytes, M.canonicalBytes]) ok(run(fn, long, { maxLength: Infinity }).code === 'LIMIT_EXCEEDED', `${fn.name} took a value of more than 3 * 2^26 bytes`);
  }
});

// A value is counted against maxPositions when it's long enough to hold more
// (maxPositions / 32 bytes), by the fast decoder's counting copies. Around
// that length, counted or not, the answer must be the reference's.
test('values around the length from which they\'re counted decode the same, counted or not', () => {
  const r = rng(0xc0de);
  let n = 0;
  for (const c of corpus()) {
    const v = Fast.encodeBytes(c.geometry, settings(c, false));
    if (v.length > 400 || r() > 0.5) continue;
    const held = counts(Fast.decodeBytes(v));
    for (const maxPositions of [held, held - 1, 32 * v.length, 32 * v.length - 1, 32 * (v.length - 1), 32 * v.length + 1, Math.floor(r() * 40)]) {
      if (maxPositions < 0) continue;
      const a = run(Fast.decodeBytes, v, { maxPositions }), b = run(Ref.decodeBytes, v, { maxPositions });
      ok(a.code === b.code, `${hex(v)} at maxPositions ${maxPositions}: ${a.code} / ${b.code}`);
      ok(maxPositions < held ? a.code === 'LIMIT_EXCEEDED' : !a.code, `${hex(v)} holds ${held} and at ${maxPositions} is ${a.code ?? 'accepted'}`);
      if (!a.code) exact(a.value, b.value, 'values');
      n++;
    }
    ok(held <= 32 * v.length, `${held} positions and parts from ${v.length} bytes`);
  }
  ok(n > 1000, `only ${n} checks`);
});

// decodeHeader and checkEnded have copies for a value, because the originals
// are on the path of every string and take nothing that isn't theirs. The
// copies must stay the originals but for the lines about bytes: compared
// here by text, so that a fix to one that misses the other fails by name.
test("the fast decoder's header and end checks for a value are a string's but for the bytes", () => {
  const src = readFileSync(new URL('../src/geotini.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const text = (name) => {
    const i = src.indexOf(`\nfunction ${name}(`);
    ok(i > 0, `${name} isn't in src/geotini.js`);
    return src.slice(i + 1, src.indexOf('\n}\n', i) + 2);
  };
  const swap = (s, pairs) => { for (const [from, to] of pairs) { ok(s.includes(from), `the line isn't there any more: ${from}`); s = s.replace(from, to); } return s; };
  const header = swap(text('decodeHeader'), [
    ['function decodeHeader(str, len, line, need) {', 'function headerBytes(bytes, len, line, need) {'],
    ['  let d = len < CUT ? shortBytes(str, len, DV) : toBytes(str, len);', '  const d = loadBytes(bytes, len);'],
    ['      const tail = check === 2 ? 6 : 2;', '      const tail = check << 1;'],
    ['      const at = (len - tail) * 6, crc = crc32c(str, len - tail);\n', ''],
    ['      if (check === 2 ? bitsBig(d, at, 32) !== crc || bits32(d, at + 32, 4) : bits32(d, at, 12) !== crc >>> 20) throw err(CS);\n', ''],
    ['      len -= tail; d = len < CUT ? shortBytes(str, len, DV) : toBytes(str, len);', '      len -= tail; const crc = crcBytes(bytes, len);\n      if (check === 2 ? d.getInt32(len) !== (crc | 0) : d.getUint16(len) !== crc >>> 16) throw err(CS);\n      d.setInt32(len, 0);'],
    ['SEND = len * 6;', 'SEND = len * 8;'],
  ]);
  ok(header === text('headerBytes'), 'headerBytes is no longer decodeHeader with the lines about bytes: change both');
  const ended = swap(text('checkEnded'), [['function checkEnded(d) {', 'function endedBytes(d) {'], ['SEND - p > 5', 'SEND - p > 7']]);
  ok(ended === text('endedBytes'), 'endedBytes is no longer checkEnded with 7 for 5: change both');
  // decodeLine's inline path, from the line that sets prec to the end, is
  // the end of decodeLineBytes with 8 bits a byte and 7 bits of padding.
  const from = (s) => { const i = s.indexOf('  const prec = 5 + ((h >>> 28) & 1), f = POW[prec], end = len * '); ok(i > 0, 'the inline path has moved'); return s.slice(i); };
  const i = src.indexOf('\nexport function decodeLine('), line = from(src.slice(i, src.indexOf('\n}\n', i) + 2));
  ok(line.split('\n').length > 60, 'too little of decodeLine');
  const inline = swap(line, [
    ['end = len * 6;', 'end = len * 8;'],
    ['  if (end - p > 5 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);\n  return out;', '  if (end - p > 7 || d.getInt32(p >> 3) << (p & 7) !== 0) throw err(TD);\n  return out;'],
  ]);
  ok(inline === from(text('valueLine')), 'decodeLineBytes is no longer decodeLine with the two lines about bytes: change both');
});

// ---------------------------------------------------------------- random, changed and cut values

// Both codecs on one value: the same geometry or the same code, from
// decodeBytes and decodeLineBytes, with limits too, and what a value that
// decodes must satisfy: its string decodes to the same geometry and gives
// the value back, and it holds no more than 32 a byte.
function agree(v, r) {
  let valid = false;
  const cap = { maxPositions: Math.floor(r() * 48) };
  if (v.length && r() < 0.125) cap.maxLength = v.length - (r() < 0.5 ? 1 : 0);
  for (const [f, g, text] of [[Fast.decodeBytes, Ref.decodeBytes, Fast.decode], [Fast.decodeLineBytes, Ref.decodeLineBytes, Fast.decodeLine]]) {
    const a = run(f, v), b = run(g, v);
    ok(a.code === b.code, `codes differ on ${hex(v)}: ${a.code} / ${b.code}`);
    if (!a.code) {
      exact(a.value, b.value, `values differ on ${hex(v)}`);
      ok(counts(a.value) <= 32 * v.length, `${counts(a.value)} positions and parts from ${v.length} bytes`);
      const s = Fast.fromBytes(v);
      ok(Ref.fromBytes(v) === s, `the codecs give ${hex(v)} different strings`);
      exact(text(s), a.value, `${s}, the string of ${hex(v)}, decodes differently`);
      ok(same(Fast.toBytes(s), v) && same(Ref.toBytes(s), v), `${s}, the string of ${hex(v)}, doesn't give it back`);
      valid = true;
    }
    const c = run(f, v, cap), d = run(g, v, cap);
    ok(c.code === d.code, `codes differ on ${hex(v)} with ${JSON.stringify(cap)}: ${c.code} / ${d.code}`);
    if (!c.code) exact(c.value, d.value, `values differ on ${hex(v)} with ${JSON.stringify(cap)}`);
    if (cap.maxLength < v.length) ok(v.length === 0 ? c.code === 'TRUNCATED' : c.code === 'LIMIT_EXCEEDED', `${hex(v)} is longer than maxLength ${cap.maxLength}: ${c.code}`);
    else if (!a.code) ok(counts(a.value) > cap.maxPositions ? c.code === 'LIMIT_EXCEEDED' : !c.code, `${hex(v)} counts ${counts(a.value)} and at ${cap.maxPositions} is ${c.code ?? 'accepted'}`);
    else ok(c.code === a.code || c.code === 'LIMIT_EXCEEDED', `${hex(v)} is ${a.code}, and with ${JSON.stringify(cap)} ${c.code ?? 'accepted'}`);
    // Counted by a limit it can't reach: the counting copies must give what the others give.
    const most = { maxPositions: Math.max(0, 32 * v.length - 1) }, e = run(f, v, most);
    ok(e.code === a.code, `${hex(v)} is ${a.code ?? 'accepted'}, and counted ${e.code ?? 'accepted'}`);
    if (!e.code) exact(e.value, a.value, `values differ on ${hex(v)} when it's counted`);
  }
  // What decodeBytes refuses, the conversion refuses with the same code.
  const code = run(Fast.decodeBytes, v).code;
  ok(run(Fast.fromBytes, v).code === code && run(Ref.fromBytes, v).code === code, `fromBytes and decodeBytes differ on ${hex(v)}`);
  return valid;
}
// A refusal inside a value doesn't depend on what follows it: with bytes
// appended it keeps its code (SPEC.md section 23.4), unless the code is
// about the length or the value has a check, which moves with the end.
const hasCheck = (v) => v.length >= 3 && v[0] >> 4 === 14 && (((v[1] & 1) << 1) | (v[2] >> 7)) !== 0;
function appendKeeps(v, r) {
  if (hasCheck(v)) return;
  for (const fn of [Fast.decodeBytes, Fast.decodeLineBytes, Ref.decodeBytes]) {
    const { code } = run(fn, v);
    if (!code || code === 'TRUNCATED' || code === 'TRAILING_DATA') continue;
    for (const tail of [[0], [0, 0, 0, 0, 0, 0, 0, 0, 0], [255], [Math.floor(r() * 256), Math.floor(r() * 256), 0, 0]]) {
      const got = run(fn, Uint8Array.from([...v, ...tail])).code;
      ok(got === code, `${fn.name} ${hex(v)} is ${code}, but with ${hex(tail)} appended ${got ?? 'accepted'}`);
    }
  }
}
// A string and what its bits say in both forms: decode and toBytes agree on
// whether it's valid and why not, and a valid one has the value that decodes
// to the same geometry and comes back as the same string.
function forms(s) {
  const a = run(Fast.decode, s), t = run(Fast.toBytes, s), u = run(Ref.toBytes, s);
  ok(t.code === a.code && u.code === a.code, `${JSON.stringify(s)}: decode ${a.code}, toBytes ${t.code} / ${u.code}`);
  if (a.code) return false;
  ok(same(t.value, u.value), `the codecs give ${s} different values`);
  exact(Fast.decodeBytes(t.value), a.value, `the value of ${s} decodes differently`);
  exact(Ref.decodeBytes(t.value), a.value, `the value of ${s} decodes differently in the reference`);
  ok(Fast.fromBytes(t.value) === s && Ref.fromBytes(t.value) === s, `the value of ${s} doesn't give it back`);
  return true;
}

const seedValues = () => {
  const seeds = [];
  for (const c of corpus()) {
    for (const checksum of [false, true, 'short']) {
      const v = Fast.encodeBytes(c.geometry, settings(c, checksum));
      if (v.length < 450) seeds.push(v);
    }
  }
  return seeds;
};
const changed = (v, r, op) => {
  const c = Array.from(v), pos = Math.floor(r() * c.length);
  if (op === 0) c[pos] = Math.floor(r() * 256);
  else if (op === 1) c.splice(pos, 1);
  else if (op === 2) c.splice(pos, 0, Math.floor(r() * 256));
  else if (op === 3) c[pos] ^= 1 << Math.floor(r() * 8);
  else if (op === 4) c.length = Math.max(1, pos);
  else if (op === 5) c[pos % 3] ^= 1 << Math.floor(r() * 8); // the header
  else if (pos + 1 < c.length) { const t = c[pos]; c[pos] = c[pos + 1]; c[pos + 1] = t; }
  return Uint8Array.from(c);
};

test('30,000 random values', () => {
  const r = rng(0xb1235);
  let accepted = 0;
  for (let i = 0; i < 30000; i++) {
    const v = Uint8Array.from({ length: Math.floor(r() * 60) }, () => Math.floor(r() * 256));
    // most random first bytes are refused at once, so half of these start like a short header
    if (v.length && i % 2) v[0] &= 0x7f;
    if (agree(v, r)) accepted++;
    appendKeeps(v, r);
  }
  ok(accepted > 0, 'no random value was accepted, so the comparison checked only errors');
});

test('changed and cut corpus values: replaced, dropped, added and swapped bytes, flipped bits and prefixes', () => {
  const r = rng(0xbeef), seeds = seedValues();
  let accepted = 0;
  for (const v of seeds) for (let k = 0; k < 7; k++) { const w = changed(v, r, k); if (agree(w, r)) accepted++; appendKeeps(w, r); }
  ok(accepted > 1000, `only ${accepted} changed values still decode`);
});

// Every cut of a valid value without a check is TRUNCATED (SPEC.md section
// 23.3), and one more byte is TRAILING_DATA, whatever the byte.
test('every cut of a value is TRUNCATED, and a byte too many is TRAILING_DATA', () => {
  let cuts = 0;
  for (const c of corpus()) {
    const v = Fast.encodeBytes(c.geometry, settings(c, false));
    if (v.length > 300) continue;
    for (let cut = 0; cut < v.length; cut++) {
      const w = v.slice(0, cut);
      ok(run(Fast.decodeBytes, w).code === 'TRUNCATED' && run(Ref.decodeBytes, w).code === 'TRUNCATED', `${hex(v)} cut to ${cut} bytes isn't TRUNCATED`);
      cuts++;
    }
    for (const extra of [0, 1, 128, 255]) {
      const w = Uint8Array.from([...v, extra]);
      ok(run(Fast.decodeBytes, w).code === 'TRAILING_DATA' && run(Ref.decodeBytes, w).code === 'TRAILING_DATA', `${hex(v)} and the byte ${extra} isn't TRAILING_DATA`);
    }
    // each bit of the padding
    const bits = Ref.inspectBytes(v).bits;
    for (let b = bits; b < v.length * 8; b++) {
      const w = v.slice(); w[b >> 3] |= 128 >> (b & 7);
      ok(run(Fast.decodeBytes, w).code === 'TRAILING_DATA' && run(Ref.decodeBytes, w).code === 'TRAILING_DATA', `${hex(v)} with a 1 in padding bit ${b} isn't TRAILING_DATA`);
    }
  }
  ok(cuts > 10000, `only ${cuts} cuts`);
});

// Strings, damaged the way test/fuzz.test.js damages them: toBytes refuses
// what decode refuses, and a string that decodes has its value.
test('damaged strings: toBytes agrees with decode on every one', () => {
  const total = envCount() || 30000, r = rng(0x70b17e5);
  const seeds = [];
  for (const c of corpus()) for (const checksum of [false, true, 'short']) { const s = Fast.encode(c.geometry, settings(c, checksum)); if (s.length < 400) seeds.push(s); }
  let valid = 0;
  for (let i = 0; i < total; i++) {
    const s = seeds[Math.floor(r() * seeds.length)], pos = Math.floor(r() * s.length), ch = A[Math.floor(r() * 64)], op = i % 6;
    const t = op === 0 ? s.slice(0, pos) + ch + s.slice(pos + 1)
      : op === 1 ? s.slice(0, pos) + s.slice(pos + 1)
      : op === 2 ? s.slice(0, pos) + ch + s.slice(pos)
      : op === 3 ? s.slice(0, pos) + A[A.indexOf(s[pos]) ^ (1 << Math.floor(r() * 6))] + s.slice(pos + 1)
      : op === 4 ? s.slice(0, Math.max(1, pos))
      : s + ch;
    if (forms(t)) valid++;
  }
  ok(valid > total / 20, `only ${valid} of ${total} damaged strings decode`);
});

// The fast decoder keeps its state in module variables, and the two forms
// share it. A code must depend only on the value: this decodes random,
// changed and cut values in random order, with strings and values, long and
// short, decoded in between.
test('random order, with strings and values decoded in between: the same values and codes as the reference', () => {
  const total = envCount() || 30000, r = rng(0x5e4db), seeds = seedValues();
  const pick = (a) => a[Math.floor(r() * a.length)];
  const long = Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) }), longValue = Fast.toBytes(long);
  const between = [() => Fast.decode(long), () => Fast.decodeBytes(longValue), () => Fast.decode('A'), () => Fast.decodeBytes(Uint8Array.of(0)), () => Fast.decodeLine('IQ'), () => Fast.decodeLineBytes(unhex('2100')), () => Fast.encode({ type: 'Point', coordinates: [1, 2] }), () => Fast.encodeBytes({ type: 'Point', coordinates: [1, 2] }, { checksum: true }), () => run(Fast.decode, 'AA'), () => run(Fast.decodeBytes, unhex('e0c0'))];
  let accepted = 0;
  for (let i = 0; i < total; i++) {
    const v = r() < 0.1 ? Uint8Array.from({ length: Math.floor(r() * 40) }, () => Math.floor(r() * 256)) : changed(pick(seeds), r, Math.floor(r() * 8));
    if (r() < 0.5) pick(between)();
    const fast = r() < 0.5 ? [Fast.decodeBytes, Ref.decodeBytes] : [Fast.decodeLineBytes, Ref.decodeLineBytes];
    const a = run(fast[0], v), b = run(fast[1], v);
    ok(a.code === b.code, `codes differ on ${hex(v)}: ${a.code} / ${b.code}`);
    if (!a.code) { exact(a.value, b.value, `values differ on ${hex(v)}`); accepted++; }
  }
  ok(accepted > total / 20, `only ${accepted} of ${total} values decode`);
});

// More than a megabyte: the decode buffer is made for the call, and the
// encoder's goes back to a small one.
test('a value of more than 1 MiB, and the encodes after it', () => {
  const coordinates = Array.from({ length: 800000 }, (_, i) => [Number((((i * 37) % 1000) / 1e3 + i * 1e-5).toFixed(5)), Number((((i * 91) % 1000) / 1e3).toFixed(5))]), g = { type: 'LineString', coordinates };
  const small = { type: 'MultiPoint', coordinates: coordinates.slice(0, 2000) }, before = Fast.encodeBytes(small), text = Fast.encode(small);
  for (const o of [{}, { favor: 'size' }, { checksum: true }, { checksum: 'short', favor: 'speed' }]) {
    const s = Fast.encode(g, o), v = Fast.encodeBytes(g, o);
    ok(v.length > 1 << 20 && v.length < 0.76 * s.length, `${v.length} bytes for ${s.length} characters`);
    ok(same(v, Fast.toBytes(s, { maxPositions: Infinity })), 'encodeBytes isn\'t toBytes(encode)');
    ok(Fast.fromBytes(v, { maxPositions: Infinity }) === s, 'fromBytes');
    exact(Fast.decodeBytes(v, { ...o, maxPositions: Infinity }), g, 'decodeBytes');
    ok(!run(Fast.decodeBytes, v).code, 'under the default limits: it holds 800,002, less than 2^20');
    ok(run(Fast.decodeBytes, v, { maxPositions: 800001 }).code === 'LIMIT_EXCEEDED', 'one under what it holds');
    ok(same(Fast.encodeBytes(small), before) && Fast.encode(small) === text, 'a smaller one after a long one');
    exact(Fast.decodeBytes(before), small, 'and it decodes');
  }
  const cut = Fast.encodeBytes(g).slice(0, 1200000);
  ok(run(Fast.decodeBytes, cut).code === 'TRUNCATED' && run(Fast.fromBytes, cut).code === 'TRUNCATED', 'a long value, cut');
});
