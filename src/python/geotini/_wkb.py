"""WKB to and from GeoJSON geometry dicts, in pure Python, for the adapters.

The adapters for GDAL/OGR, DuckDB, GeoDjango, GeoArrow and Polars trade
geometries as WKB, so this module is the one place that reads and writes
it. It needs nothing outside the standard library.

dumps() writes ISO WKB, little-endian: a type code plus 1000 for Z and 3000
for Z and M, the way GEOS, GDAL and DuckDB write it. A geotini string can't
hold M without Z, so it never writes XYM. An empty Point is written with
NaN coordinates, as GEOS and GDAL do.

loads() reads ISO WKB and EWKB (PostGIS, and GEOS's default), either byte
order, with or without an SRID, and returns (geometry, has_z, has_m).
Positions keep every value the WKB has, so an XYM position is [x, y, m]:
the caller decides what to do with it (geojson() below). Curves, surfaces,
triangles and TINs have no GeoJSON form and raise ValueError.

The compiled module, when it's there, has the same two in Rust:
encode_wkb and decode_wkb, which go between WKB and geotini strings
without a dict, and their _many forms for lists. native() gives them, and
the adapters fall back to this module without them.

This module is private: its names may change with the adapters.
"""

import struct

TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
_CODE = dict((t, i + 1) for i, t in enumerate(TYPES))
_NAN = float('nan')
# The decoder's limit on nesting, the same as geotini's (SPEC.md section 15).
_MAX_DEPTH = 32

_EWKB_Z = 0x80000000
_EWKB_M = 0x40000000
_EWKB_SRID = 0x20000000


def _dim_of(g):
    """The number of values per position of a GeoJSON geometry: that of its
    first position, or 2 when it has none."""
    t = g['type']
    if t == 'GeometryCollection':
        for m in g['geometries']:
            d = _dim_of(m)
            if d:
                return d
        return 0
    c = g['coordinates']
    depth = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2,
             'MultiPolygon': 3}.get(t)
    if depth is None:
        raise ValueError('not a GeoJSON geometry type: %r' % (t,))
    for _ in range(depth):
        found = None
        for part in c:
            if len(part):
                found = part
                break
        if found is None:
            return 0
        c = found
    return len(c)


def dumps(g):
    """A GeoJSON geometry dict (lists or tuples) as ISO WKB, little-endian."""
    d = _dim_of(g) or 2
    if d not in (2, 3, 4):
        raise ValueError('positions must have 2, 3 or 4 values, got %d' % d)
    out = []
    _write(g, d, (0, 1000, 2000, 3000)[d - 2] if d < 4 else 3000, out)
    return b''.join(out)


def _flat(path, d):
    n = len(path)
    vals = []
    for p in path:
        if len(p) != d:
            raise ValueError('every position in a geometry must have %d values' % d)
        vals.extend(p)
    return struct.pack('<I%dd' % (n * d), n, *vals)


def _write(g, d, add, out):
    t = g['type']
    code = _CODE.get(t)
    if code is None:
        raise ValueError('not a GeoJSON geometry type: %r' % (t,))
    out.append(struct.pack('<BI', 1, code + add))
    if t == 'GeometryCollection':
        ms = g['geometries']
        out.append(struct.pack('<I', len(ms)))
        for m in ms:
            _write(m, d, add, out)
        return
    c = g['coordinates']
    if t == 'Point':
        if not len(c):
            c = (_NAN,) * d
        elif len(c) != d:
            raise ValueError('every position in a geometry must have %d values' % d)
        out.append(struct.pack('<%dd' % d, *c))
    elif t == 'LineString':
        out.append(_flat(c, d))
    elif t == 'Polygon':
        out.append(struct.pack('<I', len(c)))
        for ring in c:
            out.append(_flat(ring, d))
    elif t == 'MultiPoint':
        out.append(struct.pack('<I', len(c)))
        for p in c:
            _write({'type': 'Point', 'coordinates': p}, d, add, out)
    elif t == 'MultiLineString':
        out.append(struct.pack('<I', len(c)))
        for line in c:
            out.append(struct.pack('<BI', 1, 2 + add))
            out.append(_flat(line, d))
    else:
        out.append(struct.pack('<I', len(c)))
        for poly in c:
            out.append(struct.pack('<BI', 1, 3 + add))
            out.append(struct.pack('<I', len(poly)))
            for ring in poly:
                out.append(_flat(ring, d))


class _Reader(object):
    __slots__ = ('b', 'p')

    def __init__(self, b):
        self.b = b
        self.p = 0

    def need(self, n):
        if n < 0 or self.p + n > len(self.b):
            raise ValueError('WKB is truncated at byte %d' % self.p)


def loads(b):
    """WKB (ISO or EWKB, either byte order) as (geometry dict, has_z, has_m).

    Positions are lists with every value the WKB has: [x, y], [x, y, z],
    [x, y, m] or [x, y, z, m]. A Point whose values are all NaN is the empty
    Point. Raises ValueError for anything that isn't WKB of one of the seven
    GeoJSON types, or that has bytes left over.
    """
    if isinstance(b, memoryview):
        b = b.tobytes()
    elif isinstance(b, bytearray):
        b = bytes(b)
    elif not isinstance(b, bytes):
        raise TypeError('WKB must be bytes, got %s' % type(b).__name__)
    r = _Reader(b)
    flags = [None, None]
    g = _read(r, flags, 0)
    if r.p != len(b):
        raise ValueError('WKB has %d bytes left over' % (len(b) - r.p))
    return g, bool(flags[0]), bool(flags[1])


def _read(r, flags, depth):
    if depth > _MAX_DEPTH:
        raise ValueError('WKB is nested more than %d deep' % _MAX_DEPTH)
    r.need(5)
    b = r.b
    order = b[r.p]
    if order == 1:
        e = '<'
    elif order == 0:
        e = '>'
    else:
        raise ValueError('WKB has a bad byte order mark %d at byte %d' % (order, r.p))
    code = struct.unpack_from(e + 'I', b, r.p + 1)[0]
    r.p += 5
    z = m = False
    if code & (_EWKB_Z | _EWKB_M | _EWKB_SRID):
        z = bool(code & _EWKB_Z)
        m = bool(code & _EWKB_M)
        if code & _EWKB_SRID:
            r.need(4)
            r.p += 4
        code &= 0x0FFFFFFF
    else:
        kind = code // 1000
        if kind > 3:
            raise ValueError('WKB has an unknown geometry type %d' % code)
        z = kind in (1, 3)
        m = kind in (2, 3)
        code %= 1000
    if not 1 <= code <= 7:
        raise ValueError('WKB geometry type %d has no GeoJSON form' % code)
    # One dimension per geometry: a collection's members must match it.
    if flags[0] is None:
        flags[0], flags[1] = z, m
    elif (flags[0], flags[1]) != (z, m):
        raise ValueError('WKB mixes dimensions in one geometry')
    d = 2 + z + m
    t = TYPES[code - 1]
    if code == 1:
        r.need(8 * d)
        c = list(struct.unpack_from('%s%dd' % (e, d), b, r.p))
        r.p += 8 * d
        if all(v != v for v in c):
            c = []
        return {'type': 'Point', 'coordinates': c}
    if code == 2:
        return {'type': t, 'coordinates': _path(r, e, d)}
    if code == 3:
        return {'type': t, 'coordinates': [_path(r, e, d) for _ in range(_count(r, e, 4))]}
    n = _count(r, e, 9)
    if code == 7:
        return {'type': t, 'geometries': [_read(r, flags, depth + 1) for _ in range(n)]}
    want = code - 3
    out = []
    for _ in range(n):
        part = _read(r, flags, depth + 1)
        if part['type'] != TYPES[want - 1]:
            raise ValueError('a WKB %s holds a %s' % (t, part['type']))
        out.append(part['coordinates'])
    return {'type': t, 'coordinates': out}


def _count(r, e, least):
    """A count, checked against the bytes left (each item takes at least
    `least` bytes) before anything is allocated from it."""
    r.need(4)
    n = struct.unpack_from(e + 'I', r.b, r.p)[0]
    r.p += 4
    r.need(n * least)
    return n


def _path(r, e, d):
    n = _count(r, e, 8 * d)
    v = struct.unpack_from('%s%dd' % (e, n * d), r.b, r.p)
    r.p += 8 * n * d
    if d == 2:
        return [[x, y] for x, y in zip(v[0::2], v[1::2])]
    return [list(v[i:i + d]) for i in range(0, n * d, d)]


def drop_m(g, xym):
    """g without its M values: the third value of each position when xym
    (positions [x, y, m]), else the fourth."""
    k = 2 if xym else 3

    def walk(c, depth):
        if depth == 0:
            return c[:k] if len(c) > k else c
        return [walk(x, depth - 1) for x in c]

    t = g['type']
    if t == 'GeometryCollection':
        return {'type': t, 'geometries': [drop_m(m, xym) for m in g['geometries']]}
    depth = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2,
             'MultiPolygon': 3}[t]
    return {'type': t, 'coordinates': walk(g['coordinates'], depth)}


def native(name):
    """The compiled module's function `name` (encode_wkb, decode_wkb,
    encode_wkb_many or decode_wkb_many), or None without the compiled
    module or with one built before it had them."""
    import geotini
    c = geotini._compiled
    return getattr(c, name, None) if c is not None else None


def check_m(m):
    if m not in ('keep', 'drop'):
        raise ValueError("m must be 'keep' or 'drop', got %r" % (m,))


def xym_error():
    return ValueError("the geometry has M without Z, which a geotini string can't hold; "
                      "pass m='drop' to encode it without its M values")


def geojson(b, m='keep'):
    """WKB as a GeoJSON geometry dict that geotini.encode takes.

    m='keep' keeps M where geotini can hold it, with Z (positions [x, y, z,
    m]), and raises ValueError for XYM. m='drop' drops M values always.
    """
    g, z, has_m = loads(b)
    if has_m and (m == 'drop' or not z):
        if m != 'drop':
            raise xym_error()
        g = drop_m(g, not z)
    return g


def strip_m(g):
    """A decoded geotini geometry without M (positions of 4 values become 3)."""
    return drop_m(g, False) if _dim_of(g) == 4 else g
