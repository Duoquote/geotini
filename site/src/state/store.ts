// The app's state, as signals. Components read them, the map subscribes to
// them, and nothing else holds a copy.
//
// The document itself lives in the data worker. What is here is its
// summary: counts, bounds, sizes, where it came from. Each tab has a text
// buffer: the one the user typed in is kept as typed, and the other is
// written from the document. A text that doesn't parse leaves the document,
// and the map, as they were.

import { batch, computed, effect, signal } from '@preact/signals';
import * as data from '../data/client.ts';
import { DEFAULTS, normalize, sameDecoding, sameEncoding, type Options } from '../data/options.ts';
import { pretty } from '../data/pretty.ts';
import {
  WHOLE_POSITIONS,
  type Bounds,
  type History,
  type Problem,
  type Summary,
  type TabText,
  type TextFormat,
  type Texts,
  type Whole,
} from '../data/types.ts';
import { ensureTiler } from '../map/tiles.ts';
import { loadFiles } from '../ui/lazy.ts';
import { timings } from './timings.ts';

export type Format = TextFormat;
export type { Problem, Summary };

/** A tab of the panel: the two texts, and the table of features. */
export type Tab = Format | 'table';

/** The tab that is open. */
export const tab = signal<Tab>('geotini');

/** How many changes can be undone, and how many done again. */
export const history = signal<History>([0, 0]);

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

const OPTIONS_KEY = 'geotini:options';

function storedOptions(): Options {
  try {
    return normalize(JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? 'null'));
  } catch {
    // No storage, or something in it that isn't JSON.
    return DEFAULTS;
  }
}

/**
 * How strings are written and read: the precisions, the check, the
 * encoder, and what the decoder is told. Kept between visits.
 */
export const options = signal<Options>(storedOptions());

/** The row that is selected, in the list and on the map. Null for none. */
export const selected = signal<number | null>(null);

/** Goes up when the selection was made on the map, so the list brings its row into view. */
export const revealed = signal(0);

/** Set to a feature's bounds when the map should go to it. */
export const focusRequest = signal<Bounds | null>(null);

export type View = 'text' | 'list';

// What the user picked for this document, or null while they haven't.
const viewChoice = signal<View | null>(null);

// Strings that were typed stay in their box however many they are. An
// opened document with more than this many starts as a list.
const LIST_ABOVE = 200;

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

/**
 * How the geotini tab shows the strings: as text in a box, or as a list of
 * rows. A document too long for a box has only the list, and one geometry
 * has only the box.
 */
export const view = computed<View>(() => {
  const d = doc.value;
  if (partial.geotini.value !== null) return 'list';
  if (!d || d.features < 2) return 'text';
  return viewChoice.value ?? (opened.value && d.features > LIST_ABOVE ? 'list' : 'text');
});

/** True when the strings can be shown either way. */
export const viewable = computed(
  () => partial.geotini.value === null && (doc.value?.features ?? 0) > 1,
);

export function setView(v: View): void {
  viewChoice.value = v;
}

/**
 * What the geotini tab writes for a document of several features: one
 * string for all of it, or a string for each feature.
 */
export type Mode = 'whole' | 'each';

const MODE_KEY = 'geotini:mode';

function storedMode(): Mode {
  try {
    return localStorage.getItem(MODE_KEY) === 'each' ? 'each' : 'whole';
  } catch {
    return 'whole';
  }
}

// What was picked last, kept between visits, and what holds for this
// document: picked for it, or set by typing several strings into the box.
const modePref = signal<Mode>(storedMode());
const modeChoice = signal<Mode | null>(null);

/**
 * A document of more positions than this starts with a string per feature,
 * whatever was picked last. `?whole=N` in the address sets it: the tests
 * get the path of a big document with a smaller file that way.
 */
export const WHOLE_ABOVE = Number(
  new URLSearchParams(location.search).get('whole') ?? WHOLE_POSITIONS,
);

/**
 * How the document is shown. One geometry is its own string either way,
 * so this says `each` for it.
 */
export const mode = computed<Mode>(() => {
  const d = doc.value;
  if (!d || d.features < 2) return 'each';
  return modeChoice.value ?? (d.positions > WHOLE_ABOVE ? 'each' : modePref.value);
});

/** True when a document is shown a string per feature only because of its size. */
export const tooBig = computed(
  () =>
    modeChoice.value === null &&
    modePref.value === 'whole' &&
    (doc.value?.features ?? 0) > 1 &&
    (doc.value?.positions ?? 0) > WHOLE_ABOVE,
);

/**
 * The document as one string, as the worker last wrote it: for the strings
 * of its `stamp`, which may be older than the document's.
 */
export const whole = signal<Whole | null>(null);

/** How far the one string of a big document is, 0 to 1, or null when none is being written. */
export const wholing = signal<number | null>(null);

/** The one string of the document as it is now, when it is shown that way and written. */
export const one = computed<Whole | null>(() => {
  const w = whole.value;
  return w && mode.value === 'whole' && w.stamp === doc.value?.stamp ? w : null;
});

/** All of the one string, for copying one the box has only the start of. */
export const wholeString = (): Promise<string | null> => data.one('string');

/**
 * Text typed over the one string that isn't the document: on its way to
 * the worker, or refused. The box shows it. The strings of the features
 * stay what they were, in `texts.geotini`.
 */
export const draft = signal<string | null>(null);

export function setMode(m: Mode): void {
  batch(() => {
    modeChoice.value = m;
    modePref.value = m;
    // The box shows the document again, not what was typed over it.
    if (draft.peek() !== null) {
      draft.value = null;
      problem.value = null;
    }
  });
  if (m === 'whole') {
    wholeStart = performance.now();
    timings.wholeSteps = 0;
    delete timings.whole;
    delete timings.wholeString;
  }
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    // Private mode or storage turned off: the choice lasts for this visit.
  }
}

// When one string was last asked for, for the timing of a big document.
let wholeStart = 0;

// The worker is told up to which size a document is one string here, so
// that a small one's string comes in the answer that brings the document:
// any size when this document was asked for that way, and none when a
// string per feature was.
effect(() => {
  const picked = modeChoice.value ?? modePref.value;
  data.whole(picked === 'each' ? 0 : modeChoice.value ? Infinity : WHOLE_ABOVE);
});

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
  // The document wrote its strings: nothing typed over them is left.
  if (format === 'geotini') draft.value = null;
}

/**
 * `edited` when the document is the one before with an edit made to it:
 * the selection is the edit's to say, and the map stays where it is.
 */
function show(
  summary: Summary | null,
  written: Texts,
  keep: Format | null,
  fit: boolean,
  edited = false,
): void {
  const before = doc.peek();
  doc.value = summary;
  typed = keep;
  shownWith = options.peek();
  if (summary?.whole) whole.value = summary.whole;
  wholing.value = null;
  if (!edited && summary?.revision !== before?.revision) {
    selected.value = null;
    focusRequest.value = null;
  }
  for (const format of ['geotini', 'geojson'] as const) {
    const t = written[format];
    if (!t || format === keep) continue;
    // The strings of a long document are a list of rows with no text, so
    // there is nothing to lay out.
    if (t.complete || format === 'geotini') {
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
  if (fit || (!edited && (!before || String(before.bounds) !== String(summary.bounds)))) {
    fitRequest.value = summary.bounds;
  }
}

// Every answer about the document says what can be undone.
export function seen(result: data.Done): void {
  if (result.ok && result.history) history.value = result.history;
}

/**
 * Shows the answer to an edit, an undo or a redo (state/edits.ts): the
 * summary, both texts written from the document, and the row to select.
 */
export function applied(result: data.Done & { ok: true }): void {
  batch(() => {
    seen(result);
    // Nothing changed: an undo with nothing to undo.
    if (result.summary && result.summary.revision === doc.peek()?.revision) return;
    show(result.summary, result.texts, null, false, true);
    problem.value = null;
    notice.value = null;
    if (!result.summary) {
      for (const format of ['geotini', 'geojson'] as const) {
        writes[format]++;
        texts[format].value = '';
        partial[format].value = null;
      }
      opened.value = false;
    }
    if (result.select !== undefined) {
      selected.value = result.summary ? result.select : null;
      if (result.select !== null) revealed.value++;
    }
  });
}

data.listeners.sizing = (stamp, done, total) => {
  if (doc.peek()?.stamp !== stamp) return;
  timings.sizingSteps = (timings.sizingSteps ?? 0) + 1;
  sizing.value = total > 0 ? done / total : 1;
};

data.listeners.sizes = (stamp, sizes, written, ms) => {
  const d = doc.peek();
  if (d?.stamp !== stamp) return;
  timings.sizes = ms;
  if (reencodeStart > 0) {
    timings.reencode = performance.now() - reencodeStart;
    reencodeStart = 0;
  }
  batch(() => {
    doc.value = { ...d, sizes };
    sizing.value = null;
    const t = written.geotini;
    if (t && typed !== 'geotini') write('geotini', t);
  });
};

data.listeners.gzip = (stamp, gzip) => {
  const d = doc.peek();
  if (d?.stamp === stamp && d.sizes) doc.value = { ...d, sizes: { ...d.sizes, gzip } };
};

data.listeners.wholing = (stamp, done) => {
  if (doc.peek()?.stamp !== stamp) return;
  timings.wholeSteps = (timings.wholeSteps ?? 0) + 1;
  wholing.value = done;
};

data.listeners.whole = (w) => {
  // Kept whatever its stamp: `one` shows it only for the strings it is of.
  whole.value = w;
  if (w.stamp !== doc.peek()?.stamp) return;
  // A long string comes first, and its sizes in a second message.
  const done = !w.ok || w.jsonChars !== null;
  if (done) wholing.value = null;
  if (wholeStart === 0) return;
  const ms = performance.now() - wholeStart;
  timings.wholeString ??= ms;
  if (done) {
    timings.whole = ms;
    wholeStart = 0;
  }
};

// The options the strings on screen were written at.
let shownWith: Options = options.peek();
// When the options last changed, for the timing of a big document.
let reencodeStart = 0;

// Conversions of typed text go to the worker one at a time. While one is
// out, only the newest text waits: a slow conversion never builds a queue
// of keystrokes behind it.
// `text` when it isn't the tab's own: what was typed over the one string.
// `hand` when it was typed or pasted into a box, and not put there by a
// link or a paste beside the boxes.
type Convert = {
  kind: 'convert';
  format: Format;
  typedIn: Format;
  text?: string;
  hand?: boolean;
};
type Job = { kind: 'clear' } | Convert | { kind: 'options' } | { kind: 'canonical' };
let next: Job | null = null;
let busy = false;

// Whether the text the document was read from was typed into a box.
let byHand = false;

/** What a text that became the document means for the geotini tab's box. */
function adopt(job: Convert, features: number): void {
  byHand = job.hand === true;
  if (!byHand) {
    // A new document from somewhere else: it is shown the way that was
    // picked last, and nothing typed is left.
    modeChoice.value = null;
    draft.value = null;
  } else if (job.format === 'geotini' && features > 1) {
    // Several strings typed into the box stay in it as they were typed: a
    // box that turned them into one string under the caret would be no
    // box to type in.
    modeChoice.value = 'each';
  }
  // Text typed over the one string is the tab's text from here on, as
  // anything typed there is.
  if (job.text === undefined) return;
  writes.geotini++;
  texts.geotini.value = job.text;
  partial.geotini.value = null;
  if (draft.peek() === job.text) draft.value = null;
}

// What was typed while an answer was awaited. A function, because the
// compiler can't know that an await lets `next` change.
const newer = (): Job | null => next;

async function pump(): Promise<void> {
  busy = true;
  // An answer that arrived while newer text was waiting. It is applied
  // only if the newer text turns out not to parse, since the worker holds
  // that document by then.
  let held: { result: data.Done & { ok: true }; job: Convert } | null = null;
  while (next) {
    const job = next;
    next = null;
    if (job.kind === 'clear') {
      seen(await data.clear());
      held = null;
      if (!newer()) show(null, {}, null, false);
      continue;
    }
    if (job.kind !== 'convert') {
      // The same document, its strings written another way. The GeoJSON
      // tab keeps what was typed in it; the geotini tab is written again.
      const sent = options.peek();
      const result = job.kind === 'options' ? await data.reencode(sent) : await data.canonicalize();
      seen(result);
      if (!newer() && result.ok) {
        batch(() => {
          show(result.summary, result.texts, typed === 'geojson' ? typed : null, false);
          shownWith = sent;
          problem.value = null;
          notice.value = null;
        });
      }
      continue;
    }
    const result = await data.convert(
      job.format,
      job.text ?? texts[job.format].peek(),
      options.peek(),
      // Typed over the one string of several features, which it replaces.
      job.text !== undefined,
    );
    seen(result);
    if (newer()) {
      if (result.ok) held = { result, job };
      continue;
    }
    batch(() => {
      if (!result.ok) {
        if (held) {
          adopt(held.job, held.result.summary?.features ?? 0);
          show(held.result.summary, held.result.texts, held.job.format, false);
        }
        problem.value = { format: job.format, ...result.problem };
        // The text went to the other tab and failed there: show it.
        if (job.format !== job.typedIn) tab.value = job.format;
        return;
      }
      timings.convert = result.ms;
      opened.value = false;
      adopt(job, result.summary?.features ?? 0);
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
    // A text that didn't parse left the document as it was, and with the
    // strings of the options before.
    const d = doc.peek();
    if (!newer() && d && !d.given && !sameEncoding(shownWith, options.peek())) {
      next = { kind: 'options' };
    }
  }
  busy = false;
}

function run(job: Job): void {
  // Typing replaces whatever was being read.
  if (job.kind === 'convert' || job.kind === 'clear') cancelLoad();
  // Text that waits to be converted is converted at the newest options
  // anyway, and must not be dropped for a job that only writes again.
  if (next && (next.kind === 'convert' || next.kind === 'clear') && job.kind !== next.kind) {
    if (job.kind === 'options' || job.kind === 'canonical') return;
  }
  next = job;
  if (!busy) void pump();
}

/**
 * Changes options. The strings of the document are written again in the
 * data worker, and a geotini text that was typed is read again when what
 * the decoder is told has changed.
 */
export function setOptions(patch: Partial<Options>): void {
  const before = options.peek();
  const after = normalize({ ...before, ...patch });
  options.value = after;
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(after));
  } catch {
    // Private mode or storage turned off: the options last for this visit.
  }
  // What was typed over the one string and refused is read again too.
  const over = draft.peek();
  const text = over ?? texts.geotini.peek();
  const failing = problem.peek()?.format === 'geotini';
  if (!sameDecoding(before, after) && (typed === 'geotini' || failing) && text.trim() !== '') {
    run({
      kind: 'convert',
      format: 'geotini',
      typedIn: 'geotini',
      hand: byHand || over !== null,
      ...(over === null ? {} : { text: over }),
    });
    return;
  }
  if (!sameEncoding(before, after) && doc.peek()) writeAgain();
}

/** Writes the strings of the document again at the options, the given ones included. */
export function writeAgain(): void {
  reencodeStart = performance.now();
  timings.sizingSteps = 0;
  delete timings.reencode;
  run({ kind: 'options' });
}

/** Replaces strings that were given by their canonical spelling, each at its own settings. */
export function useCanonical(): void {
  run({ kind: 'canonical' });
}

/**
 * Selects a row, or nothing. A row picked on the map is brought into view
 * in the list, and the map goes to a row picked in the list.
 */
export function select(row: number | null, from: 'map' | 'list'): void {
  selected.value = row;
  if (row === null) return;
  if (from === 'map') {
    // One string has no row to show: it stays as it is.
    if (mode.peek() === 'each' && viewable.peek()) viewChoice.value = 'list';
    revealed.value++;
    return;
  }
  void data.bounds(row).then((bounds) => {
    if (bounds && selected.peek() === row) focusRequest.value = bounds;
  });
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
    selected.value = null;
    viewChoice.value = null;
    modeChoice.value = null;
    draft.value = null;
  });
  run({ kind: 'clear' });
}

/** Leaves no document: the empty box again. */
export const reset = clear;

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
  if (format === 'geotini' && (mode.peek() === 'whole' || draft.peek() !== null)) {
    // Typed over the one string of several features. It replaces them when
    // it is a document, and until then the box keeps it apart from theirs.
    batch(() => {
      draft.value = value;
      loadError.value = null;
    });
    run({ kind: 'convert', format, typedIn: format, text: value, hand: true });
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
  run({
    kind: 'convert',
    format: target,
    typedIn: target !== format && value.length === 1 ? target : format,
    hand: true,
  });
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
    viewChoice.value = null;
    modeChoice.value = null;
  });
  run({ kind: 'convert', format: 'geojson', typedIn: 'geojson' });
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

/**
 * For ui/Files.tsx, before it reads a file: whatever was being read is
 * stopped, and text that waited to be converted is dropped.
 */
export function reading(): void {
  cancelLoad();
  next = null;
}

/** For ui/Files.tsx: a file was read, and the worker has its document. */
export function wasRead(result: data.Done & { ok: true }, after?: string): void {
  timings.read = result.ms;
  opened.value = true;
  loads.value++;
  viewChoice.value = null;
  modeChoice.value = null;
  problem.value = null;
  const shown = tab.peek();
  notice.value = after ? { format: shown === 'table' ? 'geotini' : shown, message: after } : null;
  show(result.summary, result.texts, null, true);
}

// What reads a file and shows it being read is a chunk of its own, which
// comes with the first file: ui/Files.tsx.
function files(then: (m: typeof import('../ui/Files.tsx')) => void): void {
  void loadFiles().then(then, () => {
    const shown = tab.peek();
    notice.value = {
      format: shown === 'table' ? 'geotini' : shown,
      message:
        "The part of the page that opens files didn't load. Check the connection and try again.",
    };
  });
}

/** Opens a file, or text too long or too foreign for a box. */
export const open = (source: Source): void => files((m) => m.open(source));

/** Opens what a file picker or a drop gave. One document at a time. */
export const openFiles = (list: File[]): void => files((m) => m.openFiles(list));

/**
 * Text pasted into an empty box. Returns true when it was taken from here:
 * text too long for a box, or in a format a box doesn't hold.
 */
export function paste(text: string, limit = BOX_LIMIT): boolean {
  if (text.trim() === '') return false;
  if (text.length <= limit && detect(text) !== 'unknown') return false;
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
  run({ kind: 'convert', format: looks, typedIn: looks });
}
