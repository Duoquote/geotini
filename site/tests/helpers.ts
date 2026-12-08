import { readFile } from 'node:fs/promises';
import { expect, type CDPSession, type Locator, type Page } from '@playwright/test';

export const SIZES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
} as const;

/**
 * A phone, for `test.use`: its screen, touch, and what else a browser does
 * as one. Playwright's Firefox has no phone to be and refuses `isMobile`,
 * so there it is the screen and the touch.
 */
export const AS_PHONE = {
  viewport: SIZES.phone,
  hasTouch: true,
  isMobile: async (
    { browserName }: { browserName: string },
    use: (value: boolean) => Promise<void>,
  ): Promise<void> => use(browserName !== 'firefox'),
};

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
 * Answers every request to the tile server, so a test needs no network and
 * the map still starts, takes our layers and settles. The style has one
 * source with the basemap's attribution, as the real ones do, and one layer
 * that draws from it, since the map credits only sources it uses. Its tiles
 * are empty.
 */
export async function stubBasemap(page: Page): Promise<void> {
  await page.route('https://tiles.openfreemap.org/**', (route) => {
    // A tile of the basemap: an empty one.
    if (route.request().url().endsWith('.pbf')) {
      return route.fulfill({ contentType: 'application/x-protobuf', body: Buffer.alloc(0) });
    }
    return route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        version: 8,
        sources: {
          openmaptiles: {
            type: 'vector',
            tiles: ['https://tiles.openfreemap.org/planet/{z}/{x}/{y}.pbf'],
            attribution:
              '<a href="https://openfreemap.org">OpenFreeMap</a> <a href="https://www.openmaptiles.org/">&copy; OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
          },
        },
        layers: [{ id: 'water', type: 'fill', source: 'openmaptiles', 'source-layer': 'water' }],
      }),
    });
  });
}

/** Fails the test on any console error or uncaught exception from here on. */
export function failOnErrors(page: Page): void {
  page.on('console', (m) => {
    // WebKit says this about index.html on every load, as an error.
    // `interactive-widget` is for Chromium on Android, where it makes the
    // keyboard shrink the page and not cover it. Safari has no such key.
    if (m.text().includes('"interactive-widget" not recognized')) return;
    // Firefox's test agent (juggler, Playwright's own) says this when a page
    // goes somewhere else while one of its workers is still being fetched.
    // It isn't the page's: the address in it is the agent's.
    if (m.text().includes('chrome://juggler/')) return;
    if (m.type() === 'error') throw new Error(`console error: ${m.text()}`);
  });
  page.on('pageerror', (e) => {
    throw e;
  });
}

/**
 * The geotini tab with a string per feature, as it is for someone who
 * picked that on an earlier visit. A document of several features is one
 * string otherwise (tests/whole.spec.ts has that). The specs about the
 * features' own strings start with this: the list and its rows, the links
 * of several strings, and every test that reads how many features there
 * are off the summary, which names the one string's type otherwise.
 */
export async function perFeature(page: Page): Promise<void> {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('geotini:mode', 'each');
    } catch {
      // A page without storage: an embed in a frame of another site.
    }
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

/** Where a longitude and latitude is on the page, in pixels. */
export const placeOf = (page: Page, lng: number, lat: number): Promise<{ x: number; y: number }> =>
  mapCanvas(page).evaluate(
    (el, [x, y]) => {
      const box = el.getBoundingClientRect();
      const [px, py] = (
        el as HTMLElement & { project: (lng: number, lat: number) => [number, number] }
      ).project(x ?? 0, y ?? 0);
      return { x: box.left + px, y: box.top + py };
    },
    [lng, lat],
  );

export interface TestFeature {
  type: 'Feature';
  id?: string | number;
  properties: Record<string, unknown>;
  geometry: { type: string; coordinates: unknown } | null;
}

/** The document's features, asked of the data worker: whichever tab is open. */
export const featuresOf = async (page: Page): Promise<TestFeature[]> => {
  // The canvas gets `features` with the map chunk, which a slow machine has
  // a moment after the panel.
  await expect(page.locator('.mapview')).toHaveAttribute('data-state', 'ready', {
    timeout: 30_000,
  });
  return (
    JSON.parse(
      await mapCanvas(page).evaluate((el) =>
        (el as HTMLElement & { features: () => Promise<string> }).features(),
      ),
    ) as { features: TestFeature[] }
  ).features;
};

/** All of the text in the GeoJSON tab's editor, also the lines that aren't drawn. */
export async function editorText(page: Page): Promise<string> {
  await expect(page.locator('.editor .cm-content')).toBeVisible();
  return page
    .locator('.editor')
    .evaluate((el) => (el as HTMLElement & { text: () => string }).text());
}

/** The GeoJSON tab's editor, to type into. */
export const editorBox = (page: Page): Locator => page.locator('.editor .cm-content');

/** A file from tests/fixtures. */
export const fixture = (name: string): Promise<Buffer> =>
  readFile(new URL(`./fixtures/${name}`, import.meta.url));

/** Picks a file in the Open button's file picker. */
export async function pick(page: Page, name: string, content: Buffer | string): Promise<void> {
  await page.locator('input[type=file]').setInputFiles({
    name,
    mimeType: 'application/octet-stream',
    buffer: typeof content === 'string' ? Buffer.from(content) : content,
  });
}

/** Drags files over the page, and drops them unless told to stop over it. */
export async function drop(
  page: Page,
  files: { name: string; content: Buffer | string }[],
  { hover = false } = {},
): Promise<void> {
  const data = await page.evaluateHandle(
    (list) => {
      const transfer = new DataTransfer();
      for (const f of list) {
        const bytes = Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0));
        transfer.items.add(new File([bytes], f.name));
      }
      return transfer;
    },
    files.map((f) => ({ name: f.name, base64: Buffer.from(f.content).toString('base64') })),
  );
  await page.dispatchEvent('.app', 'dragenter', { dataTransfer: data });
  await page.dispatchEvent('.app', 'dragover', { dataTransfer: data });
  if (!hover) await page.dispatchEvent('.app', 'drop', { dataTransfer: data });
}

/**
 * Pastes text into a box, the way Ctrl+V does with the focus in it, or
 * onto any other part of the page.
 */
export async function paste(page: Page, selector: string, text: string): Promise<void> {
  await page.locator(selector).evaluate((el, value) => {
    const data = new DataTransfer();
    data.setData('text/plain', value);
    const event = new ClipboardEvent('paste', {
      clipboardData: data,
      // Firefox makes the event's clipboard from these two, and leaves the
      // one above out.
      dataType: 'text/plain',
      data: value,
      bubbles: true,
      cancelable: true,
    } as ClipboardEventInit);
    // What the browser does itself when nobody stopped the paste.
    if (el.dispatchEvent(event) && el instanceof HTMLTextAreaElement && !el.readOnly) {
      el.setRangeText(value, el.selectionStart, el.selectionEnd, 'end');
      el.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }
  }, text);
}

/** The value of a row of the facts about an opened file. */
export const fact = (page: Page, label: string): Locator =>
  page.locator('.facts dt', { hasText: new RegExp(`^${label}$`) }).locator('+ dd');

/** Waits until the map has drawn the document the panel shows, and returns its rows on the map. */
export async function drawn(page: Page, timeout = 30_000): Promise<number[]> {
  await mapSettled(page, timeout);
  // The map says which revision of the document it has drawn, and the
  // panel which one it shows.
  await expect
    .poll(
      () =>
        page.locator('.mapview').evaluate((el) => {
          const canvas = el.querySelector<HTMLElement>('.mapview__canvas');
          return el.dataset.revision !== undefined && canvas?.dataset.drawn === el.dataset.revision;
        }),
      { timeout },
    )
    .toBe(true);
  await mapSettled(page, timeout);
  return mapCanvas(page).evaluate((el) =>
    (el as HTMLElement & { rowsAt: () => number[] }).rowsAt(),
  );
}

/** The engine a page runs in. */
export const engine = (page: Page): string =>
  page.context().browser()?.browserType().name() ?? 'chromium';

/**
 * A finger put down in one place, moved to another and lifted.
 *
 * In Chromium it goes through the DevTools protocol: real touches, which
 * become the pointer events the page listens to, the way they do on a
 * phone. The other browsers have no such door, so there the events a touch
 * makes are made in the page: the pointer events, then the touch events,
 * all at the element the finger went down on, as a touch has them.
 */
export async function swipe(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  ms = 240,
  steps = 12,
): Promise<void> {
  if (engine(page) !== 'chromium') {
    await page.evaluate(
      async ({ from, to, ms, steps }) => {
        const target = document.elementFromPoint(from.x, from.y) ?? document.body;
        const fire = (kind: 'start' | 'move' | 'end', x: number, y: number): void => {
          const pointer = { start: 'pointerdown', move: 'pointermove', end: 'pointerup' }[kind];
          target.dispatchEvent(
            new PointerEvent(pointer, {
              bubbles: true,
              cancelable: true,
              composed: true,
              pointerId: 7,
              pointerType: 'touch',
              isPrimary: true,
              clientX: x,
              clientY: y,
              button: kind === 'move' ? -1 : 0,
              buttons: kind === 'end' ? 0 : 1,
            }),
          );
          if (typeof TouchEvent !== 'function') return;
          // WebKit has the old way to make a touch and refuses the new one.
          // Firefox has both, and its old one puts the touch at 0, 0.
          type Old = {
            createTouch?: (view: Window, target: EventTarget, id: number, pageX: number, pageY: number, screenX: number, screenY: number) => Touch; // prettier-ignore
            createTouchList?: (...touches: Touch[]) => TouchList;
          };
          const old = document as unknown as Old;
          let touch: Touch;
          let made = true;
          try {
            touch = new Touch({ identifier: 7, target, clientX: x, clientY: y, pageX: x, pageY: y }); // prettier-ignore
          } catch {
            if (!old.createTouch) return;
            touch = old.createTouch(window, target, 7, x, y, x, y);
            made = false;
          }
          const list = (touches: Touch[]): Touch[] =>
            !made && old.createTouchList
              ? (old.createTouchList(...touches) as unknown as Touch[])
              : touches;
          const down = list(kind === 'end' ? [] : [touch]);
          target.dispatchEvent(
            new TouchEvent(`touch${kind}`, {
              bubbles: true,
              cancelable: true,
              composed: true,
              touches: down,
              targetTouches: down,
              changedTouches: list([touch]),
            }),
          );
        };
        fire('start', from.x, from.y);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          fire('move', from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t);
          // Never in no time at all: a flick has a speed, which is asked of
          // the times of its events.
          await new Promise((r) => setTimeout(r, Math.max(4, ms / steps)));
        }
        fire('end', to.x, to.y);
      },
      { from, to, ms, steps },
    );
    return;
  }
  const cdp: CDPSession = await page.context().newCDPSession(page);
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
  await cdp.detach();
}

/** A write to the clipboard, as the page asked for it. */
export interface Copied {
  /** The text, once the page has given it. */
  text: string | null;
  /** True when the clipboard was asked while the press was still being handled. */
  inPress: boolean;
  /** `write` takes text that is still on its way, `writeText` doesn't. */
  how: 'write' | 'writeText';
}

/**
 * Notes every write to the clipboard from here on: what, how, and whether
 * it was asked for inside the press. Safari gives the clipboard only then,
 * and Playwright's WebKit doesn't hold a page to that, so the test has to.
 *
 * In WebKit the write stops here. Playwright's WebKit has no clipboard of
 * its own to read back, and the one of the machine isn't a test's to use.
 * Chromium and Firefox write to theirs as well, and `clipboard` reads it.
 */
export async function watchCopies(page: Page): Promise<void> {
  await page.addInitScript(
    (real) => {
      const copies: { text: string | null; inPress: boolean; how: string }[] = [];
      (window as unknown as { __copies: typeof copies }).__copies = copies;
      const proto = Clipboard.prototype;
      /* eslint-disable @typescript-eslint/unbound-method, @typescript-eslint/no-deprecated --
         the two are called with their clipboard below, and window.event is
         the one way to ask whether a press is being handled right now */
      const write = proto.write;
      const writeText = proto.writeText;
      // The event that is being handled right now, if one is.
      const pressed = (): boolean => window.event?.type === 'click';
      /* eslint-enable @typescript-eslint/unbound-method, @typescript-eslint/no-deprecated */
      proto.write = function (items: ClipboardItem[]): Promise<void> {
        const entry = { text: null as string | null, inPress: pressed(), how: 'write' };
        copies.push(entry);
        const item = items[0];
        const read = item
          ? item
              .getType('text/plain')
              .then((blob) => blob.text())
              .then((text) => void (entry.text = text))
          : Promise.resolve();
        return real ? write.call(this, items).then(() => read) : read;
      };
      proto.writeText = function (text: string): Promise<void> {
        copies.push({ text, inPress: pressed(), how: 'writeText' });
        return real ? writeText.call(this, text) : Promise.resolve();
      };
    },
    engine(page) !== 'webkit',
  );
}

/** The writes `watchCopies` has seen. */
export const copies = (page: Page): Promise<Copied[]> =>
  page.evaluate(() => (window as unknown as { __copies?: Copied[] }).__copies ?? []);

/**
 * What is on the clipboard. Windows hands text back with its own line ends.
 * In WebKit it is what the page last gave it, which needs `watchCopies`.
 */
export async function clipboard(page: Page): Promise<string> {
  const text =
    engine(page) === 'webkit'
      ? ((await copies(page)).at(-1)?.text ?? '')
      : await page.evaluate(() => navigator.clipboard.readText());
  return text.replace(/\r\n/g, '\n');
}
