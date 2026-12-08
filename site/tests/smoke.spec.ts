import { expect, test } from '@playwright/test';
import {
  BUILDING,
  BUILDING_STRING,
  SIZES,
  editorBox,
  editorText,
  failOnErrors,
  mapCanvas,
  mapSettled,
  stubBasemap,
} from './helpers.ts';

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
});

test('the panel works before the map has loaded', async ({ page }) => {
  // Hold the map chunk back: the panel must not depend on it.
  let release = (): void => undefined;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/assets\/engine-.*\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('./');
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  await expect(page.locator('.summary__title')).toHaveText('Polygon');
  await expect(page.locator('.mapview')).toHaveAttribute('data-state', 'loading');
  release();
  await mapSettled(page);
});

test('GeoJSON pasted in becomes a geotini string, and back', async ({ page }) => {
  await page.goto('./');
  await expect(page.locator('.summary__title')).toHaveText('Nothing here yet');

  // The empty box takes either format.
  await page.getByLabel('geotini string').fill(JSON.stringify(BUILDING));
  await expect(page.getByLabel('geotini string')).toHaveValue(BUILDING_STRING);
  await expect(page.locator('.summary__title')).toHaveText('Polygon');
  await expect(page.locator('.summary__big')).toContainText('22');
  await expect(page.locator('.summary')).toContainText('13% of 165 as GeoJSON');

  // The other tab has the GeoJSON, and editing it changes the string.
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(() => editorText(page)).toBe(JSON.stringify(BUILDING));
  await editorBox(page).fill('{"type":"Point","coordinates":[13.40495,52.52001]}');
  await expect(page.locator('.summary__title')).toHaveText('Point');
  await page.getByRole('tab', { name: 'geotini' }).click();
  const point = await page.getByLabel('geotini string').inputValue();
  expect(point).toMatch(/^[A-Za-z0-9_-]{9,11}$/);

  // A string decodes to the same GeoJSON it came from.
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  await page.getByRole('tab', { name: 'GeoJSON' }).click();
  await expect.poll(async () => JSON.parse(await editorText(page)) as unknown).toEqual(BUILDING);

  await mapSettled(page);
  // The map went to the building in Prague.
  const view = (await mapCanvas(page).getAttribute('data-view'))?.split(',').map(Number);
  expect(view?.[0]).toBeCloseTo(14.4227, 3);
  expect(view?.[1]).toBeCloseTo(50.0857, 3);
});

test('a refused string shows its code and leaves the document alone', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('geotini string').fill(BUILDING_STRING);
  await expect(page.locator('.summary__title')).toHaveText('Polygon');

  await page.getByLabel('geotini string').fill(BUILDING_STRING.slice(0, 10));
  await expect(page.getByRole('alert')).toContainText('TRUNCATED');
  await expect(page.getByLabel('geotini string')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('.summary__title')).toHaveText('Polygon');

  await page.getByLabel('geotini string').fill('U6-Egwyp*YOSOLEubRTJXU');
  await expect(page.getByRole('alert')).toContainText('BAD_CHARACTER');

  await page.getByLabel('geotini string').fill('');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.summary__title')).toHaveText('Nothing here yet');
});

test('several strings make several geometries', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('geotini string').fill(`${BUILDING_STRING}\nDZqSC6hPP`);
  await expect(page.locator('.summary__title')).toHaveText('2 geometries');
  await expect(page.getByLabel('One string per line')).toBeVisible();
  await page.getByLabel('One string per line').fill(`${BUILDING_STRING}\nDZqSC6hP`);
  await expect(page.getByRole('alert')).toContainText('Line 2');
});

test('GeoJSON typed into the string box carries on in its own tab', async ({ page }) => {
  await page.goto('./');
  await page.getByLabel('geotini string').click();
  await page.keyboard.type('{"type":"Point","coordinates":[13.40495,52.52001]}');
  await expect(page.getByRole('tab', { name: 'GeoJSON' })).toHaveAttribute('aria-selected', 'true');
  // The tab's editor is a chunk that arrives while the keys are still
  // coming: none of them is lost on the way from the plain box to it.
  await expect
    .poll(() => editorText(page))
    .toBe('{"type":"Point","coordinates":[13.40495,52.52001]}');
  await expect(page.locator('.summary__title')).toHaveText('Point');
  // The editor has the name the tab has.
  await expect(page.getByRole('textbox', { name: 'GeoJSON' })).toBeVisible();
  // The keyboard reaches the tabs and moves between them.
  await page.getByRole('tab', { name: 'GeoJSON' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'geotini' })).toBeFocused();
  await expect(page.getByLabel('geotini string')).toHaveValue(/^[A-Za-z0-9_-]{9,11}$/);
});

test('an example loads, and the theme switches and is remembered', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('./');
  await page.getByRole('button', { name: 'Polygon with a hole' }).click();
  await expect(page.locator('.summary__title')).toHaveText('Polygon');
  await expect(page.getByLabel('geotini string')).not.toHaveValue('');

  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Switch to the dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await mapSettled(page);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

for (const [name, size] of Object.entries(SIZES)) {
  test(`nothing overflows at ${name} size`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('./');
    await page.getByRole('button', { name: 'Track with elevation' }).click();
    await mapSettled(page);
    const overflow = await page.evaluate(() => {
      const out: string[] = [];
      const w = document.documentElement.clientWidth;
      const h = document.documentElement.clientHeight;
      if (document.documentElement.scrollWidth > w) out.push('the page scrolls sideways');
      if (document.documentElement.scrollHeight > h) out.push('the page scrolls down');
      for (const sel of ['.bar', '.panel', '.mapview', '.tabs', '.summary']) {
        const r = document.querySelector(sel)?.getBoundingClientRect();
        if (!r) out.push(`${sel} is missing`);
        else if (r.left < 0 || r.right > w + 0.5) out.push(`${sel} is wider than the screen`);
      }
      return out;
    });
    expect(overflow).toEqual([]);
  });
}
