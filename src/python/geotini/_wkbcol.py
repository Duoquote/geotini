"""Columns of WKB to and from the ragged layout, with numpy, for the
adapters that trade geometries as WKB (DuckDB, Polars, GeoArrow WKB).

write() turns one ragged group, as decode_ragged gives it, into a list of
ISO WKB bytes, the same bytes _wkb.dumps writes for each geometry. read()
goes the other way for the WKB in a column that has the simple shape:
little-endian ISO WKB of one of the six non-collection types. Neither
makes a Python object per coordinate: the headers and counts are placed
with numpy, and the coordinates are one block copied in or out around
them.

Anything read() doesn't take (big-endian, EWKB, collections, mixed
dimensions inside a geometry, anything malformed) is left to the pure WKB
reader one geometry at a time, which also gives the errors.

This module is private: its names may change with the adapters.
"""

import struct

import numpy as np

_CODE = {'Point': 1, 'LineString': 2, 'Polygon': 3, 'MultiPoint': 4, 'MultiLineString': 5, 'MultiPolygon': 6}
_NAME = dict((v, k) for k, v in _CODE.items())
_ADD = {2: 0, 3: 1000, 4: 3000}
# The WKB geometry header of each level of nesting, outermost first (None
# for a level that's only a count: a ring), for the five types with levels.
_LEVELS = {'LineString': (2,), 'MultiPoint': (4,), 'Polygon': (3, None), 'MultiLineString': (5, 2),
           'MultiPolygon': (6, 3, None)}
# A part with more than this many members at one level sends its geometry
# the scalar way: the reader takes one numpy round per member.
MAX_ROUNDS = 64


def _header(code):
    return np.frombuffer(struct.pack('<BI', 1, code), np.uint8)


def write(name, dim, coords, offsets):
    """ISO WKB, little-endian, for each geometry of a ragged group: coords
    (n, dim) float64 and offsets innermost first, as decode_ragged gives
    them (the empty Point a NaN row)."""
    add = _ADD[dim]
    coords = np.ascontiguousarray(coords, dtype='<f8').reshape(-1, dim)
    if name == 'Point':
        n = len(coords)
        k = 5 + 8 * dim
        buf = np.empty((n, k), np.uint8)
        buf[:, :5] = _header(1 + add)
        buf[:, 5:] = coords.view(np.uint8).reshape(n, 8 * dim)
        b = buf.tobytes()
        return [b[i:i + k] for i in range(0, n * k, k)]
    codes = _LEVELS[name]
    offs = [np.asarray(o, np.int64) for o in reversed(offsets)]
    depth = len(offs)
    hdr = [5 if c else 0 for c in codes]
    pos_hdr = 5 if name == 'MultiPoint' else 0
    step = pos_hdr + 8 * dim
    counts = [np.diff(o) for o in offs]
    # Sizes from the innermost level out, starts from the outermost in.
    sizes = [None] * depth
    sums = [None] * depth
    sizes[-1] = hdr[-1] + 4 + step * counts[-1]
    for k in range(depth - 2, -1, -1):
        cs = np.zeros(len(sizes[k + 1]) + 1, np.int64)
        np.cumsum(sizes[k + 1], out=cs[1:])
        sums[k + 1] = cs
        sizes[k] = hdr[k] + 4 + cs[offs[k][1:]] - cs[offs[k][:-1]]
    ends = np.zeros(len(sizes[0]) + 1, np.int64)
    np.cumsum(sizes[0], out=ends[1:])
    starts = [ends[:-1]]
    for k in range(depth - 1):
        o = offs[k]
        parent = np.repeat(np.arange(len(o) - 1), counts[k])
        cs = sums[k + 1]
        starts.append(starts[k][parent] + hdr[k] + 4 + cs[:len(parent)] - cs[o[parent]])
    o = offs[-1]
    parent = np.repeat(np.arange(len(o) - 1), counts[-1])
    total = int(ends[-1])
    out = np.zeros(total, np.uint8)
    meta = np.zeros(total, bool)

    def put(at, row):
        idx = at[:, None] + np.arange(row.shape[-1])
        out[idx] = row
        meta[idx] = True

    for k in range(depth):
        if hdr[k]:
            put(starts[k], _header(codes[k] + add))
        put(starts[k] + hdr[k], counts[k].astype('<u4').view(np.uint8).reshape(-1, 4))
    if pos_hdr:
        pos = starts[-1][parent] + hdr[-1] + 4 + step * (np.arange(len(parent)) - o[parent])
        put(pos, _header(1 + add))
    values = coords[o[0]:o[-1]].view(np.uint8).ravel()
    out[~meta] = values
    b = out.tobytes()
    e = ends.tolist()
    return [b[e[i]:e[i + 1]] for i in range(len(e) - 1)]


class _Bail(Exception):
    pass


def _u32(buf, at):
    b = buf[at[:, None] + np.arange(4)].astype(np.int64)
    return b[:, 0] | (b[:, 1] << 8) | (b[:, 2] << 16) | (b[:, 3] << 24)


def read(blobs):
    """Sort a list of WKB bytes into ragged groups.

    Returns (groups, rest): groups is a list of (name, kind, indices,
    coords (n, values per position), offsets innermost first), where kind
    is 0 for XY, 1 for XYZ, 2 for XYM and 3 for XYZM, and rest holds the
    indices to read one at a time.
    """
    n = len(blobs)
    lens = np.fromiter((len(b) for b in blobs), np.int64, n)
    ok = lens >= 9
    first = np.full(n, -1, np.int64)
    if ok.any():
        heads = np.frombuffer(b''.join(bytes(b[:5]) for b in blobs if len(b) >= 9), np.uint8).reshape(-1, 5)
        h = heads.astype(np.int64)
        code = h[:, 1] | (h[:, 2] << 8) | (h[:, 3] << 16) | (h[:, 4] << 24)
        code[h[:, 0] != 1] = -1
        first[ok] = code
    base = first % 1000
    kind = first // 1000
    good = (first >= 0) & (base >= 1) & (base <= 6) & (kind <= 3)
    groups = []
    rest = [np.nonzero(~good)[0]]
    for c in np.unique(first[good]).tolist():
        idx = np.nonzero(first == c)[0]
        name = _NAME[c % 1000]
        k = c // 1000
        dim = 2 + (k in (1, 3)) + (k in (2, 3))
        try:
            coords, offsets, keep = _read_group([blobs[i] for i in idx.tolist()], name, c, dim)
        except _Bail:
            rest.append(idx)
            continue
        if keep is not None:
            rest.append(idx[~keep])
            idx = idx[keep]
            if not len(idx):
                continue
            try:
                coords, offsets, keep = _read_group([blobs[i] for i in idx.tolist()], name, c, dim)
            except _Bail:
                rest.append(idx)
                continue
            if keep is not None:  # pragma: no cover - the counts were checked
                rest.append(idx)
                continue
        groups.append((name, k, idx, coords, offsets))
    return groups, np.sort(np.concatenate(rest))


def _read_group(blobs, name, code, dim):
    """(coords, offsets, None) for WKB of one type code, or (_, _, keep)
    with keep a bool per geometry when some have too many parts. Raises
    _Bail for anything else that isn't as expected."""
    lens = np.fromiter((len(b) for b in blobs), np.int64, len(blobs))
    buf = np.frombuffer(b''.join(blobs), np.uint8)
    gends = np.cumsum(lens)
    gstart = gends - lens
    add = code - code % 1000
    if name == 'Point':
        k = 5 + 8 * dim
        if (lens != k).any():
            raise _Bail()
        values = buf.reshape(-1, k)[:, 5:]
        return np.ascontiguousarray(values).view('<f8').reshape(-1, dim).astype(np.float64), (), None
    codes = _LEVELS[name]
    depth = len(codes)
    hdr = [5 if c else 0 for c in codes]
    pos_hdr = 5 if name == 'MultiPoint' else 0
    step = pos_hdr + 8 * dim
    meta = np.zeros(len(buf), bool)

    def node(level, at, end):
        """Check a node's header and read its count; mark the bytes."""
        if (at + hdr[level] + 4 > end).any():
            raise _Bail()
        if hdr[level]:
            h = buf[at[:, None] + np.arange(5)]
            if (h[:, 0] != 1).any() or (_u32(buf, at + 1) != codes[level] + add).any():
                raise _Bail()
        cnt = _u32(buf, at + hdr[level])
        meta[at[:, None] + np.arange(hdr[level] + 4)] = True
        return cnt

    def size(level, at, end):
        """The bytes of each node at `level` starting at `at`, its subtree included."""
        cnt = node(level, at, end)
        if level == depth - 1:
            s = hdr[level] + 4 + step * cnt
            if (at + s > end).any():
                raise _Bail()
            return s
        if (cnt > MAX_ROUNDS).any():
            raise _Bail()
        cursor = at + hdr[level] + 4
        for t in range(int(cnt.max()) if len(cnt) else 0):
            active = np.nonzero(cnt > t)[0]
            cursor[active] += size(level + 1, cursor[active], end[active])
        return cursor - at

    # Geometries with too many parts at the top go the scalar way.
    top = node(0, gstart, gends)
    if depth > 1 and (top > MAX_ROUNDS).any():
        return None, None, top <= MAX_ROUNDS
    meta[:] = False
    # Level by level: each node's start, then its children's, in order.
    starts, ends, offsets = gstart, gends, []
    geom_end = None
    for level in range(depth):
        cnt = node(level, starts, ends)
        o = np.zeros(len(cnt) + 1, np.int64)
        np.cumsum(cnt, out=o[1:])
        offsets.append(o)
        if level == depth - 1:
            last = starts + hdr[level] + 4 + step * cnt
            if (last > ends).any():
                raise _Bail()
            if level == 0:
                geom_end = last
            break
        if (cnt > MAX_ROUNDS).any():
            raise _Bail()
        child = np.empty(int(o[-1]), np.int64)
        child_end = np.repeat(ends, cnt)
        cursor = starts + hdr[level] + 4
        for t in range(int(cnt.max()) if len(cnt) else 0):
            active = np.nonzero(cnt > t)[0]
            child[o[active] + t] = cursor[active]
            cursor[active] += size(level + 1, cursor[active], ends[active])
        if level == 0:
            geom_end = cursor
        starts, ends = child, child_end
    # Every geometry must end where its bytes do.
    if (geom_end != gends).any():
        raise _Bail()
    if pos_hdr:
        o = offsets[-1]
        parent = np.repeat(np.arange(len(o) - 1), np.diff(o))
        pos = starts[parent] + hdr[-1] + 4 + step * (np.arange(len(parent)) - o[parent])
        h = buf[pos[:, None] + np.arange(5)]
        if (h[:, 0] != 1).any() or (_u32(buf, pos + 1) != 1 + add).any():
            raise _Bail()
        meta[pos[:, None] + np.arange(5)] = True
    values = buf[~meta]
    npos = int(offsets[-1][-1])
    if len(values) != npos * 8 * dim:
        raise _Bail()
    coords = values.view('<f8').reshape(-1, dim).astype(np.float64)
    return coords, tuple(reversed(offsets)), None
