// Makes the pictures in public/ that aren't copies of ../assets: the social
// preview of the playground and the icons of its web manifest. They are
// committed, so this only runs when the logo or the wording changes.
//
//   node scripts/social.mjs
//
//   social.png              1200 by 630, the picture a link to the playground
//                           gets in a chat or a feed. The same layout as
//                           ../assets/social.png, with the playground's words.
//   icon-192.png, icon-512.png   the logo, for the manifest
//   icon-maskable-512.png   the logo at 68% on cream, so that a launcher can
//                           cut it to any shape and lose nothing

import { readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';

const asset = (name) =>
  `data:image/png;base64,${readFileSync(new URL(`../../assets/${name}`, import.meta.url)).toString('base64')}`;
const out = (name) => new URL(`../public/${name}`, import.meta.url);

const logo = asset('logo.png');

const social = `<!doctype html>
<style>
  html, body { margin: 0; }
  body {
    display: flex; align-items: center; gap: 72px;
    box-sizing: border-box; width: 1200px; height: 630px; padding: 0 96px;
    background: #faf0da; color: #2c385a;
    font-family: 'Segoe UI', system-ui, sans-serif;
  }
  img { flex: none; width: 320px; height: 320px; }
  h1 { margin: 0; font-size: 92px; font-weight: 700; line-height: 1; letter-spacing: -1px; }
  h1 span { font-weight: 400; }
  p { margin: 22px 0 0; font-size: 34px; line-height: 1.3; }
  code {
    display: block; margin-top: 30px;
    font: 700 30px Consolas, 'Cascadia Mono', monospace; color: #e2552d;
  }
</style>
<img src="${logo}" alt="">
<div>
  <h1>geotini <span>playground</span></h1>
  <p>Paste GeoJSON, get a short string.<br>Paste a string, see it on a map.</p>
  <code>#g=U6-EgwypdYOSOLEubRTJXU</code>
</div>`;

const icon = (size, scale, background) => `<!doctype html>
<style>
  html, body { margin: 0; background: ${background}; }
  body { display: grid; place-items: center; width: ${size}px; height: ${size}px; }
  img { width: ${Math.round(size * scale)}px; height: ${Math.round(size * scale)}px; }
</style>
<img src="${logo}" alt="">`;

const browser = await chromium.launch();
try {
  const shot = async (html, width, height, name, transparent = false) => {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    await page.setContent(html);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    writeFileSync(out(name), await page.screenshot({ omitBackground: transparent }));
    await page.close();
    console.log(name);
  };
  await shot(social, 1200, 630, 'social.png');
  await shot(icon(192, 1, 'transparent'), 192, 192, 'icon-192.png', true);
  await shot(icon(512, 1, 'transparent'), 512, 512, 'icon-512.png', true);
  await shot(icon(512, 0.68, '#faf0da'), 512, 512, 'icon-maskable-512.png');
} finally {
  await browser.close();
}
