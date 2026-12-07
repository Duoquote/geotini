// The document as text: its strings and its GeoJSON, whole when they are
// small enough for a text box, and by range of rows at any size.

import type { Codec } from './context.ts';
import { featureAt, geometryAt, toGeoJson, type Model } from './model.ts';
import { pretty } from './pretty.ts';
import type { Sizes, TabText } from './types.ts';

/** A text box takes this many characters. Above it a tab shows a preview. */
export const TEXT_LIMIT = 200_000;
/** About how long a preview is, in characters and in rows. */
const PREVIEW = 20_000;
const PREVIEW_ROWS = 100;

// Strings this model's own encoder wrote are decoded without the limit that
// protects against strings from strangers.
const OWN = { maxPositions: Infinity };

/**
 * The geotini string of a row: the one it was read from, or its geometry
 * encoded now. Null when the row has no geometry. Throws what the encoder
 * throws when it refuses the geometry.
 */
export function stringAt(m: Model, codec: Codec, precision: number, row: number): string | null {
  if (m.strings) {
    const given = m.strings.get(row);
    if (given !== '') return given;
  }
  const g = geometryAt(m, row);
  return g ? codec.encode(g, { precision }) : null;
}

/** Counts the strings of a model, a range of rows at a time. */
export class Sizer {
  private chars = 0;
  private jsonChars = 0;
  private skipped = 0;
  private refused: string | undefined;
  // The strings themselves, for as long as they still fit a text box.
  private lines: string[] | null = [];
  private kept = 0;
  private model: Model;
  private codec: Codec;
  private precision: number;

  constructor(model: Model, codec: Codec, precision: number) {
    this.model = model;
    this.codec = codec;
    this.precision = precision;
  }

  run(from: number, to: number): void {
    const { model, codec, precision } = this;
    for (let row = from; row < to; row++) {
      let s: string | null;
      try {
        s = stringAt(model, codec, precision, row);
      } catch (e) {
        this.skipped++;
        this.refused ??= e instanceof Error ? e.message : String(e);
        continue;
      }
      if (s === null) {
        this.skipped++;
        continue;
      }
      this.chars += s.length;
      this.jsonChars += JSON.stringify(codec.decode(s, OWN)).length;
      if (this.lines) {
        this.kept += s.length + 1;
        if (this.kept > TEXT_LIMIT + 1) this.lines = null;
        else this.lines.push(s);
      }
    }
  }

  get sizes(): Sizes {
    const sizes: Sizes = { chars: this.chars, jsonChars: this.jsonChars, skipped: this.skipped };
    if (this.refused !== undefined) sizes.refused = this.refused;
    return sizes;
  }

  /** The strings as one text, or a preview when they are too many. */
  text(): TabText {
    if (this.lines) return { text: this.lines.join('\n'), complete: true, rows: this.model.count };
    return stringsPreview(this.model, this.codec, this.precision);
  }
}

/** The strings of rows `start` to `end`, one per line. A row without one is an empty line. */
export function stringsRange(
  m: Model,
  codec: Codec,
  precision: number,
  start: number,
  end: number,
): string {
  const lines: string[] = [];
  for (let row = Math.max(0, start); row < Math.min(end, m.count); row++) {
    let s: string | null = null;
    try {
      s = stringAt(m, codec, precision, row);
    } catch {
      // The encoder refused it: the row has no string.
    }
    lines.push(s ?? '');
  }
  return lines.join('\n');
}

export function stringsPreview(m: Model, codec: Codec, precision: number): TabText {
  const lines: string[] = [];
  let length = 0;
  let row = 0;
  for (; row < m.count && row < PREVIEW_ROWS && length < PREVIEW; row++) {
    let s: string | null = null;
    try {
      s = stringAt(m, codec, precision, row);
    } catch {
      // No string for this row.
    }
    s ??= '';
    // One huge geometry is cut: nobody reads a megabyte of string.
    if (s.length > PREVIEW) s = `${s.slice(0, PREVIEW)}...`;
    lines.push(s);
    length += s.length + 1;
  }
  return { text: lines.join('\n'), complete: false, rows: row };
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
  // Every number takes at least two characters and usually ten, so most
  // documents that won't fit are known without writing them out.
  if (m.coords.length * 2 + m.props.size <= TEXT_LIMIT) {
    const text = pretty(toGeoJson(m));
    if (text.length <= TEXT_LIMIT) return { text, complete: true, rows: m.count };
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
