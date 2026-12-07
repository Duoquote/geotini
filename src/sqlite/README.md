<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for SQLite

geotini encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. This folder is a loadable SQLite extension for it, built from the [Rust crate](../rust), with the same functions as the [PostgreSQL extension](../postgres): the same names, the same options in the same order, and the same error codes. It also reads and writes the geometry blobs of GeoPackage and SpatiaLite, the two places SQLite databases usually keep geometries.

```sql
.load ./geotini
SELECT geotini_encode('{"type":"Point","coordinates":[13.40495,52.52001]}');
-- DZqSC6hPP
SELECT geotini_decode('TKxjLqBqz8AWAhCAYVzz5RyEHA');
-- {"type":"Polygon","coordinates":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}
```

It writes the canonical string of SPEC.md section 16.4 byte for byte, refuses the same broken strings with the same codes as every other implementation, and passes every case in [`vectors/`](../../vectors). It loads into any SQLite from 3.8.3 (2014) on. CI runs it on 3.8.3, 3.37.2 and 3.54.1, the latest release.

Builds for Linux, macOS and Windows on x86_64 and arm64 are on GitHub Releases (below), or you build it yourself.

## Downloading

Each release has one archive per platform under its tag `sqlite-v<version>`. For 0.1.0 that's https://github.com/Duoquote/geotini/releases/tag/sqlite-v0.1.0:

- `geotini-sqlite-0.1.0-linux-x86_64.tar.gz` and `geotini-sqlite-0.1.0-linux-arm64.tar.gz`
- `geotini-sqlite-0.1.0-macos-x86_64.tar.gz` and `geotini-sqlite-0.1.0-macos-arm64.tar.gz`
- `geotini-sqlite-0.1.0-windows-x64.zip` and `geotini-sqlite-0.1.0-windows-arm64.zip`

An archive has the extension, `geotini.so`, `geotini.dylib` or `geotini.dll`, with `LICENSE` and this README. Unpack it and load it as below:

```sh
tar xzf geotini-sqlite-0.1.0-linux-x86_64.tar.gz
cd geotini-sqlite-0.1.0-linux-x86_64
sqlite3 :memory: '.load ./geotini' 'SELECT geotini_version();'
```

The Linux builds are made in the manylinux2014 container (CentOS 7), so they need glibc 2.17 or newer. The macOS ones need macOS 10.13 on Intel and 11 on Apple silicon. The Windows DLLs have the C runtime linked in, so they need nothing besides Windows. `SHA256SUMS` in the release has the checksums.

## Building

You need Rust 1.88 or newer. From this folder:

```sh
cargo build --release
```

That gives the extension and a static library in `target/release`:

| Platform | Extension | Static library |
|---|---|---|
| Linux | `libgeotini_sqlite.so` | `libgeotini_sqlite.a` |
| macOS | `libgeotini_sqlite.dylib` | `libgeotini_sqlite.a` |
| Windows | `geotini_sqlite.dll` | `geotini_sqlite.lib` |

The CI artifacts have the extension renamed to `geotini.so`, `geotini.dylib` or `geotini.dll`. Either name loads: SQLite works out the entry point from the file name, and the library has both `sqlite3_geotini_init` and `sqlite3_geotinisqlite_init`. On Windows x64 the DLL is about 450 KB.

## Loading it

In the `sqlite3` shell, without the file extension, so the same line works everywhere:

```
.load ./geotini
```

From Python:

```python
import sqlite3

db = sqlite3.connect('places.db')
db.enable_load_extension(True)
db.load_extension('./geotini')
db.enable_load_extension(False)
```

Python's `sqlite3` module can only do this when Python was built with `--enable-loadable-sqlite-extensions`. The python.org builds for Windows and the Pythons of Linux distributions are. Some macOS builds aren't, and `enable_load_extension` is missing there; the `sqlite3` shell works instead.

The extension never calls a SQLite library directly. It calls SQLite through the table of functions the host hands to the entry point, and only uses functions SQLite 3.8.3 already had, so it doesn't matter which SQLite the program uses or how it's linked. Every function is registered as deterministic, and as innocuous on SQLite 3.31 and newer, so they work in indexes, generated columns, `CHECK` constraints and views, also with `trusted_schema` off.

### Linking it into a program

For a program that has SQLite built in, link the static library and register the entry point before opening a database:

```c
int sqlite3_geotini_init(sqlite3 *db, char **err, const sqlite3_api_routines *api);

sqlite3_auto_extension((void (*)(void))sqlite3_geotini_init);
```

`test/static.c` does exactly that with the amalgamation:

```sh
cc test/static.c sqlite3.c target/release/libgeotini_sqlite.a -lpthread -ldl -lm
```

SQLite must be built with extension loading in, which is the default (not with `SQLITE_OMIT_LOAD_EXTENSION`). On Windows, the static library needs the libraries [libgeotini lists](../c/README.md#building), and the DLL C runtime. There's no amalgamation-style C source of the extension: the codec is the Rust crate, so a program links the library instead.

## Usage

```sql
-- GeoJSON text in. json_extract gives a geometry out of a Feature.
SELECT geotini_encode(json_extract(feature, '$.geometry'), 6) FROM features;

-- A line as [lat, lng] points, the order of Google's polyline format.
SELECT geotini_encode_line('[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]');
-- JXO9tgHjZgAJOtsCSe-KJgFAo4
SELECT geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4');
-- [[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]

-- GeoJSON out, inside other JSON: json() marks it as JSON, not a string.
SELECT json_object('type', 'Feature', 'geometry', json(geotini_decode(g)), 'properties', json_object('id', id))
FROM trips;
```

`geotini_encode_line` and `geotini_decode_line` put latitude first, like polylines and unlike GeoJSON. Everything else uses GeoJSON's order, longitude first. Points have 2, 3 or 4 values: lat, lng, then Z and M.

The options are the PostgreSQL extension's, in the same order. SQLite has no named arguments, so they're positional, and a NULL option means its default. That way you can skip one: `geotini_encode(g, 6, NULL, NULL, 'full')`. A NULL geometry or string gives NULL.

Every encoder takes these after its input:

| Option | Default | Meaning |
|---|---|---|
| `precision` | 5 | Decimals kept, 0 to 15. 5 is about a metre, 6 about 10 cm, 7 about a centimetre. Rounding is half away from zero. |
| `z_precision`, `m_precision` | -1 | Decimals for Z and M. -1 means the same as `precision`. |
| `checksum` | `'none'` | `'full'` adds a CRC-32C in 6 more characters, `'short'` 12 bits of it in 2, so a damaged copy gets refused (SPEC.md section 12). `'false'` and `'true'` are the same as `'none'` and `'full'`, and so are SQL's `FALSE` and `TRUE`. |
| `favor` | `'default'` | `'size'` writes the canonical string. The default is a faster encoder whose strings are about 1% longer, and `'speed'` faster still. |

The decoders take three options after the string: `checksum`, `max_length` and `max_positions`. `checksum` true (1) refuses a string that carries no check, with `CHECKSUM`. A check in the header can't protect itself, so if you write your strings with one, read them this way. `max_length` (default 16,777,216) and `max_positions` (default 1,048,576) are the limits of SPEC.md section 14: a string longer than that, or holding more, is refused with `LIMIT_EXCEEDED` before the work. `max_length` counts bytes, the UTF-8 bytes of a string: the characters of a valid string are all ASCII, one byte each, and `é` counts 2. Set them to what you expect from your own data. -1 means no limit.

```sql
SELECT geotini_decode(s, TRUE, NULL, 10000) FROM inbox;
```

### Canonical strings

`geotini_canonical(s)` gives the canonical string for what `s` decodes to, at its own precisions and kind of check, so `s` is canonical when it returns `s`. Give it a target and it writes the canonical string at the settings you fix instead. That's the one to use as a key, for deduplicating or caching strings that came from somewhere else (SPEC.md section 16.5):

```sql
SELECT geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA');
-- TKxjLqBqz8ABYgECRc8-ULQIUA
SELECT DISTINCT geotini_canonical(s, 6) FROM uploads;
CREATE UNIQUE INDEX uploads_shape ON uploads (geotini_canonical(s, 6));
```

The arguments are `s`, then the target `to_precision`, `to_z_precision`, `to_m_precision` and `to_checksum`, then the decoder options. With `to_precision` NULL it's the string's own settings, so `geotini_canonical(s, NULL, NULL, NULL, NULL, TRUE)` checks the string's own check and gives its canonical string.

### Bad strings

SQLite's SQL can't catch an error, so besides `geotini_try_decode`, which gives NULL for a string it refuses, there's `geotini_error`, which gives the code a string would be refused with, or NULL when it decodes. Both take the decoder options:

```sql
SELECT geotini_error(s), count(*) FROM inbox GROUP BY 1;
DELETE FROM inbox WHERE geotini_error(s, TRUE) IS NOT NULL;
```

## Binary values

A column of BLOBs can hold the same bits as the strings at 8 to a byte instead of 6 to a character: the binary form of SPEC.md section 23. A value takes about three quarters of the room of its string. A Point at precision 5 is 7 bytes where its string is 9 characters.

Every function above has a twin ending in `_value` that writes or reads a value instead of a string, with the same options in the same order:

```sql
SELECT hex(geotini_encode_value('{"type":"Point","coordinates":[13.40495,52.52001]}'));
-- 0D9A920BA84F3C
SELECT geotini_decode_value(X'0d9a920ba84f3c');
-- {"type":"Point","coordinates":[13.40495,52.52001]}

-- From strings to values and back. Each one decodes its input first.
UPDATE trips SET g_value = geotini_to_value(g);
SELECT geotini_from_value(g_value) FROM trips;
```

The value is always a BLOB. SQLite lets a column hold any type, and nothing in a value says it's one, so a string passed by mistake would be read as bytes, and now and then its characters make a valid value for a geometry nobody wrote. So every function that takes a value refuses TEXT (and numbers) with `NOT_A_BLOB` before it looks at anything else:

```sql
SELECT geotini_decode_value('DZqSC6hPP');
-- geotini: NOT_A_BLOB: a binary value must be a BLOB: TEXT is a geotini string, for the functions without _value
```

It works the other way too. A value's bytes read as characters can be a valid string of another geometry: the bytes `43 59 6c 72 55 31 77 6a 6c` are a Polygon as a value and the Point `CYlrU1wjl` as a string. So every function that takes a geotini string refuses a BLOB with `NOT_TEXT`, and `geotini_to_value` can't pack a value a second time:

```sql
SELECT geotini_decode(X'43596c725531776a6c');
-- geotini: NOT_TEXT: a geotini string must not be a BLOB: a BLOB is a binary value, for the functions with _value
```

A number is still read as its text, because a column without TEXT affinity stores a string of digits as a number. GeoJSON and points can come as TEXT or as a BLOB of UTF-8, as `readfile()` gives them.

A value's check is its own, a CRC-32C over its bytes: `'full'` adds 4 bytes and `'short'` adds 2. `max_length` counts bytes for a value. If values share a column with other blobs, write them with a check and read them with `checksum` true.

`geotini_canonical_value(value, 6)` works as a key like `geotini_canonical(s, 6)`: two values are equal exactly when their strings are. They sort differently, since base64url's alphabet isn't in ASCII order, so `ORDER BY` a column of values and `ORDER BY` its strings give different orders.

## GeoPackage

A GeoPackage keeps each geometry as a blob: a short header with the SRS id and an envelope, then the geometry as WKB. `geotini_encode_gpkg(blob, ...)` reads one, and `geotini_decode_gpkg(s, srs_id, ...)` writes one, with SRS id 4326 when it's NULL or left out:

```sql
SELECT fid, geotini_encode_gpkg(geom, 6) FROM buildings;
INSERT INTO buildings (geom, name) VALUES (geotini_decode_gpkg('U6-EgwypdYOSOLEubRTJXU', 4326), 'Old Town');
```

The header is the one GDAL writes: little-endian, no envelope for a Point, an XY envelope for a 2D geometry and an XYZ one with Z, and the empty flag for an empty geometry. The WKB is little-endian ISO WKB, with Z and M, from the same reader and writer as `geotini_encode_wkb` and `geotini_decode_wkb`: the Rust crate's `wkb` module, which the PostgreSQL and DuckDB extensions use too. Reading, every envelope is skipped and the geometry comes from the WKB alone. A blob of the extended kind, an extension's own geometry, is `UNSUPPORTED_GEOMETRY`.

`test/interop.py` checks this against GDAL 3.10: it writes the vectors' geometries into GeoPackage layers with `geotini_decode_gpkg`, copies them with `ogr2ogr`, so GDAL reads every blob and writes its own, and reads those back. All 4,194 of them come back exactly, Z included. The layers in that test have no spatial index. A layer with one has R-tree triggers that call `ST_IsEmpty`, `ST_MinX` and other functions GDAL defines in its own connections, so plain SQLite can't write to it. I haven't found a way around that other than writing first and letting GDAL add the index, or writing through SpatiaLite, which has those functions.

## SpatiaLite

SpatiaLite's geometry columns hold blobs in its own format, not WKB. Two functions read and write those blobs directly:

```sql
SELECT geotini_encode_spatialite(geometry, 6) FROM roads;
UPDATE roads SET geometry = geotini_decode_spatialite(g6, 4326);
```

`geotini_decode_spatialite(s, srid, ...)` sets the SRID you give, 4326 when you don't. The rest works through SpatiaLite's own WKB functions, which need SpatiaLite loaded:

```sql
SELECT geotini_encode_wkb(AsBinary(geometry), 6) FROM roads;            -- 2D only
SELECT geotini_encode_wkb(unhex(AsEWKB(geometry)), 6) FROM roads;       -- Z and M too
SELECT GeomFromWKB(geotini_decode_wkb(g6), 4326) FROM trips;
SELECT GeomFromGPB(geotini_decode_gpkg(g6)) FROM trips;
```

`AsBinary` writes 2D WKB, so it drops Z and M; `AsEWKB` keeps them, as hex text (`unhex` is in SQLite 3.41 and newer). For the way in, use `GeomFromWKB`: `geotini_decode_wkb` writes ISO WKB, and SpatiaLite 5.1's `GeomFromEWKB` crashed the process on some of those strings when I tried it.

SpatiaLite has no empty geometries and no collections inside collections, so `geotini_decode_spatialite` refuses those with `UNSUPPORTED_GEOMETRY`, as it does a collection holding a multi-geometry. Reading, SpatiaLite's compressed classes (from `CompressGeometry`) are refused the same way, since they store float deltas, not the doubles; pass them through `UncompressGeometry` first. TinyPoint blobs are read.

`test/interop.py` checks all of this against SpatiaLite 5.1 with the 3,909 decode vectors it can hold: SpatiaLite reads geotini's blobs with the right point count and SRID, writes them out again through `AsBinary`, `AsEWKB` and `AsGPB` as the same geometry, and its own blobs from `GeomFromWKB` and `GeomFromGPB` encode to the same canonical strings.

## Functions

| Function | Returns |
|---|---|
| `geotini_encode(geojson, options...)` | text |
| `geotini_encode_wkb(wkb, options...)` | text: WKB or EWKB, either byte order, SRID dropped |
| `geotini_encode_gpkg(blob, options...)` | text: a GeoPackage geometry blob |
| `geotini_encode_spatialite(blob, options...)` | text: a SpatiaLite geometry blob |
| `geotini_encode_line(points, options...)` | text: points as a JSON array of `[lat, lng(, z(, m))]` |
| `geotini_decode(s, decoder options...)` | text, a GeoJSON geometry |
| `geotini_try_decode(s, decoder options...)` | text, or NULL when the string is refused |
| `geotini_error(s, decoder options...)` | text, the code, or NULL when the string decodes |
| `geotini_decode_line(s, decoder options...)` | text, a JSON array of `[lat, lng(, z(, m))]`; the string must be a LineString |
| `geotini_decode_wkb(s, decoder options...)` | blob, little-endian ISO WKB |
| `geotini_decode_gpkg(s, srs_id, decoder options...)` | blob, a GeoPackage geometry blob |
| `geotini_decode_spatialite(s, srid, decoder options...)` | blob, a SpatiaLite geometry blob |
| `geotini_canonical(s, to_precision, to_z_precision, to_m_precision, to_checksum, decoder options...)` | text |
| `geotini_version()` | text |
| `geotini_encode_value`, `geotini_encode_wkb_value`, `geotini_encode_gpkg_value`, `geotini_encode_spatialite_value`, `geotini_encode_line_value` | blob, a binary value; the arguments of the functions without `_value` |
| `geotini_decode_value`, `geotini_try_decode_value`, `geotini_error_value`, `geotini_decode_line_value`, `geotini_decode_wkb_value`, `geotini_decode_gpkg_value`, `geotini_decode_spatialite_value` | what the functions without `_value` return, from a value, which must be a blob |
| `geotini_canonical_value(value, to_precision, ..., decoder options...)` | blob, the canonical value |
| `geotini_to_value(s, decoder options...)` | blob, the value of a string |
| `geotini_from_value(value, decoder options...)` | text, the string of a value |

The options are `precision, z_precision, m_precision, checksum, favor` for the encoders, and `checksum, max_length, max_positions` for the decoders, each optional from the right.

The GeoJSON encoders take a geometry object: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` with holes, `MultiPolygon` and `GeometryCollection`, nested up to 32 deep, empties included, with optional Z and M. All positions in one geometry need the same number of values. The WKB readers take the same: curves, surfaces, TINs, triangles and XYM have no GeoJSON form and get `UNSUPPORTED_GEOMETRY`, and so does a MultiPoint with an empty point in it.

Two things differ from PostgreSQL. `geotini_decode_wkb` has no SRID argument and writes little-endian ISO WKB, the kind GeoPackage, GDAL and DuckDB use, where PostgreSQL writes big-endian EWKB; use `geotini_decode_gpkg` or `geotini_decode_spatialite` for a blob with an SRID. And `geotini_canonical` is one function, with a NULL `to_precision` for the string's own settings, where PostgreSQL has two.

## Errors

An error's message is `geotini: ` and the code, then what it means:

```
geotini: TRUNCATED: the string or value ends too early
```

The decode codes are the ones in SPEC.md section 14, the same in every implementation, `LIMIT_EXCEEDED` included. The encoders add their own, as in PostgreSQL: `INVALID_PRECISION`, `INVALID_OPTION`, `INVALID_COORDINATE` (NaN or infinite), `COORDINATE_TOO_LARGE` (past 2^50 after rounding), `DIMENSION_MISMATCH`, `INVALID_GEOJSON`, `INVALID_WKB`, `INVALID_ARRAY`, `UNSUPPORTED_GEOMETRY`, and `TOO_DEEP` and `COUNT_TOO_LARGE` as in the spec. Four are this extension's: `INVALID_GPKG`, `INVALID_SPATIALITE`, `NOT_A_BLOB` for TEXT or a number where a binary value goes, and `NOT_TEXT` for a BLOB where a geotini string goes. An option that isn't one of its values is `INVALID_PRECISION` or `INVALID_OPTION`, before the input is looked at. A geotini string that isn't UTF-8 counts its bytes against `max_length` and is then `BAD_CHARACTER`, like any other wrong character.

## Exactness

Decoding is exact. A decoded number is the integer in the string divided by 10^precision, the same double the JavaScript package gives. In GeoJSON it's written the way JavaScript's `JSON.stringify` writes it, the shortest text that reads back as the same double, so the text is the same as the JavaScript package's. WKB and the GeoPackage and SpatiaLite blobs carry the doubles themselves. Input JSON numbers are read to the nearest double, as `JSON.parse` does.

## Tests

`test/run.py` runs every case in `vectors/` through SQL. It builds a database of cases first, with what each function must return made in Python from the vectors: GeoJSON text with the numbers as JavaScript writes them, little-endian ISO WKB, and GeoPackage and SpatiaLite blobs. The checks are then plain SQL, so the same ones run through Python's `sqlite3` module and through any `sqlite3` shell:

```sh
python test/run.py --ext target/release/geotini_sqlite
python test/run.py --ext target/release/geotini_sqlite --cli sqlite3
python test/run.py --ext target/release/geotini_sqlite --jsdiff 1500 --seed 7
```

- Encoding: the 1,703 canonical strings byte for byte, from GeoJSON, WKB, GeoPackage and SpatiaLite blobs and, for lines, JSON points. The default and `'speed'` encoders must give strings whose canonical string is the same.
- Decoding: the 4,416 strings to GeoJSON text, WKB, GeoPackage and SpatiaLite blobs and lines, compared byte for byte, and their canonical strings. A case's decoder options go to every decoder.
- The 3,290 invalid strings must give their code from `geotini_error` and NULL from `geotini_try_decode`. Through Python, each must also raise its code from every decoder and from `geotini_canonical`, one statement at a time, and so must the options and NULL handling cases at the end of the file.
- Binary values: every case's value from the vectors' `binary` fields, written by each `_value` encoder, decoded by each `_value` decoder, converted both ways and given its canonical value, the cases of `binary-decode.json` with their options and, for six of them, the canonical string and value at a target, and the 5,980 values of `binary-invalid.json` with their codes. Through Python, TEXT and numbers where a value goes must raise `NOT_A_BLOB`, and a BLOB where a string goes `NOT_TEXT`.
- `--jsdiff N` runs `test/jsdiff.mjs` with Node: N random geometries, their canonical strings and values, the JavaScript default encoder's strings, the values of those strings, and damaged copies of each with random decoder options, compared with what the JavaScript package gives for each, `geotini_canonical` at a random target included.

`test/linux.sh` runs what needs Linux: the vectors through SQLite 3.8.3 and the latest release, each built from the amalgamation with its shell, the static library linked into `test/static.c`, and `test/interop.py` against SpatiaLite and GDAL when they're installed. `cargo test` runs the unit tests, among them one that checks the fast GeoJSON reader against serde_json on every geometry of the vectors.

CI (`.github/workflows/sqlite.yml`) runs `run.py` on Linux, macOS and Windows, x86_64 and arm64, through the latest `sqlite3` shell and through Python with 1,500 random geometries, `test/linux.sh` on Ubuntu 24.04, and the vectors through Ubuntu 22.04's Python, whose SQLite is 3.37.2.

## License

MIT, like the rest of the repository.
