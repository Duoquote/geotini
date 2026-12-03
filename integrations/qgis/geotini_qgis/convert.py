"""QgsGeometry to and from geotini strings, through ISO WKB.

QGIS reads and writes ISO WKB with Z, M or both, keeps an open or short
ring as it is, and writes an empty Point with NaN coordinates, which is
what the package's WKB module expects. So Z and M come through both ways.

What doesn't: a geotini string can't hold M without Z, so an XYM geometry
raises ValueError unless m='drop'. Curves have no GeoJSON form: with
segmentize=True they're turned into lines first (QGIS's default
tolerance), otherwise they raise ValueError. Triangles, TINs and
polyhedral surfaces raise ValueError. A geometry's CRS isn't written,
because a string has none: the caller transforms first (see the encode
algorithm) and assigns a CRS when it decodes.
"""

from qgis.core import QgsGeometry, QgsWkbTypes

from .loader import _wkb, geotini

CHECKS = {'none': False, 'false': False, 'short': 'short', 'full': True, 'true': True}
FAVORS = {'default': None, 'size': 'size', 'speed': 'speed'}


def to_qgs(s, checksum=False, max_length=None, max_positions=None, m='keep'):
    """A geotini string as a QgsGeometry. The decoder options are
    geotini.decode's; set them for strings from elsewhere. Raises
    GeotiniError (with .code) for a string that isn't valid."""
    _wkb.check_m(m)
    g = geotini.decode(s, checksum=checksum, max_length=max_length, max_positions=max_positions)
    if m == 'drop':
        g = _wkb.strip_m(g)
    geom = QgsGeometry()
    geom.fromWkb(_wkb.dumps(g))
    if geom.isNull():
        # QGIS 3.40 and newer refuse a MultiPoint holding an empty Point,
        # which a geotini string can hold and WKB can carry.
        raise ValueError('QGIS refused the %s' % g['type'])
    return geom


def from_qgs(geom, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, m='keep',
             segmentize=False):
    """A QgsGeometry as a geotini string, or None for a null geometry. The
    options are geotini.encode's."""
    _wkb.check_m(m)
    if geom is None or geom.isNull():
        return None
    if QgsWkbTypes.isCurvedType(geom.wkbType()):
        if not segmentize:
            raise ValueError('%s is a curve, which has no GeoJSON form; segmentize it first'
                             % QgsWkbTypes.displayString(geom.wkbType()))
        geom = QgsGeometry(geom.constGet().segmentize())
    g = _wkb.geojson(bytes(geom.asWkb()), m)
    return geotini.encode(g, precision, z_precision, m_precision, checksum, favor)


def checksum_option(v):
    """'none', 'short', 'full' (or a bool) as encode's checksum."""
    if isinstance(v, bool):
        return v
    key = str(v).strip().lower()
    if key not in CHECKS:
        raise ValueError("checksum must be 'none', 'short' or 'full', got %r" % (v,))
    return CHECKS[key]


def favor_option(v):
    key = str(v).strip().lower()
    if key not in FAVORS:
        raise ValueError("favor must be 'default', 'size' or 'speed', got %r" % (v,))
    return FAVORS[key]
