// Types for @duoquote/geotini/reference.
/**
 * The reference codec: SPEC.md turned into code one bit at a time, written
 * to be easy to check rather than fast. It decodes exactly what the default
 * codec decodes and refuses the same strings with the same codes. Its
 * encoder tries every mode and parameter, so its strings can differ from
 * the default encoder's (and are sometimes shorter); only the default
 * encoder's strings are the normative ones. About 9 KB gzipped against 25.
 *
 * ```js
 * import { decode } from '@duoquote/geotini/reference';
 * decode('DZqSC6hPP'); // { type: 'Point', coordinates: [13.40495, 52.52001] }
 * ```
 *
 * @module
 */
import type { Geometry, Feature, Position, EncodeOptions } from './index.d.ts';

export type { Geometry, Feature, Position, EncodeOptions, GeotiniErrorCode, Point, MultiPoint, LineString, MultiLineString, Polygon, MultiPolygon, GeometryCollection } from './index.d.ts';
import type * as core from './index.d.ts';

/** The same error class as the main entry's: both codecs throw it, with the same codes. */
export declare const GeotiniError: typeof core.GeotiniError;
/** What decoding throws, with a `code` from SPEC.md section 14. */
export type GeotiniError = core.GeotiniError;

/** Options for the reference encoder: no `favor`, but `mode` forces a predictor (0 to 5, SPEC.md section 9). */
export interface ReferenceEncodeOptions extends Omit<EncodeOptions, 'favor'> {
  /** The predictor mode for every geometry: 0 delta, 1 d2, 2 slope-fold, 3 ortho, 4 ema, 5 slope-lin. Modes 2, 3 and 5 aren't allowed in wide strings. */
  mode?: 0 | 1 | 2 | 3 | 4 | 5;
}

/** Called for each field the encoder writes, with a label and its bits as a '0'/'1' string. */
export type Trace = (label: string, bits: string) => void;

/** Encodes a geometry, trying every mode and Rice parameter. `trace` sees each field as it's written. */
export function encode(geometry: Geometry | Feature, options?: number | ReferenceEncodeOptions, trace?: Trace): string;
/** Decodes a string to a GeoJSON geometry, reading one bit at a time. */
export function decode(str: string): Geometry;
/** Encodes `[lat, lng]` points as a LineString. */
export function encodeLine(points: readonly (readonly number[])[], options?: number | ReferenceEncodeOptions): string;
/** Decodes a LineString string to `[lat, lng]` points. */
export function decodeLine(str: string): Position[];

/** The 64 characters, in value order. */
export const ALPHABET: string;
/** The geometry types by number, as in the extended header. */
export const TYPES: readonly string[];
/** The first Rice parameter for each precision, 0 to 15. */
export const KI: readonly number[];
/** 4096 cos²(θ) at 17 angles, for the ortho predictor. */
export const COS2_17: readonly number[];
/** The reciprocal table of divSlope, for divisors 1 to 511. */
export const INV: Int32Array;
/** The truncated binary anchor parameters for precisions 0 to 7. */
export const ANCHOR: readonly { NA: number; NB: number; bA: number; bB: number; TA: number; TB: number; offA: number; offB: number; maxA: number; maxB: number }[];
/** The integer slope a / b in 1/4096 units (SPEC.md section 9.2). */
export function divSlope(a: number, b: number): number;
/** The ortho predictor's cos² factor for a first latitude integer at a precision. */
export function cos2Int(lat0: number, prec: number): number;
/** CRC-32C of a string's character codes. */
export function crc32c(str: string): number;
