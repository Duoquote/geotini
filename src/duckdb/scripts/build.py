#!/usr/bin/env python3
"""Builds geotini.duckdb_extension.

    python src/duckdb/scripts/build.py [--debug] [--platform windows_amd64] [--target <rust triple>]

Runs cargo, then appends the metadata footer DuckDB reads before it loads
an extension: the platform, the DuckDB version, the extension's version and
its ABI type. It's the footer of append_extension_metadata.py in
duckdb/extension-ci-tools, which DuckDB's extension templates use. The
result is build/<release|debug>/geotini.duckdb_extension, unsigned, so
DuckDB loads it only with allow_unsigned_extensions (the CLI's -unsigned).

Without --platform the platform comes from the duckdb Python package:
PRAGMA platform, which must name the machine the extension will run on.
"""

import argparse
import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# The DuckDB release the C API v2 build is pinned to: duckdb-neo 0.20001.0.
# The ABI type C_STRUCT_UNSTABLE means DuckDB loads it in exactly this
# release and no other.
DUCKDB_VERSION = 'v2.0.1'
ABI = 'C_STRUCT_UNSTABLE'


def field(s):
    b = s.encode('ascii')
    if len(b) > 32:
        raise SystemExit('metadata field too long: ' + s)
    return b + b'\0' * (32 - len(b))


def footer(platform, version):
    # A WebAssembly custom section named duckdb_signature, so the same
    # footer works for Wasm builds: section id 0, its length (531, as
    # LEB128), the name's length and the name, then the payload length.
    out = bytes([0, 0x93, 0x04, 16]) + b'duckdb_signature' + bytes([0x80, 0x04])
    # Eight 32-byte fields, last one first, then 256 bytes for a signature.
    for value in ['', '', '', ABI, version, DUCKDB_VERSION, platform, '4']:
        out += field(value)
    return out + b'\0' * 256


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--debug', action='store_true')
    ap.add_argument('--platform')
    ap.add_argument('--target', help='a Rust target triple to build for')
    args = ap.parse_args()

    platform = args.platform
    if not platform:
        import duckdb
        platform = duckdb.execute('PRAGMA platform').fetchone()[0]
    with open(os.path.join(ROOT, 'Cargo.toml'), encoding='utf-8') as f:
        version = 'v' + re.search(r'^version = "([^"]+)"', f.read(), re.M).group(1)

    cmd = ['cargo', 'build', '--manifest-path', os.path.join(ROOT, 'Cargo.toml')]
    if not args.debug:
        cmd.append('--release')
    if args.target:
        cmd += ['--target', args.target]
    subprocess.run(cmd, check=True)

    profile = 'debug' if args.debug else 'release'
    target_dir = os.path.join(ROOT, 'target', *([args.target] if args.target else []), profile)
    lib = next(os.path.join(target_dir, n) for n in ('geotini.dll', 'libgeotini.so', 'libgeotini.dylib')
               if os.path.exists(os.path.join(target_dir, n)))
    out_dir = os.path.join(ROOT, 'build', profile)
    os.makedirs(out_dir, exist_ok=True)
    out = os.path.join(out_dir, 'geotini.duckdb_extension')
    shutil.copyfile(lib, out)
    with open(out, 'ab') as f:
        f.write(footer(platform, version))
    print('%s: %s %s for DuckDB %s, %s' % (out, 'geotini', version, DUCKDB_VERSION, platform))


if __name__ == '__main__':
    sys.exit(main())
