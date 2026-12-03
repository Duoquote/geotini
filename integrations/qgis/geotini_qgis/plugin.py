from qgis.core import Qgis, QgsApplication, QgsMessageLog, QgsVectorLayer

from . import expressions
from .loader import describe

MENU = '&geotini'


class GeotiniPlugin(object):
    def __init__(self, iface):
        self.iface = iface
        self.provider = None
        self.actions = []

    # Processing calls this also when the plugin runs without the GUI, in
    # qgis_process, so the expression functions are registered here too.
    def initProcessing(self):  # noqa: N802
        expressions.register()
        if self.provider is None:
            from .provider import GeotiniProvider
            self.provider = GeotiniProvider()
            QgsApplication.processingRegistry().addProvider(self.provider)

    def initGui(self):  # noqa: N802
        self.initProcessing()
        QgsMessageLog.logMessage(describe(), 'geotini', Qgis.Info)
        from qgis.PyQt.QtWidgets import QAction
        for text, slot in (('Copy selected features as geotini strings', self.copy),
                           ('Paste geotini strings as features', self.paste)):
            action = QAction(text, self.iface.mainWindow())
            action.triggered.connect(slot)
            self.iface.addPluginToMenu(MENU, action)
            self.actions.append(action)

    def unload(self):
        for action in self.actions:
            self.iface.removePluginMenu(MENU, action)
        self.actions = []
        if self.provider is not None:
            QgsApplication.processingRegistry().removeProvider(self.provider)
            self.provider = None
        expressions.unregister()

    def _message(self, text, level=Qgis.Info):
        self.iface.messageBar().pushMessage('geotini', text, level=level, duration=6)

    def copy(self):
        from qgis.PyQt.QtWidgets import QApplication
        from .clipboard import copy_strings
        layer = self.iface.activeLayer()
        if not isinstance(layer, QgsVectorLayer) or not layer.isSpatial():
            return self._message('Select features in a vector layer first', Qgis.Warning)
        features = layer.selectedFeatures()
        if not features:
            return self._message('No features are selected in %s' % layer.name(), Qgis.Warning)
        try:
            strings = copy_strings(layer, features)
        except ValueError as e:
            return self._message(str(e), Qgis.Critical)
        QApplication.clipboard().setText('\n'.join(strings))
        self._message('Copied %d geotini strings, in WGS 84' % len(strings))

    def paste(self):
        from qgis.PyQt.QtWidgets import QApplication
        from .clipboard import paste_features
        layer = self.iface.activeLayer()
        if not isinstance(layer, QgsVectorLayer) or not layer.isSpatial() or not layer.isEditable():
            return self._message('Paste needs a vector layer in edit mode', Qgis.Warning)
        features, problems = paste_features(layer, QApplication.clipboard().text())
        if features:
            layer.beginEditCommand('Paste geotini strings')
            layer.addFeatures(features)
            layer.endEditCommand()
            self.iface.mapCanvas().refresh()
        text = 'Pasted %d features' % len(features)
        if problems:
            text += '; ' + '; '.join('line %d: %s' % p for p in problems[:5])
            if len(problems) > 5:
                text += '; and %d more' % (len(problems) - 5)
        self._message(text, Qgis.Warning if problems else Qgis.Info)
