// The exporters: each format written by the data worker's own code, and
// read back by the importer of step 2 where there is one.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Geometry } from 'geotini';
import { features as generated } from '../../scripts/gen.mjs';
import { kmlOf, wktOf } from '../../src/data/export.ts';
import { Host } from '../../src/data/host.ts';
import { DEFAULTS, type Options } from '../../src/data/options.ts';
import type { ExportFormat, Exported, Reply, Request } from '../../src/data/types.ts';
import { codec, host, readText } from './helpers.ts';

interface F {
  type: 'Feature';
  id?: string | number;
  properties: Record<string, unknown>;
  geometry: Geometry | null;
}

// One of every geometry type, a feature without one, and properties of
// every kind, with the characters a CSV and an XML file have to escape.
const FEATURES: F[] = [
  { type: 'Feature', id: 'a', properties: { name: 'Brandenburg Gate', height: 26, open: true }, geometry: { type: 'Point', coordinates: [13.377704, 52.516275] } }, // prettier-ignore
  { type: 'Feature', id: 7, properties: { name: 'Matterhorn, "the horn"', note: 'two\nlines', ele: 4478 }, geometry: { type: 'Point', coordinates: [7.658611, 45.976389, 4478.2] } }, // prettier-ignore
  { type: 'Feature', properties: { name: 'A & B <stops>', tags: ['bus', 'tram'], more: { lines: 3 } }, geometry: { type: 'MultiPoint', coordinates: [[13.4, 52.5], [13.41, 52.51]] } }, // prettier-ignore
  { type: 'Feature', properties: { name: 'Ridge', desc: 'up and over', type: 'hike', nothing: null }, geometry: { type: 'LineString', coordinates: [[7.65, 45.97, 3000], [7.66, 45.98, 3500.5], [7.67, 45.99, 4000]] } }, // prettier-ignore
  { type: 'Feature', properties: { name: 'Two streets', number: 12 }, geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [1, 1]], [[2, 2], [3, 3], [4, 5]]] } }, // prettier-ignore
  { type: 'Feature', properties: { name: 'Courtyard', 'a,b': ' padded ' }, geometry: { type: 'Polygon', coordinates: [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]], [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]] } }, // prettier-ignore
  { type: 'Feature', properties: { name: 'Islands' }, geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [6, 5], [6, 6], [5, 5]]]] } }, // prettier-ignore
  { type: 'Feature', properties: {}, geometry: { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2] }, { type: 'LineString', coordinates: [[1, 2], [3, 4]] }] } }, // prettier-ignore
  { type: 'Feature', properties: { name: 'Nowhere' }, geometry: null },
];
const COLLECTION = { type: 'FeatureCollection', features: FEATURES };

type Opened = ReturnType<typeof host>;

async function opened(
  collection: unknown = COLLECTION,
  options: Options = DEFAULTS,
): Promise<Opened> {
  // prettier-ignore
  const h = host();
  const done = await h.ask({
    t: 'convert',
    id: 1,
    format: 'geojson',
    text: JSON.stringify(collection),
    options,
  });
  assert.ok(done.t === 'done' && done.ok);
  return h;
}

let nextId = 10;

async function written(
  h: Opened,
  format: ExportFormat,
  more: { pretty?: boolean; rounded?: boolean } = {},
): Promise<{ text: string; result: Exported & { ok: true } }> {
  const reply = await h.ask({ t: 'export', id: nextId++, format, ...more });
  assert.ok(reply.t === 'value');
  const result = reply.value as Exported;
  assert.ok(result.ok, result.ok ? '' : result.message);
  assert.ok(result.blob);
  const text = await result.blob.text();
  assert.equal(result.bytes, new TextEncoder().encode(text).length);
  return { text, result };
}

/** What a string at the default options holds for a geometry. */
const held = (g: Geometry, o = { precision: 6 }): Geometry => codec.decode(codec.encode(g, o));

test('GeoJSON: a FeatureCollection with the properties and the ids, indented or not', async () => {
  const h = await opened();
  for (const pretty of [true, false]) {
    const { text, result } = await written(h, 'geojson', { pretty });
    assert.deepEqual(JSON.parse(text), COLLECTION);
    assert.equal(result.written, FEATURES.length);
    assert.deepEqual(result.notes, []);
    // The importer reads it back as the same document.
    const back = await readText(text, 'out.geojson');
    assert.equal(back.format, 'GeoJSON');
    assert.deepEqual(back.geojson, COLLECTION);
  }
  const indented = (await written(h, 'geojson', { pretty: true })).text;
  // As the GeoJSON tab writes it: a position to a line.
  assert.ok(indented.startsWith('{\n  "type": "FeatureCollection",\n  "features": [\n    {\n      "type": "Feature",\n')); // prettier-ignore
  assert.ok(indented.includes('        "coordinates": [13.377704, 52.516275]\n'));
  assert.ok(indented.endsWith('\n  ]\n}\n'));
  // Not indented, a feature is a line.
  const plain = (await written(h, 'geojson')).text;
  assert.equal(plain.split('\n').length, FEATURES.length + 3);
  assert.deepEqual(JSON.parse(plain.split('\n')[1]?.slice(0, -1) ?? ''), FEATURES[0]);
  assert.ok(!plain.split('\n')[1]?.includes(' '.repeat(2)));
});

test('GeoJSON of one bare geometry is a collection of one feature', async () => {
  const h = await opened(FEATURES[5]!.geometry);
  const { text } = await written(h, 'geojson');
  assert.deepEqual(JSON.parse(text), {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: FEATURES[5]!.geometry }],
  });
});

test('NDJSON: a feature to a line, read back as the same features', async () => {
  const h = await opened();
  const { text } = await written(h, 'ndjson', { pretty: true });
  const lines = text.split('\n');
  assert.equal(lines.pop(), '');
  assert.deepEqual(
    lines.map((line) => JSON.parse(line) as unknown),
    FEATURES,
  );
  const back = await readText(text, 'out.ndjson');
  assert.equal(back.format, 'newline-delimited GeoJSON');
  assert.deepEqual(back.geojson.features, FEATURES);
});

test('coordinates as the strings hold them, when that is asked for', async () => {
  const precise = {
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { n: 1 }, geometry: { type: 'Point', coordinates: [13.4049541234, 52.5200081234] } }, // prettier-ignore
      { type: 'Feature', properties: {}, geometry: null },
    ],
  };
  const h = await opened(precise, { ...DEFAULTS, precision: 3 });
  // As the document has them.
  assert.deepEqual(JSON.parse((await written(h, 'geojson')).text), precise);
  // As a string of 3 decimals holds them.
  const rounded = JSON.parse((await written(h, 'geojson', { rounded: true })).text) as typeof precise; // prettier-ignore
  assert.deepEqual(rounded.features[0]?.geometry?.coordinates, [13.405, 52.52]);
  assert.deepEqual(rounded.features[0]?.properties, { n: 1 });
  assert.equal(rounded.features[1]?.geometry, null);
  assert.equal((await written(h, 'wkt', { rounded: true })).text, 'POINT (13.405 52.52)\n');
  assert.ok((await written(h, 'kml', { rounded: true })).text.includes('<coordinates>13.405,52.52</coordinates>')); // prettier-ignore
});

test('strings: a .geotini file with its header, read back as the same geometries', async () => {
  const h = await opened();
  const { text, result } = await written(h, 'geotini');
  const lines = text.split('\n');
  // The header of integrations/gdal/README.md, then a string to a line.
  assert.equal(lines[0], '#geotini crs=EPSG:4326');
  const withGeometry = FEATURES.filter((f) => f.geometry);
  assert.deepEqual(
    lines.slice(1, -1),
    withGeometry.map((f) => codec.encode(f.geometry!, { precision: 6 })),
  );
  assert.equal(lines.at(-1), '');
  assert.equal(result.written, withGeometry.length);
  assert.deepEqual(result.notes, ["1 feature has no string and isn't in the file."]);
  const back = await readText(text, 'out.geotini');
  assert.equal(back.format, 'geotini strings');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    withGeometry.map((f) => held(f.geometry!)),
  );
  // Without its name, too: the header doesn't hide what the file is.
  assert.equal((await readText(text, '')).format, 'geotini strings');
});

test('strings are written at the options, and a file of checked strings says so', async () => {
  const options: Options = { ...DEFAULTS, precision: 4, check: 'short', encoder: 'size' };
  const h = await opened(COLLECTION, options);
  const { text } = await written(h, 'geotini');
  const lines = text.trimEnd().split('\n');
  assert.equal(lines[0], '#geotini crs=EPSG:4326 checksum=required');
  assert.equal(
    lines[1],
    codec.encode(FEATURES[0]!.geometry!, { precision: 4, checksum: 'short', favor: 'size' }),
  );
  for (const line of lines.slice(1)) codec.decode(line, { checksum: true });
  // The other formats that have strings follow the options too.
  const csv = (await written(h, 'csv')).text.split('\n');
  assert.ok(csv[1]?.startsWith(`${lines[1]},`));
  const values = (await written(h, 'values')).text.split('\n');
  assert.equal(values[0], Buffer.from(codec.toValue(lines[1])).toString('hex'));
});

test('strings that were pasted are written as they were given', async () => {
  // A string at precision 5 with a full check, in a playground set to 6.
  const given = codec.encode(FEATURES[0]!.geometry!, { precision: 5, checksum: true });
  const h = host();
  await h.ask({ t: 'convert', id: 1, format: 'geotini', text: `${given}\nDZqSC6hPP`, options: DEFAULTS }); // prettier-ignore
  const { text } = await written(h, 'geotini');
  // Not every string has a check, so the header doesn't promise one.
  assert.equal(text, `#geotini crs=EPSG:4326\n${given}\nDZqSC6hPP\n`);
});

test('CSV: a geotini column and a column for each property, read back', async () => {
  const h = await opened();
  const { text, result } = await written(h, 'csv');
  const lines = text.split('\n');
  // An id column, since features have ids: text as it is, a number as JSON.
  assert.equal(lines[0], 'geotini,id,name,height,open,note,ele,tags,more,desc,type,nothing,number,"a,b"'); // prettier-ignore
  assert.equal(result.written, FEATURES.length);
  // Quotes doubled, a line break kept inside its quotes, JSON for what isn't text.
  assert.ok(lines[1]?.includes(',a,Brandenburg Gate,26,true,'));
  assert.ok(text.includes(',7,"Matterhorn, ""the horn""",,,"two\nlines",4478,'));
  assert.ok(text.includes(',,A & B <stops>,,,,,"[""bus"",""tram""]","{""lines"":3}",'));
  assert.ok(text.includes('," padded "\n'));
  // The feature without a geometry is a row with an empty first cell.
  assert.ok(text.endsWith('\n,,Nowhere,,,,,,,,,,,\n'));
  const back = await readText(text, 'out.csv');
  assert.equal(back.format, 'CSV');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    FEATURES.map((f) => f.geometry && held(f.geometry)),
  );
  // A table has text and nothing else: every cell comes back as it was written.
  // The id too: a CSV doesn't say which of its columns is one, so it is a
  // property named id when the file is read again.
  assert.deepEqual(back.geojson.features[1]?.properties, {
    id: '7',
    name: 'Matterhorn, "the horn"',
    height: '',
    open: '',
    note: 'two\nlines',
    ele: '4478',
    tags: '',
    more: '',
    desc: '',
    type: '',
    nothing: '',
    number: '',
    'a,b': '',
  });
  const third = back.geojson.features[2]?.properties as Record<string, string>;
  assert.equal(third.tags, '["bus","tram"]');
  assert.equal(third.more, '{"lines":3}');
  assert.equal((back.geojson.features[5]?.properties as Record<string, string>)['a,b'], ' padded ');
  assert.equal((back.geojson.features[0]?.properties as Record<string, string>).open, 'true');
  assert.match(back.notes.join(' '), /1 row has no coordinates/);
});

test('CSV of geometries without properties still has a row for each', async () => {
  const h = await opened({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [1, 2] } },
      { type: 'Feature', properties: {}, geometry: null },
    ],
  });
  const { text } = await written(h, 'csv');
  assert.equal(text, `geotini\n${codec.encode({ type: 'Point', coordinates: [1, 2] }, 6)}\n""\n`);
});

test('binary values: hex, a value to a line, read back as the same geometries', async () => {
  const h = await opened();
  const { text, result } = await written(h, 'values');
  const withGeometry = FEATURES.filter((f) => f.geometry);
  const lines = text.trimEnd().split('\n');
  assert.deepEqual(
    lines,
    withGeometry.map((f) => Buffer.from(codec.encodeValue(f.geometry!, { precision: 6 })).toString('hex')), // prettier-ignore
  );
  assert.deepEqual(result.notes, ["1 feature has no value and isn't in the file."]);
  const back = await readText(text, 'out-values.txt');
  assert.equal(back.format, 'binary values in hex');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    withGeometry.map((f) => held(f.geometry!)),
  );
});

test('WKT: a geometry to a line, with Z where there is one, read back the same', async () => {
  const h = await opened();
  const { text, result } = await written(h, 'wkt');
  const lines = text.trimEnd().split('\n');
  assert.equal(lines[0], 'POINT (13.377704 52.516275)');
  assert.equal(lines[1], 'POINT Z (7.658611 45.976389 4478.2)');
  assert.equal(lines[2], 'MULTIPOINT ((13.4 52.5), (13.41 52.51))');
  assert.equal(lines[3], 'LINESTRING Z (7.65 45.97 3000, 7.66 45.98 3500.5, 7.67 45.99 4000)');
  assert.equal(lines[7], 'GEOMETRYCOLLECTION (POINT (1 2), LINESTRING (1 2, 3 4))');
  assert.deepEqual(result.notes, ["1 feature has no geometry and isn't in the file."]);
  const back = await readText(text, 'out.wkt');
  assert.equal(back.format, 'WKT');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    FEATURES.filter((f) => f.geometry).map((f) => f.geometry),
  );
});

test('WKT of what is empty, of M, and of positions that differ in length', () => {
  const cases: [unknown, string][] = [
    [{ type: 'Point', coordinates: [] }, 'POINT EMPTY'],
    [{ type: 'LineString', coordinates: [] }, 'LINESTRING EMPTY'],
    [{ type: 'Polygon', coordinates: [] }, 'POLYGON EMPTY'],
    [{ type: 'Polygon', coordinates: [[]] }, 'POLYGON (EMPTY)'],
    [{ type: 'MultiPolygon', coordinates: [] }, 'MULTIPOLYGON EMPTY'],
    [{ type: 'GeometryCollection', geometries: [] }, 'GEOMETRYCOLLECTION EMPTY'],
    [{ type: 'Point', coordinates: [1, 2, 3, 4] }, 'POINT ZM (1 2 3 4)'],
    // A position without the Z its neighbours have gets 0.
    [{ type: 'LineString', coordinates: [[1, 2, 3], [4, 5]] }, 'LINESTRING Z (1 2 3, 4 5 0)'], // prettier-ignore
    [{ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] }, 'MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)))'], // prettier-ignore
    // The members of a collection have the dimension of the whole.
    [{ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2, 3] }, { type: 'Point', coordinates: [] }, { type: 'Point', coordinates: [4, 5] }] }, 'GEOMETRYCOLLECTION Z (POINT Z (1 2 3), POINT Z EMPTY, POINT Z (4 5 0))'], // prettier-ignore
    [{ type: 'Point', coordinates: [1e-7, -1.5e21] }, 'POINT (1e-7 -1.5e+21)'],
  ];
  for (const [g, expected] of cases) {
    assert.equal(wktOf(g as Parameters<typeof wktOf>[0]), expected);
  }
});

test('every WKT this writes is read back by the WKT reader', async () => {
  const geometries = [
    { type: 'Point', coordinates: [] },
    { type: 'Polygon', coordinates: [[]] },
    { type: 'MultiLineString', coordinates: [] },
    { type: 'GeometryCollection', geometries: [] },
    { type: 'Point', coordinates: [1, 2, 3, 4] },
    { type: 'Point', coordinates: [1e-7, -1.5e21] },
    { type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [1, 2, 3] }, { type: 'Point', coordinates: [] }] }, // prettier-ignore
  ];
  const text = geometries.map((g) => wktOf(g as Parameters<typeof wktOf>[0])).join('\n');
  const back = await readText(text, 'x.wkt');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    geometries,
  );
});

/** A geometry the way KML holds it: one of several is a collection, and nothing has M. */
function asKml(g: Geometry): unknown {
  const three = (p: number[]): number[] => p.slice(0, 3);
  const part = (type: string, coordinates: unknown): unknown => ({ type, coordinates });
  const many = (parts: unknown[]): unknown =>
    parts.length === 1 ? parts[0] : { type: 'GeometryCollection', geometries: parts };
  switch (g.type) {
    case 'Point':
      return part('Point', three(g.coordinates));
    case 'LineString':
      return part('LineString', (g.coordinates as number[][]).map(three));
    case 'Polygon':
      return part(
        'Polygon',
        (g.coordinates as number[][][]).map((ring) => ring.map(three)),
      );
    case 'MultiPoint':
      return many((g.coordinates as number[][]).map((p) => part('Point', three(p))));
    case 'MultiLineString':
      return many((g.coordinates as number[][][]).map((l) => part('LineString', l.map(three))));
    case 'MultiPolygon':
      return many(
        (g.coordinates as number[][][][]).map((p) =>
          part(
            'Polygon',
            p.map((ring) => ring.map(three)),
          ),
        ),
      );
    default:
      return many(g.geometries.map(asKml));
  }
}

test('KML: a placemark for each feature, read back by the KML reader', async () => {
  const h = await opened();
  const { text, result } = await written(h, 'kml');
  assert.ok(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>\n')); // prettier-ignore
  assert.ok(text.endsWith('</Document>\n</kml>\n'));
  assert.ok(text.includes('<name>A &amp; B &lt;stops&gt;</name>'));
  assert.ok(text.includes('<Data name="a,b"><value> padded </value></Data>'));
  assert.equal(result.written, FEATURES.length);
  assert.deepEqual(result.notes, []);
  const back = await readText(text, 'out.kml');
  assert.equal(back.format, 'KML');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    FEATURES.map((f) => f.geometry && asKml(f.geometry)),
  );
  // The name and the description are a placemark's own, the rest is text.
  assert.deepEqual(back.geojson.features[0]?.properties, {
    name: 'Brandenburg Gate',
    height: '26',
    open: 'true',
  });
  assert.deepEqual(back.geojson.features[2]?.properties, {
    name: 'A & B <stops>',
    tags: '["bus","tram"]',
    more: '{"lines":3}',
  });
  assert.deepEqual(back.geojson.features[1]?.properties, {
    name: 'Matterhorn, "the horn"',
    note: 'two\nlines',
    ele: '4478',
  });
  assert.deepEqual(back.geojson.features[8], {
    type: 'Feature',
    properties: { name: 'Nowhere' },
    geometry: null,
  });
});

test('KML has no M, and says so when a feature had one', async () => {
  const h = await opened({ type: 'LineString', coordinates: [[1, 2, 3, 4], [5, 6, 7, 8]] }); // prettier-ignore
  const { text, result } = await written(h, 'kml');
  assert.ok(text.includes('<LineString><coordinates>1,2,3 5,6,7</coordinates></LineString>'));
  assert.deepEqual(result.notes, [
    "1 feature has M values, which KML has no place for. They aren't in the file.",
  ]);
  assert.equal(
    kmlOf({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.2]]] }), // prettier-ignore
    '<Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 1,0 1,1 0,0</coordinates></LinearRing></outerBoundaryIs><innerBoundaryIs><LinearRing><coordinates>0.2,0.2 0.4,0.2 0.4,0.4 0.2,0.2</coordinates></LinearRing></innerBoundaryIs></Polygon>',
  );
});

test('GPX: waypoints, then tracks, and nothing else', async () => {
  const h = await opened();
  const { text, result } = await written(h, 'gpx');
  assert.ok(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="geotini playground" xmlns="http://www.topografix.com/GPX/1/1">\n')); // prettier-ignore
  assert.ok(text.includes('<wpt lat="45.976389" lon="7.658611"><ele>4478.2</ele><name>Matterhorn, &quot;the horn&quot;</name></wpt>')); // prettier-ignore
  assert.ok(text.includes('<trk><name>Ridge</name><desc>up and over</desc><type>hike</type><trkseg><trkpt lat="45.97" lon="7.65"><ele>3000</ele></trkpt>')); // prettier-ignore
  assert.ok(text.includes('<trk><name>Two streets</name><number>12</number><trkseg>'));
  // Every waypoint is before the first track, as the schema wants it.
  assert.ok(text.lastIndexOf('<wpt') < text.indexOf('<trk>'));
  // Two points, a multipoint and two lines are in; three polygons and
  // collections and the feature without a geometry aren't.
  assert.equal(result.written, 5);
  assert.deepEqual(result.notes, [
    "GPX holds points and lines. 4 features are something else, or nothing, and aren't in the file.",
  ]);
  const back = await readText(text, 'out.gpx');
  assert.equal(back.format, 'GPX');
  assert.deepEqual(
    back.geojson.features.map((f) => f.geometry),
    [
      FEATURES[0]!.geometry,
      FEATURES[1]!.geometry,
      // A multipoint is a waypoint for each of its points.
      { type: 'Point', coordinates: [13.4, 52.5] },
      { type: 'Point', coordinates: [13.41, 52.51] },
      FEATURES[3]!.geometry,
      FEATURES[4]!.geometry,
    ],
  );
  assert.deepEqual(back.geojson.features[4]?.properties, {
    name: 'Ridge',
    desc: 'up and over',
    type: 'hike',
  });
  assert.deepEqual(back.geojson.features[5]?.properties, { name: 'Two streets', number: '12' });
});

// A document big enough that writing it takes more than one slice.
function big(count: number): string {
  const parts: string[] = [];
  for (const feature of generated('mixed', 3)) {
    if (parts.length >= count) break;
    parts.push(JSON.stringify(feature));
  }
  return `{"type":"FeatureCollection","features":[${parts.join(',')}]}`;
}

/** A host whose replies are seen as they are posted. */
function watched(onReply: (reply: Reply, h: Host) => void): {
  h: Host;
  replies: Reply[];
  ask: (m: Request) => Promise<Reply>;
} {
  const replies: Reply[] = [];
  const h: Host = new Host(
    codec,
    (reply) => {
      replies.push(reply);
      onReply(reply, h);
    },
    () => new Promise((resolve) => setImmediate(resolve)),
  );
  return {
    h,
    replies,
    async ask(m) {
      await h.handle(m);
      const id = 'id' in m ? m.id : -1;
      const reply = replies.find((r) => (r.t === 'done' || r.t === 'value') && r.id === id);
      if (!reply) throw new Error(`no answer to request ${id}`);
      return reply;
    },
  };
}

test('a big document is written in slices, with reports of how far it is', async () => {
  const text = big(60_000);
  const w = watched(() => undefined);
  await w.ask({ t: 'convert', id: 1, format: 'geojson', text, options: DEFAULTS });
  const reply = await w.ask({ t: 'export', id: 2, format: 'geojson', pretty: true });
  assert.ok(reply.t === 'value');
  const result = reply.value as Exported;
  assert.ok(result.ok && result.blob);
  assert.equal(result.written, 60_000);
  const progress = w.replies.filter((r) => r.t === 'progress' && r.id === 2);
  assert.ok(progress.length > 1, `${progress.length} reports`);
  for (const p of progress)
    assert.ok(p.t === 'progress' && p.done <= p.total && p.total === 60_000);
  // The same features, through 60,000 of them.
  const back = JSON.parse(await result.blob.text()) as { features: unknown[] };
  assert.deepEqual(back, JSON.parse(text));
  // Two passes for a CSV: the reports run to twice the rows.
  await w.ask({ t: 'export', id: 3, format: 'csv' });
  const csv = w.replies.filter((r) => r.t === 'progress' && r.id === 3);
  assert.ok(csv.some((p) => p.t === 'progress' && p.total === 120_000 && p.done > 60_000));
});

test('a file that is stopped is no file, and the next one is written', async () => {
  let stopped = false;
  const w = watched((reply, h) => {
    if (reply.t === 'progress' && reply.id === 2 && !stopped) {
      stopped = true;
      void h.handle({ t: 'export', id: 3, stop: true });
    }
  });
  await w.ask({ t: 'convert', id: 1, format: 'geojson', text: big(60_000), options: DEFAULTS });
  const reply = await w.ask({ t: 'export', id: 2, format: 'geojson', pretty: true });
  assert.ok(reply.t === 'value');
  assert.deepEqual(reply.value, { ok: false, cancelled: true, message: 'Stopped.' });
  const again = await w.ask({ t: 'export', id: 4, format: 'ndjson' });
  assert.ok(again.t === 'value' && (again.value as Exported).ok);
});

test('a document that changes while its file is written gives the file up', async () => {
  let changed = false;
  const w = watched((reply, h) => {
    if (reply.t === 'progress' && reply.id === 2 && !changed) {
      changed = true;
      void h.handle({ t: 'options', id: 3, options: { ...DEFAULTS, precision: 4 } });
    }
  });
  await w.ask({ t: 'convert', id: 1, format: 'geojson', text: big(60_000), options: DEFAULTS });
  const reply = await w.ask({ t: 'export', id: 2, format: 'geotini' });
  assert.ok(reply.t === 'value');
  const result = reply.value as Exported;
  assert.ok(!result.ok);
  assert.match(result.message, /^The document changed while its file was being written/);
});

test('with a handle the file is written into it piece by piece, and no Blob comes back', async () => {
  const pieces: Uint8Array[] = [];
  let closed = false;
  let aborted = false;
  const handle = {
    createWritable: () =>
      Promise.resolve({
        write: (piece: Uint8Array) => {
          assert.ok(!closed);
          pieces.push(piece);
          return Promise.resolve();
        },
        close: () => {
          closed = true;
          return Promise.resolve();
        },
        abort: () => {
          aborted = true;
          return Promise.resolve();
        },
      }),
  } as unknown as FileSystemFileHandle;
  const text = big(30_000);
  const h = await opened(JSON.parse(text));
  const reply = await h.ask({ t: 'export', id: 5, format: 'geojson', handle });
  assert.ok(reply.t === 'value');
  const result = reply.value as Exported;
  assert.ok(result.ok);
  assert.equal(result.blob, null);
  assert.ok(closed && !aborted);
  // More than one piece, none much over a megabyte, and together the file.
  assert.ok(pieces.length > 3);
  assert.ok(pieces.every((piece) => piece.length < 1.2 * 2 ** 20));
  const whole = Buffer.concat(pieces).toString('utf8');
  assert.equal(result.bytes, Buffer.concat(pieces).length);
  assert.deepEqual(JSON.parse(whole), JSON.parse(text));

  // A disk that fills up: the file is given up, and the reason is said.
  const full = {
    createWritable: () =>
      Promise.resolve({
        write: () => Promise.reject(new Error('The disk is full')),
        close: () => Promise.resolve(),
        abort: () => {
          aborted = true;
          return Promise.resolve();
        },
      }),
  } as unknown as FileSystemFileHandle;
  const failed = await h.ask({ t: 'export', id: 6, format: 'geojson', handle: full });
  assert.ok(failed.t === 'value');
  assert.deepEqual(failed.value, {
    ok: false,
    message: "The file couldn't be written. The browser says: The disk is full",
  });
  assert.ok(aborted);
});

test('a file with comments, as a .geotini file may have them, is read', async () => {
  const text = [
    '#geotini crs=EPSG:4326',
    'U6-EgwypdYOSOLEubRTJXU',
    '',
    '  # a comment, indented',
    'DZqSC6hPP',
    '#DZqSC6hPP',
  ].join('\r\n');
  const back = await readText(text, 'parcels.txt');
  assert.equal(back.format, 'geotini strings');
  assert.equal(back.model.count, 2);
  // A refused string is still found where it is: on its line, at its place.
  const h = host();
  const done = await h.ask({
    t: 'convert',
    id: 1,
    format: 'geotini',
    text: '# two strings\nDZqSC6hPP\nU6-Egwyp*YOSOLEubRTJXU',
    options: DEFAULTS,
  });
  assert.ok(done.t === 'done' && !done.ok);
  assert.equal(done.problem.code, 'BAD_CHARACTER');
  assert.equal(done.problem.line, 2);
  // The star is the 9th character of the third line, 24 characters in.
  assert.deepEqual(done.problem.excerpt?.select, [32, 33]);
});

test('CSV has an id column only when a feature has an id, and no two columns of one name', async () => {
  const point = { type: 'Point', coordinates: [1, 2] };
  // No ids: the file is as it was before there was an id column.
  const plain = await opened({
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { name: 'a' }, geometry: point }],
  });
  assert.equal((await written(plain, 'csv')).text.split('\n')[0], 'geotini,name');
  // A property with the name of one of the file's own columns moves aside,
  // past a property that already has the name it would get.
  const h = await opened({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', id: 12, properties: { id: 'x', geotini: 'y', id_: 'z' }, geometry: point },
      { type: 'Feature', id: 'b,c', properties: {}, geometry: point },
      { type: 'Feature', properties: { id: 'none' }, geometry: point },
    ],
  });
  const { text, result } = await written(h, 'csv');
  const string = codec.encode(point as Geometry, { precision: 6 });
  assert.deepEqual(text.split('\n'), [
    'geotini,id,id__,geotini_,id_',
    `${string},12,x,y,z`,
    `${string},"b,c",,,`,
    `${string},,none,,`,
    '',
  ]);
  assert.deepEqual(result.notes, [
    'The property "id" is the column "id__": the file has a column "id" of its own.',
    'The property "geotini" is the column "geotini_": the file has a column "geotini" of its own.',
  ]);
  // Read again, the strings are the geometry and the rest are properties.
  const back = await readText(text, 'out.csv');
  assert.equal(back.model.count, 3);
  assert.deepEqual(back.geojson.features[0]?.geometry, point);
  assert.deepEqual(back.geojson.features[0]?.properties, {
    id: '12',
    id__: 'x',
    geotini_: 'y',
    id_: 'z',
  });
});
