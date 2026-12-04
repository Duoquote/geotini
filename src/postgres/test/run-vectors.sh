#!/bin/sh
# Runs every conformance vector through the SQL API of the geotini installed
# in the database psql connects to (PGHOST, PGDATABASE and so on), native or
# PL/pgSQL:
#
#   sh src/postgres/test/run-vectors.sh
#
# VECTORS overrides where the vector files are (default: the repository's
# vectors/ folder).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
vectors=${VECTORS:-$here/../../../vectors}
psql -X -q -v ON_ERROR_STOP=1 -f "$here/setup.sql"
for f in encode decode invalid binary-decode binary-invalid; do
  psql -X -q -v ON_ERROR_STOP=1 \
    -c "COPY geotini_test.$(echo "$f" | tr - _)_lines (line) FROM STDIN WITH (FORMAT csv, QUOTE E'\\x01', DELIMITER E'\\x02')" \
    < "$vectors/$f.json"
done
psql -X -v ON_ERROR_STOP=1 -f "$here/vectors.sql"
