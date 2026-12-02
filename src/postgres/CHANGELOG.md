# Changelog

## 0.1.0 (unreleased)

The first release of geotini for PostgreSQL, in two forms with the same SQL API in the schema `geotini`: the native extension `geotini`, written in Rust with pgrx 0.20.1 over the Rust crate, for PostgreSQL 15 to 19, and `plpgsql/geotini.sql`, plain PL/pgSQL for PostgreSQL 12 and newer, managed services included. Both read and write the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0).

- `geotini_encode` for GeoJSON as jsonb or text, `geotini_encode_wkb` for WKB and EWKB in either byte order, and `geotini_encode_line` for `[lat, lng(, z(, m))]` rows in a `float8[]`. Options: `precision`, `z_precision`, `m_precision`, `checksum` and `favor`.
- `geotini_decode` to jsonb, `geotini_try_decode` (NULL for an invalid string), `geotini_decode_line` to `float8[]` rows and `geotini_decode_wkb` to big-endian EWKB with an optional SRID.
- The PostGIS part, the extension `geotini_postgis` or `plpgsql/geotini_postgis.sql` (one file for both): `geotini_encode(geometry, ...)` and `geotini_decode_geometry(text, srid default 4326)`, over WKB, so Z and M are kept.
- Errors with SQLSTATE `22P02` for invalid strings and `22023` for bad encoder input, the geotini code in the message and DETAIL, and its meaning in the HINT.
- Every function is `IMMUTABLE STRICT PARALLEL SAFE`.
- `geotini_version()` says which form is installed.

Both forms pass every case in `vectors/`, through every input and output type: the 1,780 encoder strings byte for byte, the 1,710 decoded values bit for bit, and the 1,721 refused strings with their codes. The native extension passes on PostgreSQL 15, 16, 17, 18 and 19, the PL/pgSQL version on 12 to 19. The PL/pgSQL encoder is a port of the normative JavaScript encoder, so its strings are the same for the default, `'size'` and `'speed'` settings. PostGIS round trips pass for the native extension with PostGIS 3.7 on PostgreSQL 15 to 19, and for the PL/pgSQL version with PostGIS 3.7 on 18 and 3.5 on 12: 14 exact geometries come back byte-identical, 9 empties keep their type, and 1,260 random ones of every type in 2, 3 and 4 dimensions decode to each ordinate rounded at its precision. Before release, the two forms were also compared on 3,810 random geometries and 45,720 damaged strings, with no difference.
