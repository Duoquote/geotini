# Changelog

## 0.1.0 (unreleased)

The first release of `geotini` for Python: an encoder and decoder for the geotini format, version 1 (SPEC.md, a draft until the JavaScript package reaches 1.0). No dependencies, Python 3.1 and newer, compiled from the Rust crate where there's a wheel and pure Python everywhere else.

- `encode` and `decode` for GeoJSON geometries, `[lng, lat]`: Point, MultiPoint, LineString, MultiLineString, Polygon with holes, MultiPolygon and GeometryCollection, nested up to 32 deep, empties included, with optional Z and M. `encode` also takes a Feature, and anything with `__geo_interface__`.
- `encode_line` and `decode_line` for a single line in `[lat, lng]` order.
- Options: `precision`, `z_precision`, `m_precision`, `checksum` (CRC-32C, 6 characters) and `favor` (`'size'` or `'speed'`).
- The encoders are a port of the JavaScript ones, so the same input and options give the same string, byte for byte. Every case in `vectors/` passes.
- `GeotiniError` with a stable `code` for every refusal rule, the same codes as SPEC.md section 14 and every other implementation. It's a `ValueError`.
- Type stubs (`__init__.pyi` and `py.typed`).
- `geotini._native`, PyO3 bindings over the Rust crate in `src/rust`, with the same four functions, results and errors as the pure module (checked against it on every vector and on random and damaged input). It decodes about 10 times and encodes about 30 times faster than pure Python, and releases the GIL for long strings and big geometries.
- Platform wheels with the compiled module for Linux x86_64 and aarch64 (manylinux and musllinux), macOS x86_64 and arm64, and Windows x64 and arm64: one abi3 wheel for CPython 3.9 and newer, and one for free-threaded CPython 3.14 (3.14t). Every other Python and platform gets the pure `py3-none-any` wheel, and the sdist builds the pure package without Rust.
- The pure package runs on every Python 3 from 3.1 on, and the test suite passes on each of them up to 3.14 and 3.14t. Before 3.6, `decode` returns `OrderedDict`s, so the keys come in the same order as on newer versions.
- The pure wheel installs with the newest pip each version can get (6.0.8 on 3.1, 7.1.2 on 3.2), and so does the sdist: it has a `setup.py` for old pips and for the setuptools before 61 that Python 3.8 and older build it with.
- `geotini.implementation` says which one runs, `'native'` or `'pure'`, and `GEOTINI_PURE=1` forces pure Python.
- `geotini._native.encode_ragged` and `decode_ragged` encode and decode a column of geometries in the flat layout of Shapely's `to_ragged_array`, from any buffer (numpy isn't needed). They're for the adapters to come and aren't public API yet.
