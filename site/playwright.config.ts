import { defineConfig } from '@playwright/test';

// Two projects against the built site, served like GitHub Pages serves it:
//   smoke  the tests in tests/*.spec.ts. No network: the basemap is stubbed.
//          (tests/unit/ is not Playwright's: `npm run test:unit` runs it in Node.)
//   shots  screenshots into shots/ at three sizes and both themes, with the
//          real basemap. For looking at, not for asserting.
const port = Number(process.env.PORT ?? 4173);
const base = process.env.SITE_BASE ?? '/geotini/';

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
    // A CI machine has no GPU. Chromium only falls back to drawing WebGL in
    // software when it is told to.
    launchOptions: { args: ['--enable-unsafe-swiftshader'] },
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
    {
      name: 'smoke',
      testMatch: /(smoke|sheet|files|panel|edit|share)\.spec\.ts/,
      use: { browserName: 'chromium' },
    },
    { name: 'shots', testMatch: /shots\.spec\.ts/, use: { browserName: 'chromium' } },
  ],
});
