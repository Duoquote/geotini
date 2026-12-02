"""python -m tests: the whole suite, for Python 3.1, whose unittest can't
discover tests (python -m unittest does that from 3.2 on)."""

import os
import sys
import unittest

here = os.path.dirname(os.path.abspath(__file__))
names = sorted('tests.' + f[:-3] for f in os.listdir(here) if f.startswith('test_') and f.endswith('.py'))
verbosity = 2 if '-v' in sys.argv[1:] else 1
result = unittest.TextTestRunner(verbosity=verbosity).run(unittest.defaultTestLoader.loadTestsFromNames(names))
sys.exit(0 if result.wasSuccessful() else 1)
