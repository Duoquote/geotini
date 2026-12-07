// The app's state, as signals. Components read them, the map subscribes to
// them, and nothing else holds a copy.
//
// The document itself lives in the data worker. What is here is its
// summary: counts, bounds, sizes, where it came from. Each tab has a text
// buffer: the one the user typed in is kept as typed, and the other is
// written from the document. A text that doesn't parse leaves the document,
// and the map, as they were.

import { batch, signal } from '@preact/signals';
import * as data from '../data/client.ts';
import { pretty } from '../data/pretty.ts';
import type { Bounds, Problem, Summary, TabText, TextFormat, Texts } from '../data/types.ts';
import { ensureTiler } from '../map/tiles.ts';
import { timings } from './timings.ts';

export type Format = TextFormat;
export type { Problem, Summary };

/** The tab that is open. */
export const tab = signal<Format>('geotini');

/** The text of each tab. */
export const texts = { geotini: signal(''), geojson: signal('') };

/**
 * For a tab whose text is too long for a box: how many features of the
 * document its text holds. Null when the text is all of it.
 */
export const partial = {
  geotini: signal<number | null>(null),
  geojson: signal<number | null>(null),
};

/** The summary of the document, or null before there is one. */
export const doc = signal<Summary | null>(null);

/** True when the document came from a file or an import, not from typing. */
export const opened = signal(false);

/** How far counting the strings of a big document is, 0 to 1, or null when it isn't running. */
export const sizing = signal<number | null>(null);

/** Why the last edit didn't parse, and in which tab's text. */
export const problem = signal<(Problem & { format: Format }) | null>(null);

/** A note about the last edit, shown in the tab it names. */
export const notice = signal<{ format: Format; message: string } | null>(null);

/** Decimals kept when GeoJSON is encoded. 6 is about 10 cm. */
export const precision = signal(6);

/** Set to a document's bounds when the map should bring it into view. */
export const fitRequest = signal<Bounds | null>(null);

/** Counts the documents loaded whole, as opposed to edited. */
export const loads = signal(0);

export interface Loading {
  id: number;
  name: string;
  /** Bytes read so far, and in all. */
  done: number;
  total: number;
  features: number;
  cancelling: boolean;
}

/** The file being read, or null. */
export const loading = signal<Loading | null>(null);

/** A big file on a phone waits here for a yes. */
export const asking = signal<Source | null>(null);

/** Why the last file didn't open. */
export const loadError = signal<{ name: string; problem: Problem } | null>(null);

// Text over this many characters doesn't go into a text box. It is wrapped
// in a Blob and read the way a file is.
export const BOX_LIMIT = 200_000;
// On a phone, ask before reading a file bigger than this.
const ASK_ABOVE = 50_000_000;

const other = (f: Format): Format => (f === 'geotini' ? 'geojson' : 'geotini');

/** What a text looks like, without parsing it. */
export function detect(text: string): Format | 'empty' | 'unknown' {
  const t = text.trimStart();
  if (t === '') return 'empty';
  const first = t.charCodeAt(0);
  if (first === 0x7b || first === 0x5b) return 'geojson';
  return /^[\sA-Za-z0-9_-]+$/.test(t) ? 'geotini' : 'unknown';
}

// The tab the document's text was typed in, which the document must not
// write over.
let typed: Format | null = null;

// How many times each tab's text was written, so that a text put in late
// knows whether something newer got there first.
const writes = { geotini: 0, geojson: 0 };

function write(format: Format, t: TabText): void {
  writes[format]++;
  texts[format].value = t.text;
  partial[format].value = t.complete ? null : t.rows;
}

function show(summary: Summary | null, written: Texts, keep: Format | null, fit: boolean): void {
  const before = doc.peek();
  doc.value = summary;
  typed = keep;
  for (const format of ['geotini', 'geojson'] as const) {
    const t = written[format];
    if (!t || format === keep) continue;
    if (t.complete) {
      write(format, t);
      continue;
    }
    // The start of a long text goes in one frame after the counts. Laying
    // out its 20 kB takes a phone's main thread about 40 ms, and so does
    // everything else a new document changes in the panel: in one frame
    // the two were a task of 80 ms.
    const stamp = ++writes[format];
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (writes[format] === stamp) write(format, t);
      }, 0),
    );
  }
  sizing.value = summary && !summary.sizes ? 0 : null;
  if (!summary) return;
  // The tiler worker starts with the first document.
  ensureTiler();
  // Bring it into view when it is new or moved, not on every keystroke
  // that leaves it in place.
  if (fit || !before || String(before.bounds) !== String(summary.bounds)) {
    fitRequest.value = summary.bounds;
  }
}

data.listeners.sizing = (revision, done, total) => {
  if (doc.peek()?.revision === revision) sizing.value = total > 0 ? done / total : 1;
};

data.listeners.sizes = (revision, sizes, written, ms) => {
  const d = doc.peek();
  if (d?.revision !== revision) return;
  timings.sizes = ms;
  batch(() => {
    doc.value = { ...d, sizes };
    sizing.value = null;
    const t = written.geotini;
    if (t && typed !== 'geotini') write('geotini', t);
  });
};

// Conversions of typed text go to the worker one at a time. While one is
// out, only the newest text waits: a slow conversion never builds a queue
// of keystrokes behind it.
type Job = { clear: true } | { clear?: false; format: Format; typedIn: Format };
let next: Job | null = null;
let busy = false;

// What was typed while an answer was awaited. A function, because the
// compiler can't know that an await lets `next` change.
const newer = (): Job | null => next;

async function pump(): Promise<void> {
  busy = true;
  // An answer that arrived while newer text was waiting. It is applied
  // only if the newer text turns out not to parse, since the worker holds
  // that document by then.
  let held: { result: data.Done & { ok: true }; job: Job & { clear?: false } } | null = null;
  while (next) {
    const job = next;
    next = null;
    if (job.clear) {
      await data.clear();
      held = null;
      if (!newer()) show(null, {}, null, false);
      continue;
    }
    const result = await data.convert(job.format, texts[job.format].peek(), precision.peek());
    if (newer()) {
      if (result.ok) held = { result, job };
      continue;
    }
    batch(() => {
      if (!result.ok) {
        if (held) show(held.result.summary, held.result.texts, held.job.format, false);
        problem.value = { format: job.format, ...result.problem };
        // The text went to the other tab and failed there: show it.
        if (job.format !== job.typedIn) tab.value = job.format;
        return;
      }
      timings.convert = result.ms;
      opened.value = false;
      show(result.summary, result.texts, job.format, false);
      problem.value = null;
      notice.value =
        job.format === job.typedIn
          ? null
          : {
              format: job.typedIn,
              message:
                job.format === 'geojson'
                  ? 'That was GeoJSON, so this is its geotini string. The GeoJSON tab has what you pasted.'
                  : 'That was a geotini string, so this is its GeoJSON. The geotini tab has what you pasted.',
            };
    });
    held = null;
  }
  busy = false;
}

function run(job: Job): void {
  // Typing replaces whatever was being read.
  cancelLoad();
  next = job;
  if (!busy) void pump();
}

function clear(): void {
  batch(() => {
    writes.geotini++;
    writes.geojson++;
    texts.geotini.value = '';
    texts.geojson.value = '';
    partial.geotini.value = null;
    partial.geojson.value = null;
    doc.value = null;
    opened.value = false;
    sizing.value = null;
    problem.value = null;
    notice.value = null;
    loadError.value = null;
  });
  run({ clear: true });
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
  batch(() => {
    writes[target]++;
    texts[target].value = value;
    partial[target].value = null;
    loadError.value = null;
    if (target !== format && value.length === 1) {
      // Typing, not pasting: carry on in the tab the text belongs to.
      tab.value = target;
    }
  });
  run({ format: target, typedIn: target !== format && value.length === 1 ? target : format });
}

/** Replace the document with GeoJSON from an example. */
export function load(geojson: unknown): void {
  batch(() => {
    loads.value++;
    writes.geojson++;
    texts.geojson.value = pretty(geojson);
    partial.geojson.value = null;
    problem.value = null;
    notice.value = null;
    loadError.value = null;
    tab.value = 'geotini';
  });
  run({ format: 'geojson', typedIn: 'geojson' });
}

/** Stops the file that is being read. The document stays what it was. */
export function cancelLoad(): void {
  asking.value = null;
  const l = loading.peek();
  if (!l || l.cancelling) return;
  data.cancel(l.id);
  loading.value = { ...l, cancelling: true };
}

export interface Source {
  blob: Blob;
  /** The file's name, or '' for pasted text. */
  name: string;
  /** The other files of a Shapefile, by extension. */
  parts?: Record<string, Blob>;
  /** Something to say once it is open. */
  after?: string;
}

function read(source: Source): void {
  const { blob, name } = source;
  cancelLoad();
  next = null;
  const options: Parameters<typeof data.open>[4] = {};
  if (source.parts) options.parts = source.parts;
  // For the benchmarks: ?parse=whole reads GeoJSON with one JSON.parse.
  if (new URLSearchParams(location.search).get('parse') === 'whole') options.whole = true;
  const { id, done } = data.open(
    blob,
    name,
    precision.peek(),
    (p) => {
      const l = loading.peek();
      if (l?.id === id)
        loading.value = { ...l, done: p.done, total: p.total, features: p.features };
    },
    options,
  );
  batch(() => {
    loadError.value = null;
    loading.value = { id, name, done: 0, total: blob.size, features: 0, cancelling: false };
  });
  void done.then((result) => {
    batch(() => {
      if (loading.peek()?.id === id) loading.value = null;
      if (!result.ok) {
        if (!result.cancelled) loadError.value = { name, problem: result.problem };
        return;
      }
      // A file that finished before its cancel arrived is the document
      // anyway: the worker has it.
      timings.read = result.ms;
      opened.value = true;
      loads.value++;
      problem.value = null;
      notice.value = source.after ? { format: tab.peek(), message: source.after } : null;
      show(result.summary, result.texts, null, true);
    });
  });
}

/** Opens a file, or text too long or too foreign for a box. */
export function open(source: Source): void {
  if (source.blob.size > ASK_ABOVE && matchMedia('(pointer: coarse)').matches) {
    cancelLoad();
    asking.value = source;
    return;
  }
  read(source);
}

/** The answer to `asking`. */
export function answer(yes: boolean): void {
  const source = asking.peek();
  asking.value = null;
  if (source && yes) read(source);
}

/** Opens what a file picker or a drop gave. One document at a time. */
export function openFiles(files: File[]): void {
  const [first] = files;
  if (!first) return;
  // The files of a Shapefile dropped together are one document.
  const shp = files.find((f) => /\.shp$/i.test(f.name));
  if (shp) {
    const stem = shp.name.slice(0, -4).toLowerCase();
    const parts: Record<string, Blob> = {};
    for (const f of files) {
      const m = /^(.*)\.(dbf|prj|cpg)$/i.exec(f.name);
      if (m?.[1]?.toLowerCase() === stem && m[2]) parts[m[2].toLowerCase()] = f;
    }
    open({ blob: shp, name: shp.name, parts });
    return;
  }
  const source: Source = { blob: first, name: first.name };
  if (files.length > 1) {
    source.after = `This is ${first.name}, the first of the ${files.length} files. The playground holds one document at a time.`;
  }
  open(source);
}

/**
 * Text pasted into an empty box. Returns true when it was taken from here:
 * text too long for a box, or in a format a box doesn't hold.
 */
export function paste(text: string): boolean {
  if (text.trim() === '') return false;
  if (text.length <= BOX_LIMIT && detect(text) !== 'unknown') return false;
  open({ blob: new Blob([text]), name: '' });
  return true;
}

/**
 * Text that replaces the document whatever is in the boxes: a paste with the
 * focus outside them, or into a box that only shows the start of a big
 * document.
 */
export function replaceWith(text: string): void {
  if (paste(text)) return;
  const looks = detect(text);
  if (looks !== 'geotini' && looks !== 'geojson') return;
  batch(() => {
    writes[looks]++;
    texts[looks].value = text;
    partial[looks].value = null;
    loadError.value = null;
    tab.value = looks;
  });
  run({ format: looks, typedIn: looks });
}
