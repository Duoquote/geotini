"""DuckDB: geotini functions in SQL, as vectorized Python UDFs.

    import duckdb
    import geotini.duckdb

    con = duckdb.connect()
    geotini.duckdb.register(con, encode={'precision': 6}, to=6)
    con.sql("SELECT geotini_encode(ST_AsWKB(geom)) FROM buildings")
    con.sql("SELECT ST_GeomFromWKB(geotini_decode(shape)) FROM t")

Needs DuckDB 1.1 or newer, pyarrow and numpy (pip install
geotini[duckdb]). The functions are arrow UDFs: DuckDB hands each one a
batch of rows (2,048 at a time) as a pyarrow array, and they go through the
same vectorized paths as the other adapters. NULL gives NULL.

The functions, all with the prefix (geotini_ by default):

- geotini_encode(BLOB) -> VARCHAR: WKB (ISO or EWKB, as ST_AsWKB, Shapely
  and GDAL write it) or GeoJSON text as a BLOB. A string literal is cast to
  BLOB on its own, so geotini_encode('{"type": "Point", ...}') works; a
  VARCHAR column takes geotini_encode_geojson.
- geotini_encode_geojson(VARCHAR) -> VARCHAR: GeoJSON text.
- geotini_decode(VARCHAR) -> BLOB: ISO WKB, for ST_GeomFromWKB, or a cast
  to GEOMETRY where DuckDB has that type built in.
- geotini_decode_geojson(VARCHAR) -> VARCHAR: GeoJSON text.
- geotini_canonical(VARCHAR) -> VARCHAR: the canonical string, at `to` if
  register() was given one. That's the one to compare, join or GROUP BY
  strings from elsewhere on.

DuckDB's Python functions have one signature per name, so the options are
fixed when they're registered: register() twice with another prefix for
another set.
"""

import json

import duckdb
import pyarrow as pa

import geotini
from geotini import _arrays, _wkb

__all__ = ['register', 'FUNCTIONS']

FUNCTIONS = ('encode', 'encode_geojson', 'decode', 'decode_geojson', 'canonical')

_ENCODE_KEYS = ('precision', 'z_precision', 'm_precision', 'checksum', 'favor')
_DECODE_KEYS = ('checksum', 'max_length', 'max_positions')


def _options(given, keys, what):
    given = dict(given or {})
    bad = sorted(set(given) - set(keys))
    if bad:
        raise TypeError('%s options are %s, not %s' % (what, ', '.join(keys), ', '.join(bad)))
    return given


def _texts(arr):
    return arr.to_pylist()


def _encode_blobs(values, opts, m):
    """BLOBs of WKB or GeoJSON text as geotini strings."""
    out = [None] * len(values)
    wkb, wkb_at = [], []
    for i, b in enumerate(values):
        if b is None:
            continue
        if b.lstrip()[:1] == b'{':
            try:
                g = json.loads(b.decode('utf-8'))
                out[i] = geotini.encode(_wkb.strip_m(g) if m == 'drop' else g, **opts)
            except Exception as e:
                raise _arrays.index_error(e, i)
        else:
            wkb.append(b)
            wkb_at.append(i)
    if wkb:
        try:
            done = _arrays.encode_wkb(wkb, opts, m)
        except Exception as e:
            if hasattr(e, 'index'):
                e.index = wkb_at[e.index]
            raise
        for i, s in zip(wkb_at, done):
            out[i] = s
    return out


def _encode_json(values, opts, m):
    out = [None] * len(values)
    for i, t in enumerate(values):
        if t is None:
            continue
        try:
            g = json.loads(t)
            out[i] = geotini.encode(_wkb.strip_m(g) if m == 'drop' else g, **opts)
        except Exception as e:
            raise _arrays.index_error(e, i)
    return out


def register(con, encode=None, decode=None, to=None, m='keep', prefix='geotini_', replace=False):
    """Register the geotini functions on a DuckDB connection.

    encode is a dict of geotini.encode's options for the encode functions
    (precision, z_precision, m_precision, checksum, favor). decode is a dict
    of geotini.decode's for every function that reads a string (checksum,
    max_length, max_positions): set them for strings from elsewhere. to is
    canonical()'s target. m='drop' lets the encode functions take XYM by
    dropping M. replace=True removes functions of the same names first.
    Returns the names registered.
    """
    _wkb.check_m(m)
    enc = _arrays.encode_opts(**_options(encode, _ENCODE_KEYS, 'encode'))
    dec = _arrays.decode_opts(**_options(decode, _DECODE_KEYS, 'decode'))
    geotini.canonical('4AA', to=to)
    VARCHAR = duckdb.sqltype('VARCHAR')
    BLOB = duckdb.sqltype('BLOB')

    def encode_blob(arr):
        return pa.array(_encode_blobs(_texts(arr), enc, m), pa.string())

    def encode_geojson(arr):
        return pa.array(_encode_json(_texts(arr), enc, m), pa.string())

    def decode_wkb(arr):
        vals, where = _arrays.split(_texts(arr))
        out = [None] * len(arr)
        for i, w in zip(where.tolist(), _arrays.decode_wkb(vals, dec, where)):
            out[i] = w
        return pa.array(out, pa.binary())

    def decode_geojson(arr):
        out = []
        for i, s in enumerate(_texts(arr)):
            if s is None:
                out.append(None)
                continue
            try:
                out.append(json.dumps(geotini.decode(s, **dec), separators=(',', ':')))
            except Exception as e:
                raise _arrays.index_error(e, i)
        return pa.array(out, pa.string())

    def canonical(arr):
        vals, where = _arrays.split(_texts(arr))
        out = [None] * len(arr)
        for i, s in zip(where.tolist(), _arrays.canonical_column(vals, to, dec, where)):
            out[i] = s
        return pa.array(out, pa.string())

    table = (('encode', encode_blob, BLOB, VARCHAR), ('encode_geojson', encode_geojson, VARCHAR, VARCHAR),
             ('decode', decode_wkb, VARCHAR, BLOB), ('decode_geojson', decode_geojson, VARCHAR, VARCHAR),
             ('canonical', canonical, VARCHAR, VARCHAR))
    names = []
    for suffix, fn, arg, ret in table:
        name = prefix + suffix
        if replace:
            try:
                con.remove_function(name)
            except Exception:
                pass
        con.create_function(name, fn, [arg], ret, type='arrow')
        names.append(name)
    return names
