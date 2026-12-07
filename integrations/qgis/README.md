<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for QGIS

A QGIS plugin for geotini strings: expression functions you can use anywhere QGIS takes an expression, two Processing algorithms that turn a layer's geometries into a text field and a text field into a layer, and menu items to copy features as strings and paste strings as features. It runs on QGIS 3.28 and newer, QGIS 4 included, and needs nothing but QGIS: the plugin carries the pure Python geotini package.

It isn't on plugins.qgis.org yet. Build the zip and install it from there:

```sh
python integrations/qgis/build.py        # dist/geotini_qgis-0.1.0.zip
```

Then in QGIS: Plugins > Manage and Install Plugins > Install from ZIP, pick the file, and Install Plugin. The CI job also keeps the zip as an artifact (`geotini-qgis-plugin`).

## Expression functions

They're in the expression builder under "geotini", with help text, and they take named arguments the way QGIS's own functions do:

```
geotini_encode($geometry)
geotini_encode(transform($geometry, @layer_crs, 'EPSG:4326'), precision:=6)
geotini_decode("shape")
geotini_canonical("shape", to_precision:=6)
geotini_error("shape")
geotini_is_valid("shape", checksum:=true)
```

| Function | Gives |
|---|---|
| `geotini_encode(geometry, precision:=5, z_precision, m_precision, checksum:='none', favor:='default', m:='keep')` | The string. `checksum` is `'none'`, `'short'` or `'full'`, and `favor:='size'` writes the canonical string. |
| `geotini_decode(string, checksum:=false, max_length, max_positions, m:='keep')` | The geometry, with Z and M. |
| `geotini_canonical(string, to_precision, to_z_precision, to_m_precision, to_checksum, checksum:=false, max_length, max_positions)` | The canonical string, at the string's own settings, or at `to_precision` and the rest when given. |
| `geotini_error(string, checksum:=false, max_length, max_positions)` | The code a string is refused with, like `TRUNCATED` or `CHECKSUM`, or NULL when it decodes. |
| `geotini_is_valid(string, checksum:=false, max_length, max_positions)` | true or false. |

The decoder options are the package's: `checksum:=true` refuses a string without a check, and `max_length` and `max_positions` are the limits of SPEC.md section 14, with -1 for none. Set them for strings that came from elsewhere.

A NULL string or geometry gives NULL, and a NULL option means its default. A string that doesn't decode is an evaluation error with its code, the same as a bad argument to a built-in function, so in a field calculator over a column that may hold bad strings, test first: `if(geotini_is_valid("shape"), geotini_decode("shape"), NULL)`.

The geometry is encoded in the coordinates it has. In a projected layer that's metres, and precision 5 is then a hundredth of a millimetre, so transform to WGS 84 first, as in the second example above. A decoded geometry has no CRS either: it's in whatever the string was written in.

Some places they're useful:

- In the field calculator, to fill a text field with `geotini_encode($geometry)`, or to find bad strings with `geotini_error("shape") IS NOT NULL` in Select by Expression.
- As a virtual field, so a table shows the string of each feature without storing it.
- In symbology, with a Geometry Generator symbol layer whose expression is `geotini_decode("shape")`. That draws a table of strings on the map without decoding it into a layer first, though it decodes every string on every redraw.

## Processing algorithms

Both are in the Processing toolbox under geotini, and in `processing.run` as `geotini:encode` and `geotini:decode`.

### Encode geometries to a geotini field

`geotini:encode` takes a vector layer and gives the same layer with a text field added. The dialog has the field name (`geotini`), the precision (5), the CRS to encode in (WGS 84; clear it to keep the layer's coordinates), the kind of check, the encoder, and whether to keep the geometry. Under Advanced parameters are the Z and M precisions, Drop M, and whether to turn curves into straight segments, which is on: unchecked, a curve stops the algorithm. A NULL geometry gives a NULL string.

```python
processing.run('geotini:encode', {'INPUT': layer, 'PRECISION': 6, 'FAVOR': 1, 'OUTPUT': 'parcels.gpkg'})
```

`FAVOR` is 0 for the default encoder, 1 for `size` (the canonical string, 1.8 times as long to write in pure Python on buildings, below) and 2 for `speed`. `CHECKSUM` is 0, 1 or 2 for none, short and full.

### Decode a geotini field to geometries

`geotini:decode` takes a layer or a table without geometries, a CSV file say, and a text field of strings, and gives a layer with the strings' geometries and every input field. You pick the CRS the strings were written in, WGS 84 by default, since a string doesn't say. Require a check, and the two limits under Advanced parameters, are the decoder's options.

```python
processing.run('geotini:decode', {'INPUT': 'parcels.csv', 'FIELD': 'shape', 'CRS': 'EPSG:4326',
                                  'OUTPUT': 'parcels.gpkg', 'ERRORS': 'rejected.gpkg'})
```

The output's geometry type comes from the strings, read in a first pass:

- One type gives that type, with Z and M when any string has them. A string without Z in a layer with Z gets Z = 0, and the same for M.
- Single and multi parts of one kind, Polygon and MultiPolygon say, give the multi type, and the single ones become one-part multis.
- Several kinds in 2D give QGIS's generic geometry type, which a GeoPackage keeps. A temporary layer or a shapefile takes one type, so there each geometry becomes a GeometryCollection holding it, and the log says so.
- Several kinds with Z or M always give a GeometryCollection with Z or M, because a layer of the generic type drops Z and M.

A string that's refused gives a row with no geometry and its code in the `geotini_error` field. With Rejected rows set, those rows go there instead, without a geometry, and the output holds only the good ones. An empty or NULL string is a row with no geometry and no error. The algorithm's log counts the refused strings by code, with the first feature of each.

## Copy and paste

Plugins > geotini has two items:

- Copy selected features as geotini strings: the selection of the active layer, transformed to WGS 84, one canonical string per line at precision 7 (about a centimetre), on the clipboard.
- Paste geotini strings as features: one string per line from the clipboard, read as WGS 84 and transformed to the active layer's CRS, added to the layer, which has to be in edit mode. It's one undo step. A line that's refused, or a geometry of another kind than the layer's (a polygon into a line layer), is skipped, and the message bar says which lines and why. When the layer has no Z or M and a string does, they're dropped, and the message bar says that too.

Pasted text is limited to 1 MB a string and 262,144 positions, since it can come from anywhere.

## Which geotini runs

The plugin carries the pure package in `geotini_qgis/_vendor/geotini`, copied by `build.py` at the version pinned in `integrations/vendor/pin.json`. If QGIS's Python has geotini installed and it's the same version or newer, the plugin uses that one instead. On the common platforms pip installs the compiled module, which is faster (numbers below). On Windows, from the OSGeo4W Shell:

```sh
python -m pip install geotini
```

The plugin logs which one it uses in the geotini tab of the Log Messages panel, and the Processing log of each run starts with it. `GEOTINI_QGIS_VENDORED=1` in the environment forces the copy, and `GEOTINI_PURE=1` makes either one pure Python.

The pin is the SHA-256 of every file it copies. When `src/python/geotini` changes, `build.py` refuses to run until someone checks the new files and takes them:

```sh
python integrations/vendor/vendor.py check   # what changed since the pin
python integrations/vendor/vendor.py pin     # take the current files, after the tests pass
```

## What comes through

Z and M come through both ways, through WKB, wherever QGIS holds them. Every geometry of the conformance vectors decodes to the same doubles in QGIS 3.28, 3.44 and 4.4, and encodes back to its canonical string, with these exceptions, all from QGIS or GDAL and not from the plugin:

- QGIS refuses a MultiPoint holding an empty Point in WKB, in every version tested. The expression gives an error, and the decode algorithm a row with `UNSUPPORTED_GEOMETRY`.
- A geotini ring can be open, or shorter than 4 positions. QGIS keeps it that way, and so does a GeoPackage written from QGIS, but QGIS's OGR provider closes an open ring of a Polygon or MultiPolygon as it reads one from a file. Encoding it again gives the string of the closed ring.
- A string can't hold M without Z: an XYM geometry needs `m:='drop'` (Drop M in the algorithm).
- QGIS writes a feature without a geometry into a GeoPackage as an empty geometry, so a refused or NULL string reads back as an empty one, not a NULL. The error field still tells them apart.
- QGIS reads no CRS from a GeoPackage layer of GeometryCollections, even one GDAL wrote. Set it in the layer's properties.
- QGIS 3.x can't write a GeometryCollection with Z and no M to a file: QgsVectorFileWriter fails, and the algorithm stops with that error. QGIS 4 can. In QGIS 3 a temporary layer holds them.
- A shapefile's text field holds 254 characters, which buildings fit (40 characters on average below at precision 6), but long lines and polygons don't. Use a GeoPackage.

## Speed

Features a second for 100,000 OpenStreetMap buildings (2,571 from Prague, Milan, Buenos Aires, New York and Seoul, repeated) at precision 6, the median of 5 runs of `test/bench.py` in the qgis/qgis 4.4.0 and 3.44.16 images on one Windows machine through Docker. The input is a GeoPackage, a table of strings for decoding and a MultiPolygon layer for encoding.

| features/s | 4.4, pure | 4.4, compiled | 3.44, pure |
|---|--:|--:|--:|
| decode to a GeoPackage | 20,018 | 35,281 | 19,950 |
| decode to a temporary layer | 25,019 | 52,001 | 24,421 |
| encode to a temporary layer | 7,434 | 34,497 | 7,911 |
| encode, favor size | 4,158 | 29,377 | 4,671 |
| save the polygons to a GeoPackage (`native:savefeatures`) | 175,413 | 164,589 | 173,779 |

The last row is QGIS copying the same buildings into a GeoPackage, with no geotini in it, for scale. So decoding a layer of 100,000 buildings takes 5 seconds with the plugin as it comes, and 2.8 with the compiled geotini installed.

The decode algorithm keeps each string's WKB from its first pass and decodes it once, up to 256 MB as it counts them (the WKB and 64 bytes a feature), which is about 960,000 buildings like these. Without that it decodes every string twice: 10,762 features a second into a GeoPackage on 3.44 in the same run, against 19,950 with it.

## Tests

The tests run headless in the official QGIS images, against the plugin as Install from ZIP leaves it: `run.sh` builds the zip and unpacks it into a plugins folder.

```sh
docker run --rm -v "$PWD:/repo:ro" -w /repo qgis/qgis:4.4.0 sh integrations/qgis/test/run.sh
```

They evaluate every function with QgsExpression on every decode vector (the geometry back as the same WKB, then the canonical string from `geotini_encode`), every invalid vector (its error code), and on NULLs and options. They run both algorithms through `processing.run`: every vector through a GeoPackage and back, read both with OGR (the exact geometries) and with QGIS; the output types for mixed strings; refused rows to a field and to their own output; the decoder options; CRSs; and the encoder's options, Z and M, curves and XYM. They also load the plugin the way QGIS's plugin manager does, check `metadata.txt` against QGIS's own version check, and test copy and paste on layers. With the OGR driver from `integrations/gdal` on the path, they check that QGIS opens a `.geotini` file and a CSV through it.

CI runs them on QGIS 3.28 (the oldest LTR the plugin supports), the current LTR (3.44) and the current release (4.4 when written), and on the current release with the compiled geotini installed. What CI can't show is the GUI: the dialogs, the expression builder's help, the menu items and the message bar. I checked those parts of the code against the QGIS API, but only the functions behind them run in the tests.

## Why it's in `integrations/`

The plugin is built from the Python package and holds no codec of its own, like the warehouse functions in `integrations/udf`. `src/` is for implementations of the format. If it goes to plugins.qgis.org, it gets its own tag and release workflow from this folder.

MIT license.
