// Every geometry type, the empties, Z and M, the checksum, nesting, and the
// six predictor modes at block boundaries.
import { test, exact, throws } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';
import { corpus } from './corpus.js';
import * as Polytini from '@duoquote/polytini';

test('all six modes at block-boundary lengths, open and closed, through decode and decodeLine', () => {
  for (const m of [1, 2, 3, 4, 5, 6, 15, 16, 17, 18, 19, 32, 33, 34, 35, 50]) {
    for (const closed of [false, true]) {
      if (closed && m < 2) continue;
      const pts = [];
      let lat = 51.5, lng = -0.1;
      for (let i = 0; i < m; i++) {
        pts.push([Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
        if (i % 5 === 0) lng += 0.0004;
        else if (i % 5 === 1) lat += 0.0003;
        else if (i % 5 === 3) lng -= 0.0002;
        else if (i % 5 === 4) lat -= 0.0001; // i % 5 === 2 repeats a point
      }
      if (closed) pts.push(pts[0].slice());
      const geom = { type: 'LineString', coordinates: pts }, ll = pts.map(([x, y]) => [y, x]);
      for (let mode = 0; mode <= 5; mode++) {
        const s = Ref.encode(geom, { precision: 6, mode });
        exact(Fast.decode(s), geom, `Fast m=${m} closed=${closed} mode=${mode}`);
        exact(Ref.decode(s), geom, `Ref m=${m} closed=${closed} mode=${mode}`);
        exact(Fast.decodeLine(s), ll, `Fast.decodeLine m=${m} closed=${closed} mode=${mode}`);
      }
    }
  }
});

test('all-zero and sparse blocks over several blocks', () => {
  const g = { type: 'LineString', coordinates: Array.from({ length: 60 }, (_, i) => [10 + (i === 20 || i === 45 ? 0.00001 : 0), 50]) };
  for (const mode of [0, 1, 4]) exact(Fast.decode(Ref.encode(g, { precision: 5, mode })), g, `mode=${mode}`);
  const s = Fast.encode(g, 5);
  exact(Ref.decode(s), g, 'Ref(Fast)');
  exact(Fast.decode(s), g, 'Fast(Fast)');
});

test('all seven types and the empties at precisions 0 to 12, with and without the checksum', () => {
  const geoms = [
    { type: 'Point', coordinates: [] },
    { type: 'Point', coordinates: [14.41866, 50.0891] },
    { type: 'MultiPoint', coordinates: [] },
    { type: 'MultiPoint', coordinates: [[0, 0], [10, 20], [-10, -20], [10, 20]] },
    { type: 'LineString', coordinates: [] },
    { type: 'LineString', coordinates: [[1, 2]] },
    { type: 'MultiLineString', coordinates: [] },
    { type: 'MultiLineString', coordinates: [[], [[0, 0], [1, 1]], [[1, 1], [2, 2], [2, 3]], [[5, 5]]] },
    { type: 'Polygon', coordinates: [] },
    { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
    { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1]]] },
    { type: 'MultiPolygon', coordinates: [] },
    { type: 'MultiPolygon', coordinates: [[], [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], [[0.5, 0.5], [1, 0.5], [1, 1], [0.5, 0.5]]]] },
    { type: 'GeometryCollection', geometries: [] },
    { type: 'GeometryCollection', geometries: [
      { type: 'Point', coordinates: [] },
      { type: 'Point', coordinates: [13.4, 52.5] },
      { type: 'Polygon', coordinates: [[[13.4, 52.5], [13.401, 52.5], [13.401, 52.501], [13.4, 52.501], [13.4, 52.5]]] },
      { type: 'GeometryCollection', geometries: [{ type: 'MultiPoint', coordinates: [[13.4, 52.5], [13.41, 52.51]] }] },
    ] },
  ];
  for (const g of geoms) {
    for (const p of [0, 3, 5, 6, 7, 8, 12]) {
      for (const checksum of [false, true]) {
        const sf = Fast.encode(g, { precision: p, checksum }), sr = Ref.encode(g, { precision: p, checksum });
        const w = p >= 5 ? g : Ref.decode(sr);
        exact(Fast.decode(sf), w, `Fast ${g.type} p=${p} crc=${checksum}`);
        exact(Ref.decode(sf), w, `Ref(Fast) ${g.type} p=${p} crc=${checksum}`);
        exact(Fast.decode(sr), w, `Fast(Ref) ${g.type} p=${p} crc=${checksum}`);
      }
    }
  }
});

test('Z and M, on split modes too', () => {
  const g3 = { type: 'Polygon', coordinates: [[[13.4, 52.5, 34.5], [13.401, 52.5, 34.5], [13.401, 52.501, 35.2], [13.4, 52.501, 35.2], [13.4, 52.5, 34.5]]] };
  for (let mode = 0; mode <= 5; mode++) {
    const s = Ref.encode(g3, { precision: 6, zPrecision: 1, mode });
    exact(Fast.decode(s), g3, `3D mode=${mode}`);
    exact(Ref.decode(s), g3, `3D Ref mode=${mode}`);
  }
  const g4 = { type: 'LineString', coordinates: Array.from({ length: 40 }, (_, i) => [Number((13.4 + i * 0.0001).toFixed(6)), Number((52.5 + i * 0.00005).toFixed(6)), Number((100 + i * 0.5).toFixed(1)), 1700000000 + i]) };
  for (const checksum of [false, true]) {
    const s = Fast.encode(g4, { precision: 6, zPrecision: 1, mPrecision: 0, checksum });
    exact(Fast.decode(s), g4, `4D crc=${checksum}`);
    exact(Ref.decode(s), g4, `4D Ref crc=${checksum}`);
  }
});

test('collections nest 32 deep and no deeper', () => {
  let deep = { type: 'Point', coordinates: [0, 0] };
  for (let i = 0; i < 32; i++) deep = { type: 'GeometryCollection', geometries: [deep] };
  const s = Fast.encode(deep, 5);
  exact(Fast.decode(s), deep, 'Fast');
  exact(Ref.decode(s), deep, 'Ref');
  const deeper = { type: 'GeometryCollection', geometries: [deep] };
  throws(() => Fast.encode(deeper, 5), (e) => e instanceof RangeError, 'Fast');
  throws(() => Ref.encode(deeper, 5), (e) => e instanceof RangeError, 'Ref');
});

// The input rounded the way polytini rounds, one path at a time.
const rounded = (g, p) => {
  const path = (c) => Polytini.decode(Polytini.encode(c.map(([x, y]) => [y, x]), p), p).map(([y, x]) => [x, y]);
  const walk = (c, depth) => (depth === 0 ? path(c) : c.map((x) => walk(x, depth - 1)));
  const depth = { MultiPoint: 0, LineString: 0, MultiLineString: 1, Polygon: 1, MultiPolygon: 2 };
  if (g.type === 'GeometryCollection') return { type: g.type, geometries: g.geometries.map((x) => rounded(x, p)) };
  if (g.type === 'Point') return { type: g.type, coordinates: g.coordinates.length ? path([g.coordinates])[0] : [] };
  return { type: g.type, coordinates: walk(g.coordinates, depth[g.type]) };
};

test('the synthetic corpus: the input rounded like polytini, on both decoders, every favor setting, with and without the checksum', () => {
  for (const { name, precision, options, dims, geometry } of corpus()) {
    const w = dims === 2 && name !== 'wide' ? rounded(geometry, precision) : null;
    for (const favor of [undefined, 'size', 'speed']) {
      for (const checksum of [false, true]) {
        const o = typeof options === 'number' ? { precision: options, favor, checksum } : { ...options, favor, checksum };
        const s = Fast.encode(geometry, o), back = Fast.decode(s);
        exact(back, Ref.decode(s), `${name} ${JSON.stringify(o)}`);
        if (w) exact(back, w, `${name} against polytini ${JSON.stringify(o)}`);
      }
    }
  }
});

test('encodeLine honours zPrecision and mPrecision like encode, on both codecs', () => {
  const lines = [
    [[[50, 14, 300], [50.001, 14.001, 301]], { precision: 5, zPrecision: 2 }],
    [[[1, 2, 3], [4, 5, 6], [1, 2, 3]], { precision: 5, zPrecision: 2 }],
    [Array.from({ length: 70 }, (_, i) => [52.5 + i * 0.00005, 13.4 + i * 0.0001, 34.5 + i * 0.1, 1700000000 + i * 5]), { precision: 6, zPrecision: 1, mPrecision: 0 }],
    [[[0, 0, 1.25, 2.5]], { precision: 7, zPrecision: 2, mPrecision: 1, checksum: true }],
    [[[10, 20, 0.123456789], [10.5, 20.5, 0.987654321]], { precision: 9, zPrecision: 9 }],
  ];
  for (const [pts, o] of lines) {
    const geom = { type: 'LineString', coordinates: pts.map(([a, b, ...r]) => [b, a, ...r]) };
    for (const [name, C] of [['Fast', Fast], ['Ref', Ref]]) {
      for (const favor of C === Fast ? [undefined, 'size', 'speed'] : [undefined]) {
        const s = C.encodeLine(pts, { ...o, favor });
        exact(s, C.encode(geom, { ...o, favor }), `${name} encodeLine ${JSON.stringify(o)} favor=${favor}`);
        const back = Ref.decodeLine(s), zf = 10 ** o.zPrecision, mf = 10 ** (o.mPrecision ?? o.precision);
        exact(back.map((p) => p.slice(2)), pts.map((p) => [Math.round(p[2] * zf) / zf, ...(p.length > 3 ? [Math.round(p[3] * mf) / mf] : [])]), `${name} Z/M values ${JSON.stringify(o)}`);
      }
    }
  }
  // The line from the report: at zPrecision 2 the Z values keep 2 decimals, not 5.
  const s = Fast.encodeLine([[50, 14, 300], [50.001, 14.001, 301]], { precision: 5, zPrecision: 2 });
  exact(s === Fast.encodeLine([[50, 14, 300], [50.001, 14.001, 301]], { precision: 5, zPrecision: 5 }), false, 'zPrecision 2 and 5 wrote the same string');
});

test('ortho at precision 0 far from the globe: cos² of SPEC.md 9.4 without 32-bit wrapping', () => {
  // |lat0| * 256 / 90 passes 2^31 from 754,974,720; a truncation with | 0
  // wrapped there and gave a scale of 0 or less instead of 16.
  const s = '6gBr5X1UsQXP7LQXeYAAAATAGtAAWsG1h63avAABZAB3D9B8--g';
  exact(Fast.decode(s), Ref.decode(s), s);
  for (const L of [754974719, 754974720, 754974721, 1e9, 1509949439, 1509949440, 1509949441, 1.5e9, 2e9, 2147470000]) {
    for (const sign of [1, -1]) {
      const y = sign * L, d = sign * 7000;
      const g = { type: 'MultiPolygon', coordinates: [
        [[[10, 10], [13, 10], [13, 13], [10, 13], [10, 10]]],
        [[[0, y], [7000, y], [7000, y + d], [0, y + d], [0, y]]],
        [[[0, y], [3000, y], [3000, y + d / 7], [1000, y + d / 7], [1000, y + (3 * d) / 7], [0, y + (3 * d) / 7], [0, y]]],
      ] };
      for (const favor of [undefined, 'size', 'speed']) {
        const sf = Fast.encode(g, { precision: 0, favor });
        exact(Ref.decode(sf), g, `Ref(Fast) lat0=${y} favor=${favor}`);
        exact(Fast.decode(sf), g, `Fast(Fast) lat0=${y} favor=${favor}`);
      }
      const sr = Ref.encode(g, { precision: 0, mode: 3 });
      exact(Fast.decode(sr), g, `Fast(Ref ortho) lat0=${y}`);
    }
  }
});
