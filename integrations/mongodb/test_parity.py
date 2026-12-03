"""The Python package indexes what the JavaScript package does.

integrations/scripts/index-geometries.mjs writes what src/js/src/geoindex.js
gives for every vector on the globe; this compares geotini._geoindex with
it: the same types and structure, and the same numbers to 1e-9 degrees
(the two languages' sin, cos, tan and atan may differ in the last bit).

    node integrations/scripts/index-geometries.mjs > index.json
    python integrations/mongodb/test_parity.py index.json
"""

import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'src', 'python'))

import geotini  # noqa: E402
from geotini import _geoindex  # noqa: E402


def close(a, b, path=''):
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool):
        return '' if abs(a - b) <= 1e-9 else '%s: %r != %r' % (path, a, b)
    if isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            return '%s: length %d != %d' % (path, len(a), len(b))
        for i, (x, y) in enumerate(zip(a, b)):
            d = close(x, y, '%s[%d]' % (path, i))
            if d:
                return d
        return ''
    if isinstance(a, dict) and isinstance(b, dict):
        if sorted(a) != sorted(b):
            return '%s: keys %s != %s' % (path, sorted(a), sorted(b))
        for k in a:
            d = close(a[k], b[k], path + '.' + k)
            if d:
                return d
        return ''
    return '' if a == b else '%s: %r != %r' % (path, a, b)


def main(path):
    with open(path) as fh:
        cases = json.load(fh)
    bad = 0
    for c in cases:
        g = geotini.decode(c['string'])
        b = _geoindex.bounds(g)
        mine = {'string': c['string'], 'bounds': b, 'cover': b and _geoindex.cover(b),
                'centroid': _geoindex.centroid(g), 'sphere': _geoindex.sphere_geometry(g)}
        d = close(json.loads(json.dumps(mine)), c)
        if d:
            bad += 1
            if bad <= 10:
                print('%s %s' % (c['string'], d))
    print('%d geometries, %d differ' % (len(cases), bad))
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1]))
