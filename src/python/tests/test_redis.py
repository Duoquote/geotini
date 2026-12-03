"""geotini.redis: the store and the cache against an in-memory stand-in for
Redis, and against a real Redis through redis-py when GEOTINI_REDIS_URL is
set (CI runs it with a Redis service container).

    GEOTINI_REDIS_URL=redis://127.0.0.1:6379 python -m unittest tests.test_redis
"""

import math
import os
import unittest

import geotini
from geotini import _geoindex
from geotini import redis as gr

from .adapters import geometry_vectors, optional, same, settings
from .helpers import raised

URL = os.environ.get('GEOTINI_REDIS_URL')
redis = optional('redis') if URL else None

BUILDING = {'type': 'Polygon', 'coordinates': [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718],
                                                 [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]]}


def on_globe(g):
    try:
        _geoindex.on_globe(g, 'the test')
        return True
    except ValueError:
        return False


class Fake(object):
    """Just enough of Redis, answering in bytes as redis-py does by default."""

    def __init__(self):
        self.db = {}
        self.log = []

    def execute_command(self, *args, **options):
        self.log.append(args)
        for a in args:
            if not isinstance(a, str):
                raise TypeError('arguments are str')
        cmd, k, rest = args[0], args[1], args[2:]
        b = lambda v: None if v is None else v.encode('utf-8')  # noqa: E731
        if cmd == 'SET':
            self.db[k] = rest[0]
            return b'OK'
        if cmd == 'GET':
            return b(self.db.get(k))
        if cmd == 'MGET':
            return [b(self.db.get(x)) for x in (k,) + rest]
        if cmd == 'DEL':
            return int(self.db.pop(k, None) is not None)
        if cmd in ('HSET', 'GEOADD'):
            h = self.db.setdefault(k, {})
            if cmd == 'HSET':
                h[rest[0]] = rest[1]
            else:
                h[rest[2]] = (float(rest[0]), float(rest[1]))
            return 1
        if cmd == 'HGET':
            return b(self.db.get(k, {}).get(rest[0]))
        if cmd == 'HMGET':
            return [b(self.db.get(k, {}).get(f)) for f in rest]
        if cmd in ('HDEL', 'ZREM'):
            return int(self.db.get(k, {}).pop(rest[0], None) is not None)
        if cmd == 'GEOSEARCH':
            pts = self.db.get(k, {})
            frm = pts[rest[1]] if rest[0] == 'FROMMEMBER' else (float(rest[1]), float(rest[2]))
            radius = float(rest[rest.index('BYRADIUS') + 1])
            rows = sorted((dist(frm, p), m) for m, p in pts.items())
            return [[m.encode(), ('%.4f' % d).encode()] for d, m in rows if d <= radius]
        raise ValueError(cmd)

    def pipeline(self, transaction=True):
        fake = self

        class Pipe(object):
            def __init__(self):
                self.q = []

            def execute_command(self, *args):
                self.q.append(args)

            def execute(self):
                return [fake.execute_command(*c) for c in self.q]

        return Pipe()


def dist(a, b):
    r = math.pi / 180
    h = math.sin((b[1] - a[1]) * r / 2) ** 2 + math.cos(a[1] * r) * math.cos(b[1] * r) * math.sin((b[0] - a[0]) * r / 2) ** 2
    return 2 * 6372797.560856 * math.asin(math.sqrt(h))


class Store(unittest.TestCase):
    def test_vectors(self):
        f = Fake()
        for i, s in enumerate(geometry_vectors()[::5]):
            g, opts = geotini.decode(s), settings(s)
            canon = geotini.encode(g, favor='size', **opts)
            keys = gr.Store(f, prefix='k:', geo_key='k-geo', **opts)
            hashed = gr.Store(f, hash='h', geo_key=False, **opts)
            if on_globe(g):
                self.assertEqual(keys.set(i, g), canon, s)
                self.assertEqual(same(keys.get(i), g), '', s)
            else:
                raised(ValueError, keys.set, i, g)
            self.assertEqual(hashed.set(i, s), canon, s)
            self.assertEqual(same(hashed.get(i), g), '', s)
            self.assertEqual(hashed.get_string(str(i)), canon)
        self.assertIsNone(keys.get('nothing'))
        self.assertEqual(hashed.get_many([0, 'nothing'])[1], None)

    def test_multi_and_search(self):
        f = Fake()
        store = gr.Store(f, prefix='parcel:', geo_key='parcels:geo', precision=6)
        s = store.set('p1', BUILDING)
        self.assertEqual(s, geotini.encode(BUILDING, precision=6, favor='size'))
        self.assertEqual(f.log[0], ('SET', 'parcel:p1', s))
        self.assertEqual(f.log[1][:2], ('GEOADD', 'parcels:geo'))
        self.assertEqual([float(x) for x in f.log[1][2:4]], gr.geo_point(geotini.decode(s)))
        store.set('p2', {'type': 'Point', 'coordinates': [14.43, 50.09]})
        store.set('far', {'type': 'Point', 'coordinates': [16.6, 49.2]})
        rows = store.search(longitude=14.4227, latitude=50.0857, radius=2000, with_geometry=True)
        self.assertEqual([r[0] for r in rows], ['p1', 'p2'])
        self.assertTrue(rows[0][1] < rows[1][1])
        self.assertEqual(rows[0][2], geotini.decode(s))
        store.set('p2', {'type': 'Polygon', 'coordinates': []})
        self.assertEqual(f.log[-1], ('ZREM', 'parcels:geo', 'p2'))
        store.delete('p1')
        self.assertEqual(f.log[-2:], [('DEL', 'parcel:p1'), ('ZREM', 'parcels:geo', 'p1')])
        self.assertIsNone(store.get('p1'))
        store.set('p3', BUILDING, point=(14, 50))
        self.assertEqual(f.log[-1], ('GEOADD', 'parcels:geo', '14.0', '50.0', 'p3'))

    def test_options(self):
        f = Fake()
        raised(TypeError, gr.Store, object())
        raised(TypeError, gr.Store, f, hash='x', geo_key='x')
        store = gr.Store(f)
        raised(ValueError, store.set, 'geo', BUILDING)
        raised(TypeError, store.set, 1.5, BUILDING)
        raised(TypeError, gr.Store(f, geo_key=False).search, longitude=0, latitude=0, radius=1)
        f.execute_command('SET', 'geotini:plain', geotini.encode(BUILDING))
        self.assertEqual(raised(geotini.GeotiniError, gr.Store(f, decode={'checksum': True}).get, 'plain').code, 'CHECKSUM')
        self.assertEqual(raised(geotini.GeotiniError, gr.Store(f, decode={'max_positions': 4}).get, 'plain').code,
                         'LIMIT_EXCEEDED')
        self.assertEqual(gr.geo_point({'type': 'Point', 'coordinates': [10, 89]}), [10, 85.05112878])
        self.assertIsNone(gr.geo_point({'type': 'Point', 'coordinates': []}))
        raised(ValueError, gr.geo_point, {'type': 'Point', 'coordinates': [190, 0]})
        raised(ValueError, store.set, 'x', BUILDING, point=(0, 89))

    def test_cache(self):
        f = Fake()
        k = gr.cache_key(BUILDING, to=6)
        self.assertEqual(k, 'geotini:cache:' + geotini.encode(BUILDING, precision=6, favor='size'))
        for s in (geotini.encode(BUILDING, precision=6), geotini.encode(BUILDING, precision=7, checksum=True)):
            self.assertEqual(gr.cache_key(s, to={'precision': 6}), k, s)
        raised(TypeError, gr.cache_key, BUILDING, None)
        self.assertEqual(raised(geotini.GeotiniError, gr.cache_key, geotini.encode(BUILDING), 6, checksum=True).code,
                         'CHECKSUM')
        calls = []

        def area(g):
            calls.append(1)
            return str(len(g['coordinates'][0]))

        self.assertEqual(gr.cached(f, BUILDING, area, to=6, ttl=60), '6')
        self.assertEqual(gr.cached(f, geotini.encode(BUILDING, precision=7), area, to=6), '6')
        self.assertEqual(len(calls), 1)
        self.assertEqual([c for c in f.log if c[0] == 'SET'][0], ('SET', k, '6', 'EX', '60'))
        raised(TypeError, gr.cached, f, {'type': 'Point', 'coordinates': [1, 2]}, lambda g: 5, 6)


@unittest.skipIf(redis is None, 'GEOTINI_REDIS_URL is not set, or redis-py is not installed')
class Server(unittest.TestCase):
    def setUp(self):
        self.ns = 'geotini-test-py-%d:' % os.getpid()
        self.clients = [redis.Redis.from_url(URL), redis.Redis.from_url(URL, decode_responses=True)]

    def tearDown(self):
        c = self.clients[0]
        keys = c.keys(self.ns + '*')
        if keys:
            c.delete(*keys)
        for c in self.clients:
            c.close()

    def test_vectors(self):
        for n, c in enumerate(self.clients):
            points = 0
            for i, s in enumerate(geometry_vectors()):
                g, opts = geotini.decode(s), settings(s)
                globe = on_globe(g)
                keys = gr.Store(c, prefix='%s%dk:' % (self.ns, n), geo_key=('%s%dgeo' % (self.ns, n)) if globe else False,
                                **opts)
                hashed = gr.Store(c, hash='%s%dh' % (self.ns, n), geo_key=False, **opts)
                keys.set(i, g)
                hashed.set(i, s)
                self.assertEqual(same(keys.get(i), g), '', s)
                self.assertEqual(same(hashed.get(i), g), '', s)
                if globe and gr.geo_point(g) is not None:
                    points += 1
            self.assertEqual(c.zcard('%s%dgeo' % (self.ns, n)), points)

    def test_search_and_cache(self):
        for n, c in enumerate(self.clients):
            store = gr.Store(c, prefix='%s%dp:' % (self.ns, n), geo_key='%s%dps' % (self.ns, n), precision=6)
            store.set('building', BUILDING)
            store.set('bridge', {'type': 'LineString', 'coordinates': [[14.4105, 50.0865], [14.4136, 50.0863]]})
            store.set('brno', {'type': 'Point', 'coordinates': [16.6068, 49.1951]})
            rows = store.search(longitude=14.4227, latitude=50.0857, radius=2, unit='km', with_geometry=True)
            self.assertEqual([r[0] for r in rows], ['building', 'bridge'])
            self.assertEqual(rows[0][2], geotini.decode(geotini.encode(BUILDING, precision=6, favor='size')))
            self.assertEqual([r[0] for r in store.search(member='building', radius=300, unit='km', order='DESC')],
                             ['brno', 'bridge', 'building'])
            prefix = '%s%dcache:' % (self.ns, n)
            self.assertEqual(gr.cached(c, BUILDING, lambda g: 'x', to=6, prefix=prefix, ttl=100), 'x')
            self.assertEqual(gr.cached(c, geotini.encode(BUILDING, precision=7), lambda g: 'y', to=6, prefix=prefix), 'x')
            self.assertTrue(0 < c.ttl(gr.cache_key(BUILDING, to=6, prefix=prefix)) <= 100)


if __name__ == '__main__':
    unittest.main()
