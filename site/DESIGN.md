# geotini playground: design

This is the spec the playground is built against. It's built in six steps, and step 1 wrote this file together with the shell. Step 2 added the data core: the two workers, the model, the importers and opening files. Step 3 added the geotini panel: options, the list of strings, sizes, refusals with their place, the canonical string and the binary form, and with it the logo and the colors that come from it. Steps 4 to 6 read this before they start, and change it in the same commit when they change a decision in it. Where a step left the plan of the one before, the section says what changed and why.

The numbers here were measured on 2026-12-07 and 2026-12-08, on a Ryzen 7 5800X with an RTX 3080 and Chromium from Playwright 1.65. "Phone profile" always means Lighthouse's mobile settings: CPU slowed 4 times, 1.6 Mbit/s down, 750 kbit/s up, 150 ms round trip, nothing cached. I don't have numbers from a real phone yet. The throwaway benchmarks behind the stack tables aren't in the repository; `npm run perf`, `npm run bench` and `npm run size` are what's kept.

## What it is

A map and one panel. You paste, drop or draw a geometry, and you see it on the map and as a geotini string at once. Think of geojson.io, with geotini as the second language next to GeoJSON, and built to stay usable with a 100 MB file.

It's fully client-side. No uploads, no analytics, no keys. Tiles come from OpenFreeMap. The codec is imported from `../src/js/src`, never from npm, so the playground always runs the code in the repository.

## The first screen

- The map fills the screen, and the panel sits beside it (desktop, tablet) or over its lower half as a sheet (phone).
- The panel shows one text box, "Paste a geotini string here. GeoJSON works too.", then a row of examples and one line: "Everything runs in your browser. Nothing is uploaded."
- The box takes either format. The text goes to the tab it belongs to, and the tab you're on shows the result.
- A file dropped anywhere on the window opens, and so does one picked with Open in the bar or pasted as text. From step 4 you can draw on the map. None of it needs anything opened first.
- Everything else (options, sizes, binary, table, export) is one tap away in a tab or a menu, and nothing covers the map until it's asked for. The empty panel has none of it: the options and the folds come with the first document, under its string.

## Feature map

| Feature | Step | Now |
|---|---|---|
| Shell: bar, panel, map, bottom sheet, themes, empty states | 1 | built |
| Paste box: GeoJSON to string and back, several strings, error code shown | 1 | built. Since step 2 it goes through the data worker, and a box holds up to 200,000 characters |
| Screenshot harness, smoke tests, size check, CI | 1 | built |
| Worker pipeline and the in-memory model | 2 | built: `src/data/`, with unit tests in `tests/unit/` |
| Open, drop and paste files: GeoJSON of any size (a geometry, a Feature, a collection, one per line), lists of strings, binary values as hex or base64 | 2 | built, with progress, cancel and a summary |
| Other formats: WKT, WKB (hex or bytes), KML and KMZ, GPX, TopoJSON, CSV and TSV with lat/lon or a WKT column, FlatGeobuf, Shapefile (zipped or its files dropped together) | 2 | built, each one a lazy chunk in the data worker, 0.7 to 2.3 kB gzipped |
| Map fed by our own tiler worker, fast at 1M features | 2 | built, see "The map at a million features" |
| Big-file benchmarks against the budgets below | 2 | built: `npm run bench` |
| Options: precision, Z and M precision, check, encoder (default, speed, size) | 3 | built. Precision 0 to 15, 6 to start with. Kept in `localStorage`. The decoder's limits and "require a check" are in a fold under them |
| One string per feature in a virtual list, sizes against GeoJSON raw and gzipped | 3 | built. The list and the map select each other's features. Sizes by geometry type too |
| Error codes explained in place, live decode while typing | 3 | built: the code, where in the text, the characters marked, one sentence |
| Binary form: hex and base64, sizes, `toValue` and `fromValue` | 3 | built, for the document's one string or the selected feature's |
| Canonical string, and a mark when the string shown isn't the canonical one | 3 | built, with one press to replace it, and `canonical(str, { to })` behind the size encoder |
| Dense points drawn as density | 3 | built, see "The map at a million features" |
| The logo, and a theme from its colors | 3 | built, see "Visual system" |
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

The map has zoom buttons top right on desktop and tablet and none on phones, where two fingers do it. The attribution is bottom right, always: full text when the map is 640 px wide or more, MapLibre's compact form below that. The map is flat and north-up: rotation and tilt are off.

The compact form used to stay open, and on a phone it took two lines over the map. Now it's "OpenFreeMap © OpenMapTiles Data from OpenStreetMap", shown when the map appears and folded into its (i) button after five seconds or at the first use of the map. That text is one line at 390 px in Segoe UI, and should be in Roboto and San Francisco, which aren't wider. In the wide font of the Linux machine CI runs on it's still two lines for those five seconds. A tap on the button opens it, and then it stays open. OpenStreetMap's attribution guidelines allow exactly this: the credit may collapse on its own after five seconds or on interaction, as long as it's visible at first without anyone asking. The "MapLibre" link is left out on phones, where it was what made the second line. Its license doesn't ask for a credit on the map.

Step 4 puts the drawing tools in a column at the top left of the map, and on phones in a row at the top left under the bar. The drop target is the whole window: while a file is dragged over it, a card in the middle says "Drop it to open it" and which formats are read. On desktop the panel's right edge becomes draggable when the table arrives (320 px to 60% of the window).

### The bottom sheet

- Three heights: peek (the handle and the summary, 84 px plus the bottom safe area), half (half of what's under the bar) and full (all of it). It starts at half, so the first screen shows the text box.
- Only the grab area drags it: the handle and the summary. The body scrolls like any other scroller, and the map never sees a touch that started on the sheet. That's the whole answer to "doesn't fight map gestures": two elements, each with its own gestures, no shared ones.
- Let go slowly and it goes to the nearest height. Let go at 0.5 px/ms or faster and it goes to the next height in that direction.
- A tap on the grab area toggles peek and half. On the handle, Arrow Up and Arrow Down step through the heights, and Enter toggles.
- A button inside the grab area (Cancel while a file is read, "Open it") carries `data-no-drag`: a touch on it neither drags nor toggles the sheet.
- Focus that lands in a body the sheet is hiding opens it to half. So does a file that failed to open, since its reason is in the body.
- The map pads its view by the part the sheet covers, up to the half height, so a fitted geometry is centered in what you can see. The attribution moves up with the sheet, up to half.
- The app's height follows the visual viewport, so an on-screen keyboard shrinks the sheet instead of covering it. This part is untested on a real iPhone.

`ui/sheet.ts` is all of it. `tests/sheet.spec.ts` drags it with touch events through the DevTools protocol.

## The panel

Top to bottom, the same on every size:

1. Bar: the brand, then actions on the right. Now: Open, GitHub, theme. Step 5 adds Share. More than four actions go into one menu. The word "playground" next to the name goes away when the bar is short of room: in the tablet's 340 px panel, and on phones narrower than about 380 px.
2. Summary, 72 px (64 on phones): what the document is and how many positions on the left, the size as geotini and its share of the GeoJSON on the right. It's the sheet's grab area, and at peek it's all you see, so it must always say something useful in two lines. Step 3 can make it open a size breakdown. While a file is read it says "Reading name", how far it is ("16.8 MB of 30.0 MB, 70,057 features so far"), has Cancel on the right and a 2 px progress bar along its lower edge. Once the counts are there and the strings are still being counted, the right side says "Counting".
3. Tabs: `geotini`, `GeoJSON`, and from step 4 `Table`. A tab is a view of the one document. Editing in any of them changes the document, and the others follow.
4. The tab's body, the only part that scrolls.

What each tab holds:

- geotini: the string, or one string per geometry, in a text box or as a list of rows. Under it: the options in one row, the sizes, the binary form. Then the examples. "The geotini tab" below has the details.
- GeoJSON: the text, as an editor that fills the body. From step 4 it's CodeMirror, loaded when the tab is first opened.
- Table: one row per feature, properties as columns. Selecting a row selects the feature on the map and in the string list.

A document that came from a file or from pasted text in another format starts its tab with a box of facts: the file's name, format and size, the features, the geometry types with their counts, the positions and the bounds. Notes from the reader follow it, for example that a file's coordinates aren't WGS84. A document typed into a box has no such box; the summary says enough.

A text over 200,000 characters doesn't go into a text box. The geotini tab shows the strings as the list, and the GeoJSON tab shows the start of its text (the first features that fit in about 20 kB), read-only, with a note under it that the map and the numbers are for all of it.

A message about the text in a tab sits right under that text: a refusal or a note. One message at a time. A text that doesn't parse leaves the document and the map as they were.

A file that doesn't open leaves them as they were too. Its message goes above the tab's text, in the refusal's colors, with a button to dismiss it: the file's name, then what was wrong and where, as far as the reader knows ("cut-off.kml didn't open. XML, line 117: a tag is never closed.", "Feature 2: a coordinate is "north", not a number."). A CSV without coordinate columns lists the columns it does have.

### The geotini tab

Top to bottom: the strings, a note when they were pasted, the options, and two folds, Sizes and Binary value. Only the strings are there before a document is. The rest is `ui/Tools.tsx`, a chunk of its own that's asked for when the data worker has answered once, or with the first document.

The strings are a text box or a list. One geometry is always the box. More than one can be either, and a switch above them (Text, List) picks. A file with more than 200 features opens as the list, and a text over 200,000 characters has only the list, with Clear where the switch would be. A feature picked on the map turns the box into the list, since that's where its row is.

The list is one row per feature: its number, its type in two letters (Pt, Ln, Pg, MPt, MLn, MPg, GC), the string on one line with an ellipsis, its length, a button that shows the whole string under the row and a button that copies it. Ten rows show, and only they and four above and below are in the page. They come from the data worker through `rows(start, end)`, 50 at a time. A row is 36 px, and 44 with a coarse pointer (`--row-h`). Browsers stop laying an element out somewhere past ten million px of height, and a million rows are 36 million. So a list is at most 8 million px tall, and past that it scrolls in proportion and the rows are placed by arithmetic. Up, Down, Page Up, Page Down, Home and End move the selection. A feature without a geometry has "no geometry" where the string would be, and one the encoder refuses has "no string at these options".

Selection is one row number in the store (`selected`). A press on a row selects it and takes the map to it: the feature's bounds are fitted, and a point is gone to at zoom 15 or closer. A press on a feature on the map selects it and brings its row into view, and the map stays where it is. A press on nothing clears it. Step 4's table should use the same signal.

The options are three selects in one row: Precision (0 to 15, the format's range), Check (none, short, full, the spec's names) and Encoder (default, speed, size). Z precision and M precision appear next to them when the document has Z or M, each with "same" for the main precision. A line under them says what the choice means: how much ground a decimal is, what a check adds, what an encoder costs. Under that a fold, "Decoder limits": the most characters and the most positions a pasted string may have (`maxLength`, `maxPositions`, empty for the format's defaults) and "Require a check". A change of the first kind writes every string again. A change of the second reads the pasted text again.

Which strings are shown depends on where they came from:

- From GeoJSON or any other format: written at the options.
- Pasted as strings: as they were pasted, each at its own settings. A note says what those are ("precision 6, no check"), and whether the string is the canonical one for its geometry at them. If it isn't, the note shows the canonical string and "Use the canonical string" replaces it. For several strings it says how many aren't and which is the first, and one button replaces them all. "Write it at the options" writes them at the options instead, and so does any change of an option.
- With the size encoder, strings that were pasted are converted with `canonical(str, { to })`, which gives the same string as decoding and encoding again and never goes through floating point.

When the encoder refuses a geometry at the options (a coordinate too large for 15 decimals, say), the panel says how many features have no string and gives the encoder's own sentence.

Sizes is open by default: a table of geotini against GeoJSON, in characters and gzipped, with the share of each. GeoJSON here means the same geometries, minified, with the numbers the strings hold, so both sides are at the same precision and properties are in neither. Gzipped means that text through gzip, one string or one geometry per line. The binary size is in the sentence under the table. For more than one feature a second table has the same by geometry type. The summary at the top of the panel keeps its one comparison, characters against GeoJSON.

A refusal has four parts: the code from SPEC.md section 14, where it is ("Line 3, character 9 of 22"), the string around that place with the characters marked, and one sentence. A press on the marked string selects those characters in the box. "Where a refusal is" under Architecture says how the place is found, since the library gives only the code.

Binary value is closed by default. It says in one line what the form is for, then shows the value of the document's string, or of the selected feature's, as hex and base64 with its size against the string. Each has a copy button. A value pasted into the box as hex or base64 has been read since step 2, and comes out as the same string.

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

The colors come from the logo's palette (`assets/README.md` at the repository's root): coral `#FD8562`, navy `#2C385A`, mint `#5FDFA7`, deep mint `#47BA8E` and cream `#FAF0DA`. Step 1's violet accent is gone. Navy is the text on light and the surface on dark, cream is the text on dark and tints the light surfaces, mint is the accent and coral is the data on the map.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--bg` | `#fffdf8` | `#1b2238` | panel, bar, controls |
| `--bg-sunken` | `#f8f2e4` | `#141a2c` | text boxes, notes, the list |
| `--bg-hover` | `#f3ead6` | `#28314f` | hover |
| `--border` | `#e9dfc9` | `#313b5c` | dividers, box borders |
| `--border-strong` | `#948a72` | `#6a779f` | the edge of a control, chips, the handle |
| `--text` | `#2c385a` | `#faf0da` | text |
| `--text-muted` | `#5b6584` | `#b4bace` | labels, secondary text |
| `--accent` | `#13704f` | `#5fdfa7` | the selected tab, focus, the size number, links that act |
| `--accent-hover` | `#0e5c40` | `#7fe8ba` | the same, hovered |
| `--accent-soft` | `#e3f6ec` | `#1f3d3f` | pressed chips, the selected row |
| `--on-accent` | `#ffffff` | `#14261f` | text on the accent |
| `--danger` | `#b4321a` | `#ff9d86` | refusals, and the mark in a refused string |
| `--danger-soft` | `#fde8e0` | `#47262a` | the background of a refusal |
| `--ok` | `#13704f` | `#5fdfa7` | confirmations |
| `--data` | `#e2552d` | `#fd8562` | the document on the map |
| `--data-selected` | `#2c385a` | `#faf0da` | the selected feature on the map |
| `--map-bg` | `#f2f3f0` | `#0c0c0c` | the map's place before it loads, matched to the basemap |

Navy, cream, mint and coral are in there as they are. The rest are shades of them, because the palette is light: mint on white is 1.7:1 and coral is 2.4:1, and neither can be text or the edge of a control there. So on light the accent is mint taken down to `#13704f`, past deep mint, which is still only 2.4:1, and the data is coral taken down to `#e2552d`. On dark, mint and coral are used as they are. The light surfaces are cream thinned towards white: the panel is nearly white, and the sunken boxes are close to cream itself. Danger is a red next to coral, darker on light and lighter on dark, and never the only sign of a refusal: the code and the icon are there too.

Contrast, computed with the WCAG formula. Text needs 4.5:1 (AA), and the edge of a control or a shape on the map needs 3:1.

| Pair | Light | Dark |
|---|--:|--:|
| `--text` on `--bg` | 11.4 | 13.9 |
| `--text-muted` on `--bg` | 5.7 | 8.2 |
| `--text-muted` on `--bg-sunken` | 5.2 | 8.9 |
| `--accent` on `--bg` | 6.0 | 9.5 |
| `--accent` on `--bg-sunken` | 5.4 | 10.4 |
| `--accent` on `--accent-soft` | 5.4 | 7.0 |
| `--danger` on `--danger-soft` | 5.2 | 6.6 |
| `--border-strong` on `--bg` | 3.4 | 3.6 |
| `--on-accent` on `--accent` | 6.1 | 9.5 |
| `--data` on `--map-bg` | 3.4 | 8.1 |
| `--data-selected` on `--map-bg` | 10.4 | 17.3 |

`--border` is under 3:1 on purpose. It draws dividers and the outline of a box of text, which say nothing by themselves. What a person has to find to use, a select or an input, has `--border-strong`.

Coral draws the data because the basemaps have nothing like it: water is blue or grey, parks are green, roads are white or yellow. The selected feature is drawn in the text color, navy on light and cream on dark, 2 px wider, so it stands out from coral and from the basemap by lightness and not by hue. The map reads all three colors from the tokens at run time (`--data`, `--data-selected`, `--bg`), so there's one place to change them.

The basemaps are OpenFreeMap's `positron` (light) and `dark`. They're quiet on purpose, so the data is the loudest thing on the map.

Icons are inline SVG in `ui/Icon.tsx`: a 24 px grid, 1.75 px round strokes, drawn at 14 to 18 px. The stroke icons are Lucide's (ISC), copied in one by one. No icon font and no icon package.

The logo is the one in `assets/`. Step 1's martini glass is gone. `public/favicon.ico` and `public/apple-touch-icon.png` are copies of the files there, and the bar has `public/logo.webp`: the logo at 72 px for a 24 px mark, 3.6 kB, made from `assets/logo-128.png` with Chromium's WebP encoder at quality 0.8. The 64 px PNG was 8.6 kB, and on the phone profile the picture shares the connection with the data worker. There's no web manifest, so there's no manifest icon. Step 6 should add both if the playground is to be installable.

## Architecture

### State

State lives in signals (`@preact/signals`) in `src/state/`, outside the components. Components read signals, the map subscribes with `effect`, and nobody keeps a copy.

- `store.ts`: the document's summary (`doc`), each tab's text and whether it's all of it (`partial`), the open tab, the problem and the note of the last edit, the file being read (`loading`), the question before a big file (`asking`), the file that didn't open (`loadError`), the options (`options`, kept in `localStorage` under `geotini:options`), the selected feature (`selected`) and whether the strings are a box or a list (`view`).
- `ui.ts`: theme, phone or not, how much of the map the sheet covers.
- `ui/sheet.ts`: the sheet's resting height.
- `map/tiles.ts`: the revision of the document the tiles are cut from.

The main thread holds a summary only: counts by geometry type, positions, bounds, sizes, the source's name, format and bytes, the reader's notes, a revision number. The features stay in the data worker, and the UI asks for what's on screen through `data/client.ts`: `rows(start, end)` for a list (type, positions, properties and id as JSON text, the string), `feature(row)` for one GeoJSON feature, `text(format, start, end)` for a range of either text. Step 3's list uses `rows`, and added `bounds(row)` for going to a feature, `inspect(row)` for one string looked at closely (its settings, its value as hex and base64, its canonical string when it isn't that) and `form(row, which)` for a whole value to copy. `feature` and `text` still wait for step 4's table and step 5's export.

Every change of the document gets a new revision. The store sends one request at a time and keeps only the newest one waiting, so typing fast never queues up conversions.

The strings have a number of their own, the `stamp`. An option that changes gives the same document other strings: the stamp goes up and the revision doesn't, so the map has nothing to draw again. The list throws its rows away when the stamp changes and asks for the ones on screen again. Sizes and inspections carry the stamp they were made for, and one for an older stamp is dropped.

### Workers

Two workers, plus MapLibre's own.

- The data worker (`data/data.worker.ts`, logic in `data/host.ts`) owns the document: it reads files, runs the importers and the codec, keeps the model, computes sizes and stats, and answers range requests. It starts with the page, because the codec is in it.
- The tiler worker (`map/tiler.worker.ts`, logic in `map/tiler.ts`) owns the map's copy and answers tile requests with MVT bytes. It starts with the first document.

They're separate so that a pan never waits behind an encode of a million features. Messages are plain objects with a request id over `postMessage`, with `ArrayBuffer`s transferred. No RPC library. The two workers talk over a `MessageChannel` of their own, so the document never passes through the main thread.

This is where step 2 left the plan. Step 1 had both workers parse the same `Blob`, each on its own core, and had the data worker write GeoJSON into a `Blob` for the tiler when the format was something else. What's built is serial: the data worker reads the file once into the model, and sends the tiler a copy of the model's typed arrays (coordinates, offsets, types, part lengths, no properties). Three reasons:

- Memory. Two parsers mean two JSON trees alive at once. Parsed whole in one worker, the 100 MB file put the tab at about 950 MB, 650 MB of it JS heap. A second parser would add most of that heap again.
- One path for every format. A Shapefile or a list of strings reaches the tiler exactly as GeoJSON does, and nothing is serialized to GeoJSON only to be parsed again.
- Row ids. The tiler's feature ids are the model's rows by construction. With two parsers they'd agree only as long as both skipped the same broken features.

The cost is that the map waits for the read to finish: 1.26 s of the 2.01 s until the 100 MB file is drawn. That's well inside the budget, so I didn't build the parallel path.

Edits don't go to the tiler as diffs. Every change sends the arrays again and the tiler rebuilds. For a document typed into a box that's microseconds, and a file is only replaced whole so far. Step 4's vertex editing of a big document is the case this doesn't cover yet (see "The map at a million features").

Every conversion goes through the data worker, a pasted string of 22 characters included. The numbers behind that, from `npm run perf` (median of 12 keystrokes, 5 loads):

| One keystroke in | Main thread held | Answer in the panel | Of that, converting in the worker |
|---|--:|--:|--:|
| a string of 22 characters, desktop | 1 ms | 2 ms | under 1 ms |
| 100 kB of GeoJSON, desktop | 6 ms | 9 ms | 7 ms |
| a string of 22 characters, CPU slowed 4 times | 2 ms | 7 ms | under 1 ms |
| 100 kB of GeoJSON, CPU slowed 4 times | 21 ms | 25 ms | 4 ms |

The answer is in the panel a millisecond or two after the main thread is free again on desktop, and about 5 ms after with the CPU slowed. What holds the main thread on a keystroke in 100 kB is the text box itself, not the conversion, and it's the same with or without a worker. Chromium doesn't slow workers when it slows the page (see "Working on it"), so on a real phone the 4 to 7 ms of converting would be more like 20 ms.

These are keystrokes on a quiet page. Typed while the map was still redrawing the previous edit, the answer to a keystroke in 100 kB took up to 74 ms with the CPU slowed. The main thread is free in between, so the box doesn't stutter; the numbers in the summary follow a few frames later.

A main-thread path for small text would save those few milliseconds. It would also put the codec in the page as well as in the worker, 30 kB more on a first load that has 7 kB to spare. So there's one path, and no conversion on the main thread.

The first load didn't get lighter for it, though. The data worker is 40.7 kB with the codec, the model and the GeoJSON reader in it, where the codec alone was 30.4 kB, and the entry grew by the Open UI. First load is 63.4 kB against 49.8 kB after step 1, inside its 70 kB budget.

### Options, and writing the strings again

`data/options.ts` has the options and what they mean to the codec: `encodeOptions` for `encode`, `decodeOptions` for `decode`, `target` for `canonical(str, { to })`. The data worker keeps the current ones, and every request that makes a document brings them along.

The worker knows three ways to show a document's strings (`Mode` in `data/text.ts`): `given` (as pasted), `canonical` (each pasted string's canonical spelling at its own settings) and `options` (written at the options). A document that didn't come from strings is always `options`. "The geotini tab" above says when each applies.

A change of an encoding option is one message, `options`. The worker doesn't touch the model. It bumps the stamp, and then the same thing happens as after a file is read: a document of up to 30,000 positions is counted before the answer goes back, and a bigger one is counted in slices of 30 ms, with `sizing` messages that the summary shows as a percentage, a `sizes` message when the counts are done and a `gzip` message after the second pass. The page asks for the rows on screen again when the stamp changes. Nothing is written on the main thread, and no string is kept: the 100 MB file's 414,500 strings are written again and counted in under a second, with 20 to 30 reports of progress, and no main-thread task in that time is over 50 ms. Their gzipped sizes follow about two seconds later. A newer change stops the count of an older one.

A change of a decoding option (the limits, or "Require a check") matters only for text that was pasted as strings. The store sends that text through `convert` again.

What Sizes counts, for the features that have a string:

- `chars`: the characters of the strings.
- `bytes`: the bytes of their binary values, `toValue(str).length` each.
- `jsonChars`: `JSON.stringify(decode(str))` of each, so the GeoJSON has exactly the numbers the string holds.
- `byType`: the same three by geometry type.
- `gzip`: both texts through `CompressionStream('gzip')` in the worker, one string or one geometry per line, fed in pieces of 512 kB so that neither text exists whole. They always come in a message of their own, `gzip`, after the counts. For a small document that is because compressing is asynchronous and the first answer shouldn't wait. For a big one it is a second pass over the strings, because gzip is about 70% of the work ("Budgets"). A browser without `CompressionStream` shows a dash.
- For pasted strings, how many aren't canonical and which is the first.

A feature the encoder refuses is in none of these. It's counted in `skipped`, and the panel says so.

### Where a refusal is

`GeotiniError` has a code and no position. The panel wants to mark the place, so `data/inspect.ts` finds it by asking the decoder more questions. It's a chunk of 2.1 kB that the worker loads with the first refusal, or the first string looked at closely.

- `BAD_CHARACTER`: the first character outside the alphabet.
- `TRUNCATED`: the end of the string.
- `CHECKSUM`: the check's characters at the end, 2 or 6 by the header's bits. When a check is required and the string has none, the header.
- `TRAILING_DATA`: everything after the geometry. The geometry ends at the shortest prefix that isn't refused as truncated, found by bisection. If that prefix is refused too, its last character has bits set where the padding is, and that character is marked.
- Every other code: the shortest prefix that the decoder refuses with the same code. The message says "refused by here", because the decoder may have read the cause earlier. When that prefix is the whole string, nothing is marked, and the panel says that the decoder read all of it before refusing.

The last rule rests on something the decoder does and the spec doesn't promise as such: a prefix of a refused string is refused as `TRUNCATED` up to some length and with the final code from there on. `tests/unit/panel.test.ts` checks that on every vector of `vectors/invalid.json`. An earlier try, changing characters at random to see which ones mattered, was wrong for the rules that are judged at the end of a geometry (SPEC.md section 13).

The settings of a string (precision, Z and M precision, kind of check) are read from its header bits in the same file, from SPEC.md section 3. The fast codec doesn't expose them.

### The model

`data/model.ts`. One document is:

- `coords`: every coordinate, a `Float64Array`. `start[row]` is where a feature's coordinates begin and `stride[row]` is 2, 3 or 4 numbers per position.
- `type[row]`: 0 for a feature without a geometry, 1 to 7 for the GeoJSON types.
- `shape` and `shapeStart[row]`: the lengths of a geometry's parts (the rings of a polygon, the polygons of a multipolygon, the members of a collection), enough to rebuild it from the flat coordinates.
- `props`, `ids`: each feature's properties and id as JSON text, UTF-8 in one buffer each with an offset per row, parsed only when someone asks for that row.
- `strings`: for a document that came in as geotini strings, the strings as given, so that the tab shows what was pasted and not a re-encoding of it.
- stats: counts by type, positions, bounds, whether anything has Z or M.

A million points is 16 MB of coordinates and a few MB of offsets. The model keeps the source's coordinates as they were, unrounded. Strings are encoded when a row is shown or an export asks, and nothing keeps a million of them.

A feature whose geometry isn't valid GeoJSON stops the import with its number ("Feature 2: a coordinate is "north", not a number."). `Builder.add` checks before it writes, so a refused feature leaves nothing half-added.

### How a file flows

1. A drop, the file picker or a paste gives a `File` or a `Blob`. The main thread never calls `text()` or `arrayBuffer()` on it. It posts it to the data worker.
2. The worker reads the first 64 kB and decides what it is from the content first and the extension second (`data/detect.ts`), then loads that format's reader, a chunk of 0.7 to 2.3 kB.
3. The reader fills a `Builder` and reports progress. Between chunks the worker lets its messages in, which is how Cancel gets through. The document being replaced stays until the new one is complete, so a cancelled or failed file changes nothing.
4. The worker posts the summary without sizes and both tabs' texts (whole if short, the start if not), sends the arrays to the tiler, and then counts the strings in slices of 30 ms. The summary's right side says "Counting" and how far it is until that's done. The two sizes through gzip come after that, in a second pass over the strings.
5. The tiler says which revision it's ready for. The map refetches its tiles, keeping the old ones on screen until the new ones are in, and fits the bounds.

A document of up to 30,000 positions skips the last two waits: its sizes are counted before the answer goes back, about a microsecond per position, so a keystroke gets one complete answer. Only its gzipped sizes come in a message of their own, a moment later.

The page draws the panel of a new document a part per frame: the summary, the facts, the list, the options, Sizes, Binary value (`useFrames` in `ui/Tools.tsx`). "Budgets" says why.

GeoJSON isn't parsed in one `JSON.parse`. A scanner over the bytes (`Scanner` in `data/geojson.ts`) finds where each feature of the root `features` array starts and ends, or each top-level value of a newline-delimited file, 8 MB of the file at a time. Each batch of features is parsed with one `JSON.parse`, added to the model and dropped. So the worker holds one 8 MB slice and its tree, never the tree of the whole file. Measured on the 100 MB file (414,500 features) and the 144 MB one (1M points), desktop:

| | Summary after | Drawn after | Most memory the tab had | Most JS heap |
|---|--:|--:|--:|--:|
| 100 MB in 8 MB slices | 1.26 s | 2.01 s | 597 MB | 318 MB |
| 100 MB in one `JSON.parse` | 1.01 s | 1.74 s | 957 MB | 629 MB |
| 1M points in 8 MB slices | 1.88 s | 2.13 s | 613 MB | 342 MB |
| 1M points in one `JSON.parse` | 1.45 s | 1.71 s | 957 MB | 653 MB |

The slices cost 0.3 to 0.4 s and save about 350 MB. Both are under the 1.5 GB budget, so a streaming parser in the strict sense (a tokenizer written by hand, or a library) isn't needed, and I didn't add one. The slices stay because a phone has the least memory to spare and the reader was needed for newline-delimited files anyway. `?parse=whole` in the URL switches to the single `JSON.parse`, and `npm run bench -- --whole` measures it.

Members a reader can't keep are said, not dropped in silence: a `crs` member other than CRS84, a `.prj` that isn't WGS84, coordinates outside 180 and 90 degrees, positions longer than four numbers.

A pasted text is already a string on the main thread, and that can't be helped. Over 200,000 characters, or in a format the boxes don't take (WKT, KML and the rest), it's wrapped in a `Blob` and takes the file path.

Text views degrade by size. Up to 200,000 characters: full two-way editing in the box. Above: the strings as the list, and the start of the GeoJSON, read-only (see "The panel"). Step 1 planned 1 MB for editing and read-only views up to 20 MB. A plain textarea with 100 kB in it holds the main thread 20 to 25 ms a keystroke at 4 times slowdown, before any conversion, and that grows with the text. So the box stops at 200,000 characters until step 4 measures CodeMirror. The list has no such limit: it's the same ten rows for a million strings.

### The formats

Each reader is a file in `data/formats/`, written here, loaded by the data worker when a file of that kind first comes. No reader is a library. Each turned out short enough to write: the biggest is 2.3 kB gzipped and all ten together are 13.8 kB. So the playground still has no runtime dependency beyond Preact, signals, MapLibre and MapLibre's two tile packages.

| Format | Recognized by | Reads | Doesn't |
|---|---|---|---|
| GeoJSON | `{` or `[` | a geometry, a Feature, a FeatureCollection, an array of them, one per line (NDJSON, RFC 8142 sequences) | |
| geotini | text made of the alphabet only | strings one per line, or separated by commas or spaces; binary values as hex or base64, through `fromValue` | |
| WKT | a geometry keyword | the seven types with Z, M and ZM, `EMPTY`, PostGIS's `SRID=4326;` in front, any number of geometries | curves |
| WKB | hex that starts with a byte order, `.wkb` | both byte orders, ISO and EWKB type codes, Z and M, as hex lines or as bytes one after another | curves |
| KML, KMZ | `<kml`, `.kmz` | Placemarks with Point, LineString, LinearRing, Polygon, MultiGeometry, `gx:Track`; name, description and ExtendedData as properties | styles, network links, overlays |
| GPX | `<gpx` | waypoints, routes and tracks, with elevation as Z when every point has one; name, desc, cmt, type, sym, time, src and number as properties | the time of each track point, extensions |
| TopoJSON | `"type":"Topology"` | every object, arcs with or without a transform; a GeometryCollection becomes features | |
| CSV, TSV | a header row with columns named like `lat` and `lon`, or one named like `wkt` or `geom` | comma, tab, semicolon or pipe, quoted fields; a geometry column of WKT, hex WKB or GeoJSON; the other columns as properties, kept as text. A row whose coordinates can't be read stays, without a geometry | addresses |
| FlatGeobuf | its magic bytes | every geometry type but curves, properties of every column type, files with or without an index or a feature count | |
| Shapefile | `.zip` with a `.shp` in it, or a `.shp` with its `.dbf`, `.prj` and `.cpg` dropped together | Point, PolyLine, Polygon, MultiPoint, with Z; `.dbf` attributes; `.cpg` for the encoding | M values, MultiPatch |

The XML reader (`formats/xml.ts`) and the zip reader (`formats/zip.ts`, with the browser's `DecompressionStream`) are chunks of their own, shared by KML and GPX and by KMZ and Shapefile.

Coordinate systems: the playground doesn't reproject, with one exception. A Shapefile whose `.prj` says Web Mercator is converted, because the inverse is two lines of arithmetic, and a note says so. A `.prj` with another geographic system (NAD83, ETRS89) is read as it is, with a note that it can be off by some metres. A projected one is read as numbers, and the note names the system, says that the playground expects WGS84 longitude and latitude, and says to reproject to EPSG:4326 first. A FlatGeobuf's CRS code and an EWKB's SRID get the same kind of note. Coordinates outside 180 and 90 degrees get a note too. Where the map puts them means nothing (a longitude wraps around, a latitude stops at the edge), and the map doesn't move to a document that's entirely out there.

### The map at a million features

MapLibre's own GeoJSON source isn't good enough for this, and it took a spike to see why. In 6.21 the worker sends the parsed data back to the main thread after loading a URL, so that `getData()` and `updateData()` work (`loadData` in the worker: `if (params.request) result.data = params.data`). Giving it an object is no better, since the object is cloned to the worker from the main thread.

So the document is drawn from a `vector` source whose tiles come from our tiler worker through `addProtocol`: geojson-vt (`@maplibre/geojson-vt`) builds the index, `@maplibre/vt-pbf` writes each tile, and the bytes are transferred. Both packages are already MapLibre's dependencies, and bundled alone they're 14.2 kB gzipped.

One million features, generated in a worker, 1440x900, basemap already loaded:

| How | 1M points (133.5 MB) | 1M polygons (248 MB) | Main thread blocked |
|---|--:|--:|---|
| OpenLayers 10, vector layer | 16.4 s | not run | 11.2 s longest task, 16.4 s in all |
| MapLibre GeoJSON source, blob URL | 17.1 s | 28.8 s | 2.2 s and 6.7 s longest, 5.0 s and 14.3 s in all |
| MapLibre vector source, our tiler worker | 5.3 s | 5.6 s | no task over 50 ms |

The last row's times were the spike's. What's built is faster, because points no longer go through geojson-vt at all. `npm run bench` on the same machine: the 1M points are drawn 2.13 s after the drop and the 100 MB mixed file (414,500 features) after 2.01 s, with no main-thread task over 50 ms. Zooming and panning across the million, frames took 16.6 ms at the median, 17.7 ms at the 95th percentile and 19 ms at worst. That's still a desktop GPU: a laptop's integrated one and a real phone are unmeasured.

How step 2 answered what the spike left open:

- Points. geojson-vt never drops a point, so its world-level tile of a million points holds all million. The tiler keeps points out of it: their mercator positions sit in two typed arrays with a grid index over them, and a tile takes the points inside it, at most one per 16 tile units (2 px) below zoom 16. From zoom 16 on, every point is in its tile. The point layer of a tile is written by hand as MVT, so no feature object is ever made for a point. Getting the tiler ready for a million points takes 0.08 s.
- What thinning means for a reader of the map. Below zoom 16 a point can be missing from a tile when another one is within 2 px of it. It comes back on zooming in. `queryRenderedFeatures` sees only what's drawn, so "the features under the pointer" is right for what's visible and a count of features in view isn't. Lines and polygons have the same property from geojson-vt: one that is under a pixel at a zoom level is left out of its tile, so a building is not on a map that shows two cities. Counts come from the model, never from the map.
- Lines and polygons go through geojson-vt (max zoom 18, extent 4096, buffer 64), which clips and simplifies per zoom. It wants GeoJSON features, so it gets a `Proxy` that looks like an array and builds each feature from the typed arrays when geojson-vt reads it. For the lines and polygons of the 100 MB file that takes 0.62 s.
- A tile has `shape` and its points, in `point0` when the tile's zoom is even and `point1` when it's odd ("Dense points" below says why). The map's layers are `doc-fill` and `doc-line` on `shape`, filtered by `$type`, and `doc-point-0` and `doc-point-1` on the points. A GeometryCollection is split into its members, all with the same id.
- Feature ids are the model's rows, in every layer. Selecting never re-tiles ("Selecting on the map" below). `tests/files.spec.ts` checks that the ids on the map are the rows of the document.
- One path. Every document is drawn through the tiler, a single typed Point included. The shell's GeoJSON source is gone.
- A new document. The tiler says which revision it has, and the map calls `refreshTiles`, which keeps the old tiles on screen until the new ones arrive. A pill on the map says "Drawing" while the two revisions differ.
- Edits are not solved. geojson-vt's `updateable` mode isn't used: the tiler rebuilds from the arrays on every change, 0.6 s for the 100 MB file. That's fine for replacing a document and too slow for dragging a vertex in a big one. Step 4 needs either diffs for the `shape` index or a separate small source for the feature being edited. I'd do the second.

The theme switch passes the document's layers through `transformStyle`, so they ride along with each basemap and nothing is added twice. On the light basemap they go in under its names, so a country's name stays readable over the data. On the dark one they go on top: its names are dark grey, and under coral they were lost either way.

#### Dense points

Step 2 drew every point at 2.5 px when zoomed out. 125,000 points spread over Europe were then a flat square of the data color, since the points a thinned tile keeps are 2 px apart and each was 5 px wide. Step 3 draws a point by how crowded it is.

- The tiler counts the points of a tile in blocks of 16 by 16 px, all of them, before thinning. The blocks line up across tile edges, because the tile's 64-unit margin is half a block. Each kept point gets a density class `d`: twice the binary logarithm of the count around it, read between the centers of the four nearest blocks, from 0 to 24. 1 is a point alone, 12 is one point in every 2 by 2 px, which is all a thinned tile can keep, and more than 12 means the tile left points out.
- A lone point is 3 px in radius zoomed out and 5 px from zoom 13, solid, with a ring from zoom 7. A packed one is about 1 px in radius at its tile's zoom, with no ring, at 60% of the color. Between the two the radius and the opacity are interpolated on `d`. Above 12 the opacity goes up again, to 95% at 24, so a place with a hundred times the points is darker than one that is just full.
- A thinned tile is shown from its own zoom to the next, and its points drift apart from 2 px to 4 px on the way. So a packed point's radius doubles over that zoom level too, and a dense patch stays covered and doesn't pulse while zooming.
- That last rule is why the points are in two layers. MapLibre works out a size that depends on both the zoom and the feature at the tile's zoom and at the next one, and draws what's between. A tile of zoom 4 needs "small at 4, double at 5" and a tile of zoom 5 needs "small at 5". One expression can't say both, and a style can't ask a tile for its zoom. With the even and the odd zooms in a layer each, every layer has one answer per whole zoom.
- From zoom 16 a tile has every point, at full size, and points on top of each other add up by themselves: there the opacity only goes from 95% down to 50% with `d`.

What it looks like, checked on the 125,000 points, the million points, the 30 MB mixed file, 237,728 GeoNames places and a month of USGS earthquakes (10,167): the uniform files are an even grain with the basemap showing through, and its names on top in the light theme. The real ones read as density: Europe and India are close to solid, Siberia is single dots, and every quake in the Pacific is a dot that can be seen. On the dark theme the dense files are still mostly coral, with the black of the map between the points. I'd call it a texture and not a slab, but it's the weaker of the two.

#### Selecting on the map

A press on the map asks `queryRenderedFeatures` for a small box around the pointer, 4 px each way with a mouse and 10 px with a finger, and takes the topmost feature in it. The pointer is a hand over a feature. The selected feature is drawn in the text color: a line 4 px wide instead of 2, a fill at 40% instead of 16%, a point bigger and with a ring.

Lines and polygons know that they're selected through `feature-state` on the `shape` layer. `setStyle` drops feature state, so the engine sets it again after every theme switch.

Points don't. The points of the selected feature are drawn again, from its geometry, in a one-feature GeoJSON source of their own (`doc-selected`). There are two reasons. Below zoom 16 the tiles may have left the point out, and `feature-state` can't draw what isn't in a tile. And a paint that asks for a feature's state costs every point of every tile: with it in the point layers, the frame that first showed the million points was 35 ms of main thread on desktop and 45 to 54 ms with the CPU slowed 4 times, and without it that frame is 11 to 38 ms. The page asks the data worker for the geometry when a Point, a MultiPoint or a GeometryCollection of up to 5,000 positions is selected.

### What loads when

| Chunk | When | What |
|---|---|---|
| entry | first | Preact, signals, the shell, the store, the worker's client |
| data worker | started by the entry's first lines, in parallel | the codec (`src/js/src/geotini.js`), the model, the GeoJSON and string-list readers, sizes |
| map | after the first frame | MapLibre, its CSS, its worker file |
| tiler worker | with the first document | geojson-vt, vt-pbf, the point tiler |
| tools | when the data worker has answered once, or with the first document | `ui/Tools.tsx` and its stylesheet: the list, the options, Sizes, Binary value, the note about pasted strings |
| inspect | inside the data worker, with the first refusal or the first string looked at closely | `data/inspect.ts`: where a refusal is, a string's settings, its canonical string, its value |
| a format's reader | inside the data worker, when a file of that format first comes | `data/formats/*.ts`, one chunk each, plus one for XML and one for zip |
| draw | step 4, when a drawing tool is first picked | terra-draw and its MapLibre adapter |
| editor | step 4, when the GeoJSON tab first opens | CodeMirror |
| share | step 5, when Share opens | QR, snippets |

The panel never waits for the map: `tests/smoke.spec.ts` holds the map chunk back and converts a string while it's held. The codec isn't in the entry any more, so a string typed before the data worker has started waits for it. On the phone profile a string put in the moment the box appears shows its result 0.9 s after the page was asked for, the same as when the codec was a chunk of the page. Anything a person doesn't see on the first screen is a dynamic import. `scripts/size.mjs` fails on a built file that has no budget group, so a new chunk can't arrive unnoticed.

## Stack

Vite 8, Preact 11 with `@preact/signals`, TypeScript 6 in strict mode, plain CSS, MapLibre GL JS 6. Five runtime dependencies in all: Preact, signals, MapLibre, and `@maplibre/geojson-vt` and `@maplibre/vt-pbf` for the tiler, which MapLibre depends on anyway.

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

Sizes are gzipped at level 9 and checked in CI by `scripts/size.mjs` against `budgets.json`. The budgets of the entry, the stylesheet, the totals and the map are for the finished playground, not for today. The budgets of the workers and the readers were set from what step 2 measured, and those of `tools`, `tools-css` and `inspect` from what step 3 measured.

| Group | Budget | Step 1 | Step 2 | Step 3 | What it is |
|---|--:|--:|--:|--:|---|
| entry | 30,000 B | 16,277 B | 19,142 B | 21,392 B | the shell: everything in the first script |
| data-worker | 43,000 B | | 40,674 B | 42,137 B | the codec, the model, the GeoJSON and string readers, options, sizes |
| css | 8,000 B | 3,068 B | 3,608 B | 3,888 B | the first stylesheet |
| first load, total | 70,000 B | 49,765 B | 63,424 B | 67,417 B | entry, data worker and css: what the panel needs to convert a string |
| tools | 5,750 B | | | 5,489 B | `ui/Tools.tsx`: the list, the options, Sizes, Binary value |
| tools-css | 1,850 B | | | 1,737 B | their stylesheet |
| inspect | 2,250 B | | | 2,145 B | `data/inspect.ts`, in the data worker |
| tiler-worker | 17,000 B | | 16,108 B | 16,397 B | geojson-vt, vt-pbf and the point tiler |
| ten format readers, total | 16,000 B | | 13,835 B | 13,836 B | each has its own group too, 1,000 to 3,000 B |
| map | 305,000 B | 294,179 B | 294,839 B | 295,688 B | MapLibre and `map/engine.ts` |
| map-worker | 156,000 B | 151,589 B | 151,589 B | 151,589 B | MapLibre's worker file |
| map-css | 11,000 B | 10,064 B | 10,064 B | 10,064 B | MapLibre's stylesheet |
| map, total | 470,000 B | 455,832 B | 456,492 B | 457,341 B | |

The first load has 2.6 kB left of its 70 kB, and steps 4 to 6 still add to it: a Table tab, a Share button, the drawing tools' buttons. Step 3 put 4.0 kB into it. 2.3 kB is in the entry: the options and the selection in the store, the Text and List switch, the refusal with its marked place, the requests of the worker's client. 1.5 kB is in the worker: the options, the three ways to write a document's strings, the sizes by type and through gzip. Everything else it built is in the three lazy chunks. If the next step runs out, the refusal's view (`Refusal` in `ui/Panel.tsx`, with its CSS) can move into `tools`, and the data worker is at 98% of its own budget, so new worker code should be a chunk like `inspect`. Raising the 70 kB is the maintainer's call.

Step 1 had a `codec` group of 33,000 B for geotini.js as a chunk of the page. The codec is inside the data worker now, so that group is gone and the first-load total counts the worker instead. Each reader measured:

| Reader | Gzipped | Budget |
|---|--:|--:|
| WKT | 1,437 B | 2,000 B |
| WKB | 1,449 B | 2,000 B |
| XML (for KML and GPX) | 1,117 B | 1,500 B |
| KML | 1,098 B | 1,500 B |
| GPX | 727 B | 1,000 B |
| TopoJSON | 972 B | 1,500 B |
| CSV | 1,271 B | 1,500 B |
| FlatGeobuf | 2,161 B | 2,500 B |
| zip (for KMZ and Shapefile) | 1,289 B | 1,500 B |
| Shapefile | 2,314 B | 3,000 B |

The reader budgets are well over 5% above their sizes, because 5% of 1 kB is a rename. They're still a twentieth of the 40 kB step 1 allowed each.

For chunks that don't exist yet, the step that adds one sets its budget in `budgets.json`, about 5% over what it measures, and no higher than: draw 40 kB, editor 110 kB, share 25 kB.

Times, as medians from `npm run perf`:

| What | Budget | Step 1 | Step 2 | Step 3 |
|---|--:|--:|--:|--:|
| Phone profile: the text box is on screen | 1.0 s | 0.57 s | 0.63 s | 0.70 s |
| Phone profile: a string put in at that moment shows its result | 1.5 s | 0.93 s | 0.92 s | 0.95 s |
| Phone profile: the map exists and takes gestures | 3.5 s | 2.44 s | 2.58 s | 2.73 s |
| Phone profile: the basemap is drawn | 9 s | 7.2 s | 7.3 s | 7.5 s |
| Desktop: the text box is on screen | 100 ms | 31 ms | 42 ms | 45 ms |
| Desktop: the map takes gestures | 300 ms | 97 ms | 98 ms | 101 ms |
| A keystroke in 100 kB of GeoJSON holds the main thread, desktop | 16 ms | 4 ms | 6 ms | 5 ms |
| A keystroke in 100 kB of GeoJSON holds the main thread, CPU slowed 4 times | 50 ms | 21 ms | 21 ms | 21 ms |

The basemap time is mostly OpenFreeMap's tiles, fonts and sprite on a slow connection, so it's there to notice a regression, not as something we fully control.

Step 3's first try had the string's result at 1.10 s on the phone profile, 0.18 s later than step 2. The line was shared: the tools' chunk was asked for when the page was first idle, which is while the data worker is still coming down, and the logo was an 8.6 kB PNG. Now the tools wait for the worker's first answer and the logo is 3.6 kB, and it's 0.95 s.

Typing: no keystroke holds the main thread for more than 50 ms at any size. The conversion runs in the data worker, and the box stays live while it runs. Step 1's keystroke numbers had the conversion in them; step 2's are the box alone, and the answer follows as "Workers" above says.

Big files, from `npm run bench` (median of 3 runs each). The files come from `scripts/gen.mjs`: `mixed-10mb` (41,795 features) and `mixed-100mb` (414,500) are points, lines and polygons with holes over Europe, with three properties each, and `points-1m` is a million points in 144 MB.

| What | Budget | Step 2 | Step 3 |
|---|--:|--:|--:|
| 10 MB of GeoJSON: on the map | 1.5 s | 0.32 s | 0.35 s |
| 10 MB of GeoJSON: on the map, CPU slowed 4 times | 6 s | 0.37 s, or about 1.0 s if the workers were slowed too | 0.58 s, or about 1.3 s |
| 100 MB: on the map | 8 s | 2.01 s | 2.27 s |
| 1M points: on the map | 8 s | 2.13 s | 2.43 s |
| 100 MB: counts complete, then sizes | 20 s | 1.26 s, 1.89 s | 1.39 s, 2.17 s |
| 1M points: counts complete, then sizes | 20 s | 1.88 s, 2.28 s | 2.12 s, 2.73 s |
| 100 MB: the sizes through gzip too | | | 4.45 s |
| 100 MB: an option changes, until every string is written again and counted | | | 0.63 s to 0.93 s over three runs of the benchmark, with 20 to 30 reports of progress |
| 1M points: the same | | | 0.51 s to 0.71 s |
| Main-thread tasks over 50 ms while an option's change is written | 0 | | 0, also with the CPU slowed 4 times |
| Main-thread tasks over 50 ms while any file loads | 0 | 0, also with the CPU slowed 4 times | 0 on desktop. With the CPU slowed 4 times, 0 in about three runs of four, and one task of 50 to 70 ms in the others |
| Frame time while zooming and panning the 100 MB file, 95th percentile | 33 ms | 17.8 ms (18.1 ms with the CPU slowed) | 17.8 ms (18.6 ms) |
| Frame time while zooming and panning 1M points, 95th percentile | 33 ms | 17.7 ms (18.1 ms with the CPU slowed) | 17.8 ms (18.4 ms) |
| Peak memory of the tab for the 100 MB file | 1.5 GB | 597 MB | 742 MB |
| Peak memory of the tab for 1M points | 1.5 GB | 613 MB | 503 MB |

"On the map" is from the moment the file is given to the page until the map has drawn that document and is idle. Memory is the most the tab's process ever had, asked from the operating system, so it has the page, both workers, MapLibre's workers and the GPU buffers the renderer holds in it. Step 3's memory is measured until the gzipped sizes are in, which is later than step 2 stopped looking, and the two columns are a day apart on a machine that was doing other things: differences of a tenth between them are noise.

The CPU-slowed row needs its caveat: Chromium slows only the main thread, and nearly all of this work is in workers. With the workers' share multiplied by 4, the phone profile would have the 100 MB file on the map in about 9.5 s and the million points in about 9.5 s too. Step 2 had 7.8 s and 8.4 s. That's arithmetic, not a measurement, and a phone's memory is the more likely limit than its speed.

What step 3 made slower when a file opens, and why:

- The map is 0.3 s later for the big files. Part of that is the day: the read of the million points took 2.08 s against 1.88 s, and step 3 didn't change it. The rest is the density. A point carries its class, the tiler counts points per block for it, and the point layers' size and opacity are worked out per point.
- The counting takes about 0.2 s longer (0.82 s against 0.63 s for the 100 MB file). The sizes now have the bytes of the binary values, which is one more pass of the decoder over each string, and the counts by type.
- Gzip is about 70% of all the counting, so it's a second pass: the counts don't wait for it. In one pass the 100 MB file had its numbers 3.8 s after the drop and an option's change took 2.6 s. In two it's 2.2 s and under a second, and the gzipped sizes follow 2.3 s after the counts.

The main-thread row took three fixes to reach 0 with the CPU slowed in step 2. The frame that showed a new document was one task of 70 to 81 ms: formatting the numbers with `toLocaleString` (now one cached `Intl.NumberFormat`), then laying out the facts and the 100-string preview together (the preview now goes in one frame later), and the first use of the monospace font (now warmed up when the page is first idle).

Step 3 put a list, a form and two folds into that frame, and it was one task of 117 ms on the phone profile for the 10 MB file. Most of it was layout. A part of the panel that is laid out for the first time costs about ten times what it costs after: the list 49 ms against 7, Sizes 25 against 3, the facts 14 against 1, with the CPU slowed. I didn't find a way to make that cheaper, so the parts come a frame apart: summary, facts, list, the first six rows' strings, the other rows', the selects, their hint and the limits, Sizes, Binary value. That's nine frames, about 150 ms, until the last fold is there. Each part is laid out in the task that made it and not in the frame after it, because a frame also has the map's drawing in it. Every one of those tasks is about 40 ms or less on the phone profile now.

The task that still goes over is the map's own: the frame in which MapLibre first draws the new tiles. It's 33 to 36 ms on the phone profile for the 10 MB file, and in about one run of four something else lands on it and it's 50 to 70 ms. Taking `feature-state` out of the point layers brought it down from 45 to 54 ms for the million points (see "Selecting on the map"). Taking it out of the lines and polygons too changed nothing. Step 2 measured 0 here, and I can't say whether its runs were as noisy as mine.

On a phone a 100 MB file isn't promised. Above 50 MB on a coarse-pointer device the summary asks first: "name is 104 MB. That may be more than a phone can hold.", with "Open it" and "Cancel".

## Working on it

```sh
cd site
npm ci
npm run dev        # http://localhost:5173/geotini/
npm run check      # types, lint, format, unit tests, build, smoke tests, sizes
npm run test:unit  # the model, the importers and the tiler, in Node
npm run shots      # screenshots into shots/, three sizes, both themes
npm run perf       # the load and typing times above
npm run bench      # the big-file numbers above; writes its files into .bench/
```

`SITE_BASE=/ npm run build` builds for a domain of its own. The default base is `/geotini/`.

For the steps that follow:

- Look at every screenshot `npm run shots` writes before calling something done. Add a shot for each new state of the UI.
- The smoke tests stub the basemap and need no network. The map marks itself for them: `data-state` on `.mapview` (`loading`, `ready`, `failed`) and `data-revision` (the document's), and `data-idle`, `data-view` (lng, lat, zoom) and `data-drawn` (the revision the map has drawn) on `.mapview__canvas`. The canvas element also has `rowsAt(area?)`, the rows of the features drawn at a point, in a box or anywhere. `drawn(page)` in `tests/helpers.ts` waits until the map has drawn the current document and returns them. For selection the canvas has `data-selected` (the row), `data-marked` (the type of the geometry whose points are drawn again) and `project(lng, lat)`, the pixel to press for a place. The panel has `data-row` and `data-selected` on a row of the list, `data-fold` on each fold (`limits`, `sizes`, `binary`), `data-form` on each form of a value, `data-given` on the note about pasted strings and `data-refused` on the encoder's refusal.
- The unit tests run the worker's code in Node without a worker: `Host` in `data/host.ts` takes the codec, a `post` function and a `pause` function, and `tests/unit/helpers.ts` gives it those. A new importer gets a small hand-made case for each thing it reads and refuses, and one real file from somewhere else, listed in `tests/fixtures/SOURCES.md`.
- Node runs the TypeScript in `src/data` and `src/map` as it is, so that code has no enums, no parameter properties and no namespaces (`erasableSyntaxOnly` in `tsconfig.json`), and imports end in `.ts`.
- `window.__timings` has how long the workers took over the last document (`read`, `tiler`, `sizes`, `convert`, in ms), and for the last change of an option on a big document `reencode` (from the change until the new sizes are in the page) and `sizingSteps` (how many reports of progress came). The two scripts and `tests/panel.spec.ts` read it.
- A part of the panel that is new to the page costs about ten times its later layouts, most of it the first shaping of its text. Anything that appears with a new document goes through `useFrames` in `ui/Tools.tsx`, a part per frame, or the phone profile gets a long task. `npm run bench -- --only mixed-10mb --why` prints every frame over 50 ms with the scripts in it and how much of it was layout.
- A paint property that reads `feature-state` is paid for by every feature of the layer. Fine for the `shape` layer, not for the points (see "Selecting on the map").
- Chromium's CPU throttling slows the page's main thread and not its workers ("Operation is only supported for pages, not workers"). So a "CPU slowed 4 times" number is honest for typing, rendering and long tasks, and flatters everything a worker does. `npm run bench` prints a second line for the phone profile with the workers' share multiplied by 4. It's an estimate, not a measurement.
- MapLibre's stylesheet loads after ours. A rule that restyles something of MapLibre's starts with `.app .mapview` to outweigh it. The map once had zero height because of exactly this, and every test still passed.
- A new dependency in the entry chunk needs a size measurement in the commit message. Prefer a lazy chunk.
- Text a person reads follows the repository's style: plain, short, no hype, no exclamation marks. Say what happened and what to do.
- Don't touch `src/js`. If the playground needs something from the library, write it down for the maintainer.

## Open questions

- Precision. The control is there since step 3, and it starts at 6 decimals, since most GeoJSON has 6 or 7 and the README's first example uses 6. The library's default is 5. Which one the playground starts with is the maintainer's call: it's `DEFAULTS` in `data/options.ts`.
- Feature properties. geotini holds geometry only. The model keeps properties for the table and for GeoJSON export, and the string list ignores them. A permalink of strings loses them, and the share dialog has to say so.
- What the size comparison counts. Settled in step 3: characters of the strings against the same geometries as minified GeoJSON with the numbers the strings hold, the way the README measures, and both through gzip. Sizes says so under its table. What it doesn't have is the file's own size next to it. A file's GeoJSON has properties and often more decimals, so that comparison would flatter geotini, and I left it out.
- The position of a refusal. The playground works it out by decoding prefixes ("Where a refusal is"), which is exact for where the decoder stops and says nothing about which field was wrong. An index on `GeotiniError`, or the reference codec's `inspect` in the playground, would do better. Both are the library's to give.
- Strings that look like base64. A pasted token with `+`, `/` or `=` in it is read as a binary value in base64, since step 2. So a string with one of those typed into it by mistake is reported as a bad value and not as `BAD_CHARACTER` at that character.
- Several strings in a URL. The alphabet has no `.` or `,`, so either can separate strings in a fragment. Step 5 decides, and sets a length above which it offers a GeometryCollection or a file instead.
- A real phone. Everything about phones here is Chromium's emulation. iOS Safari with the keyboard open is the part I trust least. Since step 2, also: how much memory a phone's tab really gets. The question before a file over 50 MB is a guess at that.
- Reprojection. Files that aren't WGS84 are read as numbers and get a note. Reprojecting properly means proj4 and a table of EPSG definitions, which is far more than every reader together. I'd leave it out unless people ask.
- Shared worker memory. The tiler gets a copy of the coordinates (16 MB for a million points). `SharedArrayBuffer` would save the copy but needs cross-origin isolation headers, which GitHub Pages can't set.
- Out-of-range coordinates. A coordinate beyond 180 or 90 degrees gets a note and lands nowhere useful on the map. The codec still encodes it, so step 3 counts it: the sizes are of every feature that has a string. Only a feature the encoder refuses is left out, on both sides of the comparison, and the panel says how many.
- The dark theme with dense points. It reads as a texture, and the light one reads better (see "Dense points"). A heatmap layer below some zoom would be the next thing to try, at the cost of a second way to draw the same points.
