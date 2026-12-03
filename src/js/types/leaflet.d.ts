// Types for @duoquote/geotini/leaflet. Structural, so they don't depend on
// @types/leaflet and work for JSR too.
/**
 * Leaflet: geotini strings to layers and back. Leaflet isn't imported;
 * `install(L)` and the functions take it from you. Leaflet 1.9 and 2.
 *
 * ```js
 * import L from 'leaflet';
 * import { install } from '@duoquote/geotini/leaflet';
 * install(L);
 * L.GeoJSON.fromGeotini(str).addTo(map);
 * const back = layer.toGeotini(6);
 * ```
 *
 * @module
 */
import type { EncodeOptions, DecodeOptions } from './index.d.ts';
import type { FeatureOptions } from './turf.d.ts';


/** [lat, lng] or [lat, lng, alt], as Leaflet takes them. */
export type LatLngTuple = [number, number] | [number, number, number];
/** Latlngs for L.Polyline (one level, or two for a MultiLineString) or L.Polygon (rings, or polygons of rings). */
export type LatLngs = LatLngTuple[] | LatLngTuple[][] | LatLngTuple[][][];

/** The parts of Leaflet that install() and toLayer use. */
export interface LeafletLike {
  /** The L.Polyline class. */
  Polyline: any;
  /** The L.Polygon class. */
  Polygon: any;
  /** The L.GeoJSON class. */
  GeoJSON: any;
  /** The L.Layer class. */
  Layer: any;
  /** The rest of Leaflet. */
  [key: string]: any;
}
/** Anything with Leaflet's toGeoJSON(precision). */
export interface LayerLike {
  /** Leaflet's toGeoJSON(precision). */
  toGeoJSON(precision?: number | false): any;
}

/** Latlngs for a LineString, MultiLineString, Polygon or MultiPolygon string; throws GeotiniError WRONG_TYPE for other types. Options are decode's. */
export function toLatLngs(str: string, options?: DecodeOptions): LatLngs;
/** An L.GeoJSON layer for one string or many. Options are L.GeoJSON's, plus `properties` and `id` for the Features and decode's options. */
export function toLayer<L extends LeafletLike>(L: L, encoded: string | readonly string[], options?: FeatureOptions & Record<string, unknown>): any;
/** Encodes a layer through its toGeoJSON(false); a group of several geometries becomes one GeometryCollection string. */
export function fromLayer(layer: LayerLike, options?: number | EncodeOptions): string;
/**
 * Adds L.Polyline.fromGeotini, L.Polygon.fromGeotini, L.GeoJSON.fromGeotini,
 * layer.toGeotini() and, where L can take it, the factory L.geotini. Returns L.
 * Each fromGeotini(str, options) takes the layer's options plus decode's.
 */
export function install<L extends LeafletLike>(L: L): L;
