// Every importer, on small inputs written here and on one real file each.
// tests/fixtures/SOURCES.md says where the real files are from.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { ImportError } from '../../src/data/context.ts';
import { detect } from '../../src/data/detect.ts';
import { rows } from '../../src/data/formats/csv.ts';
import { readPrj } from '../../src/data/formats/shapefile.ts';
import { parseWkb, hexToBytes } from '../../src/data/formats/wkb.ts';
import { parseWkt } from '../../src/data/formats/wkt.ts';
import { parseXml, type Element } from '../../src/data/formats/xml.ts';
import { listZip, readEntry } from '../../src/data/formats/zip.ts';
import { context, fixture, read, readFixture, readText } from './helpers.ts';
import { open } from '../../src/data/open.ts';

/** Bytes as a file. */
const blob = (bytes: Uint8Array): Blob => new Blob([bytes as BlobPart]);

const refuses = (promise: Promise<unknown>, message: RegExp): Promise<void> =>
  assert.rejects(promise, (e) => e instanceof ImportError && message.test(e.message));

/** The lakes as JSON.parse reads them: what every other format of them must give. */
const lakes = async (): Promise<{
  features: {
    geometry: { type: string; coordinates: number[][][] };
    properties: Record<string, unknown>;
  }[];
}> =>
  JSON.parse(
    await readFile(new URL('../fixtures/ne_110m_lakes.geojson', import.meta.url), 'utf8'),
  ) as never;

// --- detection

test('a file is recognized by what is in it, then by its name', () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  const cases: [string, string, string | null][] = [
    ['{"type":"Point"}', 'x.txt', 'geojson'],
    ['  \n[{"type":"Feature"}]', '', 'geojson'],
    ['\x1e{"type":"Feature"}', '', 'geojson'],
    ['\ufeff{"type":"Feature"}', '', 'geojson'],
    ['<?xml version="1.0"?>\n<kml xmlns="http://www.opengis.net/kml/2.2">', 'x.xml', 'kml'],
    ['<gpx version="1.1">', '', 'gpx'],
    ['<Placemark>', '', 'kml'],
    ['<html>', 'x.html', null],
    ['POINT (1 2)', '', 'wkt'],
    ['  srid=4326;MultiPolygon Z (((', '', 'wkt'],
    ['LINESTRING EMPTY', '', 'wkt'],
    ['0101000000000000000000F03F0000000000000040', '', 'wkb'],
    ['\\x0101000020E6100000000000000000F03F0000000000000040\n', '', 'wkb'],
    ['U6-EgwypdYOSOLEubRTJXU\nDZqSC6hPP', '', 'list'],
    ['0x0d9a920ba84f3c', '', 'list'],
    ['name,lat,lon\nA,1,2', '', 'csv'],
    ['id\tLatitude\tLongitude\n1\t2\t3', '', 'csv'],
    ['wkt;name\n"POINT (1 2)";a', '', 'csv'],
    ['a,b\n1,2', 'x.csv', 'csv'],
    ['some words here\nand more', '', 'list'],
    ['some words (here)\nand more', '', null],
    ['', 'x.kml', 'kml'],
  ];
  for (const [text, name, format] of cases)
    assert.equal(detect(bytes(text), name), format, JSON.stringify(text));
  assert.equal(
    detect(new Uint8Array([0x66, 0x67, 0x62, 0x03, 0x66, 0x67, 0x62, 0x00]), ''),
    'flatgeobuf',
  );
  assert.equal(detect(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), ''), 'zip');
  assert.equal(detect(new Uint8Array([0, 0, 0x27, 0x0a, 0, 0]), ''), 'shapefile');
  assert.equal(detect(new Uint8Array([1, 1, 0, 0, 0, 0, 0, 0]), ''), 'wkb');
  assert.equal(detect(new Uint8Array([0, 0, 0, 0x0b, 0xbb, 0, 0, 0]), ''), 'wkb');
});

test('what nothing recognizes says what can be read', async () => {
  await refuses(
    readText('some words (here)\nand more', 'notes.txt'),
    /^Can't tell what this is\. The playground reads GeoJSON.*zipped Shapefiles\.$/,
  );
  // Words alone could be geotini strings, until the first one is refused.
  await refuses(
    readText('some words here\nand more', 'notes.txt'),
    /^Can't tell what this is\. Read as a geotini string, its start is refused \([A-Z_]+\)\. The playground reads/,
  );
  await refuses(read(new Blob([]), 'empty.geojson'), /The file is empty/);
});

// --- WKT

test('WKT: every type, with Z, M and ZM, EMPTY and an SRID', () => {
  const cases: [string, unknown][] = [
    ['POINT (30 10)', { type: 'Point', coordinates: [30, 10] }],
    ['point(30 10)', { type: 'Point', coordinates: [30, 10] }],
    ['POINT Z (1 2 3)', { type: 'Point', coordinates: [1, 2, 3] }],
    ['POINT ZM (1 2 3 4)', { type: 'Point', coordinates: [1, 2, 3, 4] }],
    ['POINTZ(1 2 3)', { type: 'Point', coordinates: [1, 2, 3] }],
    ['POINT(-1.5e2 +.5)', { type: 'Point', coordinates: [-150, 0.5] }],
    ['POINT EMPTY', { type: 'Point', coordinates: [] }],
    [
      'LINESTRING (30 10, 10 30, 40 40)',
      {
        type: 'LineString',
        coordinates: [
          [30, 10],
          [10, 30],
          [40, 40],
        ],
      },
    ],
    ['LINESTRING EMPTY', { type: 'LineString', coordinates: [] }],
    [
      'POLYGON ((35 10, 45 45, 15 40, 10 20, 35 10),\n (20 30, 35 35, 30 20, 20 30))',
      {
        type: 'Polygon',
        coordinates: [
          [
            [35, 10],
            [45, 45],
            [15, 40],
            [10, 20],
            [35, 10],
          ],
          [
            [20, 30],
            [35, 35],
            [30, 20],
            [20, 30],
          ],
        ],
      },
    ],
    [
      'MULTIPOINT ((10 40), (40 30))',
      {
        type: 'MultiPoint',
        coordinates: [
          [10, 40],
          [40, 30],
        ],
      },
    ],
    [
      'MULTIPOINT (10 40, 40 30)',
      {
        type: 'MultiPoint',
        coordinates: [
          [10, 40],
          [40, 30],
        ],
      },
    ],
    [
      'MULTILINESTRING ((10 10, 20 20), (40 40, 30 30, 40 20))',
      {
        type: 'MultiLineString',
        coordinates: [
          [
            [10, 10],
            [20, 20],
          ],
          [
            [40, 40],
            [30, 30],
            [40, 20],
          ],
        ],
      },
    ],
    [
      'MULTIPOLYGON (((30 20, 45 40, 10 40, 30 20)), ((15 5, 40 10, 10 20, 15 5)))',
      {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [30, 20],
              [45, 40],
              [10, 40],
              [30, 20],
            ],
          ],
          [
            [
              [15, 5],
              [40, 10],
              [10, 20],
              [15, 5],
            ],
          ],
        ],
      },
    ],
    [
      'GEOMETRYCOLLECTION (POINT (40 10), LINESTRING (10 10, 20 20), GEOMETRYCOLLECTION EMPTY)',
      {
        type: 'GeometryCollection',
        geometries: [
          { type: 'Point', coordinates: [40, 10] },
          {
            type: 'LineString',
            coordinates: [
              [10, 10],
              [20, 20],
            ],
          },
          { type: 'GeometryCollection', geometries: [] },
        ],
      },
    ],
  ];
  for (const [wkt, geometry] of cases) assert.deepEqual(parseWkt(wkt), geometry, wkt);
});

test('WKT: a file of several, and what it notes', async () => {
  const many = await readText(
    'SRID=3857;POINT (1 2)\nLINESTRING M (0 0 5, 1 1 6)\n\n"POLYGON ((0 0, 1 0, 1 1, 0 0))";',
    'x.wkt',
  );
  assert.equal(many.format, 'WKT');
  assert.equal(many.root, 'geometries');
  assert.equal(many.model.count, 3);
  assert.equal(many.notes.length, 2);
  assert.match(many.notes.join(' '), /M and no Z/);
  assert.match(many.notes.join(' '), /SRID 3857.*expects WGS84/);
  assert.equal((await readText('POINT (1 2)')).root, 'geometry');
});

test('WKT: a mistake is reported with its line and column', async () => {
  await refuses(
    readText('POINT (1 2)\nLINESTRING (0 0, 1 x)'),
    /WKT, line 2, column 20: expected a position/,
  );
  await refuses(
    readText('POINT (1 2'),
    /WKT, line 1, column 11: expected "\)" and found the end of the text/,
  );
  await refuses(readText('POINT (1)'), /expected a position: two to four numbers/);
  await refuses(
    readText('POINT (1 2)\nCIRCULARSTRING (0 0, 1 1, 2 0)'),
    /CIRCULARSTRING is not a type this reads/,
  );
});

test('WKT: the lakes as wkx wrote them are the lakes', async () => {
  const wkt = await readFixture('lakes.wkt');
  const expected = await lakes();
  assert.equal(wkt.model.count, 24);
  wkt.geojson.features.forEach((f, i) =>
    assert.deepEqual(f.geometry, expected.features[i]?.geometry),
  );
});

// --- WKB

test('WKB: both byte orders, ISO and EWKB dimensions', () => {
  const hex = (h: string): unknown => parseWkb(hexToBytes(h.replace(/\s/g, ''))!);
  // POINT (1 2), little and big endian.
  assert.deepEqual(hex('01 01000000 000000000000F03F 0000000000000040'), {
    type: 'Point',
    coordinates: [1, 2],
  });
  assert.deepEqual(hex('00 00000001 3FF0000000000000 4000000000000000'), {
    type: 'Point',
    coordinates: [1, 2],
  });
  // POINT Z (1 2 3): ISO type 1001, and EWKB with the Z flag.
  assert.deepEqual(hex('01 E9030000 000000000000F03F 0000000000000040 0000000000000840'), {
    type: 'Point',
    coordinates: [1, 2, 3],
  });
  assert.deepEqual(hex('01 01000080 000000000000F03F 0000000000000040 0000000000000840'), {
    type: 'Point',
    coordinates: [1, 2, 3],
  });
  // EWKB with SRID 4326 in front of the point.
  assert.deepEqual(hex('01 01000020 E6100000 000000000000F03F 0000000000000040'), {
    type: 'Point',
    coordinates: [1, 2],
  });
  // An empty point is NaN NaN.
  assert.deepEqual(hex('01 01000000 000000000000F87F 000000000000F87F'), {
    type: 'Point',
    coordinates: [],
  });
  // LINESTRING (0 0, 1 1)
  assert.deepEqual(
    hex('01 02000000 02000000 0000000000000000 0000000000000000 000000000000F03F 000000000000F03F'),
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
  );
  // GEOMETRYCOLLECTION (POINT (1 2), MULTIPOINT ((1 2)))
  assert.deepEqual(
    hex(
      '01 07000000 02000000  01 01000000 000000000000F03F 0000000000000040  01 04000000 01000000 01 01000000 000000000000F03F 0000000000000040',
    ),
    {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Point', coordinates: [1, 2] },
        { type: 'MultiPoint', coordinates: [[1, 2]] },
      ],
    },
  );
});

test('WKB: bytes that end early or lie about a count are refused, not followed', async () => {
  await refuses(readText('0101000000000000000000F03F'), /WKB, item 1: the data ends at byte 13/);
  // A linestring that claims 4 billion points.
  await refuses(readText('0102000000FFFFFFFF0000000000000000'), /WKB, item 1: the data ends/);
  await refuses(readText('010C000000'), /WKB, item 1: 12 is not a geometry type/);
  await refuses(readText('0101000000000000000000F03F000000000000004\n'), /Can't tell|not hex/);
});

test('WKB: the lakes as wkx wrote them, as hex, as EWKB and as bytes', async () => {
  const expected = await lakes();
  const hex = await readFixture('lakes.wkb.hex');
  assert.equal(hex.format, 'WKB');
  assert.equal(hex.model.count, 24);
  hex.geojson.features.forEach((f, i) =>
    assert.deepEqual(f.geometry, expected.features[i]?.geometry),
  );
  const ewkb = await readFixture('lakes.ewkb.hex');
  assert.equal(ewkb.model.count, 5);
  assert.deepEqual(ewkb.notes, []);
  assert.deepEqual(ewkb.geojson.features[4]?.geometry, expected.features[4]?.geometry);
  const raw = await readFixture('lakes.wkb');
  assert.equal(raw.model.count, 5);
  assert.deepEqual(raw.geojson.features[0]?.geometry, expected.features[0]?.geometry);
});

// --- XML, KML, GPX

function tree(xml: string, collect: string): Element[] {
  const found: Element[] = [];
  parseXml(xml, { open: (name) => name === collect, element: (e) => void found.push(e) });
  return found;
}

test('XML: text, attributes, entities, CDATA, comments and prefixes', () => {
  const [a] = tree(
    `<?xml version="1.0" encoding="UTF-8"?>
     <!DOCTYPE root [ <!ENTITY x "y"> ]>
     <root xmlns:gx="http://example.com/gx">
       <!-- a comment with <tags> in it -->
       <a id='1' title="5 &gt; 3 &amp; &quot;so&quot; &#233;&#x4e2d;" gx:kind="k">
         one &lt;two&gt; <b>bold</b><gx:c/><![CDATA[<raw> & kept]]>
         <d empty=""></d>
       </a>
       <skipped><a2>not collected</a2></skipped>
     </root>`,
    'a',
  );
  assert.ok(a);
  assert.deepEqual(a.attributes, { id: '1', title: '5 > 3 & "so" é中', kind: 'k' });
  assert.equal(a.text.replace(/\s+/g, ' ').trim(), 'one <two> <raw> & kept');
  assert.deepEqual(
    a.children.map((c) => c.name),
    ['b', 'c', 'd'],
  );
  assert.equal(a.children[0]?.text, 'bold');
  assert.deepEqual(a.children[2]?.attributes, { empty: '' });
});

test('XML: tags that do not match are refused with the line', () => {
  assert.throws(() => tree('<a>\n<b>\n</a>', 'a'), /XML, line 3: <\/a> closes <b>/);
  assert.throws(() => tree('<a><b></b>', 'a'), /XML, line 1: the text ends inside <a>/);
  assert.throws(() => tree('</a>', 'a'), /closes nothing/);
  assert.throws(() => tree('<a><!-- never closed', 'a'), /a comment is never closed/);
});

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2">
<Document>
  <name>Test</name>
  <Style id="s"><LineStyle><color>ff0000ff</color></LineStyle></Style>
  <Folder>
    <Placemark id="p1">
      <name>A point &amp; more</name>
      <description><![CDATA[<b>Bold</b> text]]></description>
      <styleUrl>#s</styleUrl>
      <ExtendedData>
        <Data name="height"><value>12</value></Data>
        <SchemaData schemaUrl="#x"><SimpleData name="kind">tower</SimpleData></SchemaData>
      </ExtendedData>
      <Point><coordinates>13.40495,52.52001,34</coordinates></Point>
    </Placemark>
    <Placemark>
      <name>A line</name>
      <LineString><tessellate>1</tessellate><coordinates>
        0,0 1,1
        2,0
      </coordinates></LineString>
    </Placemark>
  </Folder>
  <Placemark>
    <name>A polygon with a hole</name>
    <Polygon>
      <outerBoundaryIs><LinearRing><coordinates>0,0,0 10,0,0 10,10,0 0,10,0 0,0,0</coordinates></LinearRing></outerBoundaryIs>
      <innerBoundaryIs><LinearRing><coordinates>2,2,0 2,4,0 4,4,0 2,2,0</coordinates></LinearRing></innerBoundaryIs>
    </Polygon>
  </Placemark>
  <Placemark>
    <name>Two things</name>
    <MultiGeometry>
      <Point><coordinates>1,2</coordinates></Point>
      <LineString><coordinates>0,0 1,1</coordinates></LineString>
    </MultiGeometry>
  </Placemark>
  <Placemark>
    <name>A track</name>
    <gx:Track>
      <when>2010-05-28T02:02:09Z</when><when>2010-05-28T02:02:35Z</when>
      <gx:coord>-122.207881 37.371915 156.0</gx:coord>
      <gx:coord>-122.205712 37.373288 152.0</gx:coord>
    </gx:Track>
  </Placemark>
  <Placemark><name>Nothing to draw</name></Placemark>
</Document>
</kml>`;

test('KML: placemarks become features, with their names and extended data', async () => {
  const kml = await readText(KML, 'test.kml');
  assert.equal(kml.format, 'KML');
  assert.deepEqual(kml.geojson.features, [
    {
      type: 'Feature',
      properties: {
        name: 'A point & more',
        description: '<b>Bold</b> text',
        styleUrl: '#s',
        height: '12',
        kind: 'tower',
      },
      geometry: { type: 'Point', coordinates: [13.40495, 52.52001, 34] },
    },
    {
      type: 'Feature',
      properties: { name: 'A line' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 1],
          [2, 0],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { name: 'A polygon with a hole' },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [0, 0, 0],
            [10, 0, 0],
            [10, 10, 0],
            [0, 10, 0],
            [0, 0, 0],
          ],
          [
            [2, 2, 0],
            [2, 4, 0],
            [4, 4, 0],
            [2, 2, 0],
          ],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { name: 'Two things' },
      geometry: {
        type: 'GeometryCollection',
        geometries: [
          { type: 'Point', coordinates: [1, 2] },
          {
            type: 'LineString',
            coordinates: [
              [0, 0],
              [1, 1],
            ],
          },
        ],
      },
    },
    {
      type: 'Feature',
      properties: { name: 'A track' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [-122.207881, 37.371915, 156],
          [-122.205712, 37.373288, 152],
        ],
      },
    },
    { type: 'Feature', properties: { name: 'Nothing to draw' }, geometry: null },
  ]);
});

test('KML: a bad coordinate names its placemark, and a file without placemarks says so', async () => {
  await refuses(
    readText(KML.replace('13.40495,52.52001,34', '13.40495,north'), 'bad.kml'),
    /KML, Placemark 1 \("A point & more"\): "13.40495,north" is not a longitude,latitude pair\./,
  );
  await refuses(readText('<kml><Document><name>x</name></Document></kml>'), /no Placemark/);
  await refuses(
    readText(KML.slice(0, 900), 'cut.kml'),
    /XML, line \d+: (the text ends inside|a tag is never closed)/,
  );
});

test("KML: Google's sample file reads whole", async () => {
  const kml = await readFixture('KML_Samples.kml');
  assert.equal(kml.model.count, 20);
  const names = kml.geojson.features.map((f) => (f.properties as { name?: string }).name);
  assert.ok(names.includes('Simple placemark'));
  assert.ok(names.includes('The Pentagon'));
  const pentagon = kml.geojson.features[names.indexOf('The Pentagon')]?.geometry as {
    type: string;
    coordinates: number[][][];
  };
  assert.equal(pentagon.type, 'Polygon');
  assert.equal(pentagon.coordinates.length, 2);
  assert.deepEqual(pentagon.coordinates[0]?.[0], [-77.05788457660967, 38.87253259892824, 100]);
  assert.deepEqual(kml.model.stats.types, { Point: 4, LineString: 6, Polygon: 9 });
  // The one placemark that holds a 3D model has no geometry here.
  assert.equal(kml.model.stats.empty, 1);
});

const GPX = `<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>ignored</name></metadata>
  <wpt lat="52.52001" lon="13.40495"><ele>34.5</ele><name>Berlin</name><sym>City</sym></wpt>
  <wpt lat="48.2" lon="16.37"><name>Wien</name></wpt>
  <rte><name>A route</name><rtept lat="1" lon="2"/><rtept lat="3" lon="4"/></rte>
  <trk>
    <name>One segment</name><type>hiking</type>
    <trkseg>
      <trkpt lat="45.97637" lon="7.65861"><ele>2582.4</ele><time>2024-07-01T08:00:00Z</time></trkpt>
      <trkpt lat="45.97689" lon="7.65912"><ele>2596.1</ele></trkpt>
    </trkseg>
  </trk>
  <trk>
    <name>Two segments, one point without elevation</name>
    <trkseg><trkpt lat="1" lon="1"><ele>5</ele></trkpt><trkpt lat="2" lon="2"/></trkseg>
    <trkseg><trkpt lat="3" lon="3"><ele>7</ele></trkpt><trkpt lat="4" lon="4"><ele>8</ele></trkpt></trkseg>
  </trk>
</gpx>`;

test('GPX: waypoints, routes and tracks, with elevation where every point has it', async () => {
  const gpx = await readText(GPX, 'test.gpx');
  assert.equal(gpx.format, 'GPX');
  assert.deepEqual(gpx.geojson.features, [
    {
      type: 'Feature',
      properties: { name: 'Berlin', sym: 'City' },
      geometry: { type: 'Point', coordinates: [13.40495, 52.52001, 34.5] },
    },
    {
      type: 'Feature',
      properties: { name: 'Wien' },
      geometry: { type: 'Point', coordinates: [16.37, 48.2] },
    },
    {
      type: 'Feature',
      properties: { name: 'A route' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [2, 1],
          [4, 3],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { name: 'One segment', type: 'hiking' },
      geometry: {
        type: 'LineString',
        coordinates: [
          [7.65861, 45.97637, 2582.4],
          [7.65912, 45.97689, 2596.1],
        ],
      },
    },
    {
      type: 'Feature',
      properties: { name: 'Two segments, one point without elevation' },
      geometry: {
        type: 'MultiLineString',
        coordinates: [
          [
            [1, 1],
            [2, 2],
          ],
          [
            [3, 3],
            [4, 4],
          ],
        ],
      },
    },
  ]);
});

test('GPX: a point that is nowhere names its track', async () => {
  await refuses(
    readText(GPX.replace('lat="45.97689"', 'lat="north"'), 'bad.gpx'),
    /GPX, track 4 \("One segment"\): a point is at lat "north", lon "7.65912"/,
  );
  await refuses(
    readText(GPX.replace('<rtept lat="1" lon="2"/>', '<rtept lon="2"/>')),
    /GPX, route 3 \("A route"\): a point has no lat or no lon/,
  );
  await refuses(readText('<gpx><metadata/></gpx>'), /no waypoint, route or track/);
});

test('GPX: real files from other programs', async () => {
  const gdal = await readFixture('gdal.gpx');
  // GDAL's sample: two waypoints, a route and an empty one, a track of
  // two segments and two empty ones.
  assert.deepEqual(gdal.model.stats.types, { Point: 2, LineString: 3, MultiLineString: 2 });
  assert.deepEqual(gdal.geojson.features[0], {
    type: 'Feature',
    properties: {
      name: 'waypoint name',
      desc: 'waypoint description',
      cmt: 'waypoint comment',
      time: '2007-11-25T17:58:00+01:00',
      src: 'waypoint source',
    },
    geometry: { type: 'Point', coordinates: [1, 0, 2] },
  });
  assert.deepEqual(gdal.geojson.features[4]?.geometry, {
    type: 'MultiLineString',
    coordinates: [
      [
        [15, 14, 16],
        [18, 17, 19],
      ],
      [
        [21, 20, 22],
        [24, 23, 25],
      ],
    ],
  });
  const core = await readFixture('north_core.gpx');
  assert.equal(core.model.count, 10);
  assert.equal(core.model.stats.positions, 34);
  assert.deepEqual(core.geojson.features[0], {
    type: 'Feature',
    properties: { type: 'NC' },
    geometry: {
      type: 'LineString',
      coordinates: [
        [2.665278, 10.228889],
        [2.933333, 11.133333],
      ],
    },
  });
});

// --- TopoJSON

const TOPOLOGY = {
  type: 'Topology',
  transform: { scale: [0.5, 0.5], translate: [10, 20] },
  objects: {
    shapes: {
      type: 'GeometryCollection',
      geometries: [
        { type: 'Polygon', arcs: [[0, 1]], properties: { name: 'left' }, id: 'L' },
        { type: 'Polygon', arcs: [[-2, 2]], properties: { name: 'right' } },
        { type: 'LineString', arcs: [1] },
        { type: 'MultiLineString', arcs: [[1], [0]] },
        { type: 'MultiPolygon', arcs: [[[0, 1]], [[-2, 2]]] },
        { type: 'Point', coordinates: [4, 4] },
        {
          type: 'MultiPoint',
          coordinates: [
            [0, 0],
            [2, 2],
          ],
        },
        { type: null, properties: { name: 'nothing' } },
      ],
    },
    one: { type: 'Point', coordinates: [2, 0], properties: { name: 'alone' } },
  },
  // Three arcs around two squares that share the middle edge (arc 1).
  arcs: [
    [
      [2, 0],
      [-2, 0],
      [0, 2],
      [2, 0],
    ],
    [
      [2, 2],
      [0, -2],
    ],
    [
      [2, 2],
      [2, 0],
      [0, -2],
      [-2, 0],
    ],
  ],
};

test('TopoJSON: arcs are decoded, reversed and put end to end', async () => {
  const topo = await readText(JSON.stringify(TOPOLOGY), 'x.topojson');
  assert.equal(topo.format, 'TopoJSON');
  assert.equal(topo.model.count, 9);
  const g = topo.geojson.features.map((f) => f.geometry);
  assert.deepEqual(g[0], {
    type: 'Polygon',
    coordinates: [
      [
        [11, 20],
        [10, 20],
        [10, 21],
        [11, 21],
        [11, 20],
      ],
    ],
  });
  // Arc 1 backwards, then arc 2.
  assert.deepEqual(g[1], {
    type: 'Polygon',
    coordinates: [
      [
        [11, 20],
        [11, 21],
        [12, 21],
        [12, 20],
        [11, 20],
      ],
    ],
  });
  assert.deepEqual(g[2], {
    type: 'LineString',
    coordinates: [
      [11, 21],
      [11, 20],
    ],
  });
  assert.deepEqual((g[4] as { coordinates: unknown[] }).coordinates.length, 2);
  assert.deepEqual(g[5], { type: 'Point', coordinates: [12, 22] });
  assert.deepEqual(g[6], {
    type: 'MultiPoint',
    coordinates: [
      [10, 20],
      [11, 21],
    ],
  });
  assert.equal(g[7], null);
  assert.deepEqual(topo.geojson.features[0]?.properties, { name: 'left' });
  assert.equal(topo.geojson.features[0]?.id, 'L');
  assert.deepEqual(topo.geojson.features[8], {
    type: 'Feature',
    properties: { name: 'alone' },
    geometry: { type: 'Point', coordinates: [11, 20] },
  });
  assert.match(topo.notes[0] ?? '', /2 objects: shapes, one/);
});

test('TopoJSON: an arc that is not there is named', async () => {
  const bad = structuredClone(TOPOLOGY);
  bad.objects.shapes.geometries[2] = { type: 'LineString', arcs: [7] };
  await refuses(
    readText(JSON.stringify(bad)),
    /TopoJSON, object "shapes", geometry 3: there is no arc 7/,
  );
  await refuses(readText('{"type":"Topology","objects":{}}'), /no arcs or no objects/);
});

test("TopoJSON: world-atlas's land reads as one multipolygon of the world", async () => {
  const land = await readFixture('land-110m.topojson');
  assert.equal(land.format, 'TopoJSON');
  assert.equal(land.model.count, 1);
  assert.equal(land.model.stats.types.MultiPolygon, 1);
  const [w, s, e, n] = land.model.stats.bounds ?? [];
  assert.ok(w === -180 && e === 180 && s !== undefined && s < -85 && n !== undefined && n > 83);
  const world = land.geojson as unknown as {
    type: string;
    features: { geometry: { coordinates: number[][][][] } }[];
  };
  assert.equal(world.features[0]?.geometry.coordinates.length, 125);
  // Every ring is closed: its arcs met end to end.
  for (const polygon of world.features[0]?.geometry.coordinates ?? []) {
    for (const ring of polygon) assert.deepEqual(ring[0], ring[ring.length - 1]);
  }
});

// --- CSV

test('CSV: quoted cells, doubled quotes, line breaks in quotes, any line ending', () => {
  const text = 'a,b,c\r\n1,"two, with a comma","say ""hi"""\n"line\nbreak",,x\r\n\r\nlast,row,';
  assert.deepEqual(
    [...rows(text, ',')],
    [
      ['a', 'b', 'c'],
      ['1', 'two, with a comma', 'say "hi"'],
      ['line\nbreak', '', 'x'],
      ['last', 'row', ''],
    ],
  );
  assert.deepEqual(
    [...rows('x\ty\n1\t2', '\t')],
    [
      ['x', 'y'],
      ['1', '2'],
    ],
  );
});

test('CSV: lat and lon columns by any of their names, the rest as properties', async () => {
  const csv = await readText(
    'name,Latitude,LONGITUDE,note\nBerlin,52.52001,13.40495,"capital, big"\nWien,48.2,16.37,\n',
    'cities.csv',
  );
  assert.equal(csv.format, 'CSV');
  assert.deepEqual(csv.geojson.features, [
    {
      type: 'Feature',
      properties: { name: 'Berlin', note: 'capital, big' },
      geometry: { type: 'Point', coordinates: [13.40495, 52.52001] },
    },
    {
      type: 'Feature',
      properties: { name: 'Wien', note: '' },
      geometry: { type: 'Point', coordinates: [16.37, 48.2] },
    },
  ]);
  const tsv = await readText('id\ty\tx\n7\t1.5\t2.5\n', 'points.tsv');
  assert.equal(tsv.format, 'TSV');
  assert.deepEqual(tsv.geojson.features[0], {
    type: 'Feature',
    properties: { id: '7' },
    geometry: { type: 'Point', coordinates: [2.5, 1.5] },
  });
  // Semicolons between the cells, commas in the numbers.
  const semi = await readText('lat;lng;name\n52,52001;13,40495;Berlin\n', 'de.csv');
  assert.deepEqual(semi.geojson.features[0]?.geometry, {
    type: 'Point',
    coordinates: [13.40495, 52.52001],
  });
});

test('CSV: a geometry column of WKT, hex WKB or GeoJSON', async () => {
  const csv = await readText(
    [
      'id,geom',
      '1,"LINESTRING (0 0, 1 1)"',
      '2,0101000000000000000000F03F0000000000000040',
      '3,"{""type"":""Point"",""coordinates"":[5,6]}"',
      '4,',
      '5,nonsense',
    ].join('\n'),
    'shapes.csv',
  );
  const g = csv.geojson.features.map((f) => f.geometry);
  assert.deepEqual(g, [
    {
      type: 'LineString',
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    { type: 'Point', coordinates: [1, 2] },
    { type: 'Point', coordinates: [5, 6] },
    null,
    null,
  ]);
  assert.deepEqual(csv.geojson.features[4]?.properties, { id: '5' });
  assert.match(
    csv.notes[0] ?? '',
    /2 rows have no coordinates that could be read, the first on line 5/,
  );
});

test('CSV: no coordinate column lists the columns there are', async () => {
  await refuses(
    readText('name,city\na,b\n', 'x.csv'),
    /CSV: no column holds coordinates.*The columns here are: name, city\./,
  );
  await refuses(readText('lat,lon\n', 'x.csv'), /a header and no rows/);
  const messy = await readText('lat,lon,name\n1,2,ok\nN/A,,missing\n', 'x.csv');
  assert.equal(messy.model.stats.empty, 1);
  assert.match(
    messy.notes[0] ?? '',
    /1 row has no coordinates.*line 3. It is here as a feature without a geometry/,
  );
});

test("CSV: USGS's significant earthquakes of a month", async () => {
  const quakes = await readFixture('usgs-significant-month.csv');
  assert.equal(quakes.format, 'CSV');
  assert.ok(quakes.model.count >= 10);
  assert.equal(quakes.model.stats.types.Point, quakes.model.count);
  const first = quakes.geojson.features[0] as {
    geometry: { coordinates: number[] };
    properties: Record<string, string>;
  };
  assert.deepEqual(first.geometry.coordinates, [-179.6413, -21.8333]);
  assert.equal(first.properties.place, 'Fiji region');
  assert.equal(first.properties.mag, '6.4');
  assert.ok(!('latitude' in first.properties));
});

// --- FlatGeobuf

test('FlatGeobuf: polygons from the reference tests, with their attributes and their CRS', async () => {
  const fgb = await readFixture('poly00.fgb');
  assert.equal(fgb.format, 'FlatGeobuf');
  assert.equal(fgb.model.count, 10);
  assert.equal(fgb.model.stats.types.Polygon, 10);
  const first = fgb.geojson.features[0] as {
    geometry: { coordinates: number[][][] };
    properties: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(first.properties), ['AREA', 'EAS_ID', 'PRFEDEA']);
  assert.equal(first.properties.EAS_ID, 158);
  assert.equal(first.properties.PRFEDEA, '35043369');
  assert.equal(first.properties.AREA, 1634833.375);
  assert.deepEqual(first.geometry.coordinates[0]?.[0], [480701.0625, 4764738]);
  // Closed rings, all of them.
  for (const f of fgb.geojson.features) {
    for (const ring of (f.geometry as { coordinates: number[][][] }).coordinates) {
      assert.deepEqual(ring[0], ring[ring.length - 1]);
    }
  }
  // The file is in a British grid, and says so.
  assert.match(fgb.notes.join(' '), /EPSG:27700.*expects WGS84/);
});

test('FlatGeobuf: every column type, mixed geometry types, and a file that does not say how many', async () => {
  const types = await readFixture('alldatatypes.fgb');
  assert.equal(types.model.count, 1);
  const p = types.geojson.features[0]?.properties as Record<string, unknown>;
  assert.deepEqual(
    {
      byte: p.byte,
      ubyte: p.ubyte,
      bool: p.bool,
      short: p.short,
      ushort: p.ushort,
      int: p.int,
      uint: p.uint,
      long: p.long,
      ulong: p.ulong,
      string: p.string,
    },
    {
      byte: -1,
      ubyte: 255,
      bool: true,
      short: -1,
      ushort: 65535,
      int: -1,
      uint: 4294967295,
      long: -1,
      ulong: '18446744073709551615',
      string: 'X',
    },
  );
  assert.equal(p.float, 0);
  assert.equal(p.double, 0);
  assert.equal(p.json, 'X');
  assert.equal(p.datetime, '2020-02-29T12:34:56Z');
  assert.equal(p.binary, '1 bytes');

  const mixed = await readFixture('heterogeneous.fgb');
  assert.deepEqual(
    mixed.geojson.features.map((f) => f.geometry),
    [
      { type: 'Point', coordinates: [1.2, -2.1] },
      {
        type: 'LineString',
        coordinates: [
          [1.2, -2.1],
          [2.4, -4.8],
        ],
      },
      {
        type: 'MultiPolygon',
        coordinates: [
          [
            [
              [30, 20],
              [45, 40],
              [10, 40],
              [30, 20],
            ],
          ],
        ],
      },
    ],
  );
  const unknown = await readFixture('unknown_feature_count.fgb');
  assert.ok(unknown.model.count >= 1);
  assert.equal(unknown.model.stats.types.Polygon, unknown.model.count);
  assert.equal(
    (unknown.geojson.features[0]?.properties as { quadkey: string }).quadkey,
    '0322113021201023',
  );
});

test('FlatGeobuf: a file that is cut off says so', async () => {
  const whole = new Uint8Array(await (await fixture('poly00.fgb')).arrayBuffer());
  await refuses(
    read(blob(whole.slice(0, 2000)), 'cut.fgb'),
    /FlatGeobuf: (feature \d+ is longer than what is left|the header promises)/,
  );
  await refuses(read(blob(whole.slice(0, 40)), 'cut.fgb'), /the header is longer than the file/);
});

// --- zip and Shapefile

test("zip: the entries of Natural Earth's archive, and one of them inflated", async () => {
  const zip = await fixture('ne_110m_lakes.zip');
  const entries = await listZip(zip);
  assert.deepEqual(entries.map((e) => e.name).sort(), [
    'ne_110m_lakes.README.html',
    'ne_110m_lakes.VERSION.txt',
    'ne_110m_lakes.cpg',
    'ne_110m_lakes.dbf',
    'ne_110m_lakes.prj',
    'ne_110m_lakes.shp',
    'ne_110m_lakes.shx',
  ]);
  const prj = entries.find((e) => e.name.endsWith('.prj'));
  assert.ok(prj);
  assert.match(await (await readEntry(zip, prj)).text(), /^GEOGCS\["GCS_WGS_1984"/);
  const cpg = entries.find((e) => e.name.endsWith('.cpg'));
  assert.equal((await (await readEntry(zip, cpg!)).text()).trim(), 'UTF-8');
});

test('Shapefile: the zipped lakes are the lakes, with their attributes', async () => {
  const shp = await readFixture('ne_110m_lakes.zip');
  assert.equal(shp.format, 'zipped Shapefile');
  assert.equal(shp.model.count, 24);
  assert.deepEqual(shp.notes, []);
  const expected = await lakes();
  // The GeoJSON of the same release has the lakes in the same order.
  const first = shp.geojson.features[0] as {
    geometry: { type: string; coordinates: number[][][] };
    properties: Record<string, unknown>;
  };
  assert.equal(first.properties.name, expected.features[0]?.properties.name);
  assert.equal(first.properties.scalerank, 0);
  assert.equal(first.geometry.type, 'Polygon');
  const ring = first.geometry.coordinates[0] ?? [];
  const same = expected.features[0]?.geometry.coordinates[0] ?? [];
  assert.equal(ring.length, same.length);
  ring.forEach((p, i) => {
    assert.ok(Math.abs((p[0] ?? 0) - (same[i]?.[0] ?? 0)) < 1e-6);
    assert.ok(Math.abs((p[1] ?? 0) - (same[i]?.[1] ?? 0)) < 1e-6);
  });
  // Text from the .dbf is read as UTF-8, as the .cpg says.
  const names = shp.geojson.features.map((f) => (f.properties as { name: string }).name);
  assert.ok(names.includes('Lake Baikal'));
});

// A .shp written here: the header, then one record per shape.
function shpFile(type: number, records: Uint8Array[]): Uint8Array {
  const size = 100 + records.reduce((sum, r) => sum + 8 + r.length, 0);
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 9994, false);
  view.setInt32(24, size / 2, false);
  view.setInt32(28, 1000, true);
  view.setInt32(32, type, true);
  let at = 100;
  records.forEach((record, i) => {
    view.setInt32(at, i + 1, false);
    view.setInt32(at + 4, record.length / 2, false);
    bytes.set(record, at + 8);
    at += 8 + record.length;
  });
  return bytes;
}

function polyRecord(type: number, parts: number[][][], z?: number[]): Uint8Array {
  const points = parts.flat();
  const bytes = new Uint8Array(
    44 + parts.length * 4 + points.length * 16 + (z ? 16 + z.length * 8 : 0),
  );
  const view = new DataView(bytes.buffer);
  view.setInt32(0, type, true);
  view.setInt32(36, parts.length, true);
  view.setInt32(40, points.length, true);
  let start = 0;
  parts.forEach((part, i) => {
    view.setInt32(44 + i * 4, start, true);
    start += part.length;
  });
  const at = 44 + parts.length * 4;
  points.forEach((p, i) => {
    view.setFloat64(at + i * 16, p[0] ?? 0, true);
    view.setFloat64(at + i * 16 + 8, p[1] ?? 0, true);
  });
  z?.forEach((v, i) => view.setFloat64(at + points.length * 16 + 16 + i * 8, v, true));
  return bytes;
}

function pointRecord(x: number, y: number): Uint8Array {
  const bytes = new Uint8Array(20);
  const view = new DataView(bytes.buffer);
  view.setInt32(0, 1, true);
  view.setFloat64(4, x, true);
  view.setFloat64(12, y, true);
  return bytes;
}

const SQUARE = [
  [0, 0],
  [0, 10],
  [10, 10],
  [10, 0],
  [0, 0],
]; // clockwise: an outer ring
const HOLE = [
  [2, 2],
  [4, 2],
  [4, 4],
  [2, 4],
  [2, 2],
]; // counterclockwise: a hole
const FAR = [
  [20, 20],
  [20, 30],
  [30, 30],
  [30, 20],
  [20, 20],
];

test('Shapefile: rings become polygons with their holes, parts become lines', async () => {
  const shp = shpFile(5, [
    polyRecord(5, [SQUARE, HOLE]),
    polyRecord(5, [SQUARE, FAR, HOLE]),
    polyRecord(5, [SQUARE]),
  ]);
  const polygons = await read(blob(shp), 'x.shp');
  assert.equal(polygons.format, 'Shapefile');
  assert.match(polygons.notes[0] ?? '', /without its \.dbf/);
  assert.deepEqual(
    polygons.geojson.features.map((f) => f.geometry),
    [
      { type: 'Polygon', coordinates: [SQUARE, HOLE] },
      { type: 'MultiPolygon', coordinates: [[SQUARE, HOLE], [FAR]] },
      { type: 'Polygon', coordinates: [SQUARE] },
    ],
  );

  const lines = await read(
    blob(
      shpFile(3, [
        polyRecord(3, [
          [
            [0, 0],
            [1, 1],
          ],
        ]),
        polyRecord(3, [
          [
            [0, 0],
            [1, 1],
          ],
          [
            [5, 5],
            [6, 6],
            [7, 7],
          ],
        ]),
        polyRecord(
          13,
          [
            [
              [0, 0],
              [1, 1],
            ],
          ],
          [100, 200],
        ),
      ]),
    ),
    'lines.shp',
  );
  assert.deepEqual(
    lines.geojson.features.map((f) => f.geometry),
    [
      {
        type: 'LineString',
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
      {
        type: 'MultiLineString',
        coordinates: [
          [
            [0, 0],
            [1, 1],
          ],
          [
            [5, 5],
            [6, 6],
            [7, 7],
          ],
        ],
      },
      {
        type: 'LineString',
        coordinates: [
          [0, 0, 100],
          [1, 1, 200],
        ],
      },
    ],
  );
});

test('Shapefile: the .prj decides whether the numbers are degrees', async () => {
  assert.deepEqual(
    readPrj(
      'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]',
    ),
    {},
  );
  assert.match(
    readPrj(
      'GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137,298.257222101]]]',
    ).note ?? '',
    /GCS_North_American_1983.*as if they were WGS84/,
  );
  const utm = readPrj(
    'PROJCS["NAD_1983_UTM_Zone_10N",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983"]],PROJECTION["Transverse_Mercator"]]',
  );
  assert.equal(utm.project, undefined);
  assert.match(
    utm.note ?? '',
    /NAD_1983_UTM_Zone_10N.*expects WGS84.*Reproject the file to EPSG:4326/,
  );

  // Web Mercator is the one projection that is undone.
  const mercator =
    'PROJCS["WGS_1984_Web_Mercator_Auxiliary_Sphere",GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]]],PROJECTION["Mercator_Auxiliary_Sphere"]]';
  const R = 6378137;
  const x = (13.40495 * Math.PI * R) / 180;
  const y = Math.log(Math.tan(Math.PI / 4 + (52.52001 * Math.PI) / 360)) * R;
  const ctx = context();
  ctx.parts = { prj: new Blob([mercator]) };
  await open(blob(shpFile(1, [pointRecord(x, y)])), 'berlin.shp', ctx);
  const model = ctx.builder.finish('collection');
  assert.ok(Math.abs(model.coords[0]! - 13.40495) < 1e-9);
  assert.ok(Math.abs(model.coords[1]! - 52.52001) < 1e-9);
  assert.match(ctx.notes.join(' '), /Web Mercator. The coordinates were converted/);
});

test('Shapefile: what is cut off or of a kind it does not read is refused', async () => {
  const shp = shpFile(5, [polyRecord(5, [SQUARE, HOLE])]);
  await refuses(
    read(blob(shp.slice(0, 150)), 'cut.shp'),
    /Shapefile: record 1 runs past the end of the \.shp/,
  );
  const patch = shpFile(31, [polyRecord(31, [SQUARE])]);
  await refuses(
    read(blob(patch), 'patch.shp'),
    /record 1 is a MultiPatch, which is not one this reads/,
  );
});

// A zip written here with nothing compressed, to hold a KML: a KMZ.
function storedZip(files: Record<string, Uint8Array>): Uint8Array {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of Object.entries(files)) {
    const nameBytes = new TextEncoder().encode(name);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const entry = new Uint8Array(46 + nameBytes.length);
    const ev = new DataView(entry.buffer);
    ev.setUint32(0, 0x02014b50, true);
    ev.setUint32(20, data.length, true);
    ev.setUint32(24, data.length, true);
    ev.setUint16(28, nameBytes.length, true);
    ev.setUint32(42, offset, true);
    entry.set(nameBytes, 46);
    chunks.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }
  const size = central.reduce((sum, c) => sum + c.length, 0);
  const end = new Uint8Array(22);
  const dv = new DataView(end.buffer);
  dv.setUint32(0, 0x06054b50, true);
  dv.setUint16(8, central.length, true);
  dv.setUint16(10, central.length, true);
  dv.setUint32(12, size, true);
  dv.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...chunks, ...central, end]));
}

test('zip: a KMZ is its KML, and a zip of something else lists what it has', async () => {
  const kmz = storedZip({
    'files/icon.png': new Uint8Array([1, 2, 3]),
    'doc.kml': new TextEncoder().encode(KML),
  });
  const read1 = await read(blob(kmz), 'places.kmz');
  assert.equal(read1.format, 'KMZ');
  assert.equal(read1.model.count, 6);
  const other = storedZip({
    'readme.txt': new Uint8Array([65]),
    '__MACOSX/._x.shp': new Uint8Array([0]),
  });
  await refuses(read(blob(other), 'x.zip'), /no \.shp and no \.kml in it\. It has: readme\.txt\./);
  await refuses(
    read(blob(kmz.slice(0, kmz.length - 30)), 'cut.zip'),
    /not a zip archive, or its end is missing/,
  );
});
