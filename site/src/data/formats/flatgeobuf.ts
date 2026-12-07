// FlatGeobuf: a header, an optional spatial index, then the features, each
// a FlatBuffers table with its size in front. The official package reads
// it through a generated FlatBuffers runtime; the format needs so little of
// one that reading the tables by hand is shorter, and the features can be
// read a chunk of the file at a time.
//
// The layout is from the format's schema, header.fbs and feature.fbs in
// https://github.com/flatgeobuf/flatgeobuf.

import type { Geometry } from 'geotini';
import { EXPECTS_WGS84, ImportError, M_ONLY_NOTE, type ImportContext } from '../context.ts';
import { ModelError } from '../model.ts';

const utf8 = new TextDecoder();

// FlatBuffers, as much as is needed: a table starts with the distance back
// to its vtable, and the vtable has the offset of each field in the table,
// or 0 when the field isn't there.
class Table {
  readonly v: DataView;
  readonly at: number;

  constructor(v: DataView, at: number) {
    this.v = v;
    this.at = at;
  }

  static root(v: DataView, at: number): Table {
    return new Table(v, at + v.getUint32(at, true));
  }

  /** Where field `i` is, or 0. */
  field(i: number): number {
    const vtable = this.at - this.v.getInt32(this.at, true);
    const slot = 4 + i * 2;
    if (slot >= this.v.getUint16(vtable, true)) return 0;
    const offset = this.v.getUint16(vtable + slot, true);
    return offset === 0 ? 0 : this.at + offset;
  }

  u8(i: number, otherwise = 0): number {
    const at = this.field(i);
    return at ? this.v.getUint8(at) : otherwise;
  }

  u16(i: number, otherwise = 0): number {
    const at = this.field(i);
    return at ? this.v.getUint16(at, true) : otherwise;
  }

  i32(i: number, otherwise = 0): number {
    const at = this.field(i);
    return at ? this.v.getInt32(at, true) : otherwise;
  }

  u64(i: number): number {
    const at = this.field(i);
    return at ? Number(this.v.getBigUint64(at, true)) : 0;
  }

  /** The start and the length of a vector, or null. */
  vector(i: number): [start: number, length: number] | null {
    const at = this.field(i);
    if (!at) return null;
    const vector = at + this.v.getUint32(at, true);
    return [vector + 4, this.v.getUint32(vector, true)];
  }

  string(i: number): string | undefined {
    const found = this.vector(i);
    if (!found) return undefined;
    return utf8.decode(new Uint8Array(this.v.buffer, this.v.byteOffset + found[0], found[1]));
  }

  table(i: number): Table | null {
    const at = this.field(i);
    return at ? Table.root(this.v, at) : null;
  }

  /** The tables of a vector of tables. */
  tables(i: number): Table[] {
    const found = this.vector(i);
    if (!found) return [];
    const out: Table[] = [];
    for (let k = 0; k < found[1]; k++) out.push(Table.root(this.v, found[0] + k * 4));
    return out;
  }
}

const TYPES = [
  null,
  'Point',
  'LineString',
  'Polygon',
  'MultiPoint',
  'MultiLineString',
  'MultiPolygon',
  'GeometryCollection',
] as const;

/** A Geometry table as GeoJSON. `type` is the header's, or 0 to use the table's own. */
function geometryOf(g: Table, type: number, depth = 0): Geometry | null {
  const own = type || g.u8(6);
  const name = TYPES[own];
  if (!name) {
    throw new ImportError(
      own === 0
        ? 'FlatGeobuf: a geometry has no type.'
        : `FlatGeobuf: geometry type ${own} (a curve or a surface) is not one this reads.`,
    );
  }
  const v = g.v;
  const xy = g.vector(1);
  const z = g.vector(2);
  const m = g.vector(3);
  const ends = g.vector(0);
  const position = (k: number): number[] => {
    const p = [v.getFloat64(xy![0] + k * 16, true), v.getFloat64(xy![0] + k * 16 + 8, true)];
    if (z) p.push(v.getFloat64(z[0] + k * 8, true));
    if (m) {
      p.push(v.getFloat64(m[0] + k * 8, true));
    }
    return p;
  };
  const total = xy ? xy[1] / 2 : 0;
  const line = (from: number, to: number): number[][] => {
    const out = new Array<number[]>(to - from);
    for (let k = from; k < to; k++) out[k - from] = position(k);
    return out;
  };
  // `ends` has where each line or ring ends, counted in positions. Without
  // it there is one.
  const lines = (): number[][][] => {
    if (!ends || ends[1] === 0) return total > 0 ? [line(0, total)] : [];
    const out: number[][][] = [];
    let from = 0;
    for (let k = 0; k < ends[1]; k++) {
      const to = Math.min(total, v.getUint32(ends[0] + k * 4, true));
      out.push(line(from, Math.max(from, to)));
      from = to;
    }
    return out;
  };
  switch (name) {
    case 'Point':
      return { type: name, coordinates: total > 0 ? position(0) : [] };
    case 'MultiPoint':
    case 'LineString':
      return { type: name, coordinates: line(0, total) };
    case 'MultiLineString':
    case 'Polygon':
      return { type: name, coordinates: lines() };
    case 'MultiPolygon': {
      // Each polygon is a part with rings of its own. A writer may also
      // put a single polygon right here.
      const parts = g.tables(7);
      if (parts.length === 0) return { type: name, coordinates: total > 0 ? [lines()] : [] };
      return {
        type: name,
        coordinates: parts.map(
          (part) => (geometryOf(part, 3) as { coordinates: number[][][] }).coordinates,
        ),
      };
    }
    default: {
      if (depth >= 32) throw new ImportError('FlatGeobuf: collections are nested too deep.');
      const geometries = g
        .tables(7)
        .map((part) => geometryOf(part, 0, depth + 1))
        .filter((part): part is Geometry => part !== null);
      return { type: name, geometries };
    }
  }
}

interface Column {
  name: string;
  type: number;
}

/** The properties of a feature: column index, then the value, over and over. */
function propertiesOf(
  v: DataView,
  start: number,
  length: number,
  columns: Column[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let at = start;
  const end = start + length;
  while (at + 2 <= end) {
    const column = columns[v.getUint16(at, true)];
    at += 2;
    if (!column)
      throw new ImportError('FlatGeobuf: a property names a column that is not in the header.');
    let value: unknown;
    switch (column.type) {
      case 0:
        value = v.getInt8(at);
        at += 1;
        break;
      case 1:
        value = v.getUint8(at);
        at += 1;
        break;
      case 2:
        value = v.getUint8(at) !== 0;
        at += 1;
        break;
      case 3:
        value = v.getInt16(at, true);
        at += 2;
        break;
      case 4:
        value = v.getUint16(at, true);
        at += 2;
        break;
      case 5:
        value = v.getInt32(at, true);
        at += 4;
        break;
      case 6:
        value = v.getUint32(at, true);
        at += 4;
        break;
      case 7:
      case 8: {
        // A 64-bit integer is a number when a number can hold it exactly.
        const big = column.type === 7 ? v.getBigInt64(at, true) : v.getBigUint64(at, true);
        value = Number.isSafeInteger(Number(big)) ? Number(big) : big.toString();
        at += 8;
        break;
      }
      case 9:
        value = v.getFloat32(at, true);
        at += 4;
        break;
      case 10:
        value = v.getFloat64(at, true);
        at += 8;
        break;
      case 11:
      case 12:
      case 13:
      case 14: {
        const size = v.getUint32(at, true);
        at += 4;
        const bytes = new Uint8Array(v.buffer, v.byteOffset + at, size);
        at += size;
        // Binary has no place in JSON. Its size is the most that can be said.
        if (column.type === 14) value = `${size} bytes`;
        else {
          const text = utf8.decode(bytes);
          value = text;
          if (column.type === 12) {
            try {
              value = JSON.parse(text) as unknown;
            } catch {
              // Not JSON after all: the text will do.
            }
          }
        }
        break;
      }
      default:
        throw new ImportError(`FlatGeobuf: column type ${column.type} is not one this reads.`);
    }
    out[column.name] = value;
  }
  return out;
}

const columnsOf = (t: Table, field: number): Column[] =>
  t.tables(field).map((c) => ({ name: c.string(0) ?? '', type: c.u8(1) }));

// Bytes of the packed R-tree between the header and the features.
function indexSize(features: number, nodeSize: number): number {
  if (features === 0 || nodeSize === 0) return 0;
  const size = Math.min(Math.max(nodeSize, 2), 65535);
  let n = features;
  let nodes = n;
  do {
    n = Math.ceil(n / size);
    nodes += n;
  } while (n !== 1);
  return nodes * 40;
}

const CHUNK = 8 << 20;

export async function readFlatGeobuf(blob: Blob, ctx: ImportContext): Promise<void> {
  const start = new DataView(await blob.slice(0, 12).arrayBuffer());
  if (
    start.byteLength < 12 ||
    start.getUint8(0) !== 0x66 ||
    start.getUint8(1) !== 0x67 ||
    start.getUint8(2) !== 0x62
  ) {
    throw new ImportError('This is not a FlatGeobuf file: it does not start with "fgb".');
  }
  const headerSize = start.getUint32(8, true);
  if (headerSize < 8 || 12 + headerSize > blob.size) {
    throw new ImportError(
      'FlatGeobuf: the header is longer than the file. The file may be cut off.',
    );
  }
  const header = Table.root(new DataView(await blob.slice(12, 12 + headerSize).arrayBuffer()), 0);
  const headerType = header.u8(2);
  const columns = columnsOf(header, 7);
  const featuresCount = header.u64(8);
  if (header.u8(4) !== 0 && header.u8(3) === 0) ctx.note(M_ONLY_NOTE);
  const crs = header.table(10);
  if (crs) {
    const code = crs.i32(1);
    const org = crs.string(0) ?? 'EPSG';
    if (code !== 0 && code !== 4326 && !(org === 'OGC' && code === 84)) {
      ctx.note(`The file says its coordinates are in ${org}:${code}. ${EXPECTS_WGS84}`);
    }
  }

  let at = 12 + headerSize + indexSize(featuresCount, header.u16(9, 16));
  let n = 0;
  while (at < blob.size) {
    // Read a chunk, or as much as the feature at its start needs.
    let bytes = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
    if (bytes.length < 4) break;
    let view = new DataView(bytes.buffer);
    const first = view.getUint32(0, true);
    if (4 + first > bytes.length) {
      if (at + 4 + first > blob.size) {
        throw new ImportError(
          `FlatGeobuf: feature ${n + 1} is longer than what is left of the file. The file may be cut off.`,
        );
      }
      bytes = new Uint8Array(await blob.slice(at, at + 4 + first).arrayBuffer());
      view = new DataView(bytes.buffer);
    }
    let offset = 0;
    while (offset + 4 <= bytes.length) {
      const size = view.getUint32(offset, true);
      if (offset + 4 + size > bytes.length) break;
      n++;
      try {
        const feature = Table.root(view, offset + 4);
        const g = feature.table(0);
        const properties = feature.vector(1);
        // A feature can bring columns of its own, when the header has none.
        const own = columns.length > 0 ? columns : columnsOf(feature, 2);
        ctx.builder.add(
          g ? geometryOf(g, headerType) : null,
          properties ? propertiesOf(view, properties[0], properties[1], own) : undefined,
        );
      } catch (e) {
        if (e instanceof ModelError)
          throw new ImportError(`FlatGeobuf, feature ${n}: ${e.message}`);
        if (e instanceof RangeError) {
          throw new ImportError(
            `FlatGeobuf: feature ${n} points outside itself. The file is damaged.`,
          );
        }
        throw e;
      }
      offset += 4 + size;
    }
    if (offset === 0) break;
    at += offset;
    const wait = ctx.tick(at, blob.size);
    if (wait) await wait;
  }
  if (n === 0 && featuresCount > 0) {
    throw new ImportError('FlatGeobuf: the header promises features and there are none after it.');
  }
}
