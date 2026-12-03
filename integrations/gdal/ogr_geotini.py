# gdal: DRIVER_NAME = "GEOTINI"
# gdal: DRIVER_SUPPORTED_API_VERSION = [1]
# gdal: DRIVER_DCAP_VECTOR = "YES"
# gdal: DRIVER_DMD_LONGNAME = "geotini strings, one per line, or a text column of another source"
# gdal: DRIVER_DMD_EXTENSIONS = "geotini"
# gdal: DRIVER_DMD_CONNECTION_PREFIX = "GEOTINI:"
# gdal: DRIVER_DMD_HELPTOPIC = "https://github.com/Duoquote/geotini/tree/main/integrations/gdal"
# gdal: DRIVER_DMD_OPENOPTIONLIST = "<OpenOptionList><Option name='CRS' type='string' description='CRS of the strings, as EPSG:4326 or anything else OGRSpatialReference::SetFromUserInput takes. Overrides the file header.'/><Option name='CHECKSUM' type='boolean' default='NO' description='Require a check in every string'/><Option name='MAX_LENGTH' type='int' default='16777216' description='Most characters in a string'/><Option name='MAX_POSITIONS' type='int' default='1048576' description='Most positions in a string'/><Option name='GEOMETRY_TYPE' type='string' default='AUTO' description='AUTO reads every string once to find the type; or a type such as POLYGON, MULTIPOLYGON Z or GEOMETRY'/><Option name='LAYER' type='string' description='With GEOTINI:, the layer of the source to read (the first by default)'/><Option name='COLUMN' type='string' default='geotini' description='With GEOTINI:, the text field that holds the strings'/></OpenOptionList>"
"""An OGR driver for geotini strings, in Python (GDAL 3.8 and newer).

Put this file in a folder GDAL_PYTHON_DRIVER_PATH names, with the
vendored package next to it (build.py does both). It's read-only: GDAL's
Python drivers can't write, up to 3.13 at least.

It opens two things:

- A .geotini file: one string per line. The first line may be a header,
  `#geotini crs=EPSG:4326`, and lines starting with # are comments. README.md
  has the convention.
- GEOTINI:<any OGR source>: a text field of a layer of that source, a CSV
  file, a GeoPackage, a PostGIS table, read through GDAL's Python bindings,
  with the strings as the layer's geometry. Open options pick the layer
  (LAYER) and the field (COLUMN, 'geotini' by default).

A string that's refused gives a feature with no geometry and its code in
the geotini_error field. Z and M are kept (OGR holds both).
"""

import importlib
import importlib.util
import os
import struct
import sys
import warnings

try:
    from gdal_python_driver import BaseDataset, BaseDriver, BaseLayer
except ImportError:  # imported outside GDAL, by the tests
    class BaseDriver(object):
        pass

    class BaseDataset(object):
        pass

    class BaseLayer(object):
        RandomRead = 'RandomRead'
        FastSpatialFilter = 'FastSpatialFilter'
        FastFeatureCount = 'FastFeatureCount'
        FastGetExtent = 'FastGetExtent'
        StringsAsUTF8 = 'StringsAsUTF8'

PREFIX = 'GEOTINI:'
EXTENSION = '.geotini'
HEADER = '#geotini'
# The keys a header may hold. A reader refuses any other, so a file that
# needs a newer reader is never read wrong.
HEADER_KEYS = ('crs', 'checksum')
ERROR_FIELD = 'geotini_error'
# What a layer keeps of its decoded strings between the type scan and the
# reads (_Reader), in MB: 100,000 buildings count as about 35.
CACHE_BYTES = int(os.environ.get('GEOTINI_OGR_CACHE_MB', '256')) * 1024 * 1024
TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
_MULTI = {'Point': 'MultiPoint', 'LineString': 'MultiLineString', 'Polygon': 'MultiPolygon'}
# GDAL's open flags (gdal.OF_UPDATE, gdal.OF_VECTOR).
OF_UPDATE = 0x01
OF_RASTER = 0x02
OF_VECTOR = 0x04


def _here():
    try:
        return os.path.dirname(os.path.abspath(__file__))
    except NameError:
        import inspect
        return os.path.dirname(os.path.abspath(inspect.currentframe().f_code.co_filename))


def _version(v):
    out = []
    for part in str(v).split('.'):
        digits = ''
        for ch in part:
            if not ch.isdigit():
                break
            digits += ch
        out.append(int(digits or 0))
    return tuple(out)


def _load_vendored():
    """The pure package in ogr_geotini_vendor/geotini, under a private
    module name, so it never shadows an installed geotini."""
    name = '_ogr_geotini_vendored'
    if name in sys.modules:
        return sys.modules[name]
    folder = os.path.join(_here(), 'ogr_geotini_vendor', 'geotini')
    if not os.path.isfile(os.path.join(folder, '__init__.py')):
        return None
    spec = importlib.util.spec_from_file_location(name, os.path.join(folder, '__init__.py'),
                                                  submodule_search_locations=[folder])
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def _load():
    """(geotini, _wkb, where): an installed geotini when it's at least as new
    as the vendored copy (it's compiled on the common platforms), else the
    vendored one. GEOTINI_OGR_VENDORED=1 forces the vendored copy. _wkb, the
    package's private WKB module, always comes from the vendored copy when
    there is one."""
    vendored = _load_vendored()
    installed = None
    if os.environ.get('GEOTINI_OGR_VENDORED', '') in ('', '0') or vendored is None:
        try:
            import geotini as installed
        except ImportError:
            installed = None
    if vendored is None and installed is None:
        raise ImportError('geotini is neither installed nor next to the driver in ogr_geotini_vendor/')
    if installed is not None and (vendored is None or _version(installed.__version__) >= _version(vendored.__version__)):
        codec, where = installed, 'installed'
    else:
        codec, where = vendored, 'vendored'
    wkb = importlib.import_module(vendored.__name__ + '._wkb') if vendored is not None else \
        importlib.import_module('geotini._wkb')
    return codec, wkb, where


geotini, _wkb, SOURCE = _load()
GeotiniError = tuple(set(m.GeotiniError for m in (geotini, sys.modules.get('_ogr_geotini_vendored')) if m))


def parse_header(line):
    """The settings of a `#geotini key=value ...` line, as a dict. Raises
    ValueError for a key it doesn't know or a value it can't take."""
    rest = line[len(HEADER):]
    if rest and not rest[0].isspace():
        raise ValueError('not a header: %r' % line)
    out = {}
    for item in rest.split():
        key, eq, value = item.partition('=')
        if not eq or not value:
            raise ValueError('header item %r is not key=value' % item)
        if key not in HEADER_KEYS:
            raise ValueError('header key %r is unknown; this reader knows %s' % (key, ', '.join(HEADER_KEYS)))
        if key in out:
            raise ValueError('header key %r is given twice' % key)
        if key == 'checksum' and value not in ('required', 'optional'):
            raise ValueError("checksum is 'required' or 'optional', got %r" % value)
        out[key] = value
    return out


def _flag(v, name):
    s = str(v).strip().upper()
    if s in ('YES', 'TRUE', 'ON', '1'):
        return True
    if s in ('NO', 'FALSE', 'OFF', '0'):
        return False
    raise ValueError('%s must be YES or NO, got %r' % (name, v))


def _limit(v, name):
    if v is None:
        return None
    try:
        n = int(v)
    except ValueError:
        raise ValueError('%s must be a whole number, got %r' % (name, v))
    if n < 0:
        raise ValueError('%s must be 0 or more, got %r' % (name, v))
    return n


def _check_srs(text):
    """text, after checking with osgeo.osr (when it's there) that GDAL knows
    the CRS. GDAL reads it with SetFromUserInput, in longitude, latitude
    order, so EPSG:4326 works as it is."""
    try:
        from osgeo import osr
    except ImportError:
        return text
    with warnings.catch_warnings():
        # GDAL 3.x warns that exceptions will be on by default in 4.0. The
        # call below works either way, and the host's setting isn't ours.
        warnings.simplefilter('ignore', FutureWarning)
        srs = osr.SpatialReference()
        try:
            ok = srs.SetFromUserInput(text) == 0
        except RuntimeError:
            ok = False
    if not ok:
        raise ValueError('CRS %r is not one GDAL knows' % text)
    return text


def _dims(g):
    return _wkb._dim_of(g)


def _pad(g, d):
    """g with every position at least d values long: 0 for a missing Z or M."""
    t = g['type']
    if t == 'GeometryCollection':
        return {'type': t, 'geometries': [_pad(m, d) for m in g['geometries']]}
    depth = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}[t]

    def walk(c, k):
        if k == 0:
            return c + [0.0] * (d - len(c)) if c else c
        return [walk(x, k - 1) for x in c]
    return {'type': t, 'coordinates': walk(g['coordinates'], depth)}


def _promote(wkb):
    """The ISO WKB of a Point, LineString or Polygon as that of a one-part
    MultiPoint, MultiLineString or MultiPolygon: a header and a count of 1
    in front of it. _wkb.dumps writes little-endian, and the multi type is
    the single one plus 3, with Z and M (1004 for 1001, 3006 for 3003)."""
    code = struct.unpack_from('<I', wkb, 1)[0]
    return struct.pack('<BII', 1, code + 3, 1) + wkb


def _empty_point_in_multipoint(g):
    t = g['type']
    if t == 'GeometryCollection':
        return any(_empty_point_in_multipoint(m) for m in g['geometries'])
    return t == 'MultiPoint' and any(not p for p in g['coordinates'])


def geometry_type(types, z, m):
    """The OGR type name for a layer of strings of these types: one type,
    the multi type for singles and multis of one kind, or GEOMETRY."""
    kinds = set(_MULTI.get(t, t) for t in types)
    if not types:
        name = 'GEOMETRY'
    elif len(types) == 1:
        name = next(iter(types)).upper()
    elif len(kinds) == 1:
        name = kinds.pop().upper()
    else:
        name = 'GEOMETRY'
    return name + (' ZM' if z and m else ' Z' if z else ' M' if m else '')


class _Reader(object):
    """What a layer needs to turn its strings into OGR features.

    The type scan decodes every string, so it keeps what it got, the WKB of
    each, up to CACHE_BYTES, and reading the features then decodes nothing
    again. The cache lives as long as the layer, which helps QGIS: it reads
    a layer again each time the map is drawn. An entry holds its string, so
    a source that changed under it is decoded again.
    """

    def __init__(self, options):
        self.read = {'checksum': options.get('checksum', False), 'max_length': options.get('max_length'),
                     'max_positions': options.get('max_positions')}
        self.promote = False
        self.dims = 2
        self.cache = {}
        self.cached = 0

    def raw(self, s):
        """(geometry type, values per position, WKB, error code) for one
        string, as it is: all None for a missing or empty one."""
        if s is None or s == '':
            return None, None, None, None
        try:
            g = geotini.decode(s, **self.read)
        except GeotiniError as e:
            return None, None, None, e.code
        if _empty_point_in_multipoint(g):
            # OGR reads no empty Point inside a MultiPoint from WKB, and
            # would leave the feature without a geometry, unsaid.
            return None, None, None, 'UNSUPPORTED_GEOMETRY'
        return g['type'], _dims(g), _wkb.dumps(g), None

    def geometry(self, key, s):
        """(WKB or None, error code or None) for the string s of feature key."""
        hit = self.cache.get(key)
        t, d, wkb, code = hit[1] if hit is not None and hit[0] == s else self.raw(s)
        if wkb is None:
            return None, code
        if self.dims > 2 and d not in (0, self.dims):
            g = geotini.decode(s, **self.read)
            if self.promote and t in _MULTI:
                g = {'type': _MULTI[t], 'coordinates': [g['coordinates']]}
            return _wkb.dumps(_pad(g, self.dims)), None
        if self.promote and t in _MULTI:
            wkb = _promote(wkb)
        return wkb, None

    def scan(self, items, wanted):
        """Sets the layer's geometry type: from GEOMETRY_TYPE, or from the
        strings, (key, string) pairs, when it's AUTO. Returns the OGR type
        name."""
        if wanted.upper() != 'AUTO':
            return wanted
        types, z, m = set(), False, False
        for key, s in items:
            r = self.raw(s)
            if r[0] is not None:
                types.add(r[0])
                z = z or r[1] >= 3
                m = m or r[1] == 4
            if self.cached < CACHE_BYTES and s:
                self.cache[key] = (s, r)
                self.cached += 100 + len(s) + (len(r[2]) if r[2] else 0)
        name = geometry_type(types, z, m)
        self.promote = len(types) > 1 and len(set(_MULTI.get(t, t) for t in types)) == 1
        self.dims = 4 if m else 3 if z else 2
        return name


class FileLayer(BaseLayer):
    """A .geotini file: one string per line."""

    def __init__(self, path, options):
        self.path = path
        self.name = os.path.splitext(os.path.basename(path))[0]
        self.fid_name = ''
        self.header = {}
        self.first = 1  # line number of the first string line
        with open(path, 'rb') as f:
            head = f.readline().decode('utf-8').strip()
        if head.startswith(HEADER) and (len(head) == len(HEADER) or head[len(HEADER)].isspace()):
            self.header = parse_header(head)
        crs = options.get('crs') or self.header.get('crs')
        if self.header.get('checksum') == 'required' and 'checksum' not in options:
            options = dict(options, checksum=True)
        self.reader = _Reader(options)
        self.count = None
        self.fields = [{'name': 'geotini', 'type': 'String'}, {'name': ERROR_FIELD, 'type': 'String'}]
        gtype = self.reader.scan(self._strings(), options.get('geometry_type', 'AUTO'))
        field = {'name': '', 'type': gtype}
        if crs:
            field['srs'] = _check_srs(crs)
        self.geometry_fields = [field]
        self.metadata = dict(('GEOTINI_' + k.upper(), v) for k, v in self.header.items())

    def _lines(self):
        """(line number, string) for every line that holds a string."""
        with open(self.path, 'rb') as f:
            for n, raw in enumerate(f, 1):
                s = raw.decode('utf-8', 'replace').strip()
                if not s or s.startswith('#'):
                    continue
                yield n, s

    def _strings(self):
        count = 0
        for n, s in self._lines():
            count += 1
            yield n, s
        self.count = count

    def test_capability(self, cap):
        if cap == BaseLayer.StringsAsUTF8:
            return True
        if cap == BaseLayer.FastFeatureCount:
            return self.count is not None and self.attribute_filter is None and self.spatial_filter is None
        return False

    def feature_count(self, force_computation):
        if self.count is not None and self.attribute_filter is None and self.spatial_filter is None:
            return self.count
        return super(FileLayer, self).feature_count(force_computation)

    def __iter__(self):
        for n, s in self._lines():
            wkb, code = self.reader.geometry(n, s)
            yield {'type': 'OGRFeature', 'id': n, 'fields': {'geotini': s, ERROR_FIELD: code},
                   'geometry_fields': {'': wkb}}


# OGR field types (ogr.OFTInteger and the rest) as the Python driver API names them.
_FIELD_TYPES = {0: 'Integer', 2: 'Real', 4: 'String', 8: 'Binary', 9: 'Date', 10: 'Time', 11: 'DateTime',
                12: 'Integer64'}


class SourceLayer(BaseLayer):
    """A text field of a layer of any OGR source, as geometries."""

    def __init__(self, inner, options):
        from osgeo import ogr
        self.inner = inner
        self.name = inner.GetName()
        self.fid_name = inner.GetFIDColumn() or ''
        defn = inner.GetLayerDefn()
        column = options.get('column', 'geotini')
        self.index = defn.GetFieldIndex(column)
        if self.index < 0:
            raise ValueError('layer %s has no field %s; set the COLUMN open option' % (self.name, column))
        if defn.GetFieldDefn(self.index).GetType() != ogr.OFTString:
            raise ValueError('field %s of layer %s is not text' % (column, self.name))
        self.names, self.fields, self.lists = [], [], set()
        for i in range(defn.GetFieldCount()):
            fd = defn.GetFieldDefn(i)
            t = fd.GetType()
            self.names.append(fd.GetName())
            if t not in _FIELD_TYPES:
                self.lists.add(i)  # list types: kept as their text
            field = {'name': fd.GetName(), 'type': _FIELD_TYPES.get(t, 'String')}
            if fd.GetSubType() == ogr.OFSTBoolean:
                field['type'] = 'Boolean'
            self.fields.append(field)
        if ERROR_FIELD in self.names:
            raise ValueError('layer %s already has a field %s' % (self.name, ERROR_FIELD))
        self.fields.append({'name': ERROR_FIELD, 'type': 'String'})
        self.reader = _Reader(options)
        gtype = self.reader.scan(self._strings(), options.get('geometry_type', 'AUTO'))
        field = {'name': '', 'type': gtype}
        if options.get('crs'):
            field['srs'] = _check_srs(options['crs'])
        self.geometry_fields = [field]

    def _strings(self):
        self.inner.ResetReading()
        for f in self.inner:
            yield f.GetFID(), f.GetFieldAsString(self.index) if f.IsFieldSetAndNotNull(self.index) else None

    def test_capability(self, cap):
        if cap == BaseLayer.StringsAsUTF8:
            return True
        if cap == BaseLayer.FastFeatureCount:
            return self.attribute_filter is None and self.spatial_filter is None and \
                bool(self.inner.TestCapability('FastFeatureCount'))
        return False

    def feature_count(self, force_computation):
        if self.attribute_filter is None and self.spatial_filter is None:
            return self.inner.GetFeatureCount(force_computation)
        return super(SourceLayer, self).feature_count(force_computation)

    def __iter__(self):
        self.inner.ResetReading()
        for f in self.inner:
            values = {}
            for i, name in enumerate(self.names):
                if not f.IsFieldSetAndNotNull(i):
                    values[name] = None
                elif i in self.lists or self.fields[i]['type'] in ('Date', 'Time', 'DateTime'):
                    values[name] = f.GetFieldAsString(i)
                elif self.fields[i]['type'] == 'Binary':
                    values[name] = bytes(f.GetFieldAsBinary(i))
                else:
                    values[name] = f.GetField(i)
            s = values[self.names[self.index]]
            wkb, code = self.reader.geometry(f.GetFID(), s)
            values[ERROR_FIELD] = code
            yield {'type': 'OGRFeature', 'id': f.GetFID(), 'fields': values, 'geometry_fields': {'': wkb}}


class Dataset(BaseDataset):
    def __init__(self, layers, inner=None):
        self.layers = layers
        self.inner = inner
        self.metadata = {'GEOTINI_CODEC': '%s %s, %s' % (geotini.__version__, getattr(
            geotini, 'implementation', 'pure'), SOURCE)}

    def close(self):
        self.layers = []
        self.inner = None


def _options(open_options):
    o = dict((k.upper(), v) for k, v in (open_options or {}).items())
    out = {}
    if 'CRS' in o:
        out['crs'] = o['CRS']
    if 'CHECKSUM' in o:
        out['checksum'] = _flag(o['CHECKSUM'], 'CHECKSUM')
    out['max_length'] = _limit(o.get('MAX_LENGTH'), 'MAX_LENGTH')
    out['max_positions'] = _limit(o.get('MAX_POSITIONS'), 'MAX_POSITIONS')
    out['geometry_type'] = o.get('GEOMETRY_TYPE', 'AUTO')
    if 'COLUMN' in o:
        out['column'] = o['COLUMN']
    if 'LAYER' in o:
        out['layer'] = o['LAYER']
    return out


class Driver(BaseDriver):
    def identify(self, filename, first_bytes, open_flags, open_options=None):
        if open_flags & OF_RASTER and not open_flags & OF_VECTOR:
            return False
        if filename.upper().startswith(PREFIX):
            return True
        return filename.lower().endswith(EXTENSION)

    def open(self, filename, first_bytes, open_flags, open_options=None):
        if not self.identify(filename, first_bytes, open_flags):
            return None
        if open_flags & OF_UPDATE:
            # Read-only. None, not an error: QGIS tries to open every layer
            # for update first, then read-only.
            return None
        options = _options(open_options)
        if filename.upper().startswith(PREFIX):
            from osgeo import gdal
            target = filename[len(PREFIX):]
            with warnings.catch_warnings():
                warnings.simplefilter('ignore', FutureWarning)
                try:
                    inner = gdal.OpenEx(target, gdal.OF_VECTOR)
                except RuntimeError:
                    inner = None
            if inner is None:
                raise ValueError('GDAL could not open %s' % target)
            if 'layer' in options:
                layer = inner.GetLayerByName(options['layer'])
                if layer is None:
                    raise ValueError('%s has no layer %s' % (target, options['layer']))
            else:
                if inner.GetLayerCount() < 1:
                    raise ValueError('%s has no layers' % target)
                layer = inner.GetLayer(0)
            return Dataset([SourceLayer(layer, options)], inner)
        return Dataset([FileLayer(filename, options)])
