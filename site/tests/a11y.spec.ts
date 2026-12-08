// Accessibility: axe-core on every main state of the page, in both themes,
// with nothing serious or critical allowed. Then what axe can't see: the
// whole page used with the keyboard alone, the focus drawn and kept inside
// the dialog, and motion turned off when the system asks for that.
//
// The desktop projects run this at their own size, and the phone projects
// with a phone's screen and touch, where the panel is a sheet.

import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { BUILDING_STRING, fixture, mapSettled, perFeature, pick, stubBasemap } from './helpers.ts';

const THEMES = ['light', 'dark'] as const;

// Firefox's page crashes while axe goes through CodeMirror's own elements:
// every time with text that isn't JSON in it, about one time in three
// otherwise, and never with those elements left out. Which rule does it
// wasn't found (not the contrast one). So in Firefox the editor's states are
// checked around the editor, and its inside in Chromium and WebKit.
const EDITOR = '.cm-editor';

/** Fails with what axe found, if any of it is serious or critical. */
async function check(page: Page, without?: string): Promise<void> {
  const axe = new AxeBuilder({ page });
  const { violations } = await (without ? axe.exclude(without) : axe).analyze();
  const bad = violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map(
      (v) =>
        `${v.id} (${v.impact}): ${v.help}\n${v.nodes
          .map(
            (n) => `    ${n.target.join(' ')}\n      ${n.failureSummary?.replace(/\n\s*/g, ' ')}`,
          )
          .join('\n')}`,
    );
  expect(bad, bad.join('\n\n')).toEqual([]);
}

const phone = (page: Page): boolean => (page.viewportSize()?.width ?? 1280) < 720;

/** The page with the README's building in it, and the panel's tools loaded. */
async function building(page: Page): Promise<void> {
  await page.goto(`./#g=${BUILDING_STRING}`);
  await expect(page.locator('.summary__title')).toHaveText('Polygon');
  await expect(page.locator('[data-fold="sizes"]')).toBeVisible();
  await mapSettled(page);
}

/** The lakes of the fixtures: 24 features with properties. */
async function lakes(page: Page): Promise<void> {
  await page.goto('./');
  await pick(page, 'ne_110m_lakes.geojson', await fixture('ne_110m_lakes.geojson'));
  await expect(page.locator('.summary__title')).toHaveText('24 features');
  await expect(page.locator('[data-fold="sizes"]')).toBeVisible();
  await mapSettled(page);
}

for (const theme of THEMES) {
  test.describe(`axe, ${theme}`, () => {
    test.use({ colorScheme: theme });
    test.beforeEach(async ({ page }) => {
      await stubBasemap(page);
      await perFeature(page);
    });

    test('the empty page', async ({ page }) => {
      await page.goto('./');
      await mapSettled(page);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await check(page);
    });

    test('a geometry, with its options, sizes and binary value open', async ({ page }) => {
      await building(page);
      for (const fold of ['limits', 'binary']) {
        const summary = page.locator(`[data-fold="${fold}"] > summary`);
        await summary.scrollIntoViewIfNeeded();
        await summary.click();
      }
      await expect(page.locator('[data-form="hex"]')).toBeVisible();
      await check(page);
    });

    test('a string that is refused, with its place marked', async ({ page }) => {
      await page.goto('./');
      await page.getByLabel('geotini string').fill('U6-Egwyp*YOSOLEubRTJXU');
      await expect(page.locator('#problem .message__code')).toHaveText('BAD_CHARACTER');
      await check(page);
    });

    test('a file as a list of strings, one of them selected and shown whole', async ({ page }) => {
      await lakes(page);
      await page.getByRole('button', { name: 'List', exact: true }).click();
      const row = page.locator('[data-row="2"]');
      await row.click();
      await expect(row).toHaveAttribute('data-selected', 'true');
      await page.getByRole('button', { name: 'Show all of string 3' }).click();
      await check(page);
    });

    test('several features as one string, and a document that has no single string', async ({
      page,
    }) => {
      await lakes(page);
      await page.getByRole('button', { name: 'Whole', exact: true }).click();
      await expect(page.locator('.summary__title')).toHaveText('MultiPolygon');
      await expect(page.locator('[data-whole="note"]')).toBeVisible();
      await check(page);
      // Two points, one of them with a height: the message, and its button.
      await page.goto('./');
      const feature = (coordinates: number[]): object => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates },
      });
      await page.getByLabel('geotini string').fill(
        JSON.stringify({
          type: 'FeatureCollection',
          features: [feature([13.4, 52.52]), feature([2.35, 48.86, 35])],
        }),
      );
      await page.getByRole('button', { name: 'Whole', exact: true }).click();
      await expect(page.locator('[data-whole="none"]')).toBeVisible();
      await expect(page.locator('.summary__big')).toHaveText('No single string');
      await check(page);
    });

    test('a file that did not open', async ({ page }) => {
      await page.goto('./');
      await pick(
        page,
        'broken.geojson',
        '{"type":"FeatureCollection","features":[{"type":"Feature"',
      );
      await expect(page.locator('[data-load-error]')).toBeVisible();
      await check(page);
    });

    test('the GeoJSON editor', async ({ page, browserName }) => {
      await building(page);
      await page.getByRole('tab', { name: 'GeoJSON' }).click();
      await expect(page.locator('.editor .cm-content')).toBeVisible();
      await check(page, browserName === 'firefox' ? EDITOR : undefined);
    });

    test('the GeoJSON editor, with text that is not JSON', async ({ page, browserName }) => {
      await building(page);
      await page.getByRole('tab', { name: 'GeoJSON' }).click();
      const box = page.locator('.editor .cm-content');
      await expect(box).toBeVisible();
      await box.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(' x');
      await expect(page.locator('#problem')).toBeVisible();
      await check(page, browserName === 'firefox' ? EDITOR : undefined);
    });

    test('the table, with a cell being edited and the columns listed', async ({ page }) => {
      // Three passes of axe over 24 rows of eight cells.
      test.slow();
      await lakes(page);
      await page.getByRole('tab', { name: 'Table' }).click();
      await expect(page.locator('.trow').first()).toBeVisible();
      await check(page);
      await page.locator('.trow[data-row="0"] .tcell:not(.tcell--n)').first().click();
      await expect(page.locator('.trow input')).toBeFocused();
      await check(page);
      await page.keyboard.press('Escape');
      await page.locator('.picker > summary').click();
      await expect(page.locator('.picker__list')).toBeVisible();
      await check(page);
    });

    test('the Share dialog, each of its tabs', async ({ page }) => {
      await building(page);
      await page.getByRole('button', { name: 'Share' }).click();
      const dialog = page.locator('dialog.share');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('.qr__code')).toBeVisible();
      await check(page);
      for (const tab of ['file', 'embed', 'code']) {
        await dialog.locator(`#share-tab-${tab}`).click();
        await expect(dialog.locator(`#share-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
        await check(page);
      }
    });

    test('the map tools, with a shape under way and with a feature held', async ({ page }) => {
      await building(page);
      const canvas = page.locator('.mapview__canvas');
      await page.getByRole('button', { name: 'Edit the selected feature' }).click();
      await expect(canvas).toHaveAttribute('data-draw', 'select');
      await check(page);
      await page.getByRole('button', { name: 'Draw a line' }).click();
      await expect(canvas).toHaveAttribute('data-draw', 'linestring');
      // On a phone the sheet covers the lower half of the map.
      const box = (await canvas.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
      const y = box.y + box.height * (phone(page) ? 0.3 : 0.5);
      await page.mouse.click(box.x + box.width * 0.5, y);
      await page.mouse.click(box.x + box.width * 0.6, y + 20);
      await check(page);
    });

    test('an embedded page', async ({ page }) => {
      await page.goto(`./#g=${BUILDING_STRING}&embed=1`);
      await expect(page.locator('.embed__string')).toHaveText(BUILDING_STRING);
      await mapSettled(page);
      await check(page);
    });
  });
}
