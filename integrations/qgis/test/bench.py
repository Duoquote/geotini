"""Times the Processing algorithms on a layer of buildings, in a qgis/qgis
image (the README's numbers come from here):

    docker run --rm -v "$PWD:/repo:ro" -v /path/to/sets.json:/sets.json:ro -w /repo qgis/qgis:4.4.0 \\
        sh integrations/qgis/test/run.sh bench /sets.json osm-buildings 100000

sets.json is {"sets": [{"name", "precision", "geometries"}]}, the format
integrations/scripts/research-data.mjs writes. The set's geometries are
repeated to the number of features asked for. Each timing is the median
of 5 runs.
"""

import json
import os
import statistics
import sys
import tempfile
import time

from osgeo import ogr, osr

import test_plugin as tp  # starts QGIS, registers the plugin

from qgis.core import QgsVectorLayer  # noqa: E402

processing = tp.processing
G = tp.G


def write_layers(geometries, precision, n, folder):
    """A GeoPackage with a table of n strings and a polygon layer of the same
    n geometries."""
    path = os.path.join(folder, 'in.gpkg')
    ds = ogr.GetDriverByName('GPKG').CreateDataSource(path)
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(4326)
    strings = ds.CreateLayer('strings', None, ogr.wkbNone)
    strings.CreateField(ogr.FieldDefn('s', ogr.OFTString))
    shapes = ds.CreateLayer('shapes', srs, ogr.wkbMultiPolygon)
    ds.StartTransaction()
    encoded = [G.encode(g, precision=precision) for g in geometries]
    wkb = [ogr.ForceToMultiPolygon(ogr.CreateGeometryFromJson(json.dumps(g))) for g in geometries]
    for i in range(n):
        f = ogr.Feature(strings.GetLayerDefn())
        f.SetField('s', encoded[i % len(encoded)])
        strings.CreateFeature(f)
        f = ogr.Feature(shapes.GetLayerDefn())
        f.SetGeometry(wkb[i % len(wkb)])
        shapes.CreateFeature(f)
    ds.CommitTransaction()
    ds = None
    return path


def timed(fn, rounds=5):
    out = []
    for _ in range(rounds):
        t = time.perf_counter()
        fn()
        out.append(time.perf_counter() - t)
    return statistics.median(out)


def main(sets_path, name, n):
    tp.setUpModule()
    with open(sets_path) as f:
        sets = dict((s['name'], s) for s in json.load(f)['sets'])
    s = sets[name]
    folder = tempfile.mkdtemp()
    path = write_layers(s['geometries'], s['precision'], n, folder)
    strings = QgsVectorLayer(path + '|layername=strings', 'strings', 'ogr')
    shapes = QgsVectorLayer(path + '|layername=shapes', 'shapes', 'ogr')
    assert strings.featureCount() == n and shapes.featureCount() == n
    from geotini_qgis.loader import describe
    print('%s, %s %d features (%d distinct), %s' % (tp.Qgis.QGIS_VERSION, name, n, len(s['geometries']), describe()))
    count = [0]

    def out():
        count[0] += 1
        return os.path.join(folder, 'out%d.gpkg' % count[0])

    from geotini_qgis import algorithms

    def twice():
        # Without the WKB kept from the first pass: every string decoded twice.
        saved, algorithms.CACHE_BYTES = algorithms.CACHE_BYTES, 0
        try:
            processing.run('geotini:decode', {'INPUT': strings, 'FIELD': 's', 'OUTPUT': out()})
        finally:
            algorithms.CACHE_BYTES = saved

    rows = [
        ('decode to GeoPackage', lambda: processing.run('geotini:decode', {'INPUT': strings, 'FIELD': 's',
                                                                           'OUTPUT': out()})),
        ('decode to GeoPackage, decoding every string twice', twice),
        ('decode to a temporary layer', lambda: processing.run('geotini:decode', {'INPUT': strings, 'FIELD': 's',
                                                                                  'OUTPUT': 'memory:'})),
        ('save the polygons to GeoPackage (native:savefeatures, for scale)',
         lambda: processing.run('native:savefeatures', {'INPUT': shapes, 'OUTPUT': out()})),
        ('encode to a temporary layer', lambda: processing.run('geotini:encode', {
            'INPUT': shapes, 'PRECISION': s['precision'], 'OUTPUT': 'memory:'})),
        ('encode, favor size', lambda: processing.run('geotini:encode', {
            'INPUT': shapes, 'PRECISION': s['precision'], 'FAVOR': 1, 'OUTPUT': 'memory:'})),
    ]
    for label, fn in rows:
        t = timed(fn)
        print('%-70s %7.2f s  %8.0f features/s' % (label, t, n / t))


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], int(sys.argv[3]))
    sys.stdout.flush()
    tp.tearDownModule()
    os._exit(0)
