// GeoJSON values into the model, and GeoJSON text that is already a string.
// Reading a file piece by piece is scan.ts, a chunk of its own: it comes
// with the first file, or with the first text that isn't one JSON value.

import { ImportError } from './context.ts';
import { ModelError, type Builder } from './model.ts';
import { TYPE_NAMES, type Root } from './types.ts';

export interface JsonSink {
  /** A top-level value, or an element of a top-level object's features array. */
  item(value: unknown, inCollection: boolean): void;
  /** A top-level object that had a features array, without the array's elements. */
  envelope(value: unknown): void;
}
const n = (v: number): string => v.toLocaleString('en-US');

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const GEOMETRY = new Set<string>(TYPE_NAMES);

/** A top-level value that is a TopoJSON topology: another reader's job. */
export class Topology extends Error {
  readonly value: Record<string, unknown>;

  constructor(value: Record<string, unknown>) {
    super('TopoJSON');
    this.value = value;
  }
}

/** Puts parsed GeoJSON values into a builder, and remembers what the root was. */
export class GeoJsonSink implements JsonSink {
  private top = 0;
  private first: Root = 'collection';
  private builder: Builder;
  private note: (message: string) => void;

  constructor(builder: Builder, note: (message: string) => void) {
    this.builder = builder;
    this.note = note;
  }

  /** What the document was at its top. */
  get root(): Root {
    return this.top === 1 ? this.first : 'collection';
  }

  /** True when there were several top-level values: one feature per line. */
  get lines(): boolean {
    return this.top > 1;
  }

  /** True when no value was read at all. */
  get empty(): boolean {
    return this.top === 0;
  }

  item(value: unknown, inCollection: boolean): void {
    if (inCollection) this.feature(value);
    else {
      this.top++;
      this.value(value, 0);
    }
  }

  envelope(value: unknown): void {
    this.top++;
    this.first = 'collection';
    if (isRecord(value)) this.crs(value);
  }

  private feature(value: unknown): void {
    if (!isRecord(value)) throw this.wrong('is not an object');
    try {
      if (value.type === 'Feature') this.builder.add(value.geometry, value.properties, value.id);
      // A bare geometry where a Feature should be isn't GeoJSON, but what
      // was meant is clear.
      else if (typeof value.type === 'string' && GEOMETRY.has(value.type)) this.builder.add(value);
      else throw new ModelError(describeType(value));
    } catch (e) {
      if (e instanceof ModelError) throw this.wrong(e.message);
      throw e;
    }
  }

  private wrong(what: string): ImportError {
    const lower = what.charAt(0).toLowerCase() + what.slice(1);
    return new ImportError(`Feature ${n(this.builder.count + 1)}: ${lower}`);
  }

  private value(value: unknown, depth: number): void {
    if (Array.isArray(value)) {
      // An array of features or geometries isn't GeoJSON either, and is
      // read as a collection of them.
      if (depth > 0) throw new ImportError('This is JSON, but not a GeoJSON object.');
      this.first = 'collection';
      for (const member of value) this.value(member, depth + 1);
      return;
    }
    if (!isRecord(value)) throw new ImportError('This is JSON, but not a GeoJSON object.');
    if (value.type === 'Topology') throw new Topology(value);
    if (value.type === 'FeatureCollection') {
      if (!Array.isArray(value.features)) {
        throw new ImportError('This FeatureCollection has no features array.');
      }
      this.first = 'collection';
      this.crs(value);
      for (const f of value.features) this.feature(f);
      return;
    }
    if (value.type === 'Feature') {
      this.first = 'feature';
      this.feature(value);
      return;
    }
    if (typeof value.type === 'string' && GEOMETRY.has(value.type)) {
      this.first = 'geometry';
      try {
        this.builder.add(value);
      } catch (e) {
        if (e instanceof ModelError) throw new ImportError(e.message);
        throw e;
      }
      return;
    }
    throw new ImportError(describeType(value));
  }

  // GeoJSON from before RFC 7946 could name a coordinate system. Nothing
  // here reprojects, so say so when it isn't the one everything expects.
  private crs(root: Record<string, unknown>): void {
    const crs = root.crs;
    if (!isRecord(crs) || !isRecord(crs.properties)) return;
    const name = crs.properties.name;
    if (typeof name !== 'string' || /CRS84|EPSG:+4326$/i.test(name)) return;
    this.note(
      `The file names the coordinate system ${name}. The playground expects WGS84 longitude and latitude and doesn't reproject, so the data may be in the wrong place.`,
    );
  }
}

function describeType(value: Record<string, unknown>): string {
  return typeof value.type === 'string'
    ? `"${value.type}" is not a GeoJSON type.`
    : 'This object has no GeoJSON type.';
}

/**
 * Reads GeoJSON from text that is already a string: what was typed or
 * pasted into the box. One JSON.parse, so a mistake is reported with the
 * line and column the browser gives.
 */
export async function readGeoJsonText(text: string, sink: GeoJsonSink): Promise<Root> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    // Several values one after another are fine too: newline-delimited
    // GeoJSON. Anything else gets the first error.
    const first = new ImportError(`Not valid JSON. ${e instanceof Error ? e.message : ''}`.trim());
    try {
      // The scanner is the file reader's. If its chunk doesn't come, the
      // first error is what there is to say.
      const { Scanner } = await import('./scan.ts');
      const scanner = new Scanner(sink);
      scanner.push(new TextEncoder().encode(text));
      scanner.end();
    } catch (again) {
      // A feature that is JSON but wrong is the better thing to report.
      throw again instanceof ImportError && !again.message.startsWith('Not valid JSON')
        ? again
        : first;
    }
    if (sink.empty) throw first;
    return sink.root;
  }
  sink.item(value, false);
  return sink.root;
}
