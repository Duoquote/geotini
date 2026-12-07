// The document, the way the data worker holds it. A million features as
// GeoJSON objects take a gigabyte of small arrays; here they are a few typed
// arrays:
//
//   coords      every number of every position, feature after feature
//   start       where each feature's numbers start in coords
//   stride      numbers per position of each feature: 2, 3 or 4
//   type        the geometry type of each feature, 0 for none
//   shape       the lengths of the parts (lines, rings, polygons, members)
//   shapeStart  where each feature's lengths start in shape
//
// and each feature's properties as one JSON text in a byte buffer, parsed
// only when somebody asks for that row.
//
// A feature's row is its index here, its id in the map's tiles and its line
// in every list.

import type { Geometry } from 'geotini';
import { TYPE_NAMES, type Bounds, type ModelArrays, type Root, type TypeName } from './types.ts';

const CODE: Record<string, number> = Object.fromEntries(TYPE_NAMES.map((name, i) => [name, i + 1]));

const POINT = 1;
const MULTIPOINT = 2;
const LINESTRING = 3;
const MULTILINESTRING = 4;
const POLYGON = 5;
const MULTIPOLYGON = 6;
const COLLECTION = 7;

// A GeometryCollection inside a GeometryCollection, this many times. The
// format stops at 32; the model only has to not overflow the stack.
const MAX_DEPTH = 64;

/** What a geometry had wrong. The importers add where. */
export class ModelError extends Error {}

type Typed = Float64Array | Uint32Array | Uint8Array;

function grown<T extends Typed>(a: T, need: number): T {
  if (need <= a.length) return a;
  // Double while it is cheap, then by half, so a 2 GB buffer isn't asked
  // for to hold 1.1 GB.
  const next = Math.max(need, a.length < 1 << 24 ? a.length * 2 : Math.ceil(a.length * 1.5));
  const b = new (a.constructor as new (n: number) => T)(next);
  b.set(a);
  return b;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** One text per row, kept as UTF-8 in one buffer. A row without one reads as ''. */
export class Rows {
  // Not private: an edit builds new rows from these (data/edit.ts).
  bytes = new Uint8Array(1024);
  ends = new Uint32Array(256);
  used = 0;
  /** Rows written so far, the ones skipped over included. */
  count = 0;

  /** Sets the text of `row`. Rows are written in order, each at most once. */
  set(row: number, text: string): void {
    this.ends = grown(this.ends, row + 1);
    while (this.count < row) this.ends[this.count++] = this.used;
    // A UTF-16 unit is at most 3 bytes of UTF-8.
    this.bytes = grown(this.bytes, this.used + text.length * 3);
    this.used += encoder.encodeInto(text, this.bytes.subarray(this.used)).written;
    this.ends[this.count++] = this.used;
  }

  get(row: number): string {
    if (row >= this.count) return '';
    const from = row === 0 ? 0 : this.ends[row - 1]!;
    const to = this.ends[row]!;
    return from === to ? '' : decoder.decode(this.bytes.subarray(from, to));
  }

  /** Bytes of all texts. */
  get size(): number {
    return this.used;
  }
}

export interface Stats {
  positions: number;
  bounds: Bounds | null;
  /** Features without a geometry. */
  empty: number;
  types: Partial<Record<TypeName, number>>;
  hasZ: boolean;
  hasM: boolean;
  /** Positions that had more than four numbers. The rest were dropped. */
  trimmed: number;
}

export interface Model extends ModelArrays {
  root: Root;
  /** The properties of each feature as JSON text; '' reads as {}. */
  props: Rows;
  /** The id of each feature as JSON text, when any feature has one. */
  ids: Rows | null;
  /** The geotini string each feature was read from, when it was read from strings. */
  strings: Rows | null;
  stats: Stats;
}

/** Builds a model, one feature at a time. */
export class Builder {
  count = 0;
  private type = new Uint8Array(256);
  private stride = new Uint8Array(256);
  private start = new Uint32Array(257);
  private shapeStart = new Uint32Array(257);
  private coords = new Float64Array(2048);
  private shape = new Uint32Array(256);
  private nCoords = 0;
  private nShape = 0;
  private props = new Rows();
  private ids: Rows | null = null;
  private strings: Rows | null = null;

  private positions = 0;
  private empty = 0;
  private trimmed = 0;
  private hasZ = false;
  private hasM = false;
  private typeCount = new Float64Array(8);
  private minX = Infinity;
  private minY = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;

  /**
   * Adds a feature. `geometry` is a GeoJSON geometry or null, `properties`
   * anything JSON can hold, `id` a string or a number, `string` the geotini
   * string the geometry came from. Throws a ModelError when the geometry
   * isn't one, and then nothing was added.
   */
  add(geometry: unknown, properties?: unknown, id?: unknown, string?: string): void {
    const row = this.count;
    if (properties !== undefined && properties !== null && typeof properties !== 'object') {
      throw new ModelError('The properties are not an object.');
    }
    // The two pairs have different lengths (the offsets have one entry
    // more), so each is checked against its own.
    if (row >= this.type.length) {
      this.type = grown(this.type, row + 1);
      this.stride = grown(this.stride, row + 1);
    }
    if (row + 2 > this.start.length) {
      this.start = grown(this.start, row + 2);
      this.shapeStart = grown(this.shapeStart, row + 2);
    }
    if (geometry === null || geometry === undefined) {
      this.type[row] = 0;
      this.stride[row] = 2;
      this.empty++;
    } else {
      const code = typeCode(geometry);
      const widest = measure(geometry, code, 0);
      const stride = widest <= 2 ? 2 : widest === 3 ? 3 : 4;
      if (stride > 2) this.hasZ = true;
      if (stride > 3) this.hasM = true;
      this.type[row] = code;
      this.stride[row] = stride;
      this.typeCount[code]!++;
      this.write(geometry as AnyGeometry, code, stride, true);
    }
    if (this.nCoords > 0xffffffff) throw new ModelError('More than 4 billion numbers.');
    this.count = row + 1;
    this.start[row + 1] = this.nCoords;
    this.shapeStart[row + 1] = this.nShape;

    if (properties !== undefined && properties !== null) {
      const text = JSON.stringify(properties);
      if (text !== '{}') this.props.set(row, text);
    }
    if (typeof id === 'string' || typeof id === 'number') {
      (this.ids ??= new Rows()).set(row, JSON.stringify(id));
    }
    if (string !== undefined) (this.strings ??= new Rows()).set(row, string);
  }

  private write(g: AnyGeometry, code: number, stride: number, top: boolean): void {
    if (code === COLLECTION) {
      const members = (g as { geometries: AnyGeometry[] }).geometries;
      this.count1(members.length);
      for (const member of members) {
        const c = typeCode(member);
        this.count1(c);
        this.write(member, c, stride, false);
      }
      return;
    }
    const c = (g as { coordinates: unknown }).coordinates;
    switch (code) {
      case POINT: {
        const p = c as number[];
        const has = p.length > 0;
        if (!top) this.count1(has ? 1 : 0);
        if (has) {
          this.coords = grown(this.coords, this.nCoords + stride);
          this.position(p, stride);
        }
        return;
      }
      case MULTIPOINT:
      case LINESTRING:
        this.line(c as number[][], stride);
        return;
      case MULTILINESTRING:
      case POLYGON:
        this.lines(c as number[][][], stride);
        return;
      default: {
        const polygons = c as number[][][][];
        this.count1(polygons.length);
        for (const rings of polygons) this.lines(rings, stride);
      }
    }
  }

  private count1(n: number): void {
    this.shape = grown(this.shape, this.nShape + 1);
    this.shape[this.nShape++] = n;
  }

  private lines(lines: number[][][], stride: number): void {
    this.count1(lines.length);
    for (const line of lines) this.line(line, stride);
  }

  private line(line: number[][], stride: number): void {
    this.count1(line.length);
    this.coords = grown(this.coords, this.nCoords + line.length * stride);
    for (const p of line) this.position(p, stride);
  }

  private position(p: number[], stride: number): void {
    const c = this.coords;
    const n = this.nCoords;
    const x = p[0]!;
    const y = p[1]!;
    c[n] = x;
    c[n + 1] = y;
    if (stride > 2) {
      // A position shorter than the feature's widest is padded with NaN,
      // which no JSON number is, so reading it back can tell.
      c[n + 2] = p.length > 2 ? p[2]! : NaN;
      if (stride > 3) c[n + 3] = p.length > 3 ? p[3]! : NaN;
      if (p.length > 4) this.trimmed++;
    }
    this.nCoords = n + stride;
    this.positions++;
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }

  /** The model. The builder must not be used after this. */
  finish(root: Root): Model {
    const types: Partial<Record<TypeName, number>> = {};
    TYPE_NAMES.forEach((name, i) => {
      const n = this.typeCount[i + 1]!;
      if (n > 0) types[name] = n;
    });
    return {
      root,
      count: this.count,
      type: this.type.subarray(0, this.count),
      stride: this.stride.subarray(0, this.count),
      start: this.start.subarray(0, this.count + 1),
      coords: this.coords.subarray(0, this.nCoords),
      shapeStart: this.shapeStart.subarray(0, this.count + 1),
      shape: this.shape.subarray(0, this.nShape),
      props: this.props,
      ids: this.ids,
      strings: this.strings,
      stats: {
        positions: this.positions,
        bounds: this.positions > 0 ? [this.minX, this.minY, this.maxX, this.maxY] : null,
        empty: this.empty,
        types,
        hasZ: this.hasZ,
        hasM: this.hasM,
        trimmed: this.trimmed,
      },
    };
  }
}

type AnyGeometry = { type: string; coordinates?: unknown; geometries?: unknown };

function typeCode(g: unknown): number {
  if (typeof g !== 'object' || g === null) throw new ModelError('A geometry is not an object.');
  const type = (g as { type?: unknown }).type;
  const code = typeof type === 'string' ? CODE[type] : undefined;
  if (code === undefined) {
    throw new ModelError(
      typeof type === 'string' ? `"${type}" is not a geometry type.` : 'A geometry has no type.',
    );
  }
  return code;
}

// How deep the arrays of each type nest above a position.
const NESTING = [0, 0, 1, 1, 2, 2, 3];

/**
 * Checks a geometry all the way down, and returns the most numbers any of
 * its positions has (0 when it has no positions).
 */
function measure(g: unknown, code: number, depth: number): number {
  if (code === COLLECTION) {
    if (depth >= MAX_DEPTH) throw new ModelError('GeometryCollections are nested too deep.');
    const members = (g as { geometries?: unknown }).geometries;
    if (!Array.isArray(members)) throw new ModelError('A GeometryCollection has no geometries.');
    let widest = 0;
    for (const member of members) {
      const w = measure(member, typeCode(member), depth + 1);
      if (w > widest) widest = w;
    }
    return widest;
  }
  const c = (g as { coordinates?: unknown }).coordinates;
  if (!Array.isArray(c)) {
    throw new ModelError(`A ${TYPE_NAMES[code - 1]!} has no coordinates.`);
  }
  if (code === POINT) return c.length === 0 ? 0 : position(c);
  return nested(c, NESTING[code]!);
}

function nested(list: unknown[], levels: number): number {
  let widest = 0;
  if (levels === 1) {
    for (const p of list) {
      const w = position(p);
      if (w > widest) widest = w;
    }
    return widest;
  }
  for (const inner of list) {
    if (!Array.isArray(inner))
      throw new ModelError('The coordinates are not nested as its type needs.');
    const w = nested(inner, levels - 1);
    if (w > widest) widest = w;
  }
  return widest;
}

function position(p: unknown): number {
  if (!Array.isArray(p) || p.length < 2) {
    throw new ModelError('A position is not a list of two or more numbers.');
  }
  const n = p.length > 4 ? 4 : p.length;
  for (let i = 0; i < n; i++) {
    const v: unknown = p[i];
    // v - v is 0 for every finite number, and NaN for NaN and Infinity.
    if (typeof v !== 'number' || v - v !== 0) {
      throw new ModelError(
        `A coordinate is ${typeof v === 'number' ? String(v) : JSON.stringify(v)}, not a number.`,
      );
    }
  }
  return p.length;
}

// Reading back. One cursor into coords and one into shape, moved by the
// functions below. Nothing here is called while another read is under way.
let C: Float64Array;
let S: Uint32Array;
let ci = 0;
let si = 0;
let stride = 2;

function readPosition(): number[] {
  const x = C[ci]!;
  const y = C[ci + 1]!;
  let p: number[];
  if (stride === 2) p = [x, y];
  else {
    const z = C[ci + 2]!;
    const m = stride === 4 ? C[ci + 3]! : NaN;
    p = m === m ? [x, y, z, m] : z === z ? [x, y, z] : [x, y];
  }
  ci += stride;
  return p;
}

function readLine(): number[][] {
  const n = S[si++]!;
  const line = new Array<number[]>(n);
  for (let i = 0; i < n; i++) line[i] = readPosition();
  return line;
}

function readLines(): number[][][] {
  const n = S[si++]!;
  const lines = new Array<number[][]>(n);
  for (let i = 0; i < n; i++) lines[i] = readLine();
  return lines;
}

function read(code: number, positions: number): Geometry {
  switch (code) {
    case POINT:
      return { type: 'Point', coordinates: positions > 0 ? readPosition() : [] };
    case MULTIPOINT:
      return { type: 'MultiPoint', coordinates: readLine() };
    case LINESTRING:
      return { type: 'LineString', coordinates: readLine() };
    case MULTILINESTRING:
      return { type: 'MultiLineString', coordinates: readLines() };
    case POLYGON:
      return { type: 'Polygon', coordinates: readLines() };
    case MULTIPOLYGON: {
      const n = S[si++]!;
      const polygons = new Array<number[][][]>(n);
      for (let i = 0; i < n; i++) polygons[i] = readLines();
      return { type: 'MultiPolygon', coordinates: polygons };
    }
    default: {
      const n = S[si++]!;
      const geometries = new Array<Geometry>(n);
      for (let i = 0; i < n; i++) {
        const member = S[si++]!;
        // A Point inside a collection says whether it has a position.
        geometries[i] = read(member, member === POINT ? S[si++]! : 0);
      }
      return { type: 'GeometryCollection', geometries };
    }
  }
}

/** The geometry of a row as GeoJSON, or null when the feature has none. */
export function geometryAt(m: ModelArrays, row: number): Geometry | null {
  const code = m.type[row]!;
  if (code === 0) return null;
  C = m.coords;
  S = m.shape;
  ci = m.start[row]!;
  si = m.shapeStart[row]!;
  stride = m.stride[row]!;
  return read(code, (m.start[row + 1]! - ci) / stride);
}

/** How many positions a row has. */
export function positionsAt(m: ModelArrays, row: number): number {
  return (m.start[row + 1]! - m.start[row]!) / m.stride[row]!;
}

/** West, south, east and north of a row, or null when it has no position. */
export function boundsAt(m: ModelArrays, row: number): Bounds | null {
  const from = m.start[row]!;
  const to = m.start[row + 1]!;
  if (to === from) return null;
  const step = m.stride[row]!;
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (let i = from; i < to; i += step) {
    const x = m.coords[i]!;
    const y = m.coords[i + 1]!;
    if (x < w) w = x;
    if (x > e) e = x;
    if (y < s) s = y;
    if (y > n) n = y;
  }
  return [w, s, e, n];
}

export function typeAt(m: ModelArrays, row: number): TypeName | null {
  const code = m.type[row]!;
  return code === 0 ? null : TYPE_NAMES[code - 1]!;
}

export interface Feature {
  type: 'Feature';
  id?: string | number;
  properties: Record<string, unknown>;
  geometry: Geometry | null;
}

/** A row as a GeoJSON Feature. This is where its properties are parsed. */
export function featureAt(m: Model, row: number): Feature {
  const props = m.props.get(row);
  const feature: Feature = {
    type: 'Feature',
    properties: props === '' ? {} : (JSON.parse(props) as Record<string, unknown>),
    geometry: geometryAt(m, row),
  };
  const id = m.ids?.get(row);
  if (id) feature.id = JSON.parse(id) as string | number;
  return feature;
}

/** The whole document as GeoJSON: what its root was, with what it holds now. */
export function toGeoJson(m: Model): unknown {
  if (m.count === 1 && m.root === 'geometry') return geometryAt(m, 0);
  if (m.count === 1 && m.root === 'feature') return featureAt(m, 0);
  const features = new Array<Feature>(m.count);
  for (let i = 0; i < m.count; i++) features[i] = featureAt(m, i);
  return { type: 'FeatureCollection', features };
}

/** Copies of the typed arrays, for the tiler to keep. */
export function copyArrays(m: ModelArrays): ModelArrays {
  return {
    count: m.count,
    type: m.type.slice(),
    stride: m.stride.slice(),
    start: m.start.slice(),
    coords: m.coords.slice(),
    shapeStart: m.shapeStart.slice(),
    shape: m.shape.slice(),
  };
}

export const emptyModel = (): Model => new Builder().finish('collection');
