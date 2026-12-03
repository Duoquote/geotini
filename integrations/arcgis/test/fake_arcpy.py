"""A stand-in for the part of arcpy the toolbox uses, for tests without
ArcGIS Pro.

It follows the arcpy documentation where the toolbox depends on it, and is
strict where ArcGIS is: a feature class holds one geometry type, an
exterior ring must run clockwise and a hole counterclockwise, and a
polygon's parts read back as an exterior ring, then its holes, with None
between rings. What it can't tell is whether real arcpy does the same in
every detail, so passing here is not the same as running in ArcGIS Pro.
"""

import math
import types

# Datasets by path: {'kind': 'FeatureClass' or 'Table', 'shape', 'has_z', 'has_m', 'sr', 'fields', 'rows', 'next'}.
DATA = {}
CALLS = []


def reset():
    DATA.clear()
    del CALLS[:]


class ExecuteError(Exception):
    pass


class SpatialReference(object):
    def __init__(self, code=None):
        self.factoryCode = code
        self.name = 'EPSG:%s' % code

    def __eq__(self, other):
        return isinstance(other, SpatialReference) and other.factoryCode == self.factoryCode

    def __ne__(self, other):
        return not self == other


class Point(object):
    def __init__(self, X=None, Y=None, Z=None, M=None, ID=None):
        self.X, self.Y, self.Z, self.M, self.ID = X, Y, Z, M, ID


class Array(object):
    def __init__(self, items=None):
        self._items = list(items or [])

    @property
    def count(self):
        return len(self._items)

    def getObject(self, i):
        return self._items[i]

    def append(self, x):
        self._items.append(x)

    def __iter__(self):
        return iter(self._items)

    def __len__(self):
        return len(self._items)


class Extent(object):
    def __init__(self, xs, ys):
        self.XMin, self.XMax = (min(xs), max(xs)) if xs else (0, 0)
        self.YMin, self.YMax = (min(ys), max(ys)) if ys else (0, 0)


class _Geometry(object):
    hasCurves = False

    def __init__(self, kind, parts, sr, has_z, has_m):
        self.type = kind
        self._parts = parts
        self.spatialReference = sr
        self.hasZ, self.hasM = bool(has_z), bool(has_m)
        for p in self._points():
            if self.hasZ and p.Z is None:
                raise ValueError('z-enabled geometry with a point without Z')
            if not self.hasZ and p.Z is not None:
                raise ValueError('a Z value in a geometry that is not z-enabled')
            if not self.hasM and p.M is not None:
                raise ValueError('an M value in a geometry that is not m-enabled')

    def _points(self):
        for part in self._parts:
            for p in (part if isinstance(part, Array) else [part]):
                if p is not None:
                    yield p

    @property
    def partCount(self):
        return len(self._parts)

    def getPart(self, i):
        return self._parts[i]

    @property
    def extent(self):
        pts = list(self._points())
        return Extent([p.X for p in pts], [p.Y for p in pts])


def PointGeometry(point, sr=None, has_z=False, has_m=False):
    g = _Geometry('point', [point], sr, has_z, has_m)
    g.firstPoint = point
    return g


def Multipoint(array, sr=None, has_z=False, has_m=False):
    return _Geometry('multipoint', list(array), sr, has_z, has_m)


def Polyline(arrays, sr=None, has_z=False, has_m=False):
    parts = [Array(a) for a in arrays]
    for a in parts:
        if a.count < 2:
            raise ValueError('a path needs 2 points')
    return _Geometry('polyline', parts, sr, has_z, has_m)


def _area(points):
    a = 0.0
    for i in range(len(points) - 1):
        a += points[i].X * points[i + 1].Y - points[i + 1].X * points[i].Y
    return a


def Polygon(rings, sr=None, has_z=False, has_m=False):
    """Rings as ArcGIS reads them: clockwise exterior rings, each followed by
    its counterclockwise holes. A part is an exterior ring and its holes,
    with None between rings."""
    parts = []
    for ring in rings:
        pts = list(ring)
        if (pts[0].X, pts[0].Y) != (pts[-1].X, pts[-1].Y):
            raise ValueError('an open ring')
        a = _area(pts)
        if a < 0 or (a == 0 and not parts):
            parts.append(Array(pts))
        else:
            if not parts:
                raise ValueError('a hole before any exterior ring')
            parts[-1].append(None)
            for p in pts:
                parts[-1].append(p)
    return _Geometry('polygon', parts, sr, has_z, has_m)


class _Filter(object):
    def __init__(self):
        self.type = None
        self.list = []


class _Schema(object):
    clone = False


class Parameter(object):
    def __init__(self, name=None, displayName=None, direction=None, datatype=None, parameterType=None,
                 enabled=None, category=None, symbology=None, multiValue=None):
        self.name, self.displayName, self.direction = name, displayName, direction
        self.datatype, self.parameterType, self.category = datatype, parameterType, category
        self.filter = _Filter()
        self.schema = _Schema()
        self.parameterDependencies = []
        self.value = None
        self.error = None

    @property
    def valueAsText(self):
        if self.value is None:
            return None
        if isinstance(self.value, bool):
            return 'true' if self.value else 'false'
        return str(self.value)

    def setErrorMessage(self, text):
        self.error = text


class Field(object):
    def __init__(self, name, type, length=0, required=False):
        self.name, self.type, self.length, self.required, self.aliasName = name, type, length, required, name


_TYPE_OF = {'TEXT': 'String', 'LONG': 'Integer', 'SHORT': 'SmallInteger', 'DOUBLE': 'Double', 'FLOAT': 'Single',
            'DATE': 'Date', 'BIGINTEGER': 'BigInteger', 'GUID': 'GUID', 'BLOB': 'Blob'}


def table(path, fields, rows, kind='Table', shape=None, has_z=False, has_m=False, sr=None):
    """A dataset for the tests: fields as [(name, arcpy type, length)], rows
    as lists in that order (with the shape first for a feature class)."""
    f = [Field('OBJECTID', 'OID', required=True)]
    if kind == 'FeatureClass':
        f.append(Field('Shape', 'Geometry', required=True))
    f += [Field(n, t, length) for n, t, length in fields]
    DATA[path] = {'kind': kind, 'shape': shape, 'has_z': has_z, 'has_m': has_m, 'sr': sr, 'fields': f,
                  'rows': {}, 'next': 1}
    for r in rows:
        _insert(path, r if kind == 'FeatureClass' else [None] + list(r))
    return path


def _insert(path, values):
    d = DATA[path]
    oid = d['next']
    d['next'] += 1
    names = [f.name for f in d['fields'] if f.type != 'OID']
    if d['kind'] != 'FeatureClass':
        values = values[1:]
    d['rows'][oid] = dict(zip(names, values))
    return oid


def _check_shape(d, geom):
    if geom is None:
        return
    want = {'POINT': 'point', 'MULTIPOINT': 'multipoint', 'POLYLINE': 'polyline', 'POLYGON': 'polygon'}[d['shape']]
    if geom.type != want:
        raise ValueError('a %s in a %s feature class' % (geom.type, want))
    if geom.hasZ != d['has_z'] or geom.hasM != d['has_m']:
        raise ValueError('Z/M of the geometry differ from the feature class')


def ListFields(path):
    return list(DATA[path]['fields'])


class _Describe(object):
    pass


def Describe(path):
    d = DATA[path]
    out = _Describe()
    out.hasZ, out.hasM = d['has_z'], d['has_m']
    out.dataType = d.get('dataType', d['kind'])
    out.shapeType = d['shape']
    out.spatialReference = d['sr']
    return out


def ValidateFieldName(name, workspace=None):
    return name


def SetParameterAsText(i, text):
    CALLS.append(('SetParameterAsText', i, text))


def _resolve(d, names):
    out = []
    for n in names:
        if n == 'OID@':
            out.append('OID@')
        elif n in ('SHAPE@', 'Shape'):
            out.append('Shape')
        else:
            if n not in [f.name for f in d['fields']]:
                raise RuntimeError('no field %s' % n)
            out.append(n)
    return out


class _Cursor(object):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class SearchCursor(_Cursor):
    def __init__(self, path, field_names, where_clause=None, spatial_reference=None, **kw):
        d = DATA[path]
        CALLS.append(('SearchCursor', path, tuple(field_names), spatial_reference))
        if spatial_reference is not None and d['sr'] is not None and spatial_reference != d['sr']:
            raise NotImplementedError('the stand-in does not project')
        self._rows = [(oid, r) for oid, r in sorted(d['rows'].items())]
        self._names = _resolve(d, field_names)

    def __iter__(self):
        for oid, r in self._rows:
            yield tuple(oid if n == 'OID@' else r.get(n) for n in self._names)


class UpdateCursor(_Cursor):
    def __init__(self, path, field_names, *a, **kw):
        self._d = DATA[path]
        self._names = _resolve(self._d, field_names)
        self._current = None

    def __iter__(self):
        for oid in sorted(self._d['rows']):
            self._current = oid
            r = self._d['rows'][oid]
            yield [oid if n == 'OID@' else r.get(n) for n in self._names]

    def updateRow(self, values):
        r = self._d['rows'][self._current]
        for n, v in zip(self._names, values):
            if n == 'OID@':
                continue
            f = [x for x in self._d['fields'] if x.name == n][0]
            if f.type == 'String' and v is not None and len(v) > f.length:
                raise RuntimeError('the value is longer than the field (%d > %d)' % (len(v), f.length))
            r[n] = v


class InsertCursor(_Cursor):
    def __init__(self, path, field_names):
        self._path = path
        self._d = DATA[path]
        self._names = _resolve(self._d, field_names)

    def insertRow(self, values):
        row = dict(zip(self._names, values))
        if 'Shape' in row:
            _check_shape(self._d, row['Shape'])
        oid = self._d['next']
        self._d['next'] += 1
        self._d['rows'][oid] = row
        return oid


da = types.SimpleNamespace(SearchCursor=SearchCursor, UpdateCursor=UpdateCursor, InsertCursor=InsertCursor)


def _add_field(path, name, field_type, field_precision=None, field_scale=None, field_length=None, field_alias=None,
               **kw):
    d = DATA[path]
    if name.lower() in [f.name.lower() for f in d['fields']]:
        raise ExecuteError('ERROR 000012: %s already exists' % name)
    d['fields'].append(Field(name, _TYPE_OF[field_type], field_length or (255 if field_type == 'TEXT' else 0)))
    CALLS.append(('AddField', path, name, field_type, field_length))


def _create_feature_class(out_path, out_name, geometry_type=None, template=None, has_m=None, has_z=None,
                          spatial_reference=None, **kw):
    path = out_path + '/' + out_name
    table(path, [], [], kind='FeatureClass', shape=geometry_type, has_z=has_z == 'ENABLED',
          has_m=has_m == 'ENABLED', sr=spatial_reference)
    CALLS.append(('CreateFeatureclass', path, geometry_type, has_z, has_m, spatial_reference))


def _create_table(out_path, out_name, **kw):
    table(out_path + '/' + out_name, [], [])


management = types.SimpleNamespace(AddField=_add_field, CreateFeatureclass=_create_feature_class,
                                   CreateTable=_create_table)


class Messages(object):
    def __init__(self):
        self.messages, self.warnings, self.errors = [], [], []

    def addMessage(self, m):
        self.messages.append(m)

    def addWarningMessage(self, m):
        self.warnings.append(m)

    def addErrorMessage(self, m):
        self.errors.append(m)


def is_nan(x):
    return isinstance(x, float) and math.isnan(x)
