"""geotini for QGIS: expression functions, Processing algorithms, and copy
and paste of features as geotini strings.

QGIS calls classFactory() when it loads the plugin. Everything else is
imported from there, so loading the folder costs nothing until then.
"""


def classFactory(iface):  # noqa: N802 (the name QGIS looks for)
    from .plugin import GeotiniPlugin
    return GeotiniPlugin(iface)
