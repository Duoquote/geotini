// The first line of a .geotini file: `#geotini`, then `key=value` items
// with spaces between them. integrations/gdal/README.md has the rules, and
// they are the GDAL driver's here too: two keys, `crs` and `checksum`, and
// a header with anything else is refused, so that a file which needs a
// newer reader is never read wrong. A line like `#geotinix` is a comment.

import type { DecodeOptions } from 'geotini';
import { EXPECTS_WGS84, ImportError } from './context.ts';

/** What the header of a .geotini file says. */
export interface Header {
  /** The coordinate system of the strings, as the file names it. */
  crs?: string;
  checksum?: 'required' | 'optional';
}

// The names a file has for what the playground expects: longitude and
// latitude on WGS84. EPSG:4326 is what the playground and ogr2geotini write.
const WGS84 =
  /^(?:EPSG:+4326|(?:OGC:)?CRS84|WGS ?84|urn:ogc:def:crs:(?:OGC:[\d.]*:CRS84|EPSG:[\d.]*:4326))$/i;

/** The header of a text, or null when its first line isn't one. */
export function parseHeader(text: string): Header | null {
  // A byte order mark isn't part of the text.
  const line = /^#geotini(?![^\s])([^\r\n]*)/.exec(
    text.charCodeAt(0) === 0xfeff ? text.slice(1) : text,
  );
  if (!line) return null;
  const header: Header = {};
  for (const item of (line[1] ?? '').split(/[ \t]+/)) {
    if (item === '') continue;
    const eq = item.indexOf('=');
    const key = eq < 0 ? item : item.slice(0, eq);
    const value = eq < 0 ? '' : item.slice(eq + 1);
    const start = 'The first line is a geotini header';
    if (value === '') {
      throw new ImportError(`${start}, and "${item}" in it is not a key and a value.`);
    }
    if (key !== 'crs' && key !== 'checksum') {
      throw new ImportError(
        `${start} with the key "${key}", which this reader doesn't know. It knows crs and checksum, so the file may need a newer reader.`,
      );
    }
    if (key in header) throw new ImportError(`${start} that gives ${key} twice.`);
    if (key === 'crs') header.crs = value;
    else if (value === 'required' || value === 'optional') header.checksum = value;
    else {
      throw new ImportError(
        `${start} with checksum=${value}. A checksum is "required" or "optional".`,
      );
    }
  }
  return header;
}

/**
 * Reads the header of a .geotini text and does what it says: a check that
 * is required is asked of the decoder, and a coordinate system other than
 * WGS84 is said in a note, since the playground doesn't reproject. Returns
 * what the decoder is told.
 */
export function readHeader(
  text: string,
  note: (message: string) => void,
  decode: DecodeOptions | undefined,
): DecodeOptions | undefined {
  const header = parseHeader(text);
  if (!header) return decode;
  if (header.crs !== undefined && !WGS84.test(header.crs)) {
    note(`The file's header says its coordinates are in ${header.crs}. ${EXPECTS_WGS84}`);
  }
  return header.checksum === 'required' ? { ...decode, checksum: true } : decode;
}
