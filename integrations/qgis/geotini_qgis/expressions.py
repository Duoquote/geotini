"""The geotini expression functions, for the field calculator, virtual
fields, symbology, labels and anywhere else QGIS takes an expression.

They're QgsExpressionFunction subclasses with named, optional parameters,
not @qgsfunction: the decorator only takes optional parameters from QGIS
3.32 on, and this plugin supports 3.28. Named arguments work as anywhere
in QGIS: geotini_encode($geometry, precision:=6).

The functions handle NULL themselves (handlesNull): a NULL string or
geometry gives NULL, and a NULL option means its default. A string that
isn't valid is an evaluation error with its code, the way a bad argument
to a built-in function is; geotini_error and geotini_is_valid test a
string without one.
"""

from qgis.core import QgsExpression, QgsExpressionFunction, QgsGeometry

from . import convert
from .loader import GeotiniError, geotini

GROUP = 'geotini'
_P = QgsExpressionFunction.Parameter


def _null(v):
    # A NULL comes as None in QGIS 4, and as a null QVariant in QGIS 3.
    return v is None or (hasattr(v, 'isNull') and not isinstance(v, QgsGeometry) and v.isNull())


def _int(v, name, lo, hi):
    if isinstance(v, bool) or not isinstance(v, (int, float)) or v != int(v) or not lo <= v <= hi:
        raise ValueError('%s must be a whole number from %d to %d, got %r' % (name, lo, hi, v))
    return int(v)


def _limit(v, name):
    if v is None:
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v == -1:
        return float('inf')
    return _int(v, name + ' (or -1 for no limit)', 0, 2 ** 53)


def _bool(v, name):
    if v is None:
        return False
    if isinstance(v, bool):
        return v
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v)
    if isinstance(v, str) and v.strip().lower() in ('true', 'false'):
        return v.strip().lower() == 'true'
    raise ValueError('%s must be true or false, got %r' % (name, v))


def _str(v):
    if not isinstance(v, str):
        raise TypeError('expected a geotini string, got %s' % type(v).__name__)
    return v


def _read(checksum, max_length, max_positions):
    return {'checksum': _bool(checksum, 'checksum'), 'max_length': _limit(max_length, 'max_length'),
            'max_positions': _limit(max_positions, 'max_positions')}


def _m(v):
    if v is None:
        return 'keep'
    if v not in ('keep', 'drop'):
        raise ValueError("m must be 'keep' or 'drop', got %r" % (v,))
    return v


def encode(geometry, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, m=None):
    if not isinstance(geometry, QgsGeometry):
        raise TypeError('geotini_encode takes a geometry, got %s' % type(geometry).__name__)
    p = 5 if precision is None else _int(precision, 'precision', 0, 15)
    zp = None if z_precision is None else _int(z_precision, 'z_precision', 0, 15)
    mp = None if m_precision is None else _int(m_precision, 'm_precision', 0, 15)
    return convert.from_qgs(geometry, p, zp, mp, convert.checksum_option('none' if checksum is None else checksum),
                            convert.favor_option('default' if favor is None else favor), _m(m))


def decode(string, checksum=None, max_length=None, max_positions=None, m=None):
    return convert.to_qgs(_str(string), m=_m(m), **_read(checksum, max_length, max_positions))


def canonical(string, to_precision=None, to_z_precision=None, to_m_precision=None, to_checksum=None,
              checksum=None, max_length=None, max_positions=None):
    to = None
    if to_precision is not None:
        to = {'precision': _int(to_precision, 'to_precision', 0, 15)}
        if to_z_precision is not None:
            to['z_precision'] = _int(to_z_precision, 'to_z_precision', 0, 15)
        if to_m_precision is not None:
            to['m_precision'] = _int(to_m_precision, 'to_m_precision', 0, 15)
        if to_checksum is not None:
            to['checksum'] = convert.checksum_option(to_checksum)
    elif to_z_precision is not None or to_m_precision is not None or to_checksum is not None:
        raise ValueError('the to_ settings need to_precision; without it the string keeps its own')
    return geotini.canonical(_str(string), to=to, **_read(checksum, max_length, max_positions))


def error(string, checksum=None, max_length=None, max_positions=None):
    try:
        geotini.decode(_str(string), **_read(checksum, max_length, max_positions))
    except GeotiniError as e:
        return e.code
    return None


def is_valid(string, checksum=None, max_length=None, max_positions=None):
    return error(string, checksum, max_length, max_positions) is None


_READ_HELP = '''
<li><b>checksum</b>: true to refuse a string that carries no check. Default false.</li>
<li><b>max_length</b>: the most characters a string may have, 16,777,216 by default; -1 for no limit.</li>
<li><b>max_positions</b>: the most positions a string may hold (plus one per part), 1,048,576 by default; -1 for no limit.</li>
'''

FUNCTIONS = [
    ('geotini_encode', encode,
     [_P('geometry'), _P('precision', True, 5), _P('z_precision', True, None), _P('m_precision', True, None),
      _P('checksum', True, 'none'), _P('favor', True, 'default'), _P('m', True, 'keep')],
     '''<h3>geotini_encode</h3>
<p>Encodes a geometry as a geotini string, in the coordinates it has: transform it to WGS 84 first when the layer
is projected, since precision counts decimals in the layer's units.</p>
<h4>Syntax</h4><p>geotini_encode(geometry [, precision:=5] [, z_precision] [, m_precision] [, checksum:='none']
[, favor:='default'] [, m:='keep'])</p>
<h4>Arguments</h4><ul>
<li><b>geometry</b>: the geometry, usually $geometry. Z and M are kept.</li>
<li><b>precision</b>: decimals kept, 0 to 15. 5 is about a metre in degrees, 6 about 10 cm.</li>
<li><b>z_precision</b>, <b>m_precision</b>: decimals for Z and M, the same as precision by default.</li>
<li><b>checksum</b>: 'none', 'short' (2 more characters) or 'full' (6 more).</li>
<li><b>favor</b>: 'default', 'size' for the canonical string, the same in every implementation, or 'speed'.</li>
<li><b>m</b>: 'keep', or 'drop' to leave M out. A geometry with M but no Z needs 'drop'.</li></ul>
<h4>Examples</h4><ul>
<li>geotini_encode(make_point(13.40495, 52.52001)) &rarr; 'DZqSC6hPP'</li>
<li>geotini_encode(transform($geometry, @layer_crs, 'EPSG:4326'), precision:=6)</li></ul>'''),
    ('geotini_decode', decode,
     [_P('string'), _P('checksum', True, False), _P('max_length', True, None), _P('max_positions', True, None),
      _P('m', True, 'keep')],
     '''<h3>geotini_decode</h3>
<p>The geometry a geotini string holds, with Z and M. A string has no CRS: the geometry is in whatever coordinates
it was encoded in, usually WGS 84. An invalid string is an error with its code; test with geotini_is_valid first
when a field may hold one.</p>
<h4>Syntax</h4><p>geotini_decode(string [, checksum:=false] [, max_length] [, max_positions] [, m:='keep'])</p>
<h4>Arguments</h4><ul><li><b>string</b>: the geotini string.</li>''' + _READ_HELP + '''
<li><b>m</b>: 'keep', or 'drop' to leave M out.</li></ul>
<h4>Examples</h4><ul><li>geotini_decode('DZqSC6hPP') &rarr; Point (13.40495 52.52001)</li>
<li>if(geotini_is_valid("shape"), geotini_decode("shape"), NULL)</li></ul>'''),
    ('geotini_canonical', canonical,
     [_P('string'), _P('to_precision', True, None), _P('to_z_precision', True, None), _P('to_m_precision', True, None),
      _P('to_checksum', True, None), _P('checksum', True, False), _P('max_length', True, None),
      _P('max_positions', True, None)],
     '''<h3>geotini_canonical</h3>
<p>The canonical string for the geometry a string holds: the one string every implementation writes for it.
Without to_precision it's at the string's own settings, so geotini_canonical(s) = s says whether s is canonical.
To compare or deduplicate strings from elsewhere, fix the settings with to_precision.</p>
<h4>Syntax</h4><p>geotini_canonical(string [, to_precision] [, to_z_precision] [, to_m_precision] [, to_checksum]
[, checksum:=false] [, max_length] [, max_positions])</p>
<h4>Arguments</h4><ul><li><b>string</b>: the geotini string.</li>
<li><b>to_precision</b>, <b>to_z_precision</b>, <b>to_m_precision</b>, <b>to_checksum</b>: the settings to write at.
to_checksum is 'none', 'short' or 'full'.</li>''' + _READ_HELP + '''</ul>
<h4>Examples</h4><ul><li>geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA') &rarr; 'TKxjLqBqz8ABYgECRc8-ULQIUA'</li>
<li>geotini_canonical("shape", to_precision:=6)</li></ul>'''),
    ('geotini_error', error,
     [_P('string'), _P('checksum', True, False), _P('max_length', True, None), _P('max_positions', True, None)],
     '''<h3>geotini_error</h3>
<p>The code a geotini string is refused with, or NULL when it decodes: TRUNCATED, BAD_CHARACTER, CHECKSUM,
LIMIT_EXCEEDED and the others of SPEC.md section 14.</p>
<h4>Syntax</h4><p>geotini_error(string [, checksum:=false] [, max_length] [, max_positions])</p>
<h4>Arguments</h4><ul><li><b>string</b>: the geotini string.</li>''' + _READ_HELP + '''</ul>
<h4>Examples</h4><ul><li>geotini_error('DZqSC6hP') &rarr; 'TRUNCATED'</li>
<li>geotini_error('DZqSC6hPP') &rarr; NULL</li></ul>'''),
    ('geotini_is_valid', is_valid,
     [_P('string'), _P('checksum', True, False), _P('max_length', True, None), _P('max_positions', True, None)],
     '''<h3>geotini_is_valid</h3>
<p>True when the string decodes with these options, false when it's refused. geotini_error says why.</p>
<h4>Syntax</h4><p>geotini_is_valid(string [, checksum:=false] [, max_length] [, max_positions])</p>
<h4>Arguments</h4><ul><li><b>string</b>: the geotini string.</li>''' + _READ_HELP + '''</ul>
<h4>Examples</h4><ul><li>geotini_is_valid('DZqSC6hPP') &rarr; true</li></ul>'''),
]


class GeotiniFunction(QgsExpressionFunction):
    def __init__(self, name, impl, params, help_text):
        QgsExpressionFunction.__init__(self, name, params, GROUP, help_text, False, True)
        self._impl = impl

    def func(self, values, context, parent, node):
        values = [None if _null(v) else v for v in values]
        # NULL in, NULL out, the way QGIS's own functions do it.
        if not values or values[0] is None or (isinstance(values[0], QgsGeometry) and values[0].isNull()):
            return None
        try:
            return self._impl(*values)
        except GeotiniError as e:
            parent.setEvalErrorString('geotini: %s (%s)' % (e.code, e))
        except (ValueError, TypeError) as e:
            parent.setEvalErrorString('geotini: %s' % e)
        return None

    def usesGeometry(self, node):  # noqa: N802
        # Geometry arguments say so themselves ($geometry does).
        return False

    def referencedColumns(self, node):  # noqa: N802
        # The columns are in the arguments, which QGIS adds on its own. The
        # default here would be every column.
        return set()

    def handlesNull(self):  # noqa: N802
        return True


_registered = []


def register():
    """Registers the functions, replacing any of the same names."""
    unregister()
    for name, impl, params, help_text in FUNCTIONS:
        if QgsExpression.isFunctionName(name):
            QgsExpression.unregisterFunction(name)
        f = GeotiniFunction(name, impl, params, help_text)
        # QGIS keeps a pointer: the Python object must stay alive.
        if QgsExpression.registerFunction(f):
            _registered.append(f)
    return [f.name() for f in _registered]


def unregister():
    while _registered:
        # Unregister first, then let the object go: QGIS still reads the
        # function while it removes it, and dropping the last Python
        # reference deletes it.
        QgsExpression.unregisterFunction(_registered[-1].name())
        _registered.pop()
