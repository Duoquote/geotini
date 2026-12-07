#!/bin/sh
# Installs the geotini_postgis extension next to geotini: its control file,
# ../../plpgsql/geotini_postgis.sql as its script (one file serves both
# implementations), and the upgrade scripts from earlier versions next to
# this file. DESTDIR prefixes the target, as in a package build.
#
#   sh src/postgres/pgrx/postgis/install.sh /usr/lib/postgresql/18/bin/pg_config
set -eu
here=$(cd "$(dirname "$0")" && pwd)
pg_config=${1:-pg_config}
version=$(sed -n "s/^default_version = '\(.*\)'/\1/p" "$here/geotini_postgis.control")
dir=${DESTDIR:-}$("$pg_config" --sharedir)/extension
mkdir -p "$dir"
cp "$here/geotini_postgis.control" "$dir/"
cp "$here/../../plpgsql/geotini_postgis.sql" "$dir/geotini_postgis--$version.sql"
for f in "$here"/geotini_postgis--*--*.sql; do
  if [ -f "$f" ]; then cp "$f" "$dir/"; fi
done
