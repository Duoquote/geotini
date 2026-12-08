// A closer look at one string: where a refused one went wrong, what
// settings a valid one has in its header, and its other forms (the binary
// value as hex and base64, the canonical spelling). The data worker loads
// this the first time it is needed, so none of it is in the first load.

import type { DecodeOptions, GeotiniErrorCode } from 'geotini';
import type { Codec } from './context.ts';
import { EXPLAIN, type Refused } from './list.ts';
import type { Model } from './model.ts';
import { OWN, stringAt, type Writing } from './text.ts';
import {
  FORM_TEXT,
  type Excerpt,
  type Form,
  type Inspection,
  type Problem,
  type Settings,
} from './types.ts';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const VALUE = new Int8Array(128).fill(-1);
for (let i = 0; i < 64; i++) VALUE[ALPHABET.charCodeAt(i)] = i;

/** `n` bits of a string from bit `at`, as a number. Bits past the end read as 0. */
function bits(s: string, at: number, n: number): number {
  let v = 0;
  for (let i = at; i < at + n; i++) {
    const c = Math.floor(i / 6);
    const six = c < s.length ? (VALUE[s.charCodeAt(c) & 127] ?? 0) : 0;
    v = v * 2 + ((six >> (5 - (i % 6))) & 1);
  }
  return v;
}

const CHECK = ['none', 'short', 'full'] as const;

/**
 * The settings in the header of a valid string (SPEC.md section 3): the
 * precisions and the kind of check. The library reads them and keeps them
 * to itself, so this reads the same bits again.
 */
export function settingsOf(s: string): Settings {
  const plain = (precision: number): Settings => ({
    precision,
    zPrecision: null,
    mPrecision: null,
    check: 'none',
  });
  // The short headers: 0 + type + p6, 10 + type + p6, and 110 + type.
  if (bits(s, 0, 1) === 0) return plain(5 + bits(s, 3, 1));
  if (bits(s, 1, 1) === 0) return plain(bits(s, 2, 2) < 3 ? 5 + bits(s, 4, 1) : 7);
  if (bits(s, 2, 1) === 0) return plain(7);
  // The extended header: 1110, type (3), precision (4), wide, openRings,
  // hasZ, hasM, check (2). Then 4 bits of precision and a predictor bit
  // for Z, and the same for M.
  const hasZ = bits(s, 13, 1) === 1;
  const hasM = bits(s, 14, 1) === 1;
  return {
    precision: bits(s, 7, 4),
    zPrecision: hasZ ? bits(s, 17, 4) : null,
    mPrecision: hasM ? bits(s, hasZ ? 22 : 17, 4) : null,
    check: CHECK[bits(s, 15, 2)] ?? 'none',
  };
}

/** How many characters of a string are its check, going by its header. 0 for none. */
function checkLength(s: string): number {
  if (s.length < 3 || bits(s, 0, 4) !== 0b1110) return 0;
  const kind = bits(s, 15, 2);
  return kind === 1 ? 2 : kind === 2 ? 6 : 0;
}

/**
 * A place in a refused string: from `start` up to `end`, and what it is.
 * A start of -1 is no place at all, only a sentence.
 */
export interface Mark {
  start: number;
  end: number;
  label: string;
  /** A sentence that says more than the code's own line. */
  message?: string;
}

function outcome(codec: Codec, s: string, decode: DecodeOptions): string {
  try {
    codec.decode(s, decode);
    return '';
  } catch (e) {
    return (e as { code?: string }).code ?? '?';
  }
}

/**
 * Where the geometry of a string with trailing data ended. Every cut of a
 * string that is too short is TRUNCATED, so the shortest start that isn't
 * is the geometry.
 */
function trailing(codec: Codec, s: string, decode: DecodeOptions): Mark | null {
  let lo = 0;
  let hi = s.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (outcome(codec, s.slice(0, mid), decode) === 'TRUNCATED') lo = mid;
    else hi = mid;
  }
  // The start decodes: the rest is extra. Or its last character has a bit
  // set where the padding is.
  const whole = outcome(codec, s.slice(0, hi), decode) === '';
  if (whole && hi === s.length) return null;
  return {
    start: whole ? hi : hi - 1,
    end: s.length,
    label: whole ? 'the geometry ended before this' : 'bits are set after the end of the geometry',
  };
}

/**
 * How much of a string its refusal needs: the shortest start of it that is
 * refused with the same code.
 *
 * A decoder reads a string from its start and refuses it at the first rule
 * it breaks (SPEC.md section 14). Cut off before that place, the string
 * just ends early, which is TRUNCATED. Cut off after it, the string is
 * refused as the whole one is. So the last character of the shortest start
 * with the same refusal is where the decoder has seen enough: the reason
 * is at that character or before it.
 *
 * It can be some way before it. A count is checked against how much of
 * the string is left (the bounds rule, section 15), so a start also has
 * to be long enough for the counts before the place to pass.
 */
function needed(codec: Codec, s: string, code: GeotiniErrorCode, decode: DecodeOptions): Mark {
  let lo = 0;
  let hi = s.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (outcome(codec, s.slice(0, mid), decode) === code) hi = mid;
    else lo = mid;
  }
  if (hi === s.length) {
    // The end of the string: a rule about its last characters, or one of
    // the rules that are judged when the geometry is over (section 13).
    return {
      start: -1,
      end: -1,
      label: '',
      message: `${EXPLAIN[code]} The decoder read the whole string before it refused it.`,
    };
  }
  return {
    start: hi - 1,
    end: hi,
    label: 'refused by here',
    message: `${EXPLAIN[code]} Cut off after the marked character, the string is refused the same way, so the reason is at that character or before it.`,
  };
}

/**
 * The place to point at in a string the decoder refused with `code`, or
 * null when there isn't one that is sure. The library's error carries a
 * code only, so the place is worked out here, from the string and from
 * what the decoder says about shorter copies of it.
 */
export function locate(
  codec: Codec,
  s: string,
  code: GeotiniErrorCode,
  decode: DecodeOptions = {},
): Mark | null {
  const n = s.length;
  const check = checkLength(s);
  switch (code) {
    case 'BAD_CHARACTER': {
      const at = s.search(/[^A-Za-z0-9_-]/);
      return at < 0 ? null : { start: at, end: at + 1, label: 'not a character of the format' };
    }
    case 'TRUNCATED':
      return { start: n, end: n, label: 'it ends here' };
    case 'CHECKSUM':
      if (check > 0 && n >= check) {
        return {
          start: n - check,
          end: n,
          label: 'the check',
          message:
            "The check at the end doesn't match the rest of the string. It was changed or damaged, and the check can't say where.",
        };
      }
      // The header is one character, or three when it is the extended one.
      return {
        start: 0,
        end: Math.min(n, bits(s, 0, 4) === 0b1110 ? 3 : 1),
        label: 'a header without a check',
        message: 'A check is required, and this string has none.',
      };
    case 'LIMIT_EXCEEDED':
    case 'WRONG_TYPE':
      return null;
    default:
  }
  // In a string with a check, the check has passed by the time anything
  // else is judged, and no changed copy of it would pass.
  if (check > 0) return null;
  // Cut copies are refused a dozen times or two, and a stack trace for
  // each would be most of the work.
  const traces = Error.stackTraceLimit;
  Error.stackTraceLimit = 0;
  try {
    return code === 'TRAILING_DATA' ? trailing(codec, s, decode) : needed(codec, s, code, decode);
  } finally {
    Error.stackTraceLimit = traces;
  }
}

// How much of a string is shown around a mark.
const BEFORE = 28;
const AFTER = 10;
const MARKED = 24;

function excerpt(s: string, mark: Mark, offset: number): Excerpt {
  const from = Math.max(0, mark.start - BEFORE);
  const marked = s.slice(mark.start, Math.min(mark.end, mark.start + MARKED));
  const to = mark.start + marked.length;
  const until = marked.length < mark.end - mark.start ? to : Math.min(s.length, to + AFTER);
  return {
    before: s.slice(from, mark.start),
    marked,
    after: s.slice(to, until),
    cutBefore: from > 0,
    cutAfter: until < s.length,
    position: mark.start + 1,
    length: s.length,
    label: mark.label,
    select: [offset + mark.start, offset + mark.end],
  };
}

const count = (n: number): string => n.toLocaleString('en-US');

/** What a refusal says, with the place it is about when there is one. */
export function explain(codec: Codec, refused: Refused, decode: DecodeOptions = {}): Problem {
  const problem = { ...refused.problem };
  const { code } = problem;
  const s = refused.token;
  if (!code || s === '') return problem;
  if (code === 'LIMIT_EXCEEDED') {
    // maxLength counts UTF-8 bytes, and it is judged before anything else.
    const length = new TextEncoder().encode(s).length;
    const most = decode.maxLength ?? 2 ** 24;
    problem.message =
      length > most
        ? `It has ${count(length)} characters, and the decoder is told to take ${count(most)} at most. The limit is under Decoder limits.`
        : `It holds more than the ${count(decode.maxPositions ?? 2 ** 20)} positions the decoder is told to take. The limit is under Decoder limits.`;
    return problem;
  }
  // What was read as bytes was refused as bytes: no character of the text
  // is the place.
  if (refused.value) return problem;
  const mark = locate(codec, s, code, decode);
  if (!mark) return problem;
  if (mark.message) problem.message = mark.message;
  if (mark.start >= 0) problem.excerpt = excerpt(s, mark, refused.offset);
  return problem;
}

const HEX = '0123456789abcdef';

function hexOf(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += HEX[b >> 4]! + HEX[b & 15]!;
  return out;
}

function base64Of(bytes: Uint8Array): string {
  let binary = '';
  // In pieces: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/**
 * A string looked at closely: its settings and its binary value, cut to
 * what is shown. `row` is the feature it is the string of, or -1 for the
 * one string of a whole document (data/whole.ts).
 */
export function look(codec: Codec, s: string, row: number, stamp: number): Inspection {
  // toValue and fromValue are each other's inverse: the value written
  // here, pasted back, is read through fromValue into this same string.
  const value = codec.toValue(s, OWN);
  // Whole bytes of hex, and whole groups of three bytes of base64.
  const shown = value.subarray(0, Math.floor((FORM_TEXT * 3) / 4 / 3) * 3);
  return {
    row,
    stamp,
    string: s.slice(0, FORM_TEXT),
    chars: s.length,
    settings: settingsOf(s),
    bytes: value.length,
    hex: hexOf(value.subarray(0, FORM_TEXT / 2)),
    base64: base64Of(shown),
    cut: s.length > FORM_TEXT || value.length * 2 > FORM_TEXT,
  };
}

/** All of a string's binary value, as hex or as base64. */
export function valueText(codec: Codec, s: string, which: Form): string {
  const value = codec.toValue(s, OWN);
  return which === 'hex' ? hexOf(value) : base64Of(value);
}

/**
 * One row's string, its settings and its binary value. For a string shown
 * as it was given, also its canonical spelling and what the options would
 * write, each when it is another string. Null when the row has no string.
 */
export function inspect(m: Model, w: Writing, row: number, stamp: number): Inspection | null {
  if (row < 0 || row >= m.count) return null;
  let s: string | null;
  try {
    s = stringAt(m, w, row);
  } catch {
    return null;
  }
  if (s === null) return null;
  const { codec } = w;
  const out = look(codec, s, row, stamp);
  if (w.mode !== 'options' && m.strings && m.strings.get(row) !== '') {
    const canonical = codec.canonical(s, OWN);
    if (canonical !== s) out.canonical = canonical.slice(0, FORM_TEXT);
    try {
      const atOptions = stringAt(m, { ...w, mode: 'options' }, row);
      if (atOptions !== null && atOptions !== s) out.atOptions = atOptions.slice(0, FORM_TEXT);
    } catch (e) {
      out.atOptionsRefused = message(e);
    }
  }
  return out;
}

/** All of one form of a row, for copying. Null when the row has no string. */
export function form(m: Model, w: Writing, row: number, which: Form): string | null {
  if (row < 0 || row >= m.count) return null;
  try {
    if (which === 'atOptions') return stringAt(m, { ...w, mode: 'options' }, row);
    const s = stringAt(m, w, row);
    if (s === null || which === 'string') return s;
    if (which === 'canonical') return w.codec.canonical(s, OWN);
    return valueText(w.codec, s, which);
  } catch {
    return null;
  }
}
