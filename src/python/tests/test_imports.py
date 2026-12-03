"""import geotini stays small: it never imports an adapter, or a library an
adapter needs, even when they're installed."""

import subprocess
import sys
import unittest

HEAVY = ('numpy', 'shapely', 'pandas', 'geopandas', 'polars', 'pyarrow', 'geoarrow', 'duckdb', 'django', 'pymongo',
         'bson', 'redis',
         'osgeo', 'geotini.shapely', 'geotini.geopandas', 'geotini.polars', 'geotini.geoarrow', 'geotini.duckdb',
         'geotini.ogr', 'geotini.django', 'geotini.mongodb', 'geotini.redis', 'geotini._geoindex', 'geotini._arrays',
         'geotini._wkb', 'geotini._wkbcol')

CODE = '''
import sys
import geotini
geotini.decode(geotini.encode({'type': 'Point', 'coordinates': [1, 2]}))
heavy = %r
print(' '.join(sorted(m for m in sys.modules if m in heavy or m.split('.')[0] in heavy)))
''' % (HEAVY,)


class Imports(unittest.TestCase):
    def test_no_adapter_libraries(self):
        p = subprocess.Popen([sys.executable, '-c', CODE], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        out, err = p.communicate()
        self.assertEqual(p.returncode, 0, err.decode('utf-8', 'replace'))
        self.assertEqual(out.decode('ascii').strip(), '')


if __name__ == '__main__':
    unittest.main()
