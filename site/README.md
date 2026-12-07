# geotini playground

A map and a panel for trying geotini in the browser. Paste GeoJSON and you get its geotini string; paste a string and you get the geometry on the map and as GeoJSON. Open or drop a file and you get the same for all of it. Everything runs in the browser, and nothing is uploaded.

It isn't deployed yet, and it's being built in steps. Right now it has:

- The paste box, for GeoJSON or strings, with the result as you type.
- Files: GeoJSON of any size (also one feature per line), lists of geotini strings, binary values as hex or base64, WKT, WKB, KML and KMZ, GPX, TopoJSON, CSV with coordinates, FlatGeobuf and Shapefiles.
- The geotini panel: precision, check and encoder as options, one string per feature in a list that selects on the map and back, sizes against GeoJSON in characters and gzipped, a refused string with the place marked, the canonical string when a pasted one isn't it, and the binary form as hex and base64.

A 100 MB GeoJSON file is on the map in about 2 seconds on my desktop, and a changed option writes its 414,500 strings again in about a second. Drawing, the table and export come next. [DESIGN.md](DESIGN.md) has the plan, the layout, the architecture and the budgets.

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
| `npm run check` | Types, lint, format, unit tests, build, smoke tests and bundle sizes. CI runs the same. |
| `npm run test:unit` | The model, the importers and the tiler, in Node. Needs Node 22.18 or later, which runs TypeScript as it is. |
| `npm test` | The unit tests, a build, then the Playwright smoke tests. They stub the basemap, so they need no network. |
| `npm run shots` | Screenshots into `shots/`: phone, tablet and desktop, light and dark. These use the real basemap. |
| `npm run size` | Gzipped size of each built chunk against `budgets.json`. |
| `npm run perf` | Load and typing times on a throttled phone profile and on desktop. |
| `npm run bench` | Writes 10 MB, 100 MB and 1M-point GeoJSON files into `.bench/` and times opening each: summary, map, sizes, longest main-thread task, memory, frame times. Then it changes an option and times the strings being written again. `-- --only mixed-10mb` for one file. |

Playwright needs its browser once: `npx playwright install chromium`.

It's Preact with signals, plain CSS and MapLibre GL JS, built with Vite. The document lives in a worker, and a second worker cuts it into vector tiles for the map. The basemap is [OpenFreeMap](https://openfreemap.org/), which needs no key. The map chunk is about 450 kB gzipped and loads after the panel is already usable; the rest of the first load is about 67 kB. The logo and the colors are the ones in [assets/](../assets/).

The files the tests read are in `tests/fixtures/`, and [SOURCES.md](tests/fixtures/SOURCES.md) there says where each came from and under which license.

Not tested on a real phone yet, only in Chromium's emulation. Files in a coordinate system other than WGS84 aren't reprojected: the playground says so and shows the numbers as they are.
