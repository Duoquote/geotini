# Changelog

## 0.1.0 (unreleased)

The first version of the ArcGIS Pro toolbox, written for ArcGIS Pro 3.x and not yet run in it.

- `geotini.pyt` with Encode Geometries To A geotini Field (`EncodeField`) and Decode A geotini Field To Features (`DecodeField`), the same pair as the QGIS plugin's algorithms.
- Geometries go through arcpy's constructors and point by point, so the doubles pass through as they are; rings are turned the way ArcGIS keeps them, and what ArcGIS has no form for is refused with `UNSUPPORTED_GEOMETRY`.
- The pure Python geotini package is next to the toolbox, pinned by `integrations/vendor/pin.json`; geotini installed in a cloned conda environment is used instead when it's as new.
- Tested with a stand-in for arcpy on Python 3.9 to 3.14, every conformance vector included.
