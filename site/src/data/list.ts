// Lists of geotini strings, and binary values written as hex or base64.
// One per line, or separated by commas or any whitespace.

import type { DecodeOptions, GeotiniErrorCode } from 'geotini';
import { ImportError, type Codec, type ImportContext } from './context.ts';
import type { Problem } from './types.ts';

// One line per code of SPEC.md section 14, in plain words. inspect.ts says
// more for the codes that have more than one cause.
export const EXPLAIN: Record<GeotiniErrorCode, string> = {
  TRUNCATED: 'The string ends before its geometry does. A part of it is probably missing.',
  BAD_CHARACTER: 'A character is not one of A-Z, a-z, 0-9, - and _.',
  UNSUPPORTED_VERSION: 'The string uses something reserved for a later version of the format.',
  BAD_HEADER: 'The header asks for a precision above 7 without the wide flag.',
  NON_CANONICAL: 'The string spells something in a longer way than the format allows.',
  CHECKSUM: 'The check at the end does not match. The string was changed or damaged.',
  COUNT_TOO_LARGE: 'A count is larger than the format can hold.',
  OUT_OF_RANGE: 'A value is outside the range the format allows.',
  EMPTY_CLOSED_PATH: 'A closed ring has no points.',
  TOO_DEEP: 'Collections are nested more than 32 deep.',
  TRAILING_DATA: 'There is data left after the geometry ends.',
  WRONG_TYPE: 'A line was expected, and the string holds another type.',
  LIMIT_EXCEEDED: 'The string is longer, or holds more, than the decoder was told to take.',
};

/** A refused string: the code, what it means and which string it was. */
export class Refused extends ImportError {
  readonly problem: Problem;
  /** The refused text, and where it starts in the text it was read from. */
  token = '';
  offset = 0;
  /** True when the text was read as a binary value, in hex or base64. */
  value = false;

  constructor(problem: Problem) {
    super(problem.message);
    this.problem = problem;
  }
}

function isCoded(e: unknown): e is { code: GeotiniErrorCode } {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { code?: unknown }).code === 'string' &&
    (e as { code: string }).code in EXPLAIN
  );
}

function refusal(e: unknown, token: string, value: boolean): Refused {
  const problem: Problem = isCoded(e)
    ? { code: e.code, message: EXPLAIN[e.code] }
    : { message: e instanceof Error ? e.message : String(e) };
  const refused = new Refused(problem);
  refused.token = token;
  refused.value = value;
  return refused;
}

function fromHex(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length >> 1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function fromBase64(text: string): Uint8Array | null {
  const standard = text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (standard.length % 4 === 1) return null;
  try {
    const binary = atob(standard);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return null;
  }
}

const HEX = /^(?:[0-9a-f]+|[0-9A-F]+)$/;
const STRING = /^[A-Za-z0-9_-]+$/;
const BASE64 = /^[A-Za-z0-9+/_-]+=*$/;
const PREFIX = /^(?:0x|\\x)/i;

// Quotes around a token come from lists copied out of code or a CSV.
const unwrap = (token: string): string => token.replace(/^["']|["']$/g, '');

/**
 * A line that starts with # is a comment, as in a .geotini file
 * (integrations/gdal/README.md), and the first line of one may be a header
 * that starts that way. They are blanked and not cut out, so that every
 * string stays where it was in the text.
 */
const plain = (text: string): string =>
  text.includes('#') ? text.replace(/^[ \t]*#.*$/gm, (line) => ' '.repeat(line.length)) : text;

/** True when every token at the start of a text could be a string or a value. */
export function looksLikeList(text: string): boolean {
  let any = false;
  for (const raw of plain(text).split(/[\s,;]+/, 40)) {
    const token = unwrap(raw);
    if (token === '') continue;
    if (!BASE64.test(token.replace(PREFIX, ''))) return false;
    any = true;
  }
  return any;
}

type Kind = 'string' | 'hex' | 'base64';
type Read = [geometry: unknown, string: string, kind: Kind];

/**
 * Reads one token.
 *
 * Hex digits are tried as a binary value first: a string of nothing but
 * those is rare, and a value written in hex is always that. Then the token
 * is tried as a string. Then as base64 of a value, which is the only thing
 * a token with +, / or = can be. A value in base64 is close to its string,
 * but it is padded to whole bytes, so the string decoder can refuse it.
 *
 * A value becomes its string through `fromValue`, so the document holds
 * strings whatever it was given.
 *
 * When nothing works, what the string decoder said is what is reported.
 */
function readToken(codec: Codec, token: string, decode: DecodeOptions | undefined): Read {
  const prefixed = PREFIX.test(token);
  const body = prefixed ? token.slice(2) : token;
  const hex = body.length % 2 === 0 && HEX.test(body);
  let first: unknown;
  let asValue = false;
  if (hex) {
    try {
      const bytes = fromHex(body);
      return [codec.decodeValue(bytes, decode), codec.fromValue(bytes, decode), 'hex'];
    } catch (e) {
      if (prefixed) throw refusal(e, token, true);
    }
  } else if (prefixed) {
    throw refusal(new Error('A value in hex is an even number of hex digits.'), token, true);
  }
  if (STRING.test(token)) {
    try {
      return [codec.decode(token, decode), token, 'string'];
    } catch (e) {
      first = e;
    }
  }
  const bytes = BASE64.test(token) ? fromBase64(token) : null;
  if (bytes) {
    try {
      return [codec.decodeValue(bytes, decode), codec.fromValue(bytes, decode), 'base64'];
    } catch (e) {
      // With no refusal from the string decoder this had +, / or =, which
      // only a value has: the refusal is about a value.
      if (first === undefined) asValue = true;
      first ??= e;
    }
  }
  if (first === undefined) {
    // Neither a string nor base64 by its characters. The decoder says so
    // itself, or says that the text is over its limit, which it judges first.
    try {
      codec.decode(token, decode);
    } catch (e) {
      first = e;
    }
  }
  throw refusal(first ?? { code: 'BAD_CHARACTER' }, token, asValue);
}

const LABEL: Record<Kind, string> = {
  string: 'geotini strings',
  hex: 'binary values in hex',
  base64: 'binary values in base64',
};

function label(kinds: Set<Kind>, count: number): string {
  const [only] = kinds;
  if (kinds.size !== 1 || !only) return 'geotini strings and binary values';
  // "geotini strings" for one string would read oddly in the summary.
  return count === 1 ? LABEL[only].replace(/s\b/, '') : LABEL[only];
}

type ListContext = Pick<ImportContext, 'builder' | 'codec' | 'decode'>;

/**
 * Reads the token that starts at `at` of the text into the builder. When
 * it is refused, the refusal says which token it was and where it starts.
 */
function readAt(ctx: ListContext, raw: string, at: number, line: number | undefined): Kind {
  const token = unwrap(raw);
  try {
    const [geometry, string, kind] = readToken(ctx.codec, token, ctx.decode);
    ctx.builder.add(geometry, undefined, undefined, string);
    return kind;
  } catch (e) {
    if (e instanceof Refused) {
      if (line !== undefined) e.problem.line = line;
      // A quote taken off the front isn't part of the string.
      e.offset = at + raw.indexOf(token);
    }
    throw e;
  }
}

/**
 * Reads a list into the builder and returns what it was, in words. Each
 * feature keeps its string: the one given, or the string of the value given.
 */
export function readListText(text: string, ctx: ListContext): string {
  const found = [...plain(text).matchAll(/[^\s,;]+/g)].filter((m) => unwrap(m[0]) !== '');
  if (found.length === 0) throw new ImportError('There is nothing in this.');
  const kinds = new Set<Kind>();
  found.forEach((m, i) => {
    kinds.add(readAt(ctx, m[0], m.index, found.length > 1 ? i + 1 : undefined));
  });
  return label(kinds, found.length);
}

/** The same for the text of a file, with progress. */
export async function readList(whole: string, ctx: ImportContext): Promise<string> {
  const text = plain(whole);
  const kinds = new Set<Kind>();
  // Token by token, so a file of a million strings doesn't become an array
  // of a million strings first.
  const separator = /[\s,;]+/g;
  const single = !/\S[\s,;]+\S/.test(text);
  let line = 0;
  let at = 0;
  while (at < text.length) {
    separator.lastIndex = at;
    const m = separator.exec(text);
    const from = at;
    const raw = text.slice(at, m ? m.index : text.length);
    at = m ? separator.lastIndex : text.length;
    if (unwrap(raw) === '') continue;
    line++;
    kinds.add(readAt(ctx, raw, from, single ? undefined : line));
    if ((line & 1023) === 0) {
      const wait = ctx.tick(at, text.length);
      if (wait) await wait;
    }
  }
  if (line === 0) throw new ImportError('There is nothing in this file.');
  return label(kinds, line);
}
