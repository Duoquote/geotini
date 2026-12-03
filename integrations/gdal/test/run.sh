#!/bin/sh
# Runs the driver's tests in a GDAL image, from the repository root:
#
#   docker run --rm -v "$PWD:/repo:ro" -w /repo ghcr.io/osgeo/gdal:ubuntu-small-3.8.5 sh integrations/gdal/test/run.sh
#
# With GEOTINI_SQLITE_EXT set to the SQLite extension (geotini.so from
# src/sqlite), the SQL routes through GDAL's SQLite dialect are tested too.
set -e
work=$(mktemp -d)
python3 integrations/gdal/build.py "$work/driver"
export GDAL_PYTHON_DRIVER_PATH="$work/driver"
export GEOTINI_VECTORS="$PWD/vectors"
export PYTHONDONTWRITEBYTECODE=1
ogrinfo --version
python3 -c 'import sys; print("Python", sys.version.split()[0])'
# With GEOTINI_WHEEL set, a compiled geotini wheel is unpacked onto
# PYTHONPATH first, so the driver runs it instead of its pure copy. A wheel
# is a zip, and unpacking it needs no pip, which some images lack.
if [ -n "$GEOTINI_WHEEL" ]; then
  python3 -m zipfile -e "$GEOTINI_WHEEL" "$work/site"
  export PYTHONPATH="$work/site${PYTHONPATH:+:$PYTHONPATH}"
fi
cd integrations/gdal/test
if [ "$1" = bench ]; then
  shift
  python3 bench.py "$@"
else
  python3 test_driver.py "$@"
fi
