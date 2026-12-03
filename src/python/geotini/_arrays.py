"""Columns of geotini strings, for the array adapters. Needs numpy.

The compiled module has two batch functions, encode_ragged and
decode_ragged, that take and return a whole column of one geometry type in
Shapely's to_ragged_array layout. This module puts columns through them:

- groups(strings) sorts a column's strings by geometry type and dimension,
  read from each string's header, so every group decodes in one call with
  its type and dimension fixed. decode_ragged left to itself would give a
  mix of Polygon and MultiPolygon back as MultiPolygons; with the type
  fixed per group, every geometry keeps its own type.
- Whatever has no ragged layout (a GeometryCollection, a header that isn't
  valid) goes the scalar way, one string at a time through geotini.decode,
  and so does everything when the compiled module isn't there.

The header is read here, from the first three characters, with the tables
of the pure decoder. It only sorts: every string is still decoded in full
by decode_ragged or decode, with the caller's decoder options, so a string
read wrongly here would be refused there, never decoded as something else.
tests/test_arrays.py checks peek() against decode() on every vector.

This module is private: its names may change with the adapters.
"""

import numpy as np

import geotini
from geotini._dec import _S2, _S3, _T2

TYPES = ('Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection')
# Shapely's type ids (shapely.GeometryType), which count LinearRing as 2.
SHAPELY_TYPE = {'Point': 0, 'LineString': 1, 'Polygon': 3, 'MultiPoint': 4, 'MultiLineString': 5, 'MultiPolygon': 6}
ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'


def compiled():
    """The compiled module when it has the batch functions, else None."""
    c = geotini._compiled
    if c is not None and hasattr(c, 'decode_ragged') and hasattr(c, 'encode_ragged'):
        return c
    return None


# The 6-bit value of each character code below 128; 64 for anything else.
_VALUE = np.full(129, 64, dtype=np.int64)
for _i, _ch in enumerate(ALPHABET):
    _VALUE[ord(_ch)] = _i
del _i, _ch


def peek(strings):
    """(types, dims) of a list of str, as int arrays: the index in TYPES and
    2, 3 or 4, read from the header. -1 for a header that can't be read
    (geotini.decode then gives the string's error)."""
    n = len(strings)
    if not n:
        return np.zeros(0, dtype=np.int64), np.zeros(0, dtype=np.int64)
    # numpy cuts each str to the first 3 characters and pads with NUL.
    u = np.array(strings, dtype='<U3').view(np.uint32).reshape(n, 3)
    v = _VALUE[np.minimum(u, 128)]
    v0, v1, v2 = v[:, 0], v[:, 1], v[:, 2]
    types = np.full(n, -1, dtype=np.int64)
    dims = np.full(n, 2, dtype=np.int64)
    ok0 = v0 < 64
    # SPEC.md section 6, the header's first bits: 0, 10, 110 and 1110.
    a = ok0 & (v0 < 32)
    types[a] = np.asarray(_T2)[(v0[a] >> 3) & 3]
    b = ok0 & (v0 >> 4 == 2)
    s2 = (v0[b] >> 2) & 3
    p6 = (v0[b] >> 1) & 1
    types[b] = np.where(s2 < 3, np.asarray(_S2 + (0,))[s2], np.where(p6 == 1, 2, 1))
    c = ok0 & (v0 >> 3 == 6)
    s3 = v0[c] & 7
    types[c] = np.where(s3 < 5, np.asarray(_S3 + (-1, -1, -1))[s3], -1)
    d = ok0 & (v0 >> 2 == 14) & (v1 < 64) & (v2 < 64)
    t = ((v0[d] & 3) << 1) | (v1[d] >> 5)
    types[d] = np.where(t < 7, t, -1)
    z = (v2[d] >> 4) & 1
    m = (v2[d] >> 3) & 1
    dims[d] = 2 + z + (m & z)
    # hasM without hasZ is refused; leave it to decode.
    bad = np.zeros(n, dtype=bool)
    bad[d] = (m == 1) & (z == 0)
    types[bad] = -1
    return types, dims


def missing(x):
    """True for a missing value in a column: None, NaN, pandas' NA and NaT."""
    if x is None:
        return True
    if isinstance(x, float):
        return x != x
    name = type(x).__name__
    return name in ('NAType', 'NaTType')


def split(values):
    """(strings, where): the non-missing values of a sequence, and their positions."""
    values = list(values)
    if all(type(x) is str or type(x) is bytes for x in values):
        return values, np.arange(len(values), dtype=np.int64)
    strings = []
    where = []
    for i, x in enumerate(values):
        if not missing(x):
            strings.append(x)
            where.append(i)
    return strings, np.asarray(where, dtype=np.int64)


def fill(n, where, values):
    """values put back at their positions in a list of n, None elsewhere."""
    if len(where) == n:
        return values
    out = [None] * n
    for i, v in zip(where.tolist(), values):
        out[i] = v
    return out


def groups(strings, scalar_types=()):
    """Sort a list of str into ragged groups and a scalar group.

    Returns (ragged, scalar): ragged is a list of (type name, dim, indices)
    for decode_ragged, scalar the indices to decode one at a time. Types in
    scalar_types (and GeometryCollection, and unreadable headers) go to the
    scalar group, and so does everything without the compiled module.
    """
    n = len(strings)
    if compiled() is None or any(not isinstance(s, str) for s in strings):
        return [], np.arange(n, dtype=np.int64)
    types, dims = peek(strings)
    key = np.where(types < 0, -1, types * 8 + dims)
    ragged = []
    scalar = [np.nonzero(types < 0)[0]]
    for k in np.unique(key[key >= 0]):
        idx = np.nonzero(key == k)[0]
        name = TYPES[k // 8]
        if name == 'GeometryCollection' or name in scalar_types:
            scalar.append(idx)
        else:
            ragged.append((name, int(k % 8), idx))
    return ragged, np.sort(np.concatenate(scalar)) if scalar else np.zeros(0, dtype=np.int64)


def decode_ragged(strings, name, dim, opts):
    """decode_ragged for one group: (coords as an (n, dim) float64 array, offsets)."""
    _, d, coords, offsets = compiled().decode_ragged(strings, name, dim, **opts)
    return np.asarray(coords).reshape(-1, d), tuple(np.asarray(o) for o in offsets)


def first_error(strings, where, opts):
    """Decode strings one at a time, in order, so the first bad one raises
    its own error, with `index` set to its position in the column. Called
    when a batch failed somewhere, so the error is the one a loop gives."""
    for s, i in zip(strings, where):
        try:
            geotini.decode(s, **opts)
        except Exception as e:
            try:
                e.index = int(i)
            except Exception:  # pragma: no cover
                pass
            raise


def decode_opts(checksum=False, max_length=None, max_positions=None):
    """The decoder options as keyword arguments, checked once up front."""
    geotini.decode('4AA', checksum=False, max_length=max_length, max_positions=max_positions)
    if checksum not in (None, False, True, 'short'):
        geotini.decode('4AA', checksum=checksum)
    return {'checksum': checksum, 'max_length': max_length, 'max_positions': max_positions}


def encode_opts(precision=None, z_precision=None, m_precision=None, checksum=None, favor=None):
    """encode's options as keyword arguments, checked once up front."""
    o = {'precision': precision, 'z_precision': z_precision, 'm_precision': m_precision,
         'checksum': checksum, 'favor': favor}
    geotini.encode({'type': 'Point', 'coordinates': []}, **o)
    return o


def degenerate(name, coords, offsets):
    """A bool per geometry of a ragged group: True where GEOS would change
    or refuse it, or None when there's none. That's a ring that isn't
    closed (GEOS closes it) or has fewer than 4 positions (GEOS pads 1 to 3
    to 4 and drops an empty one), a line of one position, and an empty part
    of a MultiLineString or MultiPolygon."""
    if name in ('Point', 'MultiPoint'):
        return None
    o = offsets[0]
    lens = np.diff(o)
    if name in ('LineString', 'MultiLineString'):
        bad = lens == 1
        if name == 'MultiLineString':
            bad |= lens == 0
    else:
        full = lens > 0
        bad = lens < 4
        if full.any():
            first = coords[o[:-1][full]]
            last = coords[o[1:][full] - 1]
            bad[full] |= np.any(first != last, axis=1)
    for level, up in enumerate(offsets[1:]):
        cs = np.concatenate([[0], np.cumsum(bad)])
        bad = cs[up[1:]] - cs[up[:-1]] > 0
        if name == 'MultiPolygon' and level == 0:
            # An empty Polygon in a MultiPolygon: from_ragged_array crashes
            # inside GEOS on it (Shapely 2.2, GEOS 3.14).
            bad |= np.diff(up) == 0
    return bad if bad.any() else None


def _reindex(e, where):
    """e, whose index is into a sublist, with the index into the column."""
    i = getattr(e, 'index', None)
    if i is not None:
        try:
            e.index = int(where[i])
        except Exception:  # pragma: no cover
            pass
    return e


def decode_wkb(strings, opts, where=None):
    """A list of str as a list of ISO WKB bytes, little-endian, the bytes
    _wkb.dumps writes for each geometry.

    With a compiled module that has decode_wkb_many, the strings go
    straight to WKB in Rust, without a dict per geometry. With an older
    one, each ragged group is decoded by decode_ragged and written out by
    _wkbcol.write, with numpy. Collections then, and everything without the
    compiled module, go through geotini.decode and _wkb.dumps. An error's
    index is where[i] for strings[i] (i without where).
    """
    from geotini import _wkb, _wkbcol
    if where is None:
        where = np.arange(len(strings))
    many = _wkb.native('decode_wkb_many')
    if many is not None and all(type(s) is str for s in strings):
        try:
            return many(strings if type(strings) is list else list(strings), **opts)
        except Exception as e:
            raise _reindex(e, where)
    out = [None] * len(strings)
    ragged, scalar = groups(strings)
    for name, dim, idx in ragged:
        sub = [strings[i] for i in idx.tolist()]
        try:
            coords, offsets = decode_ragged(sub, name, dim, opts)
        except Exception:
            first_error(strings, where, opts)
            raise
        for i, w in zip(idx.tolist(), _wkbcol.write(name, dim, coords, offsets)):
            out[i] = w
    dec = geotini.decode
    dumps = _wkb.dumps
    for i in scalar.tolist():
        try:
            out[i] = dumps(dec(strings[i], **opts))
        except Exception as e:
            raise index_error(e, where[i])
    return out


LEVELS = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}


def dicts_from_ragged(name, coords, offsets):
    """The GeoJSON dicts of a ragged group, in pure Python: the slow way,
    for when there's no compiled module. coords is (n, dim)."""
    rows = coords.tolist()
    if name == 'Point':
        return [{'type': name, 'coordinates': [] if all(v != v for v in r) else r} for r in rows]
    offs = [o.tolist() for o in offsets]

    def nest(level, a, b):
        # Items a to b at offsets level `level` (0 is the innermost).
        o = offs[level]
        if level == 0:
            return [rows[o[i]:o[i + 1]] for i in range(a, b)]
        return [nest(level - 1, o[i], o[i + 1]) for i in range(a, b)]

    top = len(offs) - 1
    o = offs[top]
    if top == 0:
        return [{'type': name, 'coordinates': rows[o[i]:o[i + 1]]} for i in range(len(o) - 1)]
    return [{'type': name, 'coordinates': nest(top - 1, o[i], o[i + 1])} for i in range(len(o) - 1)]


def ragged_from_dicts(geoms, name, dim):
    """GeoJSON dicts of one type (or its single version, for a Multi type)
    as a ragged group: (coords (n, dim), offsets innermost first). The pure
    twin of decode_ragged's output."""
    coords = []
    offs = [[0] for _ in range(LEVELS[name])]
    multi = name.startswith('Multi')
    single = name[5:] if multi else name
    nan = [float('nan')] * dim

    def path(pts):
        for p in pts:
            if len(p) != dim:
                raise ValueError('every position must have %d values' % dim)
            coords.append(p)
        offs[0].append(len(coords))

    for g in geoms:
        c = g['coordinates']
        t = g['type']
        if multi and t == single:
            c = [c]
        elif t != name:
            raise ValueError('a %s in a column of %s' % (t, name))
        if name == 'Point':
            if len(c) and len(c) != dim:
                raise ValueError('every position must have %d values' % dim)
            coords.append(c if len(c) else nan)
        elif name in ('LineString', 'MultiPoint'):
            if name == 'MultiPoint' and any(not len(p) for p in c):
                raise ValueError('a MultiPoint with an empty Point has no ragged layout')
            path(c)
        elif name in ('Polygon', 'MultiLineString'):
            for part in c:
                path(part)
            offs[1].append(len(offs[0]) - 1)
        else:
            for poly in c:
                for ring in poly:
                    path(ring)
                offs[1].append(len(offs[0]) - 1)
            offs[2].append(len(offs[1]) - 1)
    arr = np.array(coords, dtype=np.float64).reshape(-1, dim)
    return arr, tuple(np.asarray(o, dtype=np.int64) for o in offs)


def partly_nan(points):
    """A bool per row of an (n, dim) array of Points: True where some
    values are NaN and others aren't. encode_ragged reads a NaN row as the
    empty Point; these go the scalar way, which refuses them. None when
    there's none."""
    nan = np.isnan(points)
    odd = nan.any(axis=1) & ~nan.all(axis=1)
    return odd if odd.any() else None


def index_error(e, i):
    """e with an `index` attribute, unless it has one."""
    if not hasattr(e, 'index'):
        try:
            e.index = int(i)
        except Exception:  # pragma: no cover
            pass
    return e


def encode_dicts(geoms, opts, where):
    """geotini.encode over GeoJSON dicts; an error's index is where[i]."""
    enc = geotini.encode
    out = []
    for g, i in zip(geoms, where):
        try:
            out.append(enc(g, **opts))
        except Exception as e:
            raise index_error(e, i)
    return out


def canonical_column(strings, to, opts, where=None):
    """geotini.canonical(s, to=to, **opts) for a list of str, one at a time.

    There's no batch path: the compiled canonical() never leaves Rust for a
    string, and decoding a column with decode_ragged and writing it again
    with encode_ragged(favor='size') measured the same or slower (41 against
    42 ms for 20,000 buildings, 52 against 47 ms for 2,000 lines of 100
    points, CPython 3.12), because the canonical encoder is most of the
    time either way. An error's index is where[i] for strings[i].
    """
    if where is None:
        where = np.arange(len(strings))
    can = geotini.canonical
    # Only the options that aren't defaults: keywords cost about 0.1 us
    # each a call, which was 15% of a column of buildings.
    kw = dict((k, v) for k, v in opts.items() if v is not None and v is not False)
    try:
        if kw:
            return [can(s, to=to, **kw) for s in strings]
        return [can(s, to=to) for s in strings]
    except Exception:
        for i, s in enumerate(strings):
            try:
                can(s, to=to, **kw)
            except Exception as e:
                raise index_error(e, where[i])
        raise


def encode_wkb(wkbs, opts, m='keep'):
    """A list of WKB (bytes, or None for missing) as a list of geotini strings.

    With a compiled module that has encode_wkb_many, the WKB is read and
    encoded in Rust (geotini.wkb in the crate), without a dict per
    geometry. With an older one, the WKB with the simple shape
    (little-endian ISO WKB, one type per geometry, no collection) is read
    by _wkbcol.read, with numpy, and each group of one type and dimension
    is encoded by encode_ragged. The rest goes through the pure WKB reader
    and geotini.encode one at a time, which keeps every geometry exactly as
    the WKB has it and gives the errors. An error's index is its position
    in wkbs.
    """
    from geotini import _wkb, _wkbcol
    out = [None] * len(wkbs)
    vals, where = split(wkbs)
    if not vals:
        return out
    many = _wkb.native('encode_wkb_many')
    if many is not None:
        try:
            return fill(len(wkbs), where, many(vals, m=m, **opts))
        except Exception as e:
            raise _reindex(e, where)
    nat = compiled()
    if nat is None:
        rest = np.arange(len(vals))
    else:
        found, rest = _wkbcol.read(vals)
        rest = [rest]
        for name, kind, idx, coords, offsets in found:
            if kind in (2, 3) and (m == 'drop' or kind == 2):
                if m != 'drop':
                    # XYM: the scalar way raises, at the first one.
                    rest.append(idx)
                    continue
                coords = np.ascontiguousarray(coords[:, :-1])
            if name == 'Point':
                odd = partly_nan(coords)
                if odd is not None:
                    rest.append(idx[odd])
                    keep = ~odd
                    idx, coords = idx[keep], coords[keep]
            try:
                strings = nat.encode_ragged(name, coords, offsets, **opts)
            except ValueError:
                # The scalar way gives the error, or takes what the ragged
                # layout can't hold (an empty Point in a MultiPoint).
                rest.append(idx)
                continue
            for i, s in zip(idx.tolist(), strings):
                out[where[i]] = s
        rest = np.sort(np.concatenate(rest))
    enc = geotini.encode
    loads = _wkb.geojson
    for k in rest.tolist():
        i = int(where[k])
        try:
            out[i] = enc(loads(vals[k], m), **opts)
        except Exception as e:
            raise index_error(e, i)
    return out
