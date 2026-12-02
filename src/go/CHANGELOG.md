# Changelog

## 0.1.0 (unreleased)

The first release of the Go module `github.com/duoquote/geotini/src/go`: an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0). It needs Go 1.22 or newer and nothing outside the standard library.

- `Encode` and `Decode` for GeoJSON geometries, `[lng, lat]`: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` with holes, `MultiPolygon` and `GeometryCollection`, nested up to 32 deep, empties included, with optional Z and M. The types marshal to and from GeoJSON with `encoding/json`, and `UnmarshalGeometry` reads any of them.
- `EncodeLine` and `DecodeLine` for one line in `[lat, lng]` order, on `[][2]float64`, and `EncodeLinePositions` and `DecodeLinePositions` for lines with Z and M.
- `Options`: `Precision`, `ZPrecision`, `MPrecision`, `Checksum` and `Favor` (`FavorDefault`, `FavorSize`, `FavorSpeed`).
- `Error` with a `Code` for every refusal rule, named as in SPEC.md section 14, and one `Err` variable per code for `errors.Is`.
- `github.com/duoquote/geotini/src/go/orb`, a separate module, converts to and from `github.com/paulmach/orb`.

It passes every case in `vectors/`: the 1,753 encoder strings byte for byte, the 1,683 decoded values bit for bit, and the 1,721 refused strings with their codes. Before release it was also checked against the JavaScript implementation on 110,700 more encodes, 186,153 mutated, cut and random strings decoded by `Decode` and `DecodeLine`, and 303,553 geometries and lines from the research datasets, with no difference.
