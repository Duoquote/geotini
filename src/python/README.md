<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for Python

`geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It has no dependencies and runs on Python 3.1 and newer. The format is described in [SPEC.md](https://github.com/Duoquote/geotini/blob/main/SPEC.md).

```sh
pip install geotini
```

It's on [PyPI](https://pypi.org/project/geotini/). On the common platforms pip installs a compiled version built from the Rust crate in this repository: on CPython 3.9 and newer, and on older versions down to 3.5 on Linux and 3.3 on Windows, as long as pip itself isn't too old. Everywhere else it installs the pure Python one. Both give the same results and the same errors. The compiled one decodes about 10 times faster and encodes about 30 times faster. [Compiled and pure](#compiled-and-pure) has the details, and [Old Pythons](#old-pythons) says which version gets what.

This is a port of the JavaScript package, `@duoquote/geotini`. With `favor='size'` it writes the canonical string of SPEC.md section 16.4, the one string every implementation writes for the same geometry and options, so a key made in the browser and one made on the server match. The default and `'speed'` encoders are ports of the JavaScript ones and write the same strings today, but the format doesn't fix what they write.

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
geotini.decode(s, checksum=True)                   # and a string without a check is refused too
```

`encode` takes a GeoJSON geometry as a dict, a Feature (it uses the Feature's geometry), or any object with `__geo_interface__`, so a Shapely geometry works directly, and so do Fiona's geometries and features. Lists and tuples both work for coordinates. Two things `__geo_interface__` can't do: a GeoSeries or GeoDataFrame gives a FeatureCollection, which isn't one geometry (use the [GeoPandas adapter](#geopandas)), and a Shapely geometry with M but no Z lists M where Z goes, so `encode` would take it for Z ([`geotini.shapely`](#shapely) reads M as M).

For a single line in polyline order, `[lat, lng]`, there's `encode_line` and `decode_line`:

```python
geotini.encode_line([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])
# 'JXO9tgHjZgAJOtsCSe-KJgFAo4'
geotini.decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4')
# [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
```

For strings that come from elsewhere, set the limits to what you expect, and compare or cache them by their canonical string at settings you pick:

```python
geotini.decode(s, max_length=4096, max_positions=1000)  # a string from a URL
key = geotini.canonical(s, to=6)  # one string per geometry at precision 6, however s was written
```

## API

`encode(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)` returns the string. Coordinates are `[lng, lat]`, then `z` and `m`.

`decode(s, *, checksum=False, max_length=None, max_positions=None)` returns the geometry as a dict, with lists for coordinates. The precision travels in the string. Before Python 3.6 the dict is an `OrderedDict` ([Old Pythons](#old-pythons) says why).

`encode_line(points, precision=5, ..., checksum=False, favor=None)` takes `[lat, lng]` points and writes a LineString. It writes the same string as `encode` of the LineString with the same positions, at every setting.

`decode_line(s, *, checksum=False, max_length=None, max_positions=None)` returns `[[lat, lng], ...]`. Any other geometry type raises `GeotiniError` with code `WRONG_TYPE`.

`canonical(s, *, to=None, checksum=False, max_length=None, max_positions=None)` returns the canonical string for the geometry `s` decodes to: what `favor='size'` writes for it. Without `to` that's at the string's own precisions and its own kind of check, so `canonical(s) == s` says whether `s` is canonical. With `to`, a precision or a dict of `encode`'s options (`precision`, `z_precision`, `m_precision`, `checksum`), it's `encode(decode(s), favor='size', **to)`, and nothing but the geometry comes from `s`. The same Point has 48 canonical strings, one at each of the 16 precisions with each of the 3 kinds of check, so a key for strings from elsewhere needs `to`. The other options are `decode`'s, for `s`.

`GeotiniError` is what decoding raises for a string that isn't valid. It's a `ValueError`, and its `code` says why: `TRUNCATED`, `BAD_CHARACTER`, `TRAILING_DATA`, `CHECKSUM`, `NON_CANONICAL`, `COUNT_TOO_LARGE`, `OUT_OF_RANGE`, `UNSUPPORTED_VERSION`, `LIMIT_EXCEEDED` and a few more, listed in SPEC.md section 14. The codes are the same in every implementation. Encoding raises `TypeError` for input that isn't a geometry and `ValueError` for coordinates it can't hold.

An option that's left out or `None` takes its default. One that's given must be one of its values, or the call raises a plain `ValueError` (never a `GeotiniError`) before it looks at the geometry or the string: `checksum='none'`, `precision=5.0` and `favor='fast'` are refused, not read as a default. The decoder's options are keyword-only.

The options of `encode` and `encode_line`:

- `precision` is the number of decimals kept, from 0 to 15. The default is 5, about a metre. 6 is about 10 cm, 7 about a centimetre.
- `z_precision` and `m_precision` are the decimals for the third and fourth values. They default to `precision`. A Unix time in seconds needs `m_precision=0`. `encode_line` takes them too, for lines with a third or fourth value.
- `checksum=True` adds a CRC-32C in 6 more characters, which catches every single wrong character. `checksum='short'` adds 12 bits of it in 2 characters. That catches every single wrong character in a string of up to 24 characters, and lets about 1 damaged string in 25,000 through in longer ones (SPEC.md section 12 has the rates by kind of damage). A check only protects when the reader requires it, with `decode(s, checksum=True)`.
- `favor` picks the encoder. `'size'` is the canonical encoder of the format: it costs every predictor and every parameter exactly, and gives the same string in every implementation. Its strings are about 1% smaller than the default's, and it's slower (numbers below). `'speed'` skips the costly predictors, for strings 3 to 4% larger. All three decode the same way. Strings with Z or M, and wide ones (precision above 7, or coordinates past 32 bits or off the globe), always come from the canonical encoder.

The options of `decode`, `decode_line` and `canonical`:

- `checksum=True` (or `'short'`, which means the same) requires a check, of either kind. A string without one is refused with `CHECKSUM`. Set it when every string you read was written with a check: the header says whether one follows, so damage to the first characters can otherwise turn a checked string into a valid one without a check.
- `max_length` is the most characters a string may have, 16,777,216 (2^24) by default. A longer one is refused with `LIMIT_EXCEEDED` before anything else is looked at. It counts the string's bytes in UTF-8, as every implementation does. For a valid string that's its number of characters. It only differs for a string with a character outside ASCII, which is refused anyway: `'é'` counts 2, so it's `LIMIT_EXCEEDED` at `max_length=1` and `BAD_CHARACTER` at 2. A lone surrogate counts 3.
- `max_positions` is the most a string may hold: its positions, plus one for every line, ring, polygon and geometry, which take memory even when they're empty. The default is 1,048,576 (2^20). A string that holds more is refused with `LIMIT_EXCEEDED` at the count that says so, before the positions are read. A line counts its positions plus 2, through `decode_line` too.
- Either limit is an integer from 0 up, or `float('inf')` for no limit.

## Binary values

A string spends a character on every 6 bits, which is what makes it safe in a URL. Where bytes can be stored as they are (a `bytea` or `BLOB` column, a Redis value, a field of MessagePack or Protocol Buffers), `encode_value` writes the same bits 8 to a byte:

```python
v = geotini.encode_value({'type': 'Point', 'coordinates': [13.40495, 52.52001]})
# b'\r\x9a\x92\x0b\xa8O<', 7 bytes where the string has 9 characters
geotini.decode_value(v)        # {'type': 'Point', 'coordinates': [13.40495, 52.52001]}
geotini.from_value(v)          # 'DZqSC6hPP'
geotini.to_value('DZqSC6hPP')  # the same 7 bytes
```

It isn't a second format. A value holds the bits of its string, every valid string has exactly one value, and both decode to the same numbers. SPEC.md section 23 has the rules. The functions:

- `encode_value(geometry, ...)` and `encode_line_value(points, ...)` take the options of `encode` and `encode_line` and return `bytes`. Each writes the value of the string its text twin writes, at every setting and with every `favor`.
- `decode_value(b, *, ...)`, `decode_line_value(b, *, ...)` and `canonical_value(b, *, to=None, ...)` work like `decode`, `decode_line` and `canonical`, with the same options, and `canonical_value` returns `bytes`.
- `to_value(s, *, ...)` turns a string into its value, and `from_value(b, *, ...)` a value into its string. Both take the decoder's options for what they read.

Where a value goes in, it can be `bytes`, a `bytearray` or a `memoryview`. A `memoryview` is read as its raw bytes, whatever its format or shape, and has to be C-contiguous. The input is copied before it's read (unless it's `bytes` already), so changing a `bytearray` during or after the call changes nothing, and nothing keeps a reference to it. A `str` where a value is expected raises `TypeError`, and so do `bytes` given to `to_value`: mixing up the two forms is an error, not a conversion.

The rest works as it does for strings, with three differences. `max_length` counts bytes. There's no `BAD_CHARACTER`, because every byte can occur. And a refusal says "value" in its message: `GeotiniError('TRUNCATED')` from `decode_value(b'')` reads `Invalid geotini value: TRUNCATED`. The codes are the same.

Things to know:

- A value is about 0.75 of its string: 0.753 on building outlines, 0.754 on lines of 3 to 17 points, and 0.775 on Points, which take 7 bytes for 9 characters. That only helps where nothing compresses the data. A compressor finds the 6 bits in a character on its own, so over HTTP, in JSON and in URLs, use strings.
- A value's check covers its bytes. `checksum=True` is the CRC-32C in 4 bytes, and `'short'` is 16 bits of it in 2. So `to_value` and `from_value` compute the check again and don't copy it. As with strings, it only protects when the reader passes `checksum=True`.
- Converting costs a decode. Nothing marks where the padding starts in either form, so `to_value` and `from_value` read the whole geometry to know how long the other form is. They refuse whatever `decode` or `decode_value` refuses, with the same code. If you need both forms of the same geometries often, keep both.
- A value isn't marked. Nothing in it says geotini, and bytes that were never a value can decode as one. WKB never does, since it starts with a byte `00` or `01`. Keep values and strings in fields of their own type, and for values from elsewhere write them with `checksum` and read them with `checksum=True`.

Decoding a value skips base64, and in pure Python that only shows on Points. Medians of 3 runs on a Linux machine, CPython 3.12, nanoseconds per point:

| ns per point, pure | `decode` | `decode_value` | ratio |
|---|--:|--:|--:|
| Point, precision 5 | 1,854 | 1,386 | 0.75 |
| LineString, 10 points | 1,295 | 1,266 | 0.98 |
| LineString, 1,000 points | 623 | 616 | 0.99 |
| building, a Polygon of 5 points | 2,527 | 2,412 | 0.95 |
| MultiPolygon of 100 buildings | 2,145 | 2,128 | 0.99 |
| GeometryCollection, mixed | 1,170 | 1,160 | 0.99 |

A second run on the same machine, while it was busy with other work, gave 0.73 for Points and 0.96 to 1.06 for the rest. Base64 is done in C here (`binascii`), so it's a small part of the time. `encode_value` took 0.93 to 1.03 of `encode`'s time and `canonical_value` the same as `canonical`. `to_value` and `from_value` took 1.1 to 1.2 times as long as `decode` for short lines and polygons, about the same for long ones, and 2.1 to 2.4 times for Points, where `decode` has a shortcut. Strings decode as fast as before: in paired runs in fresh processes, every case came out within the noise of the old code against itself, 10-point lines at 1.001 and Points at 0.984.

Both compiled modules have the seven functions too, so they come from the compiled module wherever `geotini.implementation` is `'native'`. They take and refuse what the pure ones do, with the same checks in the same order and the same messages, which the tests check on every binary vector and on random and damaged values. There, decoding a value skips base64 in Rust instead of in Python, so the gain is small, and largest on Points. Value time over string time, in paired runs in fresh processes (`bench/bench_values.py`, 9 rounds) on a Linux machine that was busy with other work, CPython 3.12:

| value / string | PyO3 | C | pure |
|---|--:|--:|--:|
| Point, precision 5 | 0.91 | 0.88 | 0.75 |
| `decode_line`, 10 points | 0.95 | 0.93 | 0.96 |
| `decode_line`, 1,000 points | 0.97 | 1.01 | 1.00 |
| building, a Polygon of 5 points | 0.96 | 0.94 | 0.95 |
| MultiPolygon of 100 buildings | 0.98 | 0.98 | 0.99 |
| LineString, 1,000 points | 1.01 | 0.98 | 0.99 |
| GeometryCollection, mixed | 0.97 | 0.99 | 0.99 |

The same module decoding the same strings twice came out between 0.98 and 1.02 in the medians, so only the Points and the short lines and polygons are a result. Values of 1,536 bytes and more, the bits of the 2,048 characters where strings start to, are read with the GIL released.

## Precision

Rounding is half away from zero, the same as Google's polyline algorithm. Decoding divides each integer by 10 to the precision in one float division, and Python floats are IEEE doubles like JavaScript numbers, so the numbers you get back are exactly the ones the JavaScript package and [polytini](https://github.com/Duoquote/polytini) give, to the last bit.

Each rounded value has to fit in 2^50, or `encode` raises `ValueError`. At precision 7 that's any coordinate on Earth; at precision 15 it's only values up to about 1.1.

A decoder never produces more than 24 points per character, and it checks every count before it builds anything, so a forged string can't make it allocate a huge list. That bound is large, though: a valid string of a megabyte can hold 24 million positions. The default `max_positions` keeps one call to about a million, and lower limits are better for strings from elsewhere.


## Adapters

The package has optional modules for the libraries geometries usually live in. Each one imports its library when you import the module, and not before: `import geotini` loads none of them, and the core keeps no dependencies (`tests/test_imports.py` checks it). An extra installs what a module needs:

```sh
pip install "geotini[shapely]"    # or geopandas, polars, geoarrow, duckdb, gdal, django, mongodb, redis
```

| Module | Converts | Extra | Oldest versions |
|---|---|---|---|
| [`geotini.shapely`](#shapely) | Shapely geometries, one or a numpy array | `shapely` | Shapely 2.0 |
| [`geotini.geopandas`](#geopandas) | GeoSeries and GeoDataFrame columns | `geopandas` | GeoPandas 0.14 |
| [`geotini.polars`](#polars) | Polars columns, as expressions | `polars` | Polars 1.0, pyarrow 14 |
| [`geotini.geoarrow`](#geoarrow) | GeoArrow arrays in pyarrow, native or WKB | `geoarrow` | pyarrow 14 |
| [`geotini.duckdb`](#duckdb) | SQL functions on a DuckDB connection | `duckdb` | DuckDB 1.1, pyarrow 14 |
| [`geotini.ogr`](#gdal-and-ogr) | `osgeo.ogr.Geometry` | `gdal` | GDAL 3.1 |
| [`geotini.django`](#django-and-geodjango) | GEOS geometries, and a model field | `django` | Django 4.2 |
| [`geotini.mongodb`](#mongodb) | Documents with a 2dsphere index field, and query filters | `mongodb` | pymongo 4.0, MongoDB 7.0 |
| [`geotini.redis`](#redis) | A store with a GEO set, and a cache | `redis` | redis-py 4.0, Redis 6.2 |

The adapters run on the Pythons their libraries do, which is 3.9 and newer for these versions (3.8 for some). CI tests each one with its oldest version above and the newest, on Linux, and the newest of all but GDAL on Windows and macOS. `geotini.mongodb` and `geotini.redis` are the exception: they import no driver and run on every Python the package does, and CI tests them against real servers in the integrations workflow.

What they have in common:

- Everything that reads strings takes `decode`'s options, `checksum`, `max_length` and `max_positions`. Set them for strings from elsewhere, the same as with `decode`.
- A refused string raises `GeotiniError` with its code. The column functions also set `index` on the error: the position of the string in the column.
- Missing values stay missing: `None`, NaN, pandas' `NA` and Arrow or SQL nulls.
- Z is kept everywhere. M is kept where the other side holds it; where it doesn't, a string with M raises `ValueError` unless you pass `m='drop'`, so nothing is lost without asking. A geotini string can't hold M without Z, so encoding an XYM geometry raises `ValueError` too, unless `m='drop'`.
- A geotini ring can be open, or shorter than 4 positions. Shapely closes an open ring and pads a short one, so it comes back with more positions than it went in with, and GeoDjango's GEOS refuses a ring that isn't closed. WKB, OGR, GeoArrow, Polars and DuckDB keep a ring as it is.
- To compare strings, or use them as keys, compare `canonical(s, to=...)` with `to` fixed by your application, the same as without an adapter. The Polars namespace and the DuckDB functions have `canonical`, and the Django field writes the canonical string.

The column functions go through `encode_ragged` and `decode_ragged`, the batch functions of the compiled module: a column of one geometry type is converted in one call into Rust, in the layout of Shapely's `to_ragged_array`, which is also GeoArrow's. A column with several types is sorted by type first, from each string's header, so each type takes one call and every geometry keeps its own type. GeometryCollections have no ragged layout and go one at a time. Without the compiled module the same functions loop over the scalar ones, with the same results.

### Shapely

```python
from geotini.shapely import to_shapely, from_shapely, decode_array, encode_array

g = to_shapely(s)                       # a Shapely geometry
s = from_shapely(g, precision=6)
geoms = decode_array(strings)           # a numpy array of geometries
strings = encode_array(geoms, precision=6)
```

`decode_array` and `encode_array` take any sequence or numpy array and keep its shape. They give what a loop over `to_shapely` and `from_shapely` gives, built with `shapely.from_ragged_array` and `to_ragged_array`. A LinearRing is written as a LineString.

M needs Shapely 2.1 and GEOS 3.12 (`geotini.shapely.HAS_M` says whether you have them). With older ones a string with M raises `ValueError`, unless `m='drop'`. `from_shapely` reads geometries through WKB, so it keeps M apart from Z, which `__geo_interface__` doesn't.

I didn't add Shapely 1.8. It has no array functions, so the adapter would be a loop, its last release was in 2022, and it has no wheels for Python 3.12 and newer. Its geometries still work with `geotini.encode`, through `__geo_interface__`, and `shapely.geometry.shape(geotini.decode(s))` goes the other way.

### GeoPandas

```python
import geotini.geopandas                       # adds the .geotini accessor
from geotini.geopandas import from_geotini, read, write

gdf.geotini.encode(precision=6)                # a Series of str, same index
series = from_geotini(df['shape'], crs=4326)   # a GeoSeries
gdf = read(pd.read_csv('parcels.csv'), 'shape', crs=4326)
write(gdf, 'shape').to_csv('parcels.csv', index=False)
```

A geotini string has no CRS, so the reader has to know it: `from_geotini` and `read` take `crs`, and `encode` doesn't write one anywhere. The format is made for longitude and latitude (EPSG:4326 or OGC:CRS84), in the `[lng, lat]` order GeoPandas keeps. Projected coordinates work too, but the precision is in the CRS's units (precision 2 is a centimetre in metres), and the first position gets no short form, so the strings are longer.

### Polars

```python
import polars as pl
import geotini.polars                          # registers the namespace

df.with_columns(wkb=pl.col('shape').geotini.decode())         # Binary, ISO WKB
df.with_columns(shape=pl.col('wkb').geotini.encode(precision=6))
df.with_columns(key=pl.col('shape').geotini.canonical(to=6))
```

`decode` writes `'wkb'` (the default, a Binary column), `'geojson'` (a String column) or `'geoarrow'`: GeoArrow's native layout as Polars types, `Array(Float64, 2)` for a Point, a List of those for a LineString, and so on. In an expression, `'geoarrow'` needs `geometry_type` and `dim`, because Polars needs the type before it runs. `encode` takes any of the three back, WKB as ISO WKB or EWKB. There's a `.geotini` namespace on Series too, with the same methods.

polars-st keeps its geometries as WKB in Binary columns, so its columns encode as they are, and a decoded column goes straight into its functions (`st.geom('wkb')`). I didn't test geopolars. Its columns are GeoArrow, which `encode` takes through the nested lists.

Each method runs once per batch of rows, with `map_batches`. I considered a native Polars plugin in Rust and decided against it for now. Decoding 100,000 buildings into the nested lists takes 52 ms through `map_batches`, of which 32 ms is the Rust decoder itself, so a plugin could save 20 ms at most there. The WKB paths had more room (111 ms to decode the same buildings to WKB), so the compiled module got batch WKB functions instead, which help every adapter at once, and that's 58 ms now. A plugin would also need wheels of its own, built against one version of Polars' Rust crates, so they'd have to follow Polars' releases.

### GeoArrow

```python
from geotini.geoarrow import to_geoarrow, from_geoarrow, to_field

arr = to_geoarrow(strings)                     # geoarrow.polygon, say, interleaved
arr = to_geoarrow(strings, encoding='wkb')     # geoarrow.wkb
strings = from_geoarrow(arr)                   # a pyarrow string array
```

With `geoarrow-types` installed (`geoarrow-pyarrow` brings it), the arrays have its extension types, so they keep their type through Parquet, IPC and the libraries that read GeoArrow. Without it they're the storage arrays, and `to_field(name, arr, crs=...)` gives the field with the GeoArrow extension metadata to put them in a table.

The native layout holds one geometry type: a column of Polygons and MultiPolygons becomes `geoarrow.multipolygon`, and a GeometryCollection or a mix of other types raises `ValueError`, which `encoding='wkb'` avoids. The coordinates are `xy`, `xyz` or `xyzm`. `from_geoarrow` takes the extension arrays, interleaved or separated coordinates, and storage arrays, which need `geometry_type` when the nesting could be two types (LineString or MultiPoint, Polygon or MultiLineString).

### DuckDB

```python
import duckdb
import geotini.duckdb

con = duckdb.connect()
geotini.duckdb.register(con, encode={'precision': 6}, to=6)
con.sql("SELECT geotini_encode(ST_AsWKB(geom)) FROM buildings")
con.sql("SELECT ST_GeomFromWKB(geotini_decode(shape)) FROM parcels")
```

`register` adds five functions, as vectorized arrow UDFs: DuckDB hands each a batch of 2,048 rows as a pyarrow array.

- `geotini_encode(BLOB)`: WKB (ISO or EWKB), or GeoJSON text as a BLOB. A string literal turns into a BLOB on its own.
- `geotini_encode_geojson(VARCHAR)`: GeoJSON text, for a VARCHAR column.
- `geotini_decode(VARCHAR)`: ISO WKB, for `ST_GeomFromWKB`. Where GEOMETRY is a built-in type (DuckDB 2.0 here), `::GEOMETRY` works too, and `geom::BLOB` goes the other way.
- `geotini_decode_geojson(VARCHAR)`: GeoJSON text.
- `geotini_canonical(VARCHAR)`: the canonical string, at `to` when `register` got one.

DuckDB's Python functions have one signature per name, so the options are set when you register them: `encode` is `encode`'s options, `decode` is `decode`'s for every function that reads a string. For another set, register again with another `prefix`.

### GDAL and OGR

```python
from geotini.ogr import to_ogr, from_ogr

geom = to_ogr(s, srs=srs)       # an osgeo.ogr.Geometry, srs optional
s = from_ogr(geom, precision=6)
```

Both go through ISO WKB, so Z and M come through, and an open ring stays open. Curves (CircularString, CompoundCurve, CurvePolygon and the rest) have no GeoJSON form, so `from_ogr` raises `ValueError` for them; `geom.GetLinearGeometry()` makes lines of a curve first. The `gdal` extra builds GDAL's bindings against the GDAL on the machine, which needs its headers, so it's often easier to take both from conda-forge or the system's packages. The module needs nothing else, numpy included.

### Django and GeoDjango

```python
from geotini.django import GeotiniField, to_geos, from_geos

class Parcel(models.Model):
    shape = GeotiniField(precision=6, srid=4326)      # GEOSGeometry values
    outline = GeotiniField(geometry='geojson')        # GeoJSON dict values

Parcel.objects.filter(shape=geom)
```

`GeotiniField` is a `TextField`, so it works on any database, SQLite included, without a spatial one. It writes the canonical string at its own settings (`favor='size'`), so one geometry is always the same text in the column, and `filter(shape=geom)`, `unique=True` and `GROUP BY` compare geometries. It takes a GEOSGeometry, a GeoJSON dict or Feature, anything with `__geo_interface__`, or a geotini string, which it writes again as the canonical one. `checksum` is what it writes with, and also makes it require a check when it reads; `max_positions` limits what it reads.

With `geometry='geojson'` the field needs nothing but Django. GEOS geometries need GeoDjango's libraries: `to_geos`, `from_geos` and a field with `geometry='geos'` (the default) use the GEOS library, and importing `django.contrib.gis.geos` loads GDAL's too, because Django's GEOS module imports its GDAL one. So both have to be installed, even though only GEOS does the work. Django's GEOS geometries have no M: a string with M raises `ValueError` there unless `m='drop'`, and a GeoJSON field keeps it. GEOS also refuses a ring that isn't closed and a line of one position, so `to_geos` raises `ValueError` for those.

### MongoDB

```python
from geotini.mongodb import to_document, from_document, key, index_spec, geo_intersects, near

parcels.create_index(index_spec())                     # [('geom_index', '2dsphere')]
parcels.create_index('geom', unique=True)              # one document per geometry
parcels.insert_one(dict(name=name, **to_document(geometry, precision=6)))
for doc in parcels.find(geo_intersects(viewport)):
    g = from_document(doc, max_positions=100000)
parcels.find(near((14.42, 50.08), max_distance=500))
```

MongoDB's 2dsphere index only reads GeoJSON, so `to_document` gives two fields: `geom`, the canonical string at the settings you pass, and `geom_index`, a small GeoJSON geometry for the index. `index` picks it: `'bbox'` (the default) is the geometry's box as a polygon, `'centroid'` a Point, `'geometry'` the whole geometry in 2D with open rings closed, and `False` none. `field` and `index_field` rename the two. The box is built for MongoDB's sphere: it holds the geometry's great-circle edges, crosses the antimeridian where the geometry does, turns into a cap round a pole, and is cut into slices when it's near half the sphere. A geometry with no positions gets `None`, which no geo query finds, and a position that isn't a longitude and latitude raises ValueError.

The string is always the canonical one (`favor='size'`), at `precision`, `z_precision`, `m_precision` and `checksum` as given, and a geotini string passed in is written again at those settings, so a unique index on `geom` keeps one document per geometry. `key()` gives that string alone, for lookups. A string passed in is read with `decode`, a dict of `geotini.decode`'s options.

With `binary=True`, `geom` holds the canonical binary value instead of the string ([Binary values](#binary-values)): `bytes`, which pymongo stores as BSON Binary and gives back as `bytes`. `key(geometry, binary=True)` gives the value, for lookups. `from_document` reads either form, since BSON says whether a field is a string or binary, and `key`, `to_document` and the filters take a value as input too. On the 11,967 real geometries below, the value took 0.78 of the string's BSON and 0.81 of its space on disk.

`from_document` decodes `geom` (a dotted `field` works) with `decode`'s options, and gives None when the document has none. `geo_within`, `geo_intersects` and `near` build filters on the index field from a GeoJSON geometry, a Feature, anything with `__geo_interface__`, or a geotini string. On a box they're a first pass: check the geometries they return yourself, and use `'geometry'` where `$geoWithin` must find everything. `strict=True` reads a Polygon by its winding, for one larger than a hemisphere.

The module imports no driver. It builds dicts, so it doesn't matter which driver sends them; CI tests it with PyMongo, which the extra installs. The document layout is the JavaScript package's, so documents written from Node read here and the other way round. [integrations/mongodb](https://github.com/Duoquote/geotini/tree/main/integrations/mongodb) has how the box is built, and the storage measured on 11,967 real geometries: with a centroid index field, documents take 0.22 of the BSON of plain GeoJSON documents and 0.33 of the space on disk, and with a box 0.32 and 0.39. Points are the exception: with any index field they take more than GeoJSON.

### Redis

```python
from geotini.redis import Store, cache_key, cached

parcels = Store(client, prefix='parcel:', geo_key='parcels:geo', precision=6)
parcels.set('p1', geometry)            # SET parcel:p1 and GEOADD parcels:geo, in one MULTI
parcels.get('p1')                      # the geometry, or None
parcels.search(longitude=14.42, latitude=50.08, radius=2, unit='km', with_geometry=True)
area = cached(client, s, lambda g: str(shapely.geometry.shape(g).area), to=6, ttl=3600)
```

`client` is a redis-py client, 4.0 or newer; the module imports nothing from redis-py and sends raw commands with `execute_command`, so replies can be bytes or str. A store keeps each geometry as its canonical string in a key of its own (`prefix + id`) or, with `hash`, in fields of one hash, and its centroid in the GEO set `geo_key` (`prefix + 'geo'` unless given, False for none). `set` writes both in one MULTI, and `delete` removes both. `get_string` and `get_many` read the string, or several geometries with one MGET or HMGET. `search` runs GEOSEARCH (Redis 6.2 and newer) from a longitude and latitude or a `member`, by `radius` or a `width` by `height` box, and gives `(id, distance)` pairs, nearest first. `decode` on a store holds `geotini.decode`'s options for every string it reads.

The centroid is the same as MongoDB's `'centroid'`, with the latitude kept within the 85.05112878 degrees Redis takes. `geo_point(geometry)` gives it, and `set(id, geometry, point=(lng, lat))` takes your own.

`Store(client, binary=True)` keeps each geometry's canonical binary value instead of its string. Redis strings are binary-safe, so the value goes in as `bytes`, and the store reads it back with `NEVER_DECODE`, so it gets `bytes` even from a client with `decode_responses` set. redis-py has that option from 4.1; on 4.0, give a binary store a client without `decode_responses`. `set` returns the value it wrote, and `get_string` converts a value to its string. Values took 0.82 of the strings' memory with a key per geometry and 0.77 in hashes of 100 fields.

`cache_key(geometry, to)` is the cache key for a geometry: `prefix` ('geotini:cache:') and the canonical string at `to`, the settings your application fixes. `to` is required, since a key at each string's own settings would give one geometry several keys. `cached` reads the key, and otherwise stores `compute(geometry)` there, with `ttl` seconds when given. Values are str.

On 11,967 real geometries, geotini strings took 0.22 of the memory of GeoJSON text with a key per geometry, and 0.20 in hashes of 100 fields ([integrations/redis](https://github.com/Duoquote/geotini/tree/main/integrations/redis)).

### Speed

Milliseconds for a whole column on one Windows machine, CPython 3.12 with the compiled module, the median of 5 runs of `bench/bench_adapters.py`. The data is synthetic: 100,000 building footprints of 5 and 7 positions, and 10,000 GPS tracks of 100 points, at precision 6. The loop does the same work one geometry at a time through the scalar functions: `to_shapely` and `from_shapely` for Shapely and GeoPandas, `decode` and `encode` into dicts for GeoArrow's native layout, the scalar function in `map_elements` for Polars, and a per-row Python UDF for DuckDB.

| ms | buildings | loop | | tracks | loop | |
|---|--:|--:|--:|--:|--:|--:|
| Shapely `decode_array` | 152 | 1,841 | 12x | 47 | 679 | 14x |
| Shapely `encode_array` | 186 | 1,645 | 8.9x | 75 | 517 | 6.9x |
| GeoPandas `from_geotini` | 153 | 2,118 | 14x | 40 | 530 | 13x |
| GeoPandas `.geotini.encode()` | 188 | 1,944 | 10x | 70 | 497 | 7.1x |
| GeoArrow `to_geoarrow`, native | 56 | 613 | 11x | 29 | 937 | 33x |
| GeoArrow `from_geoarrow`, native | 43 | 168 | 3.9x | 59 | 98 | 1.7x |
| GeoArrow `to_geoarrow`, WKB | 60 | 303 | 5.1x | 34 | 186 | 5.5x |
| GeoArrow `from_geoarrow`, WKB | 58 | 505 | 8.7x | 49 | 228 | 4.6x |
| Polars `decode()`, WKB | 58 | 404 | 7.0x | 36 | 209 | 5.9x |
| Polars `encode()`, WKB | 66 | 594 | 9.0x | 68 | 254 | 3.7x |
| Polars `decode('geoarrow')` | 52 | 645 | 12x | 25 | 936 | 38x |
| Polars `canonical(to=6)` | 308 | 301 | 1.0x | 206 | 207 | 1.0x |
| DuckDB `geotini_decode` | 48 | 333 | 6.9x | 23 | 173 | 7.6x |
| DuckDB `geotini_encode` | 70 | 483 | 6.9x | 53 | 212 | 4.0x |

The machine was running other work, and between two runs the ratios moved by up to 20%, so take the times as rough. The six WKB rows, GeoArrow's, Polars' and DuckDB's, are from a later session, after the compiled module got its WKB functions. Encoding a Shapely array is also 12 times faster than passing each geometry to `geotini.encode` through `__geo_interface__` (221 against 2,536 ms for the buildings).

The native layout gains the most, because no Python object is made per coordinate: of the 56 ms for the buildings, 29 ms is the Rust decoder itself. The WKB columns gain 4 to 9 times. With the compiled module they go between strings and WKB in Rust, through the crate's `wkb` module (`_native.encode_wkb_many` and `decode_wkb_many`), with no dict per geometry, but each geometry still becomes one Python `bytes` or `str`. Before that, their headers and coordinates were placed with numpy (`geotini/_wkbcol.py`, which still runs with a compiled module built without the WKB functions). In paired runs, 3 rounds each way in fresh processes, the Rust path took 0.29 to 0.63 of the numpy path's time on these columns, where a run against itself moved up to 27%. `canonical` has no batch path and is as fast as the loop: the compiled `canonical` already stays in Rust for the whole string, and decoding a column with `decode_ragged` and writing it again with the canonical encoder came out the same or slower, because the canonical encoder is most of the time either way.

## Compiled and pure

There are two implementations in the package. `geotini._native` is compiled from the Rust crate in `src/rust`, and `geotini/_pure.py` is plain Python. `import geotini` uses the compiled one when it's there, and the pure one otherwise:

```python
import geotini
geotini.implementation  # 'native' or 'pure'
```

They're meant to be interchangeable. Same strings, same dicts and lists back (floats in the same places, keys in the same order), the same `GeotiniError` codes, and `TypeError` or `ValueError` for the same bad input. The test suite checks this on every vector, on a few thousand random geometries and lines, and on damaged copies of their strings.

Setting `GEOTINI_PURE=1` before the import makes it use pure Python, which is handy for comparing the two or ruling out the compiled code when something looks wrong.

The compiled module comes in two builds with the same name, and a wheel has one of them, never both:

- On CPython 3.9 and newer it's the Rust crate bound to Python with PyO3, in `native/`.
- On 3.3 to 3.8, and on 32-bit Windows, it's a C extension, `cext/_native.c`, that calls [libgeotini](https://github.com/Duoquote/geotini/tree/main/src/c), the C interface to the same crate, linked in statically.

The same tests check both against the pure module. The C one is written against CPython's stable ABI as of 3.3, so one build per platform covers 3.3 and every newer version.

PyPI has these compiled wheels:

- PyO3: a `cp39-abi3` wheel for CPython 3.9 and newer, and a `cp314t` one for free-threaded 3.14, which can't load abi3 wheels. For Linux x86_64 and aarch64, both glibc (manylinux) and musl (musllinux), macOS x86_64 and arm64, and Windows x64 and arm64.
- C: a `cp33-abi3` wheel for CPython 3.3 and newer, for the same Linux and macOS platforms and Windows x64 and x86. On Windows the same module also comes as `cp33-cp33m` and `cp34-cp34m` wheels, because pip before 20.0 never takes an abi3 wheel there, and 3.3 and 3.4 can't run pip 20.

pip ranks `cp39-abi3` above `cp33-abi3`, so on 3.9 and newer the PyO3 wheel wins wherever there's one. On 32-bit Windows there isn't one, so the C module runs there on 3.9 and newer too. Both compiled modules release the GIL for long strings and big geometries, and the PyO3 one runs in parallel threads on 3.14t without turning the GIL back on.

I kept PyO3 for 3.9 and newer instead of using the C extension everywhere. I timed the two against each other on CPython 3.12, alternating them in fresh processes over 7 rounds, and on single geometries they're close but not equal: PyO3 encodes lines and small polygons 13 to 22% faster, the C module is 14 to 18% faster on a MultiPolygon of 100 buildings, and decoding lines is a tie. A GeometryCollection is the real gap. libgeotini has no flat layout for one, so the C module sends it through libgeotini's GeoJSON text functions, and there it encodes 7.7 times and decodes 2.8 times slower than PyO3. An abi3 module also can't load on 3.14t, so the C one would need a second build there anyway.

Everything else gets the pure wheel: Python 3.1 and 3.2, the pips that don't know the compiled wheels' tags ([Old Pythons](#old-pythons) has the list), PyPy, other platforms, and free-threaded builds other than 3.14t. pip picks it on its own, because the compiled wheels' tags don't match there. The sdist builds the same pure package and needs no Rust, so `pip install --no-binary geotini geotini` also gives pure Python.

To build a compiled wheel yourself you need Rust 1.85 or newer. For the PyO3 one you also need [maturin](https://www.maturin.rs). From `src/python`:

```sh
pip install maturin
maturin build --release --out dist     # a wheel for this platform and Python
maturin develop --release              # or build it into the active virtualenv
```

For the C one you need a C compiler (MSVC on Windows), Python 3.11 or newer to run the build, and `pip install build`:

```sh
python build_cext.py                   # a cp33-abi3 wheel for this platform, in dist/
python build_cext.py --inplace         # or the module into geotini/, to run the tests from here
```

`build_cext.py` copies the package, `cext/` and the sources of libgeotini and the crate into a temporary setuptools project with the same metadata, and builds that: cargo first, for libgeotini's static library, then `_native.c` against it. On Windows it links the C runtime statically, so the module doesn't need a `vcruntime140.dll`, which 3.3 and 3.4 don't ship. CI builds the Linux wheels in the manylinux2014 and musllinux_1_2 images with cibuildwheel (`cext/cibuildwheel.toml`).

The pure wheel and the sdist come from `python build_pure.py` (it needs Python 3.11 or newer and `pip install build`), which writes them to `dist/` the same way CI does.

Both compiled modules also have two batch functions, `encode_ragged` and `decode_ragged`, which the [adapters](#adapters) use for columns. They take and return a column of geometries as flat buffers, in the layout of Shapely's `to_ragged_array`. `encode_ragged_value` and `decode_ragged_value` do the same with binary values. They're not public API and may change, but `help(geotini._native.encode_ragged)` describes them.

## Old Pythons

The pure package runs on every Python 3 from 3.1 on, and CI runs the whole test suite on each of them: 3.3 to 3.9 in the official Docker images, and 3.1 and 3.2 built from python.org's source, because 3.1 never had an image and current Docker can't pull the one for 3.2. Python 3.0 doesn't work. It has no `int.bit_length`, which the encoder and decoder call in their inner loops, and I don't think a release that 3.1 replaced seven months later is worth slowing those loops down for.

The pure wheel installs with the newest pip each version can get: 6.0.8 on 3.1, 7.1.2 on 3.2, 10.0.1 on 3.3, 19.1.1 on 3.4, 20.3.4 on 3.5, 21.3.1 on 3.6, 24.0 on 3.7 and 25.0.1 on 3.8. The sdist installs on all of them too. Python 3.9 and newer build it with the newest setuptools. Older ones use setuptools 60 or older and the sdist's `setup.py`, because setuptools 61 to 76 refuse the `license` line in `pyproject.toml`, and setuptools 77 needs 3.9.

One thing is different before 3.6: plain dicts don't keep their keys in the order they were added, so `decode` returns `collections.OrderedDict` there. It's still a dict and compares equal to the plain one, and `json.dumps` writes `"type"` first, the same as on newer versions. The compiled module does the same.

The compiled module goes back to 3.3, through the C extension, but pip has to know the wheel's tags, and on old versions that's what decides. This is what pip installs, by Python version:

| Python | Linux | Windows | macOS |
|---|---|---|---|
| 3.1, 3.2 | pure | pure | pure |
| 3.3, 3.4 | pure | C (`cp33`/`cp34` wheel), pip 8 or newer | C, pip 9 or newer (not tested) |
| 3.5, 3.6 | C, pip 19.3 or newer | C, pip 20.0 or newer | C, pip 9 or newer (not tested) |
| 3.7, 3.8 | C, pip 19.3 or newer | C, pip 20.0 or newer | C (tested on 3.8 only) |
| 3.9 and newer | PyO3 | PyO3; C on 32-bit Windows | PyO3 |

With an older pip than the table says, pip installs the pure wheel instead, so `python -m pip install -U pip` is the fix. The reasons, platform by platform:

- Linux: Rust's standard library needs glibc 2.17, so the wheels are manylinux2014, a tag pip knows from 19.3 on. The newest pip for 3.4 is 19.1.1, so 3.3 and 3.4 get pure Python, even though the module itself loads and passes the tests there (CI unpacks it by hand to check). On musl the wheel is musllinux_1_2, which needs pip 21.2 and musl 1.2: Python 3.6 and newer, and Alpine 3.13 and newer.
- Windows: pip before 20.0 never takes an abi3 wheel there, because it looked for abi3 in the extension file suffixes and Windows only has `.pyd`. So 3.3 and 3.4, whose newest pips are 10.0.1 and 19.1.1, get the same module in `cp33-cp33m` and `cp34-cp34m` wheels, which pip takes from 8.0 on. The last Windows installers for 3.5 and 3.6 (3.5.4 and 3.6.8) come with pip 9.0.1 and 18.1, so those need the upgrade; 3.7.9's comes with 20.1.1. It's the same on 32-bit Windows.
- macOS: the wheels are `macosx_10_13_x86_64` and `macosx_11_0_arm64`. Rust builds for 10.12 on Intel, but the CPython 3.12 that CI builds with needs 10.13. pip 9 and newer take an abi3 wheel built for an older Python. CI only has 3.8 and newer for macOS, so the older rows there are what pip's tags say, not something I've run.
- Python 3.2 started the stable ABI, but on Linux and macOS it can't load the module: its Unicode functions are exported as `PyUnicodeUCS2_*` or `PyUnicodeUCS4_*`, so the import fails with "undefined symbol". No pip installs a compiled wheel on 3.2 anyway.

On old versions the compiled module makes a bigger difference, because pure Python is slower there too. With the C module, one run of `bench/bench.py` on Windows x64 (so take the numbers as rough) gave these speedups over the pure module:

- 3.8: encoding 28 to 96 times faster, decoding 12 to 31 times. A GeometryCollection gains less, 6.4 and 4.9 times, because it goes through the GeoJSON path described above.
- 3.4: encoding 41 to 154 times faster, decoding 14 to 22 times, but only 6 times for a 5-point polygon or a collection. Before 3.6 every dict that `decode` returns is an `OrderedDict`, and on 3.4 `OrderedDict` is still written in Python, so building them takes most of the time for small geometries.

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

In pure Python, decoding a line takes about as long as decoding the same line as a Google polyline, and encoding 1.3 to 2.8 times as long, because the encoder estimates which predictor and which Rice parameter to use for every block, where a polyline just writes the deltas. Small geometries cost more per point because every string has a fixed cost: the header, the first position and the mode choice. Z and M take the canonical encoder, which costs all six predictors exactly, so they encode slower than 2D. Python 3.8 is 10 to 50% slower than 3.12 on the pure version.

The tables were measured before the format's release candidate. I ran the old and the new pure module against each other since then, alternating them in one process over 60 rounds on a machine that was busy with other work, so the ratios are what I trust there, not the times. Decoding lines of 100 points or more came out within 1% of before, and geometries 1 to 4% slower, against a noise of 3% for the same module against itself. Lines of 10 points and single Points were about 5% slower, from the decoder's options and the checks the release candidate added: taking the keyword-only options and checking that they were left out costs about 60 ns a call on 3.12. The default encoders write what they wrote before at the same speed, within the noise, and a string with Z takes about 20% longer, because the canonical encoder tries six predictors where the old one tried three.

`favor='size'` is the canonical encoder for every string, and in pure Python it's slow: 2.7 to 5.7 times as long as the default in the same runs, 10 to 21 microseconds a point. It took 3.6 times as long on the building polygons, 3.1 times on the MultiPolygon, 5.6 times on the 1,000-point LineString and 2.7 times on the GeometryCollection. So it's worth it where the string is a key or gets compared, and for strings from elsewhere keep `max_positions` low before calling `canonical`.

The compiled modules took the release candidate's options and `canonical` without getting slower to decode. I timed both against the bindings from before that change, built on the same Rust crate, alternating them in fresh processes over 6 rounds on the same busy machine. Every decode case came out within the noise, which was up to 8% for the old module against itself, and a second run of 12 rounds on the polygons gave 1.009 and 1.000. Encoding with the PyO3 module got a little slower in two places, from following the pure module's input checks to the letter: 5 to 10% on a 1,000-point LineString geometry (3 to 5 ns a point) and about 4% on a 5-point polygon. The rest of encoding stayed within the noise. The canonical encoder costs a lot less here than in pure Python:

| ns per point, CPython 3.12 | PyO3 default | PyO3 `'size'` | PyO3 `canonical(s)` | C `'size'` | C `canonical(s)` |
|---|--:|--:|--:|--:|--:|
| line, 10 points | 101 | 262 | | 279 | |
| line, 1,000 points | 60 | 177 | | 186 | |
| building, a Polygon of 5 points | 167 | 410 | 315 | 423 | 348 |
| MultiPolygon of 100 buildings | 96 | 229 | 202 | 210 | 192 |
| LineString, 1,000 points | 61 | 179 | 142 | 177 | 142 |
| LineString with Z, 1,000 points | 220 | 223 | 188 | 223 | 182 |
| GeometryCollection, mixed | 109 | 225 | 182 | 923 | 174 |

So in the PyO3 module `'size'` takes 2.4 to 2.9 times as long as the default in 2D, and the same with Z, where the default is the canonical encoder already. `canonical(s)` decodes and encodes again, and comes out a little faster than encoding with `'size'` from Python objects. The C module's GeometryCollection is slow to encode for the reason in [Compiled and pure](#compiled-and-pure), but `canonical` never leaves Rust there.

## Tests

From `src/python`:

```sh
python -m unittest
```

The tests read the conformance vectors in the repository's `vectors/` folder: every encode, decode and invalid case, with the decoder options some of them carry and the canonical string of each valid one, the same files the JavaScript package passes. They also round-trip every geometry type, fuzz the decoder with random and damaged strings, check that forged counts are refused before anything is allocated, and count what each vector holds against `max_positions`. With `node` on the path, `tests/test_js.py` runs random geometries and damaged strings through both codecs of the JavaScript package in `src/js` and compares every string, value and error code with the pure module's. With a compiled module built (`maturin develop` or `python build_cext.py --inplace`), they run against both implementations and compare them, the compiled one against JavaScript too, fuzz the compiled decoders, and check that thousands of calls, errors included, leave the memory in use flat. Binary values get the same in `tests/test_bytes.py`: every binary vector through both pure decoders and the compiled module, the conversions both ways and the canonical encoder, and in `test_js.py` values, damaged values and random bytes against JavaScript's `decodeValue`, `canonicalValue`, `toValue` and `fromValue`, from the pure and the compiled module. `test_native.py` compares the compiled module's value functions with the pure ones on every vector, on random and damaged values and on every kind of input the rules above name, `test_batch.py` the batch functions for values, and `test_leaks.py` calls them all. For tests copied out of the source tree, `GEOTINI_JS` names `src/js/src`. CI runs them on every wheel it builds, on the Pythons it's for: from 3.3 on Linux and Windows, and from 3.8 on macOS.

The adapter tests (`tests/test_shapely.py`, `test_geopandas.py`, `test_polars.py`, `test_geoarrow.py`, `test_duckdb.py`, `test_ogr.py` and `test_django.py`) run when their library is installed and skip otherwise. They round-trip the vectors' geometries through each library, both ways, wherever the library can hold them, and check every column function against a loop over the scalar ones, with and without the compiled module. `tests/test_imports.py` checks in a fresh process that `import geotini` loads none of them. CI runs each with the oldest version of its library the [table](#adapters) gives and with the newest; GDAL runs in the `osgeo/gdal` Docker images, and Django's GEOS tests with Ubuntu's GEOS and GDAL.

MIT license.
