"""Copies the pure Python package into the GIS integrations, at a pinned version.

QGIS, GDAL's Python drivers and ArcGIS Pro run their own Python, where
`pip install geotini` isn't always possible. So the QGIS plugin, the OGR
driver and the ArcGIS toolbox each carry a copy of the pure package, and
use an installed geotini only when it's at least as new (each one's
loader says how).

The copy is pinned: pin.json holds the version and the SHA-256 of every
file taken. `copy` refuses to run when src/python/geotini doesn't match
the pin, so a change to the package never reaches the plugin by accident.
Updating it is a deliberate step:

    python integrations/vendor/vendor.py check           # src/python matches the pin?
    python integrations/vendor/vendor.py pin             # take the current files as the pin
    python integrations/vendor/vendor.py copy DEST       # DEST/geotini/, checked against the pin

Line endings are normalized to LF before hashing, so a Windows checkout
with CRLF gives the same hashes.
"""

import hashlib
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.normpath(os.path.join(HERE, '..', '..'))
PACKAGE = os.path.join(REPO, 'src', 'python', 'geotini')
PIN = os.path.join(HERE, 'pin.json')

# The codec, the error class and the WKB reader and writer: no adapters,
# no numpy, no compiled module. _wkb.py is private to the package; the
# integrations use it from this copy only, never from an installed geotini.
FILES = ('__init__.py', '_pure.py', '_dec.py', '_enc.py', '_ref.py', '_error.py', '_wkb.py')


def _read(path):
    with open(path, 'rb') as f:
        return f.read().replace(b'\r\n', b'\n')


def _version():
    m = re.search(r"^__version__ = '([^']+)'", _read(os.path.join(PACKAGE, '__init__.py')).decode('utf-8'), re.M)
    if not m:
        raise SystemExit('no __version__ in src/python/geotini/__init__.py')
    return m.group(1)


def current():
    files = dict((name, hashlib.sha256(_read(os.path.join(PACKAGE, name))).hexdigest()) for name in FILES)
    return {'version': _version(), 'files': files}


def load_pin():
    with open(PIN) as f:
        return json.load(f)


def check():
    """A list of what differs between src/python/geotini and the pin."""
    pin, now = load_pin(), current()
    out = []
    if pin['version'] != now['version']:
        out.append('version: pinned %s, src/python has %s' % (pin['version'], now['version']))
    for name in FILES:
        if pin['files'].get(name) != now['files'][name]:
            out.append('%s: changed since the pin' % name)
    for name in sorted(set(pin['files']) - set(FILES)):
        out.append('%s: pinned, but no longer copied' % name)
    return out


def copy(dest):
    """Writes dest/geotini/ (replacing it) and returns the pinned version."""
    problems = check()
    if problems:
        raise SystemExit('src/python/geotini doesn\'t match integrations/vendor/pin.json:\n  ' + '\n  '.join(problems)
                         + '\nRun the tests against the new files, then `vendor.py pin` to take them.')
    pin = load_pin()
    target = os.path.join(dest, 'geotini')
    if os.path.isdir(target):
        shutil.rmtree(target)
    os.makedirs(target)
    for name in FILES:
        with open(os.path.join(target, name), 'wb') as f:
            f.write(_read(os.path.join(PACKAGE, name)))
    with open(os.path.join(target, 'LICENSE'), 'wb') as f:
        f.write(_read(os.path.join(REPO, 'LICENSE')))
    with open(os.path.join(target, 'VENDORED'), 'w') as f:
        f.write('geotini %s, the pure package, copied by integrations/vendor/vendor.py.\n'
                'The SHA-256 of each file is in integrations/vendor/pin.json.\n' % pin['version'])
    return pin['version']


def main(argv):
    if argv[:1] == ['check']:
        problems = check()
        for p in problems:
            print(p)
        print('ok: geotini %s matches the pin' % load_pin()['version'] if not problems else 'differs from the pin')
        return 1 if problems else 0
    if argv[:1] == ['pin']:
        with open(PIN, 'w') as f:
            json.dump(current(), f, indent=2, sort_keys=True)
            f.write('\n')
        print('pinned geotini %s' % _version())
        return 0
    if argv[:1] == ['copy'] and len(argv) == 2:
        print('geotini %s -> %s' % (copy(argv[1]), os.path.join(argv[1], 'geotini')))
        return 0
    print(__doc__)
    return 2


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
