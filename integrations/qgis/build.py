"""Builds the QGIS plugin: the pinned geotini package into
geotini_qgis/_vendor/, then a zip for Plugins > Manage and Install
Plugins > Install from ZIP.

    python integrations/qgis/build.py            # dist/geotini_qgis-<version>.zip
    python integrations/qgis/build.py --vendor   # only the vendored copy, to run from the source tree

The zip holds one folder, geotini_qgis/, the way QGIS expects. Its file
times are fixed, so the same sources give the same bytes.
"""

import os
import re
import shutil
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.join(HERE, 'geotini_qgis')
sys.path.insert(0, os.path.join(HERE, '..', 'vendor'))
import vendor  # noqa: E402


def plugin_version():
    with open(os.path.join(PLUGIN, 'metadata.txt')) as f:
        return re.search(r'^version=(.+)$', f.read(), re.M).group(1).strip()


def files(top, prefix, skip=None):
    for root, dirs, names in os.walk(top):
        dirs[:] = sorted(d for d in dirs if d != '__pycache__' and os.path.join(root, d) != skip)
        for name in sorted(names):
            if name.endswith(('.pyc', '.pyo')):
                continue
            path = os.path.join(root, name)
            yield path, (prefix + '/' + os.path.relpath(path, top)).replace(os.sep, '/')


def build(out_dir):
    """The zip, from the plugin's sources and a fresh vendored copy. Nothing
    is written into the source tree, so it also runs from a read-only one."""
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, 'geotini_qgis-%s.zip' % plugin_version())
    stage = tempfile.mkdtemp()
    try:
        vendor.copy(stage)
        entries = list(files(PLUGIN, 'geotini_qgis', skip=os.path.join(PLUGIN, '_vendor', 'geotini')))
        entries += list(files(os.path.join(stage, 'geotini'), 'geotini_qgis/_vendor/geotini'))
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
            for path, arc in sorted(entries, key=lambda e: e[1]):
                info = zipfile.ZipInfo(arc, date_time=(1980, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                with open(path, 'rb') as f:
                    z.writestr(info, f.read())
    finally:
        shutil.rmtree(stage)
    return out


if __name__ == '__main__':
    if sys.argv[1:] == ['--vendor']:
        print('geotini %s in %s' % (vendor.copy(os.path.join(PLUGIN, '_vendor')), os.path.join(PLUGIN, '_vendor')))
    else:
        out = build(sys.argv[1] if len(sys.argv) > 1 else os.path.join(HERE, 'dist'))
        print('%s: %d bytes' % (out, os.path.getsize(out)))
