import { expect, type Locator, type Page } from '@playwright/test';

export const SIZES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
} as const;

// The building of the repository README, and the string it encodes to at
// precision 6.
export const BUILDING = {
  type: 'Polygon',
  coordinates: [
    [
      [14.42267, 50.085635],
      [14.422729, 50.085679],
      [14.42269, 50.085718],
      [14.422664, 50.085719],
      [14.422621, 50.085681],
      [14.42267, 50.085635],
    ],
  ],
};
export const BUILDING_STRING = 'U6-EgwypdYOSOLEubRTJXU';

/**
 * Answers every request to the tile server with an empty style, so a test
 * needs no network and the map still starts, takes our layers and settles.
 */
export async function stubBasemap(page: Page): Promise<void> {
  await page.route('https://tiles.openfreemap.org/**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
    }),
  );
}

/** Fails the test on any console error or uncaught exception from here on. */
export function failOnErrors(page: Page): void {
  page.on('console', (m) => {
    if (m.type() === 'error') throw new Error(`console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    throw e;
  });
}

export const mapCanvas = (page: Page): Locator => page.locator('.mapview__canvas');

/** Waits until the map has drawn everything it was given. */
export async function mapSettled(page: Page, timeout = 30_000): Promise<void> {
  await expect(page.locator('.mapview')).toHaveAttribute('data-state', 'ready', { timeout });
  await expect(mapCanvas(page)).toHaveAttribute('data-idle', 'true', { timeout });
}

export const sheetHeight = (page: Page): Promise<number> =>
  page.locator('.panel').evaluate((el) => Math.round(el.getBoundingClientRect().height));
