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

It passes every case in `vectors/`: the 1,780 encoder strings byte for byte, the 1,710 decoded values bit for bit, and the 1,721 refused strings with their codes, on Java 8, 17 and 21. Before release it was also compared with the JavaScript implementation on 263,484 random encodes and 577,595 decodes of random, mutated and cut strings, with no difference in a string, a number or an error code, and fuzzed with 10 million strings.
