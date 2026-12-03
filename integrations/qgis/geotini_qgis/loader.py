"""Which geotini the plugin runs.

The plugin carries the pure Python package in _vendor/geotini, pinned by
integrations/vendor/pin.json in the repository. That copy always works.
If the Python QGIS runs has geotini installed too (`pip install geotini`
from the OSGeo4W shell, say), and it's the same version or newer, the
plugin uses that one instead, because on the common platforms it's the
compiled module, about 10 times faster to decode and 30 times to encode.

GEOTINI_QGIS_VENDORED=1 in the environment forces the vendored copy, and
GEOTINI_PURE=1 makes either one pure Python.

The WKB reader and writer (_wkb) always come from the vendored copy: it's
private to the package, so another version's could differ.
"""

import os

from ._vendor import geotini as vendored
from ._vendor.geotini import _wkb  # noqa: F401 (re-exported)


def _version(v):
    out = []
    for part in str(v).split('.'):
        digits = ''
        for ch in part:
            if not ch.isdigit():
                break
            digits += ch
        out.append(int(digits or 0))
    return tuple(out)


def _choose():
    if os.environ.get('GEOTINI_QGIS_VENDORED', '') not in ('', '0'):
        return vendored, 'vendored'
    try:
        import geotini as installed
    except ImportError:
        return vendored, 'vendored'
    needed = ('encode', 'decode', 'canonical', 'GeotiniError', '__version__')
    if installed is vendored or not all(hasattr(installed, n) for n in needed):
        return vendored, 'vendored'
    if _version(installed.__version__) < _version(vendored.__version__):
        return vendored, 'vendored'
    return installed, 'installed'


geotini, source = _choose()

#: What decoding can raise for a refused string, from either copy.
GeotiniError = tuple(set((vendored.GeotiniError, geotini.GeotiniError)))


def describe():
    """One line for the log: version, compiled or pure, installed or vendored."""
    impl = getattr(geotini, 'implementation', 'pure')
    return 'geotini %s, %s, %s' % (geotini.__version__, 'compiled' if impl == 'native' else 'pure Python', source)
