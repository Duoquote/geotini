// The app's state, as signals. Components read them, the map subscribes to
// them, and nothing else holds a copy.
//
// There is one document. Each tab has its own text buffer: the one the user
// typed in is kept as typed, and the other is written from the document. A
// text that doesn't parse leaves the document, and the map, as they were.

import { batch, signal } from '@preact/signals';
import {
  detect,
  fromGeoJson,
  fromGeotini,
  pretty,
  toGeoJson,
  type Bounds,
  type Doc,
  type Format,
  type Problem,
} from '../codec/convert.ts';
import { codecNow, codecReady } from '../codec/load.ts';

export type { Doc, Format, Problem };

/** The tab that is open. */
export const tab = signal<Format>('geotini');

/** The text of each tab. */
export const texts = { geotini: signal(''), geojson: signal('') };

/** The document on the map, or null before there is one. */
export const doc = signal<Doc | null>(null);

/** Why the last edit didn't parse, and in which tab's text. */
export const problem = signal<(Problem & { format: Format }) | null>(null);

/** A note about the last edit, shown in the tab it names. */
export const notice = signal<{ format: Format; message: string } | null>(null);

/** Decimals kept when GeoJSON is encoded. 6 is about 10 cm. */
export const precision = signal(6);

/** Set to a document's bounds when the map should bring it into view. */
export const fitRequest = signal<Bounds | null>(null);

// Pasted text over this size is not processed on the main thread.
const MAX_TEXT = 2_000_000;

const other = (f: Format): Format => (f === 'geotini' ? 'geojson' : 'geotini');

function clear(): void {
  batch(() => {
    texts.geotini.value = '';
    texts.geojson.value = '';
    doc.value = null;
    problem.value = null;
    notice.value = null;
  });
}

function run(format: Format, typedIn: Format): void {
  const codec = codecNow();
  if (!codec) {
    // Typed before the codec chunk arrived: run when it has.
    codecReady.then(
      () => run(format, typedIn),
      () => {
        problem.value = {
          format,
          message: "The codec didn't load. Check the connection and reload the page.",
        };
      },
    );
    return;
  }
  const text = texts[format].value;
  if (text.length > MAX_TEXT) {
    problem.value = {
      format,
      message: `This is ${(text.length / 1e6).toFixed(1)} MB of text. Text over 2 MB can't be edited here yet.`,
    };
    return;
  }
  const result =
    format === 'geotini' ? fromGeotini(codec, text) : fromGeoJson(codec, text, precision.value);
  batch(() => {
    if (!result.ok) {
      problem.value = { format, ...result.problem };
      // The text went to the other tab and failed there: show it.
      if (format !== typedIn) tab.value = format;
      return;
    }
    const next = result.doc;
    const before = doc.value;
    doc.value = next;
    problem.value = null;
    texts[other(format)].value =
      format === 'geotini' ? pretty(toGeoJson(next)) : next.strings.join('\n');
    notice.value =
      format === typedIn
        ? null
        : {
            format: typedIn,
            message:
              format === 'geojson'
                ? 'That was GeoJSON, so this is its geotini string. The GeoJSON tab has what you pasted.'
                : 'That was a geotini string, so this is its GeoJSON. The geotini tab has what you pasted.',
          };
    // Bring it into view when it is new or moved, not on every keystroke
    // that leaves it in place.
    if (!before || String(before.bounds) !== String(next.bounds)) fitRequest.value = next.bounds;
  });
}

/**
 * The user changed the text of a tab. An empty box takes either format: text
 * that is clearly the other one goes to the other tab, and this one shows
 * the result.
 */
export function edit(format: Format, value: string): void {
  if (value.trim() === '') {
    clear();
    return;
  }
  const wasEmpty = texts[format].value.trim() === '';
  const looks = detect(value);
  const target = wasEmpty && looks === other(format) ? looks : format;
  texts[target].value = value;
  if (target !== format && value.length === 1) {
    // Typing, not pasting: carry on in the tab the text belongs to.
    tab.value = target;
    run(target, target);
    return;
  }
  run(target, format);
}

/** Counts the documents loaded whole, as opposed to edited. */
export const loads = signal(0);

/** Replace the document with GeoJSON from an example. */
export function load(geojson: unknown): void {
  batch(() => {
    clear();
    loads.value++;
    texts.geojson.value = pretty(geojson);
    run('geojson', 'geojson');
    tab.value = 'geotini';
  });
}
