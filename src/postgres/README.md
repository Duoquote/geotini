<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for PostgreSQL

geotini encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. This folder has it for PostgreSQL, in two forms with the same SQL API:

- A native extension, `geotini`, written in Rust with [pgrx](https://github.com/pgcentralfoundation/pgrx) over the [Rust crate](../rust). It's the fast one. It runs on PostgreSQL 13 to 19.
- `plpgsql/geotini.sql`, the same functions in plain PL/pgSQL. It runs on PostgreSQL 12 and newer, including managed services that don't let you install extensions: Amazon RDS and Aurora, Google Cloud SQL, Azure Database for PostgreSQL, Supabase, Neon. You run one SQL file and that's it. I haven't tried it on each of those services, but it uses nothing beyond plain SQL and PL/pgSQL, which they all allow.

Both write the canonical string of SPEC.md section 16.4 byte for byte, the same one as the JavaScript package's `favor: 'size'`, and refuse the same broken strings with the same error codes (SPEC.md section 14). Both pass every case in [`vectors/`](../../vectors). Both also have the binary form, the same bits 8 to a byte in a `bytea`, through functions ending in `_value` ([below](#binary-values)). There's an optional PostGIS part for each, which adds `geotini_encode(geometry)` and `geotini_decode_geometry(text)`, and the same for values.

```sql
SELECT geotini.geotini_encode('{"type":"Point","coordinates":[13.40495,52.52001]}');
-- DZqSC6hPP

SELECT geotini.geotini_decode('TKxjLqBqz8AWAhCAYVzz5RyEHA');
-- {"type": "Polygon", "coordinates": [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]],
--   [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]]}
```

Both come with each release on GitHub, tagged `postgres-v<version>`: [0.1.1](https://github.com/Duoquote/geotini/releases/tag/postgres-v0.1.1) is the latest. The native extension is also on [PGXN](https://pgxn.org/dist/geotini/).

## Installing the native extension

There are three ways to install it, each below: a prebuilt package, `pgxn install`, or a build from this folder. There's also a Dockerfile, at the end of this section. Once the files are installed, each database that wants it runs:

```sql
CREATE EXTENSION geotini;
CREATE EXTENSION geotini_postgis;   -- optional, needs PostGIS
```

The extension is marked trusted, so a user with CREATE on the database can install it without being a superuser. Everything goes into the schema `geotini`.

From 0.1.1 on, each version ships an upgrade script from the one before it, such as `geotini--0.1.0--0.1.1.sql`, and PostgreSQL chains them. So after installing the new files, `ALTER EXTENSION geotini UPDATE` moves a database to the new version from any earlier one. Run the same for `geotini_postgis`. CI updates a database made with the last release's package this way and checks that it ends up with the same functions as a fresh install.

### Prebuilt packages

The [release](https://github.com/Duoquote/geotini/releases/tag/postgres-v0.1.1) has a tarball for each of PostgreSQL 13 to 19 on Linux x86_64 and arm64, named like `geotini-postgres-0.1.1-pg17-linux-x86_64.tar.gz`. They're built on Ubuntu 22.04, so they need glibc 2.35 or newer: Debian 12, Ubuntu 22.04 and anything newer. Each one is tested on Debian 12 and Ubuntu 24.04 with PostgreSQL and PostGIS from apt.postgresql.org. I haven't tried them on other distributions.

```sh
curl -LO https://github.com/Duoquote/geotini/releases/download/postgres-v0.1.1/geotini-postgres-0.1.1-pg17-linux-x86_64.tar.gz
tar -xzf geotini-postgres-0.1.1-pg17-linux-x86_64.tar.gz
sudo sh geotini-postgres-0.1.1-pg17-linux-x86_64/install.sh
```

`install.sh` copies `geotini.so` into `pg_config --pkglibdir` and the control and SQL files of both extensions into the `extension` folder under `pg_config --sharedir`. It looks for `pg_config` of the package's PostgreSQL version in `/usr/lib/postgresql/17/bin`, then `/usr/pgsql-17/bin`, then on `PATH`, and refuses one of another version. You can also give it the path: `sudo sh install.sh /path/to/pg_config`. `SHA256SUMS` in the release has the checksums.

### From PGXN

`pgxn install` downloads the source and builds it on your machine, so it needs Rust 1.96 or newer, `cargo-pgrx` 0.19.5, clang and the server headers for your PostgreSQL (`postgresql-server-dev-17` on Debian and Ubuntu):

```sh
cargo install cargo-pgrx --version 0.19.5 --locked
pgxn install --sudo -- geotini
```

It runs `make` as you and `make install` under sudo. `make install` only copies the files `make` built, so root doesn't need Rust. There's no `cargo pgrx init` step either: cargo-pgrx gets everything from `pg_config`. For a PostgreSQL other than the one on `PATH`, add `--pg_config /usr/lib/postgresql/17/bin/pg_config`.

### From source

The same as PGXN does, from a clone, with the same requirements. pgrx builds on Linux and macOS, not on Windows. We test on Linux only.

```sh
cargo install cargo-pgrx --version 0.19.5 --locked
cd src/postgres
make PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config
sudo make install PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config
```

`make` runs `cargo pgrx package` and adds `geotini_postgis`, whose SQL is `plpgsql/geotini_postgis.sql`. It leaves the files in `build/pg18/`, in the same paths they take on the server: `usr/lib/postgresql/18/lib/geotini.so`, and the control and SQL files of both extensions in `usr/share/postgresql/18/extension/`. pgrx generates `geotini--0.1.1.sql` from the Rust code, so it isn't in the repository. The upgrade scripts are in `pgrx/sql/` and `pgrx/postgis/`. `make install` copies them, `DESTDIR` works as usual, and `make uninstall` removes them. Run without `make` first, `make install` builds too, which is handy when PostgreSQL's folders are yours and you don't need sudo.

There's also a Dockerfile for an image with PostgreSQL, PostGIS and both extensions already created in the default database:

```sh
docker build -t geotini-postgis -f src/postgres/docker/Dockerfile .
docker build -t geotini-postgis:17 --build-arg PG_MAJOR=17 --build-arg POSTGIS=3.6 -f src/postgres/docker/Dockerfile .
docker run -e POSTGRES_PASSWORD=secret -p 5432:5432 geotini-postgis
```

It builds on the official `postgis/postgis` image, so it takes the same environment variables. For PostgreSQL 13 the newest of those images has PostGIS 3.5, so add `--build-arg POSTGIS=3.5` there.

## Installing the PL/pgSQL version

The files are `geotini.sql`, `geotini_postgis.sql` and `geotini_uninstall.sql` in `plpgsql/`, and each [release](https://github.com/Duoquote/geotini/releases/tag/postgres-v0.1.1) has them too.

```sh
psql -f src/postgres/plpgsql/geotini.sql
psql -f src/postgres/plpgsql/geotini_postgis.sql   # optional, after CREATE EXTENSION postgis
```

Or paste the files into the SQL editor of your provider's console. Each runs in one transaction. `geotini.sql` needs nothing but PL/pgSQL, which every PostgreSQL has, and the rights to create a schema. `geotini_postgis.sql` looks up the schema PostGIS is in and writes it into the functions, so they don't depend on `search_path`.

To upgrade, run the newer `geotini.sql` again; it replaces the functions. `geotini_uninstall.sql` removes everything. It stops without changing anything if a table, view or index of yours still uses a geotini function.

12 is the oldest version it supports for two reasons. The GeoJSON reader uses jsonpath, new in 12. And 12 is the first version that prints a float8 as the shortest decimal that reads back as the same double, which is how decoded numbers stay exact in jsonb.

The native extension and the PL/pgSQL version use the same schema and function names, so a database has one or the other. `geotini.sql` refuses to install over the extension. `SELECT geotini.geotini_version()` says which one you have, for example `0.1.1 native` or `0.1.1 plpgsql`.

## Usage

The functions live in the schema `geotini`. Either write `geotini.geotini_encode(...)` as below, or add the schema to your search path, for example `ALTER DATABASE mydb SET search_path = public, geotini`.

```sql
-- GeoJSON in, as jsonb or as text.
SELECT geotini.geotini_encode('{"type":"LineString","coordinates":[[13.4,52.5],[13.5,52.6]]}'::jsonb, 6);

-- A line as [lat, lng] rows, the order of Google's polyline format.
SELECT geotini.geotini_encode_line('{{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}');
-- JXO9tgHjZgAJOtsCSe-KJgFAo4
SELECT geotini.geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4');
-- {{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}

-- With PostGIS.
SELECT geotini.geotini_encode(geom, 6) FROM roads;
SELECT geotini.geotini_decode_geometry('U6-EgwypdYOSOLEubRTJXU');
```

`geotini_encode_line` and `geotini_decode_line` put latitude first, like polylines and unlike GeoJSON. Everything else uses GeoJSON's order, longitude first. The rows can have 2, 3 or 4 values: lat, lng, then Z and M.

Every encoder takes the same options after the input:

| Option | Default | Meaning |
|---|---|---|
| `precision` | 5 | Decimals kept, 0 to 15. 5 is about a metre, 6 about 10 cm, 7 about a centimetre. Rounding is half away from zero. |
| `z_precision`, `m_precision` | -1 | Decimals for Z and M. -1 means the same as `precision`. |
| `checksum` | `'none'` | `'full'` adds a CRC-32C in 6 more characters, `'short'` 12 bits of it in 2, so a damaged copy gets refused (SPEC.md section 12). `'false'` and `'true'` are the same as `'none'` and `'full'`, like JavaScript's `false` and `true`. |
| `favor` | `'default'` | `'size'` writes the canonical string. In the native extension the default is a faster encoder whose strings are about 1% longer, and `'speed'` faster still. The PL/pgSQL version has only the canonical encoder, so every setting writes the canonical string there. |

`precision` is a keyword in PostgreSQL, so it needs double quotes as a named argument:

```sql
SELECT geotini.geotini_encode(geom, "precision" => 7, m_precision => 0, checksum => 'full') FROM tracks;
```

The decoders take three options after the string: `checksum`, `max_length` and `max_positions`. `checksum => true` refuses a string that carries no check, with `CHECKSUM`. A check in the header can't protect itself, so if you write your strings with one, read them this way. `max_length` (default 16,777,216) and `max_positions` (default 1,048,576) are the limits of SPEC.md section 14: a string longer than that, or holding more, is refused with `LIMIT_EXCEEDED` before the work. `max_length` counts the UTF-8 bytes of the string, which are its characters when it's ASCII. A string with a character outside ASCII is `BAD_CHARACTER`, unless its UTF-8 bytes are over the limit: `'é'` at `max_length => 1` is `LIMIT_EXCEEDED`. Set them to what you expect from your own data. -1 means no limit in the native extension. The PL/pgSQL version has caps of its own, like the JavaScript package: with -1, or any larger `max_length`, it still refuses a string of more than 2^28 characters (268,435,456) and a value of more than 201,326,592 bytes (3 * 2^26, the same number of bits) with `LIMIT_EXCEEDED`. The native extension, like the Rust crate it's built on, has no such cap. `max_positions => -1` is no limit in both.

```sql
SELECT geotini.geotini_decode(s, checksum => true, max_positions => 10000) FROM inbox;
```

### Canonical strings

The same geometry can be written as more than one valid string: with other coding choices, at another precision, with or without a check. `geotini_canonical(s)` gives the canonical string for what `s` decodes to, at its own precisions and kind of check, so `s` is canonical when it returns `s`. Give it a target and it writes the canonical string at the settings you fix instead. That's the one to use as a key, for deduplicating or caching strings that came from somewhere else (SPEC.md section 16.5):

```sql
SELECT geotini.geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA');
-- TKxjLqBqz8ABYgECRc8-ULQIUA
SELECT DISTINCT geotini.geotini_canonical(s, to_precision => 6) FROM uploads;
```

The target options are `to_precision`, `to_z_precision`, `to_m_precision` and `to_checksum`, with the defaults of the encoders, and the decoder options work as above.

### Binary values

A `bytea` column can hold the same bits as the strings at 8 to a byte instead of 6 to a character: the binary form of SPEC.md section 23. A value takes about three quarters of the room of its string. A Point at precision 5 is 7 bytes where its string is 9 characters.

Every function has a twin ending in `_value` that writes or reads a value as `bytea` instead of a string, with the same options in the same order:

```sql
SELECT geotini.geotini_encode_value('{"type":"Point","coordinates":[13.40495,52.52001]}');
-- \x0d9a920ba84f3c
SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c');
-- {"type": "Point", "coordinates": [13.40495, 52.52001]}

-- From strings to values and back. Each one decodes its input first.
UPDATE trips SET path_b = geotini.geotini_to_value(path);
SELECT geotini.geotini_from_value(path_b) FROM trips;

-- With PostGIS.
SELECT geotini.geotini_encode_value(geom, 6) FROM roads;
SELECT geotini.geotini_decode_geometry_value(path_b) FROM trips;
```

Nothing in a value says it's one, so a string read as bytes would now and then decode to a geometry nobody wrote: the nine characters of the Point `CYlrU1wjl`, read as bytes, are a valid Polygon (SPEC.md section 23.7). So geotini keeps `text` and `bytea` apart:

- A `bytea` column, or anything cast to `bytea`, is a value. A `bytea` column given to a function without `_value` finds no function, since there's no implicit cast to `text`.
- Every function that reads a value also takes `text`, for quoted literals and untyped parameters, which PostgreSQL gives to the `text` function. It reads the text the way `bytea` reads its hex form, so `geotini_decode_value('\x0d9a920ba84f3c')` decodes those 7 bytes. Any other text is refused with `NOT_A_BLOB` (SQLSTATE `22023`): `geotini_decode_value('CYlrU1wjl')` is an error, not a Polygon. A `text` column given to a `_value` function is read the same way.
- A client that sends a value as an untyped parameter sends text, so send it in hex, or cast the parameter, `geotini_decode_value($1::bytea)`, when the driver sends raw bytes or `bytea`'s escape format. A parameter the driver types as `bytea`, or one of `PREPARE p(bytea)`, goes to the `bytea` function.

Before the `text` functions, a literal without `\x` went to `bytea`, whose escape format reads a literal's characters as bytes, and `geotini_decode_value('CYlrU1wjl')` returned that Polygon without an error. The tests check every function with literals, prepared statements, and `bytea` and `text` columns.

A value's check is its own, a CRC-32C over its bytes: `'full'` adds 4 bytes and `'short'` adds 2. `max_length` counts bytes for a value. `geotini_to_value` counts the characters of the string it reads, and nothing limits what a conversion writes. If values share a column with other bytes, write them with a check and read them with `checksum => true`.

`geotini_canonical_value(value, 6)` works as a key like `geotini_canonical(s, 6)`: two values are equal exactly when their strings are. They sort differently, since base64url's alphabet isn't in ASCII order, so `ORDER BY` a column of values and `ORDER BY` its strings give different orders.

The native extension goes through the Rust crate's functions for values, so it decodes them with the same code as strings. The PL/pgSQL version reads a value with `get_byte`, builds the value it writes as hex and turns it into `bytea` once at the end, and takes no value of more than 3 * 2^26 bytes, as many bits as its 2^28 characters.

### Storing geometries as geotini

A geotini string is a few bytes per position (see the numbers below), where GeoJSON text is 20 or more and a PostGIS geometry 16. For data you send somewhere else more often than you query it, a text column is enough:

```sql
CREATE TABLE trips (id bigint PRIMARY KEY, path text NOT NULL);
INSERT INTO trips VALUES (1, geotini.geotini_encode('{"type":"LineString","coordinates":[[13.4,52.5],[13.5,52.6]]}', 6));
```

Every function is `IMMUTABLE STRICT PARALLEL SAFE`, so it works in generated columns, expression indexes and parallel queries. A generated column keeps a geotini copy next to the geometry:

```sql
ALTER TABLE roads ADD COLUMN geom_g6 text
  GENERATED ALWAYS AS (geotini.geotini_encode(ST_Transform(geom, 4326), 6)) STORED;
```

Or fill one in a single pass:

```sql
UPDATE parcels SET outline = geotini.geotini_encode(geom, 6);
```

### Sending geometries to clients

The JavaScript package decodes the strings in the browser, and the Python, Rust, Go and Java ones on servers. In the test data below, a line takes about 2.8 bytes per position this way, against 23 as GeoJSON at the same precision:

```sql
SELECT json_agg(json_build_object('id', id, 'name', name, 'g', geotini.geotini_encode(geom, 6)))
FROM buildings WHERE ST_Intersects(geom, ST_MakeEnvelope(14.41, 50.08, 14.43, 50.09, 4326));
```

### PostGIS functions on decoded geometries

`geotini_decode_geometry` gives a regular geometry, so any `ST_` function works on it:

```sql
SELECT ST_Length(geotini.geotini_decode_geometry(path)::geography) FROM trips;
SELECT ST_Intersects(geotini.geotini_decode_geometry($1), geom) FROM zones;
```

## SRID

A geotini string has no SRID. `geotini_encode(geometry)` encodes the coordinates as they are and drops the SRID. If your data is in another system, transform it first, so the string holds longitude and latitude like every other geotini string: `geotini_encode(ST_Transform(geom, 4326), 6)`. Projected coordinates work too, they're just numbers, but pick the precision for their unit: precision 2 is a centimetre in metres.

`geotini_decode_geometry(s, srid)` sets the SRID you give it, 4326 when you don't. Pass 0 for none. `geotini_decode_wkb(s, srid)` writes EWKB with the SRID when it's above 0. In the native extension, WKB goes through the Rust crate's `wkb` module, the reader and writer the SQLite and DuckDB extensions use too, so all three take the same WKB and refuse the same with the same codes.

## Functions

| Function | Returns |
|---|---|
| `geotini_encode(geojson jsonb, options...)` | text |
| `geotini_encode(geojson text, options...)` | text |
| `geotini_encode_wkb(wkb bytea, options...)` | text: WKB or EWKB, either byte order, SRID dropped |
| `geotini_encode_line(points float8[], options...)` | text: `[lat, lng(, z(, m))]` rows |
| `geotini_decode(s text, decoder options...)` | jsonb, a GeoJSON geometry |
| `geotini_try_decode(s text, decoder options...)` | jsonb, or NULL when the string is refused |
| `geotini_decode_line(s text, decoder options...)` | float8[], `[lat, lng(, z(, m))]` rows; the string must be a LineString |
| `geotini_decode_wkb(s text, srid int default 0, decoder options...)` | bytea, big-endian EWKB |
| `geotini_canonical(s text, decoder options...)` | text, the canonical string at the string's own settings |
| `geotini_canonical(s text, to_precision int, to_z_precision int default -1, to_m_precision int default -1, to_checksum text default 'none', decoder options...)` | text, the canonical string at the target |
| `geotini_encode_value(geojson jsonb or text, options...)`, `geotini_encode_wkb_value`, `geotini_encode_line_value` | bytea, a binary value; the arguments of the functions without `_value` |
| `geotini_decode_value(value bytea, decoder options...)`, `geotini_try_decode_value`, `geotini_decode_line_value`, `geotini_decode_wkb_value(value bytea, srid int default 0, ...)` | what the functions without `_value` return, from a value |
| `geotini_canonical_value(value bytea, ...)`, `geotini_canonical_value(value bytea, to_precision int, ...)` | bytea, the canonical value, with the arguments of `geotini_canonical` |
| `geotini_to_value(s text, decoder options...)` | bytea, the value of a string |
| `geotini_from_value(value bytea, decoder options...)` | text, the string of a value |
| each function above that reads a value, with `value text` | the same, from text in `bytea`'s hex form; other text is `NOT_A_BLOB` |
| `geotini_version()` | text |
| `geotini_encode(geom geometry, options...)` | text (PostGIS part) |
| `geotini_decode_geometry(s text, srid int default 4326, decoder options...)` | geometry (PostGIS part) |
| `geotini_encode_value(geom geometry, options...)`, `geotini_decode_geometry_value(value bytea, srid int default 4326, ...)` | the same for values (PostGIS part) |

The encoder options are `"precision" int default 5, z_precision int default -1, m_precision int default -1, checksum text default 'none', favor text default 'default'`, and the decoder options `checksum boolean default false, max_length bigint default 16777216, max_positions bigint default 1048576`.

The GeoJSON encoders take a geometry object: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` with holes, `MultiPolygon` and `GeometryCollection`, nested up to 32 deep, empties included, with optional Z and M. A Feature isn't a geometry, so pass `feature -> 'geometry'`. All positions in one geometry need the same number of values. Curves, surfaces, TINs, triangles and XYM geometries have no GeoJSON form and get `UNSUPPORTED_GEOMETRY`, and so does a MultiPoint with an empty point in it.

## Errors

A string that breaks a rule of the format raises an error with SQLSTATE `22P02` (invalid_text_representation). Bad input to an encoder raises `22023` (invalid_parameter_value). The message is `geotini: ` and the code, the DETAIL is the code alone, and the HINT says what it means:

```
ERROR:  geotini: TRUNCATED
DETAIL:  TRUNCATED
HINT:  the string or value ends too early
```

The decode codes are the ones in SPEC.md section 14, the same in every implementation, `LIMIT_EXCEEDED` included. The encoders add their own: `INVALID_PRECISION`, `INVALID_OPTION`, `INVALID_COORDINATE` (NaN or infinite), `COORDINATE_TOO_LARGE` (past 2^50 after rounding), `DIMENSION_MISMATCH`, `INVALID_GEOJSON`, `INVALID_WKB`, `INVALID_ARRAY`, `UNSUPPORTED_GEOMETRY`, `NOT_A_BLOB` (text where a value goes that isn't in `bytea`'s hex form), and `TOO_DEEP` and `COUNT_TOO_LARGE` as in the spec. An option that isn't one of its values, for an encoder or a decoder, is `INVALID_PRECISION` or `INVALID_OPTION` with `22023`, before the input is looked at.

In PL/pgSQL, read the code with `GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL`. To skip bad strings in a query instead, use `geotini_try_decode`, which returns NULL for them.

## Exactness

Decoding is exact. A decoded number is the integer in the string divided by 10^precision, the same double the JavaScript package gives. In jsonb it's written as the shortest decimal that reads back as that double, so `(geotini_decode(s) -> 'coordinates' ->> 0)::float8` is the double itself. WKB and `float8[]` carry the doubles directly. The tests compare every decoded value bit for bit.

Encoding rounds `x * 10^precision`, computed in float8, half away from zero, as SPEC.md section 17 says. The PL/pgSQL version does the same multiply in float8, so even the half-way cases round the same way as in JavaScript.

## Speed

Microseconds per position, from `test/bench.sh` on PostgreSQL 18.7 and PostGIS 3.7, on a Ryzen 7 5800X in Docker (WSL2), one query at a time with parallel workers off. Each is the fastest of 7 runs over 20,000 points, 2,000 LineStrings of 200 positions and 1,000 Polygons of 100, all at precision 6. The native, PostGIS and `text::jsonb` rows are the median of three such sessions of `bench.sh`, with the native extension built from the format v1 crate; on more than half the cells the three were within 7% of each other, and on every cell within 16%. "geometry" means from or to a PostGIS geometry, through the PostGIS functions above; "jsonb" means from or to GeoJSON as jsonb.

| | Points | Lines | Polygons |
|---|--:|--:|--:|
| Encode, native, geometry | 0.38 | 0.036 | 0.046 |
| Encode, native, jsonb | 0.94 | 0.30 | 0.33 |
| Encode, PL/pgSQL, WKB | 57 | 27 | 33 |
| Encode, PL/pgSQL, jsonb | 57 | 25 | 27 |
| `ST_AsGeoJSON(geom, 6)` | 0.20 | 0.075 | 0.079 |
| Decode, native, geometry | 0.35 | 0.037 | 0.045 |
| Decode, native, jsonb | 1.13 | 0.40 | 0.41 |
| Decode, PL/pgSQL, WKB | 19 | 4.5 | 5.1 |
| Decode, PL/pgSQL, jsonb | 21 | 4.8 | 5.4 |
| `ST_GeomFromGeoJSON(text)` | 1.31 | 0.58 | 0.59 |
| `text::jsonb` of the GeoJSON | 0.62 | 0.27 | 0.30 |

So for lines and polygons, the native extension turns a geometry into geotini 1.7 to 2.1 times as fast as `ST_AsGeoJSON` writes GeoJSON, and reads it back 13 to 16 times as fast as `ST_GeomFromGeoJSON`. Single points are slower to encode than `ST_AsGeoJSON`, because each call has a fixed cost. The jsonb functions are slower than the geometry ones, since building and walking jsonb costs more than the encoding itself. A table of 1,000 such Polygons encodes in about 5 ms. Against the numbers from before format v1, the native rows moved by 7% or less either way, apart from decoding lines into geometries, which got 14% faster. That's inside the spread of the sessions, so the limits and checks v1 added don't show at this scale.

The PL/pgSQL rows were measured after the format change, on the same machine and data, without PostGIS in the timed query: "WKB" is `geotini_encode_wkb` of the stored EWKB and `geotini_decode_wkb`. Decoding is the fastest of 9 runs; encoding the fastest of 3 over the first 2,000 points, 100 lines and 50 polygons.

The PL/pgSQL version is a lot slower: on lines, about 25 microseconds per position to encode and 5 to decode, so 5 ms to encode a 200-position line. It has only the canonical encoder, which costs all six modes for every geometry and picks each block's Rice parameter by its exact bits. Before the format change it had JavaScript's faster default encoder too, at 8 to 10 microseconds per position; its old `'size'` setting took 31 on lines and 49 on polygons. Each geometry also costs about 20 microseconds on top, which is why single points are the slowest. Decoding takes as long as before on lines, and about 1.5 microseconds more per geometry for the limits and the checks of SPEC.md section 13, which shows on single points (9%). It's fine for encoding what a request returns, or for a backfill that runs once, but for millions of geometries on a managed service it may be quicker to encode in the application with one of the other packages.

Bytes per position stored, for the same data, with the strings `geotini_encode(g, 6)` writes (the default encoder) and their binary values. The strings came out the same as before format v1, to the digits shown:

| | geotini | geotini value | GeoJSON text | PostGIS EWKB |
|---|--:|--:|--:|--:|
| Points | 10.7 | 8.00 | 53.1 | 25.0 |
| Lines | 2.75 | 2.06 | 23.1 | 16.1 |
| Polygons | 3.68 | 2.76 | 23.3 | 16.2 |

Binary values against their strings, from the same `bench.sh`: each pair of queries takes turns 7 times and the fastest of each counts. This is the value's time over the string's, the median of three sessions on PostgreSQL 18.7:

| | Points | Lines | Polygons |
|---|--:|--:|--:|
| Encode, native, geometry | 0.91 | 0.97 | 0.98 |
| Decode, native, geometry | 0.97 | 0.95 | 0.63 |
| Decode, native, jsonb | 0.99 | 0.99 | 0.95 |
| Decode, PL/pgSQL, WKB | 0.89 | 0.89 | 0.85 |
| Decode, PL/pgSQL, jsonb | 0.88 | 0.90 | 0.85 |

The PL/pgSQL decoder gains the most, because turning base64url into bits is a real part of its work: a value skips the check of the alphabet and the base64 decoding, and reads its bytes with `get_byte`. That's 17.0, 4.06 and 4.22 microseconds per position into jsonb, against 19.3, 4.50 and 4.96 for the strings. The native extension spends most of its time building jsonb or the geometry, so values help it less. Polygons decoded to geometries took 0.63 to 0.64 of the time in all three sessions, and I haven't found out why; the jsonb rows don't show it.

Adding values changed little for strings in PL/pgSQL. In three sessions of paired runs against the version before, on the same data, lines and polygons decoded in 0.98 to 1.02 of the time, and the same code against itself moved 0.98 to 1.01. Points took 1.00 to 1.03, about half a microsecond, which is what a few more variables in the decoder cost each call. `geotini_to_value` and `geotini_from_value` take about as long as decoding to jsonb, since that's what they do first: 17.6 to 18.4 microseconds for a Point, 4.0 to 4.2 per position on lines.

## Tests

Everything runs in Docker; no local PostgreSQL is needed. The scripts in `test/`:

- `run-vectors.sh` runs every case in `vectors/` through the SQL API of whichever form is installed in the database `psql` connects to. Encodes go through jsonb, GeoJSON text, WKB and, for lines, `float8[]` rows, and must match byte for byte. Decodes are compared bit for bit as jsonb numbers, `float8[]` values and WKB bytes, and `geotini_canonical` must give each case's canonical string. Every invalid string must raise its code from `geotini_decode`, `geotini_decode_line`, `geotini_decode_wkb`, `geotini_canonical` and `geotini_to_value`, and give NULL from `geotini_try_decode`. A case's decoder options go to every decoder. The binary values go the same way through the `_value` functions: each case's `binary` field from every encoder, the value of each of the 4,416 decoded strings from `geotini_to_value`, decoded, turned back into its string and given its canonical value, the 38 cases of `binary-decode.json`, and the 5,930 values of `binary-invalid.json` with their codes from every function that reads a value.
- `limits.sql` checks the options of every function, the limits, `geotini_canonical` with a target, and decompression bombs: 1 MB strings whose count passes the bounds rule of SPEC.md section 15 and are refused right after it. Decoding one may grow the backend's peak memory by at most 64 MB, in 2, 3 and 4 dimensions. The PL/pgSQL version used to reserve rows for the whole count first, and peaked at 739 MB for such a string, 1,472 MB with Z and M. Now it's 13 to 17 MB. It checks the same for values of 1 MB, `max_length` in bytes, the conversions, that text where a value goes is read only in `bytea`'s hex form (literals, prepared statements, columns) and a `bytea` column given to a string function finds none, that `max_length` counts UTF-8 bytes, and that mixed dimensions are `DIMENSION_MISMATCH` in every encoder.
- `jsdiff.sh` compares the installed form with the JavaScript package through Node: `jsdiff.mjs` writes random geometries, their canonical strings and values, and the strings, their values and damaged copies of both with what both JavaScript codecs give for each, with random decoder options and targets. `jsdiff.sql` checks every one.
- `postgis.sql` checks round trips through PostGIS: exact geometries of every type come back byte-identical, empties keep their type, and 1,260 random geometries in 2, 3 and 4 dimensions decode to each ordinate rounded at its precision, Z and M included. Each also goes through a value, which must be the string's value at every setting.
- `differential.sh` installs the PL/pgSQL version as a second schema next to the native extension and compares the two on random geometries, damaged strings and damaged values. The canonical strings and values must match byte for byte. With `favor` `'default'` or `'speed'` each may write another string, as long as its canonical string is the same, and its value must be that string's value. Every decoder runs with random options.
- `plpgsql-docker.sh` runs the vectors, `limits.sql`, `jsdiff.sh` when Node is installed, and the PostGIS round trips when the image has PostGIS, on `postgres:12` to `postgres:19` or the images you give it.
- `pgrx-test.sh` builds the extension for each PostgreSQL version and runs the vectors, `limits.sql` and the PostGIS round trips.
- `upgrade.sh 0.1.0 18` installs that release's package for PostgreSQL 18, creates both extensions at 0.1.0, installs this checkout over it and runs `ALTER EXTENSION ... UPDATE`. The functions, their comments and the members of both extensions must then be the same as in a fresh install, rows written with 0.1.0 must read the same, and the vectors, `limits.sql` and the PostGIS round trips run again.
- `bench.sh` gives the numbers above.

`docker/dev.Dockerfile` is an image with PostgreSQL 13 to 19, PostGIS and cargo-pgrx set up for each:

```sh
docker build -t geotini-pgrx-dev -f src/postgres/docker/dev.Dockerfile src/postgres/docker
docker run --rm -v "$PWD:/repo" geotini-pgrx-dev sh -c 'cd /repo/src/postgres/pgrx && cargo pgrx test pg18'
docker run --rm -v "$PWD:/repo" -e PG_VERSIONS="15 18" geotini-pgrx-dev sh /repo/src/postgres/test/pgrx-test.sh
sh src/postgres/test/plpgsql-docker.sh
```

CI (`.github/workflows/postgres.yml`) runs the `#[pg_test]`s, the vectors, `limits.sql` and the PostGIS round trips for the extension on PostgreSQL 13 to 19, and the differential test, the comparison with JavaScript and `upgrade.sh` on 18. The PL/pgSQL version runs on 12 to 19 and three PostGIS images, with `limits.sql` and the comparison with JavaScript on each.

## License

MIT, like the rest of the repository.
