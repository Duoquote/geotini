"""GDAL/OGR: osgeo.ogr.Geometry to and from geotini strings, through WKB.

    from geotini.ogr import to_ogr, from_ogr

    to_ogr(s)        -> an osgeo.ogr.Geometry
    from_ogr(geom)   -> str

Needs GDAL's Python bindings, 3.1 or newer (pip install geotini[gdal]
builds them against the GDAL on the machine, so it's often easier to take
both from conda-forge or the system's packages). Nothing else: no numpy.

Z and M are kept both ways: OGR reads and writes ISO WKB with Z, M or
both. geotini can't hold M without Z, so an XYM geometry raises
ValueError unless m='drop'. Curves (CircularString, CompoundCurve,
CurvePolygon, MultiCurve, MultiSurface) and surfaces have no GeoJSON form:
from_ogr raises ValueError for them, and geom.GetLinearGeometry() turns a
curve into lines first. OGR keeps rings as they are, so an open ring stays
open both ways. The spatial reference isn't written: geotini strings have
none, and to_ogr takes `srs` to assign one.
"""

from osgeo import ogr

import geotini
from geotini import _wkb

__all__ = ['to_ogr', 'from_ogr']


def to_ogr(s, srs=None, checksum=False, max_length=None, max_positions=None, m='keep'):
    """A geotini string as an osgeo.ogr.Geometry, with srs (an
    osr.SpatialReference) assigned if given. The decoder options are
    geotini.decode's: set them for strings from elsewhere. m='drop' leaves
    M out."""
    _wkb.check_m(m)
    g = geotini.decode(s, checksum=checksum, max_length=max_length, max_positions=max_positions)
    if m == 'drop':
        g = _wkb.strip_m(g)
    wkb = _wkb.dumps(g)
    try:
        geom = ogr.CreateGeometryFromWkb(wkb)
    except RuntimeError as e:  # with ogr.UseExceptions()
        raise ValueError('OGR refused the geometry: %s' % e)
    if geom is None:
        raise ValueError('OGR refused the geometry')
    if srs is not None:
        geom.AssignSpatialReference(srs)
    return geom


def from_ogr(geom, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, m='keep'):
    """An osgeo.ogr.Geometry as a geotini string. The options are
    geotini.encode's; m='drop' leaves M out, which an XYM geometry needs."""
    _wkb.check_m(m)
    if not isinstance(geom, ogr.Geometry):
        raise TypeError('expected an osgeo.ogr.Geometry, got %s' % type(geom).__name__)
    if geom.HasCurveGeometry():
        raise ValueError('%s is a curve, which has no GeoJSON form; geom.GetLinearGeometry() makes lines of it'
                         % geom.GetGeometryName())
    wkb = geom.ExportToIsoWkb(ogr.wkbNDR)
    return geotini.encode(_wkb.geojson(bytes(wkb), m), precision, z_precision, m_precision, checksum, favor)
