# Changelog

## 0.1.0 (unreleased)

The first release of geotini for DuckDB: a native extension built from the Rust crate in `src/rust` on DuckDB's C API v2 with `duckdb-neo`, for DuckDB 2.0.1, with the SQL functions of the PostgreSQL extension. It reads and writes the geotini format, version 1, as SPEC.md has it in the release candidate.

- Vectorized scalar functions with named options: `geotini_encode` for GeoJSON text and for `GEOMETRY`, `geotini_encode_wkb` for WKB and EWKB in either byte order, and `geotini_encode_line` for `DOUBLE[][]` points in `[lat, lng(, z(, m))]` order. Options: `precision`, `z_precision`, `m_precision`, `checksum` (`'none'`, `'short'` or `'full'`) and `favor`.
- `geotini_decode` to GeoJSON text, `geotini_try_decode` (NULL for a refused string), `geotini_error` (the code a string is refused with, or NULL), `geotini_decode_line` to `DOUBLE[][]`, `geotini_decode_wkb` to little-endian ISO WKB, and `geotini_decode_geometry` to `GEOMETRY`. Each takes `checksum`, `max_length` and `max_positions` (the limits of SPEC.md section 14; -1 is no limit).
- `geotini_canonical(s, to_precision := NULL, ...)`, the canonical string at the string's own settings, or at a target.
- `read_geotini(path)` for a file of strings, one a line.
- `geotini_version()`, and a description and an example for every function in `duckdb_functions()`.
- Errors are Invalid Input Errors that carry the geotini code: `geotini: TRUNCATED: the string ends too early`.
- WKB and GEOMETRY are read and written by the Rust crate's `wkb` module, the same code as the PostgreSQL and SQLite extensions, so the three take the same WKB and refuse the rest with the same codes. It goes between WKB and strings without a geometry in between: on one thread, `geotini_encode_wkb` takes 0.79 to 0.91 of the time it took when the extension had its own WKB code, and `geotini_decode_wkb` 0.61 to 0.84, on Points, small polygons and 200 point lines. The GeoJSON code is one file with the SQLite extension's (`src/sqlite/src/geo.rs`), where it used to be a copy that CI compared.
- `scripts/build.py` builds `geotini.duckdb_extension` with its metadata footer. It loads into DuckDB 2.0.1 only; README.md has the version policy.

It passes every case in `vectors/` through SQL on whole tables and one statement at a time: the 1,703 canonical strings byte for byte from GeoJSON, WKB, GEOMETRY and `DOUBLE[][]`, the 4,416 decoded strings in every output type with their canonical strings, and the 3,270 refused strings with their codes, the cases with decoder options included. It was compared with the JavaScript package on 1,434 random geometries and 9,210 strings, damaged ones included, with random decoder options and targets, with no difference. With the spatial extension loaded, the 4,415 geometries GEOMETRY can hold go both ways through spatial's own functions exactly. On one thread it encodes GeoJSON 3.3 to 7.9 times and decodes it 5.5 to 11.4 times as fast as the geotini Python package in a DuckDB Arrow UDF.

DuckDB's GEOMETRY holds collections nested at most 15 deep, so `geotini_decode_geometry` fails with DuckDB's Conversion Error for a string nested deeper, up to the format's 32; `geotini_decode` and `geotini_decode_wkb` still give it.
