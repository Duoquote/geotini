# Changelog

## 0.1.0 (unreleased)

The first release of the `geotini` crate: an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0).

- `encode` and `decode` for all seven GeoJSON geometry types in `[lng, lat]` order, empties included, collections nested up to 32 deep, with optional Z and M. Precision 0 to 15, rounded half away from zero.
- `encode_line` and `decode_line` for a single line in `[lat, lng]` order.
- `Options` with `precision`, `z_precision`, `m_precision`, `checksum` and `favor` (`Favor::Default`, `Favor::Size`, `Favor::Speed`). All three encoders write the same strings as the JavaScript package, byte for byte.
- `Error` with the stable codes of SPEC.md section 14 (`Error::code()` gives `"TRUNCATED"` and so on), and codes of its own for input the format can't hold.
- `Encoder` and `Decoder`, which keep their buffers between calls, with `encode_into`, `encode_line_into` and `decode_line_into` for writing into a caller's buffer. `Decoder::peek` reads the header alone.
- A columnar API over flat buffers: `RaggedRef` and `RaggedArray` in the layout of GeoArrow and Shapely's `to_ragged_array`, with `encode_ragged`, `decode_ragged`, `Encoder::encode_ragged_into`, `Encoder::encode_lines_into` and `Decoder::decode_ragged_push`.
- Optional features: `serde` (a `Geometry` as a GeoJSON geometry object), `geo-types` and `geojson` (conversions both ways).
- No `unsafe` code, and no panics on any string: the tests run every conformance vector, compare with the JavaScript package on random input, and fuzz the decoder, the encoder and the batch API.

Fixed before the release:

- A string can pass the bounds rule (SPEC.md section 15) at every level at once and still be refused right after its counts: 32 nested GeometryCollections of 1.5 million members each fit in a megabyte. `decode` reserved a vector for each count before it read a member, 1.9 GB for that megabyte, and 19 MB for 10,000 characters. Now a container count reserves at most 1,024 parts and a path at most 65,536 positions, as before, and the vectors grow with what's decoded. The same megabyte peaks at 1.3 MB. libgeotini and the compiled Python module decode through this crate, so they get the fix too. `tests/bombs.rs` counts the bytes with a counting allocator.

- `Decoder::decode_ragged_push` (and so `decode_ragged`) refused an empty geometry in a Z or M array with `DimensionMismatch`. An empty geometry's header says 2D whatever column it came from, and `encode_ragged` writes exactly such strings, so a Z column with an empty geometry in it didn't round-trip. Now a string with no positions goes into an array of any dimension. A string with positions still has to match, and a 2D string that's refused in a Z array still gets `DimensionMismatch`, as before.
