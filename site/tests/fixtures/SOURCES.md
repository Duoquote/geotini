# Where the test files come from

The unit tests in `tests/unit/` and the Playwright tests in `tests/files.spec.ts` read these. Each one was downloaded on 2026-12-07 and is kept byte for byte (`.gitattributes` turns line-ending conversion off for this folder). They're small on purpose: the biggest is 99 kB.

| File | From | License |
|---|---|---|
| `ne_110m_lakes.geojson` | [Natural Earth](https://www.naturalearthdata.com/) 1:110m lakes, as GeoJSON in [nvkelso/natural-earth-vector](https://github.com/nvkelso/natural-earth-vector/blob/master/geojson/ne_110m_lakes.geojson) | Public domain |
| `ne_110m_lakes.zip` | The same lakes as a zipped Shapefile, from Natural Earth's download server (`naciscdn.org/naturalearth/110m/physical/ne_110m_lakes.zip`) | Public domain |
| `land-110m.topojson` | `land-110m.json` of [world-atlas](https://github.com/topojson/world-atlas) 2, made from Natural Earth's land polygons | ISC, and the data is public domain |
| `KML_Samples.kml` | Google's [KML documentation](https://developers.google.com/kml/documentation/KML_Samples.kml) | CC BY 4.0 for the documentation, Apache 2.0 for its samples |
| `usgs-significant-month.csv` | The USGS feed of [significant earthquakes of the past 30 days](https://earthquake.usgs.gov/earthquakes/feed/v1.0/csv.php) | Public domain (US government work) |
| `poly00.fgb`, `alldatatypes.fgb`, `heterogeneous.fgb`, `unknown_feature_count.fgb` | `test/data` of [flatgeobuf/flatgeobuf](https://github.com/flatgeobuf/flatgeobuf/tree/master/test/data) | BSD-2-Clause |
| `gdal.gpx`, `north_core.gpx` | `test/data` of [placemark/togeojson](https://github.com/placemark/togeojson/tree/main/test/data) | BSD-2-Clause. `gdal.gpx` comes from GDAL's tests and says "X/MIT licence" in its first comment. |

Four files were written here, from the Natural Earth lakes, with [wkx](https://github.com/cschwarz/wkx) 0.5.0. wkx isn't a dependency of the playground: it was run once, so that the WKT and WKB the tests read come from another program than the reader under test.

| File | What |
|---|---|
| `lakes.wkt` | The 24 lakes as WKT, one per line |
| `lakes.wkb.hex` | The 24 lakes as WKB in hex, one per line |
| `lakes.ewkb.hex` | The first five as EWKB in hex with SRID 4326 |
| `lakes.wkb` | The first five as binary WKB, one after another |

`poly00.fgb` is in the British National Grid (EPSG:27700), which is why it's the file the tests use for the "expects WGS84" note.
