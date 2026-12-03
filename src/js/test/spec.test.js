// The worked examples and conformance strings of SPEC.md sections 20 and 21.
// Every string there is the canonical encoder's (favor: 'size'), and the bit
// tables of section 20 are read from SPEC.md and checked against their
// strings.
import { readFileSync } from 'node:fs';
import { test, exact, ok } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

const cases = [
  ['A', { type: 'Point', coordinates: [] }, 5],
  ['Cxl1A1Z-A', { type: 'Point', coordinates: [0, 0] }, 5],
  ['D2QXD4XuAA', { type: 'Point', coordinates: [-180, -90] }, 5],
  ['wvwfrf5qsDv8', { type: 'Point', coordinates: [180, 90] }, 7],
  ['DZqSC6hPP', { type: 'Point', coordinates: [13.40495, 52.52001] }, 5],
  ['HAZGCClk6a', { type: 'Point', coordinates: [13.404954, 52.520008] }, 6],
  ['4EBt5mwg', { type: 'Point', coordinates: [13.4, 52.5] }, 2],
  ['4LBbvrwgDd9eEA', { type: 'Point', coordinates: [500, 500] }, 5],
  ['4MQLAZGCClk6aKrI', { type: 'Point', coordinates: [13.404954, 52.520008, 34.5] }, { precision: 6, zPrecision: 1 }],
  ['4MFgMjBBSydNAh6svhg', { type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6, checksum: true }],
  ['4MDgMjBBSydNArK', { type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6, checksum: 'short' }],
  ['IQ', { type: 'LineString', coordinates: [] }, 5],
  ['ISzHfA1yYg', { type: 'LineString', coordinates: [[1, 2]] }, 5],
  ['IyzHfA1yYg', { type: 'LineString', coordinates: [[1, 2], [1, 2]] }, 5],
  ['IUxl1A1Z-Aeg', { type: 'LineString', coordinates: [[0, 0], [0.00001, 0.00001]] }, 5],
  ['JXO9tgHjZgAJOtsCSe-KJgFAo4', { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] }, 5],
  ['4lAse_qGNkbvrwmTAACAAKJHC', { type: 'LineString', coordinates: [[500000.25, 5340000.5], [500012.75, 5340007], [500025.25, 5340013.5], [500037.75, 5340020]] }, 2],
  ['QQ', { type: 'Polygon', coordinates: [] }, 5],
  ['TcscPQarw4FggA4', { type: 'Polygon', coordinates: [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]] }, 5],
  ['TKxjLqBqz8ABYgECRc8-ULQIUA', { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] }, 5],
  ['bVutuzxsmyoBYgEPHJye0tAkZA', { type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] }, 5],
  ['5Khq2MuoGrPwABFoAAIagMNQA', { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }, 5],
  ['kUljLqBqz8AmHg', { type: 'MultiLineString', coordinates: [[[0, 0]], [[0.00001, -0.00002]]] }, 5],
  ['pA', { type: 'GeometryCollection', geometries: [] }, 5],
  ['pQsx3wNcmICKAElhqAhqA', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] }, 5],
];
// Second spellings of strings above, valid in earlier drafts and refused now.
const refused = [['4KQI', 'NON_CANONICAL'], ['JSzHfA1yYg', 'NON_CANONICAL'], ['IWxl1A1Z-ABJU', 'NON_CANONICAL']];
const size = (o) => (typeof o === 'number' ? { precision: o, favor: 'size' } : { ...o, favor: 'size' });

test('conformance strings: the canonical encoder writes them on both codecs, and both decode them', () => {
  for (const [str, geom, opts] of cases) {
    exact(Ref.decode(str), geom, 'Ref.decode ' + str);
    exact(Fast.decode(str), geom, 'Fast.decode ' + str);
    const sf = Fast.encode(geom, size(opts));
    ok(sf === str, `favor "size" writes ${sf}, SPEC.md has ${str}`);
    ok(Ref.encode(geom, opts) === str, `the reference writes ${Ref.encode(geom, opts)}, SPEC.md has ${str}`);
    ok(Fast.canonical(str) === str, `${str} isn't canonical`);
    // whatever the default encoder writes is the same geometry
    ok(Fast.canonical(Fast.encode(geom, opts)) === str, `the default encoder's string for ${str} isn't the same geometry`);
  }
  for (const [str, code] of refused) {
    for (const [name, fn] of [['Fast', Fast.decode], ['Ref', Ref.decode]]) {
      let got = 'accepted';
      try { fn(str); } catch (e) { got = e.code; }
      ok(got === code, `${name}.decode(${str}): ${got}, SPEC.md says ${code}`);
    }
  }
});

const spec = readFileSync(new URL('../../../SPEC.md', import.meta.url), 'utf8');
const section = (n) => spec.slice(spec.indexOf(`\n## ${n}. `), spec.indexOf(`\n## ${n + 1}. `));
const bitsOf = (str) => [...str].map((c) => Ref.ALPHABET.indexOf(c).toString(2).padStart(6, '0')).join('');
const FENCE = '`'.repeat(3);

test('SPEC.md section 21: every string in the tables is checked above, with its code if it is refused', () => {
  const rows = [...section(21).matchAll(/^\| `([A-Za-z0-9_-]+)` \| (?:`([A-Z_]+)` \|)?/gm)];
  ok(rows.length >= 20, `only ${rows.length} strings found in section 21`);
  for (const [, str, code] of rows) {
    if (code) ok(refused.some((c) => c[0] === str && c[1] === code), `${str} with ${code} from section 21 isn't in this test`);
    else ok(cases.some((c) => c[0] === str), `${str} from section 21 isn't in this test`);
  }
});

test("SPEC.md section 20: each worked example is the canonical encoder's string, and its bit table is that string", () => {
  const examples = section(20).split(/\n### 20\.\d+ /).slice(1);
  ok(examples.length === 4, `${examples.length} examples in section 20`);
  for (const ex of examples) {
    const title = ex.slice(0, ex.indexOf('\n'));
    // The geometry: a json block, an inline GeoJSON object, or a line's coordinates.
    const block = (from) => { const a = ex.indexOf(FENCE, from), b = ex.indexOf(FENCE, a + 3); return ex.slice(ex.indexOf('\n', a) + 1, b); };
    const at = ex.indexOf(FENCE + 'json');
    const inline = ex.match(/`(\{"type"[^`]*)`/), coords = ex.match(/`(\[\[[^`]*)`/);
    const geom = at >= 0 ? JSON.parse(block(at)) : inline ? JSON.parse(inline[1]) : { type: 'LineString', coordinates: JSON.parse(coords[1]) };
    const [, p, str, chars, nbits] = ex.match(/at precision (\d+)[^`]* is `([A-Za-z0-9_-]+)`: (\d+) characters, (\d+) bits/i);
    const sf = Fast.encode(geom, { precision: Number(p), favor: 'size' });
    ok(sf === str, `${title}: favor "size" writes ${sf}, SPEC.md has ${str}`);
    ok(Ref.encode(geom, Number(p)) === str, `${title}: the reference writes another string`);
    exact(Fast.decode(str), Ref.decode(str), title);
    let bits = '';
    for (const line of block(ex.indexOf(str)).split('\n')) {
      if (line === '') break; // 20.1 follows its fields with the characters
      const m = line.match(/^([01]+(?: [01]+)*)(?: {2,}|$)/);
      if (m) bits += m[1].replace(/ /g, '');
    }
    const all = bitsOf(str);
    ok(str.length === Number(chars) && bits.length === Number(nbits), `${title}: ${str.length} characters and ${bits.length} bits in the table, SPEC.md says ${chars} and ${nbits}`);
    ok(all.startsWith(bits) && /^0{0,5}$/.test(all.slice(bits.length)), `${title}: the bit table isn't the string's bits\n  table  ${bits}\n  string ${all}`);
    // a string another encoder writes for the same geometry, when the example names one
    const other = ex.match(/writes `([A-Za-z0-9_-]+)`, (\d+) bits/);
    if (other) {
      ok(Fast.encode(geom, Number(p)) === other[1], `${title}: the default encoder writes ${Fast.encode(geom, Number(p))}, SPEC.md has ${other[1]}`);
      ok(Fast.canonical(other[1]) === str, `${title}: ${other[1]} isn't the same geometry`);
      ok(/^0{0,5}$/.test(bitsOf(other[1]).slice(Number(other[2]))) && other[1].length === Math.ceil(Number(other[2]) / 6), `${title}: ${other[1]} isn't ${other[2]} bits`);
    }
  }
});

test('SPEC.md section 7: the table of first-position codes is the one both codecs use', () => {
  const rows = [...section(7).matchAll(/^\| (\d) \| (\d+) \| (\d+) \| (-?\d+) \| [^|]+ \| (\d+) \| (\d+) \| (-?\d+) \|/gm)];
  ok(rows.length === 8, `${rows.length} rows in the table of section 7`);
  for (const [, p, bA, TA, offA, bB, TB, offB] of rows) {
    const a = Ref.ANCHOR[Number(p)];
    ok(a.bA === Number(bA) && a.TA === Number(TA) && a.offA === Number(offA) && a.bB === Number(bB) && a.TB === Number(TB) && a.offB === Number(offB), `precision ${p}: SPEC.md and the reference differ`);
  }
  // one string per precision whose first position is the first short code, and one just before it
  for (let p = 0; p < 8; p++) {
    const a = Ref.ANCHOR[p], f = 10 ** p;
    for (const [lat, lng] of [[-a.offA, -a.offB], [-a.offA - 1, -a.offB - 1], [-a.offA + a.TA - 1, -a.offB + a.TB - 1], [-a.offA + a.TA, -a.offB + a.TB]]) {
      const wrap = (v, max, n) => (v > max ? v - n : v < -max ? v + n : v);
      const g = { type: 'Point', coordinates: [wrap(lng, 180 * f, a.NB) / f, wrap(lat, 90 * f, a.NA) / f] };
      const s = Fast.encode(g, p);
      exact(Fast.decode(s), g, `precision ${p} at ${lat}, ${lng}`);
      ok(Ref.encode(g, p) === s, `precision ${p}: the codecs write different first positions`);
    }
  }
});

test('the three real-world samples of the README decode exactly', () => {
  const samples = [
    ['DXzlc65_K', { type: 'Point', coordinates: [14.41866, 50.0891] }, 5],
    ['U6-EgwypdYOSOLEubRTJXU', { type: 'Polygon', coordinates: [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]] }, 6],
  ];
  for (const [str, geom, p] of samples) {
    ok(Fast.encode(geom, p) === str, 'Fast.encode ' + str);
    exact(Fast.decode(str), geom, 'Fast.decode ' + str);
    exact(Ref.decode(str), geom, 'Ref.decode ' + str);
  }
});

// ---------------------------------------------------------------- section 23, the binary form

const binary = spec.slice(spec.indexOf('\n## 23. '));
const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
const unhex = (s) => Uint8Array.from(s.trim() ? s.trim().split(' ') : [], (x) => parseInt(x, 16));
const codeOf = (fn, x) => { try { fn(x); return 'accepted'; } catch (e) { return e.code; } };

test('SPEC.md section 23.9: the value of every conformance string, with its number of payload bits', () => {
  const rows = [...binary.matchAll(/^\| `([A-Za-z0-9_-]+)` \| (\d+) \| `([0-9a-f]{2}(?: [0-9a-f]{2})*)`/gm)];
  ok(rows.length >= 22, `only ${rows.length} values found in section 23.9`);
  for (const [, str, bits, value] of rows) {
    const c = cases.find((x) => x[0] === str);
    ok(c, `${str} from section 23.9 isn't a conformance string of section 21`);
    const v = unhex(value);
    ok(hex(Fast.toBytes(str)) === value && hex(Ref.toBytes(str)) === value, `the value of ${str} is ${hex(Ref.toBytes(str))}, SPEC.md has ${value}`);
    ok(Fast.fromBytes(v) === str && Ref.fromBytes(v) === str, `${value} doesn't turn into ${str}`);
    exact(Fast.decodeBytes(v), c[1], 'Fast.decodeBytes ' + value);
    exact(Ref.decodeBytes(v), c[1], 'Ref.decodeBytes ' + value);
    ok(hex(Fast.encodeBytes(c[1], size(c[2]))) === value, `favor "size" writes another value for ${str}`);
    ok(hex(Ref.encodeBytes(c[1], c[2])) === value, `the reference writes another value for ${str}`);
    ok(hex(Fast.canonicalBytes(v)) === value, `${value} isn't canonical`);
    ok(Ref.inspectBytes(v).bits === Number(bits) && Ref.inspect(str).bits === Number(bits), `${str} has ${Ref.inspect(str).bits} payload bits, SPEC.md says ${bits}`);
    ok(v.length === Math.ceil(bits / 8) + (c[2].checksum === true ? 4 : c[2].checksum === 'short' ? 2 : 0), `${value} isn't ceil(B / 8) bytes and its check`);
  }
  // The three longer examples of section 20 are in the text above the table.
  const worked = [...binary.matchAll(/`([0-9a-f]{2}(?: [0-9a-f]{2})+)` \((20\.\d), (\d+) bits in (\d+) bytes\)/g)];
  ok(worked.length === 3, `${worked.length} worked examples in section 23.9`);
  const strings = { 20.2: 'JXO9tgHjZgAJOtsCSe-KJgFAo4', 20.3: 'TKxjLqBqz8ABYgECRc8-ULQIUA', 20.4: 'bVutuzxsmyoBYgEPHJye0tAkZA' };
  for (const [, value, where, bits, bytes] of worked) {
    const str = strings[where];
    ok(hex(Fast.toBytes(str)) === value && hex(Ref.toBytes(str)) === value, `the value of the example of ${where} isn't ${value}`);
    ok(Ref.inspect(str).bits === Number(bits) && unhex(value).length === Number(bytes), `the example of ${where}: its bits or bytes are wrong`);
  }
  for (const [str] of cases) ok(rows.some((r) => r[1] === str) || Object.values(strings).includes(str), `${str} of section 21 has no value in section 23.9`);
});

test('SPEC.md section 23.9: every refused value is refused with its code by both codecs', () => {
  const table = binary.slice(binary.indexOf('Some values a decoder refuses'));
  const rows = [...table.matchAll(/^\| (no bytes|`[0-9a-f]{2}(?: [0-9a-f]{2})*`) \| `([A-Z_]+)` \|/gm)];
  ok(rows.length >= 10, `only ${rows.length} refused values found in section 23.9`);
  for (const [, value, code] of rows) {
    const v = unhex(value === 'no bytes' ? '' : value.slice(1, -1));
    for (const [name, fn] of [['Fast.decodeBytes', Fast.decodeBytes], ['Ref.decodeBytes', Ref.decodeBytes], ['Fast.fromBytes', Fast.fromBytes], ['Ref.fromBytes', Ref.fromBytes]]) {
      ok(codeOf(fn, v) === code, `${name}(${value}): ${codeOf(fn, v)}, SPEC.md says ${code}`);
    }
  }
});

test('SPEC.md sections 23.1 and 23.5 to 23.7: the first bytes, and the examples in the text', () => {
  // [first, last, type, precision]: the table of section 23.1
  const TABLE = [
    [0x00, 0x0f, 'Point', 5], [0x10, 0x1f, 'Point', 6], [0x20, 0x2f, 'LineString', 5], [0x30, 0x3f, 'LineString', 6],
    [0x40, 0x4f, 'Polygon', 5], [0x50, 0x5f, 'Polygon', 6], [0x60, 0x6f, 'MultiPolygon', 5], [0x70, 0x7f, 'MultiPolygon', 6],
    [0x80, 0x87, 'MultiPoint', 5], [0x88, 0x8f, 'MultiPoint', 6], [0x90, 0x97, 'MultiLineString', 5], [0x98, 0x9f, 'MultiLineString', 6],
    [0xa0, 0xa7, 'GeometryCollection', 5], [0xa8, 0xaf, 'GeometryCollection', 6], [0xb0, 0xb7, 'LineString', 7], [0xb8, 0xbf, 'Polygon', 7],
    [0xc0, 0xc3, 'Point', 7], [0xc4, 0xc7, 'MultiPoint', 7], [0xc8, 0xcb, 'MultiLineString', 7], [0xcc, 0xcf, 'MultiPolygon', 7], [0xd0, 0xd3, 'GeometryCollection', 7],
    [0xd4, 0xdf, 'reserved'], [0xe0, 0xef, 'extended'], [0xf0, 0xff, 'reserved'],
  ];
  const h2 = (x) => x.toString(16).padStart(2, '0');
  const first = binary.slice(binary.indexOf('### 23.1 '), binary.indexOf('### 23.2 '));
  let next = 0;
  for (const [lo, hi, type, precision] of TABLE) {
    ok(lo === next, 'the table here has a gap'); next = hi + 1;
    ok(first.includes(`\`${h2(lo)}\` to \`${h2(hi)}\``), `section 23.1 has no row for ${h2(lo)} to ${h2(hi)}`);
    for (let b = lo; b <= hi; b++) {
      // A reserved first byte is UNSUPPORTED_VERSION whatever follows. So is
      // extended type 7, which is the first bytes ee and ef.
      const v = Uint8Array.from([b, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
      const reserved = type === 'reserved' || (type === 'extended' && b >= 0xee);
      ok((codeOf(Fast.decodeBytes, v) === 'UNSUPPORTED_VERSION') === reserved && (codeOf(Ref.decodeBytes, v) === 'UNSUPPORTED_VERSION') === reserved, `first byte ${h2(b)}: ${codeOf(Ref.decodeBytes, v)}`);
      // Asked for a line, every short header but a LineString's is WRONG_TYPE.
      if (precision) ok((codeOf(Fast.decodeLineBytes, v) === 'WRONG_TYPE') === (type !== 'LineString') && (codeOf(Ref.decodeLineBytes, v) === 'WRONG_TYPE') === (type !== 'LineString'), `first byte ${h2(b)} as a line`);
    }
    if (!precision) continue;
    // What the encoders write for that type and precision starts in the row.
    const some = { Point: [1, 2], LineString: [[1, 2], [3, 4]], MultiPoint: [[1, 2]], Polygon: [[[0, 0], [1, 0], [1, 1], [0, 0]]], MultiLineString: [[[1, 2], [3, 4]]], MultiPolygon: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] }[type];
    const empty = type === 'GeometryCollection' ? { type, geometries: [] } : { type, coordinates: [] };
    const full = type === 'GeometryCollection' ? { type, geometries: [{ type: 'Point', coordinates: [1, 2] }] } : { type, coordinates: some };
    for (const g of [empty, full]) for (const enc of [Fast.encodeBytes, Ref.encodeBytes]) {
      const b = enc(g, { precision })[0];
      ok(b >= lo && b <= hi, `${type} at precision ${precision} starts with ${h2(b)}, outside ${h2(lo)} to ${h2(hi)}`);
    }
  }
  ok(next === 256, 'the table here stops early');
  // The examples of section 23.6, each stated in the text.
  const pairs = [['A', '00', 5], ['wA', 'c0', 7], ['4CB28DI', 'e0 20 76 f0 32', 40], ['4CBa1JU', 'e0 20 5a d4 95 00', 41]];
  for (const [str, value, bits] of pairs) {
    ok(binary.includes('`' + str + '`') && binary.includes('`' + value + '`'), `${str} or ${value} is no longer in section 23`);
    ok(hex(Fast.toBytes(str)) === value && hex(Ref.toBytes(str)) === value && Fast.fromBytes(unhex(value)) === str && Ref.fromBytes(unhex(value)) === str, `${str} and ${value} don't correspond`);
    ok(Ref.inspect(str).bits === bits, `${str} has ${Ref.inspect(str).bits} payload bits, not ${bits}`);
  }
  exact(Fast.decode('4CB28DI'), { type: 'Point', coordinates: [0, 0] }, '4CB28DI');
  exact(Fast.decode('4CBa1JU'), { type: 'Point', coordinates: [-180, -90] }, '4CBa1JU');
  // Section 23.5: the same bits, another answer. And 62 50 of section 23.7.
  const answers = [
    [Fast.decode, 'QS', 'TRUNCATED'], [Ref.decode, 'QS', 'TRUNCATED'], [Fast.decodeBytes, unhex('41 20'), 'NON_CANONICAL'], [Ref.decodeBytes, unhex('41 20'), 'NON_CANONICAL'],
    [Fast.decode, 'w', 'TRUNCATED'], [Ref.decode, 'w', 'TRUNCATED'], [Fast.decodeBytes, unhex('c0'), 'accepted'], [Ref.decodeBytes, unhex('c0'), 'accepted'],
    [Fast.decodeBytes, unhex('00 00'), 'TRAILING_DATA'], [Ref.decodeBytes, unhex('00 00'), 'TRAILING_DATA'], [Fast.decodeBytes, unhex('62 50'), 'accepted'], [Ref.decodeBytes, unhex('62 50'), 'accepted'],
  ];
  for (const [fn, x, code] of answers) ok(codeOf(fn, x) === code, `${fn.name}(${typeof x === 'string' ? x : hex(x)}): ${codeOf(fn, x)}, SPEC.md says ${code}`);
  ok(codeOf(Fast.decode, 'bP') !== 'accepted' && codeOf(Ref.decode, 'bP') !== 'accepted', 'bP is a valid string after all');
  // Section 23.7: CYlrU1wjl is a Point as a string, and a Polygon when its characters are taken for bytes.
  const chars = Uint8Array.from('CYlrU1wjl', (c) => c.charCodeAt(0));
  exact(Fast.decode('CYlrU1wjl'), { type: 'Point', coordinates: [0.92517, -32.7711] }, 'CYlrU1wjl');
  exact(Fast.decodeBytes(chars), { type: 'Polygon', coordinates: [[[82.2271, 68.29298], [82.2272, 68.29291], [82.2271, 68.29298]]] }, 'CYlrU1wjl as bytes');
  exact(Ref.decodeBytes(chars), Fast.decodeBytes(chars), 'CYlrU1wjl as bytes, reference');
  ok(codeOf((v) => Fast.decodeBytes(v, { checksum: true }), chars) === 'CHECKSUM', "a required check doesn't refuse the characters of a string");
});
