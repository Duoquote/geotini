# Changelog

## 0.1.0 (unreleased)

The first release of `geotini` for Python: an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0). Pure Python, no dependencies, Python 3.6 and newer.

- `encode` and `decode` for GeoJSON geometries, `[lng, lat]`: Point, MultiPoint, LineString, MultiLineString, Polygon with holes, MultiPolygon and GeometryCollection, nested up to 32 deep, empties included, with optional Z and M. `encode` also takes a Feature, and anything with `__geo_interface__`.
- `encode_line` and `decode_line` for a single line in `[lat, lng]` order.
- Options: `precision`, `z_precision`, `m_precision`, `checksum` (CRC-32C, 6 characters) and `favor` (`'size'` or `'speed'`).
- The encoders are a port of the JavaScript ones, so the same input and options give the same string, byte for byte. Every case in `vectors/` passes.
- `GeotiniError` with a stable `code` for every refusal rule, the same codes as SPEC.md section 14 and every other implementation. It's a `ValueError`.
- Type stubs (`__init__.pyi` and `py.typed`).
- `geotini/__init__.py` picks the implementation. It's always the pure one for now; a compiled `geotini._native` will be used first once there is one, and `GEOTINI_PURE=1` forces pure Python.
