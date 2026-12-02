# Changelog

## 0.1.0 (unreleased)

The first release of the Go module `github.com/duoquote/geotini/src/go`: an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0). It needs Go 1.22 or newer and nothing outside the standard library.

- `Encode` and `Decode` for GeoJSON geometries, `[lng, lat]`: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` with holes, `MultiPolygon` and `GeometryCollection`, nested up to 32 deep, empties included, with optional Z and M. The types marshal to and from GeoJSON with `encoding/json`, and `UnmarshalGeometry` reads any of them.
- `EncodeLine` and `DecodeLine` for one line in `[lat, lng]` order, on `[][2]float64`, and `EncodeLinePositions` and `DecodeLinePositions` for lines with Z and M.
- `Options`: `Precision`, `ZPrecision`, `MPrecision`, `Checksum` and `Favor` (`FavorDefault`, `FavorSize`, `FavorSpeed`).
- `Error` with a `Code` for every refusal rule, named as in SPEC.md section 14, and one `Err` variable per code for `errors.Is`.
- `github.com/duoquote/geotini/src/go/orb`, a separate module, converts to and from `github.com/paulmach/orb`.

It passes every case in `vectors/`: the 1,780 encoder strings byte for byte, the 1,710 decoded values bit for bit, and the 1,775 refused strings with their codes. Before release it was also checked against the JavaScript implementation on 110,700 more encodes, 186,153 mutated, cut and random strings decoded by `Decode` and `DecodeLine`, and 303,553 geometries and lines from the research datasets, with no difference.

Fixed before release: on arm64, ppc64le, s390x and riscv64, and on amd64 built with `GOAMD64=v3`, the compiler fused the rounding step `x * 10^p + 0.49999999999999994` into one multiply-add, skipping the rounding of the product, so some half-way values rounded one lower than in JavaScript: 48.05 at precision 1 became 480 instead of 481. The products are now converted explicitly, which forces the rounding. `TestNoFusedMultiplyAdd` cross-compiles the package for those five targets and fails on any fused instruction, `TestHalfwayRounding` checks 14 such values at precisions 1 to 7 against the JavaScript encoder's strings, and CI also runs on arm64 Linux.

Also fixed before release: a string can pass the bounds rule (SPEC.md section 15) at every level at once and still be refused right after its counts. 32 nested GeometryCollections of 1.5 million members each fit in a megabyte, and so does a path of 24 million points. `Decode` made a slice from each count before it read anything, and allocated 769 MB for the collections, 385 MB for the path and 1.2 GB for collections around a MultiPolygon, all for one megabyte that is refused in the end. Now a collection or a polygon sizes at most 1,024 parts up front, a MultiLineString or MultiPolygon at most 1,024 or one per 32 bits left, and a path at most 65,536 positions or one per 2 bits left, and the slices grow with what is decoded. The same strings allocate at most 2.5 MB, and a string built to sit just under those limits about 50 bytes a character. Real strings use more bits per part and per point, so they keep their exact size: growing past 65,536 positions instead cost 6% on lines of 200,000 points. `TestBombCountsWithNothingBehind` checks them at 10 kB, 100 kB and 1 MB with `runtime.MemStats`.
