<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for ArcGIS Pro

A Python toolbox for ArcGIS Pro with two tools, the same pair as the QGIS plugin's algorithms: one adds a text field of geotini strings to a feature class, the other makes a feature class from a table with a text field of strings.

I haven't run it in ArcGIS Pro. I wrote it against the arcpy documentation for Pro 3.x and tested it with a stand-in for arcpy that follows that documentation (`test/fake_arcpy.py`, [Tests](#tests) says what it checks and what it can't). Treat it as untested on real ArcGIS until someone has run it there, and please open an issue with what happens if you do.

## Setting it up

```sh
python integrations/arcgis/build.py            # dist/geotini-arcgis
```

That folder holds `geotini.pyt`, `geotini_arcgis.py` next to it, and `geotini_arcgis_vendor/geotini`, the pure Python package at the version pinned in `integrations/vendor/pin.json`. Copy the folder anywhere, then in ArcGIS Pro: Catalog pane > Toolboxes > Add Toolbox, and pick `geotini.pyt`. The tools appear under it, and in Python as `arcpy.geotini.EncodeField` and `arcpy.geotini.DecodeField` after `arcpy.ImportToolbox(r"...\geotini.pyt")`.

That's all it needs: the vendored package runs on the Python Pro ships, 3.9 to 3.13. The other way is to install geotini into the Python environment, which gets the compiled module on Windows x64, about 10 times faster to decode and 30 times to encode than pure Python in the package's own measurements. Pro's default environment can't be changed, so clone it first, in the Python Command Prompt:

```sh
conda create --clone arcgispro-py3 --name geotini-py3
activate geotini-py3
python -m pip install geotini
proswap geotini-py3
```

The toolbox uses an installed geotini when it's the same version as its copy or newer, and the copy otherwise; `GEOTINI_ARCGIS_VENDORED=1` forces the copy. Each run's messages start with which one it used.

## Encode Geometries To A geotini Field

Adds a text field (`geotini` by default) to the input feature class or layer and fills it, one string per feature, like Calculate Field does. Its parameters are the precision (5), the spatial reference to encode in (WGS 1984; clear it to keep the data's coordinates), the check (none, short or full) and the encoder (default, or size for the canonical strings), and under "Z and M" the Z and M precisions and Drop M.

The geometries are projected through the cursor's spatial reference, without a geographic transformation unless the environment sets one. The field is as long as the longest string. A shapefile's text field holds 254 characters, so when a string is longer the tool stops before adding the field; use a geodatabase. A null shape gives a null string, and a curve is densified first, to within 10^-precision of the curve in the units of the spatial reference, so the error stays under the string's own rounding.

```python
arcpy.geotini.EncodeField("parcels", "geotini", 6, arcpy.SpatialReference(4326), "none", "size")
```

## Decode A geotini Field To Features

Makes a feature class from a table, a layer or a CSV with a text field of strings, with every ordinary field of the input copied. A string holds no spatial reference, so you give the one it was written in, WGS 1984 by default. The decoder's options are there too: Require A Check, and under Limits the most characters and positions in a string.

The geometry type comes from the strings, read in a first pass: Points give a point feature class, Points with MultiPoints a multipoint one, lines a polyline one, polygons a polygon one, with Z and M when any string has them (0 where a string has none). A feature class holds one kind, so strings of several kinds stop the tool with their counts, and you choose the Geometry Type; strings of the other kinds are then refused.

A string that's refused gives a row with no shape and its code in the `geotini_error` field: `TRUNCATED`, `CHECKSUM` and the other codes of SPEC.md section 14, or `UNSUPPORTED_GEOMETRY` for a geometry ArcGIS has no form for (below). With Rejected Rows set, those rows go to that table instead. An empty or null string gives a row with no shape and no error.

```python
arcpy.geotini.DecodeField("parcels.csv", "shape", r"C:\data\p.gdb\parcels", arcpy.SpatialReference(4326))
```

## What comes through

The tools build geometries with arcpy's constructors and read them back point by point, so the doubles pass through as they are, without Esri JSON or WKT text in between. ArcGIS's geometry model decides the rest:

- Points, multipoints, polylines and polygons only. A GeometryCollection is refused.
- A polyline or polygon with one part reads back as a LineString or Polygon, so a MultiLineString of one line comes back as a LineString.
- ArcGIS keeps exterior rings clockwise and holes counterclockwise, and every ring closed. A string whose rings run the other way (GeoJSON's convention is counterclockwise outside) comes back with them reversed: the same shape, a different string.
- An empty part inside a multipart geometry, a line of one position and a ring without area have no form in ArcGIS and are refused, instead of being dropped when ArcGIS simplifies the shape. An empty geometry is a null shape.
- Z and M are kept when the feature class has them. A string can't hold M without Z, or an M that isn't set (NaN), so those need Drop M.
- A geodatabase stores coordinates on a grid, the feature class's XY resolution: 10^-9 degrees by default in WGS 1984, and 0.0001 m in a projected system. A decoded coordinate is stored to that grid, so the double you read back can differ from the string's in the last digits, and encoding it again gives the same string as long as the string's precision is coarser than the resolution. Precision 7 or less in degrees is.

Of the 4,386 decode vectors without options, 3,961 go through and back unchanged apart from the ring direction and the one-part multis above; 169 collections and 256 geometries with empty parts, one-position lines or rings without area are refused.

## Tests

```sh
python integrations/arcgis/test/test_toolbox.py
```

They load `geotini.pyt` from a built folder with `test/fake_arcpy.py` as `arcpy`. The stand-in follows the documentation where the toolbox depends on it, and is strict where ArcGIS is: one geometry type per feature class, Z and M flags that match, exterior rings clockwise, holes counterclockwise, and polygon parts read as an exterior ring then its holes with None between rings. They check every decode vector through the geometry conversion both ways, the toolbox's parameters, both tools end to end on in-memory datasets (fields copied, error rows, the rejected table, the mixed-type error, decoder options, Drop M, the shapefile limit), and every vector through Decode and then Encode back to its canonical string, one feature class per type and dimension.

What they can't check is anything real arcpy does differently from its documentation: how the geometry constructors treat a ring that's nearly degenerate, how polygons get simplified when they're stored, the XY resolution, whether a multipoint's parts read back as Points or as Arrays (the toolbox takes either), cursor and field details in each kind of workspace, and the tool dialogs. CI runs the tests on Windows with Python 3.9, 3.11 and 3.13, the versions ArcGIS Pro 3.x ships, and on Linux.

MIT license.
