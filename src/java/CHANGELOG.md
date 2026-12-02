# Changelog

## 0.1.0 (unreleased)

The first release of the Java library: `io.github.duoquote:geotini`, an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0), and `io.github.duoquote:geotini-jts`, conversions to and from JTS. It's pure Java, compiled for Java 8, with no runtime dependencies.

- `Geotini.encode` and `Geotini.decode` for all seven GeoJSON geometry types in `[lng, lat]` order, empties included, collections nested up to 32 deep, with optional Z and M. Precision 0 to 15, rounded half away from zero.
- `Geotini.encodeLine` and `Geotini.decodeLine` for one line in `[lat, lng]` order on `double[][]`, and `encodeLineFlat` and `decodeLineFlat` on one flat `double[]`.
- Immutable geometry classes (`Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon`, `MultiPolygon`, `GeometryCollection`) over `Coords`, a flat sequence of positions.
- `Options` with a builder: `precision`, `zPrecision`, `mPrecision`, `checksum` and `favor` (`Favor.DEFAULT`, `SIZE`, `SPEED`). All three encoders write the same strings as the JavaScript package, byte for byte.
- `GeotiniException`, unchecked, with a `Code` for every refusal rule, named as in SPEC.md section 14, and codes of its own for input the format can't hold.
- `GeoJson.parse` and `GeoJson.write`, and `Geotini.encodeGeoJson` and `decodeToGeoJson`, with a small JSON reader inside the library.
- `Encoder` and `Decoder`, which keep their buffers between calls. The static methods are thread-safe.
- `geotini-jts`: `GeotiniJts.toJts`, `fromJts`, `encode` and `decode` for JTS 1.20 geometries, keeping Z, and M when there's Z.

It passes every case in `vectors/`: the 1,780 encoder strings byte for byte, the 1,710 decoded values bit for bit, and the 1,775 refused strings with their codes, on Java 8, 17 and 21. Before release it was also compared with the JavaScript implementation on 263,484 random encodes and 577,595 decodes of random, mutated and cut strings, with no difference in a string, a number or an error code, and fuzzed with 10 million strings.

Fixed before the release: a string can pass the bounds rule (SPEC.md section 15) at every level at once and still be refused right after its counts. 32 nested GeometryCollections of 1.5 million members each fit in a megabyte, and so does a path of 24 million points. `Decoder` made an array from each count before it read anything: 385 MB for the path, 193 MB for the collections and 589 MB for collections around a MultiPolygon, all for one megabyte that is refused in the end, and an `OutOfMemoryError` instead of a `GeotiniException` on a small heap. Now a collection or a polygon sizes at most 1,024 parts up front, a MultiLineString or MultiPolygon at most 1,024 or one per 32 bits left, and a path at most 65,536 positions or one per 2 bits left, and the arrays grow with what is decoded. The same strings allocate at most 2.5 MB, and a string built to sit just under those limits about 50 bytes a character. Real strings use more bits per part and per point, so they keep their exact size. `BombTest.countsWithNothingBehindThemAllocateLittle` checks them at 10 kB, 100 kB and 1 MB with the thread allocation counter.
