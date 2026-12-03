"""GeoArrow arrays to and from columns of geotini strings, with pyarrow.

    from geotini.geoarrow import to_geoarrow, from_geoarrow, to_field

    to_geoarrow(strings)                 -> a GeoArrow array (native layout)
    to_geoarrow(strings, encoding='wkb') -> a GeoArrow WKB array
    from_geoarrow(array)                 -> a pyarrow string array

Needs pyarrow and numpy (pip install geotini[geoarrow]). With the
geoarrow-types package installed (geoarrow-pyarrow brings it), the arrays
are its extension types, geoarrow.point to geoarrow.multipolygon and
geoarrow.wkb, so their type survives Parquet, IPC and the libraries that
read GeoArrow. Without it they're the plain storage arrays, and
to_field() gives the pa.Field with the GeoArrow extension metadata to put
them in a table with.

The native layout is the compiled module's ragged layout, so decoding a
column into it takes one call into Rust and no Python object per
coordinate. Z and M are kept: the coordinates are xy, xyz or xyzm. An XYM
array raises ValueError on encoding unless m='drop', because geotini
can't hold M without Z.
"""

import numpy as np
import pyarrow as pa

import geotini
from geotini import _arrays, _wkb

try:
    import geoarrow.types as _gt
except ImportError:  # the storage arrays and to_field() still work
    _gt = None

__all__ = ['to_geoarrow', 'from_geoarrow', 'to_field', 'extension_name']

_DIMS = {2: 'xy', 3: 'xyz', 4: 'xyzm'}
_NAMES = {'Point': 'geoarrow.point', 'LineString': 'geoarrow.linestring', 'Polygon': 'geoarrow.polygon',
          'MultiPoint': 'geoarrow.multipoint', 'MultiLineString': 'geoarrow.multilinestring',
          'MultiPolygon': 'geoarrow.multipolygon'}
_TYPES = dict((v, k) for k, v in _NAMES.items())
# The child field names the GeoArrow spec suggests, outermost first.
_FIELDS = {'Point': [], 'LineString': ['vertices'], 'MultiPoint': ['points'], 'Polygon': ['rings', 'vertices'],
           'MultiLineString': ['linestrings', 'vertices'], 'MultiPolygon': ['polygons', 'rings', 'vertices']}


def _storage_type(name, dim):
    t = pa.list_(pa.field(_DIMS[dim], pa.float64(), nullable=False), dim)
    for f in reversed(_FIELDS[name]):
        t = pa.list_(pa.field(f, t, nullable=False))
    return t


def _metadata(crs):
    import json
    if crs is None:
        return b'{}'
    if hasattr(crs, 'to_json_dict'):  # a pyproj CRS
        crs = crs.to_json_dict()
    elif not isinstance(crs, (str, dict)):
        crs = str(crs)
    return json.dumps({'crs': crs}).encode('utf-8')


def _extension_type(name, dim, crs):
    """geoarrow-types' extension type, or None without it."""
    if _gt is None:
        return None
    if name == 'WKB':
        return _gt.wkb(crs=crs).to_pyarrow()
    return getattr(_gt, name.lower())(dimensions=_DIMS[dim], coord_type='interleaved', crs=crs).to_pyarrow()


def extension_name(name):
    """The GeoArrow extension name of a geometry type name, or of 'WKB'."""
    return 'geoarrow.wkb' if name == 'WKB' else _NAMES[name]


def to_field(name, array, crs=None, nullable=True):
    """A pa.Field for a GeoArrow array, with the GeoArrow extension metadata
    (ARROW:extension:name and ARROW:extension:metadata) on its storage type,
    for pyarrow without geoarrow-types. crs is a string (such as
    'OGC:CRS84'), a PROJJSON dict or a pyproj CRS."""
    t = array.type
    if isinstance(t, pa.ExtensionType):
        ext, t = t.extension_name, t.storage_type
    elif pa.types.is_binary(t) or pa.types.is_large_binary(t):
        ext = 'geoarrow.wkb'
    else:
        ext = _NAMES[_layout(t, None)[0]]
    return pa.field(name, t, nullable=nullable,
                    metadata={b'ARROW:extension:name': ext.encode('ascii'),
                              b'ARROW:extension:metadata': _metadata(crs)})


def _strings(values):
    if isinstance(values, (pa.Array, pa.ChunkedArray)):
        return values.to_pylist()
    if isinstance(values, np.ndarray):
        return values.ravel().tolist()
    return list(values)


def _validity(valid):
    if valid.all():
        return None
    return pa.array(valid, pa.bool_()).buffers()[1]


def _assemble(t, coords, offsets, length, validity):
    """An array of storage type t from flat coords and offsets, outermost first."""
    if pa.types.is_fixed_size_list(t):
        values = pa.array(np.ascontiguousarray(coords, dtype=np.float64).ravel(), pa.float64())
        return pa.Array.from_buffers(t, length, [validity], children=[values])
    o = np.ascontiguousarray(offsets[0])
    if o[-1] > 2 ** 31 - 1:
        raise ValueError('the column has more than 2^31 - 1 parts at one level for 32-bit offsets')
    child = _assemble(t.value_type, coords, offsets[1:], int(o[-1]), None)
    return pa.Array.from_buffers(t, length, [validity, pa.py_buffer(o.astype(np.int32))], children=[child])


def _common(types):
    """decode_ragged's choice of one type for a mix: Multi when X and MultiX mix."""
    names = set(types)
    if len(names) == 1:
        return names.pop()
    multi = set(n if n.startswith('Multi') else 'Multi' + n for n in names)
    if len(multi) == 1 and 'GeometryCollection' not in names:
        return multi.pop()
    return None


def to_geoarrow(strings, encoding='native', geometry_type=None, crs=None, extension=None, checksum=False,
                max_length=None, max_positions=None):
    """A column of geotini strings as a GeoArrow array.

    strings is a pyarrow string array (chunked or not), a numpy array or
    any sequence of str; None (and NaN) give a null. encoding='native'
    gives one of geoarrow.point to geoarrow.multipolygon, with interleaved
    coordinates: geometry_type picks it, else the strings' own type (a mix
    of X and MultiX gives MultiX), and a GeometryCollection or a mix of
    other types raises ValueError. encoding='wkb' gives geoarrow.wkb, ISO
    WKB, which holds any mix. The dimension is the largest among the
    strings; an empty geometry fits any.

    extension: None for geoarrow-types' extension array when it's
    installed, False for the storage array, True to require the extension.
    crs goes into the extension type (geotini strings carry none). The
    decoder options are geotini.decode's, for each string; an error has an
    `index` attribute, its position in the column.
    """
    if encoding not in ('native', 'wkb'):
        raise ValueError("encoding must be 'native' or 'wkb', got %r" % (encoding,))
    if extension and _gt is None:
        raise ImportError('extension=True needs the geoarrow-types package')
    if geometry_type is not None and geometry_type not in _NAMES:
        raise ValueError('geometry_type must be one of %s, got %r' % (', '.join(sorted(_NAMES)), geometry_type))
    opts = _arrays.decode_opts(checksum, max_length, max_positions)
    values = _strings(strings)
    n = len(values)
    vals, where = _arrays.split(values)
    valid = np.zeros(n, dtype=bool)
    valid[where] = True
    if encoding == 'wkb':
        wkb = _arrays.decode_wkb(vals, opts, where)
        full = [None] * n
        for i, w in zip(where.tolist(), wkb):
            full[i] = w
        storage = pa.array(full, pa.binary())
        ext = _extension_type('WKB', 0, crs) if extension is not False else None
        return pa.ExtensionArray.from_storage(ext, storage) if ext is not None else storage
    name, dim, coords, offsets = _decode_native(vals, where, geometry_type, opts)
    coords = coords.reshape(-1, dim)
    # Nulls: a NaN position for a Point, an empty list for the rest.
    if not valid.all():
        if name == 'Point':
            full = np.full((n, dim), np.nan)
            full[where] = coords
            coords = full
        else:
            lengths = np.zeros(n, dtype=np.int64)
            lengths[where] = np.diff(offsets[-1])
            top = np.zeros(n + 1, dtype=np.int64)
            np.cumsum(lengths, out=top[1:])
            offsets = offsets[:-1] + (top,)
    ext = _extension_type(name, dim, crs) if extension is not False else None
    t = ext.storage_type if ext is not None else _storage_type(name, dim)
    storage = _assemble(t, coords, tuple(reversed(offsets)), n, _validity(valid))
    return pa.ExtensionArray.from_storage(ext, storage) if ext is not None else storage


def _decode_native(vals, where, geometry_type, opts):
    """(name, dim, flat coords, offsets innermost first) for a column of str."""
    nat = _arrays.compiled()
    if nat is not None and all(isinstance(s, str) for s in vals):
        try:
            name, dim, coords, offsets = nat.decode_ragged(vals, geometry_type, None, **opts)
        except geotini.GeotiniError:
            _arrays.first_error(vals, where, opts)
            raise
        except ValueError as e:
            i = getattr(e, 'index', None)
            if i is not None:
                # Not a decoding error: a collection, or a dimension.
                _arrays.first_error(vals[:i + 1], where[:i + 1], opts)
                raise ValueError("item %d: %s; encoding='wkb' holds any geometry"
                                 % (where[i], str(e).split(': ', 1)[-1]))
            raise
        return name, dim, np.asarray(coords), tuple(np.asarray(o) for o in offsets)
    geoms = []
    for s, i in zip(vals, where.tolist()):
        try:
            geoms.append(geotini.decode(s, **opts))
        except Exception as e:
            raise _arrays.index_error(e, i)
    name = geometry_type or (_common(g['type'] for g in geoms) if geoms else 'Point')
    if name is None or name == 'GeometryCollection':
        raise ValueError("the strings mix geometry types, or hold a GeometryCollection, which have no GeoArrow "
                         "native layout; encoding='wkb' holds any geometry")
    dim = max([_wkb._dim_of(g) for g in geoms] + [2])
    try:
        coords, offsets = _arrays.ragged_from_dicts(geoms, name, dim)
    except ValueError as e:
        raise ValueError("%s; encoding='wkb' holds any geometry" % e)
    return name, dim, coords.ravel(), offsets


def _layout(t, name):
    """(geometry type name, levels) of a GeoArrow native storage type."""
    levels = 0
    while pa.types.is_list(t) or pa.types.is_large_list(t):
        levels += 1
        t = t.value_type
    if not (pa.types.is_fixed_size_list(t) or pa.types.is_struct(t)):
        raise TypeError('not a GeoArrow array: %s' % t)
    if name is None:
        name = {0: 'Point', 3: 'MultiPolygon'}.get(levels)
        if name is None:
            raise ValueError('a %d-level GeoArrow array could be %s; pass geometry_type'
                             % (levels, ' or '.join(n for n, k in sorted(_arrays.LEVELS.items()) if k == levels)))
    if _arrays.LEVELS[name] != levels:
        raise ValueError('a %s array has %d levels of lists, not %d' % (name, _arrays.LEVELS[name], levels))
    return name, levels


def _coords(arr):
    """(values as (n, dims) float64, dims string) of a coordinate array."""
    t = arr.type
    if pa.types.is_fixed_size_list(t):
        dims = t.value_field.name if t.value_field.name in ('xy', 'xyz', 'xym', 'xyzm') else \
            {2: 'xy', 3: 'xyz', 4: 'xyzm'}[t.list_size]
        # .values, sliced by hand: flatten() leaves out the null slots.
        k = t.list_size
        values = arr.values.slice(arr.offset * k, len(arr) * k).to_numpy(zero_copy_only=False)
        return values.reshape(-1, k), dims
    names = [t.field(i).name for i in range(t.num_fields)]
    dims = ''.join(names)
    if dims not in ('xy', 'xyz', 'xym', 'xyzm'):
        raise ValueError('GeoArrow coordinates must be x, y, z, m fields, got %s' % names)
    cols = [f.to_numpy(zero_copy_only=False) for f in arr.flatten()]
    return np.column_stack(cols).astype(np.float64) if cols[0].size else np.zeros((0, len(cols))), dims


def _ragged(arr, levels):
    """(coords, offsets innermost first, dims) of a native array, from its
    offsets and values, so a sliced array gives offsets that start at 0."""
    offsets = []
    for _ in range(levels):
        o = arr.offsets.to_numpy(zero_copy_only=False).astype(np.int64)
        start = int(o[0])
        offsets.append(o - start)
        arr = arr.values.slice(start, int(o[-1]) - start)
    coords, dims = _coords(arr)
    return coords, tuple(reversed(offsets)), dims


def from_geoarrow(array, geometry_type=None, precision=None, z_precision=None, m_precision=None, checksum=None,
                  favor=None, m='keep'):
    """A GeoArrow array as a pyarrow string array of geotini strings.

    array is a GeoArrow extension array (native or WKB), or a storage array:
    a binary array is read as WKB (ISO or EWKB), and a list array as the
    native layout, interleaved or separated. A storage array whose type
    could be two geometry types (LineString and MultiPoint, Polygon and
    MultiLineString) needs geometry_type. A chunked array gives a chunked
    array. Nulls stay null. The other options are geotini.encode's, and
    m='drop' leaves M out (an XYM array needs it).
    """
    _wkb.check_m(m)
    opts = _arrays.encode_opts(precision, z_precision, m_precision, checksum, favor)
    if isinstance(array, pa.ChunkedArray):
        return pa.chunked_array([_from(c, geometry_type, opts, m) for c in array.chunks], pa.string())
    return _from(array, geometry_type, opts, m)


def _from(array, geometry_type, opts, m):
    t = array.type
    name = geometry_type
    if isinstance(t, pa.ExtensionType):
        ext = t.extension_name
        array = array.storage
        t = array.type
        if ext in _TYPES:
            name = name or _TYPES[ext]
        elif ext not in ('geoarrow.wkb',):
            raise ValueError('%s arrays are not supported; geoarrow.wkb and the native types are' % ext)
    if pa.types.is_binary(t) or pa.types.is_large_binary(t) or str(t) == 'binary_view':
        return pa.array(_arrays.encode_wkb(array.to_pylist(), opts, m), pa.string())
    name, levels = _layout(t, name)
    coords, offsets, dims = _ragged(array, levels)
    if 'm' in dims:
        if dims == 'xym' and m == 'keep':
            raise _wkb.xym_error()
        if m == 'drop':
            coords = coords[:, :len(dims) - 1]
    coords = np.ascontiguousarray(coords, dtype=np.float64)
    nat = _arrays.compiled()
    if nat is not None and name == 'Point' and _arrays.partly_nan(coords) is not None:
        nat = None  # the pure way refuses a Point that's partly NaN
    if nat is not None:
        try:
            strings = nat.encode_ragged(name, coords, offsets, **opts)
        except ValueError as e:
            i = getattr(e, 'index', None)
            if i is not None and array.is_null()[i].as_py():
                # A null's storage is only a placeholder; encode the rest
                # the slow way rather than fail on it.
                strings = None
            else:
                raise
    else:
        strings = None
    if strings is None:
        valid = ~array.is_null().to_numpy(zero_copy_only=False)
        geoms = _arrays.dicts_from_ragged(name, coords, offsets)
        strings = [None] * len(geoms)
        idx = np.nonzero(valid)[0]
        for i, s in zip(idx.tolist(), _arrays.encode_dicts([geoms[i] for i in idx], opts, idx)):
            strings[i] = s
    if array.null_count:
        nulls = array.is_null().to_numpy(zero_copy_only=False)
        strings = [None if k else s for s, k in zip(strings, nulls.tolist())]
    return pa.array(strings, pa.string())
