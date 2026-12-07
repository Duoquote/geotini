// What the main thread and the workers say to each other, and the summary
// of a document: the only thing about it the main thread keeps.

import type { GeotiniErrorCode } from 'geotini';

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
}

export interface Sizes {
  /** Characters of all strings. */
  chars: number;
  /** Characters of the geometries as minified GeoJSON, at the strings' precision. */
  jsonChars: number;
  /** Features that have no string: no geometry, or one the encoder refused. */
  skipped: number;
  /** Why the encoder refused the first one it refused. */
  refused?: string;
}

export interface Summary {
  /** Goes up by one each time the document is replaced. */
  revision: number;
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
  /** The geotini string, or null when the feature has none. */
  string: string | null;
}

export type Phase = 'read' | 'sizes';

// Main thread to data worker.
export type Request =
  | { t: 'convert'; id: number; format: TextFormat; text: string; precision: number }
  | {
      t: 'open';
      id: number;
      blob: Blob;
      name: string;
      precision: number;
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
  | { t: 'tiler'; port: MessagePort };

// Data worker to main thread.
export type Reply =
  | { t: 'done'; id: number; ok: true; summary: Summary | null; texts: Texts; ms: number }
  | { t: 'done'; id: number; ok: false; problem: Problem; cancelled?: boolean }
  | { t: 'value'; id: number; value: unknown }
  | { t: 'progress'; id: number; done: number; total: number; features: number }
  | { t: 'sizing'; revision: number; done: number; total: number }
  | { t: 'sizes'; revision: number; sizes: Sizes; texts: Texts; ms: number };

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
