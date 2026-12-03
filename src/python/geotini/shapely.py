"""Shapely geometries to and from geotini strings: one at a time, or a
whole array at once.

    from geotini.shapely import to_shapely, from_shapely, decode_array, encode_array

    to_shapely(s)               -> a Shapely geometry
    from_shapely(geom)          -> str
    decode_array(strings)       -> numpy array of geometries (None stays None)
    encode_array(geometries)    -> numpy array of str (None stays None)

Needs Shapely 2.0 or newer (pip install geotini[shapely]). The array
functions go through the compiled module's batch functions and Shapely's
ragged arrays, so a column of one geometry type is converted in C, not in
a Python loop; without the compiled module they loop over the scalar ones,
with the same results.

Z is kept both ways. M is kept where Shapely can hold it, which needs
Shapely 2.1 and GEOS 3.12; elsewhere a string with M raises ValueError
unless m='drop'. geotini can't hold M without Z, so encoding an XYM
geometry raises ValueError unless m='drop'.
"""

import numpy as np
import shapely
from shapely.geometry import shape

import geotini
from geotini import _arrays, _wkb

__all__ = ['to_shapely', 'from_shapely', 'decode_array', 'encode_array', 'HAS_M']

#: True when this Shapely and GEOS can hold M values (Shapely 2.1, GEOS 3.12).
HAS_M = hasattr(shapely, 'has_m') and shapely.geos_version >= (3, 12, 0)

# Shapely's type ids, in the order of shapely.GeometryType.
_NAMES = {0: 'Point', 1: 'LineString', 3: 'Polygon', 4: 'MultiPoint', 5: 'MultiLineString', 6: 'MultiPolygon'}


def _geometry(g, m):
    """A decoded GeoJSON dict as a Shapely geometry."""
    if _wkb._dim_of(g) == 4:
        if m == 'drop':
            g = _wkb.drop_m(g, False)
        elif HAS_M:
            return shapely.from_wkb(_wkb.dumps(g))
        else:
            raise ValueError("the string has M values, which this Shapely can't hold (it needs Shapely 2.1 "
                             "and GEOS 3.12); pass m='drop' to decode it without them")
    return shape(g)


def to_shapely(s, checksum=False, max_length=None, max_positions=None, m='keep'):
    """A geotini string as a Shapely geometry.

    checksum, max_length and max_positions are geotini.decode's options:
    set them for strings from elsewhere. Rings come back closed, as Shapely
    keeps them. m='drop' drops M values; with the default, a string with M
    needs a Shapely that holds M (HAS_M), or raises ValueError.
    """
    _wkb.check_m(m)
    return _geometry(geotini.decode(s, checksum=checksum, max_length=max_length, max_positions=max_positions), m)


def _geojson(geom, m):
    """A Shapely geometry as a GeoJSON dict for geotini.encode, through WKB,
    which keeps M apart from Z (__geo_interface__ doesn't)."""
    if not isinstance(geom, shapely.Geometry):
        raise TypeError('expected a Shapely geometry, got %s' % type(geom).__name__)
    if HAS_M and shapely.has_m(geom):
        return _wkb.geojson(shapely.to_wkb(geom, output_dimension=4), m)
    return _wkb.geojson(shapely.to_wkb(geom, output_dimension=3), m)


def from_shapely(geom, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, m='keep'):
    """A Shapely geometry as a geotini string.

    The options are geotini.encode's. A LinearRing is written as a
    LineString. m='keep' writes M where there's Z too, and raises
    ValueError for an XYM geometry; m='drop' leaves M out.
    """
    _wkb.check_m(m)
    return geotini.encode(_geojson(geom, m), precision, z_precision, m_precision, checksum, favor)


def _flat(values):
    arr = np.asarray(values, dtype=object)
    if arr.ndim == 0:
        arr = arr.reshape(1)
    return arr, arr.ravel()


def _with_index(e, i):
    try:
        e.index = int(i)
    except Exception:  # pragma: no cover
        pass
    return e


def decode_array(strings, checksum=False, max_length=None, max_positions=None, m='keep'):
    """Many geotini strings as a numpy array of Shapely geometries.

    strings is any sequence or array of str; None, NaN and pandas' NA give
    None. The result has the input's shape. The options are to_shapely's,
    for each string on its own. A string that's refused raises its
    GeotiniError, with an `index` attribute: its position in the flattened
    input.

    The same as [to_shapely(s) for s in strings], faster: strings of one
    type and dimension are decoded together into Shapely's ragged layout and
    built with shapely.from_ragged_array.
    """
    _wkb.check_m(m)
    opts = _arrays.decode_opts(checksum, max_length, max_positions)
    arr, flat = _flat(strings)
    out = np.empty(len(flat), dtype=object)
    vals, where = _arrays.split(flat.tolist())
    ragged, scalar = _arrays.groups(vals)
    scalar = [scalar]
    for name, dim, idx in ragged:
        if dim == 4 and m != 'drop':
            # from_ragged_array takes 2 or 3 values per position.
            scalar.append(idx)
            continue
        sub = [vals[i] for i in idx.tolist()]
        try:
            coords, offsets = _arrays.decode_ragged(sub, name, dim, opts)
        except Exception:
            _arrays.first_error(vals, where, opts)
            raise
        bad = _arrays.degenerate(name, coords, offsets)
        if bad is not None:
            # Rings to close, and parts GEOS refuses or crashes on, go the
            # scalar way, so they get to_shapely's result or error.
            scalar.append(idx[bad])
            idx = idx[~bad]
            if not len(idx):
                continue
            coords, offsets = _arrays.decode_ragged([vals[i] for i in idx.tolist()], name, dim, opts)
        if dim == 4:
            coords = np.ascontiguousarray(coords[:, :3])
        try:
            geoms = shapely.from_ragged_array(shapely.GeometryType(_arrays.SHAPELY_TYPE[name]), coords,
                                              offsets or None)
        except Exception:
            # GEOS refused one (a ring of 3 positions, a line of 1): let
            # the scalar path raise for the first one, with its index.
            scalar.append(idx)
            continue
        out[where[idx]] = geoms
    for i in np.sort(np.concatenate(scalar)).tolist():
        try:
            out[where[i]] = to_shapely(vals[i], m=m, **opts)
        except Exception as e:
            raise _with_index(e, where[i])
    return out.reshape(arr.shape)


def encode_array(geometries, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None,
                 m='keep'):
    """Many Shapely geometries as a numpy array of geotini strings.

    geometries is any sequence or array of Shapely geometries, or None
    (which gives None). The result has the input's shape. The options are
    from_shapely's. An error has an `index` attribute: the position of the
    geometry in the flattened input.

    The same as [from_shapely(g) for g in geometries], faster: geometries
    of one type and dimension go through shapely.to_ragged_array and the
    compiled encoder together.
    """
    _wkb.check_m(m)
    opts = _arrays.encode_opts(precision, z_precision, m_precision, checksum, favor)
    arr, flat = _flat(geometries)
    out = np.empty(len(flat), dtype=object)
    present = np.nonzero(~shapely.is_missing(flat))[0] if len(flat) else np.zeros(0, dtype=np.int64)
    nat = _arrays.compiled()
    scalar = [present] if nat is None else []
    if nat is not None and len(present):
        sub = flat[present]
        try:
            types = shapely.get_type_id(sub)
        except TypeError:
            types = None
        if types is None:
            scalar.append(present)
        else:
            z = shapely.has_z(sub).astype(np.int64)
            mm = shapely.has_m(sub).astype(np.int64) if HAS_M else np.zeros(len(sub), dtype=np.int64)
            key = types * 4 + z + 2 * mm
            for k in np.unique(key).tolist():
                idx = present[key == k]
                t, has_z, has_m = k // 4, k & 1, (k >> 1) & 1
                if t not in _NAMES:
                    scalar.append(idx)
                    continue
                if has_m and not has_z and m == 'keep':
                    raise _with_index(_wkb.xym_error(), idx[0])
                kw = {'include_z': bool(has_z)}
                if HAS_M:
                    kw['include_m'] = bool(has_m and has_z and m == 'keep')
                _, coords, offsets = shapely.to_ragged_array(flat[idx], **kw)
                if t == 0:
                    odd = _arrays.partly_nan(coords)
                    if odd is not None:
                        scalar.append(idx[odd])
                        idx, coords = idx[~odd], coords[~odd]
                try:
                    strings = nat.encode_ragged(_NAMES[t], coords, offsets, **opts)
                except ValueError as e:
                    bad = int(idx[getattr(e, 'index', 0)])
                    # The scalar encoder gives the error with its own message.
                    try:
                        from_shapely(flat[bad], m=m, **opts)
                    except Exception as e2:
                        raise _with_index(e2, bad)
                    raise _with_index(e, bad)
                out[idx] = strings
    for i in np.sort(np.concatenate(scalar)).tolist() if scalar else ():
        g = flat[i]
        try:
            out[i] = from_shapely(g, m=m, **opts)
        except Exception as e:
            raise _with_index(e, i)
    return out.reshape(arr.shape)
