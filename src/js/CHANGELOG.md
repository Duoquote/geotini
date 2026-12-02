# Changelog

## 0.1.0 (unreleased)

The first release of `@duoquote/geotini`: an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until 1.0).

- `encode` and `decode` for GeoJSON geometries, `[lng, lat]`: Point, MultiPoint, LineString, MultiLineString, Polygon with holes, MultiPolygon and GeometryCollection, nested up to 32 deep, empties included, with optional Z and M. Precision 0 to 15, rounded half away from zero like Google's polyline algorithm, and decoded to exactly the numbers polytini gives.
- `encodeLine` and `decodeLine` for a single line in `[lat, lng]` order.
- Options: `precision`, `zPrecision`, `mPrecision`, `checksum` (CRC-32C, 6 characters) and `favor` (`'size'` or `'speed'`).
- `GeotiniError` with a stable `code` for every refusal rule, the same codes as SPEC.md section 14 and every other implementation.
- `@duoquote/geotini/reference`: the plain, bit-by-bit codec, which decodes the same strings to the same numbers and refuses the same ones with the same codes.
- Adapters, each its own import, none importing its library: `/leaflet`, `/maplibre`, `/mapbox`, `/openlayers`, `/deckgl`, `/turf` and `/google`.

The codec is a port of an earlier internal one, and writes byte-identical strings for the same input and options (`scripts/identity.js` compares 275,013 of them), except where a fix below changes a string. What changed on the way:

- Errors: the fast decoder threw `INVALID` for most refusals. It now reports the specific code, the one a decoder reading bit by bit would report, and the reference codec uses the same names. On 1,000,000 random, mutated and cut strings, decoded in random order through `decode` and `decodeLine` with valid strings decoded in between, the two codecs agreed on every geometry and every code.
- `decodeLine` applied the bounds rule after allocating the output array. A forged count of 134 million took 140 to 175 ms per string on Bun; now it's refused before anything is allocated.
- A bundle that only imports `encode` no longer includes the base64 decoder and its runtime checks: 13,453 bytes gzipped instead of 14,671.
- `encodeLine` ignored `zPrecision` and `mPrecision` for `[lat, lng, z]` and `[lat, lng, z, m]` points and used `precision` for all of them, so `{ precision: 5, zPrecision: 2 }` wrote the same string as `{ precision: 5, zPrecision: 5 }`. It now honours both, like `encode`, and writes the same string `encode` writes for that LineString. Lines with only `[lat, lng]` are unchanged.
- The ortho predictor's cos² scale (SPEC.md section 9.4) truncated `|lat0| * 256 / 90` to 32 bits. At precision 0, for a path whose first latitude is 754,974,720 or more, that wrapped and gave a scale of 0 where the spec gives 16. Strings the encoder wrote there decoded to other points under the reference decoder, and the fast decoder misread such strings from other encoders. Both now compute what the spec says. Only precision 0 can reach that range.
- `decodeLine` could refuse a string with a code that depended on the previous call. Its fast loops took the end of the string from module state that only `decode` sets, so a refusal inside them was `TRUNCATED` in a fresh process and could be `OUT_OF_RANGE` or `NON_CANONICAL` after decoding a longer string with `decode`. A Go port found it with `LeGIYzfctW8plg2n`. Each loop now uses the end of its own string. The earlier fuzz test missed it because it always called `decode` on the same string just before `decodeLine`.
