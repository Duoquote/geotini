// The geotini panel in the built site, in a real browser: the options, the
// list of strings and its selection, the place of a refusal, the canonical
// string and the binary form.

import { expect, test, type Page } from '@playwright/test';
import { collection } from '../scripts/gen.mjs';
import {
  BUILDING,
  BUILDING_STRING,
  AS_PHONE,
  SIZES,
  clipboard,
  drawn,
  editorText,
  failOnErrors,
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
  await watchCopies(page);
  await page.goto('./');
});

// The building of the README, as the codec's types have it.
const POLYGON = BUILDING as Parameters<typeof codec.encode>[0];

const title = '.summary__title';
const box = (page: Page) => page.locator('.field__input');
const option = (page: Page, name: string) => page.getByLabel(name, { exact: true });
const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

// Far apart, so each is alone where it is: a point, nothing, a line and a polygon.
const FAR = {
  type: 'FeatureCollection',
  features: [
    { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-100, 40] } },
    { type: 'Feature', properties: {}, geometry: null },
    {
      type: 'Feature',
      properties: {},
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
      properties: {},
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

/** Clicks the map where a longitude and latitude is drawn. */
async function clickMap(page: Page, lng: number, lat: number): Promise<void> {
  const canvas = mapCanvas(page);
  const [x, y] = await canvas.evaluate(
    (el, at) =>
      (el as HTMLElement & { project: (lng: number, lat: number) => [number, number] }).project(
        at[0],
        at[1],
      ),
    [lng, lat] as const,
  );
  await canvas.click({ position: { x, y } });
}

test('the first screen has the box and nothing of the tools, and they come with a document', async ({
  page,
}) => {
  await expect(page.getByLabel('geotini string')).toBeVisible();
  await expect(page.locator('.options, .fold, .list')).toHaveCount(0);
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(option(page, 'Precision')).toHaveValue('6');
  await expect(option(page, 'Check')).toHaveValue('none');
  await expect(option(page, 'Encoder')).toHaveValue('default');
  // A document without Z has no precision for it.
  await expect(option(page, 'Z precision')).toHaveCount(0);
  await expect(page.locator('#options-hint')).toHaveText('6 decimals: about 10 cm.');
});

test('an option that changes writes the string again, and is kept across a reload', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(box(page)).toHaveValue(BUILDING_STRING);
  await drawn(page);
  const revision = await page.locator('.mapview').getAttribute('data-revision');

  await option(page, 'Check').selectOption('short');
  const short = codec.encode(POLYGON, { precision: 6, checksum: 'short' });
  await expect(box(page)).toHaveValue(short);
  await expect(page.locator('.summary__big')).toContainText(String(short.length));

  await option(page, 'Encoder').selectOption('size');
  await expect(box(page)).toHaveValue(
    codec.encode(POLYGON, { precision: 6, checksum: 'short', favor: 'size' }),
  );
  await option(page, 'Precision').selectOption('7');
  const last = codec.encode(POLYGON, { precision: 7, checksum: 'short', favor: 'size' });
  await expect(box(page)).toHaveValue(last);
  await expect(page.locator('#options-hint')).toContainText('7 decimals: about 1 cm.');
  await expect(page.locator('#options-hint')).toContainText('The short check adds 2 characters');
  await expect(page.locator('#options-hint')).toContainText('the canonical one');
  // The sizes follow, gzip included, and say what is compared with what.
  const sizes = page.locator('.sizes').first();
  await expect(sizes.locator('tr', { hasText: 'geotini' }).first()).toContainText(
    String(last.length),
  );
  const json = JSON.stringify(codec.decode(last));
  await expect(sizes.locator('tr', { hasText: 'GeoJSON' }).first()).toContainText(
    String(json.length),
  );
  await expect(sizes.locator('tbody tr').first().locator('td').last()).toHaveText(/^\d+$/);
  await expect(page.locator('[data-fold="sizes"]')).toContainText(
    'the same geometry, minified, with the numbers the string holds',
  );
  await expect(page.locator('[data-fold="sizes"]')).toContainText(
    `${codec.toValue(last).length} bytes`,
  );
  // The same document all along: the map had nothing to draw again.
  await expect(page.locator('.mapview')).toHaveAttribute('data-revision', revision ?? '');

  // A precision the geometry doesn't fit is the encoder's refusal, in its words.
  await option(page, 'Precision').selectOption('15');
  await expect(page.locator('[data-refused]')).toContainText('no geotini string at these options');
  await expect(page.locator('[data-refused]')).toContainText('Coordinate too large');
  await option(page, 'Precision').selectOption('7');
  await expect(page.locator('[data-refused]')).toHaveCount(0);

  // The address follows the document a moment after it, and a reload opens
  // what the address has. So it is waited for on both sides: reloaded with
  // an older string in it, or with the example pressed before the link was
  // read, the box had the link's string, at the options of some step above.
  // That was the one run in Firefox that failed.
  await expect.poll(() => new URL(page.url()).hash).toBe(`#g=${last}`);
  await page.reload();
  await expect(box(page)).toHaveValue(last);
  await expect(option(page, 'Precision')).toHaveValue('7');
  await expect(option(page, 'Check')).toHaveValue('short');
  await expect(option(page, 'Encoder')).toHaveValue('size');
  // And the options are kept for a document that comes from elsewhere.
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(page.locator('[data-given]')).toHaveCount(0);
  await expect(box(page)).toHaveValue(last);
});

test('Z has a precision of its own when the document has Z', async ({ page }) => {
  await page.getByRole('button', { name: 'Track with elevation' }).click();
  await expect(option(page, 'Z precision')).toHaveValue('');
  await expect(option(page, 'M precision')).toHaveCount(0);
  const before = (await box(page).inputValue()).length;
  await option(page, 'Z precision').selectOption('1');
  await expect(page.locator('.summary__big')).not.toContainText(String(before));
  const track = JSON.parse(
    await (async () => {
      await page.getByRole('tab', { name: 'GeoJSON' }).click();
      const text = await editorText(page);
      await page.getByRole('tab', { name: 'geotini' }).click();
      return text;
    })(),
  ) as Parameters<typeof codec.encode>[0];
  await expect(box(page)).toHaveValue(codec.encode(track, { precision: 6, zPrecision: 1 }));
});

test('a big file is written again with progress, and the page stays free', async ({ page }) => {
  test.slow();
  const text = collection({ bytes: 10e6 });
  const features = (text.match(/"type":"Feature"/g) ?? []).length;
  await pick(page, 'mixed-10mb.geojson', text);
  await expect(page.locator('.summary__big')).toContainText('characters', { timeout: 60_000 });
  await drawn(page, 60_000);
  const before = await page.locator('.summary__big').textContent();
  const revision = await page.locator('.mapview').getAttribute('data-revision');

  // From here on, every task that holds the main thread for over 50 ms is
  // noted, and so is every state the summary is in.
  await page.evaluate(() => {
    const seen = { longest: 0, counting: 0 };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.longest = Math.max(seen.longest, entry.duration);
    }).observe({ type: 'longtask' });
    const summary = document.querySelector('.summary');
    if (summary) {
      new MutationObserver(() => {
        if (summary.querySelector('.summary__big--wait')) seen.counting++;
      }).observe(summary, { subtree: true, childList: true, characterData: true });
    }
  });
  await option(page, 'Precision').selectOption('4');
  await option(page, 'Check').selectOption('full');
  // A row of the list is at the new options as soon as the worker has them.
  const first = (JSON.parse(text) as { features: { geometry: unknown }[] }).features[0];
  await expect(page.locator('[data-row="0"] .row__string')).toHaveText(
    codec.encode(first?.geometry as Parameters<typeof codec.encode>[0], {
      precision: 4,
      checksum: true,
    }),
  );
  // The count of those strings is over when its time is there: the first
  // change's count may have ended or been stopped, and either is fine.
  await page.waitForFunction(
    () => (window as unknown as { __timings: { reencode?: number } }).__timings.reencode,
    null,
    { timeout: 60_000 },
  );
  await expect(page.locator('.summary__big')).toContainText('characters');
  await expect(page.locator('.summary__big')).not.toHaveText(before ?? '');
  const seen = await page.evaluate(() => {
    const w = window as unknown as {
      __seen: { longest: number; counting: number };
      __timings: { reencode?: number; sizingSteps?: number; sizes?: number };
    };
    return { ...w.__seen, ...w.__timings };
  });
  console.log(
    `10 MB written again in ${Math.round(seen.reencode ?? 0)} ms, ${seen.sizingSteps} reports, longest task ${Math.round(seen.longest)} ms`,
  );
  // It said how far it was, more than once, and no task was a long one.
  expect(seen.sizingSteps ?? 0).toBeGreaterThan(0);
  expect(seen.counting).toBeGreaterThan(0);
  expect(seen.reencode ?? 0).toBeGreaterThan(0);
  expect(seen.longest).toBeLessThanOrEqual(50);
  // The geometry didn't change, so nothing was cut into tiles again.
  await expect(page.locator('.mapview')).toHaveAttribute('data-revision', revision ?? '');
  await expect(page.locator('.mapview__busy')).toHaveCount(0);
  await expect(page.locator('.list__rows')).toHaveAccessibleName(
    `${features.toLocaleString('en-US')} strings, one per feature`,
  );
});

test('the list has only the rows on screen, wherever it is scrolled to', async ({ page }) => {
  test.slow();
  const text = collection({ bytes: 3e6 });
  const all = (JSON.parse(text) as { features: { geometry: unknown }[] }).features;
  const n = all.length;
  expect(n).toBeGreaterThan(10_000);
  await pick(page, 'mixed-3mb.geojson', text);
  await expect(page.locator(title)).toHaveText(`${n.toLocaleString('en-US')} features`);
  const rows = page.locator('.list .row');
  await expect(page.locator('[data-row="0"] .row__string')).not.toHaveText('');
  // Ten rows show, and a few more are kept ready above and below.
  expect(await rows.count()).toBeLessThanOrEqual(20);
  const string = (row: number): string =>
    codec.encode(all[row]?.geometry as Parameters<typeof codec.encode>[0], 6);
  await expect(page.locator('[data-row="0"] .row__string')).toHaveText(string(0));
  await expect(page.locator('[data-row="0"] .row__chars')).toHaveText(String(string(0).length));
  await expect(page.locator('[data-row="9"] .row__type')).toHaveText('Pg');

  // The end of the list: the last row is there, the first is gone.
  const list = page.locator('.list__rows');
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(page.locator(`[data-row="${n - 1}"] .row__string`)).toHaveText(string(n - 1));
  await expect(page.locator('[data-row="0"]')).toHaveCount(0);
  expect(await rows.count()).toBeLessThanOrEqual(20);
  // Somewhere in the middle.
  await list.evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  // The rows follow the scroll a frame later: until then they are the last ones.
  await expect
    .poll(async () => Number(await rows.first().getAttribute('data-row')))
    .toBeLessThan(n / 2 + 50);
  const middle = await rows.first().getAttribute('data-row');
  expect(Number(middle)).toBeGreaterThan(n / 2 - 50);
  expect(Number(middle)).toBeLessThan(n / 2 + 50);
  await expect(page.locator(`[data-row="${middle}"] .row__string`)).toHaveText(
    string(Number(middle)),
  );
  expect(await rows.count()).toBeLessThanOrEqual(20);
});

test('a long string is one line in the list, opens whole, and is copied whole', async ({
  page,
}) => {
  const line = { type: 'LineString', coordinates: [] as number[][] };
  for (let i = 0; i < 300; i++) line.coordinates.push([10 + i * 0.0013, 50 + Math.sin(i) * 0.02]);
  const point = { type: 'Point', coordinates: [13.40495, 52.52001] };
  await pick(
    page,
    'two.geojson',
    JSON.stringify({
      type: 'FeatureCollection',
      features: [line, point].map((geometry) => ({ type: 'Feature', properties: {}, geometry })),
    }),
  );
  await page.getByRole('button', { name: 'List' }).click();
  const long = codec.encode(line as Parameters<typeof codec.encode>[0], 6);
  const row = page.locator('[data-row="0"]');
  await expect(row.locator('.row__string')).toHaveText(long);
  // One line: the string is wider than its cell, and cut with an ellipsis.
  const cut = await row
    .locator('.row__string')
    .evaluate((el) => el.scrollWidth > el.clientWidth && el.clientHeight < 30);
  expect(cut).toBe(true);
  await row.getByRole('button', { name: 'Show all of string 1' }).click();
  await expect(row.locator('.row__full')).toHaveText(long);
  // The row under it moved down by as much as the open string takes.
  const full = await row.locator('.row__full').boundingBox();
  const next = await page.locator('[data-row="1"]').boundingBox();
  expect(Math.round(next?.y ?? 0)).toBe(Math.round((full?.y ?? 0) + (full?.height ?? 0)));
  await row.getByRole('button', { name: 'Copy string 1' }).click();
  await expect.poll(() => clipboard(page)).toBe(long);
  await row.getByRole('button', { name: 'Hide all of string 1' }).click();
  await expect(row.locator('.row__full')).toHaveCount(0);
});

test('a row picked in the list is selected on the map, and the map goes to it', async ({
  page,
}) => {
  await pick(page, 'far.geojson', JSON.stringify(FAR));
  await expect(page.locator(title)).toHaveText('4 features');
  await drawn(page);
  await page.getByRole('button', { name: 'List' }).click();
  await expect(page.locator('.list .row')).toHaveCount(4);
  await expect(page.locator('[data-row="1"] .row__string')).toHaveText('no geometry');

  await page.locator('[data-row="3"] .row__main').click();
  await expect(page.locator('[data-row="3"]')).toHaveAttribute('data-selected', 'true');
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '3');
  await mapSettled(page);
  // The polygon is from 90 to 110 east and from 0 to 20 north.
  const view = (await mapCanvas(page).getAttribute('data-view'))?.split(',').map(Number);
  expect(view?.[0]).toBeCloseTo(100, 0);
  expect(view?.[1]).toBeGreaterThan(5);
  expect(view?.[1]).toBeLessThan(15);
  expect(view?.[2]).toBeGreaterThan(3);

  // The keyboard moves the selection, and the map follows: the line, then the point.
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(page.locator('[data-row="1"]')).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('Home');
  await expect(page.locator('[data-row="0"]')).toHaveAttribute('data-selected', 'true');
  await expect(page.locator('[data-row="0"] .row__main')).toBeFocused();
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '0');
  await mapSettled(page);
  const at = (await mapCanvas(page).getAttribute('data-view'))?.split(',').map(Number);
  expect(at?.[0]).toBeCloseTo(-100, 2);
  expect(at?.[1]).toBeCloseTo(40, 2);
  // A point is gone to at a zoom that shows it.
  expect(at?.[2]).toBeGreaterThanOrEqual(15);
  // Its place is drawn from its geometry, whatever the tiles kept of it.
  await expect(mapCanvas(page)).toHaveAttribute('data-marked', 'Point');
  // A polygon is marked in the tiles themselves.
  await page.keyboard.press('End');
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '3');
  await expect(mapCanvas(page)).not.toHaveAttribute('data-marked');
});

test('a feature picked on the map is selected in the list', async ({ page }) => {
  await pick(page, 'far.geojson', JSON.stringify(FAR));
  await expect(page.locator(title)).toHaveText('4 features');
  await drawn(page);
  // The text box shows first. A pick on the map turns it into the list.
  await expect(box(page)).toBeVisible();
  await clickMap(page, 100, 10);
  await expect(page.locator('[data-row="3"]')).toHaveAttribute('data-selected', 'true');
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '3');
  await expect(page.getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true');
  // The map stayed where it was: the pick was made on it.
  const view = (await mapCanvas(page).getAttribute('data-view'))?.split(',').map(Number);
  expect(view?.[2]).toBeLessThan(3);

  await clickMap(page, 5, 15);
  await expect(page.locator('[data-row="2"]')).toHaveAttribute('data-selected', 'true');
  await expect(page.locator('[data-row="3"]')).not.toHaveAttribute('data-selected', 'true');
  await clickMap(page, -100, 40);
  await expect(page.locator('[data-row="0"]')).toHaveAttribute('data-selected', 'true');
  // A click on nothing selects nothing.
  await clickMap(page, -30, -40);
  await expect(page.locator('.row[data-selected]')).toHaveCount(0);
  await expect(mapCanvas(page)).not.toHaveAttribute('data-selected');
});

test('a row far down a long list is brought into view when it is picked on the map', async ({
  page,
}) => {
  // 400 points on a line across Africa, far enough apart to pick one.
  const features = Array.from({ length: 400 }, (_, i) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: [-10 + i * 0.1, 10] },
  }));
  await pick(page, 'row.geojson', JSON.stringify({ type: 'FeatureCollection', features }));
  await expect(page.locator(title)).toHaveText('400 features');
  await drawn(page);
  await expect(page.locator('[data-row="0"]')).toBeVisible();
  await expect(page.locator('[data-row="300"]')).toHaveCount(0);
  // The map picks whichever point is drawn there: one of a few neighbours.
  await clickMap(page, 20, 10);
  const row = page.locator('.row[data-selected]');
  await expect(row).toBeVisible();
  const picked = Number(await row.getAttribute('data-row'));
  expect(picked).toBeGreaterThan(280);
  expect(picked).toBeLessThan(320);
  await expect(row).toBeInViewport();
});

test('a refused string shows the place: the character, in its line', async ({ page }) => {
  const bad = 'U6-Egwyp*YOSOLEubRTJXU';
  await page.getByLabel('geotini string').fill(`${BUILDING_STRING}\n${bad}`);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('BAD_CHARACTER');
  await expect(alert).toContainText('Line 2, character 9 of 22');
  await expect(alert.locator('.excerpt__mark')).toHaveText('*');
  await expect(alert.locator('.excerpt')).toHaveText('U6-Egwyp*YOSOLEubRT...');
  await expect(alert).toContainText('A character is not one of A-Z, a-z, 0-9, - and _.');
  // The mark stands out from the string around it.
  const colors = await alert.locator('.excerpt__mark').evaluate((el) => {
    const mark = getComputedStyle(el);
    const around = getComputedStyle(el.parentElement ?? el);
    return [mark.backgroundColor, around.backgroundColor];
  });
  expect(colors[0]).not.toBe(colors[1]);
  // A press on it selects the character in the text.
  await alert.locator('.excerpt').click();
  const selection = await box(page).evaluate((el: HTMLTextAreaElement) => [
    el.selectionStart,
    el.selectionEnd,
    el.value.slice(el.selectionStart, el.selectionEnd),
  ]);
  expect(selection).toEqual([BUILDING_STRING.length + 9, BUILDING_STRING.length + 10, '*']);

  // A string cut short: the place is its end.
  await box(page).fill(BUILDING_STRING.slice(0, 16));
  await expect(alert).toContainText('TRUNCATED');
  await expect(alert).toContainText('after character 16');
  await expect(alert.locator('.excerpt__mark--end')).toBeVisible();
  // Extra characters: all of them are marked.
  await box(page).fill(`${BUILDING_STRING}AAAA`);
  await expect(alert).toContainText('TRAILING_DATA');
  await expect(alert).toContainText('characters 23 to 26 of 26');
  await expect(alert.locator('.excerpt__mark')).toHaveText('AAAA');
  // A damaged string with a check: the check is what doesn't match.
  const checked = codec.encode(POLYGON, { precision: 6, checksum: true });
  await box(page).fill(
    `${checked.slice(0, 8)}${checked[8] === 'A' ? 'B' : 'A'}${checked.slice(9)}`,
  );
  await expect(alert).toContainText('CHECKSUM');
  await expect(alert.locator('.excerpt__mark')).toHaveText(checked.slice(-6));
  await box(page).fill(checked);
  await expect(alert).toHaveCount(0);
});

test('what the decoder is told is one fold away, and a string is read again when it changes', async ({
  page,
}) => {
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.getByLabel('Most positions')).toBeHidden();
  await page.locator('summary', { hasText: 'Decoder limits' }).click();
  await expect(page.getByLabel('Most positions')).toHaveAttribute('placeholder', '1,048,576');
  await expect(page.getByLabel('Most characters')).toHaveAttribute('placeholder', '16,777,216');

  await page.getByLabel('Most positions').fill('8');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('LIMIT_EXCEEDED');
  await expect(alert).toContainText('more than the 8 positions');
  await page.getByLabel('Most positions').fill('9');
  await expect(alert).toHaveCount(0);
  await page.getByLabel('Most positions').fill('');

  await page.getByLabel('Require a check').check();
  await expect(alert).toContainText('CHECKSUM');
  await expect(alert).toContainText('A check is required, and this string has none.');
  await expect(alert.locator('.excerpt__mark')).toHaveText('U');
  await box(page).fill(codec.encode(POLYGON, { precision: 6, checksum: 'short' }));
  await expect(alert).toHaveCount(0);
  await expect(page.locator(title)).toHaveText('Polygon');
});

test('a pasted string that is not canonical says so, and is replaced in one press', async ({
  page,
}) => {
  const canonical = codec.canonical(BUILDING_STRING);
  expect(canonical).not.toBe(BUILDING_STRING);
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  const note = page.locator('[data-given]');
  await expect(note).toContainText('at its own settings: precision 6, no check.');
  await expect(note).toContainText("It isn't the canonical string");
  await expect(note.locator('.strip__text')).toHaveText(canonical);
  await note.getByRole('button', { name: 'Use the canonical string' }).click();
  await expect(box(page)).toHaveValue(canonical);
  await expect(note).toContainText("It's the canonical string for its geometry");
  await expect(note.getByRole('button', { name: 'Use the canonical string' })).toHaveCount(0);
  await expect(page.locator('.summary__big')).toContainText(String(canonical.length));

  // At other settings: canonical(str, { to }) is what the size encoder writes.
  await option(page, 'Encoder').selectOption('size');
  await option(page, 'Precision').selectOption('5');
  const to = codec.canonical(canonical, { to: { precision: 5 } });
  await expect(box(page)).toHaveValue(to);
  // Written at the options, it is no longer a pasted string.
  await expect(note).toHaveCount(0);

  // Several strings: how many are off, and one press for all of them.
  await option(page, 'Precision').selectOption('6');
  await box(page).fill(`${canonical}\n${BUILDING_STRING}\nDZqSC6hPP`);
  await expect(note).toContainText('3 strings, each at its own settings.');
  await expect(note).toContainText("1 isn't the canonical string");
  await expect(note).toContainText('number 2');
  await note.getByRole('button', { name: 'Use the canonical strings' }).click();
  await expect(box(page)).toHaveValue(`${canonical}\n${canonical}\nDZqSC6hPP`);
  await expect(note).toContainText('Each is the canonical string');
  // The third is at 5 decimals. Written at the options, all are at 6.
  await note.getByRole('button', { name: 'Write them at the options' }).click();
  const point = codec.canonical('DZqSC6hPP', { to: { precision: 6 } });
  await expect(box(page)).toHaveValue(`${canonical}\n${canonical}\n${point}`);
});

test('the binary form: a value as hex and base64, and back in through the box', async ({
  page,
}) => {
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(box(page)).toHaveValue(BUILDING_STRING);
  const fold = page.locator('[data-fold="binary"]');
  await expect(fold.locator('.forms')).toBeHidden();
  await fold.locator('summary').click();
  const value = codec.toValue(BUILDING_STRING);
  await expect(fold).toContainText('for a database column or a binary message');
  await expect(fold).toContainText(`${value.length} bytes against 22 characters as a string, 77%.`);
  const shown = (form: string) => fold.locator(`[data-form="${form}"] .form__value`);
  await expect(shown('hex')).toHaveText(hex(value));
  await expect(shown('base64')).toHaveText(Buffer.from(value).toString('base64'));
  await expect(shown('string')).toHaveText(BUILDING_STRING);

  // The hex goes into the box, and comes out as the same string and the same bytes.
  const pasted = hex(value);
  await box(page).fill(pasted);
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(shown('string')).toHaveText(BUILDING_STRING);
  await expect(shown('hex')).toHaveText(pasted);
  expect(codec.fromValue(value)).toBe(BUILDING_STRING);
  // And the same with base64.
  await box(page).fill(Buffer.from(value).toString('base64'));
  await expect(shown('string')).toHaveText(BUILDING_STRING);
  await expect(shown('hex')).toHaveText(pasted);
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(async () => JSON.parse(await editorText(page)) as unknown).toEqual(BUILDING);
});

test('the binary view is of the selected feature', async ({ page }) => {
  await pick(page, 'far.geojson', JSON.stringify(FAR));
  await expect(page.locator(title)).toHaveText('4 features');
  const fold = page.locator('[data-fold="binary"]');
  await fold.locator('summary').click();
  const point = codec.encode({ type: 'Point', coordinates: [-100, 40] }, 6);
  await expect(fold).toContainText('Feature 1 of 4');
  await expect(fold.locator('[data-form="string"] .form__value')).toHaveText(point);
  await expect(fold).toContainText('Select a feature in the list or on the map');
  await page.getByRole('button', { name: 'List' }).click();
  await page.locator('[data-row="3"] .row__main').click();
  await expect(fold).toContainText('Feature 4 of 4');
  const polygon = await page.locator('[data-row="3"] .row__string').textContent();
  await expect(fold.locator('[data-form="hex"] .form__value')).toHaveText(
    hex(codec.toValue(polygon ?? '')),
  );
  // The one without a geometry has nothing to show.
  await page.locator('[data-row="1"] .row__main').click();
  await expect(fold).toContainText('Feature 2 has no string.');
});

test.describe('on a phone', () => {
  test.use(AS_PHONE);

  test('the options sit under the string, one row wide, and nothing is wider than the screen', async ({
    page,
  }) => {
    await expect(page.locator('.options')).toHaveCount(0);
    await page.getByRole('button', { name: 'Track with elevation' }).tap();
    await expect(option(page, 'Precision')).toBeVisible();
    const input = await box(page).boundingBox();
    const options = await page.locator('.options__row').first().boundingBox();
    expect(options?.y ?? 0).toBeGreaterThan((input?.y ?? 0) + (input?.height ?? 0));
    // Three selects side by side, each wide enough for a finger.
    const selects = await page.locator('.options__row').first().locator('select').all();
    expect(selects).toHaveLength(3);
    let right = 0;
    for (const select of selects) {
      const b = await select.boundingBox();
      expect(b?.height ?? 0).toBeGreaterThanOrEqual(40);
      expect(b?.width ?? 0).toBeGreaterThanOrEqual(88);
      expect(b?.x ?? 0).toBeGreaterThanOrEqual(right);
      right = (b?.x ?? 0) + (b?.width ?? 0);
    }
    expect(right).toBeLessThanOrEqual(SIZES.phone.width - 16 + 0.5);
    await option(page, 'Check').selectOption('full');
    await page.locator('summary', { hasText: 'Decoder limits' }).tap();
    await page.locator('summary', { hasText: 'Binary value' }).tap();
    await expect(page.locator('[data-form="hex"]')).toBeVisible();
    const overflow = await page.evaluate(() => {
      const w = document.documentElement.clientWidth;
      const out: string[] = [];
      for (const el of document.querySelectorAll('.panel__body *')) {
        const r = el.getBoundingClientRect();
        if (r.width > 0 && (r.left < -0.5 || r.right > w + 0.5)) out.push(el.className);
      }
      return out;
    });
    expect(overflow).toEqual([]);
  });
});
