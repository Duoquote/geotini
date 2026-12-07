#!/bin/sh
# Tests a prebuilt package the way a user installs it: on a fresh Debian or
# Ubuntu, as root, installs PostgreSQL and PostGIS from apt.postgresql.org,
# runs the package's install.sh, then in a throwaway cluster creates both
# extensions and runs every vector, limits.sql and the PostGIS round trips.
# The release workflow runs it in containers other than the one that built
# the package.
#
#   sh src/postgres/release/test-package.sh geotini-postgres-0.1.0-pg17-linux-x86_64.tar.gz
set -eu
here=$(cd "$(dirname "$0")" && pwd)
tarball=$(cd "$(dirname "$1")" && pwd)/$(basename "$1")
name=$(basename "$tarball" .tar.gz)
pg=$(echo "$name" | sed -n 's/.*-pg\([0-9]*\)-linux-.*/\1/p')
version=$(echo "$name" | sed -n 's/^geotini-postgres-\(.*\)-pg[0-9]*-linux-.*/\1/p')

export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl gnupg postgresql-common >/dev/null
install -d /etc/postgresql-common/createcluster.d
echo 'create_main_cluster = false' > /etc/postgresql-common/createcluster.d/no-main.conf
/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y >/dev/null
apt-get install -y -qq --no-install-recommends "postgresql-$pg" "postgresql-$pg-postgis-3" >/dev/null
. /etc/os-release
echo "== $name on $PRETTY_NAME, $(ldd --version | sed -n 1p), $(/usr/lib/postgresql/"$pg"/bin/postgres --version)"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tar -xzf "$tarball" -C "$work"
sh "$work/$name/install.sh"

# The tests run as postgres, which may not be able to read the checkout.
mkdir -p "$work/repo/src/postgres"
cp -R "$here/../test" "$work/repo/src/postgres/"
cp -R "$here/../../../vectors" "$work/repo/"
chmod -R a+rX "$work"
t=$work/repo/src/postgres/test
bindir=/usr/lib/postgresql/$pg/bin
# A container has no locale set, and initdb would make an SQL_ASCII cluster.
export LANG=C.UTF-8 LC_ALL=C.UTF-8
runuser -u postgres -- sh "$t/with-cluster.sh" "$bindir" sh -c "
  set -e
  psql -X -q -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION geotini'
  got=\$(psql -X -At -c 'SELECT geotini.geotini_version()')
  echo \"geotini_version(): \$got\"
  test \"\$got\" = '$version native'
  sh '$t/run-vectors.sh'
  psql -X -q -v ON_ERROR_STOP=1 -f '$t/setup.sql' -f '$t/limits.sql'
  psql -X -q -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION postgis' -c 'CREATE EXTENSION geotini_postgis'
  psql -X -At -c \"SELECT extname || ' ' || extversion FROM pg_extension WHERE extname LIKE 'geotini%' ORDER BY 1\"
  psql -X -q -v ON_ERROR_STOP=1 -f '$t/setup.sql' -f '$t/postgis.sql'"
echo "== $name passed"
