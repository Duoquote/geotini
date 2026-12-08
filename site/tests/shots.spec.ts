// Screenshots into shots/, for a person or an agent to look at:
// `npm run shots`. Three screen sizes, both themes, each state of the shell.
// These use the real basemap, so they need the network. They assert nothing
// about pixels; the smoke tests hold the behavior.

import { expect, test, type Page } from '@playwright/test';
import { collection } from '../scripts/gen.mjs';
import {
  SIZES,
  drawn,
  drop,
  editorBox,
  fixture,
  mapCanvas,
  mapSettled,
  perFeature,
  pick,
  placeOf,
} from './helpers.ts';

const THEMES = ['light', 'dark'] as const;

/**
 * Waits until the document has this many features. The summary says so
 * either way: "24 features", or "from 24 features" under the type of the
 * one string they are shown as.
 */
const has = (page: Page, features: number): Promise<void> =>
  expect(page.locator('.summary')).toContainText(new RegExp(`(^|\\D)${features} features`));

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
        // The editor is a chunk that comes with the tab.
        await expect(editorBox(page)).toBeVisible();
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
        await expect(page.locator('#problem')).toBeVisible();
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
          await expect(editorBox(page)).toBeVisible();
          await shot(page, `${size}-${theme}-7-full`);
        });
      }

      test('a big file: while it is read, and once it is open', async ({ page }) => {
        test.slow();
        // The data worker's answer is kept back, and its progress reports
        // stop past the middle, so the picture is of a file half read.
        await page.addInitScript(() => {
          const Native = window.Worker;
          const hold = { on: true, release: (): void => undefined };
          (window as unknown as { __hold: typeof hold }).__hold = hold;
          window.Worker = class extends Native {
            override set onmessage(handler: ((e: MessageEvent) => void) | null) {
              // What arrived after the answer waits behind it, in order.
              const kept: MessageEvent[] = [];
              hold.release = () => {
                // Each in a task of its own, as the worker's messages are.
                for (const e of kept.splice(0)) setTimeout(() => handler?.(e), 0);
              };
              super.onmessage = (e: MessageEvent<{ t: string; done: number; total: number }>) => {
                if (!hold.on) handler?.(e);
                else if (kept.length > 0 || e.data.t === 'done') kept.push(e);
                else if (e.data.t !== 'progress' || e.data.done / e.data.total <= 0.7) handler?.(e);
              };
            }
          };
        });
        await page.goto('./');
        await settled(page);
        await pick(page, 'europe-30mb.geojson', collection({ bytes: 30e6 }));
        await expect(page.locator('.summary__progress-bar')).toHaveAttribute(
          'style',
          /scaleX\(0\.[4-7]/,
          { timeout: 60_000 },
        );
        await rest(page);
        await shot(page, `${size}-${theme}-8-loading`);
        await page.evaluate(() => {
          const hold = (window as unknown as { __hold: { on: boolean; release: () => void } })
            .__hold;
          hold.on = false;
          hold.release();
        });
        await expect(page.locator('.summary__big')).toContainText('characters', {
          timeout: 120_000,
        });
        await drawn(page, 120_000);
        await rest(page);
        await shot(page, `${size}-${theme}-9-big-file`);
        await page.getByRole('tab', { name: 'GeoJSON' }).click();
        await expect(editorBox(page)).toBeVisible();
        await shot(page, `${size}-${theme}-9-big-file-geojson`);
        if (phone) {
          await page.locator('.panel__handle').tap();
          await settled(page);
          await shot(page, `${size}-${theme}-9-big-file-peek`);
        }
      });

      test('a file that did not open, and one with notes', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Building' }).click();
        await settled(page);
        await pick(page, 'cut-off.kml', (await fixture('KML_Samples.kml')).subarray(0, 3000));
        await expect(page.getByRole('alert')).toBeVisible();
        await shot(page, `${size}-${theme}-10-import-error`);
        // A Shapefile's worth of facts, and a note about its coordinates.
        await pick(page, 'poly00.fgb', await fixture('poly00.fgb'));
        await expect(page.locator('.facts')).toBeVisible();
        await settled(page);
        await shot(page, `${size}-${theme}-11-notes`);
        await pick(page, 'ne_110m_lakes.zip', await fixture('ne_110m_lakes.zip'));
        await has(page, 24);
        await drawn(page, 60_000);
        await rest(page);
        await shot(page, `${size}-${theme}-12-shapefile`);
      });

      // The geotini panel. On a phone the sheet is opened all the way, so
      // that the picture has the panel and not half of it.
      const whole = async (page: Page): Promise<void> => {
        if (!phone) return;
        await page.locator('.panel__handle').focus();
        await page.keyboard.press('ArrowUp');
        // The handle's focus ring isn't what the picture is of.
        await page.locator('.panel__handle').blur();
        await rest(page);
      };

      test('the options, with the decoder limits open', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Track with elevation' }).click();
        await settled(page);
        await page.getByLabel('Check', { exact: true }).selectOption('short');
        await page.getByLabel('Encoder', { exact: true }).selectOption('size');
        await page.getByLabel('Z precision', { exact: true }).selectOption('1');
        await page.locator('[data-fold="limits"] summary').click();
        await page.getByLabel('Most positions').fill('100000');
        await whole(page);
        await page.locator('[data-fold="limits"]').scrollIntoViewIfNeeded();
        await shot(page, `${size}-${theme}-20-options`);
      });

      test('a list of strings with one selected and open', async ({ page }) => {
        await page.goto('./');
        await pick(page, 'ne_110m_lakes.geojson', await fixture('ne_110m_lakes.geojson'));
        await has(page, 24);
        await drawn(page, 60_000);
        // The list is of the features' own strings.
        await page.getByRole('button', { name: 'Per feature', exact: true }).click();
        await page.getByRole('button', { name: 'List' }).click();
        await page.locator('[data-row="3"] .row__main').click();
        await page.getByRole('button', { name: 'Show all of string 4' }).click();
        await settled(page);
        await shot(page, `${size}-${theme}-21-list-selected`);
        await whole(page);
        await page.locator('.list').scrollIntoViewIfNeeded();
        await shot(page, `${size}-${theme}-21-list`);
      });

      test('a refusal with its place marked', async ({ page }) => {
        await page.goto('./');
        await page
          .getByLabel('geotini string')
          .fill('U6-EgwypdYOSOLEubRTJXU\nDZqSC6hPP\nU6-Egwyp*YOSOLEubRTJXU');
        await expect(page.locator('.excerpt__mark')).toBeVisible();
        await settled(page);
        await shot(page, `${size}-${theme}-22-refusal`);
        // A string with extra characters after its geometry.
        await page.getByLabel('geotini string').fill('U6-EgwypdYOSOLEubRTJXUAAAA');
        await expect(page.locator('.excerpt__mark')).toHaveText('AAAA');
        await shot(page, `${size}-${theme}-22-refusal-trailing`);
      });

      test('a pasted string that is not the canonical one', async ({ page }) => {
        await page.goto('./');
        await page.getByLabel('geotini string').fill('U6-EgwypdYOSOLEubRTJXU');
        await expect(page.locator('[data-given]')).toBeVisible();
        await settled(page);
        await whole(page);
        await shot(page, `${size}-${theme}-23-canonical`);
      });

      test('the binary view', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Building' }).click();
        await settled(page);
        await page.locator('[data-fold="binary"] summary').click();
        await expect(page.locator('[data-form="hex"]')).toBeVisible();
        await whole(page);
        await page.locator('[data-fold="binary"]').scrollIntoViewIfNeeded();
        await page.locator('[data-form="string"]').scrollIntoViewIfNeeded();
        await shot(page, `${size}-${theme}-24-binary`);
      });

      test('dense points at a low zoom', async ({ page }) => {
        test.slow();
        await page.goto('./');
        await settled(page);
        // The file of the review: 125,000 points spread evenly over Europe.
        await pick(page, 'points-125k.geojson', collection({ count: 125_000, kind: 'points' }));
        await expect(page.locator('.summary__big')).toContainText('characters', {
          timeout: 120_000,
        });
        await drawn(page, 120_000);
        if (phone) await page.locator('.panel__handle').tap();
        await settled(page);
        await drawn(page, 120_000);
        await rest(page);
        await shot(page, `${size}-${theme}-25-dense-points`);
      });

      // Editing. A press on the map is a tap on a phone and a click elsewhere.
      const press = (page: Page, at: { x: number; y: number }): Promise<void> =>
        phone ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y);
      const tool = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
      const use = async (page: Page, name: string, mode: string): Promise<void> => {
        await tool(page, name).click();
        await expect(mapCanvas(page)).toHaveAttribute('data-draw', mode, { timeout: 30_000 });
      };

      test('drawing: a polygon under way, and undo after it', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Building' }).click();
        await settled(page);
        await drawn(page);
        const box = await mapCanvas(page).boundingBox();
        if (!box) throw new Error('no map');
        const cx = box.x + box.width / 2;
        const cy = box.y + (phone ? box.height * 0.3 : box.height / 2);
        const at = (dx: number, dy: number) => ({ x: cx + dx, y: cy + dy });
        await use(page, 'Draw a polygon', 'polygon');
        for (const [dx, dy] of [[-150, -20], [-60, -70], [-30, 20], [-90, 70]] as const) await press(page, at(dx, dy)); // prettier-ignore
        // The pointer on its way to the next corner.
        if (!phone) await page.mouse.move(at(-160, 50).x, at(-160, 50).y, { steps: 4 });
        await rest(page);
        await shot(page, `${size}-${theme}-30-drawing`);
        await tool(page, 'Finish the shape').click();
        await has(page, 2);
        await use(page, 'Draw a line', 'linestring');
        for (const [dx, dy] of [[60, -60], [110, 0], [150, -50]] as const) await press(page, at(dx, dy)); // prettier-ignore
        await tool(page, 'Finish the shape').click();
        await has(page, 3);
        await tool(page, 'Draw a line').click();
        await tool(page, 'Undo').click();
        await has(page, 2);
        if (!phone) await page.mouse.move(at(200, 150).x, at(200, 150).y);
        await settled(page);
        await drawn(page);
        // Both ways are open: one step back and one forward.
        await shot(page, `${size}-${theme}-34-undo`);
      });

      test('a feature in the Edit tool, with its handles', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Polygon with a hole' }).click();
        await settled(page);
        await drawn(page);
        await use(page, 'Edit the selected feature', 'select');
        // Between the outer ring's first corner and the hole's.
        await press(page, await placeOf(page, 2.336665, 48.86123));
        await expect(mapCanvas(page)).toHaveAttribute('data-hidden', '0');
        await settled(page);
        await shot(page, `${size}-${theme}-31-vertices`);
        if (!phone) {
          // A corner on its way somewhere else.
          const corner = await placeOf(page, 2.33851, 48.86159);
          await page.mouse.move(corner.x, corner.y);
          await page.mouse.down();
          await page.mouse.move(corner.x + 20, corner.y + 10, { steps: 3 });
          await page.mouse.move(corner.x + 46, corner.y + 34, { steps: 4 });
          await rest(page);
          await shot(page, `${size}-${theme}-31-vertices-dragging`);
          await page.mouse.up();
        }
        await tool(page, 'Take out a position').click();
        await rest(page);
        await shot(page, `${size}-${theme}-31-vertices-take-out`);
      });

      test('the GeoJSON editor, with text that is not JSON', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Two polygons' }).click();
        await settled(page);
        await page.getByRole('tab', { name: 'GeoJSON' }).click();
        await expect(editorBox(page)).toBeVisible();
        await whole(page);
        await shot(page, `${size}-${theme}-32-editor`);
        await editorBox(page).fill(
          [
            '{',
            '  "type": "Feature",',
            '  "properties": { "name": "Old Town Hall", "floors": 4 },',
            '  "geometry": {',
            '    "type": "LineString",',
            '    "coordinates": [',
            '      [14.42076, 50.08701],',
            '      [14.42113, 50.08688,',
            '      [14.42139, 50.08712]',
            '    ]',
            '  }',
            '}',
          ].join('\n'),
        );
        await expect(page.locator('#problem')).toBeVisible();
        await expect(page.locator('.editor .cm-bad')).toBeVisible();
        // The caret is not what the picture is of.
        await editorBox(page).blur();
        await rest(page);
        await shot(page, `${size}-${theme}-32-editor-error`);
      });

      test('the table, with a cell being edited', async ({ page }) => {
        await page.goto('./');
        await pick(page, 'ne_110m_lakes.geojson', await fixture('ne_110m_lakes.geojson'));
        await has(page, 24);
        await drawn(page, 60_000);
        await page.getByRole('tab', { name: 'Table' }).click();
        await expect(page.locator('.trow[data-row="2"]')).toBeVisible();
        await settled(page);
        await shot(page, `${size}-${theme}-33-table`);
        await page
          .locator('.trow[data-row="2"]')
          .getByRole('button', { name: /^name of feature 3:/ })
          .click();
        await page.locator('.tcell__input').fill('Lake Tanganyika, east shore');
        await settled(page);
        await shot(page, `${size}-${theme}-33-table-edit`);
        await page.locator('.tcell__input').press('Escape');
        await page.locator('.picker summary').click();
        await rest(page);
        await shot(page, `${size}-${theme}-33-table-columns`);
        await page.locator('.picker summary').click();
        if (!phone) {
          await page.getByRole('button', { name: 'Make the panel wide' }).click();
          await settled(page);
          await shot(page, `${size}-${theme}-33-table-wide`);
        }
      });

      // Sharing. The dialog is a box on a wide screen and a sheet on a phone.
      const shareTab = async (page: Page, name: string): Promise<void> => {
        if (!(await page.locator('dialog.share').isVisible())) {
          await page.getByRole('button', { name: 'Share', exact: true }).click();
        }
        await page.locator('dialog.share').getByRole('tab', { name, exact: true }).click();
        await rest(page);
      };

      // The end of what the dialog holds, when that is more than it shows.
      const toEnd = (page: Page): Promise<void> =>
        page.locator('.share__body').evaluate((el) => el.scrollTo(0, el.scrollHeight));

      test('Share: the link with its QR code, the embed and the code', async ({ page }) => {
        await page.goto('./');
        await page.getByRole('button', { name: 'Polygon with a hole' }).click();
        await settled(page);
        await shot(page, `${size}-${theme}-40-share-button`);
        await shareTab(page, 'Link');
        await expect(page.locator('.qr__code')).toBeVisible();
        await shot(page, `${size}-${theme}-41-share-link`);
        await shareTab(page, 'Embed');
        await shot(page, `${size}-${theme}-43-share-embed`);
        await shareTab(page, 'Code');
        await expect(page.locator('.share__code').nth(1)).toBeVisible();
        await shot(page, `${size}-${theme}-44-share-code`);
        // A language whose lines are longer, and whose install is several.
        await page
          .locator('dialog.share')
          .getByRole('button', { name: 'Java', exact: true })
          .click();
        await toEnd(page);
        await rest(page);
        await shot(page, `${size}-${theme}-44-share-code-java`);
      });

      test('Share: the formats to download, and a file that was written', async ({ page }) => {
        await page.goto('./');
        await pick(page, 'ne_110m_lakes.geojson', await fixture('ne_110m_lakes.geojson'));
        await has(page, 24);
        await drawn(page, 60_000);
        await shareTab(page, 'Download');
        await shot(page, `${size}-${theme}-42-share-download`);
        const download = page.waitForEvent('download');
        await page.locator('.kind[data-format="gpx"]').click();
        await download;
        await expect(page.locator('[data-share="written"]')).toBeVisible();
        await toEnd(page);
        await rest(page);
        await shot(page, `${size}-${theme}-42-share-download-written`);
      });

      test('Share: a long link, and a document too long for one', async ({ page }) => {
        // The lengths below are those of a string per street.
        await perFeature(page);
        await page.goto('./');
        await pick(page, 'streets.geojson', collection({ count: 70, kind: 'lines', seed: 5 }));
        await has(page, 70);
        await drawn(page, 60_000);
        await shareTab(page, 'Link');
        await expect(page.locator('[data-share="long-link"]')).toBeVisible();
        await shot(page, `${size}-${theme}-45-share-long-link`);
        await page.keyboard.press('Escape');
        // A code as dense as a link under 2,953 characters makes it.
        await pick(page, 'streets.geojson', collection({ count: 55, kind: 'lines', seed: 5 }));
        await has(page, 55);
        await drawn(page, 60_000);
        await shareTab(page, 'Link');
        await expect(page.locator('.qr__code')).toBeVisible();
        await toEnd(page);
        await rest(page);
        await shot(page, `${size}-${theme}-45-share-dense-qr`);
        await page.keyboard.press('Escape');
        await pick(page, 'streets.geojson', collection({ count: 700, kind: 'lines', seed: 5 }));
        await has(page, 700);
        await drawn(page, 60_000);
        await shareTab(page, 'Link');
        await expect(page.locator('[data-share="too-long"]')).toBeVisible();
        await shot(page, `${size}-${theme}-46-share-too-long`);
      });

      test('an embedded page', async ({ page }) => {
        await page.goto('./#g=XKx5ziTD2tRwALAzGAFkBtpJCPlSk9cLvAgaA8AbA&embed=1');
        await expect(page.locator('.embed__string')).toBeVisible();
        await settled(page);
        await drawn(page, 60_000);
        await shot(page, `${size}-${theme}-47-embed`);
        // Several geometries, and a link that doesn't open.
        await page.goto('about:blank');
        await page.goto('./#g=U6-EgwypdYOSOLEubRTJXU.DZqSC6hPP.HAZGCClk6a&embed=1');
        await expect(page.locator('.embed__said')).toContainText('3 geometries');
        await settled(page);
        await shot(page, `${size}-${theme}-47-embed-several`);
        await page.goto('about:blank');
        await page.goto('./#g=U6-EgwypdYOSO&embed=1');
        await expect(page.locator('.embed__said--error')).toBeVisible();
        await settled(page);
        await shot(page, `${size}-${theme}-47-embed-error`);
        if (!phone) {
          // In a page of somebody's, at the size the snippet gives it.
          await page.goto('about:blank');
          await page.goto('./');
          await page.evaluate((dark) => {
            document.body.innerHTML = `<div style="max-width: 720px; margin: 40px auto; font: 16px/1.5 Georgia, serif; color: ${dark ? '#ddd' : '#222'}"><h1 style="font-size: 28px">A walk around the block</h1><p>The building is the one on the corner. Its outline, as one short string:</p><iframe src="${location.href.split('#')[0]}#g=U6-EgwypdYOSOLEubRTJXU&embed=1${dark ? '&theme=dark' : ''}" width="100%" height="400" style="border: 0" title="A map of a geotini geometry" allow="clipboard-write"></iframe><p>The frame is the playground with nothing to edit with.</p></div>`;
            document.body.style.background = dark ? '#111' : '#fff';
            document.body.style.overflow = 'auto';
          }, theme === 'dark');
          const frame = page.frameLocator('iframe');
          await expect(frame.locator('.mapview')).toHaveAttribute('data-state', 'ready', {
            timeout: 60_000,
          });
          await expect(frame.locator('.mapview__canvas')).toHaveAttribute('data-idle', 'true', {
            timeout: 60_000,
          });
          await rest(page);
          await shot(page, `${size}-${theme}-47-embed-in-a-page`);
        }
      });

      test('a link that does not open', async ({ page }) => {
        await page.goto('./#g=U6-Egwyp*YOSOLEubRTJXU');
        await expect(page.locator('[data-load-error]')).toBeVisible();
        await settled(page);
        await shot(page, `${size}-${theme}-48-link-error`);
      });

      // One string for a whole document. On a phone each state is taken
      // twice: as the sheet stands, and with the panel opened all the way.
      // From the panel's top: the box was scrolled to when it was filled.
      const toTop = (page: Page): Promise<void> =>
        page.locator('.panel__body').evaluate((el) => el.scrollTo(0, 0));
      const both = async (page: Page, name: string): Promise<void> => {
        await toTop(page);
        await settled(page);
        await shot(page, `${size}-${theme}-${name}`);
        if (!phone) return;
        await whole(page);
        await toTop(page);
        await rest(page);
        await shot(page, `${size}-${theme}-${name}-panel`);
      };
      const several = (...geometries: unknown[]): string =>
        JSON.stringify({
          type: 'FeatureCollection',
          features: geometries.map((geometry) => ({ type: 'Feature', properties: {}, geometry })),
        });

      test('two points drawn on the map, as one string', async ({ page }) => {
        await page.goto('./');
        await settled(page);
        const box = await mapCanvas(page).boundingBox();
        if (!box) throw new Error('no map');
        const cx = box.x + box.width / 2;
        const cy = box.y + (phone ? box.height * 0.3 : box.height / 2);
        await use(page, 'Draw a point', 'point');
        await press(page, { x: cx - 70, y: cy - 20 });
        await expect(page.locator('.summary__title')).toHaveText('Point');
        await press(page, { x: cx + 60, y: cy + 30 });
        await expect(page.locator('.summary__title')).toHaveText('MultiPoint');
        // The tool is put down, so that its sentence isn't in the picture.
        await tool(page, 'Draw a point').click();
        if (!phone) await page.mouse.move(cx + 200, cy + 200);
        await drawn(page);
        await both(page, '50-whole-two-points');
      });

      test('a mixed document as one string, and as a string per feature', async ({ page }) => {
        await page.goto('./');
        await page.getByLabel('geotini string').fill(
          several(
            { type: 'Point', coordinates: [13.40495, 52.52001] },
            { type: 'LineString', coordinates: [[4.9, 52.37], [4.35, 50.85], [6.13, 49.61]] }, // prettier-ignore
            { type: 'Polygon', coordinates: [[[8.54, 47.37], [11.58, 48.14], [9.18, 48.78], [8.54, 47.37]]] }, // prettier-ignore
          ),
        );
        await expect(page.locator('.summary__title')).toHaveText('GeometryCollection');
        await drawn(page);
        await both(page, '51-whole-mixed');
        await page.getByRole('button', { name: 'Per feature', exact: true }).click();
        await has(page, 3);
        await rest(page);
        await shot(page, `${size}-${theme}-52-per-feature`);
        await page.getByRole('button', { name: 'List', exact: true }).click();
        await expect(page.locator('[data-row="2"] .row__string')).toBeVisible();
        await rest(page);
        await shot(page, `${size}-${theme}-52-per-feature-list`);
      });

      test('a document that has no single string', async ({ page }) => {
        await page.goto('./');
        await page
          .getByLabel('geotini string')
          .fill(
            several(
              { type: 'Point', coordinates: [13.40495, 52.52001] },
              { type: 'Point', coordinates: [2.35222, 48.85661, 35] },
            ),
          );
        await expect(page.locator('[data-whole="none"]')).toBeVisible();
        await drawn(page);
        await both(page, '53-no-single-string');
      });

      test('a big file: a string per feature first, then one string', async ({ page }) => {
        test.slow();
        // The one string is kept back when it arrives, and what follows it,
        // so that there is a picture of it being written.
        await page.addInitScript(() => {
          const Native = window.Worker;
          // The page has two workers, and the one with the data isn't always
          // the one made last: each has what it kept, and all are let go.
          const all: (() => void)[] = [];
          const hold = {
            on: false,
            release: (): void => {
              hold.on = false;
              for (const letGo of all) letGo();
            },
          };
          (window as unknown as { __hold: typeof hold }).__hold = hold;
          window.Worker = class extends Native {
            override set onmessage(handler: ((e: MessageEvent) => void) | null) {
              const kept: MessageEvent[] = [];
              all.push(() => {
                // Each in a task of its own, as the worker's messages are.
                for (const e of kept.splice(0)) setTimeout(() => handler?.(e), 0);
              });
              super.onmessage = (e: MessageEvent<{ t: string }>) => {
                if (hold.on && (kept.length > 0 || e.data.t === 'whole')) kept.push(e);
                else handler?.(e);
              };
            }
          };
        });
        await page.goto('./');
        await settled(page);
        // 126,000 features with 680,000 positions: over the 400,000 up to
        // which a document is one string without being asked.
        await pick(page, 'europe-30mb.geojson', collection({ bytes: 30e6 }));
        await expect(page.locator('.summary__big')).toContainText('characters', {
          timeout: 120_000,
        });
        await drawn(page, 120_000);
        await expect(page.locator('[data-whole="held"]')).toBeVisible();
        await both(page, '54-big-per-feature');
        await page.evaluate(() => {
          (window as unknown as { __hold: { on: boolean } }).__hold.on = true;
        });
        await page.getByRole('button', { name: 'Whole', exact: true }).click();
        await expect(page.locator('[data-whole="writing"]')).toContainText('40%', {
          timeout: 60_000,
        });
        await rest(page);
        await shot(page, `${size}-${theme}-55-big-writing`);
        await page.evaluate(() =>
          (window as unknown as { __hold: { release: () => void } }).__hold.release(),
        );
        await expect(page.locator('.summary__title')).toHaveText('GeometryCollection');
        await expect(page.locator('.summary__sub--stat')).toContainText('of GeoJSON', {
          timeout: 120_000,
        });
        await rest(page);
        await shot(page, `${size}-${theme}-56-big-whole`);
      });

      if (!phone) {
        test('a file dragged over the page', async ({ page }) => {
          await page.goto('./');
          await settled(page);
          await drop(page, [{ name: 'lakes.wkt', content: 'POINT (1 2)' }], { hover: true });
          await expect(page.locator('.drop')).toBeVisible();
          await shot(page, `${size}-${theme}-13-drop`);
        });
      }

      if (phone) {
        test('a file too big to open without asking', async ({ page }) => {
          await page.goto('./');
          await settled(page);
          const data = await page.evaluateHandle(() => {
            const transfer = new DataTransfer();
            transfer.items.add(new File([new Uint8Array(104_300_000)], 'planet-extract.geojson'));
            return transfer;
          });
          await page.dispatchEvent('.app', 'drop', { dataTransfer: data });
          await expect(page.locator('.summary__actions')).toBeVisible();
          await shot(page, `${size}-${theme}-14-ask`);
        });

        test('the attribution, shown and folded', async ({ page }) => {
          await page.goto('./');
          await settled(page);
          await shot(page, `${size}-${theme}-15-attribution`);
          await expect(page.locator('.maplibregl-ctrl-attrib')).not.toHaveClass(
            /maplibregl-compact-show/,
            { timeout: 10_000 },
          );
          await shot(page, `${size}-${theme}-15-attribution-folded`);
        });
      }
    });
  }
}
