# geotini for Python

`geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It has no dependencies and runs on Python 3.1 and newer. The format is described in [SPEC.md](https://github.com/Duoquote/geotini/blob/main/SPEC.md).

```sh
pip install geotini
```

On CPython 3.9 and newer, on the common platforms, pip installs a compiled version built from the Rust crate in this repository. Everywhere else it installs the pure Python one. Both give the same results and the same errors. The compiled one decodes about 10 times faster and encodes about 30 times faster. [Compiled and pure](#compiled-and-pure) has the details.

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

`decode(s)` returns the geometry as a dict, with lists for coordinates. The precision travels in the string. Before Python 3.6 the dict is an `OrderedDict` ([Old Pythons](#old-pythons) says why).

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

## Compiled and pure

There are two implementations in the package. `geotini._native` is compiled from the Rust crate in `src/rust` with PyO3, and `geotini/_pure.py` is plain Python. `import geotini` uses the compiled one when it's there, and the pure one otherwise:

```python
import geotini
geotini.implementation  # 'native' or 'pure'
```

They're meant to be interchangeable. Same strings, same dicts and lists back (floats in the same places, keys in the same order), the same `GeotiniError` codes, and `TypeError` or `ValueError` for the same bad input. The test suite checks this on every vector, on a few thousand random geometries and lines, and on damaged copies of their strings.

Setting `GEOTINI_PURE=1` before the import makes it use pure Python, which is handy for comparing the two or ruling out the compiled code when something looks wrong.

PyPI has compiled wheels for:

- Linux x86_64 and aarch64, both glibc (manylinux) and musl (musllinux)
- macOS x86_64 and arm64
- Windows x64 and arm64

Each platform gets one abi3 wheel, which works on CPython 3.9 (the oldest version PyO3 supports) and every newer version, and one wheel for free-threaded CPython 3.14 (`3.14t`), which can't load abi3 wheels. The compiled module releases the GIL for long strings and big geometries, and on 3.14t it runs in parallel threads without turning the GIL back on.

Everything else gets the pure wheel: Python 3.1 to 3.8, PyPy, other platforms, and free-threaded builds other than 3.14t. pip picks it on its own, because the compiled wheels' tags don't match there. The sdist builds the same pure package and needs no Rust, so `pip install --no-binary geotini geotini` also gives pure Python.

To build the compiled wheel yourself, you need Rust 1.85 or newer and [maturin](https://www.maturin.rs). From `src/python`:

```sh
pip install maturin
maturin build --release --out dist     # a wheel for this platform and Python
maturin develop --release              # or build it into the active virtualenv
```

The pure wheel and the sdist come from `python build_pure.py` (it needs Python 3.11 or newer and `pip install build`), which writes them to `dist/` the same way CI does.

`geotini._native` also has two batch functions, `encode_ragged` and `decode_ragged`, for the Shapely, GeoPandas and GeoArrow adapters I'm planning. They take and return a column of geometries as flat buffers, in the layout of Shapely's `to_ragged_array`. They're not public API yet and may change, but `help(geotini._native.encode_ragged)` describes them.

## Old Pythons

The pure package runs on every Python 3 from 3.1 on, and CI runs the whole test suite on each of them: 3.3 to 3.9 in the official Docker images, and 3.1 and 3.2 built from python.org's source, because 3.1 never had an image and current Docker can't pull the one for 3.2. Python 3.0 doesn't work. It has no `int.bit_length`, which the encoder and decoder call in their inner loops, and I don't think a release that 3.1 replaced seven months later is worth slowing those loops down for.

The pure wheel installs with the newest pip each version can get: 6.0.8 on 3.1, 7.1.2 on 3.2, 10.0.1 on 3.3, 19.1.1 on 3.4, 20.3.4 on 3.5, 21.3.1 on 3.6, 24.0 on 3.7 and 25.0.1 on 3.8. The sdist installs on all of them too. Python 3.9 and newer build it with the newest setuptools. Older ones use setuptools 60 or older and the sdist's `setup.py`, because setuptools 61 to 76 refuse the `license` line in `pyproject.toml`, and setuptools 77 needs 3.9.

One thing is different before 3.6: plain dicts don't keep their keys in the order they were added, so `decode` returns `collections.OrderedDict` there. It's still a dict and compares equal to the plain one, and `json.dumps` writes `"type"` first, the same as on newer versions.

The code for old versions doesn't slow down new ones. Where a built-in is missing (`int.from_bytes` on 3.1, for example), the package picks a replacement once, at import, and nothing changed inside the encoder's or decoder's loops. I ran `bench/bench.py` against the code from before this support, alternating the two in fresh processes, on 3.8, 3.12, 3.13 and 3.14: averaged over every row, the difference was 0.1 to 1.3%, about as much as the old code differs from itself between runs (0.1 to 0.8%).

## Speed

Nanoseconds per point on one Windows machine, CPython 3.12, the median of 7 runs of `bench/bench.py` (run it from `src/python`). The lines are synthetic GPS tracks at precision 5. `polyline` is the `polyline` package on PyPI, Google's encoded polyline in pure Python, timed on the same lines:

| ns per point | compiled encode | compiled decode | pure encode | pure decode | polyline encode | polyline decode |
|---|--:|--:|--:|--:|--:|--:|
| line, 10 points | 119 | 82 | 3,565 | 1,116 | 1,505 | 773 |
| line, 100 points | 87 | 64 | 3,165 | 681 | 1,324 | 660 |
| line, 1,000 points | 63 | 66 | 1,737 | 560 | 1,273 | 653 |

Geometries:

| ns per point | compiled encode | compiled decode | pure encode | pure decode |
|---|--:|--:|--:|--:|
| building, a Polygon of 5 points | 175 | 161 | 5,133 | 2,574 |
| MultiPolygon of 100 buildings | 84 | 106 | 3,394 | 1,995 |
| LineString, 1,000 points | 59 | 66 | 1,753 | 621 |
| LineString with Z, 1,000 points | 146 | 94 | 10,864 | 1,404 |
| GeometryCollection, mixed | 103 | 77 | 4,638 | 1,270 |

The compiled encoder is 28 to 74 times faster than the pure one, and the compiled decoder 8 to 19 times. Decoding is limited by Python itself: most of the time goes to creating the lists and floats you get back. The Rust decoder reads a 1,000-point line in about 9 ns per point, and building the result takes as long as `[[a, b] for a, b in points]` would in Python. So decoding is about as fast as it can get while it returns plain lists.

In pure Python, decoding a line takes about as long as decoding the same line as a Google polyline, and encoding 1.3 to 2.8 times as long, because the encoder estimates which predictor and which Rice parameter to use for every block, where a polyline just writes the deltas. Small geometries cost more per point because every string has a fixed cost: the header, the first position and the mode choice. Z and M take the general encoder, which tries three predictors with exact costs, so they encode slower than 2D. Python 3.8 is 10 to 50% slower than 3.12 on the pure version.

## Tests

From `src/python`:

```sh
python -m unittest
```

The tests read the conformance vectors in the repository's `vectors/` folder: every encode, decode and invalid case, the same files the JavaScript package passes. They also round-trip every geometry type, fuzz the decoder with random and damaged strings, and check that forged counts are refused before anything is allocated. With the compiled module built (`maturin develop`), they run against both implementations and compare them, and fuzz the compiled decoder too. CI runs them on every wheel it builds.

MIT license.
