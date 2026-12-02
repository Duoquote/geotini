"""The two builds describe one distribution: same name, same version.

pyproject.toml drives maturin (the platform wheels); build_pure.py turns it
into a setuptools project for the pure wheel and the sdist. These run only
from the source tree, not against an installed wheel.
"""

import importlib.util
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
        spec = importlib.util.spec_from_file_location('build_pure', os.path.join(ROOT, 'build_pure.py'))
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        native = _read('pyproject.toml')
        pure = mod.pure_pyproject(native)
        self.assertEqual(_field(native, 'requires-python'), '>=3.9')
        self.assertEqual(_field(pure, 'requires-python'), '>=3.6')
        self.assertEqual(_field(pure, 'build-backend'), 'setuptools.build_meta')
        self.assertNotIn('[tool.maturin]', pure)
        self.assertIn('[tool.setuptools]', pure)
        for name in ('name', 'version', 'description', 'readme', 'license'):
            self.assertEqual(_field(pure, name), _field(native, name), name)


if __name__ == '__main__':
    unittest.main()
