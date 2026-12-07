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
  copyArrays,
  emptyModel,
  featureAt,
  positionsAt,
  typeAt,
  type Model,
} from './model.ts';
import { open } from './open.ts';
import {
  Sizer,
  geojsonRange,
  geojsonText,
  stringAt,
  stringsPreview,
  stringsRange,
} from './text.ts';
import type {
  Problem,
  Reply,
  Request,
  Root,
  Row,
  Sizes,
  Summary,
  Texts,
  TilerData,
} from './types.ts';

// A document with up to this many positions has its strings counted before
// the answer goes back, so the answer to a keystroke is complete. It takes
// about a microsecond per position. Above it the counts go first and the
// sizes follow.
const SYNC_POSITIONS = 30_000;

// Work this long, then let the messages in.
const SLICE_MS = 30;

interface Meta {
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
  private model: Model = emptyModel();
  private meta: Meta = { format: '', name: null, bytes: 0, notes: [] };
  private sizes: Sizes | null = null;
  private revision = 0;
  private precision = 6;
  private tiler: { postMessage(message: TilerData, transfer: Transferable[]): void } | null = null;
  private cancelled = new Set<number>();
  // Goes up when the document is replaced, so a count of the old one stops.
  private generation = 0;
  private codec: Codec;
  private post: (reply: Reply) => void;
  private pause: () => Promise<void>;

  /** `pause` resolves after the messages that are waiting have been handled. */
  constructor(codec: Codec, post: (reply: Reply) => void, pause: () => Promise<void>) {
    this.codec = codec;
    this.post = post;
    this.pause = pause;
  }

  /** Handles one request. The promise is for the tests; the worker ignores it. */
  async handle(m: Request): Promise<void> {
    switch (m.t) {
      case 'convert':
        return this.convert(m);
      case 'open':
        return this.open(m);
      case 'clear':
        this.install(emptyModel(), { format: '', name: null, bytes: 0, notes: [] });
        this.post({ t: 'done', id: m.id, ok: true, summary: null, texts: {}, ms: 0 });
        return;
      case 'cancel':
        this.cancelled.add(m.id);
        return;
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
      case 'text':
        this.post({
          t: 'value',
          id: m.id,
          value:
            m.format === 'geotini'
              ? stringsRange(this.model, this.codec, this.precision, m.start, m.end)
              : geojsonRange(this.model, m.start, m.end),
        });
        return;
      case 'tiler':
        this.tiler = m.port;
        this.feedTiler();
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
    try {
      if (m.format === 'geotini') {
        format = readListText(m.text, { builder, codec: this.codec });
        root = builder.count === 1 ? 'geometry' : 'geometries';
      } else {
        try {
          const sink = new GeoJsonSink(builder, note);
          root = readGeoJsonText(m.text, sink);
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
      this.post({ t: 'done', id: m.id, ok: false, problem: problemOf(e) });
      return;
    }
    this.precision = m.precision;
    const meta = { format, name: null, bytes: m.text.length, notes };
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
    const ctx: ImportContext = {
      builder,
      codec: this.codec,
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
        problem: cancelled ? { message: 'Cancelled.' } : problemOf(e),
        ...(cancelled ? { cancelled } : {}),
      });
      return;
    }
    this.precision = m.precision;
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
    this.sizes = null;
    this.revision++;
    this.generation++;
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
    const texts: Texts = { geojson: geojsonText(model) };
    if (model.stats.positions <= SYNC_POSITIONS) {
      const sizer = new Sizer(model, this.codec, this.precision);
      sizer.run(0, model.count);
      this.sizes = sizer.sizes;
      texts.geotini = sizer.text();
    } else texts.geotini = stringsPreview(model, this.codec, this.precision);
    return texts;
  }

  /** Sends the answer about a new document, then starts what follows it. */
  private installed(id: number, texts: Texts, t0: number): void {
    this.post({ t: 'done', id, ok: true, summary: this.summary(), texts, ms: now() - t0 });
    if (this.sizes === null) void this.measure();
  }

  /** Counts the strings of a big document a slice at a time. */
  private async measure(): Promise<void> {
    const { model, revision, generation } = this;
    const t0 = now();
    const sizer = new Sizer(model, this.codec, this.precision);
    let last = now();
    for (let row = 0; row < model.count;) {
      const to = Math.min(model.count, row + 256);
      sizer.run(row, to);
      row = to;
      if (now() - last >= SLICE_MS) {
        this.post({ t: 'sizing', revision, done: row, total: model.count });
        await this.pause();
        if (generation !== this.generation) return;
        last = now();
      }
    }
    this.sizes = sizer.sizes;
    this.post({
      t: 'sizes',
      revision,
      sizes: sizer.sizes,
      texts: { geotini: sizer.text() },
      ms: now() - t0,
    });
  }

  private feedTiler(): void {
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

  private summary(): Summary {
    const { model, meta } = this;
    const { stats } = model;
    return {
      revision: this.revision,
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
    };
  }

  private rows(start: number, end: number): Row[] {
    const { model } = this;
    const rows: Row[] = [];
    for (let row = Math.max(0, start); row < Math.min(end, model.count); row++) {
      let string: string | null = null;
      try {
        string = stringAt(model, this.codec, this.precision, row);
      } catch {
        // The encoder refused this geometry: the row has no string.
      }
      rows.push({
        row,
        type: typeAt(model, row),
        positions: positionsAt(model, row),
        properties: model.props.get(row) || '{}',
        id: model.ids?.get(row) ? model.ids.get(row) : null,
        string,
      });
    }
    return rows;
  }
}
