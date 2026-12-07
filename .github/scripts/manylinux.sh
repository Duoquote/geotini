#!/bin/sh
# Runs a script in the manylinux2014 container for this runner's machine,
# with Rust stable installed, the repository mounted at /repo as the
# working directory, and the runner's user so the files it writes stay
# ours. manylinux2014 is CentOS 7 with glibc 2.17 and a newer gcc, so what
# it builds runs on any Linux with glibc 2.17 or newer.
#
#   sh .github/scripts/manylinux.sh 'cargo build --release --locked --manifest-path src/sqlite/Cargo.toml'
#
# Used by release-c.yml, release-sqlite.yml and release-duckdb.yml. The
# images are pinned by digest; quay.io/pypa lists newer ones.
set -eu

case "$(uname -m)" in
  x86_64) image=quay.io/pypa/manylinux2014_x86_64:2026.12.05-4@sha256:e5a06e1a1f3c9a10a9521f5885fda1261e061d41110b74290c35696c1bb83820 ;;
  aarch64) image=quay.io/pypa/manylinux2014_aarch64:2026.12.05-4@sha256:fea7d0d1d7be3e1390df8a2b446fcd8c2a5af987fe3e10bdde0d898ba65511e1 ;;
  *) echo "no manylinux2014 image for $(uname -m)" >&2; exit 1 ;;
esac

exec docker run --rm --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/home -e CARGO_TERM_COLOR=always -e SCRIPT="$1" \
  -v "$PWD:/repo" -w /repo "$image" bash -ec '
    mkdir -p "$HOME"
    curl -sSf https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain stable --no-modify-path
    . "$HOME/.cargo/env"
    echo "$(ldd --version | head -1), $(gcc --version | head -1), $(cmake --version | head -1), $(rustc --version)"
    eval "$SCRIPT"'
