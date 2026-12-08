// One string for the whole document: what the geotini tab shows first. A
// document is a list of features, and a geotini string holds one geometry,
// so the features are put into one:
//
//   one feature with a geometry    that geometry, as it is
//   only points                    a MultiPoint
//   only lines                     a MultiLineString
//   only polygons                  a MultiPolygon
//   anything else                  a GeometryCollection of the geometries
//
// A MultiPoint, MultiLineString or MultiPolygon among its own kind gives
// its parts, so the result is one level deep. A collection's members stay
// as they are, also a collection inside it. Features without a geometry
// are left out.
//
// Two things the format has no way to hold decide the rest (SPEC.md
// sections 4 and 16). A MultiPoint's points are positions, so a Point with
// no position has no place in one: such points go into a collection. And
// every position of a string has the same number of values, in a
// collection too, so features with and without Z have no string together.
//
// The data worker loads this when the page first shows a document that way.

import type { Geometry } from 'geotini';
import type { Host } from './host.ts';
import { geometryAt, typeAt, type Model } from './model.ts';
import { Gzip, OWN, TEXT_LIMIT, stringAt, type Writing } from './text.ts';
import { type ModelArrays, type Request, type TypeName, type Whole } from './types.ts';

// The same two numbers host.ts has: a document up to this size is written
// before its answer goes back, and a bigger one a slice at a time.
const SYNC_POSITIONS = 30_000;
const SLICE_MS = 30;

/** A string longer than a box takes is shown by this much of its start. */
export const WHOLE_START = 20_000;

// How far a big document's string is said to be when its features are
// collected and the encoder is about to be called. For the 100 MB file of
// scripts/gen.mjs collecting took 0.19 s and encoding 0.34 s, and 1.55 s
// with the size encoder, so the call is the larger part. Nothing can be
// said while it runs.
const COLLECTED = 0.4;

const INTO = ['MultiPoint', 'MultiLineString', 'MultiPolygon', 'GeometryCollection'] as const;

/** How the features of a document become one geometry. */
export interface Plan {
  /** The type of that geometry. Null when no feature has a geometry. */
  type: TypeName | null;
  /** How many features have a geometry. */
  members: number;
  /**
   * True when each geometry goes in as it is: as the member of a
   * collection, or as the only one there is. False when its parts go into
   * a MultiPoint, a MultiLineString or a MultiPolygon.
   */
  asIs: boolean;
}

export function plan(m: ModelArrays): Plan {
  let members = 0;
  let first = -1;
  // 1 for points, 2 for lines, 3 for polygons, 4 for a mix or a collection.
  let family = 0;
  for (let row = 0; row < m.count; row++) {
    const code = m.type[row]!;
    if (code === 0) continue;
    if (members++ === 0) first = row;
    // The codes are 1 Point, 2 MultiPoint, 3 LineString and so on to 7.
    let f = code === 7 ? 4 : (code + 1) >> 1;
    // A Point with no position: only a collection holds it.
    if (code === 1 && m.start[row + 1] === m.start[row]) f = 4;
    family = family === 0 || family === f ? f : 4;
  }
  if (members === 0) return { type: null, members, asIs: true };
  if (members === 1) return { type: typeAt(m, first), members, asIs: true };
  return { type: INTO[family - 1]!, members, asIs: family === 4 };
}

/**
 * Why the document's positions can't be in one string: the first two that
 * have different numbers of values. Null when all have the same.
 */
export function mismatch(m: ModelArrays): string | null {
  const c = m.coords;
  let size = 0;
  let at = -1;
  for (let row = 0; row < m.count; row++) {
    if (m.type[row] === 0) continue;
    const stride = m.stride[row]!;
    // A feature of two numbers a position has only such positions. A wider
    // one can have shorter ones in it, padded with NaN (model.ts).
    const to = stride === 2 ? Math.min(m.start[row]! + 2, m.start[row + 1]!) : m.start[row + 1]!;
    for (let i = m.start[row]!; i < to; i += stride) {
      const z = stride > 2 ? c[i + 2]! : NaN;
      const w = stride > 3 ? c[i + 3]! : NaN;
      const n = w === w ? 4 : z === z ? 3 : 2;
      if (size === 0) {
        size = n;
        at = row;
      } else if (n !== size) {
        return `${
          at === row
            ? `Feature ${row + 1} has positions of ${size} numbers and of ${n}.`
            : `Feature ${at + 1} has ${size} numbers in each position and feature ${row + 1} has ${n}.`
        } A geotini string has the same number in every position, so this document has no single string.`;
      }
    }
  }
  return null;
}

/** Adds a geometry to the parts of the one being made. */
function put(parts: unknown[], g: Geometry, asIs: boolean): void {
  if (asIs || g.type === 'GeometryCollection') parts.push(g);
  else if (g.type === 'Point' || g.type === 'LineString' || g.type === 'Polygon') {
    parts.push(g.coordinates);
  } else for (const part of g.coordinates) parts.push(part);
}

function made(p: Plan, parts: unknown[]): Geometry {
  if (p.members === 1) return parts[0] as Geometry;
  return (
    p.asIs
      ? { type: 'GeometryCollection', geometries: parts }
      : { type: p.type, coordinates: parts }
  ) as Geometry;
}

/** The GeoJSON text around the parts of the geometry: before them and after them. */
function around(p: Plan): [string, string] {
  if (p.members === 1) return ['', ''];
  return p.asIs
    ? ['{"type":"GeometryCollection","geometries":[', ']}']
    : [`{"type":"${p.type}","coordinates":[`, ']}'];
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** The one string of a document as the worker keeps it. */
export interface One {
  /** What the page is told. */
  told: Whole;
  /** All of the string. Null when there is none. */
  string: string | null;
  /** The geometry as GeoJSON text, while it waits for gzip. */
  json?: string;
}

function none(stamp: number, text: string): One {
  return { told: { ok: false, stamp, message: text }, string: null };
}

const EMPTY = 'No feature of this document has a geometry, so there is nothing to write.';

const refusal = (e: unknown): string =>
  `The encoder refuses this document as one geometry at these options. It says: ${message(e)}.`;

/** The start of a string that is longer than a box takes, or all of a shorter one. */
const shown = (s: string): string => (s.length > TEXT_LIMIT ? s.slice(0, WHOLE_START) : s);

/**
 * The one string of a small document, with its sizes, all in one go. The
 * two sizes through gzip follow (`zip`).
 */
export function combine(m: Model, w: Writing, stamp: number): One {
  const p = plan(m);
  if (!p.type) return none(stamp, EMPTY);
  const differ = mismatch(m);
  if (differ) return none(stamp, differ);
  const parts: unknown[] = [];
  for (let row = 0; row < m.count; row++) {
    const g = geometryAt(m, row);
    if (g) put(parts, g, p.asIs);
  }
  let string: string;
  try {
    string = w.codec.encode(made(p, parts), w.encode);
  } catch (e) {
    return none(stamp, refusal(e));
  }
  // The same geometry as GeoJSON, with the numbers the string holds.
  const json = JSON.stringify(w.codec.decode(string, OWN));
  return {
    told: {
      ok: true,
      stamp,
      type: p.type,
      members: p.members,
      chars: string.length,
      text: shown(string),
      bytes: w.codec.toValue(string, OWN).length,
      jsonChars: json.length,
      gzip: null,
    },
    string,
    json,
  };
}

const zips = (): boolean => typeof CompressionStream === 'function';

/** A text through gzip, in pieces of half a megabyte: how many bytes come out. */
async function zipped(text: string): Promise<number> {
  const zip = new Gzip();
  for (let i = 0; i < text.length; i += 1 << 19) await zip.write(text.slice(i, i + (1 << 19)));
  // A line end after it, as a list of strings has after each.
  await zip.write('\n');
  return zip.close();
}

/** Whether the page shows this document as one string, as far as the worker is told. */
const wanted = (h: Host): boolean => h.model.count > 1 && h.model.stats.positions <= h.whole;

/**
 * For host.ts, once this chunk is there: a small document has its one
 * string in the answer that brings the document.
 */
function join(h: Host): void {
  if (wanted(h) && h.model.stats.positions <= SYNC_POSITIONS) {
    h.one = combine(h.model, h.writing, h.stamp);
  }
}

/**
 * The one string of a big document, a slice at a time: the features are
 * collected, the string is written, and its sizes are counted. Writing it
 * is one call of the encoder, which nothing can look into: the worker
 * answers nobody for that long, and the page stays free.
 */
async function slow(h: Host, stale: () => boolean): Promise<void> {
  const { model: m, stamp } = h;
  const w = h.writing;
  const { codec } = w;
  const progress = (done: number): void => h.post({ t: 'wholing', stamp, done });
  const finish = (one: One): void => {
    h.one = one;
    h.post({ t: 'whole', whole: one.told });
  };
  progress(0);
  const p = plan(m);
  const { type } = p;
  const differ = type ? mismatch(m) : EMPTY;
  if (!type || differ) {
    finish(none(stamp, differ ?? EMPTY));
    return;
  }

  let last = performance.now();
  // True when the document is another one by now, or isn't shown this way.
  const paused = async (done: number): Promise<boolean> => {
    if (performance.now() - last < SLICE_MS) return false;
    progress(done);
    await h.pause();
    last = performance.now();
    return stale();
  };

  // In a function of its own, so that the arrays of every position are let
  // go once the string is written. Null when the work was given up.
  const write = async (): Promise<string | One | null> => {
    const parts: unknown[] = [];
    for (let row = 0; row < m.count; row++) {
      const g = geometryAt(m, row);
      if (g) put(parts, g, p.asIs);
      if ((row & 255) === 255 && (await paused((COLLECTED * row) / m.count))) return null;
    }
    progress(COLLECTED);
    await h.pause();
    if (stale()) return null;
    try {
      return codec.encode(made(p, parts), w.encode);
    } catch (e) {
      return none(stamp, refusal(e));
    }
  };
  const string = await write();
  if (string === null) return;
  if (typeof string !== 'string') {
    finish(string);
    return;
  }
  const told: Whole & { ok: true } = {
    ok: true,
    stamp,
    type,
    members: p.members,
    chars: string.length,
    text: shown(string),
    bytes: null,
    jsonChars: null,
    gzip: null,
  };
  // The string is there: the page shows it while its sizes are counted,
  // and what is said from here on is how far that count is.
  finish({ told, string });
  progress(0);
  await h.pause();
  if (stale()) return;
  const bytes = codec.toValue(string, OWN).length;

  // The GeoJSON of the geometry is never one text here: it would be 60 MB
  // for the 100 MB file. Each feature's part of it is written from the
  // feature's own string at the options, which holds the same numbers as
  // the one string does: rounding is by coordinate, whatever is around it.
  const own: Writing = { ...w, mode: 'options' };
  const zip = zips() ? { strings: zipped(string), json: new Gzip() } : null;
  const [before, after] = around(p);
  let jsonChars = before.length + after.length;
  let pending = before;
  let first = true;
  const piece: unknown[] = [];
  for (let row = 0; row < m.count; row++) {
    const s = stringAt(m, own, row);
    if (s !== null) {
      piece.length = 0;
      put(piece, codec.decode(s, OWN), p.asIs);
      for (const part of piece) {
        const text = JSON.stringify(part);
        jsonChars += text.length + (first ? 0 : 1);
        if (zip) pending += first ? text : `,${text}`;
        first = false;
      }
    }
    if (zip && pending.length > 1 << 19) {
      await zip.json.write(pending);
      pending = '';
      if (stale()) return;
    }
    if ((row & 255) === 255 && (await paused(row / m.count))) return;
  }
  let gzip: { strings: number; json: number } | null = null;
  if (zip) {
    await zip.json.write(`${pending}${after}\n`);
    gzip = { strings: await zip.strings, json: await zip.json.close() };
  }
  if (stale()) return;
  finish({ told: { ...told, bytes, jsonChars, gzip }, string });
}

/**
 * Writes the one string of the document as it is now, if the page shows
 * it that way and it isn't written yet, and tells the page. Then the two
 * sizes through gzip of a small one.
 */
export async function follow(h: Host): Promise<void> {
  h.join = join;
  const { stamp } = h;
  const stale = (): boolean => stamp !== h.stamp || !wanted(h);
  // One at a time: the page can ask again while a long string is written.
  if (stale() || busy.get(h) === stamp) return;
  busy.set(h, stamp);
  try {
    // Nothing yet, or a long string whose sizes were given up half way.
    if (!h.one || (h.one.told.ok && h.one.told.jsonChars === null)) {
      if (h.model.stats.positions > SYNC_POSITIONS) {
        await slow(h, stale);
        return;
      }
      join(h);
      if (h.one) h.post({ t: 'whole', whole: h.one.told });
    }
    const one = h.one;
    const told = one?.told;
    if (!one || !told?.ok || one.string === null || one.json === undefined || !zips()) return;
    const { json } = one;
    delete one.json;
    const gzip = { strings: await zipped(one.string), json: await zipped(json) };
    if (stale() || h.one !== one) return;
    one.told = { ...told, gzip };
    h.post({ t: 'whole', whole: one.told });
  } catch (e) {
    // Not enough memory for the arrays of a very big one, most likely.
    if (!stale()) h.post({ t: 'whole', whole: none(stamp, `${FAILED} (${message(e)})`).told });
  } finally {
    if (busy.get(h) === stamp) busy.delete(h);
  }
}

// The stamp of the strings each host is writing as one right now.
const busy = new WeakMap<Host, number>();

const FAILED = 'Writing this document as one string failed.';

/** The one string looked at closely, or all of one form of it, for the page. */
export async function ask(h: Host, m: Extract<Request, { t: 'one' }>): Promise<void> {
  const s = h.one?.string ?? null;
  let value: unknown = s;
  if (s !== null && m.what !== 'string') {
    const { look, valueText } = await import('./inspect.ts');
    const { codec } = h.writing;
    value = m.what === 'inspect' ? look(codec, s, -1, h.stamp) : valueText(codec, s, m.what);
  }
  h.post({ t: 'value', id: m.id, value });
}
