<p align="center">
  <img src="assets/logo-256.png" width="160" alt="geotini logo: a smiling globe">
</p>

<h1 align="center">geotini</h1>

<p align="center">
  <a href="https://duoquote.github.io/geotini/"><img alt="Playground" src="https://img.shields.io/badge/try%20it-playground-FD8562?style=flat&labelColor=2C385A"></a>
  <a href="https://www.npmjs.com/package/@duoquote/geotini"><img alt="npm" src="https://img.shields.io/npm/v/@duoquote/geotini?label=npm&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://jsr.io/@duoquote/geotini"><img alt="JSR" src="https://img.shields.io/jsr/v/@duoquote/geotini?label=jsr&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://pypi.org/project/geotini/"><img alt="PyPI" src="https://img.shields.io/pypi/v/geotini?label=pypi&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://crates.io/crates/geotini"><img alt="crates.io" src="https://img.shields.io/crates/v/geotini?label=crates.io&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://pkg.go.dev/github.com/duoquote/geotini/src/go"><img alt="Go" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fproxy.golang.org%2Fgithub.com%2Fduoquote%2Fgeotini%2Fsrc%2Fgo%2F%40latest&query=%24.Version&label=go&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://central.sonatype.com/artifact/io.github.duoquote/geotini"><img alt="Maven Central" src="https://img.shields.io/maven-metadata/v?metadataUrl=https%3A%2F%2Frepo1.maven.org%2Fmaven2%2Fio%2Fgithub%2Fduoquote%2Fgeotini%2Fmaven-metadata.xml&label=maven%20central&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://pgxn.org/dist/geotini/"><img alt="PGXN" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fapi.pgxn.org%2Fdist%2Fgeotini.json&query=%24.releases.stable%5B0%5D.version&label=pgxn&prefix=v&style=flat&labelColor=2C385A&color=47BA8E"></a>
  <a href="https://github.com/Duoquote/geotini/releases"><img alt="GitHub releases: libgeotini, SQLite, DuckDB and PostgreSQL builds" src="https://img.shields.io/badge/builds-C%20%C2%B7%20SQLite%20%C2%B7%20DuckDB%20%C2%B7%20PostgreSQL-FD8562?style=flat&labelColor=2C385A"></a>
  <a href="LICENSE"><img alt="license: MIT" src="https://img.shields.io/github/license/Duoquote/geotini?style=flat&labelColor=2C385A&color=47BA8E"></a>
</p>

geotini turns a whole GeoJSON geometry into one short string you can put in a URL. A building footprint with holes, a multipolygon, a GPS track with elevation and timestamps, a collection of all of these: each becomes a plain base64url string, and decoding gives back exactly the coordinates you put in, rounded to the precision you picked.

Try it in the browser: the [playground](https://duoquote.github.io/geotini/) turns GeoJSON into a geotini string and back, on a map.

```
{"type":"Polygon","coordinates":[[[14.42267,50.085635],[14.422729,50.085679],[14.42269,50.085718],[14.422664,50.085719],[14.422621,50.085681],[14.42267,50.085635]]]}

U6-EgwypdYOSOLEubRTJXU
```

That's a building in Prague at 6 decimals (about 10 cm): 165 characters of GeoJSON, 22 characters of geotini. The string only uses `A-Z a-z 0-9 - _`, so it needs no escaping in a URL or a QR code.

## Implementations

| Language | Package | Install | Published on |
|---|---|---|---|
| JavaScript and TypeScript | [`@duoquote/geotini`](src/js) | `npm i @duoquote/geotini` or `deno add jsr:@duoquote/geotini` | [npm](https://www.npmjs.com/package/@duoquote/geotini), [JSR](https://jsr.io/@duoquote/geotini) |
| Python | [`geotini`](src/python) | `pip install geotini` | [PyPI](https://pypi.org/project/geotini/) |
| Rust | [`geotini`](src/rust) | `cargo add geotini` | [crates.io](https://crates.io/crates/geotini), docs on [docs.rs](https://docs.rs/geotini) |
| Go | [`github.com/duoquote/geotini/src/go`](src/go) | `go get github.com/duoquote/geotini/src/go` | [pkg.go.dev](https://pkg.go.dev/github.com/duoquote/geotini/src/go) |
| Java and Kotlin | [`io.github.duoquote:geotini`](src/java) | `io.github.duoquote:geotini:0.1.0` in Maven or Gradle | [Maven Central](https://central.sonatype.com/artifact/io.github.duoquote/geotini) |
| C and C++ | [libgeotini](src/c) | download a build, or build it with CMake from `src/c` | [GitHub Releases](https://github.com/Duoquote/geotini/releases/tag/c-v0.1.0) |
| PostgreSQL | [`geotini` extension, or plain PL/pgSQL](src/postgres) | download a package for PostgreSQL 13 to 19, or run `geotini.sql` | [GitHub Releases](https://github.com/Duoquote/geotini/releases/tag/postgres-v0.1.1) |
| SQLite | [loadable extension](src/sqlite) | download a build, then `.load ./geotini` | [GitHub Releases](https://github.com/Duoquote/geotini/releases/tag/sqlite-v0.1.0) |
| DuckDB | [native extension](src/duckdb) | download a build for DuckDB 2.0.1 | [GitHub Releases](https://github.com/Duoquote/geotini/releases/tag/duckdb-v0.1.0) |

libgeotini and the SQLite and DuckDB extensions have builds for Linux, macOS and Windows, on x64 and arm64. The PostgreSQL packages are for Linux only, so on other systems you build the extension from `src/postgres` or use the PL/pgSQL file. The DuckDB build is unsigned and only loads in DuckDB 2.0.1, with `allow_unsigned_extensions` on. Each README has the details.

The JavaScript package runs on Node, Bun, Deno and in browsers, has no dependencies, and comes with adapters for Leaflet, MapLibre, Mapbox GL, OpenLayers, deck.gl, Turf and Google Maps.

The Python package runs on 3.1 and newer. It's compiled from the Rust crate on Linux, macOS and Windows: with PyO3 on CPython 3.9 and newer, and through libgeotini, the C interface, on older versions down to 3.5 on Linux and 3.3 on Windows. It falls back to pure Python everywhere else, with the same results. It takes GeoJSON dicts or anything with `__geo_interface__`, so Shapely geometries work as they are. Optional modules convert whole columns for Shapely, GeoPandas, Polars, GeoArrow and DuckDB through the compiled batch functions, and single geometries for GDAL/OGR and GeoDjango, with a Django model field; each is a pip extra, like `pip install "geotini[shapely]"`.

The Rust crate has no required dependencies, never panics on bad input, and has optional `serde`, `geojson` and `geo-types` support, with decoder options and limits on the way in. The Go module uses only the standard library.

libgeotini is the Rust crate behind a C interface, as a shared and a static library with a generated header, so any language with a C FFI can use geotini without porting the format.

The Java library is pure Java compiled for Java 8, with no dependencies, so it runs on any JVM and should run on Android. A separate `geotini-jts` artifact converts to and from JTS geometries, which is also what GeoTools uses.

For PostgreSQL there's a native extension over the Rust crate, for 13 to 19, and the same functions in plain PL/pgSQL for 12 and newer, which also installs on managed services like RDS, Cloud SQL and Supabase. Both have optional PostGIS functions.

SQLite and DuckDB get the same SQL functions as PostgreSQL, as extensions over the Rust crate. The SQLite one loads into any SQLite from 3.8.3 on and reads and writes GeoPackage and SpatiaLite geometry blobs. The DuckDB one is vectorized, takes and gives DuckDB's GEOMETRY, and is built for one DuckDB release at a time, 2.0.1 for now.

For databases that don't know the format there are [integrations](integrations):

| Database | How | Tested on |
|---|---|---|
| MongoDB | [`@duoquote/geotini/mongodb`](src/js#mongodb) and [`geotini.mongodb`](src/python#mongodb): the string, plus a GeoJSON box or centroid for the 2dsphere index | MongoDB 7.0 and 9.0 |
| Redis | [`@duoquote/geotini/redis`](src/js#redis) and [`geotini.redis`](src/python#redis): strings in keys or hashes, centroids in a GEO set, and a cache keyed by the canonical string | Redis 6.2, 7.4 and 8.12, and Valkey |
| BigQuery | [JavaScript UDFs](integrations/bigquery), GEOGRAPHY in and out through GeoJSON | a stand-in for its JavaScript environment, not BigQuery |
| Snowflake | [JavaScript or Python UDFs](integrations/snowflake) | a stand-in for its UDF environments, not Snowflake |

On 11,967 real geometries, MongoDB documents with the string and a centroid took 0.22 of the BSON of plain GeoJSON documents, and Redis took 0.22 of the memory for the strings as for GeoJSON text. Points are the exception in MongoDB, where an index field costs more than the string saves.

For desktop GIS and GDAL there are plugins that carry the Python package:

| Tool | How | Tested on |
|---|---|---|
| QGIS | [a plugin](integrations/qgis): expression functions, Processing algorithms that encode a layer to a text field and decode one to a layer, and copy and paste of features as strings | QGIS 3.28, 3.44 and 4.4, headless in the official images |
| GDAL/OGR | [a driver in Python](integrations/gdal) for `.geotini` files and for text fields of any source GDAL reads, plus the SQLite extension in `ogr2ogr`'s SQL | GDAL 3.8 and 3.13, and through QGIS |
| ArcGIS Pro | [a Python toolbox](integrations/arcgis) with the same two tools as the QGIS plugin | a stand-in for arcpy, not ArcGIS Pro |

None of them is published yet. Each folder has its own README with the API.

All of them implement the format as SPEC.md has it and pass every conformance vector. Most of them are also compared with the JavaScript package on random and damaged strings.

More languages can follow. Each one lives in its own folder under `src/` and has to pass the same conformance vectors (below) before it's published.

## How small

I measured it on 57 sets of geometries that weren't used while designing the format, 25,344 geometries in all:

- OpenStreetMap buildings, courtyards, streets and points of interest from five cities: Prague, Milan, Buenos Aires, New York and Seoul. Also lakes and woods in Algonquin Park, and public transport routes in Wellington.
- 16 Natural Earth layers, from countries, coastlines and rivers to ports and reefs.
- 15 synthetic sets: parcels, city blocks, a campus, trails and the like.

Every set is encoded at precision 5 and 6, and some at 3 or 7 as well, which makes 125 measurements. The table is the geometric mean of their ratios. Sizes are relative to minified GeoJSON at the same precision, and "gzip" and "brotli" compress each format the same way:

| Format | Raw | gzip | brotli |
|---|--:|--:|--:|
| GeoJSON | 1.000 | 1.000 | 1.000 |
| Google polylines, one per part, no structure | 0.200 | 0.497 | 0.743 |
| TWKB, base64url text | 0.214 | 0.524 | 0.824 |
| TWKB, binary bytes | 0.159 | 0.463 | 0.692 |
| geotini | 0.153 | 0.428 | 0.678 |

So geotini is about 6.5 times smaller than GeoJSON as plain text, and a bit smaller than TWKB even when TWKB stays binary. Compression closes most of the gap, though. If the data goes over HTTP with brotli anyway, geotini saves about a third against GeoJSON, not 85%. Where it really pays off is where nothing compresses the text: a URL, a query parameter, a QR code, a database column.

Single lines, against Google's encoded polyline on 35 sets of lines (GPS tracks, routes, building outlines), about 12,800 lines, most sets at two precisions: 0.615 of the size raw, 0.749 with gzip, 0.830 with brotli.

A Point at precision 5 is 9 characters where most people live, and 10 west of 140° W, east of 171.09° E or south of 65° S. That's Hawaii, most of Alaska, New Zealand, Fiji and Antarctica, a quarter of the longitude and latitude grid. A Google polyline takes 10 for a point, and GeoJSON about 50.

## When to use it

Use it when a geometry has to live in text: share links that open a map at a drawn area, state in a URL, QR codes, a column in a table, a log line, a cache key.

For a cache key, or anywhere else two strings get compared, use the canonical string at settings you pick once. The format defines one canonical encoder, and every implementation has it, so two programs that encode the same polygon with it at the same precision produce the same link. Each implementation also has a `canonical` function that turns any valid string into that one. The settings are part of it: the same Point at precision 5 and at precision 6, or with and without a check, is two different canonical strings, so a key needs them fixed by the application and not taken from whatever string arrived. The default encoders are faster and their strings decode to the same numbers, but they're free to differ between languages and releases.

Don't use it when the other side expects Google's encoded polyline. Routing engines, the Google Maps APIs, OSRM, Valhalla and most map tools read Google polylines and nothing else; for those, use [polytini](https://github.com/Duoquote/polytini), which I wrote for exactly that. geotini is its own format, and nothing outside this project reads it yet.

It also isn't a replacement for vector tiles or FlatGeobuf when you have millions of features to serve. It encodes one geometry per string.

## How it relates to polytini

polytini encodes and decodes Google's polyline format: one line, no structure, a format everyone already reads. geotini came out of the question of what a format would look like if you didn't have to stay compatible with Google's. It keeps what works in polylines (decimal precision, deltas, URL-safe text) and adds geometry types, holes, multi-parts, Z and M, a better predictor for right-angled buildings and noisy GPS, and strict decoding with error codes. The rounding is the same as Google's, so geotini decodes to exactly the numbers polytini gives for the same points.

## The format

[SPEC.md](SPEC.md) describes the format completely, with worked examples bit by bit: how to decode a string, the one canonical encoder, and which strings a decoder must refuse. It's a release candidate. No further change is planned, and it's frozen for good when the JavaScript package reaches 1.0. [vectors/](vectors) has the conformance suite every implementation must pass: about 9,400 cases of strings to decode, invalid strings with their error codes, and inputs with the canonical string for each. [reimpl/](reimpl) is a decoder in Python that was written from the spec alone, and passes them.

Section 23 of the spec has a binary form as well: the same bits stored 8 to a byte, for a `bytea` or `BLOB` column or anywhere else bytes go in as they are. A value is three quarters the size of its string (a Point at precision 5 is 7 bytes for 9 or 10 characters), and each one turns into the other exactly. Under gzip or brotli there's nothing to gain from it, so it's for storage that isn't compressed. It's optional for an implementation. The JavaScript package has it, as `encodeValue` and `decodeValue`, and so do the Rust crate, libgeotini, Go, Java, Python (pure and both compiled modules), the SQLite and DuckDB extensions and both PostgreSQL versions. The vectors have about 6,000 more cases for it.

## Security

geotini parses untrusted input, so a crash, a hang or a wrong decode can be a security bug. Report those privately, as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## License

MIT, see [LICENSE](LICENSE).
