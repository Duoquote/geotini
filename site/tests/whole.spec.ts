// One string for a whole document, in the built site, in a real browser:
// what the geotini tab shows for several features, the choice between that
// and a string per feature, what editing the one string does, what a link
// holds either way, and a big file.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { collection as generated, write } from '../scripts/gen.mjs';
import {
  AS_PHONE,
  clipboard,
  drawn,
  failOnErrors,
  featuresOf,
  mapCanvas,
  mapSettled,
  pick,
  placeOf,
  stubBasemap,
  watchCopies,
} from './helpers.ts';
import { codec } from './unit/helpers.ts';

type G = Parameters<typeof codec.encode>[0];

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
  await watchCopies(page);
});

const title = '.summary__title';
const big = '.summary__big';
const positions = (page: Page): Locator => page.locator('.summary__sub').first();
const box = (page: Page): Locator => page.locator('#input-geotini');
const pressed = (page: Page, name: 'Whole' | 'Per feature'): Locator =>
  page.getByRole('button', { name, exact: true });
const note = (page: Page): Locator => page.locator('[data-whole]');
const tool = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true });
const fragment = (page: Page): string => new URL(page.url()).hash;

/** Picks a drawing tool and waits until it is on: the first one brings the code that draws. */
async function use(page: Page, name: string, mode: string): Promise<void> {
  await tool(page, name).click();
  await expect(mapCanvas(page)).toHaveAttribute('data-draw', mode);
}

/** A place on the map, as an offset from the middle of it. */
async function spot(page: Page): Promise<(dx: number, dy: number) => [number, number]> {
  const area = await mapCanvas(page).boundingBox();
  if (!area) throw new Error('no map');
  return (dx, dy) => [area.x + area.width / 2 + dx, area.y + area.height / 2 + dy];
}

const A = [13.40495, 52.52001];
const B = [2.35222, 48.85661];
const LINE = {
  type: 'LineString',
  coordinates: [
    [4.9, 52.37],
    [4.35, 50.85],
    [6.13, 49.61],
  ],
};
const point = (coordinates: number[]) => ({ type: 'Point', coordinates });
const collection = (...geometries: unknown[]): string =>
  JSON.stringify({
    type: 'FeatureCollection',
    features: geometries.map((geometry, i) => ({
      type: 'Feature',
      properties: { name: `f${i}` },
      geometry,
    })),
  });
const TWO = collection(point(A), point(B));
const TWO_STRING = codec.encode({ type: 'MultiPoint', coordinates: [A, B] }, 6);
const TWO_EACH = [A, B].map((c) => codec.encode(point(c) as G, 6));

/** Puts a document in through the box of the empty page, which takes GeoJSON too. */
async function load(page: Page, text: string): Promise<void> {
  await page.getByLabel('geotini string').fill(text);
  await drawn(page);
}

test('two points drawn on the map are one MultiPoint string', async ({ page }) => {
  await page.goto('./');
  await mapSettled(page);
  const p = await spot(page);
  await use(page, 'Draw a point', 'point');
  await page.mouse.click(...p(-120, -40));
  // One geometry is its own string, and there is nothing to choose.
  await expect(page.locator(title)).toHaveText('Point');
  await expect(page.getByLabel('geotini string')).toHaveValue(/^[A-Za-z0-9_-]+$/);
  await expect(pressed(page, 'Whole')).toHaveCount(0);

  await page.mouse.click(...p(140, 60));
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(positions(page)).toHaveText('from 2 features, 2 positions');
  // Each drawn shape is still a feature of its own: only the string is one.
  const made = await featuresOf(page);
  expect(made.map((f) => f.geometry?.type)).toEqual(['Point', 'Point']);
  const one = codec.encode(
    { type: 'MultiPoint', coordinates: made.map((f) => f.geometry?.coordinates) } as G,
    6,
  );
  await expect(box(page)).toHaveValue(one);
  await expect(box(page)).toHaveAccessibleName('The document as one string');
  expect(codec.decode(one)).toMatchObject({ type: 'MultiPoint' });
  await expect(pressed(page, 'Whole')).toHaveAttribute('aria-pressed', 'true');
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'false');
  await expect(note(page)).toHaveText(
    'One string for both features. Editing it replaces them with this one MultiPoint, and undo brings them back.',
  );
  // The sizes are that string's.
  await expect(page.locator(big)).toHaveText(`${one.length} characters`);
  const json = JSON.stringify(codec.decode(one));
  const sizes = page.locator('.sizes').first();
  await expect(sizes.locator('tr', { hasText: 'geotini' }).first()).toContainText(
    String(one.length),
  );
  await expect(sizes.locator('tr', { hasText: 'GeoJSON' }).first()).toContainText(
    String(json.length),
  );
  await expect(sizes.locator('tbody tr').first().locator('td').last()).toHaveText(/^\d+$/);
  await expect(page.locator('[data-fold="sizes"]')).toContainText(
    `As a binary value it's ${codec.toValue(one).length} bytes`,
  );
  // One geometry has no table by type.
  await expect(page.locator('.sizes--types')).toHaveCount(0);
  expect(await drawn(page)).toEqual([0, 1]);

  // A third: the same string grows.
  await page.mouse.click(...p(0, 120));
  await expect(positions(page)).toHaveText('from 3 features, 3 positions');
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(note(page)).toContainText('One string for all 3 features.');
  // And undo takes a feature out of it again.
  await tool(page, 'Undo').click();
  await expect(box(page)).toHaveValue(one);
});

test('a point and a line drawn on the map are one GeometryCollection string', async ({ page }) => {
  await page.goto('./');
  await mapSettled(page);
  const p = await spot(page);
  await use(page, 'Draw a point', 'point');
  await page.mouse.click(...p(-200, -100));
  await expect(page.locator(title)).toHaveText('Point');
  await use(page, 'Draw a line', 'linestring');
  await page.mouse.click(...p(-100, 0));
  await page.mouse.click(...p(0, 80));
  await page.mouse.click(...p(120, 20));
  await page.keyboard.press('Enter');
  await expect(page.locator(title)).toHaveText('GeometryCollection');
  await expect(positions(page)).toHaveText('from 2 features, 4 positions');
  const made = await featuresOf(page);
  expect(made.map((f) => f.geometry?.type)).toEqual(['Point', 'LineString']);
  const one = codec.encode(
    { type: 'GeometryCollection', geometries: made.map((f) => f.geometry) } as G,
    6,
  );
  await expect(box(page)).toHaveValue(one);
  await expect(note(page)).toContainText('with this one GeometryCollection');

  // A second line with it: still a collection, of three.
  await page.mouse.click(...p(-150, 150));
  await page.mouse.click(...p(150, 150));
  await page.keyboard.press('Enter');
  await expect(positions(page)).toHaveText('from 3 features, 6 positions');
  await expect(page.locator(title)).toHaveText('GeometryCollection');
  // The point taken away: two lines are a MultiLineString.
  await page.getByRole('button', { name: 'Per feature', exact: true }).click();
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await page.locator('[data-row="0"] .row__main').click();
  await use(page, 'Edit the selected feature', 'select');
  await tool(page, 'Delete the feature').click();
  await expect(page.locator(title)).toHaveText('2 features');
  await pressed(page, 'Whole').click();
  await expect(page.locator(title)).toHaveText('MultiLineString');
  await expect(positions(page)).toHaveText('from 2 features, 5 positions');
});

test('a string per feature is one press away, and back', async ({ page }) => {
  await page.goto('./');
  await load(page, collection(point(A), LINE, point(B)));
  const each = [point(A), LINE, point(B)].map((g) => codec.encode(g as G, 6));
  const one = codec.encode(
    { type: 'GeometryCollection', geometries: [point(A), LINE, point(B)] } as G,
    6,
  );
  await expect(page.locator(title)).toHaveText('GeometryCollection');
  await expect(box(page)).toHaveValue(one);
  // Not a list, and no way to one: a list is of the features' strings.
  await expect(page.locator('.list')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveCount(0);

  await pressed(page, 'Per feature').click();
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('One string per line')).toHaveValue(each.join('\n'));
  await expect(page.locator(title)).toHaveText('3 features');
  await expect(positions(page)).toHaveText('5 positions');
  await expect(page.locator(big)).toHaveText(`${each.join('').length} characters`);
  await expect(note(page)).toHaveCount(0);
  // The sizes by type are back, and the list is where it was.
  await expect(page.locator('.sizes--types')).toContainText('LineString');
  await page.getByRole('button', { name: 'List', exact: true }).click();
  await expect(page.locator('.list__rows')).toHaveAccessibleName('3 strings, one per feature');
  await expect(page.locator('[data-row="1"] .row__string')).toHaveText(each[1] ?? '');
  await page.getByRole('button', { name: 'Text', exact: true }).click();

  // The binary value follows: of the selected feature here, of the one
  // string there.
  await page.locator('[data-fold="binary"] summary').click();
  const hex = (s: string): string => Buffer.from(codec.toValue(s)).toString('hex');
  await expect(page.locator('[data-form="hex"] .form__value')).toHaveText(hex(each[0] ?? ''));
  await expect(page.locator('.binary__size')).toContainText('Feature 1 of 3');
  await pressed(page, 'Whole').click();
  await expect(box(page)).toHaveValue(one);
  await expect(page.locator(title)).toHaveText('GeometryCollection');
  await expect(page.locator('[data-form="hex"] .form__value')).toHaveText(hex(one));
  await expect(page.locator('.binary__size')).not.toContainText('Feature');
  await expect(page.locator('[data-form="string"] .form__value')).toHaveText(one);
  // An option writes the one string again, like any other.
  await page.getByLabel('Precision', { exact: true }).selectOption('3');
  await expect(box(page)).toHaveValue(
    codec.encode({ type: 'GeometryCollection', geometries: [point(A), LINE, point(B)] } as G, 3),
  );
  await page.getByLabel('Precision', { exact: true }).selectOption('6');
  await expect(box(page)).toHaveValue(one);

  // A feature picked on the map is selected, and the string stays: it has
  // no row to go to.
  await drawn(page);
  const at = await placeOf(page, B[0] ?? 0, B[1] ?? 0);
  await page.mouse.click(at.x, at.y);
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '2');
  await expect(box(page)).toHaveValue(one);
  await expect(page.locator('.list')).toHaveCount(0);
  // With a string per feature it is the list, where its row is.
  await pressed(page, 'Per feature').click();
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('[data-row="2"]')).toHaveAttribute('data-selected', 'true');
});

test('editing the one string replaces the document with that geometry, and undo has it back', async ({
  page,
}) => {
  await page.goto('./');
  await load(page, TWO);
  await expect(box(page)).toHaveValue(TWO_STRING);
  const before = await featuresOf(page);
  expect(before.length).toBe(2);

  // Another string over it: one feature, with that geometry.
  const other = codec.encode({ type: 'MultiPoint', coordinates: [B, A, [0, 0]] }, 6);
  await box(page).fill(other);
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(positions(page)).toHaveText('3 positions');
  await expect(page.getByLabel('geotini string')).toHaveValue(other);
  await expect(pressed(page, 'Whole')).toHaveCount(0);
  const after = await featuresOf(page);
  expect(after.map((f) => f.geometry)).toEqual([codec.decode(other)]);
  // One step of undo: the two features are back, properties and all, and
  // so is their string.
  await tool(page, 'Undo').click();
  await expect(positions(page)).toHaveText('from 2 features, 2 positions');
  await expect(box(page)).toHaveValue(TWO_STRING);
  expect(await featuresOf(page)).toEqual(before);
  await expect(tool(page, 'Undo')).toBeEnabled();

  // A text the decoder refuses changes nothing but the box.
  await box(page).fill(`${TWO_STRING}!`);
  await expect(page.locator('#problem')).toContainText('BAD_CHARACTER');
  await expect(box(page)).toHaveValue(`${TWO_STRING}!`);
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(positions(page)).toHaveText('from 2 features, 2 positions');
  expect(await featuresOf(page)).toEqual(before);
  // The way back is the press on what the box was showing.
  await pressed(page, 'Whole').click();
  await expect(box(page)).toHaveValue(TWO_STRING);
  await expect(page.locator('#problem')).toHaveCount(0);
  // A string per feature was never touched by what was typed.
  await box(page).fill(`${TWO_STRING}!`);
  await expect(page.locator('#problem')).toContainText('BAD_CHARACTER');
  await pressed(page, 'Per feature').click();
  await expect(page.getByLabel('One string per line')).toHaveValue(TWO_EACH.join('\n'));
  await expect(page.locator('#problem')).toHaveCount(0);
  await pressed(page, 'Whole').click();

  // Several lines typed over it are several features, as they always were,
  // and stay in the box as they were typed.
  const lines = `${other}\n${TWO_EACH[0]}\n${TWO_EACH[1]}`;
  await box(page).fill(lines);
  await expect(page.locator(title)).toHaveText('3 geometries');
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('One string per line')).toHaveValue(lines);
  expect((await featuresOf(page)).length).toBe(3);
  // They can be one string too. It is written at the options, and a note
  // says so, since each of them came with settings of its own.
  await pressed(page, 'Whole').click();
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(positions(page)).toHaveText('from 3 features, 5 positions');
  await expect(box(page)).toHaveValue(
    codec.encode({ type: 'MultiPoint', coordinates: [B, A, [0, 0], A, B] }, 6),
  );
  await expect(page.locator('[data-given]')).toHaveText(
    'The strings you gave are at their own settings. This one is written at the options below.',
  );
});

test('a string pasted into the empty box is one feature, and several lines are several', async ({
  page,
}) => {
  await page.goto('./');
  // The one string of two points, pasted: one geometry, one feature.
  await page.getByLabel('geotini string').fill(TWO_STRING);
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(positions(page)).toHaveText('2 positions');
  await expect(page.getByLabel('geotini string')).toHaveValue(TWO_STRING);
  expect((await featuresOf(page)).map((f) => f.geometry)).toEqual([
    { type: 'MultiPoint', coordinates: [A, B] },
  ]);
  // A second line typed under it: two features, a string per line.
  await page.getByLabel('geotini string').fill(`${TWO_STRING}\n${TWO_EACH[0]}`);
  await expect(page.locator(title)).toHaveText('2 geometries');
  await expect(page.getByLabel('One string per line')).toHaveValue(`${TWO_STRING}\n${TWO_EACH[0]}`);
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'true');
  expect((await featuresOf(page)).length).toBe(2);
  // Typing never changed what was picked: a document from elsewhere is one string again.
  await page.getByLabel('One string per line').fill('');
  await load(page, TWO);
  await expect(box(page)).toHaveValue(TWO_STRING);
});

test('features with and without Z have no single string, and a string each is offered', async ({
  page,
}) => {
  await page.goto('./');
  await load(page, collection(point(A), point([...B, 35])));
  await expect(page.locator(title)).toHaveText('2 features');
  await expect(page.locator(big)).toHaveText('No single string');
  await expect(note(page)).toContainText(
    'Feature 1 has 2 numbers in each position and feature 2 has 3. A geotini string has the same number in every position, so this document has no single string.',
  );
  await expect(box(page)).toBeHidden();
  // What is under it is about the features' own strings, which exist.
  const each = [point(A), point([...B, 35])].map((g) => codec.encode(g as G, 6));
  await expect(page.locator('.sizes').first()).toContainText(String(each.join('').length));
  await note(page).getByRole('button', { name: 'Show a string per feature' }).click();
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('One string per line')).toHaveValue(each.join('\n'));
  await expect(page.locator(big)).toHaveText(`${each.join('').length} characters`);

  // With Z on both there is one, and it has the Z.
  await page.getByLabel('One string per line').fill('');
  await load(page, collection(point([...A, 34]), point([...B, 35])));
  await pressed(page, 'Whole').click();
  await expect(page.locator(title)).toHaveText('MultiPoint');
  await expect(box(page)).toHaveValue(
    codec.encode({ type: 'MultiPoint', coordinates: [[...A, 34], [...B, 35]] }, 6), // prettier-ignore
  );
  // A feature without a geometry is left out, and the note counts it.
  await pressed(page, 'Per feature').click();
  await page.getByLabel('One string per line').fill('');
  await load(page, collection(point(A), null, point(B)));
  await pressed(page, 'Whole').click();
  await expect(box(page)).toHaveValue(TWO_STRING);
  await expect(positions(page)).toHaveText('from 2 features, 2 positions');
  await expect(note(page)).toContainText('One string for 2 of the 3 features: 1 has no geometry.');
});

test('the link holds what is shown: one string, or a string per feature', async ({
  page,
  context,
}) => {
  await page.goto('./');
  await load(page, TWO);
  await expect(box(page)).toHaveValue(TWO_STRING);
  const base = page.url().split('#')[0] ?? '';
  // The address keeps the features apart either way, so that a reload has
  // the same document.
  await expect.poll(() => fragment(page)).toBe(`#g=${TWO_EACH.join('.')}`);

  await page.getByRole('button', { name: 'Share', exact: true }).click();
  const dialog = page.locator('dialog.share');
  await expect(dialog.locator('#share-link')).toHaveValue(`${base}#g=${TWO_STRING}`);
  await expect(dialog.locator('[data-share="one-geometry"]')).toHaveText(
    "This link has the document as one MultiPoint string. Opened again it's one geometry, not 2 separate features. Per feature in the geotini tab makes a link that keeps them apart.",
  );
  await expect(dialog.locator('[data-share="geometry-only"]')).toContainText(
    'with the numbers the string holds',
  );
  // The code is for that string too, and the embed shows it.
  await dialog.getByRole('tab', { name: 'Code' }).click();
  await expect(dialog.locator('.share__code').last()).toContainText(TWO_STRING);
  await expect(dialog.locator('.share__hint').last()).toContainText(
    'This is the whole document as one string.',
  );
  await dialog.getByRole('tab', { name: 'Embed' }).click();
  await expect(dialog.locator('#share-embed')).toHaveValue(new RegExp(`#g=${TWO_STRING}&embed=1`));
  await dialog.getByRole('button', { name: 'Close' }).click();

  // Opened, that link is one geometry.
  const opened = await context.newPage();
  failOnErrors(opened);
  await stubBasemap(opened);
  await opened.goto(`./#g=${TWO_STRING}`);
  await expect(opened.locator(title)).toHaveText('MultiPoint');
  expect((await featuresOf(opened)).map((f) => f.geometry)).toEqual([
    { type: 'MultiPoint', coordinates: [A, B] },
  ]);
  await opened.close();

  // A string per feature: the list with dots between, as it was.
  await pressed(page, 'Per feature').click();
  await page.getByRole('button', { name: 'Share', exact: true }).click();
  await dialog.getByRole('tab', { name: 'Link' }).click();
  await expect(dialog.locator('#share-link')).toHaveValue(`${base}#g=${TWO_EACH.join('.')}`);
  await expect(dialog.locator('[data-share="one-geometry"]')).toHaveCount(0);
  await expect(dialog.locator('[data-share="geometry-only"]')).toContainText(
    'with the numbers the strings hold',
  );
  await dialog.getByRole('tab', { name: 'Code' }).click();
  await expect(dialog.locator('.share__code').last()).toContainText(TWO_EACH[0] ?? '');
  await expect(dialog.locator('.share__hint').last()).toContainText('This is feature 1 of 2.');
  await dialog.getByRole('button', { name: 'Close' }).click();
  // Opened, that one is the two features.
  const apart = await context.newPage();
  failOnErrors(apart);
  await stubBasemap(apart);
  await apart.goto(`./#g=${TWO_EACH.join('.')}`);
  await expect.poll(async () => (await featuresOf(apart)).length).toBe(2);
  await apart.close();
});

test('what was picked is kept across a reload, and so are the features', async ({ page }) => {
  await page.goto('./');
  await load(page, TWO);
  await expect(box(page)).toHaveValue(TWO_STRING);
  // Nothing is stored until something is picked.
  expect(await page.evaluate(() => localStorage.getItem('geotini:mode'))).toBe(null);
  await pressed(page, 'Per feature').click();
  await expect(page.getByLabel('One string per line')).toHaveValue(TWO_EACH.join('\n'));
  expect(await page.evaluate(() => localStorage.getItem('geotini:mode'))).toBe('each');
  await expect.poll(() => fragment(page)).toBe(`#g=${TWO_EACH.join('.')}`);

  await page.reload();
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('One string per line')).toHaveValue(TWO_EACH.join('\n'));
  await expect(page.locator(title)).toHaveText('2 geometries');

  await pressed(page, 'Whole').click();
  await expect(box(page)).toHaveValue(TWO_STRING);
  expect(await page.evaluate(() => localStorage.getItem('geotini:mode'))).toBe('whole');
  await page.reload();
  // The address had the two strings, so the two features are there again,
  // and shown as the one string that was picked.
  await expect(pressed(page, 'Whole')).toHaveAttribute('aria-pressed', 'true');
  await expect(box(page)).toHaveValue(TWO_STRING);
  await expect(positions(page)).toHaveText('from 2 features, 2 positions');
  expect((await featuresOf(page)).length).toBe(2);
  // A document from somewhere else is shown that way too.
  await page.getByRole('button', { name: 'Building' }).click();
  await expect(page.locator(title)).toHaveText('Polygon');
  await page.getByRole('button', { name: 'Two polygons' }).click();
  await expect(page.locator(title)).toHaveText('MultiPolygon');
});

test('a file under the limit opens as one string, too long for the box, and Copy takes all of it', async ({
  page,
}) => {
  await page.goto('./');
  // 3 MB: 12,000 features and 67,000 positions. Not small enough to be
  // written with the answer, and well under the 400,000 a document may
  // have to be one string without being asked.
  const text = generated({ bytes: 3e6 });
  const count = (text.match(/"type":"Feature"/g) ?? []).length;
  await pick(page, 'mixed-3mb.geojson', text);
  await expect(page.locator(title)).toHaveText('GeometryCollection', { timeout: 60_000 });
  const features = count.toLocaleString('en-US');
  await expect(positions(page)).toHaveText(`from ${features} features`);
  await expect(pressed(page, 'Whole')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.list')).toHaveCount(0);
  // Its sizes, and those of the features' own strings next to them.
  await expect(page.locator('.summary__sub--stat')).toHaveText(/^\d+% of GeoJSON$/, {
    timeout: 60_000,
  });
  await expect(page.locator('[data-fold="sizes"]')).toContainText(
    /A string per feature is [\d,]+ characters in all\./,
  );
  // The box has its start, and says so. Copy has all of it.
  const start = await box(page).inputValue();
  expect(start.length).toBe(20_000);
  await expect(box(page)).toHaveAttribute('readonly', '');
  const said = (await note(page).textContent()) ?? '';
  expect(said).toMatch(
    /^One string for all [\d,]+ features\. It has [\d,]+ characters, too many for a text box, so this is its start\. Copy takes all of it\.$/,
  );
  const chars = Number(/It has ([\d,]+) characters/.exec(said)?.[1]?.replaceAll(',', ''));
  expect(chars).toBeGreaterThan(200_000);
  await page.locator('.field__actions').getByRole('button', { name: 'Copy' }).click();
  await expect.poll(async () => (await clipboard(page)).length, { timeout: 30_000 }).toBe(chars);
  const all = await clipboard(page);
  expect(all.startsWith(start)).toBe(true);
  // It is the geometry of every feature, in the features' order.
  const geometry = codec.decode(all) as { type: string; geometries: unknown[] };
  expect(geometry.type).toBe('GeometryCollection');
  const given = (JSON.parse(text) as { features: { geometry: unknown }[] }).features;
  expect(geometry.geometries).toEqual(given.map((f) => f.geometry));
  // The address has no such document: a string per feature is too long for a link.
  expect(fragment(page)).toBe('');
});

// How big the file of the next test is. 10 MB keeps CI quick. The numbers
// in DESIGN.md are from WHOLE_MB=100.
const MB = Number(process.env.WHOLE_MB ?? 10);

test(`${MB} MB starts with a string per feature and says why, and one string is written with progress while the page stays free`, async ({
  page,
}) => {
  test.slow();
  // A document of more than 400,000 positions isn't one string until that
  // is asked for. The 10 MB file has 226,000, so the page is told a lower
  // limit for it. The 100 MB file has 2.2 million and meets the real one.
  await page.goto(MB < 20 ? './?whole=100000' : './');
  const path = test.info().outputPath('mixed.geojson');
  const count = write(path, { bytes: MB * 1e6 }).features;
  await page.locator('input[type=file]').setInputFiles(path);
  await expect(page.locator(big)).toContainText('characters', { timeout: 120_000 });
  await drawn(page, 120_000);
  const features = count.toLocaleString('en-US');
  await expect(page.locator(title)).toHaveText(`${features} features`);
  await expect(pressed(page, 'Per feature')).toHaveAttribute('aria-pressed', 'true');
  await expect(note(page)).toHaveText(
    /^A string per feature, because one string for [\d,]+ positions takes a while to write\. Over [\d,]+ it is written when Whole is pressed\.$/,
  );
  await expect(page.locator('.list__rows')).toHaveAccessibleName(
    `${features} strings, one per feature`,
  );
  // Nothing was written as one string, and nothing stored: it is this
  // document's size, not a choice.
  expect(await page.evaluate(() => localStorage.getItem('geotini:mode'))).toBe(null);

  // From here on, every task that holds the main thread for over 50 ms is
  // noted, and so is every state the summary and the note are in.
  await page.evaluate(() => {
    const seen = { longest: 0, writing: new Set<string>(), counting: new Set<string>() };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.longest = Math.max(seen.longest, entry.duration);
    }).observe({ type: 'longtask' });
    const panel = document.querySelector('.panel');
    if (!panel) return;
    new MutationObserver(() => {
      const writing = panel.querySelector('[data-whole="writing"]')?.textContent;
      if (writing) seen.writing.add(writing);
      const stat = panel.querySelector('.summary__sub--stat')?.textContent;
      if (stat?.startsWith('Counting')) seen.counting.add(stat);
    }).observe(panel, { subtree: true, childList: true, characterData: true });
  });
  await pressed(page, 'Whole').click();
  await expect(page.locator(title)).toHaveText('GeometryCollection', { timeout: 120_000 });
  await expect(positions(page)).toHaveText(`from ${features} features`);
  // The string is in the box by its start, and can't be typed into.
  const start = await box(page).inputValue();
  expect(start.length).toBe(20_000);
  await expect(box(page)).toHaveAttribute('readonly', '');
  await expect(note(page)).toHaveText(
    /^One string for all [\d,]+ features\. It has [\d,]+ characters, too many for a text box, so this is its start\. Copy takes all of it\.$/,
  );
  // Its sizes follow, counted a slice at a time.
  await page.waitForFunction(
    () => (window as unknown as { __timings: { whole?: number } }).__timings.whole,
    null,
    { timeout: 180_000 },
  );
  await expect(page.locator('.summary__sub--stat')).toHaveText(/^\d+% of GeoJSON$/);
  const seen = await page.evaluate(() => {
    const w = window as unknown as {
      __seen: { longest: number; writing: Set<string>; counting: Set<string> };
      __timings: { whole?: number; wholeString?: number; wholeSteps?: number };
    };
    return {
      longest: w.__seen.longest,
      writing: [...w.__seen.writing],
      counting: [...w.__seen.counting],
      ...w.__timings,
    };
  });
  const chars = Number(
    (/It has ([\d,]+) characters/.exec(((await note(page).textContent()) ?? '')))?.[1]?.replaceAll(',', ''), // prettier-ignore
  );
  console.log(
    `${MB} MB, ${features} features as one string of ${chars.toLocaleString('en-US')} characters: in the page after ${Math.round(seen.wholeString ?? 0)} ms, its sizes after ${Math.round(seen.whole ?? 0)} ms, ${seen.wholeSteps} reports, longest task ${Math.round(seen.longest)} ms`,
  );
  // It said how far it was, while the string was written and while its
  // sizes were counted, and no task was a long one.
  expect(seen.wholeSteps ?? 0).toBeGreaterThan(1);
  expect(seen.writing.length).toBeGreaterThan(0);
  expect(seen.counting.length).toBeGreaterThan(0);
  expect(seen.longest).toBeLessThanOrEqual(50);
  expect(chars).toBeGreaterThan(200_000);
  await expect(page.locator(big)).toContainText(chars < 1e6 ? chars.toLocaleString('en-US') : 'million'); // prettier-ignore

  // A string per feature and back: the string is there at once, since
  // nothing changed.
  await pressed(page, 'Per feature').click();
  await expect(page.locator(title)).toHaveText(`${features} features`);
  await expect(page.locator('.list')).toBeVisible();
  await pressed(page, 'Whole').click();
  await expect(box(page)).toHaveValue(start);
  await expect(page.locator(title)).toHaveText('GeometryCollection');

  if (MB > 20) return;
  // Copy takes all of it, and it is the geometry of every feature.
  await page.locator('.field__actions').getByRole('button', { name: 'Copy' }).click();
  await expect.poll(async () => (await clipboard(page)).length, { timeout: 30_000 }).toBe(chars);
  const text = await clipboard(page);
  expect(text.startsWith(start)).toBe(true);
  const geometry = codec.decode(text, { maxLength: Infinity, maxPositions: Infinity });
  expect(geometry.type).toBe('GeometryCollection');
  expect((geometry as { geometries: unknown[] }).geometries.length).toBe(count);
});

test.describe('on a phone', () => {
  test.use(AS_PHONE);

  test('the choice, the string and its note fit the sheet, and nothing is wider than the screen', async ({
    page,
  }) => {
    await page.goto('./');
    await load(page, collection(point(A), LINE, point(B)));
    await expect(page.locator(title)).toHaveText('GeometryCollection');
    await expect(pressed(page, 'Whole')).toBeVisible();
    await expect(note(page)).toBeVisible();
    const fits = async (): Promise<void> => {
      const wide = await page.evaluate(() => {
        const max = document.documentElement.clientWidth;
        return [...document.querySelectorAll('.panel *')]
          .filter((el) => el.getBoundingClientRect().right > max + 0.5)
          .map((el) => el.className);
      });
      expect(wide).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    };
    await fits();
    // The head of the box is one row: the choice on the left, Copy on the right.
    const head = await page.locator('.field__head').boundingBox();
    expect(head?.height ?? 99).toBeLessThanOrEqual(44);
    await pressed(page, 'Per feature').tap();
    await expect(page.getByRole('button', { name: 'List', exact: true })).toBeVisible();
    await fits();
    expect((await page.locator('.field__head').boundingBox())?.height ?? 99).toBeLessThanOrEqual(44); // prettier-ignore
    await pressed(page, 'Whole').tap();
    await expect(pressed(page, 'Whole')).toHaveAttribute('aria-pressed', 'true');
  });
});
