"""Memory of geometries in Redis: GeoJSON text against geotini strings, on
real data, measured with MEMORY USAGE.

    node integrations/scripts/research-data.mjs <polytini-research> research.json
    python integrations/redis/bench.py research.json redis://127.0.0.1:6379

For every set it writes each geometry as minified GeoJSON, as its
canonical geotini string and as that string's binary value (SPEC.md
section 23, bytes stored as they are), in three layouts, and sums MEMORY USAGE (with
SAMPLES 0, so every element is counted) over the keys:
- keys: one string key per geometry, 'g:<set>:<i>';
- hash: one hash per set, a field per geometry;
- buckets: hashes of 100 fields each. Redis keeps a small hash as a listpack
  while it has at most hash-max-listpack-entries (128) fields and no value
  over hash-max-listpack-value (64 bytes), which costs far less than a hash
  table, so short values gain twice.
It also gives the GEO set of the centroids, the same for both formats.

Needs redis-py, and the geotini package on the path (src/python).
"""

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'src', 'python'))

import redis  # noqa: E402

import geotini  # noqa: E402
from geotini import redis as gr  # noqa: E402

BUCKET = 100


def usage(r, keys):
    return sum(r.memory_usage(k, samples=0) for k in keys)


def measure(r, name, values):
    out = {}
    keys = ['g:%s:%d' % (name, i) for i in range(len(values))]
    pipe = r.pipeline(transaction=False)
    for k, v in zip(keys, values):
        pipe.set(k, v)
    pipe.execute()
    out['keys'] = usage(r, keys)
    r.delete(*keys)
    h = 'h:' + name
    for i in range(0, len(values), 1000):
        r.hset(h, mapping=dict((str(j), values[j]) for j in range(i, min(i + 1000, len(values)))))
    out['hash'] = usage(r, [h])
    r.delete(h)
    buckets = []
    for i in range(0, len(values), BUCKET):
        b = 'b:%s:%d' % (name, i // BUCKET)
        r.hset(b, mapping=dict((str(j), values[j]) for j in range(i, min(i + BUCKET, len(values)))))
        buckets.append(b)
    out['buckets'] = usage(r, buckets)
    out['listpack'] = sum(1 for b in buckets if r.object('encoding', b) in (b'listpack', 'listpack', b'ziplist', 'ziplist'))
    r.delete(*buckets)
    return out


def main(path, url):
    with open(path) as fh:
        sets = json.load(fh)['sets']
    r = redis.Redis.from_url(url)
    print('Redis %s, redis-py %s' % (r.info('server')['redis_version'], redis.__version__))
    print('| set | geometries | layout | GeoJSON | geotini | ratio | value | ratio | vs string | buckets as listpacks '
          '(GeoJSON, geotini, value) |')
    print('|---|--:|---|--:|--:|--:|--:|--:|--:|--:|')
    totals = {}
    geo_total = 0
    for s in sets:
        gj = [json.dumps(g, separators=(',', ':')) for g in s['geometries']]
        gt = [geotini.encode(g, precision=s['precision'], favor='size') for g in s['geometries']]
        gv = [geotini.encode_value(g, precision=s['precision'], favor='size') for g in s['geometries']]
        a, b, c = measure(r, s['name'], gj), measure(r, s['name'], gt), measure(r, s['name'], gv)
        nb = -(-len(gj) // BUCKET)
        for layout in ('keys', 'hash', 'buckets'):
            t = totals.setdefault(layout, [0, 0, 0])
            t[0] += a[layout]
            t[1] += b[layout]
            t[2] += c[layout]
            lp = ' %d/%d, %d/%d, %d/%d' % (a['listpack'], nb, b['listpack'], nb, c['listpack'], nb) if layout == 'buckets' else ''
            print('| %s | %d | %s | %s | %s | %.3f | %s | %.3f | %.3f |%s |' % (
                s['name'], len(gj), layout, '{:,}'.format(a[layout]), '{:,}'.format(b[layout]),
                b[layout] / float(a[layout]), '{:,}'.format(c[layout]), c[layout] / float(a[layout]),
                c[layout] / float(b[layout]), lp))
        for i, g in enumerate(s['geometries']):
            p = gr.geo_point(g)
            if p is not None:
                r.geoadd('geo:' + s['name'], (p[0], p[1], str(i)))
        geo_total += r.memory_usage('geo:' + s['name'], samples=0)
        r.delete('geo:' + s['name'])
    print()
    print('| layout | GeoJSON | geotini | ratio | value | ratio | vs string |')
    print('|---|--:|--:|--:|--:|--:|--:|')
    for layout in ('keys', 'hash', 'buckets'):
        a, b, c = totals[layout]
        print('| %s | %s | %s | %.3f | %s | %.3f | %.3f |' % (layout, '{:,}'.format(a), '{:,}'.format(b), b / float(a),
                                                          '{:,}'.format(c), c / float(a), c / float(b)))
    print()
    print('GEO sets of the centroids, every set: %s bytes' % '{:,}'.format(geo_total))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else 'redis://127.0.0.1:6379')
