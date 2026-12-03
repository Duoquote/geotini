"""Build the pure-Python wheel (py3-none-any) and the sdist, with no Rust.

    python build_pure.py [--outdir dist]

Run from src/python on Python 3.11 or newer, with the `build` package
installed. pyproject.toml is set up for maturin, which builds the platform
wheels with the compiled geotini._native. This script copies the package to
a temporary folder with a setuptools version of the same pyproject.toml: the
same name, version and metadata, but requires-python ">=3.1" and no
[tool.maturin]. pip uses that wheel on Python 3.1 to 3.8 and on platforms
without a compiled wheel; the sdist builds the same pure package, so it
needs no Rust toolchain either.

The sdist also gets a setup.py with the same metadata, for the tools that
can't read pyproject.toml's [project] table. setuptools 77, the first to
read `license = "MIT"`, needs Python 3.9; setuptools 61 to 76 read [project]
but refuse that license, and setuptools before 61 doesn't read [project] at
all. So the sdist's build requirement leaves out 61 to 76: Python 3.9 and
newer get the newest setuptools and pyproject.toml, 3.8 and older get
setuptools 60 or older and setup.py. pip before 10 (the newest on Python 3.1
is 6.0.8, on 3.2 7.1.2) doesn't read pyproject.toml and runs setup.py with
whatever setuptools is installed.
"""

import glob
import os
import pprint
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))

# The oldest Python the pure package runs and is tested on.
REQUIRES_PYTHON = '>=3.1'

# One setuptools requirement without a marker, not ">=77" for 3.9 and up
# and "<61" below: pip 10, the newest on Python 3.3, looks up every build
# requirement without reading its marker, and finds no setuptools 77 there.
# Two requirements for setuptools would also stop pip 19, the newest on 3.4,
# with "Double requirement given".
BUILD_REQUIRES = [
    'setuptools ' + ','.join('!=%d.*' % v for v in range(61, 77)),
    "wheel; python_version < '3.9'",
]

SETUP_PY = '''\
# Written by build_pure.py from pyproject.toml, with the same metadata, for
# the tools that don't read its [project] table: pip before 10, and
# setuptools before 61, which builds this on Python 3.8 and older.
import os

try:
    import setuptools
    from setuptools import setup
except ImportError:  # a bare Python 3.1, with no setuptools
    setuptools = None
    from distutils.core import setup

META = %s


def _major(version):
    try:
        return int(version.split('.')[0])
    except ValueError:
        return 0


if setuptools is not None and _major(setuptools.__version__) >= 61:
    # setuptools reads the [project] table itself.
    setup()
else:
    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'README.md'), encoding='utf-8') as fh:
        long_description = fh.read()
    setup(long_description=long_description, long_description_content_type='text/markdown', **META)
'''


def pure_pyproject(text):
    """pyproject.toml for setuptools, from the maturin one."""
    requires = 'requires = [\n%s]' % ''.join('    "%s",\n' % r for r in BUILD_REQUIRES)
    out, n = re.subn(r'(?m)^requires = \["maturin[^\n]*\nbuild-backend = "maturin"$',
                     requires + '\nbuild-backend = "setuptools.build_meta"', text)
    if n != 1:
        raise SystemExit('build_pure.py: no maturin [build-system] in pyproject.toml')
    out, n = re.subn(r'(?m)^requires-python = "[^"]*"$', 'requires-python = "%s"' % REQUIRES_PYTHON, out)
    if n != 1:
        raise SystemExit('build_pure.py: no requires-python line in pyproject.toml')
    out, n = re.subn(r'(?ms)^\[tool\.maturin\]\n.*?(?=^\[)', '', out)
    if n != 1:
        raise SystemExit('build_pure.py: no [tool.maturin] table in pyproject.toml')
    return '# Written by build_pure.py from the maturin pyproject.toml: the pure-Python build.\n' + out


def setup_meta(pyproject):
    """The keyword arguments setup.py gives setuptools, from the pure pyproject.toml."""
    import tomllib  # Python 3.11 and newer, like the rest of the build

    data = tomllib.loads(pyproject)
    project = data['project']
    setuptools_cfg = data['tool']['setuptools']
    urls = project.get('urls', {})
    author = project['authors'][0]
    return {
        'name': project['name'],
        'version': project['version'],
        'description': project['description'],
        'license': project['license'],
        'author': author['name'],
        'url': urls.get('Homepage'),
        'project_urls': urls,
        'keywords': project['keywords'],
        'classifiers': project['classifiers'],
        'python_requires': project['requires-python'],
        'packages': setuptools_cfg['packages'],
        'package_data': setuptools_cfg['package-data'],
        'extras_require': project.get('optional-dependencies', {}),
    }


def setup_py(pyproject):
    """setup.py for the sdist, from the pure pyproject.toml."""
    return SETUP_PY % pprint.pformat(setup_meta(pyproject), width=100)


def main():
    import argparse  # here, so the tests can load this file on Python 3.1

    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--outdir', default=os.path.join(HERE, 'dist'))
    args = ap.parse_args()
    outdir = os.path.abspath(args.outdir)
    with open(os.path.join(HERE, 'pyproject.toml'), encoding='utf-8') as fh:
        pyproject = pure_pyproject(fh.read())
    tmp = tempfile.mkdtemp(prefix='geotini-pure-')
    try:
        shutil.copytree(os.path.join(HERE, 'geotini'), os.path.join(tmp, 'geotini'),
                        ignore=shutil.ignore_patterns('__pycache__', '_native*'))
        for name in ('README.md', 'LICENSE'):
            shutil.copy(os.path.join(HERE, name), tmp)
        with open(os.path.join(tmp, 'pyproject.toml'), 'w', encoding='utf-8') as fh:
            fh.write(pyproject)
        with open(os.path.join(tmp, 'setup.py'), 'w', encoding='utf-8') as fh:
            fh.write(setup_py(pyproject))
        before = set(glob.glob(os.path.join(outdir, '*')))
        subprocess.check_call([sys.executable, '-m', 'build', '--outdir', outdir, tmp])
        built = sorted(set(glob.glob(os.path.join(outdir, '*'))) - before) or sorted(before)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    wheels = [p for p in built if p.endswith('-py3-none-any.whl')]
    if not wheels or not any(p.endswith('.tar.gz') for p in built):
        raise SystemExit('build_pure.py: expected a py3-none-any wheel and an sdist, got %s' % built)
    for w in wheels:
        names = zipfile.ZipFile(w).namelist()
        if any('_native' in n for n in names):
            raise SystemExit('build_pure.py: %s holds a compiled module' % w)
    for p in built:
        print(p)


if __name__ == '__main__':
    main()
