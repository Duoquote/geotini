# geotini playground

A map and a panel for trying geotini in the browser. Paste GeoJSON and you get its geotini string; paste a string and you get the geometry on the map and as GeoJSON. Everything runs in the browser, and nothing is uploaded.

It isn't deployed yet, and it's being built in steps. Right now it has the shell and a paste box that works both ways. Files, drawing, the options and export come next. [DESIGN.md](DESIGN.md) has the plan, the layout, the architecture and the budgets.

```sh
cd site
npm ci
npm run dev
```

Then open http://localhost:5173/geotini/. The codec is imported from `../src/js/src`, not from npm, so the playground runs whatever is in the repository.

| Command | Does |
|---|---|
| `npm run dev` | The dev server. |
| `npm run build` | The static site, in `dist/`. `SITE_BASE=/ npm run build` for a base path other than `/geotini/`. |
| `npm run preview` | Serves `dist/` the way GitHub Pages would: under the base path, gzipped. |
| `npm run check` | Types, lint, format, build, smoke tests and bundle sizes. CI runs the same. |
| `npm test` | Builds, then the Playwright smoke tests. They stub the basemap, so they need no network. |
| `npm run shots` | Screenshots into `shots/`: phone, tablet and desktop, light and dark. These use the real basemap. |
| `npm run size` | Gzipped size of each built chunk against `budgets.json`. |
| `npm run perf` | Load and typing times on a throttled phone profile and on desktop. |

Playwright needs its browser once: `npx playwright install chromium`.

It's Preact with signals, plain CSS and MapLibre GL JS, built with Vite. The basemap is [OpenFreeMap](https://openfreemap.org/), which needs no key. The map chunk is about 450 kB gzipped and loads after the panel is already usable; the rest is about 50 kB.

Not tested on a real phone yet, only in Chromium's emulation.
