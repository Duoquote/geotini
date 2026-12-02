// Strings of more than a megabyte. The encoder's output buffer grows for
// them and goes back to a small one afterwards, and that way back once threw
// a RangeError: from about 0.7 million characters on, encode, encodeLine and
// canonical failed, and so did every later encode of more than 4,096 bytes.
import { test, ok, exact } from './lib.js';
import * as Fast from '../src/geotini.js';
import * as Ref from '../src/reference.js';

// A noisy line of n points with at most 5 decimals, [lng, lat].
const noisy = (n) => Array.from({ length: n }, (_, i) => [Number((((i * 37) % 1000) / 1e3 + i * 1e-5).toFixed(5)), Number((((i * 91) % 1000) / 1e3).toFixed(5))]);
const MIB = 1 << 20;

test('a string of more than 1 MiB: encode at every favor, encodeLine and canonical write it, and it decodes back', () => {
  const coordinates = noisy(600000), g = { type: 'LineString', coordinates }, points = coordinates.map(([x, y]) => [y, x]);
  const size = Fast.encode(g, { favor: 'size' });
  ok(size.length > MIB, `favor size wrote ${size.length} characters`);
  for (const favor of [undefined, 'speed']) {
    const s = Fast.encode(g, { favor });
    ok(s.length > MIB, `favor ${favor} wrote ${s.length} characters`);
    ok(Fast.encodeLine(points, { favor }) === s, `encodeLine at favor ${favor} differs from encode`);
    exact(Fast.decode(s), g, `favor ${favor}`);
    ok(Fast.canonical(s) === size, `canonical at favor ${favor}`);
  }
  ok(Fast.encodeLine(points, { favor: 'size' }) === size, 'encodeLine at favor size differs from encode');
  exact(Fast.decodeLine(size), points, 'decodeLine');
  const checked = Fast.encode(g, { checksum: true });
  ok(checked.length > MIB, 'with a check');
  exact(Fast.decode(checked, { checksum: true }), g, 'with a check');
});

test('after a string of more than 1 MiB, the next encodes still work, whatever their size', () => {
  const big = { type: 'LineString', coordinates: noisy(600000) };
  const want = [5, 2000, 10000, 100000].map((n) => ({ type: 'MultiPoint', coordinates: noisy(n) }));
  const before = want.map((g) => Fast.encode(g));
  for (const favor of [undefined, 'size']) {
    ok(Fast.encode(big, { favor }).length > MIB, 'the long string');
    // more than 4,096 bytes first: that's the encode that failed after a long one
    for (const i of [2, 0, 1, 3, 2]) {
      const s = Fast.encode(want[i]);
      ok(s === before[i], `${want[i].coordinates.length} points after a long string at favor ${favor}`);
      exact(Fast.decode(s), want[i], `${want[i].coordinates.length} points`);
    }
  }
  // a MultiPolygon of buildings and a collection of Points, the two other ways to a long string
  const building = (i) => { const x = Number((10 + (i % 700) * 0.0005).toFixed(5)), y = Number((50 + Math.floor(i / 700) * 0.0005).toFixed(5)), r = (a, b) => [Number((x + a).toFixed(5)), Number((y + b).toFixed(5))]; return [[r(0, 0), r(0.0002, 0.00001), r(0.00019, 0.00016), r(-0.00001, 0.00015), r(0, 0)]]; };
  const mp = { type: 'MultiPolygon', coordinates: Array.from({ length: 125000 }, (_, i) => building(i)) };
  const s = Fast.encode(mp);
  ok(s.length > MIB, `the MultiPolygon wrote ${s.length} characters`);
  exact(Fast.decode(s), mp, 'MultiPolygon');
  const gc = { type: 'GeometryCollection', geometries: noisy(170000).map((coordinates) => ({ type: 'Point', coordinates })) };
  const t = Fast.encode(gc);
  ok(t.length > MIB, `the collection wrote ${t.length} characters`);
  exact(Fast.decode(t), gc, 'GeometryCollection');
  ok(Fast.encode(want[2]) === before[2], 'and a smaller one after them');
});

// The reference encoder collected every path of a geometry with one spread,
// push(...paths), and that many arguments overflowed the stack: from about
// 125,000 lines or rings on Node.
test('the reference encoder writes a geometry of 200,000 paths', () => {
  const lines = { type: 'MultiLineString', coordinates: Array.from({ length: 200000 }, (_, i) => [[(i % 360) - 180, (i % 170) - 85]]) };
  const s = Ref.encode(lines);
  ok(s === Fast.encode(lines, { favor: 'size' }), 'MultiLineString: not the string favor size writes');
  exact(Ref.decode(s), lines, 'MultiLineString');
  // the rings of one polygon went through a spread of their own
  const rings = { type: 'Polygon', coordinates: lines.coordinates };
  const t = Ref.encode(rings);
  ok(t === Fast.encode(rings, { favor: 'size' }), 'Polygon: not the string favor size writes');
  exact(Fast.decode(t), rings, 'Polygon');
});
