"""Puts the OGR driver together: a folder to point GDAL_PYTHON_DRIVER_PATH at.

    python integrations/gdal/build.py [OUT]     # integrations/gdal/dist/geotini-ogr by default

OUT gets ogr_geotini.py (the driver), ogr2geotini.py (writes .geotini
files) and ogr_geotini_vendor/geotini, the pure package at the version
pinned in integrations/vendor/pin.json. GDAL only loads files named
gdal_*.py or ogr_*.py from that folder, so the rest sits there unread.
"""

import os
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'vendor'))
import vendor  # noqa: E402


def build(out):
    if os.path.isdir(out):
        shutil.rmtree(out)
    os.makedirs(out)
    for name in ('ogr_geotini.py', 'ogr2geotini.py'):
        shutil.copyfile(os.path.join(HERE, name), os.path.join(out, name))
    version = vendor.copy(os.path.join(out, 'ogr_geotini_vendor'))
    return version


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'dist', 'geotini-ogr')
    print('geotini %s: %s' % (build(out), out))
