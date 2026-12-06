# Changelog

## Unreleased

- The jars and the sources jars carry the MIT license text as `META-INF/LICENSE`. In 0.1.0 only the POM named the license.

## 0.1.0 (2026-12-06)

The first release of the Java library: `io.github.duoquote:geotini`, an encoder and decoder for the geotini format, version 1 (SPEC.md, a release candidate until the JavaScript package reaches 1.0), and `io.github.duoquote:geotini-jts`, conversions to and from JTS. It's pure Java, compiled for Java 8, with no runtime dependencies.

- `Geotini.encode` and `Geotini.decode` for all seven GeoJSON geometry types in `[lng, lat]` order, empties included, collections nested up to 32 deep, with optional Z and M. Precision 0 to 15, rounded half away from zero.
- `Geotini.encodeLine` and `Geotini.decodeLine` for one line in `[lat, lng]` order on `double[][]`, and `encodeLineFlat` and `decodeLineFlat` on one flat `double[]`. A line and the LineString with the same positions give the same string, at every setting.
- Immutable geometry classes (`Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon`, `MultiPolygon`, `GeometryCollection`) over `Coords`, a flat sequence of positions.
- `Options` with a builder: `precision`, `zPrecision`, `mPrecision`, `checksum` (`Checksum.NONE`, `SHORT` or `FULL`) and `favor` (`Favor.DEFAULT`, `SIZE`, `SPEED`). A value outside an option's values throws `IllegalArgumentException` when it's set.
- `Favor.SIZE` is the canonical encoder of SPEC.md section 16.4, and writes the same string as every other implementation. It also writes every wide string and every string with Z or M. The default and `SPEED` encoders are ports of the JavaScript ones and write what they write today, but their strings aren't normative.
- `DecodeOptions` for every decode method: `requireChecksum`, `maxLength` (2^24 by default, the UTF-8 bytes of a string or the bytes of a value) and `maxPositions` (2^20 by default), counted as SPEC.md section 14 says. A string over a limit is refused with `LIMIT_EXCEEDED`.
- `Geotini.canonical(s)`, the canonical string at the string's own settings, and `Geotini.canonical(s, to)` at settings the caller fixes, both with optional `DecodeOptions`.
- `GeotiniException`, unchecked, with a `Code` for every refusal rule, named as in SPEC.md section 14, and codes of its own for input the format can't hold.
- `GeoJson.parse` and `GeoJson.write`, and `Geotini.encodeGeoJson` and `decodeToGeoJson`, with a small JSON reader inside the library.
- `Encoder` and `Decoder`, which keep their buffers between calls. The static methods are thread-safe.
- `geotini-jts`: `GeotiniJts.toJts`, `fromJts`, `encode` and `decode` for JTS 1.20 geometries, keeping Z, and M when there's Z, and `decode(s, options, factory)` with decoder options. It works with GeoTools as it is, since GeoTools geometries are JTS geometries; the README shows how, and `src/java/geotools` tests it on GeoTools 30.5 and 35.2. There's no separate GeoTools artifact.

- The binary form of SPEC.md section 23: the same bits 8 to a byte, about three quarters of the string's length, for columns and fields that store bytes as they are. `Geotini.encodeValue`, `encodeLineValue` and `encodeLineFlatValue` write a `byte[]`; `decodeValue`, `decodeLineValue`, `decodeLineFlatValue`, `canonicalValue` and `fromValue` read a `byte[]`, a `byte[]` with an offset and a length, or a `ByteBuffer` from its position to its limit without moving them; `toValue` and `fromValue` convert between the forms. A value's check is the CRC-32C of its bytes, 2 bytes short or 4 full, and `maxLength` counts bytes. `Encoder` and `Decoder` have the same methods, and `GeotiniJts` has `encodeValue` and `decodeValue`.

It passes every case in `vectors/`: the 1,703 canonical encoder strings byte for byte, the 4,416 decoded values bit for bit with their canonical strings, and the 3,270 refused strings with their codes, the 130 cases with decoder options included, and for the binary form the value of each of those cases, the 38 values of `binary-decode.json` and the 5,930 refused values of `binary-invalid.json`, on Java 8, 17 and 21.

### The format change

The library was first written against a draft of the format, and was brought to the release candidate before its first release. Strings of the draft don't all decode now. What changed:

- The extended header ends in a 2-bit check field: none, the short check (2 characters, the 12 high bits of the CRC-32C) or the full one. The header's fields are judged in a fixed order, with the check verified first. `hasM` without `hasZ` is `UNSUPPORTED_VERSION`.
- The short codes of a first position start at an offset for every precision from 0 to 7, not only 5 and 6.
- A long-form Rice parameter can be -1 or -2.
- Split modes (2, 3 and 5) are allowed in wide strings, and `BAD_MODE` is gone. Ortho takes a path that starts beyond 90 degrees as planar, and slope-fold folds every step.
- A count that the rest of the string can't hold is `TRUNCATED`, not `COUNT_TOO_LARGE`.
- A string spells its geometry one way: a mode without a step, an open path that ends on its first point, and options the string doesn't use (`wide`, `openRings`, `hasZ`, a predictor bit) are `NON_CANONICAL`.
- `LIMIT_EXCEEDED` replaces this library's own `INPUT_TOO_LONG`, and `INVALID_PRECISION` is gone: options throw `IllegalArgumentException`.

Fixed before the release: a string can pass the bounds rule (SPEC.md section 15) at every level at once and still be refused right after its counts. 32 nested GeometryCollections of 1.5 million members each fit in a megabyte, and so does a path of 24 million points. `Decoder` made an array from each count before it read anything: 385 MB for the path, 193 MB for the collections and 589 MB for collections around a MultiPolygon, all for one megabyte that is refused in the end, and an `OutOfMemoryError` instead of a `GeotiniException` on a small heap. Now a collection or a polygon sizes at most 1,024 parts up front, a MultiLineString or MultiPolygon at most 1,024 or one per 32 bits left, and a path at most 65,536 positions, or all of them when it has no more values than bits left (2 values a position, 3 with Z, 4 with Z and M). The arrays grow with what is decoded. With the limits lifted, the same strings allocate at most a few megabytes, and a string built to sit just under those limits about 50 bytes a character. With the default `maxPositions` they're refused at the count. Real strings use more bits per part and per value, so they keep their exact size. `BombTest` checks them at 10 kB, 100 kB and 1 MB with the thread allocation counter.
