"""The work behind geotini.pyt, kept out of the toolbox so it can be tested
without ArcGIS: which geotini runs, and arcpy geometries to and from the
GeoJSON dicts geotini reads and writes.

The conversion builds geometries with arcpy's constructors (Point, Array,
PointGeometry, Multipoint, Polyline, Polygon) and reads them back point by
point, so the doubles go through untouched: no Esri JSON or WKT text in
between. Esri's model decides what comes through:

- A feature class holds one kind of geometry: points, multipoints,
  polylines or polygons. A polyline is a LineString or a MultiLineString,
  a polygon a Polygon or a MultiPolygon, and reading one back gives the
  single type when it has one part.
- There's no GeometryCollection, and no empty geometry inside a
  multipart one.
- Exterior rings run clockwise and holes counterclockwise. A ring that
  runs the other way is reversed on the way in, and every ring is closed.
- Z and M are kept when the feature class has them. M without Z can't be
  written as a geotini string, and neither can an M that's not set (NaN):
  both need m='drop'.
"""

import importlib
import importlib.util
import math
import os
import sys

TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
#: The feature class geometry type for each geotini type.
SHAPE = {'Point': 'POINT', 'MultiPoint': 'MULTIPOINT', 'LineString': 'POLYLINE', 'MultiLineString': 'POLYLINE',
         'Polygon': 'POLYGON', 'MultiPolygon': 'POLYGON'}
UNSUPPORTED = 'UNSUPPORTED_GEOMETRY'


def _here():
    return os.path.dirname(os.path.abspath(__file__))


def _version(v):
    out = []
    for part in str(v).split('.'):
        digits = ''
        for ch in part:
            if not ch.isdigit():
                break
            digits += ch
        out.append(int(digits or 0))
    return tuple(out)


def _load_vendored():
    name = '_geotini_arcgis_vendored'
    if name in sys.modules:
        return sys.modules[name]
    folder = os.path.join(_here(), 'geotini_arcgis_vendor', 'geotini')
    if not os.path.isfile(os.path.join(folder, '__init__.py')):
        return None
    spec = importlib.util.spec_from_file_location(name, os.path.join(folder, '__init__.py'),
                                                  submodule_search_locations=[folder])
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def load():
    """(geotini, where): geotini installed in the Python environment when it's
    at least as new as the copy next to the toolbox, else that copy.
    GEOTINI_ARCGIS_VENDORED=1 forces the copy."""
    vendored = _load_vendored()
    installed = None
    if os.environ.get('GEOTINI_ARCGIS_VENDORED', '') in ('', '0') or vendored is None:
        try:
            import geotini as installed
        except ImportError:
            installed = None
    if vendored is None and installed is None:
        raise ImportError('geotini is neither installed nor next to the toolbox in geotini_arcgis_vendor/')
    newer = vendored is None or _version(installed.__version__) >= _version(vendored.__version__) if installed else False
    if newer:
        return installed, 'installed'
    return vendored, 'vendored'


geotini, SOURCE = load()
GeotiniError = tuple(set(m.GeotiniError for m in (geotini, sys.modules.get('_geotini_arcgis_vendored')) if m))


def describe():
    impl = getattr(geotini, 'implementation', 'pure')
    return 'geotini %s, %s, %s' % (geotini.__version__, 'compiled' if impl == 'native' else 'pure Python', SOURCE)


# Rings

def _signed_area(ring):
    """Twice the signed area of a ring of positions, positive when it runs
    counterclockwise (x to the right, y up)."""
    a = 0.0
    for i in range(len(ring) - 1):
        a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
    if ring and ring[0][:2] != ring[-1][:2]:
        a += ring[-1][0] * ring[0][1] - ring[0][0] * ring[-1][1]
    return a


def _esri_ring(ring, exterior):
    """A GeoJSON ring the way ArcGIS keeps it: closed, clockwise when it's an
    exterior ring and counterclockwise when it's a hole."""
    ring = list(ring)
    if ring and ring[0] != ring[-1]:
        ring.append(ring[0])
    area = _signed_area(ring)
    if (exterior and area > 0) or (not exterior and area < 0):
        ring.reverse()
    return ring


# GeoJSON to arcpy

def dims(g):
    """Values per position of a GeoJSON geometry: that of its first position,
    or 0 when it has none."""
    t = g['type']
    if t == 'GeometryCollection':
        for m in g['geometries']:
            d = dims(m)
            if d:
                return d
        return 0
    c = g['coordinates']
    while c and isinstance(c[0], (list, tuple)):
        c = c[0]
    return len(c)


def _has_empty(g):
    t = g['type']
    c = g['coordinates']
    if t == 'Point':
        return not c
    if t in ('LineString', 'MultiPoint'):
        return not c or any(not p for p in c)
    if t in ('Polygon', 'MultiLineString'):
        return not c or any(not r for r in c)
    return not c or any(not p or any(not r for r in p) for p in c)


def to_arcpy(arcpy, g, shape, has_z, has_m, sr=None):
    """A GeoJSON geometry dict as an arcpy geometry for a feature class of
    shape ('POINT', 'MULTIPOINT', 'POLYLINE' or 'POLYGON'), with Z and M when
    the feature class has them (0 where the string has none). Returns None
    for an empty geometry, which a feature class keeps as a null shape.
    Raises ValueError for a geometry the feature class can't hold."""
    t = g['type']
    if t == 'GeometryCollection' or SHAPE[t] != shape and not (t == 'Point' and shape == 'MULTIPOINT'):
        raise ValueError('a %s does not fit a %s feature class' % (t, shape.lower()))
    if _has_empty(g):
        if t == 'Point' or not g['coordinates']:
            return None
        raise ValueError('an empty part in a %s, which ArcGIS has no form for' % t)

    def point(p):
        z = p[2] if has_z and len(p) > 2 else (0.0 if has_z else None)
        m = p[3] if has_m and len(p) > 3 else (0.0 if has_m else None)
        return arcpy.Point(p[0], p[1], z, m)

    def array(points):
        return arcpy.Array([point(p) for p in points])

    c = g['coordinates']
    if t == 'Point':
        if shape == 'MULTIPOINT':
            return arcpy.Multipoint(array([c]), sr, has_z, has_m)
        return arcpy.PointGeometry(point(c), sr, has_z, has_m)
    if t == 'MultiPoint':
        return arcpy.Multipoint(array(c), sr, has_z, has_m)
    lines = [c] if t == 'LineString' else c if t == 'MultiLineString' else []
    for line in lines:
        if len(line) < 2:
            raise ValueError('a line of %d position, which ArcGIS has no form for' % len(line))
    if t == 'LineString':
        return arcpy.Polyline(arcpy.Array([array(c)]), sr, has_z, has_m)
    if t == 'MultiLineString':
        return arcpy.Polyline(arcpy.Array([array(line) for line in c]), sr, has_z, has_m)
    polygons = [c] if t == 'Polygon' else c
    rings = []
    for poly in polygons:
        for i, ring in enumerate(poly):
            ring = _esri_ring(ring, i == 0)
            if len(ring) < 4 or _signed_area(ring) == 0:
                # ArcGIS drops a ring without area when it simplifies the
                # polygon, so it's refused here instead of lost there.
                raise ValueError('a ring without area, which ArcGIS does not keep')
            rings.append(array(ring))
    return arcpy.Polygon(arcpy.Array(rings), sr, has_z, has_m)


# arcpy to GeoJSON

def _position(p, has_z, has_m, m):
    out = [p.X, p.Y]
    if has_z:
        if p.Z is None or p.Z != p.Z:
            raise ValueError("a point has no Z value (NaN), which a geotini string can't hold")
        out.append(p.Z)
    if has_m and m == 'keep':
        if not has_z:
            raise ValueError("the geometry has M without Z, which a geotini string can't hold; drop M to encode it")
        if p.M is None or p.M != p.M:
            raise ValueError("a point has no M value (NaN), which a geotini string can't hold; drop M to encode it")
        out.append(p.M)
    return out


def from_arcpy(geom, has_z, has_m, m='keep', densify=None):
    """An arcpy geometry as a GeoJSON dict for geotini.encode. has_z and
    has_m are the feature class's. A geometry with curves is densified first:
    densify is the deviation, in the units of its spatial reference."""
    if geom is None:
        return None
    if getattr(geom, 'hasCurves', False):
        if densify is None:
            raise ValueError('the geometry has curves; give a deviation to densify them')
        ext = geom.extent
        span = max(abs(ext.XMax - ext.XMin), abs(ext.YMax - ext.YMin), 1.0)
        # A maximum distance larger than the geometry leaves straight
        # segments alone; only curves get vertices.
        geom = geom.densify('DISTANCE', span * 4, densify)
    pos = lambda p: _position(p, has_z, has_m, m)  # noqa: E731
    kind = geom.type
    if kind == 'point':
        p = geom.firstPoint if hasattr(geom, 'firstPoint') else geom.centroid
        if p is None or p.X is None or (isinstance(p.X, float) and math.isnan(p.X)):
            return {'type': 'Point', 'coordinates': []}
        return {'type': 'Point', 'coordinates': pos(p)}
    parts = [geom.getPart(i) for i in range(geom.partCount)]
    if kind == 'multipoint':
        # A multipoint's parts are its points: an Array of one point, or a
        # Point, either is taken.
        points = []
        for part in parts:
            points.extend(pos(p) for p in (_iter(part) if _is_array(part) else [part]))
        return {'type': 'MultiPoint', 'coordinates': points}
    if kind == 'polyline':
        lines = [[pos(p) for p in _iter(part) if p is not None] for part in parts]
        if len(lines) == 1:
            return {'type': 'LineString', 'coordinates': lines[0]}
        return {'type': 'MultiLineString', 'coordinates': lines}
    if kind == 'polygon':
        polygons = []
        for part in parts:
            rings, ring = [], []
            for p in _iter(part):
                if p is None:
                    if ring:
                        rings.append(ring)
                    ring = []
                else:
                    ring.append(pos(p))
            if ring:
                rings.append(ring)
            polygons.append(rings)
        if len(polygons) == 1:
            return {'type': 'Polygon', 'coordinates': polygons[0]}
        return {'type': 'MultiPolygon', 'coordinates': polygons}
    raise ValueError('a %s has no geotini form' % kind)


def _is_array(x):
    return hasattr(x, 'count') and not hasattr(x, 'X')


def _iter(array):
    for i in range(array.count):
        yield array.getObject(i)


def output_shape(types):
    """The feature class geometry type for strings of these geotini types, or
    None when they need more than one (or none fits)."""
    shapes = set()
    for t in types:
        if t == 'GeometryCollection':
            continue
        shapes.add(SHAPE[t])
    if shapes == {'POINT', 'MULTIPOINT'}:
        return 'MULTIPOINT'
    return shapes.pop() if len(shapes) == 1 else None


# Fields copied from a table to the decoded feature class, by arcpy.Field.type.
FIELD_TYPES = {'String': 'TEXT', 'Integer': 'LONG', 'SmallInteger': 'SHORT', 'BigInteger': 'BIGINTEGER',
               'Double': 'DOUBLE', 'Single': 'FLOAT', 'Date': 'DATE', 'DateOnly': 'DATEONLY', 'TimeOnly': 'TIMEONLY',
               'TimestampOffset': 'TIMESTAMPOFFSET', 'GUID': 'GUID', 'Blob': 'BLOB'}
