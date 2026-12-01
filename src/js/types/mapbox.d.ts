// Types for @duoquote/geotini/mapbox: the same as /maplibre.
/**
 * Geotini strings as GeoJSON sources and layers in Mapbox GL JS 3: the same
 * functions as `@duoquote/geotini/maplibre`, since the calls they make take
 * the same arguments in both libraries.
 *
 * ```js
 * import { addGeotiniLayer } from '@duoquote/geotini/mapbox';
 * map.on('load', () => addGeotiniLayer(map, 'route', str));
 * ```
 *
 * @module
 */
import type * as maplibre from './maplibre.d.ts';

export type { SourceOptions, LayerOptions, MapLike } from './maplibre.d.ts';

/** The FeatureCollection for one string or many; see `@duoquote/geotini/maplibre`. */
export declare const geotiniData: typeof maplibre.geotiniData;
/** A GeoJSON source specification for one string or many; see `@duoquote/geotini/maplibre`. */
export declare const geotiniSource: typeof maplibre.geotiniSource;
/** Adds a GeoJSON source and a fill, line or circle layer; see `@duoquote/geotini/maplibre`. */
export declare const addGeotiniLayer: typeof maplibre.addGeotiniLayer;
/** Replaces a source's data with new strings; see `@duoquote/geotini/maplibre`. */
export declare const setGeotiniData: typeof maplibre.setGeotiniData;
/** Encodes a Feature's geometry; see `@duoquote/geotini/turf`. */
export declare const fromFeature: typeof maplibre.fromFeature;
/** Encodes every Feature of a FeatureCollection; see `@duoquote/geotini/turf`. */
export declare const fromFeatureCollection: typeof maplibre.fromFeatureCollection;
