## Installing

There are three ways to get it. The [README](https://github.com/Duoquote/geotini/tree/postgres-v@VERSION@/src/postgres#readme) has the details.

The native extension, prebuilt. There's a tarball for each of PostgreSQL 13 to 19 on Linux x86_64 and arm64. They're built on Ubuntu 22.04, so they need glibc 2.35 or newer: Debian 12, Ubuntu 22.04 and anything newer. Each was tested on Debian 12 and Ubuntu 24.04 with PostgreSQL from apt.postgresql.org. Take the one for your PostgreSQL and machine:

```sh
tar -xzf geotini-postgres-@VERSION@-pg17-linux-x86_64.tar.gz
sudo sh geotini-postgres-@VERSION@-pg17-linux-x86_64/install.sh
```

`install.sh` looks for that version's `pg_config`, or takes its path as an argument, and copies `geotini.so` and the control and SQL files of `geotini` and `geotini_postgis` into its folders. Then, in each database:

```sql
CREATE EXTENSION geotini;
CREATE EXTENSION geotini_postgis;   -- optional, needs PostGIS
```

A database that has an earlier version moves to this one with `ALTER EXTENSION geotini UPDATE` and `ALTER EXTENSION geotini_postgis UPDATE`, after the new files are installed.

The native extension from PGXN, built from source on your machine. It needs Rust, `cargo-pgrx` 0.19.5 and the server headers (`postgresql-server-dev-17` on Debian and Ubuntu):

```sh
cargo install cargo-pgrx --version 0.19.5 --locked
pgxn install --sudo -- geotini
```

The PL/pgSQL version, for PostgreSQL 12 and newer, managed services included. It's `geotini.sql` and `geotini_postgis.sql` below, run with `psql` or pasted into your provider's SQL editor:

```sh
psql -f geotini.sql
psql -f geotini_postgis.sql   # optional, after CREATE EXTENSION postgis
```

`geotini_uninstall.sql` removes it again. `SHA256SUMS` has the checksums of every file here: `sha256sum -c SHA256SUMS --ignore-missing`.
