// Options. One that's left out takes its default, and one that's given must
// be one of its values: anything else throws, the same on both codecs.
// SPEC.md section 16.2 has what every encoder refuses.
import { test, ok } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

// Values that fit at every precision up to 15, so that only an option can be refused.
const point = { type: 'Point', coordinates: [1, 0.5] }, point4 = { type: 'Point', coordinates: [1, 0.5, 0.25, 0.75] };
// The string, or the name of what was thrown.
const result = (fn) => { try { return fn(); } catch (e) { return e.name; } };
const show = (v) => (typeof v === 'number' ? String(v) : typeof v === 'bigint' ? v + 'n' : JSON.stringify(v) ?? String(v));

// Everything that isn't an integer from 0 to 15.
const BAD_PRECISION = [-1, -5, -0.5, -Infinity, Infinity, NaN, 16, 1.5, 1e-7, '3', '', true, false, [], [3], {}, 5n];

test('precision, zPrecision and mPrecision: an integer from 0 to 15 or nothing, on both codecs', () => {
  for (const [name, mod] of [['Fast', Fast], ['Ref', Ref]]) {
    for (let p = 0; p <= 15; p++) {
      for (const key of ['precision', 'zPrecision', 'mPrecision']) ok(Ref.inspect(mod.encode(point4, { precision: 5, [key]: p }))[key] === p, `${name} ${key} ${p}`);
    }
    for (const v of BAD_PRECISION) {
      for (const key of ['precision', 'zPrecision', 'mPrecision']) {
        ok(result(() => mod.encode(point4, { precision: 5, [key]: v })) === 'RangeError', `${name}.encode ${key}: ${show(v)} is accepted`);
        ok(result(() => mod.encodeLine([[2, 1, 3, 4]], { precision: 5, [key]: v })) === 'RangeError', `${name}.encodeLine ${key}: ${show(v)} is accepted`);
      }
      // the same when the geometry has no Z or M to use it on, and at favor size
      ok(result(() => mod.encode(point, { zPrecision: v })) === 'RangeError', `${name} zPrecision: ${show(v)} on a 2D Point`);
      ok(result(() => mod.encode(point, { mPrecision: v, favor: 'size' })) === 'RangeError', `${name} mPrecision: ${show(v)} on a 2D Point`);
      if (typeof v !== 'object') ok(result(() => mod.encode(point, v)) === 'RangeError', `${name}.encode with ${show(v)} as the precision`);
    }
    // -0 is the integer 0
    ok(mod.encode(point4, { precision: -0, zPrecision: -0, mPrecision: -0 }) === mod.encode(point4, { precision: 0, zPrecision: 0, mPrecision: 0 }), `${name} -0`);
  }
});

test('an option left out, undefined or null takes its default; zPrecision and mPrecision default to precision', () => {
  for (const [name, mod] of [['Fast', Fast], ['Ref', Ref]]) {
    for (const p of [0, 5, 6, 9, 15]) {
      const want = mod.encode(point4, { precision: p, zPrecision: p, mPrecision: p });
      for (const o of [p, { precision: p }, { precision: p, zPrecision: undefined, mPrecision: null }, { precision: p, zPrecision: null, mPrecision: undefined, checksum: undefined, favor: undefined }, { precision: p, checksum: null, favor: null }, { precision: p, checksum: false }]) {
        ok(mod.encode(point4, o) === want, `${name} ${JSON.stringify(o)}`);
      }
      const h = Ref.inspect(want);
      ok(h.precision === p && h.zPrecision === p && h.mPrecision === p, `${name} precision ${p}: the header has ${h.precision}, ${h.zPrecision}, ${h.mPrecision}`);
    }
    for (const o of [undefined, null, {}, { precision: undefined }, { precision: null }, 5]) ok(mod.encode(point4, o) === mod.encode(point4, { precision: 5, zPrecision: 5, mPrecision: 5 }), `${name} default precision with ${JSON.stringify(o)}`);
  }
  ok(Fast.encode(point4, { zPrecision: 2 }) === Ref.encode(point4, { zPrecision: 2 }) && Ref.inspect(Fast.encode(point4, { zPrecision: 2 })).mPrecision === 5, 'mPrecision is precision, not zPrecision');
});

test("checksum: true, false, 'short' or nothing; favor: 'size', 'speed' or nothing", () => {
  const plain = Fast.encode(point), full = Fast.encode(point, { checksum: true }), short = Fast.encode(point, { checksum: 'short' });
  ok(full.length === plain.length + 9 && short.length === plain.length + 5 && Ref.inspect(full).checksum === true && Ref.inspect(short).checksum === 'short', 'the two checks');
  for (const [name, mod] of [['Fast', Fast], ['Ref', Ref]]) {
    ok(mod.encode(point, { checksum: true }) === full && mod.encode(point, { checksum: 'short' }) === short, `${name} checks`);
    for (const v of [false, null, undefined]) ok(mod.encode(point, { checksum: v }) === plain, `${name} checksum: ${v}`);
    for (const v of ['none', 'full', 'invalid', 'true', 'false', '', 'Short', 0, 1, 2, NaN, [], {}]) {
      ok(result(() => mod.encode(point, { checksum: v })) === 'RangeError', `${name}.encode checksum: ${show(v)} is accepted`);
      ok(result(() => mod.encodeLine([[2, 1]], { checksum: v })) === 'RangeError', `${name}.encodeLine checksum: ${show(v)} is accepted`);
      for (const fn of ['decode', 'decodeLine', 'canonical']) ok(result(() => mod[fn](full, { checksum: v })) === 'RangeError', `${name}.${fn} checksum: ${show(v)} is accepted`);
    }
    for (const v of ['invalid', 'fast', 'default', 'Size', '', 0, 1, true, false, [], {}]) ok(result(() => mod.encode(point, { favor: v })) === 'RangeError', `${name} favor: ${show(v)} is accepted`);
    ok(mod.encode(point, { favor: 'size' }) === plain && mod.encode(point, { favor: null }) === plain && mod.encode(point, { favor: undefined }) === plain, `${name} favor`);
    // an option this function doesn't have is no error: one object can go to encode and to decode
    const both = { precision: 5, checksum: 'short', favor: 'size', somethingElse: 1 };
    ok(mod.encode(point, both) === short && JSON.stringify(mod.decode(short, both)) === JSON.stringify(point), `${name}: one options object for encode and decode`);
  }
  ok(typeof Fast.encode(point, { favor: 'speed' }) === 'string', "Fast favor: 'speed'");
  ok(result(() => Ref.encode(point, { favor: 'speed' })) === 'RangeError', "the reference encoder has no favor: 'speed'");
});

test('decode, decodeLine and canonical take an object or nothing, and require a check with true or "short"', () => {
  const line = { type: 'LineString', coordinates: [[1, 2], [3, 4]] };
  const plain = Fast.encode(line), full = Fast.encode(line, { checksum: true }), short = Fast.encode(line, { checksum: 'short' });
  for (const [name, mod] of [['Fast', Fast], ['Ref', Ref]]) {
    for (const fn of ['decode', 'decodeLine', 'canonical']) {
      for (const o of [undefined, null, {}, { checksum: false }, { checksum: null }, { checksum: undefined }]) for (const s of [plain, full, short]) ok(result(() => JSON.stringify(mod[fn](s, o))) !== 'GeotiniError', `${name}.${fn} ${JSON.stringify(o)}`);
      for (const v of [true, 'short']) {
        for (const s of [full, short]) ok(result(() => JSON.stringify(mod[fn](s, { checksum: v }))) === result(() => JSON.stringify(mod[fn](s))), `${name}.${fn} with a check, checksum: ${v}`);
        ok(result(() => mod[fn](plain, { checksum: v })) === 'GeotiniError', `${name}.${fn} without a check, checksum: ${v}`);
      }
      for (const o of [5, 0, '', 'x', true, false, 5n]) ok(result(() => mod[fn](plain, o)) === 'TypeError', `${name}.${fn} with ${show(o)} as options`);
    }
    ok(result(() => mod.decode(5)) === 'TypeError' && result(() => mod.decodeLine(null)) === 'TypeError' && result(() => mod.canonical(undefined)) === 'TypeError', `${name}: not a string`);
    // null is no options on the fast decoder's Point path too, and the empty string is TRUNCATED with it
    const pt = { type: 'Point', coordinates: [2, 1] };
    let code; try { mod.decode('', null); } catch (e) { code = e.code; }
    ok(JSON.stringify(mod.decode(Fast.encode(pt), null)) === JSON.stringify(pt) && code === 'TRUNCATED', `${name}: null as options on a Point and on the empty string`);
  }
  for (const o of [5, 'x', true]) ok(result(() => Ref.inspect(plain, o)) === 'TypeError', 'inspect');
  ok(result(() => Ref.inspect(plain, { checksum: true })) === 'GeotiniError' && Ref.inspect(full, { checksum: true }).checksum === true, 'inspect requires a check too');
});

test('the reference encoder: mode is an integer from 0 to 5 or nothing', () => {
  const g = { type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 7]] };
  for (let mode = 0; mode <= 5; mode++) ok(Ref.inspect(Ref.encode(g, { mode })).choices.modes[0] === mode, `mode ${mode}`);
  for (const v of [null, undefined]) ok(Ref.encode(g, { mode: v }) === Ref.encode(g), `mode ${v}`);
  for (const v of [-1, 6, 1.5, NaN, '2', true]) ok(result(() => Ref.encode(g, { mode: v })) === 'RangeError', `mode: ${show(v)} is accepted`);
});
