# Releasing

Two kinds of versions live in this repository:

- The format version, in SPEC.md. Geotini format version 1 is what every implementation reads and writes. It's a draft until the JavaScript package reaches 1.0, and frozen after that. A new format version would get new header bits (SPEC.md section 19), never a new meaning for old strings.
- Package versions, one per implementation, each moving on its own.

Each implementation is released by pushing a tag:

| Implementation | Folder | Tag | Workflow |
|---|---|---|---|
| JavaScript | `src/js/` | `js-v<version>`, e.g. `js-v0.1.0` | `.github/workflows/release-js.yml` |
| Python | `src/python/` | `python-v<version>`, e.g. `python-v0.1.0` | `.github/workflows/release-python.yml` |
| PostgreSQL (planned) | `src/postgres/` | `postgres-v<version>`, e.g. `postgres-v0.1.0` | none yet: PGXN and the Docker image are uploaded by hand |
| Go (planned) | `src/go/` | `src/go/v<version>`, as Go requires for a nested module | |
| Java | `src/java/` | `java-v<version>`, e.g. `java-v0.1.0` | `.github/workflows/release-java.yml` |
| Others (planned) | `src/<language>/` | `<language>-v<version>` | `release-<language>.yml` |

A tag releases only its own implementation. Before tagging any of them, the vectors must be current (`node vectors/generate.mjs --check`) and every implementation must pass them.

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

Then, on npmjs.com, open `@duoquote/geotini` > Settings > Trusted publishing and add a GitHub Actions publisher: organization or user `Duoquote`, repository `geotini`, workflow `release-js.yml`, no environment. Every release after that goes through the workflow, which uses Node 24 because trusted publishing needs npm 11.5.1 or newer. Then it's worth setting the package to "Require two-factor authentication and disallow tokens".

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
node scripts/identity.js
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

## PostgreSQL

Nothing publishes this one automatically yet. A release is a PGXN upload for the native extension and, if wanted, a Docker image with PostgreSQL, PostGIS and geotini. The PL/pgSQL files need no release step: users take `geotini.sql` and `geotini_postgis.sql` from the tag.

### Every release

1. Bump the version in `src/postgres/pgrx/Cargo.toml` (then `cargo update -p geotini-postgres` in `src/postgres/pgrx`), in `src/postgres/META.json` (three places), in `default_version` of `src/postgres/pgrx/postgis/geotini_postgis.control`, and in `geotini._version()` in `src/postgres/plpgsql/geotini.sql`. Move the "Unreleased" notes in `src/postgres/CHANGELOG.md` under the new version.
2. For an upgrade path from the previous version, add `src/postgres/pgrx/sql/geotini--<old>--<new>.sql` with the changes (written by hand; comparing `cargo pgrx schema` output for both versions shows what changed), and the same for `geotini_postgis` if its SQL changed. Without one, users drop and recreate the extension. The PL/pgSQL version upgrades by running the new `geotini.sql`, as long as no function's arguments changed; if one did, say so in the changelog, since the old one stays until `geotini_uninstall.sql` removes it.
3. Check that `postgres.yml` passed on the commit, then tag it:

   ```sh
   git tag postgres-v0.1.0
   git push origin postgres-v0.1.0
   ```

### PGXN

PGXN takes a zip with `META.json` at its top, and the extension builds from the crate in `src/rust` by path, so the zip needs both. There's no script for this yet. By hand, from the tag: copy `src/postgres` to `geotini-0.1.0/` and `src/rust` to `geotini-0.1.0/rust/`, change the crate's path in `geotini-0.1.0/pgrx/Cargo.toml` to `../rust`, check that `make install` works in that folder, and zip it. Upload the zip on manager.pgxn.org with the maintainer account. `pgxn install geotini` then runs the `Makefile`, which needs Rust and cargo-pgrx on the user's machine.

### Docker image

```sh
for pg in 15 16 17 18 19; do
  docker build -t duoquote/geotini-postgis:$pg-0.1.0 --build-arg PG_MAJOR=$pg -f src/postgres/docker/Dockerfile .
done
```

Use a PostGIS version that has an image for each PostgreSQL version (`POSTGIS`, default 3.7). Run `test/postgis.sql` against each image before pushing it to the registry.
