// What an importer is given to work with.

import type { DecodeOptions } from 'geotini';
import type { Builder } from './model.ts';

export type Codec = typeof import('geotini');

/** Something was wrong with the input. The message is shown as it is. */
export class ImportError extends Error {}

/** The load was cancelled. Nothing is shown. */
export class Cancelled extends Error {}

export interface ImportContext {
  builder: Builder;
  codec: Codec;
  /**
   * Call it often, with how far the work is. Most calls return nothing.
   * When it is time to report and to let other messages in, it returns a
   * promise to wait for, which rejects with Cancelled when the load was
   * cancelled.
   */
  tick: (done: number, total: number) => Promise<void> | undefined;
  /** Something worth telling the user about this import, one sentence. */
  note: (message: string) => void;
  /** What the decoder is told when geotini strings are read: a required check, the limits. */
  decode?: DecodeOptions;
  /** The other files of a Shapefile that was dropped in parts, by extension. */
  parts?: Record<string, Blob>;
  /** For the benchmarks: parse a GeoJSON file in one piece instead of in chunks. */
  whole?: boolean;
}

/** Text in a file is UTF-8, and a byte order mark isn't part of it. */
export async function textOf(blob: Blob): Promise<string> {
  const text = await blob.text();
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export const count = (n: number, one: string, many = `${one}s`): string =>
  `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** What a reader of WKT or WKB noticed on the way. */
export interface GeometryInfo {
  /** A geometry had M and no Z: its M is where Z would be. */
  mOnly: boolean;
  /** An SRID other than 4326 that a geometry named. */
  srid: number | null;
}

export const M_ONLY_NOTE =
  'Some geometries have M and no Z. GeoJSON has no place for that, so their M is the third number of each position, where Z would be.';

/** The sentence for data that names another coordinate system. */
export const EXPECTS_WGS84 =
  "The playground expects WGS84 longitude and latitude and doesn't reproject, so the data may be in the wrong place.";

export const sridNote = (srid: number): string => `The data says SRID ${srid}. ${EXPECTS_WGS84}`;
