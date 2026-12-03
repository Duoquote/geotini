"""Django and GeoDjango: GEOS geometries to and from geotini strings, and a
model field that keeps a geometry as geotini text.

    from geotini.django import GeotiniField, to_geos, from_geos

    class Parcel(models.Model):
        shape = GeotiniField(precision=6)                 # a GEOSGeometry
        outline = GeotiniField(geometry='geojson')        # a GeoJSON dict

    to_geos(s, srid=4326)   -> a django.contrib.gis.geos.GEOSGeometry
    from_geos(geom)         -> str

Needs Django 4.2 or newer (pip install geotini[django]). The field is a
TextField: it works on every database Django supports, SQLite included,
and needs no spatial database. With geometry='geojson' it needs nothing
but Django. GEOS geometries need GeoDjango's libraries: to_geos, from_geos
and a field with geometry='geos', the default, load the GEOS library, and
importing django.contrib.gis.geos loads GDAL's too (Django's GEOS module
imports its GDAL one), so both have to be installed, even though only
GEOS does the work.

The field writes the canonical string (favor='size') at its own settings,
so one geometry is always the same text in the column: filter(shape=geom),
unique=True and GROUP BY compare geometries. A str given to the field is
taken as a geotini string, and written again as the canonical string at
the field's settings.

Z is kept. Django's GEOS geometries hold no M, so to_geos and the field
raise ValueError for a string with M unless m='drop'; a GeoJSON field
keeps M. GEOS refuses a ring that isn't closed and a line of one
position, and to_geos raises ValueError for them.
"""

from django import forms
from django.core.exceptions import ValidationError
from django.db import models

import geotini
from geotini import _wkb

__all__ = ['GeotiniField', 'GeotiniFormField', 'to_geos', 'from_geos']


def _geos():
    from django.contrib.gis import geos
    return geos


def to_geos(s, srid=None, checksum=False, max_length=None, max_positions=None, m='keep'):
    """A geotini string as a GEOSGeometry, with srid set if given. The
    decoder options are geotini.decode's; set them for strings from
    elsewhere. GEOS in Django has no M: a string with M raises ValueError
    unless m='drop'."""
    _wkb.check_m(m)
    g = geotini.decode(s, checksum=checksum, max_length=max_length, max_positions=max_positions)
    return _from_geojson(g, srid, m)


def _from_geojson(g, srid, m):
    if _wkb._dim_of(g) == 4:
        if m != 'drop':
            raise ValueError("the geometry has M values, which Django's GEOS geometries can't hold; "
                             "pass m='drop' to leave them out")
        g = _wkb.drop_m(g, False)
    geos = _geos()
    try:
        return geos.GEOSGeometry(memoryview(_wkb.dumps(g)), srid=srid)
    except geos.GEOSException as e:
        raise ValueError('GEOS refused the geometry (a ring that is not closed, or a line of one position?): %s'
                         % e)


def from_geos(geom, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None):
    """A GEOSGeometry as a geotini string. The options are geotini.encode's.
    The SRID isn't written: a geotini string has none."""
    if not isinstance(geom, _geos().GEOSGeometry):
        raise TypeError('expected a GEOSGeometry, got %s' % type(geom).__name__)
    return geotini.encode(_geojson(geom), precision, z_precision, m_precision, checksum, favor)


def _geojson(geom):
    if geom.geom_type == 'Point' and geom.empty:
        # GEOS before 3.9 can't write an empty Point as WKB.
        return {'type': 'Point', 'coordinates': []}
    return _wkb.geojson(bytes(geom.wkb))


class GeotiniFormField(forms.CharField):
    """A text box for a GeotiniField: it shows the geotini string."""

    def __init__(self, model_field=None, **kwargs):
        self.model_field = model_field
        super(GeotiniFormField, self).__init__(**kwargs)

    def prepare_value(self, value):
        if value is None or isinstance(value, str) or self.model_field is None:
            return value
        return self.model_field.get_prep_value(value)

    def to_python(self, value):
        value = super(GeotiniFormField, self).to_python(value)
        if value in self.empty_values or self.model_field is None:
            return value
        try:
            return self.model_field.to_python(value)
        except (ValueError, TypeError) as e:
            raise ValidationError(str(e), code='invalid')


class GeotiniField(models.TextField):
    """A geometry stored as a geotini string in a text column.

    precision, z_precision, m_precision and checksum are what the field
    writes with, and checksum also makes it require a check when it reads.
    max_positions limits what it reads (geotini.decode's option, default
    2^20). geometry='geos' (the default) gives GEOSGeometry values with
    `srid` set, and needs the GEOS library; geometry='geojson' gives
    GeoJSON dicts and needs nothing. m='drop' lets M values go where GEOS
    can't hold them.

    The field takes a GEOSGeometry, a GeoJSON dict (or Feature), anything
    with __geo_interface__, or a geotini string.
    """

    description = 'A geometry stored as a geotini string'

    def __init__(self, *args, **kwargs):
        self.precision = kwargs.pop('precision', 5)
        self.z_precision = kwargs.pop('z_precision', None)
        self.m_precision = kwargs.pop('m_precision', None)
        self.checksum = kwargs.pop('checksum', False)
        self.max_positions = kwargs.pop('max_positions', None)
        self.geometry = kwargs.pop('geometry', 'geos')
        self.srid = kwargs.pop('srid', None)
        self.m = kwargs.pop('m', 'keep')
        if self.geometry not in ('geos', 'geojson'):
            raise ValueError("geometry must be 'geos' or 'geojson', got %r" % (self.geometry,))
        _wkb.check_m(self.m)
        # Checks the settings now, not at the first save.
        geotini.canonical('4AA', to=self._to())
        geotini.decode('4AA', max_positions=self.max_positions)
        super(GeotiniField, self).__init__(*args, **kwargs)

    def _to(self):
        return {'precision': self.precision, 'z_precision': self.z_precision, 'm_precision': self.m_precision,
                'checksum': self.checksum}

    def deconstruct(self):
        name, path, args, kwargs = super(GeotiniField, self).deconstruct()
        defaults = {'precision': 5, 'z_precision': None, 'm_precision': None, 'checksum': False,
                    'max_positions': None, 'geometry': 'geos', 'srid': None, 'm': 'keep'}
        for key, default in defaults.items():
            value = getattr(self, key)
            if value != default:
                kwargs[key] = value
        return name, path, args, kwargs

    def _decode(self, s):
        g = geotini.decode(s, checksum=bool(self.checksum), max_positions=self.max_positions)
        if self.geometry == 'geojson':
            return g
        return _from_geojson(g, self.srid, self.m)

    def from_db_value(self, value, expression, connection):
        if value is None:
            return None
        return self._decode(value)

    def to_python(self, value):
        if value is None or not isinstance(value, str):
            return value
        try:
            return self._decode(value)
        except geotini.GeotiniError as e:
            raise ValidationError('not a valid geotini string (%s)' % e.code, code='invalid')

    def get_prep_value(self, value):
        value = super(models.TextField, self).get_prep_value(value)
        if value is None:
            return None
        to = self._to()
        if isinstance(value, str):
            return geotini.canonical(value, to=to, max_positions=self.max_positions)
        if self.geometry == 'geos' or _is_geos(value):
            if _is_geos(value):
                value = _geojson(value)
        g = value
        if hasattr(g, '__geo_interface__'):
            g = g.__geo_interface__
        if self.m == 'drop' and isinstance(g, dict):
            g = _wkb.strip_m(g)
        return geotini.encode(g, favor='size', **to)

    def value_to_string(self, obj):
        return self.get_prep_value(self.value_from_object(obj))

    def formfield(self, **kwargs):
        defaults = {'form_class': GeotiniFormField, 'model_field': self}
        defaults.update(kwargs)
        return models.Field.formfield(self, **defaults)


def _is_geos(value):
    mod = getattr(type(value), '__module__', '') or ''
    if not mod.startswith('django.contrib.gis.geos'):
        return False
    return isinstance(value, _geos().GEOSGeometry)
