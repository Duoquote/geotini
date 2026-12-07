# Builds and installs the native extension and geotini_postgis for the
# PostgreSQL that PG_CONFIG names. This is what `pgxn install geotini` runs:
# `make` as you, then `make install`, under sudo when the PostgreSQL folders
# aren't yours. Building needs Rust and cargo-pgrx 0.19.5. Installing only
# copies what `make` built, so root needs neither.
#
#   cargo install cargo-pgrx --version 0.19.5 --locked
#   make PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config
#   sudo make install PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config
#
# `cargo pgrx init` isn't needed: PGRX_PG_CONFIG_PATH tells cargo-pgrx and
# the build of pgrx-pg-sys to take everything from PG_CONFIG, where they'd
# otherwise read ~/.pgrx/config.toml. `make install` alone builds first if
# nothing is built yet for that PostgreSQL. The PL/pgSQL version needs none
# of this: psql -f plpgsql/geotini.sql.

PG_CONFIG ?= pg_config
PG_CONFIG_PATH = $(shell command -v "$(PG_CONFIG)")
PG_MAJOR = $(shell "$(PG_CONFIG_PATH)" --version | sed -n 's/^PostgreSQL \([0-9]*\).*/\1/p')
PKGLIBDIR = $(shell "$(PG_CONFIG_PATH)" --pkglibdir)
EXTDIR = $(shell "$(PG_CONFIG_PATH)" --sharedir)/extension
# The files `make` built, laid out as `make install` puts them.
STAGE = $(CURDIR)/build/pg$(PG_MAJOR)

all:
	@test -n "$(PG_CONFIG_PATH)" || { echo "pg_config not found: make PG_CONFIG=/path/to/pg_config" >&2; exit 1; }
	rm -rf "$(STAGE)"
	cd pgrx && PGRX_PG_CONFIG_PATH="$(PG_CONFIG_PATH)" cargo pgrx package --pg-config "$(PG_CONFIG_PATH)" --out-dir "$(STAGE)"
	DESTDIR="$(STAGE)" sh pgrx/postgis/install.sh "$(PG_CONFIG_PATH)"

install:
	@test -n "$(PG_CONFIG_PATH)" || { echo "pg_config not found: make install PG_CONFIG=/path/to/pg_config" >&2; exit 1; }
	@test -f "$(STAGE)$(EXTDIR)/geotini.control" || $(MAKE) all
	mkdir -p "$(DESTDIR)$(PKGLIBDIR)" "$(DESTDIR)$(EXTDIR)"
	install -m 755 "$(STAGE)$(PKGLIBDIR)"/* "$(DESTDIR)$(PKGLIBDIR)/"
	install -m 644 "$(STAGE)$(EXTDIR)"/* "$(DESTDIR)$(EXTDIR)/"

uninstall:
	rm -f "$(DESTDIR)$(PKGLIBDIR)"/geotini.so "$(DESTDIR)$(PKGLIBDIR)"/geotini.dylib \
	  "$(DESTDIR)$(EXTDIR)"/geotini.control "$(DESTDIR)$(EXTDIR)"/geotini--*.sql \
	  "$(DESTDIR)$(EXTDIR)"/geotini_postgis.control "$(DESTDIR)$(EXTDIR)"/geotini_postgis--*.sql

clean:
	rm -rf build

.PHONY: all install uninstall clean
