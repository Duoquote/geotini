"""Decoding a value against decoding its string, paired, in fresh processes.

    python bench/bench_values.py [--rounds 7] [--tree DIR] [--layers native,pure]

Run from src/python. Each round starts one process per layer, and each
process times decode against decode_value (and decode_line against
decode_line_value) on the same geometries, alternating which goes first,
plus decode against itself as the noise. It prints, per layer and case,
the median ratio value/string over the rounds and its range, and the same
for string/string. --tree is the folder the geotini package is imported
from (src/python by default), so a C extension staged elsewhere can be
timed the same way. The data is bench.py's.
"""

import argparse
import json
import os
import statistics
import subprocess
import sys
import timeit

HERE = os.path.dirname(os.path.abspath(__file__))


def cases():
    sys.path.insert(0, HERE)
    import bench
    lines, geoms = bench.data()
    out = {'Point, precision 5': ('geometry', [{'type': 'Point', 'coordinates': x[0][::-1]}
                                               for x in lines['line 10 pts']])}
    for k, v in lines.items():
        out['decode_line, ' + k[5:]] = ('line', v)
    out.update((k, ('geometry', v)) for k, v in geoms.items())
    return out


def child(layer):
    import geotini
    from geotini import _pure
    m = _pure if layer == 'pure' else geotini._native
    if not hasattr(m, 'decode_value'):
        raise SystemExit('%s has no binary form' % layer)
    res = {}
    for name, (kind, items) in cases().items():
        if kind == 'line':
            strings = [m.encode_line(x) for x in items]
            dec, dec_v = m.decode_line, m.decode_line_value
        else:
            strings = [m.encode(g) for g in items]
            dec, dec_v = m.decode, m.decode_value
        values = [m.to_value(s) for s in strings]

        def runner(fn, xs):
            def run():
                for x in xs:
                    fn(x)
            return run

        a, b = runner(dec, strings), runner(dec_v, values)
        n = 1
        while timeit.timeit(a, number=n) < 0.05:
            n *= 2
        t = {'s': [], 'v': [], 's2': []}
        for i in range(5):
            order = (('s', a), ('v', b), ('s2', a)) if i % 2 == 0 else (('v', b), ('s2', a), ('s', a))
            for k, fn in order:
                t[k].append(timeit.timeit(fn, number=n))
        res[name] = {k: min(v) for k, v in t.items()}
    print(json.dumps(res))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--rounds', type=int, default=7)
    ap.add_argument('--tree', default=os.path.join(HERE, '..'))
    ap.add_argument('--layers', default='native,pure')
    ap.add_argument('--child')
    args = ap.parse_args()
    if args.child:
        sys.path.insert(0, os.path.abspath(args.tree))
        child(args.child)
        return
    layers = args.layers.split(',')
    ratios = {}
    for r in range(args.rounds):
        for layer in (layers if r % 2 == 0 else layers[::-1]):
            out = subprocess.check_output([sys.executable, os.path.abspath(__file__), '--child', layer,
                                           '--tree', args.tree], cwd=os.path.abspath(args.tree))
            for name, t in json.loads(out.decode()).items():
                d = ratios.setdefault((layer, name), {'v': [], 'aa': []})
                d['v'].append(t['v'] / t['s'])
                d['aa'].append(t['s2'] / t['s'])
    print('Python %s, %d rounds' % (sys.version.split()[0], args.rounds))
    print()
    print('| layer | case | value / string | range | string / string | range |')
    print('|---|---|--:|--:|--:|--:|')
    for (layer, name), d in ratios.items():
        print('| %s | %s | %.3f | %.3f to %.3f | %.3f | %.3f to %.3f |' % (
            layer, name, statistics.median(d['v']), min(d['v']), max(d['v']),
            statistics.median(d['aa']), min(d['aa']), max(d['aa'])))


if __name__ == '__main__':
    main()
