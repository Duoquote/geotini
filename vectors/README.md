# Conformance vectors

These files are the contract for every geotini implementation, in any language. They're plain JSON, so a port reads them without any JavaScript.

| File | Normative | Each case |
|---|---|---|
| `decode.json` | yes | a string, the exact geometry or line the decoder must return, and the canonical string for it |
| `invalid.json` | yes | a string, and the error code the decoder must refuse it with |
| `encode.json` | yes | an input and options, and the exact string the canonical encoder must write |
| `encode-informative.json` | no | an input and options, and the string the JavaScript default or `favor: "speed"` encoder writes today |

Each file says so itself, in a `normative` field next to its `cases`. An implementation passes when it gets every case of the three normative files right.

They cover every geometry type and every empty, precisions 0 to 15, Z and M at every extra precision (through `encodeLine` too) and across several paths, both kinds of check, wide strings (precision 8 and up, integers past 32 bits, first positions off the globe, projected metres), all six predictor modes at block boundaries in ordinary and wide strings, coding choices no encoder here makes, ortho along the cos² table and beyond 90 degrees, steps and products that wrap at 32 bits, the edges of 32 bits and of 2^50, collections nested 32 deep, the decompression bombs from SPEC.md section 15, and every refusal of SPEC.md section 14 with the order the checks come in.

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
- No case here needs a decoder option. `LIMIT_EXCEEDED` and the check a caller can require (SPEC.md sections 14 and 12) are for an implementation's own tests.

## Generating and checking

The files are generated from the JavaScript implementation, never edited by hand:

```sh
node vectors/generate.mjs           # rewrite the four files
node vectors/generate.mjs --check   # fail if any file would change (CI runs this)
```

The canonical strings, the decoded values and the error codes come from the reference codec (`src/js/src/reference.js`), and the generator stops if the fast codec disagrees with it on any case, or if a valid string isn't exactly what its geometry and coding choices give when written again. A change to a normative file is a change to the format, so it needs a very good reason and a note in SPEC.md.

`py reimpl/check.py` runs the clean-room Python decoder against `decode.json` and `invalid.json`.

## How well they pin the format down

A test of the tests: change one rule of the reference codec at a time, the way a careful reader could misread SPEC.md, and see whether any vector notices.

- Decoder: 175 such changes. 167 fail at least one vector. The other 8 change nothing a string can show: for example, wrapping `|x|` where the value is always below 2^18.
- Canonical encoder: 74 such changes, and all 74 fail at least one vector.

Before this set, 43 of 83 decoder changes passed every vector.

The other test was a second implementation. A decoder and a canonical encoder were written in Python from SPEC.md alone, without the code and without looking at these files, and then run: every decode, invalid and encode case passed on the first run. Dropping rules from that decoder one at a time, and from `reimpl/decode.py`, found eight more that no case noticed, like the range of Z and M and what makes a string need `wide` after its first position. Those have cases now, at the end of each file.
