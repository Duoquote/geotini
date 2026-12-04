"""Storage of geometries in MongoDB: plain GeoJSON documents against geotini
strings with each kind of index field, on real data.

    node integrations/scripts/research-data.mjs <polytini-research> research.json
    python integrations/mongodb/bench.py research.json mongodb://127.0.0.1:27017

For every set and layout it inserts one document per geometry, with the
2dsphere index where the layout has one, and reports:
- BSON: the documents' BSON size, as the driver encodes them, _id excluded;
- stored: WiredTiger's storageSize after fsync (compressed, snappy by default);
- index: the 2dsphere index's size (the _id index is the same in every layout).

The layouts:
- geojson: { geom: <GeoJSON> }, with a 2dsphere index on geom;
- geotini: { geom: <string> }, no geo index;
- bbox, centroid, geometry: geotini.mongodb.to_document with that index;
- value, value+bbox, value+centroid: the same with binary=True, the field
  a BSON Binary that holds the geometry's binary value (SPEC.md section 23).

Needs pymongo, and the geotini package on the path (src/python).
"""

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'src', 'python'))

import bson  # noqa: E402
import pymongo  # noqa: E402

from geotini import mongodb as gm  # noqa: E402

LAYOUTS = ('geojson', 'geotini', 'bbox', 'centroid', 'geometry', 'value', 'value+bbox', 'value+centroid')


def docs(layout, geometries, precision):
    if layout == 'geojson':
        return [{'geom': g} for g in geometries]
    binary = layout.startswith('value')
    index = layout.split('+')[1] if '+' in layout else False if layout in ('geotini', 'value') else layout
    return [gm.to_document(g, precision=precision, index=index, binary=binary) for g in geometries]


def measure(db, name, layout, geometries, precision):
    coll = db[name + '_' + layout]
    coll.drop()
    ds = docs(layout, geometries, precision)
    size = sum(len(bson.encode(d)) for d in ds)
    if layout not in ('geotini', 'value'):
        coll.create_index([('geom' if layout == 'geojson' else 'geom_index', '2dsphere')])
    refused = 0
    try:
        coll.insert_many(ds, ordered=False)
    except pymongo.errors.BulkWriteError as e:
        refused = len(e.details['writeErrors'])
    db.client.admin.command('fsync')
    stats = next(coll.aggregate([{'$collStats': {'storageStats': {}}}]))['storageStats']
    index = sum(v for k, v in stats['indexSizes'].items() if k != '_id_')
    coll.drop()
    return size, stats['storageSize'], index, refused


def main(path, url):
    with open(path) as fh:
        sets = json.load(fh)['sets']
    client = pymongo.MongoClient(url)
    db = client['geotini_bench']
    print('MongoDB %s, pymongo %s' % (client.server_info()['version'], pymongo.version))
    print('| set | geometries | layout | BSON | vs GeoJSON | stored | vs GeoJSON | 2dsphere index | refused |')
    print('|---|--:|---|--:|--:|--:|--:|--:|--:|')
    totals = dict((k, [0, 0, 0]) for k in LAYOUTS)
    for s in sets:
        base = None
        for layout in LAYOUTS:
            size, stored, index, refused = measure(db, s['name'], layout, s['geometries'], s['precision'])
            if base is None:
                base = (size, stored)
            t = totals[layout]
            t[0] += size
            t[1] += stored
            t[2] += index
            print('| %s | %d | %s | %s | %.3f | %s | %.3f | %s | %d |' % (
                s['name'], len(s['geometries']), layout, '{:,}'.format(size), size / float(base[0]),
                '{:,}'.format(stored), stored / float(base[1]), '{:,}'.format(index), refused))
    print()
    print('| layout | BSON | vs GeoJSON | stored | vs GeoJSON | 2dsphere index |')
    print('|---|--:|--:|--:|--:|--:|')
    for layout in LAYOUTS:
        t = totals[layout]
        print('| %s | %s | %.3f | %s | %.3f | %s |' % (layout, '{:,}'.format(t[0]), t[0] / float(totals['geojson'][0]),
                                                     '{:,}'.format(t[1]), t[1] / float(totals['geojson'][1]),
                                                     '{:,}'.format(t[2])))
    client.drop_database('geotini_bench')


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else 'mongodb://127.0.0.1:27017')
