#!/bin/sh
# Checks ALTER EXTENSION ... UPDATE from a released version to this
# checkout, for one PostgreSQL version:
#
# 1. installs the release's prebuilt package (its install.sh), checked
#    against the release's SHA256SUMS;
# 2. in a throwaway cluster, creates geotini, postgis and geotini_postgis at
#    that version, and stores a few strings and values made with it;
# 3. installs this checkout's build over it (cargo pgrx install and
#    postgis/install.sh, as pgrx-test.sh does) while the cluster runs;
# 4. updates both extensions, and checks the versions, that the functions,
#    their comments and what belongs to each extension are what a fresh
#    CREATE EXTENSION gives, that the stored rows still decode and encode
#    the same, and then every vector, limits.sql and the PostGIS round trips.
#
#   sh src/postgres/test/upgrade.sh 0.1.0 18
#
# Needs curl, cargo-pgrx, the server and PostGIS packages, and write access
# to the server's library and extension folders, as in the CI workflow.
set -eu
here=$(cd "$(dirname "$0")" && pwd)

# What a database holds of both extensions: their members, then each
# function's definition and comment.
objects() {
  psql -X -At -v ON_ERROR_STOP=1 -d "$1" <<'SQL'
SELECT e.extname || ' ' || pg_describe_object(d.classid, d.objid, d.objsubid)
FROM pg_depend d JOIN pg_extension e ON e.oid = d.refobjid
WHERE d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e' AND e.extname LIKE 'geotini%'
ORDER BY 1;
SELECT p.oid::regprocedure || E'\n' || pg_get_functiondef(p.oid) || coalesce(obj_description(p.oid, 'pg_proc'), '')
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'geotini' ORDER BY 1;
SQL
}

# The part that runs against the cluster, through with-cluster.sh below.
if [ "${1:-}" = --in-cluster ]; then
  q() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }
  q -v old="$OLD" <<'SQL'
CREATE EXTENSION geotini VERSION :'old';
CREATE EXTENSION postgis;
CREATE EXTENSION geotini_postgis VERSION :'old';
CREATE TABLE kept AS SELECT g,
  geotini.geotini_encode(g, 6) AS s,
  geotini.geotini_encode_value(g, 6, checksum => 'full') AS v,
  geotini.geotini_encode('{"type":"LineString","coordinates":[[1,2,3.25],[4,5,6.5]]}'::jsonb, 5, 2) AS z
FROM (VALUES ('SRID=4326;POINT(13.40495 52.52001)'::geometry),
             ('SRID=4326;POLYGON((0 0,0.001 0,0.001 0.001,0 0.001,0 0))'::geometry)) t(g);
SQL
  test "$(psql -X -At -c 'SELECT geotini.geotini_version()')" = "$OLD native"

  echo "installing $NEW over $OLD"
  (cd "$here/../pgrx" && cargo pgrx install --release --pg-config "$BINDIR/pg_config" >/dev/null)
  sh "$here/../pgrx/postgis/install.sh" "$BINDIR/pg_config"

  q -c 'ALTER EXTENSION geotini UPDATE' -c 'ALTER EXTENSION geotini_postgis UPDATE'
  got=$(psql -X -At -c "SELECT string_agg(extname || ' ' || extversion, ', ' ORDER BY extname) FROM pg_extension WHERE extname LIKE 'geotini%'")
  echo "after the update: $got"
  test "$got" = "geotini $NEW, geotini_postgis $NEW"
  test "$(psql -X -At -c 'SELECT geotini.geotini_version()')" = "$NEW native"

  q -c 'CREATE DATABASE fresh'
  q -d fresh -c 'CREATE EXTENSION geotini' -c 'CREATE EXTENSION postgis' -c 'CREATE EXTENSION geotini_postgis'
  objects postgres >"$WORK/updated"
  objects fresh >"$WORK/fresh"
  if ! cmp -s "$WORK/updated" "$WORK/fresh"; then
    echo "the updated extensions differ from a fresh install:" >&2
    diff "$WORK/updated" "$WORK/fresh" >&2 || true
    exit 1
  fi
  echo "$(grep -cE '^geotini(_postgis)? ' "$WORK/updated") members and $(grep -c '^geotini\.' "$WORK/updated") functions, as in a fresh install"

  bad=$(psql -X -At <<'SQL'
SELECT count(*) FROM kept WHERE
  geotini.geotini_encode(g, 6) <> s
  OR geotini.geotini_encode_value(g, 6, checksum => 'full') <> v
  OR ST_AsEWKB(geotini.geotini_decode_geometry(s)) <> ST_AsEWKB(g)
  OR ST_AsEWKB(geotini.geotini_decode_geometry_value(v)) <> ST_AsEWKB(g)
  OR geotini.geotini_from_value(v) <> geotini.geotini_encode(g, 6, checksum => 'full')
  OR geotini.geotini_to_value(s) <> geotini.geotini_encode_value(g, 6)
  OR geotini.geotini_decode(z) <> '{"type":"LineString","coordinates":[[1,2,3.25],[4,5,6.5]]}'::jsonb;
SQL
)
  if [ "$bad" != 0 ]; then
    echo "$bad of the rows stored with $OLD read differently with $NEW" >&2
    exit 1
  fi
  echo "rows stored with $OLD read the same with $NEW"
  sh "$here/run-vectors.sh"
  q -f "$here/setup.sql" -f "$here/limits.sql"
  q -f "$here/setup.sql" -f "$here/postgis.sql"
  exit 0
fi

old=$1
pg=$2
new=$(sed -n 's/^version = "\(.*\)"/\1/p' "$here/../pgrx/Cargo.toml" | head -1)
bindir=/usr/lib/postgresql/$pg/bin
case $(uname -m) in
  x86_64) arch=x86_64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unknown machine $(uname -m)" >&2; exit 1 ;;
esac
name=geotini-postgres-$old-pg$pg-linux-$arch
url=https://github.com/Duoquote/geotini/releases/download/postgres-v$old

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
echo "== geotini $old to $new on PostgreSQL $pg"
curl -fsSL -o "$work/$name.tar.gz" "$url/$name.tar.gz"
curl -fsSL -o "$work/SHA256SUMS" "$url/SHA256SUMS"
(cd "$work" && grep " $name.tar.gz\$" SHA256SUMS | sha256sum -c -)
tar -xzf "$work/$name.tar.gz" -C "$work"
sh "$work/$name/install.sh" "$bindir/pg_config"

OLD=$old NEW=$new BINDIR=$bindir WORK=$work
export OLD NEW BINDIR WORK
sh "$here/with-cluster.sh" "$bindir" sh "$here/upgrade.sh" --in-cluster
echo "== geotini $old to $new on PostgreSQL $pg passed"
