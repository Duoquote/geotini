"""The Processing algorithms: geotini:encode and geotini:decode.

Both stream features: nothing is held in memory but the current one.
Decoding reads the strings twice, because a Processing output needs its
geometry type before the first feature is written, and the strings are
the only place it can come from: the first pass decodes each string to
find its type, Z and M, the second writes the features. Decoding is fast
next to writing a GeoPackage, so the first pass costs less than the
second (README.md has the numbers).
"""

from qgis.core import (
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsFeature,
    QgsFeatureRequest,
    QgsField,
    QgsFields,
    QgsGeometry,
    QgsGeometryCollection,
    QgsProcessingAlgorithm,
    QgsProcessingException,
    QgsProcessingFeatureBasedAlgorithm,
    QgsProcessingOutputNumber,
    QgsProcessingParameterBoolean,
    QgsProcessingParameterCrs,
    QgsProcessingParameterEnum,
    QgsProcessingParameterFeatureSink,
    QgsProcessingParameterFeatureSource,
    QgsProcessingParameterField,
    QgsProcessingParameterNumber,
    QgsProcessingParameterString,
    QgsWkbTypes,
)

from . import compat, convert
from .loader import GeotiniError, _wkb, geotini

DEFAULT_MAX_LENGTH = 16777216
# The WKB the decode algorithm keeps between its two passes, so a layer is
# decoded once when it fits. 100,000 buildings take about 20 MB.
CACHE_BYTES = 256 * 1024 * 1024
DEFAULT_MAX_POSITIONS = 1048576

CHECKSUMS = ['none', 'short', 'full']
FAVORS = ['default', 'size', 'speed']
_MULTI = {'Point': 'MultiPoint', 'LineString': 'MultiLineString', 'Polygon': 'MultiPolygon'}


class _Base(object):
    def group(self):
        return ''

    def groupId(self):  # noqa: N802
        return ''

    def tr(self, s):
        return s


class EncodeAlgorithm(_Base, QgsProcessingFeatureBasedAlgorithm):
    FIELD_NAME = 'FIELD_NAME'
    PRECISION = 'PRECISION'
    Z_PRECISION = 'Z_PRECISION'
    M_PRECISION = 'M_PRECISION'
    CHECKSUM = 'CHECKSUM'
    FAVOR = 'FAVOR'
    CRS = 'CRS'
    DROP_M = 'DROP_M'
    SEGMENTIZE = 'SEGMENTIZE'
    KEEP_GEOMETRY = 'KEEP_GEOMETRY'

    def name(self):
        return 'encode'

    def displayName(self):  # noqa: N802
        return 'Encode geometries to a geotini field'

    def shortHelpString(self):  # noqa: N802
        return ('Adds a text field with each feature\'s geometry as a geotini string.\n\n'
                'The geometries are transformed to the CRS given first, WGS 84 by default, since a string holds '
                'no CRS and precision counts decimals in the CRS\'s units (5 is about a metre in degrees). Leave '
                'it empty to encode the layer\'s own coordinates.\n\n'
                'Z and M are kept. A string can\'t hold M without Z, so a layer with M and no Z needs "Drop M". '
                'Curves are turned into straight segments unless that\'s unchecked, in which case they stop the '
                'algorithm. A NULL geometry gives a NULL string.\n\n'
                '"Encoder: size" writes the canonical string, the same one every geotini implementation writes, '
                'which is the one to compare or deduplicate; it takes 2 to 3 times as long.')

    def createInstance(self):  # noqa: N802
        return EncodeAlgorithm()

    def outputName(self):  # noqa: N802
        return 'Encoded'

    def inputLayerTypes(self):  # noqa: N802
        return [compat.TYPE_VECTOR_ANY_GEOMETRY]

    def sourceFlags(self):  # noqa: N802
        # Any geometry can be encoded, valid or not: an open ring, a
        # self-intersecting polygon and a collapsed one are what they are.
        return compat.SKIP_VALIDITY

    def initParameters(self, config=None):  # noqa: N802
        self.addParameter(QgsProcessingParameterString(self.FIELD_NAME, 'Field name', defaultValue='geotini'))
        self.addParameter(QgsProcessingParameterNumber(self.PRECISION, 'Precision (decimals)', compat.NUMBER_INTEGER,
                                                       defaultValue=5, minValue=0, maxValue=15))
        self.addParameter(QgsProcessingParameterCrs(self.CRS, 'Encode in CRS (empty: the layer\'s)',
                                                    defaultValue='EPSG:4326', optional=True))
        self.addParameter(QgsProcessingParameterEnum(self.CHECKSUM, 'Check', CHECKSUMS, defaultValue=0))
        self.addParameter(QgsProcessingParameterEnum(self.FAVOR, 'Encoder', FAVORS, defaultValue=0))
        self.addParameter(QgsProcessingParameterBoolean(self.KEEP_GEOMETRY, 'Keep the geometry', defaultValue=True))
        self.addParameter(compat.advanced(QgsProcessingParameterNumber(
            self.Z_PRECISION, 'Z precision (-1: the same as precision)', compat.NUMBER_INTEGER,
            defaultValue=-1, minValue=-1, maxValue=15)))
        self.addParameter(compat.advanced(QgsProcessingParameterNumber(
            self.M_PRECISION, 'M precision (-1: the same as precision)', compat.NUMBER_INTEGER,
            defaultValue=-1, minValue=-1, maxValue=15)))
        self.addParameter(compat.advanced(QgsProcessingParameterBoolean(self.DROP_M, 'Drop M', defaultValue=False)))
        self.addParameter(compat.advanced(QgsProcessingParameterBoolean(
            self.SEGMENTIZE, 'Turn curves into straight segments', defaultValue=True)))

    def prepareAlgorithm(self, parameters, context, feedback):  # noqa: N802
        self.field_name = self.parameterAsString(parameters, self.FIELD_NAME, context).strip()
        if not self.field_name:
            raise QgsProcessingException('The field name is empty')
        zp = self.parameterAsInt(parameters, self.Z_PRECISION, context)
        mp = self.parameterAsInt(parameters, self.M_PRECISION, context)
        self.options = {
            'precision': self.parameterAsInt(parameters, self.PRECISION, context),
            'z_precision': None if zp < 0 else zp,
            'm_precision': None if mp < 0 else mp,
            'checksum': convert.checksum_option(CHECKSUMS[self.parameterAsEnum(parameters, self.CHECKSUM, context)]),
            'favor': convert.favor_option(FAVORS[self.parameterAsEnum(parameters, self.FAVOR, context)]),
            'm': 'drop' if self.parameterAsBool(parameters, self.DROP_M, context) else 'keep',
            'segmentize': self.parameterAsBool(parameters, self.SEGMENTIZE, context),
        }
        self.keep_geometry = self.parameterAsBool(parameters, self.KEEP_GEOMETRY, context)
        crs = self.parameterAsCrs(parameters, self.CRS, context)
        source = self.parameterAsSource(parameters, 'INPUT', context)
        # Checked here: an exception out of outputFields() aborts QGIS.
        if source is not None and source.fields().lookupField(self.field_name) >= 0:
            raise QgsProcessingException('The layer already has a field named %s' % self.field_name)
        self.transform = None
        if crs.isValid() and source is not None and source.sourceCrs().isValid() and crs != source.sourceCrs():
            self.transform = QgsCoordinateTransform(source.sourceCrs(), crs, context.transformContext())
        feedback.pushInfo(describe_codec())
        return True

    def outputFields(self, input_fields):  # noqa: N802
        fields = QgsFields(input_fields)
        fields.append(QgsField(self.field_name, compat.STRING))
        return fields

    def outputWkbType(self, input_type):  # noqa: N802
        return input_type if self.keep_geometry else compat.WKB_NO_GEOMETRY

    def outputCrs(self, input_crs):  # noqa: N802
        return input_crs if self.keep_geometry else QgsCoordinateReferenceSystem()

    def processFeature(self, feature, context, feedback):  # noqa: N802
        geom = feature.geometry()
        s = None
        if geom is not None and not geom.isNull():
            g = geom
            if self.transform is not None:
                g = QgsGeometry(geom)
                g.transform(self.transform)
            try:
                s = convert.from_qgs(g, **self.options)
            except (ValueError, TypeError) as e:
                raise QgsProcessingException('Feature %d: %s' % (feature.id(), e))
        out = QgsFeature(feature)
        attrs = feature.attributes()
        attrs.append(s)
        out.setAttributes(attrs)
        if not self.keep_geometry:
            out.clearGeometry()
        return [out]

    def supportInPlaceEdit(self, layer):  # noqa: N802
        return False


class DecodeAlgorithm(_Base, QgsProcessingAlgorithm):
    INPUT = 'INPUT'
    FIELD = 'FIELD'
    CRS = 'CRS'
    CHECKSUM = 'CHECKSUM'
    MAX_LENGTH = 'MAX_LENGTH'
    MAX_POSITIONS = 'MAX_POSITIONS'
    DROP_M = 'DROP_M'
    ERROR_FIELD = 'ERROR_FIELD'
    OUTPUT = 'OUTPUT'
    ERRORS = 'ERRORS'

    def name(self):
        return 'decode'

    def displayName(self):  # noqa: N802
        return 'Decode a geotini field to geometries'

    def shortHelpString(self):  # noqa: N802
        return ('Makes a layer of the geometries in a text field of geotini strings. The input can be a table '
                'without geometries, like a CSV file, or a layer whose geometry is replaced.\n\n'
                'A string holds no CRS, so you say which one the strings were written in: WGS 84 unless you know '
                'otherwise.\n\n'
                'The output\'s geometry type comes from the strings, read in a first pass: one type, or the '
                'multi type when single and multi parts of one kind are mixed (singles become one-part multis), '
                'or a generic geometry type for several kinds in 2D, which a GeoPackage keeps. Where the output '
                'takes one type (a temporary layer, a shapefile), or the strings have Z or M, several kinds become '
                'GeometryCollections, each holding one geometry. Z and M are kept. When only some strings have Z '
                'or M, the others get 0 for it.\n\n'
                'A string that\'s refused gives a row with no geometry and its error code (TRUNCATED, CHECKSUM, '
                'LIMIT_EXCEEDED and the others) in the error field, or, with "Rejected rows" set, goes there '
                'instead. Empty and NULL strings give a row with no geometry and no error.\n\n'
                'For strings from elsewhere, set the limits to what you expect, and require a check when every '
                'string was written with one.')

    def createInstance(self):  # noqa: N802
        return DecodeAlgorithm()

    def initAlgorithm(self, config=None):  # noqa: N802
        self.addParameter(QgsProcessingParameterFeatureSource(self.INPUT, 'Input layer or table',
                                                              [compat.TYPE_VECTOR]))
        self.addParameter(QgsProcessingParameterField(self.FIELD, 'Field with geotini strings',
                                                      parentLayerParameterName=self.INPUT,
                                                      type=compat.FIELD_STRING))
        self.addParameter(QgsProcessingParameterCrs(self.CRS, 'CRS of the strings', defaultValue='EPSG:4326'))
        self.addParameter(QgsProcessingParameterBoolean(self.CHECKSUM, 'Require a check in every string',
                                                        defaultValue=False))
        self.addParameter(compat.advanced(QgsProcessingParameterNumber(
            self.MAX_LENGTH, 'Most characters in a string', compat.NUMBER_INTEGER,
            defaultValue=DEFAULT_MAX_LENGTH, minValue=0)))
        self.addParameter(compat.advanced(QgsProcessingParameterNumber(
            self.MAX_POSITIONS, 'Most positions in a string', compat.NUMBER_INTEGER,
            defaultValue=DEFAULT_MAX_POSITIONS, minValue=0)))
        self.addParameter(compat.advanced(QgsProcessingParameterBoolean(self.DROP_M, 'Drop M', defaultValue=False)))
        self.addParameter(QgsProcessingParameterString(self.ERROR_FIELD, 'Error field (empty: none)',
                                                       defaultValue='geotini_error', optional=True))
        self.addParameter(QgsProcessingParameterFeatureSink(self.OUTPUT, 'Decoded',
                                                            compat.TYPE_VECTOR_ANY_GEOMETRY))
        self.addParameter(QgsProcessingParameterFeatureSink(self.ERRORS, 'Rejected rows', compat.TYPE_VECTOR,
                                                            optional=True, createByDefault=False))
        self.addOutput(QgsProcessingOutputNumber('REFUSED', 'Refused strings'))

    def processAlgorithm(self, parameters, context, feedback):  # noqa: N802
        source = self.parameterAsSource(parameters, self.INPUT, context)
        if source is None:
            raise QgsProcessingException(self.invalidSourceError(parameters, self.INPUT))
        field = self.parameterAsString(parameters, self.FIELD, context)
        index = source.fields().lookupField(field)
        if index < 0:
            raise QgsProcessingException('No field named %s' % field)
        crs = self.parameterAsCrs(parameters, self.CRS, context)
        read = {
            'checksum': self.parameterAsBool(parameters, self.CHECKSUM, context),
            'max_length': self.parameterAsInt(parameters, self.MAX_LENGTH, context),
            'max_positions': self.parameterAsInt(parameters, self.MAX_POSITIONS, context),
        }
        m = 'drop' if self.parameterAsBool(parameters, self.DROP_M, context) else 'keep'
        error_field = (self.parameterAsString(parameters, self.ERROR_FIELD, context) or '').strip()
        feedback.pushInfo(describe_codec())

        total = source.featureCount()
        step = 50.0 / total if total and total > 0 else 0

        # First pass: the output's geometry type. Each string's WKB is kept
        # for the second pass while it fits in CACHE_BYTES, so most layers
        # are decoded once.
        types, z, has_m = set(), False, False
        cache, cached = {}, 0
        request = QgsFeatureRequest().setFlags(compat.NO_GEOMETRY_FLAG).setSubsetOfAttributes([index])
        for i, f in enumerate(source.getFeatures(request, compat.SKIP_VALIDITY)):
            if feedback.isCanceled():
                return {}
            done = _decode_wkb(f.attributes()[index], read, m)
            if done[0] is not None:
                types.add(done[0])
                z = z or done[1] >= 3
                has_m = has_m or done[1] == 4
            if cached < CACHE_BYTES:
                cache[f.id()] = done
                cached += 64 + (len(done[2]) if done[2] else 0)
            feedback.setProgress(i * step)
        wkb_type, wrap = output_type(types, z, has_m)

        fields = QgsFields(source.fields())
        if error_field:
            if fields.lookupField(error_field) >= 0:
                raise QgsProcessingException('The input already has a field named %s' % error_field)
            fields.append(QgsField(error_field, compat.STRING))
        sink = None
        try:
            sink, dest = self.parameterAsSink(parameters, self.OUTPUT, context, fields, wkb_type, crs)
        except QgsProcessingException:
            if wkb_type != compat.WKB_UNKNOWN:
                raise
        if sink is None and wkb_type == compat.WKB_UNKNOWN:
            # A memory layer, a shapefile and others take one geometry
            # type: a collection holds any of them.
            wkb_type, wrap = compat.WKB['GeometryCollection'], True
            feedback.pushWarning('The strings hold several geometry types (%s) and the output takes one: each '
                                 'geometry is written as a GeometryCollection holding it. A GeoPackage output keeps '
                                 'each type.' % ', '.join(sorted(types)))
            sink, dest = self.parameterAsSink(parameters, self.OUTPUT, context, fields, wkb_type, crs)
        if sink is None:
            raise QgsProcessingException(self.invalidSinkError(parameters, self.OUTPUT))
        multi = (QgsWkbTypes.isMultiType(wkb_type) and not wrap
                 and QgsWkbTypes.flatType(wkb_type) != compat.WKB['GeometryCollection'])
        err_sink, err_dest = None, None
        if parameters.get(self.ERRORS) is not None:
            err_fields = QgsFields(source.fields())
            err_fields.append(QgsField(error_field or 'geotini_error', compat.STRING))
            err_sink, err_dest = self.parameterAsSink(parameters, self.ERRORS, context, err_fields,
                                                      compat.WKB_NO_GEOMETRY, QgsCoordinateReferenceSystem())

        # Second pass: the features. The input geometry isn't needed.
        request = QgsFeatureRequest().setFlags(compat.NO_GEOMETRY_FLAG)
        refused, first = 0, {}
        for i, f in enumerate(source.getFeatures(request, compat.SKIP_VALIDITY)):
            if feedback.isCanceled():
                break
            attrs = f.attributes()
            done = cache.pop(f.id(), None) or _decode_wkb(attrs[index], read, m)
            geom, code = None, done[3]
            if done[2] is not None:
                geom = QgsGeometry()
                geom.fromWkb(done[2])
                if geom.isNull():
                    # QGIS (3.28 to 4.4) refuses a MultiPoint holding an
                    # empty Point, which WKB can carry.
                    geom, code = None, 'UNSUPPORTED_GEOMETRY'
            if code is not None:
                refused += 1
                first.setdefault(code, f.id())
            if code is not None and err_sink is not None:
                out = QgsFeature(err_fields)
                out.setAttributes(attrs + [code])
                if not err_sink.addFeature(out, compat.FAST_INSERT):
                    raise QgsProcessingException(self.writeFeatureError(err_sink, parameters, self.ERRORS))
                continue
            out = QgsFeature(fields)
            out.setAttributes(attrs + [code] if error_field else attrs)
            if geom is not None:
                if multi and not geom.isMultipart():
                    geom.convertToMultiType()
                elif wrap and QgsWkbTypes.flatType(geom.wkbType()) != compat.WKB['GeometryCollection']:
                    collection = QgsGeometryCollection()
                    collection.addGeometry(geom.constGet().clone())
                    geom = QgsGeometry(collection)
                if z and not geom.constGet().is3D():
                    geom.get().addZValue(0)
                if has_m and not geom.constGet().isMeasure():
                    geom.get().addMValue(0)
                out.setGeometry(geom)
            if not sink.addFeature(out, compat.FAST_INSERT):
                # QGIS 3.x can't write a GeometryCollection with Z and no M
                # to a file (QgsVectorFileWriter fails in OGR_G_ImportFromWkb);
                # QGIS 4 can, and so can a temporary layer.
                raise QgsProcessingException(self.writeFeatureError(sink, parameters, self.OUTPUT))
            feedback.setProgress(50 + i * step)

        if refused:
            feedback.reportError('%d strings were refused: %s' % (refused, ', '.join(
                '%s (first in feature %d)' % (c, fid) for c, fid in sorted(first.items()))), False)
        results = {self.OUTPUT: dest, 'REFUSED': refused}
        if err_dest is not None:
            results[self.ERRORS] = err_dest
        return results


def _decode_wkb(s, read, m):
    """(geometry type, values per position, WKB, error code) for one value of
    the field: all None for NULL and empty strings."""
    if not isinstance(s, str) or not s:
        return None, None, None, None
    try:
        g = geotini.decode(s, **read)
    except GeotiniError as e:
        return None, None, None, e.code
    if m == 'drop':
        g = _wkb.strip_m(g)
    return g['type'], _wkb._dim_of(g), _wkb.dumps(g), None


def output_type(types, z, m):
    """(the output's geometry type, whether each geometry is wrapped in a
    GeometryCollection) for strings of these geometry types, with Z or M.

    One type is that type, and singles with multis of one kind are the
    multi type. Several kinds are QGIS's generic type when they're 2D, and
    a GeometryCollection holding each geometry otherwise: QGIS has no
    generic type with Z or M, and a layer of the generic type drops them.
    No geometries at all is a table.
    """
    if not types:
        return compat.WKB_NO_GEOMETRY, False
    kinds = set(_MULTI.get(t, t) for t in types)
    if len(types) == 1:
        base, wrap = compat.WKB[next(iter(types))], False
    elif len(kinds) == 1:
        base, wrap = compat.WKB[kinds.pop()], False
    elif not z and not m:
        return compat.WKB_UNKNOWN, False
    else:
        base, wrap = compat.WKB['GeometryCollection'], True
    return QgsWkbTypes.zmType(base, z, m), wrap


def describe_codec():
    from .loader import describe
    return 'Using ' + describe()
