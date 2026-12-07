// The options of the geotini panel, as the page keeps them and as the codec
// takes them. Both threads read this file: the page for its controls and for
// what it stores, the data worker for every string it writes or reads.

import type { CanonicalTarget, DecodeOptions, EncodeOptions } from 'geotini';

/** The kind of check a string ends in, by the names SPEC.md section 3 gives the field. */
export type Check = 'none' | 'short' | 'full';

/** Which encoder writes the strings. `size` is the canonical one. */
export type Encoder = 'default' | 'speed' | 'size';

export interface Options {
  /** Decimals of longitude and latitude, 0 to 15. */
  precision: number;
  /** Decimals of the third and fourth numbers. Null means the same as `precision`. */
  zPrecision: number | null;
  mPrecision: number | null;
  check: Check;
  encoder: Encoder;
  /** Reading a string: refuse one that has no check. */
  requireCheck: boolean;
  /** Reading a string: the most characters and the most positions. Null is the format's default. */
  maxLength: number | null;
  maxPositions: number | null;
}

/** The most decimals a header can say (SPEC.md section 3). */
export const MAX_PRECISION = 15;

/** What the decoder takes when it is told nothing (SPEC.md section 14). */
export const DEFAULT_MAX_LENGTH = 2 ** 24;
export const DEFAULT_MAX_POSITIONS = 2 ** 20;

// 6 decimals, where the library's own default is 5: most GeoJSON has 6 or
// 7, and the README's first example uses 6.
export const DEFAULTS: Options = {
  precision: 6,
  zPrecision: null,
  mPrecision: null,
  check: 'none',
  encoder: 'default',
  requireCheck: false,
  maxLength: null,
  maxPositions: null,
};

export const CHECKS: readonly Check[] = ['none', 'short', 'full'];
export const ENCODERS: readonly Encoder[] = ['default', 'speed', 'size'];

const isPrecision = (v: unknown): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_PRECISION;

const isLimit = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

/**
 * Options from anything: what was stored by an older version of the page,
 * or by hand. A field that isn't one of its values takes its default.
 */
export function normalize(value: unknown): Options {
  const v = (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>;
  return {
    precision: isPrecision(v.precision) ? v.precision : DEFAULTS.precision,
    zPrecision: isPrecision(v.zPrecision) ? v.zPrecision : null,
    mPrecision: isPrecision(v.mPrecision) ? v.mPrecision : null,
    check: CHECKS.includes(v.check as Check) ? (v.check as Check) : DEFAULTS.check,
    encoder: ENCODERS.includes(v.encoder as Encoder) ? (v.encoder as Encoder) : DEFAULTS.encoder,
    requireCheck: v.requireCheck === true,
    maxLength: isLimit(v.maxLength) ? v.maxLength : null,
    maxPositions: isLimit(v.maxPositions) ? v.maxPositions : null,
  };
}

/** The settings a string is written at: what `canonical(str, { to })` takes. */
export function target(o: Options): CanonicalTarget {
  const to: CanonicalTarget = { precision: o.precision };
  if (o.zPrecision !== null) to.zPrecision = o.zPrecision;
  if (o.mPrecision !== null) to.mPrecision = o.mPrecision;
  if (o.check !== 'none') to.checksum = o.check === 'full' ? true : 'short';
  return to;
}

/** What `encode` takes for these options. */
export function encodeOptions(o: Options): EncodeOptions {
  const out: EncodeOptions = target(o);
  if (o.encoder !== 'default') out.favor = o.encoder;
  return out;
}

/** What `decode` takes for these options. */
export function decodeOptions(o: Options): DecodeOptions {
  const out: DecodeOptions = {};
  if (o.requireCheck) out.checksum = true;
  if (o.maxLength !== null) out.maxLength = o.maxLength;
  if (o.maxPositions !== null) out.maxPositions = o.maxPositions;
  return out;
}

/** True when two sets of options write the same strings. */
export const sameEncoding = (a: Options, b: Options): boolean =>
  a.precision === b.precision &&
  a.zPrecision === b.zPrecision &&
  a.mPrecision === b.mPrecision &&
  a.check === b.check &&
  a.encoder === b.encoder;

/** True when two sets of options read the same strings. */
export const sameDecoding = (a: Options, b: Options): boolean =>
  a.requireCheck === b.requireCheck &&
  a.maxLength === b.maxLength &&
  a.maxPositions === b.maxPositions;

/** The settings of a string in words: "precision 6, short check". */
export function settingsText(s: {
  precision: number;
  zPrecision?: number | null;
  mPrecision?: number | null;
  check: Check;
}): string {
  const parts = [`precision ${s.precision}`];
  if (s.zPrecision !== null && s.zPrecision !== undefined) parts.push(`${s.zPrecision} for Z`);
  if (s.mPrecision !== null && s.mPrecision !== undefined) parts.push(`${s.mPrecision} for M`);
  parts.push(s.check === 'none' ? 'no check' : `${s.check} check`);
  return parts.join(', ');
}
