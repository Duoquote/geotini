// What a file is, from its first bytes and its name. The content wins over
// the extension where the content is clear: a .txt of GeoJSON is GeoJSON.

import { looksLikeList } from './list.ts';

export type FormatId =
  'geojson' | 'list' | 'wkt' | 'wkb' | 'kml' | 'gpx' | 'csv' | 'flatgeobuf' | 'zip' | 'shapefile';

/** The formats, for messages that list what can be opened. */
export const READS =
  'GeoJSON, geotini strings, WKT, WKB, KML, GPX, TopoJSON, CSV, FlatGeobuf and zipped Shapefiles';

export const extension = (name: string): string => {
  const dot = name.lastIndexOf('.');
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase();
};

export const WKT_START =
  /^(?:SRID\s*=\s*\d+\s*;\s*)?(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION)\s*(?:ZM|Z|M)?\s*(?:\(|EMPTY\b)/i;

// Column names that hold a coordinate, the way people write them.
export const LAT = /^(?:lat|latitude|y|ycoord|y_coord|lat_?dd|point_y|latitud)$/i;
export const LON = /^(?:lon|lng|long|longitude|x|xcoord|x_coord|lon_?dd|point_x|longitud)$/i;
export const GEOMETRY_COLUMN =
  /^(?:wkt|geom|geometry|the_geom|shape|wkb|wkb_geometry|geojson|geotini)$/i;

/** The character that separates the cells of a line: the one there is most of. */
export function delimiterOf(line: string): string {
  let best = ',';
  let most = 0;
  for (const d of [',', '\t', ';', '|']) {
    const n = line.split(d).length - 1;
    if (n > most) {
      most = n;
      best = d;
    }
  }
  return best;
}

function csvHeader(line: string): boolean {
  const cells = line.split(delimiterOf(line)).map((c) => c.trim().replace(/^"|"$/g, ''));
  if (cells.length < 2) return GEOMETRY_COLUMN.test(cells[0] ?? '');
  return (
    cells.some((c) => GEOMETRY_COLUMN.test(c)) ||
    (cells.some((c) => LAT.test(c)) && cells.some((c) => LON.test(c)))
  );
}

const BY_EXTENSION: Record<string, FormatId> = {
  geojson: 'geojson',
  json: 'geojson',
  ndjson: 'geojson',
  geojsonl: 'geojson',
  jsonl: 'geojson',
  geojsons: 'geojson',
  topojson: 'geojson',
  wkt: 'wkt',
  wkb: 'wkb',
  kml: 'kml',
  gpx: 'gpx',
  csv: 'csv',
  tsv: 'csv',
  fgb: 'flatgeobuf',
  zip: 'zip',
  shz: 'zip',
  kmz: 'zip',
  shp: 'shapefile',
  geotini: 'list',
};

const utf8 = new TextDecoder();

/** The format of a file, or null when nothing recognizes it. */
export function detect(head: Uint8Array, name: string): FormatId | null {
  const ext = extension(name);
  const [a = 0, b = 0, c = 0, d = 0] = head;
  if (a === 0x66 && b === 0x67 && c === 0x62) return 'flatgeobuf';
  if (a === 0x50 && b === 0x4b && (c === 0x03 || c === 0x05) && (d === 0x04 || d === 0x06)) {
    return 'zip';
  }
  if (a === 0 && b === 0 && c === 0x27 && d === 0x0a) return 'shapefile';
  // WKB as bytes: a byte order, then a small type number in that order.
  if ((a === 0 || a === 1) && head.length >= 5) {
    const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
    const type = view.getUint32(1, a === 1) & 0x1fffffff;
    const base = type % 1000;
    if (base >= 1 && base <= 7 && type < 4000) return 'wkb';
  }

  let text = utf8.decode(head.subarray(0, 65536));
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const t = text.trimStart();
  const first = t.charAt(0);
  if (first === '{' || first === '[' || first === '\x1e') return 'geojson';
  if (first === '<') {
    if (/<kml[\s>]/i.test(t)) return 'kml';
    if (/<gpx[\s>]/i.test(t)) return 'gpx';
    if (/<(?:Placemark|Document|Folder)[\s>]/.test(t)) return 'kml';
    return ext === 'gpx' || ext === 'kml' ? ext : null;
  }
  if (WKT_START.test(t)) return 'wkt';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  const line = t.slice(0, t.search(/\r|\n|$/));
  if (/^(?:0x|\\x)?0[01](?:[0-9a-f]{2}){4,}$/i.test(line.trim())) return 'wkb';
  if (csvHeader(line)) return 'csv';
  if (looksLikeList(t)) return 'list';
  const known = BY_EXTENSION[ext];
  if (known) return known;
  // Several cells on the first line: read it as a table, and let that
  // reader say which column it missed.
  if (t.includes('\n') && /[,;\t|]/.test(line)) return 'csv';
  return null;
}
