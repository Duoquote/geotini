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
    strings = []
    where = []
    for i, x in enumerate(values):
        if not missing(x):
            strings.append(x)
            where.append(i)
    return strings, np.asarray(where, dtype=np.int64)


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


def decode_wkb(strings, opts, where=None):
    """A list of str as a list of ISO WKB bytes, little-endian.

    With Shapely 2 and the compiled module, each ragged group goes through
    decode_ragged, from_ragged_array and to_wkb, all in C. The rest goes
    through geotini.decode and the pure WKB writer (_wkb.dumps), which
    writes the same bytes: strings with M (GEOS before 3.12 has none),
    collections, and geometries GEOS would change (degenerate() above), so
    WKB keeps an open ring open. Without Shapely or the compiled module,
    everything goes that way. An error's index is where[i] for strings[i]
    (i without where).
    """
    from geotini import _wkb
    if where is None:
        where = np.arange(len(strings))
    out = [None] * len(strings)
    shp = shapely_wkb()
    ragged, scalar = groups(strings, () if shp is not None else TYPES)
    scalar = [scalar]
    for name, dim, idx in ragged:
        if dim == 4:
            scalar.append(idx)
            continue
        sub = [strings[i] for i in idx.tolist()]
        try:
            coords, offsets = decode_ragged(sub, name, dim, opts)
        except Exception:
            first_error(strings, where, opts)
            raise
        bad = degenerate(name, coords, offsets)
        if bad is not None:
            # GEOS can't take these: they go the scalar way, and the rest
            # is decoded again without them.
            scalar.append(idx[bad])
            idx = idx[~bad]
            if not len(idx):
                continue
            coords, offsets = decode_ragged([strings[i] for i in idx.tolist()], name, dim, opts)
        if name != 'Point' and not len(coords):
            # All empty: from_ragged_array fails on that (Shapely 2.2).
            scalar.append(idx)
            continue
        geoms = shp.from_ragged_array(shp.GeometryType(SHAPELY_TYPE[name]), coords, offsets or None)
        try:
            wkb = shp.to_wkb(geoms, flavor='iso', output_dimension=dim, byte_order=1)
        except TypeError:
            # Shapely before 2.1 writes EWKB only, which is ISO WKB in 2D.
            if dim != 2:
                scalar.append(idx)
                continue
            wkb = shp.to_wkb(geoms, output_dimension=dim, byte_order=1)
        for i, w in zip(idx.tolist(), wkb.tolist()):
            out[i] = w
    dec = geotini.decode
    dumps = _wkb.dumps
    for i in np.sort(np.concatenate(scalar)).tolist():
        try:
            out[i] = dumps(dec(strings[i], **opts))
        except Exception as e:
            raise index_error(e, where[i])
    return out


def shapely_wkb():
    """Shapely when it's 2.0 or newer, so it has from_ragged_array and
    to_wkb(flavor='iso'), else None."""
    try:
        import shapely
    except ImportError:
        return None
    if not hasattr(shapely, 'from_ragged_array'):
        return None
    return shapely


LEVELS = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}


def dicts_from_ragged(name, coords, offsets):
    """The GeoJSON dicts of a ragged group, in pure Python: the slow way,
    for when there's no compiled module. coords is (n, dim)."""
    rows = coords.tolist()
    if name == 'Point':
        return [{'type': name, 'coordinates': [] if r[0] != r[0] else r} for r in rows]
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
    """geotini.canonical(s, to=to, **opts) for a list of str.

    With a target and the compiled module, every ragged group is decoded
    and written again by the canonical encoder (encode_ragged with
    favor='size') in two calls; the rest one string at a time. Without a
    target each string keeps its own settings, so it's one at a time."""
    if where is None:
        where = np.arange(len(strings))
    # Checks the target before any string.
    geotini.canonical('4AA', to=to)
    out = [None] * len(strings)
    scalar = [np.arange(len(strings))]
    if to is not None and compiled() is not None:
        target = dict(to) if not isinstance(to, int) or isinstance(to, bool) else {'precision': to}
        target['favor'] = 'size'
        ragged, rest = groups(strings)
        scalar = [rest]
        enc = compiled().encode_ragged
        for name, dim, idx in ragged:
            sub = [strings[i] for i in idx.tolist()]
            try:
                coords, offsets = decode_ragged(sub, name, dim, opts)
            except Exception:
                first_error(strings, where, opts)
                raise
            try:
                done = enc(name, coords, offsets, **target)
            except ValueError:
                # A coordinate the target can't hold: the scalar way says which.
                scalar.append(idx)
                continue
            for i, s in zip(idx.tolist(), done):
                out[i] = s
    can = geotini.canonical
    for i in np.sort(np.concatenate(scalar)).tolist():
        try:
            out[i] = can(strings[i], to=to, **opts)
        except Exception as e:
            raise index_error(e, where[i])
    return out


def encode_wkb(wkbs, opts, m='keep'):
    """A list of WKB (bytes, or None for missing) as a list of geotini strings.

    With the compiled module and a Shapely that holds M (2.1, GEOS 3.12),
    the WKB is read by shapely.from_wkb and encoded through ragged arrays.
    Everything else, and a column GEOS refuses (a ring that isn't closed or
    has fewer than 4 positions), is read by the pure WKB reader, which
    keeps every geometry exactly as the WKB has it.
    """
    from geotini import _wkb
    out = [None] * len(wkbs)
    vals, where = split(wkbs)
    if not vals:
        return out
    if compiled() is not None and shapely_wkb() is not None:
        from geotini import shapely as gs
        geoms = None
        if gs.HAS_M:
            try:
                geoms = gs.shapely.from_wkb(np.array(vals, dtype=object))
            except Exception:
                geoms = None
        if geoms is not None and not gs.shapely.is_missing(geoms).any():
            try:
                strings = gs.encode_array(geoms, m=m, **opts)
            except Exception as e:
                if hasattr(e, 'index'):
                    e.index = int(where[e.index])
                raise
            for i, s in zip(where.tolist(), strings.tolist()):
                out[i] = s
            return out
    enc = geotini.encode
    loads = _wkb.geojson
    for k, i in enumerate(where.tolist()):
        try:
            out[i] = enc(loads(vals[k], m), **opts)
        except Exception as e:
            raise index_error(e, i)
    return out
