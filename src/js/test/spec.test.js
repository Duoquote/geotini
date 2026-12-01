// The worked examples and conformance strings of SPEC.md sections 20 and 21.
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
  ['TKxjLqBqz8ABYgECRc8-ULQIUA', { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] }, 5],
  ['bVutuzxsmyoBYgEPHJye0tAkZA', { type: 'MultiPolygon', coordinates: [[[[2.3522, 48.8566], [2.3532, 48.8566], [2.3532, 48.8572], [2.3522, 48.8566]]], [[[2.3541, 48.857], [2.3546, 48.857], [2.3546, 48.8575], [2.3541, 48.8575], [2.3541, 48.857]]]] }, 5],
  ['5Khq2MuoGrPwABFoAAIagMNQA', { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] }, 5],
  ['kUljLqBqz8AmHg', { type: 'MultiLineString', coordinates: [[[0, 0]], [[0.00001, -0.00002]]] }, 5],
  ['pA', { type: 'GeometryCollection', geometries: [] }, 5],
  ['pQsx3wNcmICKAElhqAhqA', { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] }, 5],
];

test('conformance strings decode on both codecs and the reference writes them', () => {
  for (const [str, geom, opts] of cases) {
    exact(Ref.decode(str), geom, 'Ref.decode ' + str);
    exact(Fast.decode(str), geom, 'Fast.decode ' + str);
    ok(Ref.encode(geom, opts) === str, 'Ref.encode ' + str);
    const sf = Fast.encode(geom, opts);
    exact(Ref.decode(sf), geom, 'Ref.decode(Fast.encode) ' + str);
    exact(Fast.decode(sf), geom, 'Fast.decode(Fast.encode) ' + str);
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
