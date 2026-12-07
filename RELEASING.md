# Releasing

Two kinds of versions live in this repository:

- The format version, in SPEC.md. Geotini format version 1 is what every implementation reads and writes. It's a release candidate until the JavaScript package reaches 1.0, and frozen after that. A new format version would get new header bits (SPEC.md section 19), never a new meaning for old strings.
- Package versions, one per implementation, each moving on its own.

Each implementation is released by pushing a tag:

| Implementation | Folder | Tag | Workflow |
|---|---|---|---|
| JavaScript | `src/js/` | `js-v<version>`, e.g. `js-v0.1.0` | `.github/workflows/release-js.yml` |
| Python | `src/python/` | `python-v<version>`, e.g. `python-v0.1.0` | `.github/workflows/release-python.yml` |
| PostgreSQL | `src/postgres/` | `postgres-v<version>`, e.g. `postgres-v0.1.0` | `.github/workflows/release-postgres.yml`; the Docker image is still by hand |
| Rust | `src/rust/` | `rust-v<version>`, e.g. `rust-v0.1.0` | `.github/workflows/release-rust.yml` |
| Go | `src/go/` | `src/go/v<version>`, and `src/go/orb/v<version>` for the orb adapter, as Go requires for nested modules | none: the Go proxy reads the tags |
| Java | `src/java/` | `java-v<version>`, e.g. `java-v0.1.0` | `.github/workflows/release-java.yml` |
| C (libgeotini) | `src/c/` | `c-v<version>`, e.g. `c-v0.1.0` | `.github/workflows/release-c.yml`, files on GitHub Releases |
| SQLite | `src/sqlite/` | `sqlite-v<version>`, e.g. `sqlite-v0.1.0` | `.github/workflows/release-sqlite.yml`, files on GitHub Releases |
| DuckDB | `src/duckdb/` | `duckdb-v<version>`, e.g. `duckdb-v0.1.0` | `.github/workflows/release-duckdb.yml`, files on GitHub Releases |
| Others (planned) | `src/<language>/` | `<language>-v<version>` | `release-<language>.yml` |

A tag releases only its own implementation. Before tagging any of them, the vectors must be current (`node vectors/generate.mjs --check`) and every implementation must pass them.

Push release tags one at a time, one `git push origin <tag>` each. GitHub starts no workflows at all for a push that carries more than three tags, so `git push --tags` or one push of four tags releases nothing. That happened at 0.1.0: the tags had to be deleted on GitHub and pushed again one by one.

The Rust, Python and Java workflows publish from an environment (`crates-io`, `pypi`, `maven-central`) with the maintainer as required reviewer, so each run stops before its publish job and waits. Approve it on the run's page: "Review deployments", tick the environment, then "Approve and deploy". Java waits once more after that, on central.sonatype.com (below). The JavaScript workflow has no environment and publishes as soon as its tests pass.

### Release checklist

The order that worked for 0.1.0, for releasing several implementations at once:

1. `main` is green, `node vectors/generate.mjs --check` passes, and each version bump and CHANGELOG is committed and pushed.
2. Only for a package's first version: publish it by hand where the registry needs the package to exist before trusted publishing can be set up. At 0.1.0 that was npm (`npm publish --access public` from `src/js`) and crates.io (`cargo publish` from `src/rust`), each followed by adding the trusted publisher. JSR, PyPI and Maven Central took their first version from the workflow.
3. Push the tags one at a time, waiting for each run to show up under Actions before the next: `js-v…`, `python-v…`, `java-v…`, `rust-v…`.
4. Approve the `crates-io`, `pypi` and `maven-central` runs under "Review deployments" once their tests pass, then press Publish for the Java deployment on central.sonatype.com.
5. Go last: the core tag `src/go/v…`, then the commit that makes `src/go/orb` require that version, then the orb tag `src/go/orb/v…`, then ask the proxy for both (the Go section has the commands).
6. Check that each registry shows the new version: npm, JSR, PyPI, crates.io (and docs.rs a few minutes later), Maven Central (its search lags behind the repository) and pkg.go.dev.

## JavaScript

Releases go out from GitHub Actions to JSR and npm, from `src/js/`. Neither registry needs a stored token: both trust GitHub's OIDC token for this repository.

### Every release

1. Bump the version in `src/js/package.json` and `src/js/jsr.json`, and move the "Unreleased" notes in `src/js/CHANGELOG.md` under the new version.
2. Commit, then push the tag:

   ```sh
   git tag js-v0.1.0
   git push origin js-v0.1.0
   ```

The workflow runs the JavaScript CI first, checks that both versions match the tag, and publishes to JSR (`deno publish`) and npm (`npm publish --provenance --access public`), both from `src/js/`. Each publish step skips a version the registry already has, so a rerun is safe.

### One-time setup

JSR: create `@duoquote/geotini` on jsr.io and link it to the GitHub repository `Duoquote/geotini` in the package settings. `deno publish` in the workflow then authenticates with OIDC (`permissions: id-token: write`, which the workflow sets).

npm: trusted publishing can only be set up for a package that exists, so the first version is published by hand, from `src/js/`, logged in with 2FA:

```sh
cd src/js
npm publish --access public
```

Then, on npmjs.com, open `@duoquote/geotini` > Settings > Trusted publishing and add a GitHub Actions publisher: organization or user `Duoquote`, repository `geotini`, workflow `release-js.yml`, no environment. Every release after that goes through the workflow, which uses Node 24 because trusted publishing needs npm 11.5.1 or newer.

The trusted publisher isn't proven until one version has gone out through it. At 0.1.0 the workflow skipped npm, since the hand-published version was already there, so 0.1.1 is the first npm publish from the workflow. Watch that run's npm job. If it fails with a 404 or an authentication error, check the publisher's fields on npmjs.com against the workflow file name and the repository. Once a version has gone out that way, set the package to "Require two-factor authentication and disallow tokens".

### Checking a release locally

From `src/js/`:

```sh
npm test
npm run test:bun
npm run test:deno
node scripts/size.js
node scripts/check-deps.js
npx tsc -p test/types
npm publish --dry-run
DENO_NO_PACKAGE_JSON=1 deno publish --dry-run --allow-dirty
```

and from the root, `node vectors/generate.mjs --check` and `py reimpl/check.py`. Nothing in this list publishes anything.

## Python

Releases go out from GitHub Actions to PyPI, from `src/python/`, with PyPI's trusted publishing, so there's no stored token either.

### Every release

1. Bump the version in `src/python/pyproject.toml`, `src/python/native/Cargo.toml` and `__version__` in `src/python/geotini/__init__.py` (then `cargo update -p geotini-python` in `src/python/native` for the lock file), and move the "Unreleased" notes in `src/python/CHANGELOG.md` under the new version.
2. Commit, then push the tag:

   ```sh
   git tag python-v0.1.0
   git push origin python-v0.1.0
   ```

The workflow checks that the three versions match the tag, runs `python.yml` (which builds and tests every wheel, the pure wheel and the sdist), checks that all 28 platform wheels (16 from PyO3, 12 from the C extension), the pure wheel and the sdist are there, and uploads them. A rerun skips files PyPI already has.

### One-time setup

On pypi.org, add a pending trusted publisher for the project `geotini` (Account > Publishing): owner `Duoquote`, repository `geotini`, workflow `release-python.yml`, environment `pypi`. The first tag then creates the project. GitHub creates the `pypi` environment the first time the workflow uses it; adding required reviewers to it there is a good way to make every upload wait for a click.

### Checking a release locally

From `src/python/`, with Rust, a C compiler and `pip install maturin build`:

```sh
python -m unittest
maturin develop --release && python -m unittest   # the same suite against the PyO3 module
python build_cext.py --inplace && python -m unittest   # and against the C one
maturin build --release --out dist
python build_cext.py
python build_pure.py
```

`dist/` then has the PyO3 and the C extension wheel for this platform (on Windows also the C one's cp33 and cp34 copies), the pure wheel and the sdist. `build_cext.py --inplace` leaves `geotini/_native` behind, so delete it before going back to pure Python. Nothing in this list publishes anything.

## Rust

Releases go out from GitHub Actions to crates.io, from `src/rust/`, with crates.io's trusted publishing, so there's no stored token. Only the crate `geotini` is published; the other crates in the repository (libgeotini, the SQLite, DuckDB and PostgreSQL extensions, the Python bindings) have `publish = false` and are built from source or released as files.

### Every release

1. Bump `version` in `src/rust/Cargo.toml` and move the "Unreleased" notes in `src/rust/CHANGELOG.md` under the new version. The crates that depend on it by path (`src/c`, `src/sqlite`, `src/duckdb`, `src/postgres/pgrx`, `src/python/native`) need `cargo update -p geotini` for their lock files.
2. Commit, then tag and push: `git tag rust-v0.1.0 && git push origin rust-v0.1.0`.

The workflow runs the Rust CI, checks that `Cargo.toml` matches the tag, and runs `cargo publish --locked` in the `crates-io` environment, which waits for the maintainer's approval. It skips a version crates.io already has.

### One-time setup

crates.io sets up trusted publishing on a crate that exists, so the first version is published by hand, from `src/rust/`, after logging in at crates.io with GitHub and making an API token with the `publish-new` scope (account settings > API Tokens; let it expire in a day):

```bash
cargo login            # paste the token
cargo publish --dry-run
cargo publish
```

Then, on crates.io, open `geotini` > Settings > Trusted Publishing and add GitHub: owner `Duoquote`, repository `geotini`, workflow `release-rust.yml`, environment `crates-io`. Revoke the token afterwards. Every release after that goes through the workflow.

### Checking a release locally

```bash
cd src/rust
cargo publish --dry-run --allow-dirty   # builds the crate from the packaged files alone
cargo package --list --allow-dirty      # exactly what goes up
```

## Go

Go has no registry: the module proxy reads git tags. The core module is `github.com/duoquote/geotini/src/go` and the orb adapter is its own module, `github.com/duoquote/geotini/src/go/orb`. The benchmarks module is never tagged.

### Every release

The orb module requires the core module at a version, and its `replace` line only applies inside this repository, so the core goes first:

1. Move the "Unreleased" notes in `src/go/CHANGELOG.md` under the new version, commit, then tag and push the core: `git tag src/go/v0.1.0 && git push origin src/go/v0.1.0`.
2. In `src/go/orb`, require that version and update `go.sum`: `GOFLAGS=-mod=mod go get github.com/duoquote/geotini/src/go@v0.1.0`, which leaves the `replace` line for local work. Commit.
3. Tag and push the adapter: `git tag src/go/orb/v0.1.0 && git push origin src/go/orb/v0.1.0`.
4. Ask the proxy for both, so pkg.go.dev picks them up: `GOPROXY=https://proxy.golang.org go list -m github.com/duoquote/geotini/src/go@v0.1.0` and the same for `/orb`.

A Go tag can't be taken back: the proxy keeps whatever it has seen. To withdraw a version, publish a newer one with a `retract` line in `go.mod`.

## Java

Releases go out from GitHub Actions to Maven Central, from `src/java/`, through the Sonatype Central Portal. Three artifacts go up together: `io.github.duoquote:geotini`, `io.github.duoquote:geotini-jts` and their parent POM `io.github.duoquote:geotini-parent`, each with a sources jar, a javadoc jar and GPG signatures. The benchmarks module is never published.

### Every release

1. Bump the version in `src/java/pom.xml` and in the `<parent>` of `src/java/core/pom.xml`, `src/java/jts/pom.xml` and `src/java/bench/pom.xml` (from `src/java/`, `./mvnw versions:set -DnewVersion=0.1.0 -DgenerateBackupPoms=false` does all four), and move the "Unreleased" notes in `src/java/CHANGELOG.md` under the new version.
2. Commit, then push the tag:

   ```sh
   git tag java-v0.1.0
   git push origin java-v0.1.0
   ```

The workflow checks that every POM has the tag's version, runs `java.yml` (the tests on Java 8 to the latest, the JavaScript comparison, the fuzz loop and the bytecode checks), then runs `./mvnw -Prelease deploy`. That signs everything and uploads it to the Central Portal, which validates the bundle. It doesn't publish it: the deployment waits on central.sonatype.com under Publishing > Deployments until you press Publish, or Drop to throw it away. A version Maven Central already has can't be uploaded again, so a fixed release needs a new version.

### One-time setup

Central Portal: sign in to [central.sonatype.com](https://central.sonatype.com) with the GitHub account that owns `Duoquote/geotini`. The `io.github.duoquote` namespace is verified for that account automatically. Then generate a user token (account menu > View Account > Generate User Token); it's a username and a password.

GPG: make a signing key for the project and publish its public half, since Central checks signatures against the public keyservers:

```sh
gpg --quick-generate-key "geotini releases <you@example.com>" ed25519 sign 3y
gpg --keyserver keyserver.ubuntu.com --send-keys <KEYID>
gpg --armor --export-secret-keys <KEYID>   # for the secret below
```

GitHub: create an environment `maven-central` (Settings > Environments) with these secrets, and add yourself as a required reviewer so every upload waits for a click:

- `CENTRAL_USERNAME` and `CENTRAL_TOKEN`: the two halves of the user token.
- `MAVEN_GPG_PRIVATE_KEY`: the armored secret key.
- `MAVEN_GPG_PASSPHRASE`: its passphrase.

### Checking a release locally

From `src/java/`, with JDK 9 or newer (the wrapper downloads Maven):

```sh
./mvnw verify                          # tests, javadoc, sources and javadoc jars
./mvnw verify -Djvm=/path/to/jdk8/bin/java   # the tests on Java 8
./mvnw -Prelease verify -Dgpg.skip     # the release profile, without signing
```

Nothing in this list publishes anything. `./mvnw -Prelease deploy` would, so leave it to the workflow.

## C

libgeotini has no registry. A release is a GitHub Release on the tag, with one archive per platform (Linux, macOS and Windows on x86_64 and arm64; `.tar.gz`, and `.zip` on Windows) and a `SHA256SUMS` file. The SQLite and DuckDB extensions are released the same way, and the three workflows share `.github/workflows/release-assets.yml`, which makes the release, and `.github/scripts/release_native.py`, which checks the versions and binaries, packs the archives and writes the notes. There's no environment and no stored token: the release job gets `contents: write` from the run's own token, and the release goes up as soon as the tests and builds pass.

### Every release

1. Bump the version in `src/c/Cargo.toml` (then `cargo update -p geotini-ffi` in `src/c`), in `GEOTINI_VERSION_MAJOR`, `_MINOR` and `_PATCH` in `src/c/src/lib.rs`, and in `project(geotini VERSION ...)` in `src/c/CMakeLists.txt`, then regenerate `include/geotini.h` with cbindgen (`src/c/README.md`, "How it's built"). Move the "Unreleased" notes in `src/c/CHANGELOG.md` under the new version, with the date.
2. Commit, check that `c.yml` passed on the commit, then push the tag:

   ```sh
   git tag c-v0.1.0
   git push origin c-v0.1.0
   ```

The workflow runs `c.yml`, checks that the three versions match the tag, and builds the libraries on the six runners of `c.yml`. Linux builds run in the manylinux2014 container (`.github/scripts/manylinux.sh`, CentOS 7 with glibc 2.17), so they work on any Linux with glibc 2.17 or newer, not only on the Ubuntu 24.04 that CI uses. macOS builds for 10.13 on Intel and 11.0 on Apple silicon. `ctest` runs against those libraries, a program is built against the installed tree with `find_package` (and pkg-config on Linux), and the script checks the newest `GLIBC_` symbol version, the minimum macOS, or the DLLs `geotini.dll` imports. Then the release: notes made of an install section and the version's CHANGELOG section, and `gh release create` with the six archives and `SHA256SUMS`. It refuses a CHANGELOG section that still says "unreleased", and a tag that already has a release.

The archives are `libgeotini-<version>-<platform>`, for `linux-x86_64`, `linux-arm64`, `macos-x86_64`, `macos-arm64`, `windows-x64` and `windows-arm64`. Each is the tree `cmake --install` makes, with `-DCMAKE_INSTALL_LIBDIR=lib` so it's `lib` everywhere, plus `LICENSE` and `README.md`. `geotini.dll` uses the DLL C runtime, as the static library next to it has to, so it imports `VCRUNTIME140.dll`.

### Checking a release locally

Run the workflow from the Actions tab (Run workflow) with "dry_run" ticked, the default. It does everything but the release and keeps the archives, `SHA256SUMS` and `notes.md` as the run's artifacts. The same works for `release-sqlite.yml` and `release-duckdb.yml`. Unticked, it makes a real release, but only when run on its tag.

On Linux with Docker, the release build alone:

```sh
sh .github/scripts/manylinux.sh 'cmake -S src/c -B build -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_LIBDIR=lib && cmake --build build && ctest --test-dir build && cmake --install build --prefix /repo/dist/libgeotini'
python3 .github/scripts/release_native.py check --glibc 2.17 dist/libgeotini/lib/libgeotini.so
DRY_RUN=true python3 .github/scripts/release_native.py notes c 0.1.0 notes.md
```

Nothing in this section publishes anything.

## SQLite

Released like libgeotini (above), as files on a GitHub Release.

### Every release

1. Bump the version in `src/sqlite/Cargo.toml` (then `cargo update -p geotini-sqlite` in `src/sqlite`) and move the "Unreleased" notes in `src/sqlite/CHANGELOG.md` under the new version, with the date.
2. Commit, check that `sqlite.yml` passed on the commit, then tag and push: `git tag sqlite-v0.1.0 && git push origin sqlite-v0.1.0`.

The archives are `geotini-sqlite-<version>-<platform>`, with libgeotini's platform names, and hold `geotini.so`, `geotini.dylib` or `geotini.dll`, `LICENSE` and `README.md`. The static library isn't in them. On Linux the vectors also run through a `sqlite3` shell built inside the manylinux2014 container, so the extension is known to load on glibc 2.17, and then through the latest shell and Python with the comparison with JavaScript on every runner. The Windows DLLs are built with `-C target-feature=+crt-static`, so they don't need the Visual C++ runtime.

### Checking a release locally

The dry run (see C). On Linux with Docker:

```sh
sh .github/scripts/manylinux.sh 'cargo build --release --locked --manifest-path src/sqlite/Cargo.toml'
python3 .github/scripts/release_native.py check --glibc 2.17 src/sqlite/target/release/libgeotini_sqlite.so
python3 src/sqlite/test/run.py --ext src/sqlite/target/release/libgeotini_sqlite
```

## DuckDB

Released like libgeotini (above), as files on a GitHub Release.

### Every release

1. Bump the version in `src/duckdb/Cargo.toml` (then `cargo update -p geotini-duckdb` in `src/duckdb`) and move the "Unreleased" notes in `src/duckdb/CHANGELOG.md` under the new version, with the date. Say which DuckDB release it's for.
2. Commit, check that `duckdb.yml` passed on the commit, then tag and push: `git tag duckdb-v0.1.0 && git push origin duckdb-v0.1.0`.

The extension loads into one DuckDB release only, the one `DUCKDB_VERSION` in `src/duckdb/scripts/build.py` names, and the workflow stops if `duckdb.yml` tests another. So the archives are `geotini-duckdb-<version>-duckdb<DuckDB version>-<platform>` with DuckDB's platform names, such as `geotini-duckdb-0.1.0-duckdb2.0.1-linux_amd64.tar.gz`, and hold `geotini.duckdb_extension`, `LICENSE` and `README.md`. They're unsigned, and the notes say to load them with `allow_unsigned_extensions`. The Windows DLLs have the C runtime linked in, as for SQLite. For a new DuckDB release, move to it as `src/duckdb/README.md` says ("DuckDB versions") and release a new version of the extension.

### Checking a release locally

The dry run (see C). On Linux with Docker and `pip install duckdb==2.0.1`:

```sh
sh .github/scripts/manylinux.sh 'python3.12 src/duckdb/scripts/build.py --platform linux_amd64'
python3 .github/scripts/release_native.py check --glibc 2.17 src/duckdb/build/release/geotini.duckdb_extension
python3 src/duckdb/test/run.py --ext src/duckdb/build/release/geotini.duckdb_extension
```

## PostgreSQL

Releases go out from GitHub Actions, from `src/postgres/`, as a GitHub Release and a PGXN upload. The release has a prebuilt package of the native extension for each of PostgreSQL 13 to 19 on Linux x86_64 and arm64, the PL/pgSQL files (`geotini.sql`, `geotini_postgis.sql`, `geotini_uninstall.sql`), the PGXN zip and `SHA256SUMS`. A Docker image, if wanted, is still built and pushed by hand (below).

### Every release

1. Bump the version in `src/postgres/pgrx/Cargo.toml` (then `cargo update -p geotini-postgres` in `src/postgres/pgrx`), in `src/postgres/META.json` (three places), in `default_version` of `src/postgres/pgrx/postgis/geotini_postgis.control`, and in `geotini._version()` in `src/postgres/plpgsql/geotini.sql`. Move the "Unreleased" notes in `src/postgres/CHANGELOG.md` under the new version, with the date: `## 0.1.0 (2026-12-07)`. `python3 src/postgres/release/check-version.py 0.1.0` checks all of that the way the workflow does.
2. For an upgrade path from the previous version, add `src/postgres/pgrx/sql/geotini--<old>--<new>.sql` with the changes (written by hand; comparing `cargo pgrx schema` output for both versions shows what changed), and `src/postgres/pgrx/postgis/geotini_postgis--<old>--<new>.sql`, since its version moves with geotini's. Either one is only a comment when its SQL didn't change, as in 0.1.1. Without them, users drop and recreate the extension. `cargo pgrx package` takes the first from `pgrx/sql/` and `pgrx/postgis/install.sh` the second, and `package.sh` checks that each package has every upgrade script in those folders. Then set `UPGRADE_FROM` in `.github/workflows/postgres.yml` to the previous version, so CI updates a database made with that release's package (`src/postgres/test/upgrade.sh`). The PL/pgSQL version upgrades by running the new `geotini.sql`, as long as no function's arguments changed; if one did, say so in the changelog, since the old one stays until `geotini_uninstall.sql` removes it.
3. Commit, then push the tag:

   ```sh
   git tag postgres-v0.1.0
   git push origin postgres-v0.1.0
   ```

The workflow checks the versions against the tag and runs `postgres.yml`. Next to that it builds the packages, fourteen in all, with `make` (which runs `cargo pgrx package`) in an `ubuntu:22.04` container. That's the oldest system apt.postgresql.org still has PostgreSQL 13 to 19 for, so the packages need glibc 2.35 and load on Debian 12, Ubuntu 22.04 and newer. `src/postgres/release/package.sh` refuses a library that needs a newer glibc. Each package is then installed with its `install.sh` into a fresh PostgreSQL from apt.postgresql.org on `debian:bookworm` and on `ubuntu:24.04`, and passes the vectors, `limits.sql` and the PostGIS round trips there.

It also builds the PGXN zip (below), checks its `META.json` with PGXN's validator in the `pgxn/pgxn-tools` image, and installs it with `pgxn install` on PostgreSQL 13 and 19 the way a user would: Rust and cargo-pgrx installed, no `cargo pgrx init`, `make` as the user and `make install` under sudo. The same tests run against that.

When everything passes, the `release` job creates the GitHub Release `postgres-v0.1.0` with the files and notes made of the CHANGELOG section and `src/postgres/release/notes.md` (install instructions). Then the `pgxn` job, in the `pgxn` environment, waits for approval and uploads the zip to PGXN. It skips with a notice if the environment has no credentials or PGXN already has the version, so a rerun is safe. A rerun of `release` replaces the files of a release that exists.

A dry run builds and tests all of it without publishing: Actions > release-postgres > Run workflow, on `main` or any branch, with "dry run" ticked (the default). The files, the notes and `SHA256SUMS` are then in the run's artifact `release-postgres-<version>`. Running it by hand on a `postgres-v` tag with "dry run" unticked publishes, like pushing the tag.

### One-time setup

PGXN: request an account at [manager.pgxn.org](https://manager.pgxn.org/account/register). A person approves each request by hand, so ask a few days before the release. The first upload of `geotini` makes that account the distribution's owner.

GitHub: create an environment `pgxn` (Settings > Environments), add yourself as a required reviewer, and give it two secrets: `PGXN_USERNAME` and `PGXN_PASSWORD`, the account's nickname and password. PGXN has no API tokens, so it really is the password; the upload is `pgxn-release` from `pgxn/pgxn-tools`, an HTTP basic-auth POST to `https://manager.pgxn.org/upload`. Without the secrets the workflow still makes the GitHub Release, and the zip can be uploaded by hand on manager.pgxn.org.

### PGXN

PGXN takes a zip with `META.json` at its top, and the extension builds from the crate in `src/rust` by path, so the zip needs both. `python3 src/postgres/release/pgxn-bundle.py --out dist` writes `dist/geotini-0.1.0.zip` from the files git tracks: `src/postgres` as `geotini-0.1.0/` without `docker/`, `test/` and `release/`, and `src/rust` as `geotini-0.1.0/rust/`, with the crate's path in `pgrx/Cargo.toml` changed to `../rust`. `META.json` has `release_status` `stable`, so a plain `pgxn install geotini` picks it.

`pgxn install geotini` runs the `Makefile`: `make`, which needs Rust and cargo-pgrx 0.19.5 on the user's machine, then `make install`, which only copies files. To try the zip locally: `pgxn install --sudo --pg_config /usr/lib/postgresql/18/bin/pg_config ./dist/geotini-0.1.0.zip`.

### Docker image

```sh
for pg in 14 15 16 17 18 19; do
  docker build -t duoquote/geotini-postgis:$pg-0.1.1 --build-arg PG_MAJOR=$pg -f src/postgres/docker/Dockerfile .
done
docker build -t duoquote/geotini-postgis:13-0.1.1 --build-arg PG_MAJOR=13 --build-arg POSTGIS=3.5 -f src/postgres/docker/Dockerfile .
```

Use a PostGIS version that has an image for each PostgreSQL version (`POSTGIS`, default 3.7). For 13 that's 3.5 at most. Run `test/postgis.sql` against each image before pushing it to the registry.
