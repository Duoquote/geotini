# geotini

geotini turns a whole GeoJSON geometry into one short string you can put in a URL. A building footprint with holes, a multipolygon, a GPS track with elevation and timestamps, a collection of all of these: each becomes a plain base64url string, and decoding gives back exactly the coordinates you put in, rounded to the precision you picked.

```
{"type":"Polygon","coordinates":[[[14.42267,50.085635],[14.422729,50.085679],[14.42269,50.085718],[14.422664,50.085719],[14.422621,50.085681],[14.42267,50.085635]]]}

U6-EgwypdYOSOLEubRTJXU
```

That's a building in Prague at 6 decimals (about 10 cm): 165 characters of GeoJSON, 22 characters of geotini. The string only uses `A-Z a-z 0-9 - _`, so it needs no escaping in a URL, a filename or a QR code.

## Implementations

| Language | Package | Install |
|---|---|---|
| JavaScript and TypeScript | [`@duoquote/geotini`](src/js) | `npm i @duoquote/geotini` or `deno add jsr:@duoquote/geotini` |
| Python | [`geotini`](src/python) | `pip install geotini` |
| Rust | [`geotini`](src/rust) | `cargo add geotini` |
| Go | [`github.com/duoquote/geotini/src/go`](src/go) | `go get github.com/duoquote/geotini/src/go` |
| Java and Kotlin | [`io.github.duoquote:geotini`](src/java) | not published yet |
| C and C++ | [libgeotini](src/c) | not published yet: build it with CMake from `src/c` |
| PostgreSQL | [`geotini` extension, or plain PL/pgSQL](src/postgres) | not published yet; build from `src/postgres` |

The JavaScript package runs on Node, Bun, Deno and in browsers, has no dependencies, and comes with adapters for Leaflet, MapLibre, Mapbox GL, OpenLayers, deck.gl, Turf and Google Maps.

The Python package runs on 3.1 and newer. It's compiled from the Rust crate on Linux, macOS and Windows: with PyO3 on CPython 3.9 and newer, and through libgeotini, the C interface, on older versions down to 3.5 on Linux and 3.3 on Windows. It falls back to pure Python everywhere else, with the same results. It takes GeoJSON dicts or anything with `__geo_interface__`, so Shapely geometries work as they are.

The Rust crate has no required dependencies, never panics on bad input, and has optional `serde`, `geojson` and `geo-types` support. The Go module uses only the standard library.

libgeotini is the Rust crate behind a C interface, as a shared and a static library with a generated header, so any language with a C FFI can use geotini without porting the format.

The Java library is pure Java compiled for Java 8, with no dependencies, so it runs on any JVM and should run on Android. A separate `geotini-jts` artifact converts to and from JTS geometries.

For PostgreSQL there's a native extension over the Rust crate, for 15 to 19, and the same functions in plain PL/pgSQL for 12 and newer, which also installs on managed services like RDS, Cloud SQL and Supabase. Both have optional PostGIS functions.

None of them is published yet. Each folder has its own README with the API.

More languages can follow. Each one lives in its own folder under `src/` and has to pass the same conformance vectors (below) before it's listed here.

## How small

I measured it on 125 sets of geometries that weren't used while designing the format: OpenStreetMap buildings, courtyards, streets, routes and points of interest from ten cities, Natural Earth countries, lakes, rivers and coastlines, and some synthetic city blocks and parcels, 53,814 geometries in all. Sizes are relative to minified GeoJSON at the same precision, and "gzip" and "brotli" compress each format the same way:

| Format | Raw | gzip | brotli |
|---|--:|--:|--:|
| GeoJSON | 1.000 | 1.000 | 1.000 |
| Google polylines, one per part, no structure | 0.200 | 0.497 | 0.743 |
| TWKB, base64url text | 0.214 | 0.524 | 0.824 |
| TWKB, binary bytes | 0.159 | 0.463 | 0.692 |
| geotini | 0.153 | 0.428 | 0.678 |

So geotini is about 6.5 times smaller than GeoJSON as plain text, and a bit smaller than TWKB even when TWKB stays binary. Compression closes most of the gap, though. If the data goes over HTTP with brotli anyway, geotini saves about a third against GeoJSON, not 85%. Where it really pays off is where nothing compresses the text: a URL, a query parameter, a QR code, a database column.

Single lines, against Google's encoded polyline on 24,182 lines (GPS tracks, routes, building outlines): 0.615 of the size raw, 0.749 with gzip, 0.830 with brotli. A Point at precision 5 is 9 characters, where a Google polyline takes 10 and GeoJSON about 50.

## When to use it

Use it when a geometry has to live in text: share links that open a map at a drawn area, state in a URL, QR codes, a column in a table, a log line, a cache key.

For a cache key, or anywhere else two strings get compared, use the canonical string. The format defines one canonical encoder, and every implementation has it, so two programs that encode the same polygon with it produce the same link. Each implementation also has a `canonical` function that turns any valid string into that one. The default encoders are faster and their strings decode to the same numbers, but they're free to differ between languages and releases.

Don't use it when the other side expects Google's encoded polyline. Routing engines, the Google Maps APIs, OSRM, Valhalla and most map tools read Google polylines and nothing else; for those, use [polytini](https://github.com/Duoquote/polytini), which I wrote for exactly that. geotini is its own format, and nothing outside this project reads it yet.

It also isn't a replacement for vector tiles or FlatGeobuf when you have millions of features to serve. It encodes one geometry per string.

## How it relates to polytini

polytini encodes and decodes Google's polyline format: one line, no structure, a format everyone already reads. geotini came out of the question of what a format would look like if you didn't have to stay compatible with Google's. It keeps what works in polylines (decimal precision, deltas, URL-safe text) and adds geometry types, holes, multi-parts, Z and M, a better predictor for right-angled buildings and noisy GPS, and strict decoding with error codes. The rounding is the same as Google's, so geotini decodes to exactly the numbers polytini gives for the same points.

## The format

[SPEC.md](SPEC.md) describes the format completely, with worked examples bit by bit: how to decode a string, the one canonical encoder, and which strings a decoder must refuse. It's a release candidate. No further change is planned, and it's frozen for good when the JavaScript package reaches 1.0. [vectors/](vectors) has the conformance suite every implementation must pass: about 8,900 cases of strings to decode, invalid strings with their error codes, and inputs with the canonical string for each. [reimpl/](reimpl) is a decoder in Python that was written from the spec alone, and passes them.

## License

MIT, see [LICENSE](LICENSE).
