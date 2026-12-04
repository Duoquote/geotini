"""The compiled module doesn't leak: many calls through every entry point,
successes and errors alike, and the memory in use must stay flat.

Two measures. tracemalloc counts what Python allocates, so a reference
never dropped (a float, a list, an exception) shows up there; it needs
Python 3.4. The process's resident memory catches what the C or Rust side
allocates and doesn't free; it's read where that's cheap: /proc on Linux,
GetProcessMemoryInfo on Windows. Skipped without the compiled module.
"""

import array
import gc
import os
import sys
import unittest

import geotini
from geotini import _pure

try:
    from collections.abc import Mapping
except ImportError:  # Python 3.2
    from collections import Mapping

try:
    from geotini import _native
except ImportError:  # pragma: no cover - the pure-only runs
    _native = None

try:
    import tracemalloc
except ImportError:  # Python 3.3 and older
    tracemalloc = None


def rss():
    """Resident memory in bytes, or None where it isn't cheap to read."""
    if sys.platform.startswith('linux'):
        try:
            with open('/proc/self/statm') as fh:
                return int(fh.read().split()[1]) * os.sysconf('SC_PAGE_SIZE')
        except (OSError, ValueError, IndexError):
            return None
    if sys.platform == 'win32':
        try:
            import ctypes
            from ctypes import wintypes

            class Counters(ctypes.Structure):
                _fields_ = [('cb', wintypes.DWORD), ('PageFaultCount', wintypes.DWORD)] + [
                    (n, ctypes.c_size_t) for n in ('PeakWorkingSetSize', 'WorkingSetSize', 'QuotaPeakPagedPoolUsage',
                                                   'QuotaPagedPoolUsage', 'QuotaPeakNonPagedPoolUsage',
                                                   'QuotaNonPagedPoolUsage', 'PagefileUsage', 'PeakPagefileUsage')]
            c = Counters()
            c.cb = ctypes.sizeof(c)
            k32 = ctypes.WinDLL('kernel32')
            proc = k32.GetCurrentProcess
            proc.restype = wintypes.HANDLE
            get = getattr(k32, 'K32GetProcessMemoryInfo')
            get.argtypes = [wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD]
            if get(proc(), ctypes.byref(c), c.cb):
                return c.PagefileUsage  # private bytes: what the process allocated
        except (ImportError, AttributeError, OSError, ValueError):
            return None
    return None


LINE = [[52.5 + i * 1e-4, 13.4 + (i % 7) * 1e-4] for i in range(700)]
GEOMS = [
    {'type': 'Point', 'coordinates': [13.4, 52.5]},
    {'type': 'Point', 'coordinates': []},
    {'type': 'LineString', 'coordinates': [[b, a] for a, b in LINE]},
    {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.2, 0.2], [0.4, 0.2], [0.2, 0.4], [0.2, 0.2]]]},
    {'type': 'MultiPolygon', 'coordinates': [[[[0, 0], [1, 0], [1, 1], [0, 0]]], []]},
    {'type': 'MultiLineString', 'coordinates': [[[1, 2, 3], [4, 5, 6]], []]},
    {'type': 'GeometryCollection', 'geometries': [
        {'type': 'Point', 'coordinates': [1, 2]},
        {'type': 'GeometryCollection', 'geometries': [{'type': 'LineString', 'coordinates': [[1, 2], [3, 4]]}]}]},
]
BAD = [
    None, {}, {'type': 'Point', 'coordinates': [1, 'x']}, {'type': 'LineString', 'coordinates': [[1, 2], [1, 2, 3]]},
    {'type': 'Point', 'coordinates': [float('nan'), 0]}, {'type': 'Point', 'coordinates': [2 ** 60, 0]},
    {'type': 'GeometryCollection', 'geometries': [{'type': 'Point', 'coordinates': [1, 2]}, None]},
    {'type': 'LineString', 'coordinates': [(1, 2), {'a': 1}]},
]


class Seq(object):
    def __init__(self, *v):
        self.v = v

    def __len__(self):
        return len(self.v)

    def __getitem__(self, i):
        return self.v[i]


class Target(Mapping):
    """canonical()'s to as a mapping that isn't a dict."""

    def __init__(self, d):
        self.d = d

    def __getitem__(self, k):
        return self.d[k]

    def __iter__(self):
        return iter(self.d)

    def __len__(self):
        return len(self.d)


TARGET = Target({'precision': 4, 'checksum': 'short'})
TARGET_BAD = Target({'precision': 4, 'tolerance': 1})
# A Z value no target with z_precision 15 can hold.
BIG = _pure.encode({'type': 'Point', 'coordinates': [1, 2, 1e9]}, z_precision=0)
BIG_VALUE = _pure.to_value(BIG)


def one_round(strings, line_string):
    for g in GEOMS:
        s = _native.encode(g, precision=6, checksum=True)
        _native.decode(s)
    for g in BAD:
        try:
            _native.encode(g)
        except (TypeError, ValueError):
            pass
    _native.encode({'type': 'LineString', 'coordinates': [Seq(13.4, 52.5), Seq(13.5, 52.6)]})
    try:
        _native.encode({'type': 'LineString', 'coordinates': [Seq(13.4, 52.5), [1, 2, 3]]})
    except TypeError:
        pass
    _native.encode_line(LINE)
    _native.decode_line(line_string)
    for s in strings:
        try:
            _native.decode(s)
        except geotini.GeotiniError:
            pass
        try:
            _native.decode_line(s)
        except geotini.GeotiniError:
            pass
    try:
        _native.encode(GEOMS[0], precision=99)
    except ValueError:
        pass
    # The decoder options, canonical() with and without a target, and every
    # kind of refusal they add.
    s = _native.encode(GEOMS[3], checksum='short', favor='size')
    _native.decode(s, checksum='short', max_length=1000, max_positions=float('inf'))
    _native.canonical(s)
    _native.canonical(s, to=7, checksum=True)
    _native.canonical(s, to={'precision': 6, 'checksum': True, 'favor': 'size'})
    _native.canonical(s, to=TARGET)
    _native.decode_ragged([s, s], checksum=True, max_positions=100)
    for kw in ({'checksum': True, 'to': 3}, {'max_positions': 2}, {'max_length': 3}, {'max_length': -1},
               {'checksum': 'yes'}, {'max_positions': 5.0}, {'to': 16}, {'to': {'favor': 'speed'}},
               {'to': {'bogus': 1}}, {'to': TARGET_BAD}, {'to': {'precision': 15, 'z_precision': 15}}):
        for fn in (_native.canonical, _native.decode, _native.decode_line):
            if 'to' in kw and fn is not _native.canonical:
                continue
            try:
                fn(BIG if isinstance(kw.get('to'), dict) and 'z_precision' in kw['to'] else line_string, **kw)
            except ValueError:
                pass
    for t in strings[:3]:
        try:
            _native.canonical(t, to=5)
        except geotini.GeotiniError:
            pass
    try:
        _native.encode(GEOMS[0], checksum=1)
    except ValueError:
        pass
    try:
        _native.decode(b'x')
    except TypeError:
        pass
    coords = array.array('d', [0, 0, 1, 1, 2, 2, 3, 3])
    out = _native.encode_ragged('LineString', coords, [array.array('q', [0, 2, 4])])
    _native.decode_ragged(out)
    try:
        _native.decode_ragged(out + ['DZqSC6hP'])
    except geotini.GeotiniError:
        pass
    try:
        _native.encode_ragged('LineString', coords, [array.array('q', [0, 9])])
    except ValueError:
        pass
    if HAS_VALUES:
        value_round(strings, out)


HAS_VALUES = _native is not None and hasattr(_native, 'to_value')
VALUES_BAD = [b'', b'\x00\x00', b'\xe0\x00', b'\xff' * 9, bytes(range(40))]


def value_round(strings, ragged):
    """The binary form: every function, with successes, refusals and bad input."""
    for g in GEOMS:
        v = _native.encode_value(g, precision=6, checksum=True)
        _native.decode_value(v)
        _native.decode_value(bytearray(v), checksum=True, max_positions=10 ** 6)
        _native.from_value(memoryview(v))
        _native.canonical_value(v)
        _native.canonical_value(v, to=TARGET)
        _native.to_value(_native.from_value(v))
    for g in BAD:
        try:
            _native.encode_value(g)
        except (TypeError, ValueError):
            pass
    lv = _native.encode_line_value(LINE)
    _native.decode_line_value(lv)
    _native.encode_line_value(LINE, checksum='short', favor='size')
    for v in VALUES_BAD + [lv[:-1], lv + b'\x00']:
        for fn in (_native.decode_value, _native.decode_line_value, _native.from_value, _native.canonical_value):
            try:
                fn(v)
            except geotini.GeotiniError:
                pass
    for s in strings:
        try:
            _native.to_value(s)
        except geotini.GeotiniError:
            pass
    for x in ('IQ', None, array.array('B', [0]), memoryview(lv)[::2]):
        for fn in (_native.decode_value, _native.from_value, _native.canonical_value):
            try:
                fn(x)
            except TypeError:
                pass
    for kw in ({'checksum': 'yes'}, {'max_length': -1}, {'to': 16}, {'to': TARGET_BAD}, {'max_length': 3},
               {'to': {'precision': 15, 'z_precision': 15}}):
        try:
            _native.canonical_value(BIG_VALUE if 'to' in kw else lv, **kw)
        except ValueError:
            pass
    try:
        _native.to_value(b'IQ')
    except TypeError:
        pass
    if hasattr(_native, 'encode_ragged_value'):
        values = _native.encode_ragged_value('LineString', array.array('d', [0, 0, 1, 1, 2, 2, 3, 3]),
                                             [array.array('q', [0, 2, 4])])
        _native.decode_ragged_value(values)
        _native.decode_ragged_value([bytearray(values[0]), memoryview(values[1])], 'LineString', 2)
        for bad in (values + [b'\x00\x00'], values + ['IQ'], values + [b'']):
            try:
                _native.decode_ragged_value(bad)
            except (TypeError, ValueError):
                pass


@unittest.skipIf(_native is None, 'geotini._native is not built')
class Leaks(unittest.TestCase):
    def setUp(self):
        s = _native.encode(GEOMS[3])
        self.strings = ['DZqSC6hP', s, s[:-1] + 'A', '', 'A' * 50, 'DZqéSC6hPP', _native.encode(GEOMS[6])[:-2]]
        self.line_string = _native.encode_line(LINE)
        for _ in range(50):
            one_round(self.strings, self.line_string)
        gc.collect()

    @unittest.skipIf(tracemalloc is None, 'tracemalloc is Python 3.4 and newer')
    def test_python_objects(self):
        tracemalloc.start()
        try:
            # Warm up long enough for caches and free lists to fill: after 20
            # rounds the baseline still grew by 15 to 70 KB over the next 400
            # rounds without any leak, then stopped. A leaked object per call
            # still shows as hundreds of KB below.
            for _ in range(400):
                one_round(self.strings, self.line_string)
            gc.collect()
            before = tracemalloc.get_traced_memory()[0]
            for _ in range(400):
                one_round(self.strings, self.line_string)
            gc.collect()
            grown = tracemalloc.get_traced_memory()[0] - before
        finally:
            tracemalloc.stop()
        # One leaked float per call would be over 300 KB here.
        self.assertLess(grown, 64 * 1024, 'Python memory grew by %d bytes' % grown)

    def test_shared_objects(self):
        # A reference kept to an object that lives forever anyway (None, an
        # interned key, a class) costs no memory, so the two tests here
        # can't see it, but it's still a bug: a 32-bit Python would wrap
        # None's count after 2^31 calls. So count the references to every
        # such object the module touches.
        #
        # Immortal objects (3.12 and newer) are left out where Python can
        # say which they are (3.14 and newer). The C module's Py_INCREF is
        # the inline one of its 3.3 stable ABI, which skips an immortal only
        # if the count wraps to zero, as it does on 3.12 and 3.13. 3.14
        # starts immortal counts at 3 << 30, so there every Py_INCREF of
        # None sticks while every Py_DECREF is skipped: the count drifts up
        # (7 per round here on 3.14.10, on None) with nothing leaked, and
        # never comes near zero. 3.14 leaves that room on purpose, for
        # modules built against an older stable ABI. On 3.12 and 3.13 the
        # immortal counts don't move, so they stay in.
        is_immortal = getattr(sys, '_is_immortal', None)
        import collections
        import numbers
        try:
            from collections.abc import Mapping
        except ImportError:  # pragma: no cover
            Mapping = None
        names = ['Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon',
                 'GeometryCollection', 'Feature', 'type', 'coordinates', 'geometries', 'geometry',
                 '__geo_interface__', 'get', 'index', 'tobytes', 'precision', 'z_precision', 'm_precision',
                 'checksum', 'favor', 's', 'points', 'geometry_type', 'coords', 'offsets', 'dim', 'strings', 'to',
                 'max_length', 'max_positions', 'short', 'size', 'speed', 'tolerance', 'bogus', 'b', 'values',
                 'c_contiguous']
        shared = [None, True, False, Ellipsis, NotImplemented, geotini.GeotiniError, numbers.Real, Mapping, Target,
                  collections.OrderedDict, float, int, list, tuple, dict, str, bytes, bytearray, memoryview,
                  TypeError, ValueError,
                  OverflowError, IndexError, KeyError, AttributeError, SystemError, MemoryError] + \
            [sys.intern(n) for n in names] + list(range(-1, 20))

        if is_immortal is not None:
            shared = [x for x in shared if not is_immortal(x)]
        # Mortal ones are always left to check: the error class and the
        # ABCs the module imports, at least.
        self.assertIn(geotini.GeotiniError, shared)

        def counts():
            gc.collect()
            return [sys.getrefcount(x) for x in shared]

        for _ in range(5):
            one_round(self.strings, self.line_string)
        before = counts()
        for _ in range(100):
            one_round(self.strings, self.line_string)
        after = counts()
        grown = [(repr(x), a - b) for x, a, b in zip(shared, after, before) if a - b > 20]
        self.assertEqual(grown, [], 'references kept over 100 rounds')

    def test_process_memory(self):
        before = rss()
        if before is None:
            self.skipTest('no cheap way to read this process\'s memory here')
        for _ in range(300):
            one_round(self.strings, self.line_string)
        gc.collect()
        before = rss()
        for _ in range(1500):
            one_round(self.strings, self.line_string)
        gc.collect()
        grown = rss() - before
        # Leaking one decoded line's buffer per round would be over 15 MB.
        self.assertLess(grown, 4 * 1024 * 1024, 'process memory grew by %d bytes' % grown)


if __name__ == '__main__':
    unittest.main()
