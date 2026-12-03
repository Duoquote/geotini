"""Copy features as geotini strings, and paste strings as features.

Copy takes the selected features of the active layer, transforms them to
WGS 84 and writes one string per line. Paste reads one string per line,
in WGS 84, and adds the features to the active layer, which has to be in
edit mode. Both are in the Plugins > geotini menu.

The functions below don't touch the GUI, so the tests run them headless.
"""

from qgis.core import (
    QgsCoordinateReferenceSystem,
    QgsCoordinateTransform,
    QgsFeature,
    QgsGeometry,
    QgsProject,
    QgsVectorLayerUtils,
    QgsWkbTypes,
)

from . import convert
from .loader import GeotiniError

WGS84 = 'EPSG:4326'
#: Precision of copied strings: 7 decimals is about a centimetre.
PRECISION = 7
# Pasted text is a user's clipboard: keep a string to what a person pastes.
PASTE_LIMITS = {'max_length': 1 << 20, 'max_positions': 1 << 18}


def _transform(src, dst):
    if not src.isValid() or not dst.isValid() or src == dst:
        return None
    return QgsCoordinateTransform(src, dst, QgsProject.instance().transformContext())


def copy_strings(layer, features, precision=PRECISION):
    """The geotini strings of features (in WGS 84), skipping NULL
    geometries. Raises ValueError for one that can't be encoded."""
    xf = _transform(layer.crs(), QgsCoordinateReferenceSystem(WGS84))
    out = []
    for f in features:
        g = f.geometry()
        if g is None or g.isNull():
            continue
        if xf is not None:
            g = QgsGeometry(g)
            g.transform(xf)
        out.append(convert.from_qgs(g, precision, favor='size', segmentize=True))
    return out


def paste_features(layer, text):
    """Features for layer from text, one geotini string per line, in WGS
    84. Returns (features, problems): problems is a list of (line number,
    reason) for lines that were skipped, and of geometries QGIS had to
    change to fit the layer (Z or M dropped, say)."""
    xf = _transform(QgsCoordinateReferenceSystem(WGS84), layer.crs())
    features, problems = [], []
    lw = layer.wkbType()
    for n, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if not s:
            continue
        try:
            g = convert.to_qgs(s, **PASTE_LIMITS)
        except GeotiniError as e:
            problems.append((n, 'refused: %s' % e.code))
            continue
        except ValueError as e:
            problems.append((n, str(e)))
            continue
        if xf is not None:
            g.transform(xf)
        f = QgsFeature(layer.fields())
        f.setGeometry(g)
        # makeFeatureCompatible would turn a polygon into its outline for a
        # line layer, say: only single and multi parts of one kind go in.
        same_kind = QgsWkbTypes.geometryType(g.wkbType()) == QgsWkbTypes.geometryType(lw)
        fitted = QgsVectorLayerUtils.makeFeatureCompatible(f, layer) if same_kind else []
        if not fitted:
            problems.append((n, 'a %s doesn\'t fit a %s layer' % (QgsWkbTypes.displayString(g.wkbType()),
                                                                QgsWkbTypes.displayString(lw))))
            continue
        for out in fitted:
            ow = out.geometry().wkbType()
            if QgsWkbTypes.hasZ(g.wkbType()) and not QgsWkbTypes.hasZ(ow):
                problems.append((n, 'Z dropped: the layer has none'))
            if QgsWkbTypes.hasM(g.wkbType()) and not QgsWkbTypes.hasM(ow):
                problems.append((n, 'M dropped: the layer has none'))
        features.extend(fitted)
    return features, problems
