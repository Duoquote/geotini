<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for GDAL/OGR

An OGR driver for geotini strings, written in Python, for GDAL 3.8 and newer. It reads a `.geotini` file, one string per line, as a layer, and with the `GEOTINI:` prefix it reads a text field of any source GDAL opens (a CSV file, a GeoPackage, a PostGIS table) with the strings as the geometry. `ogrinfo`, `ogr2ogr`, QGIS and anything else on GDAL can then use them.

```sh
ogrinfo -al parcels.geotini
ogr2ogr -f GPKG parcels.gpkg parcels.geotini
ogr2ogr -f GPKG parcels.gpkg GEOTINI:parcels.csv -oo COLUMN=shape -oo CRS=EPSG:4326
```

It's read-only. GDAL's Python drivers can't write (RFC 76, and still so in 3.13), so there's no `ogr2ogr -f GEOTINI`. `ogr2geotini.py` writes the files instead, and [the SQLite extension](../../src/sqlite) does both ways inside `ogr2ogr`'s SQL (below).

## Setting it up

```sh
python integrations/gdal/build.py              # dist/geotini-ogr
export GDAL_PYTHON_DRIVER_PATH=$PWD/integrations/gdal/dist/geotini-ogr
ogrinfo --format GEOTINI
```

The folder holds the driver, `ogr_geotini.py`, the writer, `ogr2geotini.py`, and `ogr_geotini_vendor/geotini`, the pure Python package at the version pinned in `integrations/vendor/pin.json`. GDAL loads only the files named `ogr_*.py` or `gdal_*.py` from it. When the Python GDAL runs has geotini installed, at the same version or newer, the driver uses that one, which is compiled on the common platforms; `GEOTINI_OGR_VENDORED=1` forces the copy.

GDAL finds Python on its own: in a Python program (the bindings, QGIS) it uses that interpreter, and from `ogrinfo` or `ogr2ogr` it looks for `python3` on the path, or the library `PYTHONSO` names. The `GEOTINI:` prefix needs GDAL's Python bindings (`osgeo`) in that Python; a `.geotini` file doesn't.

For QGIS, set `GDAL_PYTHON_DRIVER_PATH` in the environment QGIS starts in. GDAL registers its drivers when QGIS starts, so setting it later does nothing. QGIS then opens `.geotini` files through its OGR provider like any other vector file, and `GEOTINI:` sources as a vector source with open options. The tests open both as layers in QGIS 3.44 and 4.4, headless; I haven't clicked through the Browser. QGIS 3.28's images have GDAL 3.4, older than the driver supports.

## The file

A `.geotini` file is UTF-8 text with one string per line:

```
#geotini crs=EPSG:4326
U6-EgwypdYOSOLEubRTJXU
DZqSC6hPP
# a comment
```

- Each line holds one string. Spaces around it, `\r\n` line ends and blank lines are fine. A blank line is no feature.
- A line starting with `#` is a comment. `#` isn't in the geotini alphabet, so it can't start a string.
- The first line can be a header: `#geotini`, then space-separated `key=value` items. There are two keys:
  - `crs`, the CRS of the strings, as anything GDAL's `SetFromUserInput` takes without spaces: `EPSG:4326`, `OGC:CRS84`, `EPSG:3857`. Without it the layer has no CRS.
  - `checksum=required`: every string carries a check, and one without is refused with `CHECKSUM`. A writer that adds checks should say so, because a reader can't tell a damaged header from a string written without a check (SPEC.md section 12).
- A header with any other key, or a key twice, is refused, so a file that needs a newer reader is never read wrong. A line like `#geotinix` is a comment.

There's no precision in the header on purpose: each string holds its own precisions, so a reader doesn't need one, and a header that said something else would only be one more thing that can disagree.

I kept it this small because the format is the strings. A file of them with nothing else is already readable by anything that splits lines, and the header only adds what a string can't say about itself. For anything with attributes, use a CSV with a column of strings and the `GEOTINI:` prefix.

This file layout is meant to last, like the strings in it. It becomes fixed together with the format at 1.0: from then on a reader that follows this section reads every `.geotini` file, and new header keys only ever come with a newer reader, which the rule above makes safe.

## The layer

A `.geotini` file is one layer named after the file. Each line that holds a string is a feature, its FID the line number, with two fields: `geotini`, the string, and `geotini_error`, the code it was refused with or NULL. A refused string gives a feature with no geometry.

A `GEOTINI:` source is any connection string GDAL opens, `GEOTINI:PG:dbname=gis` included, though the tests only use CSV files and GeoPackages. The layer is its first, or the one the `LAYER` open option names, with every field of that layer, the strings in the field `COLUMN` names (`geotini` by default), and `geotini_error` added. The source's own geometry is replaced by the decoded one. FIDs are the source's.

Open options, as `-oo NAME=VALUE`:

| Option | Default | Meaning |
|---|---|---|
| `CRS` | the header's, else none | The CRS of the strings. It overrides the header. |
| `CHECKSUM` | `NO` | `YES` refuses a string without a check. |
| `MAX_LENGTH`, `MAX_POSITIONS` | 16,777,216 and 1,048,576 | The limits of SPEC.md section 14. |
| `GEOMETRY_TYPE` | `AUTO` | The layer's type: `AUTO` reads the strings once to find it, or a type like `POLYGON`, `MULTIPOLYGON Z` or `GEOMETRY` skips that. |
| `LAYER`, `COLUMN` | first layer, `geotini` | With `GEOTINI:`, which layer and field. |

With `AUTO`, one type gives that type; Polygons with MultiPolygons give MULTIPOLYGON, and the Polygons are read as one-part MultiPolygons; several kinds give GEOMETRY. Z and M are set when any string has them, and a string without Z in a layer with Z gets Z = 0, as in the QGIS plugin. `GEOMETRY_TYPE=GEOMETRY` changes nothing in any geometry. The first read keeps each string's WKB, up to 256 MB (`GEOTINI_OGR_CACHE_MB`), so the features aren't decoded twice, and later reads, like QGIS redrawing the map, use it too.

Z and M come through as they are: OGR holds both. Two things don't:

- OGR reads no empty Point inside a MultiPoint from WKB. Such a string gives a feature with no geometry and `UNSUPPORTED_GEOMETRY`, where OGR would have dropped the geometry without a word.
- Every other geometry of the conformance vectors comes back as the same WKB, open rings and short rings included. QGIS closes an open ring when it reads one from the driver, as it does from any OGR source.

## Writing files

```sh
python dist/geotini-ogr/ogr2geotini.py parcels.gpkg parcels.geotini --precision 6
```

It reads the first layer of any source GDAL opens (or `--layer`, with `--where` to filter), transforms to WGS 84 unless you give `--crs` or `--keep-crs`, and writes one string per feature with the header. `--checksum short` or `full` adds checks and writes `checksum=required`. `--favor size` writes the canonical strings, `--drop-m` leaves M out, and curves become straight segments with `GetLinearGeometry`. Features without a geometry are left out, and the count says how many.

## In ogr2ogr's SQL, with the SQLite extension

[The SQLite extension](../../src/sqlite) works inside GDAL too: `OGR_SQLITE_LOAD_EXTENSIONS` loads it into GDAL's SQLite dialect and into GeoPackage connections, so a field of strings in any source decodes in a query, and geometries encode in one. This needs no Python at all.

```sh
export OGR_SQLITE_LOAD_EXTENSIONS=/path/to/geotini.so

# Any source (CSV, shapefile, PostGIS, FlatGeobuf): the SQLite dialect sees geometries as SpatiaLite blobs.
ogr2ogr -f GPKG out.gpkg parcels.csv -nlt GEOMETRY -dialect SQLite -sql \
  "SELECT id, name, geotini_error(shape) AS error,
          CASE WHEN geotini_error(shape) IS NULL THEN geotini_decode_spatialite(shape, 4326) END AS geom
   FROM parcels"
ogr2ogr -f CSV out.csv roads.shp -dialect SQLite -sql \
  "SELECT name, geotini_encode_spatialite(geometry, 6) AS geotini FROM roads"

# A GeoPackage's own SQL sees GeoPackage blobs.
ogr2ogr -f GPKG out.gpkg in.gpkg -nlt GEOMETRY -sql "SELECT name, geotini_decode_gpkg(shape, 4326) AS geom FROM t"
ogr2ogr -f CSV out.csv in.gpkg -sql "SELECT name, geotini_encode_gpkg(geom, 6) AS geotini FROM buildings"
```

A string that doesn't decode stops the query with its code, so the `CASE` with `geotini_error` keeps the bad rows, without a geometry, instead. Give `-nlt GEOMETRY`: GDAL takes a SQL result's geometry type from its first row, so without it a Point first makes a Point layer, and with `-dim XY` or the target's limits Z and M can be dropped. `-dim XYZM` keeps them, but fills in Z and M of 0 where a geometry has none. GeoJSON has no M. In the tests the GeoPackage route gives every vector geometry back exactly in groups by dimension, and the canonical string again from `geotini_encode_gpkg` with each string's precisions.

## Speed

`ogr2ogr` into a GeoPackage, features a second, for the same 100,000 OpenStreetMap buildings as the QGIS plugin's numbers, at precision 6: the median of 5 runs of `test/bench.py`, process start included, on one Windows machine through Docker, with GDAL from conda-forge.

| features/s | 3.13, pure | 3.13, compiled | 3.8, pure |
|---|--:|--:|--:|
| `.geotini` file | 21,553 | 61,080 | 26,841 |
| `.geotini` file, `GEOMETRY_TYPE=GEOMETRY` (no type scan) | 21,236 | 65,273 | 22,126 |
| `GEOTINI:` over a CSV with the strings | 13,345 | 22,443 | 16,828 |
| the same buildings as GeoJSON lines (GDAL's GeoJSONSeq driver) | 32,635 | 36,054 | 41,459 |

So the pure driver reads about two thirds as fast as GDAL's own C++ GeoJSON lines driver, and with the compiled geotini installed it's faster than that, from a file a ninth the size: 4.0 MB of geotini against 36.2 MB of GeoJSON lines for these buildings. The type scan costs nothing measurable now that its WKB is kept for the read. The `GEOTINI:` route is slower, because each feature also goes through GDAL's Python bindings, field by field. Between two runs of the same case the numbers moved by up to 20%, so take the small differences as noise.

## A driver in C++

This one is Python, so GDAL can't ship it: RFC 76 says GDAL won't accept Python drivers into its tree. A C++ driver would be a vector driver in `ogr/ogrsf_frmts/geotini`, with the codec from libgeotini (`src/c`, the Rust crate behind a C interface). GDAL builds no Rust, so the codec would be either a C or C++ port vendored into GDAL, which then has to keep passing the vectors, or libgeotini as an optional external dependency, found by CMake like PROJ or GEOS are. The driver itself is small, a reader for lines and the `GEOTINI:` wrapper, but GDAL also expects a writer, fuzzing in OSS-Fuzz, autotest coverage and documentation, and a maintainer who answers for it. I'd only propose it once the format is frozen at 1.0 and people use the files.

## Tests

```sh
docker run --rm -v "$PWD:/repo:ro" -w /repo ghcr.io/osgeo/gdal:ubuntu-small-3.8.5 sh integrations/gdal/test/run.sh
```

`run.sh` builds the driver folder and runs `test/test_driver.py` with GDAL's Python bindings: every decode vector through a `.geotini` file as the same WKB, the types `AUTO` finds per geometry type and dimension, every invalid vector's code, the header and its errors, the open options, `GEOTINI:` over a CSV and over a GeoPackage with every kind of field, `ogrinfo`, and `ogr2ogr` into a GeoPackage and back through `ogr2geotini.py` to the canonical strings. With `GEOTINI_SQLITE_EXT` pointing at the built extension, the SQL routes above run too, over every vector. If ghcr.io can't be reached, `test/conda.Dockerfile` makes an image with GDAL from conda-forge, which is how they ran here: on GDAL 3.8.5 and 3.13.3. CI runs them in GDAL's images for 3.8.5 and the newest, and once with the compiled geotini installed. The QGIS plugin's tests check that QGIS opens files through the driver.

MIT license.
