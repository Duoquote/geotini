// Types for @duoquote/geotini/turf.
/**
 * GeoJSON Features from geotini strings, in the shape Turf.js builds them,
 * and strings from the Features Turf returns. No Turf code is imported.
 *
 * ```js
 * import { toFeature, fromFeature } from '@duoquote/geotini/turf';
 * turf.area(toFeature(str));
 * fromFeature(turf.simplify(toFeature(str), { tolerance: 0.0001 }), 6);
 * ```
 *
 * @module
 */
import type { Geometry, EncodeOptions, DecodeOptions } from './index.d.ts';


/** A GeoJSON Feature as Turf makes it. */
export interface GeoFeature<G extends Geometry = Geometry, P = Record<string, unknown>> {
  /** Always "Feature". */
  type: 'Feature';
  /** The id, when given. */
  id?: string | number;
  /** [west, south, east, north], when asked for with `bbox: true`. */
  bbox?: [number, number, number, number];
  /** The properties, {} by default. */
  properties: P;
  /** The decoded geometry. */
  geometry: G;
}
/** A GeoJSON FeatureCollection. */
export interface GeoFeatureCollection<G extends Geometry = Geometry, P = Record<string, unknown>> {
  /** Always "FeatureCollection". */
  type: 'FeatureCollection';
  /** One Feature per string. */
  features: GeoFeature<G, P>[];
}

/**
 * What goes on each Feature, with an array entry i on the Feature of string
 * i, and decode's options (`checksum`, `maxLength`, `maxPositions`) for
 * every string.
 */
export interface FeatureOptions<P = Record<string, unknown>> extends DecodeOptions {
  /** Properties for every Feature, or an array with one object per string. */
  properties?: P | P[];
  /** An id for every Feature, or an array with one per string. */
  id?: string | number | (string | number)[];
  /** Add a [west, south, east, north] bbox to each Feature that has positions. */
  bbox?: boolean;
}

/** A Feature with the decoded geometry. */
export function toFeature<P = Record<string, unknown>>(str: string, options?: FeatureOptions<P>): GeoFeature<Geometry, P>;
/** A FeatureCollection, one Feature per string. */
export function toFeatureCollection<P = Record<string, unknown>>(encoded: string | readonly string[], options?: FeatureOptions<P>): GeoFeatureCollection<Geometry, P>;
/** Encodes a Feature's geometry, or a bare geometry. Properties aren't kept. */
export function fromFeature(feature: { type: 'Feature'; geometry: Geometry | null } | Geometry, options?: number | EncodeOptions): string;
/** Encodes each Feature of a FeatureCollection: one string per Feature, in order. Throws a TypeError for a Feature without a geometry. */
export function fromFeatureCollection(fc: { type: 'FeatureCollection'; features: { type: 'Feature'; geometry: Geometry | null }[] }, options?: number | EncodeOptions): string[];
