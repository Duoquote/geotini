// Well-known binary, as bytes or as hex text: ISO WKB with its 1000, 2000
// and 3000 type offsets for Z, M and ZM, and PostGIS's EWKB with its flag
// bits and SRID. A hex file has one geometry per line.

import type { Geometry } from 'geotini';
import {
  ImportError,
  M_ONLY_NOTE,
  sridNote,
  type GeometryInfo,
  type ImportContext,
} from '../context.ts';

const NAMES = [
  '',
  'Point',
  'LineString',
  'Polygon',
  'MultiPoint',
  'MultiLineString',
  'MultiPolygon',
  'GeometryCollection',
] as const;

/** Reads geometries out of WKB bytes, one call of `next` for each. */
export class WkbReader {
  private view: DataView;
  private i = 0;
  readonly info: GeometryInfo = { mOnly: false, srid: null };

  constructor(bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get offset(): number {
    return this.i;
  }

  private need(bytes: number): void {
    if (this.i + bytes > this.view.byteLength) {
      throw new ImportError(
        `WKB: the data ends at byte ${this.view.byteLength}, in the middle of a geometry.`,
      );
    }
  }

  private u32(le: boolean): number {
    this.need(4);
    const v = this.view.getUint32(this.i, le);
    this.i += 4;
    return v;
  }

  private position(le: boolean, dims: number): number[] {
    this.need(dims * 8);
    const p = new Array<number>(dims);
    for (let k = 0; k < dims; k++) p[k] = this.view.getFloat64(this.i + k * 8, le);
    this.i += dims * 8;
    return p;
  }

  private line(le: boolean, dims: number): number[][] {
    const n = this.u32(le);
    // A count is checked against what is left before anything is made
    // from it, so a wrong one can't ask for a huge array.
    this.need(n * dims * 8);
    const line = new Array<number[]>(n);
    for (let k = 0; k < n; k++) line[k] = this.position(le, dims);
    return line;
  }

  private lines(le: boolean, dims: number): number[][][] {
    const n = this.u32(le);
    this.need(n * 4);
    const lines = new Array<number[][]>(n);
    for (let k = 0; k < n; k++) lines[k] = this.line(le, dims);
    return lines;
  }

  private members(le: boolean, depth: number): Geometry[] {
    const n = this.u32(le);
    this.need(n * 5);
    const out = new Array<Geometry>(n);
    for (let k = 0; k < n; k++) out[k] = this.geometry(depth + 1);
    return out;
  }

  private geometry(depth: number): Geometry {
    if (depth > 32) throw new ImportError('WKB: collections are nested more than 32 deep.');
    this.need(5);
    const order = this.view.getUint8(this.i++);
    if (order > 1) {
      throw new ImportError(
        `WKB: byte ${this.i - 1} is ${order}, where a byte order (0 or 1) should be.`,
      );
    }
    const le = order === 1;
    const raw = this.u32(le);
    // EWKB keeps Z, M and "an SRID follows" in the top bits. ISO adds
    // 1000, 2000 or 3000 to the type.
    let z = (raw & 0x80000000) !== 0;
    let m = (raw & 0x40000000) !== 0;
    const code = raw & 0x0fffffff;
    if ((raw & 0x20000000) !== 0) {
      const srid = this.u32(le);
      if (srid !== 4326 && srid !== 0) this.info.srid = srid;
    }
    const base = code % 1000;
    const offset = Math.floor(code / 1000);
    if (offset === 1 || offset === 3) z = true;
    if (offset === 2 || offset === 3) m = true;
    const type = offset <= 3 ? NAMES[base] : undefined;
    if (!type) throw new ImportError(`WKB: ${code} is not a geometry type this reads.`);
    if (m && !z) this.info.mOnly = true;
    const dims = 2 + (z ? 1 : 0) + (m ? 1 : 0);

    switch (type) {
      case 'Point': {
        const p = this.position(le, dims);
        // An empty point is written as NaN NaN.
        return { type, coordinates: Number.isNaN(p[0]) ? [] : p };
      }
      case 'LineString':
        return { type, coordinates: this.line(le, dims) };
      case 'Polygon':
        return { type, coordinates: this.lines(le, dims) };
      case 'MultiPoint':
        return {
          type,
          coordinates: this.members(le, depth).map(
            (g) => (g as { coordinates: number[] }).coordinates,
          ),
        };
      case 'MultiLineString':
        return {
          type,
          coordinates: this.members(le, depth).map(
            (g) => (g as { coordinates: number[][] }).coordinates,
          ),
        };
      case 'MultiPolygon':
        return {
          type,
          coordinates: this.members(le, depth).map(
            (g) => (g as { coordinates: number[][][] }).coordinates,
          ),
        };
      default:
        return { type, geometries: this.members(le, depth) };
    }
  }

  /** The next geometry, or null at the end of the bytes. */
  next(): Geometry | null {
    return this.i >= this.view.byteLength ? null : this.geometry(0);
  }
}

export function hexToBytes(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/** One geometry from WKB bytes. */
export function parseWkb(bytes: Uint8Array, info?: GeometryInfo): Geometry {
  const reader = new WkbReader(bytes);
  const geometry = reader.next();
  if (!geometry) throw new ImportError('WKB: there are no bytes.');
  if (info) {
    info.mOnly ||= reader.info.mOnly;
    info.srid ??= reader.info.srid;
  }
  return geometry;
}

export async function readWkb(blob: Blob, ctx: ImportContext): Promise<void> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const info: GeometryInfo = { mOnly: false, srid: null };
  if (bytes[0] === 0 || bytes[0] === 1) {
    // Bytes: one geometry after another.
    const reader = new WkbReader(bytes);
    for (let n = 1; ; n++) {
      const geometry = reader.next();
      if (!geometry) break;
      ctx.builder.add(geometry);
      if ((n & 255) === 0) {
        const wait = ctx.tick(reader.offset, bytes.length);
        if (wait) await wait;
      }
    }
    info.mOnly = reader.info.mOnly;
    info.srid = reader.info.srid;
  } else {
    const text = new TextDecoder().decode(bytes);
    let line = 0;
    for (const raw of text.split(/[\s,;]+/)) {
      const token = raw.replace(/^["']|["']$/g, '').replace(/^(?:0x|\\x)/i, '');
      if (token === '') continue;
      line++;
      const decoded = hexToBytes(token);
      if (!decoded) throw new ImportError(`WKB, item ${line}: this is not hex.`);
      try {
        ctx.builder.add(parseWkb(decoded, info));
      } catch (e) {
        if (e instanceof ImportError) {
          throw new ImportError(e.message.replace(/^WKB:/, `WKB, item ${line}:`));
        }
        throw e;
      }
      if ((line & 255) === 0) {
        const wait = ctx.tick(0, 0);
        if (wait) await wait;
      }
    }
  }
  if (ctx.builder.count === 0) throw new ImportError('WKB: there is nothing in this.');
  if (info.mOnly) ctx.note(M_ONLY_NOTE);
  if (info.srid !== null) ctx.note(sridNote(info.srid));
}
