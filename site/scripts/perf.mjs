// Measures the built site against the time budgets of DESIGN.md.
// `npm run perf` builds first. It needs the network: the basemap is real.
//
// The phone profile is Lighthouse's: CPU slowed 4 times, and a connection of
// 1.6 Mbit/s down, 750 kbit/s up and 150 ms round trip, nothing cached.
//
//   panel    from the start of navigation until the text box is on screen
//   works    until text put in the box at that moment has its result shown
//            (so the codec chunk is in and ran)
//   map      until the map exists and takes gestures
//   drawn    until the basemap has finished drawing
//   typing   one keystroke in a text of that size. The text goes to the
//            data worker and the answer comes back, so there are three
//            numbers: how long the keystroke holds the main thread, how
//            long until the panel has the answer, and how much of that the
//            worker spent converting. The map redraws in a later frame and
//            isn't in these.
//
//   node scripts/perf.mjs            the table
//   node scripts/perf.mjs --runs 9   more runs per profile (default 5)

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const runs = Number(process.argv[process.argv.indexOf('--runs') + 1]) || 5;
const port = 4174;
const base = process.env.SITE_BASE ?? '/geotini/';
const url = `http://localhost:${port}${base}`;

const server = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url))], {
  env: { ...process.env, PORT: String(port), SITE_BASE: base },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve) => server.stdout.once('data', resolve));

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const ms = (v) => `${Math.round(v).toLocaleString('en-US')} ms`.padStart(10);

const PROFILES = {
  'phone, slow 4G, CPU 4x': {
    viewport: { width: 390, height: 844 },
    mobile: true,
    cpu: 4,
    net: { latency: 150, down: 1.6e6 / 8, up: 750e3 / 8 },
  },
  'desktop, no throttling': { viewport: { width: 1440, height: 900 }, mobile: false, cpu: 1 },
};

async function open(browser, profile) {
  const context = await browser.newContext({
    viewport: profile.viewport,
    isMobile: profile.mobile,
    hasTouch: profile.mobile,
    deviceScaleFactor: profile.mobile ? 2 : 1,
  });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  if (profile.net) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: profile.net.latency,
      downloadThroughput: profile.net.down,
      uploadThroughput: profile.net.up,
    });
  }
  return { context, page };
}

// Runs in the page: resolves with the time each milestone was reached.
function milestones() {
  return new Promise((resolve) => {
    const out = {};
    const building = 'U6-EgwypdYOSOLEubRTJXU';
    const tick = () => {
      const box = document.querySelector('.field__input');
      if (box && out.panel === undefined) {
        out.panel = performance.now();
        // Put a string in at the first moment a person could.
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(
          box,
          building,
        );
        box.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }
      if (out.works === undefined && document.querySelector('.summary__big')) {
        out.works = performance.now();
      }
      const view = document.querySelector('.mapview');
      if (out.map === undefined && view?.dataset.state === 'ready') out.map = performance.now();
      const canvas = document.querySelector('.mapview__canvas');
      if (out.map !== undefined && canvas?.dataset.idle === 'true') {
        out.drawn = performance.now();
        resolve(out);
        return;
      }
      requestAnimationFrame(tick);
    };
    tick();
  });
}

// Runs in the page: the times of one keystroke at the end of `text`.
async function keystrokes({ tabName, text, edits }) {
  document.getElementById(`tab-${tabName}`).click();
  await new Promise((r) => setTimeout(r, 50));
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
  // The panel renders in a microtask after the handler returns.
  const rendered = async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  };
  // The answer is in the panel when the document's revision has changed.
  const view = document.querySelector('.mapview');
  const answered = () =>
    new Promise((resolve) => {
      const before = view.dataset.revision;
      const observer = new MutationObserver(() => {
        if (view.dataset.revision === before) return;
        observer.disconnect();
        void document.body.offsetHeight;
        resolve(performance.now());
      });
      observer.observe(view, { attributes: true, attributeFilter: ['data-revision'] });
    });
  const times = [];
  for (const edit of [text, ...edits]) {
    const box = document.querySelector('.field__input');
    const answer = answered();
    const t0 = performance.now();
    set.call(box, edit);
    box.dispatchEvent(new InputEvent('input', { bubbles: true }));
    await rendered();
    void document.body.offsetHeight;
    const held = performance.now() - t0;
    const round = (await answer) - t0;
    times.push({ held, round, worker: window.__timings.convert });
    // Let the map finish with this edit, so that the next one is timed on
    // a main thread that has nothing else to do.
    const canvas = document.querySelector('.mapview__canvas');
    const settled = () =>
      canvas.dataset.idle === 'true' && canvas.dataset.drawn === view.dataset.revision;
    for (let i = 0; i < 300 && !settled(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
  return times.slice(1);
}

// Runs in the page: the times of one key in the GeoJSON tab's editor, with
// the caret where a digit more is still a number. The editor does part of
// its work in the frame after the key, so that frame's work is in `held`.
// It reads the text when the keys have paused, so `round` has that pause.
async function editorKeys({ count }) {
  const view = document.querySelector('.mapview');
  const canvas = document.querySelector('.mapview__canvas');
  const times = [];
  for (let k = 0; k < count; k++) {
    const before = view.dataset.revision;
    const answer = new Promise((resolve) => {
      const observer = new MutationObserver(() => {
        if (view.dataset.revision === before) return;
        observer.disconnect();
        resolve(performance.now());
      });
      observer.observe(view, { attributes: true, attributeFilter: ['data-revision'] });
    });
    const t0 = performance.now();
    document.execCommand('insertText', false, String(k % 10));
    for (let i = 0; i < 8; i++) await Promise.resolve();
    void document.body.offsetHeight;
    const now = performance.now() - t0;
    const frame = await new Promise((resolve) =>
      requestAnimationFrame(() => {
        const start = performance.now();
        setTimeout(() => resolve(performance.now() - start), 0);
      }),
    );
    const round = (await answer) - t0;
    times.push({ held: now + frame, round, worker: window.__timings.convert });
    const settled = () =>
      canvas.dataset.idle === 'true' && canvas.dataset.drawn === view.dataset.revision;
    for (let i = 0; i < 300 && !settled(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  }
  return times.slice(1);
}

// A FeatureCollection of small polygons, about `bytes` long.
function collection(bytes) {
  const features = [];
  let size = 0;
  for (let i = 0; size < bytes; i++) {
    const x = 14.4 + (i % 40) * 0.001;
    const y = 50.08 + Math.floor(i / 40) * 0.001;
    const r = (v) => Math.round(v * 1e6) / 1e6;
    const feature = {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [r(x), r(y)],
            [r(x + 0.0004), r(y + 0.00003)],
            [r(x + 0.00043), r(y + 0.0003)],
            [r(x + 0.00002), r(y + 0.00033)],
            [r(x), r(y)],
          ],
        ],
      },
    };
    features.push(feature);
    size += JSON.stringify(feature).length + 1;
  }
  return { type: 'FeatureCollection', features };
}

const browser = await chromium.launch();
try {
  for (const [name, profile] of Object.entries(PROFILES)) {
    const marks = [];
    for (let i = 0; i < runs; i++) {
      const { context, page } = await open(browser, profile);
      await page.goto(url, { waitUntil: 'commit' });
      marks.push(await page.evaluate(milestones));
      await context.close();
    }
    console.log(`\n${name} (median of ${runs})`);
    for (const key of ['panel', 'works', 'map', 'drawn']) {
      console.log(`  ${key.padEnd(8)}${ms(median(marks.map((m) => m[key])))}`);
    }

    const { context, page } = await open(browser, { ...profile, net: undefined });
    await page.goto(url);
    await page.waitForSelector('.mapview__canvas[data-idle="true"]');
    const report = (typed, label) => {
      const of = (key) => ms(median(typed.map((t) => t[key])));
      console.log(
        `  typing  held ${of('held')}  answered ${of('round')}  worker ${of('worker')}  in ${label}`,
      );
    };
    // A string of 22 characters with its last one changed: 12 other
    // strings of the same building, each valid.
    const building = 'U6-EgwypdYOSOLEubRTJXU';
    const strings = ['U6-EgwypdYOSOLEubRTJXU', 'U6-EgwypdYOSOLEubRTJXQ'];
    report(
      await page.evaluate(keystrokes, {
        tabName: 'geotini',
        text: building,
        edits: Array.from({ length: 12 }, (_, k) => strings[(k + 1) % 2]),
      }),
      'a string of 22 characters',
    );
    // The GeoJSON tab's editor: a digit typed at the end of the last
    // coordinate, 12 times. One line of minified text, and the same
    // features over many lines, which is what the editor shows a document
    // that came from a file as.
    await page.locator('#tab-geojson').click();
    const box = page.locator('.editor .cm-content');
    await box.waitFor();
    for (const [bytes, space] of [
      [1_000, 0],
      [100_000, 0],
      [31_250, 2],
      [300_000, 2],
    ]) {
      const json = JSON.stringify(collection(bytes), null, space);
      // Pasted over what is there, the way a person would put it in.
      await box.click();
      await page.keyboard.press('Control+A');
      await box.evaluate((el, value) => {
        const data = new DataTransfer();
        data.setData('text/plain', value);
        el.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
      }, json);
      await page.waitForFunction(
        (length) => document.querySelector('.editor').text().length === length,
        json.length,
      );
      await page.waitForFunction(
        () => {
          const canvas = document.querySelector('.mapview__canvas');
          return (
            canvas.dataset.idle === 'true' &&
            canvas.dataset.drawn === document.querySelector('.mapview').dataset.revision
          );
        },
        null,
        { timeout: 60_000 },
      );
      // The caret to just after the last number of the text.
      await box.click();
      await page.keyboard.press('Control+End');
      const back = json.length - json.search(/\d\D*$/) - 1;
      for (let i = 0; i < back; i++) await page.keyboard.press('ArrowLeft');
      report(
        await page.evaluate(editorKeys, { count: 13 }),
        `${(json.length / 1000).toFixed(0)} kB of GeoJSON in the editor, ${space ? 'over many lines' : 'on one line'}`,
      );
    }
    await context.close();
  }
} finally {
  await browser.close();
  server.kill();
}
