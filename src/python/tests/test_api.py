"""The Python API: arguments, errors, input types and the implementation switch."""

import os
import pickle
import subprocess
import sys
import unittest
from collections import OrderedDict

import geotini

from .helpers import raised

class Shape(object):
    """Anything with __geo_interface__, like a Shapely geometry."""

    def __init__(self, g):
        self.__geo_interface__ = g


class Api(unittest.TestCase):
    def test_examples(self):
        self.assertEqual(geotini.encode({'type': 'Point', 'coordinates': [13.40495, 52.52001]}), 'DZqSC6hPP')
        self.assertEqual(geotini.decode('DZqSC6hPP'), {'type': 'Point', 'coordinates': [13.40495, 52.52001]})
        line = [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
        self.assertEqual(geotini.encode_line(line), 'JXO9tgHjZgAJOtsCSe-KJgFAo4')
        self.assertEqual(geotini.decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4'), line)
        self.assertEqual(geotini.encode({'type': 'Point', 'coordinates': [13.404954, 52.520008]}, precision=6),
                         'HAZGCClk6a')
        self.assertEqual(geotini.encode({'type': 'Point', 'coordinates': [13.404954, 52.520008, 34.5]},
                                        precision=6, z_precision=1), '4MQLAZGCClk6aKrI')
        self.assertEqual(geotini.encode({'type': 'Point', 'coordinates': [13.404954, 52.520008]},
                                        precision=6, checksum=True), '4MFgMjBBSydNAh6svhg')

    def test_input_types(self):
        g = {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]}
        s = geotini.encode(g)
        tuples = {'type': 'Polygon', 'coordinates': (((0.0, 0.0), (1.0, 0.0), (1.0, 1.0), (0.0, 0.0)),)}
        self.assertEqual(geotini.encode(tuples), s)
        self.assertEqual(geotini.encode(Shape(tuples)), s)
        self.assertEqual(geotini.encode(OrderedDict(g)), s)
        self.assertEqual(geotini.encode({'type': 'Feature', 'properties': {}, 'geometry': g}), s)
        self.assertEqual(geotini.encode({'type': 'GeometryCollection', 'geometries': [Shape(g)]}),
                         geotini.encode({'type': 'GeometryCollection', 'geometries': [g]}))
        self.assertEqual(geotini.encode_line(((1, 2), (3, 4))), geotini.encode_line([[1, 2], [3, 4]]))
        # Integers and floats give the same string.
        self.assertEqual(geotini.encode({'type': 'Point', 'coordinates': [13, 52]}),
                         geotini.encode({'type': 'Point', 'coordinates': [13.0, 52.0]}))

    def test_bad_options(self):
        # More in test_options.py.
        p = {'type': 'Point', 'coordinates': [1, 2]}
        for kw in ({'precision': -1}, {'precision': 16}, {'precision': 5.0}, {'precision': True},
                   {'precision': '5'}, {'z_precision': 16}, {'m_precision': -1}, {'favor': 'fast'},
                   {'checksum': 'none'}, {'checksum': 1}):
            with self.assertRaises(ValueError, msg=str(kw)):
                geotini.encode(p, **kw)
            with self.assertRaises(ValueError, msg=str(kw)):
                geotini.encode_line([[1, 2]], **kw)

    def test_bad_geometries(self):
        for g in (None, {}, {'type': 'Circle', 'coordinates': [1, 2]}, {'type': 'Point'},
                  {'type': 'Point', 'coordinates': [1]}, {'type': 'Point', 'coordinates': [1, 2, 3, 4, 5]},
                  {'type': 'LineString', 'coordinates': [[1, 2], [1, 2, 3]]},
                  {'type': 'LineString', 'coordinates': 'ab'}, [1, 2], 'Point'):
            with self.assertRaises(TypeError, msg=repr(g)):
                geotini.encode(g)
        for g in ({'type': 'Point', 'coordinates': [float('nan'), 2]},
                  {'type': 'Point', 'coordinates': [float('inf'), 2]},
                  {'type': 'Point', 'coordinates': ['1', 2]},
                  {'type': 'Point', 'coordinates': [True, 2]},
                  {'type': 'Point', 'coordinates': [1e300, 2]},
                  {'type': 'Point', 'coordinates': [2 ** 51, 0]}):
            with self.assertRaises(ValueError, msg=repr(g)):
                geotini.encode(g)
        deep = {'type': 'Point', 'coordinates': [1, 2]}
        for _ in range(33):
            deep = {'type': 'GeometryCollection', 'geometries': [deep]}
        with self.assertRaises(ValueError):
            geotini.encode(deep)
        for pts in (None, 5, [[1]], [None], [[1, 'x']]):
            with self.assertRaises((TypeError, ValueError), msg=repr(pts)):
                geotini.encode_line(pts)

    def test_error(self):
        e = raised(geotini.GeotiniError, geotini.decode, 'DZqSC6hP')
        self.assertEqual(e.code, 'TRUNCATED')
        self.assertTrue(isinstance(e, ValueError))
        self.assertIn('TRUNCATED', str(e))
        back = pickle.loads(pickle.dumps(e))
        self.assertEqual((type(back), back.code, str(back)), (type(e), e.code, str(e)))
        self.assertEqual(raised(geotini.GeotiniError, geotini.decode_line, 'DZqSC6hPP').code, 'WRONG_TYPE')

    def test_no_negative_zero(self):
        s = geotini.encode({'type': 'LineString', 'coordinates': [[-0.0, -0.000001], [-0.0, 0.0]]})
        for v in geotini.decode(s)['coordinates']:
            for x in v:
                self.assertEqual(str(x), '0.0')

    def test_threads(self):
        # Encoders reuse scratch state from a pool; two threads never share one.
        import threading
        r = __import__('random').Random(4)
        jobs = []
        for i in range(40):
            pts = [[52.5 + r.random() * 0.01, 13.4 + r.random() * 0.01] for _ in range(5 + i * 7)]
            jobs.append((pts, geotini.encode_line(pts), geotini.decode_line(geotini.encode_line(pts))))
        errors = []

        def work():
            try:
                for _ in range(5):
                    for pts, s, back in jobs:
                        if geotini.encode_line(pts) != s or geotini.decode_line(s) != back:
                            errors.append(s)
            except Exception as e:  # noqa: BLE001
                errors.append(repr(e))
        threads = [threading.Thread(target=work) for _ in range(6)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errors, [])

    def test_implementation(self):
        try:
            from geotini import _native
        except ImportError:
            _native = None
        forced = os.environ.get('GEOTINI_PURE', '') not in ('', '0')
        names = ('encode', 'decode', 'encode_line', 'decode_line', 'canonical')
        # A compiled module is used whole or not at all.
        whole = _native is not None and all(hasattr(_native, n) for n in names)
        self.assertEqual(geotini.implementation, 'native' if whole and not forced else 'pure')
        if geotini.implementation == 'native':
            for name in names:
                self.assertIs(getattr(geotini, name), getattr(_native, name))
            self.assertEqual(_native.__version__, geotini.__version__)
        else:
            for name in ('encode', 'decode', 'encode_line', 'decode_line', 'canonical'):
                self.assertIs(getattr(geotini, name), getattr(geotini._pure, name))
        # CI sets GEOTINI_EXPECT so a wheel that lost its compiled module
        # (or a pure run that picked one up) fails instead of passing quietly.
        # With GEOTINI_PURE=1 too, the module must be there, unused.
        expect = os.environ.get('GEOTINI_EXPECT')
        if expect:
            self.assertEqual('native' if whole else 'pure', expect)
            if not forced:
                self.assertEqual(geotini.implementation, expect)
        self.assertEqual(geotini.__version__, '0.1.0')
        env = dict(os.environ, GEOTINI_PURE='1')
        # Run where this geotini is importable: the source tree, or anywhere
        # for an installed one.
        where = os.path.dirname(os.path.dirname(os.path.abspath(geotini.__file__)))
        out = subprocess.check_output(
            [sys.executable, '-c', 'import geotini; print(geotini.implementation, geotini.decode is geotini._pure.decode)'],
            cwd=where, env=env)
        self.assertEqual(out.decode().split(), ['pure', 'True'])

    def test_typing_files(self):
        pkg = os.path.dirname(os.path.abspath(geotini.__file__))
        self.assertTrue(os.path.exists(os.path.join(pkg, 'py.typed')))
        with open(os.path.join(pkg, '__init__.pyi'), encoding='utf-8') as fh:
            stub = fh.read()
        if sys.version_info >= (3, 8):
            import ast
            ast.parse(stub)
        for name in ('def encode(', 'def decode(', 'def encode_line(', 'def decode_line(', 'def canonical(',
                     'class GeotiniError'):
            self.assertIn(name, stub)


if __name__ == '__main__':
    unittest.main()
