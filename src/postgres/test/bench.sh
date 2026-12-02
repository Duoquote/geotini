#!/bin/sh
# Speed of the native extension and the PL/pgSQL implementation next to
# PostGIS's GeoJSON functions (see bench.sql), in the database psql
# connects to. Needs the native extension, geotini_postgis and PostGIS
# installed in the server, as in the development image:
#
#   sh src/postgres/test/with-cluster.sh /usr/lib/postgresql/18/bin sh src/postgres/test/bench.sh
#
# REPS sets how many times each query runs (default 5; the fastest counts).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
psql -X -q -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION IF NOT EXISTS postgis' \
  -c 'CREATE EXTENSION IF NOT EXISTS geotini' -c 'CREATE EXTENSION IF NOT EXISTS geotini_postgis'
sed -e 's/\bgeotini\./geotini_pl./g' \
    -e 's/^CREATE SCHEMA IF NOT EXISTS geotini;/CREATE SCHEMA IF NOT EXISTS geotini_pl;/' \
    "$here/../plpgsql/geotini.sql" | psql -X -q -v ON_ERROR_STOP=1
psql -X -q -v ON_ERROR_STOP=1 -f "$here/setup.sql"
psql -X -v ON_ERROR_STOP=1 -c "SET geotini_test.reps = ${REPS:-5}" -f "$here/bench.sql"
