# -*- coding: utf-8 -*-
"""geotini for ArcGIS Pro: a Python toolbox with two tools.

- Encode Geometries To A geotini Field (EncodeField) adds a text field to a
  feature class or layer, with each feature's geometry as a geotini string.
- Decode A geotini Field To Features (DecodeField) makes a feature class
  from a table or layer with a text field of geotini strings.

geotini_arcgis.py next to this file does the work; it uses geotini
installed in the active Python environment when that's as new as the copy
in geotini_arcgis_vendor/, and the copy otherwise. README.md says how to
set up either.

This toolbox was written against the ArcGIS Pro 3.x arcpy documentation
and tested with a stand-in for arcpy, never in ArcGIS Pro itself.
"""

import os
import sys

import arcpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import geotini_arcgis as ga  # noqa: E402

CHECKSUMS = {'none': None, 'short': 'short', 'full': True}
ENCODERS = {'default': None, 'size': 'size', 'speed': 'speed'}
SHAPES = {'Automatic': None, 'Point': 'POINT', 'Multipoint': 'MULTIPOINT', 'Polyline': 'POLYLINE',
          'Polygon': 'POLYGON'}
DEFAULT_MAX_LENGTH = 16777216
DEFAULT_MAX_POSITIONS = 1048576
# A shapefile's text fields hold at most 254 characters.
SHAPEFILE_TEXT = 254


def _param(name, label, datatype, kind='Required', direction='Input', value=None, values=None, category=None):
    p = arcpy.Parameter(displayName=label, name=name, datatype=datatype, parameterType=kind, direction=direction,
                        category=category)
    if values is not None:
        p.filter.type = 'ValueList'
        p.filter.list = values
    if value is not None:
        p.value = value
    return p


def _wgs84():
    return arcpy.SpatialReference(4326)


class Toolbox(object):
    def __init__(self):
        self.label = 'geotini'
        self.alias = 'geotini'
        self.tools = [EncodeField, DecodeField]


class EncodeField(object):
    def __init__(self):
        self.label = 'Encode Geometries To A geotini Field'
        self.description = ('Adds a text field with each feature\'s geometry as a geotini string. The geometries are '
                            'projected to the spatial reference given first, WGS 1984 by default, because a string '
                            'holds no spatial reference and its precision counts decimals in that reference\'s units.')
        self.canRunInBackground = True

    def getParameterInfo(self):
        p_in = _param('in_features', 'Input Features', 'GPFeatureLayer')
        p_field = _param('field_name', 'Field Name', 'GPString', value='geotini')
        p_prec = _param('precision', 'Precision (decimals)', 'GPLong', value=5)
        p_prec.filter.type = 'Range'
        p_prec.filter.list = [0, 15]
        p_sr = _param('spatial_reference', 'Encode In Spatial Reference', 'GPSpatialReference', kind='Optional',
                      value=_wgs84())
        p_check = _param('checksum', 'Check', 'GPString', value='none', values=sorted(CHECKSUMS))
        p_enc = _param('encoder', 'Encoder', 'GPString', value='default', values=['default', 'size', 'speed'])
        p_zp = _param('z_precision', 'Z Precision', 'GPLong', kind='Optional', category='Z and M')
        p_mp = _param('m_precision', 'M Precision', 'GPLong', kind='Optional', category='Z and M')
        p_drop = _param('drop_m', 'Drop M', 'GPBoolean', kind='Optional', value=False, category='Z and M')
        p_out = _param('out_features', 'Updated Features', 'GPFeatureLayer', kind='Derived', direction='Output')
        p_out.parameterDependencies = [p_in.name]
        p_out.schema.clone = True
        return [p_in, p_field, p_prec, p_sr, p_check, p_enc, p_zp, p_mp, p_drop, p_out]

    def isLicensed(self):
        return True

    def updateParameters(self, parameters):
        return

    def updateMessages(self, parameters):
        p_in, p_field = parameters[0], parameters[1]
        if p_in.value and p_field.valueAsText:
            names = [f.name.lower() for f in arcpy.ListFields(p_in.valueAsText)]
            if p_field.valueAsText.lower() in names:
                p_field.setErrorMessage('The input already has a field named %s.' % p_field.valueAsText)
        for p in parameters[6:8]:
            if p.value is not None and not 0 <= p.value <= 15:
                p.setErrorMessage('A precision is from 0 to 15.')

    def execute(self, parameters, messages):
        in_fc = parameters[0].valueAsText
        field = parameters[1].valueAsText
        options = {
            'precision': parameters[2].value,
            'checksum': CHECKSUMS[parameters[4].valueAsText],
            'favor': ENCODERS[parameters[5].valueAsText],
            'z_precision': parameters[6].value,
            'm_precision': parameters[7].value,
        }
        sr = parameters[3].value
        m = 'drop' if parameters[8].value else 'keep'
        messages.addMessage('Using %s' % ga.describe())
        desc = arcpy.Describe(in_fc)
        has_z, has_m = bool(desc.hasZ), bool(desc.hasM)
        strings = encode_rows(in_fc, options, sr, has_z, has_m, m)
        longest = max([len(s) for s in strings.values() if s] or [1])
        if getattr(desc, 'dataType', '') == 'ShapeFile' and longest > SHAPEFILE_TEXT:
            raise arcpy.ExecuteError('The longest string has %d characters, and a shapefile field holds %d. Use a '
                                     'geodatabase feature class.' % (longest, SHAPEFILE_TEXT))
        arcpy.management.AddField(in_fc, field, 'TEXT', field_length=max(longest, 1))
        with arcpy.da.UpdateCursor(in_fc, ['OID@', field]) as cursor:
            for oid, _ in cursor:
                cursor.updateRow([oid, strings.get(oid)])
        messages.addMessage('Encoded %d features, the longest string %d characters.' % (len(strings), longest))
        arcpy.SetParameterAsText(9, in_fc)

    def postExecute(self, parameters):
        return


def encode_rows(in_fc, options, sr, has_z, has_m, m):
    """{OID: geotini string, or None for a null shape}."""
    deviation = 10.0 ** -options['precision']
    out = {}
    with arcpy.da.SearchCursor(in_fc, ['OID@', 'SHAPE@'], spatial_reference=sr) as cursor:
        for oid, geom in cursor:
            try:
                g = ga.from_arcpy(geom, has_z, has_m, m, densify=deviation)
                out[oid] = ga.geotini.encode(g, **options) if g is not None else None
            except (ValueError, TypeError) as e:
                raise arcpy.ExecuteError('Feature %s: %s' % (oid, e))
    return out


class DecodeField(object):
    def __init__(self):
        self.label = 'Decode A geotini Field To Features'
        self.description = ('Makes a feature class of the geometries in a text field of geotini strings. A string '
                            'holds no spatial reference, so you say which one the strings were written in. A string '
                            'that\'s refused gives a row with no shape and its error code, or goes to the rejected '
                            'rows table when one is given.')
        self.canRunInBackground = True

    def getParameterInfo(self):
        p_in = _param('in_table', 'Input Table', 'GPTableView')
        p_field = _param('field', 'geotini Field', 'Field')
        p_field.parameterDependencies = [p_in.name]
        p_field.filter.list = ['Text']
        p_out = _param('out_features', 'Output Feature Class', 'DEFeatureClass', direction='Output')
        p_sr = _param('spatial_reference', 'Spatial Reference Of The Strings', 'GPSpatialReference', value=_wgs84())
        p_shape = _param('geometry_type', 'Geometry Type', 'GPString', value='Automatic', values=list(SHAPES))
        p_check = _param('require_checksum', 'Require A Check In Every String', 'GPBoolean', kind='Optional',
                         value=False)
        p_len = _param('max_length', 'Most Characters In A String', 'GPLong', kind='Optional',
                       value=DEFAULT_MAX_LENGTH, category='Limits')
        p_pos = _param('max_positions', 'Most Positions In A String', 'GPLong', kind='Optional',
                       value=DEFAULT_MAX_POSITIONS, category='Limits')
        p_drop = _param('drop_m', 'Drop M', 'GPBoolean', kind='Optional', value=False)
        p_err = _param('error_field', 'Error Field', 'GPString', kind='Optional', value='geotini_error')
        p_rej = _param('out_rejected', 'Rejected Rows', 'DETable', kind='Optional', direction='Output')
        return [p_in, p_field, p_out, p_sr, p_shape, p_check, p_len, p_pos, p_drop, p_err, p_rej]

    def isLicensed(self):
        return True

    def updateParameters(self, parameters):
        return

    def updateMessages(self, parameters):
        for p in parameters[6:8]:
            if p.value is not None and p.value < 0:
                p.setErrorMessage('A limit is 0 or more.')

    def execute(self, parameters, messages):
        values = [p.valueAsText for p in parameters]
        read = {'checksum': bool(parameters[5].value), 'max_length': parameters[6].value,
                'max_positions': parameters[7].value}
        decode_table(values[0], values[1], values[2], parameters[3].value, SHAPES[values[4]], read,
                     'drop' if parameters[8].value else 'keep', values[9] or '', values[10], messages)

    def postExecute(self, parameters):
        return


def decode_table(in_table, field, out_fc, sr, shape, read, m, error_field, out_rejected, messages):
    """The work of DecodeField. Returns (rows written, rows refused)."""
    messages.addMessage('Using %s' % ga.describe())

    # First pass: the geometry type, Z and M, from the strings.
    types, has_z, has_m = {}, False, False
    with arcpy.da.SearchCursor(in_table, [field]) as cursor:
        for (s,) in cursor:
            if not s:
                continue
            try:
                g = ga.geotini.decode(s, **read)
            except ga.GeotiniError:
                continue
            types[g['type']] = types.get(g['type'], 0) + 1
            d = ga.dims(g)
            has_z = has_z or d >= 3
            has_m = has_m or (d == 4 and m == 'keep')
    if shape is None:
        shape = ga.output_shape(types)
        if shape is None and types:
            raise arcpy.ExecuteError(
                'The strings hold several kinds of geometry (%s), and a feature class holds one. Choose the Geometry '
                'Type; strings of the other kinds are then refused with UNSUPPORTED_GEOMETRY.' % ', '.join(
                    '%d %s' % (n, t) for t, n in sorted(types.items())))
        shape = shape or 'POINT'

    out_path, out_name = os.path.split(out_fc)
    arcpy.management.CreateFeatureclass(out_path, out_name, shape, has_m='ENABLED' if has_m else 'DISABLED',
                                        has_z='ENABLED' if has_z else 'DISABLED', spatial_reference=sr)
    copied = _copy_fields(in_table, out_fc, out_path)
    names = [n for n, _ in copied]
    err_name = None
    if error_field:
        err_name = arcpy.ValidateFieldName(error_field, out_path)
        arcpy.management.AddField(out_fc, err_name, 'TEXT', field_length=32)
    rejected = None
    if out_rejected:
        rej_path, rej_name = os.path.split(out_rejected)
        arcpy.management.CreateTable(rej_path, rej_name)
        rej_fields = _copy_fields(in_table, out_rejected, rej_path)
        rej_err = arcpy.ValidateFieldName(error_field or 'geotini_error', rej_path)
        arcpy.management.AddField(out_rejected, rej_err, 'TEXT', field_length=32)
        rejected = arcpy.da.InsertCursor(out_rejected, [n for n, _ in rej_fields] + [rej_err])

    source_names = [src for _, src in copied]
    index = source_names.index(field) if field in source_names else None
    read_fields = source_names + ([field] if index is None else [])
    index = read_fields.index(field)
    written = refused = 0
    out_fields = ['SHAPE@'] + names + ([err_name] if err_name else [])
    try:
        with arcpy.da.SearchCursor(in_table, read_fields) as cursor, \
                arcpy.da.InsertCursor(out_fc, out_fields) as insert:
            for row in cursor:
                row = list(row)
                s = row[index]
                geom, code = None, None
                if s:
                    try:
                        g = ga.geotini.decode(s, **read)
                        if m == 'drop' and ga.dims(g) == 4:
                            g = _strip_m(g)
                        geom = ga.to_arcpy(arcpy, g, shape, has_z, has_m, sr)
                    except ga.GeotiniError as e:
                        code = e.code
                    except ValueError:
                        code = ga.UNSUPPORTED
                attrs = row[:len(names)]
                if code is not None:
                    refused += 1
                    if rejected is not None:
                        rejected.insertRow(attrs + [code])
                        continue
                insert.insertRow([geom] + attrs + ([code] if err_name else []))
                written += 1
    finally:
        if rejected is not None:
            del rejected
    if refused:
        messages.addWarningMessage('%d strings were refused.' % refused)
    messages.addMessage('Wrote %d features.' % written)
    return written, refused


def _copy_fields(in_table, out_table, out_path):
    """Adds in_table's ordinary fields to out_table; returns [(new name,
    source name)]."""
    out = []
    for f in arcpy.ListFields(in_table):
        kind = ga.FIELD_TYPES.get(f.type)
        if kind is None or f.required:
            continue
        name = arcpy.ValidateFieldName(f.name, out_path)
        kw = {'field_alias': f.aliasName}
        if kind == 'TEXT':
            kw['field_length'] = f.length
        arcpy.management.AddField(out_table, name, kind, **kw)
        out.append((name, f.name))
    return out


def _strip_m(g):
    t = g['type']
    if t == 'GeometryCollection':
        return {'type': t, 'geometries': [_strip_m(x) for x in g['geometries']]}
    depth = {'Point': 0, 'LineString': 1, 'MultiPoint': 1, 'Polygon': 2, 'MultiLineString': 2, 'MultiPolygon': 3}[t]

    def walk(c, k):
        return c[:3] if k == 0 else [walk(x, k - 1) for x in c]
    return {'type': t, 'coordinates': walk(g['coordinates'], depth)}
