// Lists of geotini strings, and binary values written as hex or base64.
// One per line, or separated by commas or any whitespace.

import type { GeotiniErrorCode } from 'geotini';
import { ImportError, type Codec, type ImportContext } from './context.ts';
import type { Problem } from './types.ts';

// One line per code of SPEC.md section 14, in plain words.
const EXPLAIN: Record<GeotiniErrorCode, string> = {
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

function refusal(e: unknown, line: number | undefined): Refused {
  const problem: Problem = isCoded(e)
    ? { code: e.code, message: EXPLAIN[e.code] }
    : { message: e instanceof Error ? e.message : String(e) };
  if (line !== undefined) problem.line = line;
  return new Refused(problem);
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

/** True when every token at the start of a text could be a string or a value. */
export function looksLikeList(text: string): boolean {
  let any = false;
  for (const raw of text.split(/[\s,;]+/, 40)) {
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
 * When nothing works, what the string decoder said is what is reported.
 */
function readToken(codec: Codec, token: string, line: number | undefined): Read {
  const prefixed = PREFIX.test(token);
  const body = prefixed ? token.slice(2) : token;
  const hex = body.length % 2 === 0 && HEX.test(body);
  let first: unknown;
  if (hex) {
    try {
      const bytes = fromHex(body);
      return [codec.decodeValue(bytes), codec.fromValue(bytes), 'hex'];
    } catch (e) {
      if (prefixed) throw refusal(e, line);
    }
  } else if (prefixed) {
    throw refusal(new Error('A value in hex is an even number of hex digits.'), line);
  }
  if (STRING.test(token)) {
    try {
      return [codec.decode(token), token, 'string'];
    } catch (e) {
      first = e;
    }
  }
  const bytes = BASE64.test(token) ? fromBase64(token) : null;
  if (bytes) {
    try {
      return [codec.decodeValue(bytes), codec.fromValue(bytes), 'base64'];
    } catch (e) {
      first ??= e;
    }
  }
  throw refusal(first ?? { code: 'BAD_CHARACTER' }, line);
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

/**
 * Reads a list into the builder and returns what it was, in words. Each
 * feature keeps its string: the one given, or the string of the value given.
 */
export function readListText(text: string, ctx: Pick<ImportContext, 'builder' | 'codec'>): string {
  const tokens = text
    .split(/[\s,;]+/)
    .map(unwrap)
    .filter((t) => t !== '');
  if (tokens.length === 0) throw new ImportError('There is nothing in this.');
  const kinds = new Set<Kind>();
  tokens.forEach((token, i) => {
    const [geometry, string, kind] = readToken(
      ctx.codec,
      token,
      tokens.length > 1 ? i + 1 : undefined,
    );
    kinds.add(kind);
    ctx.builder.add(geometry, undefined, undefined, string);
  });
  return label(kinds, tokens.length);
}

/** The same for a file, with progress. */
export async function readList(blob: Blob, ctx: ImportContext): Promise<string> {
  const text = await blob.text();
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
    const token = unwrap(text.slice(at, m ? m.index : text.length));
    at = m ? separator.lastIndex : text.length;
    if (token === '') continue;
    line++;
    const [geometry, string, kind] = readToken(ctx.codec, token, single ? undefined : line);
    kinds.add(kind);
    ctx.builder.add(geometry, undefined, undefined, string);
    if ((line & 1023) === 0) {
      const wait = ctx.tick(at, text.length);
      if (wait) await wait;
    }
  }
  if (line === 0) throw new ImportError('There is nothing in this file.');
  return label(kinds, line);
}
