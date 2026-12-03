"""The adapters' column paths against a loop over the scalar functions.

    python bench/bench_adapters.py [--buildings 100000] [--lines 10000] [--rounds 5]

Run from src/python, with the compiled module built and the libraries
installed (any that's missing is skipped). The data is synthetic and
deterministic: building footprints (5 and 7 positions, rotated rectangles
and L shapes) around Berlin and GPS-like tracks of 100 points, at
precision 6. Each row is the median of the rounds, in milliseconds for the
whole column, and the speedup is loop / column.
"""

import argparse
import math
import os
import random
import statistics
import sys
import time

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))

import geotini  # noqa: E402
from geotini import _wkb  # noqa: E402

M = 1 / 111320.0


def building(r):
    lat = 52.45 + r.random() * 0.15
    lng = 13.30 + r.random() * 0.2
    shapes = ([[0, 0], [1, 0], [1, 1], [0, 1]],
              [[0, 0], [1, 0], [1, 0.4], [0.4, 0.4], [0.4, 1], [0, 1]])
    s = shapes[0] if r.random() < 0.7 else shapes[1]
    a = r.random() * math.pi
    w = 10 + r.random() * 40
    h = w * (0.4 + r.random())
    k = M / math.cos(math.radians(lat))
    ring = []
    for x, y in s:
        x, y = x * w, y * h
        ring.append([round(lng + (x * math.cos(a) - y * math.sin(a)) * k, 6),
                     round(lat + (x * math.sin(a) + y * math.cos(a)) * M, 6)])
    ring.append(ring[0])
    return {'type': 'Polygon', 'coordinates': [ring]}


def track(r, n=100):
    lat, lng = 52.45 + r.random() * 0.15, 13.30 + r.random() * 0.2
    h = r.random() * 2 * math.pi
    v = 5 + r.random() * 20
    pts = []
    for _ in range(n):
        h += (r.random() - 0.5) * 0.3
        v = max(0.0, v + (r.random() - 0.5) * 2)
        lat += (math.sin(h) * v + (r.random() - 0.5) * 3) * M
        lng += (math.cos(h) * v + (r.random() - 0.5) * 3) * M / math.cos(math.radians(lat))
        pts.append([round(lng, 6), round(lat, 6)])
    return {'type': 'LineString', 'coordinates': pts}


def timed(fn, rounds):
    times = []
    for _ in range(rounds):
        t = time.perf_counter()
        fn()
        times.append(time.perf_counter() - t)
    return statistics.median(times) * 1000


def optional(name):
    try:
        return __import__(name, fromlist=['_'])
    except ImportError:
        return None


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--buildings', type=int, default=100000)
    ap.add_argument('--lines', type=int, default=10000)
    ap.add_argument('--rounds', type=int, default=5)
    ap.add_argument('--only', default='', help='only the libraries whose names start with this')
    args = ap.parse_args()
    r = random.Random(1)
    data = {'buildings': [building(r) for _ in range(args.buildings)],
            'lines': [track(r) for _ in range(args.lines)]}
    print('Python %s, geotini %s (%s)' % (sys.version.split()[0], geotini.__version__, geotini.implementation))
    rows = []

    def row(what, kind, column, loop):
        c = timed(column, args.rounds)
        lo = timed(loop, args.rounds)
        rows.append((what, kind, c, lo))
        print('%-52s %-10s column %9.1f ms   loop %9.1f ms   %5.1fx' % (what, kind, c, lo, lo / c))
        sys.stdout.flush()

    for kind, geoms in sorted(data.items()):
        strings = [geotini.encode(g, precision=6) for g in geoms]

        gs = optional('geotini.shapely') if 'shapely'.startswith(args.only) else None
        if gs is not None:
            import shapely
            shp = gs.decode_array(strings)
            row('shapely: decode_array vs [to_shapely(s)]', kind,
                lambda: gs.decode_array(strings), lambda: [gs.to_shapely(s) for s in strings])
            row('shapely: encode_array vs [from_shapely(g)]', kind,
                lambda: gs.encode_array(shp, precision=6), lambda: [gs.from_shapely(g, precision=6) for g in shp])
            row('shapely: encode_array vs [geotini.encode(g)]', kind,
                lambda: gs.encode_array(shp, precision=6), lambda: [geotini.encode(g, precision=6) for g in shp])
            row('shapely: decode_array vs [shape(decode(s))]', kind,
                lambda: gs.decode_array(strings),
                lambda: [shapely.geometry.shape(geotini.decode(s)) for s in strings])

        ggp = optional('geotini.geopandas') if 'geopandas'.startswith(args.only) else None
        if ggp is not None:
            from geotini import shapely as gsh
            import geopandas
            series = ggp.from_geotini(strings, crs=4326)
            row('geopandas: from_geotini vs GeoSeries([to_shapely])', kind,
                lambda: ggp.from_geotini(strings, crs=4326),
                lambda: geopandas.GeoSeries([gsh.to_shapely(s) for s in strings], crs=4326))
            row('geopandas: .geotini.encode() vs [from_shapely]', kind,
                lambda: series.geotini.encode(precision=6),
                lambda: [gsh.from_shapely(g, precision=6) for g in series])

        ga = optional('geotini.geoarrow') if 'geoarrow'.startswith(args.only) else None
        if ga is not None:
            import pyarrow as pa
            col = pa.array(strings, pa.string())
            native = ga.to_geoarrow(col)
            wkb = ga.to_geoarrow(col, encoding='wkb')
            row('geoarrow: to_geoarrow native vs [decode(s)]', kind,
                lambda: ga.to_geoarrow(col), lambda: [geotini.decode(s) for s in strings])
            row('geoarrow: from_geoarrow native vs [encode(g)]', kind,
                lambda: ga.from_geoarrow(native, precision=6), lambda: [geotini.encode(g, precision=6) for g in geoms])
            row('geoarrow: to_geoarrow wkb vs [dumps(decode(s))]', kind,
                lambda: ga.to_geoarrow(col, encoding='wkb'),
                lambda: [_wkb.dumps(geotini.decode(s)) for s in strings])
            blobs = wkb.storage.to_pylist() if isinstance(wkb.type, pa.ExtensionType) else wkb.to_pylist()
            row('geoarrow: from_geoarrow wkb vs [encode(loads(w))]', kind,
                lambda: ga.from_geoarrow(wkb, precision=6),
                lambda: [geotini.encode(_wkb.geojson(w), precision=6) for w in blobs])

        gpl = optional('geotini.polars') if 'polars'.startswith(args.only) else None
        if gpl is not None:
            import polars as pl
            df = pl.DataFrame({'s': strings})
            wdf = df.select(pl.col('s').geotini.decode())
            blobs = wdf['s'].to_list()
            row('polars: decode() wkb vs map_elements(scalar)', kind,
                lambda: df.select(pl.col('s').geotini.decode()),
                lambda: df.select(pl.col('s').map_elements(lambda s: _wkb.dumps(geotini.decode(s)),
                                                           return_dtype=pl.Binary)))
            row('polars: encode() wkb vs map_elements(scalar)', kind,
                lambda: wdf.select(pl.col('s').geotini.encode(precision=6)),
                lambda: wdf.select(pl.col('s').map_elements(
                    lambda w: geotini.encode(_wkb.geojson(w), precision=6), return_dtype=pl.String)))
            row('polars: decode(geoarrow) vs [decode(s)]', kind,
                lambda: df['s'].geotini.decode('geoarrow'), lambda: [geotini.decode(s) for s in strings])
            row('polars: canonical(to=6) vs map_elements(scalar)', kind,
                lambda: df.select(pl.col('s').geotini.canonical(to=6)),
                lambda: df.select(pl.col('s').map_elements(lambda s: geotini.canonical(s, to=6),
                                                           return_dtype=pl.String)))
            # The floor a native Polars plugin could reach: the Rust decoder
            # alone, from a list of str to flat buffers, no Python objects out.
            from geotini import _arrays
            nat = _arrays.compiled()
            if nat is not None:
                t = timed(lambda: nat.decode_ragged(strings), args.rounds)
                print('%-52s %-10s %9.1f ms' % ('  decode_ragged alone (Rust, from a list of str)', kind, t))
                t = timed(lambda: df['s'].to_list(), args.rounds)
                print('%-52s %-10s %9.1f ms' % ('  Series.to_list() alone', kind, t))

        gdb = optional('geotini.duckdb') if 'duckdb'.startswith(args.only) else None
        if gdb is not None:
            import duckdb
            con = duckdb.connect()
            gdb.register(con, encode={'precision': 6})
            con.execute('CREATE TABLE t (s VARCHAR)')
            con.execute('INSERT INTO t SELECT * FROM (SELECT unnest(?))', [strings])
            con.execute('CREATE TABLE w AS SELECT geotini_decode(s) AS w FROM t')
            con.create_function('scalar_decode', lambda s: _wkb.dumps(geotini.decode(s)),
                                [duckdb.sqltype('VARCHAR')], duckdb.sqltype('BLOB'))
            con.create_function('scalar_encode', lambda w: geotini.encode(_wkb.geojson(w), precision=6),
                                [duckdb.sqltype('BLOB')], duckdb.sqltype('VARCHAR'))
            row('duckdb: geotini_decode vs a per-row Python UDF', kind,
                lambda: con.execute('SELECT sum(octet_length(geotini_decode(s))) FROM t').fetchall(),
                lambda: con.execute('SELECT sum(octet_length(scalar_decode(s))) FROM t').fetchall())
            row('duckdb: geotini_encode vs a per-row Python UDF', kind,
                lambda: con.execute('SELECT sum(length(geotini_encode(w))) FROM w').fetchall(),
                lambda: con.execute('SELECT sum(length(scalar_encode(w))) FROM w').fetchall())
    print()
    print('| what | data | column, ms | loop, ms | loop / column |')
    print('|---|---|--:|--:|--:|')
    for what, kind, c, lo in rows:
        print('| %s | %s | %.1f | %.1f | %.1f |' % (what, kind, c, lo, lo / c))


if __name__ == '__main__':
    main()
