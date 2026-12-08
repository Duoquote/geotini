// Phones and tablets: the screens the playground has to fit, the keyboard
// over the sheet, drawing with a finger, and the system's sheet of apps.
//
// The desktop projects run this with a phone's screen and touch, and the
// phone projects with a whole device: its user agent and its pixel ratio.
// Every screen is also written into shots/mobile/, to be looked at.
//
// What no browser here can show: the cut-outs and the home bar of a real
// phone (`env(safe-area-inset-*)` is 0 everywhere but on one), and a real
// keyboard. The keyboard is stood in for by what it does to the page: it
// makes the visual viewport shorter.

import { expect, test, type Page } from '@playwright/test';
import {
  AS_PHONE,
  BUILDING_STRING,
  drawn,
  failOnErrors,
  mapCanvas,
  mapSettled,
  sheetHeight,
  perFeature,
  stubBasemap,
} from './helpers.ts';

const SCREENS = {
  'narrowest-360': { width: 360, height: 640 },
  'iphone-se': { width: 375, height: 667 },
  'android-412': { width: 412, height: 915 },
  'phone-landscape': { width: 667, height: 375 },
  tablet: { width: 768, height: 1024 },
  'tablet-landscape': { width: 1024, height: 768 },
} as const;

const title = '.summary__title';

// A point, a line and a point: three features, and a collection as one string.
const SEVERAL = JSON.stringify({
  type: 'FeatureCollection',
  features: [
    { type: 'Point', coordinates: [13.40495, 52.52001] },
    {
      type: 'LineString',
      coordinates: [
        [4.9, 52.37],
        [4.35, 50.85],
        [6.13, 49.61],
      ],
    },
    { type: 'Point', coordinates: [2.35222, 48.85661] },
  ].map((geometry) => ({ type: 'Feature', properties: {}, geometry })),
});

test.beforeEach(async ({ page }) => {
  failOnErrors(page);
  await stubBasemap(page);
  await perFeature(page);
});

/** What is wider than the screen, cut by it, or scrolls sideways. */
const overflow = (page: Page, parts: string[]): Promise<string[]> =>
  page.evaluate((parts) => {
    const out: string[] = [];
    const w = document.documentElement.clientWidth;
    const h = document.documentElement.clientHeight;
    if (document.documentElement.scrollWidth > w) out.push('the page scrolls sideways');
    if (document.documentElement.scrollHeight > h) out.push('the page scrolls down');
    for (const sel of parts) {
      const el = document.querySelector(sel);
      const r = el?.getBoundingClientRect();
      if (!el || !r) out.push(`${sel} is missing`);
      else if (r.left < -0.5 || r.right > w + 0.5) out.push(`${sel} is wider than the screen`);
      else if (r.top < -0.5 || r.bottom > h + 0.5) out.push(`${sel} is taller than the screen`);
    }
    return out;
  }, parts);

/** The buttons a finger has to hit that are smaller than `least` px either way. */
const small = (page: Page, least: number): Promise<string[]> =>
  page.evaluate((least) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll(
      '.bar button, .bar a.icon-button, .tabs button, .maptools button',
    )) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.width < least || r.height < least) {
        out.push(
          `${el.getAttribute('aria-label') ?? el.textContent}: ${Math.round(r.width)} by ${Math.round(r.height)}`,
        );
      }
    }
    return out;
  }, least);

for (const [name, viewport] of Object.entries(SCREENS)) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: true });

    test(`${name}: every state fits the screen`, async ({ page }, info) => {
      const shot = (state: string): Promise<Buffer> =>
        page.screenshot({
          path: `shots/mobile/${info.project.name}-${name}-${state}.png`,
          animations: 'disabled',
        });
      // A sheet when the screen is upright, and under 560 px either way.
      const phone =
        viewport.width < 560 || (viewport.width < 720 && viewport.height > viewport.width);
      await page.goto('./');
      await mapSettled(page);
      const shell = ['.bar', '.panel', '.mapview', '.tabs', '.summary'];
      expect(await overflow(page, shell)).toEqual([]);
      // The first screen shows the box to paste into, whatever the size.
      await expect(page.getByLabel('geotini string')).toBeInViewport({ ratio: 0.5 });
      await shot('1-empty');

      // A document: every tab, the tools on the map, and Share.
      await page.getByRole('button', { name: 'Building' }).tap();
      await expect(page.locator(title)).toHaveText('Polygon');
      await expect(page.locator('[data-fold="sizes"]')).toBeAttached();
      await drawn(page);
      expect(await overflow(page, [...shell, '.maptools'])).toEqual([]);
      // A finger needs something to hit: 40 px, as the tokens say.
      expect(await small(page, 40)).toEqual([]);
      await shot('2-geotini');
      await page.getByRole('tab', { name: 'GeoJSON' }).tap();
      await expect(page.locator('.editor .cm-content')).toBeVisible();
      expect(await overflow(page, shell)).toEqual([]);
      await shot('3-geojson');
      await page.getByRole('tab', { name: 'Table' }).tap();
      await expect(page.locator('.trow').first()).toBeVisible();
      // On a phone the table takes the whole sheet.
      if (phone) {
        const bar = await page.locator('.bar').boundingBox();
        await expect.poll(() => sheetHeight(page)).toBe(viewport.height - (bar?.height ?? 0));
      }
      expect(await overflow(page, shell)).toEqual([]);
      await shot('4-table');

      await page.getByRole('button', { name: 'Share', exact: true }).tap();
      const dialog = page.locator('dialog.share');
      await expect(dialog.locator('.qr__code')).toBeVisible();
      for (const tab of ['link', 'file', 'embed', 'code']) {
        await dialog.locator(`#share-tab-${tab}`).tap();
        await expect(dialog.locator(`#share-tab-${tab}`)).toHaveAttribute('aria-selected', 'true');
        expect(await overflow(page, ['dialog.share'])).toEqual([]);
        // Nothing in the dialog is wider than it, so it never scrolls sideways.
        const wide = await dialog.evaluate((el) => {
          const body = el.querySelector('.share__body') ?? el;
          return body.scrollWidth - body.clientWidth;
        });
        expect(wide, `the ${tab} tab scrolls sideways`).toBeLessThanOrEqual(1);
        await shot(`5-share-${tab}`);
      }

      // Several features: the choice between one string and a string each
      // is one row with what else the box's head has, at every width.
      await dialog.getByRole('button', { name: 'Close' }).tap();
      await page.getByRole('tab', { name: 'geotini' }).tap();
      await page.getByLabel('geotini string').fill('');
      await page.getByLabel('geotini string').fill(SEVERAL);
      await expect(page.locator(title)).toHaveText('3 features');
      const head = ['.field__head', '.field__head .switch', '.field__actions'];
      const inOneRow = (): Promise<boolean> =>
        page.evaluate(() => {
          const row = document.querySelector('.field__head');
          const [left, right] = [row?.firstElementChild, row?.lastElementChild].map((el) =>
            el?.getBoundingClientRect(),
          );
          return !!left && !!right && left.right <= right.left && left.height <= 44;
        });
      await expect(page.getByRole('button', { name: 'List', exact: true })).toBeVisible();
      expect(await overflow(page, [...shell, ...head])).toEqual([]);
      expect(await inOneRow()).toBe(true);
      await shot('6-per-feature');
      await page.getByRole('button', { name: 'Whole', exact: true }).tap();
      await expect(page.locator(title)).toHaveText('GeometryCollection');
      await expect(page.locator('[data-whole="note"]')).toBeVisible();
      expect(await overflow(page, [...shell, ...head])).toEqual([]);
      expect(await inOneRow()).toBe(true);
      await shot('7-whole');
    });
  });
}

test.describe('with a keyboard up', () => {
  test.use(AS_PHONE);

  test('the page is as high as what shows, and the box that is typed in stays in sight', async ({
    page,
  }, info) => {
    await page.goto(`./#g=${BUILDING_STRING}`);
    await expect(page.locator(title)).toHaveText('Polygon');
    await drawn(page);
    const whole = page.viewportSize()?.height ?? 0;
    const half = await sheetHeight(page);
    const box = page.getByLabel('geotini string');
    await box.tap();
    await expect(box).toBeFocused();
    // What a keyboard of 336 px does to a page: the visual viewport gets
    // shorter by that much, and says so.
    const left = whole - 336;
    const keyboard = (height: number): Promise<void> =>
      page.evaluate((height) => {
        const vv = window.visualViewport;
        if (!vv) throw new Error('no visual viewport');
        Object.defineProperty(vv, 'height', { get: () => height, configurable: true });
        vv.dispatchEvent(new Event('resize'));
      }, height);
    await keyboard(left);
    const app = page.locator('.app');
    await expect.poll(async () => (await app.boundingBox())?.height).toBe(left);
    // The sheet takes all there is under the bar, and the box is above the
    // keyboard's edge.
    const bar = await page.locator('.bar').boundingBox();
    await expect.poll(() => sheetHeight(page)).toBe(left - (bar?.height ?? 0));
    await expect
      .poll(async () => {
        const r = await box.boundingBox();
        return r !== null && r.y >= (bar?.height ?? 0) && r.y + r.height <= left;
      })
      .toBe(true);
    await page.screenshot({
      path: `shots/mobile/${info.project.name}-keyboard.png`,
      animations: 'disabled',
    });
    // Typing goes on as before.
    await box.fill('DZqSC6hPP');
    await expect(page.locator(title)).toHaveText('Point');
    // The keyboard goes, and the sheet is where it was.
    await keyboard(whole);
    await expect.poll(async () => (await app.boundingBox())?.height).toBe(whole);
    await expect.poll(() => sheetHeight(page)).toBe(half);
  });

  test('a page that iOS has pushed up under the keyboard is put back', async ({ page }) => {
    await page.goto('./');
    await mapSettled(page);
    const scrolled = await page.evaluate(() => {
      const vv = window.visualViewport;
      if (!vv) throw new Error('no visual viewport');
      const calls: number[][] = [];
      window.scrollTo = ((x: number, y: number) => void calls.push([x, y])) as typeof scrollTo;
      Object.defineProperty(vv, 'offsetTop', { get: () => 120, configurable: true });
      vv.dispatchEvent(new Event('scroll'));
      return calls;
    });
    expect(scrolled).toEqual([[0, 0]]);
  });
});

test.describe('with a finger', () => {
  test.use(AS_PHONE);

  test('a point and a line are drawn by tapping, and Undo takes them back', async ({ page }) => {
    await page.goto('./');
    await mapSettled(page);
    const canvas = mapCanvas(page);
    const box = (await canvas.boundingBox()) ?? { x: 0, y: 0, width: 0, height: 0 };
    // The part of the map over the sheet, under the row of tools.
    const at = (dx: number, dy: number) => ({ x: box.x + box.width / 2 + dx, y: box.y + 200 + dy });
    const tool = (name: string) => page.getByRole('button', { name, exact: true });
    await tool('Draw a point').tap();
    await expect(canvas).toHaveAttribute('data-draw', 'point');
    await page.touchscreen.tap(at(0, 0).x, at(0, 0).y);
    await expect(page.locator(title)).toHaveText('Point');
    await tool('Draw a line').tap();
    await expect(canvas).toHaveAttribute('data-draw', 'linestring');
    for (const [dx, dy] of [
      [-80, 20],
      [0, 60],
      [80, 20],
    ] as const) {
      await page.touchscreen.tap(at(dx, dy).x, at(dx, dy).y);
    }
    await tool('Finish the shape').tap();
    await expect(page.locator(title)).toHaveText('2 features');
    // Nothing on a phone is behind a hover: the sentence beside the tools
    // says "Tap", and Undo is a button on the screen.
    await expect(page.locator('.maptools__hint')).toContainText('Tap');
    await tool('Undo').tap();
    await expect(page.locator(title)).toHaveText('Point');
  });

  test('Send hands the link to the sheet of apps, inside the tap', async ({ page }) => {
    // A function in the place of the system's sheet, which notes what it
    // was given and whether a press was being handled: a phone opens the
    // sheet only then.
    await page.addInitScript(() => {
      const shared: { data: ShareData; inPress: boolean }[] = [];
      (window as unknown as { __shared: typeof shared }).__shared = shared;
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: (data: ShareData) => {
          // eslint-disable-next-line @typescript-eslint/no-deprecated -- the one way to ask
          shared.push({ data, inPress: window.event?.type === 'click' });
          return Promise.resolve();
        },
      });
    });
    await page.goto(`./#g=${BUILDING_STRING}`);
    await expect(page.locator(title)).toHaveText('Polygon');
    await page.getByRole('button', { name: 'Share', exact: true }).tap();
    const dialog = page.locator('dialog.share');
    // The dialog is a sheet from the bottom, as wide as the screen.
    const size = page.viewportSize() ?? { width: 0, height: 0 };
    await expect
      .poll(async () => {
        const r = await dialog.boundingBox();
        return r && [Math.round(r.width), Math.round(r.y + r.height)];
      })
      .toEqual([size.width, size.height]);
    await dialog.locator('[data-share="send"]').tap();
    const shared = await page.evaluate(
      () => (window as unknown as { __shared: { data: ShareData; inPress: boolean }[] }).__shared,
    );
    expect(shared).toHaveLength(1);
    expect(shared[0]?.inPress).toBe(true);
    expect(shared[0]?.data.url).toBe(page.url());
    expect(shared[0]?.data.title).toBe('A geometry in the geotini playground');
  });
});

test.describe('with motion turned off', () => {
  test.use({ ...AS_PHONE, reducedMotion: 'reduce' });

  test('the sheet and the controls change at once', async ({ page }) => {
    await page.goto('./');
    await mapSettled(page);
    const durations = await page.evaluate(() => {
      const of = (sel: string): string[] => {
        const el = document.querySelector(sel);
        if (!el) throw new Error(`${sel} is missing`);
        const style = getComputedStyle(el);
        return [...style.transitionDuration.split(', '), ...style.animationDuration.split(', ')];
      };
      return ['.panel', '.tab', '.chip', '.icon-button'].flatMap(of);
    });
    expect(durations.filter((d) => parseFloat(d) !== 0)).toEqual([]);
    // The sheet is at its new height in the frame it is asked for.
    await page.locator('.panel__handle').focus();
    await page.keyboard.press('ArrowUp');
    const bar = await page.locator('.bar').boundingBox();
    const full = (page.viewportSize()?.height ?? 0) - (bar?.height ?? 0);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    expect(await sheetHeight(page)).toBe(full);
  });
});
