# PostgreSQL with PostGIS and geotini's native extension, built from this
# repository. The extensions geotini and geotini_postgis are created in the
# database the image starts with (POSTGRES_DB).
#
#   docker build -t geotini-postgis -f src/postgres/docker/Dockerfile .
#   docker build -t geotini-postgis:17 --build-arg PG_MAJOR=17 --build-arg POSTGIS=3.6 -f src/postgres/docker/Dockerfile .
#
# The build stage uses the same image as the result, so the library is
# built against exactly the PostgreSQL it loads into.
ARG PG_MAJOR=18
ARG POSTGIS=3.7

FROM postgis/postgis:${PG_MAJOR}-${POSTGIS} AS build
ARG PG_MAJOR
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl build-essential clang libclang-dev pkg-config libicu-dev \
      postgresql-server-dev-${PG_MAJOR} \
 && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo PATH=/opt/cargo/bin:$PATH
RUN curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain 1.100.1 \
 && cargo install cargo-pgrx --version 0.20.1 --locked
COPY src/rust /src/rust
COPY src/postgres /src/postgres
WORKDIR /src/postgres/pgrx
RUN cargo pgrx init --pg${PG_MAJOR} /usr/lib/postgresql/${PG_MAJOR}/bin/pg_config \
 && cargo pgrx package --pg-config /usr/lib/postgresql/${PG_MAJOR}/bin/pg_config --out-dir /pkg \
 && DESTDIR=/pkg sh postgis/install.sh /usr/lib/postgresql/${PG_MAJOR}/bin/pg_config

FROM postgis/postgis:${PG_MAJOR}-${POSTGIS}
COPY --from=build /pkg/ /
COPY src/postgres/docker/initdb-geotini.sql /docker-entrypoint-initdb.d/20_geotini.sql
