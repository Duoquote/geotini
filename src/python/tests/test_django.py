"""geotini.django against Django: the field on SQLite with GeoJSON values
(no GEOS needed), and to_geos, from_geos and the field with GEOS values
when the GEOS library loads (GEOS_LIBRARY_PATH names it if Django can't
find it)."""

import os
import unittest

import geotini

from .adapters import geometry_vectors, has_open_ring, optional, settings as vector_settings, dims

django = optional('django')
gdj = None
_MODELS = {}

if django is not None:
    from django.conf import settings as _settings

    if not _settings.configured:
        extra = {}
        if os.environ.get('GEOS_LIBRARY_PATH'):
            extra['GEOS_LIBRARY_PATH'] = os.environ['GEOS_LIBRARY_PATH']
        _settings.configure(DATABASES={'default': {'ENGINE': 'django.db.backends.sqlite3', 'NAME': ':memory:'}},
                            INSTALLED_APPS=['django.contrib.contenttypes'], USE_TZ=True, **extra)
        django.setup()
    gdj = optional('geotini.django')


def _geos_ok():
    try:
        from django.contrib.gis.geos import Point
        Point(1, 2).wkb
        return True
    except Exception:
        return False


def models():
    """The test models, made once, with their tables."""
    if not _MODELS:
        from django.db import connection, models as m

        class Shape(m.Model):
            shape = gdj.GeotiniField(geometry='geojson', null=True)
            checked = gdj.GeotiniField(geometry='geojson', precision=6, checksum=True, null=True)

            class Meta:
                app_label = 'geotini_tests'

        _MODELS['Shape'] = Shape
        tables = [Shape]
        if _geos_ok():
            class Parcel(m.Model):
                shape = gdj.GeotiniField(srid=4326, unique=True)

                class Meta:
                    app_label = 'geotini_tests'

            _MODELS['Parcel'] = Parcel
            tables.append(Parcel)
        with connection.schema_editor() as editor:
            for t in tables:
                editor.create_model(t)
    return _MODELS


@unittest.skipIf(gdj is None, 'Django is not installed')
class GeoJsonField(unittest.TestCase):
    def test_save_and_load(self):
        Shape = models()['Shape']
        poly = {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]}
        a = Shape.objects.create(shape=poly, checked=poly)
        b = Shape.objects.get(pk=a.pk)
        self.assertEqual(b.shape, {'type': 'Polygon', 'coordinates': [[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]]})
        # The column holds the canonical string at the field's settings.
        from django.db import connection
        with connection.cursor() as cur:
            cur.execute('SELECT shape, checked FROM %s WHERE id = %%s' % Shape._meta.db_table, [a.pk])
            raw = tuple(cur.fetchone())
        self.assertEqual(raw, (geotini.encode(poly, favor='size'),
                               geotini.encode(poly, favor='size', precision=6, checksum=True)))
        # So a lookup by geometry, or by any string of it, finds the row.
        self.assertEqual(Shape.objects.filter(shape=poly).count(), 1)
        self.assertEqual(Shape.objects.filter(shape=geotini.encode(poly, precision=7)).count(), 1)
        self.assertEqual(Shape.objects.filter(shape=None).count(), 0)
        empty = Shape.objects.create()
        self.assertIsNone(Shape.objects.get(pk=empty.pk).shape)

    def test_m_and_geo_interface(self):
        Shape = models()['Shape']
        zm = {'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]}
        a = Shape.objects.create(shape=zm)
        self.assertEqual(Shape.objects.get(pk=a.pk).shape['coordinates'][0], [1.0, 2.0, 3.0, 4.0])

        class Thing(object):
            __geo_interface__ = {'type': 'Point', 'coordinates': [1, 2]}

        b = Shape.objects.create(shape=Thing())
        self.assertEqual(Shape.objects.get(pk=b.pk).shape, {'type': 'Point', 'coordinates': [1.0, 2.0]})

    def test_deconstruct_and_checks(self):
        f = gdj.GeotiniField(precision=6, checksum='short', geometry='geojson', max_positions=1000)
        _, path, args, kwargs = f.deconstruct()
        self.assertEqual(path, 'geotini.django.GeotiniField')
        self.assertEqual(kwargs, {'precision': 6, 'checksum': 'short', 'geometry': 'geojson', 'max_positions': 1000})
        self.assertEqual(gdj.GeotiniField(**kwargs).deconstruct()[3], kwargs)
        self.assertRaises(ValueError, gdj.GeotiniField, precision=16)
        self.assertRaises(ValueError, gdj.GeotiniField, geometry='wkt')
        self.assertRaises(ValueError, gdj.GeotiniField, max_positions=-1)

    def test_reading_limits_and_checks(self):
        from django.core.exceptions import ValidationError
        f = gdj.GeotiniField(geometry='geojson', checksum=True, max_positions=10)
        plain = geotini.encode({'type': 'Point', 'coordinates': [1, 2]})
        self.assertRaises(ValidationError, f.to_python, plain)
        self.assertEqual(f.to_python(geotini.encode({'type': 'Point', 'coordinates': [1, 2]}, checksum=True)),
                         {'type': 'Point', 'coordinates': [1.0, 2.0]})
        big = geotini.encode({'type': 'LineString', 'coordinates': [[i, i] for i in range(20)]}, checksum=True)
        self.assertRaises(ValidationError, f.to_python, big)

    def test_form_field(self):
        f = gdj.GeotiniField(geometry='geojson')
        form = f.formfield()
        self.assertTrue(isinstance(form, gdj.GeotiniFormField))
        poly = {'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1], [0, 0]]]}
        s = form.prepare_value(poly)
        self.assertEqual(s, geotini.encode(poly, favor='size'))
        self.assertEqual(form.clean(s)['type'], 'Polygon')
        from django.core.exceptions import ValidationError
        self.assertRaises(ValidationError, form.clean, 'not a geotini string!')


def _representable(s):
    g = geotini.decode(s)
    if has_open_ring(g) or dims(g) == 4:
        return False
    if g['type'] == 'MultiPoint' and any(not len(p) for p in g['coordinates']):
        return False
    try:
        gdj.to_geos(s)
    except Exception:
        return False
    return True


@unittest.skipIf(gdj is None, 'Django is not installed')
class Geos(unittest.TestCase):
    def setUp(self):
        if not _geos_ok():
            self.skipTest('the GEOS library did not load')

    def test_vectors_both_ways(self):
        strings = [s for s in geometry_vectors() if _representable(s)]
        self.assertGreater(len(strings), 2500)
        for s in strings:
            self.assertEqual(gdj.from_geos(gdj.to_geos(s), favor='size', **vector_settings(s)), geotini.canonical(s), s)

    def test_field(self):
        from django.contrib.gis.geos import GEOSGeometry, Polygon
        Parcel = models()['Parcel']
        poly = Polygon(((0, 0), (1, 0), (1, 1), (0, 0)))
        a = Parcel.objects.create(shape=poly)
        b = Parcel.objects.get(pk=a.pk)
        self.assertTrue(isinstance(b.shape, GEOSGeometry))
        self.assertEqual(b.shape.srid, 4326)
        self.assertTrue(b.shape.equals_exact(poly))
        self.assertEqual(Parcel.objects.filter(shape=poly).count(), 1)
        from django.db import IntegrityError, transaction
        with transaction.atomic():
            self.assertRaises(IntegrityError, Parcel.objects.create, shape=poly.wkt and GEOSGeometry(poly.wkt))

    def test_z_m_srid(self):
        from django.contrib.gis.geos import LineString, Point
        z = LineString((1, 2, 3), (4, 5, 6))
        s = gdj.from_geos(z)
        self.assertEqual(geotini.decode(s)['coordinates'], [[1.0, 2.0, 3.0], [4.0, 5.0, 6.0]])
        self.assertTrue(gdj.to_geos(s).hasz)
        self.assertEqual(gdj.to_geos(s, srid=3857).srid, 3857)
        zm = geotini.encode({'type': 'LineString', 'coordinates': [[1, 2, 3, 4], [5, 6, 7, 8]]})
        self.assertRaises(ValueError, gdj.to_geos, zm)
        self.assertEqual(gdj.to_geos(zm, m='drop').coords, ((1.0, 2.0, 3.0), (5.0, 6.0, 7.0)))
        self.assertEqual(geotini.decode(gdj.from_geos(Point())), {'type': 'Point', 'coordinates': []})
        self.assertRaises(TypeError, gdj.from_geos, {'type': 'Point', 'coordinates': [1, 2]})
        # GEOS refuses an open ring.
        open_ring = geotini.encode({'type': 'Polygon', 'coordinates': [[[0, 0], [1, 0], [1, 1]]]})
        self.assertRaises(ValueError, gdj.to_geos, open_ring)


if __name__ == '__main__':
    unittest.main()
