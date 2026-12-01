# geotini for Rust

`geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It's the Rust implementation of the [geotini format](https://github.com/duoquote/geotini/blob/main/SPEC.md): it writes the same strings as the JavaScript package, byte for byte, and refuses the same broken strings with the same error codes.

```toml
[dependencies]
geotini = "0.1"
```

It has no required dependencies and no `unsafe` code, and it builds on Rust 1.81 and newer.

## Usage

```rust
use geotini::{decode, encode, Coords, Geometry, Options, Position};

let point = Geometry::Point(Some(Position::xy(13.40495, 52.52001)));
assert_eq!(encode(&point, &Options::default()).unwrap(), "DZqSC6hPP");

// A polygon with a hole, the example in SPEC.md section 20.3.
let polygon = decode("TKxjLqBqz8ABYgECRc8-ULQIUA").unwrap();
let Geometry::Polygon(rings) = &polygon else { unreachable!() };
assert_eq!(rings.len(), 2);

// Positions are [lng, lat] like GeoJSON, then Z and M.
let line = Geometry::LineString(Coords::from(vec![[13.4, 52.5, 34.0], [13.5, 52.6, 36.5]]));
let s = encode(&line, &Options::precision(6).with_z_precision(1)).unwrap();
assert_eq!(decode(&s).unwrap(), line);
```

`Coords` keeps a sequence of positions as one flat `Vec<f64>`, `[x0, y0, x1, y1, ...]`, with its dimension (`Dim::Xy`, `Dim::Xyz` or `Dim::Xyzm`). It converts from vectors and arrays of `[f64; 2]`, `[f64; 3]` and `[f64; 4]`, and `as_flat()` gives the values back without a copy.

For a single line in polyline order, `[lat, lng]`, there's `encode_line` and `decode_line`:

```rust
use geotini::{decode_line, encode_line, Options};

let s = encode_line(&[[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]], &Options::default()).unwrap();
assert_eq!(s, "JXO9tgHjZgAJOtsCSe-KJgFAo4");
assert_eq!(decode_line(&s).unwrap(), vec![[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
```

## Options

`Options` has the same fields as the JavaScript options:

- `precision` is the number of decimals kept, 0 to 15. The default is 5, about a metre. Rounding is half away from zero, like Google's polyline algorithm, and decoding divides the integer by 10^precision, so the numbers are exactly the doubles the JavaScript package and polytini give.
- `z_precision` and `m_precision` are the decimals for Z and M, and default to `precision`.
- `checksum: true` adds a CRC-32C in 6 more characters, so a damaged copy gets refused.
- `favor` picks the encoder: `Favor::Default`, `Favor::Size` for strings about 1% smaller and a slower encode, or `Favor::Speed`. All three are normative, so every implementation writes the same string for the same input.

Decoding is strict. A broken string gets an `Error`, and `error.code()` is the same name every implementation uses, such as `"TRUNCATED"`, `"CHECKSUM"` or `"NON_CANONICAL"` (SPEC.md section 14). Encoding fails only for input the format can't hold: a coordinate that isn't finite or is past 2^50 after rounding, positions with different numbers of values, or collections nested more than 32 deep.

## Many geometries at once

`encode` and `decode` use one `Encoder` and one `Decoder` per thread, which keep their buffers between calls. You can hold your own, and the `_into` methods write into your buffers: `encode_into` appends to a `String`, `decode_line_into` appends to a `Vec<f64>`.

For columns of geometries there's a flat layout, the same as GeoArrow's and Shapely's `to_ragged_array`: all coordinates in one `&[f64]`, plus offset arrays for the nesting. `RaggedRef` borrows those buffers and checks the offsets, `encode_ragged` writes one string per geometry into a single `String` with the end of each, and `decode_ragged` (or `Decoder::decode_ragged_push`, one string at a time) fills a `RaggedArray`:

```rust
use geotini::{decode_ragged, encode_ragged, Dim, GeometryType, Options, RaggedRef};

// Two triangles as Polygons: coordinates, then ring and geometry offsets.
let coords = [0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0, 0.0, 5.0, 5.0, 6.0, 5.0, 6.0, 6.0, 5.0, 5.0];
let (rings, geoms) = ([0i64, 4, 8], [0i64, 1, 2]);
let offsets = [&rings[..], &geoms[..]];
let array = RaggedRef::new(GeometryType::Polygon, Dim::Xy, &coords, &offsets).unwrap();

let (text, ends) = encode_ragged(&array, &Options::default()).unwrap();
let strings = [&text[..ends[0]], &text[ends[0]..ends[1]]];
let back = decode_ragged(&strings, GeometryType::Polygon, Dim::Xy).unwrap();
assert_eq!(back.coords, coords);
```

`Decoder::peek` reads only a string's header (type, dimension, precisions), which is enough to pick the array to decode into.

## Features

- `serde`: `Serialize` and `Deserialize` for `Geometry` as a GeoJSON geometry object.
- `geo-types`: `Geometry::from(&geo_types::Geometry)`, and `TryFrom` the other way (it fails for Z, M and the empty point, which geo-types can't hold).
- `geojson`: conversions both ways with `geojson::Geometry` and `geojson::GeometryValue`. geojson 1.0 needs Rust 1.85.

## Speed

These are from `cargo run --release --example speed` on an AMD Ryzen 7 5800X with Windows 11 and Rust 1.99, in nanoseconds per point, the median of 21 rounds. The JavaScript column is `benches/js_speed.mjs` on Node 25.2 with the same data, run right after. Other jobs were running on the machine at the time, so take them as rough.

| Data | encode | JS encode | decode | JS decode | chars/point |
|---|--:|--:|--:|--:|--:|
| buildings (Polygon, 5 points) | 35.2 | 73.0 | 39.3 | 34.3 | 3.13 |
| parcels (Polygon with 2 holes) | 48.0 | 65.7 | 14.5 | 13.2 | 2.19 |
| MultiPolygon (20 x 31 points) | 27.9 | 32.8 | 13.4 | 10.7 | 2.52 |
| tracks (LineString, 1000 points) | 25.7 | 28.0 | 9.8 | 9.7 | 1.55 |
| tracks with Z (1000 points) | 179.2 | 1435.8 | 26.8 | 106.6 | 4.66 |

Decoding into a `Geometry` is about as fast as the JavaScript decoder, and slower for small polygons, because every ring is its own `Vec`. The flat API skips that: `decode_ragged` takes 25.5 ns per point on the buildings, and `encode_ragged` 41.9. `Favor::Size` encodes in 97 to 186 ns per point here, against 123 to 1410 in JavaScript.

For single lines, against the [`polyline`](https://crates.io/crates/polyline) crate at precision 5:

| Lines | encode_line | polyline encode | decode_line_into | polyline decode | chars/point (polyline) |
|---|--:|--:|--:|--:|--:|
| 2000 x 10 points | 50.4 | 30.0 | 14.3 | 18.0 | 2.52 (3.09) |
| 200 x 100 points | 45.7 | 11.5 | 10.2 | 8.5 | 1.64 (2.44) |
| 20 x 1000 points | 18.8 | 9.9 | 9.6 | 6.8 | 1.54 (2.37) |
| 4 x 10000 points | 19.4 | 8.7 | 10.0 | 4.6 | 1.50 (2.34) |

polyline is faster, because it writes each number on its own. geotini spends that time picking a predictor and the Rice parameters for each block, and its strings come out 18 to 36% shorter.

## Tests

Besides unit and property tests (proptest), the suite runs every case in [`vectors/`](https://github.com/duoquote/geotini/tree/main/vectors): 1,721 strings the encoders must write byte for byte, 1,653 strings with the exact doubles they decode to, and 1,665 strings with the code they must be refused with. `tests/js_identity.rs` goes further when Node.js is around (`cargo test --release --test js_identity -- --ignored`): it encodes random geometries and lines with both this crate and `src/js`, compares the strings, and decodes valid and damaged strings with both, comparing numbers and error codes against the JavaScript reference decoder. CI runs it on 100,000 cases. `fuzz/` has cargo-fuzz targets for the decoder, the encoder and the flat-buffer API.
## License

MIT
