// Editing in the built site, in a real browser: drawing each kind of
// geometry with a mouse and with a finger, reshaping, moving and deleting a
// feature, undo and redo, the GeoJSON editor both ways, the table, and an
// edit of a big document with its time.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { collection, features as generated } from '../scripts/gen.mjs';
import {
  SIZES,
  drawn,
  editorBox,
  editorText,
  failOnErrors,
  featuresOf,
  mapCanvas,
  mapSettled,
  pick,
  placeOf,
  stubBasemap,
} from './helpers.ts';

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
});

const title = '.summary__title';
const tool = (page: Page, name: string): Locator => page.getByRole('button', { name, exact: true });

/** Picks a drawing tool and waits until it is on: the first one brings the code that draws. */
async function use(page: Page, name: string, mode: string): Promise<void> {
  await tool(page, name).click();
  await expect(mapCanvas(page)).toHaveAttribute('data-draw', mode);
}

/** A place on the map, as an offset from the middle of what shows of it. */
async function spot(page: Page): Promise<(dx: number, dy: number) => { x: number; y: number }> {
  const box = await mapCanvas(page).boundingBox();
  if (!box) throw new Error('no map');
  // On a phone the sheet has the lower half.
  const phone = box.width < 720;
  const cx = box.x + box.width / 2;
  const cy = box.y + (phone ? box.height * 0.28 : box.height / 2);
  return (dx, dy) => ({ x: cx + dx, y: cy + dy });
}

/** A square around a place, a few metres across: small enough to stand on one screen at zoom 17. */
const square = (lng: number, lat: number, size = 0.002) => ({
  type: 'Polygon',
  coordinates: [
    [
      [lng, lat],
      [lng + size, lat],
      [lng + size, lat + size],
      [lng, lat + size],
      [lng, lat],
    ],
  ],
});

const collectionOf = (...geometries: unknown[]): string =>
  JSON.stringify({
    type: 'FeatureCollection',
    features: geometries.map((geometry, i) => ({
      type: 'Feature',
      properties: { name: `f${i}` },
      geometry,
    })),
  });

/** Puts a document in through the geotini tab's box, and waits for the map. */
async function load(page: Page, text: string): Promise<void> {
  await page.getByLabel('geotini string').fill(text);
  await drawn(page);
}

const ringOf = (f: { geometry: { coordinates: unknown } | null } | undefined): number[][] =>
  (f?.geometry?.coordinates as number[][][])[0] ?? [];

test('the code that draws, the editor and the table are not loaded until they are used', async ({
  page,
}) => {
  const asked: string[] = [];
  page.on('request', (r) => asked.push(r.url().split('/').pop() ?? ''));
  const has = (name: string): boolean => asked.some((file) => file.startsWith(`${name}-`));
  await page.goto('./');
  await mapSettled(page);
  // The tools' buttons are on the map, and a document is in.
  await expect(tool(page, 'Draw a polygon')).toBeVisible();
  await page.getByRole('button', { name: 'Building' }).click();
  await drawn(page);
  await page.waitForLoadState('networkidle');
  expect(has('draw')).toBe(false);
  expect(has('Editor')).toBe(false);
  expect(has('Table')).toBe(false);
  // Nothing of CodeMirror or terra-draw came with what did load.
  expect(asked.filter((file) => /\.(js|mjs)$/.test(file)).length).toBeLessThan(12);

  await use(page, 'Draw a point', 'point');
  expect(has('draw')).toBe(true);
  expect(has('Editor')).toBe(false);
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect(editorBox(page)).toBeVisible();
  expect(has('Editor')).toBe(true);
  expect(has('Table')).toBe(false);
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.locator('.grid')).toBeVisible();
  expect(has('Table')).toBe(true);
});

test('each kind of geometry is drawn with the mouse, and undo takes each back', async ({
  page,
}) => {
  await page.goto('./');
  await mapSettled(page);
  const p = await spot(page);

  await use(page, 'Draw a point', 'point');
  await page.mouse.click(p(-300, -150).x, p(-300, -150).y);
  await expect(page.locator(title)).toHaveText('Point');

  await use(page, 'Draw a line', 'linestring');
  for (const [dx, dy] of [
    [-200, -150],
    [-150, -100],
    [-100, -150],
  ] as const) {
    // prettier-ignore
    await page.mouse.click(p(dx, dy).x, p(dx, dy).y);
  }
  await expect(tool(page, 'Finish the shape')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.locator(title)).toHaveText('2 features');

  await use(page, 'Draw a polygon', 'polygon');
  const corners = [[0, -150], [100, -150], [100, -50], [0, -50]] as const; // prettier-ignore
  for (const [dx, dy] of corners) await page.mouse.click(p(dx, dy).x, p(dx, dy).y);
  // A click on the first position closes it.
  await page.mouse.click(p(0, -150).x, p(0, -150).y);
  await expect(page.locator(title)).toHaveText('3 features');

  await use(page, 'Draw a rectangle', 'rectangle');
  await page.mouse.click(p(-300, 50).x, p(-300, 50).y);
  await page.mouse.move(p(-250, 80).x, p(-250, 80).y);
  await page.mouse.click(p(-200, 120).x, p(-200, 120).y);
  await expect(page.locator(title)).toHaveText('4 features');

  await use(page, 'Draw a circle', 'circle');
  await page.mouse.click(p(100, 100).x, p(100, 100).y);
  await page.mouse.move(p(130, 100).x, p(130, 100).y);
  await page.mouse.click(p(160, 100).x, p(160, 100).y);
  await expect(page.locator(title)).toHaveText('5 features');

  const made = await featuresOf(page);
  expect(made.map((f) => f.geometry?.type)).toEqual([
    'Point',
    'LineString',
    'Polygon',
    'Polygon',
    'Polygon',
  ]);
  // Each is where it was drawn, to the pixel.
  const point = made[0]?.geometry?.coordinates as number[];
  const where = await placeOf(page, point[0] ?? 0, point[1] ?? 0);
  expect(Math.abs(where.x - p(-300, -150).x)).toBeLessThan(1.5);
  expect(Math.abs(where.y - p(-300, -150).y)).toBeLessThan(1.5);
  expect((made[1]?.geometry?.coordinates as number[][]).length).toBe(3);
  const ring = ringOf(made[2]);
  expect(ring.length).toBe(5);
  // The ring runs counterclockwise, as RFC 7946 has it, whichever way it
  // was drawn: each corner is one of its positions.
  const places = await Promise.all(ring.map((c) => placeOf(page, c[0] ?? 0, c[1] ?? 0)));
  for (const [dx, dy] of corners) {
    const want = p(dx, dy);
    expect(places.some((at) => Math.hypot(at.x - want.x, at.y - want.y) < 1.5)).toBe(true);
  }
  expect(ringOf(made[3]).length).toBe(5);
  expect(ringOf(made[4]).length).toBeGreaterThan(30);
  // The coordinates have seven decimals at most: about a centimetre.
  expect(String(point[0]).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(7);

  // The map draws all five, and the strings are written for them.
  expect(await drawn(page)).toEqual([0, 1, 2, 3, 4]);
  await expect(page.locator('.summary__big')).toContainText('characters');

  // Undo, with the button and with the keys, and redo.
  await tool(page, 'Draw a circle').click();
  await tool(page, 'Undo').click();
  await expect(page.locator(title)).toHaveText('4 features');
  await page.locator('.summary').click();
  await page.keyboard.press('Control+z');
  await expect(page.locator(title)).toHaveText('3 features');
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator(title)).toHaveText('4 features');
  await tool(page, 'Redo').click();
  await expect(page.locator(title)).toHaveText('5 features');
  await expect(tool(page, 'Redo')).toBeDisabled();
  for (let i = 0; i < 5; i++) await tool(page, 'Undo').click();
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  await expect(tool(page, 'Undo')).toBeDisabled();
  await tool(page, 'Redo').click();
  await expect(page.locator(title)).toHaveText('Point');
});

test('Escape gives up a shape, and undo takes back its last point while it is drawn', async ({
  page,
}) => {
  await page.goto('./');
  await mapSettled(page);
  const p = await spot(page);
  await use(page, 'Draw a line', 'linestring');
  for (const [dx, dy] of [
    [-200, 0],
    [-100, 50],
    [0, 0],
    [100, 50],
  ] as const) {
    // prettier-ignore
    await page.mouse.click(p(dx, dy).x, p(dx, dy).y);
  }
  await expect(page.locator('.maptools__hint')).toContainText('finishes the line');
  // Two points back, then finished: a line of two positions.
  await tool(page, 'Take back the last point').click();
  await page.locator('.summary').click();
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Enter');
  await expect(page.locator(title)).toHaveText('LineString');
  expect(((await featuresOf(page))[0]?.geometry?.coordinates as number[][]).length).toBe(2);

  await use(page, 'Draw a polygon', 'polygon');
  for (const [dx, dy] of [
    [-200, 100],
    [-100, 150],
    [0, 100],
  ] as const) {
    // prettier-ignore
    await page.mouse.click(p(dx, dy).x, p(dx, dy).y);
  }
  await expect(tool(page, 'Give up the shape')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tool(page, 'Give up the shape')).toHaveCount(0);
  await expect(page.locator(title)).toHaveText('LineString');
  // Escape again puts the tool down.
  await page.keyboard.press('Escape');
  await expect(tool(page, 'Draw a polygon')).toHaveAttribute('aria-pressed', 'false');
  // The keys pick the tools.
  await page.locator('.summary').click();
  await page.keyboard.press('g');
  await expect(tool(page, 'Draw a polygon')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('e');
  await expect(tool(page, 'Edit the selected feature')).toHaveAttribute('aria-pressed', 'true');
});

export { SIZES, collection, collectionOf, editorText, generated, load, pick, square };
