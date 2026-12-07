<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini in MongoDB

MongoDB's 2dsphere index only reads GeoJSON, so a geotini string can't take the place of an indexed geometry field. What works is a document with two fields: the string, which holds the geometry exactly, and a small GeoJSON geometry next to it for the index.

```js
{
  name: 'Old Town Hall',
  geom: 'U6-EgwypdYOqxspxuFmpao',
  geom_index: { type: 'Polygon', coordinates: [[[14.422621, 50.085634999987484], [14.422729, 50.085634999987484], ...]] }
}
```

The helpers that build these documents are in both packages, with the same names and the same document layout, so a document written from Node reads in Python and the other way round:

```js
import { toDocument, fromDocument, indexSpec, geoIntersects } from '@duoquote/geotini/mongodb';

await parcels.createIndex(indexSpec());                    // { geom_index: '2dsphere' }
await parcels.insertOne({ name, ...toDocument(geometry, { precision: 6 }) });
for await (const doc of parcels.find(geoIntersects(viewport))) draw(fromDocument(doc));
```

```python
from geotini.mongodb import to_document, from_document, index_spec, geo_intersects

parcels.create_index(index_spec())                         # [('geom_index', '2dsphere')]
parcels.insert_one(dict(name=name, **to_document(geometry, precision=6)))
for doc in parcels.find(geo_intersects(viewport)):
    draw(from_document(doc))
```

With `binary: true` (`binary=True` in Python), `geom` holds the geometry's binary value (SPEC.md section 23) instead of its string: a `Uint8Array` or `bytes`, which the drivers store as BSON Binary. `fromDocument` reads either, because BSON says which one a field holds, so a collection can move from strings to values one document at a time.

Neither imports a MongoDB driver. They build plain objects and dicts, so any driver works. The JavaScript functions are in [src/js](../../src/js#mongodb) and the Python ones in [src/python](../../src/python#mongodb), with the full API.

## The index field

`index` picks what goes next to the string:

- `'bbox'`, the default: the geometry's box, as a polygon. Queries on it are a first pass. `$geoIntersects` finds every geometry that meets the query area, plus some whose box meets it but which don't, so you check those yourself after decoding (with Turf, Shapely, or whatever you use).
- `'centroid'`: one Point. It's the smallest index, and it's what you want for "near me" and "which cell is this in".
- `'geometry'`: the whole geometry, in 2D. Queries are exact, but the document is bigger than plain GeoJSON, because it holds both. It's for when you need exact `$geoWithin` and `$geoIntersects` and still want the string for links and keys.
- `false`: no index field.

`$geoWithin` on a box finds the geometries whose box is inside the area. Every one of those is inside, but a geometry inside an area that isn't a rectangle can have a box that sticks out, and then it's missed. So use `'geometry'` when `$geoWithin` must be complete.

The geometry gets the field as `null` when it has no positions. MongoDB leaves `null` out of a 2dsphere index, so the document is stored and no geo query finds it.

## Boxes on a sphere

MongoDB reads a GeoJSON edge as the shorter great-circle arc between its two positions, not as a straight line in longitude and latitude. A box drawn naively from the minimum and maximum coordinates is wrong in a few ways, and the helpers handle each:

- A great-circle edge bulges toward the pole. A box polygon's edge along 50° N, from one corner to the other, goes north of 50° in between, so a geometry right on the box's south side can fall outside it. The edge nearer the equator is moved toward the equator just enough (`atan(tan(lat) * cos(width / 2))`), and long edges are cut into steps of at most 10°, so it moves at most about a tenth of a degree.
- The geometry's own edges bulge too. A line from 100° W to 100° E along 60° N passes 84° N on the way, and the box includes that.
- The antimeridian. A MultiPolygon with parts at 179° E and 179° W gets a box from 177° E to 178° W, a few degrees wide, not one round the whole world.
- The poles. A polygon that goes round a pole, like Antarctica, gets a cap as its box: one ring along a parallel, near the pole. A box touching a pole gets the pole as one corner, since a ring can't repeat the same point.
- MongoDB reads a ring as the smaller of the two areas it divides the sphere into. A box near half the sphere or more is cut into slices of at most 90° of longitude, as a MultiPolygon.
- A box with no width or height, like a line along a meridian, is widened to about a centimetre, because S2, the library under the 2dsphere index, refuses a ring with no area.

The tests check this against MongoDB itself: up to 8 positions and the middles of up to 8 edges of each of the 2,602 conformance vectors on the globe (29,021 points) must be inside their box as MongoDB reads it. MongoDB accepted every box and every centroid for those vectors and for all 11,967 geometries of the real sets below.

The centroid is the planar one in longitude and latitude, by area, then by length, then the mean of the positions, with the longitudes unwrapped across the antimeridian. It can be outside a concave polygon, but it's always inside the box. A ring that crosses itself can cancel its own area and throw the centroid far away, and then it's the middle of the box.

A position that isn't a longitude and latitude (projected metres, say) can't be indexed, and `toDocument` throws a RangeError (ValueError in Python) unless `index` is false.

## Valid polygons

With `index: 'geometry'` the field is the geometry in 2D with open rings closed, a position repeated in a row dropped, a line of one position as a Point, and empty parts left out. What MongoDB still refuses (a ring that crosses itself, a hole outside its shell) makes the insert fail with "Could not extract geo keys" (MongoDB 9.0's wording). 393 of the 2,602 vectors were refused, all of them polygons, multipolygons and collections with random rings. Of the real geometries, one polygon of the Algonquin Park set was refused, and it's also refused as plain GeoJSON. Its box and centroid go in fine, so `'bbox'` is the way to index geometries you can't fix.

## One document per geometry

The string field holds the canonical string at the settings you pass, written with `favor: 'size'`. A geotini string given as input is written again at those settings, so its own precision and check don't carry over. One geometry is then always one string, and a unique index on it keeps one document per geometry:

```js
await parcels.createIndex({ geom: 1 }, { unique: true });
await parcels.findOne({ geom: key(str, { precision: 6 }) });
```

The canonical encoder is slower than the default one: in the JavaScript package it takes 5 to 17 times as long, depending on the shape. That's on writes only. Reading decodes at full speed.

## Z, M and errors

The string keeps Z and M. The index field is always 2D, because the 2dsphere index reads longitude and latitude only. `fromDocument` decodes with `decode`'s options (`checksum`, `maxLength`, `maxPositions`), and a refused string throws a `GeotiniError` with its code, the same as `decode`. Set them for documents other people can write.

## Storage

I stored 11,967 real geometries, from the research sets the format wasn't tuned on, in MongoDB 9.0.8: plain GeoJSON documents (`{ geom: <GeoJSON> }` with a 2dsphere index on it) against geotini documents with each kind of index field. OpenStreetMap data is at precision 6, Natural Earth at 5, and the GeoJSON holds the same rounded numbers. BSON is the documents' size as the driver encodes them, without `_id`. Stored is WiredTiger's `storageSize` after `fsync`, compressed with snappy, MongoDB's default.

| Layout | BSON | vs GeoJSON | Stored | vs GeoJSON | 2dsphere index |
|---|--:|--:|--:|--:|--:|
| GeoJSON | 11,079,986 | 1.000 | 5,885,952 | 1.000 | 790,528 |
| geotini, no index field | 1,533,445 | 0.138 | 1,662,976 | 0.283 | |
| geotini and bbox | 3,507,773 | 0.317 | 2,297,856 | 0.390 | 753,664 |
| geotini and centroid | 2,407,036 | 0.217 | 1,925,120 | 0.327 | 331,776 |
| geotini and geometry | 12,589,363 | 1.136 | 7,495,680 | 1.273 | 790,528 |
| value, no index field | 1,200,256 | 0.108 | 1,343,488 | 0.228 | |
| value and bbox | 3,174,584 | 0.287 | 1,966,080 | 0.334 | 753,664 |
| value and centroid | 2,073,847 | 0.187 | 1,589,248 | 0.270 | 331,776 |

It depends a lot on the size of the geometries. A box polygon is 5 positions in BSON, about 200 bytes, whatever the geometry, so the box pays off for large geometries and costs more than it saves for small ones:

| Set | Geometries | geotini and bbox, BSON | Stored | geotini and centroid, BSON | Stored |
|---|--:|--:|--:|--:|--:|
| OSM buildings, 5 cities | 2,571 | 0.602 | 0.594 | 0.289 | 0.383 |
| OSM streets, 5 cities | 3,817 | 1.209 | 1.058 | 0.539 | 0.616 |
| OSM points of interest | 2,843 | 1.378 | 1.318 | 1.378 | 1.318 |
| Algonquin lakes and woods | 93 | 0.104 | 0.199 | 0.100 | 0.197 |
| Wellington transit routes | 24 | 0.092 | 0.217 | 0.089 | 0.209 |
| Natural Earth countries | 242 | 0.175 | 0.331 | 0.160 | 0.308 |
| Natural Earth lakes | 412 | 0.295 | 0.425 | 0.205 | 0.368 |
| Natural Earth coastlines | 714 | 0.324 | 0.435 | 0.219 | 0.382 |
| Natural Earth places | 1,251 | 1.362 | 1.308 | 1.362 | 1.308 |

So for points, keep plain GeoJSON in MongoDB, or store the string without an index field. A short street costs more with a box than as GeoJSON, and about half with a centroid. Buildings, polygons and long lines are where the string saves the most. WiredTiger's compression closes some of the gap, since GeoJSON's repeated keys and brackets compress well.

The value rows are `binary: true`: the same documents with the geometry field as BSON Binary. Over every set, the field alone took 0.78 of the string's BSON and 0.81 of its space on disk, and with a centroid the documents took 0.86 and 0.83. By set, without an index field:

| Set | value vs string, BSON | Stored |
|---|--:|--:|
| OSM buildings, 5 cities | 0.826 | 0.865 |
| OSM streets, 5 cities | 0.860 | 0.914 |
| OSM points of interest | 0.915 | 0.889 |
| Algonquin lakes and woods | 0.751 | 0.769 |
| Wellington transit routes | 0.751 | 0.778 |
| Natural Earth countries | 0.752 | 0.772 |
| Natural Earth lakes | 0.767 | 0.828 |
| Natural Earth coastlines | 0.768 | 0.795 |
| Natural Earth places | 0.918 | 0.909 |

A BSON field has a fixed cost of its own, the name, a type byte and a length, and BSON Binary one more byte for its subtype, so short geometries save less than the three quarters the bits do. Long ones come close to it. Every row of the first table is from one run, on MongoDB 9.0.8 with pymongo 4.20.

`bench.py` made these tables. It needs the research repository for the data (see [the integrations README](../README.md#running-it)).

## Tests

`test.mjs` runs the JavaScript helpers through the official Node driver against a real MongoDB: every vector on the globe in with each kind of index and back out exactly, the box holding its geometry as MongoDB reads it, queries across the antimeridian and round the South Pole, a strict-winding polygon larger than a hemisphere, `near` ordering, the unique index, Z and M, and every vector as a value in BSON Binary, read back as a Binary and as a Buffer with `promoteBuffers`, with a unique index on the value. `src/python/tests/test_mongodb.py` does the same through pymongo, and `test_parity.py` checks that the Python index geometries equal the JavaScript ones to 1e-9 degrees on every vector (they're the same code, step for step). CI runs MongoDB 7.0 with the Node driver 6.0 and pymongo 4.0, and the newest of each.
