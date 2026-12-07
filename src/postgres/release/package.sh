#!/bin/sh
# Builds the prebuilt package of the native extension for one PostgreSQL
# version, with `make` (cargo pgrx package), and writes it to OUTDIR as
# geotini-postgres-<version>-pg<major>-linux-<arch>.tar.gz:
#
#   geotini-postgres-0.1.1-pg17-linux-x86_64/
#     install.sh   LICENSE
#     lib/geotini.so
#     extension/geotini.control  geotini--0.1.1.sql  geotini--0.1.0--0.1.1.sql
#     extension/geotini_postgis.control  geotini_postgis--0.1.1.sql  geotini_postgis--0.1.0--0.1.1.sql
#
# It refuses a library that needs a glibc newer than MAX_GLIBC (default
# 2.35, Ubuntu 22.04's; Debian 12 has 2.36), so build it on the oldest
# system it should run on. The release workflow uses ubuntu:22.04.
#
#   sh src/postgres/release/package.sh /usr/lib/postgresql/17/bin/pg_config dist
set -eu
here=$(cd "$(dirname "$0")" && pwd)
pgdir=$(cd "$here/.." && pwd)
pg_config=$1
mkdir -p "$2"
out=$(cd "$2" && pwd)
max_glibc=${MAX_GLIBC:-2.35}

version=$(sed -n 's/^version = "\(.*\)"/\1/p' "$pgdir/pgrx/Cargo.toml" | head -1)
major=$("$pg_config" --version | sed -n 's/^PostgreSQL \([0-9]*\).*/\1/p')
case $(uname -m) in
  x86_64) arch=x86_64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) echo "unknown machine $(uname -m)" >&2; exit 1 ;;
esac
name=geotini-postgres-$version-pg$major-linux-$arch

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
make -C "$pgdir" PG_CONFIG="$pg_config"
make -C "$pgdir" install PG_CONFIG="$pg_config" DESTDIR="$work/root"

pkg=$work/$name
mkdir -p "$pkg/lib" "$pkg/extension"
cp "$work/root$("$pg_config" --pkglibdir)/geotini.so" "$pkg/lib/"
cp "$work/root$("$pg_config" --sharedir)/extension/"* "$pkg/extension/"
sed -e "s/@VERSION@/$version/g" -e "s/@PG_MAJOR@/$major/g" "$here/install.sh" > "$pkg/install.sh"
cp "$pgdir/LICENSE" "$pkg/"

# Exactly these files: the scripts of both extensions for this version,
# their upgrade scripts from earlier versions, and the control files, which
# name the version.
expect=$({
  echo "geotini--$version.sql"; echo geotini.control
  echo "geotini_postgis--$version.sql"; echo geotini_postgis.control
  (cd "$pgdir/pgrx/sql" && ls geotini--*--*.sql 2>/dev/null) || true
  (cd "$pgdir/pgrx/postgis" && ls geotini_postgis--*--*.sql 2>/dev/null) || true
} | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')
got=$(LC_ALL=C ls "$pkg/extension" | tr '\n' ' ' | sed 's/ $//')
if [ "$got" != "$expect" ]; then
  echo "extension files: got '$got', expected '$expect'" >&2
  exit 1
fi
grep -q "^default_version = '$version'" "$pkg/extension/geotini.control"
grep -q "^default_version = '$version'" "$pkg/extension/geotini_postgis.control"

so=$pkg/lib/geotini.so
echo "== $name"
file "$so" 2>/dev/null || true
readelf -d "$so" | grep NEEDED
need=$(objdump -T "$so" | grep -o 'GLIBC_[0-9][0-9.]*' | sed 's/GLIBC_//' | sort -u -V | tail -1)
echo "highest glibc symbol version: GLIBC_$need (limit $max_glibc)"
if [ "$(printf '%s\n%s\n' "$need" "$max_glibc" | sort -V | tail -1)" != "$max_glibc" ]; then
  echo "geotini.so needs glibc $need, newer than $max_glibc" >&2
  exit 1
fi

find "$pkg" -type d -exec chmod 755 {} +
find "$pkg" -type f -exec chmod 644 {} +
chmod 755 "$so" "$pkg/install.sh"
if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then
  find "$pkg" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +
fi
tar --sort=name --owner=0 --group=0 --numeric-owner -C "$work" -cf - "$name" | gzip -9n > "$out/$name.tar.gz"
ls -l "$out/$name.tar.gz"
tar -tzvf "$out/$name.tar.gz"
