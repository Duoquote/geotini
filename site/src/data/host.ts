// The data worker's side of the conversation: it owns the document and
// answers the main thread's requests about it. Everything here runs in the
// worker; data.worker.ts only connects it to the worker's messages, and the
// unit tests run it in Node without one.

import { Cancelled, ImportError, count, type Codec, type ImportContext } from './context.ts';
import { GeoJsonSink, Topology, readGeoJsonText } from './geojson.ts';
import { Refused, readListText } from './list.ts';
import {
  Builder,
  ModelError,
  boundsAt,
  copyArrays,
  emptyModel,
  featureAt,
  positionsAt,
  typeAt,
  type Model,
} from './model.ts';
import type { Entry } from './edit.ts';
import { DEFAULTS, decodeOptions, type Options } from './options.ts';
import {
  Sizer,
  TOO_LONG,
  geojsonRange,
  geojsonText,
  stringAt,
  stringsRange,
  writing,
  type Mode,
  type Writing,
} from './text.ts';
import {
  ROW_STRING,
  type Problem,
  type Reply,
  type Request,
  type Root,
  type Row,
  type Sizes,
  type Summary,
  type TabText,
  type Texts,
  type TilerData,
} from './types.ts';
import type { One } from './whole.ts';

// A document with up to this many positions has its strings counted before
// the answer goes back, so the answer to a keystroke is complete. It takes
// about a microsecond per position. Above it the counts go first and the
// sizes follow.
const SYNC_POSITIONS = 30_000;

// Work this long, then let the messages in.
const SLICE_MS = 30;

// A document that is replaced can be had back with undo when it has up to
// this many numbers, 2 MB of them. A bigger one isn't kept: undo stops there.
const KEPT = 250_000;

export interface Meta {
  format: string;
  name: string | null;
  bytes: number;
  notes: string[];
}

function problemOf(e: unknown): Problem {
  if (e instanceof Refused) return e.problem;
  if (e instanceof ImportError || e instanceof ModelError) return { message: e.message };
  if (e instanceof RangeError) {
    return { message: `This is more than the browser could hold in memory. (${e.message})` };
  }
  return { message: `Reading this failed: ${e instanceof Error ? e.message : String(e)}` };
}

const now = (): number => performance.now();

export class Host {
  // Much of this isn't private, because data/edit.ts works on it: the edits
  // are a chunk of their own, loaded with the first one.
  model: Model = emptyModel();
  meta: Meta = { format: '', name: null, bytes: 0, notes: [] };
  sizes: Sizes | null = null;
  revision = 0;
  // Goes up whenever the strings change: a new document, new options. A
  // count of older strings stops when it sees it has moved on.
  stamp = 0;
  private options: Options = DEFAULTS;
  // Where the strings of a document read from strings come from.
  mode: Mode = 'options';
  // The count of a small document, kept until gzip has had its text.
  counted: Sizer | null = null;
  tiler: { postMessage(message: TilerData, transfer: Transferable[]): void } | null = null;
  // How many times the tiler was given a whole document.
  feeds = 0;
  // What undo and redo take from. A replaced document is kept here whole,
  // and data/edit.ts adds the edits, as what they changed.
  past: Entry[] = [];
  future: Entry[] = [];
  // The document as one string (data/whole.ts, a chunk of its own): up to
  // how many positions the page shows a document that way (0 for never),
  // the string of the document as it is now, and what writes a small
  // document's with its answer, once that chunk is here.
  whole = 0;
  one: One | null = null;
  join: ((h: Host) => void) | null = null;
  private again: ReturnType<typeof setTimeout> | undefined;
  private typedAt = 0;
  private cancelled = new Set<number>();
  private codec: Codec;
  post: (reply: Reply) => void;
  pause: () => Promise<void>;

  /** `pause` resolves after the messages that are waiting have been handled. */
  constructor(codec: Codec, post: (reply: Reply) => void, pause: () => Promise<void>) {
    this.codec = codec;
    // Every answer about the document says what can be undone.
    this.post = (r) =>
      post(r.t === 'done' && r.ok ? { ...r, history: [this.past.length, this.future.length] } : r);
    this.pause = pause;
  }

  get writing(): Writing {
    return writing(this.codec, this.options, this.mode);
  }

  /** Handles one request. The promise is for the tests; the worker ignores it. */
  async handle(m: Request): Promise<void> {
    switch (m.t) {
      case 'convert':
        return this.convert(m);
      case 'open':
        return this.open(m);
      case 'clear':
        this.keep(false);
        this.install(emptyModel(), { format: '', name: null, bytes: 0, notes: [] });
        this.post({ t: 'done', id: m.id, ok: true, summary: null, texts: {}, ms: 0 });
        return;
      case 'cancel':
        this.cancelled.add(m.id);
        return;
      case 'options':
        this.options = m.options;
        // The strings that were given make way for ones at the options.
        this.mode = 'options';
        return this.rewrite(m.id);
      case 'canonical':
        if (this.model.strings && this.mode === 'given') this.mode = 'canonical';
        return this.rewrite(m.id);
      case 'rows':
        this.post({ t: 'value', id: m.id, value: this.rows(m.start, m.end) });
        return;
      case 'feature':
        this.post({
          t: 'value',
          id: m.id,
          value: m.row >= 0 && m.row < this.model.count ? featureAt(this.model, m.row) : null,
        });
        return;
      case 'bounds':
        this.post({
          t: 'value',
          id: m.id,
          value: m.row >= 0 && m.row < this.model.count ? boundsAt(this.model, m.row) : null,
        });
        return;
      case 'text':
        this.post({
          t: 'value',
          id: m.id,
          value:
            m.format === 'geotini'
              ? stringsRange(this.model, this.writing, m.start, m.end)
              : geojsonRange(this.model, m.start, m.end),
        });
        return;
      case 'inspect': {
        const { model, writing: w, stamp } = this;
        const { inspect } = await import('./inspect.ts');
        this.post({ t: 'value', id: m.id, value: inspect(model, w, m.row, stamp) });
        return;
      }
      case 'form': {
        const { model, writing: w } = this;
        const { form } = await import('./inspect.ts');
        this.post({ t: 'value', id: m.id, value: form(model, w, m.row, m.form) });
        return;
      }
      case 'tiler':
        this.tiler = m.port;
        this.feedTiler();
        return;
      case 'export':
        return (await import('./export.ts')).exportTo(this, m);
      case 'whole':
        this.whole = m.upTo;
        return this.joined();
      case 'one':
        return (await import('./whole.ts')).ask(this, m);
      default: {
        const { edit } = await import('./edit.ts');
        return edit(this, m);
      }
    }
  }

  /**
   * Keeps the document that is about to be replaced, for undo. Text that
   * is typed replaces it at every pause, so the documents of one burst of
   * typing are one step. `apart` begins a burst: text typed over the one
   * string of several features replaces them, and that is a step of its
   * own however soon it comes after the text that made them.
   */
  private keep(typed: boolean, apart = false): void {
    const { model, past } = this;
    const at = now();
    const last = past[past.length - 1];
    this.future = [];
    if (model.coords.length > KEPT) this.past = [];
    else if (
      apart ||
      !(typed && last && 'typed' in last && last.typed && at - this.typedAt < 1000)
    ) {
      past.push({ swap: [model, this.meta, this.mode], typed });
      this.trim();
    }
    this.typedAt = at;
  }

  /** Drops the oldest steps of undo beyond 200, or beyond 32 MB of what they hold. */
  trim(): void {
    const { past } = this;
    const size = (e: Entry): number =>
      'swap' in e ? e.swap[0].coords.byteLength + e.swap[0].props.size : e.bytes;
    let total = 0;
    for (const e of past) total += size(e);
    while (past.length > 200 || (total > 32e6 && past.length > 1)) {
      const first = past.shift();
      if (first) total -= size(first);
    }
  }

  /**
   * What a refusal says. For a refused string that is more than the code's
   * line: the place in the string, where one can be found.
   */
  private async explain(e: unknown): Promise<Problem> {
    if (!(e instanceof Refused) || !e.problem.code) return problemOf(e);
    try {
      const { explain } = await import('./inspect.ts');
      return explain(this.codec, e, decodeOptions(this.options));
    } catch {
      // The chunk didn't load: the code and its line are still true.
      return e.problem;
    }
  }

  /** Text from a tab's box. */
  private async convert(m: Extract<Request, { t: 'convert' }>): Promise<void> {
    const t0 = now();
    const builder = new Builder();
    const notes: string[] = [];
    const note = (message: string): void => void notes.push(message);
    let format: string;
    let root: Root;
    this.options = m.options;
    try {
      if (m.format === 'geotini') {
        format = readListText(m.text, {
          builder,
          codec: this.codec,
          decode: decodeOptions(m.options),
        });
        root = builder.count === 1 ? 'geometry' : 'geometries';
      } else {
        try {
          const sink = new GeoJsonSink(builder, note);
          root = await readGeoJsonText(m.text, sink);
          format = sink.lines ? 'newline-delimited GeoJSON' : 'GeoJSON';
        } catch (e) {
          if (!(e instanceof Topology)) throw e;
          const { readTopology } = await import('./formats/topojson.ts');
          readTopology(e.value, { builder, note });
          format = 'TopoJSON';
          root = 'collection';
        }
      }
    } catch (e) {
      this.post({ t: 'done', id: m.id, ok: false, problem: await this.explain(e) });
      return;
    }
    const meta = { format, name: null, bytes: m.text.length, notes };
    this.keep(true, m.apart && this.model.count > 1);
    const texts = this.install(builder.finish(root), meta);
    // The tab that was typed in keeps what was typed.
    if (m.format === 'geotini') delete texts.geotini;
    else delete texts.geojson;
    this.installed(m.id, texts, t0);
  }

  /** A file, or text too big or too foreign for a box. */
  private async open(m: Extract<Request, { t: 'open' }>): Promise<void> {
    const t0 = now();
    const builder = new Builder();
    const notes: string[] = [];
    let last = now();
    this.options = m.options;
    const ctx: ImportContext = {
      builder,
      codec: this.codec,
      decode: decodeOptions(m.options),
      note: (message) => void notes.push(message),
      tick: (done, total) => {
        if (this.cancelled.has(m.id)) return Promise.reject(new Cancelled());
        if (now() - last < SLICE_MS) return undefined;
        this.post({ t: 'progress', id: m.id, done, total, features: builder.count });
        return this.pause().then(() => {
          last = now();
          if (this.cancelled.has(m.id)) throw new Cancelled();
        });
      },
    };
    if (m.whole) ctx.whole = true;
    if (m.parts) ctx.parts = m.parts;
    let model: Model;
    let format: string;
    try {
      // What reads a file is a chunk of its own, and comes with the first one.
      const { open } = await import('./open.ts');
      const opened = await open(m.blob, m.name, ctx);
      if (this.cancelled.has(m.id)) throw new Cancelled();
      format = opened.format;
      model = builder.finish(opened.root);
    } catch (e) {
      const cancelled = e instanceof Cancelled;
      this.cancelled.delete(m.id);
      this.post({
        t: 'done',
        id: m.id,
        ok: false,
        problem: cancelled ? { message: 'Cancelled.' } : await this.explain(e),
        ...(cancelled ? { cancelled } : {}),
      });
      return;
    }
    this.keep(false);
    const texts = this.install(model, {
      format,
      name: m.name || null,
      bytes: m.blob.size,
      notes,
    });
    this.installed(m.id, texts, t0);
  }

  /**
   * Makes `model` the document. Returns its texts; the sizes are in
   * `this.sizes` when the document is small, and follow in a message of
   * their own when it isn't.
   */
  private install(model: Model, meta: Meta): Texts {
    this.model = model;
    this.meta = meta;
    this.revision++;
    // Strings that were given are shown as they are, until an option changes.
    this.mode = model.strings ? 'given' : 'options';
    this.feedTiler();
    if (model.stats.trimmed > 0) {
      meta.notes.push(
        `${count(model.stats.trimmed, 'position')} had more than four numbers. Only the first four were kept.`,
      );
    }
    const b = model.stats.bounds;
    // Said once: a reader that knew the coordinate system has said it better.
    const said = meta.notes.some((note) => note.includes('WGS84'));
    if (!said && b && (b[0] < -180 || b[2] > 180 || b[1] < -90 || b[3] > 90)) {
      meta.notes.push(
        'Some coordinates are outside -180 to 180 or -90 to 90. The playground expects WGS84 longitude and latitude and does not reproject, so these may be in another coordinate system.',
      );
    }
    return { geojson: geojsonText(model), geotini: this.count() };
  }

  /**
   * Starts a count of the strings as they are now. A small document is
   * counted here and its text returned. A big one has no text, and
   * `follow` counts it a slice at a time.
   */
  count(): TabText {
    this.stamp++;
    this.sizes = null;
    this.counted = null;
    this.one = null;
    const { model } = this;
    if (model.stats.positions > SYNC_POSITIONS) return TOO_LONG;
    const sizer = new Sizer(model, this.writing);
    sizer.run(0, model.count);
    this.sizes = sizer.sizes;
    this.counted = sizer;
    // The one string of the document too, when the page shows it that way.
    this.join?.(this);
    return sizer.text();
  }

  /**
   * The strings changed and their sizes were kept up with them: an edit of
   * a big document. Its one string is written again when the edits have
   * stopped for a moment, as its sizes through gzip are.
   */
  restamp(): void {
    this.stamp++;
    this.counted = null;
    this.one = null;
    clearTimeout(this.again);
    if (this.whole) this.again = setTimeout(() => void this.joined(), 600);
  }

  /** The strings are written another way: new options, or the canonical spelling. */
  private async rewrite(id: number): Promise<void> {
    const t0 = now();
    const empty = this.model.count === 0;
    const texts: Texts = empty ? {} : { geotini: this.count() };
    this.post({
      t: 'done',
      id,
      ok: true,
      summary: empty ? null : this.summary(),
      texts,
      ms: now() - t0,
    });
    return this.follow();
  }

  /** Sends the answer about a new document, then starts what follows it. */
  private installed(id: number, texts: Texts, t0: number): void {
    this.post({ t: 'done', id, ok: true, summary: this.summary(), texts, ms: now() - t0 });
    void this.follow();
  }

  /**
   * What comes after the answer: for a small document the two sizes
   * through gzip, which a stream can't give at once, and for a big one
   * all of its sizes. Next to them the document as one string, if the page
   * shows it that way.
   */
  async follow(): Promise<void> {
    const one = this.joined();
    await this.sized();
    await one;
  }

  /**
   * Writes the document as one string, if the page shows documents that
   * way. What does it is data/whole.ts, which comes with the first
   * document, so that the second feature's answer has the string in it.
   */
  private joined(): Promise<void> | undefined {
    const { stamp } = this;
    if (!this.whole || this.model.count === 0) return undefined;
    return import('./whole.ts').then(
      (m) => m.follow(this),
      () =>
        this.post({
          t: 'whole',
          whole: { ok: false, stamp, message: "What writes one string didn't load." },
        }),
    );
  }

  private async sized(): Promise<void> {
    const { stamp, counted } = this;
    if (!counted) {
      if (this.sizes === null && this.model.count > 0) await this.measure();
      return;
    }
    this.counted = null;
    const gzip = await counted.gzip();
    if (!gzip || stamp !== this.stamp || !this.sizes) return;
    this.sizes = { ...this.sizes, gzip };
    this.post({ t: 'gzip', stamp, gzip });
  }

  /**
   * Counts the strings of a big document a slice at a time, in two passes:
   * the counts, which the summary waits for, and then the two sizes
   * through gzip (see Sizer). Either stops when the strings change.
   */
  private async measure(): Promise<void> {
    const { model, stamp } = this;
    const t0 = now();
    const pass = async (part: 'count' | 'gzip'): Promise<Sizer | null> => {
      const sizer = new Sizer(model, this.writing, part);
      let last = now();
      for (let row = 0; row < model.count;) {
        const to = Math.min(model.count, row + 256);
        sizer.run(row, to);
        row = to;
        if (sizer.full) {
          await sizer.flush();
          if (stamp !== this.stamp) return null;
        }
        if (now() - last >= SLICE_MS) {
          if (part === 'count') this.post({ t: 'sizing', stamp, done: row, total: model.count });
          await this.pause();
          if (stamp !== this.stamp) return null;
          last = now();
        }
      }
      return sizer;
    };
    const counted = await pass('count');
    if (!counted) return;
    this.sizes = counted.sizes;
    this.post({
      t: 'sizes',
      stamp,
      sizes: this.sizes,
      texts: { geotini: counted.text() },
      ms: now() - t0,
    });
    if (typeof CompressionStream !== 'function') return;
    const zipped = await pass('gzip');
    const gzip = zipped && (await zipped.gzip());
    if (!gzip || stamp !== this.stamp) return;
    this.sizes = { ...this.sizes, gzip };
    this.post({ t: 'gzip', stamp, gzip });
  }

  feedTiler(): void {
    this.feeds++;
    if (!this.tiler) return;
    const arrays = copyArrays(this.model);
    this.tiler.postMessage({ t: 'data', revision: this.revision, arrays }, [
      arrays.type.buffer,
      arrays.stride.buffer,
      arrays.start.buffer,
      arrays.coords.buffer,
      arrays.shapeStart.buffer,
      arrays.shape.buffer,
    ]);
  }

  summary(): Summary {
    const { model, meta } = this;
    const { stats } = model;
    return {
      revision: this.revision,
      stamp: this.stamp,
      // Also after the canonical spelling was asked for: the settings
      // are still each string's own.
      given: model.strings !== null && this.mode !== 'options',
      root: model.root,
      format: meta.format,
      name: meta.name,
      bytes: meta.bytes,
      features: model.count,
      empty: stats.empty,
      types: stats.types,
      positions: stats.positions,
      bounds: stats.bounds,
      hasZ: stats.hasZ,
      hasM: stats.hasM,
      sizes: this.sizes,
      notes: meta.notes,
      ...(this.one ? { whole: this.one.told } : {}),
    };
  }

  rows(start: number, end: number): Row[] {
    const { model, writing: w } = this;
    const rows: Row[] = [];
    for (let row = Math.max(0, start); row < Math.min(end, model.count); row++) {
      let string: string | null = null;
      try {
        string = stringAt(model, w, row);
      } catch {
        // The encoder refused this geometry: the row has no string.
      }
      rows.push({
        row,
        type: typeAt(model, row),
        positions: positionsAt(model, row),
        properties: model.props.get(row) || '{}',
        id: model.ids?.get(row) ? model.ids.get(row) : null,
        // A country's outline is a megabyte, and a list shows one line of it.
        string:
          string !== null && string.length > ROW_STRING ? string.slice(0, ROW_STRING) : string,
        chars: string?.length ?? 0,
      });
    }
    return rows;
  }
}
