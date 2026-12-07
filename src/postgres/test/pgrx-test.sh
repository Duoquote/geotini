#!/bin/sh
# For each PostgreSQL version: builds and installs the native extension and
# geotini_postgis, then in a throwaway cluster runs every conformance
# vector, the options, limits and bombs of limits.sql and, when PostGIS is
# installed for that version, the PostGIS round trips. Needs cargo-pgrx and
# the server packages, as in docker/dev.Dockerfile or the CI workflow:
#
#   PG_VERSIONS="17 18" sh src/postgres/test/pgrx-test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
cd "$here/../pgrx"
for v in ${PG_VERSIONS:-13 14 15 16 17 18 19}; do
  bindir=$(/usr/lib/postgresql/"$v"/bin/pg_config --bindir)
  echo "== PostgreSQL $v"
  cargo pgrx install --release --pg-config "$bindir/pg_config" >/dev/null
  sh postgis/install.sh "$bindir/pg_config"
  sh "$here/with-cluster.sh" "$bindir" sh -c "
    set -e
    psql -X -q -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION geotini'
    sh '$here/run-vectors.sh'
    psql -X -q -v ON_ERROR_STOP=1 -f '$here/setup.sql' -f '$here/limits.sql'
    if [ -f \"\$($bindir/pg_config --sharedir)/extension/postgis.control\" ]; then
      psql -X -q -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION postgis' -c 'CREATE EXTENSION geotini_postgis'
      psql -X -q -v ON_ERROR_STOP=1 -f '$here/setup.sql' -f '$here/postgis.sql'
    fi"
done
