"""MongoDB: geometries in documents as geotini strings, with a small GeoJSON
geometry beside each one for the 2dsphere index.

    from geotini.mongodb import to_document, from_document, index_spec, geo_intersects

    parcels.create_index(index_spec())                     # [('geom_index', '2dsphere')]
    parcels.insert_one(dict(name=name, **to_document(geometry, precision=6)))
    for doc in parcels.find(geo_intersects(viewport)):
        draw(from_document(doc))

MongoDB's 2dsphere index only reads GeoJSON, so a document keeps the string,
which holds the geometry exactly, and an index field with the geometry's
box as a polygon ('bbox', the default), its centroid ('centroid'), or the
whole geometry in 2D ('geometry') when queries must be exact.

Nothing here imports pymongo: the functions build documents, index keys and
query filters as dicts for any driver. The extra (pip install
geotini[mongodb]) installs pymongo 4.0 or newer for convenience.

The string field holds the canonical string (favor='size') at the settings
given, so one geometry is always the same text: a unique index on it keeps
one document per geometry, and key() gives the value to look one up by.

Z and M stay in the string. The index geometry is 2D, because the 2dsphere
index reads longitude and latitude only.

With binary=True the field holds the geometry's binary value (SPEC.md
section 23) instead of its string: bytes, which pymongo stores as BSON
Binary and gives back as bytes, about three quarters of the string's size.
from_document reads either, since BSON says which a field holds.
"""

import geotini
from geotini import _geoindex

__all__ = ['to_document', 'from_document', 'key', 'index_geometry', 'index_spec', 'geo_within',
           'geo_intersects', 'near']

STRICT = {'type': 'name', 'properties': {'name': 'urn:x-mongodb:crs:strictwinding:EPSG:4326'}}
MODES = ('bbox', 'centroid', 'geometry')
_INF = float('inf')


def _fields(field, index_field):
    if not isinstance(field, str) or not field:
        raise TypeError('field must be a non-empty string')
    if index_field is None:
        index_field = field + '_index'
    if not isinstance(index_field, str) or not index_field or index_field == field:
        raise TypeError('index_field must be a non-empty string other than field')
    return field, index_field


def _bytes(v):
    """v when it's a binary value as pymongo gives one back (bytes, or a
    bson.Binary of the generic subtype, 0), a bytearray or a memoryview;
    None otherwise."""
    if isinstance(v, (bytes, bytearray, memoryview)):
        if getattr(v, 'subtype', 0) != 0:
            raise TypeError('A BSON Binary of subtype %r is not a geotini value' % (v.subtype,))
        return v
    return None


def _decode(s, options):
    """A geotini string or a binary value, decoded with decode's options."""
    if _bytes(s) is not None:
        return geotini.decode_value(s, **dict(options or {}))
    return geotini.decode(s, **dict(options or {}))


def key(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, decode=None, binary=False):
    """The canonical string for a geometry, a Feature, anything with
    __geo_interface__, a geotini string or a binary value, at the settings
    given: what to_document writes, and so the value to look a geometry up
    by or to keep unique. With binary=True it's the canonical binary value,
    bytes. A string or a value is read with decode, a dict of
    geotini.decode's options, and written again at the settings: its own
    precision doesn't carry over."""
    if binary is not True and binary is not False:
        raise TypeError('binary must be True or False')
    to = {'precision': precision, 'z_precision': z_precision, 'm_precision': m_precision, 'checksum': checksum}
    read = dict(decode or {})
    if isinstance(geometry, str):
        s = geotini.canonical(geometry, to=to, **read)
        return geotini.to_value(s, max_length=_INF, max_positions=_INF) if binary else s
    if _bytes(geometry) is not None:
        if binary:
            return geotini.canonical_value(geometry, to=to, **read)
        return geotini.canonical(geotini.from_value(geometry, **read), to=to, max_length=_INF, max_positions=_INF)
    if binary:
        return geotini.encode_value(geometry, favor='size', **to)
    return geotini.encode(geometry, favor='size', **to)


def _geojson(g):
    if hasattr(g, '__geo_interface__'):
        g = g.__geo_interface__
    if isinstance(g, dict) and g.get('type') == 'Feature':
        g = g.get('geometry')
    if not isinstance(g, dict) or not isinstance(g.get('type'), str):
        raise TypeError('Expected a GeoJSON geometry, a Feature or a geotini string')
    return g


def index_geometry(geometry, index='bbox'):
    """The GeoJSON geometry the index field gets for a geometry, or None
    when it has no positions. 'bbox' covers its box on the sphere,
    'centroid' is a Point, and 'geometry' is the geometry itself in 2D with
    its rings closed. Raises ValueError for a position that isn't a
    longitude and latitude."""
    if index not in MODES:
        raise ValueError('index must be one of %s, or False' % ', '.join(MODES))
    g = _geojson(geometry)
    _geoindex.on_globe(g, "MongoDB's 2dsphere index")
    if index == 'geometry':
        return _geoindex.sphere_geometry(g)
    if index == 'centroid':
        c = _geoindex.centroid(g)
        return None if c is None else {'type': 'Point', 'coordinates': c}
    b = _geoindex.bounds(g)
    return None if b is None else _geoindex.cover(b)


def to_document(geometry, field='geom', index_field=None, index='bbox', precision=5, z_precision=None,
                m_precision=None, checksum=False, decode=None, binary=False):
    """The fields to put in a document, as a dict: the canonical geotini
    string at `field`, or with binary=True its binary value (bytes, stored
    as BSON Binary), and the index geometry at `index_field` (field +
    '_index'), None when there's nothing to index. `index` is 'bbox', the
    default, 'centroid', 'geometry', or False for no index field. The other
    options are geotini.encode's, and `decode` (a dict of geotini.decode's
    options) reads a geotini string or a binary value."""
    field, index_field = _fields(field, index_field)
    if index is not False and index not in MODES:
        raise ValueError('index must be one of %s, or False' % ', '.join(MODES))
    s = key(geometry, precision, z_precision, m_precision, checksum, decode, binary)
    out = {field: s}
    if index is not False:
        out[index_field] = index_geometry(_decode(s, {'max_length': _INF, 'max_positions': _INF}), index)
    return out


def from_document(doc, field='geom', checksum=False, max_length=None, max_positions=None):
    """The geometry of a document, decoded from `field` (a dotted path
    works), or None when the document has none. A string field is decoded
    as a string, and a binary one (bytes, or a bson.Binary of subtype 0) as
    a binary value. The other options are geotini.decode's: set them for
    documents others can write."""
    field, _ = _fields(field, None)
    v = doc
    for part in field.split('.'):
        v = v.get(part) if isinstance(v, dict) or hasattr(v, 'get') else None
        if v is None:
            return None
    return _decode(v, {'checksum': checksum, 'max_length': max_length, 'max_positions': max_positions})


def index_spec(field='geom', index_field=None):
    """The 2dsphere index on the index field, as create_index takes it:
    [('geom_index', '2dsphere')]."""
    return [(_fields(field, index_field)[1], '2dsphere')]


def _area(area, strict, decode):
    g = _decode(area, decode) if isinstance(area, str) or _bytes(area) is not None else _geojson(area)
    _geoindex.on_globe(g, "MongoDB's 2dsphere index")
    out = _geoindex.sphere_geometry(g)
    if out is None:
        raise ValueError('The query geometry is empty')
    if strict:
        if out['type'] != 'Polygon':
            raise ValueError('strict works on a Polygon only')
        out['crs'] = STRICT
    return out


def geo_within(area, field='geom', index_field=None, strict=False, decode=None):
    """A filter for documents whose index geometry lies inside an area: a
    Polygon or MultiPolygon, a Feature, anything with __geo_interface__, or
    a geotini string. strict=True reads a Polygon by its winding, for one
    larger than a hemisphere."""
    return {_fields(field, index_field)[1]: {'$geoWithin': {'$geometry': _area(area, strict, decode)}}}


def geo_intersects(geometry, field='geom', index_field=None, strict=False, decode=None):
    """A filter for documents whose index geometry meets a geometry, a
    Feature, anything with __geo_interface__, or a geotini string."""
    return {_fields(field, index_field)[1]: {'$geoIntersects': {'$geometry': _area(geometry, strict, decode)}}}


def near(point, field='geom', index_field=None, max_distance=None, min_distance=None, decode=None):
    """A filter that sorts documents by distance from a point, nearest
    first: (lng, lat), a GeoJSON Point, or a geotini string of one.
    max_distance and min_distance are in metres. It needs the 2dsphere
    index."""
    p = point
    if isinstance(p, str) or _bytes(p) is not None:
        p = _decode(p, decode)
    elif hasattr(p, '__geo_interface__'):
        p = p.__geo_interface__
    if isinstance(p, dict) and p.get('type') == 'Feature':
        p = p.get('geometry')
    if isinstance(p, dict) and p.get('type') == 'Point':
        p = p['coordinates']
    if not isinstance(p, (list, tuple)) or len(p) < 2:
        raise TypeError('Expected (lng, lat), a Point or a geotini string of one')
    g = {'type': 'Point', 'coordinates': [p[0], p[1]]}
    _geoindex.on_globe(g, "MongoDB's 2dsphere index")
    q = {'$geometry': g}
    if max_distance is not None:
        q['$maxDistance'] = max_distance
    if min_distance is not None:
        q['$minDistance'] = min_distance
    return {_fields(field, index_field)[1]: {'$near': q}}
