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
