# Conformance vectors

These files are the contract for every geotini implementation, in any language. They're plain JSON, so a port reads them without any JavaScript.

| File | Normative | Each case |
|---|---|---|
| `decode.json` | yes | a string, the exact geometry or line the decoder must return, and the canonical string for it |
| `invalid.json` | yes | a string, and the error code the decoder must refuse it with |
| `encode.json` | yes | an input and options, and the exact string the canonical encoder must write |
| `encode-informative.json` | no | an input and options, and the string the JavaScript default or `favor: "speed"` encoder writes today |
| `binary-decode.json` | yes, for the binary form | a binary value, the geometry or line a decoder of values must return under the case's options, and its string |
| `binary-invalid.json` | yes, for the binary form | a binary value, and the error code a decoder of values must refuse it with |

Each file says so itself, in a `normative` field next to its `cases`. An implementation passes when it gets every case of the three normative files right.

The binary form (SPEC.md section 23) is optional. Its cases are the `binary` fields of the first four files, which give the value of each case's string, and the two files at the end, which hold what a string can't carry. An implementation that has the binary form passes when it gets those right too. One that doesn't ignores the `binary` and `canonicalBinary` fields and the two files, and nothing else changes for it: the other fields are byte for byte what they were before the binary form was added.

They cover every geometry type and every empty, precisions 0 to 15, Z and M each at every precision from 0 to 15 (through `encodeLine` too) and across several paths, both kinds of check, wide strings (precision 8 and up, integers past 32 bits, first positions off the globe, projected metres), all six predictor modes at block boundaries in ordinary and wide strings, coding choices no encoder here makes, ortho along the cos² table and beyond 90 degrees, steps and products that wrap at 32 bits, the edges of 32 bits and of 2^50, collections nested 32 deep, the decompression bombs from SPEC.md section 15, every refusal of SPEC.md section 14 with the order the checks come in, and what a caller can ask of a decoder: a required check and the two limits. The generator stops if a value of one of the three precision fields has no case. For a while Z was never at precision 15 and M only at 0, 1 and 3, and nothing said so.

## What's normative

**Decoding.** Each string in `decode.json` must decode to exactly the numbers given, and each string in `invalid.json` must be refused with exactly the code given.

**The canonical encoder** (SPEC.md section 16.4). For the same input and options it writes the same string in every implementation, byte for byte, and `encode.json` holds what it writes. In the JavaScript package it's `favor: "size"`, which is why every case in that file has it in its options. An implementation that has one encoder makes it this one. The reason is cache keys, links and signatures: a string that stands for its geometry has to be the same wherever it's made.

**Canonical form** (SPEC.md section 16.5). `decode.json` gives, for each string, the canonical string for the same geometry at the same precisions and kind of check. An implementation with a `canonical` function must return it.

**Not normative:** any other encoder. An implementation may have a faster encoder that makes other coding choices, like the JavaScript default and `favor: "speed"`. Its strings must be valid and must decode to the same numbers as the canonical string, and that's all. `encode-informative.json` shows what the JavaScript ones write, for a port that wants to match them. Those strings can change between JavaScript releases; when they do, this file changes and nothing else does. Every string in it is also in `decode.json`, so a decoder is tested on it either way.

An encoder refuses input the format can't hold (SPEC.md section 16.2). Those inputs aren't in the encode files; how a port reports them is up to its language.

**The binary form** (SPEC.md section 23), for an implementation that has it. What a case says of its string, it says of its `binary` value:

- Decoding the value gives exactly the numbers of the case, under the case's `options`.
- The canonical encoder writes the `binary` of each case in `encode.json`, byte for byte.
- Converting works both ways on every case of `decode.json`: the string gives the value and the value gives the string (SPEC.md section 23.6).
- The canonical value of a value is `binary` itself where `canonical` is `true`, and `canonicalBinary` otherwise.
- Each value in `binary-invalid.json` is refused with exactly its code by the decoder, under the case's `options`: by the decoder of geometries for a case of kind `geometry`, and by the decoder of lines for one of kind `line`.
- Each case of kind `geometry` in `binary-invalid.json` is also refused with its code, under its `options`, by the conversion to a string and by the canonical function (`canonicalValue` in JavaScript). A canonical value is written from what the value decodes to, so it refuses what the decoder refuses, a required check and the limits included. The cases of kind `line` are for a decoder of lines alone: the conversion and the canonical function take any type, and 302 of those cases are `WRONG_TYPE`, which only a line can be.
- A case of `binary-decode.json` decodes, converts to its string and gives its canonical value under its `options`. Its string turns back into the value without them.

## Case format

Each file is one JSON object with a `cases` array, one case per line.

`encode.json` and `encode-informative.json`:

```json
{"kind":"geometry","input":{"type":"Point","coordinates":[13.404954,52.520008]},"options":{"precision":6,"favor":"size"},"string":"HAZGCClk6a","binary":"1c0646082964e9a0"}
{"kind":"line","input":[[1,2]],"options":{"precision":6,"favor":"size"},"string":"MSPQkAB6EgA","binary":"3123d090007a120000"}
```

- `kind` is `geometry` for a GeoJSON geometry in `[lng, lat]` order, or `line` for a list of `[lat, lng]` points, encoded as a LineString (JavaScript's `encodeLine`). A line and the LineString with the same positions give the same string.
- `options` has `precision` (0 to 15), and when they apply `zPrecision`, `mPrecision`, `checksum` and `favor`. A missing `zPrecision` or `mPrecision` means the same as `precision`. `checksum` is `true` for the full check (6 characters) or `"short"` for the short one (2 characters). `favor` is `"size"` in every case of `encode.json`; in the informative file it's missing (the JavaScript default) or `"speed"`.
- Input numbers are JSON numbers: parse each one to the nearest IEEE-754 double, as every JSON parser does, before rounding it to the precision (SPEC.md section 17).
- `binary` is what the same encoder writes for the same input and options as a binary value, in hexadecimal: the value of `string`. `checksum` then means the value's check, 4 bytes for `true` and 2 for `"short"`.
- `why`, on some cases, says what the case is there to show.

`decode.json`:

```json
{"kind":"geometry","string":"HAZGCClk6a","binary":"1c0646082964e9a0","precision":6,"geometry":{"type":"Point","coordinates":[13.404954,52.520008]},"integers":{"type":"Point","coordinates":[13404954,52520008]},"canonical":true}
{"kind":"line","string":"JXO9tgHjZgAJOtsCSe-KJgFAo4","binary":"2573bdb601e36600093adb0249ef8a260140a380","precision":5,"line":[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]],"integers":[[3850000,-12020000],[4070000,-12095000],[4325200,-12645300]],"canonical":true}
```

- `kind` is `geometry` (decode to GeoJSON, `[lng, lat]`) or `line` (decode a LineString to `[lat, lng]` points; any other type is refused with `WRONG_TYPE`).
- `precision`, and `zPrecision` and `mPrecision` when the string has Z and M, are the ones in the string's header.
- `integers` is the same value with each coordinate as the integer in the string: longitude and latitude at `precision`, Z at `zPrecision` and M at `mPrecision`. Every integer is within ±2^50, so it fits a double and a 64-bit integer.
- `geometry` or `line` is what the decoder returns: each integer divided by 10^precision in IEEE-754 double arithmetic, one correctly rounded division, written as the shortest decimal text that reads back as the same double (what JavaScript and Python print). Compare doubles, not text. A language without IEEE doubles can compare `integers` instead and keep its own number type.
- `canonical` is `true` when the string is canonical, and otherwise the canonical string for the same geometry. About half the strings aren't canonical: they come from the other encoders, from every mode forced in turn, and from parameters picked on purpose.
- `binary` is the string's value, in hexadecimal: two digits a byte, lower case, nothing between them. It decodes to the same `geometry` or `line` under the same `options`, and it turns into `string` and back. `canonicalBinary` is there when `canonical` is a string, and is that string's value.
- Decoding never produces `-0`.

`invalid.json`:

```json
{"kind":"geometry","string":"DZqSC6hP","code":"TRUNCATED","why":"cut Point"}
```

- `kind` says which entry point to call, as above.
- `code` is one of the stable codes in SPEC.md section 14. When a string breaks more than one rule, the code is the first rule a decoder reading one bit at a time breaks, and reading past the end counts as `TRUNCATED`. Every string here was checked against both JavaScript decoders. The code depends only on the string, never on what the decoder decoded before.
- `why` describes the hand-built cases. The rest are cut, mutated or random strings.

**Decoder options.** A case in `decode.json` or `invalid.json` can have `options`: what the caller asks of the decoder. The case then says what the decoder returns, or refuses with, when it's called that way.

```json
{"kind":"geometry","string":"A","code":"CHECKSUM","why":"check required: a short header has none","options":{"checksum":true}}
{"kind":"geometry","string":"IQ","precision":5,"geometry":{"type":"LineString","coordinates":[]},"integers":{"type":"LineString","coordinates":[]},"canonical":true,"why":"a LineString that holds 2, at maxPositions 2","options":{"maxPositions":2}}
{"kind":"geometry","string":"IQ","code":"LIMIT_EXCEEDED","why":"a LineString that holds 2, at maxPositions 1","options":{"maxPositions":1}}
```

- `checksum: true` requires a check, short or full (SPEC.md section 12).
- `maxLength` and `maxPositions` are the two limits of SPEC.md section 14, which also says exactly where a decoder counts. `maxLength` counts the UTF-8 bytes of a string, its characters when it's ASCII: the cases with `é` and U+1F600 are there for that.

148 cases have options. A case without them is decoded the way a caller who says nothing gets it: no check required, and the default limits of 2^24 characters and 2^20 positions. Four cases are there for the default `maxPositions`. They're strings of 43,709 characters with one path whose count brings what the string holds to 2^20, which is allowed, and to 2^20 + 1, which is `LIMIT_EXCEEDED`. Every other case without options is far below both defaults: the longest has 3,776 characters, and the largest counts 772. The default `maxLength` has no case, because the string would have 16.8 million characters.

An implementation that lacks one of the options skips the cases that set it, and one without limits also skips every case whose code is `LIMIT_EXCEEDED`. The JavaScript package and `reimpl/` have all three options.

### Binary values

A case's `options` hold for its `binary` too. A value is never longer than its string, so a `maxLength` the string passes, the value passes, and `maxPositions` and a required check don't depend on the form. The cases where the form matters are in two files of their own.

`binary-invalid.json`, values a decoder of values refuses:

```json
{"kind":"geometry","binary":"0d9a920ba84f3c00","code":"TRAILING_DATA","why":"a Point with 2 bits of padding, and a byte too many: 10 bits left"}
{"kind":"geometry","binary":"413000","code":"NON_CANONICAL","why":"ring count 1 as a count"}
{"kind":"geometry","binary":"0d9a920ba84f3c","code":"LIMIT_EXCEEDED","why":"a Point of 7 bytes at maxLength 6","options":{"maxLength":6}}
{"kind":"geometry","binary":"","code":"TRUNCATED","why":"no bytes"}
```

- `kind`, `code`, `why` and `options` are those of `invalid.json`, and `maxLength` counts bytes. The empty value is `"binary":""`.
- No case has the code `BAD_CHARACTER`: a byte can have any value.
- A conversion to a string refuses a value with the same code.

Where the cases come from:

- **Every refused string, as a value.** The bits of each string in `invalid.json` are written 8 to a byte. Where the string ends in a check, the value ends in a value's check, right where the string's was right and wrong where it was wrong. Of 3,238 strings, 3,195 keep their code. 18 get another one, and 25 decode: a value pads to 8 bits where a string pads to 6, so a count that the bounds rule refuses in the string can pass in the value, and a string cut inside its last field can be whole. Those cases say in `why` what code the string has. The strings with a character outside the alphabet have no bits, and a limit on length isn't carried over because it counts another unit.
- **What only a value can get wrong:** each of the 256 values of one byte (three decode: `00`, `10` and `c0`, the empty Points at precisions 5, 6 and 7), every cut of a value of each padding from 0 to 7 bits, a 1 in each bit of that padding, a zero byte after it, each bit of both checks changed, the check in the wrong byte order, the check of the value's string in its place, and a check the value is too short to hold.
- **Other formats:** WKB and EWKB Points, a GeoPackage Point, GeoJSON text, and the characters of a string given as bytes.
- Cuts, changed bytes and random bytes, as `invalid.json` has cut, mutated and random strings.
- What four audits of the binary form found no case for, in December 2026: one point or part more than the bounds rule allows at each kind of count, and exactly as many, in values with and without a check (`bitsLeft` stops at the check); a 1 in the padding of a value whose check holds; a geometry that reads into its check; and where `maxPositions` counts around a check and the precisions of Z and M. The strings among them are at the end of `invalid.json`.

`binary-decode.json`, values that decode under options that are for the value alone:

```json
{"kind":"geometry","binary":"0d9a920ba84f3c","string":"DZqSC6hPP","precision":5,"geometry":{"type":"Point","coordinates":[13.40495,52.52001]},"integers":{"type":"Point","coordinates":[1340495,5252001]},"canonical":true,"why":"a Point of 7 bytes at maxLength 7: the limit counts bytes, and its string has 9 characters","options":{"maxLength":7}}
{"kind":"geometry","binary":"c0","string":"wA","precision":7,"geometry":{"type":"Point","coordinates":[]},"integers":{"type":"Point","coordinates":[]},"canonical":true,"why":"the bits of the string w, which is TRUNCATED: 8 to a byte they are a value"}
```

- The fields are those of `decode.json`, with `binary` first. `options` are for decoding `binary`. They say nothing about `string`: the string of the first case is `LIMIT_EXCEEDED` at `maxLength` 7.
- `string` is the string the value turns into, and the string turns back into the value when it's converted without the case's options.
- Six cases have a target, `to`, in the options of an encoder (`precision`, and `zPrecision`, `mPrecision` and `checksum` when they're given). `canonicalTo` is the canonical string at the target (SPEC.md section 16.5), what `canonical(string, { to })` gives in JavaScript, and `canonicalBinaryTo` is its value, what the canonical function of values gives at the target under the case's `options`. Nothing else is taken from the value: its precisions and its check aren't the target's.
- The second kind of case is a refused string whose bits are a valid value. The value's own string is another one, a character longer here.

## Generating and checking

The files are generated from the JavaScript implementation, never edited by hand:

```sh
node vectors/generate.mjs           # rewrite the six files
node vectors/generate.mjs --check   # fail if any file would change (CI runs this)
node vectors/generate.mjs --check --text   # the same for the first four files without their binary fields
```

`--text` leaves the binary form out: it compares, or writes, the four files a string has as they are without `binary` and `canonicalBinary`. That's how to see that a change to the binary form changed nothing for strings.

The canonical strings, the decoded values and the error codes come from the reference codec (`src/js/src/reference.js`), and the generator stops if the fast codec disagrees with it on any case, or if a valid string isn't exactly what its geometry and coding choices give when written again. Cases get added at the end of a file when a gap is found. That's no change to the format, because both decoders gave that answer already. Changing or removing a case is one, so it needs a very good reason and a note in SPEC.md.

The generator runs the same inputs over every precision, and at the high ones some coordinates don't fit (their integer passes 2^50). It skips those by its own rule and prints how many, 81 today. Anything else an encoder refuses stops it.

`py reimpl/check.py` runs the clean-room Python decoder against `decode.json` and `invalid.json`.

## How well they pin the format down

A test of the tests: change one rule of a codec at a time, the way a careful reader could misread SPEC.md, and see whether any vector notices. A change that passes every vector is one that no string can show, or it's a gap in these files.

Three lists of such changes have been run, written by different readers, and each found gaps the one before it had missed:

| List | Changes | Passed every vector at 8,947 cases | Pass now |
|---|--:|--:|--:|
| Ours, on the reference decoder | 175 | 8 | 7 |
| Ours, on the canonical encoder | 74 | 0 | 0 |
| First audit, on the reference codec | 451 | 39 | 12 |
| First audit, a wrap removed from the big-integer decoder in `reimpl/` | 47 | 32 | 25 |
| Second audit, on the reference codec | 236 | 42 | 9 |

We had written that our 8 changed nothing a string can show. One of them did: the product in the table branch of `divSlope`, left unwrapped. The audits found that one, and with it Z at precision 15 and M at every precision but 0, 1 and 3, which no case had, three entries of the cos² table that could be off by one, and the second Rice parameter, which a geometry in a paired mode must leave alone. Their cases are at the end of each file.

Four audits of the binary form, in December 2026, ran 516 such changes through 12 harnesses: patches to both JavaScript codecs and to `reimpl/`, and switches in clean rooms of their own in Java, C# and Go. 62 passed every vector before their cases were added, and 24 pass now. Of those 24, 9 are masks and wraps of the big-integer decoder, of the kind described below, 5 change the shortcut for Points in the fast decoder in ways that give the same answers, 3 need a value of 201 MB, and 2 are changes to the conversion that the Codex audit showed can't change a result. The other 5 make the canonical function of values ignore a required check, the limits or the target. The harnesses don't call that function on refused values or with a target, but the rules above and the `to` fields now say what it must do there, and `test/vectors.test.js` fails on both changes.

What passes now changes nothing a string can show, as far as three readers can tell. Most of it is a wrap around a value that's wrapped again right after, or that never leaves 32 bits. The rest is a guard of SPEC.md section 7 that never fires, or two checks swapped where no string can fail both. Two of the second audit's nine left the code as it was.

The big-integer list exists because JavaScript hides a missing wrap: its bit operators wrap their operands anyway. In a language with larger integers nothing wraps unless the decoder does it. So the wraps of the Python decoder are removed one at a time, and 22 of the 47 fail a vector now. The other 25 are wraps of the first kind above.

One rule has no case and can't have one here: the default `maxLength`, because a string that long has 16.8 million characters. `src/js/test/limits.test.js` checks it for the JavaScript package. The lists themselves aren't in this repository.

The other test was a second implementation. A decoder and a canonical encoder were written in Python from SPEC.md alone, without the code and without looking at these files, and then run: every decode, invalid and encode case passed on the first run. Dropping rules from that decoder one at a time, and from `reimpl/decode.py`, found eight more that no case noticed, like the range of Z and M and what makes a string need `wide` after its first position. Those have cases now, at the end of each file. The audits wrote two more decoders and canonical encoders the same way, in Go. All three still pass every case here, apart from the ones that need limits, which they don't have.
