// One string for a whole document (data/whole.ts). How the features become
// one geometry is checked by decoding the string again and comparing every
// coordinate with the features'. Then the worker's host: the string comes
// with the answer for a small document and a slice at a time for a big one,
// and both ways count the same sizes.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import type { Geometry } from 'geotini';
import { features as generated } from '../../scripts/gen.mjs';
import { Builder } from '../../src/data/model.ts';
import { DEFAULTS, encodeOptions, type Options } from '../../src/data/options.ts';
import { TEXT_LIMIT, writing } from '../../src/data/text.ts';
import {
  WHOLE_POSITIONS,
  type Inspection,
  type Reply,
  type Summary,
  type TypeName,
  type Whole,
} from '../../src/data/types.ts';
import { WHOLE_START, combine, mismatch, plan } from '../../src/data/whole.ts';
import { codec, host, until } from './helpers.ts';

type Ok = Whole & { ok: true };

// One geometry of each type. Six decimals at most, so that a string at
// precision 6 gives the same numbers back.
const POINT: Geometry = { type: 'Point', coordinates: [14.42267, 50.085635] };
const LINE: Geometry = {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [1.5, 1.5],
    [3, 0.25],
  ],
};
const POLYGON: Geometry = {
  type: 'Polygon',
  coordinates: [
    [
      [0, 0],
      [4, 0],
      [4, 4],
      [0, 4],
      [0, 0],
    ],
    [
      [1, 1],
      [1, 2],
      [2, 2],
      [1, 1],
    ],
  ],
};
const KINDS: Record<TypeName, Geometry> = {
  Point: POINT,
  MultiPoint: {
    type: 'MultiPoint',
    coordinates: [
      [1.5, 2.25],
      [-3.000001, 4],
    ],
  },
  LineString: LINE,
  MultiLineString: {
    type: 'MultiLineString',
    coordinates: [
      [
        [10, 10],
        [11, 11],
      ],
      [
        [12, 12],
        [13, 13],
        [14, 12],
      ],
    ],
  },
  Polygon: POLYGON,
  MultiPolygon: {
    type: 'MultiPolygon',
    coordinates: [
      [
        [
          [20, 20],
          [21, 20],
          [21, 21],
          [20, 20],
        ],
      ],
      [
        [
          [30, 30],
          [34, 30],
          [34, 34],
          [30, 30],
        ],
        [
          [31, 30.5],
          [33, 30.5],
          [33, 32],
          [31, 30.5],
        ],
      ],
    ],
  },
  GeometryCollection: {
    type: 'GeometryCollection',
    geometries: [POINT, { type: 'GeometryCollection', geometries: [LINE] }],
  },
};
const NAMES = Object.keys(KINDS) as TypeName[];

const MULTI: Partial<Record<TypeName, TypeName>> = {
  Point: 'MultiPoint',
  MultiPoint: 'MultiPoint',
  LineString: 'MultiLineString',
  MultiLineString: 'MultiLineString',
  Polygon: 'MultiPolygon',
  MultiPolygon: 'MultiPolygon',
};

/**
 * What the one geometry of these features is, by the rules as DESIGN.md
 * has them, written here a second time and another way.
 */
function expected(list: (Geometry | null)[]): Geometry | null {
  const members = list.filter((g): g is Geometry => g !== null);
  if (members.length < 2) return members[0] ?? null;
  const into = new Set(
    members.map((g) =>
      // A Point with no position can't be one of a MultiPoint's.
      g.type === 'Point' && g.coordinates.length === 0 ? undefined : MULTI[g.type],
    ),
  );
  const [type] = [...into];
  if (into.size > 1 || type === undefined) {
    return { type: 'GeometryCollection', geometries: members };
  }
  const coordinates = members.flatMap((g): unknown[] => {
    if (g.type === 'GeometryCollection') return [];
    return g.type.startsWith('Multi') ? g.coordinates : [g.coordinates];
  });
  return { type, coordinates } as Geometry;
}

function modelOf(list: (Geometry | null)[]) {
  const builder = new Builder();
  for (const g of list) builder.add(g);
  return builder.finish('collection');
}

/** The one string of these features, as the worker writes it for a small document. */
function one(list: (Geometry | null)[], options: Options = DEFAULTS) {
  return combine(modelOf(list), writing(codec, options, 'options'), 7);
}

/** Checks a string against the features it was written from, and its sizes against the string. */
function check(list: (Geometry | null)[], options: Options = DEFAULTS): Ok {
  const { told, string } = one(list, options);
  const want = expected(list);
  assert.ok(told.ok, told.ok ? '' : told.message);
  assert.ok(string !== null && want !== null);
  const back = codec.decode(string);
  assert.deepEqual(back, want);
  assert.equal(told.type, want.type);
  assert.equal(told.members, list.filter((g) => g !== null).length);
  assert.equal(told.stamp, 7);
  assert.equal(told.chars, string.length);
  assert.equal(told.text, string);
  // It is what the encoder writes for that geometry at the options.
  assert.equal(string, codec.encode(want, encodeOptions(options)));
  assert.equal(told.bytes, codec.toValue(string).length);
  assert.equal(told.jsonChars, JSON.stringify(back).length);
  return told;
}

test('two features of every pair of types: the matching Multi, or a collection', () => {
  for (const a of NAMES) {
    for (const b of NAMES) {
      const told = check([KINDS[a], KINDS[b]]);
      const same = MULTI[a] !== undefined && MULTI[a] === MULTI[b];
      assert.equal(told.type, same ? MULTI[a] : 'GeometryCollection', `${a} and ${b}`);
    }
  }
});

test('three features of every mix of types, with a feature without a geometry among them', () => {
  for (const a of NAMES) {
    for (const b of NAMES) {
      for (const c of NAMES) {
        const told = check([KINDS[a], null, KINDS[b], KINDS[c]]);
        assert.equal(told.members, 3);
      }
    }
  }
});

test('what the rules give, spelled out', () => {
  // Two drawn points are one MultiPoint of two positions.
  const a = [13.40495, 52.52001];
  const b = [2.35222, 48.85661];
  let { string } = one([
    { type: 'Point', coordinates: a },
    { type: 'Point', coordinates: b },
  ]);
  assert.deepEqual(codec.decode(string ?? ''), { type: 'MultiPoint', coordinates: [a, b] });

  // A MultiPoint among points gives its positions, in the features' order.
  ({ string } = one([
    { type: 'Point', coordinates: a },
    {
      type: 'MultiPoint',
      coordinates: [
        [1, 2],
        [3, 4],
      ],
    },
    { type: 'Point', coordinates: b },
  ]));
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'MultiPoint',
    coordinates: [a, [1, 2], [3, 4], b],
  });

  // Lines and the lines of a MultiLineString: one MultiLineString.
  ({ string } = one([LINE, KINDS.MultiLineString, LINE]));
  const lines = (KINDS.MultiLineString as { coordinates: number[][][] }).coordinates;
  const line = (LINE as { coordinates: number[][] }).coordinates;
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'MultiLineString',
    coordinates: [line, ...lines, line],
  });

  // A polygon keeps its holes as one polygon of the MultiPolygon.
  ({ string } = one([POLYGON, KINDS.MultiPolygon]));
  const polygons = (KINDS.MultiPolygon as { coordinates: number[][][][] }).coordinates;
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'MultiPolygon',
    coordinates: [(POLYGON as { coordinates: number[][][] }).coordinates, ...polygons],
  });

  // A point and a line: a collection of the two, as they are.
  ({ string } = one([POINT, LINE]));
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'GeometryCollection',
    geometries: [POINT, LINE],
  });

  // A collection among the features stays a collection inside the one made.
  ({ string } = one([KINDS.GeometryCollection, KINDS.GeometryCollection]));
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'GeometryCollection',
    geometries: [KINDS.GeometryCollection, KINDS.GeometryCollection],
  });
  // And a MultiPoint in a collection isn't taken apart.
  ({ string } = one([KINDS.MultiPoint, LINE]));
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'GeometryCollection',
    geometries: [KINDS.MultiPoint, LINE],
  });
});

test('one feature with a geometry is that geometry, whatever else has none', () => {
  for (const name of NAMES) {
    const told = check([null, KINDS[name], null]);
    assert.equal(told.type, name);
    assert.equal(told.members, 1);
  }
  const none = one([null, null]);
  assert.ok(!none.told.ok);
  assert.equal(none.string, null);
  assert.match(none.told.message, /No feature of this document has a geometry/);
});

test('empty geometries: kept where the format holds them', () => {
  const empty = {
    point: { type: 'Point', coordinates: [] },
    points: { type: 'MultiPoint', coordinates: [] },
    line: { type: 'LineString', coordinates: [] },
    lines: { type: 'MultiLineString', coordinates: [] },
    polygon: { type: 'Polygon', coordinates: [] },
    polygons: { type: 'MultiPolygon', coordinates: [] },
    collection: { type: 'GeometryCollection', geometries: [] },
  } as const satisfies Record<string, Geometry>;

  // A MultiPoint's points are positions, so a Point without one has no
  // place in it. A collection holds it.
  let told = check([POINT, empty.point]);
  assert.equal(told.type, 'GeometryCollection');
  told = check([empty.point, empty.point]);
  assert.equal(told.type, 'GeometryCollection');
  told = check([KINDS.MultiPoint, empty.point, POINT]);
  assert.equal(told.type, 'GeometryCollection');

  // An empty MultiPoint has no positions to give, and changes nothing.
  told = check([POINT, empty.points, POINT]);
  assert.equal(told.type, 'MultiPoint');
  assert.equal(told.members, 3);
  told = check([empty.points, empty.points]);
  assert.equal(told.type, 'MultiPoint');

  // A line of no positions is a line of the MultiLineString, and a polygon
  // of no rings a polygon of the MultiPolygon.
  told = check([LINE, empty.line]);
  assert.equal(told.type, 'MultiLineString');
  told = check([empty.lines, LINE, empty.line, KINDS.MultiLineString]);
  assert.equal(told.type, 'MultiLineString');
  told = check([POLYGON, empty.polygon]);
  assert.equal(told.type, 'MultiPolygon');
  told = check([empty.polygons, empty.polygon, KINDS.MultiPolygon]);
  assert.equal(told.type, 'MultiPolygon');
  told = check([{ type: 'Polygon', coordinates: [[]] }, POLYGON]);
  assert.equal(told.type, 'MultiPolygon');

  // Empty ones of different kinds: a collection of them.
  told = check([empty.line, empty.polygon, empty.collection, empty.points]);
  assert.equal(told.type, 'GeometryCollection');
  told = check([empty.collection, empty.collection]);
  assert.equal(told.type, 'GeometryCollection');
});

test('Z and M: one string when every position has the same number of values', () => {
  const z = (x: number, y: number, h: number): Geometry => ({
    type: 'Point',
    coordinates: [x, y, h],
  });
  const track: Geometry = {
    type: 'LineString',
    coordinates: [
      [7.65861, 45.97637, 2582.4],
      [7.65912, 45.97689, 2596.1],
    ],
  };
  const timed: Geometry = {
    type: 'LineString',
    coordinates: [
      [7.65861, 45.97637, 2582.4, 1700000000],
      [7.65912, 45.97689, 2596.1, 1700000060],
    ],
  };
  // All with Z: the Multi has it.
  let told = check([z(1, 2, 3), z(4, 5, 6.5)]);
  assert.equal(told.type, 'MultiPoint');
  told = check([track, track]);
  assert.equal(told.type, 'MultiLineString');
  told = check([z(1, 2, 3), track]);
  assert.equal(told.type, 'GeometryCollection');
  // All with Z and M, at precisions of their own.
  const options: Options = { ...DEFAULTS, zPrecision: 1, mPrecision: 0 };
  told = check([timed, timed, timed], options);
  assert.equal(told.type, 'MultiLineString');
  told = check([timed, { type: 'Point', coordinates: [1, 2, 3, 4] }], options);
  assert.equal(told.type, 'GeometryCollection');

  // A geometry without a position has no number of values, so it goes with any.
  told = check([z(1, 2, 3), { type: 'MultiPoint', coordinates: [] }, z(4, 5, 6)]);
  assert.equal(told.type, 'MultiPoint');
  told = check([track, { type: 'LineString', coordinates: [] }]);
  assert.equal(told.type, 'MultiLineString');
  told = check([z(1, 2, 3), { type: 'Point', coordinates: [] }]);
  assert.equal(told.type, 'GeometryCollection');

  // A lower precision for Z rounds it, as it does in a feature's own string.
  const { string } = one([z(1, 2, 3.14159), z(4, 5, 2.71828)], { ...DEFAULTS, zPrecision: 2 });
  assert.deepEqual(codec.decode(string ?? ''), {
    type: 'MultiPoint',
    coordinates: [
      [1, 2, 3.14],
      [4, 5, 2.72],
    ],
  });
});

test('Z and M: features that differ have no single string, and it says which', () => {
  const flat: Geometry = { type: 'Point', coordinates: [1, 2] };
  const high: Geometry = { type: 'Point', coordinates: [3, 4, 5] };
  const timed: Geometry = { type: 'Point', coordinates: [3, 4, 5, 6] };
  // The library's own rule first: it refuses both ways of putting them together.
  assert.throws(() => codec.encode({ type: 'MultiPoint', coordinates: [[1, 2], [3, 4, 5]] }), /Dimension mismatch/); // prettier-ignore
  assert.throws(() => codec.encode({ type: 'GeometryCollection', geometries: [flat, high] }), /Dimension mismatch/); // prettier-ignore

  const said = (list: (Geometry | null)[]): string => {
    const { told, string } = one(list);
    assert.ok(!told.ok);
    assert.equal(string, null);
    assert.match(told.message, /has the same number in every position, so this document has no single string\.$/); // prettier-ignore
    return told.message;
  };
  assert.match(
    said([flat, high]),
    /^Feature 1 has 2 numbers in each position and feature 2 has 3\./,
  );
  assert.match(said([high, null, flat]), /^Feature 1 has 3 numbers in each position and feature 3 has 2\./); // prettier-ignore
  assert.match(said([high, high, timed]), /^Feature 1 has 3 numbers in each position and feature 3 has 4\./); // prettier-ignore
  // Of different kinds too: a collection can't hold them either.
  assert.match(
    said([LINE, high]),
    /^Feature 1 has 2 numbers in each position and feature 2 has 3\./,
  );
  assert.match(
    said([{ type: 'GeometryCollection', geometries: [flat] }, timed]),
    /^Feature 1 has 2 numbers in each position and feature 2 has 4\./,
  );
  // One feature whose own positions differ: no string of its own either.
  const ragged: Geometry = {
    type: 'LineString',
    coordinates: [
      [0, 0],
      [1, 1, 5],
    ],
  };
  assert.match(said([ragged, flat]), /^Feature 1 has positions of 2 numbers and of 3\./);
  assert.throws(() => codec.encode(ragged), /Dimension mismatch/);

  // `mismatch` is what says it, and says nothing where there is nothing to say.
  assert.equal(mismatch(modelOf([flat, null, { type: 'Point', coordinates: [] }, LINE])), null);
  assert.equal(mismatch(modelOf([high, { type: 'MultiPoint', coordinates: [] }, high])), null);
  assert.equal(mismatch(modelOf([])), null);
});

test('what the encoder refuses is said in its words', () => {
  // A coordinate too large for 15 decimals.
  const far = one([POINT, POINT], { ...DEFAULTS, precision: 15 });
  assert.ok(!far.told.ok);
  assert.match(far.told.message, /^The encoder refuses this document as one geometry at these options\. It says: Coordinate too large\.$/); // prettier-ignore

  // 32 collections inside each other are the most a string holds, and the
  // collection the features are put into would be the 33rd.
  let deep: Geometry = { type: 'GeometryCollection', geometries: [POINT] };
  for (let i = 1; i < 32; i++) deep = { type: 'GeometryCollection', geometries: [deep] };
  assert.equal(typeof codec.encode(deep, 6), 'string');
  const nested = one([deep, POINT]);
  assert.ok(!nested.told.ok);
  assert.match(nested.told.message, /^The encoder refuses this document as one geometry/);
  // Alone it is its own string still.
  check([deep, null]);
});

test('the plan: what the features go into', () => {
  const of = (list: (Geometry | null)[]) => plan(modelOf(list));
  assert.deepEqual(of([]), { type: null, members: 0, asIs: true });
  assert.deepEqual(of([null]), { type: null, members: 0, asIs: true });
  assert.deepEqual(of([null, LINE]), { type: 'LineString', members: 1, asIs: true });
  assert.deepEqual(of([POINT, KINDS.MultiPoint]), { type: 'MultiPoint', members: 2, asIs: false });
  assert.deepEqual(of([LINE, LINE, null]), { type: 'MultiLineString', members: 2, asIs: false });
  assert.deepEqual(of([POLYGON, KINDS.MultiPolygon]), { type: 'MultiPolygon', members: 2, asIs: false }); // prettier-ignore
  assert.deepEqual(of([POINT, LINE]), { type: 'GeometryCollection', members: 2, asIs: true });
  assert.deepEqual(of([KINDS.GeometryCollection, KINDS.GeometryCollection]), { type: 'GeometryCollection', members: 2, asIs: true }); // prettier-ignore
});

// The worker's host.

const collection = (list: (Geometry | null)[]): string =>
  JSON.stringify({
    type: 'FeatureCollection',
    features: list.map((geometry) => ({ type: 'Feature', properties: {}, geometry })),
  });

function summaryOf(reply: Reply): Summary {
  assert.ok(reply.t === 'done' && reply.ok && reply.summary, 'an answer with a document');
  return reply.summary;
}

const wholes = (replies: Reply[]): Whole[] =>
  replies.flatMap((r) => (r.t === 'whole' ? [r.whole] : []));

/** The last one string the page was told for these strings, with its sizes counted. */
const finished = (replies: Reply[], stamp: number): Ok | undefined =>
  wholes(replies).findLast(
    (w): w is Ok => w.ok && w.stamp === stamp && w.jsonChars !== null && w.gzip !== null,
  );

test('the host writes nothing as one string until the page shows documents that way', async () => {
  const { ask, replies } = host();
  const text = collection([POINT, POINT]);
  const s = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS }),
  );
  assert.equal(s.whole, undefined);
  await until(() => replies.some((r) => r.t === 'gzip'));
  assert.deepEqual(wholes(replies), []);
});

test('a small document: the string follows the first answer, and is in every one after it', async () => {
  const { host: h, ask, replies } = host();
  await h.handle({ t: 'whole', upTo: WHOLE_POSITIONS });
  const first = [POINT, LINE];
  let s = summaryOf(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: collection(first),
      options: DEFAULTS,
    }),
  );
  // What writes it comes with the first document, so this answer went
  // without it. It follows, and its two sizes through gzip after that.
  assert.equal(s.whole, undefined);
  await until(() => finished(replies, s.stamp) !== undefined);
  let told = finished(replies, s.stamp);
  const string = codec.encode(expected(first)!, 6);
  assert.equal(told?.text, string);
  assert.equal(told?.type, 'GeometryCollection');
  const json = JSON.stringify(codec.decode(string));
  assert.deepEqual(told?.gzip, {
    strings: gzipSync(`${string}\n`).length,
    json: gzipSync(`${json}\n`).length,
  });

  // From here on the answer that brings a document has its one string.
  const second = [POINT, KINDS.MultiPoint, POINT];
  s = summaryOf(
    await ask({
      t: 'convert',
      id: 2,
      format: 'geojson',
      text: collection(second),
      options: DEFAULTS,
    }),
  );
  assert.ok(s.whole?.ok);
  assert.equal(s.whole.stamp, s.stamp);
  assert.equal(s.whole.type, 'MultiPoint');
  assert.equal(s.whole.members, 3);
  assert.deepEqual(codec.decode(s.whole.text), expected(second));
  assert.equal(s.whole.gzip, null);
  await until(() => finished(replies, s.stamp) !== undefined);

  // The options write it again, with the features' own strings.
  const options: Options = { ...DEFAULTS, precision: 3, check: 'short', encoder: 'size' };
  s = summaryOf(await ask({ t: 'options', id: 3, options }));
  assert.ok(s.whole?.ok);
  assert.equal(s.whole.text, codec.encode(expected(second)!, encodeOptions(options)));

  // An edit too: a feature drawn on the map is in the string of its answer.
  s = summaryOf(await ask({ t: 'edit', id: 4, op: { t: 'add', geometry: LINE } }));
  assert.ok(s.whole?.ok);
  assert.equal(s.whole.type, 'GeometryCollection');
  assert.equal(s.whole.members, 4);
  s = summaryOf(await ask({ t: 'undo', id: 5 }));
  assert.ok(s.whole?.ok);
  assert.equal(s.whole.type, 'MultiPoint');

  // One geometry is its own string: nothing is made of it.
  s = summaryOf(
    await ask({ t: 'convert', id: 6, format: 'geojson', text: JSON.stringify(POINT), options }),
  );
  assert.equal(s.whole, undefined);

  // A document with no single string says why, in the same place.
  s = summaryOf(
    await ask({
      t: 'convert',
      id: 7,
      format: 'geojson',
      text: collection([POINT, { type: 'Point', coordinates: [1, 2, 3] }]),
      options,
    }),
  );
  assert.ok(s.whole && !s.whole.ok);
  assert.match(s.whole.message, /Feature 1 has 2 numbers in each position and feature 2 has 3/);
  told = finished(replies, s.stamp);
  assert.equal(told, undefined);
});

test('strings that were pasted: the one string is written at the options, not at theirs', async () => {
  const { host: h, ask, replies } = host();
  await h.handle({ t: 'whole', upTo: WHOLE_POSITIONS });
  const a = { type: 'Point' as const, coordinates: [1.12345, 2.5] };
  const b = { type: 'Point' as const, coordinates: [3.25, 4.75] };
  const text = `${codec.encode(a, 5)}\n${codec.encode(b, { precision: 7, checksum: true })}`;
  let s = summaryOf(await ask({ t: 'convert', id: 1, format: 'geotini', text, options: DEFAULTS }));
  assert.equal(s.given, true);
  await until(() => finished(replies, s.stamp) !== undefined);
  const told = finished(replies, s.stamp);
  assert.equal(
    told?.text,
    codec.encode({ type: 'MultiPoint', coordinates: [a.coordinates, b.coordinates] }, 6),
  );
  // With the size encoder the features' strings go through `canonical`, and
  // the one string is the canonical one of the geometry.
  const options: Options = { ...DEFAULTS, encoder: 'size' };
  s = summaryOf(await ask({ t: 'options', id: 2, options }));
  assert.ok(s.whole?.ok);
  assert.equal(codec.canonical(s.whole.text), s.whole.text);
});

/** Features of the benchmark's generator: points, lines and polygons with holes. */
function made(kind: string, count: number): Geometry[] {
  const list: Geometry[] = [];
  for (const f of generated(kind, 3) as Iterable<{ geometry: Geometry }>) {
    if (list.length >= count) break;
    list.push(f.geometry);
  }
  return list;
}

test('a big document: a slice at a time, the string first, and the same sizes as in one go', async () => {
  // Each over the 30,000 positions up to which a document is written at once.
  const cases: [name: string, list: (Geometry | null)[], type: TypeName][] = [
    ['points', [...made('points', 30_500), KINDS.MultiPoint], 'MultiPoint'],
    ['lines', [...made('lines', 2_600), KINDS.MultiLineString, null], 'MultiLineString'],
    ['polygons', [KINDS.MultiPolygon, ...made('polygons', 2_600)], 'MultiPolygon'],
    ['mixed', [...made('mixed', 6_000), KINDS.GeometryCollection], 'GeometryCollection'],
    // One feature with a geometry among those without: its own string.
    [
      'one',
      [null, { type: 'LineString', coordinates: made('points', 30_100).map((g) => (g as { coordinates: number[] }).coordinates) }, null], // prettier-ignore
      'LineString',
    ],
  ];
  for (const [name, list, type] of cases) {
    const { host: h, ask, replies } = host();
    await h.handle({ t: 'whole', upTo: WHOLE_POSITIONS });
    const s = summaryOf(
      await ask({
        t: 'convert',
        id: 1,
        format: 'geojson',
        text: collection(list),
        options: DEFAULTS,
      }),
    );
    assert.ok(s.positions > 30_000 && s.positions <= WHOLE_POSITIONS, name);
    assert.equal(s.whole, undefined, name);
    await until(() => finished(replies, s.stamp) !== undefined);
    const all = wholes(replies).filter((w) => w.stamp === s.stamp);
    // The string comes before its sizes: the page shows it while they are counted.
    assert.equal(all.length, 2, name);
    const [early, told] = all as [Ok, Ok];
    assert.ok(early.ok && told.ok, name);
    assert.equal(early.jsonChars, null);
    assert.equal(early.bytes, null);
    assert.equal(early.text, told.text);
    assert.equal(told.type, type, name);
    // It said how far it was, before the string and after it.
    const at = replies.findIndex((r) => r.t === 'whole');
    assert.ok(
      replies.slice(0, at).some((r) => r.t === 'wholing'),
      name,
    );
    assert.ok(
      replies.slice(at).some((r) => r.t === 'wholing'),
      name,
    );
    for (const r of replies) if (r.t === 'wholing') assert.ok(r.done >= 0 && r.done <= 1 && r.stamp === s.stamp); // prettier-ignore

    // All of the string, which the page asks for when it copies.
    const reply = await ask({ t: 'one', id: 2, what: 'string' });
    assert.ok(reply.t === 'value' && typeof reply.value === 'string');
    const string = reply.value;
    const want = expected(list);
    assert.ok(want);
    assert.equal(string, codec.encode(want, 6), name);
    assert.equal(told.chars, string.length);
    // A string longer than a box takes is in the page by its start only.
    assert.equal(told.text, string.length > TEXT_LIMIT ? string.slice(0, WHOLE_START) : string, name); // prettier-ignore
    // The sizes are the ones a small document gets from decoding its string,
    // though this one's GeoJSON was never one text.
    const limits = { maxLength: Infinity, maxPositions: Infinity };
    const back = codec.decode(string, limits);
    assert.deepEqual(back, want, name);
    const json = JSON.stringify(back);
    assert.equal(told.jsonChars, json.length, name);
    assert.equal(told.bytes, codec.toValue(string, limits).length, name);
    assert.deepEqual(
      told.gzip,
      { strings: gzipSync(`${string}\n`).length, json: gzipSync(`${json}\n`).length },
      name,
    );
  }
});

test('a document over the limit is written as one string only when it is asked for', async () => {
  const { host: h, ask, replies } = host();
  // The page says the limit. A small one here: the real one is 400,000
  // positions, and nothing about this depends on the number.
  await h.handle({ t: 'whole', upTo: 60_000 });
  const list = made('points', 60_001);
  const text = collection(list);
  const s = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS }),
  );
  await until(() => replies.some((r) => r.t === 'gzip'), 60_000);
  assert.deepEqual(wholes(replies), []);
  assert.ok(!replies.some((r) => r.t === 'wholing'));

  // The page shows this one as one string: it is written whatever its size.
  await h.handle({ t: 'whole', upTo: Infinity });
  const told = finished(replies, s.stamp);
  assert.ok(told);
  assert.equal(told.type, 'MultiPoint');
  assert.equal(told.members, list.length);
  assert.ok(told.chars > TEXT_LIMIT);
  assert.equal(told.text.length, WHOLE_START);

  // And looked at closely: its settings, and its value by its start.
  const reply = await ask({ t: 'one', id: 2, what: 'inspect' });
  assert.ok(reply.t === 'value');
  const seen = reply.value as Inspection;
  assert.equal(seen.row, -1);
  assert.equal(seen.stamp, s.stamp);
  assert.equal(seen.chars, told.chars);
  assert.equal(seen.bytes, told.bytes);
  assert.equal(seen.cut, true);
  assert.deepEqual(seen.settings, { precision: 6, zPrecision: null, mPrecision: null, check: 'none' }); // prettier-ignore
  const hex = await ask({ t: 'one', id: 3, what: 'hex' });
  assert.ok(hex.t === 'value' && typeof hex.value === 'string');
  assert.equal(hex.value.length, (told.bytes ?? 0) * 2);
  assert.ok(hex.value.startsWith(seen.hex));
  const base64 = await ask({ t: 'one', id: 4, what: 'base64' });
  assert.ok(base64.t === 'value' && typeof base64.value === 'string');
  assert.equal(Buffer.from(base64.value, 'base64').toString('hex'), hex.value);
});

test('an edit of a big document: the string is written again when the edits have stopped', async () => {
  const { host: h, ask, replies } = host();
  await h.handle({ t: 'whole', upTo: WHOLE_POSITIONS });
  const list = made('lines', 3_000);
  let s = summaryOf(
    await ask({
      t: 'convert',
      id: 1,
      format: 'geojson',
      text: collection(list),
      options: DEFAULTS,
    }),
  );
  await until(
    () => finished(replies, s.stamp) !== undefined && replies.some((r) => r.t === 'gzip'),
  );
  // Two edits, one after the other: the sizes of the features' strings are
  // kept up with each, and the one string waits for the second.
  await ask({ t: 'edit', id: 2, op: { t: 'add', geometry: LINE } });
  s = summaryOf(await ask({ t: 'edit', id: 3, op: { t: 'add', geometry: KINDS.MultiLineString } }));
  assert.equal(s.whole, undefined);
  await until(() => finished(replies, s.stamp) !== undefined);
  const told = finished(replies, s.stamp);
  assert.equal(told?.members, 3_002);
  assert.equal(told?.type, 'MultiLineString');
  // Nothing was written for the edit in between.
  assert.ok(!wholes(replies).some((w) => w.stamp === s.stamp - 1));
  const reply = await ask({ t: 'one', id: 4, what: 'string' });
  assert.ok(reply.t === 'value' && typeof reply.value === 'string');
  assert.deepEqual(codec.decode(reply.value), expected([...list, LINE, KINDS.MultiLineString]));
});

test('a string that is no longer wanted is given up, and one for older strings is too', async () => {
  const { host: h, ask, replies } = host();
  const list = made('mixed', 8_000);
  const text = collection(list);
  const s = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS }),
  );
  // Asked for, and not any more before it is written.
  const on = h.handle({ t: 'whole', upTo: Infinity });
  const off = h.handle({ t: 'whole', upTo: 0 });
  await Promise.all([on, off]);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.deepEqual(wholes(replies), []);

  // Asked for again, and the options change while it is written: only the
  // strings of the new options get one.
  const again = h.handle({ t: 'whole', upTo: Infinity });
  const options: Options = { ...DEFAULTS, precision: 4 };
  const changed = ask({ t: 'options', id: 2, options });
  await Promise.all([again, changed]);
  await until(() => finished(replies, s.stamp + 1) !== undefined);
  assert.ok(!wholes(replies).some((w) => w.stamp === s.stamp && w.ok && w.jsonChars !== null));
  const reply = await ask({ t: 'one', id: 3, what: 'string' });
  assert.ok(reply.t === 'value' && typeof reply.value === 'string');
  assert.equal(reply.value, codec.encode(expected(list)!, 4));
});

test('text typed over the one string is a step of undo of its own, however soon it comes', async () => {
  const { ask } = host();
  const two = collection([POINT, LINE]);
  const first = summaryOf(
    await ask({ t: 'convert', id: 1, format: 'geojson', text: two, options: DEFAULTS }),
  );
  assert.equal(first.features, 2);
  // Typed at once after it: without `apart` both would be one burst of
  // typing, and one undo would leave no document at all.
  const other = codec.encode(KINDS.MultiPoint, 6);
  const typed = { t: 'convert', format: 'geotini', options: DEFAULTS, apart: true } as const;
  assert.equal(summaryOf(await ask({ ...typed, id: 2, text: other })).features, 1);
  // What is typed on is the same burst: the document has one feature now.
  const more = codec.encode(POINT, 6);
  assert.equal(summaryOf(await ask({ ...typed, id: 3, text: more })).features, 1);
  const back = await ask({ t: 'undo', id: 4 });
  assert.ok(back.t === 'done' && back.ok && back.summary);
  assert.equal(back.summary.features, 2);
  assert.deepEqual(back.history, [1, 1]);
});
