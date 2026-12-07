// Shapefiles: the .shp has the geometries, the .dbf has one row of
// attributes for each, the .prj names the coordinate system and the .cpg
// the encoding of the text in the .dbf.
//
// Points, multipoints, polylines and polygons are read, with Z when they
// have it. M is left out: in most files it is a "no data" number.
//
// Nothing here reprojects, with one exception. Web Mercator is undone,
// because that is two lines of arithmetic. Any other projection gets a note
// that says the data is in the wrong place.

import type { Geometry } from 'geotini';
import { EXPECTS_WGS84, ImportError, type ImportContext } from '../context.ts';

export interface ShapefileParts {
  shp: Blob;
  dbf?: Blob;
  prj?: Blob;
  cpg?: Blob;
}

type Project = (x: number, y: number) => [number, number];

const RADIUS = 6378137;

const fromWebMercator: Project = (x, y) => [
  (x / RADIUS) * (180 / Math.PI),
  (2 * Math.atan(Math.exp(y / RADIUS)) - Math.PI / 2) * (180 / Math.PI),
];

/** What the .prj means for reading: a conversion, a note, both or neither. */
export function readPrj(wkt: string): { project?: Project; note?: string } {
  const name = /^\s*(?:PROJCS|PROJCRS|GEOGCS|GEOGCRS|GEODCRS|BASEGEOGCRS)\s*\[\s*"([^"]*)"/i.exec(
    wkt,
  )?.[1];
  const projected = /^\s*PROJC/i.test(wkt);
  if (!projected) {
    if (/WGS[_ ]?(?:19)?84/i.test(wkt)) return {};
    return {
      note: `The .prj says the coordinates are in ${name ?? 'a system that is not WGS84'}. They are read as if they were WGS84 longitude and latitude, which can be off by some metres.`,
    };
  }
  if (
    /Mercator_Auxiliary_Sphere|Pseudo[-_ ]Mercator|Popular[_ ]Visuali[sz]ation|Web[_ ]Mercator|"3857"|"900913"|"3785"/i.test(
      wkt,
    )
  ) {
    return {
      project: fromWebMercator,
      note: 'The .prj says Web Mercator. The coordinates were converted to WGS84 longitude and latitude.',
    };
  }
  return {
    note: `The .prj says the coordinates are in ${name ?? 'a projected system'}. ${EXPECTS_WGS84} Reproject the file to EPSG:4326 first.`,
  };
}

// Twice the signed area of a ring. In a Shapefile an outer ring runs
// clockwise, which makes this negative, and a hole runs the other way.
function area2(ring: number[][]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j]!;
    const b = ring[i]!;
    sum += a[0]! * b[1]! - b[0]! * a[1]!;
  }
  return sum;
}

function inside(point: number[], ring: number[][]): boolean {
  const [x, y] = point as [number, number];
  let within = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as [number, number];
    const [xj, yj] = ring[j] as [number, number];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) within = !within;
  }
  return within;
}

/** Rings in file order become polygons: each hole goes to the outer ring it is in. */
function polygons(rings: number[][][]): Geometry {
  const outers: number[][][][] = [];
  const holes: number[][][] = [];
  for (const ring of rings) {
    if (area2(ring) <= 0) outers.push([ring]);
    else holes.push(ring);
  }
  for (const hole of holes) {
    const first = hole[0];
    const owner = first && outers.find((polygon) => inside(first, polygon[0]!));
    // A hole with no ring around it was drawn the wrong way round: keep it
    // as a polygon of its own.
    if (owner) owner.push(hole);
    else outers.push([hole]);
  }
  const [only] = outers;
  return outers.length === 1 && only
    ? { type: 'Polygon', coordinates: only }
    : { type: 'MultiPolygon', coordinates: outers };
}

const NAMES: Record<number, string> = {
  0: 'Null',
  1: 'Point',
  3: 'PolyLine',
  5: 'Polygon',
  8: 'MultiPoint',
  31: 'MultiPatch',
};

/** Reads the records of a .shp. Calls `each` with every geometry, null for a null shape. */
function* shapes(
  view: DataView,
  project: Project | undefined,
  where: { at: number },
): Generator<Geometry | null> {
  if (view.byteLength < 100 || view.getInt32(0, false) !== 9994) {
    throw new ImportError('This is not a .shp file: it does not start with the number 9994.');
  }
  const xyz = (at: number, z: number | undefined): number[] => {
    let x = view.getFloat64(at, true);
    let y = view.getFloat64(at + 8, true);
    if (project) [x, y] = project(x, y);
    return z === undefined ? [x, y] : [x, y, z];
  };
  let at = 100;
  let record = 0;
  while (at + 8 <= view.byteLength) {
    record++;
    const length = view.getInt32(at + 4, false) * 2;
    const start = at + 8;
    at = start + length;
    where.at = at;
    if (length < 4 || at > view.byteLength) {
      throw new ImportError(
        `Shapefile: record ${record} runs past the end of the .shp. The file may be cut off.`,
      );
    }
    const type = view.getInt32(start, true);
    // 1, 3, 5 and 8, plus 10 with Z and 20 with M. 31 is a MultiPatch.
    const kind = type > 28 ? -1 : type % 10;
    const hasZ = type >= 11 && type <= 19;
    if (type === 0) {
      yield null;
      continue;
    }
    if (kind === 1) {
      if (length < 20) {
        throw new ImportError(`Shapefile: record ${record} is too short for a point.`);
      }
      const z = hasZ && length >= 28 ? view.getFloat64(start + 20, true) : undefined;
      yield { type: 'Point', coordinates: xyz(start + 4, z) };
      continue;
    }
    if (kind !== 3 && kind !== 5 && kind !== 8) {
      throw new ImportError(
        `Shapefile: record ${record} is a ${NAMES[type] ?? `shape of type ${type}`}, which is not one this reads.`,
      );
    }
    // After the bounding box: the parts (not for multipoints), then the
    // points, then for Z the range and one Z per point.
    const parts = kind === 8 ? 0 : view.getInt32(start + 36, true);
    const points = view.getInt32(start + (kind === 8 ? 36 : 40), true);
    const partsAt = start + 44;
    const pointsAt = kind === 8 ? start + 40 : partsAt + parts * 4;
    const zAt = pointsAt + points * 16 + 16;
    if (parts < 0 || points < 0 || pointsAt + points * 16 > at) {
      throw new ImportError(`Shapefile: record ${record} has counts that do not fit its length.`);
    }
    const withZ = hasZ && zAt + points * 8 <= at;
    const read = (from: number, to: number): number[][] => {
      const line = new Array<number[]>(to - from);
      for (let k = from; k < to; k++) {
        line[k - from] = xyz(
          pointsAt + k * 16,
          withZ ? view.getFloat64(zAt + k * 8, true) : undefined,
        );
      }
      return line;
    };
    if (kind === 8) {
      yield { type: 'MultiPoint', coordinates: read(0, points) };
      continue;
    }
    const lines: number[][][] = [];
    for (let p = 0; p < parts; p++) {
      const from = view.getInt32(partsAt + p * 4, true);
      const to = p + 1 < parts ? view.getInt32(partsAt + (p + 1) * 4, true) : points;
      if (from < 0 || to > points || from > to) {
        throw new ImportError(`Shapefile: record ${record} has a part outside its points.`);
      }
      lines.push(read(from, to));
    }
    if (kind === 5) yield polygons(lines);
    else {
      const [only] = lines;
      yield lines.length === 1 && only
        ? { type: 'LineString', coordinates: only }
        : { type: 'MultiLineString', coordinates: lines };
    }
  }
}

interface Field {
  name: string;
  type: string;
  at: number;
  length: number;
}

/** The attribute table: its fields, and a function that reads row `i`. */
function table(
  bytes: Uint8Array,
  encoding: string | undefined,
): (i: number) => Record<string, unknown> | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 33) return () => undefined;
  const rows = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const rowLength = view.getUint16(10, true);
  const ascii = new TextDecoder('latin1');
  const fields: Field[] = [];
  let at = 1;
  for (let f = 32; f + 32 <= headerLength && bytes[f] !== 0x0d; f += 32) {
    const raw = ascii.decode(bytes.subarray(f, f + 11));
    const end = raw.indexOf('\0');
    const length = bytes[f + 16]!;
    fields.push({
      name: (end < 0 ? raw : raw.slice(0, end)).trim(),
      type: String.fromCharCode(bytes[f + 11]!),
      at,
      length,
    });
    at += length;
  }
  // The .cpg names the encoding. Without one, UTF-8 if the text is valid
  // UTF-8, and Windows-1252 otherwise, which is what most old files are.
  let strict: TextDecoder | null = null;
  let loose: TextDecoder;
  try {
    loose = new TextDecoder(encoding ?? 'windows-1252');
  } catch {
    loose = new TextDecoder('windows-1252');
  }
  if (encoding === undefined) strict = new TextDecoder('utf-8', { fatal: true });
  const text = (from: number, to: number): string => {
    // Trim the padding first: most cells are mostly spaces.
    while (to > from && (bytes[to - 1] === 0x20 || bytes[to - 1] === 0)) to--;
    while (from < to && bytes[from] === 0x20) from++;
    if (from === to) return '';
    const cell = bytes.subarray(from, to);
    if (strict) {
      try {
        return strict.decode(cell);
      } catch {
        strict = null;
      }
    }
    return loose.decode(cell);
  };

  return (i) => {
    if (i >= rows) return undefined;
    const start = headerLength + i * rowLength;
    if (start + rowLength > bytes.length) return undefined;
    const row: Record<string, unknown> = {};
    for (const field of fields) {
      const cell = text(start + field.at, start + field.at + field.length);
      switch (field.type) {
        case 'N':
        case 'F':
        case 'O':
        case 'I': {
          const value = cell === '' ? NaN : Number(cell);
          row[field.name] = Number.isFinite(value) ? value : null;
          break;
        }
        case 'L':
          row[field.name] = /^[YyTt]/.test(cell) ? true : /^[NnFf]/.test(cell) ? false : null;
          break;
        case 'D':
          row[field.name] = /^\d{8}$/.test(cell)
            ? `${cell.slice(0, 4)}-${cell.slice(4, 6)}-${cell.slice(6)}`
            : cell || null;
          break;
        default:
          row[field.name] = cell;
      }
    }
    return row;
  };
}

/** Reads a Shapefile from its parts into the builder. */
export async function readShapefile(parts: ShapefileParts, ctx: ImportContext): Promise<void> {
  let project: Project | undefined;
  if (parts.prj) {
    const prj = readPrj(await parts.prj.text());
    project = prj.project;
    if (prj.note) ctx.note(prj.note);
  }
  const encoding = parts.cpg
    ? (await parts.cpg.text()).trim().toLowerCase() || undefined
    : undefined;
  const attributes = parts.dbf
    ? table(new Uint8Array(await parts.dbf.arrayBuffer()), encoding)
    : () => undefined;
  const view = new DataView(await parts.shp.arrayBuffer());
  let i = 0;
  const where = { at: 0 };
  for (const geometry of shapes(view, project, where)) {
    ctx.builder.add(geometry, attributes(i));
    i++;
    if ((i & 1023) === 0) {
      const wait = ctx.tick(where.at, view.byteLength);
      if (wait) await wait;
    }
  }
  if (i === 0) throw new ImportError('This Shapefile has no records.');
}
