# The C extension build of geotini: the package plus geotini._native from
# _native.c, with libgeotini (src/c) linked in statically.
#
# Don't run this from src/python/cext: build_cext.py copies it into a staged
# project next to the package, the libgeotini and Rust sources, and a
# setuptools pyproject.toml with the package's metadata, and builds that.
# The layout of the staged project:
#
#   pyproject.toml  setup.py  README.md  LICENSE
#   geotini/                  the package
#   cext/_native.c            the extension
#   libgeotini/c, libgeotini/rust   src/c and src/rust
#
# build_ext runs cargo for libgeotini's static library first. The extension
# uses CPython's stable ABI from 3.3 (Py_LIMITED_API), so the wheel is
# tagged cp33-abi3 and one build serves every version.
#
# Environment:
#   GEOTINI_C_DIR             libgeotini's sources (default libgeotini/c)
#   GEOTINI_CARGO_TARGET_DIR  cargo's target folder (default build/cargo)
#   GEOTINI_RUST_TARGET       a Rust target triple (default: the host, or
#                             i686-pc-windows-msvc for a 32-bit Windows Python)
import os
import platform
import re
import struct
import subprocess
import sys
import sysconfig

from setuptools import Extension, setup
from setuptools.command.build_ext import build_ext

HERE = os.path.dirname(os.path.abspath(__file__))

# The oldest CPython the extension loads on, as Py_LIMITED_API and as the
# wheel's tag. _native.c calls only functions of the 3.2 stable ABI, but
# 3.2 itself can't load it on Linux and macOS (_native.c says why).
LIMITED_API = 0x03030000
ABI_TAG = 'cp33'


def _version():
    with open(os.path.join(HERE, 'pyproject.toml'), encoding='utf-8') as fh:
        return re.search(r'(?m)^version = "([^"]+)"$', fh.read()).group(1)


def _rust_target():
    t = os.environ.get('GEOTINI_RUST_TARGET')
    if t:
        return t
    if sys.platform == 'win32' and struct.calcsize('P') == 4:
        return 'i686-pc-windows-msvc'
    return None


class BuildExt(build_ext):
    """build_ext that builds libgeotini's static library with cargo first."""

    def build_extensions(self):
        c_dir = os.path.abspath(os.environ.get('GEOTINI_C_DIR') or os.path.join(HERE, 'libgeotini', 'c'))
        target_dir = os.path.abspath(os.environ.get('GEOTINI_CARGO_TARGET_DIR') or os.path.join(HERE, 'build', 'cargo'))
        target = _rust_target()
        msvc = self.compiler.compiler_type == 'msvc'
        cmd = ['cargo', 'build', '--release', '--locked', '--lib', '--manifest-path', os.path.join(c_dir, 'Cargo.toml'),
               '--target-dir', target_dir]
        if target:
            cmd += ['--target', target]
        env = dict(os.environ)
        if msvc:
            # The static C runtime, in Rust and in the extension (/MT below):
            # the module then needs no vcruntime140.dll, which Python 3.4 and
            # older don't ship, and no particular version of it.
            env['RUSTFLAGS'] = (env.get('RUSTFLAGS', '') + ' -C target-feature=+crt-static').strip()
        if sys.platform == 'darwin':
            # Rust's oldest macOS is 10.12 on x86_64 and 11.0 on arm64.
            default = '11.0' if platform.machine() == 'arm64' else '10.12'
            env.setdefault('MACOSX_DEPLOYMENT_TARGET', default)
        print(' '.join(cmd))
        subprocess.check_call(cmd, env=env)
        out = os.path.join(target_dir, target, 'release') if target else os.path.join(target_dir, 'release')

        for ext in self.extensions:
            ext.include_dirs.append(os.path.join(c_dir, 'include'))
            if msvc:
                ext.extra_objects.append(os.path.join(out, 'geotini.lib'))
                # What `cargo rustc -- --print native-static-libs` lists for
                # the static library on Windows.
                ext.libraries += ['kernel32', 'ntdll', 'userenv', 'ws2_32', 'dbghelp', 'synchronization']
            else:
                ext.extra_objects.append(os.path.join(out, 'libgeotini.a'))
                ext.extra_compile_args += ['-std=c99', '-ffp-contract=off', '-fvisibility=hidden']
                # Export only PyInit__native, so another Rust-built module in
                # the same process can't bind to this one's copy of Rust's
                # standard library, and leave out the symbols and debug
                # information (on Linux x86_64 that takes the module from
                # 2.55 MB to 0.61 MB).
                if sys.platform == 'darwin':
                    ext.extra_link_args += ['-Wl,-exported_symbol,_PyInit__native', '-Wl,-dead_strip', '-Wl,-S']
                else:
                    ext.libraries += ['pthread', 'dl', 'm', 'rt', 'util']
                    ext.extra_link_args += ['-Wl,--exclude-libs,ALL', '-Wl,--gc-sections', '-Wl,--strip-all']
                    if 'musl' in (sysconfig.get_config_var('HOST_GNU_TYPE') or sysconfig.get_config_var('SOABI') or ''):
                        # libgcc's unwinder linked in, not libgcc_s.so.1:
                        # auditwheel would bundle the musllinux image's copy,
                        # which has RELR relocations, and musl before 1.2.4
                        # (Alpine 3.15 and older) crashes loading it.
                        ext.extra_link_args.append('-static-libgcc')
        if msvc:
            if not self.compiler.initialized:
                self.compiler.initialize()
            for name in ('compile_options', 'compile_options_debug'):
                opts = getattr(self.compiler, name, None)
                if opts is not None:
                    setattr(self.compiler, name, [{'/MD': '/MT', '/MDd': '/MTd'}.get(o, o) for o in opts])
        build_ext.build_extensions(self)


setup(
    ext_modules=[Extension(
        'geotini._native',
        sources=[os.path.join('cext', '_native.c')],
        define_macros=[('Py_LIMITED_API', '0x%08X' % LIMITED_API),
                       ('GEOTINI_PY_VERSION', '"%s"' % _version())],
        py_limited_api=True,
    )],
    cmdclass={'build_ext': BuildExt},
    options={'bdist_wheel': {'py_limited_api': ABI_TAG}},
)
