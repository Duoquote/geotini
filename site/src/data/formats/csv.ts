// CSV and TSV. The first line names the columns. The geometry is a pair of
// columns named like lat and lon, or one column named like wkt or geom that
// holds WKT, hex WKB or a GeoJSON geometry, or one named geotini that holds
// geotini strings. Every other column is a property, kept as the text it was.
//
// A row whose coordinates can't be read stays, as a feature without a
// geometry: tables from real life have a few of those, and losing the rest
// of the file over them helps nobody.

import type { Geometry } from 'geotini';
import { ImportError, count, textOf, type ImportContext } from '../context.ts';
import { GEOMETRY_COLUMN, LAT, LON, delimiterOf, extension } from '../detect.ts';
import { ModelError } from '../model.ts';
import { hexToBytes, parseWkb } from './wkb.ts';
import { parseWkt } from './wkt.ts';

/**
 * Splits CSV text into rows of cells: quoted cells, doubled quotes inside
 * them, and line breaks inside quotes, as RFC 4180 has them.
 */
export function* rows(text: string, delimiter: string): Generator<string[]> {
  const length = text.length;
  let i = 0;
  while (i < length) {
    const row: string[] = [];
    for (;;) {
      let cell: string;
      if (text[i] === '"') {
        cell = '';
        i++;
        for (;;) {
          const quote = text.indexOf('"', i);
          if (quote < 0) {
            cell += text.slice(i);
            i = length;
            break;
          }
          cell += text.slice(i, quote);
          i = quote + 1;
          if (text[i] !== '"') break;
          cell += '"';
          i++;
        }
        // Anything between the closing quote and the delimiter is dropped.
        while (i < length && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
      } else {
        const start = i;
        while (i < length && text[i] !== delimiter && text[i] !== '\n' && text[i] !== '\r') i++;
        cell = text.slice(start, i);
      }
      row.push(cell);
      if (text[i] === delimiter) {
        i++;
        continue;
      }
      if (text[i] === '\r') i++;
      if (text[i] === '\n') i++;
      break;
    }
    // A line with nothing on it isn't a row.
    if (row.length > 1 || row[0] !== '') yield row;
  }
}

function cellGeometry(cell: string, strings: ImportContext | null): Geometry | null {
  const t = cell.trim();
  if (t === '') return null;
  if (strings) return strings.codec.decode(t, strings.decode);
  if (t.startsWith('{')) return JSON.parse(t) as Geometry;
  const hex = t.replace(/^(?:0x|\\x)/i, '');
  if (/^0[01][0-9a-fA-F]+$/.test(hex)) {
    const bytes = hexToBytes(hex);
    if (bytes) return parseWkb(bytes);
  }
  return parseWkt(t);
}

/** Reads a table into the builder. Returns "CSV" or "TSV". */
export async function readCsv(blob: Blob, ctx: ImportContext, name = ''): Promise<string> {
  const text = await textOf(blob);
  const firstLine = text.slice(0, text.search(/\r|\n|$/));
  const delimiter = extension(name) === 'tsv' ? '\t' : delimiterOf(firstLine);
  const label = delimiter === '\t' ? 'TSV' : 'CSV';
  const all = rows(text, delimiter);
  const head = all.next();
  if (head.done) throw new ImportError(`This ${label} is empty.`);
  const columns = head.value.map((c) => c.trim());

  const find = (pattern: RegExp): number => columns.findIndex((c) => pattern.test(c));
  const lat = find(LAT);
  const lon = find(LON);
  const shape = find(GEOMETRY_COLUMN);
  const pair = lat >= 0 && lon >= 0;
  // A column of geotini strings: what the playground's own CSV has.
  const strings = /^geotini$/i.test(columns[shape] ?? '') ? ctx : null;
  if (!pair && shape < 0) {
    throw new ImportError(
      `${label}: no column holds coordinates. It needs two columns named like lat and lon (or latitude and longitude, or y and x), or one named wkt or geometry. The columns here are: ${columns.join(', ')}.`,
    );
  }
  // With ; between the cells, the decimal mark is usually a comma.
  const number = (cell: string): number => {
    const t = cell.trim();
    if (t === '') return NaN;
    return Number(delimiter === ';' ? t.replace(',', '.') : t);
  };

  let line = 1;
  let bad = 0;
  let firstBad = 0;
  // Roughly how far into the text the rows are, for the progress.
  let read = firstLine.length;
  for (const row of all) {
    line++;
    let geometry: Geometry | null = null;
    if (pair) {
      const x = number(row[lon] ?? '');
      const y = number(row[lat] ?? '');
      if (Number.isFinite(x) && Number.isFinite(y))
        geometry = { type: 'Point', coordinates: [x, y] };
    } else {
      try {
        geometry = cellGeometry(row[shape] ?? '', strings);
      } catch (e) {
        // A refused string is a row without a geometry, like any other
        // cell that can't be read.
        if (!(strings || e instanceof ImportError || e instanceof SyntaxError)) throw e;
      }
    }
    const properties: Record<string, string> = {};
    for (let c = 0; c < columns.length; c++) {
      if (pair ? c === lat || c === lon : c === shape) continue;
      const key = columns[c];
      const cell = row[c] ?? '';
      read += cell.length + 1;
      if (key) properties[key] = cell;
    }
    try {
      ctx.builder.add(geometry, properties);
    } catch (e) {
      // A cell that parsed and still isn't a geometry.
      if (!(e instanceof ModelError)) throw e;
      geometry = null;
      ctx.builder.add(null, properties);
    }
    if (geometry === null) {
      bad++;
      if (firstBad === 0) firstBad = line;
    }
    if ((line & 1023) === 0) {
      const wait = ctx.tick(Math.min(read, text.length), text.length);
      if (wait) await wait;
    }
  }
  if (ctx.builder.count === 0) throw new ImportError(`This ${label} has a header and no rows.`);
  if (bad > 0) {
    ctx.note(
      `${count(bad, 'row has', 'rows have')} no coordinates that could be read, the first on line ${firstBad}. ${bad === 1 ? 'It is here as a feature' : 'They are here as features'} without a geometry.`,
    );
  }
  return label;
}
