#!/usr/bin/env python3
"""Checks that every place in src/postgres that names the version agrees,
and with VERSION if given (the release tag without postgres-v), and that
CHANGELOG.md has a dated section for it. Prints the version.

    python3 src/postgres/release/check-version.py [VERSION]
"""
import json
import os
import re
import sys

PG = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))


def read(path):
    with open(os.path.join(PG, path), encoding='utf-8') as fh:
        return fh.read()


def field(path, pattern):
    m = re.search(pattern, read(path), re.M)
    return m.group(1) if m else None


def main():
    meta = json.loads(read('META.json'))
    found = {
        'pgrx/Cargo.toml': field('pgrx/Cargo.toml', r'^version = "([^"]+)"'),
        'pgrx/Cargo.lock': field('pgrx/Cargo.lock', r'^name = "geotini-postgres"\nversion = "([^"]+)"'),
        'META.json version': meta['version'],
        'META.json provides.geotini.version': meta['provides']['geotini']['version'],
        'META.json provides.geotini_postgis.version': meta['provides']['geotini_postgis']['version'],
        'pgrx/postgis/geotini_postgis.control': field('pgrx/postgis/geotini_postgis.control', r"^default_version = '([^']+)'"),
        'plpgsql/geotini.sql geotini._version()': field(
            'plpgsql/geotini.sql', r"FUNCTION geotini\._version\(\)[^$]*\$\$ SELECT '([^']+)'::text \$\$"),
    }
    want = sys.argv[1] if len(sys.argv) > 1 else found['pgrx/Cargo.toml']
    bad = ['%s has %s' % (k, v) for k, v in found.items() if v != want]
    heading = re.search(r'^## %s \(([^)]*)\)$' % re.escape(want), read('CHANGELOG.md'), re.M)
    if not heading:
        bad.append('CHANGELOG.md has no "## %s (YYYY-MM-DD)" heading' % want)
    elif not re.fullmatch(r'\d{4}-\d{2}-\d{2}', heading.group(1)):
        bad.append('CHANGELOG.md: %s is "%s", not a date' % (want, heading.group(1)))
    if bad:
        sys.exit('version %s does not match:\n  %s' % (want, '\n  '.join(bad)))
    print(want)


if __name__ == '__main__':
    main()
