// The bottom sheet, dragged with real touch input through the DevTools
// protocol: touches become the pointer events the sheet listens to, the way
// they do on a phone.

import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { SIZES, failOnErrors, mapCanvas, mapSettled, sheetHeight, stubBasemap } from './helpers.ts';

test.use({ viewport: SIZES.phone, hasTouch: true, isMobile: true });

const BAR = 48;
const FULL = SIZES.phone.height - BAR;
const HALF = FULL / 2;

async function swipe(
  cdp: CDPSession,
  from: { x: number; y: number },
  to: { x: number; y: number },
  ms = 240,
  steps = 12,
): Promise<void> {
  const point = (x: number, y: number) => [{ x: Math.round(x), y: Math.round(y) }];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: point(from.x, from.y),
  });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: point(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t),
    });
    await new Promise((r) => setTimeout(r, ms / steps));
  }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

async function handle(page: Page): Promise<{ x: number; y: number }> {
  const box = await page.locator('.panel__grab').boundingBox();
  if (!box) throw new Error('no grab area');
  return { x: box.x + box.width / 2, y: box.y + 12 };
}

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Building' }).click();
  await mapSettled(page);
});

test('the sheet starts half open and snaps to its three heights', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  expect(await sheetHeight(page)).toBe(HALF);

  // Up to full.
  let at = await handle(page);
  await swipe(cdp, at, { x: at.x, y: 80 });
  await expect.poll(() => sheetHeight(page)).toBe(FULL);

  // Down to half: let go nearer to half than to anything else.
  at = await handle(page);
  await swipe(cdp, at, { x: at.x, y: at.y + FULL / 2 + 20 }, 1500);
  await expect.poll(() => sheetHeight(page)).toBe(HALF);

  // Down to the peek, where only the handle and the summary show.
  at = await handle(page);
  await swipe(cdp, at, { x: at.x, y: SIZES.phone.height - 10 });
  const grab = await page.locator('.panel__grab').boundingBox();
  await expect.poll(() => sheetHeight(page)).toBe(Math.round(grab?.height ?? 0));
  await expect(page.locator('.summary__title')).toBeInViewport();
  await expect(page.getByRole('tab', { name: 'GeoJSON' })).not.toBeInViewport({ ratio: 0.1 });

  // A short flick up goes one step, by its speed and not its distance.
  at = await handle(page);
  await swipe(cdp, at, { x: at.x, y: at.y - 90 }, 0, 3);
  await expect.poll(() => sheetHeight(page)).toBe(HALF);
});

test('a tap on the handle closes and opens the sheet, and so do the keys', async ({ page }) => {
  await page.locator('.panel__handle').tap();
  await expect.poll(() => sheetHeight(page)).toBeLessThan(120);
  await expect(page.locator('.panel__handle')).toHaveAttribute('aria-expanded', 'false');
  await page.locator('.panel__handle').tap();
  await expect.poll(() => sheetHeight(page)).toBe(HALF);

  await page.locator('.panel__handle').focus();
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => sheetHeight(page)).toBe(FULL);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => sheetHeight(page)).toBeLessThan(120);
});

test('the sheet and the map each keep their own gestures', async ({ page }) => {
  const cdp = await page.context().newCDPSession(page);
  const view = () => mapCanvas(page).getAttribute('data-view');

  // Dragging the sheet doesn't move the map under it.
  const before = await view();
  const at = await handle(page);
  await swipe(cdp, at, { x: at.x + 40, y: at.y + 100 }, 600);
  await expect.poll(() => sheetHeight(page)).toBe(HALF);
  expect(await view()).toBe(before);

  // Dragging the map pans it and leaves the sheet where it is.
  await swipe(cdp, { x: 195, y: 200 }, { x: 95, y: 300 }, 300);
  await expect.poll(view).not.toBe(before);
  expect(await sheetHeight(page)).toBe(HALF);

  // The body of the sheet scrolls its own content, not the page.
  await page.getByRole('tab', { name: 'GeoJSON' }).tap();
  const scrolled = await page.evaluate(() => [window.scrollY, document.body.scrollTop]);
  expect(scrolled).toEqual([0, 0]);
});

test('the attribution stays above the sheet', async ({ page }) => {
  const attribution = page.locator('.maplibregl-ctrl-attrib');
  await expect(attribution).toBeVisible();
  const a = await attribution.boundingBox();
  const p = await page.locator('.panel').boundingBox();
  expect((a?.y ?? 0) + (a?.height ?? 0)).toBeLessThanOrEqual(p?.y ?? 0);
});
