<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini in Redis

Redis has no geometry type, only GEO sets of points. So the geometry goes in as a geotini string, in a key or a hash field, and a point for it goes into a GEO set, where GEOSEARCH finds it. Both packages have a small store that does the two together, and a cache keyed by the canonical string:

```js
import { createClient } from 'redis';
import { createStore, cached } from '@duoquote/geotini/redis';

const client = await createClient().connect();
const parcels = createStore(client, { prefix: 'parcel:', geoKey: 'parcels:geo', precision: 6 });

await parcels.set('p1', geometry);       // SET parcel:p1 <string> and GEOADD parcels:geo <centroid> p1, in one MULTI
await parcels.get('p1');                 // the GeoJSON geometry
await parcels.search({ lng: 14.42, lat: 50.08, radius: 500, withGeometry: true });
// [{ id, distance, geometry }, ...], nearest first, distance in metres
```

```python
import redis
from geotini.redis import Store, cached

parcels = Store(redis.Redis(), prefix='parcel:', geo_key='parcels:geo', precision=6)
parcels.set('p1', geometry)
parcels.search(longitude=14.42, latitude=50.08, radius=500, with_geometry=True)
```

You pass the client: node-redis 4 or newer, or ioredis 5 or newer, in Node, and redis-py 4.0 or newer in Python.

`createStore(client, { binary: true })` (`Store(client, binary=True)`) keeps each geometry's binary value (SPEC.md section 23) instead of its string. Redis strings are binary-safe, so the value goes in as it is, and the store reads it back as bytes whatever the client is set to: `callBuffer` on ioredis, `returnBuffers` on node-redis 4, a type mapping of blob strings to `Buffer` on node-redis 5 and newer, and `NEVER_DECODE` on redis-py, which has it from 4.1 (on 4.0, give a binary store a client without `decode_responses`). `getString` converts a value to its string, and the cache keeps strings either way. The helpers send raw commands through it, so nothing is imported. The full API is in [src/js](../../src/js#redis) and [src/python](../../src/python#redis).

## Keys, hashes and the GEO set

By default each geometry is its own key, `prefix + id`. With `hash: 'parcels'` they're fields of one hash. The point goes into the GEO set `geoKey` (`prefix + 'geo'` unless you name it, `false` for none), under the id. Writing a geometry and its point is one MULTI, so a reader never sees one without the other, and `delete` removes both.

The point is the centroid: planar, by area, then length, then the mean of the positions, with longitudes unwrapped across the antimeridian. It's the same function as MongoDB's `'centroid'` index, and the same in both packages. Redis keeps GEO points as 52-bit geohashes in Web Mercator's range, so latitudes beyond ±85.05112878° go in at that latitude. A geometry without positions gets no point, and its old one is removed. `set(id, geometry, { point: [lng, lat] })` (`point=(lng, lat)` in Python) puts in a point of your choice.

A point near the antimeridian is found from both sides: a search from 179.99° E finds the centroid of a Fiji multipolygon at 179.86° W. One thing I ran into: GEOSEARCH from exactly 180° found nothing in Redis 6.2 and 8.12, where -180° works.

GEOSEARCH needs Redis 6.2 or newer. Valkey works too, and CI runs it.

## The cache

`cached(client, geometry, compute, { to })` looks a geometry up by its canonical string, and stores `compute(geometry)` there when it's missing, with `ttl` in seconds if given. The key is the canonical string at the settings in `to`, the ones your application fixes, so the same geometry written by anyone, at any precision or with a check, is one key:

```js
const area = await cached(client, str, (g) => String(turf.area(g)), { to: { precision: 6 }, ttl: 3600 });
```

`to` is required. A key at each string's own settings would give one geometry several keys. `cacheKey` gives the key alone. Values are strings; serialize anything else yourself.

## Decoding and errors

Everything that reads a string takes `decode`'s options (`decode: { checksum, maxLength, maxPositions }` on a store, the options themselves on `cacheKey` and `cached`), and a refused string throws a `GeotiniError` with its code. Strings are written canonically at the store's settings, with `favor: 'size'`, so two stores with the same settings write the same string for the same geometry.

## Memory

I wrote the same 11,967 real geometries as the [MongoDB measurement](../mongodb#storage) to Redis 8.12, as minified GeoJSON, as geotini strings and as their binary values, and summed `MEMORY USAGE` (with `SAMPLES 0`, so every field counts) in three layouts: a key per geometry, one hash per set, and hashes of 100 fields each.

| Layout | GeoJSON | geotini | Ratio | Values | Ratio | Values vs strings |
|---|--:|--:|--:|--:|--:|--:|
| A key per geometry | 8,839,199 | 1,951,465 | 0.221 | 1,602,646 | 0.181 | 0.821 |
| One hash per set | 8,863,947 | 1,933,182 | 0.218 | 1,577,272 | 0.178 | 0.816 |
| Hashes of 100 fields | 8,732,478 | 1,707,201 | 0.196 | 1,315,153 | 0.151 | 0.770 |

By set, a key per geometry and hashes of 100:

| Set | Geometries | Keys | Hashes of 100 |
|---|--:|--:|--:|
| OSM buildings, 5 cities | 2,571 | 0.216 | 0.176 |
| OSM streets, 5 cities | 3,817 | 0.324 | 0.230 |
| OSM points of interest | 2,843 | 0.535 | 0.271 |
| Algonquin lakes and woods | 93 | 0.137 | 0.137 |
| Wellington transit routes | 24 | 0.115 | 0.116 |
| Natural Earth countries | 242 | 0.245 | 0.246 |
| Natural Earth places | 1,251 | 0.533 | 0.259 |

Small values gain twice in small hashes. Redis keeps a hash as a listpack while it has at most 128 fields and no value longer than 64 bytes, which costs much less than a hash table. A point is about 10 characters as geotini and 50 as GeoJSON, both under 64, so both are listpacks and the ratio is that of the bytes. 8 of the 26 hashes of building strings fit, and none of the GeoJSON ones. With a key per geometry, the key's own overhead (about 40 bytes) is most of a point's cost, so points only get to 0.53 there.

Values gain over strings the same way, by set from 0.73 (transit routes) to 0.86 (points) in hashes of 100 fields. More of them fit in a listpack, too: 12 of the 26 hashes of buildings and 25 of the 39 of streets, where strings fit 8 and 19. With a key per geometry, Points gain nothing (0.999): Redis's allocator rounds a value of 7 bytes and one of 10 up to the same size, as far as I can tell, so only the hashes show their 3 bytes.

The GEO set of all 11,967 centroids took 275,527 bytes, about 23 bytes each, the same for either format.

`bench.py` made these tables, with the research data (see [the integrations README](../README.md#running-it)).

## A Redis module

A native Redis module could decode inside Redis: GEOADD straight from a string, or a command that returns GeoJSON. It's possible, on top of the C interface ([libgeotini](../../src/c)), but I haven't written one. The store above does the same with one round trip more. If you need it, open an issue.

## Tests

`test.mjs` runs the JavaScript store and cache through node-redis and ioredis against a real Redis: every conformance vector in keys and in a hash, back exactly, with its point in the GEO set where GEOPOS gives it back; searches by radius, box and member, across the antimeridian; and the cache's keys and expiry, and every vector as a value in a binary store, read back with buffer replies. `src/python/tests/test_redis.py` does the same through redis-py, with `decode_responses` off and on. CI runs Redis 6.2 with node-redis 4.0, ioredis 5.0 and redis-py 4.0, Redis 7.4 with node-redis 5.0, the newest Redis and Valkey with the newest clients.
