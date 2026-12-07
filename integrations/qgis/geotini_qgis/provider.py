from qgis.core import QgsProcessingProvider

from .algorithms import DecodeAlgorithm, EncodeAlgorithm


class GeotiniProvider(QgsProcessingProvider):
    """The geotini algorithms: geotini:encode and geotini:decode."""

    def id(self):
        return 'geotini'

    def name(self):
        return 'geotini'

    def icon(self):
        import os
        from qgis.PyQt.QtGui import QIcon
        return QIcon(os.path.join(os.path.dirname(__file__), 'icon.png'))

    def longName(self):  # noqa: N802
        from .loader import describe
        return 'geotini (%s)' % describe()

    def loadAlgorithms(self):  # noqa: N802
        self.addAlgorithm(EncodeAlgorithm())
        self.addAlgorithm(DecodeAlgorithm())
