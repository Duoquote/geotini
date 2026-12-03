#!/bin/sh
# The tests that need Linux tools: the oldest SQLite, the static build,
# SpatiaLite and GDAL. CI runs it on Ubuntu; locally, in Docker:
#
#   docker run --rm -v "$PWD:/repo" -w /repo -e CARGO_TARGET_DIR=/tmp/target rust:1-trixie sh -c \
#     'apt-get update && apt-get install -y python3 gdal-bin libsqlite3-mod-spatialite unzip nodejs \
#      && sh src/sqlite/test/linux.sh'
#
# Needs cargo, python3 with its sqlite3 module, cc, curl and unzip; node for
# the comparison with JavaScript; mod_spatialite and ogr2ogr for those parts.
#
# - SQLite 3.8.3 (2014), the oldest this extension asks anything of, and
#   the latest release, each built here from the amalgamation with its
#   shell. Every vector goes through both shells.
# - The static library linked into a program with SQLite built in
#   (test/static.c).
# - test/interop.py against SpatiaLite and GDAL.
set -eu
cd "$(dirname "$0")/.."
OLD=${SQLITE_OLD:-2014/sqlite-amalgamation-3080300}
NEW=${SQLITE_NEW:-2026/sqlite-amalgamation-3540100}
JSDIFF=${JSDIFF:-1500}

target=${CARGO_TARGET_DIR:-$PWD/target}
cargo build --release --locked
ext=$target/release/libgeotini_sqlite.so
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for a in "$OLD" "$NEW"; do
  name=$(basename "$a")
  curl -sSfLo "$work/$name.zip" "https://www.sqlite.org/$a.zip"
  unzip -q -o "$work/$name.zip" -d "$work"
  cc -O1 -w -o "$work/$name/sqlite3" "$work/$name/shell.c" "$work/$name/sqlite3.c" -lpthread -ldl -lm
  python3 test/run.py --ext "$ext" --cli "$work/$name/sqlite3"
done

new=$work/$(basename "$NEW")
cc -O2 -w -I"$new" -o "$work/static-test" test/static.c "$new/sqlite3.c" "$target/release/libgeotini_sqlite.a" \
  -lpthread -ldl -lm
"$work/static-test"

if command -v node >/dev/null; then
  python3 test/run.py --ext "$ext" --jsdiff "$JSDIFF" --seed "${SEED:-12345}"
else
  python3 test/run.py --ext "$ext"
fi

set --
if python3 -c 'import sqlite3, sys; c = sqlite3.connect(":memory:"); c.enable_load_extension(True); c.load_extension("mod_spatialite")' 2>/dev/null; then
  set -- "$@" --spatialite mod_spatialite
fi
if command -v ogr2ogr >/dev/null; then
  set -- "$@" --gdal
fi
if [ $# -gt 0 ]; then
  python3 test/interop.py --ext "$ext" "$@"
fi
