// The document as text: its strings and its GeoJSON, whole when they are
// small enough for a text box, and by range of rows at any size.

import type { CanonicalTarget, EncodeOptions } from 'geotini';
import type { Codec } from './context.ts';
import { featureAt, geometryAt, toGeoJson, type Model } from './model.ts';
import { encodeOptions, target, type Options } from './options.ts';
import { pretty } from './pretty.ts';
import { JSON_LIMIT, TYPE_NAMES, type Sizes, type TabText, type TypeSizes } from './types.ts';

/**
 * A plain text box takes this many characters: the strings, above it, are
 * a list. The GeoJSON tab's editor takes JSON_LIMIT.
 */
export const TEXT_LIMIT = 200_000;
/** About how long a preview is, in characters and in rows. */
const PREVIEW = 20_000;
const PREVIEW_ROWS = 100;

/**
 * Strings this document already holds are read without the limits that
 * protect against strings from strangers: they passed them on the way in,
 * or our own encoder wrote them.
 */
export const OWN = { maxPositions: Infinity, maxLength: Infinity };

/**
 * Where a row's string comes from when the document was read from strings:
 *   given      the string that was given, as it is
 *   canonical  its canonical spelling at its own settings, `canonical(str)`
 *   options    written again at the options
 * A document that wasn't read from strings is always written at the options.
 */
export type Mode = 'given' | 'canonical' | 'options';

/** Everything that decides what a row's string is. */
export interface Writing {
  codec: Codec;
  mode: Mode;
  /** Whether the canonical encoder writes the strings. */
  canonical: boolean;
  encode: EncodeOptions;
  to: CanonicalTarget;
}

export const writing = (codec: Codec, options: Options, mode: Mode): Writing => ({
  codec,
  mode,
  canonical: options.encoder === 'size',
  encode: encodeOptions(options),
  to: target(options),
});

/**
 * The geotini string of a row. Null when the row has no geometry. Throws
 * what the encoder throws when it refuses the geometry.
 */
export function stringAt(m: Model, w: Writing, row: number): string | null {
  if (m.strings) {
    const given = m.strings.get(row);
    if (given !== '') {
      if (w.mode === 'given') return given;
      if (w.mode === 'canonical') return w.codec.canonical(given, OWN);
      // A string to a string at other settings is what `to` is for. It
      // writes what the canonical encoder writes for the decoded geometry.
      if (w.canonical) return w.codec.canonical(given, { ...OWN, to: w.to });
    }
  }
  const g = geometryAt(m, row);
  return g ? w.codec.encode(g, w.encode) : null;
}

const utf8 = new TextEncoder();

/** Counts the bytes of text through gzip, a piece at a time. */
export class Gzip {
  private size = 0;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private read: Promise<void>;

  constructor() {
    const stream = new CompressionStream('gzip');
    this.writer = stream.writable.getWriter() as WritableStreamDefaultWriter<Uint8Array>;
    const reader = stream.readable.getReader();
    this.read = (async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        this.size += (value as Uint8Array).byteLength;
      }
    })();
  }

  write(text: string): Promise<void> {
    return this.writer.write(utf8.encode(text));
  }

  async close(): Promise<number> {
    await this.writer.close();
    await this.read;
    return this.size;
  }
}

// Text waits for gzip until there is this much of it.
const GZIP_CHUNK = 1 << 19;

/**
 * Counts the strings of a model, a range of rows at a time: characters,
 * bytes as binary values, the same geometries as GeoJSON, each by geometry
 * type, and both texts through gzip.
 *
 * Gzip is about 70% of that work. For a big document it's a pass of its
 * own (`part`), after the counts: the 100 MB file has its numbers 0.7 s
 * after it is read where it took 2.5 s with gzip in the same pass, and the
 * gzipped sizes follow.
 */
export class Sizer {
  private chars = 0;
  private bytes = 0;
  private jsonChars = 0;
  private skipped = 0;
  private refused: string | undefined;
  private types: (TypeSizes | undefined)[] = [];
  private nonCanonical = 0;
  private firstNonCanonical = -1;
  // The strings themselves, for as long as they still fit a text box.
  private lines: string[] | null = [];
  private kept = 0;
  // What gzip hasn't been given yet. Null where there is no gzip.
  private zip: { strings: Gzip; json: Gzip } | null = null;
  private pending: [strings: string[], json: string[]] = [[], []];
  private waiting = 0;
  private model: Model;
  private w: Writing;
  private part: 'all' | 'count' | 'gzip';

  constructor(model: Model, w: Writing, part: 'all' | 'count' | 'gzip' = 'all') {
    this.model = model;
    this.w = w;
    this.part = part;
  }

  run(from: number, to: number): void {
    const { model, w, part } = this;
    const { codec } = w;
    const given = w.mode === 'given' ? model.strings : null;
    for (let row = from; row < to; row++) {
      let s: string | null;
      try {
        s = stringAt(model, w, row);
      } catch (e) {
        this.skipped++;
        this.refused ??= e instanceof Error ? e.message : String(e);
        continue;
      }
      if (s === null) {
        this.skipped++;
        continue;
      }
      const json = JSON.stringify(codec.decode(s, OWN));
      if (part !== 'count') {
        this.pending[0].push(s);
        this.pending[1].push(json);
        this.waiting += s.length + json.length;
        if (part === 'gzip') continue;
      }
      this.chars += s.length;
      this.jsonChars += json.length;
      // The value has the string's bits, 8 to a byte, and its own check.
      // Only a decoder knows where the bits end, so this is a decode too.
      this.bytes += codec.toValue(s, OWN).length;
      const type = (this.types[model.type[row]!] ??= { features: 0, chars: 0, jsonChars: 0 });
      type.features++;
      type.chars += s.length;
      type.jsonChars += json.length;
      if (given && given.get(row) !== '' && codec.canonical(s, OWN) !== s) {
        if (this.nonCanonical++ === 0) this.firstNonCanonical = row;
      }
      if (this.lines) {
        this.kept += s.length + 1;
        if (this.kept > TEXT_LIMIT + 1) this.lines = null;
        else this.lines.push(s);
      }
    }
  }

  /** True when enough text waits for gzip that `flush` should run. */
  get full(): boolean {
    return this.waiting > GZIP_CHUNK;
  }

  /** Gives gzip what has been counted since the last time. */
  async flush(): Promise<void> {
    if (this.waiting === 0) return;
    if (typeof CompressionStream !== 'function') {
      this.pending = [[], []];
      this.waiting = 0;
      return;
    }
    this.zip ??= { strings: new Gzip(), json: new Gzip() };
    const [strings, json] = this.pending;
    this.pending = [[], []];
    this.waiting = 0;
    // One string per line, and one geometry per line.
    await Promise.all([
      this.zip.strings.write(strings.join('\n') + '\n'),
      this.zip.json.write(json.join('\n') + '\n'),
    ]);
  }

  /** The two sizes through gzip, or null where the browser has no CompressionStream. */
  async gzip(): Promise<Sizes['gzip']> {
    await this.flush();
    if (!this.zip) return null;
    const [strings, json] = await Promise.all([this.zip.strings.close(), this.zip.json.close()]);
    return { strings, json };
  }

  get sizes(): Sizes {
    const byType: Sizes['byType'] = {};
    TYPE_NAMES.forEach((name, i) => {
      const t = this.types[i + 1];
      if (t) byType[name] = t;
    });
    const sizes: Sizes = {
      chars: this.chars,
      bytes: this.bytes,
      jsonChars: this.jsonChars,
      skipped: this.skipped,
      byType,
      gzip: null,
    };
    if (this.refused !== undefined) sizes.refused = this.refused;
    if (this.w.mode !== 'options' && this.model.strings) {
      sizes.nonCanonical = this.nonCanonical;
      if (this.nonCanonical > 0) sizes.firstNonCanonical = this.firstNonCanonical;
    }
    return sizes;
  }

  /** The strings as one text, or nothing of them when they are too many for a box. */
  text(): TabText {
    if (this.lines) return { text: this.lines.join('\n'), complete: true, rows: this.model.count };
    return TOO_LONG;
  }
}

/**
 * The geotini tab of a document too long for a text box: it has a list of
 * rows, fed by the range API, and no text.
 */
export const TOO_LONG: TabText = { text: '', complete: false, rows: 0 };

/** The strings of rows `start` to `end`, one per line. A row without one is an empty line. */
export function stringsRange(m: Model, w: Writing, start: number, end: number): string {
  const lines: string[] = [];
  for (let row = Math.max(0, start); row < Math.min(end, m.count); row++) {
    let s: string | null = null;
    try {
      s = stringAt(m, w, row);
    } catch {
      // The encoder refused it: the row has no string.
    }
    lines.push(s ?? '');
  }
  return lines.join('\n');
}

/** Rows `start` to `end` as a GeoJSON FeatureCollection, as text. */
export function geojsonRange(m: Model, start: number, end: number): string {
  const features = [];
  for (let row = Math.max(0, start); row < Math.min(end, m.count); row++) {
    features.push(featureAt(m, row));
  }
  return pretty({ type: 'FeatureCollection', features });
}

/** The document as GeoJSON text, or a preview when that is too long for a text box. */
export function geojsonText(m: Model): TabText {
  // Every number takes at least two characters and usually ten, and every
  // feature of several at least sixty around its geometry, so most
  // documents that won't fit are known without writing them out.
  if (m.coords.length * 2 + m.props.size + (m.count > 1 ? m.count * 60 : 0) <= JSON_LIMIT) {
    const text = pretty(toGeoJson(m));
    if (text.length <= JSON_LIMIT) return { text, complete: true, rows: m.count };
  }
  const parts: string[] = [];
  let length = 0;
  let row = 0;
  for (; row < m.count && row < PREVIEW_ROWS && length < PREVIEW; row++) {
    let part = pretty(featureAt(m, row), '    ');
    if (part.length > PREVIEW) part = `${part.slice(0, PREVIEW)}\n...`;
    parts.push(`    ${part}`);
    length += part.length;
  }
  const text = `{\n  "type": "FeatureCollection",\n  "features": [\n${parts.join(',\n')}`;
  return { text, complete: false, rows: row };
}
