// The language-neutral conformance suite in ../../../vectors, the same files
// every implementation must pass: the canonical encoder (favor: 'size')
// writes each expected string byte for byte on both codecs, both decoders
// return each expected value exactly, and both refuse each invalid string
// with its code. encode-informative.json isn't normative: it holds what this
// implementation's default and 'speed' encoders write, and is checked here
// so that a change to them is seen.
//
// A decode or invalid case can carry `options` for the decoder: a required
// check, maxLength, maxPositions. They're passed on as they are.
import { readFileSync } from 'node:fs';
import { test, ok, exact } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../../../vectors/${name}`, import.meta.url), 'utf8'));

test('encode.json: favor "size" writes every canonical string exactly, on both codecs and through both functions', () => {
  const { cases, normative } = load('encode.json');
  ok(normative === true && cases.length > 1000, 'too few encode cases');
  for (const c of cases) {
    ok(c.options.favor === 'size', 'a normative case without favor: "size"');
    const { favor, ...rest } = c.options;
    const got = c.kind === 'line' ? Fast.encodeLine(c.input, c.options) : Fast.encode(c.input, c.options);
    ok(got === c.string, `${JSON.stringify(c.options)}: wrote ${got}, expected ${c.string}`);
    const ref = c.kind === 'line' ? Ref.encodeLine(c.input, rest) : Ref.encode(c.input, rest);
    ok(ref === c.string, `reference ${JSON.stringify(rest)}: wrote ${ref}, expected ${c.string}`);
    // One string per line: a LineString and its points give the same string.
    if (c.kind === 'geometry' && c.input.type === 'LineString') {
      const pts = c.input.coordinates.map(([x, y, ...e]) => [y, x, ...e]);
      ok(Fast.encodeLine(pts, c.options) === c.string, `encodeLine differs from encode for ${c.string}`);
    }
    ok(Fast.canonical(c.string) === c.string, `${c.string} isn't its own canonical form`);
  }
});

test('encode-informative.json: the default and "speed" encoders still write these strings, and each is the same geometry as the canonical one', () => {
  const { cases, normative } = load('encode-informative.json');
  ok(normative === false && cases.length > 500, 'too few informative cases');
  for (const c of cases) {
    ok(c.options.favor !== 'size', 'a canonical case in the informative file');
    const got = c.kind === 'line' ? Fast.encodeLine(c.input, c.options) : Fast.encode(c.input, c.options);
    ok(got === c.string, `${JSON.stringify(c.options)}: wrote ${got}, the file has ${c.string}`);
    const size = { ...c.options, favor: 'size' };
    ok(Fast.canonical(got) === (c.kind === 'line' ? Fast.encodeLine(c.input, size) : Fast.encode(c.input, size)), `${got} isn't the geometry favor "size" writes`);
  }
});

test('decode.json: both decoders return every value, the integers divide to it, and canonical() gives the canonical string', () => {
  const { cases } = load('decode.json');
  ok(cases.length > 1000, 'too few decode cases');
  let other = 0, optioned = 0;
  for (const c of cases) {
    const h = Ref.inspect(c.string);
    ok(h.precision === c.precision && h.zPrecision === c.zPrecision && h.mPrecision === c.mPrecision, `${c.string}: precisions ${c.precision}/${c.zPrecision}/${c.mPrecision}, the header says ${h.precision}/${h.zPrecision}/${h.mPrecision}`);
    const want = c.kind === 'line' ? c.line : c.geometry;
    exact(c.kind === 'line' ? Fast.decodeLine(c.string, c.options) : Fast.decode(c.string, c.options), want, `Fast ${c.string}`);
    exact(c.kind === 'line' ? Ref.decodeLine(c.string, c.options) : Ref.decode(c.string, c.options), want, `Ref ${c.string}`);
    if (c.options) { optioned++; ok(Fast.canonical(c.string, c.options) === (c.canonical === true ? c.string : c.canonical), `canonical(${c.string}) with ${JSON.stringify(c.options)}`); }
    const p = [c.precision, c.precision, c.zPrecision, c.mPrecision];
    const div = (pos) => pos.map((q, i) => q / 10 ** p[i]);
    const walk = (x) => (typeof x[0] === 'number' ? div(x) : x.map(walk));
    const fromInts = (g) => (g.geometries ? { type: g.type, geometries: g.geometries.map(fromInts) } : { type: g.type, coordinates: g.coordinates.length ? walk(g.coordinates) : [] });
    exact(c.kind === 'line' ? c.integers.map(div) : fromInts(c.integers), want, `integers ${c.string}`);
    const canonical = c.canonical === true ? c.string : c.canonical;
    if (canonical !== c.string) other++;
    ok(Fast.canonical(c.string) === canonical, `Fast.canonical(${c.string}) is ${Fast.canonical(c.string)}, expected ${canonical}`);
    ok(Ref.canonical(c.string) === canonical, `Ref.canonical(${c.string})`);
  }
  ok(other > 500, `only ${other} strings that aren't canonical`);
  ok(optioned > 20, `only ${optioned} cases with decoder options`);
});

// The fast codec refuses each string three times: after a long valid
// string, after a one-character one, and right after the previous case. A
// code must not depend on what an earlier call left in its module state.
test('invalid.json: both decoders refuse every string with its code, whatever was decoded before', () => {
  const { cases } = load('invalid.json');
  ok(cases.length > 1000, 'too few invalid cases');
  const long = Fast.encode({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) });
  const before = [() => Fast.decode(long), () => Fast.decode('A'), () => {}];
  let optioned = 0;
  for (const c of cases) {
    for (const [name, fn] of c.kind === 'line' ? [['Fast', Fast.decodeLine], ['Ref', Ref.decodeLine]] : [['Fast', Fast.decode], ['Ref', Ref.decode]]) {
      for (const prior of name === 'Fast' ? before : before.slice(2)) {
        prior();
        let code = 'accepted';
        try { fn(c.string, c.options); } catch (e) { code = e.code; }
        ok(code === c.code, `${name} ${c.kind} ${JSON.stringify(c.string)}${c.options ? ' with ' + JSON.stringify(c.options) : ''}: ${code}, expected ${c.code}`);
      }
    }
    if (c.kind === 'geometry') {
      for (const [name, mod] of [['Fast', Fast], ['Ref', Ref]]) {
        let code = 'accepted';
        try { mod.canonical(c.string, c.options); } catch (e) { code = e.code; }
        ok(code === c.code, `${name}.canonical ${JSON.stringify(c.string)}: ${code}, expected ${c.code}`);
      }
    }
    if (c.options) optioned++;
  }
  ok(optioned > 40, `only ${optioned} cases with decoder options`);
});
