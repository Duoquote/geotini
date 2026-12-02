"""Build the pure-Python wheel (py3-none-any) and the sdist, with no Rust.

    python build_pure.py [--outdir dist]

Run from src/python, with the `build` package installed. pyproject.toml is
set up for maturin, which builds the platform wheels with the compiled
geotini._native. This script copies the package to a temporary folder with a
setuptools version of the same pyproject.toml: the same name, version and
metadata, but requires-python ">=3.6" and no [tool.maturin]. pip uses that
wheel on Python 3.6 to 3.8 and on platforms without a compiled wheel; the
sdist builds the same pure package, so it needs no Rust toolchain either.

setuptools 77 needs Python 3.9 or newer to build, but the wheel it builds
installs on 3.6.
"""

import argparse
import glob
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))


def pure_pyproject(text):
    """pyproject.toml for setuptools, from the maturin one."""
    out, n = re.subn(r'(?m)^requires = \["maturin[^\n]*\nbuild-backend = "maturin"$',
                     'requires = ["setuptools>=77"]\nbuild-backend = "setuptools.build_meta"', text)
    if n != 1:
        raise SystemExit('build_pure.py: no maturin [build-system] in pyproject.toml')
    out, n = re.subn(r'(?m)^requires-python = "[^"]*"$', 'requires-python = ">=3.6"', out)
    if n != 1:
        raise SystemExit('build_pure.py: no requires-python line in pyproject.toml')
    out, n = re.subn(r'(?ms)^\[tool\.maturin\]\n.*?(?=^\[)', '', out)
    if n != 1:
        raise SystemExit('build_pure.py: no [tool.maturin] table in pyproject.toml')
    return '# Written by build_pure.py from the maturin pyproject.toml: the pure-Python build.\n' + out


def main():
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
