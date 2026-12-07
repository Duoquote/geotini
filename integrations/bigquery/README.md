<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini in BigQuery

BigQuery runs JavaScript UDFs, so the geotini codec can run inside a query: decode a column of strings to GEOGRAPHY, or encode GEOGRAPHY to strings. `integrations/udf/build.mjs` builds the functions and writes the SQL that creates them.

I haven't run any of this on BigQuery. Everything below was checked in a stand-in for its JavaScript environment (see [Tested](#tested)), and the parts that depend on BigQuery itself are marked.

## Two ways to load the codec

- From Cloud Storage. The fast codec, the one the npm package uses, is a library file of 87 KB (`geotini-udf.js`). Each function names it in `OPTIONS (library = [...])`, and its own code is one line. BigQuery takes library files up to 1 MB.
- Inline. Each function holds the codec in its body, with nothing in Cloud Storage. An inline code blob can be at most 32 KB, and the fast codec is 87 KB minified, so this way uses the reference codec instead: the same format written plainly, which decodes the same strings to the same numbers and is several times slower. Each function is about 30.8 KB, 1.9 KB under the limit.

## Building

You need Node 22 or newer.

```sh
cd integrations
npm ci
node udf/build.mjs --dataset mydataset --library gs://my-bucket/geotini-udf.js
```

That writes `dist/bigquery/`:

- `geotini-udf.js`, the library to upload;
- `geotini-library.sql`, the functions over it;
- `geotini-inline.sql`, the functions with the codec inline.

Then, for the library way:

```sh
gcloud storage cp dist/bigquery/geotini-udf.js gs://my-bucket/
bq query --use_legacy_sql=false < dist/bigquery/geotini-library.sql
```

Or run `geotini-inline.sql` the same way and skip the upload. `--temp` writes `CREATE TEMP FUNCTION` instead of functions in a dataset, to paste at the top of one script.

The decoder's options are fixed when you build, like a database function created once: `--checksum` makes every function that reads a string require a check, and `--max-length` and `--max-positions` set the limits, which default to 2^24 characters and 2^20 positions. BigQuery lets a JavaScript UDF give about 5 MB per row, and a million positions as GeoJSON text is more than that, so `--max-positions 200000` is a better limit for BigQuery anyway.

## The functions

| Function | Gives |
|---|---|
| `geotini_decode(s STRING)` | The GeoJSON text, Z and M included. |
| `geotini_to_geography(s STRING)` | A GEOGRAPHY, through `ST_GEOGFROMGEOJSON`. |
| `geotini_geography_json(s STRING)` | The GeoJSON that `geotini_to_geography` reads: 2D, open rings closed, a position repeated in a row dropped. NULL for a geometry with no positions. |
| `geotini_from_geography(g GEOGRAPHY, decimals FLOAT64)` | The canonical string, through `ST_ASGEOJSON`. |
| `geotini_encode(geojson STRING, decimals FLOAT64)` | The canonical string for GeoJSON text. |
| `geotini_canonical(s STRING, decimals FLOAT64)` | The canonical string for a string, at `decimals`, without a check. |
| `geotini_error(s STRING)` | The error code a string is refused with, or NULL when it decodes. |

`decimals` is the precision, 5 when NULL. It's FLOAT64 because a JavaScript UDF can't take INT64. The encoders always write the canonical string (`favor: 'size'`), so the same geometry is the same string in every table, and in every language that writes geotini.

```sql
SELECT name, mydataset.geotini_to_geography(shape) AS geog
FROM mydataset.parcels;

SELECT mydataset.geotini_from_geography(geom, 6) AS shape
FROM mydataset.buildings;

-- strings that don't decode, and why
SELECT shape, mydataset.geotini_error(shape) AS code
FROM mydataset.parcels
WHERE mydataset.geotini_error(shape) IS NOT NULL;
```

### Binary values

For a BYTES column, each function has a twin for the binary form (SPEC.md section 23), which holds the same bits 8 to a byte, about three quarters of the string's size:

| Function | Gives |
|---|---|
| `geotini_decode_value(b BYTES)` | The GeoJSON text. |
| `geotini_to_geography_value(b BYTES)` | A GEOGRAPHY. |
| `geotini_geography_json_value(b BYTES)` | The GeoJSON `geotini_to_geography_value` reads. |
| `geotini_from_geography_value(g GEOGRAPHY, decimals FLOAT64)` | The canonical value, BYTES. |
| `geotini_encode_value(geojson STRING, decimals FLOAT64)` | The canonical value for GeoJSON text. |
| `geotini_canonical_value(b BYTES, decimals FLOAT64)` | The canonical value for a value, at `decimals`, without a check. |
| `geotini_to_value(s STRING)` | A string's value. |
| `geotini_from_value(b BYTES)` | A value's string. |
| `geotini_error_value(b BYTES)` | The error code a value is refused with, or NULL. |

BigQuery passes BYTES to a JavaScript UDF as base64 text and expects base64 text back for a BYTES result (the "SQL type encodings" table in BigQuery's UDF documentation). So these functions read base64, refuse anything that isn't with `geotini: BYTES that are not base64`, and write base64. The UDF environment has no `atob` or `Buffer`, so the conversion is in the bundle. The functions of values made the library 5.7 KB larger and each inline function 3.5 KB.

```sql
-- strings to values, to store them as BYTES
SELECT name, mydataset.geotini_to_value(shape) AS shape_value FROM mydataset.parcels;
SELECT mydataset.geotini_to_geography_value(shape_value) AS geog FROM mydataset.parcels_v;
```

A value isn't marked as geotini, so keep values in BYTES columns of their own, and strings in STRING columns.

A string that doesn't decode makes the query fail with `geotini TRUNCATED: ...` or another code. BigQuery has no `SAFE.` prefix for UDFs, so `geotini_error` is the way to find or skip those strings first.

## What changes on the way

These come from BigQuery's documentation, not from runs on BigQuery:

- GEOGRAPHY is 2D. `ST_GEOGFROMGEOJSON` refuses a third coordinate, so `geotini_geography_json` leaves Z and M out. The string still has them, and `geotini_decode` gives them.
- GEOGRAPHY edges are great-circle arcs, and GeoJSON's are straight lines in longitude and latitude. Both directions add points where they differ by more than 10 m, so a geometry with long edges can come back from `geotini_from_geography` with more positions than it went in with.
- `ST_GEOGFROMGEOJSON` refuses an invalid polygon (a ring that crosses itself, say). `ST_GEOGFROMGEOJSON(mydataset.geotini_geography_json(s), make_valid => TRUE)` tries to repair it.
- An empty geometry gives NULL.

BigQuery keeps GEOGRAPHY as points on the sphere, so a coordinate read back can differ from the one that went in, far below a nanodegree. At precision 7 or less that rounds to the same string again. I expect the round trip string, GEOGRAPHY, string to be exact at those precisions, but I haven't checked it on BigQuery.

## Python UDFs

BigQuery also runs Python UDFs, and those can install a package from PyPI with `packages = ['geotini']`. geotini is on PyPI now, but I haven't written or tested one, so there's no build for it here. Python UDFs can't take or give GEOGRAPHY, so they'd work on `ST_ASGEOJSON` text the same way.

## Tested

`integrations/udf/test.mjs`, in CI, builds the SQL and parses it back, then:

- checks every code blob against the limits above: 30,795 to 30,833 bytes inline, out of 32,768, and a library of 86,697 bytes, out of 1 MB;
- runs the library and every function body in a bare V8 context (`node:vm`) that has the ECMAScript built-ins only: no `require`, `process`, `Buffer`, `TextEncoder`, timers or `fetch`, and `eval` and `new Function` refused;
- calls each body the way BigQuery does, as a function of its parameter names, with the library loaded first or the code inline, in sloppy and in strict mode;
- compares the results with the codec on every conformance vector: 3,454 strings decoded, 924 canonical encodings, 1,874 invalid strings refused with their codes, and `canonical` at precision 6;
- does the same for the functions of values, given and taking base64 text as BigQuery passes BYTES: 3,454 values decoded and converted both ways, 924 canonical values and 3,655 refused values;
- and builds once more with a check required and a limit of 50 positions, and checks that both hold.

What it can't check: that BigQuery parses the SQL (the syntax follows BigQuery's documentation for `CREATE FUNCTION ... LANGUAGE js`), that it passes BYTES as base64 text the way its documentation says, how fast the functions run there, that `ST_GEOGFROMGEOJSON` takes every geometry `geotini_geography_json` gives, and the round trip through GEOGRAPHY. On the last two there's one hint: the same 2D GeoJSON went into MongoDB's 2dsphere index for 11,966 of 11,967 real geometries ([MongoDB](../mongodb#valid-polygons)), and that index is built on S2, the library BigQuery's GEOGRAPHY uses too. It's a hint, not a test.
