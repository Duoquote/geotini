# Builds and installs the native extension and geotini_postgis for the
# PostgreSQL that PG_CONFIG names. This is what `pgxn install geotini`
# runs. It needs Rust and cargo-pgrx 0.20.1:
#
#   cargo install cargo-pgrx --version 0.20.1 --locked
#   make install PG_CONFIG=/usr/lib/postgresql/18/bin/pg_config
#
# The PL/pgSQL version needs none of this: psql -f plpgsql/geotini.sql.

PG_CONFIG ?= pg_config
PG_CONFIG_PATH := $(shell command -v $(PG_CONFIG))

all:
	cd pgrx && cargo pgrx package --pg-config "$(PG_CONFIG_PATH)"

install:
	cd pgrx && cargo pgrx install --release --pg-config "$(PG_CONFIG_PATH)"
	sh pgrx/postgis/install.sh "$(PG_CONFIG_PATH)"

.PHONY: all install
