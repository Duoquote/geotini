"""Names that moved between QGIS 3.28 and QGIS 4.

QGIS 3.36 and newer have scoped enums in Qgis (Qgis.ProcessingSourceType
and the rest), and QGIS 4 builds on Qt 6, where QgsField takes a
QMetaType.Type. The old names still exist in 4.4, but they're deprecated,
so the new ones are taken wherever they exist.
"""

from qgis.core import Qgis
from qgis import core
from qgis.PyQt import QtCore


def _pick(*paths):
    for path in paths:
        obj = core if not path.startswith('QtCore.') else QtCore
        for part in path.replace('QtCore.', '', 1).split('.'):
            obj = getattr(obj, part, None)
            if obj is None:
                break
        else:
            return obj
    raise AttributeError('none of %s' % (paths,))


QGIS_VERSION_INT = Qgis.QGIS_VERSION_INT

TYPE_VECTOR = _pick('Qgis.ProcessingSourceType.Vector', 'QgsProcessing.TypeVector')
TYPE_VECTOR_ANY_GEOMETRY = _pick('Qgis.ProcessingSourceType.VectorAnyGeometry', 'QgsProcessing.TypeVectorAnyGeometry')
NUMBER_INTEGER = _pick('Qgis.ProcessingNumberParameterType.Integer', 'QgsProcessingParameterNumber.Integer')
FIELD_STRING = _pick('Qgis.ProcessingFieldParameterDataType.String', 'QgsProcessingParameterField.String')
FLAG_ADVANCED = _pick('Qgis.ProcessingParameterFlag.Advanced', 'QgsProcessingParameterDefinition.FlagAdvanced')
FAST_INSERT = _pick('QgsFeatureSink.Flag.FastInsert', 'QgsFeatureSink.FastInsert')
SKIP_VALIDITY = _pick('Qgis.ProcessingFeatureSourceFlag.SkipGeometryValidityChecks',
                      'QgsProcessingFeatureSource.FlagSkipGeometryValidityChecks')
NO_GEOMETRY_FLAG = _pick('Qgis.FeatureRequestFlag.NoGeometry', 'QgsFeatureRequest.NoGeometry')

WKB_UNKNOWN = _pick('Qgis.WkbType.Unknown', 'QgsWkbTypes.Unknown')
WKB_NO_GEOMETRY = _pick('Qgis.WkbType.NoGeometry', 'QgsWkbTypes.NoGeometry')
WKB = dict((name, _pick('Qgis.WkbType.' + name, 'QgsWkbTypes.' + name)) for name in (
    'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'))

# QgsField takes a QMetaType.Type from 3.38 on, and only a QVariant.Type
# before.
if QGIS_VERSION_INT >= 33800:
    STRING = QtCore.QMetaType.Type.QString
else:
    STRING = QtCore.QVariant.String


def advanced(param):
    param.setFlags(param.flags() | FLAG_ADVANCED)
    return param
