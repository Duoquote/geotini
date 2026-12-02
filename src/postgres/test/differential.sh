#!/bin/sh
# Installs the PL/pgSQL implementation as schema geotini_pl next to the
# native extension (schema geotini) in the database psql connects to, then
# compares the two on random geometries and damaged strings:
#
#   psql -c 'CREATE EXTENSION geotini' && sh src/postgres/test/differential.sh
#
# SEED, GEOMETRIES and DAMAGE change the run (see differential.sql).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# Every internal reference in geotini.sql is schema-qualified, so renaming
# the schema gives a second, independent copy.
sed -e 's/\bgeotini\./geotini_pl./g' \
    -e 's/^CREATE SCHEMA IF NOT EXISTS geotini;/CREATE SCHEMA IF NOT EXISTS geotini_pl;/' \
    -e 's/^COMMENT ON SCHEMA geotini IS/COMMENT ON SCHEMA geotini_pl IS/' \
    "$here/../plpgsql/geotini.sql" | psql -X -q -v ON_ERROR_STOP=1
psql -X -q -v ON_ERROR_STOP=1 -f "$here/setup.sql"
psql -X -v ON_ERROR_STOP=1 -v seed="${SEED:-0.5}" -v geometries="${GEOMETRIES:-1500}" -v damage="${DAMAGE:-8}" \
  -f "$here/differential.sql"
