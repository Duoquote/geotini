# Changelog

## 0.1.0 (unreleased)

The first version of the QGIS plugin, for QGIS 3.28 and newer, QGIS 4 included.

- Expression functions `geotini_encode`, `geotini_decode`, `geotini_canonical`, `geotini_error` and `geotini_is_valid`, with named optional arguments, the decoder's options, and NULL in, NULL out.
- Processing algorithms `geotini:encode` (a text field of strings, in WGS 84 or the layer's CRS, with every encoder option, Drop M and curves to straight segments) and `geotini:decode` (a layer from a text field, in the CRS you give, with the geometry type read from the strings, refused rows to an error field or their own output, and the decoder's options).
- Plugins > geotini: copy the selected features as strings, and paste strings as features into a layer in edit mode.
- The pure Python geotini package is in the plugin, pinned by `integrations/vendor/pin.json`; an installed geotini at the same version or newer is used instead.
- Tested headless in the qgis/qgis images for 3.28, 3.44 and 4.4: every conformance vector through the functions and through a GeoPackage both ways.
