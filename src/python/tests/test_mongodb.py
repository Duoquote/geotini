"""geotini.mongodb: documents, keys, index geometries and filters, which need
no server, and the same against a real MongoDB through pymongo when
GEOTINI_MONGODB_URL is set (CI runs it with a MongoDB service container).

    GEOTINI_MONGODB_URL=mongodb://127.0.0.1:27017 python -m unittest tests.test_mongodb
"""

import os
import unittest

import geotini
from geotini import _geoindex
from geotini import mongodb as gm

from .adapters import geometry_vectors, optional, same, settings
from .helpers import raised

URL = os.environ.get('GEOTINI_MONGODB_URL')
pymongo = optional('pymongo') if URL else None

BUILDING = {'type': 'Polygon', 'coordinates': [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718],
                                                 [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]]}
FIJI = {'type': 'MultiPolygon', 'coordinates': [[[[177, -17], [180, -17], [180, -16], [177, -17]]],
                                                [[[-180, -17], [-178, -17], [-178, -16], [-180, -16], [-180, -17]]]]}
ANTARCTICA = {'type': 'Polygon', 'coordinates': [[[-180, -90], [-180, -63], [-90, -65], [0, -70], [90, -66], [180, -63],
                                                   [180, -90], [-180, -90]]]}


def on_globe(g):
    try:
        _geoindex.on_globe(g, 'the test')
        return True
    except ValueError:
        return False


class Shape(object):
    def __init__(self, g):
        self.__geo_interface__ = g


class Documents(unittest.TestCase):
    def test_vectors(self):
        n = 0
        for s in geometry_vectors()[::5]:
            g, opts = geotini.decode(s), settings(s)
            canon = geotini.encode(g, favor='size', **opts)
            modes = ('bbox', 'centroid', 'geometry', False) if on_globe(g) else (False,)
            for index in modes:
                doc = gm.to_document(g, index=index, **opts)
                self.assertEqual(doc['geom'], canon, s)
                self.assertEqual(same(gm.from_document(doc), g), '', s)
                self.assertEqual('geom_index' in doc, index is not False)
            self.assertEqual(gm.to_document(s, index=False, **opts)['geom'], geotini.canonical(s, to=opts))
            if not on_globe(g):
                raised(ValueError, gm.to_document, g, **opts)
            n += 1
        self.assertTrue(n > 500)

    def test_key(self):
        k = gm.key(BUILDING, precision=6)
        self.assertEqual(k, geotini.encode(BUILDING, precision=6, favor='size'))
        for s in (geotini.encode(BUILDING, precision=6), geotini.encode(BUILDING, precision=7, checksum=True),
                  geotini.encode(BUILDING, precision=6, favor='speed', checksum='short')):
            self.assertEqual(gm.key(s, precision=6), k, s)
        self.assertEqual(gm.key({'type': 'Feature', 'properties': {}, 'geometry': BUILDING}, precision=6), k)
        self.assertEqual(gm.key(Shape(BUILDING), precision=6), k)

    def test_binary(self):
        # binary=True writes the canonical value, and from_document reads either form.
        n = 0
        for s in geometry_vectors()[::5]:
            g, opts = geotini.decode(s), settings(s)
            v = geotini.encode_value(g, favor='size', **opts)
            index = 'bbox' if on_globe(g) else False
            doc = gm.to_document(g, index=index, binary=True, **opts)
            self.assertEqual(doc['geom'], v, s)
            self.assertIs(type(doc['geom']), bytes)
            self.assertEqual(same(gm.from_document(doc), g), '', s)
            if index:
                self.assertEqual(doc['geom_index'], gm.to_document(g, **opts)['geom_index'], s)
            for x in (g, s, geotini.to_value(s), bytearray(geotini.to_value(s)), memoryview(geotini.to_value(s))):
                self.assertEqual(gm.key(x, binary=True, **opts), v, s)
                self.assertEqual(gm.key(x, **opts), geotini.encode(g, favor='size', **opts), s)
            n += 1
        self.assertTrue(n > 500)
        raised(TypeError, gm.key, BUILDING, binary=1)
        v = gm.key(BUILDING, binary=True, precision=6)
        self.assertEqual(raised(geotini.GeotiniError, gm.from_document, {'geom': b'\x00\x00'}).code, 'TRAILING_DATA')
        self.assertEqual(raised(geotini.GeotiniError, gm.from_document, {'geom': v}, max_length=len(v) - 1).code,
                         'LIMIT_EXCEEDED')
        self.assertEqual(gm.geo_intersects(v), gm.geo_intersects(BUILDING))
        p = {'type': 'Point', 'coordinates': [1, 2]}
        self.assertEqual(gm.near(geotini.encode_value(p)), gm.near((1, 2)))

        class Binary(bytes):
            """bson.Binary: bytes with a subtype."""
            subtype = 4
        raised(TypeError, gm.from_document, {'geom': Binary(v)})
        Binary.subtype = 0
        self.assertEqual(same(gm.from_document({'geom': Binary(v)}), gm.from_document({'geom': v})), '')

    def test_decoder_options(self):
        s = geotini.encode({'type': 'LineString', 'coordinates': [[0, 0], [1, 1], [2, 0]]})
        self.assertEqual(raised(geotini.GeotiniError, gm.from_document, {'geom': s}, checksum=True).code, 'CHECKSUM')
        self.assertEqual(raised(geotini.GeotiniError, gm.from_document, {'geom': s}, max_positions=3).code,
                         'LIMIT_EXCEEDED')
        self.assertEqual(raised(geotini.GeotiniError, gm.from_document, {'geom': s}, max_length=3).code,
                         'LIMIT_EXCEEDED')
        self.assertEqual(raised(geotini.GeotiniError, gm.to_document, s, decode={'checksum': True}).code, 'CHECKSUM')
        self.assertEqual(raised(geotini.GeotiniError, gm.geo_intersects, s, decode={'max_positions': 2}).code,
                         'LIMIT_EXCEEDED')
        self.assertIsNone(gm.from_document({}))
        self.assertEqual(gm.from_document({'a': {'b': s}}, field='a.b'), geotini.decode(s))
        self.assertIsNone(gm.from_document({'a': None}, field='a.b'))

    def test_fields_and_filters(self):
        g = {'type': 'Point', 'coordinates': [13.40495, 52.52001]}
        self.assertEqual(sorted(gm.to_document(g, field='shape')), ['shape', 'shape_index'])
        self.assertEqual(sorted(gm.to_document(g, field='shape', index_field='loc')), ['loc', 'shape'])
        self.assertEqual(gm.to_document(g)['geom_index'], g)
        self.assertIsNone(gm.to_document({'type': 'Polygon', 'coordinates': []})['geom_index'])
        self.assertEqual(gm.index_spec(), [('geom_index', '2dsphere')])
        raised(TypeError, gm.to_document, g, field='a', index_field='a')
        raised(ValueError, gm.to_document, g, index='box')
        area = {'type': 'Polygon', 'coordinates': [[[13, 52], [14, 52], [14, 53], [13, 53]]]}
        closed = {'type': 'Polygon', 'coordinates': [[[13, 52], [14, 52], [14, 53], [13, 53], [13, 52]]]}
        self.assertEqual(gm.geo_within(area), {'geom_index': {'$geoWithin': {'$geometry': closed}}})
        self.assertEqual(gm.geo_intersects(geotini.encode(area)), {'geom_index': {'$geoIntersects': {'$geometry': closed}}})
        self.assertEqual(gm.geo_within(area, strict=True)['geom_index']['$geoWithin']['$geometry']['crs'], gm.STRICT)
        raised(ValueError, gm.geo_within, {'type': 'MultiPoint', 'coordinates': [[0, 0]]}, strict=True)
        raised(ValueError, gm.geo_within, {'type': 'Polygon', 'coordinates': []})
        raised(ValueError, gm.geo_within, {'type': 'Point', 'coordinates': [200, 0]})
        self.assertEqual(gm.near((13.4, 52.5), max_distance=500, min_distance=10), {'geom_index': {'$near': {
            '$geometry': {'type': 'Point', 'coordinates': [13.4, 52.5]}, '$maxDistance': 500, '$minDistance': 10}}})
        self.assertEqual(gm.near(geotini.encode(g))['geom_index']['$near']['$geometry'], g)
        raised(TypeError, gm.near, geotini.encode({'type': 'LineString', 'coordinates': [[0, 0], [1, 1]]}))

    def test_index_geometry(self):
        self.assertEqual(_geoindex.bounds({'type': 'MultiPoint', 'coordinates': [[177, -17], [-178, -16]]}),
                         [177, -17, -178, -16])
        # the edge along 17 S, as a great circle, bulges south
        b = _geoindex.bounds(FIJI)
        self.assertTrue(b[0] == 177 and b[2] == -178 and -17.01 < b[1] < -17 and b[3] == -16, b)
        b = _geoindex.bounds({'type': 'LineString', 'coordinates': [[-100, 60], [100, 60]]})
        self.assertTrue(84 < b[3] < 85 and b[0] == 100 and b[2] == -100, b)
        self.assertEqual(_geoindex.bounds(ANTARCTICA), [-180, -90, 180, -63])
        cap = gm.index_geometry(ANTARCTICA)
        self.assertEqual(cap['type'], 'Polygon')
        # a ring along 63 S, moved north a little so its great-circle edges stay outside 63 S
        self.assertTrue(all(-63 < p[1] < -62.8 for p in cap['coordinates'][0]))
        self.assertEqual(gm.index_geometry(BUILDING, 'centroid')['type'], 'Point')
        self.assertEqual(_geoindex.centroid({'type': 'MultiPoint', 'coordinates': [[179, 0], [-179, 0]]}), [180, 0])
        self.assertEqual(_geoindex.sphere_geometry({'type': 'LineString', 'coordinates': [[0, 0, 5], [0, 0, 6], [1, 1, 7, 8]]}),
                         {'type': 'LineString', 'coordinates': [[0, 0], [1, 1]]})


@unittest.skipIf(pymongo is None, 'GEOTINI_MONGODB_URL is not set, or pymongo is not installed')
class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.client = pymongo.MongoClient(URL, serverSelectionTimeoutMS=10000)
        cls.db = cls.client['geotini_test_py_%d' % os.getpid()]
        cls.client.drop_database(cls.db.name)

    @classmethod
    def tearDownClass(cls):
        cls.client.drop_database(cls.db.name)
        cls.client.close()

    def test_vectors(self):
        strings = [s for s in geometry_vectors() if on_globe(geotini.decode(s))]
        for index in ('bbox', 'centroid'):
            coll = self.db['vectors_' + index]
            coll.create_index(gm.index_spec())
            coll.insert_many([dict(_id=i, **gm.to_document(s, index=index, **settings(s))) for i, s in enumerate(strings)])
            for doc in coll.find():
                self.assertEqual(same(gm.from_document(doc), geotini.decode(strings[doc['_id']])), '')
            # each geometry's first position is inside its bbox index
            if index == 'bbox':
                for i, s in enumerate(strings[::7]):
                    g = geotini.decode(s)
                    ps = []
                    _walk(g, ps)
                    if ps:
                        q = {'_id': i * 7, 'geom_index': {'$geoIntersects': {'$geometry': {
                            'type': 'Point', 'coordinates': [ps[0][0], ps[0][1]]}}}}
                        self.assertIsNotNone(coll.find_one(q), s)

    def test_binary(self):
        # Values go in as BSON Binary and come back as bytes, decoded the same.
        strings = [s for s in geometry_vectors() if on_globe(geotini.decode(s))]
        coll = self.db['vectors_binary']
        coll.create_index(gm.index_spec())
        coll.insert_many([dict(_id=i, **gm.to_document(s, binary=True, **settings(s))) for i, s in enumerate(strings)])
        for doc in coll.find():
            self.assertIs(type(doc['geom']), bytes)
            self.assertEqual(doc['geom'], geotini.to_value(geotini.canonical(strings[doc['_id']])))
            self.assertEqual(same(gm.from_document(doc), geotini.decode(strings[doc['_id']])), '')
        unique = self.db['unique_binary']
        unique.create_index('geom', unique=True)
        unique.insert_one(gm.to_document(BUILDING, precision=6, binary=True))
        s = geotini.encode(BUILDING, precision=7)
        self.assertRaises(pymongo.errors.DuplicateKeyError, unique.insert_one,
                          gm.to_document(s, precision=6, binary=True))
        self.assertIsNotNone(unique.find_one({'geom': gm.key(s, precision=6, binary=True)}))

    def test_queries(self):
        coll = self.db['places']
        coll.create_index(gm.index_spec())
        for name, g in (('building', BUILDING), ('fiji', FIJI), ('antarctica', ANTARCTICA)):
            coll.insert_one(dict(_id=name, **gm.to_document(g, precision=6)))

        def ids(f):
            return sorted(d['_id'] for d in coll.find(f))

        prague = {'type': 'Polygon', 'coordinates': [[[14.3, 50], [14.6, 50], [14.6, 50.2], [14.3, 50.2], [14.3, 50]]]}
        self.assertEqual(ids(gm.geo_within(prague)), ['building'])
        self.assertEqual(ids(gm.geo_intersects({'type': 'Point', 'coordinates': [-179.5, -16.5]})), ['fiji'])
        self.assertEqual(ids(gm.geo_intersects({'type': 'Point', 'coordinates': [45, -80]})), ['antarctica'])
        self.assertEqual([d['_id'] for d in coll.find(gm.near((14.4227, 50.0857), max_distance=5000))], ['building'])

    def test_unique_key(self):
        coll = self.db['unique']
        coll.create_index('geom', unique=True)
        coll.insert_one(gm.to_document(BUILDING, precision=6))
        for s in (geotini.encode(BUILDING, precision=7), geotini.encode(BUILDING, precision=6, checksum=True)):
            self.assertRaises(pymongo.errors.DuplicateKeyError, coll.insert_one, gm.to_document(s, precision=6))
            self.assertIsNotNone(coll.find_one({'geom': gm.key(s, precision=6)}))


def _walk(g, out):
    if g['type'] == 'GeometryCollection':
        for m in g['geometries']:
            _walk(m, out)
        return

    def w(c):
        if len(c) and not isinstance(c[0], (list, tuple)):
            out.append(c)
        else:
            for x in c:
                w(x)
    w(g['coordinates'])


if __name__ == '__main__':
    unittest.main()
