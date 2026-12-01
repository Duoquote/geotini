// Mapbox GL JS 3: the same functions as the MapLibre module. addSource with
// a GeoJSON source, addLayer with a beforeId and getSource(id).setData take
// the same arguments in both libraries.
//
//   import { addGeotiniLayer } from '@duoquote/geotini/mapbox';
//   map.on('load', () => addGeotiniLayer(map, 'route', str, { layer: { paint: { 'line-color': '#c00' } } }));
/* @ts-self-types="../types/mapbox.d.ts" */
export { geotiniData, geotiniSource, addGeotiniLayer, setGeotiniData, fromFeature, fromFeatureCollection } from './maplibre.js';
