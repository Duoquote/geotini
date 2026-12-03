# geotini for Rust

`geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It's the Rust implementation of the [geotini format](https://github.com/duoquote/geotini/blob/main/SPEC.md): it decodes every string to the same doubles as the JavaScript package, refuses the same broken strings with the same error codes, and its canonical encoder writes the same strings, byte for byte.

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
- `checksum` is `Checksum::None` (the default), `Checksum::Full` for a CRC-32C in 6 more characters, or `Checksum::Short` for its 12 high bits in 2. With the short check required, about 1 damaged string in 25,000 still got through in the test of SPEC.md section 12, and none with the full one. A check only protects when the decoder requires it (below). `true.into()` is the full check.
- `favor` picks the encoder. `Favor::Size` is the canonical encoder of SPEC.md section 16.4: for a geometry and its settings it writes the one string every implementation writes. `Favor::Default` is a few times faster and its strings are about 1% longer, and `Favor::Speed` is faster still. Those two write what the JavaScript package's default and speed encoders write, but they aren't normative, and a later release may write other strings. Their strings decode the same everywhere.

So when the string itself matters, as a key or for deduplication, use `Favor::Size`, or `canonical` for strings you got from somewhere else:

```rust
use geotini::{canonical, canonical_with, DecodeOptions, Options};

// SPEC.md section 20.3: the default encoder's string, then the canonical one.
assert_eq!(canonical("TKxjLqBqz8AWAhCAYVzz5RyEHA").unwrap(), "TKxjLqBqz8ABYgECRc8-ULQIUA");

// At settings you fix, one geometry has one string.
let key = canonical_with("4MDgMjBBSydNArK", &DecodeOptions::default(), Some(&Options::precision(6))).unwrap();
assert_eq!(key, "HAZGCClk6a");
```

`canonical(s)` keeps the string's own precisions and kind of check, so a string is canonical when you get it back. With a target, nothing but the geometry comes from the string.

Decoding is strict. A broken string gets an `Error`, and `error.code()` is the same name every implementation uses, such as `"TRUNCATED"`, `"CHECKSUM"` or `"NON_CANONICAL"` (SPEC.md section 14). Encoding fails only for input the format can't hold: a coordinate that isn't finite or is past 2^50 after rounding, positions with different numbers of values, or collections nested more than 32 deep.

`DecodeOptions` is what a decoder takes from its caller: `require_checksum` refuses a string without a check, and `max_length` and `max_positions` limit how long a string may be and how much it may hold. The defaults are 2^24 characters and 2^20 positions, where every geometry, polygon and path counts one and every position one more. A string over a limit is `Error::LimitExceeded`, which says nothing about the string itself. `decode`, `decode_line` and the rest use the defaults; `decode_with`, `decode_line_with`, `decode_ragged_with`, `canonical_with` and `Decoder::with_options` take your own:

```rust
use geotini::{decode_with, DecodeOptions, Error};

let strict = DecodeOptions::new().with_required_checksum(true).with_max_positions(Some(10_000));
assert_eq!(decode_with("DZqSC6hPP", &strict), Err(Error::Checksum));
assert!(decode_with("4MDgMjBBSydNArK", &strict).is_ok());
```

A string can hold up to 24 positions a character, so the limits are what keeps a short string from building something large. `DecodeOptions::unlimited()` is for strings you trust.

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

`Decoder::peek` reads only a string's header (type, dimension, precisions, check), which is enough to pick the array to decode into.

## Features

- `serde`: `Serialize` and `Deserialize` for `Geometry` as a GeoJSON geometry object.
- `geo-types` (0.7.13 or newer): `decode_geo_types`, `decode_geo_types_xy`, `encode_geo_types`, the batch versions `decode_geo_types_all` and `encode_geo_types_all`, and `From`/`TryFrom` between `Geometry` and `geo_types::Geometry<f64>`.
- `geojson` (1.0 or newer, which needs Rust 1.85): `decode_geojson`, `encode_geojson`, `decode_geojson_all` and `encode_geojson_all`, and conversions both ways with `geojson::Geometry` and `geojson::GeometryValue`.

The decoders take your `DecodeOptions`, so a string from outside gets the same limits and check as anywhere else, and a refusal keeps its `Error`:

```rust,ignore
use geotini::{decode_geo_types, decode_geojson, encode_geo_types, DecodeOptions, Error, Options};

let untrusted = DecodeOptions::new().with_max_length(Some(4096)).with_max_positions(Some(10_000));
let g = decode_geo_types("U6-EgwypdYOSOLEubRTJXU", &untrusted).unwrap();
let s = encode_geo_types(&g, &Options::precision(6)).unwrap();
assert_eq!(s, "U6-EgwypdYOSOLEubRTJXU");

let strict = untrusted.with_required_checksum(true);
assert_eq!(decode_geojson(&s, &strict), Err(Error::Checksum));
```

They're functions and not modules named `geo_types` and `geojson`, because those would clash with the crates themselves in code that has `use geotini::*`.

The `_all` versions do many at once with one decoder or encoder, and their `BatchError` says which item failed. They're for that, not for speed: on 20,000 building outlines they took the time of a loop over the single calls, within the 10% noise of the runs, since the single calls already reuse a decoder per thread. Converting costs something on top of `decode`: about 20% for geo-types (39 ns a position against 33) and 3 times as long for geojson (100 ns), which keeps every position in its own `Vec`. For speed on many geometries of one type, use the flat API above.

What each one keeps:

- geojson holds everything a string does: Z and M, empty geometries and parts, nested collections. All 4,416 cases of `vectors/decode.json` come back as the same doubles and encode to their canonical strings. So do the vectors' GeoJSON texts when the geojson crate parses them, apart from 174 it refuses: an empty Point (`"coordinates": []`) and a MultiPolygon whose first polygon is empty. geojson writes those two shapes but can't read them. A geometry's `bbox` and foreign members aren't written to the string. Parse GeoJSON text with serde_json's `float_roundtrip` feature on, or a number may be off in its last bit.
- geo-types is 2D and has no empty point. `decode_geo_types` refuses a string with Z or M with `Error::DimensionMismatch`, and one with an empty point with `Error::WrongType`, rather than drop them. `decode_geo_types_xy` drops Z and M when you only need x and y. geo-types also closes polygon rings, so an open ring comes back one position longer, and a polygon whose only ring is empty comes back with no rings. A `Line`, `Rect` or `Triangle` is written as a LineString or Polygon. Of the 4,416 decode vectors, 3,705 round-trip exactly and encode to their canonical strings, 209 come back with a ring closed or emptied, 387 have Z or M, and 115 an empty point.

For a cache or deduplication key, encode with `Favor::Size` at settings you fix. That's the canonical string, the same in every implementation.

`tests/adapters.rs` holds all of this, and the refusals of `vectors/invalid.json` with their codes. CI runs it with the newest geo-types and geojson, and with the oldest ones the manifest allows (geo-types 0.7.13, geojson 1.0.0).

## WKB

`encode_wkb` and `decode_wkb` go between WKB and geotini strings, and the `wkb` module has the reader and the writer on their own. The reader takes ISO WKB and PostGIS EWKB in either byte order, with or without an SRID (it's dropped), and Z and M spelled either way: ISO's 1000, 2000 and 3000, or EWKB's flag bits. `decode_wkb` writes little-endian ISO WKB, the kind GDAL, GEOS, GeoPackage and DuckDB use, and `decode_wkb_with` writes big-endian or EWKB with an SRID, like PostGIS.

```rust
use geotini::wkb::{ByteOrder, WriteOptions};
use geotini::{decode_wkb, decode_wkb_with, encode_wkb, DecodeOptions, Options};

let wkb = decode_wkb("DZqSC6hPP", &DecodeOptions::new()).unwrap();
assert_eq!(wkb.len(), 21);
assert_eq!(encode_wkb(&wkb, &Options::default()).unwrap(), "DZqSC6hPP");

// Big-endian EWKB with SRID 4326, as PostGIS writes it.
let ewkb = WriteOptions::ewkb(Some(4326)).with_byte_order(ByteOrder::Big);
let b = decode_wkb_with("DZqSC6hPP", &DecodeOptions::new(), &ewkb).unwrap();
assert_eq!(&b[..9], &[0, 0x20, 0, 0, 1, 0, 0, 0x10, 0xe6]);
assert_eq!(encode_wkb(&b, &Options::default()).unwrap(), "DZqSC6hPP");
```

Neither builds a `Geometry`. The reader puts every coordinate of a geometry in one buffer, which the encoder reads from, and the decoder writes the WKB as it reads the string. Compared with the way the database extensions did it before, reading into a `Geometry` and encoding that, `encode_wkb` takes 0.83 to 0.97 of the time. `decode_wkb` takes 0.57 to 0.90 of the time of decoding to a `Geometry` and writing that out. Small polygons gain the most, since every ring was its own `Vec`. Those are medians of 5 paired runs on Points, 5 to 12 point polygons, 200 point lines and MultiPolygons with Z, at precision 6, where a run against itself moved at most 4%.

The reader refuses what a string can't hold with a `WkbError`: curves, surfaces, triangles and TINs, M without Z (`ReadOptions::drop_m` drops M instead), an empty point inside a MultiPoint, positions of different dimensions in one geometry, and collections nested more than 32 deep. `error.code()` is the code the database extensions raise (`"INVALID_WKB"`, `"UNSUPPORTED_GEOMETRY"`, `"DIMENSION_MISMATCH"` or `"TOO_DEEP"`), and `error.offset()` is the byte where it went wrong. Every count is checked against the bytes left before anything is allocated for it, so 1 MB of hostile WKB makes the reader allocate a few MB at most. `wkb::read` and `wkb::write` go to and from a `Geometry`.

The PostgreSQL, SQLite and DuckDB extensions and libgeotini use this module. Each extension had its own reader and writer before, and `tests/wkb.rs` holds the module to them: the same bytes, geometries, strings and error codes on every vector and on 30,000 damaged WKB. `fuzz/` has a target for it too.

It's always there, with no feature to turn on: it's plain Rust with no dependencies, and everything that builds on this crate needs it. I looked at the [`wkb`](https://crates.io/crates/wkb) crate first. It's maintained, but it reads and writes through the [`geo-traits`](https://crates.io/crates/geo-traits) traits, so using it here would put two 0.x crates in this crate's public API, and it needs Rust 1.82.

## Speed

These are from `cargo run --release --example speed` on an AMD Ryzen 7 5800X with Windows 11 and Rust 1.99, in nanoseconds per point: the median of three runs, each the median of 21 rounds. The JavaScript columns are `benches/js_speed.mjs` on Node 25.2 with the same data, run right after. Other jobs were running on the machine at the time, so take them as rough.

| Data | encode | `Favor::Size` | JS encode | JS size | decode | JS decode | chars/point |
|---|--:|--:|--:|--:|--:|--:|--:|
| buildings (Polygon, 5 points) | 37.2 | 220 | 71.7 | 498 | 39.8 | 30.1 | 3.13 |
| parcels (Polygon with 2 holes) | 49.3 | 185 | 66.7 | 375 | 10.9 | 14.1 | 2.19 |
| MultiPolygon (20 x 31 points) | 28.7 | 173 | 33.1 | 334 | 13.0 | 10.4 | 2.52 |
| tracks (LineString, 1000 points) | 20.3 | 159 | 24.6 | 348 | 7.3 | 13.8 | 1.55 |
| tracks with Z (1000 points) | 203 | 193 | 415 | 411 | 22.8 | 129.2 | 4.64 |

The canonical encoder (`Favor::Size`) is 4 to 8 times slower than the default, because it costs all six predictors and every Rice parameter where the default guesses. It's still about twice as fast as the JavaScript one. Strings with Z always come from it, which is why the two encode columns are close there.

Decoding into a `Geometry` is about as fast as the JavaScript decoder, and slower for small polygons, because every ring is its own `Vec`. The flat API skips that: `decode_ragged` takes 23.0 ns per point on the buildings, and `encode_ragged` 39.1.

On the same strings, decoding takes 0.98 to 1.01 of the time it took before the format's last changes, and Z tracks 0.90. That's from paired runs of both versions on strings the old default encoder wrote.

For single lines, against the [`polyline`](https://crates.io/crates/polyline) crate at precision 5:

| Lines | encode_line | polyline encode | decode_line_into | polyline decode | chars/point (polyline) |
|---|--:|--:|--:|--:|--:|
| 2000 x 10 points | 46.8 | 24.1 | 15.2 | 20.6 | 2.52 (3.09) |
| 200 x 100 points | 39.2 | 13.7 | 9.2 | 7.6 | 1.64 (2.44) |
| 20 x 1000 points | 22.6 | 8.5 | 8.6 | 4.8 | 1.54 (2.37) |
| 4 x 10000 points | 16.8 | 9.6 | 7.3 | 4.4 | 1.50 (2.34) |

polyline is faster, because it writes each number on its own. geotini spends that time picking a predictor and the Rice parameters for each block, and its strings come out 18 to 36% shorter.

## Tests

Besides unit and property tests (proptest), the suite runs every case in [`vectors/`](https://github.com/duoquote/geotini/tree/main/vectors): 1,703 strings the canonical encoder must write byte for byte, 4,416 strings with the exact doubles they decode to and their canonical strings, and 3,267 strings with the code they must be refused with, each with its decoder options. The 1,448 cases of `encode-informative.json` check that the default and speed encoders still write what the JavaScript ones write.

`tests/js_identity.rs` goes further when Node.js is around (`cargo test --release --test js_identity -- --ignored`). It encodes random geometries and lines with this crate and both JavaScript codecs and compares the canonical strings. Then it decodes valid and damaged strings, with random decoder options, and compares the numbers, the error codes and the canonical strings, at the string's own settings and at a random target, with the JavaScript reference decoder. CI runs it on 100,000 cases. `tests/bombs.rs` counts what the worst strings of SPEC.md section 15 make the decoder reserve, `tests/wkb_bombs.rs` does the same for hostile WKB, and `fuzz/` has cargo-fuzz targets for the decoder, the encoder, the flat-buffer API and WKB.

## License

MIT
