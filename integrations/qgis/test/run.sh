#!/bin/sh
# Runs the plugin's tests inside a qgis/qgis image, from the repository root:
#
#   docker run --rm -v "$PWD:/repo:ro" -w /repo qgis/qgis:4.4.0 sh integrations/qgis/test/run.sh
#
# It builds the zip, unpacks it into a plugins folder the way "Install from
# ZIP" does, and tests that copy, not the source tree. Extra arguments go to
# unittest (a test name, say); `run.sh bench ...` runs bench.py instead.
set -e
work=$(mktemp -d)
python3 integrations/qgis/build.py "$work/dist"
mkdir "$work/plugins"
(cd "$work/plugins" && python3 -m zipfile -e "$work"/dist/geotini_qgis-*.zip .)
# The OGR driver too, so the tests can check that QGIS opens .geotini files.
python3 integrations/gdal/build.py "$work/driver"
export GDAL_PYTHON_DRIVER_PATH="$work/driver"
export GEOTINI_QGIS_PLUGINS="$work/plugins"
export GEOTINI_QGIS_ZIP=$(ls "$work"/dist/geotini_qgis-*.zip)
export GEOTINI_VECTORS="$PWD/vectors"
export QT_QPA_PLATFORM=offscreen
export PYTHONPATH="/usr/share/qgis/python:/usr/share/qgis/python/plugins:${PYTHONPATH}"
export PYTHONDONTWRITEBYTECODE=1
# With GEOTINI_WHEEL set, a compiled geotini wheel is unpacked onto
# PYTHONPATH first, so the plugin runs it instead of its pure copy. A wheel
# is a zip, and unpacking it needs no pip, which some images lack.
if [ -n "$GEOTINI_WHEEL" ]; then
  python3 -m zipfile -e "$GEOTINI_WHEEL" "$work/site"
  export PYTHONPATH="$work/site${PYTHONPATH:+:$PYTHONPATH}"
fi
cd integrations/qgis/test
if [ "$1" = bench ]; then
  shift
  python3 bench.py "$@"
else
  python3 test_plugin.py "$@"
fi
