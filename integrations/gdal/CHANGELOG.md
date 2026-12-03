# Changelog

## 0.1.0 (unreleased)

The first version of the OGR driver, for GDAL 3.8 and newer.

- `ogr_geotini.py`, a read-only Python driver (GEOTINI): `.geotini` files, one string per line with an optional `#geotini crs=... checksum=required` header, and a text field of any source GDAL opens through the `GEOTINI:` prefix. Refused strings give features with no geometry and their code in `geotini_error`.
- Open options for the CRS, the decoder's check and limits, the geometry type (read from the strings by default), and the layer and field of a `GEOTINI:` source.
- `ogr2geotini.py` writes `.geotini` files from any source GDAL reads, since Python drivers can't write.
- Recipes for the SQLite extension in `ogr2ogr`'s SQL, both ways, through `OGR_SQLITE_LOAD_EXTENSIONS`.
- Tested on GDAL 3.8.5 and 3.13.3 with every conformance vector, and in QGIS 3.44 and 4.4.
