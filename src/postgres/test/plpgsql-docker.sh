#!/bin/sh
# Installs the PL/pgSQL implementation into a fresh container of each
# PostgreSQL image and runs every conformance vector through it:
#
#   sh src/postgres/test/plpgsql-docker.sh                 # postgres:12 to postgres:19
#   IMAGES="postgis/postgis:17-3.5" sh src/postgres/test/plpgsql-docker.sh
#
# Run from anywhere; the repository is mounted read-only at /repo.
set -eu
repo=${REPO:-$(cd "$(dirname "$0")/../../.." && pwd)}
images=${IMAGES:-"postgres:12 postgres:13 postgres:14 postgres:15 postgres:16 postgres:17 postgres:18 postgres:19"}
status=0
for image in $images; do
  name=geotini-plpgsql-test-$$
  docker run -d --rm --name "$name" -e POSTGRES_HOST_AUTH_METHOD=trust -v "$repo:/repo:ro" "$image" >/dev/null
  until docker exec "$name" pg_isready -U postgres -q 2>/dev/null; do sleep 1; done
  # the entrypoint restarts the server once after initdb
  sleep 2
  until docker exec "$name" pg_isready -U postgres -q 2>/dev/null; do sleep 1; done
  echo "== $image"
  if docker exec -e PGUSER=postgres "$name" sh -c \
      'psql -X -q -v ON_ERROR_STOP=1 -f /repo/src/postgres/plpgsql/geotini.sql && sh /repo/src/postgres/test/run-vectors.sh' \
      >"/tmp/$name.log" 2>&1; then
    grep -E "plpgsql|every vector" "/tmp/$name.log" || true
  else
    status=1
    tail -30 "/tmp/$name.log"
  fi
  docker stop "$name" >/dev/null
done
exit $status
