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
//
// The binary form (SPEC.md section 23) is in the same cases: `binary` is the
// value of a case's string, in hexadecimal, and what the case says of the
// string it says of the value. binary-decode.json and binary-invalid.json
// hold the cases a string can't carry.
import { readFileSync } from 'node:fs';
import { test, ok, exact } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

const load = (name) => JSON.parse(readFileSync(new URL(`../../../vectors/${name}`, import.meta.url), 'utf8'));
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (h) => Uint8Array.from(h.match(/../g) || [], (x) => parseInt(x, 16));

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

// ---------------------------------------------------------------- the binary form

test('encode.json and encode-informative.json: the encoders write each value in binary, and it is the value of the case\'s string', () => {
  let n = 0;
  for (const file of ['encode.json', 'encode-informative.json']) {
    for (const c of load(file).cases) {
      const got = c.kind === 'line' ? Fast.encodeLineBytes(c.input, c.options) : Fast.encodeBytes(c.input, c.options);
      ok(got instanceof Uint8Array && hex(got) === c.binary, `${file} ${JSON.stringify(c.options)}: wrote ${hex(got)}, expected ${c.binary} (${c.string})`);
      if (file === 'encode.json') {
        const { favor, ...rest } = c.options;
        const ref = c.kind === 'line' ? Ref.encodeLineBytes(c.input, rest) : Ref.encodeBytes(c.input, rest);
        ok(hex(ref) === c.binary, `reference ${JSON.stringify(rest)}: wrote ${hex(ref)}, expected ${c.binary}`);
        ok(hex(Fast.canonicalBytes(got)) === c.binary, `${c.binary} isn't its own canonical form`);
      }
      // One value per line.
      if (c.kind === 'geometry' && c.input.type === 'LineString') {
        const pts = c.input.coordinates.map(([x, y, ...e]) => [y, x, ...e]);
        ok(hex(Fast.encodeLineBytes(pts, c.options)) === c.binary, `encodeLineBytes differs from encodeBytes for ${c.string}`);
      }
      for (const [name, M] of [['Fast', Fast], ['Ref', Ref]]) {
        ok(hex(M.toBytes(c.string)) === c.binary, `${name}.toBytes(${c.string})`);
        ok(M.fromBytes(got) === c.string, `${name}.fromBytes(${c.binary})`);
      }
      n++;
    }
  }
  ok(n > 2500, `only ${n} cases`);
});

// What a case says of its string it says of its value, under the same
// options. A value is never longer than its string, so a maxLength the
// string passes the value passes too. binary-decode.json has the cases whose
// options are for the value alone, and there the string is converted without
// them.
test('decode.json and binary-decode.json: both decoders return every value\'s geometry, convert both ways, and give the canonical value', () => {
  let n = 0, other = 0, optioned = 0, targets = 0;
  for (const file of ['decode.json', 'binary-decode.json']) {
    const { cases, normative } = load(file);
    ok(normative === true, `${file} isn't normative`);
    for (const c of cases) {
      const value = unhex(c.binary), want = c.kind === 'line' ? c.line : c.geometry, own = file === 'decode.json' ? c.options : undefined;
      ok(value.length <= c.string.length, `${c.binary} is longer than ${c.string}`);
      for (const [name, M] of [['Fast', Fast], ['Ref', Ref]]) {
        exact(c.kind === 'line' ? M.decodeLineBytes(value, c.options) : M.decodeBytes(value, c.options), want, `${name} ${c.binary}`);
        ok(M.fromBytes(value, c.options) === c.string, `${name}.fromBytes(${c.binary}) isn't ${c.string}`);
        ok(hex(M.toBytes(c.string, own)) === c.binary, `${name}.toBytes(${c.string}) isn't ${c.binary}`);
        const canon = c.canonical === true ? c.binary : c.canonicalBinary;
        ok(hex(M.canonicalBytes(value, c.options)) === canon, `${name}.canonicalBytes(${c.binary})`);
        if (c.canonical !== true) ok(hex(M.toBytes(c.canonical)) === c.canonicalBinary, `${name}: canonicalBinary isn't the value of canonical for ${c.string}`);
        // at a target: the canonical string and value there
        if (c.to) {
          ok(hex(M.canonicalBytes(value, { ...c.options, to: c.to })) === c.canonicalBinaryTo, `${name}.canonicalBytes(${c.binary}) at ${JSON.stringify(c.to)}`);
          ok(M.canonical(c.string, { to: c.to }) === c.canonicalTo, `${name}.canonical(${c.string}) at ${JSON.stringify(c.to)}`);
          ok(hex(M.toBytes(c.canonicalTo)) === c.canonicalBinaryTo, `${name}: canonicalBinaryTo isn't the value of canonicalTo`);
          targets++;
        }
      }
      const h = Ref.inspectBytes(value, c.options);
      ok(h.precision === c.precision && h.zPrecision === c.zPrecision && h.mPrecision === c.mPrecision, `${c.binary}: precisions`);
      if (c.canonical !== true) other++;
      if (c.options) optioned++;
      n++;
    }
  }
  ok(n > 4000 && other > 500 && optioned > 30 && targets >= 12, `${n} cases, ${other} that aren't canonical, ${optioned} with options, ${targets / 2} with a target`);
});

// As for strings, the fast codec refuses each value three times: after a
// long valid value, after a one-byte one, and right after the previous case.
test('binary-invalid.json: both decoders refuse every value with its code, whatever was decoded before, and so do fromBytes and canonicalBytes', () => {
  const { cases, normative } = load('binary-invalid.json');
  ok(normative === true && cases.length > 3000, 'too few invalid values');
  const long = Fast.encodeBytes({ type: 'LineString', coordinates: Array.from({ length: 3000 }, (_, i) => [i * 0.001, i * 0.002]) });
  const before = [() => Fast.decodeBytes(long), () => Fast.decodeBytes(Uint8Array.of(0)), () => {}];
  let optioned = 0;
  const codes = new Set();
  for (const c of cases) {
    const value = unhex(c.binary);
    for (const [name, fn] of c.kind === 'line' ? [['Fast', Fast.decodeLineBytes], ['Ref', Ref.decodeLineBytes]] : [['Fast', Fast.decodeBytes], ['Ref', Ref.decodeBytes]]) {
      for (const prior of name === 'Fast' ? before : before.slice(2)) {
        prior();
        let code = 'accepted';
        try { fn(value, c.options); } catch (e) { code = e.code; }
        ok(code === c.code, `${name} ${c.kind} ${c.binary}${c.options ? ' with ' + JSON.stringify(c.options) : ''}: ${code}, expected ${c.code}`);
      }
    }
    if (c.kind === 'geometry') {
      for (const [name, fn] of [['Fast.fromBytes', Fast.fromBytes], ['Ref.fromBytes', Ref.fromBytes], ['Fast.canonicalBytes', Fast.canonicalBytes], ['Ref.canonicalBytes', Ref.canonicalBytes]]) {
        let code = 'accepted';
        try { fn(value, c.options); } catch (e) { code = e.code; }
        ok(code === c.code, `${name} ${c.binary}: ${code}, expected ${c.code}`);
      }
    }
    codes.add(c.code);
    if (c.options) optioned++;
  }
  ok(optioned > 40, `only ${optioned} cases with decoder options`);
  ok(codes.size === 12 && !codes.has('BAD_CHARACTER'), `the codes of a value: ${[...codes]}`);
});

// A string that's refused has no value: toBytes refuses it with the code
// decode gives it.
test('invalid.json: toBytes refuses every string with its code', () => {
  for (const c of load('invalid.json').cases) {
    if (c.kind !== 'geometry') continue;
    for (const [name, M] of [['Fast', Fast], ['Ref', Ref]]) {
      let code = 'accepted';
      try { M.toBytes(c.string, c.options); } catch (e) { code = e.code; }
      ok(code === c.code, `${name}.toBytes ${JSON.stringify(c.string)}: ${code}, expected ${c.code}`);
    }
  }
});
