# Releasing

Two kinds of versions live in this repository:

- The format version, in SPEC.md. Geotini format version 1 is what every implementation reads and writes. It's a draft until the JavaScript package reaches 1.0, and frozen after that. A new format version would get new header bits (SPEC.md section 19), never a new meaning for old strings.
- Package versions, one per implementation, each moving on its own.

Each implementation is released by pushing a tag:

| Implementation | Folder | Tag | Workflow |
|---|---|---|---|
| JavaScript | `src/js/` | `js-v<version>`, e.g. `js-v0.1.0` | `.github/workflows/release-js.yml` |
| Python | `src/python/` | `python-v<version>`, e.g. `python-v0.1.0` | `.github/workflows/release-python.yml` |
| Go (planned) | `src/go/` | `src/go/v<version>`, as Go requires for a nested module | |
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
