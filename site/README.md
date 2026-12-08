# geotini playground

A map and a panel for trying geotini in the browser. Paste GeoJSON and you get its geotini string; paste a string and you get the geometry on the map and as GeoJSON. Open or drop a file and you get the same for all of it, or draw something on the map. Everything runs in the browser, and nothing is uploaded.

It's deployed from `main` to https://duoquote.github.io/geotini/ ("Deploy it" below). What it has:

- The paste box, for GeoJSON or strings, with the result as you type.
- Files: GeoJSON of any size (also one feature per line), lists of geotini strings and `.geotini` files with their header, binary values as hex or base64, WKT, WKB, KML and KMZ, GPX, TopoJSON, CSV with coordinates, FlatGeobuf and Shapefiles.
- One string for the whole document. Two points are one MultiPoint string, a point and a line one GeometryCollection, and Per feature next to it shows a string each. A document over 400,000 positions starts per feature and says why.
- The geotini panel: precision, check and encoder as options, the strings of the features in a list that selects on the map and back, sizes against GeoJSON in characters and gzipped, a refused string with the place marked, the canonical string when a pasted one isn't it, and the binary form as hex and base64.
- Drawing on the map with a mouse or a finger: points, lines, polygons, rectangles and circles. The Edit tool drags the positions of a feature, puts new ones in, takes them out, cuts a hole into a polygon, and moves or deletes the feature.
- The GeoJSON tab as an editor. What you type changes the map, and what you draw changes the text. Text that isn't JSON gets its place marked and changes nothing.
- A table of the features and their properties. Cells are edited in place, and a column can be sorted by or hidden.
- Undo and redo for all of that, with Ctrl+Z or the buttons on the map.
- Share, a button that's there once there's a document. It has the link, files to download, an embed and code.
- The link is the page's address with the strings in it, like `#g=U6-EgwypdYOSOLEubRTJXU`, and the address bar follows the document. A link holds geometry only, so properties aren't in it. The link in the Share dialog is the one string when the panel shows the document that way, and it says that it opens as one geometry. Up to 2,953 characters it also comes as a QR code, and above 32,000 the playground offers a file instead.
- Downloads: GeoJSON, NDJSON, geotini strings, CSV with a geotini column, binary values as hex, WKT, KML and GPX. Each one opens in the playground again.
- An embed: the same page with `&embed=1` shows the map and the string and nothing to edit with, for an iframe.
- The string in code: decode and encode in JavaScript, Python, Rust, Go, Java, C, PostgreSQL, SQLite and DuckDB, with the calls from each README.

A 100 MB GeoJSON file is on the map 2 to 3.5 seconds after it's dropped on my desktop, depending on what else the machine is doing, and a changed option writes its 414,500 strings again in about a second. Drag one position in that file and the panel has the new string after 15 ms. Writing it out again as indented GeoJSON, 169 MB, takes about 6 seconds, and the page stays usable while it does. [DESIGN.md](DESIGN.md) has the plan, the layout, the architecture, the budgets and what the last pass measured.

## Run it

```sh
cd site
npm ci
npm run dev
```

Then open http://localhost:5173/geotini/. The codec is imported from `../src/js/src`, not from npm, so the playground runs whatever is in the repository. It needs Node 22.18 or later.

`npm run build` writes the static site into `dist/`, and `npm run preview` serves it the way GitHub Pages would: under the base path, gzipped, at http://localhost:4173/geotini/.

## Test it

| Command | Does |
|---|---|
| `npm run check` | Types, lint, format, unit tests, build, the Chromium tests and bundle sizes. Run it before a commit. |
| `npm run test:unit` | The model, the importers, the exporters, the tiler and the edits, in Node, which runs the TypeScript as it is. |
| `npm test` | The unit tests, a build, then every Playwright test in Chromium. They stub the basemap, so they need no network. |
| `npm run test:browsers` | A build, then the same tests in Chromium, Firefox and WebKit, and the phone's tests with an iPhone's and an Android phone's screen. CI runs these. |
| `npx playwright test --project=webkit share.spec.ts` | One file in one browser, after a build. The projects are `smoke` (Chromium), `firefox`, `webkit`, `mobile-webkit` and `mobile-chrome`. |
| `npm run shots` | Screenshots into `shots/`: phone, tablet and desktop, light and dark. These use the real basemap. The phone's tests write theirs into `shots/mobile/`. |
| `npm run size` | Gzipped size of each built chunk against `budgets.json`. |

Playwright needs its browsers once: `npx playwright install chromium firefox webkit`. On Linux, Firefox makes a WebGL context only where there is a display, also headless, so its tests run under one: `xvfb-run -a npx playwright test --project=firefox`. CI does the same.

What the tests cover besides the features: axe-core on every main state in both themes (`tests/a11y.spec.ts`), the page used with the keyboard alone (`tests/keyboard.spec.ts`), and six screens from 360 px wide to a tablet on its side, with a keyboard up and with a finger (`tests/mobile.spec.ts`).

## Measure it

| Command | Does |
|---|---|
| `npm run perf` | Load and typing times on a throttled phone profile and on desktop. |
| `npm run bench` | Writes 10 MB, 100 MB and 1M-point GeoJSON files into `.bench/` and times opening each: summary, map, sizes, longest main-thread task, memory, frame times. Then it changes an option and times the strings being written again, drags a position of one feature and times the edit, writes the document out as three files, and writes it as one string. `-- --only mixed-10mb` for one file. |
| `npm run lighthouse` | Lighthouse with its mobile settings on the built site, five runs, the median of each score. `npx` fetches Lighthouse when it runs, and it needs the network for the basemap. |
| `node scripts/whole.mjs` | What one string for a whole document costs by its size, in Node: the characters, the encoder's time, and whether a decoder at its defaults reads it. |
| `node scripts/blob.mjs` | What a download costs in memory and time as a Blob and through the file picker, in the three browsers. |

The budgets for all of these are in [DESIGN.md](DESIGN.md), with what each step measured.

## Deploy it

`.github/workflows/pages.yml` builds the site and deploys it to GitHub Pages on every push to `main` that touches `site/` or `src/js/src`, and when it's started by hand on `main`. The site is at https://duoquote.github.io/geotini/.

Started by hand on another branch, it builds the site, keeps it as an artifact of the run and deploys nothing. The `github-pages` environment takes deploys from `main` only.

Pages is on for the repository, with GitHub Actions as its source. If that is ever changed, the deploy job fails and says so. To set it again: the repository's Settings, Pages, "Build and deployment", Source: "GitHub Actions".

The workflow asks GitHub where Pages serves the site and builds for that address, so a custom domain needs nothing changed here: set it under Settings, Pages, and the next run builds with base `/` and that domain in the page's canonical link. To build for another address by hand: `SITE_BASE=/ SITE_ORIGIN=https://geotini.example npm run build`.

## What it's made of

It's Preact with signals, plain CSS and MapLibre GL JS, built with Vite. The document lives in a worker, and a second worker cuts it into vector tiles for the map. The basemap is [OpenFreeMap](https://openfreemap.org/), which needs no key. The map chunk is about 460 kB gzipped and loads after the panel is already usable; the rest of the first load is about 65 kB. Drawing is [terra-draw](https://github.com/JamesLMilner/terra-draw) and the editor is [CodeMirror](https://codemirror.net/), 42 kB and 101 kB, and neither is loaded until its tool or its tab is used. The Share dialog is 12 kB with its QR encoder, which is written here and not a library. What opens a file is a chunk too, and comes with the first file. The logo and the colors are the ones in [assets/](../assets/), and `node scripts/social.mjs` makes the social picture and the manifest's icons from them.

The files the tests read are in `tests/fixtures/`, and [SOURCES.md](tests/fixtures/SOURCES.md) there says where each came from and under which license.

## Not tested yet

- A real phone. Everything about phones is Chromium's and WebKit's emulation: the sheet, the keyboard, drawing with a finger and the system's share sheet. The keyboard is stood in for by what it does to the page.
- Safari itself. The WebKit that Playwright runs is the same engine, but it isn't held to Safari's rule that the clipboard is only given during a press. The tests check that the page asks then.
- The PostgreSQL and DuckDB snippets against a real install. The other seven have been run.

The map tools edit features of up to 2,000 positions and move ones of up to 50,000. Bigger ones are left to the GeoJSON tab, which takes a text of up to a million characters. Files in a coordinate system other than WGS84 aren't reprojected: the playground says so and shows the numbers as they are.
