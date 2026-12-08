# geotini playground: design

This is the spec the playground is built against. It's built in six steps, and step 1 wrote this file together with the shell. Step 2 added the data core: the two workers, the model, the importers and opening files. Step 3 added the geotini panel: options, the list of strings, sizes, refusals with their place, the canonical string and the binary form, and with it the logo and the colors that come from it. Step 4 added editing: drawing and reshaping on the map, the GeoJSON editor, the table, and undo. Step 5 added export and sharing: downloads in eight formats, the document in the address bar, and a Share dialog with the link, a QR code, an embed and code in nine languages. Step 6 was the last: it ran the tests in Firefox and WebKit and on two phones' screens, put axe on every main state, measured everything against its budget again, moved 4.7 kB out of the first load, and added the page's metadata and the workflow that deploys it. Where a step left the plan of the one before, the section says what changed and why. "Step 6: what was checked" near the end has the numbers of the last pass in one place. One change came after the six steps: a document of several features is shown as one string, and a string per feature is the other view ("One string for the document").

The numbers here were measured on 2026-12-07 and 2026-12-08, on a Ryzen 7 5800X with an RTX 3080 and Chromium from Playwright 1.65. Step 4's are from the evening of the 8th, when the same machine was a third to a half slower at everything: another program had ten of its sixteen threads. Where a step 4 number is compared with step 3's, step 3's code was measured again in the same hour, and the text says so. Step 5's are from the 8th too, with the machine about as slow as it was for step 4: the 100 MB file was on the map after 3.31 s. Firefox 159 and WebKit 27.2 from the same Playwright were used for one thing, how long a link each of them opens. "Phone profile" always means Lighthouse's mobile settings: CPU slowed 4 times, 1.6 Mbit/s down, 750 kbit/s up, 150 ms round trip, nothing cached. I don't have numbers from a real phone yet. The throwaway benchmarks behind the stack tables aren't in the repository; `npm run perf`, `npm run bench` and `npm run size` are what's kept.

## What it is

A map and one panel. You paste, drop or draw a geometry, and you see it on the map and as a geotini string at once. Think of geojson.io, with geotini as the second language next to GeoJSON, and built to stay usable with a 100 MB file.

It's fully client-side. No uploads, no analytics, no keys. Tiles come from OpenFreeMap. The codec is imported from `../src/js/src`, never from npm, so the playground always runs the code in the repository.

## The first screen

- The map fills the screen, and the panel sits beside it (desktop, tablet) or over its lower half as a sheet (phone).
- The panel shows one text box, "Paste a geotini string here. GeoJSON works too.", then a row of examples and one line: "Everything runs in your browser. Nothing is uploaded."
- The box takes either format. The text goes to the tab it belongs to, and the tab you're on shows the result.
- A file dropped anywhere on the window opens, and so does one picked with Open in the bar or pasted as text. The drawing tools are a column of buttons at the top left of the map. None of it needs anything opened first.
- Everything else (options, sizes, binary, table, export) is one tap away in a tab or a menu, and nothing covers the map until it's asked for. The empty panel has none of it: the options and the folds come with the first document, under its string.
- Share is one button in the bar, and it comes with the first document too. The link, the files, the embed and the code are all behind it.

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
| Drawing and vertex editing on the map (terra-draw), touch included | 4 | built: point, line, polygon, rectangle and circle, a hole cut into a polygon, positions dragged, put in and taken out, a feature moved and deleted. See "Editing" |
| GeoJSON editor (CodeMirror, lazy) with two-way sync | 4 | built, for a text of up to 1,000,000 characters. A text that isn't JSON has its place marked, and the map keeps what it had |
| Feature table, virtual, with property editing | 4 | built: a tab of the panel, eight columns at a time with a picker, sorting up to 500,000 features, cells edited in place, properties added, features deleted |
| Undo and redo | 4 | built, for every change of the document, kept as the rows that changed |
| Edits of a big document without building its tiles again | 4 | built: the 100 MB file has a dragged position in the panel after 15 ms and in its tiles after 30 ms. See "Edits" |
| Downloads in each format, copy buttons everywhere | 5 | built: GeoJSON, NDJSON, geotini strings, CSV, binary values as hex, WKT, KML and GPX, written in the data worker and handed on a megabyte at a time. No TopoJSON. Copy is on every value the panel and the dialog show. See "Sharing" |
| Permalinks: the document in the URL fragment | 5 | built: `#g=` and the strings with a dot between them, up to 32,000 characters. The address bar follows the document. See "Links" |
| QR code, embed snippet, code snippets per language | 5 | built: a QR encoder of our own with PNG and SVG downloads, an embed mode of the page with its iframe to copy, and code in nine languages. Web Share where the browser has it |
| Mobile pass | 6 | done: six screens from 360 px to a tablet on its side, a keyboard over the sheet, drawing and Send with a finger. A phone on its side has the panel beside the map. See "Layout" and "Step 6: what was checked" |
| Accessibility pass | 6 | done: axe on every main state in both themes with nothing serious or critical, the page used with the keyboard alone, the focus drawn and kept in the dialog |
| Tests on Firefox and WebKit | 6 | done: five projects, Chromium, Firefox, WebKit and two phones. What is skipped where says why |
| Perf audit, Lighthouse | 6 | done, against every budget below |
| Page metadata | 6 | built: a description, the tags of a link's preview with a picture of its own, a web manifest with the logo's icons. No robots.txt and no sitemap, see "Visual system" |
| One string for a whole document | after 6 | built: the default view of the geotini tab for two or more features, with Per feature one press away. Sizes, Binary value and the Share dialog's link follow the view. See "One string for the document" |
| Pages workflow | 6 | built: `.github/workflows/pages.yml`. It builds and deploys on every push to main that touches the site. Pages was turned on at the end of step 6, with GitHub Actions as its source, and the first deploy comes when this branch is on main |

## Layout

One DOM for every size: `.bar`, `.panel`, `.mapview` inside `.app`, placed by a CSS grid. Don't fork the markup per breakpoint. Two breakpoints, in `styles/app.css` and `state/ui.ts`:

| Width | Layout |
|---|---|
| 1024 px and up | Panel column 400 px on the left with the bar on top of it. The map takes the rest, full height. |
| 720 to 1023 px | The same, with a 340 px panel. |
| 560 to 719 px, wider than high | The same again: a phone on its side. |
| under 720 px and higher than wide, or under 560 px | Bar across the top (48 px plus the top safe area), the map under it, the panel as a bottom sheet over the map. |

The third row is step 6's. Before it every screen under 720 px had the sheet, and a phone on its side, 667 by 375 px, had a sheet 163 px high at half: the summary, the tabs and one line of the body, with the box to paste into below the fold. Beside the map the panel has 215 px of height for its body there, and the map is 327 px wide. A panel narrower than the tablet's 340 px has no room for the bar's two buttons. The query is `(max-width: 559px), (max-width: 719px) and (orientation: portrait)`, the same text in every stylesheet that asks, and `PHONE` in `state/ui.ts` for the scripts. A phone of 844 px or more on its side was a tablet to the page already.

The map has zoom buttons top right on desktop and tablet and none on phones, where two fingers do it. The attribution is bottom right, always: full text when the map is 640 px wide or more, MapLibre's compact form below that. The map is flat and north-up: rotation and tilt are off.

The compact form used to stay open, and on a phone it took two lines over the map. Now it's "OpenFreeMap © OpenMapTiles Data from OpenStreetMap", shown when the map appears and folded into its (i) button after five seconds or at the first use of the map. That text is one line at 390 px in Segoe UI, and should be in Roboto and San Francisco, which aren't wider. In the wide font of the Linux machine CI runs on it's still two lines for those five seconds. A tap on the button opens it, and then it stays open. OpenStreetMap's attribution guidelines allow exactly this: the credit may collapse on its own after five seconds or on interaction, as long as it's visible at first without anyone asking. The "MapLibre" link is left out on phones, where it was what made the second line. Its license doesn't ask for a credit on the map.

With a document the bar has two buttons, Open and Share. The word "playground" next to the name leaves the bar then, at every size, and where the bar is under 359 px wide, which is the tablet's 340 px panel, Share is its icon alone with the word as its label for a screen reader. On a 390 px phone the bar holds the logo, the name, both buttons with their words, GitHub and the theme switch. `tests/share.spec.ts` checks at the three sizes that nothing in the bar is cut or wider than it.

The drawing tools are a column at the top left of the map, and on phones a row along its top, under the bar. A view fitted to a document leaves them room: 76 px on the left, or 116 px at the top on a phone. The "Drawing" pill that was at the top left is at the bottom left now. The drop target is the whole window: while a file is dragged over it, a card in the middle says "Drop it to open it" and which formats are read.

Step 1 planned a panel with a draggable right edge for the table (320 px to 60% of the window). What's built is one button in the table, "Make the panel wide": the panel takes 62% of the window, 1040 px at most, until it's pressed again or another tab is opened. A table wants either the panel's width or most of the screen, and a button says that with no drag handle to find, nothing to keep in storage and nothing for a touch screen to miss. On a phone the button isn't there: the sheet is the full width already, and opening the Table tab raises it to full height.

### The bottom sheet

- Three heights: peek (the handle and the summary, 84 px plus the bottom safe area), half (half of what's under the bar) and full (all of it). It starts at half, so the first screen shows the text box.
- Only the grab area drags it: the handle and the summary. The body scrolls like any other scroller, and the map never sees a touch that started on the sheet. That's the whole answer to "doesn't fight map gestures": two elements, each with its own gestures, no shared ones.
- Let go slowly and it goes to the nearest height. Let go at 0.5 px/ms or faster and it goes to the next height in that direction.
- A tap on the grab area toggles peek and half. On the handle, Arrow Up and Arrow Down step through the heights, and Enter toggles.
- A button inside the grab area (Cancel while a file is read, "Open it") carries `data-no-drag`: a touch on it neither drags nor toggles the sheet.
- Focus that lands in a body the sheet is hiding opens it to half. So does a file that failed to open, since its reason is in the body.
- The map pads its view by the part the sheet covers, up to the half height, so a fitted geometry is centered in what you can see. The attribution moves up with the sheet, up to half.
- The app's height follows the visual viewport, so an on-screen keyboard shrinks the app instead of covering it. The sheet is placed in the app (`position: absolute`), not on the screen. Until step 6 it was `position: fixed`, and that was a bug waiting for an iPhone: iOS keeps the layout viewport as high as it was when the keyboard comes, so a sheet fixed to its bottom has its lower part, and the box that is typed in, under the keys. Chromium on Android shrinks the layout viewport too (`interactive-widget=resizes-content` in `index.html` asks it to), which is why its emulation never showed it.
- With a keyboard up and the focus in the panel, the sheet takes all of what is left under the bar, and goes back to the height it had when the keyboard goes. Half of half a screen was two lines. A keyboard is told from a browser's bar that hides by its size: the visual viewport is more than 150 px shorter than it has been at this width (`keyboard` in `state/ui.ts`).
- iOS also scrolls the page up under a keyboard, although the page can't scroll, and leaves it there. When the visual viewport says it is off the top, the page is put back (`scrollTo(0, 0)`).
- All three are tested by doing to the page what a keyboard does, making the visual viewport shorter (`tests/mobile.spec.ts`), in Chromium, Firefox and WebKit. None of it has been on a real iPhone, and Safari says one line in its console on every load: it doesn't know `interactive-widget`.

`ui/sheet.ts` is all of it. `tests/sheet.spec.ts` drags it with touch events through the DevTools protocol.

## The panel

Top to bottom, the same on every size:

1. Bar: the brand, then actions on the right. Now: Open, GitHub, theme. Step 5 adds Share. More than four actions go into one menu. The word "playground" next to the name goes away when the bar is short of room: in the tablet's 340 px panel, and on phones narrower than about 380 px.
2. Summary, 72 px (64 on phones): what the document is and how many positions on the left, the size as geotini and its share of the GeoJSON on the right. It's the sheet's grab area, and at peek it's all you see, so it must always say something useful in two lines. Step 3 can make it open a size breakdown. While a file is read it says "Reading name", how far it is ("16.8 MB of 30.0 MB, 70,057 features so far"), has Cancel on the right and a 2 px progress bar along its lower edge. Once the counts are there and the strings are still being counted, the right side says "Counting". For several features shown as one string the left side is that string's type and "from 2 features, 2 positions", and the right side its length.
3. Tabs: `geotini`, `GeoJSON` and `Table`. A tab is a view of the one document. Editing in any of them, or on the map, changes the document, and the others follow.
4. The tab's body, the only part that scrolls.

What each tab holds:

- geotini: the string. For several features that is one string for all of them, or a string each, in a text box or as a list of rows. Under it: the options in one row, the sizes, the binary form. Then the examples. "The geotini tab" below has the details.
- GeoJSON: the text, as an editor that fills the body. It's CodeMirror, loaded when the tab is first opened. "The GeoJSON editor" below.
- Table: one row per feature, properties as columns. Selecting a row selects the feature on the map and in the string list. "The table" below.

A document that came from a file or from pasted text in another format starts its tab with a box of facts: the file's name, format and size, the features, the geometry types with their counts, the positions and the bounds. Notes from the reader follow it, for example that a file's coordinates aren't WGS84. A document typed into a box has no such box; the summary says enough.

A text that is too long doesn't go into a text box. Over 200,000 characters of strings, the geotini tab shows them as the list. Over 1,000,000 characters of GeoJSON, the GeoJSON tab shows the start of its text (the first features that fit in about 20 kB), read-only, with a note under it that the map and the numbers are for all of it. A document that big is still edited on the map and in the table. "Text views degrade by size" under "How a file flows" has the measurements behind both numbers.

A message about the text in a tab sits right under that text: a refusal or a note. One message at a time. A text that doesn't parse leaves the document and the map as they were.

A file that doesn't open leaves them as they were too. Its message goes above the tab's text, in the refusal's colors, with a button to dismiss it: the file's name, then what was wrong and where, as far as the reader knows ("cut-off.kml didn't open. XML, line 117: a tag is never closed.", "Feature 2: a coordinate is "north", not a number."). A CSV without coordinate columns lists the columns it does have.

### The geotini tab

Top to bottom: the strings, a note when they were pasted, the options, and two folds, Sizes and Binary value. Only the strings are there before a document is. The rest is `ui/Tools.tsx`, a chunk of its own that's asked for when the data worker has answered once, or with the first document.

Several features are one string in the box to start with, and "One string for the document" below has that view. The rest of this section is the other one, a string per feature.

The strings are a text box or a list. One geometry is always the box. More than one can be either, and a switch above them (Text, List) picks. A file with more than 200 features opens as the list, and a text over 200,000 characters has only the list, with Clear where the switch would be. A feature picked on the map turns the box into the list, since that's where its row is.

The list is one row per feature: its number, its type in two letters (Pt, Ln, Pg, MPt, MLn, MPg, GC), the string on one line with an ellipsis, its length, a button that shows the whole string under the row and a button that copies it. Ten rows show, and only they and four above and below are in the page. They come from the data worker through `rows(start, end)`, 50 at a time. A row is 36 px, and 44 with a coarse pointer (`--row-h`). Browsers stop laying an element out somewhere past ten million px of height, and a million rows are 36 million. So a list is at most 8 million px tall, and past that it scrolls in proportion and the rows are placed by arithmetic. Up, Down, Page Up, Page Down, Home and End move the selection. A feature without a geometry has "no geometry" where the string would be, and one the encoder refuses has "no string at these options".

Selection is one row number in the store (`selected`). A press on a row selects it and takes the map to it: the feature's bounds are fitted, and a point is gone to at zoom 15 or closer. A press on a feature on the map selects it and brings its row into view, and the map stays where it is. A press on nothing clears it. The table and the Edit tool use the same signal.

The options are three selects in one row: Precision (0 to 15, the format's range), Check (none, short, full, the spec's names) and Encoder (default, speed, size). Z precision and M precision appear next to them when the document has Z or M, each with "same" for the main precision. A line under them says what the choice means: how much ground a decimal is, what a check adds, what an encoder costs. Under that a fold, "Decoder limits": the most characters and the most positions a pasted string may have (`maxLength`, `maxPositions`, empty for the format's defaults) and "Require a check". A change of the first kind writes every string again. A change of the second reads the pasted text again.

Which strings are shown depends on where they came from:

- From GeoJSON or any other format: written at the options.
- Pasted as strings: as they were pasted, each at its own settings. A note says what those are ("precision 6, no check"), and whether the string is the canonical one for its geometry at them. If it isn't, the note shows the canonical string and "Use the canonical string" replaces it. For several strings it says how many aren't and which is the first, and one button replaces them all. "Write it at the options" writes them at the options instead, and so does any change of an option.
- With the size encoder, strings that were pasted are converted with `canonical(str, { to })`, which gives the same string as decoding and encoding again and never goes through floating point.

When the encoder refuses a geometry at the options (a coordinate too large for 15 decimals, say), the panel says how many features have no string and gives the encoder's own sentence.

Sizes is open by default: a table of geotini against GeoJSON, in characters and gzipped, with the share of each. GeoJSON here means the same geometries, minified, with the numbers the strings hold, so both sides are at the same precision and properties are in neither. Gzipped means that text through gzip, one string or one geometry per line. The binary size is in the sentence under the table. For more than one feature a second table has the same by geometry type. The summary at the top of the panel keeps its one comparison, characters against GeoJSON.

A refusal has four parts: the code from SPEC.md section 14, where it is ("Line 3, character 9 of 22"), the string around that place with the characters marked, and one sentence. A press on the marked string selects those characters in the box. "Where a refusal is" under Architecture says how the place is found, since the library gives only the code.

Binary value is closed by default. It says in one line what the form is for, then shows the value of the document's string, or of the selected feature's, as hex and base64 with its size against the string. Each has a copy button. A value pasted into the box as hex or base64 has been read since step 2, and comes out as the same string.

### One string for the document

A document of several features is shown as one string. Until 2026-12-08 the tab had a string per feature, one to a line, and that was the only view. Two points drawn on the map came out as two lines of text, and nothing on the page said that a geotini string holds a whole geometry: a MultiPoint or a collection as much as a point. That is what the format is for, so it's what the tab shows first now. A string per feature is still there, one press away.

Above the box, where its label was, a document of two or more features has a switch: Whole and Per feature. Whole is the default. The choice is kept in `localStorage` under `geotini:mode`, and a document of one feature has no switch, since both views are the same string. Text and List, the switch of step 3, is there in Per feature only.

How the features become one geometry (`plan` in `data/whole.ts`). Features without a geometry are left out first, and the note under the box says how many.

| The geometries that are left | The one string is |
|---|---|
| one | that geometry as it is. Nothing is wrapped around one member |
| all Point or MultiPoint | a MultiPoint of their positions, in the features' order |
| all LineString or MultiLineString | a MultiLineString of their lines |
| all Polygon or MultiPolygon | a MultiPolygon of their polygons |
| anything else: kinds mixed, or a GeometryCollection among them | a GeometryCollection with each feature's geometry as it is. A collection inside stays a collection |
| none | no string. The message says that no feature has a geometry |

The cases at the edges, each tried against the encoder before it was written down:

- An empty LineString or Polygon goes into its Multi as an empty member, and an empty Multi adds nothing to it.
- A MultiPoint can't hold a Point without a position: the encoder says "Invalid position". Points with an empty one among them are a GeometryCollection, which can.
- Every position of a string has the same number of values, and that holds for a collection too: the encoder throws "Dimension mismatch" for a MultiPoint and for a GeometryCollection alike. So a document with a flat feature and one with heights has no single string. The page says which two features disagree, "Feature 1 has 2 numbers in each position and feature 2 has 3. A geotini string has the same number in every position, so this document has no single string.", with a button, "Show a string per feature". An empty geometry has no positions and goes with anything.
- What else the encoder refuses is reported in its own words: a coordinate too large for the precision, or a collection nested 32 deep, which is one too deep once another is put around it.
- A document without a single string keeps the numbers of its features' strings in Sizes, Binary value and the link.

`tests/unit/whole.test.ts` puts every pair and every triple of the seven types through this, with empty ones and Z and M, and decodes each string back to compare.

What follows the view:

- The summary. Its title is the type of the one geometry, and under it "from 2 features, 2 positions". Where both counts don't fit next to the size, from about 32 characters, it's the features alone.
- Sizes has the one string's numbers, and a sentence with the other view's: "A string per feature is 20 characters in all." Two points far apart are 23 characters as one MultiPoint and 20 as two strings, and the page shows that as it is. The table by geometry type is Per feature's.
- Binary value is the one string's value.
- The link, the embed and the code in the Share dialog ("Links").
- Downloads don't follow it. A file of strings has a string per feature in both views.

The box in Whole is the string, and it can be typed in. What is typed replaces the document with that one geometry, as one step of undo, and a line under the box says so before it happens: "One string for both features. Editing it replaces them with this one MultiPoint, and undo brings them back." It's a step of its own even right after the text that made the features: typing is otherwise one step a burst ("Undo and redo"), and without the exception one undo took the features and the paste before them together. A text the decoder refuses stays in the box with its place marked, and the document is left alone. Several lines typed there are several features again, and the tab goes to Per feature for that document, so the lines stay as they were typed. A paste into the empty box, a link and a file are shown by the stored choice.

A feature picked on the map used to turn the box into the list. In Whole it doesn't: the feature is selected on the map and in the table, and the string stays.

The work is the data worker's, in a chunk of its own (`data/whole.ts`, 2.2 kB gzipped), and the page's part is another (`ui/Whole.tsx`, 1.1 kB). The worker's comes with the first document, so that the answer to a second drawn point already has the MultiPoint in it, and the page's with the first document of two features. A document of up to 30,000 positions has its string in the same message as its counts. A bigger one is written in steps: the features are gathered in slices of 30 ms, with reports the box shows as "Writing one string for 124,987 features: 40%.", then the encoder is called once, then the string's bytes, its GeoJSON and both through gzip are counted in slices again. The page has the string as soon as the encoder is done, and the sizes follow. A string over 200,000 characters shows its first 20,000 in the box, read-only, the note says how long it is, and Copy takes all of it. After an edit of a big document the string is written again 0.6 s after the last change, so a drag doesn't write it thirty times.

One call of the encoder can't be stopped or cut into slices, and while it runs the worker answers nothing: no row of the list, no edit. That and two more things set a limit. `node scripts/whole.mjs` measures them in Node with the worker's own code, on the benchmark's files:

| Document | Features | Positions | One geometry | Characters as one string | A string per feature | Gathered | Encoded | As a value | `decode(str)` reads it |
|---|--:|--:|---|--:|--:|--:|--:|--:|---|
| points | 30,000 | 30,000 | MultiPoint | 258,639 | 300,000 | 1 ms | 2 ms | 2 ms | yes |
| points | 300,000 | 300,000 | MultiPoint | 2,586,597 | 3,000,000 | 10 ms | 12 ms | 31 ms | yes |
| points | 1,000,000 | 1,000,000 | MultiPoint | 8,622,768 | 10,000,000 | 96 ms | 42 ms | 82 ms | yes |
| mixed, 10 MB | 41,795 | 225,671 | GeometryCollection | 1,001,351 | 1,010,825 | 3 ms | 24 ms | 6 ms | yes |
| the same, size encoder | | | | 993,259 | 1,002,720 | 3 ms | 111 ms | 8 ms | yes |
| mixed | 74,000 | 399,600 | GeometryCollection | 1,773,328 | 1,790,193 | 19 ms | 55 ms | 10 ms | yes |
| the same, size encoder | | | | 1,758,991 | 1,775,846 | 15 ms | 231 ms | 9 ms | yes |
| mixed | 100,000 | 540,000 | GeometryCollection | 2,396,430 | 2,419,112 | 12 ms | 72 ms | 9 ms | yes |
| the same, size encoder | | | | 2,376,969 | 2,399,719 | 11 ms | 338 ms | 15 ms | yes |
| mixed, 100 MB | 414,500 | 2,238,300 | GeometryCollection | 9,933,806 | 10,027,220 | 145 ms | 448 ms | 129 ms | `LIMIT_EXCEEDED` |
| the same, size encoder | | | | 9,853,082 | 9,947,230 | 139 ms | 1,358 ms | 165 ms | `LIMIT_EXCEEDED` |
| lines | 30,000 | 360,000 | MultiLineString | 1,338,058 | 1,382,257 | 4 ms | 20 ms | 5 ms | yes |
| lines | 100,000 | 1,200,000 | MultiLineString | 4,460,233 | 4,607,094 | 46 ms | 67 ms | 49 ms | `LIMIT_EXCEEDED` |
| polygons | 30,000 | 360,000 | MultiPolygon | 1,295,816 | 1,310,818 | 4 ms | 19 ms | 21 ms | yes |
| polygons | 100,000 | 1,200,000 | MultiPolygon | 4,318,902 | 4,369,569 | 52 ms | 65 ms | 56 ms | `LIMIT_EXCEEDED` |

The limit is 400,000 positions, `WHOLE_POSITIONS` in `data/types.ts`. A document over it opens in Per feature, and one line under the switch says why: "A string per feature, because one string for 674,910 positions takes a while to write. Over 400,000 it is written when Whole is pressed." Whole writes it then, for that document, with the progress above. The reasons for the number:

- An edit is to be in the panel within 300 ms ("Budgets"). At 400,000 positions the worker is deaf for 55 ms, and for 231 ms with the size encoder. At the 100 MB file's 2.2 million it's 0.45 s and 1.36 s, after every edit.
- A decoder that is told nothing refuses more than 2^20 positions, counted with their paths and geometries (SPEC.md section 14). Every string of the table up to 540,000 positions is read by `decode(str)` and none from 1.2 million on. A string the page writes without being asked should be one that the next program reads.
- Memory. The encoder takes nested arrays, so every position of the document is an array of its own for the length of the call. With the 100 MB file open the tab's process had 763 MB at its most, and 1,207 MB once the one string was written: 444 MB for a string of 7.5 MB.
- One string saves little where the features are long. It's 14% shorter for points, 3% for lines and 1% for the mixed file and the polygons. For points that is 1.4 characters a feature. I take it to be each string's header and the bits that fill its last character, and didn't take the strings apart to check.

In Chromium on the built site, from the press on Whole (`tests/whole.spec.ts`, and `WHOLE_MB=100` for the second row):

| File | The string | In the page after | Its sizes after | Reports of progress | Longest main-thread task |
|---|--:|--:|--:|--:|--:|
| mixed, 10 MB, 41,795 features | 1,001,351 characters | 46 ms | 334 ms | 10 | under 50 ms, none reported |
| mixed, 100 MB, 414,500 features | 9,933,806 characters | 672 ms | 4.5 s | 68 | under 50 ms, none reported |

`npm run bench` has the same press as its last phase, after it has set the precision to 5, so its string is 7.5 million characters: in the page after 0.44 s and counted after 2.93 s, with 63 reports and no task over 50 ms. With the page's CPU slowed 4 times it was 0.49 s and 3.34 s, and one task of 58 ms in that time. The 10 MB file had none in two runs there, with the same 20,000 characters put into the box, so I take the 58 ms to be the map drawing 414,500 features on a slowed thread and not the string. I didn't find the task itself. Firefox and WebKit run the same test, and they don't report long tasks, so the 50 ms is held in Chromium only.

What the library could give here, since the playground doesn't change `src/js`:

- An encoder that takes typed arrays, or the members one at a time. The model keeps coordinates in `Float64Array`s, and `encode` wants nested arrays, so one string for 2.2 million positions means building 2.2 million small arrays first and one call that can't be stopped.
- The size of a string's value without decoding it. `toValue(str).length` is a full decode of ten million characters for one number.
- The count a decoder keeps for `maxPositions`, so the page could say that a string is over the default before someone pastes it elsewhere. Today it doesn't say so.

## Editing

Four ways to change the document: the tools on the map, the GeoJSON editor, the table, and the text box of the geotini tab that was there before. All of them end in the same place, an edit in the data worker ("Edits" under Architecture), and every one is a step of undo.

### The drawing tools

A column of buttons on the map, in three groups (`ui/MapTools.tsx`). The buttons are a chunk of 2.1 kB that comes when the map is there. What draws is terra-draw with its MapLibre adapter (`map/draw.ts`), 41.7 kB, asked for when a tool is first picked.

- The tools: Edit, Point, Line, Polygon, Rectangle, Circle. One is on at a time, and a second press turns it off. With a keyboard: E, P, L, G, R and C. A rectangle and a circle become Polygons, the circle with 64 sides.
- Undo and redo.
- What can be done right now. While a line or a polygon is drawn: a check that finishes it and a cross that gives it up. With a feature selected: "Take out a position", "Cut a hole" for a polygon, and Delete.

A sentence beside the tools says what the next press does: "Click to add a position. Enter, or a click on the first one, closes the polygon." With a coarse pointer it says "Tap" and names the check instead of Enter. The same place has what went wrong: "A hole starts inside the polygon it is cut from. Nothing was changed."

Drawing: a press adds a position. A line ends with Enter, the check, or a press on its last position, and a polygon closes the same way or with a press on its first. Escape or the cross gives the shape up. While a shape is drawn, Undo and Ctrl+Z take back its last position, not the last edit. A drag still pans the map and two fingers still zoom it: a press counts as one only if it moved less than 8 px (12 px for a finger).

The Edit tool works on the selected feature. A press on another feature selects that one. The feature's positions get handles, 12 px across and 16 for a finger, and a press within 14 px of one (28 px for a finger) takes it. Dragging a handle moves the position. The small handle in the middle of a side puts a new position there. A right click on a handle takes the position out, and so does "Take out a position" followed by a press on the handle, which is the way a finger has. A ring keeps at least three positions and a line two, and the sentence says so when one more is asked for. Dragging the feature by its inside moves all of it. Delete, Backspace or the bin removes it. Escape lets go of it.

What terra-draw doesn't do, and what's built around it (`map/leaves.ts`):

- It knows Point, LineString and Polygon, one ring each. So a feature is taken apart into leaves: every point of a MultiPoint, every line of a MultiLineString, every ring of a Polygon or a MultiPolygon, every member of a GeometryCollection, each with its place in the geometry. A leaf is a terra-draw feature of its own. After a drag the changed leaf is put back at its place, and the feature keeps its type.
- Holes. terra-draw refuses a polygon with one. Each hole is a leaf, drawn as a polygon of its own on top of the ring it's in. "Cut a hole" draws a polygon inside the selected one and adds it as a ring, clockwise. A ring drawn outside is refused.
- The handles are those of one leaf at a time: the innermost ring around the place that was pressed, or the first leaf. A press on another leaf gives the handles to that one. Dragging a leaf by its inside moves the whole feature, the other leaves by the same distance on the map.
- It works in two dimensions and rounds to 7 decimals (1 cm). A position that wasn't moved keeps the numbers it had: its Z and M and every decimal. Only the positions that the drag changed are written from terra-draw's numbers. A moved position keeps its Z and M, and a new one gets the values half way between its neighbours.
- It refuses coordinates outside 180 and 90 degrees, and so do we: the sentence says "This feature can't be changed on the map", with the reason, and that the GeoJSON tab can edit its positions when the text is short enough to be there.
- Size. Up to 2,000 positions a feature has handles. Up to 50,000 it's shown in the tool's colors and can be moved and deleted. Above that the map tools leave it alone and say why.

Touch, on Chromium's phone emulation: every tool draws by tapping, the check finishes, a handle drags without the map moving under it, and a drag that starts off the feature pans the map as before. `tests/edit.spec.ts` does all of it with real touch events. It hasn't been on a real phone.

### The GeoJSON editor

CodeMirror 6 (`ui/Editor.tsx`), 100.7 kB, loaded when the GeoJSON tab first opens. It has line numbers, JSON colors, its own undo for typing, and nothing else: no search panel, no folding, no completion, no lint package. Until it arrives the tab shows the plain box that was there before, and a text of more than 20,000 characters waits for the editor with only its start in that box.

- Typing becomes the document when the keys have paused: 250 ms for a text under 50,000 characters, 500 ms under 400,000, 900 ms above. Leaving the editor reads it at once. One conversion runs at a time, as before.
- A text that isn't JSON leaves the document and the map as they were. The message under the editor has what `JSON.parse` said, and the editor marks the place: the character in the refusal's colors and its line tinted. Chromium gives a position, Firefox a line and a column, and where a browser gives neither the mark goes on the first place the editor's own parser couldn't read.
- JSON that isn't GeoJSON gets the reader's sentence ("a coordinate is "north", not a number") and no mark, since the reader doesn't say where.
- A change made anywhere else arrives as a change to the text: the editor is given the smallest part that differs, found from both ends, so the caret and the scroll position stay where they were. Those changes aren't steps of the editor's own undo.
- Ctrl+Z in the editor is the editor's. It takes back typing, and the document follows the text. Everywhere else Ctrl+Z is the document's undo.

There's no `@codemirror/lint`. It brought a tooltip and a panel, 8.7 kB, to draw one squiggle. The mark is a decoration of a few dozen lines here.

### The table

A tab of the panel (`ui/Table.tsx`, 4.2 kB, loaded with the tab). One row per feature: its number, its type in the two letters the list uses, and a cell per property.

- Rows are virtual, like the list: the ones on screen and a few around them, asked from the worker 50 at a time, in a box with the height of all of them.
- Columns are the union of the features' property names, counted by the worker (`columns`), in the order they first appear. Eight show at a time. "Columns" lists them all with how many features have each, and a tick shows or hides one. A column is as wide as its name and the longest value seen so far, at 8 px a character, 88 px at least and 256 px at most. A width only grows: a longer value that scrolls into view makes room for itself, and nothing closes up again. A value or a name that is cut has all of it in its title.
- The number and the type stay in place while the rest scrolls sideways. The head and the rows take their columns from one value and scroll in one box, so a cell is always under its name. Sideways the table comes to rest at a column's edge (`scroll-snap-type: x mandatory`). Before step 6 it stayed wherever it was put, and a column half under the numbers showed the end of its name over cells whose text was hidden. So that the last columns can rest at an edge too, the table ends in an empty strip, under a column wide. Where there are more columns to the right the cells fade out at that edge, unless the browser draws a scrollbar that takes room, which says the same. Once columns are under the numbers, the numbers' edge is drawn in `--border-strong`.
- On a phone the facts about the file aren't in the Table tab. They took half the sheet: at 375 by 667 px the table had three rows, and now it has eight.
- A press on a column's name sorts by it: ascending, descending, then the document's order again. The worker sorts (`order`): numbers before text before everything else, and features without the property, or with null for it, last either way. It's a pass over every feature's properties and then a sort: 0.5 to 0.9 s for the 414,500 features of the 100 MB file, with no main-thread task over 50 ms, since all of it is in the worker. Above 500,000 features it's off, and the table says so. The columns of that file are there 0.6 s after the tab is first opened, and a cell edited in it is in the panel after 18 to 22 ms.
- A press on a cell edits it, and Enter, Tab or leaving it commits. What is typed says what it is (`ui/cells.ts`): `12` is a number, `true` and `false` booleans, `null` null, text that starts with `{` or `[` is JSON for an object or a list, and anything else is text as typed. Text that would be read as one of the others is typed with quotes, `"12"`, and shown with them when the cell is edited again. An empty cell takes the property off the feature. JSON that doesn't parse is said under the table, and the cell stays open.
- "Property" asks for a name and opens that cell of the selected feature. A property exists as long as a feature has it, so a new name with nothing typed into it adds nothing.
- Delete removes the selected feature.
- A row pressed is the selected feature: the map goes to it, as from the list. A feature pressed on the map scrolls its row into view. Up and Down on a row's number move the selection.

The id of a feature isn't a column, and the geometry isn't edited here. A document of plain geometries has no properties: the table has its rows, and the first property typed makes the geometry a Feature.

### Undo and redo

Two buttons in the tools on the map, and Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y (Cmd on a Mac) anywhere outside a text field. Every change of the document is a step: a shape drawn, a position moved, a cell edited, a feature deleted, text typed, a file opened, Clear. Typing is one step per pause of a second, not per key. A change of an option isn't a step: it changes the strings and not the document.

A step undone selects the feature it put back, so it's the one the Edit tool holds. 200 steps are kept, or 32 MB, whichever is less. "Edits" says what a step holds, and the one case that can't be undone: a document of more than 125,000 positions that is replaced whole.

## Sharing

Share opens a dialog with four tabs: Link, Download, Embed and Code. Step 1 planned "Share / Export" as menus. It's one button with the files as a tab of it, because a phone's bar has room for one more button and not for two, and because sending a document and saving it start from the same question: in what form?

The dialog is a `<dialog>` opened with `showModal`, so the browser keeps the focus inside it and Escape closes it. A press beside it closes it too. On desktop and tablet it's a card 560 px wide whose top is 48 px under the window's. It was centered at first, and then the tabs moved under the pointer every time one tab was taller than the last. On a phone it's a sheet from the bottom, as wide as the screen, and at most as high as what's under the bar. All of it is the `share` chunk, asked for at the first press of the button.

### Downloads

Eight formats. The data worker writes each one a few rows at a time and hands the text on in pieces of about a megabyte (`data/export.ts`, a chunk inside the worker that comes with the first file). The page never holds the text of a file, and never one string of it.

| Format | File | In it | Not in it |
|---|---|---|---|
| GeoJSON | `.geojson` | a FeatureCollection with properties and ids. Indented the way the GeoJSON tab shows it, or a feature to a line with the box unticked | |
| geotini strings | `.geotini` | the line `#geotini crs=EPSG:4326`, then one string to a line: the file `integrations/gdal/README.md` describes. With a check among the options the first line also says `checksum=required` | properties, ids, features without a string |
| CSV | `.csv` | a `geotini` column, an `id` column when any feature has an id, then a column for each property name, in the order the names first come. Text as it is, numbers and booleans as JSON writes them, objects and arrays as JSON | |
| NDJSON | `.ndjson` | the features of the GeoJSON file, one to a line | |
| Binary values | `-values.txt` | each value as hex, one to a line | properties, ids |
| WKT | `.wkt` | one geometry to a line, with `Z` or `ZM` and `EMPTY` where they apply | properties, ids, features without a geometry |
| KML | `.kml` | a Placemark for each feature. `name` and `description` are its own elements when they're text, and the other properties are its ExtendedData | a fourth number of a position, and a note says how many features had one |
| GPX | `.gpx` | points as waypoints and lines as tracks, a third number as `ele`, and the properties GPX has an element for (`name`, `desc`, `cmt`, `type`, `sym`, `src`, `time`, `number`) | polygons and collections, and a note counts them |

What was decided, and why:

- Binary values are hex lines and not a file of length-prefixed values. A line of hex can be read, compared and pasted into the box, and the playground has opened such a file since step 2. A length-prefixed file would be a format of ours that nothing else reads. The price is two characters for each byte of a value.
- No TopoJSON. The plan said "only if cheap", and it isn't. A writer that gives every geometry arcs of its own makes a file bigger than the GeoJSON, and one that finds the shared arcs is more code than the eight writers together, which are 3.6 kB.
- Every file is written at the current options. The strings, the values and the CSV hold what the list shows. GeoJSON, NDJSON, WKT, KML and GPX hold the document's own coordinates, unless "Coordinates as the strings hold them" is ticked: then each string is decoded and that's what is written, so the file has the rounding of the precision in it. A feature the encoder refuses keeps its own coordinates, and a note says so.
- A document of more than a million positions is written straight into a file the person picks, where the browser has `showSaveFilePicker`: the page asks, hands the file's handle to the worker, and the worker writes through `createWritable`. That's Chromium on a desktop. A smaller document, and every document in Firefox, Safari and on phones, is collected by the worker as a Blob of the megabyte pieces and saved by the page through a link with `download`. A Blob made of pieces isn't one string, and the browser is free to keep it on disk. The small document doesn't get the picker because a picker is a question, and for a file of 2 kB it's one too many. "What a download holds" below has the measurement behind the million. Step 5 had 200,000, which was a guess.
- A CSV has an `id` column, after the strings, when a feature has an id, and none when no feature has one. A CSV doesn't say which of its columns is an id, so read again the ids are a property named `id`, and that's a difference between the file and the document that I left in. A property that is itself named `id` or `geotini` gets a `_` after its name, since two columns of one name are worse, and a note under the download says which column that is.
- While a file is written the dialog shows its name, a percentage and Stop. The worker stops after the slice it's in, 30 ms at most. A stopped or failed file that was being written through the picker is given up through `abort`, so a file that was there before keeps what it had. A document that changes while its file is written ends the writing with a message, since the file would be half of each.
- Every one of the eight opens in the playground again, and `tests/unit/export.test.ts` holds that by sending each through step 2's readers. Two readers changed for it. The list of strings passes over lines that start with `#`, which a comment in a `.geotini` file does. And a CSV column named `geotini` is a geometry column: a cell that doesn't decode leaves its row without a geometry, like any other.
- The first line of a `.geotini` file is read, since step 6 (`data/header.ts`, by the rules of `integrations/gdal/README.md`, which are the GDAL driver's). `crs` naming anything but WGS84 (`EPSG:4326`, `OGC:CRS84` and their URNs) gets the note the other readers give: the file's header says its coordinates are in that system, the playground expects WGS84 longitude and latitude and doesn't reproject, so the data may be in the wrong place. `checksum=required` is asked of the decoder, so a string without a check is refused with `CHECKSUM` and its line. A header with a key this reader doesn't know, a key twice or a value it can't take is refused whole, as the driver does, so that a file which needs a newer reader isn't read wrong. `#geotinix` is a comment. A header typed into the box is still passed over: the box has no place for a note, and text pasted with a `#` in it takes the file's path anyway. What the playground writes is `crs=EPSG:4326` always, also for a document that was opened from a file naming another system: the model doesn't keep that, and the note on opening is all there is.

Copy is on every value that's shown: the two text boxes, a row of the list, the canonical string, the string at the options, the forms of the binary value, the link, the embed's HTML, each block of code, and the string of an embedded page. Where a value is shown cut, Copy asks the worker for all of it.

That last case is where Safari differs. It gives a page the clipboard only inside the press itself, and a write that comes after an await, when the worker has answered, is refused. So `ui/Copy.tsx` never awaits before it asks: for text that is on its way it calls `clipboard.write` during the press with a `ClipboardItem` made of the promise, and the browser waits for the text. Where that isn't taken (no `ClipboardItem`, or one that takes no promise) it waits itself and writes with `writeText`. Every copy in the page goes through that one component. Playwright's WebKit can't show the rule: on Windows it took a write that came 300 ms after the press. So the test asks the question Safari asks: `tests/helpers.ts` notes for every write whether a click was being handled when the clipboard was asked, and `tests/share.spec.ts` holds that to true for a copy that has to go to the worker, in all three engines. It still wants one press in a real Safari.

### What a download holds

`scripts/blob.mjs` writes a document out as indented GeoJSON both ways and adds up the working sets of every process of the browser, before the press, at their most while the file is written and saved, and after. One run each, on a machine that was doing other things, so differences of a few tens of MB are noise:

| Document | File | Browser | How | Written and saved | Before | Most | After |
|---|--:|---|---|--:|--:|--:|--:|
| 225,671 positions | 17 MB | Chromium | Blob | 5.1 s | 726 MB | 801 MB | 797 MB |
| | | Chromium | picker | 1.9 s | 739 MB | 786 MB | 769 MB |
| | | Firefox | Blob | 3.0 s | 796 MB | 815 MB | 762 MB |
| | | WebKit | Blob | 1.7 s | 662 MB | 703 MB | 697 MB |
| 674,910 positions | 51 MB | Chromium | Blob | 2.7 s | 978 MB | 978 MB | 970 MB |
| | | Chromium | picker | 1.5 s | 998 MB | 1,085 MB | 929 MB |
| | | Firefox | Blob | 2.7 s | 851 MB | 974 MB | 923 MB |
| | | WebKit | Blob | 2.7 s | 741 MB | 907 MB | 907 MB |
| 2,238,300 positions | 169 MB | Chromium | Blob | 5.2 s | 1,070 MB | 1,193 MB | 1,193 MB |
| | | Chromium | picker | 5.4 s | 1,034 MB | 1,095 MB | 926 MB |
| | | Firefox | Blob | 7.1 s | 1,111 MB | 1,400 MB | 1,399 MB |
| | | WebKit | Blob | 7.4 s | 1,112 MB | 1,481 MB | 1,329 MB |

What I take from it:

- The time is the same either way. The 5.1 s of the first row is the machine, not the path: the same file took 1.0 s an hour before.
- A Blob costs memory by the size of the file, and keeps it: the page lets go of it a minute after the download. For 169 MB that is 123 MB more in Chromium, which moves a big Blob to disk, and 290 to 370 MB more in Firefox and WebKit. With the picker Chromium had 60 MB more while it wrote and 108 MB less afterwards than before.
- At 17 and 51 MB the two paths are within the noise of each other, and a tab with that document in it has 700 MB to a gigabyte already.

So the question is worth asking from about a million positions, where the GeoJSON is 75 MB, and not at 200,000, where it is 17 MB. That's `PICK_ABOVE` in `ui/Share.tsx`. A phone has no picker and less memory, and a file of that size there is the Blob path with nothing to choose. `?pick=0` in the address makes the page ask for every document: the tests and the benchmarks write small files through the picker's path with it. WebKit here is Playwright's on Windows and not Safari, so its row says that the path works and roughly what it costs, no more.

### Links

A link is the page's address with the document's strings in its fragment:

```
https://host/geotini/#g=U6-EgwypdYOSOLEubRTJXU
https://host/geotini/#g=U6-EgwypdYOSOLEubRTJXU.DZqSC6hPP
https://host/geotini/#g=U6-EgwypdYOSOLEubRTJXU&embed=1&theme=dark
```

- `g` is the strings, with a dot between them. The alphabet of a string is A-Z, a-z, 0-9, `-` and `_`, and all of those and the dot are allowed in a fragment as they are, so nothing is escaped and the link is as long as its strings plus `#g=` and the dots. A dot at the very end is passed over, since that's what a sentence leaves on a link.
- `embed=1` is the embed mode, and `theme=light` or `theme=dark` sets the theme for that visit, over what's stored and what the system says. `index.html` reads both before the first paint.
- A fragment never goes to a server. So the "nothing is uploaded" of the first screen holds for links too, and GitHub's logs never have a geometry in them.
- The strings in the address bar are what the list shows: the document at the current options, a string per feature. Each string carries its precision, so the options aren't in the link. A link is opened by the path a pasted text takes (`replaceWith`), so it's one step of undo, and strings from a link are kept as given like pasted ones.
- A link holds geometry and nothing else. No properties, no ids, no feature without a string. The dialog says so under every link and under the embed, and names GeoJSON as the way to keep them.

Step 1 left open whether a comma or a dot separates the strings. It's the dot, because a comma in a link is escaped as `%2C` by some programs and a dot by none that I know.

The address bar follows the document. 400 ms after the document last changed, the page writes its link with `history.replaceState`: the same entry of the history, so Back still leaves the playground, and a reload or a copied address has the document. It's written only when the strings are counted and the link is within the limit below. A document that's too long leaves no fragment, and not the one of the document before it. A cleared document clears it. Safari throws at the hundredth `replaceState` in 30 seconds, which the 400 ms keep it far from, and the page catches it anyway and writes at the next change. A link put into the address bar of the open page (`hashchange`) opens like a cold one. An embedded page never writes its address. All of this is `state/url.ts`, the `url` chunk: it comes with the first document, or at once when the page is opened with a fragment.

The address bar and the Share dialog's link aren't the same link when a document of several features is shown as one string. The dialog's follows the view: in Whole it holds the one string, and says what that means, "This link has the document as one MultiPoint string. Opened again it's one geometry, not 2 separate features. Per feature in the geotini tab makes a link that keeps them apart." The embed and the code are of the one string too. In Per feature the dialog's link is the address bar's. The address bar keeps a string per feature in both views. I had it follow the view first and took that back: a reload would have merged the features of a document somebody is still working on, without a word, and the table and the list would have had one row after it. A document that has no single string gets the per-feature link in the dialog as well.

A link that can't be read doesn't break anything. A character outside the alphabet gives "The link didn't open. Character 9 of the string in the link is "\*", and a geotini string has only A-Z, a-z, 0-9, - and \_. The link was probably cut or changed on its way here." in the panel, where a file that didn't open is reported, and the page is otherwise as it would be without a link. A string that has the alphabet right and is refused by the decoder is in the box with its code and its place marked, like a pasted one. The link stays in the address bar to be looked at.

Three lengths decide what the dialog offers. `share/link.ts` has them, and the lengths count the whole link, the address included:

| Up to | The dialog | The number comes from |
|---|---|---|
| 2,000 characters | the link, a QR code | Discord takes 2,000 characters in a message. Its API reference says so for a message's `content`: "up to 2000 characters" (discord.com/developers/docs/resources/message, read on 2026-12-08). Nothing was sent to check it. It's the lowest limit of a chat app I found |
| 2,953 characters | the link, a QR code, and a note: "A long link. Discord takes 2,000 characters in a message and Telegram 4,096. A file is the safer way." | the most bytes a QR code holds: version 40 at level L, 177 modules a side. Telegram's 4,096 is what its Bot API says for the text of `sendMessage`: "1-4096 characters after entities parsing" (core.telegram.org/bots/api, read the same day). That's the limit of a bot's message, and I take a person's to be the same. Not measured either |
| 32,000 characters | the link and that note. No QR code, and the dialog says why | Windows starts no program with a command line of more than 32,767 characters, and a link pressed in a chat or mail program is handed to the browser on its command line. Measured here: Node starts a program with a link of 32,702 characters and fails with `ENAMETOOLONG` at 32,703, the rest being the program's own path |
| more | no link. "This document is too long for a link", its length, and a button to the Download tab | |

What the browsers take is far above all of that, so they don't set a limit. Measured with `page.goto` on the built site, a link of N characters opened cold, the document checked, then written again by `replaceState`:

| Browser | Opens and writes | Refuses |
|---|--:|---|
| Chromium 159 | 2,097,142 characters | 2,199,992: the navigation is aborted |
| Firefox 159 | 1,047,992 | 1,048,572: Playwright's Firefox closed on it, and at 1,999,992 it says "Invalid url" |
| WebKit 27.2 | 39,999,992 opens | at that length `replaceState` throws `QuotaExceededError`. 7,999,992 opens and writes |

One Firefox run of five kept none of a 65,532-character fragment and four kept all of it. I couldn't make it happen again and don't know what it was. The 32,000 is under every one of these by a factor of 30. What isn't measured: a real phone, where the link goes through the operating system's own share and intent paths, and what each chat app does to a long link in its preview.

Where the two numbers in that table come from, said plainly. Step 5 wrote that Telegram's 4,096 was "from its Bot API pages". It was from the summary of a web search. Step 6 read the pages themselves, and the table now quotes them. Slack's own reference for `chat.postMessage` says to keep a text to 4,000 characters and that it cuts one off above 40,000 (docs.slack.dev, read on 2026-12-08), so for Slack the Windows limit is the lower one, as step 5 said. For WhatsApp step 5 had 65,536 characters, and I found no page of WhatsApp's that says so: take that number as hearsay. All of these are what an API takes from a program. None was tried by sending a long link through the app.

For scale: the README's building is 22 characters. In the test's file of streets, lines of twelve positions each, a street is 46 characters of link. So 2,000 characters are about 43 streets and 32,000 about 700.

### The QR code

`share/qr.ts` is an encoder of our own, 2.7 kB gzipped: byte mode, versions 1 to 40, the four levels, the eight masks with their penalties. A link needs none of the other modes (numeric, alphanumeric, kanji), and I didn't measure a library against it. The encoder takes the smallest version the link fits at level L and then the highest level that still fits that version, so a short link gets the error correction for free.

The code is drawn as one SVG path, at three pixels to a module and never under 176 px, black on white in both themes with a quiet zone of four modules. A dark code on a dark page is what many cameras refuse, so this is the one place with raw colors (`#000` and `#fff` in `styles/share.css` and in the downloaded files). Over 101 modules a side the dialog adds "A code this dense wants a good camera, held close."

PNG and SVG download the same code. The SVG is 512 px with the path in it. The PNG is drawn on a canvas at a whole number of pixels to a module: about 1,024 px a side, and never under 4 px a module, so the biggest code is 740 px. `tests/unit/qr.test.ts` decodes codes of every version boundary with jsQR, and `tests/share.spec.ts` decodes the one on screen, the PNG and the SVG in the page. jsQR is a dev dependency for that, and it has one bug the tests step around: its table has the last alignment pattern of version 23 at 74 where the standard has 78, so it can't read a version 23 code at level L. The unit test reads version 23 with a copy of jsQR whose table is corrected, and checks our positions against the standard's on their own.

### Web Share

Where `navigator.share` exists the Link tab has a third button, Send, which hands the link to the system's share sheet with the title "A geometry in the geotini playground". Closing the sheet without choosing isn't an error. A share that fails says so and leaves Copy. Where the API isn't there the button isn't there either. The test stubs `navigator.share`, so the sheet of a real phone has never been seen with it.

### The embed

`#g=...&embed=1` is the playground as a frame for someone else's page: the map with the geometry, and under it a strip 48 px high with the logo, the string and a Copy button. No bar, no panel, no tools, no editing. The logo opens the playground with the same document in a new tab. Several geometries show "3 geometries, 41 characters of geotini" in the string's place, and a link that didn't open shows the code and the sentence there, in two lines where the frame is narrow.

It's the same page and the same build, not a second entry. `index.html` sets `data-embed` on `<html>` before the first paint, `ui/App.tsx` renders the map and `ui/Embed.tsx` (the `embed` chunk, 0.6 kB) and nothing else, and none of `tools`, `maptools`, `draw`, `editor` or `table` is asked for. Inside a frame the map takes MapLibre's `cooperativeGestures`: a page scrolls past it with one finger or the wheel, and the map moves with two fingers or Ctrl and the wheel. Opened in a tab of its own it moves like any map.

The Embed tab gives the HTML: an iframe at 100% width and 400 px, `loading="lazy"`, a title, and `allow="clipboard-write"` so that Copy works inside the frame. A select sets the theme: the reader's own (no `theme` in the link, so the frame follows the reader's system), light or dark. "Try it" opens the frame's address in a tab. The limit of a link is the limit of an embed.

### Code

The Code tab has the document's string in nine languages: JavaScript, Python, Rust, Go, Java, C, PostgreSQL, SQLite and DuckDB. Each has what to install, and code that decodes the string and encodes the geometry again at the current options. With several features it's the one string of the document when the tab shows that, with the line "This is the whole document as one string.", and otherwise the selected feature's, or the first.

`share/snippets.ts` makes them, and each call in it is from that implementation's README. `tests/unit/snippets.test.ts` runs the JavaScript one against the codec in the repository and the Python one against `src/python` when there's a Python 3 on the machine, and checks that each README still has the calls and the versions the snippets name. By hand, once, on 2026-12-08: the Rust, Go, Java, C and SQLite snippets were built and run against the code in the repository, and all five printed the string the JavaScript one prints. The PostgreSQL and DuckDB ones were not run: neither is installed here. Their calls are the ones in the READMEs and in those folders' tests.

The comment with the expected string is in every JavaScript snippet. In the other languages it's there only with the size encoder, which is the one encoder every implementation writes the same way. A string over 240 characters is shown by its first 40 in the code, and Copy takes the code with all of it.

A line too long for the box goes on under itself, four characters further in than it began. It breaks at a space where there is one. The indent stays with the character after it, a word of up to 24 characters with a hyphen in it (`--libs`, `pkg-config`) stays whole, and a longer one, the string, breaks where the line ends. Each line is an element with its line end inside it, and nothing is put into the text: no soft hyphen and no extra line end. So the text in the page is the code exactly, and a selection of it differs only by the line ends Windows gives it and by one line end at the very end. `tests/share.spec.ts` checks that for the nine languages at 375, 390, 412 and 1,280 px. On a phone a block is as tall as its code, and the sheet scrolls, not a box in it. Before step 6 the lines ran off the right edge of a phone. What's still not pretty: a string over 24 characters can break after one of its own hyphens, and a lone `;` now and then has a row to itself.

Versions that a snippet has to name (Maven's, the PostgreSQL and DuckDB extension's, the C library's release) are constants at the top of the file, and the test compares them with the READMEs, so a release that isn't followed here fails a test.

## Visual system

All of it is custom properties in `styles/tokens.css`. Components use the tokens and nothing else: no raw pixel values for spacing, type or radius, and no raw colors. If something needs a value that isn't there, add a token. The one exception is the QR code, which is black on white in both themes ("The QR code").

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

The colors come from the logo's palette (`assets/README.md` at the repository's root): coral `#FD8562`, navy `#2C385A`, mint `#5FDFA7`, deep mint `#47BA8E` and cream `#FAF0DA`. Step 1's violet accent is gone. Navy is the text on light, cream tints the light surfaces and the text on dark. Dark surfaces are a neutral graphite that sits with the dark basemap: navy surfaces read as murky next to the near-black map, so on dark the navy stays in the logo, mint is the accent and coral is the data on the map.

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--bg` | `#fffdf8` | `#151618` | panel, bar, controls |
| `--bg-sunken` | `#f8f2e4` | `#0f1012` | text boxes, notes, the list |
| `--bg-hover` | `#f3ead6` | `#222428` | hover |
| `--border` | `#e9dfc9` | `#2c2f34` | dividers, box borders |
| `--border-strong` | `#948a72` | `#62676f` | the edge of a control, chips, the handle |
| `--text` | `#2c385a` | `#f3eee3` | text |
| `--text-muted` | `#5b6584` | `#a9adb4` | labels, secondary text |
| `--accent` | `#13704f` | `#5fdfa7` | the selected tab, focus, the size number, links that act |
| `--accent-hover` | `#0e5c40` | `#7fe8ba` | the same, hovered |
| `--accent-soft` | `#e3f6ec` | `#17332a` | pressed chips, the selected row |
| `--on-accent` | `#ffffff` | `#10241b` | text on the accent |
| `--danger` | `#b4321a` | `#ff9d86` | refusals, and the mark in a refused string |
| `--danger-soft` | `#fde8e0` | `#3d2420` | the background of a refusal |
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

The logo is the one in `assets/`. Step 1's martini glass is gone. `public/favicon.ico` and `public/apple-touch-icon.png` are copies of the files there, and the bar has `public/logo.webp`: the logo at 72 px for a 24 px mark, 3.6 kB, made from `assets/logo-128.png` with Chromium's WebP encoder at quality 0.8. The 64 px PNG was 8.6 kB, and on the phone profile the picture shares the connection with the data worker. Step 6 added the rest of what a page says about itself, all in `index.html` and `public/`:

- A web manifest (`manifest.webmanifest`): the name, `display: standalone`, the light theme's background color, and three icons made from the logo, 192 and 512 px as it is and 512 px at 68% on cream for a launcher that cuts its icons to a shape. Its paths are relative, so it holds under any base. There's no service worker: the playground needs the network for its basemap anyway, and installed it is the same page in a window of its own.
- The tags of a link's preview: Open Graph and `twitter:card`, with `public/social.png`, 1,200 by 630 px, the logo beside "geotini playground" in the layout of the repository's own `assets/social.png`. `scripts/social.mjs` makes that picture and the icons from `assets/logo.png`.
- A canonical link. It and the picture have to be whole addresses, which a build can't know from its base path alone. `vite.config.ts` puts `SITE_ORIGIN` (default `https://duoquote.github.io`) and `SITE_BASE` together for them, and the Pages workflow sets both from where Pages says the site is served.
- `theme-color` was there: the bar's color, `#fffdf8` or `#151618`, set with the theme.
- No `robots.txt` and no sitemap. A crawler reads `robots.txt` at the root of a host, and under `duoquote.github.io/geotini/` the root isn't this repository's. A sitemap of one address says nothing the address doesn't.

## Architecture

### State

State lives in signals (`@preact/signals`) in `src/state/`, outside the components. Components read signals, the map subscribes with `effect`, and nobody keeps a copy.

- `store.ts`: the document's summary (`doc`), each tab's text and whether it's all of it (`partial`), the open tab, the problem and the note of the last edit, the file being read (`loading`), the question before a big file (`asking`), the file that didn't open (`loadError`), the options (`options`, kept in `localStorage` under `geotini:options`), the selected feature (`selected`) and whether the strings are a box or a list (`view`). For one string or a string per feature: the stored choice (`modePref`), the choice made for this document (`modeChoice`), what is shown (`mode`, which is Per feature for a document over the limit until Whole is pressed), the worker's last answer about the one string (`whole`) and the one for the current strings (`one`), how far a big one is (`wholing`), and text typed over the one string that isn't a document yet (`draft`).
- `edits.ts`: the requests that change the document (`edit`, `undo`, `redo`) and the table's (`columns`, `order`, `pick`), and the page's Ctrl+Z. `store.ts` has `history`, how many steps there are each way.
- `drawing.ts`: the tool that's picked, whether a shape is under way, the feature the Edit tool holds, the sentence beside the tools.
- `ui.ts`: theme, phone or not, how much of the map the sheet covers, the map engine once it's there.
- `ui/sheet.ts`: the sheet's resting height.
- `map/tiles.ts`: the revision of the document the tiles are cut from.

The main thread holds a summary only: counts by geometry type, positions, bounds, sizes, the source's name, format and bytes, the reader's notes, a revision number. The features stay in the data worker, and the UI asks for what's on screen through `data/client.ts`: `rows(start, end)` for a list (type, positions, properties and id as JSON text, the string), `feature(row)` for one GeoJSON feature, `text(format, start, end)` for a range of either text. Step 3's list uses `rows`, and added `bounds(row)` for going to a feature, `inspect(row)` for one string looked at closely (its settings, its value as hex and base64, its canonical string when it isn't that) and `form(row, which)` for a whole value to copy. The Edit tool takes its feature with `feature(row)`, and the GeoJSON tab's text is the store's. `text(format, start, end)` is still without a user in the page: it's there for step 5's export, and the tests read the whole document with it.

Every change of the document gets a new revision. The store sends one request at a time and keeps only the newest one waiting, so typing fast never queues up conversions.

The strings have a number of their own, the `stamp`. An option that changes gives the same document other strings: the stamp goes up and the revision doesn't, so the map has nothing to draw again. The list throws its rows away when the stamp changes and asks for the ones on screen again. Sizes and inspections carry the stamp they were made for, and one for an older stamp is dropped. The one string of a document carries it too.

The page tells the worker up to how many positions a document is to be written as one string: the message `whole` with `upTo`, which is 0 in Per feature, 400,000 by default and `Infinity` once Whole is pressed for a document. The worker answers with `whole` in the document's summary when the document is small, and otherwise with `wholing` messages for the progress and `whole` messages for the string and then its sizes. `one` asks about the one string what `inspect` and `form` ask about a feature's.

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

A document that is replaced (text typed, a file) sends the tiler its arrays again, and the tiler builds its index again. An edit of a big document doesn't: the tiler gets the rows that changed ("Edits" below).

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

### Edits

`data/edit.ts`, a chunk of 4.4 kB that the data worker loads with the first edit. The page sends one of four operations: `add` (a geometry, with properties or without), `geometry` (a row's new geometry), `property` (a row, a name, a value or "remove") and `delete` (rows). `undo` and `redo` are requests of their own. The answer is the same `done` a conversion gets, with a new revision, the summary, and the row to select.

An edit is one or more splices of the model: at a row, so many rows out and these features in. The model is typed arrays with an offset per row, so a splice copies the arrays around the place. That's a memcpy of the document, 20 to 40 ms for the 100 MB file. One case copies nothing: a geometry that keeps its number of positions and parts is written over the old one. That's every drag of a position, and it's what the Edit tool does most.

Undo keeps what a splice took out, as features (geometry, properties and id as JSON text, the pasted string if there was one), and redo keeps what it put in. A step of a dragged position in a ring of 100 positions is a few kB whatever the document's size. The steps hold 32 MB at most and there are 200 at most. The oldest go first.

A document that is replaced whole is different: new text in a box, a file, Clear. There's no diff between two unrelated documents, so the step keeps the old model itself, if it has 250,000 coordinate numbers or fewer (125,000 positions in two dimensions, 2 MB). Those count against the same 32 MB. A bigger document that's replaced is gone, and the steps before it with it. That's the one thing undo doesn't take back, and the question before it would be "replace a 100 MB document?", which the page doesn't ask yet.

What follows an edit, in order:

1. The stats: counts by type, positions, bounds. Counts and positions are subtracted and added. The bounds only grow, until a row that touched them is taken out. Then they're found again from the coordinates, in the same request.
2. The sizes. Up to 30,000 positions the document is counted again whole, as after a conversion. Above that, the rows that went out are counted and subtracted and the rows that came in are counted and added, so an edit of the 100 MB file counts two strings and not 414,500. The two sizes through gzip can't be kept that way. They're shown as they were, and counted again in the background 600 ms after the last edit.
3. The text of the GeoJSON tab, if the document is small enough to have one.
4. The tiler.

The tiler's part. It has an index built from the document as it was when it was last given whole (the base). After an edit of a document over 30,000 positions the data worker sends a patch: which base row is which row now, or gone, and the arrays of the rows that are new or changed. The tiler keeps the base index, leaves out of each tile the features that are gone or changed, renumbers the rest, and adds the tiles of a second, small index built from the patch. That takes 0.1 to 0.3 ms. A patch always has everything changed since the base, so the small index never needs patching itself, and after 2,000 changed rows or 400,000 numbers the document is given whole again and the base is new. An edit that changes no geometry, a property say, sends neither: the tiler is told the revision and the map doesn't ask for its tiles again.

The map's part (`map/engine.ts`, `map/draw.ts`). Tiles arrive a frame or two after an edit, and a dragged position must not jump back in between. So:

- The feature the Edit tool holds is drawn by terra-draw, in sources of its own. In the tiles it's hidden: `feature-state` for lines and polygons, and a filter for the point layers, which don't read feature state ("Selecting on the map").
- A shape that was just drawn, or a feature the tool has let go of, is drawn from a GeoJSON source of the page's (`doc-pending`) until the map has drawn tiles of the revision that has it. `onDrawn` tells the tools which revision that is.
- A click on the map belongs to the tool while one is picked. Only the Edit tool lets a click through to select another feature, and only when it wasn't on the feature it holds.
- terra-draw's sources and layers are passed through `setStyle` like the document's, so a theme switch in the middle of an edit keeps them.

One frame can be wrong. After a feature is deleted, the rows after it have new numbers, and the tiles on screen still have the old ones until the new tiles are in. Hidden and selected are by row, so for that frame the wrong neighbour could be hidden. I haven't seen it happen in the tests or by hand, and the fix would be ids that survive a delete, which the list and the table would then have to map.

Measured on the 100 MB file with `npm run bench`: a position of a line dragged and let go, three times, then an undo. "Budgets" has the table. The panel has the new document 15 ms after the pointer went up (10 ms of it in the data worker, 0.1 ms in the tiler) and the map has drawn it from its tiles after 30 ms, with no main-thread task over 50 ms. On the phone profile it's 21 ms and 70 ms.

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

Text views degrade by size. The geotini tab's box takes 200,000 characters, and above that the strings are the list. A plain textarea with 100 kB in it holds the main thread 20 to 25 ms a keystroke at 4 times slowdown, before any conversion, and that grows with the text. The list has no such limit: it's the same ten rows for a million strings.

The GeoJSON tab's editor takes 1,000,000 characters (`JSON_LIMIT` in `data/types.ts`), which is the 1 MB step 1 planned. Step 2 had stopped it at 200,000 until CodeMirror was measured. CodeMirror draws only the lines on screen, so a key costs the same in a long text as in a short one. What grows with the text is everything that handles all of it. Measured with the limit raised, on a FeatureCollection as the tab writes it, one coordinate per line:

| Text | A key holds the main thread | The same, CPU slowed 4 times | The worker reads the text in | An undo from the map is in the editor after | The same, CPU slowed 4 times |
|---|--:|--:|--:|--:|--:|
| 143,000 characters | 3 ms | 15 ms | 5 ms | 25 ms | 55 ms |
| 714,000 characters | 3 ms | 16 ms | 19 ms | 31 ms | 94 ms |
| 985,000 characters | 3 ms | 16 ms | 26 ms | 40 ms | 100 to 140 ms, with one task of 65 ms in some runs |
| 1,427,000 characters | 3 ms | 16 ms | 36 ms | 50 ms | 122 ms, with a task of 66 ms |
| 3,564,000 characters | 3 ms | 17 ms | 50 ms | 84 ms | 207 ms, with a task of 121 ms |

So typing isn't what sets the limit. A change from outside is: every edit on the map or in the table writes the whole text again in the worker, sends it over, and the page compares it with the old one from both ends to find what to give the editor. At a million characters that is at the edge of a 50 ms task on the phone profile, and at 3.5 million it's well over. Opening the tab with 985,000 characters takes 71 ms on desktop and 490 ms on the phone profile the first time, most of it the editor's chunk being compiled.

The answer to typing comes after the pause the editor waits for (see "The GeoJSON editor"), and Chromium's CPU slowdown stretches an idle page's 900 ms timer to 1.7 to 2.0 s. With a timer ticking in the page it fired at 930 to 965 ms, so that's the emulation and not the page.

One thing the first try got wrong. While the editor's chunk is on its way, the tab shows the plain box, and a plain box lays out all of its text. A million characters in it held the main thread for over a second on the phone profile, and 143,000 for 230 ms. Now a text over 20,000 characters shows only its start there, read-only, until the editor has it.

### The formats

Each reader is a file in `data/formats/`, written here, loaded by the data worker when a file of that kind first comes. No reader is a library. Each turned out short enough to write: the biggest is 2.3 kB gzipped and all ten together are 13.8 kB. So the playground still has no runtime dependency beyond Preact, signals, MapLibre and MapLibre's two tile packages.

| Format | Recognized by | Reads | Doesn't |
|---|---|---|---|
| GeoJSON | `{` or `[` | a geometry, a Feature, a FeatureCollection, an array of them, one per line (NDJSON, RFC 8142 sequences) | |
| geotini | text made of the alphabet only | strings one per line, or separated by commas or spaces; binary values as hex or base64, through `fromValue`. A line that starts with `#` is a comment, and since step 6 the first line of a file is read as the header of a `.geotini` file: its `crs` and `checksum` | another coordinate system: it's named in a note, and the numbers stay as they are |
| WKT | a geometry keyword | the seven types with Z, M and ZM, `EMPTY`, PostGIS's `SRID=4326;` in front, any number of geometries | curves |
| WKB | hex that starts with a byte order, `.wkb` | both byte orders, ISO and EWKB type codes, Z and M, as hex lines or as bytes one after another | curves |
| KML, KMZ | `<kml`, `.kmz` | Placemarks with Point, LineString, LinearRing, Polygon, MultiGeometry, `gx:Track`; name, description and ExtendedData as properties | styles, network links, overlays |
| GPX | `<gpx` | waypoints, routes and tracks, with elevation as Z when every point has one; name, desc, cmt, type, sym, time, src and number as properties | the time of each track point, extensions |
| TopoJSON | `"type":"Topology"` | every object, arcs with or without a transform; a GeometryCollection becomes features | |
| CSV, TSV | a header row with columns named like `lat` and `lon`, or one named like `wkt` or `geom` | comma, tab, semicolon or pipe, quoted fields; a geometry column of WKT, hex WKB or GeoJSON, and since step 5 one named `geotini` with strings; the other columns as properties, kept as text. A row whose coordinates can't be read stays, without a geometry | addresses |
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
- Edits. Step 2 left this open: building the index again takes 0.9 s for the 100 MB file, too slow for dragging a position in it. Step 4 did both things step 2 thought of. The feature being edited is drawn from a small source of its own, and the tiler takes a change as a patch over the index it has. "Edits" below.

The theme switch passes the document's layers through `transformStyle`, so they ride along with each basemap and nothing is added twice. On the light basemap they go in under its names, so a country's name stays readable over the data. On the dark one they go on top: its names are dark grey, and under coral they were lost either way.

#### Dense points

Step 2 drew every point at 2.5 px when zoomed out. 125,000 points spread over Europe were then a flat square of the data color. Step 3 drew a point by how crowded it was, and step 6 changed what that means and who works it out.

- The tiler counts two things in blocks of 16 by 16 px: all the points of a tile, before thinning, and the ones it kept. From them a kept point gets two classes, each twice a binary logarithm, read between the centers of the four nearest blocks. `crowd` is of the kept points per block: 0 is a point alone, 8 is sixteen of them, 4 px apart, and 12 is one in every 2 by 2 px, which is all a thinned tile keeps. `over` is of the points per kept point: 0 where nothing was left out, 4 where each stands for four, 12 for 64.
- Step 3 had one class, of all the points per block. It couldn't tell a town seen from far away, a few kept points that each stand for hundreds, from a field that is evenly full, and drew both as its smallest dots. Now the first are big and solid and the second is a haze.
- A point alone is 3 px in radius zoomed out and 5 px from zoom 13, solid, with a ring from zoom 7. One that stands apart and for others is up to half as big again. Closer points are smaller: two thirds of that at crowd 4, dots of 1.2 px at crowd 8, and 1.05 px at 12.
- Dots that touch are hazy, and the haze carries the density: a tenth of it at crowd 4, half at 8, all at 12. Standing for more takes it away again: half at 16 points each, all at 64. A point has 95% of the color, less its haze times 49% on the light map and 65% on the dark one. So a field that is just full has 46% on light and 30% on dark, where step 3 had 60% on both. Coral on black is 8.1:1 and coral on the light basemap is 3.4:1, and on the dark map the data is drawn over the names.
- Where the kept points fill the ground, a point that stands for others is drawn in the middle of its 2 by 2 px. Which point a square keeps depends on the order they're looked at, and a million points left where they were had rows and gaps in them. This way a full field is an even screen of dots.
- Blocks with nothing in them are left out when the counts are read between blocks. With them in, a field had a frame of bigger points.
- A thinned tile is shown from its own zoom to the next, and its points drift apart from 2 px to 4 px on the way. At the end a point looks the way the next tile will draw the same ground: points that each stood for four or more stay packed, at twice the radius and four classes less of `over`, and the others are four classes less crowded. So a dense patch doesn't pulse or jump while zooming.
- That last rule is why the points are in two layers. MapLibre works out a size that depends on both the zoom and the feature at the tile's zoom and at the next one, and draws what's between. A tile of zoom 4 needs "small at 4, double at 5" and a tile of zoom 5 needs "small at 5". One expression can't say both, and a style can't ask a tile for its zoom. With the even and the odd zooms in a layer each, every layer has one answer per whole zoom.
- From zoom 16 a tile has every point at full size, and points on top of each other add up by themselves. There the haze stops at 60% of a full field's.
- The tiler works the look out, not the style. A point carries four numbers: its radius and its haze at the tile's zoom and at the next, in steps of 1/32, and the paint reads them. The first try had the classes in the tile and the arithmetic in the style, and opening a file got slower: MapLibre sends a layer's expressions with every tile, and reading them back is main-thread time. Messages from MapLibre's worker while the 10 MB file opened on the phone profile, median of 8 loads: 40 ms with step 3's expressions, 196 ms with the new look as expressions, and back to step 3's level with the look in the tile. A point is 19 bytes in a tile where it was 15.

Checked on the real basemap at zoom 1 to 15: 125,000 and a million points over Europe, the 10 MB mixed file, a month of USGS earthquakes (10,278), the fixture of significant ones, and five typed points. On the dark map the 125,000 are a veil with the coast and the names showing through it, where step 5 had a slab of coral, and a lone quake in the Pacific is a dot that can be seen. The 125,000 on the dark map, before and after, were looked at side by side for this file. The million and the light theme were looked at with the same curves before the look moved into the tiler, and not all of them again after.

#### Selecting on the map

A press on the map asks `queryRenderedFeatures` for a small box around the pointer, 4 px each way with a mouse and 10 px with a finger, and takes the topmost feature in it. The pointer is a hand over a feature. The selected feature is drawn in the text color: a line 4 px wide instead of 2, a fill at 40% instead of 16%, a point bigger and with a ring.

Lines and polygons know that they're selected through `feature-state` on the `shape` layer. `setStyle` drops feature state, so the engine sets it again after every theme switch.

Points don't. The points of the selected feature are drawn again, from its geometry, in a one-feature GeoJSON source of their own (`doc-selected`). There are two reasons. Below zoom 16 the tiles may have left the point out, and `feature-state` can't draw what isn't in a tile. And a paint that asks for a feature's state costs every point of every tile: with it in the point layers, the frame that first showed the million points was 35 ms of main thread on desktop and 45 to 54 ms with the CPU slowed 4 times, and without it that frame is 11 to 38 ms. The page asks the data worker for the geometry when a Point, a MultiPoint or a GeometryCollection of up to 5,000 positions is selected.

### What loads when

| Chunk | When | What |
|---|---|---|
| entry | first | Preact, signals, the shell, the store, the worker's client |
| data worker | started by the entry's first lines, in parallel | the codec (`src/js/src/geotini.js`), the model, the GeoJSON and string-list readers, sizes |
| map | after the first frame | MapLibre, its CSS, its worker file, and since step 6 the styles of its controls in our colors (`styles/map.css`), which were in the first stylesheet |
| tiler worker | with the first document | geojson-vt, vt-pbf, the point tiler |
| tools | when the data worker has answered once, or with the first document | `ui/Tools.tsx` and its stylesheet: the list, the options, Sizes, Binary value, the note about pasted strings |
| refusal | with the tools | `ui/Refusal.tsx` and its stylesheet: where a refusal is, with the string around the place. Until it is there a refusal is its code and its sentence. The files chunk shares it |
| files | with the first file, a drag over the page, or the press on Open | `ui/Files.tsx` and its stylesheet: reading a file and its progress, the question before a big one on a phone, the facts about an opened file, why one didn't open, the card of a drop. A link that didn't open asks for it too, since it's reported the same way |
| open, scan | inside the data worker, with the first file. `scan` also with the first text in the GeoJSON box that isn't one JSON value | `data/open.ts`, `data/detect.ts`, `data/header.ts` and the file reader of lists: what a file is, and its reader. `data/scan.ts`: the scanner that reads GeoJSON a piece at a time |
| inspect | inside the data worker, with the first refusal or the first string looked at closely | `data/inspect.ts`: where a refusal is, a string's settings, its canonical string, its value |
| a format's reader | inside the data worker, when a file of that format first comes | `data/formats/*.ts`, one chunk each, plus one for XML and one for zip |
| maptools | when the map is there | `ui/MapTools.tsx`: the drawing tools' buttons, 2.1 kB. With it a chunk of 1.5 kB that the table shares: the icons, `state/edits.ts` and `state/drawing.ts` |
| draw | when a drawing tool is first picked | `map/draw.ts`: terra-draw and its MapLibre adapter |
| whole | inside the data worker, with the first document while the page shows documents as one string | `data/whole.ts`: which geometry the features make, the one string, its sizes |
| whole-ui | with the first document of two features | `ui/Whole.tsx`: the switch between Whole and Per feature and the notes under the box, in the dialog and about pasted strings |
| edit | inside the data worker, with the first edit or the first table | `data/edit.ts`: splices, undo, the table's columns and order |
| editor | when the GeoJSON tab first opens | `ui/Editor.tsx`: CodeMirror |
| table | when the Table tab first opens | `ui/Table.tsx` |
| url | with the first document, or at once when the address has a fragment | `state/url.ts` and `share/link.ts`: a link opened, and the address written |
| share | when Share is first pressed | `ui/Share.tsx` with its stylesheet, `share/qr.ts` and `share/snippets.ts` |
| export | inside the data worker, with the first file written | `data/export.ts`: the eight writers |
| embed | at once, in a page opened with `embed=1` | `ui/Embed.tsx` and its stylesheet. Such a page asks for none of tools, maptools, draw, editor, table or share |

The panel never waits for the map: `tests/smoke.spec.ts` holds the map chunk back and converts a string while it's held. The codec isn't in the entry any more, so a string typed before the data worker has started waits for it. On the phone profile a string put in the moment the box appears shows its result 0.9 s after the page was asked for, the same as when the codec was a chunk of the page. Anything a person doesn't see on the first screen is a dynamic import. `tests/edit.spec.ts` holds that for step 4: a page that has converted a string and drawn it has asked for none of `draw`, `Editor`, `Table` or `edit`, and each arrives with the first use of its part. `tests/share.spec.ts` holds it for step 5: `Share` comes with the press of the button and `export` with the first file. `scripts/size.mjs` fails on a built file that has no budget group, so a new chunk can't arrive unnoticed.

## Stack

Vite 8, Preact 11 with `@preact/signals`, TypeScript 6 in strict mode, plain CSS, MapLibre GL JS 6. Five runtime dependencies on the first screen and the map: Preact, signals, MapLibre, and `@maplibre/geojson-vt` and `@maplibre/vt-pbf` for the tiler, which MapLibre depends on anyway. Step 4 added two for drawing, `terra-draw` and `terra-draw-maplibre-gl-adapter`, and six for the editor: `@codemirror/state`, `view`, `commands`, `language` and `lang-json`, and `@lezer/highlight`. Each set is in one lazy chunk. Step 5 added no runtime dependency: the writers, the QR encoder and the snippets are written here. It added one dev dependency, `jsqr`, which the tests read our QR codes with.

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

Sizes of what later steps will add, bundled alone, so the budgets below aren't guesses: terra-draw with five modes and the MapLibre adapter 35.8 kB, CodeMirror 6 with a hand-picked setup and JSON 100.4 kB (132.9 kB with `basicSetup`), geojson-vt with vt-pbf 14.2 kB. Step 4 found CodeMirror where this said, and terra-draw 6 kB over it ("Budgets").

## Budgets

Sizes are gzipped at level 9 and checked in CI by `scripts/size.mjs` against `budgets.json`. The budgets of the entry, the stylesheet, the totals and the map are for the finished playground, not for today. The budgets of the workers and the readers were set from what step 2 measured, those of `tools`, `tools-css` and `inspect` from what step 3 measured, those of the nine chunks of editing from what step 4 measured, and those of the six chunks of sharing from what step 5 measured.

| Group | Budget | Step 1 | Step 2 | Step 3 | Step 4 | Step 5 | Step 6 | What it is |
| --- | --: | --: | --: | --: | --: | --: | --: | --- |
| entry | 30,000 B | 16,277 B | 19,142 B | 21,392 B | 22,218 B | 22,686 B | 21,585 B | the shell: everything in the first script |
| data-worker | 43,000 B |  | 40,674 B | 42,137 B | 42,466 B | 42,559 B | 39,627 B | the codec, the model, the GeoJSON and string readers, options, sizes |
| open | 2,650 B | | | | | | 2,516 B | `data/open.ts`, `data/detect.ts`, `data/header.ts`, in the data worker: what a file is. Out of the worker's first file in step 6 |
| scan | 2,060 B | | | | | | 1,962 B | `data/scan.ts`, in the data worker: GeoJSON read a piece at a time. Out of the worker's first file in step 6 |
| css | 8,000 B | 3,068 B | 3,608 B | 3,888 B | 3,904 B | 3,975 B | 3,326 B | the first stylesheet |
| first load, total | 70,000 B | 49,765 B | 63,424 B | 67,417 B | 68,588 B | 69,220 B | 64,538 B | entry, data worker and css: what the panel needs to convert a string |
| tools | 5,750 B |  |  | 5,489 B | 5,482 B | 5,505 B | 5,551 B | `ui/Tools.tsx`: the list, the options, Sizes, Binary value |
| tools-css | 1,850 B |  |  | 1,737 B | 1,737 B | 1,737 B | 1,742 B | their stylesheet |
| refusal, refusal-css | 600 B, 400 B | | | | | | 557 B, 363 B | `ui/Refusal.tsx`: where a refusal is. Out of the entry in step 6 |
| files, files-css | 2,000 B, 800 B | | | | | | 1,864 B, 756 B | `ui/Files.tsx`: reading a file, its facts, why one didn't open, the card of a drop. Out of the entry in step 6 |
| inspect | 2,250 B |  |  | 2,145 B | 2,145 B | 2,144 B | 2,143 B | `data/inspect.ts`, in the data worker |
| whole | 2,300 B | | | | | | | `data/whole.ts`, in the data worker: one string for the document. 2,229 B when it was added, after step 6 |
| whole-ui | 1,180 B | | | | | | | `ui/Whole.tsx`: the switch and its notes. 1,122 B when it was added |
| edit | 4,650 B |  |  |  | 4,343 B | 4,358 B | 4,355 B | `data/edit.ts`, in the data worker: splices, undo, the table's columns and order |
| export | 3,850 B |  |  |  |  | 3,644 B | 3,788 B | `data/export.ts`, in the data worker: the eight writers |
| tiler-worker | 17,750 B |  | 16,108 B | 16,397 B | 16,707 B | 16,707 B | 17,249 B | geojson-vt, vt-pbf, the point tiler, and patches |
| edit-ui | 1,550 B |  |  |  | 1,493 B | 1,492 B | 1,497 B | what the map tools and the table share: `ui/Glyph.tsx`, `state/edits.ts`, `state/drawing.ts` |
| maptools, maptools-css | 2,200 B, 700 B |  |  |  | 2,083 B, 644 B | 2,079 B, 644 B | 2,080 B, 673 B | `ui/MapTools.tsx`: the buttons on the map |
| draw | 43,750 B |  |  |  | 41,698 B | 41,693 B | 41,696 B | `map/draw.ts` and `map/leaves.ts` with terra-draw and its MapLibre adapter |
| editor, editor-css | 105,750 B, 600 B |  |  |  | 100,723 B, 499 B | 100,720 B, 499 B | 100,734 B, 499 B | `ui/Editor.tsx` with CodeMirror |
| table, table-css | 4,720 B, 1,575 B |  |  |  | 4,174 B, 1,317 B | 4,168 B, 1,317 B | 4,515 B, 1,534 B | `ui/Table.tsx` and `ui/cells.ts` |
| share, share-css | 10,750 B, 1,600 B |  |  |  |  | 10,225 B, 1,509 B | 10,451 B, 1,567 B | `ui/Share.tsx` with `share/qr.ts` and `share/snippets.ts` |
| url | 1,350 B |  |  |  |  | 1,280 B | 1,282 B | `state/url.ts` and `share/link.ts` |
| embed, embed-css | 650 B, 460 B |  |  |  |  | 621 B, 436 B | 619 B, 436 B | `ui/Embed.tsx`: the strip of an embedded page |
| ten format readers, total | 16,000 B |  | 13,835 B | 13,836 B | 13,848 B | 13,874 B | 13,888 B | each has its own group too, 1,000 to 3,000 B |
| map | 305,000 B | 294,179 B | 294,839 B | 295,688 B | 296,189 B | 296,208 B | 296,590 B | MapLibre and `map/engine.ts` |
| map-worker | 156,000 B | 151,589 B | 151,589 B | 151,589 B | 151,589 B | 151,589 B | 151,589 B | MapLibre's worker file |
| map-css | 11,000 B | 10,064 B | 10,064 B | 10,064 B | 10,064 B | 10,064 B | 10,446 B | MapLibre's stylesheet, and since step 6 the styles of its controls in our colors |
| map, total | 470,000 B | 455,832 B | 456,492 B | 457,341 B | 457,842 B | 457,861 B | 458,625 B | |

Step 6 took the first load from 69,220 B to 64,538 B, which leaves 5,462 B of the 70,000. It moved four things out, the refusal's view that step 3 had named among them, and "Where the first load went" under "Step 6: what was checked" says which and what it costs. The tiler's budget went from 17,000 to 17,750 B: the look of a point is worked out there now, 542 B ("Dense points"). The table's went from 4,400 and 1,400 B to 4,720 and 1,575 B for the columns that stay in place and the names of the rows.

One string for the document, after step 6, put 1.3 kB into the first load: 65,855 B of the 70,000, with the entry at 22,614 B, the data worker at 39,881 B and the stylesheet at 3,360 B. In the entry that is the mode in the store, the summary's second wording and the box's states. In the worker it is the door to `whole.ts` and the string in the summary. The rest is the two chunks above, 3.4 kB that come with a document. `tools` is at 5,740 B of its 5,750 and `share` at 10,701 B of its 10,750, so the notes that would have gone into them are in `whole-ui`. The next line of text in either needs its budget raised or something moved out.

Step 5 put 0.6 kB into the first load: 69,220 B of the 70,000. 0.47 kB is in the entry: the Share button with its icon, the doors to the three chunks, the embed's branch in `ui/App.tsx`, and a progress callback in the worker's client. 0.09 kB is in the worker, the door to `export.ts` and the `#` lines of a list. 0.07 kB is CSS for the bar and the embed's grid. Everything else it built is 17.7 kB in six chunks that come later. The first load had 0.8 kB left then, which is one small feature.

The share chunk is 10.2 kB where step 1 allowed 25. Built alone with the same settings, the QR encoder is 2.7 kB of it and the snippets are 2.7 kB, and the rest is the dialog. `share/link.ts` is 0.9 kB and sits in the `url` chunk, which the dialog shares.

Step 4 put 1.2 kB into the first load, and everything else it built into chunks that come later: 157 kB of them, none asked for before its part is used. The 1.2 kB is the third tab, `history` and `applied` in the store, the editor's place in the panel with the plain box it falls back to, and in the worker the door to `edit.ts`, the steps kept for a replaced document and `history` in every answer. The first load has 1.4 kB left of its 70 kB, and step 5 adds a Share button to it. What the paragraph below says about running out still holds, and the data worker has 0.5 kB of its own budget left: anything more for it is a chunk.

The draw chunk is over what step 1 allowed. This file said "no higher than 40 kB", from a measurement of terra-draw with five modes at 35.8 kB. It's 41.7 kB, and the budget is 43,750 B. Where it goes, each built alone with the same settings:

| What | Gzipped |
|---|--:|
| terra-draw's core and the MapLibre adapter, no modes | 12.0 kB |
| with the select mode | 29.7 kB |
| everything `map/draw.ts` imports, without rectangle and circle | 40.5 kB |
| everything, without the circle | 41.3 kB |
| everything, without the undo of a point while drawing | 43.1 kB |
| everything it imports | 43.5 kB |
| the chunk as built, with `map/draw.ts` and `map/leaves.ts` in it and what they don't reach shaken out | 41.7 kB |

So it's over 40 kB without the two modes that could be given up, before a line of ours, and the select mode alone is 17.7 kB. Rectangle and circle cost 3.0 kB together and the undo of a point 0.4 kB. I can't reproduce step 1's 35.8 kB with terra-draw 1.40. The chunk is asked for when a tool is first picked, so it costs the first screen nothing, and I'd rather have the limit moved than the rectangle dropped. It's the maintainer's number to set.

What step 3 wrote here, when the first load had 2.6 kB left and a Table tab, a Share button and the drawing tools' buttons were still to come: Step 3 put 4.0 kB into it. 2.3 kB is in the entry: the options and the selection in the store, the Text and List switch, the refusal with its marked place, the requests of the worker's client. 1.5 kB is in the worker: the options, the three ways to write a document's strings, the sizes by type and through gzip. Everything else it built is in the three lazy chunks. If the next step runs out, the refusal's view (`Refusal` in `ui/Panel.tsx`, with its CSS) can move into `tools`, and the data worker is at 98% of its own budget, so new worker code should be a chunk like `inspect`. Raising the 70 kB is the maintainer's call.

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

For chunks that don't exist yet, the step that adds one sets its budget in `budgets.json`, about 5% over what it measures. Step 1's last ceiling was 25 kB for share, and it came in at 10.2 kB. The editor came in at 100.7 kB against the 110 kB allowed here, and draw over its 40 kB (above).

Times, as medians from `npm run perf`:

| What | Budget | Step 1 | Step 2 | Step 3 | Step 3 again, on step 4's evening | Step 4 | Step 5 | Step 6 |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| Phone profile: the text box is on screen | 1.0 s | 0.57 s | 0.63 s | 0.70 s | 0.74 s | 0.76 s | 0.76 s | 0.76 s |
| Phone profile: a string put in at that moment shows its result | 1.5 s | 0.93 s | 0.92 s | 0.95 s | 0.95 s | 0.95 s | 0.96 s | 0.94 s |
| Phone profile: the map exists and takes gestures | 3.5 s | 2.44 s | 2.58 s | 2.73 s | 2.77 s | 2.83 s | 2.84 s | 2.86 s |
| Phone profile: the basemap is drawn | 9 s | 7.2 s | 7.3 s | 7.5 s | 7.5 s | 7.7 s | 7.7 s | 7.7 s |
| Desktop: the text box is on screen | 100 ms | 31 ms | 42 ms | 45 ms | 66 ms | 59 ms | 63 ms | 61 ms |
| Desktop: the map takes gestures | 300 ms | 97 ms | 98 ms | 101 ms | 151 ms | 143 ms | 144 ms | 134 ms |
| A keystroke in 100 kB of GeoJSON holds the main thread, desktop | 16 ms | 4 ms | 6 ms | 5 ms | 6 ms | 5 ms | 5 ms | 5 ms |
| A keystroke in 100 kB of GeoJSON holds the main thread, CPU slowed 4 times | 50 ms | 21 ms | 21 ms | 21 ms | 23 ms | 24 ms on one line, 16 ms over many | 24 ms and 13 ms | 24 ms and 13 ms |
| The same in 947 kB, the most the editor takes: desktop, and CPU slowed 4 times | 16 ms, 50 ms | | | | | 5 ms, 44 ms | 5 ms, 39 ms | 11 ms, 40 ms |

Step 5's column is the same as step 4's within the noise of one run. Nothing it built is asked for on the first screen, and the 0.6 kB it put into the first load is a few milliseconds on the phone profile's line.

Step 4's map is 0.07 s later on the phone profile: the buttons of the drawing tools, their stylesheet and what they share with the table are 4.2 kB more on the line, asked for when the map is there. On desktop the two columns of that evening are the same within their noise.

The keystroke rows changed what they measure in step 4. The GeoJSON tab is CodeMirror now, the key is a digit typed at the end of the text's last coordinate, and the time includes the frame after the key, where the editor measures and draws. Step 3's were a plain textarea given a whole new value, without that frame. The answer no longer follows the key by a few milliseconds: the editor waits for a pause in the typing ("The GeoJSON editor"), so it's 0.25 to 0.9 s behind by design. A key at the end of a long text costs more than one at its start, 44 ms against 16 ms in 947 kB with the CPU slowed. I think that's the editor's parser walking down its tree to the place, and I haven't looked further. That 44 ms is the other reason the limit isn't above a million characters.

The basemap time is mostly OpenFreeMap's tiles, fonts and sprite on a slow connection, so it's there to notice a regression, not as something we fully control.

Step 3's first try had the string's result at 1.10 s on the phone profile, 0.18 s later than step 2. The line was shared: the tools' chunk was asked for when the page was first idle, which is while the data worker is still coming down, and the logo was an 8.6 kB PNG. Now the tools wait for the worker's first answer and the logo is 3.6 kB, and it's 0.95 s.

Typing: no keystroke holds the main thread for more than 50 ms at any size. The conversion runs in the data worker, and the box stays live while it runs. Step 1's keystroke numbers had the conversion in them; step 2's are the box alone, and the answer follows as "Workers" above says.

Big files, from `npm run bench` (median of 3 runs each). The files come from `scripts/gen.mjs`: `mixed-10mb` (41,795 features) and `mixed-100mb` (414,500) are points, lines and polygons with holes over Europe, with three properties each, and `points-1m` is a million points in 144 MB.

Step 5 measured the 100 MB file only, one run, and its rows are after the table.

| What | Budget | Step 2 | Step 3 | Step 4 | Step 6 |
|---|--:|--:|--:|--:|--:|
| 10 MB of GeoJSON: on the map | 1.5 s | 0.32 s | 0.35 s | 0.50 s | 0.55 s |
| 10 MB of GeoJSON: on the map, CPU slowed 4 times | 6 s | 0.37 s, or about 1.0 s if the workers were slowed too | 0.58 s, or about 1.3 s | 0.70 s, or about 1.8 s | 0.69 s, or about 1.7 s |
| 100 MB: on the map | 8 s | 2.01 s | 2.27 s | 3.34 to 3.56 s. Step 3's code that evening: 3.09 to 3.58 s | 3.45 s |
| 1M points: on the map | 8 s | 2.13 s | 2.43 s | 3.22 s | 3.22 s |
| 100 MB: counts complete, then sizes | 20 s | 1.26 s, 1.89 s | 1.39 s, 2.17 s | 2.36 s, 3.63 s | 2.10 s, 3.50 s |
| 1M points: counts complete, then sizes | 20 s | 1.88 s, 2.28 s | 2.12 s, 2.73 s | 2.72 s, 3.67 s | 2.78 s, 3.75 s |
| 100 MB: the sizes through gzip too | | | 4.45 s | 6.6 s | 6.3 s |
| 100 MB: an option changes, until every string is written again and counted | | | 0.63 s to 0.93 s over three runs of the benchmark, with 20 to 30 reports of progress | 1.08 s, 35 reports | 0.91 s, 30 reports |
| 1M points: the same | | | 0.51 s to 0.71 s | 0.86 s | 0.71 s |
| Main-thread tasks over 50 ms while an option's change is written | 0 | | 0, also with the CPU slowed 4 times | 0, also with the CPU slowed | 0, also with the CPU slowed |
| Main-thread tasks over 50 ms while any file loads | 0 | 0, also with the CPU slowed 4 times | 0 on desktop. With the CPU slowed 4 times, 0 in about three runs of four, and one task of 50 to 70 ms in the others | 0 on desktop and in the one run of each file with the CPU slowed. One of four more runs of the 100 MB file had a task of 62 ms, with step 3's code | 0 in the one run of each file, on desktop and with the CPU slowed. Over 20 loads of the 10 MB file with the CPU slowed, 3 had one of 51 to 85 ms, where step 5's code had 7 ("Step 6 profiled that frame" below) |
| 100 MB: a position dragged, until the panel has the document with it | 300 ms | | | 15 ms: 10 ms in the data worker, 0.1 ms in the tiler | 16 ms: 9 ms in the data worker, 0.1 ms in the tiler |
| 100 MB: the same, until the map has drawn it from its tiles | | | | 30 ms. Until then the tools draw it, so nothing is seen to wait | 47 ms. A frame more than step 4: the map asks for its tiles in a task of its own now |
| 100 MB: the same two, CPU slowed 4 times | | | | 21 ms and 70 ms | 15 ms and 103 ms |
| 1M points: a point dragged, the same two | 300 ms | | | 20 ms and 31 ms (21 ms and 94 ms with the CPU slowed) | 20 ms and 47 ms (21 ms and 92 ms with the CPU slowed) |
| 100 MB: an undo of that, the same two | | | | 15 ms and 31 ms (11 ms and 111 ms) | 13 ms and 47 ms (10 ms and 145 ms) |
| Main-thread tasks over 50 ms during those edits | 0 | | | 0, also with the CPU slowed. The longest gap between two frames was 19 ms on desktop and 36 ms slowed | 0, also with the CPU slowed. The longest gap between two frames was 18 ms on desktop and 29 ms slowed |
| 100 MB: a cell of the table edited, until the panel has it | 300 ms | | | 18 to 22 ms, the map untouched | not measured again |
| Frame time while zooming and panning the 100 MB file, 95th percentile | 33 ms | 17.8 ms (18.1 ms with the CPU slowed) | 17.8 ms (18.6 ms) | 17.7 ms (18.9 ms) | 17.7 ms (18.6 ms) |
| Frame time while zooming and panning 1M points, 95th percentile | 33 ms | 17.7 ms (18.1 ms with the CPU slowed) | 17.8 ms (18.4 ms) | 17.8 ms (18.6 ms) | 17.9 ms (18.7 ms) |
| Peak memory of the tab for the 100 MB file | 1.5 GB | 597 MB | 742 MB | 818 MB. Step 3's code that evening: 798 to 854 MB | 790 MB |
| Peak memory of the tab for 1M points | 1.5 GB | 613 MB | 503 MB | 555 MB | 617 MB |

Step 4's column is one run of each file, not the median of three, and it's from an evening when the machine was slower: step 3's code, built and run in between step 4's runs, took 3.09 to 3.58 s to put the 100 MB file on the map where it had taken 2.27 s the day before, and step 4's took 3.34 to 3.42 s in the same four runs. So step 4 didn't make opening a file slower, and the load times of its column are a third to a half higher than they'd be on the day step 3 was measured. The edit rows are new and have nothing to be compared with. They're small enough that a third doesn't matter.

Writing the 100 MB file out again, from the press in the Download tab until the dialog says the file is written. Step 5, one run of `npm run bench -- --only mixed-100mb`:

| What | Desktop | CPU slowed 4 times |
|---|--:|--:|
| Indented GeoJSON, 169 MB | 5.9 s, 94 reports of progress | 6.3 s, 96 |
| The strings, 8 MB | 0.54 s, 17 reports | 0.57 s, 18 |
| CSV with the three properties, 18 MB | 2.1 s, 63 reports | 2.5 s, 71 |
| Main-thread tasks over 50 ms while they're written | 0. The longest was under the 50 ms a long task starts at | 0 |
| Longest gap between two frames | 55 ms | 27 ms |
| The same run: the file on the map, and an option's change written | 3.31 s, 1.07 s | 3.34 s, 1.22 s |
| The same run: a dragged position in the panel, and drawn from its tiles | 14 ms, 29 ms | 13 ms, 89 ms |
| The same run: peak memory of the tab | 848 MB | 824 MB |

The file is written through the picker's path: the benchmark puts a file of the browser's private file system in the place of the one a person would pick, so the worker writes with `createWritable` as it would to disk. `tests/share.spec.ts` does the same with 10 MB on every run, and with 100 MB when `SHARE_MB=100` is set: 168.6 MB in 6.2 s, 99 reports, no long task. The 55 ms gap between frames isn't a long task of ours: no task of the page was over 50 ms in that time, so a frame came late for another reason, and I haven't found which. The Blob path, which Firefox, Safari and phones take, is tested for small documents and not timed for big ones. The worker holds the file's megabyte pieces as Blobs until it's done, so its memory there is the browser's business, and a 169 MB download on a phone is one more thing a real phone has to show.

The edit is the phase before that: feature 7 of the mixed files, a line of twelve positions, is picked in the list, the Edit tool is turned on, and the middle position is dragged 30 px and let go, three times. The time is from the edit being sent, which is the pointer going up, to the answer being in the page. Then one undo. For the million points it's feature 1.

"On the map" is from the moment the file is given to the page until the map has drawn that document and is idle. Memory is the most the tab's process ever had, asked from the operating system, so it has the page, both workers, MapLibre's workers and the GPU buffers the renderer holds in it. Step 3's memory is measured until the gzipped sizes are in, which is later than step 2 stopped looking, and the two columns are a day apart on a machine that was doing other things: differences of a tenth between them are noise.

The CPU-slowed row needs its caveat: Chromium slows only the main thread, and nearly all of this work is in workers. With the workers' share multiplied by 4, the phone profile would have the 100 MB file on the map in about 9.5 s and the million points in about 9.5 s too. Step 2 had 7.8 s and 8.4 s. That's arithmetic, not a measurement, and a phone's memory is the more likely limit than its speed.

What step 3 made slower when a file opens, and why:

- The map is 0.3 s later for the big files. Part of that is the day: the read of the million points took 2.08 s against 1.88 s, and step 3 didn't change it. The rest is the density. A point carries its class, the tiler counts points per block for it, and the point layers' size and opacity are worked out per point.
- The counting takes about 0.2 s longer (0.82 s against 0.63 s for the 100 MB file). The sizes now have the bytes of the binary values, which is one more pass of the decoder over each string, and the counts by type.
- Gzip is about 70% of all the counting, so it's a second pass: the counts don't wait for it. In one pass the 100 MB file had its numbers 3.8 s after the drop and an option's change took 2.6 s. In two it's 2.2 s and under a second, and the gzipped sizes follow 2.3 s after the counts.

The main-thread row took three fixes to reach 0 with the CPU slowed in step 2. The frame that showed a new document was one task of 70 to 81 ms: formatting the numbers with `toLocaleString` (now one cached `Intl.NumberFormat`), then laying out the facts and the 100-string preview together (the preview now goes in one frame later), and the first use of the monospace font (now warmed up when the page is first idle).

Step 3 put a list, a form and two folds into that frame, and it was one task of 117 ms on the phone profile for the 10 MB file. Most of it was layout. A part of the panel that is laid out for the first time costs about ten times what it costs after: the list 49 ms against 7, Sizes 25 against 3, the facts 14 against 1, with the CPU slowed. I didn't find a way to make that cheaper, so the parts come a frame apart: summary, facts, list, the first six rows' strings, the other rows', the selects, their hint and the limits, Sizes, Binary value. That's nine frames, about 150 ms, until the last fold is there. Each part is laid out in the task that made it and not in the frame after it, because a frame also has the map's drawing in it. Every one of those tasks is about 40 ms or less on the phone profile now.

The task that went over after that was the map's own: the frame in which MapLibre first draws the new tiles. It was 33 to 36 ms on the phone profile for the 10 MB file in step 3, and in about one run of four something else landed on it and it was 50 to 70 ms. Taking `feature-state` out of the point layers brought it down from 45 to 54 ms for the million points (see "Selecting on the map").

Step 6 profiled that frame. It was 31 to 51 ms on the phone profile for the 10 MB file, and about 20 ms of that was `getProgramParameter`: WebGL makes a layer's program the first time the layer has something to draw, and the page waits for the four of a document (fill, its outline, line, circle). 2 to 7 ms was `bufferData`, and the rest, about 10 ms, MapLibre's frame. So the map now makes those programs when it starts, with the same layers once more over a polygon and a point that nothing shows of, and takes them out after a frame. Going to a new document and asking for its tiles are tasks of their own, run when the page has a moment or after 200 ms. The map says it isn't at rest while one of them waits, and a request for tiles that falls between a change to a filter and its frame waits for that frame ("Browsers" under "Step 6: what was checked" has why). The first used to be 12 ms of the 40 ms task that puts a document into the panel.

Twenty loads of the 10 MB file each, before and after in turns, on a machine that was doing other things: the map's longest frame was 41 ms at the median before (32 to 70) and is 13 ms (8 to 51). A task over 50 ms was in 7 runs of 20 before and in 3 after, 51 to 85 ms, all three while the machine was busy. Two of those were the panel's, a part of the tools being laid out and the task of the data worker's answer, and one was the map's frame. For the million points the frame went from 38 ms to 12 ms in six loads each. For the 100 MB file it isn't shown: that session was too noisy to say more than 47 ms before and 25 to 41 ms after.

So the map's frame is no longer what goes over, and "under 50 ms reliably" is still not what a busy machine shows. What is left is the panel: the parts of `useFrames` are 25 to 45 ms each on the phone profile and 55 to 85 ms when the machine has other work, and the task that takes the data worker's answer is 40 ms with its layout. Splitting those further is the next thing to try. A page opened with a link goes to its document at once, and if that is before the warm-up has drawn, the circles' program is made late as before.

On a phone a 100 MB file isn't promised. Above 50 MB on a coarse-pointer device the summary asks first: "name is 104 MB. That may be more than a phone can hold.", with "Open it" and "Cancel".

## Step 6: what was checked

The last pass, on 2026-12-08, on the same machine as the rest. Three agents shared it for most of the day, so times taken then are marked as noisy where they are.

### The budgets, one more time

| What | Budget | Measured | |
|---|--:|--:|---|
| First load: entry, data worker and first stylesheet, gzipped | 70,000 B | 64,538 B | 5,462 B left. Step 5 ended with 780 B left |
| The map: MapLibre, its worker and its stylesheet | 470,000 B | 458,625 B | |
| Every other chunk against its own budget in `budgets.json` | | all inside | 41 groups, `npm run size` |
| Phone profile: the text box is on screen | 1.0 s | 0.76 s | |
| Phone profile: a string put in at that moment shows its result | 1.5 s | 0.94 s | |
| Phone profile: the map exists and takes gestures | 3.5 s | 2.86 s | |
| Phone profile: the basemap is drawn | 9 s | 7.7 s | mostly OpenFreeMap's tiles on a slow line |
| Desktop: the text box is on screen | 100 ms | 61 ms | |
| Desktop: the map takes gestures | 300 ms | 134 ms | |
| A keystroke in 100 kB of GeoJSON holds the main thread | 16 ms, and 50 ms with the CPU slowed 4 times | 5 ms, and 24 ms | |
| The same in 947 kB, the most the editor takes | 16 ms, 50 ms | 11 ms, 40 ms | |
| 10 MB of GeoJSON on the map | 1.5 s | 0.55 s | |
| The same with the CPU slowed 4 times | 6 s | 0.69 s | about 1.7 s if the workers were slowed too |
| 100 MB on the map | 8 s | 3.45 s | |
| A million points on the map | 8 s | 3.22 s | |
| 100 MB and a million points: counts and sizes complete | 20 s | 3.50 s, 3.75 s | |
| A position dragged in the 100 MB file, until the panel has it | 300 ms | 16 ms | 47 ms until the map has drawn it from its tiles |
| Frame time while zooming and panning, 95th percentile | 33 ms | 17.7 ms and 17.9 ms | 18.6 and 18.7 ms with the CPU slowed |
| Peak memory of the tab | 1.5 GB | 790 MB and 617 MB | |
| Main-thread tasks over 50 ms: typing, an option's change, edits, exports | 0 | 0 | also with the CPU slowed |
| Main-thread tasks over 50 ms while a file opens | 0 | 0 on desktop. On the phone profile 0 in most runs, and one of 51 to 85 ms in 3 loads of 20 | the one budget that isn't held every time. "Budgets" above has the profile and what was done |
| The 100 MB file written out as 169 MB of GeoJSON | | 5.9 s | no long task. The strings in 0.5 s, the CSV in 1.8 s |

Everything is inside its budget but the last task row, and that one is closer than it was: the map's own frame went from 41 ms to 13 ms at the median, and what still goes over now and then is the panel's.

### Where the first load went

Step 5 left 780 B of the 70,000. The first load is 4,682 B smaller now, with what step 6 added to it counted in, and nothing is gone from the playground. Four things moved:

| What moved | Where it is now | Comes |
|---|---|---|
| The reader of files in the data worker: the byte scanner for GeoJSON, what tells the formats apart, the file reader of string lists | `open` and `scan`, two chunks inside the worker, 4.5 kB | with the first file. The scanner also with the first text in the GeoJSON box that isn't one JSON value |
| Reading a file in the page: the progress in the summary, the question before a big one, the facts about an opened file, why one didn't open, the card of a drop, and their styles | `files`, 2.6 kB with its stylesheet | with the first file, a drag over the page, or the press on Open, so it is there before a file is picked |
| Where a refusal is: the line, the characters, the string with the place marked, and their styles | `refusal`, 0.9 kB | with the panel's tools, a moment after the first screen. Until then a refusal is its code and its sentence |
| MapLibre's controls in our colors | the map's stylesheet | with the map |

Most visits never open a file, so the first two are code that those visits no longer fetch at all. What it costs: the first file waits for one more small request in the worker and one in the page. On the phone profile that is one round trip, 150 ms, and the press on Open and a drag over the page start the page's request before the file is there.

### Browsers

`npm run test:browsers` runs five projects, and CI runs the same on Linux (`.github/workflows/site.yml`). CI on the last code of the step, with no test run twice:

| Project | What it is | Tests | Passed | Skipped |
|---|---|--:|--:|--:|
| `smoke` | Chromium, every spec | 132 | 132 | 0 |
| `firefox` | Firefox, every spec | 132 | 130 | 2 |
| `webkit` | WebKit, every spec | 132 | 129 | 3 |
| `mobile-webkit` | WebKit as an iPhone 13: the sheet, the phone's screens, axe | 37 | 37 | 0 |
| `mobile-chrome` | Chromium as a Pixel 7: the same | 37 | 37 | 0 |

On this machine, Windows, the same tests pass in the three engines and as both phones, but not every time in one go. The machine was shared all day, and with two projects running side by side a run had from none to five tests that ran out of time or lost a race, different ones each time: axe taking over 30 s on a page, a chunk not there within 5 s, an export done before the test pressed Stop. Each passed when run again with the machine to itself. A last run of each with the machine quiet was clean: 169 passed in Chromium and as the Android phone, 130 in Firefox, 166 in WebKit and as the iPhone, with the same five skipped as in CI. The one test that failed every time, in WebKit, had found a real fault, and it is below with what else those engines found.

What is skipped, and why:

- The table coming to rest at a column's edge after a finger let go, outside Chromium: a browser scrolls for a real touch only, and only Chromium has a protocol to make one. The other browsers get the events of a touch made in the page (`swipe` in `tests/helpers.ts`), which a sheet and a drawing tool answer to and a scroller doesn't.
- A hand selection of a wrapped snippet copied with Ctrl+C, outside Chromium: reading the clipboard back needs a permission only Chromium gives.
- A picked file written piece by piece, in WebKit: it has no `createWritable`. Safari has no picker either, and downloads.
- The keyboard-only tests in WebKit on a Mac, where Tab goes to text fields only until a setting says otherwise. On Windows and Linux they run.

One thing is left out without being skipped: in Firefox, axe doesn't go into CodeMirror's own elements. The page crashes while it does, every time with text that isn't JSON in the editor and about one time in three otherwise, on Windows. With those elements left out it never did in sixteen runs. The contrast rule isn't the one, and I didn't find which is. Firefox checks the page around the editor in those two states, and Chromium and WebKit check the editor's inside.

What the other two engines found that Chromium hadn't:

- A point that undo brought back was missing from the map, in WebKit every time and in Firefox when the machine was busy. Undo selects what it brings back, selecting a point sets the filter of the points' layers, and between a change to a filter and the next frame MapLibre holds the source back: a `refreshTiles` in that time is kept as "cut the tiles you have again", and the new tiles are never asked for. Step 6 had moved the request for tiles into a task of its own, which in a browser without `requestIdleCallback` runs at once, inside that time. In Chromium it ran after the frame, and before step 6 it ran before the filter was set. Now a request that comes while a filter waits for its frame waits with it (`map/engine.ts`). The point was back as soon as anything else asked for tiles, so a person would have seen it gone until the next edit or zoom.

- WebKit gives a button no focus for a click, so the Share dialog had nothing to hand the focus back to when it closed. The button takes the focus itself now.
- Safari's rule for the clipboard, which "Sharing" describes. Playwright's WebKit doesn't hold a page to it, so the test does.
- WebKit says "Viewport argument key "interactive-widget" not recognized and ignored" in its console on every load. It's true and harmless, and the tests let that one line through.
- Firefox makes a pasted event's clipboard from other members than the standard's, and has both ways to make a touch, of which the old one puts it at 0, 0. Both were the tests' to learn.
- The map said it was at rest between two of the tasks step 6 had made of going to a document and asking for its tiles: tiles asked for, the move still waiting. A test that read the map in that moment found nothing drawn, once, in WebKit on a busy machine. The map isn't at rest now while it has one of those waiting. That was the tests' to trip over: a person sees the map go to the document a moment later either way.
- Firefox on Linux makes a WebGL context only where there is a display, also when it runs headless. The first run of CI had no map in 124 of 132 tests. CI runs that project under `xvfb` now, where it draws with llvmpipe, and the project sets `webgl.force-enabled`.
- Playwright's agent in Firefox reports a worker's request that a navigation cut off as a console error of the page, now and then. The tests let lines that name the agent through.
- Playwright's Firefox has no phone to be (`isMobile`), so the phone's tests run there as a small screen with touch.

One thing about a test, not about the page: Playwright's WebKit on Windows pastes from the machine's own clipboard. A test must never read that, so in WebKit the tests note what the page gives the clipboard and stop the write there.

### Phones and tablets

`tests/mobile.spec.ts` goes through the empty page, a document in each tab, and the four tabs of Share on six screens, and writes each into `shots/mobile/`:

| Screen | Size | Layout |
|---|---|---|
| The narrowest the plan names | 360 by 640 | sheet |
| iPhone SE | 375 by 667 | sheet |
| A mid Android | 412 by 915 | sheet |
| A phone on its side | 667 by 375 | panel beside the map, tools in a row |
| A tablet | 768 by 1,024 | panel beside the map |
| A tablet on its side | 1,024 by 768 | panel beside the map |

I looked at the screenshots of every screen: all of the iPhone SE's and the phone on its side, and the empty page, a document and the dialog on the others. On each, by assertion: nothing is wider or taller than the screen, nothing scrolls sideways, the box to paste into is on the first screen, every button of the bar, the tabs and the map tools is at least 40 px both ways, and no tab of the dialog scrolls sideways. What that found:

- The sheet under the keyboard on iOS, and the sheet at half of half a screen ("The bottom sheet").
- A phone on its side with two lines of panel ("Layout").
- The icon of Share at 34 px and the Table tab at 33 px wide, under a finger's 40. Both have a least width now.
- The column of map tools 400 px high on a screen of 375. Where the map is under 520 px high the tools are a row, whatever the width.
- Code running off the right edge, and the table's columns ("Code", "The table").

Drawing a point and a line by tapping, Undo by its button, and Send handing the link to the system's sheet inside the tap run on both phone projects.

What no test here can show: the cut-outs and the home bar of a real phone, since `env(safe-area-inset-*)` is 0 in every browser on a desktop. The bar, the sheet, the embed's strip and the dialog add those insets in their stylesheets, and that was read, not seen. A real keyboard, a real share sheet and a real finger are the other three.

### Accessibility

- axe-core 4.14 on eleven states, each in the light and the dark theme, in all five projects: the empty page, a geometry with its options, sizes and binary value open, a refused string, a list of strings with one selected and shown whole, a file that didn't open, the editor, the editor with text that isn't JSON, the table with a cell open and the columns listed, each of the four tabs of Share, the map tools with a feature held and a shape under way, and an embedded page. Nothing serious or critical is left. Color contrast is one of axe's rules, so both themes pass it in every state.
- What axe found: the brand's and the refusal excerpt's names left their visible text out, the binary forms were a `dl` with a button in it, the table's row buttons had a label over their number, and the editor's scroller had nothing in it that axe counts as reachable by keyboard. All fixed. The rows are named by their content now ("Feature 1 Polygon").
- The keyboard alone (`tests/keyboard.spec.ts`): a file opened with Tab and Enter, the tabs walked with the arrows, the list of strings walked with the arrows, an option changed, Share opened, its tabs walked, Escape, and the focus back on Share. A string typed, a tool picked, and Ctrl+Z and Ctrl+Shift+Z. A cell of the table opened with Enter, typed into and kept.
- The focus is drawn at every one of those stops: the 2 px outline of the tokens. In the dialog Tab pressed forty times never reaches the page behind it.
- Icon buttons have names: axe's `button-name` and `link-name` pass in every state.
- With `prefers-reduced-motion` the transitions of the sheet, the tabs, the chips and the buttons are 0 s, and the sheet is at its new height in the frame it is asked for.

### Lighthouse

Lighthouse 13.7 on the built site, served as Pages would serve it, with the real basemap. `npm run lighthouse`, mobile settings, median of five runs:

| | Score |
|---|--:|
| Performance | 68 |
| Accessibility | 100 |
| Best practices | 100 |
| SEO | 100 |

The times behind the first: first contentful paint 0.75 s, largest contentful paint 0.75 s, layout shift 0, speed index 4.3 s, and total blocking time 8.4 s. The aim was 95 for each, and performance isn't there. Nearly all of it is the blocking time, and nearly all of that is the map starting:

- In Lighthouse's own run the two longest tasks are 5.2 s and 2.2 s after its multiplication by 4, so 1.3 s and 0.5 s as they ran. The first has no script named for it and starts when MapLibre's chunk has arrived, and the second is in that chunk. Lighthouse loads the page once at full speed and works out a phone from that, and it multiplies every task alike.
- The same build loaded cold in the same Chromium with the same flags, without Lighthouse (a Playwright script with a `longtask` observer), has six tasks over 50 ms, 730 ms in all. The longest, 278 ms, is the one that runs when MapLibre's chunk has arrived and makes the map and its WebGL context. The others are the map's first frames, each making the programs of a kind of layer the first time it draws one, and the first tiles coming in. I didn't find why Lighthouse's run of that task is four times longer. Its tracing is what I'd look at first, and that is a guess.
- With the CPU really slowed 4 times in that script the load has 1.7 s of long tasks, not four times 730 ms, and the 278 ms is 338 ms. That fits a task that waits for the graphics card more than it computes. I didn't profile it to see.
- With the slow processor and line applied while the page loads (`node scripts/lighthouse.mjs --applied`), the blocking time is 1.0 s. The score is 48 then, because that mode gives every request 560 ms of latency and the first paint is at 4.1 s. `npm run perf`, with 150 ms a round trip, has it at 0.76 s, which is also what Lighthouse's default says.

So the page is usable at 0.76 s on that profile and stays so while the map's chunk comes down, and then the map takes the main thread while it starts: for a second or more by the kinder of these measurements. Lighthouse counts that in full. To score 95 the map would have to start later than the first screen: after the first document, or at the first touch of the map. That's a change to what the first screen is, and the maintainer's to decide. Lighthouse's desktop settings give 64, with the same cause.

The other finding it has, without weight: the built files have no source maps. I didn't build with them to see what they weigh. MapLibre's own, for its two files as it ships them, are 5.8 MB and 2.9 MB, so it is megabytes in the artifact, and nothing reads them but a debugger.

### What a person still has to do

- Look at the first deploy at https://duoquote.github.io/geotini/ once this is on main. Pages is on, and the workflow's build job ran on this branch four times. Its deploy job has never run: only main may deploy.
- Open the playground on a real iPhone and a real Android phone: the keyboard over the sheet, the safe areas, drawing, Send.
- Press Copy on a cut value in a real Safari.
- Run the PostgreSQL and DuckDB snippets against a real install.

## Working on it

```sh
cd site
npm ci
npm run dev        # http://localhost:5173/geotini/
npm run check      # types, lint, format, unit tests, build, smoke tests, sizes
npm run test:unit  # the model, the importers, the tiler and the edits, in Node
npm run shots      # screenshots into shots/, three sizes, both themes
npm run perf       # the load and typing times above
npm run bench      # the big-file numbers above; writes its files into .bench/
npm run test:browsers  # every test in Chromium, Firefox and WebKit, and the phone's as two phones
npm run lighthouse     # Lighthouse's four scores, median of five runs; fetched with npx
node scripts/blob.mjs  # what a download costs as a Blob and through the picker, in three browsers
node scripts/social.mjs  # the social image and the manifest's icons, from the logo
```

`SHARE_MB=100 npx playwright test --project=smoke share.spec.ts -g "is written"` runs the export test with the 100 MB document instead of 10 MB.

`SITE_BASE=/ npm run build` builds for a domain of its own. The default base is `/geotini/`.

For the steps that follow:

- Look at every screenshot `npm run shots` writes before calling something done. Add a shot for each new state of the UI.
- The smoke tests stub the basemap and need no network. The map marks itself for them: `data-state` on `.mapview` (`loading`, `ready`, `failed`) and `data-revision` (the document's), and `data-idle`, `data-view` (lng, lat, zoom) and `data-drawn` (the revision the map has drawn) on `.mapview__canvas`. The canvas element also has `rowsAt(area?)`, the rows of the features drawn at a point, in a box or anywhere. `drawn(page)` in `tests/helpers.ts` waits until the map has drawn the current document and returns them. For selection the canvas has `data-selected` (the row), `data-marked` (the type of the geometry whose points are drawn again) and `project(lng, lat)`, the pixel to press for a place. The panel has `data-row` and `data-selected` on a row of the list, `data-fold` on each fold (`limits`, `sizes`, `binary`), `data-form` on each form of a value, `data-given` on the note about pasted strings and `data-refused` on the encoder's refusal.
- For editing the canvas has `data-draw` (terra-draw's mode: `static`, `select`, `point`, `linestring`, `polygon`, `rectangle`, `circle`; absent until the drawing code has loaded), `data-hidden` (the rows the tiles don't draw because the tools do) and `data-pending` (how many features the page draws while their tiles are on the way). Its `features()` gives the whole document as GeoJSON text, for a test to compare with. The editor's element, `.editor`, has `text()` and `data-invalid`. The table has `data-row` and `data-selected` on `.trow`, `data-sort` on a column's name and `data-table-error` on its message. `tests/helpers.ts` has `placeOf(page, lng, lat)`, `featuresOf(page)`, `editorText(page)` and `swipe`, a touch drag through the DevTools protocol.
- `window.__timings` has for the last edit: `edit` (from the request until the page has the answer), `editWorker` (the data worker's share), `tiler` (the tiler's) and `editDrawn` (until the map has drawn that revision from its tiles).
- For sharing: the dialog is `dialog.share`, its tabs are `#share-tab-link`, `-file`, `-embed` and `-code`, and its parts carry `data-share`: `long-link`, `too-long`, `no-qr`, `geometry-only`, `send`, `embed-open`, `writing` (with `.share__status` for the percentage), `written` and `not-written`. A format's button is `.kind[data-format]`. The QR code is `.qr__code` with `data-modules`, `data-version` and `data-level`. The link is `#share-link` and the embed's HTML `#share-embed`. An embedded page has `.embed`, `.embed__string` and `.embed__said--error`, and `data-embed` on `<html>`.
- A test can't press a real file picker. `tests/share.spec.ts` and `scripts/bench.mjs` put a function in the place of `showSaveFilePicker` that returns a file of the browser's private file system (`navigator.storage.getDirectory()`), and read the file back from there. The worker's side of the path is the real one. The dialog of the operating system is the part no test sees.
- A new format to download is a writer in `data/export.ts` with its number of passes in `WRITERS`, a line in `KINDS` in `ui/Share.tsx`, and a case in `tests/unit/export.test.ts` that reads the file back with the format's reader.
- A new language for the Code tab is an entry in `share/snippets.ts`. Take every call from that implementation's README, and add the README to the test that looks for those calls in it.
- A new kind of edit is a new `EditOp` in `data/types.ts` that `splicesOf` in `data/edit.ts` turns into splices. Undo, the sizes, the tiler's patch and the table's columns follow from the splices, so there's nothing else to write.
- The unit tests run the worker's code in Node without a worker: `Host` in `data/host.ts` takes the codec, a `post` function and a `pause` function, and `tests/unit/helpers.ts` gives it those. A new importer gets a small hand-made case for each thing it reads and refuses, and one real file from somewhere else, listed in `tests/fixtures/SOURCES.md`.
- Node runs the TypeScript in `src/data` and `src/map` as it is, so that code has no enums, no parameter properties and no namespaces (`erasableSyntaxOnly` in `tsconfig.json`), and imports end in `.ts`.
- `window.__timings` has how long the workers took over the last document (`read`, `tiler`, `sizes`, `convert`, in ms), and for the last change of an option on a big document `reencode` (from the change until the new sizes are in the page) and `sizingSteps` (how many reports of progress came). The two scripts and `tests/panel.spec.ts` read it.
- A part of the panel that is new to the page costs about ten times its later layouts, most of it the first shaping of its text. Anything that appears with a new document goes through `useFrames` in `ui/Tools.tsx`, a part per frame, or the phone profile gets a long task. `npm run bench -- --only mixed-10mb --why` prints every frame over 50 ms with the scripts in it and how much of it was layout.
- A paint property that reads `feature-state` is paid for by every feature of the layer. Fine for the `shape` layer, not for the points (see "Selecting on the map").
- Chromium's CPU throttling slows the page's main thread and not its workers ("Operation is only supported for pages, not workers"). So a "CPU slowed 4 times" number is honest for typing, rendering and long tasks, and flatters everything a worker does. `npm run bench` prints a second line for the phone profile with the workers' share multiplied by 4. It's an estimate, not a measurement.
- MapLibre's stylesheet loads after ours. A rule that restyles something of MapLibre's starts with `.app .mapview` to outweigh it. The map once had zero height because of exactly this, and every test still passed.
- A new state of the UI gets a test in `tests/a11y.spec.ts`, in both themes, and a new screen-sized thing a line in `tests/mobile.spec.ts`.
- A test that touches goes through `swipe` in `tests/helpers.ts`: a real touch in Chromium, the events of one elsewhere. A test that copies goes through `watchCopies` and `clipboard` there. In WebKit they never write or read the machine's clipboard, and no test may paste from it.
- For one string: the notes carry `data-whole` (`held` for the line about a big document, `writing`, `none` for a document without a single string, `note` for what editing does), the dialog's note `data-share="one-geometry"`, and the switch's buttons `aria-pressed`. `window.__timings` has `wholeString` (from the request until the page has the string), `whole` (until its sizes are there) and `wholeSteps` (the reports of progress). `?whole=N` sets the limit of positions, so a test meets it with a 10 MB file. `perFeature(page)` in `tests/helpers.ts` stores the other choice before the page loads: the tests of the list, the link and the sizes of a string per feature start with it. `WHOLE_MB=100 npx playwright test --project=smoke whole.spec.ts -g "100 MB"` runs the big test with the 100 MB file, and `node scripts/whole.mjs` prints the table of "One string for the document".
- `?pick=N` sets how many positions a document has before the file picker is offered (a million without it). `?pick=0` is how the benchmark and `scripts/blob.mjs` get the picker for every file.
- Anything new on the first screen is weighed against the first load. Step 6 moved four things out to get 5 kB back ("Where the first load went"), and a file with no budget group fails `npm run size`.
- Never build while a test run or a measurement is serving `dist/`. Two runs at once need a `PORT` and an `--output` each.
- A new dependency in the entry chunk needs a size measurement in the commit message. Prefer a lazy chunk.
- Text a person reads follows the repository's style: plain, short, no hype, no exclamation marks. Say what happened and what to do.
- Don't touch `src/js`. If the playground needs something from the library, write it down for the maintainer.

## Open questions

- Precision. The control is there since step 3, and it starts at 6 decimals, since most GeoJSON has 6 or 7 and the README's first example uses 6. The library's default is 5. Which one the playground starts with is the maintainer's call: it's `DEFAULTS` in `data/options.ts`.
- Feature properties. geotini holds geometry only. The model keeps properties for the table and for the files that have a place for them, and the string list ignores them. A link loses them, and since step 5 the dialog says so under every link and every embed. A link that kept them would need a second thing in the fragment, GeoJSON squeezed somehow, and then it's no longer a link made of geotini strings. I left it out.
- What the size comparison counts. Settled in step 3: characters of the strings against the same geometries as minified GeoJSON with the numbers the strings hold, the way the README measures, and both through gzip. Sizes says so under its table. What it doesn't have is the file's own size next to it. A file's GeoJSON has properties and often more decimals, so that comparison would flatter geotini, and I left it out.
- The position of a refusal. The playground works it out by decoding prefixes ("Where a refusal is"), which is exact for where the decoder stops and says nothing about which field was wrong. An index on `GeotiniError`, or the reference codec's `inspect` in the playground, would do better. Both are the library's to give.
- Strings that look like base64. A pasted token with `+`, `/` or `=` in it is read as a binary value in base64, since step 2. So a string with one of those typed into it by mistake is reported as a bad value and not as `BAD_CHARACTER` at that character.
- Several strings in a URL. Settled in step 5: a dot between them, and a file above 32,000 characters ("Links"). Not a GeometryCollection: one string for a whole collection would be shorter by the headers, a few characters each, and it would open as one feature where the document had many. That still holds for the address bar. The Share dialog's link is the one string when the tab shows the document that way, and says that it opens as one geometry.
- One string and the limits of a decoder. Above 400,000 positions a document is one string only when asked, and the string of the 100 MB file, 9.9 million characters, is refused by `decode(str)` at its default `maxPositions`. The page writes it and doesn't say that. Counting what a decoder counts would take a pass of its own, or a function of the library's.
- Which view a link opens in. A link with several strings opens by the stored choice, so the same link is one string for one reader and a list for another. The document is the same in both. Nothing in the link says which view its sender had.
- Several lines typed into the box in Whole stay several features, and the tab goes to Per feature for that document. The other reading, the lines as one collection, would rewrite the text under the caret.
- The limits of a link are a desktop's. The 32,000 comes from Windows, the 2,000 and 4,096 from the API references of Discord and Telegram ("Links" says which pages), and nothing was sent through a chat app or opened on a phone. If iOS or Android cut a link earlier on the way from one app to the browser, the playground would write links that don't arrive, and the reader would see "The link didn't open" with the place it was cut.
- The header of a `.geotini` file. Step 6 reads it ("The formats"): a CRS that isn't WGS84 gets the note the other readers give, and `checksum=required` is held to. Two things are left. A download always writes `crs=EPSG:4326`, also for a document that came from a file naming another CRS, since the numbers are written as they are and nothing reprojects. And the rules for the header are the GDAL driver's, copied into `data/header.ts`: the JavaScript library has no function for them, and one there would keep the two from drifting.
- PostgreSQL and DuckDB snippets haven't been run ("Code"). Step 6 had no install of either. The maintainer should run both once.
- Copy in a real Safari. Every Copy hands the clipboard a promise inside the press now ("Downloads"), which is what Safari asks for. Playwright's WebKit doesn't hold a page to that rule, so the tests show that the right call is made in the press and not that Safari takes it. Someone has to press Copy on a cut value in Safari once.
- The Share dialog on a phone is a sheet that the keyboard never opens over, since nothing in it is typed into. The QR code of a long link is wider than a phone at three pixels to a module, so there it's drawn as wide as the sheet, at about two.
- A real phone. Everything about phones here is Chromium's and WebKit's emulation on a desktop: the screen's size, touch, and a keyboard made by shrinking the visual viewport. iOS Safari with the keyboard open is the part I trust least, and the safe areas are read from the stylesheets, not seen. Since step 2, also: how much memory a phone's tab really gets. The question before a file over 50 MB is a guess at that.
- Reprojection. Files that aren't WGS84 are read as numbers and get a note. Reprojecting properly means proj4 and a table of EPSG definitions, which is far more than every reader together. I'd leave it out unless people ask.
- Replacing a big document can't be undone. Undo keeps a replaced document whole only up to 250,000 coordinate numbers ("Edits"). Opening a second file over a 100 MB one, or Clear, is final, and nothing asks first. A question before it, or keeping the one last document whatever its size, are the two ways out. The second doubles the memory of the biggest case.
- terra-draw. It has no holes, no multi-geometries and no Z, and `map/leaves.ts` is 300 lines to work around that. It's also 41.7 kB where step 1 allowed 40. Drawing by hand on MapLibre events would be smaller, and I don't think it would be better: the handles, the midpoints, the snapping distance and the touch handling are the part that takes long to get right.
- The editor on a phone. CodeMirror in a bottom sheet with the on-screen keyboard open is untested on a real device, like everything else about phones here.
- Shared worker memory. The tiler gets a copy of the coordinates (16 MB for a million points). `SharedArrayBuffer` would save the copy but needs cross-origin isolation headers, which GitHub Pages can't set.
- Out-of-range coordinates. A coordinate beyond 180 or 90 degrees gets a note and lands nowhere useful on the map. The codec still encodes it, so step 3 counts it: the sizes are of every feature that has a string. Only a feature the encoder refuses is left out, on both sides of the comparison, and the panel says how many.
- Dense points. The dark theme reads as density now (see "Dense points"). Two things are left. A field with a sharp edge has a thin frame of bigger points where its edge cuts through a block of 16 px, since a block that is half empty counts half the points. And the middle of a small dense cluster, one that fills a block or two, is an even faint screen while the points around it are solid dots, so at some zooms the densest part of a cluster is the quietest. Telling a small patch from a wide field needs a count over more ground than the four nearest blocks, and a tile can't count past its margin of 4 px. A heatmap layer below some zoom is still the other way.

- Lighthouse's performance score is 68 on its mobile settings, and the aim was 95 ("Lighthouse"). The map starting on the first screen is nearly all of it. Starting the map after the first document, or at the first touch, would be the way to 95, and it would make the first screen a panel next to a picture of a map. I didn't do it without being asked.
- A task over 50 ms while a file opens on the phone profile. The map's first frame was the cause and isn't any more. What is left is the panel: the parts `useFrames` lays out and the task that takes the data worker's answer go over when the machine is busy, in 3 loads of 20.
- axe in Firefox on the editor with text that isn't JSON. Firefox's page crashes while axe goes through it, every time, on Windows. Typing the same text without axe doesn't crash it. The test is skipped there with that reason. I didn't find which rule of axe does it.
- Source maps. The build writes none, and Lighthouse notes it. They would add megabytes to what Pages serves ("Lighthouse").
- `scripts/blob.mjs` leaves the 1 MB file out: its download never finished in Firefox and WebKit under the script, where the 17 MB one did. The same download passes in `tests/share.spec.ts` in both, so it's the script's, and I didn't find what.