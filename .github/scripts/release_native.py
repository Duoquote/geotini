#!/usr/bin/env python3
"""The steps release-c.yml, release-sqlite.yml and release-duckdb.yml share.

    python .github/scripts/release_native.py version <name>
    python .github/scripts/release_native.py check [--glibc 2.17] [--macos 11.0] [--static-crt] <file>...
    python .github/scripts/release_native.py archive <dir>
    python .github/scripts/release_native.py notes <name> <version> <out>
    python .github/scripts/release_native.py sums <dir>

<name> is c, sqlite or duckdb, the folder under src/ and the tag prefix.

version: the version in src/<name>/Cargo.toml (for c also CMakeLists.txt and
the header), and whether this run is a dry run. A tag push is a release and
must be <name>-v<version>. A workflow_dispatch is a dry run unless its
dry_run input is false, and then it must run on that tag too. Any other
event (a branch push while testing the workflow) is a dry run. Writes
version, tag and dry_run to $GITHUB_OUTPUT.

check: what a binary needs from the system. On Linux the newest GLIBC_
symbol version a shared object imports, on macOS the minimum macOS each
file was built for (both must not be newer than given), on Windows the DLLs
a DLL imports, which must be Windows' own (and with --static-crt, no
VCRUNTIME140.dll or UCRT).

archive: <dir>.zip on Windows, <dir>.tar.gz elsewhere, with <dir> as the
top folder inside.

notes: the release notes, an install section and the CHANGELOG section of
<version>. Refuses a section still marked unreleased unless DRY_RUN=true.

sums: SHA256SUMS in <dir> for every archive there.
"""

import hashlib
import os
import re
import struct
import subprocess
import sys
import tarfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REPO = 'https://github.com/Duoquote/geotini'


def read(path):
    with open(os.path.join(ROOT, path), encoding='utf-8') as f:
        return f.read()


def output(**kv):
    lines = ''.join('%s=%s\n' % kv_ for kv_ in kv.items())
    sys.stdout.write(lines)
    if os.environ.get('GITHUB_OUTPUT'):
        with open(os.environ['GITHUB_OUTPUT'], 'a', encoding='utf-8') as f:
            f.write(lines)


def fail(msg):
    print('::error::' + msg)
    sys.exit(1)


# ---------------------------------------------------------------- version


def version(name):
    v = re.search(r'^version = "([^"]+)"', read('src/%s/Cargo.toml' % name), re.M).group(1)
    if name == 'c':
        cmake = re.search(r'project\(geotini VERSION (\S+)', read('src/c/CMakeLists.txt')).group(1)
        h = read('src/c/include/geotini.h')
        header = '.'.join(re.search(r'#define GEOTINI_VERSION_%s (\d+)' % p, h).group(1)
                          for p in ('MAJOR', 'MINOR', 'PATCH'))
        if not v == cmake == header:
            fail('versions differ: Cargo.toml %s, CMakeLists.txt %s, geotini.h %s' % (v, cmake, header))
    tag = '%s-v%s' % (name, v)

    event = os.environ.get('GITHUB_EVENT_NAME', '')
    ref_type = os.environ.get('GITHUB_REF_TYPE', '')
    ref_name = os.environ.get('GITHUB_REF_NAME', '')
    if event == 'workflow_dispatch':
        dry = os.environ.get('DRY_RUN_INPUT', 'true') != 'false'
    else:
        dry = not (event == 'push' and ref_type == 'tag')
    if ref_type == 'tag' and ref_name != tag:
        fail('tag %s does not match: src/%s has version %s, so the tag is %s' % (ref_name, name, v, tag))
    if not dry and ref_type != 'tag':
        fail('a release runs on its tag (%s), not on %s %s' % (tag, ref_type, ref_name))
    print('%s %s, %s' % (name, v, 'dry run' if dry else 'release'))
    output(version=v, tag=tag, dry_run='true' if dry else 'false')


# ---------------------------------------------------------------- check


def vtuple(s):
    return tuple(int(x) for x in s.split('.'))


def check_linux(path, glibc):
    out = subprocess.run(['objdump', '-T', path], check=True, capture_output=True, text=True).stdout
    found = sorted({m for m in re.findall(r'\bGLIBC_([0-9.]+)\b', out)}, key=vtuple)
    newest = found[-1] if found else None
    print('%s: GLIBC_ versions %s' % (path, ', '.join(found) or 'none'))
    needed = subprocess.run(['objdump', '-p', path], check=True, capture_output=True, text=True).stdout
    print('  NEEDED ' + ', '.join(re.findall(r'NEEDED\s+(\S+)', needed)))
    if newest and glibc and vtuple(newest) > vtuple(glibc):
        fail('%s needs GLIBC_%s, newer than %s' % (path, newest, glibc))


def check_macos(path, macos):
    archs = subprocess.run(['lipo', '-archs', path], capture_output=True, text=True).stdout.split()
    out = subprocess.run(['otool', '-l', path], check=True, capture_output=True, text=True).stdout
    found, cmd = [], None
    for line in out.splitlines():
        line = line.strip()
        if line.startswith('cmd '):
            cmd = line.split()[1]
        elif cmd == 'LC_BUILD_VERSION' and line.startswith('minos '):
            found.append(line.split()[1])
        elif cmd == 'LC_VERSION_MIN_MACOSX' and line.startswith('version '):
            found.append(line.split()[1])
    if not found:
        fail('%s: no minimum macOS version found' % path)
    found = sorted(set(found), key=vtuple)
    print('%s: %s, minimum macOS %s' % (path, ' '.join(archs) or '?', ', '.join(found)))
    if macos and vtuple(found[-1]) > vtuple(macos):
        fail('%s needs macOS %s, newer than %s' % (path, found[-1], macos))


# Windows' own DLLs. VCRUNTIME140.dll is the Visual C++ runtime, which
# isn't part of Windows but comes with most programs.
SYSTEM_DLLS = {'kernel32.dll', 'ntdll.dll', 'advapi32.dll', 'bcrypt.dll', 'bcryptprimitives.dll',
               'ws2_32.dll', 'userenv.dll', 'dbghelp.dll', 'ole32.dll', 'oleaut32.dll', 'shell32.dll',
               'user32.dll', 'secur32.dll', 'crypt32.dll', 'ucrtbase.dll'}
CRT_DLLS = {'vcruntime140.dll', 'vcruntime140_1.dll'}


def pe_imports(path):
    with open(path, 'rb') as f:
        data = f.read()
    pe = struct.unpack_from('<I', data, 0x3C)[0]
    if data[pe:pe + 4] != b'PE\0\0':
        fail('%s is not a PE file' % path)
    machine, nsec = struct.unpack_from('<HH', data, pe + 4)
    opt_size = struct.unpack_from('<H', data, pe + 20)[0]
    opt = pe + 24
    dirs = opt + (96 if struct.unpack_from('<H', data, opt)[0] == 0x10B else 112)
    sections = []
    for i in range(nsec):
        vsize, va, rawsize, rawptr = struct.unpack_from('<IIII', data, opt + opt_size + 40 * i + 8)
        sections.append((va, max(vsize, rawsize), rawptr))

    def offset(rva):
        for va, size, raw in sections:
            if va <= rva < va + size:
                return rva - va + raw
        fail('%s: RVA %#x is in no section' % (path, rva))

    def cstr(o):
        return data[o:data.index(b'\0', o)].decode('ascii')

    names = []
    # The import table (directory 1, 20-byte descriptors, name at +12) and
    # the delay-load table (directory 13, 32 bytes, name at +4).
    for index, size, at in ((1, 20, 12), (13, 32, 4)):
        rva = struct.unpack_from('<I', data, dirs + 8 * index)[0]
        if not rva:
            continue
        o = offset(rva)
        while True:
            name = struct.unpack_from('<I', data, o + at)[0]
            if not name:
                break
            names.append(cstr(offset(name)))
            o += size
    return {0x8664: 'x64', 0xAA64: 'arm64', 0x14C: 'x86'}.get(machine, hex(machine)), names


def check_windows(path, static_crt):
    machine, names = pe_imports(path)
    print('%s: %s, imports %s' % (path, machine, ', '.join(names)))
    for n in names:
        low = n.lower()
        crt = low in CRT_DLLS or low.startswith('api-ms-win-crt-')
        if static_crt and crt:
            fail('%s imports %s, but was meant to have the C runtime linked in' % (path, n))
        if not (crt or low in SYSTEM_DLLS or low.startswith('api-ms-win-')):
            fail('%s imports %s, which is not part of Windows' % (path, n))


def check(args):
    glibc = macos = None
    static_crt = False
    files = []
    it = iter(args)
    for a in it:
        if a == '--glibc':
            glibc = next(it)
        elif a == '--macos':
            macos = next(it)
        elif a == '--static-crt':
            static_crt = True
        else:
            files.append(a)
    for path in files:
        if sys.platform.startswith('linux'):
            check_linux(path, glibc)
        elif sys.platform == 'darwin':
            check_macos(path, macos)
        else:
            check_windows(path, static_crt)


# ---------------------------------------------------------------- archive


def archive(d):
    d = d.rstrip('/\\')
    base, top = os.path.dirname(d) or '.', os.path.basename(d)
    paths = []
    for dirpath, dirnames, filenames in os.walk(d):
        dirnames.sort()
        for n in sorted(filenames):
            full = os.path.join(dirpath, n)
            paths.append((full, os.path.relpath(full, base).replace(os.sep, '/')))
    if os.name == 'nt':
        out = d + '.zip'
        with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as z:
            for full, arc in paths:
                z.write(full, arc)
    else:
        out = d + '.tar.gz'

        def clean(info):
            info.uid = info.gid = 0
            info.uname = info.gname = ''
            return info

        with tarfile.open(out, 'w:gz', compresslevel=9) as t:
            t.add(d, top, recursive=False, filter=clean)
            for full, arc in paths:
                t.add(full, arc, filter=clean)
    for full, arc in paths:
        print('%10d  %s' % (os.path.getsize(full), arc))
    print('%s: %d bytes' % (out, os.path.getsize(out)))


# ---------------------------------------------------------------- notes

INSTALL = {
    'c': '''\
## Install

Each archive is what `cmake --install` puts in a prefix: `include/geotini.h`, the shared and the static library, `lib/pkgconfig/geotini.pc`, the CMake package in `lib/cmake/geotini`, `LICENSE` and `README.md`. On Windows `geotini.dll` is in `bin/`, with its import library `lib/geotini.dll.lib` and the static `lib/geotini.lib`. Unpack it anywhere and point your build at it:

```sh
tar xzf libgeotini-{v}-linux-x86_64.tar.gz
cmake -S . -B build -DCMAKE_PREFIX_PATH=$PWD/libgeotini-{v}-linux-x86_64
# or
export PKG_CONFIG_PATH=$PWD/libgeotini-{v}-linux-x86_64/lib/pkgconfig
cc -std=c99 main.c $(pkg-config --cflags --libs geotini)
```

```cmake
find_package(geotini {mm} CONFIG REQUIRED)
target_link_libraries(myapp PRIVATE geotini::geotini)   # or geotini::static
```

The Linux libraries need glibc 2.17 or newer, which RHEL 7 and every current distribution have. The macOS ones need macOS 10.13 on Intel and 11 on Apple silicon. On Windows, build your code with the DLL C runtime (`/MD`), and `geotini.dll` needs the Visual C++ runtime (`VCRUNTIME140.dll`), which most Windows machines already have.
''',
    'sqlite': '''\
## Install

Download the archive for your platform and unpack it. It has the extension, `geotini.so`, `geotini.dylib` or `geotini.dll`, with `LICENSE` and `README.md`. Then load it without the file extension, so the same line works everywhere:

```sh
tar xzf geotini-sqlite-{v}-linux-x86_64.tar.gz
cd geotini-sqlite-{v}-linux-x86_64
sqlite3
```

```sql
.load ./geotini
SELECT geotini_version();
```

From Python, `db.enable_load_extension(True)` and then `db.load_extension('./geotini')`. It loads into SQLite 3.8.3 and newer. The Linux builds need glibc 2.17 or newer, the macOS ones macOS 10.13 on Intel and 11 on Apple silicon. The Windows DLLs have the C runtime linked in, so they need nothing besides Windows.
''',
    'duckdb': '''\
## Install

These builds are for DuckDB {duckdb} and load into that release only. The asset names carry DuckDB's version and platform name, `geotini-duckdb-{v}-duckdb{duckdb}-<platform>`, where `<platform>` is what `PRAGMA platform` says. Each archive has `geotini.duckdb_extension` with `LICENSE` and `README.md`.

The extension isn't signed, so DuckDB loads it only with unsigned extensions allowed:

```sh
tar xzf geotini-duckdb-{v}-duckdb{duckdb}-linux_amd64.tar.gz
cd geotini-duckdb-{v}-duckdb{duckdb}-linux_amd64
duckdb -unsigned -c "LOAD './geotini.duckdb_extension'; SELECT geotini_version();"
```

```python
import duckdb

con = duckdb.connect(config={{'allow_unsigned_extensions': 'true'}})
con.execute("LOAD './geotini.duckdb_extension'")
```

The Linux builds need glibc 2.17 or newer, the macOS ones macOS 10.13 on Intel and 11 on Apple silicon. The Windows DLLs have the C runtime linked in.
''',
}

COMMON = '''
On macOS, a file downloaded with a browser is quarantined. If it won't load, `xattr -d com.apple.quarantine <file>` clears that.

`SHA256SUMS` has the checksum of every archive: `sha256sum -c --ignore-missing SHA256SUMS`.

'''


def notes(name, v, out):
    text = read('src/%s/CHANGELOG.md' % name)
    m = re.search(r'^## %s(?: \(([^)]*)\))?\s*$' % re.escape(v), text, re.M)
    if not m:
        fail('src/%s/CHANGELOG.md has no section for %s' % (name, v))
    if (m.group(1) or '').strip().lower() == 'unreleased' and os.environ.get('DRY_RUN') != 'true':
        fail('src/%s/CHANGELOG.md still says %s is unreleased: give it the date' % (name, v))
    rest = text[m.end():]
    nxt = re.search(r'^## ', rest, re.M)
    section = (rest[:nxt.start()] if nxt else rest).strip()
    duckdb = None
    if name == 'duckdb':
        duckdb = re.search(r"^DUCKDB_VERSION = 'v([^']+)'", read('src/duckdb/scripts/build.py'), re.M).group(1)
    install = INSTALL[name].format(v=v, mm='.'.join(v.split('.')[:2]), duckdb=duckdb)
    body = install + COMMON + '## Changes\n\n' + section + '\n'
    with open(out, 'w', encoding='utf-8', newline='\n') as f:
        f.write(body)
    print(body)


# ---------------------------------------------------------------- sums


def sums(d):
    names = sorted(n for n in os.listdir(d) if n.endswith(('.tar.gz', '.zip')))
    if not names:
        fail('no archives in ' + d)
    lines = []
    for n in names:
        h = hashlib.sha256()
        with open(os.path.join(d, n), 'rb') as f:
            for chunk in iter(lambda: f.read(1 << 20), b''):
                h.update(chunk)
        lines.append('%s  %s\n' % (h.hexdigest(), n))
    with open(os.path.join(d, 'SHA256SUMS'), 'w', encoding='ascii', newline='\n') as f:
        f.writelines(lines)
    sys.stdout.writelines(lines)


def main():
    cmd, args = sys.argv[1], sys.argv[2:]
    if cmd == 'version':
        version(args[0])
    elif cmd == 'check':
        check(args)
    elif cmd == 'archive':
        archive(args[0])
    elif cmd == 'notes':
        notes(*args)
    elif cmd == 'sums':
        sums(args[0])
    else:
        sys.exit(__doc__)


if __name__ == '__main__':
    main()
