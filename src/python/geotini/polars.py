"""Polars: a .geotini namespace on expressions and Series.

    import polars as pl
    import geotini.polars               # registers the namespace

    df.with_columns(wkb=pl.col('shape').geotini.decode())       # Binary, ISO WKB
    df.with_columns(shape=pl.col('wkb').geotini.encode(precision=6))
    df.with_columns(key=pl.col('shape').geotini.canonical(to=6))
    series.geotini.decode('geoarrow')                           # nested lists

Needs Polars 1.0 or newer and numpy (pip install geotini[polars]); the
'geoarrow' format and encoding nested lists need pyarrow too.

decode formats:
- 'wkb' (the default): a Binary column of ISO WKB, the format polars-st
  (and GeoPandas, Shapely, DuckDB) read. polars-st keeps its geometries as
  WKB in Binary columns, so its columns encode as they are.
- 'geojson': a String column of GeoJSON text.
- 'geoarrow': GeoArrow's native layout as Polars types: Array(Float64, 2)
  for a Point, a List of those for a LineString, and so on. An expression
  needs geometry_type and dim, so Polars knows the type before it runs;
  a Series works them out from the strings.

encode takes a Binary column of WKB or EWKB, a String column of GeoJSON
text, or a nested List/Array column in GeoArrow's native layout (with
geometry_type when the nesting could be two types). Nulls stay null.

Each runs once per batch of rows (map_batches), through the same
vectorized paths as geotini.shapely and geotini.geoarrow.
"""

import json

import polars as pl

import geotini
from geotini import _arrays, _wkb

__all__ = ['decode', 'encode', 'canonical', 'GeotiniExpr', 'GeotiniSeries']

_FORMATS = ('wkb', 'geojson', 'geoarrow')


def _geoarrow_dtype(geometry_type, dim):
    t = pl.Array(pl.Float64, dim)
    for _ in range(_arrays.LEVELS[geometry_type]):
        t = pl.List(t)
    return t


def decode(series, format='wkb', geometry_type=None, dim=None, checksum=False, max_length=None,
           max_positions=None):
    """A Series of geotini strings decoded to `format` (see the module).
    The decoder options are geotini.decode's, for each string; an error's
    `index` attribute is the string's position in the Series."""
    if format not in _FORMATS:
        raise ValueError('format must be one of %s, got %r' % (', '.join(_FORMATS), format))
    opts = _arrays.decode_opts(checksum, max_length, max_positions)
    values = series.to_list()
    if format == 'geoarrow':
        from geotini import geoarrow
        arr = geoarrow.to_geoarrow(values, geometry_type=geometry_type, extension=False, **opts)
        out = pl.Series(series.name, arr)
        if dim is not None and geometry_type is not None:
            out = out.cast(_geoarrow_dtype(geometry_type, dim))
        return out
    vals, where = _arrays.split(values)
    full = [None] * len(values)
    if format == 'wkb':
        for i, w in zip(where.tolist(), _arrays.decode_wkb(vals, opts, where)):
            full[i] = w
        return pl.Series(series.name, full, dtype=pl.Binary)
    dec = geotini.decode
    dumps = json.dumps
    for s, i in zip(vals, where.tolist()):
        try:
            full[i] = dumps(dec(s, **opts), separators=(',', ':'))
        except Exception as e:
            raise _arrays.index_error(e, i)
    return pl.Series(series.name, full, dtype=pl.String)


def encode(series, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None,
           geometry_type=None, m='keep'):
    """A Series of geometries (WKB, GeoJSON text or GeoArrow's native
    layout) as a String Series of geotini strings. The options are
    geotini.encode's; m='drop' leaves out M, which an XYM geometry needs."""
    _wkb.check_m(m)
    opts = _arrays.encode_opts(precision, z_precision, m_precision, checksum, favor)
    dtype = series.dtype
    if dtype == pl.Binary:
        out = _arrays.encode_wkb(series.to_list(), opts, m)
    elif dtype == pl.String:
        out = [None] * len(series)
        vals, where = _arrays.split(series.to_list())
        enc = geotini.encode
        loads = json.loads
        for s, i in zip(vals, where.tolist()):
            try:
                g = loads(s)
                if m == 'drop':
                    g = _wkb.strip_m(g)
                out[i] = enc(g, **opts)
            except Exception as e:
                raise _arrays.index_error(e, i)
    elif isinstance(dtype, (pl.List, pl.Array, pl.Struct)):
        from geotini import geoarrow
        arr = series.to_arrow()
        if hasattr(arr, 'combine_chunks'):
            arr = arr.combine_chunks()
        out = geoarrow.from_geoarrow(arr, geometry_type=geometry_type, m=m, **opts).to_pylist()
    else:
        raise TypeError('expected a Binary (WKB), String (GeoJSON) or List column, got %s' % dtype)
    return pl.Series(series.name, out, dtype=pl.String)


def canonical(series, to=None, checksum=False, max_length=None, max_positions=None):
    """geotini.canonical for each string of a Series: the key to compare or
    deduplicate strings by. Pass `to` (a precision, or a dict of encode's
    options) for strings from elsewhere, so every key has the settings the
    application fixed. With `to`, a column goes through the compiled
    batch functions."""
    opts = _arrays.decode_opts(checksum, max_length, max_positions)
    vals, where = _arrays.split(series.to_list())
    full = [None] * len(series)
    for i, s in zip(where.tolist(), _arrays.canonical_column(vals, to, opts, where)):
        full[i] = s
    return pl.Series(series.name, full, dtype=pl.String)


def _map(expr, fn, dtype):
    try:
        return expr.map_batches(fn, return_dtype=dtype, is_elementwise=True)
    except TypeError:  # pragma: no cover - a Polars without is_elementwise
        return expr.map_batches(fn, return_dtype=dtype)


@pl.api.register_expr_namespace('geotini')
class GeotiniExpr(object):
    """pl.col(...).geotini: decode, encode and canonical as expressions."""

    def __init__(self, expr):
        self._expr = expr

    def decode(self, format='wkb', geometry_type=None, dim=None, checksum=False, max_length=None,
               max_positions=None):
        """The strings decoded to `format`: 'wkb' (Binary), 'geojson'
        (String) or 'geoarrow' (nested lists, which needs geometry_type and
        dim here). The decoder options are geotini.decode's."""
        if format == 'geoarrow':
            if geometry_type is None or dim is None:
                raise ValueError("format='geoarrow' needs geometry_type and dim in an expression")
            dtype = _geoarrow_dtype(geometry_type, dim)
        elif format in _FORMATS:
            dtype = pl.Binary if format == 'wkb' else pl.String
        else:
            raise ValueError('format must be one of %s, got %r' % (', '.join(_FORMATS), format))
        _arrays.decode_opts(checksum, max_length, max_positions)
        return _map(self._expr, lambda s: decode(s, format, geometry_type, dim, checksum, max_length,
                                                 max_positions), dtype)

    def encode(self, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None,
               geometry_type=None, m='keep'):
        """WKB, GeoJSON text or GeoArrow nested lists as geotini strings."""
        _wkb.check_m(m)
        _arrays.encode_opts(precision, z_precision, m_precision, checksum, favor)
        return _map(self._expr, lambda s: encode(s, precision, z_precision, m_precision, checksum, favor,
                                                 geometry_type, m), pl.String)

    def canonical(self, to=None, checksum=False, max_length=None, max_positions=None):
        """The canonical string of each string, at `to` when it's given."""
        geotini.canonical('4AA', to=to)
        _arrays.decode_opts(checksum, max_length, max_positions)
        return _map(self._expr, lambda s: canonical(s, to, checksum, max_length, max_positions), pl.String)


@pl.api.register_series_namespace('geotini')
class GeotiniSeries(object):
    """series.geotini: the same as the expressions, on a Series."""

    def __init__(self, series):
        self._s = series

    def decode(self, format='wkb', geometry_type=None, dim=None, checksum=False, max_length=None,
               max_positions=None):
        return decode(self._s, format, geometry_type, dim, checksum, max_length, max_positions)

    def encode(self, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None,
               geometry_type=None, m='keep'):
        return encode(self._s, precision, z_precision, m_precision, checksum, favor, geometry_type, m)

    def canonical(self, to=None, checksum=False, max_length=None, max_positions=None):
        return canonical(self._s, to, checksum, max_length, max_positions)

    decode.__doc__ = GeotiniExpr.decode.__doc__
    encode.__doc__ = GeotiniExpr.encode.__doc__
    canonical.__doc__ = GeotiniExpr.canonical.__doc__
