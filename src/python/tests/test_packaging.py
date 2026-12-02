"""The two builds describe one distribution: same name, same version.

pyproject.toml drives maturin (the platform wheels); build_pure.py turns it
into a setuptools project for the pure wheel and the sdist. These run only
from the source tree, not against an installed wheel.
"""

import os
import re
import unittest

import geotini

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
PYPROJECT = os.path.join(ROOT, 'pyproject.toml')


def _read(*parts):
    with open(os.path.join(ROOT, *parts), encoding='utf-8') as fh:
        return fh.read()


def _field(text, name):
    m = re.search(r'(?m)^%s = "([^"]*)"$' % re.escape(name), text)
    return m.group(1) if m else None


@unittest.skipUnless(os.path.exists(PYPROJECT) and os.path.exists(os.path.join(ROOT, 'build_pure.py')),
                     'not in the source tree')
class Packaging(unittest.TestCase):
    def test_versions_agree(self):
        pyproject = _read('pyproject.toml')
        cargo = _read('native', 'Cargo.toml')
        self.assertEqual(_field(pyproject, 'version'), geotini.__version__)
        self.assertEqual(_field(cargo, 'version'), geotini.__version__)

    def test_pure_pyproject(self):
        native = _read('pyproject.toml')
        pure = _build_pure()['pure_pyproject'](native)
        self.assertEqual(_field(native, 'requires-python'), '>=3.9')
        self.assertEqual(_field(pure, 'requires-python'), '>=3.1')
        self.assertEqual(_field(pure, 'build-backend'), 'setuptools.build_meta')
        # Any setuptools but 61 to 76, which read [project] and refuse its license.
        self.assertIn('"setuptools !=61.*,!=62.*,', pure)
        self.assertIn(',!=76.*",', pure)
        self.assertNotIn('[tool.maturin]', pure)
        self.assertIn('[tool.setuptools]', pure)
        for name in ('name', 'version', 'description', 'readme', 'license'):
            self.assertEqual(_field(pure, name), _field(native, name), name)
        for minor in range(1, 15):
            self.assertIn('"Programming Language :: Python :: 3.%d"' % minor, pure)

    def test_setup_py(self):
        try:
            import tomllib
        except ImportError:
            self.skipTest('tomllib is Python 3.11 and newer')
        mod = _build_pure()
        pure = mod['pure_pyproject'](_read('pyproject.toml'))
        project = tomllib.loads(pure)['project']
        meta = mod['setup_meta'](pure)
        for name in ('name', 'version', 'description', 'license', 'keywords', 'classifiers'):
            self.assertEqual(meta[name], project[name], name)
        self.assertEqual(meta['python_requires'], '>=3.1')
        self.assertEqual(meta['author'], project['authors'][0]['name'])
        self.assertEqual(meta['project_urls'], project['urls'])
        self.assertEqual(meta['packages'], ['geotini'])
        compile(mod['setup_py'](pure), 'setup.py', 'exec')


def _build_pure():
    """build_pure.py's globals. exec, not importlib.util, which old Pythons don't have."""
    path = os.path.join(ROOT, 'build_pure.py')
    mod = {'__name__': 'build_pure', '__file__': path}
    exec(compile(_read('build_pure.py'), path, 'exec'), mod)
    return mod


if __name__ == '__main__':
    unittest.main()
