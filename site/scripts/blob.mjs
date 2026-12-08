// How much a download costs when the browser has no file picker to write
// into: the worker collects the file as a Blob of megabyte pieces and the
// page saves it through a link. This measures that path against the picker
// (Chromium only, with a file of the browser's own file system standing in
// for the picked one), for the bench files, in the three browsers.
//
//   time     from the press on the format until the dialog says the file is
//            written, and until the browser has the download on disk
//   memory   the working set of every process of the browser, added up and
//            sampled a few times a second: before the press, the most
//            during the export, and after it. Asked from the operating
//            system, so the Blob counts wherever the browser keeps it.
//
// Run after `npm run build`:
//   node scripts/blob.mjs                         every file, every browser
//   node scripts/blob.mjs --only mixed-10mb       one file
//   node scripts/blob.mjs --browser firefox       one browser
//   node scripts/blob.mjs --format csv            another format (default geojson)
//
// The numbers behind PICK_ABOVE in src/ui/Share.tsx are in DESIGN.md.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from '@playwright/test';
import { write } from './gen.mjs';

const args = process.argv.slice(2);
const value = (name) =>
  args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined;
const only = value('only');
const format = value('format') ?? 'geojson';
const port = 4176;
const base = process.env.SITE_BASE ?? '/geotini/';
const url = `http://localhost:${port}${base}`;
const dir = fileURLToPath(new URL('../.bench/', import.meta.url));

const FILES = [
  { name: 'mixed-10mb', make: { kind: 'mixed', bytes: 10e6 } },
  { name: 'mixed-30mb', make: { kind: 'mixed', bytes: 30e6 } },
  { name: 'mixed-100mb', make: { kind: 'mixed', bytes: 100e6 } },
].filter((f) => !only || f.name === only);

const BROWSERS = { chromium, firefox, webkit };
const browsers = Object.keys(BROWSERS).filter((b) => !value('browser') || b === value('browser'));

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

// The working set of every process of the browser, in bytes. The browser
// is a child of this script, and so are the server and whatever lists the
// processes: those two are left out.
function browserBytes() {
  try {
    const rows =
      process.platform === 'win32'
        ? execFileSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-Command',
              // Without the shell that is asking: it is a child of this script too.
              'Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize)" }',
            ],
            { encoding: 'utf8', maxBuffer: 1 << 26 },
          )
            .trim()
            .split(/\r?\n/)
            .map((line) => line.split(' ').map(Number))
        : execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
            .trim()
            .split('\n')
            .map((line) => line.trim().split(/\s+/).map(Number))
            .map(([pid, parent, kb]) => [pid, parent, kb * 1024]);
    // Every child of this script but the server, and all that they started.
    const inTree = new Set();
    for (const [pid, parent] of rows) {
      if (parent === process.pid && pid !== server.pid) inTree.add(pid);
    }
    // Parents come before their children often, not always: go until
    // nothing new is found.
    for (let grew = true; grew;) {
      grew = false;
      for (const [pid, parent] of rows) {
        if (inTree.has(parent) && !inTree.has(pid)) {
          inTree.add(pid);
          grew = true;
        }
      }
    }
    return rows.reduce((sum, [pid, , bytes]) => sum + (inTree.has(pid) ? bytes : 0), 0);
  } catch {
    return NaN;
  }
}

const mb = (bytes) => `${Math.round(bytes / 1e6)} MB`;
const s = (ms) => `${(ms / 1000).toFixed(2)} s`;

async function once(name, file, picked) {
  const browser = await BROWSERS[name].launch({
    args: name === 'chromium' ? ['--enable-unsafe-swiftshader'] : [],
  });
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await page.route('https://tiles.openfreemap.org/**', (route) =>
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ version: 8, sources: {}, layers: [] }),
      }),
    );
    await page.goto(url);
    await page.setInputFiles('input[type=file]', file.path);
    // The strings counted: the document is all there.
    await page.waitForSelector('.summary__big:not(.summary__big--wait)', { timeout: 600_000 });
    await page.waitForTimeout(3000);
    await page.evaluate((picked) => {
      if (!picked) {
        // No picker: the path Firefox, Safari and phones take.
        delete window.showSaveFilePicker;
        Object.defineProperty(window, 'showSaveFilePicker', { value: undefined });
        return;
      }
      window.showSaveFilePicker = async (options) => {
        const root = await navigator.storage.getDirectory();
        window.__picked = options.suggestedName;
        return root.getFileHandle(options.suggestedName, { create: true });
      };
    }, picked);
    await page.locator('button[aria-label="Share"]').click();
    await page.locator('#share-tab-file').click();

    const before = browserBytes();
    let most = before;
    let sampling = true;
    const sampler = (async () => {
      while (sampling) {
        const now = browserBytes();
        if (now > most) most = now;
        await new Promise((r) => setTimeout(r, 150));
      }
    })();

    const downloading = picked ? null : page.waitForEvent('download', { timeout: 600_000 });
    // If something else fails first, that is the error to see.
    downloading?.catch(() => undefined);
    // A document under the page's own threshold is a download with the
    // picker there too. It is the row above, and isn't kept.
    if (picked) page.on('download', (d) => void d.cancel().catch(() => undefined));
    const t0 = Date.now();
    await page.locator(`.kind[data-format="${format}"]`).click();
    await page.waitForSelector('[data-share="written"], [data-share="not-written"]', {
      timeout: 600_000,
    });
    const written = Date.now() - t0;
    const said = await page
      .locator('[data-share="written"], [data-share="not-written"]')
      .textContent();
    if (!/is written|in your downloads/.test(said ?? ''))
      throw new Error(`${name} ${file.name}: ${said}`);
    let bytes;
    let saved = written;
    if (downloading) {
      const download = await downloading;
      const path = `${dir}out-${name}.tmp`;
      await download.saveAs(path);
      saved = Date.now() - t0;
      bytes = statSync(path).size;
      rmSync(path);
    } else {
      // A document under the page's own threshold isn't asked where to go.
      if (!(await page.evaluate(() => window.__picked))) return null;
      bytes = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const size = (await (await root.getFileHandle(window.__picked)).getFile()).size;
        await root.removeEntry(window.__picked);
        return size;
      });
    }
    // The sampler may be in the middle of a look.
    await new Promise((r) => setTimeout(r, 600));
    sampling = false;
    await sampler;
    const after = browserBytes();
    const positions = await page.evaluate(
      () => document.querySelector('.summary__sub')?.textContent ?? '',
    );
    return { bytes, written, saved, before, most, after, positions };
  } finally {
    await browser.close();
  }
}

try {
  console.log(
    `browser   file          how     ${format.padEnd(8)}  written    saved   before     most  (more)    after`,
  );
  for (const file of FILES) {
    for (const name of browsers) {
      for (const picked of name === 'chromium' ? [false, true] : [false]) {
        const r = await once(name, file, picked);
        if (!r) continue;
        console.log(
          [
            name.padEnd(9),
            file.name.padEnd(13),
            (picked ? 'picker' : 'Blob').padEnd(7),
            mb(r.bytes).padStart(8),
            s(r.written).padStart(9),
            s(r.saved).padStart(8),
            mb(r.before).padStart(8),
            mb(r.most).padStart(8),
            `(+${Math.round((r.most - r.before) / 1e6)})`.padStart(7),
            mb(r.after).padStart(8),
            ` ${r.positions}`,
          ].join(' '),
        );
      }
    }
  }
} finally {
  server.kill();
}
