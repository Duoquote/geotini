// A geometry taken apart for the drawing tools and put together again
// (map/leaves.ts), and what is typed into a cell of the table (ui/cells.ts).

import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  asHole,
  flat,
  inside,
  leaves,
  restore,
  shifted,
  unfit,
  withLeaf,
  withRing,
  without,
  type Geometry,
  type Leaf,
} from '../../src/map/leaves.ts';
import { editable, kind, shown, typed } from '../../src/ui/cells.ts';

const RING = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]]; // prettier-ignore
const HOLE = [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]]; // prettier-ignore
const LINE = [[10, 10], [11, 11], [12, 10]]; // prettier-ignore

test('every type comes apart into points, lines and rings, each with its place', () => {
  const paths = (g: Geometry): string[] =>
    leaves(g).map((l) => `${l.type}${l.hole ? ' hole' : ''} [${l.path.join(',')}]`);
  assert.deepEqual(paths({ type: 'Point', coordinates: [1, 2] }), ['Point []']);
  assert.deepEqual(paths({ type: 'Point', coordinates: [] }), []);
  assert.deepEqual(paths({ type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] }), ['Point [0]', 'Point [1]']); // prettier-ignore
  assert.deepEqual(paths({ type: 'LineString', coordinates: LINE }), ['LineString []']);
  assert.deepEqual(paths({ type: 'MultiLineString', coordinates: [LINE, LINE] }), [
    'LineString [0]',
    'LineString [1]',
  ]);
  assert.deepEqual(paths({ type: 'Polygon', coordinates: [RING, HOLE] }), [
    'Polygon [0]',
    'Polygon hole [1]',
  ]);
  assert.deepEqual(paths({ type: 'MultiPolygon', coordinates: [[RING, HOLE], [RING]] }), [
    'Polygon [0,0]',
    'Polygon hole [0,1]',
    'Polygon [1,0]',
  ]);
  const collection: Geometry = {
    type: 'GeometryCollection',
    geometries: [
      { type: 'Point', coordinates: [1, 2] },
      { type: 'MultiPolygon', coordinates: [[RING, HOLE]] },
      { type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: LINE }] },
    ],
  };
  assert.deepEqual(paths(collection), [
    'Point [0]',
    'Polygon [1,0,0]',
    'Polygon hole [1,0,1]',
    'LineString [2,0]',
  ]);
  assert.deepEqual(leaves(null), []);
});

test('a leaf put back with other positions changes that leaf and nothing else', () => {
  const moved = [[9, 9], [8, 8], [7, 9]]; // prettier-ignore
  const all: Geometry[] = [
    { type: 'Point', coordinates: [1, 2] },
    { type: 'MultiPoint', coordinates: [[1, 2], [3, 4]] }, // prettier-ignore
    { type: 'LineString', coordinates: LINE },
    { type: 'MultiLineString', coordinates: [LINE, LINE] },
    { type: 'Polygon', coordinates: [RING, HOLE] },
    { type: 'MultiPolygon', coordinates: [[RING, HOLE], [RING]] },
    {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Point', coordinates: [1, 2] },
        { type: 'MultiPolygon', coordinates: [[RING, HOLE]] },
        { type: 'GeometryCollection', geometries: [{ type: 'LineString', coordinates: LINE }] },
      ],
    },
  ];
  for (const g of all) {
    const before = JSON.stringify(g);
    const parts = leaves(g);
    // Put back as it is: the same geometry.
    for (const leaf of parts) {
      assert.deepEqual(withLeaf(g, leaf.path, leaf.positions), g);
    }
    // One leaf changed: only it differs.
    for (const [i, leaf] of parts.entries()) {
      const next = withLeaf(g, leaf.path, leaf.type === 'Point' ? [[9, 9]] : moved);
      const after = leaves(next);
      assert.equal(after.length, parts.length);
      for (const [k, other] of after.entries()) {
        if (k === i) assert.deepEqual(other.positions, leaf.type === 'Point' ? [[9, 9]] : moved);
        else assert.deepEqual(other.positions, parts[k]!.positions);
      }
      assert.equal(next.type, g.type);
    }
    assert.equal(JSON.stringify(g), before, 'the geometry it was made from is as it was');
  }
});

test('a ring is added to the polygon a leaf is of', () => {
  assert.deepEqual(withRing({ type: 'Polygon', coordinates: [RING] }, [0], HOLE), {
    type: 'Polygon',
    coordinates: [RING, HOLE],
  });
  assert.deepEqual(
    withRing({ type: 'MultiPolygon', coordinates: [[RING], [RING]] }, [1, 0], HOLE),
    {
      type: 'MultiPolygon',
      coordinates: [[RING], [RING, HOLE]],
    },
  );
  assert.deepEqual(
    withRing(
      { type: 'GeometryCollection', geometries: [{ type: 'Polygon', coordinates: [RING] }] },
      [0, 0],
      HOLE,
    ),
    { type: 'GeometryCollection', geometries: [{ type: 'Polygon', coordinates: [RING, HOLE] }] },
  );
  assert.equal(withRing({ type: 'LineString', coordinates: LINE }, [], HOLE), null);
  // A hole runs clockwise, whichever way it was drawn.
  const ccw = [[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]; // prettier-ignore
  assert.deepEqual(asHole(ccw), [...ccw].reverse());
  assert.deepEqual(asHole(HOLE), HOLE);
  assert.equal(inside([2, 2], RING), true);
  assert.equal(inside([5, 2], RING), false);
});

test('a position the edit left alone keeps every number it had', () => {
  // More decimals than the tools hold, and a Z and an M.
  const before = [
    [14.4226701234567, 50.08563500000001, 250.5, 7],
    [14.4227291, 50.0856791, 251, 8],
    [14.42269, 50.085718, 252, 9],
  ];
  const given = flat(before);
  assert.deepEqual(given[0], [14.4226701, 50.085635]);
  // Nothing moved.
  assert.deepEqual(restore(before, given, given), before);
  assert.equal(restore(before, given, given)[0], before[0]);
  // The middle one dragged: the others are the same arrays, and it keeps
  // its Z and M.
  const dragged: [number, number][] = [given[0], [14.5, 50.1], given[2]!];
  const after = restore(before, given, dragged);
  assert.equal(after[0], before[0]);
  assert.equal(after[2], before[2]);
  assert.deepEqual(after[1], [14.5, 50.1, 251, 8]);
  // A position pulled out of the middle of the second side: it is new, and
  // gets what is between its neighbours.
  const inserted: [number, number][] = [given[0], given[1]!, [14.4227, 50.0857], given[2]!];
  const longer = restore(before, given, inserted);
  assert.equal(longer.length, 4);
  assert.equal(longer[1], before[1]);
  assert.equal(longer[3], before[2]);
  assert.deepEqual(longer[2], [14.4227, 50.0857, 251.5, 8.5]);
  // One taken out.
  const shorter = restore(before, given, [given[0], given[2]!]);
  assert.deepEqual(shorter, [before[0], before[2]]);
});

test('a ring keeps its positions when its first one is taken out or a new one put in', () => {
  const ring = [[0, 0, 5], [4, 0, 6], [4, 4, 7], [0, 4, 8], [0, 0, 5]]; // prettier-ignore
  const given = flat(ring);
  // The first position goes: the ring closes on what was its second.
  const out: [number, number][] = [[4, 0], [4, 4], [0, 4], [4, 0]]; // prettier-ignore
  assert.deepEqual(restore(ring, given, out), [[4, 0, 6], [4, 4, 7], [0, 4, 8], [4, 0, 6]]); // prettier-ignore
  // A new one between the last corner and the start.
  const put: [number, number][] = [[0, 0], [4, 0], [4, 4], [0, 4], [0, 2], [0, 0]]; // prettier-ignore
  const next = restore(ring, given, put);
  assert.deepEqual(next[4], [0, 2, 6.5]);
  assert.equal(next[0], ring[0]);
  assert.equal(next[5], ring[4]);
  // Two dimensions stay two.
  assert.deepEqual(restore(RING, flat(RING), put)[4], [0, 2]);
});

test('what the tools can hold, and what they cannot', () => {
  const leaf = (type: Leaf['type'], positions: number[][]): Leaf => ({
    path: [],
    type,
    positions,
    hole: false,
  });
  assert.equal(unfit(leaf('Polygon', RING)), null);
  assert.equal(unfit(leaf('LineString', LINE)), null);
  assert.equal(unfit(leaf('Point', [[180, -90]])), null);
  assert.match(unfit(leaf('Point', [[500000, 4649776]])) ?? '', /outside -180 to 180/);
  assert.match(unfit(leaf('LineString', [[1, 2]])) ?? '', /one position/);
  assert.match(unfit(leaf('Polygon', RING.slice(0, 4))) ?? '', /isn't closed/);
  assert.match(unfit(leaf('Polygon', [[0, 0], [1, 1], [0, 0]])) ?? '', /fewer than four/); // prettier-ignore
});

test('positions moved together move by the same distance on the map', () => {
  const moved = shifted([[10, 60, 5], [11, 61]], [0, 0], [1, 1]); // prettier-ignore
  assert.equal(moved[0]![0], 11);
  assert.equal(moved[0]![2], 5);
  // A degree of latitude at the equator is half a degree's worth of map at 60 north.
  assert.ok(Math.abs(moved[0]![1]! - 60.5) < 0.01, String(moved[0]![1]));
  assert.equal(moved[1]!.length, 2);
  // Seven decimals at most.
  assert.equal(moved[0]![1], Math.round(moved[0]![1]! * 1e7) / 1e7);
  assert.deepEqual(shifted([[10, 60]], [3, 3], [3, 3]), [[10, 60]]);
});

test('a position is taken out of a line or a ring, down to the fewest each can have', () => {
  const line: Leaf = { path: [], type: 'LineString', positions: LINE, hole: false };
  assert.deepEqual(without(line, 1), [LINE[0], LINE[2]]);
  assert.equal(without({ ...line, positions: LINE.slice(0, 2) }, 0), null);
  const ring: Leaf = { path: [0], type: 'Polygon', positions: RING, hole: false };
  assert.deepEqual(without(ring, 1), [[0, 0], [4, 4], [0, 4], [0, 0]]); // prettier-ignore
  // The first and the last are one position: either goes, and the ring stays closed.
  assert.deepEqual(without(ring, 0), [[4, 0], [4, 4], [0, 4], [4, 0]]); // prettier-ignore
  assert.deepEqual(without(ring, 4), [[4, 0], [4, 4], [0, 4], [4, 0]]); // prettier-ignore
  assert.equal(without({ ...ring, positions: [[0, 0], [1, 0], [1, 1], [0, 0]] }, 1), null); // prettier-ignore
  assert.equal(without({ path: [], type: 'Point', positions: [[1, 2]], hole: false }, 0), null);
});

test('what is typed into a cell says what it is', () => {
  assert.deepEqual(typed('12'), { value: 12 });
  assert.deepEqual(typed(' -0.5 '), { value: -0.5 });
  assert.deepEqual(typed('1e3'), { value: 1000 });
  assert.deepEqual(typed('.5'), { value: 0.5 });
  assert.deepEqual(typed('true'), { value: true });
  assert.deepEqual(typed('false'), { value: false });
  assert.deepEqual(typed('null'), { value: null });
  assert.deepEqual(typed('{"a": [1, 2]}'), { value: { a: [1, 2] } });
  assert.deepEqual(typed('[1, "two"]'), { value: [1, 'two'] });
  assert.deepEqual(typed('"12"'), { value: '12' });
  assert.deepEqual(typed('""'), { value: '' });
  assert.deepEqual(typed('Old Town Hall'), { value: 'Old Town Hall' });
  // Text keeps the spaces it was typed with. A number doesn't have any.
  assert.deepEqual(typed(' two words '), { value: ' two words ' });
  assert.deepEqual(typed('12 apostles'), { value: '12 apostles' });
  assert.deepEqual(typed('1e999'), { value: '1e999' });
  assert.deepEqual(typed('0x10'), { value: '0x10' });
  assert.deepEqual(typed('True'), { value: 'True' });
  // Nothing: the feature has no such property.
  assert.deepEqual(typed(''), { remove: true });
  assert.deepEqual(typed('   '), { remove: true });
  // What starts like JSON has to be JSON.
  for (const [text, what] of [
    ['{"a": ', 'an object'],
    ['[1, 2', 'a list'],
    ['"open', 'quoted text'],
  ] as const) {
    // prettier-ignore
    const t = typed(text);
    assert.ok('error' in t, text);
    assert.match(t.error, new RegExp(`starts like ${what} and isn't valid JSON`));
  }
});

test('a value is edited as the text that reads back as the same value', () => {
  const values = [
    0,
    -12.5,
    1e21,
    true,
    false,
    null,
    '',
    'plain',
    ' padded ',
    '12',
    'true',
    'null',
    '{not json',
    '"quoted"',
    '[1]',
    'line\nbreak',
    { a: 1, b: [2, { c: null }] },
    [],
    [1, 'two', null],
  ];
  for (const value of values) {
    const text = editable(value);
    const back = typed(text);
    assert.ok('value' in back, `${JSON.stringify(value)} as ${text}`);
    assert.deepEqual(back.value, value, `${JSON.stringify(value)} as ${text}`);
  }
  // Text that reads as itself has no quotes, and text that wouldn't has.
  assert.equal(editable('plain'), 'plain');
  assert.equal(editable('12'), '"12"');
  assert.equal(editable('true'), '"true"');
  assert.equal(editable(''), '""');
  assert.equal(editable(undefined), '');
  // What a cell shows.
  assert.equal(shown('12'), '12');
  assert.equal(shown(12), '12');
  assert.equal(shown(null), 'null');
  assert.equal(shown({ a: 1 }), '{"a":1}');
  assert.equal(shown(undefined), '');
  assert.deepEqual([undefined, 'a', 1, true, null, {}].map(kind), [
    'none',
    'text',
    'number',
    'other',
    'other',
    'other',
  ]);
});
