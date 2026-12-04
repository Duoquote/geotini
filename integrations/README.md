# Integrations

How to keep geotini strings in databases and warehouses that don't know the format: MongoDB, Redis, BigQuery and Snowflake.

- [MongoDB](mongodb): documents with the string, or its binary value as BSON Binary, and a small GeoJSON field for the 2dsphere index. The helpers are in the JavaScript package (`@duoquote/geotini/mongodb`) and the Python one (`geotini.mongodb`).
- [Redis](redis): strings or binary values in keys or hashes, a point per geometry in a GEO set for GEOSEARCH, and a cache keyed by the canonical string. `@duoquote/geotini/redis` and `geotini.redis`.
- [BigQuery](bigquery): JavaScript UDFs with the codec in them, and GEOGRAPHY in and out through GeoJSON. Each has a twin for BYTES columns of binary values.
- [Snowflake](snowflake): the same as JavaScript UDFs, or as Python UDFs over the pure Python package in a stage, with twins for BINARY columns.

For desktop GIS:

- [QGIS](qgis): a plugin with expression functions, Processing algorithms and copy and paste.
- [GDAL/OGR](gdal): a read-only driver in Python for `.geotini` files and text fields of other sources, and recipes for the SQLite extension in `ogr2ogr`.
- [ArcGIS Pro](arcgis): a Python toolbox, tested against a stand-in for arcpy only.

Those three carry the pure Python package, copied by `vendor/vendor.py` at the version `vendor/pin.json` pins, and have their own CI workflow, `.github/workflows/gis.yml`.

The code people import lives in the packages under `src/`, like the map adapters do. This folder has what doesn't belong to one package: the tests against real servers, the storage measurements, and the build of the warehouse functions, which takes the JavaScript codec and the Python package both. That's why it's a folder of its own and not part of `src/`, where each folder is one implementation with its own release. It has its own CI workflow, `.github/workflows/integrations.yml`.

## Running it

```sh
cd integrations
npm ci
docker run -d --rm -p 27017:27017 mongo
docker run -d --rm -p 6379:6379 redis
node --test mongodb/test.mjs redis/test.mjs udf/test.mjs
```

The servers' addresses come from `GEOTINI_MONGODB_URL` and `GEOTINI_REDIS_URL`, and default to the ports above. The Python tests are in the package's suite and run against the same servers when those variables are set:

```sh
cd src/python
GEOTINI_MONGODB_URL=mongodb://127.0.0.1:27017 GEOTINI_REDIS_URL=redis://127.0.0.1:6379 python -m unittest tests.test_mongodb tests.test_redis
```

The storage numbers in the MongoDB and Redis pages come from `mongodb/bench.py` and `redis/bench.py`, on sets made by `scripts/research-data.mjs` from the research repository the format was designed in. It isn't public, so the numbers can't be reproduced from this repository alone. The sets are the ones the format was never tuned on.

## What's tested where

| | MongoDB | Redis | BigQuery | Snowflake |
|---|---|---|---|---|
| Real server in CI | 7.0 and the newest (9.0 when written) | 6.2, 7.4, the newest (8.12) and Valkey | no | no |
| Node driver | `mongodb` 6.0 and the newest (7.9) | `redis` 4.0, 5.0 and 6.4, `ioredis` 5.0 and 6.1 | | |
| Python driver | `pymongo` 4.0 and the newest (4.20) | `redis` 4.0 and the newest (8.2) | | |
| Without the service | the document and filter helpers, in both packages' suites | the store and cache against a stand-in, in both suites | every function in a bare V8 context, on every vector | the same, plus the Python UDFs from the built zip |

BigQuery and Snowflake never ran during this work. Their pages say exactly what the stand-in checks and what it can't.
