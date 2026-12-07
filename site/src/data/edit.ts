// Edits: a feature drawn, a geometry changed, a property set, a feature
// deleted, and undo and redo for all of them. A chunk of its own in the
// data worker, loaded with the first edit: the first screen needs none of it.
//
// Every edit is one or more splices of the model: rows taken out and rows
// put in at one place. A splice copies the typed arrays around that place,
// which is a memcpy of the document and takes 20 to 40 ms for 100 MB. A
// geometry that keeps its number of positions, which is what dragging a
// vertex gives, is written in place and copies nothing.
//
// Undo doesn't keep documents. A step holds the rows a splice took out, as
// features, and putting them back is another splice. Only a document that
// was replaced whole (new text, a file) is kept whole, by host.ts, and
// only while it is small.

import type { Host, Meta } from './host.ts';
import {
  Builder,
  Rows,
  boundsAt,
  geometryAt,
  positionsAt,
  type Model,
  type Stats,
} from './model.ts';
import { Sizer, TOO_LONG, geojsonText, type Mode } from './text.ts';
import {
  SORT_LIMIT,
  TYPE_NAMES,
  type Bounds,
  type Columns,
  type EditOp,
  type ModelArrays,
  type Request,
  type Root,
  type Sizes,
  type TabText,
  type TypeName,
} from './types.ts';

/** A feature outside the model: what a splice puts in, and what undo keeps. */
export interface Stored {
  geometry: unknown;
  /** The properties and the id as JSON text, '' for none. */
  props: string;
  id: string;
  /** The geotini string the feature was read from, '' for none. */
  string: string;
}

/** `remove` rows go at `row`, and `insert` takes their place. */
export interface Splice {
  row: number;
  remove: number;
  insert: Stored[];
  /** True when no geometry changes: the map has nothing to draw again. */
  same?: boolean;
}

/** One step of undo: a document that was replaced, or the splices of an edit. */
export type Entry =
  | { swap: [model: Model, meta: Meta, mode: Mode]; typed: boolean }
  | {
      /** What undoes the step, and what does it again. */
      undo: Splice[];
      redo: Splice[];
      /** What the document was at its top before the step, and after it. */
      roots: [Root, Root];
      /** About how much memory the step holds. */
      bytes: number;
    };

// The steps kept are at most this many, and hold at most this much.
const MAX_STEPS = 200;
const MAX_BYTES = 32e6;

// The same two numbers as host.ts: a document up to this many positions is
// counted and given to the tiler whole, and work is cut into slices.
const SYNC_POSITIONS = 30_000;
const SLICE_MS = 30;

// The tiler takes what changed as a patch until this much has: then it
// gets the document again and starts over.
const PATCH_ROWS = 2000;
const PATCH_NUMBERS = 400_000;

const utf8 = new TextEncoder();
const now = (): number => performance.now();

/** What the edits keep between requests, per host. */
interface State {
  /** Models whose arrays no step of undo holds: only these are written in place. */
  own: WeakSet<Model>;
  /** For each row, its row in the document the tiler has, or -1. Null when they are the same. */
  origin: Int32Array | null;
  /** How many rows the tiler's document has, and which feed that was. */
  base: number;
  feeds: number;
  /** How many features have each property, once somebody asked, and of which properties. */
  keys: Map<string, number> | null;
  keysOf: Rows | null;
  /** Goes up with every change to a property, so a scan knows it is stale. */
  propsVersion: number;
  gzipTimer: ReturnType<typeof setTimeout> | undefined;
}

const states = new WeakMap<Host, State>();

function stateOf(h: Host): State {
  let s = states.get(h);
  if (!s) {
    s = {
      own: new WeakSet(),
      origin: null,
      base: 0,
      feeds: -1,
      keys: null,
      keysOf: null,
      propsVersion: 0,
      gzipTimer: undefined,
    };
    states.set(h, s);
  }
  return s;
}

const stored = (m: Model, row: number): Stored => ({
  geometry: geometryAt(m, row),
  props: m.props.get(row),
  id: m.ids?.get(row) ?? '',
  string: m.strings?.get(row) ?? '',
});

/** About how many bytes a stored feature holds. */
const weight = (m: Model, row: number): number =>
  (m.start[row + 1]! - m.start[row]!) * 24 + m.props.get(row).length * 2 + 200;

/** New rows with `remove` texts at `at` replaced by `texts`. */
function spliceRows(
  r: Rows | null,
  at: number,
  remove: number,
  texts: string[],
  count: number,
): Rows | null {
  if (!r && texts.every((t) => t === '')) return null;
  const old = r ?? new Rows();
  const k = texts.length;
  if (remove === k && texts.every((t, i) => old.get(at + i) === t)) return old;
  const endOf = (row: number): number =>
    row < 0 ? 0 : row < old.count ? old.ends[row]! : old.used;
  const from = endOf(at - 1);
  const to = endOf(at + remove - 1);
  const encoded = texts.map((t) => utf8.encode(t));
  let added = 0;
  for (const e of encoded) added += e.length;
  const n = count - remove + k;
  const bytes = new Uint8Array(old.used - (to - from) + added);
  bytes.set(old.bytes.subarray(0, from));
  const ends = new Uint32Array(n);
  const head = Math.min(at, old.count);
  ends.set(old.ends.subarray(0, head));
  for (let i = head; i < at; i++) ends[i] = old.used;
  let p = from;
  encoded.forEach((e, i) => {
    bytes.set(e, p);
    p += e.length;
    ends[at + i] = p;
  });
  bytes.set(old.bytes.subarray(to, old.used), p);
  const shift = added - (to - from);
  for (let i = at + remove; i < count; i++) ends[i - remove + k] = endOf(i) + shift;
  const next = new Rows();
  next.bytes = bytes;
  next.ends = ends;
  next.used = bytes.length;
  next.count = n;
  return next;
}

function union(a: Bounds | null, b: Bounds | null): Bounds | null {
  if (!a) return b;
  if (!b) return a;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

function boundsOf(m: ModelArrays): Bounds | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  const { coords, start, stride } = m;
  for (let row = 0; row < m.count; row++) {
    const step = stride[row]!;
    for (let i = start[row]!, to = start[row + 1]!; i < to; i += step) {
      const x = coords[i]!;
      const y = coords[i + 1]!;
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
    }
  }
  return w === Infinity ? null : [w, s, e, n];
}

/** The entries of a record by geometry type that pass, in the types' order. */
function some<T>(
  all: Partial<Record<TypeName, T>>,
  keep: (value: T) => boolean,
): Partial<Record<TypeName, T>> {
  const out: Partial<Record<TypeName, T>> = {};
  for (const name of TYPE_NAMES) {
    const value = all[name];
    if (value !== undefined && keep(value)) out[name] = value;
  }
  return out;
}

/** A typed array with the part from `from` to `to` replaced by `mid`. */
function joined<T extends Float64Array | Uint32Array | Int32Array | Uint8Array>(
  a: T,
  from: number,
  to: number,
  mid: T,
  length: number,
): T {
  const out = new (a.constructor as new (n: number) => T)(length - (to - from) + mid.length);
  out.set(a.subarray(0, from));
  out.set(mid, from);
  out.set(a.subarray(to, length), from + mid.length);
  return out;
}

/** Offsets with the rows from `at` to `end` replaced by `k` rows whose offsets are `mid`. */
function offsets(
  a: Uint32Array,
  at: number,
  end: number,
  mid: Uint32Array,
  k: number,
  count: number,
): Uint32Array {
  const base = a[at]!;
  const shift = base + mid[k]! - a[end]!;
  const out = new Uint32Array(count - (end - at) + k + 1);
  out.set(a.subarray(0, at));
  for (let j = 0; j <= k; j++) out[at + j] = base + mid[j]!;
  for (let i = end + 1; i <= count; i++) out[i - (end - at) + k] = a[i]! + shift;
  return out;
}

/**
 * The model with `remove` rows at `at` replaced by `items`. Throws a
 * ModelError when a geometry isn't one, and then nothing has changed.
 * With `inPlace`, a single geometry of the same size is written over the
 * old one, and the arrays of `m` are the arrays of the result.
 */
export function splice(
  m: Model,
  at: number,
  remove: number,
  items: Stored[],
  inPlace = false,
): Model {
  const b = new Builder();
  for (const item of items) b.add(item.geometry);
  const ins = b.finish('collection');
  const k = items.length;
  const end = at + remove;
  const c0 = m.start[at]!;
  const c1 = m.start[end]!;
  const s0 = m.shapeStart[at]!;
  const s1 = m.shapeStart[end]!;

  // What the rows that go took part in.
  const types = { ...m.stats.types };
  let empty = m.stats.empty;
  let gone: Bounds | null = null;
  for (let row = at; row < end; row++) {
    const code = m.type[row]!;
    if (code === 0) empty--;
    else {
      const name = TYPE_NAMES[code - 1]!;
      types[name] = (types[name] ?? 1) - 1;
    }
    gone = union(gone, boundsAt(m, row));
  }
  for (const name of Object.keys(ins.stats.types) as TypeName[]) {
    types[name] = (types[name] ?? 0) + (ins.stats.types[name] ?? 0);
  }
  empty += ins.stats.empty;
  let positions = m.stats.positions + ins.stats.positions;
  for (let row = at; row < end; row++) positions -= positionsAt(m, row);

  const same =
    inPlace &&
    remove === 1 &&
    k === 1 &&
    ins.coords.length === c1 - c0 &&
    ins.shape.length === s1 - s0 &&
    ins.type[0] === m.type[at] &&
    ins.stride[0] === m.stride[at];
  let arrays: ModelArrays;
  if (same) {
    m.coords.set(ins.coords, c0);
    m.shape.set(ins.shape, s0);
    arrays = m;
  } else {
    arrays = {
      count: m.count - remove + k,
      type: joined(m.type, at, end, ins.type, m.count),
      stride: joined(m.stride, at, end, ins.stride, m.count),
      start: offsets(m.start, at, end, ins.start, k, m.count),
      coords: joined(m.coords, c0, c1, ins.coords, m.coords.length),
      shapeStart: offsets(m.shapeStart, at, end, ins.shapeStart, k, m.count),
      shape: joined(m.shape, s0, s1, ins.shape, m.shape.length),
    };
  }

  // The bounds only have to be found again when something on their edge went.
  const old = m.stats.bounds;
  const onEdge =
    gone !== null &&
    old !== null &&
    (gone[0] <= old[0] || gone[1] <= old[1] || gone[2] >= old[2] || gone[3] >= old[3]);
  let hasZ = false;
  let hasM = false;
  for (let row = 0; row < arrays.count && !hasM; row++) {
    const step = arrays.stride[row]!;
    if (step > 2 && arrays.type[row] !== 0) {
      hasZ = true;
      if (step > 3) hasM = true;
    }
  }
  const stats: Stats = {
    positions,
    bounds: onEdge ? boundsOf(arrays) : union(old, ins.stats.bounds),
    empty,
    types: some(types, (n) => n > 0),
    hasZ,
    hasM,
    trimmed: m.stats.trimmed + ins.stats.trimmed,
  };
  return {
    root: m.root,
    count: arrays.count,
    type: arrays.type,
    stride: arrays.stride,
    start: arrays.start,
    coords: arrays.coords,
    shapeStart: arrays.shapeStart,
    shape: arrays.shape,
    props: spliceRows(
      m.props,
      at,
      remove,
      items.map((i) => (i.props === '{}' ? '' : i.props)),
      m.count,
    )!,
    ids: spliceRows(
      m.ids,
      at,
      remove,
      items.map((i) => i.id),
      m.count,
    ),
    strings: spliceRows(
      m.strings,
      at,
      remove,
      items.map((i) => i.string),
      m.count,
    ),
    stats,
  };
}

/** The typed arrays of some rows of a model, as a model of their own. */
export function extract(m: ModelArrays, rows: number[]): ModelArrays {
  let numbers = 0;
  let parts = 0;
  for (const row of rows) {
    numbers += m.start[row + 1]! - m.start[row]!;
    parts += m.shapeStart[row + 1]! - m.shapeStart[row]!;
  }
  const n = rows.length;
  const out: ModelArrays = {
    count: n,
    type: new Uint8Array(n),
    stride: new Uint8Array(n),
    start: new Uint32Array(n + 1),
    coords: new Float64Array(numbers),
    shapeStart: new Uint32Array(n + 1),
    shape: new Uint32Array(parts),
  };
  let c = 0;
  let s = 0;
  rows.forEach((row, i) => {
    out.type[i] = m.type[row]!;
    out.stride[i] = m.stride[row]!;
    out.coords.set(m.coords.subarray(m.start[row], m.start[row + 1]), c);
    out.shape.set(m.shape.subarray(m.shapeStart[row], m.shapeStart[row + 1]), s);
    c += m.start[row + 1]! - m.start[row]!;
    s += m.shapeStart[row + 1]! - m.shapeStart[row]!;
    out.start[i + 1] = c;
    out.shapeStart[i + 1] = s;
  });
  return out;
}

/** `a` with `b` added, or taken away. */
function plus(a: Sizes, b: Sizes, sign: 1 | -1): Sizes {
  const byType = { ...a.byType };
  for (const name of Object.keys(b.byType) as TypeName[]) {
    const x = byType[name] ?? { features: 0, chars: 0, jsonChars: 0 };
    const y = b.byType[name]!;
    const sum = {
      features: x.features + sign * y.features,
      chars: x.chars + sign * y.chars,
      jsonChars: x.jsonChars + sign * y.jsonChars,
    };
    byType[name] = sum;
  }
  const out: Sizes = {
    chars: a.chars + sign * b.chars,
    bytes: a.bytes + sign * b.bytes,
    jsonChars: a.jsonChars + sign * b.jsonChars,
    skipped: a.skipped + sign * b.skipped,
    byType: some(byType, (t) => t.features > 0),
    gzip: null,
  };
  const refused = a.refused ?? (sign > 0 ? b.refused : undefined);
  if (refused !== undefined) out.refused = refused;
  return out;
}

function sizesOf(h: Host, m: Model, from: number, to: number): Sizes {
  const sizer = new Sizer(m, h.writing, 'count');
  sizer.run(from, to);
  return sizer.sizes;
}

function keysOf(props: string): string[] {
  if (props === '') return [];
  try {
    return Object.keys(JSON.parse(props) as object);
  } catch {
    return [];
  }
}

/**
 * Applies splices one after another, and returns the splices that undo
 * them, in the order to apply those. The sizes, the property names and the
 * tiler's rows follow each one.
 */
function run(h: Host, splices: Splice[]): { undo: Splice[]; bytes: number; moved: boolean } {
  const st = stateOf(h);
  if (st.feeds !== h.feeds) {
    // The tiler was given the document since: its rows are the model's.
    st.feeds = h.feeds;
    st.origin = null;
  }
  const undo: Splice[] = [];
  let bytes = 0;
  let moved = false;
  // The sizes of a big document follow each edit by what the rows it
  // touched were and are. A small one is counted again, which is quicker
  // than it sounds, and so is one whose strings are still as they were
  // given, since which of those is the first that isn't canonical can't
  // be had from a difference.
  let sizes =
    h.sizes &&
    h.model.stats.positions > SYNC_POSITIONS &&
    !(h.model.strings && h.mode !== 'options')
      ? h.sizes
      : null;
  for (const s of splices) {
    const before = h.model;
    const gone: Stored[] = [];
    for (let row = s.row; row < s.row + s.remove; row++) {
      gone.push(stored(before, row));
      bytes += weight(before, row);
    }
    if (sizes) sizes = plus(sizes, sizesOf(h, before, s.row, s.row + s.remove), -1);
    const after = splice(before, s.row, s.remove, s.insert, st.own.has(before));
    st.own.add(after);
    h.model = after;
    for (let row = s.row; row < s.row + s.insert.length; row++) bytes += weight(after, row);
    if (sizes) sizes = plus(sizes, sizesOf(h, after, s.row, s.row + s.insert.length), 1);
    if (st.keys && st.keysOf === before.props) {
      const keys = st.keys;
      st.keysOf = after.props;
      for (const g of gone) {
        for (const key of keysOf(g.props)) {
          const left = (keys.get(key) ?? 1) - 1;
          if (left > 0) keys.set(key, left);
          else keys.delete(key);
        }
      }
      for (const item of s.insert) {
        for (const key of keysOf(item.props)) keys.set(key, (keys.get(key) ?? 0) + 1);
      }
    }
    st.propsVersion++;
    const inverse: Splice = { row: s.row, remove: s.insert.length, insert: gone };
    if (s.same) inverse.same = true;
    else {
      moved = true;
      if (!st.origin) {
        st.base = before.count;
        st.origin = new Int32Array(before.count);
        for (let i = 0; i < before.count; i++) st.origin[i] = i;
      }
      st.origin = joined(
        st.origin,
        s.row,
        s.row + s.remove,
        new Int32Array(s.insert.length).fill(-1),
        before.count,
      );
    }
    undo.unshift(inverse);
  }
  h.sizes = sizes;
  return { undo, bytes, moved };
}

/** Tells the tiler what an edit changed, or gives it the document again. */
function feed(h: Host, moved: boolean): void {
  const st = stateOf(h);
  const m = h.model;
  if (!h.tiler) return;
  if (!moved) {
    h.tiler.postMessage({ t: 'patch', revision: h.revision, same: true }, []);
    return;
  }
  const origin = st.origin;
  const rows: number[] = [];
  let numbers = 0;
  if (origin) {
    for (let row = 0; row < origin.length && rows.length <= PATCH_ROWS; row++) {
      if (origin[row]! < 0) {
        rows.push(row);
        numbers += m.start[row + 1]! - m.start[row]!;
      }
    }
  }
  if (
    !origin ||
    m.stats.positions <= SYNC_POSITIONS ||
    rows.length > PATCH_ROWS ||
    numbers > PATCH_NUMBERS
  ) {
    h.feedTiler();
    st.feeds = h.feeds;
    st.origin = null;
    return;
  }
  const remap = new Int32Array(st.base).fill(-1);
  for (let row = 0; row < origin.length; row++) {
    const from = origin[row]!;
    if (from >= 0) remap[from] = row;
  }
  const extra = extract(m, rows);
  const ids = Uint32Array.from(rows);
  h.tiler.postMessage({ t: 'patch', revision: h.revision, remap, extra, ids }, [
    remap.buffer,
    ids.buffer,
    extra.type.buffer,
    extra.stride.buffer,
    extra.start.buffer,
    extra.coords.buffer,
    extra.shapeStart.buffer,
    extra.shape.buffer,
  ]);
}

/** The two sizes through gzip of a big document, a while after its last edit. */
function gzipLater(h: Host): void {
  const st = stateOf(h);
  clearTimeout(st.gzipTimer);
  if (typeof CompressionStream !== 'function') return;
  const { stamp, model } = h;
  st.gzipTimer = setTimeout(() => {
    void (async () => {
      if (stamp !== h.stamp) return;
      const sizer = new Sizer(model, h.writing, 'gzip');
      let last = now();
      for (let row = 0; row < model.count;) {
        const to = Math.min(model.count, row + 256);
        sizer.run(row, to);
        row = to;
        if (sizer.full) await sizer.flush();
        if (now() - last >= SLICE_MS) {
          await h.pause();
          last = now();
        }
        if (stamp !== h.stamp) return;
      }
      const gzip = await sizer.gzip();
      if (!gzip || stamp !== h.stamp || !h.sizes) return;
      h.sizes = { ...h.sizes, gzip };
      h.post({ t: 'gzip', stamp, gzip });
    })();
  }, 600);
}

/** Sends the answer to an edit: the summary, the texts, what to select. */
function answer(h: Host, id: number, t0: number, moved: boolean, select: number | null): void {
  const m = h.model;
  h.revision++;
  feed(h, moved);
  let geotini: TabText;
  const counted = h.sizes;
  if (counted) {
    // The sizes were kept up with the edit: only the stamp moves on.
    h.stamp++;
    h.counted = null;
    geotini = TOO_LONG;
  } else {
    geotini = h.count();
  }
  h.post({
    t: 'done',
    id,
    ok: true,
    summary: m.count === 0 ? null : h.summary(),
    texts: m.count === 0 ? {} : { geojson: geojsonText(m), geotini },
    ms: now() - t0,
    select,
  });
  if (counted) gzipLater(h);
  else void h.follow();
}

function trim(h: Host): void {
  const size = (e: Entry): number =>
    'swap' in e ? e.swap[0].coords.byteLength + e.swap[0].props.size : e.bytes;
  let total = 0;
  for (const e of h.past) total += size(e);
  while (h.past.length > MAX_STEPS || (total > MAX_BYTES && h.past.length > 1)) {
    total -= size(h.past.shift()!);
  }
}

/** The splices of an edit the page asked for. Throws when the edit names a row that isn't there. */
function splicesOf(m: Model, op: EditOp): Splice[] {
  const inRange = (row: number): void => {
    if (!Number.isInteger(row) || row < 0 || row >= m.count) {
      throw new RangeError(`There is no feature ${row + 1}.`);
    }
  };
  switch (op.t) {
    case 'add':
      return [
        {
          row: m.count,
          remove: 0,
          insert: [
            {
              geometry: op.geometry,
              props: op.properties ? JSON.stringify(op.properties) : '',
              id: '',
              string: '',
            },
          ],
        },
      ];
    case 'geometry': {
      inRange(op.row);
      // The string the feature was read from isn't its string any more.
      return [
        {
          row: op.row,
          remove: 1,
          insert: [{ ...stored(m, op.row), geometry: op.geometry, string: '' }],
        },
      ];
    }
    case 'property': {
      inRange(op.row);
      const was = stored(m, op.row);
      const props = (was.props === '' ? {} : JSON.parse(was.props)) as Record<string, unknown>;
      // JSON has no undefined: a key set to it is left out of the text.
      props[op.key] = op.remove ? undefined : op.value;
      const text = JSON.stringify(props);
      return [
        {
          row: op.row,
          remove: 1,
          insert: [{ ...was, props: text === '{}' ? '' : text }],
          same: true,
        },
      ];
    }
    case 'delete': {
      const rows = [...new Set(op.rows)].sort((a, b) => b - a);
      rows.forEach(inRange);
      // From the last one, so that no splice moves a row a later one names.
      return rows.map((row) => ({ row, remove: 1, insert: [] }));
    }
  }
}

/** The row to select after these splices were applied. */
function selectAfter(m: Model, splices: Splice[]): number | null {
  const last = splices[splices.length - 1];
  if (!last || m.count === 0) return null;
  if (last.insert.length === 0) return null;
  return Math.min(m.count - 1, last.row + last.insert.length - 1);
}

function failed(h: Host, id: number, e: unknown): void {
  h.post({
    t: 'done',
    id,
    ok: false,
    problem: { message: e instanceof Error ? e.message : String(e) },
  });
}

function apply(h: Host, id: number, op: EditOp): void {
  const t0 = now();
  const before = h.model;
  let done: ReturnType<typeof run>;
  let redo: Splice[];
  try {
    redo = splicesOf(before, op);
    // A document that was bare geometries is features from here on, or its
    // GeoJSON would have no place for a property or for a second feature.
    let root = before.root;
    if (op.t === 'add') root = 'collection';
    else if (op.t === 'property' && root === 'geometry') root = 'feature';
    else if (op.t === 'property' && root === 'geometries') root = 'collection';
    if (root !== before.root) h.model = { ...before, root };
    done = run(h, redo);
  } catch (e) {
    h.model = before;
    failed(h, id, e);
    return;
  }
  h.future = [];
  h.past.push({ undo: done.undo, redo, roots: [before.root, h.model.root], bytes: done.bytes });
  trim(h);
  answer(h, id, t0, done.moved, op.t === 'delete' ? null : selectAfter(h.model, redo));
}

/** Undo, or redo: the last step of `from` is applied and moves to `to`. */
function step(h: Host, id: number, from: Entry[], to: Entry[], back: boolean): void {
  const t0 = now();
  const entry = from.pop();
  if (!entry) {
    h.post({
      t: 'done',
      id,
      ok: true,
      summary: h.model.count === 0 ? null : h.summary(),
      texts: {},
      ms: 0,
    });
    return;
  }
  to.push(entry);
  if ('swap' in entry) {
    const st = stateOf(h);
    const was: [Model, Meta, Mode] = [h.model, h.meta, h.mode];
    [h.model, h.meta, h.mode] = entry.swap;
    entry.swap = was;
    // Both are held by a step now, or were: neither is written in place.
    st.own.delete(was[0]);
    st.own.delete(h.model);
    st.propsVersion++;
    h.revision++;
    h.feedTiler();
    const m = h.model;
    const geotini = h.count();
    h.post({
      t: 'done',
      id,
      ok: true,
      summary: m.count === 0 ? null : h.summary(),
      texts: m.count === 0 ? {} : { geojson: geojsonText(m), geotini },
      ms: now() - t0,
      select: null,
    });
    void h.follow();
    return;
  }
  const splices = back ? entry.undo : entry.redo;
  const root = entry.roots[back ? 0 : 1];
  if (root !== h.model.root) h.model = { ...h.model, root };
  const done = run(h, splices);
  answer(h, id, t0, done.moved, selectAfter(h.model, splices));
}

/** The property names of the document, counted a slice at a time. */
async function columns(h: Host, id: number): Promise<void> {
  const st = stateOf(h);
  for (;;) {
    if (st.keys && st.keysOf === h.model.props) break;
    const version = st.propsVersion;
    const m = h.model;
    const keys = new Map<string, number>();
    let last = now();
    let stale = false;
    for (let row = 0; row < m.count; row++) {
      for (const key of keysOf(m.props.get(row))) keys.set(key, (keys.get(key) ?? 0) + 1);
      if ((row & 1023) === 1023 && now() - last >= SLICE_MS) {
        await h.pause();
        last = now();
        if (st.propsVersion !== version || h.model !== m) {
          stale = true;
          break;
        }
      }
    }
    if (!stale && h.model === m) {
      st.keys = keys;
      st.keysOf = m.props;
    }
  }
  const value: Columns = { keys: [...st.keys] };
  h.post({ t: 'value', id, value });
}

/**
 * The rows in the order of one property: numbers first, by value, then
 * text, then the rest, and the rows without it last. Null when the
 * document has too many features to sort.
 */
async function order(h: Host, id: number, key: string, desc: boolean): Promise<void> {
  const m = h.model;
  const n = m.count;
  if (n > SORT_LIMIT) {
    h.post({ t: 'value', id, value: null });
    return;
  }
  // 0 a number, 1 text, 2 anything else, 3 nothing.
  const rank = new Uint8Array(n);
  const numbers = new Float64Array(n);
  const texts = new Array<string>(n);
  let last = now();
  for (let row = 0; row < n; row++) {
    const props = m.props.get(row);
    let v: unknown;
    if (props !== '') v = (JSON.parse(props) as Record<string, unknown>)[key];
    if (typeof v === 'number') numbers[row] = v;
    else if (typeof v === 'string') {
      rank[row] = 1;
      texts[row] = v.toLowerCase();
    } else if (v === undefined || v === null) rank[row] = 3;
    else {
      rank[row] = 2;
      texts[row] = JSON.stringify(v);
    }
    if ((row & 1023) === 1023 && now() - last >= SLICE_MS) {
      await h.pause();
      last = now();
      if (h.model !== m) {
        h.post({ t: 'value', id, value: null });
        return;
      }
    }
  }
  const rows = new Uint32Array(n);
  for (let i = 0; i < n; i++) rows[i] = i;
  const sign = desc ? -1 : 1;
  rows.sort((a, b) => {
    const ra = rank[a]!;
    const rb = rank[b]!;
    // Rows without the property stay last in both directions.
    if (ra !== rb) return ra === 3 ? 1 : rb === 3 ? -1 : sign * (ra - rb);
    if (ra === 0) {
      const d = numbers[a]! - numbers[b]!;
      if (d !== 0) return sign * d;
    } else if (ra !== 3) {
      const x = texts[a]!;
      const y = texts[b]!;
      if (x !== y) return x < y ? -sign : sign;
    }
    return a - b;
  });
  h.post({ t: 'value', id, value: rows });
}

/** Handles the requests host.ts doesn't know. */
export function edit(h: Host, m: Request): Promise<void> | undefined {
  switch (m.t) {
    case 'edit':
      apply(h, m.id, m.op);
      return undefined;
    case 'undo':
      step(h, m.id, h.past, h.future, true);
      return undefined;
    case 'redo':
      step(h, m.id, h.future, h.past, false);
      return undefined;
    case 'columns':
      return columns(h, m.id);
    case 'order':
      return order(h, m.id, m.key, m.desc);
    case 'pick': {
      const value = m.rows.flatMap((row) => h.rows(row, row + 1));
      h.post({ t: 'value', id: m.id, value });
      return undefined;
    }
    default:
      return undefined;
  }
}
