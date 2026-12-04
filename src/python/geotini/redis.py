"""Redis: geometries as geotini strings, in keys or hash fields, with a point
in a GEO set for GEOSEARCH, and a cache keyed by the canonical string.

    from geotini.redis import Store, cached

    parcels = Store(client, prefix='parcel:', geo_key='parcels:geo', precision=6)
    parcels.set('p1', geometry)
    parcels.search(longitude=14.42, latitude=50.08, radius=500, with_geometry=True)
    area = cached(client, s, lambda g: str(shapely.geometry.shape(g).area), to=6, ttl=3600)

Redis GEO holds points only, so the string keeps the geometry and its
centroid goes into the GEO set. Nothing here imports redis-py: you pass a
client (redis.Redis, 4.0 or newer, or anything with execute_command and
pipeline), and the functions send it raw commands. The extra (pip install
geotini[redis]) installs redis-py for convenience. Replies may be bytes or
str (decode_responses either way). GEOSEARCH needs Redis 6.2 or newer, or
Valkey.

Store(..., binary=True) keeps each geometry's binary value (SPEC.md section
23) instead of its string, about three quarters of the bytes. Its reads ask
redis-py for bytes (NEVER_DECODE, redis-py 4.1 and newer), so they work
with decode_responses set too.
"""

import geotini
from geotini import _geoindex

__all__ = ['Store', 'geo_point', 'cache_key', 'cached']

# Redis keeps GEO points as 52-bit geohashes in Web Mercator's latitude range.
MAX_LAT = 85.05112878
_INF = float('inf')


def _text(v):
    if v is None or isinstance(v, str):
        return v
    if isinstance(v, bytes):
        return v.decode('utf-8')
    return str(v)


def _write(geometry, to, decode, binary=False):
    """The canonical string at `to`, or with binary its value, for a
    geometry, a geotini string or a binary value."""
    read = dict(decode or {})
    if isinstance(geometry, str):
        s = geotini.canonical(geometry, to=to, **read)
        return geotini.to_value(s, max_length=_INF, max_positions=_INF) if binary else s
    if isinstance(geometry, (bytes, bytearray, memoryview)):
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


def geo_point(geometry):
    """The point a geometry goes into a GEO set at, [lng, lat]: its centroid
    (planar, by area, length or count, unwrapped across the antimeridian),
    with the latitude kept within the 85.05112878 degrees Redis takes. None
    for a geometry without positions."""
    g = _geojson(geometry)
    _geoindex.on_globe(g, 'a Redis GEO set')
    c = _geoindex.centroid(g)
    if c is None:
        return None
    return [c[0], max(-MAX_LAT, min(MAX_LAT, c[1]))]


class Store(object):
    """Geometries under ids. Each is the canonical string at the store's
    settings, in its own key (prefix + id) or, with `hash`, a field of one
    hash; and its point is in the GEO set `geo_key` (prefix + 'geo' unless
    given, False for none). Writes go in one MULTI, so the string and the
    point change together. `decode` is a dict of geotini.decode's options,
    for every string the store reads. With binary=True each geometry is
    kept as its binary value, bytes, and read back as bytes."""

    def __init__(self, client, prefix='geotini:', geo_key=None, hash=None, precision=5, z_precision=None,
                 m_precision=None, checksum=False, decode=None, binary=False):
        if not hasattr(client, 'execute_command') or not hasattr(client, 'pipeline'):
            raise TypeError('Expected a redis-py client')
        if hash is not None and (not isinstance(hash, str) or not hash):
            raise TypeError('hash must be a non-empty string')
        if geo_key is None:
            geo_key = prefix + 'geo'
        if geo_key is not False and (not isinstance(geo_key, str) or not geo_key or geo_key == hash):
            raise TypeError('geo_key must be a non-empty string other than hash, or False')
        if binary is not True and binary is not False:
            raise TypeError('binary must be True or False')
        self.binary = binary
        self.client = client
        self.prefix = prefix
        self.geo_key = geo_key
        self.hash = hash
        self.to = {'precision': precision, 'z_precision': z_precision, 'm_precision': m_precision,
                   'checksum': checksum}
        self.decode = dict(decode or {})

    def _id(self, v):
        if not isinstance(v, (str, int)) or isinstance(v, bool):
            raise TypeError('An id is a str or an int')
        v = str(v)
        if self.hash is None and self.prefix + v == self.geo_key:
            raise ValueError('The id %s would be the key of the GEO set' % v)
        return v

    def _get_cmd(self, k):
        return ('HGET', self.hash, k) if self.hash is not None else ('GET', self.prefix + k)

    def _geometry(self, s):
        if s is None:
            return None
        if self.binary:
            return geotini.decode_value(s, **self.decode)
        return geotini.decode(_text(s), **self.decode)

    def _read(self, *args):
        """A command whose reply is the stored form: bytes in a binary store,
        whatever the client decodes to otherwise."""
        if self.binary:
            return self.client.execute_command(*args, NEVER_DECODE=True)
        return self.client.execute_command(*args)

    def _transaction(self, cmds):
        pipe = self.client.pipeline(transaction=True)
        for c in cmds:
            pipe.execute_command(*c)
        return pipe.execute()

    def set(self, id, geometry, point=None):
        """Writes a geometry, a Feature, anything with __geo_interface__, a
        geotini string or a binary value under id, and returns what it
        wrote: the string, or the value in a binary store. `point`, (lng,
        lat), overrides the centroid."""
        k = self._id(id)
        s = _write(geometry, self.to, self.decode, self.binary)
        cmds = [('HSET', self.hash, k, s) if self.hash is not None else ('SET', self.prefix + k, s)]
        if self.geo_key is not False:
            own = geotini.decode_value if self.binary else geotini.decode
            p = point if point is not None else geo_point(own(s, max_length=_INF, max_positions=_INF))
            if p is not None:
                if not (-180 <= p[0] <= 180 and -MAX_LAT <= p[1] <= MAX_LAT):
                    raise ValueError('A GEO point needs a longitude and a latitude within 85.05112878')
                cmds.append(('GEOADD', self.geo_key, repr(float(p[0])), repr(float(p[1])), k))
            else:
                cmds.append(('ZREM', self.geo_key, k))
        self._transaction(cmds)
        return s

    def get(self, id):
        """The geometry under id, or None."""
        return self._geometry(self._read(*self._get_cmd(self._id(id))))

    def get_string(self, id):
        """The string under id, or None. A binary store converts its value."""
        v = self._read(*self._get_cmd(self._id(id)))
        if self.binary and v is not None:
            return geotini.from_value(v, **self.decode)
        return _text(v)

    def get_many(self, ids):
        """The geometries under several ids, in order, None where there's none."""
        ks = [self._id(i) for i in ids]
        if not ks:
            return []
        if self.hash is not None:
            out = self._read('HMGET', self.hash, *ks)
        else:
            out = self._read('MGET', *[self.prefix + k for k in ks])
        return [self._geometry(s) for s in out]

    def delete(self, id):
        """Removes the geometry under id and its point."""
        k = self._id(id)
        cmds = [('HDEL', self.hash, k) if self.hash is not None else ('DEL', self.prefix + k)]
        if self.geo_key is not False:
            cmds.append(('ZREM', self.geo_key, k))
        self._transaction(cmds)

    def search(self, longitude=None, latitude=None, member=None, radius=None, width=None, height=None, unit='m',
               count=None, any=False, order='ASC', with_geometry=False):
        """GEOSEARCH on the GEO set: from (longitude, latitude) or a member,
        within `radius` or a `width` by `height` box, in `unit` (m, km, mi
        or ft), nearest first unless order='DESC', at most `count`. Returns
        a list of (id, distance), or of (id, distance, geometry) with
        with_geometry=True."""
        if self.geo_key is False:
            raise TypeError('This store has no GEO set')
        args = ['GEOSEARCH', self.geo_key]
        if member is not None:
            args += ['FROMMEMBER', str(member)]
        else:
            args += ['FROMLONLAT', repr(float(longitude)), repr(float(latitude))]
        if radius is not None:
            args += ['BYRADIUS', repr(radius), unit]
        else:
            args += ['BYBOX', repr(width), repr(height), unit]
        args.append('DESC' if order == 'DESC' else 'ASC')
        if count is not None:
            args += ['COUNT', str(int(count))]
            if any:
                args.append('ANY')
        args.append('WITHDIST')
        # redis-py parses a GEOSEARCH reply with the options its own
        # geosearch() passes, and 4.x fails without them.
        reply = self.client.execute_command(*args, store=False, store_dist=False, withdist=True, withcoord=False,
                                            withhash=False)
        rows = [(_text(r[0]), float(_text(r[1]))) for r in reply]
        if with_geometry and rows:
            gs = self.get_many([r[0] for r in rows])
            return [(r[0], r[1], g) for r, g in zip(rows, gs)]
        return rows


def cache_key(geometry, to, prefix='geotini:cache:', checksum=False, max_length=None, max_positions=None):
    """The cache key for a geometry, a Feature, anything with
    __geo_interface__, or a geotini string: prefix and the canonical string
    at `to`, the settings your application fixes (a precision, or a dict of
    geotini.encode's options). `to` is required: a key at a string's own
    settings would give one geometry several keys. A string is read with
    checksum, max_length and max_positions."""
    if to is None:
        raise TypeError('cache_key needs to, the settings every key is written at')
    t = to if isinstance(to, dict) else {'precision': to}
    read = {'checksum': checksum, 'max_length': max_length, 'max_positions': max_positions}
    return prefix + _write(geometry, t, read)


def cached(client, geometry, compute, to, prefix='geotini:cache:', ttl=None, checksum=False, max_length=None,
           max_positions=None):
    """The cached value for a geometry, or compute(geometry) stored under its
    cache_key, with an expiry of `ttl` seconds when given. compute gets the
    geometry as a GeoJSON dict, and returns a str: serialize anything else
    yourself."""
    k = cache_key(geometry, to, prefix, checksum, max_length, max_positions)
    hit = client.execute_command('GET', k)
    if hit is not None:
        return _text(hit)
    v = compute(geotini.decode(k[len(prefix):], max_length=_INF, max_positions=_INF))
    if not isinstance(v, str):
        raise TypeError('compute must return a str')
    if ttl is not None:
        client.execute_command('SET', k, v, 'EX', str(int(ttl)))
    else:
        client.execute_command('SET', k, v)
    return v
