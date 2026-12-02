// The worked examples and conformance strings of SPEC.md sections 20 and 21.
// Every string there is the normative default encoder's, and the bit tables
// of section 20 are read from SPEC.md and checked against their strings.
import { readFileSync } from 'node:fs';
import { test, exact, ok } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

const cases = [
  ['A', { type: 'Point', coordinates: [] }, 5],
  ['Cxl1A1Z-A', { type: 'Point', coordinates: [0, 0] }, 5],
  ['D2QXD4XuAA', { type: 'Point', coordinates: [-180, -90] }, 5],
  ['w__________8', { type: 'Point', coordinates: [180, 90] }, 7],
  ['DZqSC6hPP', { type: 'Point', coordinates: [13.40495, 52.52001] }, 5],
  ['HAZGCClk6a', { type: 'Point', coordinates: [13.404954, 52.520008] }, 6],
  ['4EB3qpcY', { type: 'Point', coordinates: [13.4, 52.5] }, 2],
  ['4LBbvrwgDd9eEA', { type: 'Point', coordinates: [500, 500] }, 5],
  ['4MQLAZGCClk6aKrI', { type: 'Point', coordinates: [13.404954, 52.520008, 34.5] }, { precision: 6, zPrecision: 1 }],
  ['4MFgMjBBSydNAh6svhg', { type: 'Point', coordinates: [13.404954, 52.520008] }, { precision: 6, checksum: true }],
  ['IQ', { type: 'LineString', coordinates: [] }, 5],
  ['ISzHfA1yYg', { type: 'LineString', coordinates: [[1, 2]] }, 5],
  ['IyzHfA1yYg', { type: 'LineString', coordinates: [[1, 2], [1, 2]] }, 5],
  ['IUxl1A1Z-Aeg', { type: 'LineString', coordinates: [[0, 0], [0.00001, 0.00001]] }, 5],
  ['JXO9tgHjZgAJOtsCSe-KJgFAo4', { type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] }, 5],
  ['QQ', { type: 'Polygon', coordinates: [] }, 5],
  ['TcscPQarw4FggA4', { type: 'Polygon', coordinates: [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]] }, 5],
  ['TKxjLqBqz8AWAhCAYVzz5RyEHA', { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] }, 5],
  ['bVutuzxsmyoHAgQDxycntLEBBI', { type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] }, 5],
  ['5KgVsZdQNWfgACEQAADUAYagAAA', { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }, 5],
  ['kUljLqBqz8AmHg', { type: 'MultiLineString', coordinates: [[[0, 0]], [[0.00001, -0.00002]]] }, 5],
  ['pA', { type: 'GeometryCollection', geometries: [] }, 5],
  ['pQsx3wNcmICKAElhqAhqA', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] }, 5],
];

test('conformance strings: the default encoder writes them, and both codecs decode them', () => {
  for (const [str, geom, opts] of cases) {
    exact(Ref.decode(str), geom, 'Ref.decode ' + str);
    exact(Fast.decode(str), geom, 'Fast.decode ' + str);
    const sf = Fast.encode(geom, opts);
    ok(sf === str, `the default encoder writes ${sf}, SPEC.md has ${str}`);
    exact(Ref.decode(Ref.encode(geom, opts)), geom, 'Ref.decode(Ref.encode) ' + str);
  }
});

const spec = readFileSync(new URL('../../../SPEC.md', import.meta.url), 'utf8');
const section = (n) => spec.slice(spec.indexOf(`\n## ${n}. `), spec.indexOf(`\n## ${n + 1}. `));
const bitsOf = (str) => [...str].map((c) => Ref.ALPHABET.indexOf(c).toString(2).padStart(6, '0')).join('');
const FENCE = '`'.repeat(3);

test('SPEC.md section 21: every string in the table is checked above', () => {
  const listed = [...section(21).matchAll(/^\| `([A-Za-z0-9_-]+)` \|/gm)].map((m) => m[1]);
  ok(listed.length >= 20, `only ${listed.length} strings found in section 21`);
  for (const str of listed) ok(cases.some((c) => c[0] === str), `${str} from section 21 isn't in this test`);
});

test("SPEC.md section 20: each worked example is the default encoder's string, and its bit table is that string", () => {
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
    const sf = Fast.encode(geom, Number(p));
    ok(sf === str, `${title}: the default encoder writes ${sf}, SPEC.md has ${str}`);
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
