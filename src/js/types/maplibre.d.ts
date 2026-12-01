// Types for @duoquote/geotini/maplibre. Structural, so they don't depend on
// maplibre-gl's types and work for JSR too.
/**
 * Geotini strings as GeoJSON sources and layers in MapLibre GL JS. No map
 * library code is imported; the functions call addSource, addLayer and
 * getSource(id).setData on the map you pass.
 *
 * ```js
 * import { addGeotiniLayer } from '@duoquote/geotini/maplibre';
 * map.on('load', () => addGeotiniLayer(map, 'parcels', strings, { layer: { paint: { 'fill-color': '#0a7' } } }));
 * ```
 *
 * @module
 */
import type { Geometry } from './index.d.ts';
import type { FeatureOptions, GeoFeatureCollection } from './turf.d.ts';
import type * as turf from './turf.d.ts';

/** Encodes a Feature's geometry, the same as `fromFeature` in `@duoquote/geotini/turf`: for features you get back from the map. */
export declare const fromFeature: typeof turf.fromFeature;
/** Encodes every Feature of a FeatureCollection, the same as `fromFeatureCollection` in `@duoquote/geotini/turf`. */
export declare const fromFeatureCollection: typeof turf.fromFeatureCollection;

/** Options for the data, plus `source` options (promoteId, tolerance, ...) for the source specification. */
export interface SourceOptions<P = Record<string, unknown>> extends FeatureOptions<P> {
  /** Other options for the source specification: promoteId, tolerance, cluster, and so on. */
  source?: Record<string, unknown>;
}
/** Source options plus the layer: `layer` is merged into the layer specification, `beforeId` goes to addLayer. */
export interface LayerOptions<P = Record<string, unknown>> extends SourceOptions<P> {
  /** Merged into the layer specification: paint, layout, filter, minzoom, or a `type` other than the inferred one. */
  layer?: { type?: 'fill' | 'line' | 'circle' | 'fill-extrusion' | 'symbol' | 'heatmap'; [key: string]: unknown };
  /** The id of an existing layer to insert the new layer before. */
  beforeId?: string;
}
/** The parts of a map these functions use. */
export interface MapLike {
  /** The map's addSource. */
  addSource(id: string, source: any): unknown;
  /** The map's addLayer. */
  addLayer(layer: any, beforeId?: string): unknown;
  /** The map's getSource. */
  getSource(id: string): any;
}

/** A FeatureCollection, one Feature per string. */
export function geotiniData<P = Record<string, unknown>>(encoded: string | readonly string[], options?: FeatureOptions<P>): GeoFeatureCollection<Geometry, P>;
/** A GeoJSON source specification: `{ type: 'geojson', data, ...options.source }`. */
export function geotiniSource<P = Record<string, unknown>>(encoded: string | readonly string[], options?: SourceOptions<P>): { type: 'geojson'; data: GeoFeatureCollection<Geometry, P>; [key: string]: unknown };
/** Adds a GeoJSON source and a fill, line or circle layer (from the first non-empty geometry), both named `id`. Returns the map. */
export function addGeotiniLayer<M extends MapLike>(map: M, id: string, encoded: string | readonly string[], options?: LayerOptions): M;
/** Replaces the data of the GeoJSON source `id`; returns what its setData returns. */
export function setGeotiniData(map: MapLike, id: string, encoded: string | readonly string[], options?: FeatureOptions): unknown;
