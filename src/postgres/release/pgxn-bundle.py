#!/usr/bin/env python3
"""Builds the PGXN distribution, geotini-<version>.zip.

PGXN wants META.json at the top of the zip, and the extension builds from
the crate in src/rust by path, so the zip holds both:

    geotini-<version>/            src/postgres, without docker/, test/ and release/
    geotini-<version>/rust/       src/rust
    geotini-<version>/pgrx/Cargo.toml   with the crate's path changed to ../rust

Only files git tracks go in, so no target/ or build/ folders. Each file is
taken from the working tree, so check out the tag first. Entries get the
commit's time, so the same commit gives the same zip.

    python3 src/postgres/release/pgxn-bundle.py [--out DIR]
"""
import argparse
import json
import os
import subprocess
import sys
import time
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
# Not needed to build or install, and their paths assume the repository:
# the Dockerfile copies src/rust, the tests read ../../../vectors.
SKIP = ('src/postgres/docker/', 'src/postgres/test/', 'src/postgres/release/')
CRATE_PATH = 'path = "../../rust"'


def git(*args):
    return subprocess.run(('git', '-C', ROOT) + args, check=True, capture_output=True).stdout


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--out', default='.', help='folder to write the zip to (default: here)')
    args = ap.parse_args()

    with open(os.path.join(ROOT, 'src/postgres/META.json'), encoding='utf-8') as fh:
        meta = json.load(fh)
    name, version = meta['name'], meta['version']
    top = '%s-%s' % (name, version)

    files = [f for f in git('ls-files', '-z', '--', 'src/postgres', 'src/rust').decode().split('\0') if f]
    entries = []
    for f in files:
        if f.startswith(SKIP):
            continue
        if f.startswith('src/postgres/'):
            dest = f[len('src/postgres/'):]
        else:
            dest = 'rust/' + f[len('src/rust/'):]
        if '/target/' in '/' + dest or dest.startswith('build/'):
            sys.exit('refusing to bundle %s' % f)
        entries.append((f, '%s/%s' % (top, dest)))
    got = {d for _, d in entries}
    for need in ('META.json', 'Makefile', 'pgrx/Cargo.toml', 'pgrx/Cargo.lock', 'rust/Cargo.toml', 'plpgsql/geotini_postgis.sql'):
        if '%s/%s' % (top, need) not in got:
            sys.exit('%s is missing from the bundle' % need)

    stamp = int(git('log', '-1', '--format=%ct', 'HEAD').strip())
    date = time.gmtime(max(stamp, 315532800))[:6]

    os.makedirs(args.out, exist_ok=True)
    zpath = os.path.join(args.out, top + '.zip')
    with zipfile.ZipFile(zpath, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        dirs = set()
        for _, dest in entries:
            parts = dest.split('/')[:-1]
            for i in range(1, len(parts) + 1):
                dirs.add('/'.join(parts[:i]) + '/')
        for d in sorted(dirs):
            info = zipfile.ZipInfo(d, date)
            info.external_attr = (0o40755 << 16) | 0x10
            z.writestr(info, b'')
        for src, dest in sorted(entries, key=lambda e: e[1]):
            with open(os.path.join(ROOT, src), 'rb') as fh:
                data = fh.read()
            if dest == top + '/pgrx/Cargo.toml':
                text = data.decode('utf-8')
                if text.count(CRATE_PATH) != 1:
                    sys.exit('pgrx/Cargo.toml: expected one %s' % CRATE_PATH)
                data = text.replace(CRATE_PATH, 'path = "../rust"').encode('utf-8')
            info = zipfile.ZipInfo(dest, date)
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)
    print('%s: %d files, %d bytes' % (zpath, len(entries), os.path.getsize(zpath)))


if __name__ == '__main__':
    main()
