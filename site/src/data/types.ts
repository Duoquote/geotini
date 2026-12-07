// What the main thread and the workers say to each other, and the summary
// of a document: the only thing about it the main thread keeps.

import type { GeotiniErrorCode } from 'geotini';
import type { Check, Options } from './options.ts';

/** West, south, east, north. */
export type Bounds = [number, number, number, number];

export const TYPE_NAMES = [
  'Point',
  'MultiPoint',
  'LineString',
  'MultiLineString',
  'Polygon',
  'MultiPolygon',
  'GeometryCollection',
] as const;

export type TypeName = (typeof TYPE_NAMES)[number];

/** The two texts the panel shows. */
export type TextFormat = 'geotini' | 'geojson';

/**
 * What the document was at its top: one bare geometry, one Feature, a
 * collection of features, or a list of bare geometries (strings, WKT lines).
 */
export type Root = 'geometry' | 'feature' | 'collection' | 'geometries';

export interface Problem {
  /** A code of SPEC.md section 14, when the decoder refused a string. */
  code?: GeotiniErrorCode;
  message: string;
  /** 1-based number of the string that failed, when there are several. */
  line?: number;
  /** The refused string, or the part of it around the place to point at. */
  excerpt?: Excerpt;
}

/**
 * A place in a refused string. The library's error has a code and no
 * position, so the worker works one out where it can (data/inspect.ts),
 * and cuts the string down to what is around it.
 */
export interface Excerpt {
  /** The text before the marked part, the marked part and the text after it. */
  before: string;
  marked: string;
  after: string;
  /** True when the string goes on before `before`, or after `after`. */
  cutBefore: boolean;
  cutAfter: boolean;
  /** 1-based number of the first marked character, and how many the string has. */
  position: number;
  length: number;
  /** What the mark means, in a few words: "the decoder stopped here". */
  label: string;
  /** Where the marked part is in the text that was converted, when that is known. */
  select?: [start: number, end: number];
}

/** The sizes of the features of one geometry type. */
export interface TypeSizes {
  features: number;
  chars: number;
  jsonChars: number;
}

export interface Sizes {
  /** Characters of all strings. */
  chars: number;
  /** Bytes of the same geometries as binary values (SPEC.md section 23). */
  bytes: number;
  /** Characters of the geometries as minified GeoJSON, at the strings' precision. */
  jsonChars: number;
  /** Features that have no string: no geometry, or one the encoder refused. */
  skipped: number;
  /** Why the encoder refused the first one it refused. */
  refused?: string;
  /** The same numbers for each geometry type the document has. */
  byType: Partial<Record<TypeName, TypeSizes>>;
  /**
   * For strings that are shown as they were given: how many of them aren't
   * the canonical spelling at their own settings, and the row of the first.
   */
  nonCanonical?: number;
  firstNonCanonical?: number;
  /**
   * Bytes of all strings, one per line, through gzip, and of the GeoJSON
   * geometries, one per line, through gzip. Null until that is done, and
   * where the browser has no CompressionStream.
   */
  gzip: { strings: number; json: number } | null;
}

export interface Summary {
  /** Goes up by one each time the document is replaced. */
  revision: number;
  /**
   * Goes up each time the strings change: with the document, and with the
   * options they are written at. An answer about an older one is stale.
   */
  stamp: number;
  /**
   * True when the strings have the settings they were given with: as they
   * were given, or in their canonical spelling. False when they are
   * written from the options.
   */
  given: boolean;
  root: Root;
  /** What it was read from, in words: "GeoJSON", "KML", "geotini strings". */
  format: string;
  /** The file's name, or null for text that was typed or pasted. */
  name: string | null;
  /** The size of what was read, in bytes. */
  bytes: number;
  features: number;
  /** Features without a geometry. */
  empty: number;
  /** How many features of each geometry type. */
  types: Partial<Record<TypeName, number>>;
  positions: number;
  bounds: Bounds | null;
  hasZ: boolean;
  hasM: boolean;
  /** Null while the strings are still being counted. */
  sizes: Sizes | null;
  /** Things worth telling about the import, one sentence each. */
  notes: string[];
}

/** A tab's text, whole or only its start. */
export interface TabText {
  text: string;
  /** False when `text` is only the first `rows` features of the document. */
  complete: boolean;
  rows: number;
}

export type Texts = Partial<Record<TextFormat, TabText>>;

/** One row of the model, for a list. */
export interface Row {
  row: number;
  type: TypeName | null;
  positions: number;
  /** The properties as JSON text. */
  properties: string;
  /** The feature's id as JSON text, or null. */
  id: string | null;
  /** The geotini string, or null when the feature has none. A long one is cut to ROW_STRING characters. */
  string: string | null;
  /** How many characters the whole string has. */
  chars: number;
}

/** A row's string is cut to this many characters in a list. Copying asks for all of it. */
export const ROW_STRING = 2000;

/** The header fields of a string that are its settings (SPEC.md section 3). */
export interface Settings {
  precision: number;
  zPrecision: number | null;
  mPrecision: number | null;
  check: Check;
}

/** The forms of one feature, for the binary view and the canonical notice. */
export interface Inspection {
  row: number;
  stamp: number;
  /** The string, cut to FORM_TEXT characters, and how long it is. */
  string: string;
  chars: number;
  /** The settings in the string's header. */
  settings: Settings;
  /** The binary value: its size, and its start as hex and as base64. */
  bytes: number;
  hex: string;
  base64: string;
  /** True when the three texts above are cut. */
  cut: boolean;
  /**
   * For a string shown as it was given: the canonical string at its own
   * settings when that is another one, and what the options would write
   * when that is another one.
   */
  canonical?: string;
  atOptions?: string;
  /** Why the encoder refused the geometry at the options. */
  atOptionsRefused?: string;
}

/** The forms a feature can be copied in. */
export type Form = 'string' | 'hex' | 'base64' | 'canonical' | 'atOptions';

/** A form's text is cut to this many characters for showing. */
export const FORM_TEXT = 1200;

export type Phase = 'read' | 'sizes';

// Main thread to data worker.
export type Request =
  | { t: 'convert'; id: number; format: TextFormat; text: string; options: Options }
  | {
      t: 'open';
      id: number;
      blob: Blob;
      name: string;
      options: Options;
      /** The other files of a Shapefile dropped in parts, by extension. */
      parts?: Record<string, Blob>;
      /** For the benchmarks: parse GeoJSON in one piece. */
      whole?: boolean;
    }
  | { t: 'clear'; id: number }
  | { t: 'cancel'; id: number }
  | { t: 'rows'; id: number; start: number; end: number }
  | { t: 'feature'; id: number; row: number }
  | { t: 'text'; id: number; format: TextFormat; start: number; end: number }
  /** New options: the strings are written again at them. */
  | { t: 'options'; id: number; options: Options }
  /** Strings shown as given are replaced by their canonical spelling, each at its own settings. */
  | { t: 'canonical'; id: number }
  | { t: 'bounds'; id: number; row: number }
  | { t: 'inspect'; id: number; row: number }
  | { t: 'form'; id: number; row: number; form: Form }
  | { t: 'tiler'; port: MessagePort };

// Data worker to main thread.
export type Reply =
  | { t: 'done'; id: number; ok: true; summary: Summary | null; texts: Texts; ms: number }
  | { t: 'done'; id: number; ok: false; problem: Problem; cancelled?: boolean }
  | { t: 'value'; id: number; value: unknown }
  | { t: 'progress'; id: number; done: number; total: number; features: number }
  | { t: 'sizing'; stamp: number; done: number; total: number }
  | { t: 'sizes'; stamp: number; sizes: Sizes; texts: Texts; ms: number }
  | { t: 'gzip'; stamp: number; gzip: { strings: number; json: number } };

/** The typed arrays of a model: what the tiler gets a copy of. */
export interface ModelArrays {
  count: number;
  /** 0 for no geometry, or the index into TYPE_NAMES plus one. */
  type: Uint8Array;
  /** Numbers per position of each feature: 2, 3 or 4. */
  stride: Uint8Array;
  /** Where each feature's numbers start in `coords`; count + 1 entries. */
  start: Uint32Array;
  coords: Float64Array;
  /** Where each feature's part lengths start in `shape`; count + 1 entries. */
  shapeStart: Uint32Array;
  shape: Uint32Array;
}

// Data worker to tiler worker, over their own channel.
export interface TilerData {
  t: 'data';
  revision: number;
  arrays: ModelArrays;
}

// Main thread to tiler worker.
export type TileRequest =
  | { t: 'tile'; id: number; z: number; x: number; y: number }
  | { t: 'abort'; id: number }
  | { t: 'port'; port: MessagePort };

// Tiler worker to main thread.
export type TileReply =
  { t: 'tile'; id: number; data: ArrayBuffer } | { t: 'ready'; revision: number; ms: number };
