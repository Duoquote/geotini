// The page used with the keyboard alone: what axe can't see. Every part is
// reached with Tab, the focus is drawn where it is, and the dialog keeps it
// until it is closed.

import { expect, test, type Locator, type Page } from '@playwright/test';
import { BUILDING_STRING, fixture, mapSettled, perFeature, stubBasemap } from './helpers.ts';

const title = '.summary__title';

/** Presses Tab until `target` has the focus. Fails when it never gets it. */
async function tabTo(page: Page, target: Locator, most = 80): Promise<void> {
  for (let i = 0; i < most; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${String(target)}`);
}

/** The focus is drawn: the 2 px outline of the tokens, on what has it. */
async function ringed(page: Page): Promise<void> {
  const ring = await page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'nothing has the focus';
    const style = getComputedStyle(el);
    return `${style.outlineStyle} ${style.outlineWidth}`;
  });
  expect(ring).toBe('solid 2px');
}

test.beforeEach(async ({ page, browserName }) => {
  // Safari on a Mac gives Tab to text fields only, until a setting says
  // otherwise, and Playwright's WebKit there does the same. On the other
  // systems it tabs like the rest.
  test.skip(
    browserName === 'webkit' && process.platform === 'darwin',
    'WebKit on a Mac tabs to text fields only',
  );
  await stubBasemap(page);
  await perFeature(page);
});

test('a file is opened, the list walked, an option set and the link shared', async ({ page }) => {
  await page.goto('./');
  await mapSettled(page);

  // Open: the button is reached with Tab and pressed with Enter.
  const open = page.getByRole('button', { name: 'Open' });
  await tabTo(page, open);
  await ringed(page);
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (
    await chooser
  ).setFiles({
    name: 'ne_110m_lakes.geojson',
    mimeType: 'application/geo+json',
    buffer: await fixture('ne_110m_lakes.geojson'),
  });
  await expect(page.locator(title)).toHaveText('24 features');

  // The tabs are one stop, and the arrows go through them.
  const tab = (name: string): Locator => page.getByRole('tab', { name, exact: true });
  await tabTo(page, tab('geotini'));
  await ringed(page);
  await page.keyboard.press('ArrowRight');
  await expect(tab('GeoJSON')).toBeFocused();
  await expect(tab('GeoJSON')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(tab('geotini')).toHaveAttribute('aria-selected', 'true');

  // The strings as a list, and its rows with the arrows.
  const list = page.getByRole('button', { name: 'List', exact: true });
  await tabTo(page, list);
  await ringed(page);
  await page.keyboard.press('Enter');
  await expect(list).toHaveAttribute('aria-pressed', 'true');
  const first = page.locator('[data-row="0"] .row__main');
  await tabTo(page, first);
  await ringed(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-row="0"]')).toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-row="2"]')).toHaveAttribute('data-selected', 'true');
  await expect(page.locator('[data-row="2"] .row__main')).toBeFocused();

  // An option: the select takes the arrows.
  const precision = page.getByLabel('Precision', { exact: true });
  await tabTo(page, precision);
  await ringed(page);
  await expect(precision).toHaveValue('6');
  await page.keyboard.press('ArrowUp');
  await expect(precision).toHaveValue('5');

  // Share: opened with Enter, and the focus is in the dialog and stays
  // there however often Tab is pressed.
  const share = page.getByRole('button', { name: 'Share', exact: true });
  await tabTo(page, share);
  await ringed(page);
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.share');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  // The tabs of the dialog are one stop, and take the arrows.
  await tabTo(page, dialog.locator('#share-tab-link'), 6);
  await ringed(page);
  await page.keyboard.press('ArrowRight');
  await expect(dialog.locator('#share-tab-file')).toBeFocused();
  await expect(dialog.locator('#share-tab-file')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(dialog.locator('#share-tab-link')).toBeFocused();
  // Escape closes it, and the focus is back on the button that opened it.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(share).toBeFocused();

  // Open again, and Tab pressed forty times never reaches the page behind.
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  const stops = new Set<string>();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('Tab');
    // The browser's own bar may take a turn, and in Firefox it keeps the
    // focus once it has it. The page behind the dialog never gets it.
    const where = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return 'outside the page';
      if (!document.querySelector('dialog.share')?.contains(el)) return 'BEHIND THE DIALOG';
      return el.id || (el.getAttribute('aria-label') ?? el.textContent.trim().slice(0, 20));
    });
    expect(where).not.toBe('BEHIND THE DIALOG');
    stops.add(where);
  }
  // It went through the dialog: its tabs, the link, the buttons.
  expect(stops.size).toBeGreaterThan(3);
});

test('a string is typed, a tool picked and the document taken back, without a mouse', async ({
  page,
}) => {
  await page.goto('./');
  await mapSettled(page);
  const box = page.getByLabel('geotini string');
  await tabTo(page, box);
  await page.keyboard.type(BUILDING_STRING);
  await expect(page.locator(title)).toHaveText('Polygon');
  // A drawing tool is a button like any other.
  const point = page.getByRole('button', { name: 'Draw a point' });
  await tabTo(page, point);
  await ringed(page);
  await page.keyboard.press('Enter');
  await expect(page.locator('.mapview__canvas')).toHaveAttribute('data-draw', 'point');
  await expect(point).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(point).toHaveAttribute('aria-pressed', 'false');
  // Undo and redo by their keys, with the focus outside a text field.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator(title)).toHaveText('Nothing here yet');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.locator(title)).toHaveText('Polygon');
});

test('the table is edited with the keys: a cell opened, typed into and kept', async ({ page }) => {
  await page.goto('./');
  await mapSettled(page);
  const open = page.getByRole('button', { name: 'Open' });
  await tabTo(page, open);
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Enter');
  await (
    await chooser
  ).setFiles({
    name: 'ne_110m_lakes.geojson',
    mimeType: 'application/geo+json',
    buffer: await fixture('ne_110m_lakes.geojson'),
  });
  await expect(page.locator(title)).toHaveText('24 features');
  await tabTo(page, page.getByRole('tab', { name: 'geotini', exact: true }));
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Table' })).toHaveAttribute('aria-selected', 'true');
  const cell = page.locator('.trow[data-row="0"] .tcell:not(.tcell--n)').first();
  await expect(cell).toBeVisible();
  await tabTo(page, cell);
  await ringed(page);
  await page.keyboard.press('Enter');
  const input = page.locator('.trow input');
  await expect(input).toBeFocused();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('typed with keys');
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
  await expect(page.locator('.trow[data-row="0"] .tcell:not(.tcell--n)').first()).toHaveText(
    'typed with keys',
  );
});
