#!/bin/sh
# Starts a throwaway PostgreSQL cluster from the server binaries in BINDIR,
# runs a command against it with PGHOST, PGPORT, PGUSER and PGDATABASE set,
# then stops it:
#
#   sh src/postgres/test/with-cluster.sh /usr/lib/postgresql/18/bin sh src/postgres/test/run-vectors.sh
#
# Used by the CI workflow and the development image, where the server is
# installed but not running.
set -eu
bindir=$1
shift
dir=$(mktemp -d)
trap '"$bindir/pg_ctl" -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$dir"' EXIT
"$bindir/initdb" -D "$dir/data" -U postgres -A trust --no-sync >/dev/null
port=${PGPORT:-55432}
"$bindir/pg_ctl" -D "$dir/data" -l "$dir/log" -w \
  -o "-k $dir -p $port -c listen_addresses='' -c fsync=off -c max_worker_processes=16 ${PGOPTIONS_EXTRA:-}" start >/dev/null
PGHOST=$dir PGPORT=$port PGUSER=postgres PGDATABASE=postgres
export PGHOST PGPORT PGUSER PGDATABASE
"$@"
