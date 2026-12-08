// Export and sharing in the built site, in a real browser: the files of
// each format, links that open and an address that follows the document,
// the QR code read back, the embed, the code, and the limits.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { expect, test, type Download, type Page } from '@playwright/test';
import { collection, features as generated, write } from '../scripts/gen.mjs';
import { DEFAULTS } from '../src/data/options.ts';
import { parseLink } from '../src/share/link.ts';
import { snippets } from '../src/share/snippets.ts';
import {
  BUILDING,
  BUILDING_STRING,
  SIZES,
  clipboard,
  copies,
  drawn,
  failOnErrors,
  featuresOf,
  fixture,
  mapCanvas,
  mapSettled,
  pick,
  perFeature,
  stubBasemap,
  watchCopies,
} from './helpers.ts';
import { codec } from './unit/helpers.ts';

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
  await perFeature(page);
});

type G = Parameters<typeof codec.encode>[0];

const POINT = 'DZqSC6hPP';
const title = '.summary__title';
const share = (page: Page) => page.getByRole('button', { name: 'Share', exact: true });
const dialog = (page: Page) => page.locator('dialog.share');
const tab = (page: Page, name: string) => dialog(page).getByRole('tab', { name, exact: true });
const fragment = (page: Page): string => new URL(page.url()).hash;

/** Opens the dialog on one of its tabs. */
async function open(page: Page, name = 'Link'): Promise<void> {
  await share(page).click();
  await expect(dialog(page)).toBeVisible();
  await tab(page, name).click();
}

/** Presses something that downloads a file, and returns the file's name and text. */
async function saved(
  page: Page,
  press: () => Promise<void>,
): Promise<{ name: string; body: Buffer }> {
  // prettier-ignore
  const [download] = await Promise.all([page.waitForEvent('download'), press()]);
  return { name: download.suggestedFilename(), body: await bytesOf(download) };
}

async function bytesOf(download: Download): Promise<Buffer> {
  return readFile(await download.path());
}

const format = (page: Page, id: string) => dialog(page).locator(`.kind[data-format="${id}"]`);

/** Reads a QR code out of a picture, with jsQR running in the page. */
async function readQr(page: Page, picture: string): Promise<string | null> {
  if (!(await page.evaluate(() => 'jsQR' in window))) {
    await page.addScriptTag({ path: createRequire(import.meta.url).resolve('jsqr/dist/jsQR.js') });
  }
  return page.evaluate(async (src) => {
    type Reader = (data: Uint8ClampedArray, w: number, h: number) => { data: string } | null;
    const lib = (window as unknown as { jsQR: Reader | { default: Reader } }).jsQR;
    const read = typeof lib === 'function' ? lib : lib.default;
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement('canvas');
    // A picture without a size of its own, an SVG, is drawn at 600 px.
    canvas.width = image.naturalWidth || 600;
    canvas.height = image.naturalHeight || 600;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return read(pixels.data, canvas.width, canvas.height)?.data ?? null;
  }, picture);
}

test('Share comes with a document, and its code with the first press', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname.split('/').pop() ?? ''));
  await page.goto('./');
  await expect(page.getByLabel('geotini string')).toBeVisible();
  await expect(share(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(share(page)).toBeVisible();
  await drawn(page);
  // The address follows the document with a chunk of its own. Nothing of
  // the dialog, the QR code, the snippets or the exporters has come.
  await expect.poll(() => fragment(page)).toBe(`#g=${BUILDING_STRING}`);
  expect(asked.some((file) => /^url-.*\.js$/.test(file))).toBe(true);
  expect(asked.filter((file) => /^(Share|Embed|export)-/.test(file))).toEqual([]);
  await share(page).click();
  await expect(dialog(page)).toBeVisible();
  expect(asked.some((file) => /^Share-.*\.js$/.test(file))).toBe(true);
  expect(asked.filter((file) => /^(Embed|export)-/.test(file))).toEqual([]);
  // It is a dialog: Escape closes it, and the button has the focus again.
  await expect(dialog(page).getByRole('heading', { name: 'Share' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await expect(share(page)).toBeFocused();
  // So does a press beside it.
  await share(page).click();
  await expect(dialog(page)).toBeVisible();
  await page.mouse.click(5, 5);
  await expect(dialog(page)).toBeHidden();
  // The keyboard moves between its tabs.
  await share(page).click();
  await tab(page, 'Link').focus();
  await page.keyboard.press('ArrowRight');
  await expect(tab(page, 'Download')).toBeFocused();
  await expect(tab(page, 'Download')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(tab(page, 'Code')).toHaveAttribute('aria-selected', 'true');
});

test('each format downloads, and the file is what the document is', async ({ page }) => {
  await page.goto('./');
  await pick(page, 'ne_110m_lakes.geojson', await fixture('ne_110m_lakes.geojson'));
  await expect(page.locator(title)).toHaveText('24 features');
  await drawn(page);
  const features = await featuresOf(page);
  const strings = features.map((f) => codec.encode(f.geometry as G, { precision: 6 }));
  await open(page, 'Download');
  const text = async (id: string): Promise<string> => {
    const file = await saved(page, () => format(page, id).click());
    await expect(dialog(page).locator('[data-share="written"]')).toContainText(file.name);
    return file.body.toString('utf8');
  };

  // GeoJSON, indented as the tab has it, and then without.
  const geojson = await saved(page, () => format(page, 'geojson').click());
  expect(geojson.name).toBe('ne_110m_lakes.geojson');
  expect(JSON.parse(geojson.body.toString('utf8'))).toEqual({ type: 'FeatureCollection', features }); // prettier-ignore
  expect(geojson.body.toString('utf8')).toContain('\n      "type": "Feature",\n');
  await expect(dialog(page).locator('[data-share="written"]')).toContainText(
    /ne_110m_lakes\.geojson is in your downloads: 24 features, \d+ kB\./,
  );
  await dialog(page)
    .getByLabel(/^Indent the GeoJSON/)
    .uncheck();
  const flat = await text('geojson');
  expect(JSON.parse(flat)).toEqual({ type: 'FeatureCollection', features });
  expect(flat.split('\n')).toHaveLength(24 + 3);

  const ndjson = (await text('ndjson')).trimEnd().split('\n');
  expect(ndjson.map((line) => JSON.parse(line) as unknown)).toEqual(features);

  const geotini = (await text('geotini')).split('\n');
  expect(geotini[0]).toBe('#geotini crs=EPSG:4326');
  expect(geotini.slice(1, -1)).toEqual(strings);

  const csv = (await text('csv')).split('\n');
  expect(csv[0]).toMatch(/^geotini,/);
  expect(csv[0]?.split(',')).toEqual(['geotini', ...Object.keys(features[0]?.properties ?? {})]);
  expect(csv).toHaveLength(24 + 2);
  expect(csv[1]?.startsWith(`${strings[0]},`)).toBe(true);

  const values = (await text('values')).trimEnd().split('\n');
  expect(values).toEqual(strings.map((s) => Buffer.from(codec.toValue(s)).toString('hex')));

  const wkt = (await text('wkt')).trimEnd().split('\n');
  expect(wkt).toHaveLength(24);
  expect(wkt.every((line) => /^(MULTI)?POLYGON \(\(/.test(line))).toBe(true);

  const kml = await text('kml');
  expect(kml.match(/<Placemark>/g)).toHaveLength(24);
  expect(kml).toContain(`<name>${String(features[0]?.properties.name)}</name>`);

  // Lakes are polygons, and GPX has none: the file says so and is still one.
  const gpx = await text('gpx');
  expect(gpx).toContain('<gpx version="1.1"');
  expect(gpx).not.toContain('<trk>');
  await expect(dialog(page).locator('[data-share="written"]')).toContainText(
    "GPX holds points and lines. 24 features are something else, or nothing, and aren't in the file.",
  );

  // The playground reads its own files: the strings, and the table of them.
  await page.keyboard.press('Escape');
  await pick(page, 'lakes.geotini', geotini.join('\n'));
  await expect(page.locator(title)).toHaveText('24 geometries');
  expect((await featuresOf(page)).map((f) => f.geometry)).toEqual(
    strings.map((s) => codec.decode(s)),
  );
  await pick(page, 'lakes.csv', csv.join('\n'));
  await expect(page.locator(title)).toHaveText('24 features');
  const back = await featuresOf(page);
  expect(back.map((f) => f.geometry)).toEqual(strings.map((s) => codec.decode(s)));
  expect(back[0]?.properties.name).toBe(features[0]?.properties.name);
});

test('files follow the options, and round what is asked to be rounded', async ({ page }) => {
  await page.goto('./');
  await page
    .getByLabel('geotini string')
    .fill('{"type":"Point","coordinates":[13.4049541234,52.5200081234]}');
  await expect(page.locator(title)).toHaveText('Point');
  await page.getByLabel('Precision', { exact: true }).selectOption('3');
  await page.getByLabel('Check', { exact: true }).selectOption('short');
  const string = codec.encode({ type: 'Point', coordinates: [13.4049541234, 52.5200081234] }, { precision: 3, checksum: 'short' }); // prettier-ignore
  await expect(page.getByLabel('geotini string')).toHaveValue(string);
  await open(page, 'Download');
  await expect(dialog(page)).toContainText(
    'The strings are written at the options: precision 3, short check, the default encoder.',
  );
  const strings = await saved(page, () => format(page, 'geotini').click());
  expect(strings.name).toBe('geometry.geotini');
  expect(strings.body.toString()).toBe(`#geotini crs=EPSG:4326 checksum=required\n${string}\n`);
  // As the document has them, then as the string holds them.
  const wkt = await saved(page, () => format(page, 'wkt').click());
  expect(wkt.body.toString()).toBe('POINT (13.4049541234 52.5200081234)\n');
  await dialog(page)
    .getByLabel(/^Coordinates as the strings hold them/)
    .check();
  const rounded = await saved(page, () => format(page, 'wkt').click());
  expect(rounded.body.toString()).toBe('POINT (13.405 52.52)\n');
});

// How big the document of the next test is. 10 MB keeps CI quick. The
// number in DESIGN.md is from SHARE_MB=100.
const MB = Number(process.env.SHARE_MB ?? 10);

test(`${MB} MB is written straight into a file, with progress, and the page stays free`, async ({
  page,
  browserName,
}) => {
  test.slow();
  test.skip(
    browserName === 'webkit',
    'WebKit has no createWritable, so a picked file is written in Chromium and Firefox only. Safari has no picker either, and downloads',
  );
  // The file picker can't be driven from a test. In its place: a file of
  // the browser's own private file system, which is a handle like any other.
  await page.addInitScript(() => {
    (window as unknown as { showSaveFilePicker: unknown }).showSaveFilePicker = async (o: {
      suggestedName: string;
    }) => {
      const root = await navigator.storage.getDirectory();
      (window as unknown as { __picked: string }).__picked = o.suggestedName;
      return root.getFileHandle(o.suggestedName, { create: true });
    };
  });
  // The page asks where to put a document of a million positions or more.
  // This one has a fifth of that, so the page is told to ask for less.
  await page.goto('./?pick=200000');
  // Written to disk and picked from there: a test hands the page at most
  // 50 MB any other way.
  const path = test.info().outputPath('mixed.geojson');
  const count = write(path, { bytes: MB * 1e6 }).features;
  await page.locator('input[type=file]').setInputFiles(path);
  await expect(page.locator('.summary__big')).toContainText('characters', { timeout: 120_000 });
  await drawn(page, 120_000);
  await open(page, 'Download');

  // From here on, every task that holds the main thread for over 50 ms is
  // noted, and so is every state of the progress.
  await page.evaluate(() => {
    const seen = { longest: 0, steps: new Set<string>(), t0: performance.now(), ms: 0 };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.longest = Math.max(seen.longest, entry.duration);
    }).observe({ type: 'longtask' });
    new MutationObserver(() => {
      const status = document.querySelector('[data-share="writing"] .share__status');
      if (status?.textContent) seen.steps.add(status.textContent);
      if (document.querySelector('[data-share="written"]') && seen.ms === 0) {
        seen.ms = performance.now() - seen.t0;
      }
    }).observe(document.querySelector('dialog.share') ?? document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    seen.t0 = performance.now();
  });
  await format(page, 'geojson').click();
  const done = dialog(page).locator('[data-share="written"]');
  await expect(done).toContainText('mixed.geojson is written', { timeout: 120_000 });
  await expect(done).toContainText(`${count.toLocaleString('en-US')} features`);
  const seen = await page.evaluate(() => {
    const s = (window as unknown as { __seen: { longest: number; steps: Set<string>; ms: number } })
      .__seen;
    return { longest: s.longest, steps: [...s.steps], ms: s.ms };
  });
  // What is in the file: the same features, read where the browser wrote them.
  const file = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle((window as unknown as { __picked: string }).__picked);
    const blob = await handle.getFile();
    const head = await blob.slice(0, 200).text();
    const tail = await blob.slice(blob.size - 20).text();
    // Counted in pieces: the page doesn't hold the text either.
    let features = 0;
    for (let at = 0; at < blob.size; at += 1 << 24) {
      const piece = await blob.slice(at, at + (1 << 24) + 20).text();
      features += (piece.slice(0, 1 << 24).match(/"type": "Feature",/g) ?? []).length;
    }
    return { size: blob.size, head, tail, features };
  });
  console.log(
    `${MB} MB written as indented GeoJSON, ${(file.size / 1e6).toFixed(1)} MB, in ${Math.round(seen.ms)} ms: ${seen.steps.length} reports, longest task ${Math.round(seen.longest)} ms`,
  );
  expect(file.head.startsWith('{\n  "type": "FeatureCollection",\n  "features": [\n    {\n')).toBe(true); // prettier-ignore
  expect(file.tail.endsWith('\n  ]\n}\n')).toBe(true);
  expect(file.size).toBeGreaterThan(MB * 1e6);
  // A piece's edge can cut one marker in two, and no more than one a piece.
  expect(Math.abs(file.features - count)).toBeLessThan(40);
  // It said how far it was, more than once, and no task was a long one.
  expect(seen.steps.length).toBeGreaterThan(1);
  expect(seen.steps.every((s) => /^Writing mixed\.geojson: \d+%$/.test(s))).toBe(true);
  expect(seen.longest).toBeLessThanOrEqual(50);

  // Without the picker, the way Firefox and Safari have: a download, of a
  // file the worker made. And one that is stopped is no file.
  await page.evaluate(() => {
    delete (window as unknown as { showSaveFilePicker?: unknown }).showSaveFilePicker;
  });
  const strings = await saved(page, () => format(page, 'geotini').click());
  expect(strings.name).toBe('mixed.geotini');
  const lines = strings.body.toString().split('\n');
  expect(lines).toHaveLength(count + 2);
  const first = (generated('mixed', 1).next().value as { geometry: G }).geometry;
  expect(lines[1]).toBe(codec.encode(first, { precision: 6 }));
  await expect(done).toContainText('mixed.geotini is in your downloads');
  let downloads = 0;
  page.on('download', () => downloads++);
  await format(page, 'kml').click();
  await dialog(page).getByRole('button', { name: 'Stop' }).click();
  await expect(dialog(page).locator('[data-share="writing"]')).toHaveCount(0);
  await expect(format(page, 'kml')).toBeEnabled();
  expect(downloads).toBe(0);
});

test('a link opens the document it names, as one step of undo', async ({ page }) => {
  // Cold: the page has never been open.
  await page.goto(`./#g=${BUILDING_STRING}`);
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.getByLabel('geotini string')).toHaveValue(BUILDING_STRING);
  await drawn(page);
  const view = (await mapCanvas(page).getAttribute('data-view'))?.split(',').map(Number);
  expect(view?.[0]).toBeCloseTo(14.4227, 3);
  expect(view?.[1]).toBeCloseTo(50.0857, 3);
  expect(await featuresOf(page)).toEqual([{ type: 'Feature', properties: {}, geometry: BUILDING }]);
  // The string is the link's own, at its own settings, as a pasted one is.
  await expect(page.locator('[data-given]')).toContainText('precision 6, no check');
  // The address is still the link.
  expect(fragment(page)).toBe(`#g=${BUILDING_STRING}`);
  // It came in through the path a pasted text takes: undo takes it back.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  await expect.poll(() => fragment(page)).toBe('');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect.poll(() => fragment(page)).toBe(`#g=${BUILDING_STRING}`);
});

test('a link of several strings, and one put into the address of an open page', async ({
  page,
}) => {
  const line = codec.encode({ type: 'LineString', coordinates: [[7.65861, 45.97637, 4478.2], [7.66379, 45.98064, 4460.5]] }, { precision: 5, zPrecision: 1, checksum: true }); // prettier-ignore
  await page.goto(`./#g=${BUILDING_STRING}.${POINT}.${line}`);
  await expect(page.locator(title)).toHaveText('3 geometries');
  await expect(page.getByLabel('One string per line')).toHaveValue(
    `${BUILDING_STRING}\n${POINT}\n${line}`,
  );
  expect((await featuresOf(page)).map((f) => f.geometry)).toEqual(
    [BUILDING_STRING, POINT, line].map((s) => codec.decode(s)),
  );
  // Each at its own precision: nothing else in the link says one.
  await expect.poll(() => fragment(page)).toBe(`#g=${BUILDING_STRING}.${POINT}.${line}`);
  await page.evaluate((s) => (location.hash = `g=${s}`), POINT);
  await expect(page.locator(title)).toHaveText('Point');
  await expect(page.getByLabel('geotini string')).toHaveValue(POINT);
});

test('the address follows the document, and a reload has it again', async ({ page }) => {
  await page.goto('./');
  expect(fragment(page)).toBe('');
  await page.getByRole('button', { name: 'Building' }).click();
  await expect.poll(() => fragment(page)).toBe(`#g=${BUILDING_STRING}`);
  // An option writes other strings, and the address has them.
  await page.getByLabel('Check', { exact: true }).selectOption('short');
  const checked = codec.encode(BUILDING as G, { precision: 6, checksum: 'short' });
  await expect.poll(() => fragment(page)).toBe(`#g=${checked}`);
  // An edit: a second string typed under the first.
  await page.getByLabel('geotini string').fill(`${checked}\n${POINT}`);
  await expect(page.locator(title)).toHaveText('2 geometries');
  await expect.poll(() => fragment(page)).toBe(`#g=${checked}.${POINT}`);
  // The same entry of the history all along: nothing to go back through.
  expect(await page.evaluate(() => history.length)).toBeLessThanOrEqual(2);
  await drawn(page);
  await page.reload();
  await expect(page.locator(title)).toHaveText('2 geometries');
  await expect(page.getByLabel('One string per line')).toHaveValue(`${checked}\n${POINT}`);
  // Clearing the box clears the address.
  await page.getByLabel('One string per line').fill('');
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  await expect.poll(() => fragment(page)).toBe('');
  expect(page.url().endsWith('#')).toBe(false);
});

test('a link that is damaged says what is wrong, and the page works', async ({ page }) => {
  // A character no string has.
  await page.goto('./#g=U6-Egwyp*YOSOLEubRTJXU');
  const alert = page.locator('[data-load-error]');
  await expect(alert).toContainText("The link didn't open.");
  await expect(alert).toContainText('Character 9 of the string in the link is "*"');
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  // The link stays in the address, to be looked at.
  expect(fragment(page)).toBe('#g=U6-Egwyp*YOSOLEubRTJXU');
  await alert.getByRole('button', { name: 'Dismiss' }).click();
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect.poll(() => fragment(page)).toBe(`#g=${BUILDING_STRING}`);

  // A string that was cut short: the decoder's own refusal, with its place.
  await page.goto('about:blank');
  await page.goto(`./#g=${POINT}.${BUILDING_STRING.slice(0, 10)}`);
  await expect(page.locator('#problem')).toContainText('TRUNCATED');
  await expect(page.locator('#problem')).toContainText('Line 2');
  await expect(page.getByLabel('geotini string')).toHaveValue(
    `${POINT}\n${BUILDING_STRING.slice(0, 10)}`,
  );
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  // Mended in the box, it is the document.
  await page.getByLabel('geotini string').fill(`${POINT}\n${BUILDING_STRING}`);
  await expect(page.locator(title)).toHaveText('2 geometries');

  // A fragment that isn't a link is nobody's business.
  await page.goto('about:blank');
  await page.goto('./#top');
  await expect(page.getByLabel('geotini string')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(fragment(page)).toBe('#top');
});

test('the link, its QR code and what a link leaves out', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(page.locator(title)).toHaveText('Polygon');
  await open(page);
  const link = `${page.url().split('#')[0]}#g=${BUILDING_STRING}`;
  await expect(dialog(page).getByLabel(/^Link to this document/)).toHaveValue(link);
  await expect(dialog(page).locator('label[for="share-link"]')).toHaveText(
    `Link to this document, ${link.length} characters`,
  );
  // Said every time: a link has no place for properties.
  await expect(dialog(page).locator('[data-share="geometry-only"]')).toHaveText(
    "A link holds the geometry and nothing else, with the numbers the string holds. Properties and ids aren't in it: to keep them, download GeoJSON.",
  );
  await expect(dialog(page).locator('[data-share="long-link"], [data-share="too-long"]')).toHaveCount(0); // prettier-ignore

  // The code on the screen, read by a decoder that isn't ours.
  const code = dialog(page).locator('.qr__code');
  await expect(code).toBeVisible();
  const box = await code.boundingBox();
  expect(box?.width).toBeCloseTo(box?.height ?? 0, 0);
  expect(box?.width).toBeGreaterThanOrEqual(176);
  const shot = await code.screenshot();
  expect(await readQr(page, `data:image/png;base64,${shot.toString('base64')}`)).toBe(link);
  // And the two files of it.
  const png = await saved(page, () => dialog(page).getByRole('button', { name: 'PNG' }).click());
  expect(png.name).toBe('geometry-qr.png');
  expect(await readQr(page, `data:image/png;base64,${png.body.toString('base64')}`)).toBe(link);
  const svg = await saved(page, () => dialog(page).getByRole('button', { name: 'SVG' }).click());
  expect(svg.name).toBe('geometry-qr.svg');
  expect(svg.body.toString()).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox=/);
  expect(await readQr(page, `data:image/svg+xml;base64,${svg.body.toString('base64')}`)).toBe(link);
  // What the code leads to is the document.
  const read = parseLink(new URL(link).hash);
  expect(read?.strings.map((s) => codec.decode(s))).toEqual([BUILDING]);
});

test.describe('with the clipboard', () => {
  // The projects give the page its clipboard (playwright.config.ts), and
  // every write is noted on its way there.
  test.beforeEach(async ({ page }) => {
    await watchCopies(page);
  });

  test('the link is copied, and handed to the system where it shares', async ({ page }) => {
    // A phone has a sheet of apps. Here it is a function that notes what it got.
    await page.addInitScript(() => {
      const shared: unknown[] = [];
      (window as unknown as { __shared: unknown[] }).__shared = shared;
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: unknown) => {
          shared.push(data);
          return Promise.resolve();
        },
      });
    });
    await page.goto(`./#g=${BUILDING_STRING}`);
    await expect(page.locator(title)).toHaveText('Polygon');
    await open(page);
    const link = `${page.url().split('#')[0]}#g=${BUILDING_STRING}`;
    await dialog(page).getByRole('button', { name: 'Send' }).click();
    expect(
      await page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared),
    ).toEqual([
      // prettier-ignore
      { title: 'A geometry in the geotini playground', url: link },
    ]);
    await dialog(page).getByRole('button', { name: 'Copy the link' }).click();
    await expect.poll(() => clipboard(page)).toBe(link);
  });

  test('where the system has nothing to share with, the link is copied', async ({ page }) => {
    await page.addInitScript(() => {
      // A desktop browser without the Web Share API.
      delete (Navigator.prototype as { share?: unknown }).share;
    });
    await page.goto(`./#g=${BUILDING_STRING}`);
    await expect(page.locator(title)).toHaveText('Polygon');
    await open(page);
    await expect(dialog(page).locator('[data-share="send"]')).toHaveCount(0);
    await dialog(page).getByRole('button', { name: 'Copy the link' }).click();
    await expect(dialog(page).getByRole('button', { name: 'Copied the link' })).toBeVisible();
    await expect
      .poll(() => clipboard(page))
      .toBe(`${page.url().split('#')[0]}#g=${BUILDING_STRING}`);
  });

  test('the code of each language, for the string and the options that are set', async ({
    page,
  }) => {
    await page.goto('./');
    await page.getByRole('button', { name: 'Building' }).click();
    await expect(page.locator(title)).toHaveText('Polygon');
    await page.getByLabel('Check', { exact: true }).selectOption('short');
    await page.getByLabel('Encoder', { exact: true }).selectOption('size');
    const string = codec.encode(BUILDING as G, { precision: 6, checksum: 'short', favor: 'size' });
    await expect(page.getByLabel('geotini string')).toHaveValue(string);
    await open(page, 'Code');
    const blocks = dialog(page).locator('.share__code');
    await expect(blocks.nth(0)).toHaveText('npm i @duoquote/geotini');
    await expect(blocks.nth(1)).toContainText(`const geometry = decode('${string}');`);
    await expect(blocks.nth(1)).toContainText(
      "const string = encode(geometry, { precision: 6, checksum: 'short', favor: 'size' });",
    );
    await expect(blocks.nth(1)).toContainText(`// '${string}'`);
    // Copied, it is all of the code and nothing else.
    await dialog(page).getByRole('button', { name: 'Copy the code' }).click();
    const code = (await blocks.nth(1).locator('code').textContent()) ?? '';
    expect(code.startsWith("import { decode, encode } from '@duoquote/geotini';\n")).toBe(true);
    await expect.poll(() => clipboard(page)).toBe(code);
    await dialog(page).getByRole('button', { name: 'Copy the install' }).click();
    await expect.poll(() => clipboard(page)).toBe('npm i @duoquote/geotini');

    const languages = ['JavaScript', 'Python', 'Rust', 'Go', 'Java', 'C', 'PostgreSQL', 'SQLite', 'DuckDB']; // prettier-ignore
    await expect(dialog(page).locator('.chip')).toHaveText(languages);
    const has: Record<string, string> = {
      Python: `geotini.encode(geometry, precision=6, checksum='short', favor='size')`,
      Rust: 'Options::precision(6).with_checksum(Checksum::Short).with_favor(Favor::Size)',
      Go: 'geotini.Options{Precision: 6, Checksum: geotini.ChecksumShort, Favor: geotini.FavorSize}',
      Java: 'Options.builder().precision(6).checksum(Checksum.SHORT).favor(Favor.SIZE).build()',
      C: 'options.checksum = GEOTINI_CHECKSUM_SHORT;',
      PostgreSQL: `"precision" => 6, checksum => 'short', favor => 'size'`,
      SQLite: `, 6, NULL, NULL, 'short', 'size');`,
      DuckDB: `precision := 6, checksum := 'short', favor := 'size'`,
    };
    for (const [language, call] of Object.entries(has)) {
      await dialog(page).getByRole('button', { name: language, exact: true }).click();
      await expect(blocks.nth(1)).toContainText(call);
      await expect(blocks.nth(1)).toContainText(string);
      await expect(dialog(page).getByRole('link', { name: `The README for ${language}` })).toHaveAttribute('href', /^https:\/\/github\.com\/Duoquote\/geotini\/tree\/main\/src\//); // prettier-ignore
    }
    // The language stays picked when the dialog comes back.
    await page.keyboard.press('Escape');
    await share(page).click();
    await expect(dialog(page).getByRole('button', { name: 'DuckDB' })).toHaveAttribute('aria-pressed', 'true'); // prettier-ignore
  });

  test('the code is of the selected feature, and a long string is shown by its start', async ({
    page,
  }) => {
    // prettier-ignore
    await page.goto('./');
    await pick(page, 'ne_110m_lakes.geojson', await fixture('ne_110m_lakes.geojson'));
    await expect(page.locator(title)).toHaveText('24 features');
    const features = await featuresOf(page);
    const strings = features.map((f) => codec.encode(f.geometry as G, { precision: 6 }));
    // The longest of them: longer than the dialog shows whole.
    const long = strings.indexOf(strings.reduce((a, b) => (b.length > a.length ? b : a)));
    expect(strings[long]?.length).toBeGreaterThan(240);
    await page.getByRole('button', { name: 'List' }).click();
    await page.locator(`[data-row="${long}"] .row__main`).click();
    await open(page, 'Code');
    const code = dialog(page).locator('.share__code').nth(1);
    await expect(code).toContainText(`decode('${strings[long]?.slice(0, 40)}...');`);
    await expect(dialog(page)).toContainText(`This is feature ${long + 1} of 24.`);
    await expect(dialog(page)).toContainText('so the code shows its start. Copy takes all of it.');
    await dialog(page).getByRole('button', { name: 'Copy the code' }).click();
    // All of it comes from the worker, so the clipboard has it a moment later.
    await expect
      .poll(() => clipboard(page))
      .toContain(`const geometry = decode('${strings[long]}');`);
    // The clipboard was asked inside the press, with the text still on its
    // way, and not when the worker had answered: Safari refuses a write
    // that comes after the press is over.
    expect((await copies(page)).at(-1)).toMatchObject({ inPress: true, how: 'write' });
  });

  test('an embedded page: the map and the string, and nothing to edit with', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto(`./#g=${BUILDING_STRING}&embed=1&theme=dark`);
    await expect(page.locator('.embed__string')).toHaveText(BUILDING_STRING);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await drawn(page);
    expect(await drawn(page)).toEqual([0]);
    // No bar, no panel, no tools, no drop target, and no way to share from it.
    await expect(page.locator('.bar, .panel, .maptools, .field__input, dialog.share')).toHaveCount(0); // prettier-ignore
    // The address is what the frame was given, and stays that.
    expect(fragment(page)).toBe(`#g=${BUILDING_STRING}&embed=1&theme=dark`);
    await page.getByRole('button', { name: 'Copy the string' }).click();
    await expect.poll(() => clipboard(page)).toBe(BUILDING_STRING);
    // The way out leads to the playground, with the same document.
    await expect(page.locator('.embed__brand')).toHaveAttribute(
      'href',
      `${page.url().split('#')[0]}#g=${BUILDING_STRING}`,
    );
    // Keys that edit elsewhere do nothing here.
    await page.keyboard.press('Control+z');
    await page.keyboard.press('p');
    await expect(page.locator('.embed__string')).toHaveText(BUILDING_STRING);
    expect(await featuresOf(page)).toHaveLength(1);
  });
});

test('the embed: its HTML with the theme that is picked, and the frame it makes', async ({
  page,
}) => {
  // prettier-ignore
  await page.goto('./');
  await page.getByLabel('geotini string').fill(`${BUILDING_STRING}\n${POINT}`);
  await expect(page.locator(title)).toHaveText('2 geometries');
  await open(page, 'Embed');
  const base = page.url().split('#')[0];
  const html = dialog(page).getByLabel('HTML');
  await expect(html).toHaveValue(
    `<iframe src="${base}#g=${BUILDING_STRING}.${POINT}&embed=1" width="100%" height="400" style="border: 0" loading="lazy" title="A map of a geotini geometry" allow="clipboard-write"></iframe>`,
  );
  await dialog(page).getByLabel('Theme').selectOption('dark');
  const src = `${base}#g=${BUILDING_STRING}.${POINT}&embed=1&theme=dark`;
  await expect(html).toHaveValue(new RegExp(`^<iframe src="${src.replace(/[.#]/g, '\\$&')}" `));
  await expect(dialog(page).locator('[data-share="embed-open"]')).toHaveAttribute('href', src);
  await expect(dialog(page).locator('[data-share="geometry-only"]')).toContainText(
    'An embed holds the geometry and nothing else',
  );
  // The HTML, put into a page: the frame shows the two geometries, dark, and
  // leaves the wheel to the page around it.
  const markup = await html.inputValue();
  await page.keyboard.press('Escape');
  await page.evaluate((text) => {
    const holder = document.createElement('div');
    holder.style.cssText = 'position: fixed; inset: 0; z-index: 1000; background: #fff';
    holder.innerHTML = text.replace('loading="lazy"', '');
    document.body.append(holder);
  }, markup);
  const frame = page.frameLocator('iframe');
  await expect(frame.locator('.embed__said')).toHaveText(
    /^2 geometries, 31 characters of geotini$/,
  );
  await expect(frame.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(frame.locator('.mapview')).toHaveAttribute('data-state', 'ready', { timeout: 30_000 }); // prettier-ignore
  await expect(frame.locator('.maplibregl-cooperative-gestures')).toHaveCount(1);
  await expect(frame.locator('.bar, .panel, .maptools')).toHaveCount(0);
});

test('an embed of a link that is damaged says so in its strip', async ({ page }) => {
  await page.goto(`./#g=${BUILDING_STRING.slice(0, 10)}&embed=1`);
  await expect(page.locator('.embed__said--error')).toContainText('TRUNCATED');
  await page.goto('about:blank');
  await page.goto('./#embed=1');
  await expect(page.locator('.embed__said')).toHaveText('This link names no geometry.');
  await mapSettled(page);
});

test('a long link says where it may be cut, and one too long is a file instead', async ({
  page,
}) => {
  // prettier-ignore
  await page.goto('./');
  // Lines of twelve positions, about 60 characters each.
  const lines = (count: number): string => collection({ count, kind: 'lines', seed: 5 });
  const stringsOf = (text: string): string[] =>
    (JSON.parse(text) as { features: { geometry: G }[] }).features.map((f) =>
      codec.encode(f.geometry, { precision: 6 }),
    );
  const base = page.url().split('#')[0] ?? '';

  // Over 2,000 characters: a link still, with a word about chat apps.
  let strings = stringsOf(lines(45));
  let link = `${base}#g=${strings.join('.')}`;
  expect(link.length).toBeGreaterThan(2000);
  expect(link.length).toBeLessThan(2953);
  await pick(page, 'streets.geojson', lines(45));
  await expect(page.locator(title)).toHaveText('45 features');
  await expect.poll(() => page.url()).toBe(link);
  await open(page);
  await expect(dialog(page).getByLabel(/^Link to this document/)).toHaveValue(link);
  await expect(dialog(page).locator('[data-share="long-link"]')).toHaveText(
    'A long link. Discord takes 2,000 characters in a message and Telegram 4,096. A file is the safer way.',
  );
  // It still fits a QR code, a dense one, and the code reads back.
  const code = dialog(page).locator('.qr__code');
  await expect(code).toHaveAttribute('data-modules', /^1\d\d$/);
  const shot = await code.screenshot();
  expect(await readQr(page, `data:image/png;base64,${shot.toString('base64')}`)).toBe(link);
  await page.keyboard.press('Escape');

  // Over 2,953: no QR code holds it.
  strings = stringsOf(lines(70));
  link = `${base}#g=${strings.join('.')}`;
  expect(link.length).toBeGreaterThan(2953);
  await pick(page, 'streets.geojson', lines(70));
  await expect(page.locator(title)).toHaveText('70 features');
  await expect.poll(() => page.url()).toBe(link);
  await open(page);
  await expect(dialog(page).locator('.qr__code')).toHaveCount(0);
  await expect(dialog(page).locator('[data-share="no-qr"]')).toHaveText(
    `No QR code: one holds 2,953 characters at most, and this link has ${link.length.toLocaleString('en-US')}.`,
  );
  await expect(dialog(page).locator('[data-share="long-link"]')).toBeVisible();
  await page.keyboard.press('Escape');

  // Over 32,000: no link, in the dialog or in the address.
  strings = stringsOf(lines(700));
  const length = `${base}#g=${strings.join('.')}`.length;
  expect(length).toBeGreaterThan(32_000);
  await pick(page, 'streets.geojson', lines(700));
  await expect(page.locator(title)).toHaveText('700 features');
  await expect.poll(() => fragment(page)).toBe('');
  await open(page);
  const notice = dialog(page).locator('[data-share="too-long"]');
  await expect(notice).toContainText('This document is too long for a link.');
  await expect(notice).toContainText(
    `Its link would be ${length.toLocaleString('en-US')} characters, and the playground stops at 32,000`,
  );
  await expect(dialog(page).locator('#share-link, .qr__code')).toHaveCount(0);
  await tab(page, 'Embed').click();
  await expect(notice).toContainText('This document is too long for an embed.');
  // The way on is a file, and the notice leads to it.
  await notice.getByRole('button', { name: 'Download a file' }).click();
  await expect(tab(page, 'Download')).toHaveAttribute('aria-selected', 'true');
  const file = await saved(page, () => format(page, 'geotini').click());
  expect(file.body.toString().trimEnd().split('\n').slice(1)).toEqual(strings);
  // The address had a link before, and must not keep it for another document.
  expect(fragment(page)).toBe('');
});

for (const [name, size] of Object.entries({ ...SIZES, frame: { width: 300, height: 240 } })) {
  test(`an embedded page is the map over one line of strip at ${name} size`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto(`./#g=${BUILDING_STRING}&embed=1`);
    await expect(page.locator('.embed__string')).toHaveText(BUILDING_STRING);
    await drawn(page);
    const strip = await page.locator('.embed').boundingBox();
    const map = await page.locator('.mapview').boundingBox();
    expect(strip).toMatchObject({ x: 0, height: 48, width: size.width });
    expect(map).toMatchObject({ x: 0, y: 0, width: size.width, height: size.height - 48 });
    // Nothing of the strip is wider than it, and the string gives way first.
    const inside = await page.locator('.embed').evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(inside).toBe(true);
    // The building is in view: the map went to it.
    const view = (await mapCanvas(page).getAttribute('data-view'))?.split(',').map(Number);
    expect(view?.[0]).toBeCloseTo(14.4227, 3);
  });
}

for (const [name, size] of Object.entries(SIZES)) {
  test(`Share fits the bar and the screen at ${name} size`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('./');
    await page.getByRole('button', { name: 'Building' }).click();
    await expect(share(page)).toBeVisible();
    await mapSettled(page);
    // Nothing in the bar is cut off or pushed out of it.
    const bar = await page.locator('.bar').evaluate((el) => {
      const box = el.getBoundingClientRect();
      const inside = [...el.children]
        .filter((child) => getComputedStyle(child).position !== 'absolute')
        .map((child) => child.getBoundingClientRect())
        .filter((r) => r.width > 0);
      return {
        scrolls: el.scrollWidth > el.clientWidth,
        out: inside.some((r) => r.left < box.left - 0.5 || r.right > box.right + 0.5),
        overlap: inside.some((r, i) => i > 0 && r.left < (inside[i - 1]?.right ?? 0) - 0.5),
      };
    });
    expect(bar).toEqual({ scrolls: false, out: false, overlap: false });
    for (const name of ['Link', 'Download', 'Embed', 'Code']) {
      await open(page, name);
      const fits = await dialog(page).evaluate((el) => {
        const box = el.getBoundingClientRect();
        const body = el.querySelector('.share__body');
        return {
          inside:
            box.left >= 0 &&
            box.top >= 0 &&
            box.right <= innerWidth + 0.5 &&
            box.bottom <= innerHeight + 0.5,
          sideways: (body?.scrollWidth ?? 0) > (body?.clientWidth ?? 0),
        };
      });
      expect(fits, name).toEqual({ inside: true, sideways: false });
      await page.keyboard.press('Escape');
    }
  });
}

// Code in a narrow dialog: a long line goes on under itself, and nothing is
// put into the text to make it.
for (const [name, size] of Object.entries({
  'a small phone': { width: 375, height: 667 },
  'a phone': SIZES.phone,
  'a wide phone': { width: 412, height: 915 },
  'a desktop': { width: 1280, height: 800 },
})) {
  test(`code fits the dialog on ${name}, and a selection of it is the code`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto(`./#g=${BUILDING_STRING}`);
    await expect(page.locator(title)).toHaveText('Polygon');
    await open(page, 'Code');
    const wanted = snippets({
      string: BUILDING_STRING,
      encoded: BUILDING_STRING,
      options: DEFAULTS,
      type: 'Polygon',
      positions: 6,
    });
    /** How each block of code lies in the dialog, and what a selection of it holds. */
    const blocks = () =>
      dialog(page).evaluate((el) => {
        const body = el.querySelector('.share__body');
        return {
          sideways:
            el.scrollWidth > el.clientWidth || (body?.scrollWidth ?? 0) > (body?.clientWidth ?? 0),
          blocks: [...el.querySelectorAll('.share__code')].map((pre) => {
            const box = pre.getBoundingClientRect();
            const code = pre.querySelector('code');
            const lines = [...pre.querySelectorAll('.share__line')];
            const selection = getSelection();
            if (code) selection?.selectAllChildren(code);
            const selected = selection?.toString() ?? '';
            selection?.removeAllRanges();
            // How much further in the second row of a line that wraps begins.
            const hangs = lines.flatMap((line) => {
              const range = document.createRange();
              range.selectNodeContents(line);
              const rows = new Map<number, number>();
              for (const r of range.getClientRects()) {
                if (r.width === 0) continue;
                const top = Math.round(r.top);
                rows.set(top, Math.min(rows.get(top) ?? Infinity, r.left));
              }
              const [first, second] = [...rows.values()];
              return first !== undefined && second !== undefined ? [second - first] : [];
            });
            return {
              text: code?.textContent ?? '',
              selected,
              scrolls: pre.scrollWidth > pre.clientWidth + 1,
              out: lines.some((line) => line.getBoundingClientRect().right > box.right + 0.5),
              cut: box.left < 0 || box.right > innerWidth + 0.5,
              hangs,
            };
          }),
        };
      });
    // Windows gives a selection its own line ends, and the end of the last
    // line is a browser's to keep or not.
    const plain = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\n+$/, '');
    let wrapped = 0;
    for (const snippet of wanted) {
      await dialog(page).getByRole('button', { name: snippet.label, exact: true }).click();
      await expect(dialog(page).locator('.share__code').nth(1)).toContainText(BUILDING_STRING);
      const seen = await blocks();
      expect(seen.sideways, snippet.label).toBe(false);
      expect(seen.blocks.map((b) => b.text)).toEqual([snippet.install, snippet.code]);
      for (const block of seen.blocks) {
        expect(block, snippet.label).toMatchObject({ scrolls: false, out: false, cut: false });
        // Not a character more or less: no line end and no soft hyphen where a line wraps.
        expect(plain(block.selected), snippet.label).toBe(plain(block.text));
        // A line that wraps goes on further in than it began.
        for (const hang of block.hangs) expect(hang, snippet.label).toBeGreaterThan(8);
        wrapped += block.hangs.length;
      }
    }
    // On a phone some line of every language wraps.
    if (size.width < 720) expect(wrapped).toBeGreaterThan(wanted.length);
  });
}

test('code that wraps on a phone, selected by hand and copied with the keyboard, is the code', async ({
  page,
  browserName,
  context,
}) => {
  test.skip(browserName !== 'chromium', 'only Chromium lets a test read the clipboard');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(`./#g=${BUILDING_STRING}`);
  await expect(page.locator(title)).toHaveText('Polygon');
  await open(page, 'Code');
  await dialog(page).getByRole('button', { name: 'C', exact: true }).click();
  const code = dialog(page).locator('.share__code code').nth(1);
  await expect(code).toContainText('geotini_decode_geojson(');
  await code.evaluate((el) => getSelection()?.selectAllChildren(el));
  await page.keyboard.press('ControlOrMeta+c');
  // The end of the last line is a browser's to keep or not.
  const text = ((await code.textContent()) ?? '').replace(/\n+$/, '');
  expect(text).toContain(`"${BUILDING_STRING}"`);
  await expect.poll(async () => (await clipboard(page)).replace(/\n+$/, '')).toBe(text);
});

test('code with a long string on a small phone: its start in the code, and no line past the edge', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  const line = {
    type: 'LineString',
    coordinates: Array.from({ length: 120 }, (_, i) => [
      14.4 + i * 0.00137,
      50.08 + (i % 7) * 0.0004,
    ]),
  };
  const string = codec.encode(line as G, { precision: 6 });
  expect(string.length).toBeGreaterThan(240);
  await page.goto(`./#g=${string}`);
  await expect(page.locator(title)).toHaveText('LineString');
  await open(page, 'Code');
  for (const language of ['JavaScript', 'Go', 'C', 'SQLite']) {
    await dialog(page).getByRole('button', { name: language, exact: true }).click();
    const code = dialog(page).locator('.share__code').nth(1);
    await expect(code).toContainText(`${string.slice(0, 40)}...`);
    const fits = await dialog(page).evaluate((el) => ({
      sideways: el.scrollWidth > el.clientWidth,
      scrolls: [...el.querySelectorAll('.share__code')].some(
        (pre) => pre.scrollWidth > pre.clientWidth + 1,
      ),
    }));
    expect(fits, language).toEqual({ sideways: false, scrolls: false });
  }
});
