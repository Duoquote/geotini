# Conformance vectors

These files are the contract for every geotini implementation, in any language. They're plain JSON, so a port reads them without any JavaScript.

| File | Normative | Each case |
|---|---|---|
| `decode.json` | yes | a string, the exact geometry or line the decoder must return, and the canonical string for it |
| `invalid.json` | yes | a string, and the error code the decoder must refuse it with |
| `encode.json` | yes | an input and options, and the exact string the canonical encoder must write |
| `encode-informative.json` | no | an input and options, and the string the JavaScript default or `favor: "speed"` encoder writes today |

Each file says so itself, in a `normative` field next to its `cases`. An implementation passes when it gets every case of the three normative files right.

They cover every geometry type and every empty, precisions 0 to 15, Z and M each at every precision from 0 to 15 (through `encodeLine` too) and across several paths, both kinds of check, wide strings (precision 8 and up, integers past 32 bits, first positions off the globe, projected metres), all six predictor modes at block boundaries in ordinary and wide strings, coding choices no encoder here makes, ortho along the cos² table and beyond 90 degrees, steps and products that wrap at 32 bits, the edges of 32 bits and of 2^50, collections nested 32 deep, the decompression bombs from SPEC.md section 15, every refusal of SPEC.md section 14 with the order the checks come in, and what a caller can ask of a decoder: a required check and the two limits. The generator stops if a value of one of the three precision fields has no case. For a while Z was never at precision 15 and M only at 0, 1 and 3, and nothing said so.

## What's normative

**Decoding.** Each string in `decode.json` must decode to exactly the numbers given, and each string in `invalid.json` must be refused with exactly the code given.

**The canonical encoder** (SPEC.md section 16.4). For the same input and options it writes the same string in every implementation, byte for byte, and `encode.json` holds what it writes. In the JavaScript package it's `favor: "size"`, which is why every case in that file has it in its options. An implementation that has one encoder makes it this one. The reason is cache keys, links and signatures: a string that stands for its geometry has to be the same wherever it's made.

**Canonical form** (SPEC.md section 16.5). `decode.json` gives, for each string, the canonical string for the same geometry at the same precisions and kind of check. An implementation with a `canonical` function must return it.

**Not normative:** any other encoder. An implementation may have a faster encoder that makes other coding choices, like the JavaScript default and `favor: "speed"`. Its strings must be valid and must decode to the same numbers as the canonical string, and that's all. `encode-informative.json` shows what the JavaScript ones write, for a port that wants to match them. Those strings can change between JavaScript releases; when they do, this file changes and nothing else does. Every string in it is also in `decode.json`, so a decoder is tested on it either way.

An encoder refuses input the format can't hold (SPEC.md section 16.2). Those inputs aren't in the encode files; how a port reports them is up to its language.

## Case format

Each file is one JSON object with a `cases` array, one case per line.

`encode.json` and `encode-informative.json`:

```json
{"kind":"geometry","input":{"type":"Point","coordinates":[13.404954,52.520008]},"options":{"precision":6,"favor":"size"},"string":"HAZGCClk6a"}
{"kind":"line","input":[[1,2]],"options":{"precision":6,"favor":"size"},"string":"MSPQkAB6EgA"}
```

- `kind` is `geometry` for a GeoJSON geometry in `[lng, lat]` order, or `line` for a list of `[lat, lng]` points, encoded as a LineString (JavaScript's `encodeLine`). A line and the LineString with the same positions give the same string.
- `options` has `precision` (0 to 15), and when they apply `zPrecision`, `mPrecision`, `checksum` and `favor`. A missing `zPrecision` or `mPrecision` means the same as `precision`. `checksum` is `true` for the full check (6 characters) or `"short"` for the short one (2 characters). `favor` is `"size"` in every case of `encode.json`; in the informative file it's missing (the JavaScript default) or `"speed"`.
- Input numbers are JSON numbers: parse each one to the nearest IEEE-754 double, as every JSON parser does, before rounding it to the precision (SPEC.md section 17).
- `why`, on some cases, says what the case is there to show.

`decode.json`:

```json
{"kind":"geometry","string":"HAZGCClk6a","precision":6,"geometry":{"type":"Point","coordinates":[13.404954,52.520008]},"integers":{"type":"Point","coordinates":[13404954,52520008]},"canonical":true}
{"kind":"line","string":"JXO9tgHjZgAJOtsCSe-KJgFAo4","precision":5,"line":[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]],"integers":[[3850000,-12020000],[4070000,-12095000],[4325200,-12645300]],"canonical":true}
```

- `kind` is `geometry` (decode to GeoJSON, `[lng, lat]`) or `line` (decode a LineString to `[lat, lng]` points; any other type is refused with `WRONG_TYPE`).
- `precision`, and `zPrecision` and `mPrecision` when the string has Z and M, are the ones in the string's header.
- `integers` is the same value with each coordinate as the integer in the string: longitude and latitude at `precision`, Z at `zPrecision` and M at `mPrecision`. Every integer is within ±2^50, so it fits a double and a 64-bit integer.
- `geometry` or `line` is what the decoder returns: each integer divided by 10^precision in IEEE-754 double arithmetic, one correctly rounded division, written as the shortest decimal text that reads back as the same double (what JavaScript and Python print). Compare doubles, not text. A language without IEEE doubles can compare `integers` instead and keep its own number type.
- `canonical` is `true` when the string is canonical, and otherwise the canonical string for the same geometry. About half the strings aren't canonical: they come from the other encoders, from every mode forced in turn, and from parameters picked on purpose.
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
- `maxLength` and `maxPositions` are the two limits of SPEC.md section 14, which also says exactly where a decoder counts.

130 cases have options. A case without them is decoded the way a caller who says nothing gets it: no check required, and the default limits of 2^24 characters and 2^20 positions. Four cases are there for the default `maxPositions`. They're strings of 43,709 characters with one path whose count brings what the string holds to 2^20, which is allowed, and to 2^20 + 1, which is `LIMIT_EXCEEDED`. Every other case without options is far below both defaults: the longest has 3,776 characters, and the largest counts 772. The default `maxLength` has no case, because the string would have 16.8 million characters.

An implementation that lacks one of the options skips the cases that set it, and one without limits also skips every case whose code is `LIMIT_EXCEEDED`. The JavaScript package and `reimpl/` have all three options.

## Generating and checking

The files are generated from the JavaScript implementation, never edited by hand:

```sh
node vectors/generate.mjs           # rewrite the four files
node vectors/generate.mjs --check   # fail if any file would change (CI runs this)
```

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

What passes now changes nothing a string can show, as far as three readers can tell. Most of it is a wrap around a value that's wrapped again right after, or that never leaves 32 bits. The rest is a guard of SPEC.md section 7 that never fires, or two checks swapped where no string can fail both. Two of the second audit's nine left the code as it was.

The big-integer list exists because JavaScript hides a missing wrap: its bit operators wrap their operands anyway. In a language with larger integers nothing wraps unless the decoder does it. So the wraps of the Python decoder are removed one at a time, and 22 of the 47 fail a vector now. The other 25 are wraps of the first kind above.

One rule has no case and can't have one here: the default `maxLength`, because a string that long has 16.8 million characters. `src/js/test/limits.test.js` checks it for the JavaScript package. The lists themselves aren't in this repository.

The other test was a second implementation. A decoder and a canonical encoder were written in Python from SPEC.md alone, without the code and without looking at these files, and then run: every decode, invalid and encode case passed on the first run. Dropping rules from that decoder one at a time, and from `reimpl/decode.py`, found eight more that no case noticed, like the range of Z and M and what makes a string need `wide` after its first position. Those have cases now, at the end of each file. The audits wrote two more decoders and canonical encoders the same way, in Go. All three still pass every case here, apart from the ones that need limits, which they don't have.
