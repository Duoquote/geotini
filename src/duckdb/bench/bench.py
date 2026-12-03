#!/usr/bin/env python3
"""Throughput of the extension's vectorized functions against a Python UDF.

    pip install duckdb==2.0.1 pyarrow geotini
    python src/duckdb/bench/bench.py --ext src/duckdb/build/release/geotini.duckdb_extension

The baseline is what you'd write without the extension: the geotini Python
package (its compiled module, when installed from a wheel) in a DuckDB
Python UDF over Arrow arrays, so DuckDB hands it a whole vector at a time
and the loop over the rows is in Python. Both sides read and write the same
columns: GeoJSON text in, geotini strings out, and back.

Three data sets at precision 6, made here with a fixed seed: 200,000
Points, 50,000 building-like Polygons of 5 to 12 positions, and 5,000
LineStrings of 200 positions. Each query runs in rounds, extension and UDF
taking turns, and the table has the fastest and the median of each in
nanoseconds per position. DuckDB runs on one thread by default here
(--threads), since the UDF holds Python's GIL anyway.
"""

import argparse
import json
import math
import os
import random
import re
import shutil
import statistics
import subprocess
import time

import duckdb
import geotini
import pyarrow as pa


def points(n, rnd):
    for _ in range(n):
        yield {'type': 'Point', 'coordinates': [round(rnd.uniform(-180, 180), 6), round(rnd.uniform(-85, 85), 6)]}


def polygons(n, rnd):
    for _ in range(n):
        x, y = rnd.uniform(-180, 180), rnd.uniform(-60, 60)
        k = rnd.randint(4, 11)
        a0 = rnd.uniform(0, 6.283)
        ring = []
        for i in range(k):
            a = a0 + 6.283 * i / k
            r = 0.0001 + rnd.random() * 0.0002
            ring.append([round(x + r * math.cos(a), 6), round(y + r * math.sin(a), 6)])
        ring.append(ring[0])
        yield {'type': 'Polygon', 'coordinates': [ring]}


def lines(n, rnd):
    for _ in range(n):
        x, y = rnd.uniform(-180, 180), rnd.uniform(-60, 60)
        vx = vy = 0.0
        pts = []
        for _ in range(200):
            vx = vx * 0.9 + rnd.uniform(-1, 1) * 0.00002
            vy = vy * 0.9 + rnd.uniform(-1, 1) * 0.00002
            x, y = x + vx, y + vy
            pts.append([round(x, 6), round(y, 6)])
        yield {'type': 'LineString', 'coordinates': pts}


def py_encode(arr):
    return pa.array([geotini.encode(json.loads(t), precision=6) for t in arr.to_pylist()], pa.string())


def py_decode(arr):
    return pa.array([json.dumps(geotini.decode(s), separators=(',', ':')) for s in arr.to_pylist()], pa.string())


def py_canonical(arr):
    return pa.array([geotini.canonical(s) for s in arr.to_pylist()], pa.string())


QUERIES = [
    ('encode GeoJSON', 'SELECT sum(length(geotini_encode(gj, 6))) FROM {t}',
     'SELECT sum(length(py_encode(gj))) FROM {t}'),
    ('decode to GeoJSON', 'SELECT sum(length(geotini_decode(s))) FROM {t}',
     'SELECT sum(length(py_decode(s))) FROM {t}'),
    ('canonical', 'SELECT sum(length(geotini_canonical(s))) FROM {t}',
     'SELECT sum(length(py_canonical(s))) FROM {t}'),
]


class Lock:
    """The shared timing lock: an atomic mkdir, then owner.txt."""

    def __init__(self, path):
        self.path = path
        self.token = '%d-%d' % (os.getpid(), time.time_ns())

    def stale(self):
        """Older than 10 minutes, and its owner's process is gone."""
        try:
            age = time.time() - os.path.getmtime(self.path)
            with open(os.path.join(self.path, 'owner.txt')) as f:
                pid = int(re.search(r'\d+', f.read()).group(0))
        except (OSError, AttributeError, ValueError):
            return False
        if age < 600:
            return False
        if os.name == 'nt':
            out = subprocess.run(['tasklist', '/FI', 'PID eq %d' % pid], capture_output=True, text=True).stdout
            return str(pid) not in out
        try:
            os.kill(pid, 0)
            return False
        except OSError:
            return True

    def __enter__(self):
        while True:
            try:
                os.mkdir(self.path)
                break
            except FileExistsError:
                if self.stale():
                    shutil.rmtree(self.path, ignore_errors=True)
                    continue
                time.sleep(5)
        with open(os.path.join(self.path, 'owner.txt'), 'w') as f:
            f.write('%d %s geotini duckdb bench\n' % (os.getpid(), self.token))
        return self

    def __exit__(self, *exc):
        owner = os.path.join(self.path, 'owner.txt')
        with open(owner) as f:
            mine = self.token in f.read()
        if mine:
            os.remove(owner)
            os.rmdir(self.path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--ext', required=True)
    ap.add_argument('--rounds', type=int, default=7)
    ap.add_argument('--threads', type=int, default=1)
    ap.add_argument('--scale', type=float, default=1.0)
    ap.add_argument('--sets', default='points,polygons,lines')
    ap.add_argument('--lock', help='hold this lock directory while timing')
    args = ap.parse_args()

    c = duckdb.connect(config={'allow_unsigned_extensions': 'true'})
    c.execute("LOAD '%s'" % os.path.abspath(args.ext).replace('\\', '/'))
    c.execute('SET threads = %d' % args.threads)
    for name, f in (('py_encode', py_encode), ('py_decode', py_decode), ('py_canonical', py_canonical)):
        c.create_function(name, f, ['VARCHAR'], 'VARCHAR', type='arrow')

    rnd = random.Random(7)
    sets = [('points', points, 200000), ('polygons', polygons, 50000), ('lines', lines, 5000)]
    sets = [s for s in sets if s[0] in args.sets.split(',')]
    counts = {}
    for t, make, n in sets:
        n = int(n * args.scale)
        gs = list(make(n, rnd))
        counts[t] = sum(len(g['coordinates']) if g['type'] == 'LineString' else
                        len(g['coordinates'][0]) if g['type'] == 'Polygon' else 1 for g in gs)
        rows = [(json.dumps(g, separators=(',', ':')), geotini.encode(g, precision=6)) for g in gs]
        c.execute('CREATE TABLE %s(gj VARCHAR, s VARCHAR)' % t)
        tbl =pa.table({'gj': [r[0] for r in rows], 's': [r[1] for r in rows]})
        c.register('src_' + t, tbl)
        c.execute('INSERT INTO %s SELECT * FROM src_%s' % (t, t))
        c.unregister('src_' + t)

    def timed(sql):
        t0 = time.perf_counter()
        c.execute(sql).fetchall()
        return time.perf_counter() - t0

    # Same answers first. Python writes 13.0 where JavaScript and the
    # extension write 13, so the GeoJSON is compared parsed.
    for t, _, _ in sets:
        rows = c.execute('SELECT geotini_encode(gj, 6), py_encode(gj), geotini_decode(s), py_decode(s), '
                         'geotini_canonical(s), py_canonical(s) FROM %s LIMIT 2000' % t).fetchall()
        for a, b, x, y, p, q in rows:
            assert a == b and json.loads(x) == json.loads(y) and p == q, (t, a, b, x, y, p, q)

    results = []
    lock = Lock(args.lock) if args.lock else None
    if lock:
        lock.__enter__()
    try:
        for t, _, _ in sets:
            for label, a, b in QUERIES:
                ta, tb = [], []
                timed(a.format(t=t))
                timed(b.format(t=t))
                for _ in range(args.rounds):
                    ta.append(timed(a.format(t=t)))
                    tb.append(timed(b.format(t=t)))
                results.append((t, label, ta, tb))
    finally:
        if lock:
            lock.__exit__(None, None, None)

    ns = lambda s, t: s / counts[t] * 1e9
    print('DuckDB %s, geotini %s (Python package: %s), %d thread(s), %d rounds' % (
        duckdb.__version__, c.execute('SELECT geotini_version()').fetchone()[0], geotini.implementation,
        args.threads, args.rounds))
    print('positions: ' + ', '.join('%s %d' % (t, counts[t]) for t, _, _ in sets))
    print()
    print('| Data | Query | Extension, ns/position | Python UDF, ns/position | Ratio (median) |')
    print('|---|---|--:|--:|--:|')
    for t, label, ta, tb in results:
        print('| %s | %s | %.1f (median %.1f) | %.1f (median %.1f) | %.1f |' % (
            t, label, ns(min(ta), t), ns(statistics.median(ta), t), ns(min(tb), t), ns(statistics.median(tb), t),
            statistics.median(tb) / statistics.median(ta)))


if __name__ == '__main__':
    main()
