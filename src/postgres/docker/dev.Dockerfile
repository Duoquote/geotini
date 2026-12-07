# A development image with every PostgreSQL version pgrx supports, PostGIS
# for each, and cargo-pgrx initialized against them. Used for the tests in
# src/postgres; see src/postgres/README.md, "Development".
#
#   docker build -t geotini-pgrx-dev -f src/postgres/docker/dev.Dockerfile src/postgres/docker
FROM rust:1.100.1-trixie
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gnupg clang libclang-dev pkg-config build-essential bison flex libreadline-dev zlib1g-dev libssl-dev jq \
 && install -d /usr/share/postgresql-common/pgdg \
 && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc https://www.postgresql.org/media/keys/ACCC4CF8.asc \
 && echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt trixie-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && mkdir -p /etc/postgresql-common/createcluster.d \
 && echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.d/no-main.conf \
 && apt-get update
RUN pk=""; for v in 13 14 15 16 17 18 19; do pk="$pk postgresql-$v postgresql-server-dev-$v postgresql-$v-postgis-3"; done; \
    apt-get install -y --no-install-recommends $pk && rm -rf /var/lib/apt/lists/*
RUN rustup component add rustfmt clippy && cargo install cargo-pgrx --version 0.19.5 --locked
RUN useradd -m dev && chmod -R a+rwX /usr/local/cargo \
 && for v in 13 14 15 16 17 18 19; do chmod a+rwx /usr/share/postgresql/$v/extension /usr/lib/postgresql/$v/lib; done
USER dev
# pgrx's test runner reads the user name from USER.
ENV USER=dev
RUN cargo pgrx init \
      --pg13 /usr/lib/postgresql/13/bin/pg_config --pg14 /usr/lib/postgresql/14/bin/pg_config \
      --pg15 /usr/lib/postgresql/15/bin/pg_config --pg16 /usr/lib/postgresql/16/bin/pg_config \
      --pg17 /usr/lib/postgresql/17/bin/pg_config --pg18 /usr/lib/postgresql/18/bin/pg_config \
      --pg19 /usr/lib/postgresql/19/bin/pg_config
WORKDIR /work
