// MapLibre GL JS (and Mapbox GL JS, see mapbox.js): geotini strings as
// GeoJSON sources and layers.
//
//   import { addGeotiniLayer, setGeotiniData } from '@duoquote/geotini/maplibre';
//   map.on('load', () => addGeotiniLayer(map, 'parcels', strings, { layer: { paint: { 'fill-color': '#0a7' } } }));
//   setGeotiniData(map, 'parcels', newStrings);
//
// No map library code is imported: the functions only call addSource,
// addLayer and getSource(id).setData on the map they're given, which
// MapLibre GL 4 to 6 and Mapbox GL 3 all have with the same arguments.
/* @ts-self-types="../types/maplibre.d.ts" */
import { toFeatureCollection } from './turf.js';

/**
 * The FeatureCollection for one string or many, any geometry type. Options:
 * `properties` and `id` (one value for every Feature, or an array with one
 * per string), `bbox`, and decode's `checksum`, `maxLength` and
 * `maxPositions`, which hold for each string. Every function here that
 * takes strings takes these options too.
 */
export const geotiniData = (encoded, options) => toFeatureCollection(encoded, options);

/** A GeoJSON source specification, `{ type: 'geojson', data }`. `options.source` adds source options such as promoteId or tolerance. */
export const geotiniSource = (encoded, options) => ({ ...options?.source, type: 'geojson', data: geotiniData(encoded, options) });

// The layer type that draws a geometry: fill for polygons, line for lines,
// circle for points. The first non-empty geometry decides.
const KIND = { Polygon: 'fill', MultiPolygon: 'fill', LineString: 'line', MultiLineString: 'line', Point: 'circle', MultiPoint: 'circle' };
function kindOf(g) {
  if (g.type == 'GeometryCollection') {
    for (const m of g.geometries) {
      const k = kindOf(m);
      if (k) return k;
    }
    return null;
  }
  return g.coordinates.length ? KIND[g.type] : null;
}

/**
 * Adds a GeoJSON source and one layer that draws it, both named `id`. The
 * layer type follows the geometry: `fill` for polygons, `line` for lines,
 * `circle` for points (from the first non-empty geometry), unless
 * `options.layer.type` says otherwise. `options.layer` is merged into the
 * layer and `options.beforeId` is passed to addLayer. For strings of mixed
 * types, add more layers on the same source with a `['geometry-type']`
 * filter. Returns the map.
 */
export function addGeotiniLayer(map, id, encoded, options) {
  const source = geotiniSource(encoded, options);
  let type = 'line';
  for (const f of source.data.features) {
    const k = kindOf(f.geometry);
    if (k) {
      type = k;
      break;
    }
  }
  map.addSource(id, source);
  map.addLayer({ id, type, source: id, ...options?.layer }, options?.beforeId);
  return map;
}

/**
 * Replaces the data of the GeoJSON source `id` and returns what its setData
 * returns. Throws a TypeError if there's no such GeoJSON source.
 */
export function setGeotiniData(map, id, encoded, options) {
  const source = map.getSource(id);
  if (typeof source?.setData != 'function') throw new TypeError('No GeoJSON source named ' + id);
  return source.setData(geotiniData(encoded, options));
}

export { fromFeature, fromFeatureCollection } from './turf.js';
