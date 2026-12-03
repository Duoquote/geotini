#!/bin/sh
# Compares the geotini installed in the database psql connects to with the
# JavaScript package, on random geometries and damaged strings: jsdiff.mjs
# writes the cases with Node, jsdiff.sql checks them.
#
#   sh src/postgres/test/jsdiff.sh
#
# GEOMETRIES (default 1500) and SEED change the run. CASES names a file of
# cases already written, to run them without Node.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
psql -X -q -v ON_ERROR_STOP=1 -f "$here/setup.sql" \
  -c 'CREATE TABLE geotini_test.jsdiff_lines (n serial PRIMARY KEY, line text)'
if [ -n "${CASES:-}" ]; then
  cat "$CASES"
else
  node "$here/jsdiff.mjs" "${GEOMETRIES:-1500}" "${SEED:-12345}"
fi | psql -X -q -v ON_ERROR_STOP=1 \
  -c "COPY geotini_test.jsdiff_lines (line) FROM STDIN WITH (FORMAT csv, QUOTE E'\x01', DELIMITER E'\x02')"
psql -X -v ON_ERROR_STOP=1 -f "$here/jsdiff.sql"
