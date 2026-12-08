# geotini playground

A map and a panel for trying geotini in the browser. Paste GeoJSON and you get its geotini string; paste a string and you get the geometry on the map and as GeoJSON. Open or drop a file and you get the same for all of it, or draw something on the map. Everything runs in the browser, and nothing is uploaded.

It isn't deployed yet, and it's being built in steps. Right now it has:

- The paste box, for GeoJSON or strings, with the result as you type.
- Files: GeoJSON of any size (also one feature per line), lists of geotini strings, binary values as hex or base64, WKT, WKB, KML and KMZ, GPX, TopoJSON, CSV with coordinates, FlatGeobuf and Shapefiles.
- The geotini panel: precision, check and encoder as options, one string per feature in a list that selects on the map and back, sizes against GeoJSON in characters and gzipped, a refused string with the place marked, the canonical string when a pasted one isn't it, and the binary form as hex and base64.
- Drawing on the map with a mouse or a finger: points, lines, polygons, rectangles and circles. The Edit tool drags the positions of a feature, puts new ones in, takes them out, cuts a hole into a polygon, and moves or deletes the feature.
- The GeoJSON tab as an editor. What you type changes the map, and what you draw changes the text. Text that isn't JSON gets its place marked and changes nothing.
- A table of the features and their properties. Cells are edited in place, and a column can be sorted by or hidden.
- Undo and redo for all of that, with Ctrl+Z or the buttons on the map.
- Share, a button that's there once there's a document. It has the link, files to download, an embed and code.
- The link is the page's address with the strings in it, like `#g=U6-EgwypdYOSOLEubRTJXU`, and the address bar follows the document. A link holds geometry only, so properties aren't in it. Up to 2,953 characters it also comes as a QR code, and above 32,000 the playground offers a file instead.
- Downloads: GeoJSON, NDJSON, geotini strings, CSV with a geotini column, binary values as hex, WKT, KML and GPX. Each one opens in the playground again.
- An embed: the same page with `&embed=1` shows the map and the string and nothing to edit with, for an iframe.
- The string in code: decode and encode in JavaScript, Python, Rust, Go, Java, C, PostgreSQL, SQLite and DuckDB, with the calls from each README.

A 100 MB GeoJSON file is on the map 2 to 3.5 seconds after it's dropped on my desktop, depending on what else the machine is doing, and a changed option writes its 414,500 strings again in about a second. Drag one position in that file and the panel has the new string after 15 ms. Writing it out again as indented GeoJSON, 169 MB, takes about 6 seconds, and the page stays usable while it does. [DESIGN.md](DESIGN.md) has the plan, the layout, the architecture and the budgets.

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
| `npm run test:unit` | The model, the importers, the tiler and the edits, in Node. Needs Node 22.18 or later, which runs TypeScript as it is. |
| `npm test` | The unit tests, a build, then the Playwright smoke tests. They stub the basemap, so they need no network. |
| `npm run shots` | Screenshots into `shots/`: phone, tablet and desktop, light and dark. These use the real basemap. |
| `npm run size` | Gzipped size of each built chunk against `budgets.json`. |
| `npm run perf` | Load and typing times on a throttled phone profile and on desktop. |
| `npm run bench` | Writes 10 MB, 100 MB and 1M-point GeoJSON files into `.bench/` and times opening each: summary, map, sizes, longest main-thread task, memory, frame times. Then it changes an option and times the strings being written again, drags a position of one feature and times the edit, and writes the document out as three files. `-- --only mixed-10mb` for one file. |

Playwright needs its browser once: `npx playwright install chromium`.

It's Preact with signals, plain CSS and MapLibre GL JS, built with Vite. The document lives in a worker, and a second worker cuts it into vector tiles for the map. The basemap is [OpenFreeMap](https://openfreemap.org/), which needs no key. The map chunk is about 450 kB gzipped and loads after the panel is already usable; the rest of the first load is about 69 kB. Drawing is [terra-draw](https://github.com/JamesLMilner/terra-draw) and the editor is [CodeMirror](https://codemirror.net/), 42 kB and 101 kB, and neither is loaded until its tool or its tab is used. The Share dialog is 12 kB with its QR encoder, which is written here and not a library. The logo and the colors are the ones in [assets/](../assets/).

The files the tests read are in `tests/fixtures/`, and [SOURCES.md](tests/fixtures/SOURCES.md) there says where each came from and under which license.

Not tested on a real phone yet, only in Chromium's emulation, and that includes drawing with a finger and the system's share sheet. The PostgreSQL and DuckDB snippets haven't been run against a real install. The other seven have. The map tools edit features of up to 2,000 positions and move ones of up to 50,000. Bigger ones are left to the GeoJSON tab, which takes a text of up to a million characters. Files in a coordinate system other than WGS84 aren't reprojected: the playground says so and shows the numbers as they are.
