"""Puts the toolbox together: a folder to add to an ArcGIS Pro project.

    python integrations/arcgis/build.py [OUT]     # integrations/arcgis/dist/geotini-arcgis by default

OUT gets geotini.pyt, geotini_arcgis.py and geotini_arcgis_vendor/geotini,
the pure package at the version pinned in integrations/vendor/pin.json.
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
    for name in ('geotini.pyt', 'geotini_arcgis.py'):
        shutil.copyfile(os.path.join(HERE, name), os.path.join(out, name))
    return vendor.copy(os.path.join(out, 'geotini_arcgis_vendor'))


if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'dist', 'geotini-arcgis')
    print('geotini %s: %s' % (build(out), out))
