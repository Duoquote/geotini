// Text in, document out. Both directions end in the same place: a list of
// geotini strings and the geometries they decode to, because the map and the
// sizes should show what a string holds, not what was typed.

import type { Geometry, GeotiniErrorCode } from 'geotini';
import type { Codec } from './load.ts';

export type Format = 'geotini' | 'geojson';

/** West, south, east, north. */
export type Bounds = [number, number, number, number];

export interface Doc {
  /** One string per geometry. */
  strings: string[];
  /** What each string decodes to. */
  geometries: Geometry[];
  /** Positions in all geometries. */
  positions: number;
  /** Characters of all strings. */
  chars: number;
  /** Characters of the geometries as minified GeoJSON, at the strings' precision. */
  jsonChars: number;
  bounds: Bounds | null;
}

export interface Problem {
  /** A code of SPEC.md section 14, when the decoder refused a string. */
  code?: GeotiniErrorCode;
  message: string;
  /** 1-based line of the string that failed, when there are several. */
  line?: number;
}

export type Result = { ok: true; doc: Doc } | { ok: false; problem: Problem };

/** What a text looks like, without parsing it. */
export function detect(text: string): Format | 'empty' | 'unknown' {
  const t = text.trimStart();
  if (t === '') return 'empty';
  const first = t.charCodeAt(0);
  if (first === 0x7b || first === 0x5b) return 'geojson';
  return /^[\sA-Za-z0-9_-]+$/.test(t) ? 'geotini' : 'unknown';
}

const TYPES = new Set([
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'GeometryCollection',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isGeometry(v: unknown): v is Geometry {
  return isRecord(v) && typeof v.type === 'string' && TYPES.has(v.type);
}

/** The geometries of a Geometry, a Feature or a FeatureCollection. */
function geometriesOf(root: unknown): Geometry[] | string {
  if (isGeometry(root)) return [root];
  if (!isRecord(root)) return 'This is JSON, but not a GeoJSON object.';
  if (root.type === 'Feature') {
    return isGeometry(root.geometry) ? [root.geometry] : 'This Feature has no geometry.';
  }
  if (root.type === 'FeatureCollection') {
    if (!Array.isArray(root.features)) return 'This FeatureCollection has no features array.';
    const out: Geometry[] = [];
    for (const f of root.features) {
      if (isRecord(f) && isGeometry(f.geometry)) out.push(f.geometry);
    }
    return out.length > 0 ? out : 'This FeatureCollection has no geometries.';
  }
  return typeof root.type === 'string'
    ? `"${root.type}" is not a GeoJSON type.`
    : 'This object has no GeoJSON type.';
}

function measure(g: Geometry, acc: { positions: number; b: Bounds | null }): void {
  if (g.type === 'GeometryCollection') {
    for (const member of g.geometries) measure(member, acc);
    return;
  }
  const walk = (c: unknown): void => {
    if (!Array.isArray(c)) return;
    if (typeof c[0] === 'number') {
      const [x, y] = c as number[];
      if (x === undefined || y === undefined) return;
      acc.positions++;
      if (acc.b === null) acc.b = [x, y, x, y];
      else {
        if (x < acc.b[0]) acc.b[0] = x;
        if (y < acc.b[1]) acc.b[1] = y;
        if (x > acc.b[2]) acc.b[2] = x;
        if (y > acc.b[3]) acc.b[3] = y;
      }
      return;
    }
    for (const child of c) walk(child);
  };
  walk(g.coordinates);
}

function isCoded(e: unknown): e is { code: GeotiniErrorCode; message: string } {
  return isRecord(e) && typeof e.code === 'string' && typeof e.message === 'string';
}

function buildDoc(codec: Codec, strings: string[]): Result {
  const geometries: Geometry[] = [];
  const acc: { positions: number; b: Bounds | null } = { positions: 0, b: null };
  let chars = 0;
  let jsonChars = 0;
  for (let i = 0; i < strings.length; i++) {
    const s = strings[i] ?? '';
    let g: Geometry;
    try {
      g = codec.decode(s);
    } catch (e) {
      const problem: Problem = isCoded(e)
        ? { code: e.code, message: explain(e.code) }
        : { message: e instanceof Error ? e.message : String(e) };
      if (strings.length > 1) problem.line = i + 1;
      return { ok: false, problem };
    }
    geometries.push(g);
    measure(g, acc);
    chars += s.length;
    jsonChars += JSON.stringify(g).length;
  }
  return {
    ok: true,
    doc: { strings, geometries, positions: acc.positions, chars, jsonChars, bounds: acc.b },
  };
}

/** One or more geotini strings, separated by whitespace. */
export function fromGeotini(codec: Codec, text: string): Result {
  const strings = text.split(/\s+/).filter((s) => s !== '');
  return buildDoc(codec, strings);
}

/** A GeoJSON Geometry, Feature or FeatureCollection, encoded at `precision`. */
export function fromGeoJson(codec: Codec, text: string, precision: number): Result {
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch (e) {
    return {
      ok: false,
      problem: { message: `Not valid JSON. ${e instanceof Error ? e.message : ''}`.trim() },
    };
  }
  const found = geometriesOf(root);
  if (typeof found === 'string') return { ok: false, problem: { message: found } };
  const strings: string[] = [];
  for (const g of found) {
    try {
      strings.push(codec.encode(g, { precision }));
    } catch (e) {
      return { ok: false, problem: { message: e instanceof Error ? e.message : String(e) } };
    }
  }
  return buildDoc(codec, strings);
}

/** The GeoJSON a document stands for: a geometry, or a FeatureCollection of several. */
export function toGeoJson(doc: Doc): unknown {
  const [only] = doc.geometries;
  if (doc.geometries.length === 1 && only) return only;
  return {
    type: 'FeatureCollection',
    features: doc.geometries.map((geometry) => ({ type: 'Feature', properties: {}, geometry })),
  };
}

/** JSON with two-space indentation, but each position on one line. */
export function pretty(value: unknown, indent = ''): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '[]';
    if (value.every((v) => typeof v === 'number')) return `[${value.join(', ')}]`;
    const inner = indent + '  ';
    return `[\n${value.map((v) => inner + pretty(v, inner)).join(',\n')}\n${indent}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 0) return '{}';
    const inner = indent + '  ';
    const lines = keys.map((k) => `${inner}${JSON.stringify(k)}: ${pretty(value[k], inner)}`);
    return `{\n${lines.join(',\n')}\n${indent}}`;
  }
  return JSON.stringify(value);
}

/** A short name for what a document holds, like "Polygon" or "3 geometries". */
export function describe(doc: Doc): string {
  const [only] = doc.geometries;
  if (doc.geometries.length === 1 && only) return only.type;
  return `${doc.geometries.length} geometries`;
}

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

export function explain(code: GeotiniErrorCode): string {
  return EXPLAIN[code];
}
