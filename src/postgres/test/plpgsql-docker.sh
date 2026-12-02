#!/bin/sh
# Installs the PL/pgSQL implementation into a fresh container of each
# PostgreSQL image and runs every conformance vector through it. When the
# image has PostGIS, it also installs geotini_postgis.sql and runs the
# PostGIS round trips:
#
#   sh src/postgres/test/plpgsql-docker.sh                 # postgres:12 to postgres:19
#   IMAGES="postgis/postgis:17-3.5" sh src/postgres/test/plpgsql-docker.sh
#
# Run from anywhere; the repository is mounted read-only at /repo. REPO
# overrides its path as Docker sees it.
set -eu
repo=${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}
images=${IMAGES:-"postgres:12 postgres:13 postgres:14 postgres:15 postgres:16 postgres:17 postgres:18 postgres:19"}
log=$(mktemp)
status=0
for image in $images; do
  name=geotini-plpgsql-test-$$
  docker run -d --rm --name "$name" -e POSTGRES_HOST_AUTH_METHOD=trust -v "$repo:/repo:ro" "$image" >/dev/null
  # The entrypoint runs a temporary server for its init scripts (PostGIS
  # images create the extension there), then restarts; wait for the real one.
  until docker logs "$name" 2>&1 | grep -q 'init process complete'; do sleep 1; done
  until docker exec "$name" pg_isready -U postgres -q 2>/dev/null; do sleep 1; done
  echo "== $image"
  if docker exec -e PGUSER=postgres "$name" sh -c '
      set -e
      psql -X -q -v ON_ERROR_STOP=1 -f /repo/src/postgres/plpgsql/geotini.sql
      sh /repo/src/postgres/test/run-vectors.sh
      if [ -f "$(pg_config --sharedir 2>/dev/null || echo /usr/share/postgresql/$PG_MAJOR)/extension/postgis.control" ]; then
        psql -X -q -v ON_ERROR_STOP=1 -c "CREATE EXTENSION IF NOT EXISTS postgis" -f /repo/src/postgres/plpgsql/geotini_postgis.sql
        psql -X -q -v ON_ERROR_STOP=1 -f /repo/src/postgres/test/setup.sql -f /repo/src/postgres/test/postgis.sql
      fi' >"$log" 2>&1; then
    grep -E "plpgsql|every vector|postgis" "$log" || true
  else
    status=1
    tail -30 "$log"
  fi
  docker stop "$name" >/dev/null
done
rm -f "$log"
exit $status
