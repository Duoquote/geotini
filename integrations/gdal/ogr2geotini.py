"""Writes a .geotini file from any vector source GDAL reads.

    python ogr2geotini.py SOURCE OUT.geotini [options]

GDAL's Python drivers are read-only, so `ogr2ogr -f GEOTINI` can't exist;
this is the other direction. It needs GDAL's Python bindings, and sits
next to ogr_geotini.py, whose copy of geotini it uses.

Options:
  --layer NAME          the layer to read (the first by default)
  --where SQL           only the features this attribute filter keeps
  --precision N         decimals kept, 0 to 15 (default 5)
  --z-precision N       decimals for Z (default: precision)
  --m-precision N       decimals for M (default: precision)
  --checksum KIND       none, short or full (default none)
  --favor NAME          default, size (the canonical strings) or speed
  --crs CRS             transform to this CRS first (default EPSG:4326)
  --keep-crs            write the coordinates as they are, in the layer's CRS
  --drop-m              leave M out (a layer with M but no Z needs it)

The header line names the CRS (`#geotini crs=EPSG:4326`), and says
`checksum=required` when the strings carry a check, so the driver refuses
a string without one. Features without a geometry are left out. Curves
are written as their straight-segment approximation (GetLinearGeometry).
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ogr_geotini  # noqa: E402

CHECKS = {'none': None, 'short': 'short', 'full': True}


def authority(srs):
    """'AUTH:CODE' for an osr.SpatialReference, or None."""
    if srs is None:
        return None
    srs = srs.Clone()
    if srs.AutoIdentifyEPSG() == 0 or srs.GetAuthorityName(None):
        name, code = srs.GetAuthorityName(None), srs.GetAuthorityCode(None)
        if name and code:
            return '%s:%s' % (name, code)
    return None


def write(source, out, layer=None, where=None, precision=5, z_precision=None, m_precision=None, checksum='none', favor='default',
          crs='EPSG:4326', keep_crs=False, drop_m=False):
    """Writes out; returns (features written, features without a geometry)."""
    from osgeo import gdal, ogr, osr
    gdal.UseExceptions()
    ds = gdal.OpenEx(source, gdal.OF_VECTOR)
    if ds is None:
        raise SystemExit('GDAL could not open %s' % source)
    lyr = ds.GetLayerByName(layer) if layer else ds.GetLayer(0)
    if lyr is None:
        raise SystemExit('%s has no layer %s' % (source, layer or '0'))
    if where:
        lyr.SetAttributeFilter(where)
    src = lyr.GetSpatialRef()
    transform, header_crs = None, None
    if keep_crs:
        header_crs = authority(src)
    else:
        dst = osr.SpatialReference()
        dst.SetFromUserInput(crs)
        dst.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
        header_crs = crs
        if src is not None and not src.IsSame(dst):
            src = src.Clone()
            src.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
            transform = osr.CoordinateTransformation(src, dst)
    options = {'precision': precision, 'z_precision': z_precision, 'm_precision': m_precision,
               'checksum': CHECKS[checksum], 'favor': None if favor == 'default' else favor}
    head = ogr_geotini.HEADER
    if header_crs:
        head += ' crs=' + header_crs
    if checksum != 'none':
        head += ' checksum=required'
    written = skipped = 0
    with open(out, 'w', newline='\n') as f:
        if head != ogr_geotini.HEADER:
            f.write(head + '\n')
        for feat in lyr:
            g = feat.GetGeometryRef()
            if g is None:
                skipped += 1
                continue
            g = g.Clone()
            if g.HasCurveGeometry():
                g = g.GetLinearGeometry()
            if transform is not None:
                g.Transform(transform)
            try:
                d = ogr_geotini._wkb.geojson(bytes(g.ExportToIsoWkb(ogr.wkbNDR)), 'drop' if drop_m else 'keep')
                f.write(ogr_geotini.geotini.encode(d, **options) + '\n')
            except ValueError as e:
                raise SystemExit('feature %d: %s' % (feat.GetFID(), e))
            written += 1
    return written, skipped


def main(argv=None):
    p = argparse.ArgumentParser(description='Write a .geotini file from a vector source GDAL reads.')
    p.add_argument('source')
    p.add_argument('out')
    p.add_argument('--layer')
    p.add_argument('--where')
    p.add_argument('--precision', type=int, default=5)
    p.add_argument('--z-precision', type=int)
    p.add_argument('--m-precision', type=int)
    p.add_argument('--checksum', choices=sorted(CHECKS), default='none')
    p.add_argument('--favor', choices=['default', 'size', 'speed'], default='default')
    p.add_argument('--crs', default='EPSG:4326')
    p.add_argument('--keep-crs', action='store_true')
    p.add_argument('--drop-m', action='store_true')
    a = p.parse_args(argv)
    n, skipped = write(a.source, a.out, a.layer, a.where, a.precision, a.z_precision, a.m_precision, a.checksum, a.favor,
                       a.crs, a.keep_crs, a.drop_m)
    print('%d strings written to %s%s' % (n, a.out, ', %d features without a geometry left out' % skipped
                                          if skipped else ''))


if __name__ == '__main__':
    main()
