// Screenshots into shots/, for a person or an agent to look at:
// `npm run shots`. Three screen sizes, both themes, each state of the shell.
// These use the real basemap, so they need the network. They assert nothing
// about pixels; the smoke tests hold the behavior.

import { expect, test, type Page } from '@playwright/test';
import { SIZES, mapSettled } from './helpers.ts';

const THEMES = ['light', 'dark'] as const;

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `shots/${name}.png`, animations: 'disabled' });

// The sheet and the map both animate into place.
const rest = (page: Page) => page.waitForTimeout(700);

async function settled(page: Page): Promise<void> {
  await mapSettled(page, 60_000);
  await rest(page);
  await mapSettled(page, 60_000);
}

for (const [size, viewport] of Object.entries(SIZES)) {
  for (const theme of THEMES) {
    test.describe(`${size} ${theme}`, () => {
      const phone = size === 'phone';
      test.use({
        viewport,
        colorScheme: theme,
        hasTouch: phone,
        isMobile: phone,
        deviceScaleFactor: phone ? 2 : 1,
      });

      test('empty', async ({ page }) => {
        await page.goto('./');
        await settled(page);
        await shot(page, `${size}-${theme}-1-empty`);
      });

      test('the map loading, and not loading', async ({ page }) => {
        // Hold the map chunk for the first shot, then refuse it.
        let refuse = (): void => undefined;
        const held = new Promise<void>((resolve) => (refuse = resolve));
        await page.route(/assets\/engine-.*\.js$/, async (route) => {
          await held;
          await route.abort();
        });
        await page.goto('./');
        await expect(page.locator('.mapview')).toHaveAttribute('data-state', 'loading');
        await rest(page);
        await shot(page, `${size}-${theme}-0-map-loading`);
        refuse();
        await expect(page.locator('.mapview')).toHaveAttribute('data-state', 'failed');
        await shot(page, `${size}-${theme}-0-map-failed`);
      });

      test('a geometry, both tabs', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Polygon with a hole' }).click();
        await settled(page);
        await shot(page, `${size}-${theme}-2-geotini`);
        await page.getByRole('tab', { name: 'GeoJSON' }).click();
        await shot(page, `${size}-${theme}-3-geojson`);
      });

      test('an error and a note', async ({ page }) => {
        await page.goto('./');
        await page
          .getByLabel('geotini string')
          .fill('{"type":"LineString","coordinates":[[7.65861,45.97637],[7.66379,45.98064]]}');
        await settled(page);
        await shot(page, `${size}-${theme}-4-note`);
        await page.getByLabel('geotini string').fill('U6-EgwypdYOSOLEu');
        await shot(page, `${size}-${theme}-5-error`);
      });

      if (phone) {
        test('the sheet at its other heights', async ({ page }) => {
          await page.goto('./');
          await page.getByRole('button', { name: 'Two polygons' }).click();
          await settled(page);
          await page.locator('.panel__handle').tap();
          await settled(page);
          await shot(page, `${size}-${theme}-6-peek`);
          await page.locator('.panel__handle').focus();
          await page.keyboard.press('ArrowUp');
          await page.keyboard.press('ArrowUp');
          await rest(page);
          await page.getByRole('tab', { name: 'GeoJSON' }).tap();
          await shot(page, `${size}-${theme}-7-full`);
        });
      }
    });
  }
}
