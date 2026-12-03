// Types for @duoquote/geotini/google. Structural, so they don't depend on
// @types/google.maps and work for JSR too.
/**
 * Google Maps JavaScript API: geotini strings to paths for google.maps
 * Polyline and Polygon, to google.maps.Data features, and back. The Maps API
 * isn't loaded or imported.
 *
 * ```js
 * import { toPaths, encodePolygon } from '@duoquote/geotini/google';
 * const polygon = new google.maps.Polygon({ paths: toPaths(str), map });
 * const back = encodePolygon(polygon.getPaths(), 6);
 * ```
 *
 * @module
 */
import type { EncodeOptions, DecodeOptions } from './index.d.ts';
import type { FeatureOptions } from './turf.d.ts';


/** A google.maps.LatLngLiteral. */
export interface LatLngLiteral {
  /** Latitude in degrees. */
  lat: number;
  /** Longitude in degrees. */
  lng: number;
}
/** A google.maps.LatLng, or anything with lat() and lng(). */
export interface LatLngObject {
  /** Latitude in degrees. */
  lat(): number;
  /** Longitude in degrees. */
  lng(): number;
}
/** A point the encoders take: a LatLng object, a literal or a [lat, lng] tuple. */
export type PathPoint = LatLngObject | LatLngLiteral | readonly number[];
/** An array, or an MVCArray (anything with getArray()). */
export type ArrayLike<T> = readonly T[] | { getArray(): T[] };
/** With `LatLng` (google.maps.LatLng), the decoders make LatLng objects instead of literals. Decode's options go here too. */
export interface PathOptions<T = LatLngLiteral> extends DecodeOptions {
  /** A LatLng class, such as `google.maps.LatLng`, to get LatLng objects instead of literals. */
  LatLng?: new (lat: number, lng: number) => T;
}

/** Paths for a LineString (one), MultiLineString (one per line) or Polygon (one per ring, without the closing point). */
export function toPaths<T = LatLngLiteral>(str: string, options?: PathOptions<T>): T[][];
/** The path of a LineString string, like google.maps.geometry.encoding.decodePath. */
export function decodePath<T = LatLngLiteral>(str: string, options?: PathOptions<T>): T[];
/** One `paths` array per polygon of a Polygon or MultiPolygon string. */
export function toPolygons<T = LatLngLiteral>(str: string, options?: PathOptions<T>): T[][][];
/** Encodes a path as a LineString, like google.maps.geometry.encoding.encodePath. */
export function encodePath(path: ArrayLike<PathPoint>, options?: number | EncodeOptions): string;
/** Encodes a polygon's paths as a Polygon: the first path is the outer ring, the others holes. */
export function encodePolygon(paths: ArrayLike<ArrayLike<PathPoint>>, options?: number | EncodeOptions): string;
/** Adds one Feature per string to a google.maps.Data layer and returns the Data.Features. */
export function addGeoJson(data: { addGeoJson(geoJson: object, options?: object): any[] }, encoded: string | readonly string[], options?: FeatureOptions & { idPropertyName?: string }): any[];
/** Encodes every feature of a google.maps.Data layer, one string per feature. */
export function encodeData(data: { toGeoJson(callback: (geoJson: any) => void): void }, options?: number | EncodeOptions): Promise<string[]>;
