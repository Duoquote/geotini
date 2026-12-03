// Types for @duoquote/geotini/deckgl. Structural, so they don't depend on
// deck.gl's types and work for JSR too.
/**
 * deck.gl layer data from geotini strings: GeoJSON for GeoJsonLayer, binary
 * paths for PathLayer, and flat polygons with holes for SolidPolygonLayer
 * and PolygonLayer. No deck.gl code is imported.
 *
 * ```js
 * import { binaryPaths } from '@duoquote/geotini/deckgl';
 * new PathLayer({ id: 'lines', data: binaryPaths(strings), _pathType: 'open' });
 * ```
 *
 * @module
 */
import type { Geometry, DecodeOptions } from './index.d.ts';
import type { FeatureOptions, GeoFeatureCollection } from './turf.d.ts';


/** `z`: three values per vertex (`[lng, lat, z]`, 0 where a position has none). `float32`: Float32Array instead of Float64Array. And decode's options, for each string. */
export interface ArrayOptions extends DecodeOptions {
  /** Include the third value of each position as z. Default false: x and y only. */
  z?: boolean;
  /** Use a Float32Array instead of a Float64Array. */
  float32?: boolean;
}

/** deck.gl's binary data for PathLayer, plus the string each path came from. */
export interface BinaryPaths {
  /** The number of paths. */
  length: number;
  /** Where each path starts, in vertices, with one more entry for the end of the last. */
  startIndices: Uint32Array;
  /** Every vertex, `size` numbers each: deck.gl reads it as the getPath attribute. */
  attributes: { getPath: { value: Float64Array | Float32Array; size: 2 | 3 } };
  /** For each path, the index of the string it came from. */
  featureIds: Uint32Array;
}
/** deck.gl's flat polygon, plus the string it came from. */
export interface FlatPolygon {
  /** Every vertex of the outer ring and then of each hole, x and y each. */
  positions: Float64Array | Float32Array;
  /** Where each hole starts in `positions`, in numbers, not vertices. Absent when there are no holes. */
  holeIndices?: number[];
  /** The index of the string this polygon came from. */
  featureId: number;
}

/** A FeatureCollection for GeoJsonLayer, one Feature per string. */
export function geotiniData<P = Record<string, unknown>>(encoded: string | readonly string[], options?: FeatureOptions<P>): GeoFeatureCollection<Geometry, P>;
/** One path per line or ring of every string, for PathLayer. Points are skipped. */
export function binaryPaths(encoded: string | readonly string[], options?: ArrayOptions): BinaryPaths;
/** Each polygon of every string, with holes, for SolidPolygonLayer or PolygonLayer with `getPolygon: (d) => d`. */
export function flatPolygons(encoded: string | readonly string[], options?: ArrayOptions): FlatPolygon[];
