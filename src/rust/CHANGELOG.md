# Changelog

## 0.1.0 (unreleased)

The first release of the `geotini` crate: an encoder and decoder for the geotini format, version 1, as SPEC.md means to freeze it (a release candidate until the JavaScript package reaches 1.0).

- `encode` and `decode` for all seven GeoJSON geometry types in `[lng, lat]` order, empties included, collections nested up to 32 deep, with optional Z and M. Precision 0 to 15, rounded half away from zero.
- `encode_line` and `decode_line` for a single line in `[lat, lng]` order.
- `Options` with `precision`, `z_precision`, `m_precision`, `checksum` (`Checksum::None`, `Short` or `Full`) and `favor` (`Favor::Default`, `Favor::Size`, `Favor::Speed`). `Favor::Size` is the canonical encoder of SPEC.md section 16.4 and writes the same strings as every other implementation, byte for byte. The other two write what the JavaScript package's default and speed encoders write, and aren't normative.
- `DecodeOptions` with a required check, `max_length` and `max_positions` (defaults 2^24 characters and 2^20 positions), taken by `decode_with`, `decode_line_with`, `decode_ragged_with`, `canonical_with` and `Decoder::with_options`. The functions without them use the defaults.
- `canonical` and `canonical_with`, and `Decoder::canonical`: the canonical string of a string, at its own settings or at the `Options` you pass as the target.
- `Error` with the stable codes of SPEC.md section 14 (`Error::code()` gives `"TRUNCATED"` and so on), and codes of its own for input the format can't hold and for an invalid option.
- `Encoder` and `Decoder`, which keep their buffers between calls, with `encode_into`, `encode_line_into` and `decode_line_into` for writing into a caller's buffer. `Decoder::peek` reads the header alone.
- A columnar API over flat buffers: `RaggedRef` and `RaggedArray` in the layout of GeoArrow and Shapely's `to_ragged_array`, with `encode_ragged`, `decode_ragged`, `Encoder::encode_ragged_into`, `Encoder::encode_lines_into` and `Decoder::decode_ragged_push`.
- Optional features: `serde` (a `Geometry` as a GeoJSON geometry object), `geo-types` and `geojson` (conversions both ways). `decode_geo_types` and `decode_geojson` take your `DecodeOptions`, `encode_geo_types` and `encode_geojson` go back, and the `_all` versions say which item failed. `decode_geo_types` refuses Z, M and empty points with `DimensionMismatch` and `WrongType`, and `decode_geo_types_xy` drops Z and M instead. Tested on every vector, with geo-types 0.7.13 and geojson 1.0.0 as well as the latest.
- No `unsafe` code, and no panics on any string: the tests run every conformance vector, compare with the JavaScript package on random input, and fuzz the decoder, the encoder and the batch API.

Fixed before the release:

- A string can pass the bounds rule (SPEC.md section 15) at every level at once and still be refused right after its counts: 32 nested GeometryCollections of 1.5 million members each fit in a megabyte. `decode` reserved a vector for each count before it read a member, 1.9 GB for that megabyte, and 19 MB for 10,000 characters. Now a container count reserves at most 1,024 parts and a path at most 65,536 positions, as before, and the vectors grow with what's decoded. The same megabyte peaks at 1.3 MB. libgeotini and the compiled Python module decode through this crate, so they get the fix too. `tests/bombs.rs` counts the bytes with a counting allocator.

- `Decoder::decode_ragged_push` (and so `decode_ragged`) refused an empty geometry in a Z or M array with `DimensionMismatch`. An empty geometry's header says 2D whatever column it came from, and `encode_ragged` writes exactly such strings, so a Z column with an empty geometry in it didn't round-trip. Now a string with no positions goes into an array of any dimension. A string with positions still has to match, and a 2D string that's refused in a Z array still gets `DimensionMismatch`, as before.

### The format freeze

The format got its last changes before this release. Nothing was published before, so no string in the wild is affected, but strings from development builds aren't all compatible: some are refused now, and at precisions 0 to 4 and 7 the first position reads differently. The JavaScript package's changelog has the whole list with its measurements. What it means here:

- One canonical encoder. `Favor::Size` is now the encoder SPEC.md section 16.4 defines in integers: it costs all six predictors for each geometry and every Rice parameter for each block, with 64-bit sums. `vectors/encode.json` holds it to the JavaScript one byte for byte. `Favor::Default` and `Favor::Speed` are ports of the JavaScript fast encoders, checked against `vectors/encode-informative.json`, and may change between releases. Strings with Z or M, and wide strings, always come from the canonical encoder.
- Canonical decoding. A second spelling of a string is refused with `NonCanonical`: `wide` on a string that doesn't need it, `openRings` without an open ring or on a type without rings, `hasZ` without a position, a predictor on a geometry or a Z with nothing to predict, and an open path that ends on its first point.
- `Checksum::Short`, the 12 high bits of the CRC-32C in 2 characters. `Options.checksum` was a `bool`; `Checksum` converts from one, so `true.into()` is still the full check. `Info.checksum` is a `Checksum` too. The check is verified before the type, precision and options of the header are judged.
- `DecodeOptions` and the limits. The decoders without options now apply the defaults, as SPEC.md section 14 says every decoder does. A larger geometry of your own needs `decode_with(s, &DecodeOptions::unlimited())` or a larger limit. A string that holds too much is refused at the count that says so, before anything is built for it, and a string of at most `max_positions / 24` characters isn't counted at all.
- `hasM` without `hasZ` is `UnsupportedVersion`. The long form of a Rice parameter can write -1 and -2 from any earlier parameter. The short codes of a first position moved at precisions 0 to 4 and 7. The slope and ortho predictors are valid in wide strings, with 32-bit steps and exact sums, and a path that starts beyond 90 degrees of latitude gets a planar ortho frame.
- Error codes: `Error::BadMode` is gone. A count larger than the rest of the string can hold is `Truncated`, so every cut of a valid string gets the same code, and `CountTooLarge` is left for a count with more than 23 leading zeros. `Error::LimitExceeded` is new, and so is `Error::InvalidOption`, for a target of `canonical` with `Favor::Speed`.
- `encode_line` writes the same string as `encode` of the LineString with the same positions, at every setting.
- A path reserves at most `min(m + closed, 65536)` positions before it's read (SPEC.md section 15 allows one value per bit left, and this is stricter). `tests/bombs.rs` counts what a 1 MB string with Z and M can make the decoder reserve.
