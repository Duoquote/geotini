import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ImportError } from '../../src/data/context.ts';
import type { JsonSink } from '../../src/data/geojson.ts';
import { Scanner } from '../../src/data/scan.ts';
import { context, readFixture, readText } from './helpers.ts';

const POINT = { type: 'Point', coordinates: [13.40495, 52.52001] };
const LINE = {
  type: 'LineString',
  coordinates: [
    [0, 0],
    [1, 1],
  ],
};
const feature = (geometry: unknown, properties: unknown = {}, id?: unknown): unknown =>
  id === undefined
    ? { type: 'Feature', properties, geometry }
    : { type: 'Feature', id, properties, geometry };

/** Everything a scanner finds in `text`, fed to it `step` bytes at a time. */
function scan(text: string, step: number): { items: [unknown, boolean][]; envelopes: unknown[] } {
  const items: [unknown, boolean][] = [];
  const envelopes: unknown[] = [];
  const sink: JsonSink = {
    item: (value, inCollection) => void items.push([value, inCollection]),
    envelope: (value) => void envelopes.push(value),
  };
  const scanner = new Scanner(sink);
  const bytes = new TextEncoder().encode(text);
  for (let at = 0; at < bytes.length; at += step) scanner.push(bytes.slice(at, at + step));
  scanner.end();
  return { items, envelopes };
}

const TRICKY = {
  type: 'FeatureCollection',
  name: 'features',
  note: 'a "features": [ in a string, with ] } and \\ and é中🍸',
  nested: { features: [1, 2, { features: [] }] },
  features: [
    feature(POINT, { features: '[', text: 'braces } ] { [ and a quote \\" inside', n: -1.5e-7 }),
    feature(null, null),
    feature(LINE, { deep: { a: [{ b: [[], {}] }] }, s: '\\', e: '' }, 'id-1'),
    feature(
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
      {},
      3,
    ),
  ],
  bbox: [0, 0, 13.4, 52.5],
};

test('the scanner finds the same features whatever the size of the pieces', () => {
  for (const text of [
    JSON.stringify(TRICKY),
    JSON.stringify(TRICKY, null, 2),
    JSON.stringify(TRICKY, null, '\t'),
  ]) {
    for (const step of [1, 2, 3, 7, 16, 61, 1000, 1 << 20]) {
      const { items, envelopes } = scan(text, step);
      assert.deepEqual(
        items.map(([value]) => value),
        TRICKY.features,
        `step ${step}`,
      );
      assert.ok(items.every(([, inCollection]) => inCollection));
      // The envelope is the collection with its features taken out.
      assert.deepEqual(envelopes, [{ ...TRICKY, features: [] }]);
    }
  }
});

test('top-level values one after another are items too', () => {
  const values = [feature(POINT, { a: 1 }), POINT, feature(LINE), 12, 'text', null, [1, 2]];
  for (const separator of ['\n', '\r\n', ' ', '\n\x1e', '']) {
    // Numbers and words need something between them; objects don't.
    const list = separator === '' ? values.slice(0, 3) : values;
    const text =
      (separator === '\n\x1e' ? '\x1e' : '') + list.map((v) => JSON.stringify(v)).join(separator);
    for (const step of [1, 5, 64, 1 << 20]) {
      const { items, envelopes } = scan(text, step);
      assert.deepEqual(
        items.map(([value]) => value),
        list,
        `separator ${JSON.stringify(separator)}, step ${step}`,
      );
      assert.ok(items.every(([, inCollection]) => !inCollection));
      assert.deepEqual(envelopes, []);
    }
  }
});

test('several collections one after another each give their features', () => {
  const a = { type: 'FeatureCollection', features: [feature(POINT), feature(LINE)] };
  const b = { type: 'FeatureCollection', features: [] };
  const c = { features: [feature(null)], type: 'FeatureCollection' };
  const { items, envelopes } = scan([a, b, c].map((v) => JSON.stringify(v)).join('\n'), 9);
  assert.equal(items.length, 3);
  assert.equal(envelopes.length, 3);
});

test('a collection that ends early, or closes what it never opened, is refused with the place', () => {
  const text = JSON.stringify(TRICKY);
  assert.throws(
    () => scan(text.slice(0, 300), 50),
    /ends in the middle of a (string|value), at byte 305/,
  );
  assert.throws(() => scan('{"type":"Point"}}', 4), /a } at byte 16 closes nothing/);
  assert.throws(() => scan(']', 4), /a ] at byte 0 closes nothing/);
  assert.throws(
    () => scan('{"type":"FeatureCollection","features":[{"a":1},{"b":oops},{"c":3}]}', 1000),
    (e) => e instanceof ImportError && /near byte \d+, in item 2/.test(e.message),
  );
});

test('a Geometry, a Feature and a FeatureCollection keep what they were', async () => {
  const geometry = await readText(JSON.stringify(POINT));
  assert.equal(geometry.root, 'geometry');
  assert.equal(geometry.format, 'GeoJSON');
  assert.deepEqual(geometry.geojson, POINT);

  const one = await readText(JSON.stringify(feature(POINT, { name: 'Berlin' }, 5)));
  assert.equal(one.root, 'feature');
  assert.deepEqual(one.geojson, feature(POINT, { name: 'Berlin' }, 5));

  const many = await readText(JSON.stringify(TRICKY, null, 2), 'tricky.geojson');
  assert.equal(many.root, 'collection');
  assert.equal(many.model.count, 4);
  assert.equal(many.model.stats.empty, 1);
  assert.deepEqual(
    many.geojson.features[2],
    feature(LINE, { deep: { a: [{ b: [[], {}] }] }, s: '\\', e: '' }, 'id-1'),
  );
  // null properties and {} both read back as {}.
  assert.deepEqual(many.geojson.features[1], feature(null, {}));
});

test('newline-delimited GeoJSON and text sequences are collections', async () => {
  const lines = [feature(POINT, { a: 1 }), feature(LINE, { a: 2 }), POINT].map((v) =>
    JSON.stringify(v),
  );
  for (const text of [
    lines.join('\n'),
    `${lines.join('\r\n')}\r\n`,
    lines.map((l) => `\x1e${l}\n`).join(''),
  ]) {
    const read = await readText(text, 'x.ndjson');
    assert.equal(read.format, 'newline-delimited GeoJSON');
    assert.equal(read.root, 'collection');
    assert.equal(read.model.count, 3);
    assert.deepEqual(read.geojson.features[2], feature(POINT, {}));
  }
});

test('a byte order mark, an empty collection and an array of features are taken', async () => {
  const bom = await readText(`\ufeff${JSON.stringify(POINT)}`);
  assert.deepEqual(bom.geojson, POINT);
  const empty = await readText('{"type":"FeatureCollection","features":[]}');
  assert.equal(empty.model.count, 0);
  assert.equal(empty.root, 'collection');
  const array = await readText(JSON.stringify([feature(POINT), LINE]));
  assert.equal(array.model.count, 2);
  // A bare geometry where a Feature should be.
  const loose = await readText(JSON.stringify({ type: 'FeatureCollection', features: [POINT] }));
  assert.equal(loose.model.count, 1);
});

test('what is JSON but not GeoJSON is refused in words', async () => {
  const cases: [string, RegExp][] = [
    ['{"type":"FeatureCollection"}', /no features array/],
    ['{"type":"FeatureCollection","features":{}}', /no features array/],
    ['{"type":"Topologie"}', /"Topologie" is not a GeoJSON type/],
    ['{"a":1}', /no GeoJSON type/],
    ['[1,2]', /not a GeoJSON object/],
    [
      '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[1,"2"]}}]}',
      /Feature 1: a coordinate is "2", not a number/,
    ],
    [
      '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":null},7]}',
      /Feature 2: is not an object/,
    ],
    [
      '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Circle"}}]}',
      /Feature 1: "Circle" is not a geometry type/,
    ],
    [
      '{"type":"Feature","geometry":{"type":"Point","coordinates":[1]}}',
      /Feature 1: a position is not a list of two or more numbers/,
    ],
    ['{"type":"Point","coordinates":[[1,2]]}', /A position is not|A coordinate is/],
    ['{"type":"FeatureCollection","features":[', /ends in the middle/],
    ['   ', /Can't tell what this is|no JSON value/],
  ];
  for (const [text, message] of cases) {
    await assert.rejects(
      readText(text, 'x.geojson'),
      (e) => e instanceof ImportError && message.test(e.message),
      text,
    );
  }
});

test('a named coordinate system other than WGS84 gets a note', async () => {
  const withCrs = (name: string): string =>
    JSON.stringify({
      type: 'FeatureCollection',
      crs: { type: 'name', properties: { name } },
      features: [feature(POINT)],
    });
  assert.deepEqual((await readText(withCrs('urn:ogc:def:crs:OGC:1.3:CRS84'))).notes, []);
  assert.deepEqual((await readText(withCrs('urn:ogc:def:crs:EPSG::4326'))).notes, []);
  const [note] = (await readText(withCrs('urn:ogc:def:crs:EPSG::3857'))).notes;
  assert.match(note ?? '', /EPSG::3857.*expects WGS84/);
});

test('reading in one piece gives the same model as reading in chunks', async () => {
  const text = JSON.stringify(TRICKY);
  const chunked = context();
  const whole = context();
  whole.whole = true;
  const { open } = await import('../../src/data/open.ts');
  await open(new Blob([text]), 'a.geojson', chunked);
  await open(new Blob([text]), 'a.geojson', whole);
  const a = chunked.builder.finish('collection');
  const b = whole.builder.finish('collection');
  assert.deepEqual([...a.coords], [...b.coords]);
  assert.deepEqual([...a.type], [...b.type]);
  assert.equal(a.props.get(0), b.props.get(0));
});

test('Natural Earth lakes: a real file reads whole', async () => {
  const lakes = await readFixture('ne_110m_lakes.geojson');
  assert.equal(lakes.format, 'GeoJSON');
  assert.equal(lakes.model.count, 24);
  assert.equal(lakes.model.stats.types.Polygon, 24);
  assert.equal(lakes.model.stats.positions, 465);
  const baikal = lakes.geojson.features[0] as {
    properties: { name: string };
    geometry: { coordinates: number[][][] };
  };
  assert.equal(baikal.properties.name, 'Lake Baikal');
  assert.deepEqual(baikal.geometry.coordinates[0]?.[0], [106.579986, 52.799982]);
});
