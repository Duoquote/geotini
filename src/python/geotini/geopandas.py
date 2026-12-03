"""GeoPandas: geometry columns to and from columns of geotini strings.

    import geotini.geopandas            # adds the .geotini accessor
    from geotini.geopandas import from_geotini, read, write

    gdf.geotini.encode(precision=6)     -> a Series of str
    gdf.geometry.geotini.encode()       -> the same, from a GeoSeries
    from_geotini(series, crs=4326)      -> a GeoSeries
    read(df, 'shape', crs=4326)         -> a GeoDataFrame, from a text column
    write(gdf, 'shape')                 -> a DataFrame with a text column

Needs GeoPandas 0.14 or newer with Shapely 2 (pip install
geotini[geopandas]). The conversions are geotini.shapely's array
functions, so a column goes through the compiled batch functions.

A geotini string has no CRS. It holds numbers rounded to a number of
decimals, and its first position is coded shortest near populated places
in longitude and latitude, so it's made for EPSG:4326 (or OGC:CRS84) in
[lng, lat] order, the order GeoPandas keeps them in. Projected coordinates
work too, at the cost of longer strings: precision is in the CRS's units,
so 2 is a centimetre in metres. Whatever it is, the reader has to know it:
from_geotini and read take crs, and encode doesn't write it anywhere.
"""

import numpy as np
import pandas as pd
import geopandas as gpd

from geotini import shapely as _gs

__all__ = ['from_geotini', 'read', 'write', 'GeotiniAccessor']


def from_geotini(strings, crs=None, index=None, name=None, checksum=False, max_length=None, max_positions=None,
                 m='keep'):
    """A GeoSeries from geotini strings: a Series (its index and name are
    kept), an array or any sequence. Missing values give None. crs is the
    CRS the strings were written in (they don't carry one). The other
    options are geotini.shapely.decode_array's; an error's `index`
    attribute is the position of the string, not its index label."""
    if isinstance(strings, pd.Series):
        if index is None:
            index = strings.index
        if name is None:
            name = strings.name
        values = strings.to_numpy(dtype=object)
    else:
        values = np.asarray(strings, dtype=object)
    geoms = _gs.decode_array(values, checksum=checksum, max_length=max_length, max_positions=max_positions, m=m)
    return gpd.GeoSeries(geoms, index=index, crs=crs, name=name)


def _encode(series, name, opts):
    strings = _gs.encode_array(np.asarray(series.values, dtype=object), **opts)
    return pd.Series(strings, index=series.index, name=name, dtype=object)


class GeotiniAccessor(object):
    """gdf.geotini and geoseries.geotini."""

    def __init__(self, obj):
        self._obj = obj

    def encode(self, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, m='keep'):
        """The geometries as a Series of geotini strings (None for a missing
        one), with the same index. For a GeoDataFrame it's the active
        geometry column. The options are geotini.encode's, and m is
        geotini.shapely.encode_array's. The CRS isn't written: the reader
        needs to know it."""
        obj = self._obj
        series = obj.geometry if isinstance(obj, gpd.GeoDataFrame) else obj
        opts = {'precision': precision, 'z_precision': z_precision, 'm_precision': m_precision,
                'checksum': checksum, 'favor': favor, 'm': m}
        return _encode(series, series.name, opts)


class _Property(object):
    """The .geotini attribute: a new accessor for each object, and the
    class's documentation on the class."""

    def __get__(self, obj, cls):
        if obj is None:
            return GeotiniAccessor
        return GeotiniAccessor(obj)


gpd.GeoSeries.geotini = _Property()
gpd.GeoDataFrame.geotini = _Property()


def read(df, column='geotini', crs=None, geometry='geometry', drop=True, checksum=False, max_length=None,
         max_positions=None, m='keep'):
    """A GeoDataFrame from a DataFrame with a column of geotini strings,
    for example one read with pandas.read_csv or read_parquet. The
    geometries go into a column named `geometry`, the active one, and the
    text column is dropped unless drop=False. crs is the CRS the strings
    were written in. The other options are from_geotini's."""
    geoms = from_geotini(df[column], crs=crs, checksum=checksum, max_length=max_length,
                         max_positions=max_positions, m=m)
    out = df.drop(columns=[column]) if drop else df.copy()
    out[geometry] = geoms.values
    return gpd.GeoDataFrame(out, geometry=geometry, crs=crs)


def write(gdf, column='geotini', geometry=None, precision=None, z_precision=None, m_precision=None,
          checksum=None, favor=None, m='keep'):
    """A DataFrame with the geometry column written as geotini strings, for
    to_csv, to_parquet or a database. geometry is the column to write (the
    active one by default); it's replaced by `column`, in its place. The
    other options are geotini.encode's. The CRS isn't written."""
    geometry = geometry or gdf.geometry.name
    opts = {'precision': precision, 'z_precision': z_precision, 'm_precision': m_precision,
            'checksum': checksum, 'favor': favor, 'm': m}
    strings = _encode(gdf[geometry], column, opts)
    out = pd.DataFrame(gdf.drop(columns=[geometry]))
    out.insert(list(gdf.columns).index(geometry), column, strings)
    return out
