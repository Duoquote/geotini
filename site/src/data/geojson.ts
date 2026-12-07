// Reading GeoJSON of any size.
//
// JSON.parse wants the whole text and gives back the whole tree, and for a
// 100 MB file the tree is the expensive part: several times the file in
// small objects, all alive at once. So a file is read in chunks of bytes,
// and a small scanner finds where each feature starts and ends: it follows
// strings and brackets and nothing else. The features of a chunk are then
// parsed together by JSON.parse, added to the model and dropped. Memory
// stays at one chunk's worth of objects, the loop can report how far it is,
// and it can stop when asked to.
//
// The same scanner reads newline-delimited GeoJSON and GeoJSON text
// sequences, where the features are top-level values one after another.

import { ImportError, type ImportContext } from './context.ts';
import { ModelError, type Builder } from './model.ts';
import { TYPE_NAMES, type Root } from './types.ts';

const BORING = 0;
const QUOTE = 1;
const OPEN = 2;
const CLOSE = 3;
const COLON = 4;
const COMMA = 5;
const SPACE = 6;

const CLASS = new Uint8Array(256);
CLASS[0x22] = QUOTE;
CLASS[0x7b] = CLASS[0x5b] = OPEN;
CLASS[0x7d] = CLASS[0x5d] = CLOSE;
CLASS[0x3a] = COLON;
CLASS[0x2c] = COMMA;
// Tab, line feed, carriage return, space, and the record separator that
// starts each record of a GeoJSON text sequence (RFC 8142).
for (const c of [0x09, 0x0a, 0x0d, 0x20, 0x1e]) CLASS[c] = SPACE;

// "features", as the bytes between the quotes.
const FEATURES = [0x66, 0x65, 0x61, 0x74, 0x75, 0x72, 0x65, 0x73];

const utf8 = new TextDecoder();

export interface JsonSink {
  /** A top-level value, or an element of a top-level object's features array. */
  item(value: unknown, inCollection: boolean): void;
  /** A top-level object that had a features array, without the array's elements. */
  envelope(value: unknown): void;
}

const n = (v: number): string => v.toLocaleString('en-US');

function parseError(e: unknown, at: number, item: number): ImportError {
  let message = e instanceof Error ? e.message : String(e);
  // V8 says where in the text it was given. That text is a piece of the
  // file, so the position is added to where the piece starts.
  const m = /^(.*?) in JSON at position (\d+)/.exec(message);
  if (m) {
    message = m[1] ?? message;
    at += Number(m[2]);
  }
  return new ImportError(`Not valid JSON near byte ${n(at)}, in item ${n(item)}: ${message}.`);
}

/** Finds the items in JSON given piece by piece, and parses them. */
export class Scanner {
  private depth = 0;
  private inString = false;
  private escaped = false;
  // Items are the values at this depth: 0 for top-level values, 2 for the
  // elements of a features array.
  private itemDepth = 0;
  private itemStart = -1;
  private scalar = false;
  private rootObject = false;
  private opened = false;
  private suffix = false;
  private capturing = false;
  private keyLength = 0;
  private key = new Uint8Array(8);
  private keyMatch = false;
  private keyIsFeatures = false;
  private prefix = '';

  // The pieces still needed, and the offset in the input of each one.
  private segments: Uint8Array[] = [];
  private bases: number[] = [];
  private offset = 0;
  // Start, end and kind of each item finished in the piece being scanned.
  private items: number[] = [];
  /** Items handed to the sink so far. */
  seen = 0;
  private sink: JsonSink;

  constructor(sink: JsonSink) {
    this.sink = sink;
  }

  /** Scans the next piece of the input. The piece is changed and kept. */
  push(segment: Uint8Array): void {
    const base = this.offset;
    this.segments.push(segment);
    this.bases.push(base);
    this.offset += segment.length;

    let { depth, inString, escaped, itemDepth, itemStart, scalar } = this;
    const items = this.items;
    const length = segment.length;
    for (let i = 0; i < length; i++) {
      const c = segment[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (c === 0x5c) escaped = true;
        else if (c === 0x22) {
          inString = false;
          if (this.capturing) {
            this.capturing = false;
            this.keyMatch = this.keyLength === 8 && FEATURES.every((b, k) => this.key[k] === b);
          } else if (scalar && depth === itemDepth) {
            items.push(itemStart, base + i + 1, itemDepth);
            itemStart = -1;
            scalar = false;
          }
        } else if (this.capturing) {
          if (this.keyLength < 8) this.key[this.keyLength] = c;
          this.keyLength++;
        }
        continue;
      }
      const kind = CLASS[c]!;
      if (kind === BORING) {
        if (depth === itemDepth && itemStart < 0) {
          itemStart = base + i;
          scalar = true;
        }
        continue;
      }
      if (scalar && depth === itemDepth) {
        // A number or a word ends at whatever comes after it.
        items.push(itemStart, base + i, itemDepth);
        itemStart = -1;
        scalar = false;
      }
      switch (kind) {
        case QUOTE:
          inString = true;
          if (depth === itemDepth) {
            itemStart = base + i;
            scalar = true;
          } else if (depth === 1 && this.rootObject && !this.opened) {
            this.capturing = true;
            this.keyLength = 0;
          }
          break;
        case OPEN:
          if (depth === itemDepth) {
            itemStart = base + i;
            if (itemDepth === 0) {
              this.rootObject = c === 0x7b;
              this.opened = false;
              this.keyMatch = false;
              this.keyIsFeatures = false;
            }
            depth++;
          } else if (
            depth === 1 &&
            c === 0x5b &&
            this.keyIsFeatures &&
            this.rootObject &&
            !this.opened
          ) {
            // The features array of the top-level object. From here on its
            // elements are the items, and what came before is kept to be
            // parsed with what comes after.
            this.prefix = utf8.decode(this.bytes(itemStart, base + i + 1));
            this.opened = true;
            itemDepth = 2;
            depth = 2;
            itemStart = -1;
          } else depth++;
          break;
        case CLOSE:
          if (depth === itemDepth) {
            if (itemDepth !== 2 || c !== 0x5d) {
              throw new ImportError(
                `Not valid JSON: a ${String.fromCharCode(c)} at byte ${n(base + i)} closes nothing.`,
              );
            }
            depth = 1;
            itemDepth = 0;
            itemStart = base + i;
            this.suffix = true;
          } else {
            depth--;
            if (depth === itemDepth) {
              if (this.suffix) {
                this.suffix = false;
                this.flush(segment, base);
                const text = this.prefix + utf8.decode(this.bytes(itemStart, base + i + 1));
                this.prefix = '';
                let value: unknown;
                try {
                  value = JSON.parse(text);
                } catch (e) {
                  throw parseError(e, itemStart, this.seen);
                }
                this.sink.envelope(value);
              } else items.push(itemStart, base + i + 1, itemDepth);
              itemStart = -1;
            }
          }
          break;
        case COLON:
          if (depth === 1) {
            this.keyIsFeatures = this.keyMatch;
            this.keyMatch = false;
          }
          break;
        case COMMA:
          if (depth === 1) this.keyIsFeatures = false;
          break;
        default:
      }
    }
    this.depth = depth;
    this.inString = inString;
    this.escaped = escaped;
    this.itemDepth = itemDepth;
    this.itemStart = itemStart;
    this.scalar = scalar;

    this.flush(segment, base);
    // Keep the pieces the unfinished item is in, and no others.
    const keep = itemStart < 0 ? this.offset : itemStart;
    while (this.segments.length > 0 && this.bases[0]! + this.segments[0]!.length <= keep) {
      this.segments.shift();
      this.bases.shift();
    }
  }

  /** The input is over. Throws when it stopped in the middle of something. */
  end(): void {
    if (this.scalar && !this.inString && this.depth === 0 && this.itemStart >= 0) {
      this.items.push(this.itemStart, this.offset, 0);
      const last = this.segments[this.segments.length - 1];
      if (last) this.flush(last, this.offset - last.length);
    } else if (this.depth !== 0 || this.inString) {
      throw new ImportError(
        `Not valid JSON: the text ends in the middle of ${this.inString ? 'a string' : 'a value'}, at byte ${n(this.offset)}. The file may be cut off.`,
      );
    }
    this.segments = [];
    this.bases = [];
  }

  /** The bytes from `from` to `to`, which may be in several pieces. */
  private bytes(from: number, to: number): Uint8Array {
    const parts: Uint8Array[] = [];
    for (let k = 0; k < this.segments.length; k++) {
      const segment = this.segments[k]!;
      const base = this.bases[k]!;
      const a = Math.max(from, base);
      const b = Math.min(to, base + segment.length);
      if (a < b) parts.push(segment.subarray(a - base, b - base));
    }
    if (parts.length === 1) return parts[0]!;
    const all = new Uint8Array(to - from);
    let at = 0;
    for (const part of parts) {
      all.set(part, at);
      at += part.length;
    }
    return all;
  }

  /** Parses the items finished so far and hands them to the sink. */
  private flush(segment: Uint8Array, base: number): void {
    const items = this.items;
    let i = 0;
    while (i < items.length) {
      const start = items[i]!;
      if (start < base) {
        // It began in an earlier piece.
        this.one(this.bytes(start, items[i + 1]!), start, items[i + 2] === 2);
        i += 3;
        continue;
      }
      // The items that follow each other in this piece are parsed as one
      // array. What is between two of them (a comma, a line break, a
      // record separator) becomes a comma.
      let j = i + 3;
      while (j < items.length && items[j]! > items[j - 2]! && items[j + 2] === items[i + 2]) {
        segment.fill(0x20, items[j - 2]! - base, items[j]! - base);
        segment[items[j - 2]! - base] = 0x2c;
        j += 3;
      }
      const end = items[j - 2]!;
      const inCollection = items[i + 2] === 2;
      const piece = segment.subarray(start - base, end - base);
      if (j - i === 3) this.one(piece, start, inCollection);
      else {
        let values: unknown[] | undefined;
        try {
          values = JSON.parse(`[${utf8.decode(piece)}]`) as unknown[];
        } catch {
          // One of them isn't JSON. Parse them one by one to say which.
        }
        if (values?.length === (j - i) / 3) {
          for (const value of values) {
            this.seen++;
            this.sink.item(value, inCollection);
          }
        } else {
          for (let k = i; k < j; k += 3) {
            this.one(
              segment.subarray(items[k]! - base, items[k + 1]! - base),
              items[k]!,
              inCollection,
            );
          }
        }
      }
      i = j;
    }
    items.length = 0;
  }

  private one(bytes: Uint8Array, at: number, inCollection: boolean): void {
    let value: unknown;
    try {
      value = JSON.parse(utf8.decode(bytes));
    } catch (e) {
      throw parseError(e, at, this.seen + 1);
    }
    this.seen++;
    this.sink.item(value, inCollection);
  }
}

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

// Big enough that the reads and the parses are few, small enough that one
// chunk's objects are a few tens of megabytes.
const CHUNK = 8 << 20;

/** Reads GeoJSON from a file or a blob. Returns what the root was. */
export async function readGeoJson(
  blob: Blob,
  ctx: ImportContext,
  sink = new GeoJsonSink(ctx.builder, ctx.note),
): Promise<Root> {
  if (ctx.whole) {
    let value: unknown;
    try {
      value = JSON.parse(await blob.text());
    } catch (e) {
      throw new ImportError(`Not valid JSON. ${e instanceof Error ? e.message : ''}`.trim());
    }
    sink.item(value, false);
    return sink.root;
  }
  const scanner = new Scanner(sink);
  for (let at = 0; at < blob.size; at += CHUNK) {
    let chunk = new Uint8Array(await blob.slice(at, at + CHUNK).arrayBuffer());
    // A byte order mark isn't JSON.
    if (at === 0 && chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) {
      chunk = chunk.subarray(3);
    }
    scanner.push(chunk);
    const wait = ctx.tick(Math.min(blob.size, at + CHUNK), blob.size);
    if (wait) await wait;
  }
  scanner.end();
  if (sink.empty) throw new ImportError('There is no JSON value in this.');
  return sink.root;
}

/**
 * Reads GeoJSON from text that is already a string: what was typed or
 * pasted into the box. One JSON.parse, so a mistake is reported with the
 * line and column the browser gives.
 */
export function readGeoJsonText(text: string, sink: GeoJsonSink): Root {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    // Several values one after another are fine too: newline-delimited
    // GeoJSON. Anything else gets the first error.
    const first = new ImportError(`Not valid JSON. ${e instanceof Error ? e.message : ''}`.trim());
    try {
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
