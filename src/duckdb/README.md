<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for DuckDB

geotini encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. This folder is a native DuckDB extension for it, built from the [Rust crate](../rust), with the functions of the [PostgreSQL extension](../postgres): the same names, the same options with the same names and defaults, and the same error codes. Every function is vectorized: DuckDB hands it up to 2,048 rows at a time.

```sql
LOAD 'geotini.duckdb_extension';
SELECT geotini_encode('{"type":"Point","coordinates":[13.404954,52.520008]}', precision := 6);
-- HAZGCClk6a
SELECT geotini_decode_geometry('U6-EgwypdYOSOLEubRTJXU');
-- POLYGON ((14.42267 50.085635, 14.422729 50.085679, ...))
SELECT geotini_encode(geom, 6) FROM buildings;   -- a GEOMETRY column
```

It writes the canonical string of SPEC.md section 16.4 byte for byte, refuses the same broken strings with the same codes as every other implementation, and passes every case in [`vectors/`](../../vectors).

It's built for DuckDB 2.0.1 and loads into that version only (see "DuckDB versions" below). It isn't in DuckDB's community repository. Builds for Linux, macOS and Windows on x86_64 and arm64 are on GitHub Releases (below), or you build it yourself.

## Downloading

Each release has one archive per platform under its tag `duckdb-v<version>`. For 0.1.0 that's https://github.com/Duoquote/geotini/releases/tag/duckdb-v0.1.0. The names carry the DuckDB release the extension loads into and DuckDB's name for the platform, the one `PRAGMA platform` gives:

- `geotini-duckdb-0.1.0-duckdb2.0.1-linux_amd64.tar.gz` and `geotini-duckdb-0.1.0-duckdb2.0.1-linux_arm64.tar.gz`
- `geotini-duckdb-0.1.0-duckdb2.0.1-osx_amd64.tar.gz` and `geotini-duckdb-0.1.0-duckdb2.0.1-osx_arm64.tar.gz`
- `geotini-duckdb-0.1.0-duckdb2.0.1-windows_amd64.zip` and `geotini-duckdb-0.1.0-duckdb2.0.1-windows_arm64.zip`

An archive has `geotini.duckdb_extension` with `LICENSE` and this README. It's unsigned like any extension you build yourself, so DuckDB loads it only with unsigned extensions allowed:

```sh
tar xzf geotini-duckdb-0.1.0-duckdb2.0.1-linux_amd64.tar.gz
cd geotini-duckdb-0.1.0-duckdb2.0.1-linux_amd64
duckdb -unsigned -c "LOAD './geotini.duckdb_extension'; SELECT geotini_version();"
```

The Linux builds are made in the manylinux2014 container (CentOS 7), so they need glibc 2.17 or newer. The macOS ones need macOS 10.13 on Intel and 11 on Apple silicon. The Windows DLLs have the C runtime linked in. `SHA256SUMS` in the release has the checksums.

## Building

You need Rust 1.88 or newer and Python with the `duckdb` package of the version you build for:

```sh
pip install duckdb==2.0.1
python src/duckdb/scripts/build.py
```

`build.py` runs `cargo build --release`, then appends the metadata DuckDB checks before it loads an extension: the platform, the DuckDB version, the extension's version and its ABI type. It's the same footer that `append_extension_metadata.py` from DuckDB's extension-ci-tools adds, written into `build.py` so this folder needs nothing else. The platform comes from the `duckdb` package (`PRAGMA platform`), or `--platform` when you cross-compile with `--target`. The result is `src/duckdb/build/release/geotini.duckdb_extension`, about 640 KB on Windows x64.

It isn't signed, so DuckDB loads it only with unsigned extensions allowed:

```sh
duckdb -unsigned -c "LOAD 'src/duckdb/build/release/geotini.duckdb_extension'; SELECT geotini_version();"
```

```python
import duckdb

con = duckdb.connect(config={'allow_unsigned_extensions': 'true'})
con.execute("LOAD 'src/duckdb/build/release/geotini.duckdb_extension'")
```

## DuckDB versions

Most DuckDB extensions load into the one DuckDB release they were built for. There are three ways to build one today:

- The C++ template (`duckdb/extension-template`), which compiles DuckDB itself and works against its C++ internals.
- The C API: the stable C API v1, whose extensions can load into several releases as long as they use only its stable part, and the C API v2, new in DuckDB 2.0, which covers much more (table functions, file systems, custom types) and isn't stable yet.
- Rust, through `duckdb-rs`. DuckDB's Rust template (`duckdb/extension-template-rs`) now builds on `duckdb-neo`, the `duckdb-rs` crate for the C API v2, and the community extensions repository builds Rust extensions made from it.

I picked the Rust template's way: the codec is Rust already, the extension is one crate over it with no C or C++ of its own, and it builds with `cargo` in under a minute without compiling DuckDB. The cost is the one DuckDB's Rust template has too. The C API v2 is unstable, so the extension's metadata says `C_STRUCT_UNSTABLE`, and DuckDB loads it only into the exact release it was built for: `duckdb-neo` 0.20001.0 is DuckDB 2.0.1. An extension on the stable part of the C API v1 would load into later releases too, but DuckDB's earlier Rust template marked its v1 builds unstable as well, and a C extension on the stable part alone would mean writing the GeoJSON and WKB handling again in C.

So the policy is: one build per DuckDB release. For a new DuckDB release, raise `duckdb-neo` in `Cargo.toml` to the matching version, change `DUCKDB_VERSION` in `scripts/build.py` and in `.github/workflows/duckdb.yml`, and run CI. The SQL API doesn't change with it. Once the C API v2 is declared stable, the metadata should be able to say `C_STRUCT`, and one build should then load into the releases after it.

DuckDB's community extensions repository takes Rust extensions built this way (`language: Rust`, `build: cargo`), and its descriptor has a `build_directory` for an extension that lives in a folder of a larger repository like this one. What it would still need is the Makefile of the Rust template, which drives the build through extension-ci-tools for every platform DuckDB ships. I haven't submitted it.

## Usage

The options have names, so you can give the ones you need in any order:

```sql
SELECT geotini_encode(geojson, precision := 6, checksum := 'full') FROM features;
SELECT geotini_decode(s, checksum := true, max_positions := 10000) FROM inbox;
SELECT geotini_canonical(s, to_precision := 6) FROM uploads;   -- a key for the geometry
```

GeoJSON goes in and comes out as text. Cast it to `JSON` to work with it, or pass a `JSON` value in, which DuckDB turns into text:

```sql
SELECT geotini_decode(s)::JSON->>'type' FROM trips;
SELECT geotini_encode(feature->'geometry', 6) FROM features;   -- feature is a JSON column
```

A line as `[lat, lng]` points, the order of Google's polyline format, is a `DOUBLE[][]`:

```sql
SELECT geotini_encode_line([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]);
-- JXO9tgHjZgAJOtsCSe-KJgFAo4
SELECT geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4');
-- [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
```

`read_geotini(path)` reads a file of geotini strings, one a line, into a column `s`. It's `read_csv` underneath, so paths can be globs, compressed files or URLs:

```sql
SELECT geotini_decode_geometry(s) FROM read_geotini('shapes/*.txt.gz');
```

Every encoder takes these after its input:

| Option | Default | Meaning |
|---|---|---|
| `precision` | 5 | Decimals kept, 0 to 15. 5 is about a metre, 6 about 10 cm, 7 about a centimetre. Rounding is half away from zero. |
| `z_precision`, `m_precision` | -1 | Decimals for Z and M. -1 means the same as `precision`. |
| `checksum` | `'none'` | `'full'` adds a CRC-32C in 6 more characters, `'short'` 12 bits of it in 2, so a damaged copy gets refused (SPEC.md section 12). `'false'` and `'true'` are the same as `'none'` and `'full'`. |
| `favor` | `'default'` | `'size'` writes the canonical string. The default is a faster encoder whose strings are about 1% longer, and `'speed'` faster still. |

The decoders take `checksum` (`false` by default: `true` refuses a string without a check), `max_length` (16,777,216) and `max_positions` (1,048,576), the limits of SPEC.md section 14; -1 is no limit. `max_length` counts a string's UTF-8 bytes: a valid string is ASCII, one byte a character, and `é` counts 2. A string over a limit is refused with `LIMIT_EXCEEDED` before the work. A NULL argument gives NULL, except `to_precision` of `geotini_canonical` (below).

## GEOMETRY

`GEOMETRY` is a core type in DuckDB 2.0, so it's there without the spatial extension. `geotini_encode` takes a `GEOMETRY` as well as GeoJSON text, and `geotini_decode_geometry` gives one:

```sql
SELECT geotini_encode('POINT Z (13.40495 52.52001 34.5)'::GEOMETRY, z_precision := 1);
SELECT geotini_decode_geometry(s) FROM trips;
```

With the spatial extension loaded, every `ST_` function works on them, and `ST_GeomFromWKB` and `ST_AsWKB` go through WKB:

```sql
INSTALL spatial; LOAD spatial;
SELECT ST_Area(geotini_decode_geometry(s)) FROM parcels;
SELECT geotini_encode(ST_Transform(geom, 'EPSG:3857', 'EPSG:4326'), 6) FROM roads;
SELECT geotini_encode_wkb(ST_AsWKB(geom)) FROM roads;
```

Z and M are kept both ways. A GEOMETRY with M but no Z has no geotini form and is `UNSUPPORTED_GEOMETRY`, like curves and surfaces. Decoding goes through DuckDB's own cast from WKB, which checks it, and that cast holds collections nested at most 15 deep. A string with a deeper one, up to the format's 32, fails there with a Conversion Error; `geotini_decode` and `geotini_decode_wkb` still give it. The GEOMETRY has no coordinate system. Cast it to one if you need it, or keep the strings in longitude and latitude, as geotini strings usually are.

The WKB reader and writer are the Rust crate's `wkb` module, the same as the PostgreSQL and SQLite extensions', and WKB goes to a string and back without a geometry in between.

`test/spatial.py` checks this with the spatial extension: the 4,415 decode vectors GEOMETRY can hold go into spatial through `ST_GeomFromWKB` and back through `ST_AsWKB`, and in and out as GEOMETRY, and come back as the same geometry, with `ST_NPoints` and `ST_GeometryType` agreeing on each.

## Binary values

A BLOB column can hold the same bits as the strings at 8 to a byte instead of 6 to a character: the binary form of SPEC.md section 23. A value takes about three quarters of the room of its string, and a Point at precision 5 is 7 bytes where its string is 9 characters. Under gzip or brotli the two came out the same size in SPEC.md section 23.8, so in a compressed Parquet file the saving may not survive. I haven't measured Parquet or DuckDB's own storage.

Every function above has a twin ending in `_value` that writes or reads a value as a `BLOB` instead of a string, with the same options:

```sql
SELECT hex(geotini_encode_value('{"type":"Point","coordinates":[13.40495,52.52001]}'));
-- 0D9A920BA84F3C
SELECT geotini_decode_value(from_hex('0d9a920ba84f3c'));
-- {"type":"Point","coordinates":[13.40495,52.52001]}
SELECT geotini_decode_geometry_value(g) FROM trips;

-- From strings to values and back. Each one decodes its input first.
CREATE TABLE trips_b AS SELECT id, geotini_to_value(s) AS g FROM trips;
SELECT geotini_from_value(g) FROM trips_b;
```

DuckDB casts a string literal to `BLOB` on its own, and nothing in a value says it's one. A string's characters read as a value are usually refused, but now and then they make a valid value for a geometry nobody wrote. So each function that takes a value also takes `VARCHAR`, only to refuse it with `NOT_A_BLOB`:

```sql
SELECT geotini_decode_value('DZqSC6hPP');
-- Invalid Input Error: geotini: NOT_A_BLOB: a binary value must be a BLOB: VARCHAR is a geotini string, for the functions without _value
```

`geotini_decode_geometry_value` is a macro, and DuckDB refuses a string for it with its own Binder Error instead.

A value's check is its own, a CRC-32C over its bytes: `checksum := 'full'` adds 4 bytes and `'short'` adds 2. `max_length` counts bytes for a value. Where values share a column with other blobs, write them with a check and read them with `checksum := true`.

`geotini_canonical_value(value, to_precision := 6)` works as a key like `geotini_canonical`: two values are equal exactly when their strings are. They sort differently, since base64url's alphabet isn't in ASCII order, so `ORDER BY` a column of values and `ORDER BY` its strings give different orders.

## Functions

| Function | Returns |
|---|---|
| `geotini_encode(geojson VARCHAR, options...)` | VARCHAR |
| `geotini_encode(geom GEOMETRY, options...)` | VARCHAR |
| `geotini_encode_wkb(wkb BLOB, options...)` | VARCHAR: WKB or EWKB, either byte order, SRID dropped |
| `geotini_encode_line(points DOUBLE[][], options...)` | VARCHAR: `[lat, lng(, z(, m))]` points |
| `geotini_decode(s VARCHAR, decoder options...)` | VARCHAR, a GeoJSON geometry |
| `geotini_try_decode(s, decoder options...)` | VARCHAR, or NULL when the string is refused |
| `geotini_error(s, decoder options...)` | VARCHAR, the code, or NULL when the string decodes |
| `geotini_decode_line(s, decoder options...)` | DOUBLE[][]; the string must be a LineString |
| `geotini_decode_wkb(s, decoder options...)` | BLOB, little-endian ISO WKB |
| `geotini_decode_geometry(s, decoder options...)` | GEOMETRY |
| `geotini_canonical(s, to_precision := NULL, to_z_precision := -1, to_m_precision := -1, to_checksum := 'none', decoder options...)` | VARCHAR |
| `read_geotini(path)` | a table with a column `s` |
| `geotini_version()` | VARCHAR |
| `geotini_encode_value(geojson VARCHAR or geom GEOMETRY, ...)`, `geotini_encode_wkb_value`, `geotini_encode_line_value` | BLOB, a binary value; the arguments of the functions without `_value` |
| `geotini_decode_value(value BLOB, ...)`, `geotini_try_decode_value`, `geotini_error_value`, `geotini_decode_line_value`, `geotini_decode_wkb_value`, `geotini_decode_geometry_value` | what the functions without `_value` return, from a value |
| `geotini_canonical_value(value BLOB, to_precision := NULL, ...)` | BLOB, the canonical value |
| `geotini_to_value(s VARCHAR, decoder options...)` | BLOB, the value of a string |
| `geotini_from_value(value BLOB, decoder options...)` | VARCHAR, the string of a value |

The encoder options are `precision INTEGER := 5, z_precision INTEGER := -1, m_precision INTEGER := -1, checksum VARCHAR := 'none', favor VARCHAR := 'default'`, and the decoder options `checksum BOOLEAN := false, max_length BIGINT := 16777216, max_positions BIGINT := 1048576`. `SELECT * FROM duckdb_functions() WHERE categories = ['geotini']` lists them with a description and an example each.

`geotini_canonical` with `to_precision` NULL gives the canonical string at the string's own precisions and kind of check, so a string is canonical when it comes back. With a target, nothing but the geometry comes from the string. That's the one to use as a key for strings from elsewhere (SPEC.md section 16.5). PostgreSQL has it as two functions.

`geotini_decode_wkb` writes little-endian ISO WKB without an SRID, the bytes DuckDB's GEOMETRY holds, where PostgreSQL writes big-endian EWKB with an optional SRID. `geotini_error` isn't in PostgreSQL: it's for finding and sorting out bad strings in one query, since a refused string stops the query otherwise.

The GeoJSON encoder takes a geometry object: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` with holes, `MultiPolygon` and `GeometryCollection`, nested up to 32 deep, empties included, with optional Z and M. All positions in one geometry need the same number of values. A MultiPoint with an empty point in it has no GeoJSON form and gets `UNSUPPORTED_GEOMETRY` from WKB or GEOMETRY.

## Errors

A refused string or a bad input stops the query with an Invalid Input Error whose message is `geotini: `, the code and what it means:

```
Invalid Input Error: geotini: TRUNCATED: the string or value ends too early
```

The decode codes are the ones in SPEC.md section 14, the same in every implementation, `LIMIT_EXCEEDED` included. The encoders add the same ones as PostgreSQL: `INVALID_PRECISION`, `INVALID_OPTION`, `INVALID_COORDINATE`, `COORDINATE_TOO_LARGE`, `DIMENSION_MISMATCH`, `INVALID_GEOJSON`, `INVALID_WKB`, `INVALID_ARRAY`, `UNSUPPORTED_GEOMETRY`, and `TOO_DEEP` and `COUNT_TOO_LARGE` as in the spec. `NOT_A_BLOB` is this extension's, for a string where a binary value goes. To keep going past bad strings, use `geotini_try_decode` or filter with `geotini_error`.

## Exactness

Decoding is exact. A decoded number is the integer in the string divided by 10^precision, the same double the JavaScript package gives. In GeoJSON it's written the way JavaScript's `JSON.stringify` writes it, so the text is the same as the JavaScript package's and reads back as the same double. WKB, GEOMETRY and `DOUBLE[][]` carry the doubles themselves.

## Speed

Against what you'd write without the extension: the geotini Python package, with its compiled module, in a DuckDB Python UDF over Arrow, so DuckDB hands it a whole vector and the loop over the rows is in Python. Both read and write the same columns. Nanoseconds per position, the median of 7 rounds (`bench/bench.py`), on a Ryzen 7 5800X with Windows 11, DuckDB 2.0.1 and Python 3.12, one thread, at precision 6:

| Data | Query | Extension | Python UDF | Ratio |
|---|---|--:|--:|--:|
| 200,000 Points | encode GeoJSON | 306 | 2,426 | 7.9 |
| | decode to GeoJSON | 295 | 3,350 | 11.4 |
| | canonical | 268 | 565 | 2.1 |
| 50,000 Polygons, 5 to 12 positions | encode GeoJSON | 211 | 691 | 3.3 |
| | decode to GeoJSON | 217 | 1,484 | 6.8 |
| | canonical | 355 | 437 | 1.2 |
| 5,000 LineStrings, 200 positions | encode GeoJSON | 118 | 429 | 3.6 |
| | decode to GeoJSON | 147 | 806 | 5.5 |
| | canonical | 209 | 206 | 1.0 |

So encoding is 3.3 to 7.9 times as fast as the UDF, and decoding 5.5 to 11.4 times. `geotini_canonical` is about as fast either way on lines and polygons, because nearly all its time goes to the canonical encoder, which is the same Rust code in both. So the difference in the other rows comes from the Python loop around geotini and from Python's `json` module.

The UDF holds Python's lock, so it runs on one thread. The extension runs on as many as DuckDB gives the query, but DuckDB splits a table scan by row group, 122,880 rows, so the tables above are too small to show it. On 2,000,000 Points, the median of 5 rounds:

| Query | Extension, 1 thread | Extension, 16 threads | Python UDF, 16 threads |
|---|--:|--:|--:|
| encode GeoJSON | 333 | 37 | 2,597 |
| decode to GeoJSON | 318 | 40 | 3,594 |
| canonical | 307 | 43 | 615 |

So with 16 threads on 8 cores the extension is 9 times as fast as on one, and 70 to 89 times as fast as the UDF at encoding and decoding.
