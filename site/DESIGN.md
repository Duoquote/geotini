# geotini playground: design

This is the spec the playground is built against. It's built in six steps, and step 1 wrote this file together with the shell that's in `site/` now. Steps 2 to 6 read it before they start, and change it in the same commit when they change a decision in it.

The numbers here were measured on 2026-12-07, on a Ryzen 7 5800X with an RTX 3080 and Chromium from Playwright 1.65. "Phone profile" always means Lighthouse's mobile settings: CPU slowed 4 times, 1.6 Mbit/s down, 750 kbit/s up, 150 ms round trip, nothing cached. I don't have numbers from a real phone yet. The throwaway benchmarks behind the stack tables aren't in the repository; `npm run perf` and `npm run size` are what's kept.

## What it is

A map and one panel. You paste, drop or draw a geometry, and you see it on the map and as a geotini string at once. Think of geojson.io, with geotini as the second language next to GeoJSON, and built to stay usable with a 100 MB file.

It's fully client-side. No uploads, no analytics, no keys. Tiles come from OpenFreeMap. The codec is imported from `../src/js/src`, never from npm, so the playground always runs the code in the repository.

## The first screen

- The map fills the screen, and the panel sits beside it (desktop, tablet) or over its lower half as a sheet (phone).
- The panel shows one text box, "Paste a geotini string here. GeoJSON works too.", then a row of examples and one line: "Everything runs in your browser. Nothing is uploaded."
- The box takes either format. The text goes to the tab it belongs to, and the tab you're on shows the result.
- From step 2 a file dropped anywhere on the window loads, and from step 4 you can draw on the map. Neither needs anything opened first.
- Everything else (options, sizes, binary, table, export) is one tap away in a tab or a menu, and nothing covers the map until it's asked for.

## Feature map

| Feature | Step | Now |
|---|---|---|
| Shell: bar, panel, map, bottom sheet, themes, empty states | 1 | built |
| Paste box: GeoJSON to string and back, several strings, error code shown | 1 | built, on the main thread, text up to 2 MB |
| Screenshot harness, smoke tests, size check, CI | 1 | built |
| Worker pipeline and the in-memory model | 2 | |
| Open and drop files: GeoJSON of any size, lists of strings, binary values as hex or base64 | 2 | |
| Other formats: WKT, WKB hex, KML, GPX, TopoJSON, CSV with lat/lon, FlatGeobuf, zipped Shapefile | 2 | each one a lazy chunk |
| Map fed by our own tiler worker, fast at 1M features | 2 | spiked, see "The map at a million features" |
| Big-file benchmarks against the budgets below | 2 | |
| Options: precision, Z and M precision, check, encoder (default, speed, size) | 3 | precision is fixed at 6 for now |
| One string per feature in a virtual list, sizes against GeoJSON raw and gzipped | 3 | the summary shows characters against GeoJSON |
| Error codes explained in place, live decode while typing | 3 | one line per code, in `codec/convert.ts` |
| Binary form: hex and base64, sizes, `toValue` and `fromValue` | 3 | |
| Canonical string, and a mark when the string shown isn't the canonical one | 3 | |
| Drawing and vertex editing on the map (terra-draw), touch included | 4 | |
| GeoJSON editor (CodeMirror, lazy) with two-way sync | 4 | a plain textarea |
| Feature table, virtual, with property editing | 4 | |
| Undo and redo | 4 | |
| Downloads in each format, copy buttons everywhere | 5 | Copy on the two text boxes |
| Permalinks: the document in the URL fragment | 5 | |
| QR code, embed snippet, code snippets per language | 5 | |
| Mobile and accessibility pass, tests on Firefox and WebKit, perf audit | 6 | |
| Pages workflow (the deploy waits for the maintainer) | 6 | |

## Layout

One DOM for every size: `.bar`, `.panel`, `.mapview` inside `.app`, placed by a CSS grid. Don't fork the markup per breakpoint. Two breakpoints, in `styles/app.css` and `state/ui.ts`:

| Width | Layout |
|---|---|
| 1024 px and up | Panel column 400 px on the left with the bar on top of it. The map takes the rest, full height. |
| 720 to 1023 px | The same, with a 340 px panel. |
| under 720 px | Bar across the top (48 px plus the top safe area), the map under it, the panel as a bottom sheet over the map. |

The map has zoom buttons top right on desktop and tablet and none on phones, where two fingers do it. The attribution is bottom right, always: full text when the map is 640 px wide or more, MapLibre's compact form below that, which starts open. The map is flat and north-up: rotation and tilt are off.

Step 4 puts the drawing tools in a column at the top left of the map, and on phones in a row at the top left under the bar. Step 2's drop target is the whole window. On desktop the panel's right edge becomes draggable when the table arrives (320 px to 60% of the window).

### The bottom sheet

- Three heights: peek (the handle and the summary, 84 px plus the bottom safe area), half (half of what's under the bar) and full (all of it). It starts at half, so the first screen shows the text box.
- Only the grab area drags it: the handle and the summary. The body scrolls like any other scroller, and the map never sees a touch that started on the sheet. That's the whole answer to "doesn't fight map gestures": two elements, each with its own gestures, no shared ones.
- Let go slowly and it goes to the nearest height. Let go at 0.5 px/ms or faster and it goes to the next height in that direction.
- A tap on the grab area toggles peek and half. On the handle, Arrow Up and Arrow Down step through the heights, and Enter toggles.
- Focus that lands in a body the sheet is hiding opens it to half.
- The map pads its view by the part the sheet covers, up to the half height, so a fitted geometry is centered in what you can see. The attribution moves up with the sheet, up to half.
- The app's height follows the visual viewport, so an on-screen keyboard shrinks the sheet instead of covering it. This part is untested on a real iPhone.

`ui/sheet.ts` is all of it. `tests/sheet.spec.ts` drags it with touch events through the DevTools protocol.

## The panel

Top to bottom, the same on every size:

1. Bar: the brand, then actions on the right. Now: GitHub, theme. Step 2 adds Open, step 5 adds Share. More than four actions go into one menu.
2. Summary, 72 px (64 on phones): what the document is and how many positions on the left, the size as geotini and its share of the GeoJSON on the right. It's the sheet's grab area, and at peek it's all you see, so it must always say something useful in two lines. Step 3 can make it open a size breakdown.
3. Tabs: `geotini`, `GeoJSON`, and from step 4 `Table`. A tab is a view of the one document. Editing in any of them changes the document, and the others follow.
4. The tab's body, the only part that scrolls.

What each tab holds:

- geotini: the string, or one string per geometry. Above about 200 strings it becomes a virtual list of rows (index, type, string, characters) and stops being one text box. Under it, from step 3: the options in one compact row group, the size breakdown, the binary form. Then the examples.
- GeoJSON: the text, as an editor that fills the body. From step 4 it's CodeMirror, loaded when the tab is first opened.
- Table: one row per feature, properties as columns. Selecting a row selects the feature on the map and in the string list.

A message about the text in a tab sits right under that text: a refusal with its code in monospace and one plain sentence, or a note. One message at a time. A text that doesn't parse leaves the document and the map as they were.

## Visual system

All of it is custom properties in `styles/tokens.css`. Components use the tokens and nothing else: no raw pixel values for spacing, type or radius, and no raw colors. If something needs a value that isn't there, add a token.

- Spacing, a 4 px grid: `--space-0` 2, `--space-1` 4, `--space-2` 8, `--space-3` 12, `--space-4` 16, `--space-5` 24, `--space-6` 32, `--space-7` 48. The panel's horizontal padding is `--space-4` everywhere, so every left edge in it lines up at 16 px.
- Type, one scale: `--text-xs` 12, `--text-sm` 13, `--text-md` 14 (the base), `--text-lg` 16, `--text-xl` 20. Three weights: 400, 500, 600. Line height 1.45, and 1.25 for single lines.
- Fonts: the system UI font, and the system monospace for strings, JSON and error codes. No web fonts, so there's nothing to download and no layout shift.
- Text boxes use 13 px with a mouse and 16 px with a coarse pointer, because iOS zooms the page when a focused field is under 16 px.
- Radius: `--radius-sm` 6 (buttons, controls), `--radius-md` 10 (text boxes, messages), `--radius-lg` 16 (the sheet's top corners), `--radius-full` (chips).
- Controls are 32 px high with a mouse and 40 px with a coarse pointer, and hit targets are 32 and 44 px (`--control-h`, `--hit`).
- Borders are 1 px. There's one shadow, for things that float over the map.
- Motion: 120 ms for hover and press, 260 ms with `--ease` for the sheet. Both are 0 under `prefers-reduced-motion`.
- Focus: a 2 px accent outline, 2 px off the element, on `:focus-visible` only.

Colors, light and dark. The theme is `data-theme` on `<html>`, set before the first paint from the stored choice or the system setting.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--bg` | `#ffffff` | `#16181d` | panel, bar, controls |
| `--bg-sunken` | `#f5f6f8` | `#0f1115` | text boxes, notes |
| `--bg-hover` | `#eceef2` | `#23262e` | hover |
| `--border` | `#e2e5ea` | `#2a2e38` | dividers, box borders |
| `--border-strong` | `#c5cad3` | `#3d4350` | chips, hovered boxes, the handle |
| `--text` | `#15171c` | `#e9ebef` | text |
| `--text-muted` | `#5a6170` | `#a2a9b7` | labels, secondary text (6.2:1 and 7.5:1 on `--bg`) |
| `--accent` | `#5647d8` | `#a59bff` | the selected tab, focus, the size number, the data on the map |
| `--accent-soft` | `#eeecfd` | `#262245` | pressed chips, selection backgrounds |
| `--danger` | `#c0271f` | `#ff8a80` | refusals |
| `--danger-soft` | `#fdecea` | `#3a1b1a` | the background of a refusal |
| `--ok` | `#177a45` | `#5fd08f` | confirmations |
| `--map-bg` | `#f2f3f0` | `#0c0c0c` | the map's place before it loads, matched to the basemap |

The accent is violet because a basemap has no violet in it: water is blue, parks are green, roads are yellow or white. The same color draws the data, read from `--accent` at run time, so there's one place to change it.

The basemaps are OpenFreeMap's `positron` (light) and `dark`. They're quiet on purpose, so the data is the loudest thing on the map.

Icons are inline SVG in `ui/Icon.tsx`: a 24 px grid, 1.75 px round strokes, drawn at 14 to 18 px. The stroke icons are Lucide's (ISC), copied in one by one. No icon font, no image files, no icon package.

The brand mark is a martini glass that also reads as a map pin. I made it up for the playground; replace it if geotini gets a real logo.

## Architecture

### State

State lives in signals (`@preact/signals`) in `src/state/`, outside the components. Components read signals, the map subscribes with `effect`, and nobody keeps a copy.

- `store.ts`: the document (`doc`), each tab's text, the open tab, the problem and the note of the last edit, the options.
- `ui.ts`: theme, phone or not, how much of the map the sheet covers.
- `ui/sheet.ts`: the sheet's resting height.

Today `doc` holds the strings and the decoded geometries themselves, because step 1 only handles text up to 2 MB. From step 2 the main thread holds a summary only: counts, bounds, sizes, the source's name and format, a revision number. The features stay in the worker, and the UI asks for what's on screen: rows by range, one feature by id, a text by range.

### Workers

Two workers from step 2, plus MapLibre's own. Each is a lazy chunk.

- The data worker owns the document: it reads files, runs the importers and the codec, keeps the model, computes sizes and stats, and answers range requests from the virtual lists.
- The tiler worker owns the map's copy: a geojson-vt index, and it answers tile requests with MVT bytes.

They're separate so that a pan never waits behind an encode of a million features. Both get the same `Blob` (a `File` is one, and handing it over copies nothing) and each parses it on its own core. For a format that isn't GeoJSON the data worker writes GeoJSON into a `Blob` and passes that on. Edits go from the data worker to the tiler as geojson-vt diffs.

Messages are plain objects with a request id over `postMessage`, with `ArrayBuffer`s transferred. No RPC library: it's about 40 lines.

I'd run every conversion through the data worker, pasted text of 20 characters included, so there's one code path. The codec then leaves the main thread, and the first load gets about 30 kB lighter. Measure the round trip first: if a keystroke's worker round trip pushes typing over its budget, keep a main-thread path for small text.

### How a big file flows

1. A drop or a file picker gives a `File`. The main thread never calls `text()` or `arrayBuffer()` on it. It posts the `File` to both workers.
2. The tiler worker reads it, `JSON.parse`s it, strips properties, builds the index, and says it's ready. The map adds its source and draws.
3. The data worker reads the same file, builds the model and the stats in chunks, and posts progress. The summary fills in as it goes; the string sizes come last.
4. The parsed JSON tree is dropped as soon as the model is built. The model keeps coordinates in typed arrays with offsets per feature, and each feature's properties as one JSON string, parsed only for rows on screen. Strings are encoded when a row is shown or an export asks, and the total size is counted in one pass.

A pasted text is already a string on the main thread, and that can't be helped. Over 200 kB it doesn't go into a text box: it's wrapped in a `Blob` and takes the file path.

Text views degrade by size. Up to 1 MB: full two-way editing. Up to 20 MB: read-only, loaded when asked for. Above: "Too big to show as text", with the table, the map and export still working. Step 4 should measure CodeMirror at these sizes and move the thresholds if they're wrong.

`JSON.parse` in a worker took 0.54 s for 133 MB and 1.25 s for 248 MB here, so the simple way (read, parse, convert, drop) is the baseline. A streaming parser is only worth it if memory says so: step 2 measures peak memory for the 100 MB case before deciding.

### The map at a million features

MapLibre's own GeoJSON source isn't good enough for this, and it took a spike to see why. In 6.21 the worker sends the parsed data back to the main thread after loading a URL, so that `getData()` and `updateData()` work (`loadData` in the worker: `if (params.request) result.data = params.data`). Giving it an object is no better, since the object is cloned to the worker from the main thread.

So the document is drawn from a `vector` source whose tiles come from our tiler worker through `addProtocol`: geojson-vt (`@maplibre/geojson-vt`) builds the index, `@maplibre/vt-pbf` writes each tile, and the bytes are transferred. Both packages are already MapLibre's dependencies, and bundled alone they're 14.2 kB gzipped.

One million features, generated in a worker, 1440x900, basemap already loaded:

| How | 1M points (133.5 MB) | 1M polygons (248 MB) | Main thread blocked |
|---|--:|--:|---|
| OpenLayers 10, vector layer | 16.4 s | not run | 11.2 s longest task, 16.4 s in all |
| MapLibre GeoJSON source, blob URL | 17.1 s | 28.8 s | 2.2 s and 6.7 s longest, 5.0 s and 14.3 s in all |
| MapLibre vector source, our tiler worker | 5.3 s | 5.6 s | no task over 50 ms |

With our tiler, 100,000 points (13 MB) were on the map in 0.39 s. Zooming across the million features, frames took 16.7 ms at the median and 19 ms at the 95th percentile. That's a desktop GPU, so step 2 has to check a laptop's integrated one and a phone.

What step 2 still has to solve:

- Points are never thinned by geojson-vt, so a world-level tile holds all of them. Thin them per tile at low zoom, for example to one point per screen pixel, or the first tiles of a million points stay heavy.
- Feature ids. `generateId` gives each feature its index, which is also its row in the model, so hover and selection can use `feature-state` without re-tiling.
- Edits. geojson-vt has `updateable` and `updateData(diff)`. It keeps a second copy of the data for that, so measure the memory.
- One path or two. I'd draw every document through the tiler, small ones included. The shell's GeoJSON source (`map/engine.ts`) is there so step 1 has something on the map, and step 2 replaces it.

The layers are a fill, a line and a circle layer filtered by `$type`. The theme switch passes them through `transformStyle`, so they ride along with each basemap and nothing is added twice.

### What loads when

| Chunk | When | What |
|---|---|---|
| entry | first | Preact, signals, the shell, the store |
| codec | requested by the entry's first line, in parallel | `src/js/src/geotini.js` |
| map | after the first frame | MapLibre, its CSS, its worker file |
| data worker, tiler worker | step 2, on the first file or the first document | importers and tiler; each format's reader is its own chunk inside |
| draw | step 4, when a drawing tool is first picked | terra-draw and its MapLibre adapter |
| editor | step 4, when the GeoJSON tab first opens | CodeMirror |
| share | step 5, when Share opens | QR, snippets |

The panel never waits for the map: `tests/smoke.spec.ts` holds the map chunk back and converts a string while it's held. Anything a person doesn't see on the first screen is a dynamic import. `scripts/size.mjs` fails on a built file that has no budget group, so a new chunk can't arrive unnoticed.

## Stack

Vite 8, Preact 11 with `@preact/signals`, TypeScript 6 in strict mode, plain CSS, MapLibre GL JS 6. Three runtime dependencies in all.

### UI library

I wrote one small app six ways (a bar, two tabs, a text box, 500 rows that redraw on every keystroke), built each with the same Vite settings, and loaded each 21 times at 390x844 with the CPU slowed 4 times:

| | JS, gzipped | Mounted after |
|---|--:|--:|
| DOM by hand | 0.9 kB | 40 ms |
| Preact 11, hooks | 6.2 kB | 58 ms |
| Preact 11 with signals | 8.8 kB | 68 ms |
| Solid 2.0 | 14.5 kB | 65 ms |
| Svelte 5 | 16.8 kB | 76 ms |
| React 19 | 68.0 kB | 158 ms |

Redrawing the 500 rows took 19 to 34 ms in all of them, apart from one Svelte run at 52 ms that I didn't chase, since no list here draws 500 rows at once.

Preact with signals it is:

- React costs 59 kB more and mounts 90 ms later on the phone profile, for nothing this app needs.
- Hand-written DOM is the smallest, but steps 3 to 5 add an options form, virtual lists, a table and dialogs. That's a lot of update code to get wrong by hand, to save 8 kB.
- Solid 2.0 came out bigger than Preact here, and its Vite plugin is still a `3.0.0-next` build on npm (the stable one wants Solid 1).
- Svelte needs its own type checker and ESLint parser. Preact's TSX is checked by plain `tsc`.
- Signals keep state outside components, which is what a map and two workers need: they aren't components.

There's no Preact preset for Vite in the build. Vite's own transformer compiles the JSX (`jsxImportSource: preact`), which saves a Babel dependency. The cost is that an edit in dev reloads the page instead of swapping the component.

CSS is plain files with custom properties. The whole stylesheet is 3.1 kB gzipped, and I don't see what a utility framework would add at this size.

TypeScript is 6.0 and not 7, because typescript-eslint 8.75 only supports versions below 6.1. `src/js` uses 7 for its type tests. Move when the linter can.

### Map

A minimal map with each library, built the same way:

| | JS, gzipped | Notes |
|---|--:|---|
| Leaflet 1.9.4 | 43.3 kB | Can't draw OpenFreeMap's vector styles on its own. |
| OpenLayers 10.11 with ol-mapbox-style | 162.3 kB | Canvas 2D. |
| deck.gl 9.4, core and layers | 253.8 kB | No basemap: it goes on top of one. |
| MapLibre GL JS 5.24 | 271.1 kB | One file, worker inside. |
| MapLibre GL JS 6.21 | 445.3 kB | 293.7 kB plus a 151.6 kB worker file, loaded in parallel. |

Time until the `positron` basemap of central Prague was completely drawn, on a 390x844 screen with the CPU slowed 4 times, median of 7:

| | Fast connection | Slow 4G |
|---|--:|--:|
| OpenLayers | 2.6 to 3.0 s | 5.6 s |
| MapLibre 5.24 | 1.4 s | 7.4 s |
| MapLibre 6.21 | 1.4 s | 7.7 s |

OpenLayers is the light one: 283 kB less, and 2 s sooner on slow 4G. I picked MapLibre anyway:

- The million-feature table above. MapLibre has the pieces for a pipeline with no main-thread work: a vector source, `addProtocol`, tiles parsed and laid out in its workers, WebGL for the drawing. OpenLayers would need the same tiler from us and then draws vector tiles with canvas 2D on the main thread. I haven't measured OpenLayers with our tiler, only with its plain vector layer.
- With a fast connection it draws the basemap in half the time, and panning stays on the GPU.
- terra-draw has a MapLibre adapter, and the geotini package already has a MapLibre adapter to show off.

Version 6 over 5 costs 174 kB more to download, but the worker file loads next to the main one, and on slow 4G the basemap was done 0.3 s later. I'd rather pay that than build on the previous major.

The map chunk is the big cost of this app, 9 times the rest of the first load. That's why it's lazy, and why its size has its own budget.

Sizes of what later steps will add, bundled alone, so the budgets below aren't guesses: terra-draw with five modes and the MapLibre adapter 35.8 kB, CodeMirror 6 with a hand-picked setup and JSON 100.4 kB (132.9 kB with `basicSetup`), geojson-vt with vt-pbf 14.2 kB.

## Budgets

Sizes are gzipped at level 9 and checked in CI by `scripts/size.mjs` against `budgets.json`. The budget column is for the finished playground, not for today.

| Group | Budget | Step 1 | What it is |
|---|--:|--:|---|
| entry | 30,000 B | 16,277 B | the shell: everything in the first script |
| codec | 33,000 B | 30,420 B | geotini.js whole (the package's own budget for it is 32.8 kB) |
| css | 8,000 B | 3,068 B | the first stylesheet |
| first load, total | 70,000 B | 49,765 B | entry, codec and css: what the panel needs to convert a string |
| map | 305,000 B | 294,179 B | MapLibre and `map/engine.ts` |
| map-worker | 156,000 B | 151,589 B | MapLibre's worker file |
| map-css | 11,000 B | 10,064 B | MapLibre's stylesheet |
| map, total | 470,000 B | 455,832 B | |

For chunks that don't exist yet, the step that adds one sets its budget in `budgets.json`, about 5% over what it measures, and no higher than: data worker without format readers 60 kB, tiler worker 20 kB, draw 40 kB, editor 110 kB, each format reader 40 kB, share 25 kB.

Times, as medians from `npm run perf`:

| What | Budget | Step 1 |
|---|--:|--:|
| Phone profile: the text box is on screen | 1.0 s | 0.57 s |
| Phone profile: a string put in at that moment shows its result | 1.5 s | 0.93 s |
| Phone profile: the map exists and takes gestures | 3.5 s | 2.44 s |
| Phone profile: the basemap is drawn | 9 s | 7.2 s |
| Desktop: the text box is on screen | 100 ms | 31 ms |
| Desktop: the map takes gestures | 300 ms | 97 ms |
| A keystroke in 100 kB of GeoJSON, desktop | 16 ms | 4 ms |
| A keystroke in 100 kB of GeoJSON, CPU slowed 4 times | 50 ms | 21 ms |

The basemap time is mostly OpenFreeMap's tiles, fonts and sprite on a slow connection, so it's there to notice a regression, not as something we fully control.

Typing: no keystroke holds the main thread for more than 50 ms at any size. Text over 200 kB is processed in a worker, and the box stays live while it runs.

Big files, for step 2 to meet and measure on this machine:

| What | Budget | Spike |
|---|--:|--:|
| 10 MB of GeoJSON: on the map | 1.5 s | 0.39 s for 13 MB of points |
| 10 MB of GeoJSON: on the map, CPU slowed 4 times | 6 s | not measured |
| 100 MB or 1M features: on the map | 8 s | 5.3 to 5.6 s |
| 100 MB or 1M features: counts and sizes complete | 20 s | not measured |
| Main-thread tasks over 50 ms while any file loads | 0 | 0 |
| Frame time while panning 1M features, 95th percentile | 33 ms | 19 ms |
| Peak memory of the tab for the 100 MB file | 1.5 GB | not measured |

On a phone a 100 MB file isn't promised. Above 50 MB on a coarse-pointer device, ask before loading.

## Working on it

```sh
cd site
npm ci
npm run dev        # http://localhost:5173/geotini/
npm run check      # types, lint, format, build, smoke tests, sizes
npm run shots      # screenshots into shots/, three sizes, both themes
npm run perf       # the times above
```

`SITE_BASE=/ npm run build` builds for a domain of its own. The default base is `/geotini/`.

For the steps that follow:

- Look at every screenshot `npm run shots` writes before calling something done. Add a shot for each new state of the UI.
- The smoke tests stub the basemap and need no network. The map marks itself for them: `data-state` on `.mapview` (`loading`, `ready`, `failed`), and `data-idle` and `data-view` (lng, lat, zoom) on `.mapview__canvas`.
- MapLibre's stylesheet loads after ours. A rule that restyles something of MapLibre's starts with `.app .mapview` to outweigh it. The map once had zero height because of exactly this, and every test still passed.
- A new dependency in the entry chunk needs a size measurement in the commit message. Prefer a lazy chunk.
- Text a person reads follows the repository's style: plain, short, no hype, no exclamation marks. Say what happened and what to do.
- Don't touch `src/js`. If the playground needs something from the library, write it down for the maintainer.

## Open questions

- Precision. The playground encodes at 6 decimals, since most GeoJSON has 6 or 7 and the README's first example uses 6. The library's default is 5. Step 3 adds the control; the default is the maintainer's call.
- Feature properties. geotini holds geometry only. The model keeps properties for the table and for GeoJSON export, and the string list ignores them. A permalink of strings loses them, and the share dialog has to say so.
- What the size comparison counts. Today it's the characters of the string against the geometry as minified GeoJSON at the string's precision, the way the README measures. Step 3 adds gzip and should say which is which.
- Several strings in a URL. The alphabet has no `.` or `,`, so either can separate strings in a fragment. Step 5 decides, and sets a length above which it offers a GeometryCollection or a file instead.
- A real phone. Everything about phones here is Chromium's emulation. iOS Safari with the keyboard open is the part I trust least.
