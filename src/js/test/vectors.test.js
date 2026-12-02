// The language-neutral conformance suite in ../../../vectors, the same files
// every implementation must pass: the default encoder writes each expected
// string byte for byte, both decoders return each expected value exactly,
// and both refuse each invalid string with its code.
import { readFileSync } from 'node:fs';
import { test, ok, exact } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../../../vectors/${name}`, import.meta.url), 'utf8'));

test('encode.json: the default encoder writes every string exactly', () => {
  const { cases } = load('encode.json');
  ok(cases.length > 1000, 'too few encode cases');
  for (const c of cases) {
    const got = c.kind === 'line' ? Fast.encodeLine(c.input, c.options) : Fast.encode(c.input, c.options);
    ok(got === c.string, `${JSON.stringify(c.options)}: wrote ${got}, expected ${c.string}`);
  }
});

// The precisions in a string's header (SPEC.md section 3); z and m are
// undefined without Z or M.
function header(str) {
  const bits = [...str].map((c) => Ref.ALPHABET.indexOf(c).toString(2).padStart(6, '0')).join('');
  const read = (at, n) => parseInt(bits.slice(at, at + n), 2);
  if (bits[0] === '0') return { p: 5 + read(3, 1) };
  if (bits[1] === '0') return { p: read(2, 2) === 3 ? 7 : 5 + read(4, 1) };
  if (bits[2] === '0') return { p: 7 };
  const o = read(11, 6);
  return { p: read(7, 4), z: o & 8 ? read(17, 4) : undefined, m: o & 4 ? read(22, 4) : undefined };
}

test('decode.json: both decoders return every value, and the integers divide to it', () => {
  const { cases } = load('decode.json');
  ok(cases.length > 1000, 'too few decode cases');
  for (const c of cases) {
    const h = header(c.string);
    ok(h.p === c.precision && h.z === c.zPrecision && h.m === c.mPrecision, `${c.string}: precisions ${c.precision}/${c.zPrecision}/${c.mPrecision}, the header says ${h.p}/${h.z}/${h.m}`);
    const want = c.kind === 'line' ? c.line : c.geometry;
    exact(c.kind === 'line' ? Fast.decodeLine(c.string) : Fast.decode(c.string), want, `Fast ${c.string}`);
    exact(c.kind === 'line' ? Ref.decodeLine(c.string) : Ref.decode(c.string), want, `Ref ${c.string}`);
    const p = [c.precision, c.precision, c.zPrecision, c.mPrecision];
    const div = (pos) => pos.map((q, i) => q / 10 ** p[i]);
    const walk = (x) => (typeof x[0] === 'number' ? div(x) : x.map(walk));
    const fromInts = (g) => (g.geometries ? { type: g.type, geometries: g.geometries.map(fromInts) } : { type: g.type, coordinates: g.coordinates.length ? walk(g.coordinates) : [] });
    exact(c.kind === 'line' ? c.integers.map(div) : fromInts(c.integers), want, `integers ${c.string}`);
  }
});

// The default codec refuses each string three times: after a long valid
// string, after a one-character one, and right after the previous case. A
// code must not depend on what an earlier call left in its module state.
test('invalid.json: both decoders refuse every string with its code, whatever was decoded before', () => {
  const { cases } = load('invalid.json');
  ok(cases.length > 1000, 'too few invalid cases');
  const long = Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) });
  const before = [() => Fast.decode(long), () => Fast.decode('A'), () => {}];
  for (const c of cases) {
    for (const [name, fn] of c.kind === 'line' ? [['Fast', Fast.decodeLine], ['Ref', Ref.decodeLine]] : [['Fast', Fast.decode], ['Ref', Ref.decode]]) {
      for (const prior of name === 'Fast' ? before : before.slice(2)) {
        prior();
        let code = 'accepted';
        try { fn(c.string); } catch (e) { code = e.code; }
        ok(code === c.code, `${name} ${c.kind} ${JSON.stringify(c.string)}: ${code}, expected ${c.code}`);
      }
    }
  }
});
