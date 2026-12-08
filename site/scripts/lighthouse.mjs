// Lighthouse on the built site, with its mobile settings: a mid phone's CPU
// and a slow 4G line, both simulated. Prints the four scores and the times
// behind the first one, as the median of a few runs.
//
// Run after `npm run build`:
//   node scripts/lighthouse.mjs              5 runs
//   node scripts/lighthouse.mjs --runs 1
//   node scripts/lighthouse.mjs --desktop    Lighthouse's desktop settings
//   node scripts/lighthouse.mjs --applied    the slow CPU and line applied to the browser while it
//                                            loads, not worked out afterwards from a fast load
//   node scripts/lighthouse.mjs --keep       leaves the last report in .bench/lighthouse.html
//
// Lighthouse isn't a dependency of the playground: `npx` fetches it when
// this runs. It drives the Chromium that Playwright installed. The basemap
// is the real one, so this needs the network.

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const runs = Number(args[args.indexOf('--runs') + 1]) || 5;
const port = 4177;
const base = process.env.SITE_BASE ?? '/geotini/';
const url = `http://localhost:${port}${base}`;
const dir = fileURLToPath(new URL('../.bench/', import.meta.url));
mkdirSync(dir, { recursive: true });

const server = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url))], {
  env: { ...process.env, PORT: String(port), SITE_BASE: base },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve) => server.stdout.once('data', resolve));

const median = (values) => [...values].sort((a, b) => a - b)[values.length >> 1];
const results = [];
try {
  for (let i = 0; i < runs; i++) {
    const out = `${dir}lighthouse-${i}`;
    execFileSync(
      process.platform === 'win32' ? 'npx.cmd' : 'npx',
      [
        '-y',
        'lighthouse',
        url,
        '--quiet',
        '--output=json',
        '--output=html',
        `--output-path=${out}`,
        '--only-categories=performance,accessibility,best-practices,seo',
        ...(flag('desktop') ? ['--preset=desktop'] : []),
        ...(flag('applied') ? ['--throttling-method=devtools'] : []),
        // A GPU if there is one, as a phone has: drawn in software, the map
        // alone is seconds of main thread that no phone spends.
        '--chrome-flags=--headless=new --enable-gpu --ignore-gpu-blocklist --use-angle=default --enable-unsafe-swiftshader',
      ],
      {
        env: { ...process.env, CHROME_PATH: chromium.executablePath() },
        stdio: ['ignore', 'ignore', 'inherit'],
        shell: process.platform === 'win32',
      },
    );
    const report = JSON.parse(readFileSync(`${out}.report.json`, 'utf8'));
    results.push(report);
    rmSync(`${out}.report.json`);
    if (flag('keep') && i === runs - 1) {
      renameSync(`${out}.report.html`, `${dir}lighthouse.html`);
    } else rmSync(`${out}.report.html`);
    const c = report.categories;
    console.log(
      `run ${i + 1}: performance ${Math.round(c.performance.score * 100)}, accessibility ${Math.round(c.accessibility.score * 100)}, best practices ${Math.round(c['best-practices'].score * 100)}, SEO ${Math.round(c.seo.score * 100)}`,
    );
  }
} finally {
  server.kill();
}

const score = (id) => median(results.map((r) => Math.round(r.categories[id].score * 100)));
const ms = (id) => median(results.map((r) => r.audits[id].numericValue));
console.log(
  `\nLighthouse ${results[0].lighthouseVersion}, ${flag('desktop') ? 'desktop' : 'mobile'}, median of ${runs}`,
);
console.log(`performance     ${score('performance')}`);
console.log(`accessibility   ${score('accessibility')}`);
console.log(`best practices  ${score('best-practices')}`);
console.log(`SEO             ${score('seo')}`);
console.log(`first contentful paint    ${(ms('first-contentful-paint') / 1000).toFixed(2)} s`);
console.log(`largest contentful paint  ${(ms('largest-contentful-paint') / 1000).toFixed(2)} s`);
console.log(`total blocking time       ${Math.round(ms('total-blocking-time'))} ms`);
console.log(`cumulative layout shift   ${ms('cumulative-layout-shift').toFixed(3)}`);
console.log(`speed index               ${(ms('speed-index') / 1000).toFixed(2)} s`);

// What isn't a full score, by name, from the last run.
const last = results.at(-1);
for (const id of ['performance', 'accessibility', 'best-practices', 'seo']) {
  const failed = last.categories[id].auditRefs
    .map((ref) => last.audits[ref.id])
    .filter((a) => a.score !== null && a.score < 0.9 && a.scoreDisplayMode !== 'informative');
  for (const a of failed) console.log(`  ${id}: ${a.id} (${a.score}) ${a.title}`);
}
