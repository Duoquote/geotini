// Editing in the built site, in a real browser: drawing each kind of
// geometry with a mouse and with a finger, reshaping, moving and deleting a
// feature, undo and redo, the GeoJSON editor both ways, the table, and an
// edit of a big document with its time.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { collection, features as generated } from '../scripts/gen.mjs';
import {
  AS_PHONE,
  drawn,
  editorBox,
  editorText,
  failOnErrors,
  featuresOf,
  fixture,
  mapCanvas,
  mapSettled,
  pick,
  placeOf,
  perFeature,
  stubBasemap,
  engine,
  swipe,
  type TestFeature,
} from './helpers.ts';

// Each test here is a long row of presses on a map. With twelve of them at
// once on a desktop the longest took 40 s where it takes 10, and CI has two
// cores.
test.describe.configure({ timeout: 90_000 });

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
  await perFeature(page);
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
  // Nothing of CodeMirror or terra-draw came with what did load. Step 6
  // made the refusal's view one more small file, and in WebKit that made 12.
  expect(asked.filter((file) => /\.(js|mjs)$/.test(file)).length).toBeLessThan(13);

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
  // What was drawn is a document like any other: an option writes its
  // strings again, and that is no step of undo.
  await page.getByRole('button', { name: 'List' }).click();
  const string = page.locator('[data-row="1"] .row__string');
  await expect(string).toHaveText(/^[A-Za-z0-9_-]+$/);
  const before = await string.textContent();
  await page.getByLabel('Precision', { exact: true }).selectOption('3');
  await expect(string).not.toHaveText(before ?? '');
  expect((await string.textContent())?.length).toBeLessThan(before?.length ?? 0);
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

// The Edit tool on three features next to each other: a square, a line and
// a point, small enough to stand on one screen.
const SQUARE = square(14.42, 50.08);
const LINE = {
  type: 'LineString',
  coordinates: [
    [14.424, 50.08],
    [14.425, 50.081],
    [14.426, 50.08],
  ],
};
const POINT = { type: 'Point', coordinates: [14.423, 50.083] };
const THREE = collectionOf(SQUARE, LINE, POINT);

/** Presses on a place of the map, moves to another and lets go. */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + (to.x - from.x) / 4, from.y + (to.y - from.y) / 4, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

/** Picks the Edit tool and a feature, and waits until the tool has it. */
async function editFeature(page: Page, row: number, lng: number, lat: number): Promise<void> {
  if ((await tool(page, 'Edit the selected feature').getAttribute('aria-pressed')) !== 'true') {
    await use(page, 'Edit the selected feature', 'select');
  }
  const at = await placeOf(page, lng, lat);
  await page.mouse.click(at.x, at.y);
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', String(row));
}

const near = (a: number[] | undefined, b: number[], by = 1e-9): boolean =>
  a !== undefined &&
  Math.abs((a[0] ?? 0) - (b[0] ?? 0)) < by &&
  Math.abs((a[1] ?? 0) - (b[1] ?? 0)) < by;

test('a polygon is reshaped: a position dragged, one put in, one taken out, and undo', async ({
  page,
}) => {
  await page.goto('./');
  await load(page, THREE);
  await editFeature(page, 0, 14.421, 50.081);
  // The feature is the tools' now, and not drawn from the tiles.
  expect(await mapCanvas(page).evaluate((el) => (el as never as { rowsAt(): number[] }).rowsAt())).toEqual([1, 2]); // prettier-ignore
  await expect(tool(page, 'Take out a position')).toBeVisible();

  // Drag the second corner 40 px right and 30 px down.
  const corner = await placeOf(page, 14.422, 50.08);
  await drag(page, corner, { x: corner.x + 40, y: corner.y + 30 });
  await expect.poll(async () => ringOf((await featuresOf(page))[0])[1]?.[0]).not.toBe(14.422);
  let ring = ringOf((await featuresOf(page))[0]);
  const moved = await placeOf(page, ring[1]?.[0] ?? 0, ring[1]?.[1] ?? 0);
  expect(Math.abs(moved.x - (corner.x + 40))).toBeLessThan(1.5);
  expect(Math.abs(moved.y - (corner.y + 30))).toBeLessThan(1.5);
  // The positions that weren't touched have the numbers they had.
  expect(ring[0]).toEqual([14.42, 50.08]);
  expect(ring[2]).toEqual([14.422, 50.082]);
  expect(ring[3]).toEqual([14.42, 50.082]);
  expect(ring[4]).toEqual([14.42, 50.08]);
  expect(ring.length).toBe(5);
  // The other features, and this one's name, are as they were.
  const all = await featuresOf(page);
  expect(all[0]?.properties).toEqual({ name: 'f0' });
  expect(all[1]?.geometry).toEqual(LINE);
  expect(all[2]?.geometry).toEqual(POINT);

  // The small handle in the middle of the top side puts a position in.
  const middle = await placeOf(page, 14.421, 50.082);
  await page.mouse.click(middle.x, middle.y);
  await expect.poll(async () => ringOf((await featuresOf(page))[0]).length).toBe(6);
  ring = ringOf((await featuresOf(page))[0]);
  expect(ring.some((p) => near(p, [14.421, 50.082], 1e-6))).toBe(true);

  // A right click on a position takes it out.
  const out = await placeOf(page, 14.42, 50.082);
  await page.mouse.click(out.x, out.y, { button: 'right' });
  await expect.poll(async () => ringOf((await featuresOf(page))[0]).length).toBe(5);
  expect(ringOf((await featuresOf(page))[0]).some((p) => near(p, [14.42, 50.082]))).toBe(false);

  // So does the button, for a finger: the next press on a position.
  await tool(page, 'Take out a position').click();
  await expect(page.locator('.maptools__hint')).toContainText('position to take out');
  const next = await placeOf(page, 14.422, 50.082);
  await page.mouse.click(next.x, next.y);
  await expect.poll(async () => ringOf((await featuresOf(page))[0]).length).toBe(4);
  await expect(tool(page, 'Take out a position')).toHaveAttribute('aria-pressed', 'false');
  // Three positions are the fewest a ring has.
  await tool(page, 'Take out a position').click();
  const last = await placeOf(page, 14.42, 50.08);
  await page.mouse.click(last.x, last.y);
  await expect(page.locator('.maptools__hint')).toContainText('A ring needs three positions');
  expect(ringOf((await featuresOf(page))[0]).length).toBe(4);

  // Four changes, undone one by one, back to the square as it was typed.
  for (const length of [5, 6, 5]) {
    await tool(page, 'Undo').click();
    await expect.poll(async () => ringOf((await featuresOf(page))[0]).length).toBe(length);
  }
  await tool(page, 'Undo').click();
  await expect.poll(async () => (await featuresOf(page))[0]?.geometry).toEqual(SQUARE);
  // And the map draws it from its tiles again once the tool lets go.
  await page.keyboard.press('Escape');
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '');
  expect(await drawn(page)).toEqual([0, 1, 2]);
});

test('the feature in the Edit tool stays in it when the theme changes', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('./');
  await load(page, THREE);
  await editFeature(page, 0, 14.421, 50.081);
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await mapSettled(page);
  // Still the tools' and not the tiles', and its handles still drag.
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '0');
  expect(await mapCanvas(page).evaluate((el) => (el as never as { rowsAt(): number[] }).rowsAt())).toEqual([1, 2]); // prettier-ignore
  const corner = await placeOf(page, 14.422, 50.08);
  await drag(page, corner, { x: corner.x + 30, y: corner.y + 30 });
  await expect.poll(async () => ringOf((await featuresOf(page))[0])[1]?.[0]).not.toBe(14.422);
  const ring = ringOf((await featuresOf(page))[0]);
  const moved = await placeOf(page, ring[1]?.[0] ?? 0, ring[1]?.[1] ?? 0);
  expect(Math.abs(moved.x - (corner.x + 30))).toBeLessThan(1.5);
  await page.keyboard.press('Escape');
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '');
  expect(await drawn(page)).toEqual([0, 1, 2]);
});

test('a feature is moved whole, a line and a point are edited, and Delete deletes', async ({
  page,
}) => {
  await page.goto('./');
  await load(page, THREE);
  await editFeature(page, 0, 14.421, 50.081);
  // Dragged from its inside, all of it moves.
  const inside = await placeOf(page, 14.421, 50.081);
  await drag(page, inside, { x: inside.x + 60, y: inside.y - 40 });
  await expect.poll(async () => ringOf((await featuresOf(page))[0])[0]?.[0]).not.toBe(14.42);
  const ring = ringOf((await featuresOf(page))[0]);
  // By what the pointer moved, less the few pixels it takes before a
  // press counts as a drag, and every corner by the same.
  const first = await placeOf(page, ring[0]?.[0] ?? 0, ring[0]?.[1] ?? 0);
  const start = await placeOf(page, 14.42, 50.08);
  const by = { x: first.x - start.x, y: first.y - start.y };
  expect(Math.abs(by.x - 60)).toBeLessThan(8);
  expect(Math.abs(by.y + 40)).toBeLessThan(8);
  for (const [i, corner] of ringOf({ geometry: SQUARE }).entries()) {
    const was = await placeOf(page, corner[0] ?? 0, corner[1] ?? 0);
    const now = await placeOf(page, ring[i]?.[0] ?? 0, ring[i]?.[1] ?? 0);
    expect(Math.abs(now.x - was.x - by.x)).toBeLessThan(1.5);
    expect(Math.abs(now.y - was.y - by.y)).toBeLessThan(1.5);
  }

  // The line: its middle position, dragged.
  await editFeature(page, 1, 14.4245, 50.0805);
  const bend = await placeOf(page, 14.425, 50.081);
  await drag(page, bend, { x: bend.x, y: bend.y + 50 });
  await expect
    .poll(async () => ((await featuresOf(page))[1]?.geometry?.coordinates as number[][])[1]?.[1])
    .not.toBe(50.081);
  const line = (await featuresOf(page))[1]?.geometry?.coordinates as number[][];
  expect(line[0]).toEqual([14.424, 50.08]);
  expect(line[2]).toEqual([14.426, 50.08]);
  expect(line[1]?.[0]).toBeCloseTo(14.425, 4);

  // The point.
  await editFeature(page, 2, 14.423, 50.083);
  const dot = await placeOf(page, 14.423, 50.083);
  await drag(page, dot, { x: dot.x + 30, y: dot.y + 20 });
  await expect
    .poll(async () => ((await featuresOf(page))[2]?.geometry?.coordinates as number[])[0])
    .not.toBe(14.423);
  const point = (await featuresOf(page))[2]?.geometry?.coordinates as number[];
  const where = await placeOf(page, point[0] ?? 0, point[1] ?? 0);
  expect(Math.abs(where.x - dot.x - 30)).toBeLessThan(1.5);

  // Delete takes the selected feature out, and the button does.
  await page.keyboard.press('Delete');
  await expect(page.locator(title)).toHaveText('2 features');
  await editFeature(
    page,
    1,
    ((line[0]?.[0] ?? 0) + (line[1]?.[0] ?? 0)) / 2,
    ((line[0]?.[1] ?? 0) + (line[1]?.[1] ?? 0)) / 2,
  );
  await tool(page, 'Delete the feature').click();
  await expect(page.locator(title)).toHaveText('Polygon');
  expect(await drawn(page)).toEqual([0]);
  // Both come back, each in its row, with the geometry it had.
  await tool(page, 'Undo').click();
  await tool(page, 'Undo').click();
  await expect(page.locator(title)).toHaveText('3 features');
  const back = await featuresOf(page);
  expect(back[1]?.geometry?.coordinates).toEqual(line);
  expect(back[2]?.geometry?.coordinates).toEqual(point);
  // What undo put back is selected, so the Edit tool has it: the point.
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '2');
  expect(await drawn(page)).toEqual([0, 1]);
  await page.keyboard.press('Escape');
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '');
  expect(await drawn(page)).toEqual([0, 1, 2]);
});

test('a hole is cut into a polygon, and a polygon with a hole moves as one', async ({ page }) => {
  await page.goto('./');
  await load(page, JSON.stringify(SQUARE));
  await editFeature(page, 0, 14.4202, 50.0802);
  await tool(page, 'Cut a hole').click();
  await expect(mapCanvas(page)).toHaveAttribute('data-draw', 'polygon');
  const corners = [[14.4206, 50.0806], [14.4214, 50.0806], [14.4214, 50.0814], [14.4206, 50.0814]]; // prettier-ignore
  for (const [lng, lat] of corners) {
    const at = await placeOf(page, lng ?? 0, lat ?? 0);
    await page.mouse.click(at.x, at.y);
  }
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => ((await featuresOf(page))[0]?.geometry?.coordinates as number[][][]).length)
    .toBe(2);
  const rings = (await featuresOf(page))[0]?.geometry?.coordinates as number[][][];
  expect(rings[0]).toEqual(SQUARE.coordinates[0]);
  expect(rings[1]?.length).toBe(5);
  // The tool is the Edit tool again, with both rings as its parts.
  await expect(tool(page, 'Edit the selected feature')).toHaveAttribute('aria-pressed', 'true');
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '0');

  // Dragging the outer ring takes the hole with it.
  const edge = await placeOf(page, 14.4202, 50.0802);
  await page.mouse.click(edge.x, edge.y);
  await drag(page, edge, { x: edge.x + 50, y: edge.y });
  await expect
    .poll(
      async () => ((await featuresOf(page))[0]?.geometry?.coordinates as number[][][])[0]?.[0]?.[0],
    )
    .not.toBe(14.42);
  const after = (await featuresOf(page))[0]?.geometry?.coordinates as number[][][];
  const shift = (after[0]?.[0]?.[0] ?? 0) - 14.42;
  expect(shift).toBeGreaterThan(0);
  expect(Math.abs((after[1]?.[0]?.[0] ?? 0) - (rings[1]?.[0]?.[0] ?? 0) - shift)).toBeLessThan(
    2e-7,
  );
  // A hole started outside the polygon is not one.
  await tool(page, 'Cut a hole').click();
  const corner = await placeOf(page, after[0]?.[0]?.[0] ?? 0, after[0]?.[0]?.[1] ?? 0);
  const far = { x: corner.x - 110, y: corner.y - 200 };
  for (const [dx, dy] of [[0, 0], [30, 0], [30, 30]] as const) await page.mouse.click(far.x + dx, far.y + dy); // prettier-ignore
  await page.keyboard.press('Enter');
  await expect(page.locator('.maptools__hint')).toContainText('A hole starts inside');
  expect(((await featuresOf(page))[0]?.geometry?.coordinates as number[][][]).length).toBe(2);
});

test.describe('on a phone, with a finger', () => {
  test.use(AS_PHONE);

  /**
   * A tap that is meant to do something, repeated until it has. On a busy
   * machine Chromium's emulation now and then gives a button the touch and
   * not the click that follows one: one run in thirty, with twelve
   * browsers at once. A finger on a phone doesn't lose clicks that way.
   */
  async function tapUntil(tap: () => Promise<void>, done: () => Promise<boolean>): Promise<void> {
    await expect(async () => {
      if (!(await done())) await tap();
      await expect.poll(done, { timeout: 1500 }).toBe(true);
    }).toPass({ timeout: 15_000 });
  }
  const has = (page: Page, attribute: string, value: string) => async () =>
    (await mapCanvas(page).getAttribute(attribute)) === value;
  const titled = (page: Page, text: string) => async () =>
    (await page.locator(title).textContent()) === text;

  test('each kind of geometry is drawn by tapping', async ({ page }) => {
    await page.goto('./');
    await mapSettled(page);
    const p = await spot(page);
    const tap = (dx: number, dy: number) => page.touchscreen.tap(p(dx, dy).x, p(dx, dy).y);
    const pressed = (name: string, mode: string): Promise<void> =>
      tapUntil(() => tool(page, name).tap(), has(page, 'data-draw', mode));
    const finish = (text: string): Promise<void> =>
      tapUntil(() => tool(page, 'Finish the shape').tap(), titled(page, text));
    // The tools are a row under the bar, all of them on the screen.
    for (const name of ['Edit the selected feature', 'Draw a circle', 'Redo']) {
      await expect(tool(page, name)).toBeInViewport({ ratio: 1 });
    }

    await pressed('Draw a point', 'point');
    await expect(page.locator('.maptools__hint')).toHaveText('Tap the map to add a point.');
    await tap(-120, -40);
    await expect(page.locator(title)).toHaveText('Point');

    await pressed('Draw a line', 'linestring');
    await tap(-60, -40);
    await tap(-20, 0);
    await tap(20, -40);
    // No Enter on a phone: the check finishes it.
    await expect(page.locator('.maptools__hint')).toContainText('The check finishes the line');
    await finish('2 features');

    await pressed('Draw a polygon', 'polygon');
    await tap(60, -40);
    await tap(140, -40);
    await tap(140, 30);
    await tap(60, 30);
    await finish('3 features');

    await pressed('Draw a rectangle', 'rectangle');
    await tap(-150, 40);
    await tap(-90, 90);
    await expect(page.locator(title)).toHaveText('4 features');

    await pressed('Draw a circle', 'circle');
    await tap(0, 70);
    await tap(30, 70);
    await expect(page.locator(title)).toHaveText('5 features');

    const made = await featuresOf(page);
    expect(made.map((f) => f.geometry?.type)).toEqual([
      'Point',
      'LineString',
      'Polygon',
      'Polygon',
      'Polygon',
    ]);
    expect((made[1]?.geometry?.coordinates as number[][]).length).toBe(3);
    expect(ringOf(made[2]).length).toBe(5);
    expect(ringOf(made[3]).length).toBe(5);
    // Dragging the map with a tool in hand still moves the map, and draws nothing.
    await pressed('Draw a point', 'point');
    const view = await mapCanvas(page).getAttribute('data-view');
    await swipe(page, p(-100, 60), p(60, 20));
    await expect(mapCanvas(page)).not.toHaveAttribute('data-view', view ?? '');
    await expect(page.locator(title)).toHaveText('5 features');
    // Undo, by its button.
    await tapUntil(() => tool(page, 'Undo').tap(), titled(page, '4 features'));
  });

  test('a position is dragged and one is taken out, by touch', async ({ page }) => {
    await page.goto('./');
    await load(page, JSON.stringify(SQUARE));
    // The sheet out of the way: its summary still says what the document is.
    await page.locator('.panel__handle').tap();
    await drawn(page);
    await tapUntil(
      () => tool(page, 'Edit the selected feature').tap(),
      has(page, 'data-draw', 'select'),
    );
    const inside = await placeOf(page, 14.421, 50.081);
    await tapUntil(() => page.touchscreen.tap(inside.x, inside.y), has(page, 'data-hidden', '0'));
    await mapSettled(page);
    const view = await mapCanvas(page).getAttribute('data-view');
    const corner = await placeOf(page, 14.422, 50.082);
    // Up and to the left: the corner is near the right edge of the screen.
    await swipe(page, corner, { x: corner.x - 40, y: corner.y - 30 });
    await expect.poll(async () => ringOf((await featuresOf(page))[0])[2]?.[0]).not.toBe(14.422);
    const ring = ringOf((await featuresOf(page))[0]);
    const now = await placeOf(page, ring[2]?.[0] ?? 0, ring[2]?.[1] ?? 0);
    // A touch made in the page lands a pixel or two further off than a real
    // one (see below).
    const near = engine(page) === 'chromium' ? 2.5 : 4;
    expect(Math.abs(now.x - corner.x + 40)).toBeLessThan(near);
    expect(Math.abs(now.y - corner.y + 30)).toBeLessThan(near);
    // The map didn't move under the finger, not even for the first pixels.
    // Only a real touch can show that: a browser gives a touch to the tool
    // or to the map, and the events made in the page reach both. The pixels
    // the map moves there before the tool has the drag are what `near`
    // above allows for.
    expect(ring[0]).toEqual([14.42, 50.08]);
    if (engine(page) === 'chromium') {
      expect(await mapCanvas(page).getAttribute('data-view')).toBe(view);
    }

    const out = tool(page, 'Take out a position');
    await tapUntil(
      () => out.tap(),
      async () => (await out.getAttribute('aria-pressed')) === 'true',
    );
    await page.touchscreen.tap(now.x, now.y);
    await expect.poll(async () => ringOf((await featuresOf(page))[0]).length).toBe(4);
    await tapUntil(() => tool(page, 'Delete the feature').tap(), titled(page, 'Nothing here yet'));
    await tapUntil(() => tool(page, 'Undo').tap(), titled(page, 'Polygon'));
  });
});

test('the GeoJSON editor and the document follow each other', async ({ page }) => {
  await page.goto('./');
  await mapSettled(page);
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  // Typed text becomes the document, the map and the string.
  await editorBox(page).fill(JSON.stringify(SQUARE));
  await expect(page.locator(title)).toHaveText('Polygon');
  expect(await drawn(page)).toEqual([0]);
  const revision = await page.locator('.mapview').getAttribute('data-revision');

  // Text that isn't JSON: the place is marked, and the map keeps what it had.
  await editorBox(page).fill('{"type": "Point",\n  "coordinates": [14.42, 50.08}');
  await expect(page.locator('#problem')).toContainText('Not valid JSON');
  await expect(page.locator('.editor .cm-bad')).toHaveText('}');
  await expect(page.locator('.editor .cm-bad-line')).toContainText('"coordinates"');
  await expect(page.locator('.editor')).toHaveAttribute('data-invalid', 'true');
  await expect(page.locator(title)).toHaveText('Polygon');
  await expect(page.locator('.mapview')).toHaveAttribute('data-revision', revision ?? '');
  expect(await drawn(page)).toEqual([0]);
  // JSON that isn't GeoJSON says what is wrong with it, and marks nothing.
  await editorBox(page).fill('{"type": "Point", "coordinates": ["north", 50.08]}');
  await expect(page.locator('#problem')).toContainText('"north", not a number');
  await expect(page.locator('.editor .cm-bad')).toHaveCount(0);
  // Fixed: the problem goes, and the document is the new one.
  await editorBox(page).fill('{"type": "Point", "coordinates": [14.42, 50.08]}');
  await expect(page.locator(title)).toHaveText('Point');
  await expect(page.locator('#problem')).toHaveCount(0);
  await expect(page.locator('.editor')).not.toHaveAttribute('data-invalid', 'true');

  // The other way: a feature drawn on the map is in the text.
  const p = await spot(page);
  await use(page, 'Draw a line', 'linestring');
  await page.mouse.click(p(-100, -200).x, p(-100, -200).y);
  await page.mouse.click(p(0, -150).x, p(0, -150).y);
  await page.keyboard.press('Enter');
  await expect(page.locator(title)).toHaveText('2 features');
  await expect.poll(() => editorText(page)).toContain('"LineString"');
  const text = JSON.parse(await editorText(page)) as { features: TestFeature[] };
  expect(text.features.map((f) => f.geometry?.type)).toEqual(['Point', 'LineString']);
  expect(text.features).toEqual(await featuresOf(page));
  // Undo takes it out of the text again, and what is typed next is read.
  await tool(page, 'Undo').click();
  await expect
    .poll(async () => JSON.parse(await editorText(page)) as unknown)
    .toEqual({
      type: 'Point',
      coordinates: [14.42, 50.08],
    });
  await tool(page, 'Draw a line').click();
  await editorBox(page).click();
  await page.keyboard.press('Control+End');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
  await page.keyboard.type('1]}');
  await expect
    .poll(async () => (await featuresOf(page))[0]?.geometry?.coordinates)
    .toEqual([14.42, 50.081]);
  // The editor's own undo is the text's: Ctrl+Z in it takes back what was
  // just typed, and the document follows the text.
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => (await featuresOf(page))[0]?.geometry?.coordinates)
    .toEqual([14.42, 50.08]);
});

test('the table: rows, a cell edited, a property added, a feature deleted', async ({ page }) => {
  await page.goto('./');
  const text = JSON.stringify({
    type: 'FeatureCollection',
    features: [
      { type: 'Feature', properties: { name: 'square', floors: 3 }, geometry: SQUARE },
      { type: 'Feature', properties: { name: 'line', open: true }, geometry: LINE },
      { type: 'Feature', properties: { name: 'dot', tags: ['a', 'b'] }, geometry: POINT },
    ],
  });
  await load(page, text);
  await page.getByRole('tab', { name: 'Table' }).click();
  const cell = (row: number, key: string): Locator =>
    page.locator(`.trow[data-row="${row}"]`).getByRole('button', { name: new RegExp(`^${key} of feature ${row + 1}:`) }); // prettier-ignore
  await expect(page.locator('#table-label')).toHaveText('3 features, 4 properties');
  await expect(page.locator('.trow--head')).toContainText('name');
  await expect(cell(0, 'name')).toHaveText('square');
  await expect(cell(0, 'floors')).toHaveText('3');
  await expect(cell(1, 'open')).toHaveText('true');
  await expect(cell(2, 'tags')).toHaveText('["a","b"]');
  await expect(cell(1, 'floors')).toHaveText('');

  // A cell: what is typed says what it is.
  await cell(0, 'name').click();
  const input = page.locator('.tcell__input');
  await expect(input).toHaveValue('square');
  await input.fill('Old Town Hall');
  await input.press('Enter');
  await expect(cell(0, 'name')).toHaveText('Old Town Hall');
  await cell(1, 'floors').click();
  await input.fill('12.5');
  await input.press('Enter');
  await cell(2, 'open').click();
  await input.fill('false');
  await input.press('Tab');
  await expect(cell(2, 'open')).toHaveText('false');
  let features = await featuresOf(page);
  expect(features[0]?.properties).toEqual({ name: 'Old Town Hall', floors: 3 });
  expect(features[1]?.properties).toEqual({ name: 'line', open: true, floors: 12.5 });
  expect(features[2]?.properties).toEqual({ name: 'dot', tags: ['a', 'b'], open: false });
  // The row whose cell was edited is the selected feature, on the map too.
  await expect(page.locator('.trow[data-row="2"]')).toHaveAttribute('data-selected', 'true');
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '2');

  // JSON that isn't: said under the table, and nothing changes.
  await cell(2, 'tags').click();
  await expect(input).toHaveValue('["a","b"]');
  await input.fill('["a", ');
  await input.press('Enter');
  await expect(page.locator('[data-table-error]')).toContainText("starts like a list and isn't valid JSON"); // prettier-ignore
  await input.press('Escape');
  await expect(page.locator('[data-table-error]')).toHaveCount(0);
  await expect(cell(2, 'tags')).toHaveText('["a","b"]');
  // An empty cell takes the property off the feature.
  await cell(0, 'floors').click();
  await input.fill('');
  await input.press('Enter');
  await expect.poll(async () => (await featuresOf(page))[0]?.properties).toEqual({ name: 'Old Town Hall' }); // prettier-ignore

  // A new property: its name, then straight into the selected feature's cell.
  await page.getByRole('button', { name: 'Property' }).click();
  await page.getByLabel('Name of the new property').fill('height');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(input).toBeFocused();
  await input.fill('"21"');
  await input.press('Enter');
  await expect.poll(async () => (await featuresOf(page))[0]?.properties.height).toBe('21');
  await expect(page.locator('#table-label')).toHaveText('3 features, 5 properties');
  // Text that looks like a number shows its quotes when it is edited again.
  await cell(0, 'height').click();
  await expect(input).toHaveValue('"21"');
  await input.press('Escape');

  // The columns can be left out, and sorted by.
  await page.locator('.picker summary').click();
  await page.getByRole('checkbox', { name: /^tags/ }).uncheck();
  await expect(page.locator('#table-label')).toHaveText('3 features, 5 properties, 4 shown');
  await expect(page.locator('.trow--head')).not.toContainText('tags');
  await page.locator('.picker summary').click();
  await page.locator('.tcell--head', { hasText: 'name' }).click();
  await expect(page.locator('.grid__space .trow').first()).toHaveAttribute('data-row', '2');
  await page.locator('.tcell--head', { hasText: 'name' }).click();
  await expect(page.locator('.grid__space .trow').first()).toHaveAttribute('data-row', '0');
  await page.locator('.tcell--head', { hasText: 'name' }).click();
  await expect(page.locator('.grid__space .trow').nth(1)).toHaveAttribute('data-row', '1');

  // A feature picked on the map is the row picked here, and the other way:
  // a row picked here takes the map to its feature.
  const on = await placeOf(page, 14.4245, 50.0805);
  await page.mouse.click(on.x, on.y);
  await expect(page.locator('.trow[data-row="1"]')).toHaveAttribute('data-selected', 'true');
  const view = await mapCanvas(page).getAttribute('data-view');
  await page.getByRole('button', { name: 'Feature 1 Polygon' }).click();
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '0');
  await expect(mapCanvas(page)).not.toHaveAttribute('data-view', view ?? '');
  await page.getByRole('button', { name: 'Feature 2 LineString' }).click();
  await expect(mapCanvas(page)).toHaveAttribute('data-selected', '1');
  // Delete takes the selected feature out, everywhere.
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(page.locator('#table-label')).toHaveText('2 features, 4 properties, 3 shown');
  await expect(page.locator(title)).toHaveText('2 features');
  features = await featuresOf(page);
  expect(features.map((f) => f.properties.name)).toEqual(['Old Town Hall', 'dot']);
  // Its row is gone from the map too: two features are left to draw.
  expect((await drawn(page)).every((row) => row < 2)).toBe(true);
  // Every one of those was a step of undo. The last two, back.
  await page.locator('.summary').click();
  await page.keyboard.press('Control+z');
  await expect(page.locator('#table-label')).toHaveText('3 features, 5 properties, 4 shown');
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await featuresOf(page))[0]?.properties.height).toBeUndefined();
  // The other tabs have what the table did.
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(() => editorText(page)).toContain('"name": "Old Town Hall"');
});

test('the table of a big document has only the rows on screen, and edits one in place', async ({
  page,
}) => {
  test.slow();
  await page.goto('./');
  const text = collection({ bytes: 4e6 });
  const features = text.split('\n').length - 3;
  await pick(page, 'mixed-4mb.geojson', text);
  await expect(page.locator('.summary__big')).toContainText('characters', { timeout: 60_000 });
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page.locator('#table-label')).toHaveText(
    `${features.toLocaleString('en-US')} features, 3 properties`,
  );
  await expect(page.locator('.trow[data-row="0"]')).toContainText('Aster 0');
  expect(await page.locator('.grid__space .trow').count()).toBeLessThan(40);
  // Far down, the rows are those of the place.
  await page.locator('.grid').evaluate((el) => (el.scrollTop = el.scrollHeight / 2));
  const middle = page.locator('.grid__space .trow').nth(6);
  // The rows follow the scroll a frame later, and their cells after that.
  await expect
    .poll(async () => Number(await middle.getAttribute('data-row')))
    .toBeGreaterThan(features / 3);
  await expect(middle).toContainText(/[A-Z][a-z]+ \d+/);
  const row = Number(await middle.getAttribute('data-row'));
  await middle.getByRole('button', { name: /^name of feature/ }).click();
  await page.locator('.tcell__input').fill('renamed');
  await page.locator('.tcell__input').press('Enter');
  await expect(page.locator(`.trow[data-row="${row}"]`)).toContainText('renamed');
  // A property is no news for the map: the tiles are not asked for again.
  await expect(page.locator('.mapview__busy')).toHaveCount(0);
  // Sorted by a number, largest first: the order is the worker's.
  await page.locator('.grid').evaluate((el) => (el.scrollTop = 0));
  await page.locator('.tcell--head', { hasText: 'value' }).click();
  await page.locator('.tcell--head', { hasText: 'value' }).click();
  await expect(page.locator('.tcell--head', { hasText: 'value' })).toHaveAttribute('data-sort', 'descending'); // prettier-ignore
  await expect(page.locator('.grid__space .trow').first().locator('.tcell--number').last()).toHaveText('1000', { timeout: 30_000 }); // prettier-ignore
  // Rows that have just arrived are under the same names as the first ones.
  const at = await tableAt(page);
  expect(at.rows.length).toBeGreaterThan(5);
  expect(at.rows.every((row) => String(row) === String(at.head))).toBe(true);
});

/** Where the table's columns are: the head's and each row's, as left edge and width. */
const tableAt = (page: Page) =>
  page.locator('.grid').evaluate((el) => {
    const half = (v: number): number => Math.round(v * 2) / 2;
    const cells = (row: Element): number[][] =>
      [...row.querySelectorAll('.tcell')].map((c) => {
        const r = c.getBoundingClientRect();
        return [half(r.left), half(r.width)];
      });
    const row = el.querySelector('.trow--head');
    const head = row ? cells(row) : [];
    const numbers = row?.querySelector('.tcell--n')?.getBoundingClientRect();
    return {
      head,
      rows: [...el.querySelectorAll('.grid__space .trow')].map(cells),
      /** How wide each column is, the numbers left out. */
      widths: head.slice(1).map((c) => c[1] ?? 0),
      /** Where the numbers begin, and where they end and the columns begin. */
      start: half(numbers?.left ?? 0),
      edge: half(numbers?.right ?? 0),
      left: el.scrollLeft,
      max: el.scrollWidth - el.clientWidth,
      /** A scrollbar that takes room says there is more sideways, and nothing else does. */
      bar: el.getBoundingClientRect().height - el.clientHeight > 4,
    };
  });

/**
 * The table has come to rest, with every cell under its name, a column's
 * edge at the numbers and no column half under them.
 */
async function tableRests(page: Page): Promise<Awaited<ReturnType<typeof tableAt>>> {
  let at = await tableAt(page);
  await expect(async () => {
    const before = await tableAt(page);
    await page.waitForTimeout(120);
    at = await tableAt(page);
    expect(at.left).toBe(before.left);
    const columns = at.head.slice(1) as [number, number][];
    expect(columns.some(([left]) => Math.abs(left - at.edge) <= 1)).toBe(true);
    for (const [left, width] of columns) {
      expect(left >= at.edge - 1 || left + width <= at.edge + 1).toBe(true);
    }
    expect(at.rows.length).toBeGreaterThan(0);
    for (const row of at.rows) expect(row).toEqual(at.head);
  }).toPass({ timeout: 10_000 });
  return at;
}

const STATIONS = JSON.stringify({
  type: 'FeatureCollection',
  features: Array.from({ length: 30 }, (_, i) => ({
    type: 'Feature',
    properties: {
      name: `Station ${i}`,
      a_property_with_a_very_long_name_indeed: i,
      description: `A description that goes on for much longer than a cell is wide, of feature ${i}`,
      operator: 'Dopravní podnik',
      open: i % 2 === 0,
      lines: ['A', 'B'],
      height: 200 + i,
    },
    geometry: { type: 'Point', coordinates: [14.4 + i * 0.001, 50.08] },
  })),
});

test('the table in a narrow panel: cells under their names, and no column half under the numbers', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('./');
  await load(page, STATIONS);
  await page.getByRole('tab', { name: 'Table' }).click();
  const scroll = (left: number | 'end'): Promise<void> =>
    page
      .locator('.grid')
      .evaluate((el, to) => void (el.scrollLeft = to === 'end' ? el.scrollWidth : to), left);
  await expect(page.locator('.trow[data-row="5"]')).toContainText('Station 5');
  let at = await tableRests(page);
  expect(at.left).toBe(0);
  // A column is as wide as what is in it, between a least and a most.
  const widths = at.widths;
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(88);
  expect(Math.max(...widths)).toBeLessThanOrEqual(256);
  expect(new Set(widths).size).toBeGreaterThan(2);
  // What doesn't fit is cut, and all of it is in the title.
  const long = page.locator('.trow[data-row="3"]').getByRole('button', { name: /^description of/ });
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await expect(long).toHaveAttribute('title', /^A description that goes on .* of feature 3$/);
  const name = page.locator('.tcell--head', { hasText: 'a_property_with' });
  await expect(name).toHaveAttribute('title', 'Sort by a_property_with_a_very_long_name_indeed');
  // More columns than fit: the edge says so, unless a scrollbar does.
  if (at.bar) await expect(page.locator('.gridbox')).not.toHaveAttribute('data-right');
  else await expect(page.locator('.gridbox')).toHaveAttribute('data-right', '2');
  await expect(page.locator('.gridbox')).not.toHaveAttribute('data-left');

  // A cell that is edited leaves the columns as wide as they were.
  await page
    .locator('.trow[data-row="3"]')
    .getByRole('button', { name: /^operator of/ })
    .click();
  const input = page.locator('.tcell__input');
  await expect(input).toBeFocused();
  expect((await tableRests(page)).widths).toEqual(widths);
  // Scrolled sideways with the cell open, to the middle of a column: the
  // table comes to rest at a column's edge. It used to stay where it was
  // put, with the end of a name over cells whose text was under the numbers.
  await scroll((widths[0] ?? 0) + 40);
  at = await tableRests(page);
  expect(at.left).toBeGreaterThan(0);
  await expect(page.locator('.gridbox')).toHaveAttribute('data-left', '1');
  // The numbers stay, and nothing shows through them, in either theme.
  for (const theme of ['Switch to the dark theme', 'Switch to the light theme']) {
    const solid = await page.locator('.tcell--n').evaluateAll((cells, start) =>
      cells.every((c) => {
        const alpha = /^rgba\(.*, ([\d.]+)\)$/.exec(getComputedStyle(c).backgroundColor)?.[1];
        return Math.abs(c.getBoundingClientRect().left - start) < 1 && (alpha ?? '1') === '1';
      }),
    at.start); // prettier-ignore
    expect(solid).toBe(true);
    await page.getByRole('button', { name: theme }).click();
  }
  // To the end: the last column is whole too, and nothing is left to say.
  await scroll('end');
  at = await tableRests(page);
  expect(at.left).toBe(at.max);
  await expect(page.locator('.gridbox')).not.toHaveAttribute('data-right');
  await scroll(0);
  await tableRests(page);

  // A longer value makes its column wider, and never past the most.
  await page
    .locator('.trow[data-row="3"]')
    .getByRole('button', { name: /^operator of/ })
    .click();
  await input.fill('Dopravní podnik hlavního města Prahy, akciová společnost');
  await input.press('Enter');
  // The operator is the fourth column.
  await expect.poll(async () => (await tableAt(page)).widths[3]).toBeGreaterThan(widths[3] ?? 0);
  expect((await tableRests(page)).widths[3]).toBeLessThanOrEqual(256);
  // Fewer columns, another order, a wider panel: still under their names.
  await page.locator('.picker summary').click();
  await page.getByRole('checkbox', { name: /^description/ }).uncheck();
  await page.locator('.picker summary').click();
  await scroll(120);
  await tableRests(page);
  await page.locator('.tcell--head', { hasText: 'height' }).click();
  await page.locator('.tcell--head', { hasText: 'height' }).click();
  await expect(page.locator('.grid__space .trow').first()).toHaveAttribute('data-row', '29');
  await tableRests(page);
  await page.getByRole('button', { name: 'Make the panel wide' }).click();
  await expect.poll(async () => (await page.locator('.grid').boundingBox())?.width).toBeGreaterThan(600); // prettier-ignore
  await tableRests(page);
  await scroll('end');
  await tableRests(page);
  await page.getByRole('button', { name: 'Make the panel narrow again' }).click();
  await expect.poll(async () => (await page.locator('.grid').boundingBox())?.width).toBeLessThan(400); // prettier-ignore
  await tableRests(page);

  // Another document starts at its first column.
  await scroll(300);
  await tableRests(page);
  await pick(page, 'lakes.geojson', await fixture('ne_110m_lakes.geojson'));
  await expect(page.locator('#table-label')).toContainText('24 features');
  await expect(page.locator('.trow[data-row="5"]')).toContainText('Lake');
  expect((await tableRests(page)).left).toBe(0);
});

test.describe('the table on a phone', () => {
  test.use({ viewport: { width: 375, height: 667 }, hasTouch: true, isMobile: true });

  /** The lakes, in the table. */
  async function lakes(page: Page): Promise<void> {
    await page.goto('./');
    await pick(page, 'lakes.geojson', await fixture('ne_110m_lakes.geojson'));
    await expect(page.locator(title)).toHaveText('24 features');
    await page.getByRole('tab', { name: 'Table' }).click();
    await expect(page.locator('.trow[data-row="5"]')).toContainText('Lake');
  }

  test('it has the sheet to itself, and room for more than one column', async ({ page }) => {
    await lakes(page);
    // The facts about the file are in the other tabs: here they'd take half the sheet.
    await expect(page.locator('.facts')).toBeHidden();
    expect((await page.locator('.grid').boundingBox())?.height).toBeGreaterThan(300);
    const at = await tableRests(page);
    expect(at.left).toBe(0);
    // Two columns and the start of a third fit beside the numbers.
    const shown = at.head.slice(1).filter(([left]) => (left ?? 0) < 375 - 16);
    expect(shown.length).toBeGreaterThanOrEqual(3);
    // The facts are back in the tab beside it.
    await page.getByRole('tab', { name: 'geotini' }).click();
    await expect(page.locator('.facts')).toBeVisible();
  });

  test('a finger moves it a column at a time', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the finger is the DevTools protocol, and only Chromium has it'); // prettier-ignore
    await lakes(page);
    // The sheet is on its way up to full height for a moment.
    let box = await page.locator('.grid').boundingBox();
    await expect(async () => {
      const before = box;
      await page.waitForTimeout(100);
      box = await page.locator('.grid').boundingBox();
      expect(box).toEqual(before);
    }).toPass();
    if (!box) throw new Error('no table');
    const y = box.y + box.height / 2;
    // A slow finger: 60 ms between its moves. Lifted while it still moves
    // fast (20 ms and under, 6 times of 6), headless Chromium never ends a
    // scroll that began with touches from the protocol: no `scrollend`
    // comes, and the table stays where the finger let go. At 40 ms and
    // over, or lifted after a rest, it ended and came to rest every time.
    await swipe(page, { x: box.x + 250, y }, { x: box.x + 120, y }, 720);
    const at = await tableRests(page);
    expect(at.left).toBeGreaterThan(0);
    // And down: the rows move, and the columns stay where they came to rest.
    await swipe(page, { x: box.x + 200, y: y + 100 }, { x: box.x + 200, y: y - 100 }, 720);
    await expect.poll(async () => page.locator('.grid').evaluate((el) => el.scrollTop)).toBeGreaterThan(50); // prettier-ignore
    expect((await tableRests(page)).left).toBe(at.left);
  });
});

test('an edit of a 10 MB document is on the map at once, and the tiler builds nothing again', async ({
  page,
}) => {
  test.slow();
  await page.goto('./');
  const text = collection({ bytes: 10e6 });
  await pick(page, 'mixed-10mb.geojson', text);
  await expect(page.locator('.summary__big')).toContainText('characters', { timeout: 60_000 });
  await drawn(page, 60_000);
  // Feature 7 of the generated file is a line of twelve positions.
  const made = [];
  for (const f of generated('mixed', 1)) {
    made.push(f);
    if (made.length > 6) break;
  }
  const line = (made[6] as TestFeature).geometry?.coordinates as number[][];
  await page.locator('[data-row="6"] .row__main').click();
  await mapSettled(page);
  await use(page, 'Edit the selected feature', 'select');
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '6');
  await mapSettled(page);
  await page.evaluate(() => {
    const seen = { longest: 0 };
    (window as unknown as { __seen: typeof seen }).__seen = seen;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.longest = Math.max(seen.longest, entry.duration);
    }).observe({ type: 'longtask' });
  });
  // Three times there and back, and the quickest counts: the other
  // tests run next to this one, and any of them can take the processor
  // for a moment.
  type Timed = { edit?: number; editWorker?: number; editDrawn?: number; tiler?: number };
  let from = await placeOf(page, line[5]?.[0] ?? 0, line[5]?.[1] ?? 0);
  let seen: Timed & { longest: number } = { longest: 0 };
  for (let i = 0; i < 3; i++) {
    const to = { x: from.x + (i % 2 ? -30 : 30), y: from.y + (i % 2 ? 24 : -24) };
    await page.evaluate(() => {
      delete (window as unknown as { __timings: Timed }).__timings.editDrawn;
    });
    await drag(page, from, to);
    await page.waitForFunction(
      () => (window as unknown as { __timings: Timed }).__timings.editDrawn,
      null,
      { timeout: 30_000 },
    );
    const one = await page.evaluate(() => {
      const w = window as unknown as { __seen: { longest: number }; __timings: Timed };
      return { ...w.__seen, ...w.__timings };
    });
    if (i === 0 || (one.edit ?? Infinity) < (seen.edit ?? Infinity)) seen = one;
    await mapSettled(page);
    from = to;
  }
  console.log(
    `10 MB: an edit in the panel after ${Math.round(seen.edit ?? 0)} ms (${(seen.editWorker ?? 0).toFixed(1)} ms in the data worker, ${(seen.tiler ?? 0).toFixed(1)} ms in the tiler), on the map from its tiles after ${Math.round(seen.editDrawn ?? 0)} ms, longest task ${Math.round(seen.longest)} ms`,
  );
  const now = ((await featuresOf(page))[6]?.geometry?.coordinates as number[][])[5];
  expect(now).not.toEqual(line[5]);
  expect(((await featuresOf(page))[6]?.geometry?.coordinates as number[][])[4]).toEqual(line[4]);
  // The panel has it within the budget, and the tiler patched: building
  // its index again for this file takes a good 50 ms.
  expect(seen.edit ?? Infinity).toBeLessThan(300);
  expect(seen.tiler ?? Infinity).toBeLessThan(20);
  // A machine without a GPU draws a frame of tiles in software, which is
  // a long task of its own. With one, nothing is over 50 ms.
  expect(seen.longest).toBeLessThanOrEqual(process.env.CI ? 250 : 50);
  // The sizes followed without a count of the whole document.
  await expect(page.locator('.summary__big')).toContainText('characters');
  await expect(page.locator('.summary__big--wait')).toHaveCount(0);
  // Let go, and the feature is in the tiles as it is now.
  await page.keyboard.press('Escape');
  await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '');
  await expect(mapCanvas(page)).toHaveAttribute('data-pending', '0');
});
