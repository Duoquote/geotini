<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini in Snowflake

Snowflake runs JavaScript and Python UDFs, and both can hold the geotini codec: decode a column of strings to GEOGRAPHY, or encode GEOGRAPHY to strings. `integrations/udf/build.mjs` builds the functions and writes the SQL that creates them.

I haven't run any of this on Snowflake. Everything below was checked in a stand-in for its UDF environments (see [Tested](#tested)), and the parts that depend on Snowflake itself are marked.

## JavaScript or Python

- JavaScript UDFs can't import anything, so each function holds the fast codec in its body, about 86.9 KB. Snowflake recommends keeping a body under 100 KB. Nothing needs uploading.
- Python UDFs import the pure Python package from a zip in a stage, 54 KB. The handlers are a few lines each. Snowflake's Python UDFs can also take and give GEOGRAPHY directly, as GeoJSON dicts.

They give the same results. I'd start with the JavaScript ones, since they need no stage, and I expect them to be faster than pure Python, but I haven't measured either on Snowflake.

## Building

You need Node 22 or newer.

```sh
cd integrations
npm ci
node udf/build.mjs --schema mydb.geo
```

That writes `dist/snowflake/`:

- `geotini.sql`, the JavaScript UDFs;
- `geotini-python.sql`, the Python UDFs;
- `geotini.zip`, the package the Python UDFs import.

For the JavaScript UDFs, run `geotini.sql`. For the Python ones, upload the zip first, then run `geotini-python.sql`:

```sql
CREATE STAGE IF NOT EXISTS geotini;
PUT file://dist/snowflake/geotini.zip @geotini AUTO_COMPRESS = FALSE OVERWRITE = TRUE;
```

`--stage` names another stage, and `--runtime` the Python version (3.12 by default). The zip holds the codec's modules and nothing else: no adapters and no compiled module, so it's the same on every platform.

The decoder's options are fixed when you build, like a database function created once: `--checksum` makes every function that reads a string require a check, and `--max-length` and `--max-positions` set the limits, which default to 2^24 characters and 2^20 positions.

## The functions

| Function | Gives |
|---|---|
| `geotini_decode(s VARCHAR)` | The GeoJSON text, Z and M included. |
| `geotini_to_geography(s VARCHAR)` | A GEOGRAPHY. |
| `geotini_from_geography(g GEOGRAPHY, decimals)` | The canonical string. |
| `geotini_encode(geojson VARIANT, decimals)` | The canonical string for GeoJSON, as text or as an object. |
| `geotini_canonical(s VARCHAR, decimals)` | The canonical string for a string, at `decimals`, without a check. |
| `geotini_error(s VARCHAR)` | The error code a string is refused with, or NULL when it decodes. |

The JavaScript build also has `geotini_geography_json(s)`, the GeoJSON text `geotini_to_geography` passes to `TO_GEOGRAPHY`. `decimals` is the precision: FLOAT in the JavaScript UDFs, because JavaScript UDFs don't take NUMBER, and NUMBER in the Python ones. Every function returns NULL for a NULL argument. The encoders always write the canonical string (`favor: 'size'`), so the same geometry is the same string in every table, and in every language that writes geotini.

```sql
SELECT name, geotini_to_geography(shape) AS geog FROM parcels;
SELECT geotini_from_geography(geom, 6) AS shape FROM buildings;
SELECT shape, geotini_error(shape) FROM parcels WHERE geotini_error(shape) IS NOT NULL;
```

### Binary values

For a BINARY column, both builds have the functions of the binary form (SPEC.md section 23), which holds the same bits 8 to a byte, about three quarters of the string's size: `geotini_decode_value(b BINARY)`, `geotini_to_geography_value(b)`, `geotini_from_geography_value(g, decimals)` and `geotini_encode_value(geojson, decimals)`, which return BINARY, `geotini_canonical_value(b, decimals)`, `geotini_to_value(s VARCHAR)`, `geotini_from_value(b)` and `geotini_error_value(b)`. The JavaScript build also has `geotini_geography_json_value(b)`.

Snowflake hands BINARY to a JavaScript UDF as a `Uint8Array` and takes one back as BINARY, and hands it to a Python UDF as `bytes` and takes `bytes` back (the JavaScript UDF introduction and the SQL-Python type mapping in Snowflake's documentation). So the values go through as they are, with no text encoding on the way.

```sql
SELECT name, geotini_to_value(shape) AS shape_value FROM parcels;
SELECT geotini_to_geography_value(shape_value) AS geog FROM parcels_v;
```

A value isn't marked as geotini, so keep values in BINARY columns of their own, and strings in VARCHAR columns.

A string that doesn't decode makes the query fail with `geotini TRUNCATED: ...` or another code (the Python UDFs raise `GeotiniError`, whose message ends in the code: `Invalid geotini string: TRUNCATED`). `geotini_error` finds those strings first.

## What changes on the way

These come from Snowflake's documentation, not from runs on Snowflake:

- GEOGRAPHY doesn't support altitude, so `geotini_to_geography` leaves Z and M out. The string still has them, and `geotini_decode` gives them.
- GEOGRAPHY edges are great-circle arcs, and Snowflake reads GeoJSON that way too, so nothing is added between positions.
- `TO_GEOGRAPHY` refuses an invalid shape unless you pass `allow_invalid`. The JavaScript build's `TO_GEOGRAPHY(geotini_geography_json(s), TRUE)` does that.
- An empty geometry gives NULL.
- Snowflake keeps GEOGRAPHY coordinates to 14 decimal places, so at precision 7 or less the round trip string, GEOGRAPHY, string should give the same string. I haven't checked it on Snowflake.

## How the JavaScript UDFs run

Snowflake evaluates a JavaScript UDF's body for each row, and usually keeps its global state between rows, but says not to rely on that. The body builds the codec once and keeps it on the global object under a name with a hash of the build in it, so the next rows in the same environment reuse it, and a fresh environment just builds it again. The codec doesn't use `eval`, which Snowflake disables, or anything outside ECMAScript.

## Tested

`integrations/udf/test.mjs`, in CI, builds the SQL and parses it back, then:

- checks each function body against Snowflake's recommended 100 KB: 86,857 to 86,879 bytes;
- runs every body in a bare V8 context (`node:vm`) with the ECMAScript built-ins only: no `require`, `process`, `Buffer`, `TextEncoder`, timers or `fetch`, and `eval` and `new Function` refused;
- calls each body the way Snowflake does, with the parameters in upper case, once in one environment kept for every row and once in a fresh environment per row;
- compares the results with the codec on every conformance vector: 3,454 strings decoded, 924 canonical encodings and 1,874 invalid strings refused with their codes, and with a check required and a positions limit built in;
- does the same for the functions of values, with each value passed in as a `Uint8Array` of the UDF's own context: 3,454 values decoded and converted both ways, 924 canonical values and 3,655 refused values.

`integrations/udf/test_python.py` runs the Python handlers from `geotini-python.sql` with Python in isolated mode and only the zip on its path, as `IMPORTS` would put it, and checks them against the JavaScript results on the same vectors, the handlers of values with `bytes` in and out. CI runs it on Python 3.9 and 3.13.

What they can't check: that Snowflake parses the SQL (the syntax follows Snowflake's documentation for `CREATE FUNCTION ... LANGUAGE JAVASCRIPT` and `LANGUAGE PYTHON`), how fast the functions run there, how Snowflake hands a VARIANT, a GEOGRAPHY or a BINARY to the code (the tests pass what the documentation says: an object or a string, a GeoJSON dict, and a `Uint8Array` or `bytes`), that `TO_GEOGRAPHY` takes every geometry `geotini_geography_json` gives, and the round trip through GEOGRAPHY.
