"""Build the C extension wheel: geotini with geotini._native compiled from
cext/_native.c over libgeotini (src/c), for CPython 3.3 and newer.

    python build_cext.py [--outdir dist]    a cp33-abi3 wheel for this platform
    python build_cext.py --inplace          the module into geotini/, to test from here
    python build_cext.py --stage DIR        only write the project, for cibuildwheel
    python build_cext.py --old-windows W..  the cp33 and cp34 copies of Windows wheels

Run from src/python on Python 3.11 or newer, with Rust and a C compiler (and
`pip install build` for a wheel). pyproject.toml is maturin's, for the PyO3
wheels of CPython 3.9 and newer. This script stages a setuptools project in
a temporary folder (or DIR): the package, cext/setup.py and _native.c,
src/c and src/rust for libgeotini, and the same pyproject.toml rewritten
for setuptools the way build_pure.py does it, so every wheel carries the
same metadata.

The wheel is tagged cp33-abi3, so pip on CPython 3.3 to 3.8 takes it where
the platform tag fits, and on 3.9 and newer the PyO3 wheel (cp39-abi3) ranks
higher. README.md, "Old Pythons", says which Python and pip get which.
"""

import glob
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, '..', '..')

# The wheel's Requires-Python: the oldest CPython the module loads on.
REQUIRES_PYTHON = '>=3.3'
BUILD_REQUIRES = ['setuptools>=77']


def _build_pure():
    """build_pure.py's functions, which turn the maturin pyproject.toml into a setuptools one."""
    path = os.path.join(HERE, 'build_pure.py')
    mod = {'__name__': 'build_pure', '__file__': path}
    with open(path, encoding='utf-8') as fh:
        exec(compile(fh.read(), path, 'exec'), mod)
    return mod


def cext_pyproject(text):
    """pyproject.toml for the staged C build, from the maturin one."""
    out = _build_pure()['pure_pyproject'](text)
    requires = 'requires = [%s]' % ', '.join('"%s"' % r for r in BUILD_REQUIRES)
    out, n = re.subn(r'(?ms)^requires = \[\n.*?^\]$', requires, out, count=1)
    if n != 1:
        raise SystemExit('build_cext.py: no build requirements to replace')
    out, n = re.subn(r'(?m)^requires-python = "[^"]*"$', 'requires-python = "%s"' % REQUIRES_PYTHON, out)
    if n != 1:
        raise SystemExit('build_cext.py: no requires-python line')
    out = out.replace('Written by build_pure.py from the maturin pyproject.toml: the pure-Python build.',
                      'Written by build_cext.py from the maturin pyproject.toml: the C extension build.')
    return out


def stage(dest):
    """Writes the setuptools project to dest."""
    ignore = shutil.ignore_patterns('__pycache__', '_native*', 'target', 'build', '*.pyc')
    shutil.copytree(os.path.join(HERE, 'geotini'), os.path.join(dest, 'geotini'), ignore=ignore)
    os.makedirs(os.path.join(dest, 'cext'))
    shutil.copy(os.path.join(HERE, 'cext', '_native.c'), os.path.join(dest, 'cext'))
    shutil.copy(os.path.join(HERE, 'cext', 'setup.py'), dest)
    for name in ('README.md', 'LICENSE'):
        shutil.copy(os.path.join(HERE, name), dest)
    # The Rust crate whole (its manifest names its benches), libgeotini
    # without its C tests.
    for name, skip in (('c', ('target', 'build', 'tests', '.*')), ('rust', ('target', 'fuzz', '.*'))):
        shutil.copytree(os.path.join(ROOT, 'src', name), os.path.join(dest, 'libgeotini', name),
                        ignore=shutil.ignore_patterns(*skip))
    with open(os.path.join(HERE, 'pyproject.toml'), encoding='utf-8') as fh:
        text = cext_pyproject(fh.read())
    with open(os.path.join(dest, 'pyproject.toml'), 'w', encoding='utf-8') as fh:
        fh.write(text)


def retag(path, python_tag, abi_tag):
    """A copy of a wheel with another python and ABI tag, next to it.

    For Windows: pip before 20.0 never takes an abi3 wheel there (it looked
    for abi3 in the extension suffixes, and Windows has only .pyd), and the
    newest pip for Python 3.3 is 10.0.1, for 3.4 19.1.1. pip 8.0 and newer
    take cp33-cp33m and cp34-cp34m wheels there, and the module in the
    cp33-abi3 wheel loads on both, so the same files go out again with
    those tags.
    """
    import base64
    import hashlib

    folder, name = os.path.split(path)
    m = re.match(r'^(.+?-.+?)-cp33-abi3-(.+)\.whl$', name)
    if not m:
        raise SystemExit('build_cext.py: %s is not a cp33-abi3 wheel' % name)
    new = os.path.join(folder, '%s-%s-%s-%s.whl' % (m.group(1), python_tag, abi_tag, m.group(2)))
    tag = '%s-%s-%s' % (python_tag, abi_tag, m.group(2))
    with zipfile.ZipFile(path) as src, zipfile.ZipFile(new, 'w', zipfile.ZIP_DEFLATED) as dst:
        infos = src.infolist()
        wheel_name = next(i.filename for i in infos if i.filename.endswith('.dist-info/WHEEL'))
        record_name = next(i.filename for i in infos if i.filename.endswith('.dist-info/RECORD'))
        wheel = src.read(wheel_name).decode('utf-8')
        wheel = re.sub(r'(?m)^Tag: .*\n', '', wheel).rstrip('\n') + '\nTag: %s\n' % tag
        wheel = wheel.encode('utf-8')
        digest = base64.urlsafe_b64encode(hashlib.sha256(wheel).digest()).rstrip(b'=').decode('ascii')
        record = []
        for line in src.read(record_name).decode('utf-8').splitlines():
            if line.startswith(wheel_name + ','):
                line = '%s,sha256=%s,%d' % (wheel_name, digest, len(wheel))
            record.append(line)
        for info in infos:
            if info.filename == wheel_name:
                dst.writestr(info, wheel)
            elif info.filename == record_name:
                dst.writestr(info, ('\n'.join(record) + '\n').encode('utf-8'))
            else:
                dst.writestr(info, src.read(info.filename))
    return new


def old_windows(path):
    """The cp33-cp33m and cp34-cp34m copies of a Windows cp33-abi3 wheel."""
    return [retag(path, 'cp%d' % v, 'cp%dm' % v) for v in (33, 34)]


def check_wheel(path):
    names = zipfile.ZipFile(path).namelist()
    if '-cp33-abi3-' not in os.path.basename(path):
        raise SystemExit('build_cext.py: %s is not a cp33-abi3 wheel' % path)
    if not any(re.match(r'geotini/_native(\.abi3)?\.(so|pyd)$', n) for n in names):
        raise SystemExit('build_cext.py: %s has no compiled module' % path)


def main():
    import argparse

    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--outdir', default=os.path.join(HERE, 'dist'))
    ap.add_argument('--stage', metavar='DIR', help='only write the project to DIR')
    ap.add_argument('--inplace', action='store_true', help='build geotini/_native into the source tree')
    ap.add_argument('--old-windows', nargs='+', metavar='WHEEL',
                    help='write the cp33 and cp34 copies of these Windows cp33-abi3 wheels')
    args = ap.parse_args()
    if args.old_windows:
        for w in args.old_windows:
            check_wheel(w)
            for new in old_windows(w):
                print(new)
        return
    if args.stage:
        stage(os.path.abspath(args.stage))
        print(os.path.abspath(args.stage))
        return
    tmp = tempfile.mkdtemp(prefix='geotini-cext-')
    try:
        stage(tmp)
        env = dict(os.environ)
        # Reuse one cargo build between runs from this tree.
        env.setdefault('GEOTINI_CARGO_TARGET_DIR', os.path.join(HERE, 'build', 'cargo'))
        if args.inplace:
            subprocess.check_call([sys.executable, 'setup.py', '-q', 'build_ext', '--inplace'], cwd=tmp, env=env)
            for old in glob.glob(os.path.join(HERE, 'geotini', '_native*')):
                os.remove(old)
            for built in glob.glob(os.path.join(tmp, 'geotini', '_native*')):
                shutil.copy(built, os.path.join(HERE, 'geotini'))
                print(os.path.join(HERE, 'geotini', os.path.basename(built)))
            return
        outdir = os.path.abspath(args.outdir)
        before = set(glob.glob(os.path.join(outdir, '*.whl')))
        subprocess.check_call([sys.executable, '-m', 'build', '--wheel', '--outdir', outdir, tmp], env=env)
        built = sorted(set(glob.glob(os.path.join(outdir, '*.whl'))) - before)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    if not built:
        raise SystemExit('build_cext.py: no wheel built')
    for w in built:
        check_wheel(w)
        print(w)
        if w.endswith(('-win_amd64.whl', '-win32.whl')):
            for new in old_windows(w):
                print(new)


if __name__ == '__main__':
    main()
