// Well-known text: POINT (1 2), POLYGON ((...)) and the rest of the seven
// types, with Z, M and ZM, EMPTY, and PostGIS's SRID=4326; in front.
// A file may hold any number of geometries, one after another.

import type { Geometry } from 'geotini';
import {
  ImportError,
  M_ONLY_NOTE,
  sridNote,
  textOf,
  type GeometryInfo,
  type ImportContext,
} from '../context.ts';

const TYPES: Record<string, Geometry['type']> = {
  POINT: 'Point',
  MULTIPOINT: 'MultiPoint',
  LINESTRING: 'LineString',
  MULTILINESTRING: 'MultiLineString',
  POLYGON: 'Polygon',
  MULTIPOLYGON: 'MultiPolygon',
  GEOMETRYCOLLECTION: 'GeometryCollection',
};

const NUMBER = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;
const WORD = /[A-Za-z]+/y;

/** Reads WKT geometries out of a text, one call of `next` for each. */
export class WktReader {
  private i = 0;
  private s: string;
  readonly info: GeometryInfo = { mOnly: false, srid: null };

  constructor(text: string) {
    this.s = text;
  }

  /** How far into the text the reader is. */
  get offset(): number {
    return this.i;
  }

  private fail(what: string): never {
    const before = this.s.slice(0, this.i);
    const line = before.split('\n').length;
    const column = this.i - before.lastIndexOf('\n');
    throw new ImportError(`WKT, line ${line}, column ${column}: ${what}`);
  }

  private space(): void {
    const s = this.s;
    while (this.i < s.length && s.charCodeAt(this.i) <= 0x20) this.i++;
  }

  private word(): string {
    this.space();
    WORD.lastIndex = this.i;
    const m = WORD.exec(this.s);
    if (!m) return '';
    this.i = WORD.lastIndex;
    return m[0].toUpperCase();
  }

  /** The next word, without moving past it. */
  private peekWord(): string {
    const at = this.i;
    const word = this.word();
    this.i = at;
    return word;
  }

  private take(char: string): boolean {
    this.space();
    if (this.s[this.i] !== char) return false;
    this.i++;
    return true;
  }

  private expect(char: string): void {
    if (this.take(char)) return;
    const found = this.i < this.s.length ? `"${this.s[this.i]}"` : 'the end of the text';
    this.fail(`expected "${char}" and found ${found}.`);
  }

  private position(): number[] {
    const p: number[] = [];
    for (;;) {
      this.space();
      NUMBER.lastIndex = this.i;
      const m = NUMBER.exec(this.s);
      if (!m) break;
      this.i = NUMBER.lastIndex;
      p.push(Number(m[0]));
    }
    if (p.length < 2) this.fail('expected a position: two to four numbers.');
    if (p.length > 4) this.fail('a position has more than four numbers.');
    return p;
  }

  private empty(): boolean {
    if (this.peekWord() !== 'EMPTY') return false;
    this.word();
    return true;
  }

  private list<T>(item: () => T): T[] {
    if (this.empty()) return [];
    this.expect('(');
    const out: T[] = [];
    do out.push(item());
    while (this.take(','));
    this.expect(')');
    return out;
  }

  private line = (): number[][] => this.list(() => this.position());
  private lines = (): number[][][] => this.list(this.line);

  // MULTIPOINT (1 2, 3 4) and MULTIPOINT ((1 2), (3 4)) are both written.
  private point = (): number[] => {
    if (!this.take('(')) return this.position();
    const p = this.position();
    this.expect(')');
    return p;
  };

  private geometry(depth: number): Geometry {
    let name = this.word();
    if (name === '') this.fail('expected a geometry type, like POINT or POLYGON.');
    // Some writers glue the dimension on: POINTZ, LINESTRINGZM.
    let glued = '';
    if (!TYPES[name]) {
      const m = /^(.*?)(ZM|Z|M)$/.exec(name);
      if (m?.[1] && TYPES[m[1]]) {
        name = m[1];
        glued = m[2] ?? '';
      }
    }
    const type = TYPES[name];
    if (!type) this.fail(`${name} is not a type this reads.`);
    const dimension = glued || (/^(?:ZM|Z|M)$/.test(this.peekWord()) ? this.word() : '');
    if (dimension === 'M') this.info.mOnly = true;

    switch (type) {
      case 'Point': {
        if (this.empty()) return { type, coordinates: [] };
        this.expect('(');
        const coordinates = this.position();
        this.expect(')');
        return { type, coordinates };
      }
      case 'MultiPoint':
        return { type, coordinates: this.list(this.point) };
      case 'LineString':
        return { type, coordinates: this.line() };
      case 'MultiLineString':
      case 'Polygon':
        return { type, coordinates: this.lines() };
      case 'MultiPolygon':
        return { type, coordinates: this.list(this.lines) };
      default:
        if (depth >= 32) this.fail('GEOMETRYCOLLECTIONs are nested more than 32 deep.');
        return { type, geometries: this.list(() => this.geometry(depth + 1)) };
    }
  }

  /** The next geometry, or null at the end of the text. */
  next(): Geometry | null {
    // Between geometries: line breaks, and the quotes, commas and
    // semicolons of a list copied out of a table.
    const s = this.s;
    while (this.i < s.length && /[\s;,"']/.test(s[this.i] ?? '')) this.i++;
    if (this.i >= s.length) return null;
    const srid = /SRID\s*=\s*(\d+)\s*;/iy;
    srid.lastIndex = this.i;
    const m = srid.exec(s);
    if (m) {
      this.i = srid.lastIndex;
      if (Number(m[1]) !== 4326) this.info.srid = Number(m[1]);
    }
    return this.geometry(0);
  }
}

/** One geometry from a WKT text. Throws when the text isn't exactly one. */
export function parseWkt(text: string): Geometry {
  const reader = new WktReader(text);
  const geometry = reader.next();
  if (!geometry) throw new ImportError('WKT: the text is empty.');
  if (reader.next()) throw new ImportError('WKT: there is more than one geometry.');
  return geometry;
}

export async function readWkt(blob: Blob, ctx: ImportContext): Promise<void> {
  const text = await textOf(blob);
  const reader = new WktReader(text);
  for (let n = 1; ; n++) {
    const geometry = reader.next();
    if (!geometry) break;
    ctx.builder.add(geometry);
    if ((n & 255) === 0) {
      const wait = ctx.tick(reader.offset, text.length);
      if (wait) await wait;
    }
  }
  if (ctx.builder.count === 0) throw new ImportError('WKT: the text is empty.');
  if (reader.info.mOnly) ctx.note(M_ONLY_NOTE);
  if (reader.info.srid !== null) ctx.note(sridNote(reader.info.srid));
}
