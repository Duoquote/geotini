# geotini for Python

`geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It's pure Python with no dependencies, and runs on Python 3.6 and newer. The format is described in [SPEC.md](https://github.com/Duoquote/geotini/blob/main/SPEC.md).

```sh
pip install geotini
```

This is a port of the JavaScript package, `@duoquote/geotini`. For the same input and options it writes the same string, byte for byte, so a link made in the browser and one made on the server match.

## Usage

```python
import geotini

geotini.encode({'type': 'Point', 'coordinates': [13.40495, 52.52001]})
# 'DZqSC6hPP'

geotini.decode('TKxjLqBqz8ABYgECRc8-ULQIUA')
# {'type': 'Polygon', 'coordinates': [
#   [[0.0, 0.0], [0.001, 0.0], [0.001, 0.001], [0.0, 0.001], [0.0, 0.0]],
#   [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]]]}

geotini.encode(track, precision=6, z_precision=1)  # [lng, lat, elevation] at 0.1 m
geotini.encode(geometry, checksum=True)            # 6 more characters, and a damaged copy is refused
```

`encode` takes a GeoJSON geometry as a dict, a Feature (it uses the Feature's geometry), or any object with `__geo_interface__`, so a Shapely geometry works directly. Lists and tuples both work for coordinates.

For a single line in polyline order, `[lat, lng]`, there's `encode_line` and `decode_line`:

```python
geotini.encode_line([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])
# 'JXO9tgHjZgAJOtsCSe-KJgFAo4'
geotini.decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4')
# [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
```

## API

`encode(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)` returns the string. Coordinates are `[lng, lat]`, then `z` and `m`.

`decode(s)` returns the geometry as a dict, with lists for coordinates. The precision travels in the string.

`encode_line(points, precision=5, ..., checksum=False, favor=None)` takes `[lat, lng]` points and writes a LineString.

`decode_line(s)` returns `[[lat, lng], ...]`. Any other geometry type raises `GeotiniError` with code `WRONG_TYPE`.

`GeotiniError` is what decoding raises for a string that isn't valid. It's a `ValueError`, and its `code` says why: `TRUNCATED`, `BAD_CHARACTER`, `TRAILING_DATA`, `CHECKSUM`, `NON_CANONICAL`, `COUNT_TOO_LARGE`, `OUT_OF_RANGE`, `UNSUPPORTED_VERSION` and a few more, listed in SPEC.md section 14. The codes are the same in every implementation. Encoding raises `TypeError` for input that isn't a geometry and `ValueError` for coordinates it can't hold.

The options:

- `precision` is the number of decimals kept, from 0 to 15. The default is 5, about a metre. 6 is about 10 cm, 7 about a centimetre.
- `z_precision` and `m_precision` are the decimals for the third and fourth values. They default to `precision`. A Unix time in seconds needs `m_precision=0`. `encode_line` takes them too, for lines with a third or fourth value.
- `checksum=True` adds a CRC-32C in 6 more characters. It's worth it when strings get typed or copied by hand.
- `favor` picks the encoder's trade-off: `'size'` for strings about 1% smaller and a slower encode, `'speed'` for a faster encode and strings 3 to 4% larger. All three decode the same way.

## Precision

Rounding is half away from zero, the same as Google's polyline algorithm. Decoding divides each integer by 10 to the precision in one float division, and Python floats are IEEE doubles like JavaScript numbers, so the numbers you get back are exactly the ones the JavaScript package and [polytini](https://github.com/Duoquote/polytini) give, to the last bit.

Each rounded value has to fit in 2^50, or `encode` raises `ValueError`. At precision 7 that's any coordinate on Earth; at precision 15 it's only values up to about 1.1.

A decoder never produces more than 24 points per character, and it checks every count before it builds anything, so a forged string can't make it allocate a huge list.

## Speed

Nanoseconds per point on one Windows machine, Python 3.12, median of 7 runs of `bench/bench.py` (run it from `src/python`). The lines are synthetic GPS tracks at precision 5. `polyline` is the `polyline` package on PyPI, Google's encoded polyline in pure Python, timed on the same lines:

| ns per point | encode | decode | polyline encode | polyline decode |
|---|--:|--:|--:|--:|
| line, 10 points | 3,433 | 1,085 | 1,646 | 948 |
| line, 100 points | 3,732 | 733 | 1,338 | 704 |
| line, 1,000 points | 1,703 | 585 | 1,341 | 671 |

Decoding a line takes about as long as decoding the same line as a Google polyline, a bit more for short ones and a bit less for long ones. Encoding takes 1.3 to 2.8 times as long, because the encoder estimates which predictor and which Rice parameter to use for every block, where a polyline just writes the deltas. `favor='speed'` cuts encoding by 10 to 40% on these lines.

Geometries:

| ns per point | encode | decode | encode, `favor='speed'` |
|---|--:|--:|--:|
| building, a Polygon of 5 points | 4,970 | 2,313 | 2,992 |
| MultiPolygon of 100 buildings | 3,419 | 2,093 | 2,262 |
| LineString, 1,000 points | 1,937 | 569 | 1,596 |
| LineString with Z, 1,000 points | 12,243 | 1,645 | 12,865 |
| GeometryCollection, mixed | 4,566 | 1,072 | 3,653 |

Small geometries cost more per point because every string has a fixed cost: the header, the first position and the mode choice. Z and M take the general encoder, which tries three predictors with exact costs, so they encode several times slower than 2D. Python 3.8 is 10 to 50% slower than 3.12 on most of these.

## Pure Python now, compiled later

`geotini/__init__.py` picks the implementation. Today it's always the pure Python one in `geotini/_pure.py`. A compiled module, `geotini._native`, is planned: once it ships it'll be tried first, and anything it doesn't provide still comes from pure Python. Setting `GEOTINI_PURE=1` skips it. `geotini.implementation` says which one you got.

## Tests

From `src/python`:

```sh
python -m unittest
```

The tests read the conformance vectors in the repository's `vectors/` folder: every encode, decode and invalid case, the same files the JavaScript package passes. They also round-trip every geometry type, fuzz the decoder with random and damaged strings, and check that forged counts are refused before anything is allocated.

MIT license.
