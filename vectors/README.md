# Conformance vectors

These files are the contract for every geotini implementation, in any language. An implementation passes when it gets every case in all three files right. They're plain JSON, so a port reads them without any JavaScript.

| File | Cases | Each case |
|---|--:|---|
| `encode.json` | 1,780 | an input and options, and the exact string the encoder must write |
| `decode.json` | 1,710 | a string, and the exact geometry or line the decoder must return |
| `invalid.json` | 1,775 | a string, and the error code the decoder must refuse it with |

They cover every geometry type and every empty, precisions 0 to 15, Z and M at every extra precision (through `encodeLine` too), the checksum on and off, all three `favor` settings, wide strings (precision 8 and up, integers past 32 bits, first points off the globe), all six predictor modes at block boundaries, ortho at precision 0 with first latitudes past 754,974,720, collections nested 32 deep, the decompression bombs from SPEC.md section 15, and Rice-T6 classes too large inside a string that ends soon after (the code is `OUT_OF_RANGE`, not `TRUNCATED`).

## What's normative

Decoding is normative for every implementation. Each string in `decode.json` must decode to exactly the numbers given, and each string in `invalid.json` must be refused with exactly the code given.

Encoding is normative too, for the three encoder settings: the default, `favor: 'size'` and `favor: 'speed'`. For the same input and options, every implementation writes the same string, byte for byte. That's on purpose: a geotini string ends up in URLs, share links and cache keys, and two programs that encode the same geometry should produce the same link. The cost is that a port has to make exactly the encoder's choices; any valid string isn't enough. SPEC.md section 16 describes those choices, and where the prose leaves something out, `src/js/src/geotini.js` is the definition. These vectors are how you find out whether you got it right.

The reference codec in `src/js/src/reference.js` has an encoder too, but it searches every mode and every Rice parameter and writes different, sometimes smaller, strings. It isn't one of the normative encoders. Its strings are valid, and `decode.json` has some of them so every mode gets decoded.

An encoder may refuse input the format can't hold (a coordinate past 2^50 after rounding, collections deeper than 32). Those inputs aren't in `encode.json`; how a port reports them is up to its language.

## Case format

Each file is one JSON object with a `cases` array, one case per line.

`encode.json`:

```json
{"kind":"geometry","input":{"type":"Point","coordinates":[13.404954,52.520008]},"options":{"precision":6},"string":"HAZGCClk6a"}
{"kind":"line","input":[[1,2]],"options":{"precision":6},"string":"MSPQkAB6EgA"}
```

- `kind` is `geometry` for a GeoJSON geometry in `[lng, lat]` order, or `line` for a list of `[lat, lng]` points, encoded as a LineString (JavaScript's `encodeLine`).
- `options` has `precision` (0 to 15), and when they apply `zPrecision`, `mPrecision`, `checksum: true` and `favor` (`"size"` or `"speed"`). A missing `zPrecision` or `mPrecision` means the same as `precision`. A missing `favor` is the default encoder.
- Input numbers are JSON numbers: parse each one to the nearest IEEE-754 double, as every JSON parser does, before rounding it to the precision (SPEC.md section 17).

`decode.json`:

```json
{"kind":"geometry","string":"HAZGCClk6a","precision":6,"geometry":{"type":"Point","coordinates":[13.404954,52.520008]},"integers":{"type":"Point","coordinates":[13404954,52520008]}}
{"kind":"line","string":"JXO9tgHjZgAJOtsCSe-KJgFAo4","precision":5,"line":[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]],"integers":[[3850000,-12020000],[4070000,-12095000],[4325200,-12645300]]}
```

- `kind` is `geometry` (decode to GeoJSON, `[lng, lat]`) or `line` (decode a LineString to `[lat, lng]` points; any other type is refused with `WRONG_TYPE`).
- `integers` is the same value with each coordinate as the integer in the string: longitude and latitude at `precision`, Z at `zPrecision` and M at `mPrecision` (present when the geometry has them). Every integer is within ±2^50, so it fits a double and a 64-bit integer.
- `geometry` or `line` is what the decoder returns: each integer divided by 10^precision in IEEE-754 double arithmetic, one correctly rounded division, written as the shortest decimal text that reads back as the same double (what JavaScript and Python print). Compare doubles, not text. A language without IEEE doubles can compare `integers` instead and keep its own number type.
- Decoding never produces `-0`.

`invalid.json`:

```json
{"kind":"geometry","string":"DZqSC6hP","code":"TRUNCATED","why":"cut Point"}
```

- `kind` says which entry point to call, as above.
- `code` is one of the stable codes in SPEC.md section 14. When a string breaks more than one rule, the code is the first rule a decoder reading one bit at a time breaks, and reading past the end counts as `TRUNCATED`. Every string here was checked against both JavaScript decoders and the Python one in `reimpl/`. The code depends only on the string, never on what the decoder decoded before.
- `why` describes the hand-built cases. The rest are cut, mutated or random strings.

## Generating and checking

The files are generated from the JavaScript implementation, never edited by hand:

```sh
node vectors/generate.mjs           # rewrite the three files
node vectors/generate.mjs --check   # fail if any file would change (CI runs this)
```

Encode strings come from the default JavaScript codec. Decoded values and error codes come from the reference codec, and the generator stops if the default codec disagrees with it on any case. A change to these files is a change to the format or to the normative encoder, so it needs a very good reason and a note in SPEC.md.

`py reimpl/check.py` runs the clean-room Python decoder against `decode.json` and `invalid.json`.
