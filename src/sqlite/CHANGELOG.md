# Changelog

## 0.1.0 (unreleased)

The first release of geotini for SQLite: a loadable extension built from the Rust crate in `src/rust`, with the SQL functions of the PostgreSQL extension. It reads and writes the geotini format, version 1, as SPEC.md has it in the release candidate.

- `geotini_encode` for GeoJSON text, `geotini_encode_wkb` for WKB and EWKB in either byte order, `geotini_encode_gpkg` for GeoPackage geometry blobs, `geotini_encode_spatialite` for SpatiaLite's own blobs, and `geotini_encode_line` for `[lat, lng(, z(, m))]` points as a JSON array. Options, positional and NULL for the default: `precision`, `z_precision`, `m_precision`, `checksum` (`'none'`, `'short'` or `'full'`) and `favor`.
- `geotini_decode` to GeoJSON text, `geotini_try_decode` (NULL for a refused string), `geotini_error` (the code a string is refused with, or NULL), `geotini_decode_line` to a JSON array of points, `geotini_decode_wkb` to little-endian ISO WKB, `geotini_decode_gpkg` to a GeoPackage blob with an SRS id, and `geotini_decode_spatialite` to a SpatiaLite blob with an SRID. Each takes `checksum`, `max_length` and `max_positions` (the limits of SPEC.md section 14; -1 is no limit).
- `geotini_canonical(s, to_precision, ...)`, the canonical string at the string's own settings when `to_precision` is NULL, or at a target.
- `geotini_version()`.
- Errors carry the geotini code: `geotini: TRUNCATED: the string ends too early`.
- Every function is deterministic, and innocuous on SQLite 3.31 and newer.
- Loads into SQLite 3.8.3 and newer: it calls SQLite only through the routines table the host passes, and only uses what 3.8.3 has. Also a static library, with `sqlite3_geotini_init` for `sqlite3_auto_extension`.
- WKB, and the WKB inside a GeoPackage blob, are read and written by the Rust crate's `wkb` module, the same code as the PostgreSQL and DuckDB extensions. So the three take the same WKB and refuse the rest with the same codes. WKB is encoded from its bytes and decoded to them without a geometry in between. The GeoPackage header and SpatiaLite's blobs stay in this extension, since only SQLite has them.
- GeoJSON out is written as JavaScript writes it. Plain geometry objects are read without a JSON tree, in 153 ns for a Point and 55 ns a position on long lines, against 382 ns and 129 ns for serde_json alone.

It passes every case in `vectors/` through SQL, through Python's `sqlite3` module and through the `sqlite3` shells of SQLite 3.8.3 and 3.54.1: the 1,703 canonical strings byte for byte from every input type, the 4,416 decoded strings byte for byte in every output type with their canonical strings, and the 3,270 refused strings with their codes, the cases with decoder options included. It was compared with the JavaScript package on 1,434 random geometries and 9,210 strings, damaged ones included, with random decoder options and targets, with no difference. Against SpatiaLite 5.1, 3,909 geometries go both ways through its blobs and its WKB and GeoPackage functions, and against GDAL 3.10, 4,194 geometries go both ways through GeoPackage files, all exactly.
