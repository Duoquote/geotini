# geotini for PostgreSQL

geotini encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. This folder has it for PostgreSQL, in two forms with the same SQL API:

- A native extension, `geotini`, written in Rust with [pgrx](https://github.com/pgcentralfoundation/pgrx) over the [Rust crate](../rust). It's the fast one. It runs on PostgreSQL 15 to 19.
- `plpgsql/geotini.sql`, the same functions in plain PL/pgSQL. It runs on PostgreSQL 12 and newer, including managed services that don't let you install extensions: Amazon RDS and Aurora, Google Cloud SQL, Azure Database for PostgreSQL, Supabase, Neon. You run one SQL file and that's it. I haven't tried it on each of those services, but it uses nothing beyond plain SQL and PL/pgSQL, which they all allow.

Both write the same strings as the JavaScript package, byte for byte, for every encoder setting, and refuse the same broken strings with the same error codes (SPEC.md section 14). Both pass every case in [`vectors/`](../../vectors). There's an optional PostGIS part for each, which adds `geotini_encode(geometry)` and `geotini_decode_geometry(text)`.

```sql
SELECT geotini.geotini_encode('{"type":"Point","coordinates":[13.40495,52.52001]}');
-- DZqSC6hPP

SELECT geotini.geotini_decode('TKxjLqBqz8AWAhCAYVzz5RyEHA');
-- {"type": "Polygon", "coordinates": [[[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]],
--   [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]]}
```

Neither is published yet. To use one today, build it from this repository as below.

## Installing the native extension

You need Rust 1.99.1 or newer, `cargo-pgrx` 0.20.1 and the server headers for your PostgreSQL (`postgresql-server-dev-18` on Debian and Ubuntu). pgrx builds on Linux and macOS, not on Windows. We test on Linux only.

```sh
cargo install cargo-pgrx --version 0.20.1 --locked
cargo pgrx init --pg18 $(which pg_config)
cd src/postgres
make install PG_CONFIG=$(which pg_config)
```

`make install` runs `cargo pgrx install --release` and copies the control and SQL files of `geotini_postgis` next to it. Then, in each database:

```sql
CREATE EXTENSION geotini;
CREATE EXTENSION geotini_postgis;   -- optional, needs PostGIS
```

The extension is marked trusted, so a user with CREATE on the database can install it without being a superuser. Everything goes into the schema `geotini`.

Later versions will ship upgrade scripts (`geotini--0.1.0--0.2.0.sql` and so on), so after installing the new files, `ALTER EXTENSION geotini UPDATE` moves a database to it. 0.1.0 is the first version, so there are none yet. Run the same for `geotini_postgis`.

To build a package instead of installing, `cargo pgrx package --pg-config $(which pg_config)` (from `src/postgres/pgrx`) writes the files under `target/release/geotini-pg18/`, in the same paths they take on the server: `usr/lib/postgresql/18/lib/geotini.so`, and `geotini.control` and `geotini--0.1.0.sql` in `usr/share/postgresql/18/extension/`. pgrx generates that SQL file from the Rust code, so it isn't in the repository. `pgrx/postgis/install.sh` adds `geotini_postgis`, and `DESTDIR` works there as in `make`.

There's also a Dockerfile for an image with PostgreSQL, PostGIS and both extensions already created in the default database:

```sh
docker build -t geotini-postgis -f src/postgres/docker/Dockerfile .
docker build -t geotini-postgis:17 --build-arg PG_MAJOR=17 --build-arg POSTGIS=3.6 -f src/postgres/docker/Dockerfile .
docker run -e POSTGRES_PASSWORD=secret -p 5432:5432 geotini-postgis
```

It builds on the official `postgis/postgis` image, so it takes the same environment variables.

## Installing the PL/pgSQL version

```sh
psql -f src/postgres/plpgsql/geotini.sql
psql -f src/postgres/plpgsql/geotini_postgis.sql   # optional, after CREATE EXTENSION postgis
```

Or paste the files into the SQL editor of your provider's console. Each runs in one transaction. `geotini.sql` needs nothing but PL/pgSQL, which every PostgreSQL has, and the rights to create a schema. `geotini_postgis.sql` looks up the schema PostGIS is in and writes it into the functions, so they don't depend on `search_path`.

To upgrade, run the newer `geotini.sql` again; it replaces the functions. `geotini_uninstall.sql` removes everything. It stops without changing anything if a table, view or index of yours still uses a geotini function.

12 is the oldest version it supports for two reasons. The GeoJSON reader uses jsonpath, new in 12. And 12 is the first version that prints a float8 as the shortest decimal that reads back as the same double, which is how decoded numbers stay exact in jsonb.

The native extension and the PL/pgSQL version use the same schema and function names, so a database has one or the other. `geotini.sql` refuses to install over the extension. `SELECT geotini.geotini_version()` says which one you have, for example `0.1.0 native` or `0.1.0 plpgsql`.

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
| `checksum` | false | Adds a CRC-32C in 6 more characters, so a damaged copy gets refused. |
| `favor` | `'default'` | `'size'` for strings about 1% smaller and a slower encode, `'speed'` for a faster encode. |

`precision` is a keyword in PostgreSQL, so it needs double quotes as a named argument:

```sql
SELECT geotini.geotini_encode(geom, "precision" => 7, m_precision => 0, checksum => true) FROM tracks;
```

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

`geotini_decode_geometry(s, srid)` sets the SRID you give it, 4326 when you don't. Pass 0 for none. `geotini_decode_wkb(s, srid)` writes EWKB with the SRID when it's above 0.

## Functions

| Function | Returns |
|---|---|
| `geotini_encode(geojson jsonb, options...)` | text |
| `geotini_encode(geojson text, options...)` | text |
| `geotini_encode_wkb(wkb bytea, options...)` | text: WKB or EWKB, either byte order, SRID dropped |
| `geotini_encode_line(points float8[], options...)` | text: `[lat, lng(, z(, m))]` rows |
| `geotini_decode(s text)` | jsonb, a GeoJSON geometry |
| `geotini_try_decode(s text)` | jsonb, or NULL when the string isn't valid |
| `geotini_decode_line(s text)` | float8[], `[lat, lng(, z(, m))]` rows; the string must be a LineString |
| `geotini_decode_wkb(s text, srid int default 0)` | bytea, big-endian EWKB |
| `geotini_version()` | text |
| `geotini_encode(geom geometry, options...)` | text (PostGIS part) |
| `geotini_decode_geometry(s text, srid int default 4326)` | geometry (PostGIS part) |

The GeoJSON encoders take a geometry object: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` with holes, `MultiPolygon` and `GeometryCollection`, nested up to 32 deep, empties included, with optional Z and M. A Feature isn't a geometry, so pass `feature -> 'geometry'`. All positions in one geometry need the same number of values. Curves, surfaces, TINs, triangles and XYM geometries have no GeoJSON form and get `UNSUPPORTED_GEOMETRY`, and so does a MultiPoint with an empty point in it.

## Errors

A string that breaks a rule of the format raises an error with SQLSTATE `22P02` (invalid_text_representation). Bad input to an encoder raises `22023` (invalid_parameter_value). The message is `geotini: ` and the code, the DETAIL is the code alone, and the HINT says what it means:

```
ERROR:  geotini: TRUNCATED
DETAIL:  TRUNCATED
HINT:  the string ends too early
```

The decode codes are the ones in SPEC.md section 14, the same in every implementation. The encoders add their own: `INVALID_PRECISION`, `INVALID_OPTION`, `INVALID_COORDINATE` (NaN or infinite), `COORDINATE_TOO_LARGE` (past 2^50 after rounding), `DIMENSION_MISMATCH`, `INVALID_GEOJSON`, `INVALID_WKB`, `INVALID_ARRAY`, `UNSUPPORTED_GEOMETRY`, and `TOO_DEEP` and `COUNT_TOO_LARGE` as in the spec.

In PL/pgSQL, read the code with `GET STACKED DIAGNOSTICS d = PG_EXCEPTION_DETAIL`. To skip bad strings in a query instead, use `geotini_try_decode`, which returns NULL for them.

## Exactness

Decoding is exact. A decoded number is the integer in the string divided by 10^precision, the same double the JavaScript package gives. In jsonb it's written as the shortest decimal that reads back as that double, so `(geotini_decode(s) -> 'coordinates' ->> 0)::float8` is the double itself. WKB and `float8[]` carry the doubles directly. The tests compare every decoded value bit for bit.

Encoding rounds `x * 10^precision`, computed in float8, half away from zero, as SPEC.md section 17 says. The PL/pgSQL version does the same multiply in float8, so even the half-way cases round the same way as in JavaScript.

## Speed

Microseconds per position, from `test/bench.sh` on PostgreSQL 18.7 and PostGIS 3.7, on a Ryzen 7 5800X in Docker (WSL2), one query at a time with parallel workers off. Each is the fastest of 7 runs over 20,000 points, 2,000 LineStrings of 200 positions and 1,000 Polygons of 100, all at precision 6. "geometry" means from or to a PostGIS geometry, through the PostGIS functions above; "jsonb" means from or to GeoJSON as jsonb.

| | Points | Lines | Polygons |
|---|--:|--:|--:|
| Encode, native, geometry | 0.38 | 0.034 | 0.048 |
| Encode, native, jsonb | 0.92 | 0.31 | 0.34 |
| Encode, PL/pgSQL, geometry | 25 | 10 | 14 |
| Encode, PL/pgSQL, jsonb | 23 | 8.0 | 9.1 |
| `ST_AsGeoJSON(geom, 6)` | 0.21 | 0.080 | 0.079 |
| Decode, native, geometry | 0.33 | 0.043 | 0.048 |
| Decode, native, jsonb | 1.06 | 0.41 | 0.40 |
| Decode, PL/pgSQL, geometry | 17 | 4.6 | 4.8 |
| Decode, PL/pgSQL, jsonb | 18 | 4.6 | 5.0 |
| `ST_GeomFromGeoJSON(text)` | 1.30 | 0.58 | 0.63 |
| `text::jsonb` of the GeoJSON | 0.55 | 0.25 | 0.28 |

So for lines and polygons, the native extension turns a geometry into geotini 1.6 to 2.4 times as fast as `ST_AsGeoJSON` writes GeoJSON, and reads it back about 13 times as fast as `ST_GeomFromGeoJSON`. Single points are slower to encode than `ST_AsGeoJSON`, because each call has a fixed cost. The jsonb functions are slower than the geometry ones, since building and walking jsonb costs more than the encoding itself. A table of 1,000 such Polygons encodes in about 5 ms.

The PL/pgSQL version is a lot slower: on lines, about 10 microseconds per position to encode and 5 to decode, so 2 ms to encode a 200-position line. That's 100 to 300 times the native geometry functions. Each geometry also costs about 20 microseconds on top, which is why single points are the slowest. It's fine for encoding what a request returns, or for a backfill that runs once, but for millions of geometries on a managed service it may be quicker to encode in the application with one of the other packages.

Bytes per position stored, for the same data:

| | geotini | GeoJSON text | PostGIS EWKB |
|---|--:|--:|--:|
| Points | 10.7 | 53.1 | 25.0 |
| Lines | 2.75 | 23.1 | 16.1 |
| Polygons | 3.68 | 23.3 | 16.2 |

## Tests

Everything runs in Docker; no local PostgreSQL is needed. The scripts in `test/`:

- `run-vectors.sh` runs every case in `vectors/` through the SQL API of whichever form is installed in the database `psql` connects to. Encodes go through jsonb, GeoJSON text, WKB and, for lines, `float8[]` rows, and must match byte for byte. Decodes are compared bit for bit as jsonb numbers, `float8[]` values and WKB bytes. Every invalid string must raise its code from `geotini_decode`, `geotini_decode_line` and `geotini_decode_wkb`, and give NULL from `geotini_try_decode`.
- `postgis.sql` checks round trips through PostGIS: exact geometries of every type come back byte-identical, empties keep their type, and 1,260 random geometries in 2, 3 and 4 dimensions decode to each ordinate rounded at its precision, Z and M included.
- `differential.sh` installs the PL/pgSQL version as a second schema next to the native extension and compares the two on random geometries and damaged strings.
- `plpgsql-docker.sh` runs the vectors, and the PostGIS round trips when the image has PostGIS, on `postgres:12` to `postgres:19` or the images you give it.
- `pgrx-test.sh` builds the extension for each PostgreSQL version and runs the vectors and the PostGIS round trips.
- `bench.sh` gives the numbers above.

`docker/dev.Dockerfile` is an image with PostgreSQL 15 to 19, PostGIS and cargo-pgrx set up for each:

```sh
docker build -t geotini-pgrx-dev -f src/postgres/docker/dev.Dockerfile src/postgres/docker
docker run --rm -v "$PWD:/repo" geotini-pgrx-dev sh -c 'cd /repo/src/postgres/pgrx && cargo pgrx test pg18'
docker run --rm -v "$PWD:/repo" -e PG_VERSIONS="15 18" geotini-pgrx-dev sh /repo/src/postgres/test/pgrx-test.sh
sh src/postgres/test/plpgsql-docker.sh
```

CI (`.github/workflows/postgres.yml`) runs the `#[pg_test]`s, the vectors and the PostGIS round trips for the extension on PostgreSQL 15 to 19, the differential test on 18, and the PL/pgSQL version on 12 to 19 and three PostGIS images.

## License

MIT, like the rest of the repository.
