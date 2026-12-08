// Loads big files into the built site and measures what DESIGN.md has
// budgets for. `npm run bench` builds first. It makes its files with
// scripts/gen.mjs into .bench/ the first time, about 250 MB.
//
//   summary   from the file being picked until the panel has its counts
//   drawn     until the map has drawn a frame with every tile of the file
//   sizes     until the strings are counted too
//   longest   the longest task on the main thread in that time, and the
//             longest gap between two frames
//   memory    the most memory the tab's process had (the operating
//             system's peak working set), and the most JavaScript heap of
//             the page and its workers together, sampled ten times a second
//   gzip      until the two sizes through gzip are there too, which is a
//             second pass over the strings
//   again     from an option changing until every string is written and
//             counted again at it, with the longest main-thread task in
//             that time: the precision goes from 6 to 5
//   frames    time between frames while the map is zoomed and panned over
//             the loaded file
//   edit      a feature picked in the list, the Edit tool, and one of its
//             positions dragged, three times: from the pointer going up
//             until the panel has the document with the change, the data
//             worker's and the tiler's share of that, until the map has
//             drawn it from its tiles, and the longest main-thread task
//             and frame gap of the three. Then the same for an undo
//   export    the document written as a file through the Share dialog:
//             indented GeoJSON, its strings and a CSV, each from the press
//             until the dialog says it is written, with the size of the
//             file, the reports of progress, and the longest main-thread
//             task and frame gap in that time. The file is one of the
//             browser's private file system, in the place of the one a
//             person would pick, so the worker writes it the same way
//   one       the document as one string: from the press on Whole until
//             the page has the string, and until its sizes are counted too,
//             with the reports of progress, the longest main-thread task
//             and frame gap, and the most memory the tab's process had by
//             then. The steps before it run with a string per feature
//
// The basemap is stubbed, as in the smoke tests, so the numbers are ours
// and not the tile server's. Every run is a fresh browser, so a peak is one
// file's peak.
//
//   node scripts/bench.mjs                    every file, both profiles
//   node scripts/bench.mjs --only mixed-10mb  one file
//   node scripts/bench.mjs --whole            GeoJSON read with one JSON.parse
//   node scripts/bench.mjs --runs 3           more runs each (default 1), median reported
//   node scripts/bench.mjs --headed           with a window, on the real GPU
//   node scripts/bench.mjs --no-edit --no-export --no-one   without those phases

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { features, write } from './gen.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const value = (name) =>
  args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined;

const runs = Number(value('runs')) || 1;
const only = value('only');
const whole = flag('whole');
const port = 4175;
const base = process.env.SITE_BASE ?? '/geotini/';
// pick=0: every export goes through the picker's path, whatever the size.
const url = `http://localhost:${port}${base}?pick=0${whole ? '&parse=whole' : ''}`;
const dir = fileURLToPath(new URL('../.bench/', import.meta.url));

const FILES = [
  { name: 'mixed-10mb', make: { kind: 'mixed', bytes: 10e6 } },
  { name: 'mixed-100mb', make: { kind: 'mixed', bytes: 100e6 } },
  { name: 'points-1m', make: { kind: 'points', count: 1e6 } },
].filter((f) => !only || f.name === only);

const PROFILES = {
  desktop: { viewport: { width: 1440, height: 900 }, mobile: false, cpu: 1 },
  'phone, CPU 4x': { viewport: { width: 390, height: 844 }, mobile: true, cpu: 4 },
};

mkdirSync(dir, { recursive: true });
for (const file of FILES) {
  file.path = `${dir}${file.name}.geojson`;
  if (!existsSync(file.path)) {
    process.stdout.write(`making ${file.name}.geojson ... `);
    const made = write(file.path, file.make);
    console.log(`${made.features.toLocaleString('en-US')} features`);
  }
  file.bytes = statSync(file.path).size;
}

const server = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url))], {
  env: { ...process.env, PORT: String(port), SITE_BASE: base },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve) => server.stdout.once('data', resolve));

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];

// The most memory a process has had, from the operating system.
function peakBytes(pid) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell.exe',
        ['-NoProfile', '-Command', `(Get-Process -Id ${pid}).PeakWorkingSet64`],
        { encoding: 'utf8' },
      );
      return Number(out.trim());
    }
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    return Number(/VmHWM:\s+(\d+) kB/.exec(status)?.[1] ?? NaN) * 1024;
  } catch {
    return NaN;
  }
}

// Runs in the page: watches for the milestones and the stalls.
function watch() {
  const state = { t0: 0, marks: {}, longest: 0, gap: 0, tasks: 0 };
  window.__bench = state;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      if (state.t0 === 0 || entry.startTime < state.t0) continue;
      state.tasks++;
      if (entry.duration > state.longest) state.longest = entry.duration;
    }
  }).observe({ type: 'longtask' });
  // Which script a slow frame was spent in, for --why.
  state.slow = [];
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (state.t0 === 0 || entry.startTime < state.t0) continue;
        state.slow.push({
          ms: Math.round(entry.duration),
          at: Math.round(entry.startTime - state.t0),
          // How much of it was the frame itself: style, layout and paint.
          render: entry.renderStart
            ? Math.round(entry.startTime + entry.duration - entry.renderStart)
            : 0,
          layout: entry.styleAndLayoutStart
            ? Math.round(entry.startTime + entry.duration - entry.styleAndLayoutStart)
            : 0,
          scripts: entry.scripts.map(
            (x) =>
              `${Math.round(x.duration)} ms ${x.invoker} ${x.sourceFunctionName} ${x.sourceURL.split('/').pop()}`,
          ),
        });
      }
    }).observe({ type: 'long-animation-frame' });
  } catch {
    // An older Chromium: no attribution.
  }
  document.querySelector('input[type=file]').addEventListener(
    'change',
    () => {
      state.t0 = performance.now();
      state.last = state.t0;
    },
    true,
  );
  const before = document.querySelector('.mapview__canvas').dataset.drawn;
  const tick = () => {
    const now = performance.now();
    if (state.t0 > 0) {
      if (now - state.last > state.gap) state.gap = now - state.last;
      state.last = now;
      const m = state.marks;
      const summary = document.querySelector('.summary');
      const loaded =
        summary && !summary.hasAttribute('data-loading') && document.querySelector('.facts');
      if (loaded && m.summary === undefined) m.summary = now - state.t0;
      const drawn = document.querySelector('.mapview__canvas').dataset.drawn;
      if (loaded && drawn !== undefined && drawn !== before && m.drawn === undefined) {
        m.drawn = now - state.t0;
      }
      if (
        loaded &&
        m.sizes === undefined &&
        document.querySelector('.summary__big:not(.summary__big--wait)')
      ) {
        m.sizes = now - state.t0;
      }
      // The two sizes through gzip come after the counts, in a pass of
      // their own. The Sizes table has them when its last cell is a number.
      if (m.sizes !== undefined && m.zipped === undefined) {
        const cell = document.querySelector('.sizes tbody td:last-child');
        if (cell && /\d/.test(cell.textContent)) m.zipped = now - state.t0;
      }
      if (document.querySelector('[data-load-error]'))
        m.error = document.querySelector('[data-load-error]').textContent;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

// Runs in the page: frame times while something moves the map.
function frames(ms) {
  return new Promise((resolve) => {
    const times = [];
    let last = performance.now();
    const end = last + ms;
    const tick = () => {
      const now = performance.now();
      times.push(now - last);
      last = now;
      if (now < end) requestAnimationFrame(tick);
      else resolve(times);
    };
    requestAnimationFrame(tick);
  });
}

// The first feature of a generated file that has a position to drag, and
// that position: a line's middle one, or the point itself.
function target(kind) {
  let row = 0;
  for (const feature of features(kind, 1)) {
    const { type, coordinates } = feature.geometry;
    if (type === 'Point' && kind === 'points') return { row, at: coordinates };
    if (type === 'LineString') return { row, at: coordinates[coordinates.length >> 1] };
    row++;
  }
  throw new Error('no feature to edit');
}

async function editing(page, file) {
  const { row, at } = target(file.make.kind);
  const canvas = page.locator('.mapview__canvas');
  const settled = () =>
    page.waitForFunction(
      () => {
        const c = document.querySelector('.mapview__canvas');
        return (
          c.dataset.idle === 'true' &&
          c.dataset.drawn === document.querySelector('.mapview').dataset.revision
        );
      },
      null,
      { timeout: 120_000 },
    );
  await settled();
  await page.locator(`[data-row="${row}"] .row__main`).click();
  await settled();
  await page.locator('button[aria-label="Edit the selected feature"]').click();
  await page.waitForSelector(`.mapview__canvas[data-hidden="${row}"]`, { timeout: 60_000 });
  await settled();
  const place = () =>
    canvas.evaluate((el, [lng, lat]) => {
      const box = el.getBoundingClientRect();
      const [x, y] = el.project(lng, lat);
      return { x: box.left + x, y: box.top + y };
    }, at);
  const reset = () =>
    page.evaluate(() => {
      delete window.__timings.editDrawn;
      window.__bench.longest = 0;
      window.__bench.gap = 0;
      window.__bench.last = performance.now();
    });
  const read = async () => {
    await page.waitForFunction(() => window.__timings.editDrawn !== undefined, null, {
      timeout: 120_000,
      polling: 50,
    });
    // A frame more, so that a task that ended with the drawing is counted.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 60))));
    return page.evaluate(() => ({
      panel: window.__timings.edit,
      worker: window.__timings.editWorker,
      tiler: window.__timings.tiler,
      drawn: window.__timings.editDrawn,
      longest: window.__bench.longest,
      gap: window.__bench.gap,
    }));
  };
  const commits = [];
  let from = await place();
  for (let i = 0; i < 3; i++) {
    const to = { x: from.x + (i % 2 ? -24 : 24), y: from.y + (i % 2 ? 18 : -18) };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
    await page.mouse.move(to.x, to.y, { steps: 4 });
    // The clock is the page's, from the pointer going up.
    await reset();
    await page.mouse.up();
    commits.push(await read());
    await settled();
    from = to;
  }
  await reset();
  await page.locator('button[aria-label="Undo"]').click();
  const undo = await read();
  await settled();
  await page.keyboard.press('Escape');
  const of = (key) => median(commits.map((c) => c[key]));
  return {
    row,
    panel: of('panel'),
    worker: of('worker'),
    tiler: of('tiler'),
    drawn: of('drawn'),
    longest: Math.max(...commits.map((c) => c.longest)),
    gap: Math.max(...commits.map((c) => c.gap)),
    undo,
  };
}

// Runs in the page: presses a format in the dialog and waits for its file.
function exportOnce(format) {
  return new Promise((resolve) => {
    const dialog = document.querySelector('dialog.share');
    const reports = new Set();
    let seen = false;
    const t0 = performance.now();
    window.__bench.longest = 0;
    window.__bench.gap = 0;
    window.__bench.last = t0;
    const observer = new MutationObserver(() => {
      const status = dialog.querySelector('[data-share="writing"] .share__status');
      if (status) {
        seen = true;
        reports.add(status.textContent);
        return;
      }
      const done = dialog.querySelector('[data-share="written"], [data-share="not-written"]');
      if (!seen || !done) return;
      observer.disconnect();
      const ms = performance.now() - t0;
      const text = done.textContent;
      // A frame more, so that a task that ended with the message is counted.
      requestAnimationFrame(() =>
        setTimeout(
          () =>
            resolve({
              ms,
              text,
              reports: reports.size,
              longest: window.__bench.longest,
              gap: window.__bench.gap,
            }),
          60,
        ),
      );
    });
    observer.observe(dialog, { subtree: true, childList: true, characterData: true });
    dialog.querySelector(`.kind[data-format="${format}"]`).click();
  });
}

async function exporting(page) {
  // A file of the browser's own file system stands in for the picked one.
  await page.evaluate(() => {
    window.showSaveFilePicker = async (options) => {
      const root = await navigator.storage.getDirectory();
      window.__picked = options.suggestedName;
      return root.getFileHandle(options.suggestedName, { create: true });
    };
  });
  await page.locator('button[aria-label="Share"]').click();
  await page.locator('#share-tab-file').click();
  const out = {};
  for (const format of ['geojson', 'geotini', 'csv']) {
    const result = await page.evaluate(exportOnce, format);
    if (!/is written/.test(result.text)) throw new Error(`${format}: ${result.text}`);
    result.bytes = await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const size = (await (await root.getFileHandle(window.__picked)).getFile()).size;
      await root.removeEntry(window.__picked);
      return size;
    });
    out[format] = result;
  }
  await page.keyboard.press('Escape');
  return out;
}

async function run(file, profile, withFrames) {
  const browser = await chromium.launch({
    headless: !flag('headed'),
    // A GPU if there is one: the frame times are about drawing.
    args: [
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--use-angle=default',
      '--enable-precise-memory-info',
    ],
  });
  try {
    const context = await browser.newContext({
      viewport: profile.viewport,
      isMobile: profile.mobile,
      hasTouch: profile.mobile,
      deviceScaleFactor: profile.mobile ? 2 : 1,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await page.route('https://tiles.openfreemap.org/**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      }),
    );
    // A string per feature, as the page had it when the budgets were set:
    // the list is where a feature is picked, and the numbers of the steps
    // before stay comparable. One string for the document is a phase of its
    // own, at the end.
    await page.addInitScript(() => localStorage.setItem('geotini:mode', 'each'));
    const cdp = await context.newCDPSession(page);
    if (profile.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });

    // The workers are other targets. Their heaps are asked for through the
    // page's session.
    const workers = new Map();
    const waiting = new Map();
    let nextId = 1;
    cdp.on('Target.attachedToTarget', (e) => {
      workers.set(e.sessionId, e.targetInfo.url);
    });
    cdp.on('Target.detachedFromTarget', (e) => workers.delete(e.sessionId));
    cdp.on('Target.receivedMessageFromTarget', (e) => {
      const message = JSON.parse(e.message);
      if (message.error && process.env.BENCH_DEBUG) console.log('worker says', message.error);
      waiting.get(message.id)?.(message.result);
      waiting.delete(message.id);
    });
    await cdp.send('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: false,
    });
    const heapOf = (sessionId) =>
      new Promise((resolve) => {
        const id = nextId++;
        waiting.set(id, resolve);
        cdp
          .send('Target.sendMessageToTarget', {
            sessionId,
            message: JSON.stringify({ id, method: 'Runtime.getHeapUsage' }),
          })
          .catch(() => resolve(undefined));
        setTimeout(() => resolve(undefined), 80);
      });

    await page.goto(url);
    await page.waitForSelector('.mapview__canvas[data-idle="true"]');
    const gpu = await page.evaluate(() => {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl?.getExtension('WEBGL_debug_renderer_info');
      return info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : 'unknown';
    });
    await page.evaluate(watch);

    // A worker that is in the middle of a long task answers late, so this
    // sees the heaps between tasks, not inside them.
    let peakHeap = 0;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const main = await cdp.send('Runtime.getHeapUsage').catch(() => undefined);
        const others = await Promise.all([...workers.keys()].map(heapOf));
        let sum = 0;
        for (const h of [main, ...others]) if (h) sum += h.usedSize + (h.backingStorageSize ?? 0);
        if (sum > peakHeap) peakHeap = sum;
        await new Promise((r) => setTimeout(r, 100));
      }
    })();

    await page.setInputFiles('input[type=file]', file.path);
    // A phone asks before it reads a file over 50 MB. The clock starts
    // with the yes.
    if (profile.mobile && file.bytes > 50e6) {
      const yes = page.getByRole('button', { name: 'Open it' });
      await yes.waitFor();
      await page.evaluate(() => {
        window.__bench.t0 = performance.now();
        window.__bench.last = window.__bench.t0;
      });
      await yes.click();
    }
    await page.waitForFunction(
      () => window.__bench.marks.sizes !== undefined || window.__bench.marks.error,
      null,
      {
        timeout: 600_000,
        polling: 250,
      },
    );
    await page.waitForFunction(
      () => window.__bench.marks.drawn !== undefined || window.__bench.marks.error,
      null,
      {
        timeout: 600_000,
        polling: 250,
      },
    );
    await page.waitForFunction(
      () => window.__bench.marks.zipped !== undefined || window.__bench.marks.error,
      null,
      {
        timeout: 600_000,
        polling: 250,
      },
    );
    const result = await page.evaluate(() => ({
      ...window.__bench,
      work: { ...window.__timings },
    }));
    if (result.marks.error) throw new Error(result.marks.error);
    if (flag('why')) console.log(JSON.stringify(result.slow, null, 1));
    sampling = false;
    await sampler;

    // An option changes: the data worker writes every string again, and
    // the page only hears how far it is.
    await page.evaluate(() => {
      window.__bench.longest = 0;
      window.__bench.gap = 0;
      window.__bench.last = performance.now();
    });
    await page.selectOption('#opt-precision', '5');
    await page.waitForFunction(() => window.__timings.reencode !== undefined, null, {
      timeout: 600_000,
      polling: 100,
    });
    const again = await page.evaluate(() => ({
      ms: window.__timings.reencode,
      work: window.__timings.sizes,
      reports: window.__timings.sizingSteps,
      longest: window.__bench.longest,
      gap: window.__bench.gap,
    }));

    // The renderer of our page is the one process of that type with the
    // most memory: the others are spares.
    const browserCdp = await browser.newBrowserCDPSession();
    const { processInfo } = await browserCdp.send('SystemInfo.getProcessInfo');
    const peak = Math.max(
      ...processInfo.filter((p) => p.type === 'renderer').map((p) => peakBytes(p.id)),
    );

    let frameTimes = null;
    if (withFrames) {
      // Zoom in on the middle of the map and back out, then drag it
      // around, the way a person looks at a file.
      await page.waitForSelector('.mapview__canvas[data-idle="true"]', { timeout: 120_000 });
      const box = await page.locator('.mapview__canvas').boundingBox();
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height * (profile.mobile ? 0.25 : 0.5);
      await page.mouse.move(cx, cy);
      const collecting = page.evaluate(frames, 9000);
      for (let i = 0; i < 24; i++) {
        await page.mouse.wheel(0, i < 16 ? -240 : 240);
        await page.waitForTimeout(110);
      }
      await page.mouse.down();
      for (let i = 0; i < 60; i++) {
        await page.mouse.move(cx + Math.sin(i / 6) * 220, cy + Math.cos(i / 9) * 160);
        await page.waitForTimeout(40);
      }
      await page.mouse.up();
      for (let i = 0; i < 16; i++) {
        await page.mouse.wheel(0, i < 8 ? 300 : -300);
        await page.waitForTimeout(110);
      }
      const times = (await collecting).slice(1).sort((a, b) => a - b);
      frameTimes = {
        median: times[times.length >> 1],
        p95: times[Math.floor(times.length * 0.95)],
        max: times[times.length - 1],
        count: times.length,
      };
    }
    const edit = flag('no-edit') ? null : await editing(page, file);
    const written = flag('no-export') ? null : await exporting(page);
    // The document as one string: from the press on Whole until the page
    // has the string, and until its sizes are counted too. The memory is
    // the process's most after it, which has the arrays of every position
    // in it that the encoder was given.
    let one = null;
    if (!flag('no-one')) {
      await page.evaluate(() => {
        window.__bench.longest = 0;
        window.__bench.gap = 0;
        window.__bench.last = performance.now();
      });
      await page.getByRole('button', { name: 'Whole', exact: true }).click();
      await page.waitForFunction(() => window.__timings.whole !== undefined, null, {
        timeout: 600_000,
        polling: 100,
      });
      one = await page.evaluate(() => ({
        string: window.__timings.wholeString,
        ms: window.__timings.whole,
        reports: window.__timings.wholeSteps,
        longest: window.__bench.longest,
        gap: window.__bench.gap,
        said: document.querySelector('.summary')?.innerText.replace(/\s+/g, ' '),
      }));
      const { processInfo: after } = await browserCdp.send('SystemInfo.getProcessInfo');
      one.peak = Math.max(
        ...after.filter((p) => p.type === 'renderer').map((p) => peakBytes(p.id)),
      );
    }
    return {
      ...result.marks,
      edit,
      written,
      one,
      work: result.work,
      longest: result.longest,
      gap: result.gap,
      peak,
      peakHeap,
      again,
      frames: frameTimes,
      gpu,
    };
  } finally {
    await browser.close();
  }
}

const s = (ms) => (ms === undefined ? '      -' : `${(ms / 1000).toFixed(2)} s`.padStart(7));
const mb = (bytes) => `${Math.round(bytes / 1e6).toLocaleString('en-US')} MB`.padStart(8);
const results = [];
try {
  for (const [profileName, profile] of Object.entries(PROFILES)) {
    console.log(`\n${profileName}${whole ? ', one JSON.parse' : ''}`);
    console.log(
      'file            size  summary    drawn    sizes  longest task  frame gap    memory  JS heap   frames (median, 95th, max)',
    );
    for (const file of FILES) {
      const all = [];
      for (let i = 0; i < runs; i++) {
        all.push(await run(file, profile, i === 0 && file.name !== 'mixed-10mb'));
      }
      const pick = (key) => median(all.map((r) => r[key]));
      const work = (key) => median(all.map((r) => r.work[key] ?? 0));
      const row = {
        profile: profileName,
        file: file.name,
        bytes: file.bytes,
        whole,
        summary: pick('summary'),
        drawn: pick('drawn'),
        sizes: pick('sizes'),
        zipped: pick('zipped'),
        // The workers' share of those: reading, cutting tiles, counting.
        work: { read: work('read'), tiler: work('tiler'), sizes: work('sizes') },
        longest: pick('longest'),
        gap: pick('gap'),
        peak: pick('peak'),
        peakHeap: pick('peakHeap'),
        // Written again at another precision: the time, the worker's share
        // of it, and the longest main-thread task of any run.
        again: {
          ms: median(all.map((r) => r.again.ms)),
          work: median(all.map((r) => r.again.work)),
          reports: median(all.map((r) => r.again.reports)),
          longest: Math.max(...all.map((r) => r.again.longest)),
          gap: Math.max(...all.map((r) => r.again.gap)),
        },
        frames: all[0].frames,
        edit: all[0].edit,
        written: all[0].written,
        one: all[0].one,
        gpu: all[0].gpu,
      };
      results.push(row);
      const f = row.frames;
      console.log(
        `${file.name.padEnd(12)}${mb(file.bytes)}  ${s(row.summary)}  ${s(row.drawn)}  ${s(row.sizes)}  ${`${Math.round(row.longest)} ms`.padStart(12)}  ${`${Math.round(row.gap)} ms`.padStart(9)}  ${mb(row.peak)} ${mb(row.peakHeap)}   ${f ? `${f.median.toFixed(1)}, ${f.p95.toFixed(1)}, ${f.max.toFixed(0)} ms over ${f.count} frames` : '-'}`,
      );
      console.log(
        `  in the workers: read ${s(row.work.read)}, tiles ${s(row.work.tiler)}, sizes ${s(row.work.sizes)}. The sizes through gzip were there after ${s(row.zipped)}`,
      );
      console.log(
        `  an option changed: written again in ${s(row.again.ms)} (${s(row.again.work)} of it in the worker), ${row.again.reports} reports of progress, longest task ${Math.round(row.again.longest)} ms, longest frame gap ${Math.round(row.again.gap)} ms`,
      );
      const e = row.edit;
      if (e) {
        const one = (ms) => `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
        console.log(
          `  an edit of feature ${e.row + 1}: in the panel after ${one(e.panel)} (${one(e.worker)} in the data worker, ${one(e.tiler)} in the tiler), drawn from its tiles after ${one(e.drawn)}, longest task ${Math.round(e.longest)} ms, longest frame gap ${Math.round(e.gap)} ms. Undo: ${one(e.undo.panel)} and ${one(e.undo.drawn)}, longest task ${Math.round(e.undo.longest)} ms`,
        );
      }
      const w = row.written;
      if (w) {
        const one = (name, r) =>
          `${name} ${mb(r.bytes).trim()} in ${s(r.ms).trim()} (${r.reports} reports)`;
        const all = Object.values(w);
        console.log(
          `  written as a file: ${one('indented GeoJSON', w.geojson)}, ${one('strings', w.geotini)}, ${one('CSV', w.csv)}. Longest task ${Math.round(Math.max(...all.map((r) => r.longest)))} ms, longest frame gap ${Math.round(Math.max(...all.map((r) => r.gap)))} ms`,
        );
      }
      const o = row.one;
      if (o) {
        console.log(
          `  as one string: in the page after ${s(o.string).trim()}, its sizes after ${s(o.ms).trim()}, ${o.reports} reports of progress, longest task ${Math.round(o.longest)} ms, longest frame gap ${Math.round(o.gap)} ms, memory then ${mb(o.peak).trim()}. ${o.said}`,
        );
      }
      if (profile.cpu > 1) {
        // Chromium slows the main thread only ("Operation is only
        // supported for pages, not workers"). A phone's workers are slow
        // too: this is what the times would be with their share
        // multiplied as well.
        const more = profile.cpu - 1;
        const { read, tiler, sizes } = row.work;
        row.estimate = {
          summary: row.summary + more * read,
          drawn: row.drawn + more * (read + tiler),
          sizes: row.sizes + more * (read + sizes),
        };
        console.log(
          `  with the workers ${profile.cpu}x slower too, about:  ${s(row.estimate.summary)}  ${s(row.estimate.drawn)}  ${s(row.estimate.sizes)}`,
        );
      }
    }
  }
  console.log(`\nWebGL renderer: ${results[0]?.gpu}`);
  writeFileSync(`${dir}results${whole ? '-whole' : ''}.json`, JSON.stringify(results, null, 2));
} finally {
  server.kill();
}
