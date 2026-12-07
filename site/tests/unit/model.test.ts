import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  Builder,
  ModelError,
  Rows,
  featureAt,
  geometryAt,
  positionsAt,
  toGeoJson,
  typeAt,
} from '../../src/data/model.ts';

const GEOMETRIES = [
  { type: 'Point', coordinates: [13.40495, 52.52001] },
  { type: 'Point', coordinates: [] },
  { type: 'Point', coordinates: [7.65861, 45.97637, 2582.4] },
  {
    type: 'MultiPoint',
    coordinates: [
      [1, 2],
      [3, 4],
      [5, 6],
    ],
  },
  { type: 'MultiPoint', coordinates: [] },
  {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [1, 1],
      [2, 0],
    ],
  },
  {
    type: 'LineString',
    coordinates: [
      [0, 0, 5, 100],
      [1, 1, 6, 101],
    ],
  },
  { type: 'LineString', coordinates: [] },
  {
    type: 'MultiLineString',
    coordinates: [
      [
        [0, 0],
        [1, 1],
      ],
      [
        [2, 2],
        [3, 3],
        [4, 4],
      ],
      [],
    ],
  },
  {
    type: 'Polygon',
    coordinates: [
      [
        [0, 0],
        [10, 0],
        [10, 10],
        [0, 10],
        [0, 0],
      ],
      [
        [2, 2],
        [2, 4],
        [4, 4],
        [2, 2],
      ],
    ],
  },
  { type: 'Polygon', coordinates: [] },
  {
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [0, 0],
          [1, 0],
          [1, 1],
          [0, 0],
        ],
      ],
      [
        [
          [5, 5],
          [9, 5],
          [9, 9],
          [5, 5],
        ],
        [
          [6, 6],
          [7, 7],
          [7, 6],
          [6, 6],
        ],
      ],
      [],
    ],
  },
  {
    type: 'GeometryCollection',
    geometries: [
      { type: 'Point', coordinates: [1, 2] },
      { type: 'Point', coordinates: [] },
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
      {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
          ],
        ],
      },
      {
        type: 'GeometryCollection',
        geometries: [
          {
            type: 'MultiPoint',
            coordinates: [
              [9, 9],
              [8, 8],
            ],
          },
        ],
      },
    ],
  },
  { type: 'GeometryCollection', geometries: [] },
];

test('every geometry type comes back as it went in', () => {
  const b = new Builder();
  for (const g of GEOMETRIES) b.add(g);
  const m = b.finish('collection');
  assert.equal(m.count, GEOMETRIES.length);
  GEOMETRIES.forEach((g, row) => {
    assert.deepEqual(geometryAt(m, row), g, `row ${row}`);
    assert.equal(typeAt(m, row), g.type);
  });
  // Reading rows in another order gives the same: there is no hidden cursor.
  for (let row = m.count - 1; row >= 0; row--)
    assert.deepEqual(geometryAt(m, row), GEOMETRIES[row]);
});

test('numbers survive exactly, as the doubles they were', () => {
  const b = new Builder();
  const p = [0.1 + 0.2, -179.99999999999997, 1e-300];
  b.add({ type: 'Point', coordinates: p });
  const m = b.finish('geometry');
  const back = geometryAt(m, 0) as { coordinates: number[] };
  back.coordinates.forEach((v, i) => assert.ok(Object.is(v, p[i])));
});

test('positions of different lengths in one feature keep their lengths', () => {
  const b = new Builder();
  const g = {
    type: 'LineString',
    coordinates: [
      [1, 2],
      [3, 4, 5],
      [6, 7, 8, 9],
      [10, 11],
    ],
  };
  b.add(g);
  const m = b.finish('geometry');
  assert.equal(m.stride[0], 4);
  assert.deepEqual(geometryAt(m, 0), g);
  assert.equal(positionsAt(m, 0), 4);
});

test('a position keeps its first four numbers, and the rest are counted', () => {
  const b = new Builder();
  b.add({ type: 'Point', coordinates: [1, 2, 3, 4, 5, 6] });
  const m = b.finish('geometry');
  assert.deepEqual(geometryAt(m, 0), { type: 'Point', coordinates: [1, 2, 3, 4] });
  assert.equal(m.stats.trimmed, 1);
});

test('the stats count positions, types, bounds and dimensions', () => {
  const b = new Builder();
  for (const g of GEOMETRIES) b.add(g);
  b.add(null, { a: 1 });
  const m = b.finish('collection');
  assert.equal(m.stats.empty, 1);
  assert.equal(m.stats.types.Point, 3);
  assert.equal(m.stats.types.GeometryCollection, 2);
  assert.equal(m.stats.types.Polygon, 2);
  assert.ok(m.stats.hasZ);
  assert.ok(m.stats.hasM);
  let positions = 0;
  for (let row = 0; row < m.count; row++) positions += positionsAt(m, row);
  assert.equal(m.stats.positions, positions);
  assert.deepEqual(m.stats.bounds, [0, 0, 13.40495, 52.52001]);
});

test('an empty model has no bounds', () => {
  const m = new Builder().finish('collection');
  assert.equal(m.count, 0);
  assert.equal(m.stats.bounds, null);
  assert.deepEqual(toGeoJson(m), { type: 'FeatureCollection', features: [] });
});

test('properties and ids are kept as JSON and parsed when asked for', () => {
  const b = new Builder();
  b.add(
    { type: 'Point', coordinates: [1, 2] },
    { name: 'Zürich ☕', n: 1, nested: { a: [1, 2] } },
    7,
  );
  b.add({ type: 'Point', coordinates: [3, 4] });
  b.add(null, {}, 'abc');
  b.add({ type: 'Point', coordinates: [5, 6] }, { last: true });
  const m = b.finish('collection');
  assert.equal(m.props.get(0), '{"name":"Zürich ☕","n":1,"nested":{"a":[1,2]}}');
  assert.equal(m.props.get(1), '');
  assert.deepEqual(featureAt(m, 0), {
    type: 'Feature',
    id: 7,
    properties: { name: 'Zürich ☕', n: 1, nested: { a: [1, 2] } },
    geometry: { type: 'Point', coordinates: [1, 2] },
  });
  assert.deepEqual(featureAt(m, 1), {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: [3, 4] },
  });
  assert.deepEqual(featureAt(m, 2), { type: 'Feature', id: 'abc', properties: {}, geometry: null });
  assert.deepEqual(featureAt(m, 3).properties, { last: true });
});

test('the root decides what the document is as GeoJSON', () => {
  const point = { type: 'Point', coordinates: [1, 2] };
  const one = (root: 'geometry' | 'feature' | 'collection'): unknown => {
    const b = new Builder();
    b.add(point, { a: 1 });
    return toGeoJson(b.finish(root));
  };
  assert.deepEqual(one('geometry'), point);
  assert.deepEqual(one('feature'), { type: 'Feature', properties: { a: 1 }, geometry: point });
  assert.deepEqual(one('collection'), {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { a: 1 }, geometry: point }],
  });
});

test('what is not a geometry is refused, and nothing is added', () => {
  const bad: [unknown, RegExp][] = [
    [{ type: 'Circle', coordinates: [1, 2] }, /"Circle" is not a geometry type/],
    [{ coordinates: [1, 2] }, /no type/],
    ['Point', /not an object/],
    [{ type: 'Point' }, /no coordinates/],
    [{ type: 'Point', coordinates: [1] }, /two or more numbers/],
    [{ type: 'Point', coordinates: ['1', '2'] }, /"1", not a number/],
    [{ type: 'Point', coordinates: [1, null] }, /null, not a number/],
    [{ type: 'Point', coordinates: [1, Infinity] }, /Infinity, not a number/],
    [{ type: 'LineString', coordinates: [[1, 2], 3] }, /two or more numbers/],
    [
      {
        type: 'Polygon',
        coordinates: [
          [1, 2],
          [3, 4],
        ],
      },
      /two or more numbers/,
    ],
    [{ type: 'Polygon', coordinates: [1, 2] }, /not nested/],
    [{ type: 'GeometryCollection' }, /no geometries/],
    [{ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 'x'] }] }, /"x"/],
  ];
  const b = new Builder();
  b.add({ type: 'Point', coordinates: [1, 2] });
  for (const [g, message] of bad) {
    assert.throws(
      () => b.add(g),
      (e) => e instanceof ModelError && message.test(e.message),
      JSON.stringify(g),
    );
  }
  assert.throws(() => b.add({ type: 'Point', coordinates: [1, 2] }, 'text'), ModelError);
  b.add({ type: 'Point', coordinates: [3, 4] });
  const m = b.finish('collection');
  assert.equal(m.count, 2);
  assert.equal(m.stats.positions, 2);
  assert.deepEqual(geometryAt(m, 1), { type: 'Point', coordinates: [3, 4] });
});

test('a hundred thousand features fit, and the arrays grow with them', () => {
  const b = new Builder();
  const n = 100_000;
  for (let i = 0; i < n; i++) {
    if (i % 3 === 0) b.add({ type: 'Point', coordinates: [i / 1000, -i / 2000] }, { i });
    else if (i % 3 === 1)
      b.add({
        type: 'LineString',
        coordinates: [
          [i, 0],
          [i, 1],
          [i, 2],
        ],
      });
    else
      b.add(
        {
          type: 'Polygon',
          coordinates: [
            [
              [i, 0],
              [i, 1],
              [i + 1, 1],
              [i, 0],
            ],
          ],
        },
        null,
        i,
      );
  }
  const m = b.finish('collection');
  assert.equal(m.count, n);
  assert.deepEqual(geometryAt(m, 99_999), { type: 'Point', coordinates: [99.999, -49.9995] });
  assert.deepEqual(geometryAt(m, 50_003), {
    type: 'Polygon',
    coordinates: [
      [
        [50_003, 0],
        [50_003, 1],
        [50_004, 1],
        [50_003, 0],
      ],
    ],
  });
  assert.equal(featureAt(m, 99_999).properties.i, 99_999);
  assert.equal(featureAt(m, 50_003).id, 50_003);
  assert.equal(m.coords.length, m.start[n]);
  // Every row, not a sample: the arrays grow at different rows, and a row
  // written while one of them was too short once lost its type.
  for (let i = 0; i < n; i++) {
    const type = i % 3 === 0 ? 'Point' : i % 3 === 1 ? 'LineString' : 'Polygon';
    assert.equal(typeAt(m, i), type);
    assert.equal(positionsAt(m, i), i % 3 === 0 ? 1 : i % 3 === 1 ? 3 : 4);
    assert.equal(m.coords[m.start[i]!], i % 3 === 0 ? i / 1000 : i);
  }
  assert.deepEqual(m.stats.types, { Point: 33_334, LineString: 33_333, Polygon: 33_333 });
});

test('Rows keeps texts by row, and a row never written reads as empty', () => {
  const rows = new Rows();
  rows.set(2, 'two');
  rows.set(3, '');
  rows.set(7, 'sieben ß');
  assert.equal(rows.get(0), '');
  assert.equal(rows.get(2), 'two');
  assert.equal(rows.get(3), '');
  assert.equal(rows.get(7), 'sieben ß');
  assert.equal(rows.get(8), '');
  assert.equal(rows.get(1000), '');
});
