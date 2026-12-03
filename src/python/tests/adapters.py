"""Shared pieces of the adapter tests: the vectors' geometries with the
settings they were written at, and a way to compare decoded geometries.

The adapter tests skip themselves when their library isn't installed, and
like the rest of the suite they parse on every Python from 3.1 on.
"""

import contextlib
import importlib

import geotini

from .helpers import diff, load

_CHECK = {0: False, 1: 'short', 2: True}


def settings(s):
    """encode's options for the settings a valid string was written at."""
    from geotini._ref import settings as _settings
    p, zp, mp, check = _settings(s)
    return {'precision': p, 'z_precision': zp, 'm_precision': mp, 'checksum': _CHECK[check]}


def geometry_vectors():
    """The strings of decode.json that decode without options."""
    return [c['string'] for c in load('decode.json') if c['kind'] == 'geometry' and not c.get('options')]


def by_settings(strings):
    """{settings as a sorted tuple: [strings]}, so an array is encoded at one setting."""
    out = {}
    for s in strings:
        key = tuple(sorted(settings(s).items()))
        out.setdefault(key, []).append(s)
    return out


def dims(g):
    """Values per position of a GeoJSON geometry, 0 when it has none."""
    from geotini._wkb import _dim_of
    return _dim_of(g)


def has_open_ring(g):
    """True when a ring is open or has fewer than 4 positions: GEOS closes those, pads them to 4, or drops an empty one."""
    t = g['type']
    if t == 'GeometryCollection':
        return any(has_open_ring(m) for m in g['geometries'])
    if t == 'Polygon':
        rings = g['coordinates']
    elif t == 'MultiPolygon':
        rings = [r for p in g['coordinates'] for r in p]
    else:
        return False
    return any(len(r) < 4 or list(r[0]) != list(r[-1]) for r in rings)


def same(a, b):
    """'' when two GeoJSON geometries are equal, numbers as doubles."""
    return diff(_lists(a), _lists(b))


def _lists(v):
    if isinstance(v, dict):
        return dict((k, _lists(x)) for k, x in v.items())
    if isinstance(v, (list, tuple)):
        return [_lists(x) for x in v]
    return v


def optional(name):
    """The module, or None when it (or what it needs) isn't installed."""
    try:
        return importlib.import_module(name)
    except ImportError:
        return None


@contextlib.contextmanager
def without_compiled():
    """The array adapters as they run without the compiled module."""
    from geotini import _arrays
    saved = _arrays.compiled
    _arrays.compiled = lambda: None
    try:
        yield
    finally:
        _arrays.compiled = saved


def native():
    from geotini import _arrays
    return _arrays.compiled() is not None


__all__ = ['settings', 'geometry_vectors', 'by_settings', 'dims', 'has_open_ring', 'same', 'optional',
           'without_compiled', 'native', 'geotini']
