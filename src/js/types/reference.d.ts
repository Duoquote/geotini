// Types for @duoquote/geotini/reference.
/**
 * The reference codec: SPEC.md turned into code one bit at a time, written
 * to be easy to check, not to be fast. It decodes exactly what the default
 * codec decodes and refuses the same strings with the same codes, and the
 * same binary values. Its
 * encoder is the canonical encoder of SPEC.md section 16.4, the one the
 * main entry calls `favor: 'size'`, and the two write the same strings.
 * About 11 KB gzipped against 29.
 *
 * ```js
 * import { decode } from '@duoquote/geotini/reference';
 * decode('DZqSC6hPP'); // { type: 'Point', coordinates: [13.40495, 52.52001] }
 * ```
 *
 * @module
 */
import type { Geometry, Feature, Position, EncodeOptions, DecodeOptions, CanonicalOptions } from './index.d.ts';

export type { Geometry, Feature, Position, EncodeOptions, DecodeOptions, CanonicalOptions, CanonicalTarget, GeotiniErrorCode, Point, MultiPoint, LineString, MultiLineString, Polygon, MultiPolygon, GeometryCollection } from './index.d.ts';
import type * as core from './index.d.ts';

/** The same error class as the main entry's: both codecs throw it, with the same codes. */
export declare const GeotiniError: typeof core.GeotiniError;
/** What decoding throws, with a `code` from SPEC.md section 14. */
export type GeotiniError = core.GeotiniError;

/** The coding choices of a string (SPEC.md section 16.3), in the order a decoder reads them. */
export interface Choices {
  /** The predictor bit of Z, then of M, when the string has them. */
  pred: number[];
  /** The mode of each geometry that has one. */
  modes: number[];
  /** Every Rice parameter: `k` of a paired block, `k1` and `k2` of a split one, then the block's Z and M parameters. */
  k: number[];
}

/**
 * Options for the reference encoder. It has no `favor`: it's the canonical
 * encoder. The others are for building test strings and worked examples;
 * with any of them the string isn't canonical any more.
 */
export interface ReferenceEncodeOptions extends Omit<EncodeOptions, 'favor'> {
  /** Only `'size'`, which is what this encoder always is. `'speed'` throws a RangeError. */
  favor?: 'size';
  /** The predictor mode for every geometry that has a step: 0 delta, 1 d2, 2 slope-fold, 3 ortho, 4 ema, 5 slope-lin. Throws a RangeError when the mode can't write the geometry. */
  mode?: 0 | 1 | 2 | 3 | 4 | 5;
  /** The coding choices to write with, as `inspect` returns them. They must fit the geometry. */
  choices?: Choices;
  /** Forms no encoder may write and every decoder refuses unless the string needs them: a wide string, the openRings bit, or paths left open although they end on their first point. */
  force?: { wide?: boolean; openRings?: boolean; open?: boolean };
}

/** What `inspect` returns: a string's header fields, its coding choices and its geometry. */
export interface Inspection {
  /** The geometry type's name. */
  type: string;
  /** The precision in the header. */
  precision: number;
  /** The precision of Z, when the string has Z. */
  zPrecision?: number;
  /** The precision of M, when the string has M. */
  mPrecision?: number;
  /** The kind of check: `true` for the full one, `'short'`, or `false`. */
  checksum: boolean | 'short';
  /** Whether the string is wide. */
  wide: boolean;
  /** Whether rings carry a closed bit. */
  openRings: boolean;
  /** The number of payload bits: from the first bit of the header to the last bit of the geometry, without padding or check (SPEC.md section 23.5). The same for a string and its binary value. */
  bits: number;
  /** The coding choices. */
  choices: Choices;
  /** What the string decodes to. */
  geometry: Geometry;
}

/** Called for each field the encoder writes, with a label and its bits as a '0'/'1' string. */
export type Trace = (label: string, bits: string) => void;

/** Encodes a geometry with the canonical encoder. `trace` sees each field as it's written. */
export function encode(geometry: Geometry | Feature, options?: number | ReferenceEncodeOptions, trace?: Trace): string;
/** Decodes a string to a GeoJSON geometry, reading one bit at a time. It has the limits of the main entry's `decode`, `maxLength` and `maxPositions`, with the same defaults. */
export function decode(str: string, options?: DecodeOptions): Geometry;
/** Encodes `[lat, lng]` points as a LineString: the same string as `encode` of that LineString. */
export function encodeLine(points: readonly (readonly number[])[], options?: number | ReferenceEncodeOptions): string;
/** Decodes a LineString string to `[lat, lng]` points. */
export function decodeLine(str: string, options?: DecodeOptions): Position[];
/** Decodes a string and returns its header fields and coding choices with its geometry. Takes `decode`'s options. */
export function inspect(str: string, options?: DecodeOptions): Inspection;
/**
 * The canonical string for the geometry a string decodes to. With `to`, at
 * those settings, which is `encode(decode(str, options), to)`. Without it,
 * at the string's own precisions and with its kind of check. Takes
 * `decode`'s options for the string that comes in.
 */
export function canonical(str: string, options?: CanonicalOptions): string;

/** Encodes a geometry as a binary value (SPEC.md section 23): the bits of `encode`'s string for the same options, 8 to a byte, with the check of a value. `trace` sees each field as it's written. */
export function encodeBytes(geometry: Geometry | Feature, options?: number | ReferenceEncodeOptions, trace?: Trace): Uint8Array;
/** Decodes a binary value to a GeoJSON geometry, reading one bit at a time. Takes `decode`'s options, with `maxLength` in bytes. */
export function decodeBytes(bytes: Uint8Array, options?: DecodeOptions): Geometry;
/** Encodes `[lat, lng]` points as a LineString value: the same bytes as `encodeBytes` of that LineString. */
export function encodeLineBytes(points: readonly (readonly number[])[], options?: number | ReferenceEncodeOptions): Uint8Array;
/** Decodes a LineString value to `[lat, lng]` points. */
export function decodeLineBytes(bytes: Uint8Array, options?: DecodeOptions): Position[];
/** `inspect` for a binary value: its header fields, coding choices and geometry. They're those of its string. */
export function inspectBytes(bytes: Uint8Array, options?: DecodeOptions): Inspection;
/** The canonical value for the geometry a value decodes to, at its own settings or at `to`: the value of the canonical string of its string. */
export function canonicalBytes(bytes: Uint8Array, options?: CanonicalOptions): Uint8Array;
/** The binary value for a string (SPEC.md section 23.6). Decodes the string with `decode`'s options, and throws what `decode` throws for one that isn't valid. */
export function toBytes(str: string, options?: DecodeOptions): Uint8Array;
/** The string for a binary value, the inverse of `toBytes`. Decodes the value with `decodeBytes`'s options, and throws what `decodeBytes` throws for one that isn't valid. */
export function fromBytes(bytes: Uint8Array, options?: DecodeOptions): string;

/** The 64 characters, in value order. */
export const ALPHABET: string;
/** The geometry types by number, as in the extended header. */
export const TYPES: readonly string[];
/** The first Rice parameter for each precision, 0 to 15. */
export const KI: readonly number[];
/** The 17 scale values of the ortho predictor (SPEC.md section 9.4). */
export const COS2_17: readonly number[];
/** The reciprocal table of divSlope, for divisors 1 to 511. */
export const INV: Int32Array;
/** The first-position code parameters for precisions 0 to 7 (SPEC.md section 7). */
export const ANCHOR: readonly { NA: number; NB: number; bA: number; bB: number; TA: number; TB: number; offA: number; offB: number; maxA: number; maxB: number }[];
/** The integer slope a / b in 1/4096 units (SPEC.md section 9.2). */
export function divSlope(a: number, b: number): number;
/** The ortho predictor's scale for a path's first latitude integer at a precision: 4096 beyond 90 degrees. */
export function cos2Int(lat0: number, prec: number): number;
/** CRC-32C of a string's character codes or of bytes, or of the first `length` of them. */
export function crc32c(data: string | Uint8Array, length?: number): number;
