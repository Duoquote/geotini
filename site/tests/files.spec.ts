// Opening files in the built site, in a real browser: picked, dropped and
// pasted, each format once, a big one end to end, a cancelled one and the
// ones that fail.

import { expect, test } from '@playwright/test';
import { collection } from '../scripts/gen.mjs';
import { listZip, readEntry } from '../src/data/formats/zip.ts';
import {
  editorText,
  BUILDING,
  BUILDING_STRING,
  SIZES,
  drawn,
  drop,
  fact,
  failOnErrors,
  fixture,
  mapCanvas,
  paste,
  pick,
  stubBasemap,
} from './helpers.ts';

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
  await page.goto('./');
});

const title = '.summary__title';

// A fixture, how it gets in, and what the panel says about it.
const FORMATS: {
  file: string;
  by: 'pick' | 'drop';
  format: string;
  title: string;
  geometry: RegExp;
  note?: RegExp;
}[] = [
  {
    file: 'ne_110m_lakes.geojson',
    by: 'drop',
    format: 'GeoJSON',
    title: '24 features',
    geometry: /^24 Polygon$/,
  },
  {
    file: 'lakes.wkt',
    by: 'pick',
    format: 'WKT',
    title: '24 geometries',
    geometry: /^24 Polygon$/,
  },
  {
    file: 'lakes.wkb.hex',
    by: 'drop',
    format: 'WKB',
    title: '24 geometries',
    geometry: /^24 Polygon$/,
  },
  { file: 'lakes.wkb', by: 'pick', format: 'WKB', title: '5 geometries', geometry: /^5 Polygon$/ },
  {
    file: 'KML_Samples.kml',
    by: 'drop',
    format: 'KML',
    title: '20 features',
    geometry: /^4 Point, 6 LineString, 9 Polygon$/,
  },
  {
    file: 'gdal.gpx',
    by: 'pick',
    format: 'GPX',
    title: '7 features',
    geometry: /^2 Point, 3 LineString, 2 MultiLineString$/,
  },
  {
    file: 'land-110m.topojson',
    by: 'drop',
    format: 'TopoJSON',
    title: 'MultiPolygon',
    geometry: /^1 MultiPolygon$/,
  },
  {
    file: 'usgs-significant-month.csv',
    by: 'pick',
    format: 'CSV',
    title: '24 features',
    geometry: /^24 Point$/,
  },
  {
    file: 'poly00.fgb',
    by: 'drop',
    format: 'FlatGeobuf',
    title: '10 features',
    geometry: /^10 Polygon$/,
    note: /EPSG:27700.*expects WGS84/,
  },
  {
    file: 'ne_110m_lakes.zip',
    by: 'pick',
    format: 'zipped Shapefile',
    title: '24 features',
    geometry: /^24 Polygon$/,
  },
];

for (const f of FORMATS) {
  test(`${f.file}: ${f.by === 'pick' ? 'picked' : 'dropped'}, read and drawn`, async ({ page }) => {
    const content = await fixture(f.file);
    if (f.by === 'pick') await pick(page, f.file, content);
    else await drop(page, [{ name: f.file, content }]);
    await expect(page.locator(title)).toHaveText(f.title);
    await expect(fact(page, 'File')).toContainText(f.file);
    await expect(fact(page, 'File')).toContainText(`${f.format},`);
    await expect(fact(page, 'Geometry')).toHaveText(f.geometry);
    await expect(fact(page, 'Bounds')).toBeVisible();
    // One note about the coordinate system, not two.
    if (f.note) await expect(page.locator('.message')).toHaveText(f.note);
    else await expect(page.locator('.message')).toHaveCount(0);
    // The strings are counted, and both tabs have a text.
    await expect(page.locator('.summary__big')).toContainText('characters');
    await expect(page.locator('.field__input')).not.toHaveValue('');
    // Everything outside the degrees a map has is not drawn: the British
    // grid of poly00.fgb puts its polygons nowhere.
    const rows = await drawn(page);
    if (!f.note) expect(rows.length).toBeGreaterThan(0);
  });
}

// A zip with nothing compressed in it, as small as a zip gets.
function storedZip(files: Record<string, string>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.write(name, 30);
    const entry = Buffer.alloc(46 + name.length);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    entry.write(name, 46);
    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length, 8);
  end.writeUInt16LE(central.length, 10);
  end.writeUInt32LE(
    central.reduce((sum, c) => sum + c.length, 0),
    12,
  );
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

test('strings, binary values, GeoJSON by the line and a KMZ open as files', async ({ page }) => {
  // The Point [13.40495, 52.52001] as a string, and its binary value.
  const point = 'HAZGCilk6W';
  const input = page.locator('.field__input');

  await pick(page, 'two.txt', `${BUILDING_STRING}\n${point}\n`);
  await expect(page.locator(title)).toHaveText('2 geometries');
  await expect(fact(page, 'File')).toContainText('geotini strings,');
  await expect(fact(page, 'Geometry')).toHaveText('1 Point, 1 Polygon');
  await expect(input).toHaveValue(`${BUILDING_STRING}\n${point}`);
  // Prague and Berlin on one screen: the point is there. The building is
  // 30 m wide and under a pixel at that zoom, and the tiler leaves out
  // what is too small to see.
  expect(await drawn(page)).toEqual([1]);

  await pick(page, 'value.hex', '1c06460a2964e960\n');
  await expect(fact(page, 'File')).toContainText(/binary values? in hex,/);
  await expect(page.locator(title)).toHaveText('Point');
  await expect(input).toHaveValue(point);

  await drop(page, [{ name: 'value.txt', content: 'HAZGCilk6WA=' }]);
  await expect(fact(page, 'File')).toContainText(/binary values? in base64,/);
  await expect(input).toHaveValue(point);
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(() => editorText(page)).toMatch(/13\.40495,\s*52\.52001/);
  await page.getByRole('tab', { name: 'geotini' }).click();

  const lines = [0, 1, 2]
    .map((n) =>
      JSON.stringify({
        type: 'Feature',
        properties: { n },
        geometry: { type: 'Point', coordinates: [n, n] },
      }),
    )
    .join('\n');
  await pick(page, 'points.ndjson', lines);
  await expect(page.locator(title)).toHaveText('3 features');
  await expect(fact(page, 'File')).toContainText('newline-delimited GeoJSON,');
  expect(await drawn(page)).toEqual([0, 1, 2]);

  const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
<Placemark><name>Berlin</name><Point><coordinates>13.40495,52.52001</coordinates></Point></Placemark>
<Placemark><name>A walk</name><LineString><coordinates>13.4,52.5 13.5,52.6</coordinates></LineString></Placemark>
</Document></kml>`;
  await drop(page, [{ name: 'places.kmz', content: storedZip({ 'doc.kml': kml }) }]);
  await expect(page.locator(title)).toHaveText('2 features');
  await expect(fact(page, 'File')).toContainText('KMZ,');
  await expect(fact(page, 'Geometry')).toHaveText('1 Point, 1 LineString');
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(() => editorText(page)).toMatch(/"name": "Berlin"/);
});

test('the rows on the map are the rows of the document', async ({ page }) => {
  // Three features far apart, and a feature without a geometry between them.
  const far = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { n: 0 },
        geometry: { type: 'Point', coordinates: [-100, 40] },
      },
      { type: 'Feature', properties: { n: 1 }, geometry: null },
      {
        type: 'Feature',
        properties: { n: 2 },
        geometry: {
          type: 'LineString',
          coordinates: [
            [0, 10],
            [10, 20],
          ],
        },
      },
      {
        type: 'Feature',
        properties: { n: 3 },
        geometry: {
          type: 'Polygon',
          coordinates: [
            [
              [90, 0],
              [110, 0],
              [110, 20],
              [90, 20],
              [90, 0],
            ],
          ],
        },
      },
    ],
  };
  await pick(page, 'far.geojson', JSON.stringify(far));
  await expect(page.locator(title)).toHaveText('4 features');
  await expect(fact(page, 'Features')).toContainText('1 without a geometry');
  expect(await drawn(page)).toEqual([0, 2, 3]);
  // Each of them is somewhere of its own: walk the map in boxes of 20 px
  // and collect what is in each.
  const found = await mapCanvas(page).evaluate((el) => {
    type Box = [[number, number], [number, number]];
    const { rowsAt } = el as HTMLElement & { rowsAt: (box: Box) => number[] };
    const size = el.getBoundingClientRect();
    const hits = new Set<string>();
    for (let x = 0; x < size.width; x += 20) {
      for (let y = 0; y < size.height; y += 20) {
        const rows = rowsAt([
          [x, y],
          [x + 20, y + 20],
        ]);
        if (rows.length > 0) hits.add(rows.join('+'));
      }
    }
    return [...hits].sort();
  });
  expect(found).toEqual(['0', '2', '3']);
});

test('10 MB of GeoJSON: read, drawn and counted', async ({ page }) => {
  test.slow();
  const text = collection({ bytes: 10e6 });
  const features = (text.match(/"type":"Feature"/g) ?? []).length;
  expect(features).toBeGreaterThan(40_000);
  const start = Date.now();
  await pick(page, 'mixed-10mb.geojson', text);
  const n = features.toLocaleString('en-US');
  await expect(page.locator(title)).toHaveText(`${n} features`, { timeout: 60_000 });
  await expect(fact(page, 'File')).toContainText('mixed-10mb.geojson');
  await expect(fact(page, 'File')).toContainText('GeoJSON, 10.0 MB');
  await expect(fact(page, 'Features')).toHaveText(n);
  await expect(fact(page, 'Geometry')).toContainText('Point');
  await expect(fact(page, 'Geometry')).toContainText('LineString');
  await expect(fact(page, 'Geometry')).toContainText('Polygon');
  // Its bounds are the box the generator spreads features over.
  await expect(fact(page, 'Bounds')).toHaveText(
    /^-(9\.99|10\.00)\d*, (34\.99|35\.00)\d*\s*(29\.99|30\.00)\d*, (59\.99|60\.00)\d*$/,
  );
  // The strings are counted after the summary is up.
  await expect(page.locator('.summary__big')).toContainText('characters', { timeout: 60_000 });
  await expect(page.locator('.summary')).toContainText('as GeoJSON');
  const rows = await drawn(page, 60_000);
  console.log(
    `10 MB: read, counted and drawn in ${Date.now() - start} ms, ${rows.length} rows on screen`,
  );
  // All of Europe in view: the map has thinned the points, but thousands
  // of features are there, and every id is a row of the document.
  expect(rows.length).toBeGreaterThan(1000);
  expect(rows.every((row) => Number.isInteger(row) && row >= 0 && row < features)).toBe(true);

  // The text is too long for a box. The strings are a list of rows, of
  // which only the ones on screen are in the page, and the GeoJSON tab
  // shows its start, read-only.
  await expect(page.locator('#list-label')).toHaveText(`${n} strings`);
  await expect(page.locator('[data-row="0"] .row__string')).toHaveText(/^[A-Za-z0-9_-]+$/);
  expect(await page.locator('.list .row').count()).toBeLessThanOrEqual(20);
  await expect(page.getByLabel('geotini string')).toBeHidden();
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect(page.locator('#partial')).toContainText('too long for a text box');
  const json = page.getByLabel(new RegExp(`^The first \\d+ of ${n} features$`));
  await expect(json).toHaveAttribute('aria-readonly', 'true');
  await expect.poll(() => editorText(page)).toMatch(/^\{\n {2}"type": "FeatureCollection"/);
  // It is the start of the text and no more: nothing typed goes in.
  await json.click();
  await page.keyboard.type('x');
  expect(await editorText(page)).toMatch(/^\{\n {2}"type": "FeatureCollection"/);

  // Cleared, there is the empty box again, and what is typed is small.
  await page.getByRole('tab', { name: 'geotini' }).click();
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  await paste(page, '.field__input', BUILDING_STRING);
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.getByLabel('geotini string')).toHaveValue(BUILDING_STRING);
  await expect(page.locator('.facts')).toHaveCount(0);
  expect(await drawn(page)).toEqual([0]);
});

test('a file is cancelled while it is read, and the document stays', async ({ page }) => {
  test.slow();
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  await expect(page.locator(title)).toHaveText('Polygon');
  // Big enough to take a moment: several chunks.
  await pick(page, 'big.geojson', collection({ bytes: 45e6 }));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('[data-loading]')).toHaveCount(0);
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByLabel('geotini string')).toHaveValue(BUILDING_STRING);
  expect(await drawn(page)).toEqual([0]);
  // And the next file opens as if nothing had happened.
  await pick(page, 'lakes.wkt', await fixture('lakes.wkt'));
  await expect(page.locator(title)).toHaveText('24 geometries');
});

test('a file that cannot be read says what was wrong and where, and the document stays', async ({
  page,
}) => {
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  await expect(page.locator(title)).toHaveText('Polygon');

  const bad = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: {}, geometry: BUILDING },
      {
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: [14.4, 'north'] },
      },
    ],
  });
  await drop(page, [{ name: 'bad.geojson', content: bad }]);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText("bad.geojson didn't open.");
  await expect(alert).toContainText('Feature 2: a coordinate is "north", not a number.');
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.getByLabel('geotini string')).toHaveValue(BUILDING_STRING);

  await pick(page, 'cut.kml', (await fixture('KML_Samples.kml')).subarray(0, 3000));
  await expect(alert).toContainText("cut.kml didn't open.");
  await expect(alert).toContainText(/XML, line \d+: /);

  await pick(page, 'photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]));
  await expect(alert).toContainText("Can't tell what this is. The playground reads GeoJSON");

  await pick(page, 'table.csv', 'name,city\nA,B\n');
  await expect(alert).toContainText('no column holds coordinates');
  await expect(alert).toContainText('The columns here are: name, city.');

  // The message goes away when asked to, and with the next file that opens.
  await alert.getByRole('button', { name: 'Dismiss' }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.locator(title)).toHaveText('Polygon');
});

test('text too long for the box, or in another format, is read like a file', async ({ page }) => {
  // WKT pasted into the empty box.
  await paste(page, '.field__input', 'POINT (13.40495 52.52001)');
  await expect(page.locator(title)).toHaveText('Point');
  await expect(fact(page, 'Source')).toContainText('Pasted text');
  await expect(fact(page, 'Source')).toContainText('WKT');
  await expect(page.getByLabel('geotini string')).toHaveValue(/^[A-Za-z0-9_-]{9,11}$/);

  // 300 kB of GeoJSON with the focus outside any box: over the limit of a
  // box, so it never becomes its text.
  const text = collection({ bytes: 300_000 });
  await page.locator('.bar').evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  }, text);
  const features = (text.match(/"type":"Feature"/g) ?? []).length;
  await expect(page.locator(title)).toHaveText(`${features.toLocaleString('en-US')} features`);
  await expect(fact(page, 'Source')).toContainText(/GeoJSON, 30\d kB/);
  expect((await drawn(page)).length).toBeGreaterThan(100);

  // Small GeoJSON pasted over that goes into its tab, as text to edit.
  await page.locator('.bar').evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
  }, JSON.stringify(BUILDING));
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.getByRole('tab', { name: 'GeoJSON' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => editorText(page)).toBe(JSON.stringify(BUILDING));
  await expect(page.locator('.facts')).toHaveCount(0);
});

test('a file dragged over the page shows where it can be dropped', async ({ page }) => {
  const file = { name: 'lakes.wkt', content: await fixture('lakes.wkt') };
  await drop(page, [file], { hover: true });
  await expect(page.locator('.drop')).toBeVisible();
  await expect(page.locator('.drop')).toContainText('Drop it to open it');
  await page.dispatchEvent('.app', 'dragleave', {
    dataTransfer: await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(['x'], 'x.txt'));
      return transfer;
    }),
  });
  await expect(page.locator('.drop')).toHaveCount(0);
  await drop(page, [file]);
  await expect(page.locator('.drop')).toHaveCount(0);
  await expect(page.locator(title)).toHaveText('24 geometries');
});

test('the files of a Shapefile dropped together are one document', async ({ page }) => {
  // The lakes again, out of their zip.
  const zip = new Blob([new Uint8Array(await fixture('ne_110m_lakes.zip'))]);
  const files: { name: string; content: Buffer }[] = [];
  for (const entry of await listZip(zip)) {
    if (!/\.(shp|dbf|prj|cpg)$/.test(entry.name)) continue;
    const content = Buffer.from(await (await readEntry(zip, entry)).arrayBuffer());
    files.push({ name: entry.name, content });
  }
  expect(files.map((f) => f.name).sort()).toEqual([
    'ne_110m_lakes.cpg',
    'ne_110m_lakes.dbf',
    'ne_110m_lakes.prj',
    'ne_110m_lakes.shp',
  ]);
  await drop(page, files);
  await expect(page.locator(title)).toHaveText('24 features');
  await expect(fact(page, 'File')).toContainText('ne_110m_lakes.shp');
  await expect(fact(page, 'File')).toContainText('Shapefile');
  // With the .dbf there, nothing is said about missing attributes.
  await expect(page.locator('.message')).toHaveCount(0);
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(() => editorText(page)).toMatch(/"name": "Lake Baikal"/);
});

test.describe('on a phone', () => {
  test.use({ viewport: SIZES.phone, hasTouch: true, isMobile: true });

  test('a file over 50 MB waits for a yes', async ({ page }) => {
    await page.getByRole('button', { name: 'Building' }).tap();
    await expect(page.locator(title)).toHaveText('Polygon');
    // 60 MB of nothing, made in the page: the question comes before any
    // byte of it is read.
    const big = async (): Promise<void> => {
      const data = await page.evaluateHandle(() => {
        const transfer = new DataTransfer();
        transfer.items.add(new File([new Uint8Array(60_000_000)], 'huge.geojson'));
        return transfer;
      });
      await page.dispatchEvent('.app', 'drop', { dataTransfer: data });
    };
    await big();
    await expect(page.locator(title)).toHaveText('huge.geojson is 60.0 MB');
    await expect(page.locator('.summary')).toContainText('more than a phone can hold');
    // The buttons are in the sheet's grab area. A tap on one presses it,
    // and doesn't close the sheet as a tap beside it would.
    await page.getByRole('button', { name: 'Cancel' }).tap();
    await expect(page.locator(title)).toHaveText('Polygon');
    await expect(page.locator('.panel__handle')).toHaveAttribute('aria-expanded', 'true');

    await big();
    await page.getByRole('button', { name: 'Open it' }).tap();
    // It is read, and it is 60 MB of zero bytes.
    // On a machine that is busy with the other tests, that takes a while.
    await expect(page.getByRole('alert')).toContainText("huge.geojson didn't open.", {
      timeout: 30_000,
    });
    await expect(page.locator(title)).toHaveText('Polygon');
  });

  test('a file that fails opens the sheet, so that the reason shows', async ({ page }) => {
    await page.locator('.panel__handle').tap();
    await expect(page.locator('.panel__handle')).toHaveAttribute('aria-expanded', 'false');
    await pick(page, 'photo.jpg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]));
    // The sheet was at its peek, where the body doesn't show.
    await expect(page.getByRole('alert')).toBeInViewport();
    await expect(page.locator('.panel__handle')).toHaveAttribute('aria-expanded', 'true');
  });

  test('the attribution is shown, then folds into its button', async ({ page }) => {
    const attribution = page.locator('.maplibregl-ctrl-attrib');
    await expect(attribution).toHaveClass(/maplibregl-compact-show/);
    await expect(attribution).toContainText('OpenStreetMap');
    // One line in the fonts phones have. The font of the Linux machine CI
    // runs on is wider, and there it is two.
    const open = await attribution.boundingBox();
    expect(open?.height ?? 99).toBeLessThanOrEqual(44);
    // After five seconds it is the (i) button, and a tap brings it back
    // for as long as it is wanted.
    await expect(attribution).not.toHaveClass(/maplibregl-compact-show/, { timeout: 8000 });
    const folded = await attribution.boundingBox();
    expect(folded?.width ?? 99).toBeLessThanOrEqual(32);
    await attribution.locator('.maplibregl-ctrl-attrib-button').tap();
    await expect(attribution).toHaveClass(/maplibregl-compact-show/);
    await page.waitForTimeout(5600);
    await expect(attribution).toHaveClass(/maplibregl-compact-show/);
  });
});

test('on a wide screen the attribution is all there, MapLibre included', async ({ page }) => {
  const attribution = page.locator('.maplibregl-ctrl-attrib');
  await expect(attribution).toContainText('MapLibre');
  await expect(attribution).toContainText('OpenStreetMap');
  await expect(attribution).not.toHaveClass(/maplibregl-compact/);
});
