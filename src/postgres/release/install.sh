#!/bin/sh
# Installs geotini @VERSION@ and geotini_postgis for PostgreSQL @PG_MAJOR@ from
# this folder: the library into pg_config's --pkglibdir, the control and SQL
# files into --sharedir/extension. Run it as a user who can write there:
#
#   sudo sh install.sh                       # finds pg_config for PostgreSQL @PG_MAJOR@
#   sudo sh install.sh /path/to/pg_config
#
# DESTDIR prefixes both folders, as in a package build. Then, in each
# database: CREATE EXTENSION geotini; and, with PostGIS,
# CREATE EXTENSION geotini_postgis;
set -eu
here=$(cd "$(dirname "$0")" && pwd)
want=@PG_MAJOR@
pg_config=${1:-${PG_CONFIG:-}}
if [ -z "$pg_config" ]; then
  for c in /usr/lib/postgresql/$want/bin/pg_config /usr/pgsql-$want/bin/pg_config; do
    if [ -x "$c" ]; then pg_config=$c; break; fi
  done
fi
if [ -z "$pg_config" ] && command -v pg_config >/dev/null 2>&1; then
  pg_config=$(command -v pg_config)
fi

if [ -n "$pg_config" ]; then
  major=$("$pg_config" --version | sed -n 's/^PostgreSQL \([0-9]*\).*/\1/p')
  if [ "$major" != "$want" ]; then
    echo "This package is for PostgreSQL $want, but $pg_config is PostgreSQL ${major:-unknown}." >&2
    echo "Give the right one: sh install.sh /path/to/pg_config" >&2
    exit 1
  fi
  libdir=$("$pg_config" --pkglibdir)
  extdir=$("$pg_config" --sharedir)/extension
  echo "Using $pg_config"
elif [ -d /usr/lib/postgresql/$want/lib ] && [ -d /usr/share/postgresql/$want/extension ]; then
  # Debian and Ubuntu put pg_config in the -dev package; the server's
  # folders are enough.
  libdir=/usr/lib/postgresql/$want/lib
  extdir=/usr/share/postgresql/$want/extension
  echo "No pg_config found, so using the Debian folders of PostgreSQL $want"
else
  echo "No pg_config for PostgreSQL $want found. Give its path: sh install.sh /path/to/pg_config" >&2
  exit 1
fi

dest=${DESTDIR:-}
mkdir -p "$dest$libdir" "$dest$extdir"
cp "$here/lib/geotini.so" "$dest$libdir/geotini.so"
chmod 755 "$dest$libdir/geotini.so"
for f in "$here"/extension/*; do
  cp "$f" "$dest$extdir/"
  chmod 644 "$dest$extdir/$(basename "$f")"
done
echo "Installed geotini @VERSION@ for PostgreSQL $want: $dest$libdir/geotini.so and $(ls "$here/extension" | tr '\n' ' ')in $dest$extdir"
