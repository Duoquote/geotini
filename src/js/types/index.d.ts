// Types for @duoquote/geotini, the default codec.
/**
 * Encode and decode whole GeoJSON geometries as short, URL-safe strings:
 * points, lines, polygons with holes, the multi-geometries and collections,
 * with optional Z and M. Lossless at the precision you pick (5 decimals by
 * default), and the format is in SPEC.md. `canonical` gives the string that
 * stands for a geometry at settings you fix, for cache keys and comparisons.
 *
 * ```js
 * import { encode, decode } from '@duoquote/geotini';
 * encode({ type: 'Point', coordinates: [13.40495, 52.52001] }); // 'DZqSC6hPP'
 * decode('DZqSC6hPP'); // { type: 'Point', coordinates: [13.40495, 52.52001] }
 * ```
 *
 * Where bytes are stored as they are, `encodeValue` and `decodeValue` keep
 * the same bits in a `Uint8Array` three quarters as long as the string, and
 * `toValue` and `fromValue` turn one form into the other.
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

/**
 * Options for `encode` and `encodeLine`. A number on its own is the
 * precision. An option that's left out, `undefined` or `null` takes its
 * default. One that's given must be one of its values, or the call throws a
 * RangeError: `zPrecision: -1`, `checksum: 'none'` and `favor: 'fast'` are
 * refused, not read as a default.
 */
export interface EncodeOptions {
  /** Decimal places kept for longitude and latitude, an integer from 0 to 15. Default 5 (about 1 m). Above 7 the string uses wide integers. */
  precision?: number;
  /** Decimal places for the third value of each position, an integer from 0 to 15. Default: `precision`. */
  zPrecision?: number;
  /** Decimal places for the fourth value, an integer from 0 to 15. Default: `precision`. */
  mPrecision?: number;
  /**
   * Add a check of the string, so that decoding refuses a damaged copy with
   * code `CHECKSUM`. `true` adds the full CRC-32C, 6 characters, which
   * catches every single wrong character. `'short'` adds 12 bits of it in
   * 2 characters. That catches every single wrong character in a string of
   * up to 24 characters, and in longer ones it let about 1 damaged string
   * in 25,000 through (SPEC.md section 12 has the rates by kind of damage).
   *
   * A string with a check takes the 3-character header. So at precision 5
   * to 7 with no other option the short check costs 4 or 5 characters in
   * all and the full one 8 or 9, now and then one less. Any other string
   * gets exactly 2 or 6 longer.
   *
   * A check only protects when the reader requires it: decode with
   * `{ checksum: true }`. Default false.
   *
   * In a binary value (`encodeValue`) the check is of the bytes: `true`
   * adds the whole CRC-32C in 4 bytes and `'short'` 16 bits of it in 2,
   * which catches every single wrong byte in a value of up to 1,139 bytes.
   * With the 17-bit header that comes with a check, the short one costs 3
   * or 4 bytes in all at precision 5 to 7 and the full one 5 or 6.
   */
  checksum?: boolean | 'short';
  /**
   * Which encoder writes the string. All of them write valid strings that
   * decode to the same numbers.
   *
   * `'size'` is the canonical encoder of the format (SPEC.md section 16.4):
   * it costs every predictor and every parameter exactly, and for the same
   * geometry and options it writes the same string in every implementation
   * and every release. Use it when the string is a key or gets compared.
   * Its strings are about 1% smaller than the default's, and it takes 5 to
   * 17 times as long.
   *
   * The default picks predictors from samples and parameters from estimates.
   * `'speed'` skips the costly predictors. How much larger its strings get
   * depends on the data: nothing on points, up to 2.5% on GPS tracks, 2 to
   * 4% on OpenStreetMap buildings and streets, and 11 to 23% on driving
   * routes from a routing engine. What these two write can change between
   * releases.
   *
   * Wide strings (precision above 7, coordinates off the globe or past 32
   * bits) and strings with Z or M are always written by the canonical
   * encoder.
   */
  favor?: 'size' | 'speed';
}

/**
 * Options for `decode`, `decodeLine` and `canonical`, and for whatever
 * reads a binary value (`decodeValue`, `decodeLineValue`, `canonicalValue`,
 * `fromValue`) or a string to convert (`toValue`): an object, or nothing.
 * An option that's given must be one of its values, or the call throws a
 * RangeError. Options of `encode` in the same object are ignored, so one
 * object can go to both.
 */
export interface DecodeOptions {
  /**
   * Require a check. A string that carries none, short or full, is then
   * refused with code `CHECKSUM`. Set it when every string you decode was
   * written with `checksum`: the header says whether a check follows, so
   * damage to the first characters can otherwise turn a checked string into
   * a valid one without a check. `'short'` means the same as `true`: either
   * kind of check satisfies the requirement. Default false.
   */
  checksum?: boolean | 'short';
  /**
   * The most characters a string may have, counted as its UTF-8 bytes
   * (SPEC.md section 14): a character outside ASCII, which no string has,
   * counts 2 to 4. A longer one is refused with code `LIMIT_EXCEEDED`
   * before anything of it is read. An integer from 0
   * up, or `Infinity`. Default 16,777,216 (2^24). No string of more than
   * 2^28 characters is decoded, whatever this says.
   *
   * For a binary value it's the most bytes, with the same default, and no
   * value of more than 201,326,592 bytes (3 * 2^26, the same number of
   * bits) is decoded.
   */
  maxLength?: number;
  /**
   * The most a string may hold: its positions, plus one for every line,
   * ring, polygon and geometry in it, which take memory even when they're
   * empty. A string that holds more is refused with code `LIMIT_EXCEEDED`
   * as soon as a count in it says so, before the positions are read. An
   * integer from 0 up, or `Infinity` for no limit. Default 1,048,576
   * (2^20).
   *
   * A string can hold 24 positions per character and a binary value 32 per
   * byte, so without this limit a megabyte of text decodes to 1.8 GB of
   * arrays. With the default one call
   * builds about 95 MB at most on Node and Deno, and 115 MB on Bun. Lower
   * it to what your application expects when strings come from elsewhere,
   * and raise it for larger geometries of your own.
   */
  maxPositions?: number;
}

/** What `canonical` writes its string at: the options of `encode`, without `favor`. */
export interface CanonicalTarget {
  /** Decimal places for longitude and latitude, an integer from 0 to 15. Default 5. */
  precision?: number;
  /** Decimal places for the third value, an integer from 0 to 15. Default: `precision`. */
  zPrecision?: number;
  /** Decimal places for the fourth value, an integer from 0 to 15. Default: `precision`. */
  mPrecision?: number;
  /** The check the string ends in: `true` for the full one, `'short'`, or none. Default false. */
  checksum?: boolean | 'short';
}

/**
 * Options for `canonical`: those of `decode`, for the string that comes in,
 * and `to`, for the string that goes out.
 */
export interface CanonicalOptions extends DecodeOptions {
  /**
   * The settings to write the canonical string at: a precision, or the
   * options of `encode`. Anything left out takes `encode`'s default, so
   * nothing but the geometry comes from the string. Left out altogether,
   * the string keeps its own precisions and its own kind of check.
   */
  to?: number | CanonicalTarget;
}

/**
 * Encodes a GeoJSON geometry (or a Feature's geometry) as a string.
 * Coordinates are `[lng, lat]`, then optional `z` and `m`; every position
 * must have the same number of values. Each one is rounded half away from
 * zero at its precision, like Google's polyline algorithm.
 *
 * Throws a TypeError for input that isn't a geometry, and a RangeError for
 * an option that isn't one of its values (a precision that isn't an integer
 * from 0 to 15, an unknown `checksum` or `favor`), a coordinate that isn't
 * finite, a rounded coordinate past 2^50, or collections nested deeper than
 * 32.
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
 * a TypeError if `str` isn't a string. A string that's longer than
 * `maxLength` or holds more than `maxPositions` is refused with code
 * `LIMIT_EXCEEDED`, valid or not. Both have defaults, 2^24 characters and
 * 2^20 positions, so a geometry larger than that needs the option:
 *
 * ```js
 * decode(str, { maxPositions: 5_000_000 });               // a large geometry of your own
 * decode(str, { maxLength: 4096, maxPositions: 1000 });   // a string from a URL
 * ```
 */
export function decode(str: string, options?: DecodeOptions): Geometry;

/**
 * Encodes a line given as `[lat, lng]` points, polyline order, as a
 * LineString. `[lat, lng, z]` and `[lat, lng, z, m]` work too, with
 * `zPrecision` and `mPrecision` as in `encode`.
 *
 * ```js
 * encodeLine([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]); // 'JXO9tgHjZgAJOtsCSe-KJgFAo4'
 * ```
 *
 * It writes the same string as `encode` of the LineString with the same
 * positions, at every setting.
 */
export function encodeLine(points: readonly (readonly number[])[], options?: number | EncodeOptions): string;

/**
 * Decodes a LineString string to `[lat, lng]` points, polyline order.
 * Throws a GeotiniError with code `WRONG_TYPE` for any other geometry type.
 * It takes the options of `decode`, and a line counts against
 * `maxPositions` as it does there: its positions, plus 2.
 */
export function decodeLine(str: string, options?: DecodeOptions): Position[];

/**
 * The canonical string for the geometry a string decodes to: what
 * `favor: 'size'` writes for it.
 *
 * With `to`, the string is written at those settings and takes nothing
 * from `str` but its geometry: it's `encode(decode(str, options), { ...to,
 * favor: 'size' })`. At settings your application fixes, one geometry has
 * one string, whatever precision, check and coding choices it arrived
 * with. That's the key to use for strings from elsewhere, in a cache, a
 * set or an allow-list.
 *
 * Without `to`, the string keeps its own precisions and its own kind of
 * check, and `canonical(str) === str` says whether `str` is canonical
 * already. That isn't one string per geometry: the same Point has a
 * canonical string at each of the 16 precisions and with each of the 3
 * kinds of check, 48 in all, and whoever wrote the string picked one.
 *
 * ```js
 * const key = canonical(str, { to: 6 });                          // precision 6, no check
 * canonical(str, { checksum: true, to: { precision: 6 } });       // and the string must come with a check
 * canonical(str) === str;                                         // whether str is canonical at its own settings
 * ```
 *
 * It takes the options of `decode` for the string that comes in, and
 * throws what `decode` throws for it. A target that isn't one (a precision
 * of 16, `favor: 'speed'`) is a RangeError before the string is looked at,
 * and a geometry that doesn't fit the target is the RangeError of `encode`.
 * Canonical encoding takes 5 to 17 times as long as the default encoder,
 * so for strings from elsewhere keep `maxPositions` low.
 */
export function canonical(str: string, options?: CanonicalOptions): string;

/**
 * Encodes a geometry as a binary value: the bits `encode` writes for the
 * same geometry and options, 8 to a byte in a `Uint8Array` where a string
 * has 6 to a character (SPEC.md section 23). It takes what `encode` takes
 * and throws what it throws. The value is three quarters as long as the
 * string, or a little more for a short one: a Point is 7 bytes for 9
 * characters.
 *
 * Use it where bytes are stored as they are: a `bytea` or `BLOB` column, a
 * Redis value, a field of a binary message. Compressed, the two forms come
 * out about the same size (within 2% under gzip on our data), so over HTTP
 * or in JSON a string is the better fit.
 *
 * ```js
 * encodeValue({ type: 'Point', coordinates: [13.40495, 52.52001] });
 * // Uint8Array [0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c]
 * ```
 *
 * A value doesn't say that it's a geotini value, and the characters of a
 * string given as bytes can decode as one. Keep the two forms in fields of
 * their own, and where a value must not be mistaken write it with
 * `checksum` and read it with `{ checksum: true }`.
 *
 * Each call returns a new array with a buffer of its own.
 */
export function encodeValue(geometry: Geometry | Feature, options?: number | EncodeOptions): Uint8Array;

/**
 * Decodes a binary value to a GeoJSON geometry: exactly what `decode`
 * returns for the value's string. Any `Uint8Array` works, a Node `Buffer`
 * and a view into a larger buffer included, and it isn't changed or kept.
 *
 * Throws a GeotiniError with a `code` for bytes that aren't a valid value,
 * with the codes of `decode` except `BAD_CHARACTER`, and a TypeError if
 * `bytes` isn't a `Uint8Array`. It takes the options of `decode`, with
 * `maxLength` in bytes.
 *
 * ```js
 * decodeValue(row.geom, { checksum: true, maxPositions: 100_000 });
 * ```
 */
export function decodeValue(bytes: Uint8Array, options?: DecodeOptions): Geometry;

/**
 * `encodeLine` for a binary value: `[lat, lng]` points as a LineString. It
 * writes the same value as `encodeValue` of the LineString with the same
 * positions.
 */
export function encodeLineValue(points: readonly (readonly number[])[], options?: number | EncodeOptions): Uint8Array;

/**
 * `decodeLine` for a binary value: a LineString value to `[lat, lng]`
 * points. Throws a GeotiniError with code `WRONG_TYPE` for any other
 * geometry type.
 */
export function decodeLineValue(bytes: Uint8Array, options?: DecodeOptions): Position[];

/**
 * `canonical` for a binary value: the canonical value for the geometry
 * `bytes` decodes to, at its own settings or at the ones in `to`. It's the
 * value of the string `canonical` gives for the value's string, so a
 * canonical value works as a key the way a canonical string does.
 */
export function canonicalValue(bytes: Uint8Array, options?: CanonicalOptions): Uint8Array;

/**
 * The binary value for a string: the same geometry, settings, kind of
 * check and coding choices. `fromValue` gives the string back, character
 * for character.
 *
 * It has to decode the string to find where its geometry ends, so it costs
 * about a `decode`, takes the options of `decode` (`maxLength` in
 * characters) and throws what `decode` throws for a string that isn't
 * valid. The check isn't copied: a value's check is of its bytes, so a
 * string with a check gets a new one of the same kind.
 *
 * ```js
 * toValue('DZqSC6hPP');  // Uint8Array [0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c]
 * ```
 */
export function toValue(str: string, options?: DecodeOptions): Uint8Array;

/**
 * The string for a binary value: the same geometry, settings, kind of
 * check and coding choices. `toValue` gives the value back, byte for byte.
 * It takes the options of `decodeValue` (`maxLength` in bytes) and throws
 * what `decodeValue` throws for bytes that aren't a valid value. The
 * string is about a third longer than the value, and `maxLength` doesn't
 * limit it.
 *
 * ```js
 * fromValue(Uint8Array.of(0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c));  // 'DZqSC6hPP'
 * ```
 */
export function fromValue(bytes: Uint8Array, options?: DecodeOptions): string;

/**
 * Why a string was refused. The codes are stable, the same in every
 * implementation of the format (SPEC.md section 14).
 */
export type GeotiniErrorCode =
  /** The string is empty or ends early, or a count in it is larger than the rest of it could hold. */
  | 'TRUNCATED'
  /** A character outside base64url (`A-Z a-z 0-9 - _`). Never for a binary value, where every byte can occur. */
  | 'BAD_CHARACTER'
  /** A header reserved for a later version of the format. */
  | 'UNSUPPORTED_VERSION'
  /** A precision above 7 in a string that isn't wide. */
  | 'BAD_HEADER'
  /** A second spelling of something that has one: a longer form than needed, an option the string doesn't use, or an open path that ends on its first point. */
  | 'NON_CANONICAL'
  /** The check doesn't match: the string was changed. Or a check was required and the string has none. */
  | 'CHECKSUM'
  /** A count larger than the format can count. */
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
  | 'WRONG_TYPE'
  /** The string is longer than `maxLength` or holds more than `maxPositions`. The one code that isn't about the string itself: with other limits the same string may decode. */
  | 'LIMIT_EXCEEDED';

/** What `decode` and `decodeLine` throw for a string they refuse, and `decodeValue` and the others for a binary value. Both entry points, and `/reference`, throw this same class. */
export class GeotiniError extends Error {
  /** A GeotiniError for a code from SPEC.md section 14, with an optional message. */
  constructor(code: GeotiniErrorCode, message?: string);
  /** Why the string was refused. */
  readonly code: GeotiniErrorCode;
  /** Always "GeotiniError". */
  readonly name: 'GeotiniError';
}
