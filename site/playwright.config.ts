import { defineConfig, devices } from '@playwright/test';

// The tests run against the built site, served like GitHub Pages serves it.
// No network: the basemap is stubbed. (tests/unit/ is not Playwright's:
// `npm run test:unit` runs it in Node.)
//
//   smoke           every spec in Chromium. The name is from when it was
//                   the only project, and CI and the docs call it that.
//   firefox         the same specs in Firefox
//   webkit          the same in WebKit, the engine of Safari
//   mobile-webkit   the phone's specs with an iPhone's screen, touch and
//                   user agent, in WebKit
//   mobile-chrome   the same with a mid-size Android phone's, in Chromium
//   shots           screenshots into shots/ at three sizes and both themes,
//                   with the real basemap. For looking at, not for asserting.
const port = Number(process.env.PORT ?? 4173);
const base = process.env.SITE_BASE ?? '/geotini/';

const ALL = /(smoke|sheet|files|panel|whole|edit|share|a11y|keyboard|mobile)\.spec\.ts/;
// What is about a phone: the sheet, touch, the keyboard, and the checks of
// every main state for accessibility, which the small screen has its own
// answers to.
const PHONE = /(sheet|mobile|a11y)\.spec\.ts/;

// A CI machine has no GPU. Chromium only falls back to drawing WebGL in
// software when it is told to, and the flag is Chromium's alone. So is the
// permission to read the clipboard back, which the tests of Copy do.
const chromium = {
  launchOptions: { args: ['--enable-unsafe-swiftshader'] },
  permissions: ['clipboard-read', 'clipboard-write'],
};
// Firefox reads its clipboard for a test with these two set, and asks a
// person otherwise. WebKit has neither: tests/helpers.ts notes what a page
// gives the clipboard there.
const firefox = {
  launchOptions: {
    firefoxUserPrefs: {
      'dom.events.asyncClipboard.readText': true,
      'dom.events.testing.asyncClipboard': true,
      // On Linux without a graphics card Firefox draws WebGL with llvmpipe
      // only when told to, and only where there is a display: CI runs this
      // project under xvfb (.github/workflows/site.yml).
      'webgl.force-enabled': true,
    },
  },
};

export default defineConfig({
  testDir: 'tests',
  outputDir: 'test-results',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${port}${base}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    // The npm scripts build first, so this only serves.
    command: 'node scripts/serve.mjs',
    url: `http://localhost:${port}${base}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    env: { PORT: String(port), SITE_BASE: base },
  },
  projects: [
    { name: 'smoke', testMatch: ALL, use: { browserName: 'chromium', ...chromium } },
    { name: 'firefox', testMatch: ALL, use: { browserName: 'firefox', ...firefox } },
    { name: 'webkit', testMatch: ALL, use: { browserName: 'webkit' } },
    { name: 'mobile-webkit', testMatch: PHONE, use: { ...devices['iPhone 13'] } },
    { name: 'mobile-chrome', testMatch: PHONE, use: { ...devices['Pixel 7'], ...chromium } },
    {
      name: 'shots',
      testMatch: /shots\.spec\.ts/,
      use: { browserName: 'chromium', ...chromium },
    },
  ],
});
