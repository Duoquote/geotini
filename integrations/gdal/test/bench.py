"""Times ogr2ogr from a .geotini file into a GeoPackage, against the same
buildings as GeoJSON lines (GeoJSONSeq, GDAL's own C++ driver), in a GDAL
image with the driver on GDAL_PYTHON_DRIVER_PATH (run.sh sets it):

    docker run --rm -v "$PWD:/repo:ro" -v /path/to/sets.json:/sets.json:ro -w /repo IMAGE \\
        sh integrations/gdal/test/run.sh bench /sets.json osm-buildings 100000

Each timing is the median of 5 runs of ogr2ogr, process start included.
"""

import json
import os
import statistics
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.environ['GDAL_PYTHON_DRIVER_PATH'])
import ogr_geotini  # noqa: E402

G = ogr_geotini.geotini


def timed(args, rounds=5):
    out = []
    for _ in range(rounds):
        t = time.perf_counter()
        subprocess.run(args, check=True, stdout=subprocess.DEVNULL)
        out.append(time.perf_counter() - t)
    return statistics.median(out)


def main(sets_path, name, n):
    with open(sets_path) as f:
        s = dict((x['name'], x) for x in json.load(f)['sets'])[name]
    geoms = s['geometries']
    folder = tempfile.mkdtemp()
    gt = os.path.join(folder, 'b.geotini')
    seq = os.path.join(folder, 'b.geojsonl')
    csv = os.path.join(folder, 'b.csv')
    encoded = [G.encode(g, precision=s['precision']) for g in geoms]
    with open(gt, 'w') as f, open(seq, 'w') as j, open(csv, 'w') as c:
        f.write('#geotini crs=EPSG:4326\n')
        c.write('id,geotini\n')
        for i in range(n):
            f.write(encoded[i % len(geoms)] + '\n')
            c.write('%d,%s\n' % (i, encoded[i % len(geoms)]))
            j.write(json.dumps({'type': 'Feature', 'properties': {}, 'geometry': geoms[i % len(geoms)]},
                               separators=(',', ':')) + '\n')
    version = subprocess.run(['ogrinfo', '--version'], stdout=subprocess.PIPE, universal_newlines=True).stdout.strip()
    print('%s, %s %d features (%d distinct), geotini %s %s, %s' % (
        version, name, n, len(geoms), G.__version__, getattr(G, 'implementation', 'pure'), ogr_geotini.SOURCE))
    for label, src, extra in (('.geotini file', gt, []), ('GEOTINI: over a CSV', 'GEOTINI:' + csv, []),
                              ('.geotini file, GEOMETRY_TYPE=GEOMETRY (no scan)', gt, ['-oo', 'GEOMETRY_TYPE=GEOMETRY']),
                              ('GeoJSON lines (GeoJSONSeq, for scale)', seq, [])):
        out = os.path.join(folder, 'out.gpkg')
        t = timed(['ogr2ogr', '-overwrite', '-f', 'GPKG', out, src] + extra)
        print('%-60s %7.2f s  %8.0f features/s' % (label, t, n / t))
    for label, path in (('.geotini', gt), ('GeoJSON lines', seq)):
        print('%-14s %10d bytes' % (label, os.path.getsize(path)))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]))
