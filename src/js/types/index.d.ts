// Types for @duoquote/geotini, the default codec.
/**
 * Encode and decode whole GeoJSON geometries as short, URL-safe strings:
 * points, lines, polygons with holes, the multi-geometries and collections,
 * with optional Z and M. Lossless at the precision you pick (5 decimals by
 * default), and the format is in SPEC.md.
 *
 * ```js
 * import { encode, decode } from '@duoquote/geotini';
 * encode({ type: 'Point', coordinates: [13.40495, 52.52001] }); // 'DZqSC6hPP'
 * decode('DZqSC6hPP'); // { type: 'Point', coordinates: [13.40495, 52.52001] }
 * ```
 *
 * @module
 */

/** A position: `[lng, lat]`, then `z` and `m` when the geometry has them. In `encodeLine` and `decodeLine`, `[lat, lng]`. */
export type Position = number[];

/** A GeoJSON Point. `coordinates` is `[]` for an empty Point. */
export interface Point {
  /** Always "Point". */
  type: 'Point';
  /** One position. Empty for an empty Point. */
  coordinates: Position;
}
/** A GeoJSON MultiPoint. */
export interface MultiPoint {
  /** Always "MultiPoint". */
  type: 'MultiPoint';
  /** The points. */
  coordinates: Position[];
}
/** A GeoJSON LineString. */
export interface LineString {
  /** Always "LineString". */
  type: 'LineString';
  /** The points of the line, in order. */
  coordinates: Position[];
}
/** A GeoJSON MultiLineString. */
export interface MultiLineString {
  /** Always "MultiLineString". */
  type: 'MultiLineString';
  /** The lines. */
  coordinates: Position[][];
}
/** A GeoJSON Polygon: rings, the first one the outside, the others holes. Winding order is kept as written. */
export interface Polygon {
  /** Always "Polygon". */
  type: 'Polygon';
  /** The outer ring, then the holes. Each ring ends with its first position. */
  coordinates: Position[][];
}
/** A GeoJSON MultiPolygon. */
export interface MultiPolygon {
  /** Always "MultiPolygon". */
  type: 'MultiPolygon';
  /** The polygons, each as rings. */
  coordinates: Position[][][];
}
/** A GeoJSON GeometryCollection, nested at most 32 deep. */
export interface GeometryCollection {
  /** Always "GeometryCollection". */
  type: 'GeometryCollection';
  /** The geometries, which can be collections themselves. */
  geometries: Geometry[];
}
/** Any of the seven GeoJSON geometry types. */
export type Geometry = Point | MultiPoint | LineString | MultiLineString | Polygon | MultiPolygon | GeometryCollection;

/** A GeoJSON Feature. `encode` takes one and encodes its geometry; properties aren't kept. */
export interface Feature {
  /** Always "Feature". */
  type: 'Feature';
  /** The geometry that gets encoded. */
  geometry: Geometry;
  /** Properties and anything else; encode ignores them. */
  [key: string]: unknown;
}

/** Options for `encode` and `encodeLine`. A number on its own is the precision. */
export interface EncodeOptions {
  /** Decimal places kept for longitude and latitude, an integer from 0 to 15. Default 5 (about 1 m). Above 7 the string uses wide integers. */
  precision?: number;
  /** Decimal places for the third value of each position. Default: `precision`. */
  zPrecision?: number;
  /** Decimal places for the fourth value. Default: `precision`. */
  mPrecision?: number;
  /** Add a CRC-32C of the string: 6 more characters, and decoding refuses a damaged copy with code `CHECKSUM`. Default false. */
  checksum?: boolean;
  /**
   * The encoder's trade-off. The default balances size and speed. `'size'`
   * tries every predictor and parameter for strings about 1% smaller, and
   * `'speed'` skips the costly predictors for a faster encode about 3%
   * larger. Every setting decodes the same way and writes the same string
   * on every runtime.
   */
  favor?: 'size' | 'speed';
}

/**
 * Encodes a GeoJSON geometry (or a Feature's geometry) as a string.
 * Coordinates are `[lng, lat]`, then optional `z` and `m`; every position
 * must have the same number of values. Each one is rounded half away from
 * zero at its precision, like Google's polyline algorithm.
 *
 * Throws a TypeError for input that isn't a geometry, and a RangeError for
 * a precision outside 0 to 15, a value that isn't finite, a rounded
 * coordinate past 2^50, or collections nested deeper than 32.
 *
 * ```js
 * encode({ type: 'LineString', coordinates: [[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]] });
 * // 'JXO9tgHjZgAJOtsCSe-KJgFAo4'
 * encode(geometry, { precision: 6, checksum: true });
 * ```
 */
export function encode(geometry: Geometry | Feature, options?: number | EncodeOptions): string;

/**
 * Decodes a string from `encode` back to a GeoJSON geometry, `[lng, lat]`.
 * The numbers are exactly what rounding the input gave: the integer in the
 * string divided by 10^precision. The precision and the Z/M options travel
 * in the string, so `decode` takes none.
 *
 * Throws a GeotiniError with a `code` for any string that isn't valid, and
 * a TypeError if `str` isn't a string.
 */
export function decode(str: string): Geometry;

/**
 * Encodes a line given as `[lat, lng]` points, polyline order, as a
 * LineString. `[lat, lng, z]` and `[lat, lng, z, m]` work too, with
 * `zPrecision` and `mPrecision` as in `encode`.
 *
 * ```js
 * encodeLine([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]); // 'JXO9tgHjZgAJOtsCSe-KJgFAo4'
 * ```
 */
export function encodeLine(points: readonly (readonly number[])[], options?: number | EncodeOptions): string;

/**
 * Decodes a LineString string to `[lat, lng]` points, polyline order.
 * Throws a GeotiniError with code `WRONG_TYPE` for any other geometry type.
 */
export function decodeLine(str: string): Position[];

/**
 * Why a string was refused. The codes are stable, the same in every
 * implementation of the format (SPEC.md section 14).
 */
export type GeotiniErrorCode =
  /** The string is empty or ends early. */
  | 'TRUNCATED'
  /** A character outside base64url (`A-Z a-z 0-9 - _`). */
  | 'BAD_CHARACTER'
  /** A header reserved for a later version of the format. */
  | 'UNSUPPORTED_VERSION'
  /** Options that can't go together. */
  | 'BAD_HEADER'
  /** A longer form where the format requires the shortest. */
  | 'NON_CANONICAL'
  /** The checksum doesn't match: the string was changed. */
  | 'CHECKSUM'
  /** A predictor mode that isn't allowed in a wide string. */
  | 'BAD_MODE'
  /** A count larger than the rest of the string could hold. */
  | 'COUNT_TOO_LARGE'
  /** A value outside its allowed range. */
  | 'OUT_OF_RANGE'
  /** A closed path with no points. */
  | 'EMPTY_CLOSED_PATH'
  /** Collections nested more than 32 deep. */
  | 'TOO_DEEP'
  /** Data after the end of the geometry. */
  | 'TRAILING_DATA'
  /** `decodeLine` was given another geometry type. */
  | 'WRONG_TYPE';

/** What `decode` and `decodeLine` throw for a string they refuse. Both entry points, and `/reference`, throw this same class. */
export class GeotiniError extends Error {
  /** A GeotiniError for a code from SPEC.md section 14, with an optional message. */
  constructor(code: GeotiniErrorCode, message?: string);
  /** Why the string was refused. */
  readonly code: GeotiniErrorCode;
  /** Always "GeotiniError". */
  readonly name: 'GeotiniError';
}
