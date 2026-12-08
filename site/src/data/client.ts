// The main thread's end of the data worker: requests with an id, answers
// matched by that id. The worker starts with the first module of the page,
// so it is up by the time anything is typed.

import type { Options } from './options.ts';
import type {
  Bounds,
  Form,
  History,
  Inspection,
  Problem,
  Reply,
  Request,
  Row,
  Sizes,
  Summary,
  TextFormat,
  Texts,
  Whole,
} from './types.ts';

export type Done =
  | {
      ok: true;
      summary: Summary | null;
      texts: Texts;
      ms: number;
      history?: History;
      select?: number | null;
    }
  | { ok: false; problem: Problem; cancelled?: boolean };

export interface Progress {
  done: number;
  total: number;
  features: number;
}

interface Waiting {
  resolve(value: never): void;
  progress?: (p: Progress) => void;
  /** What the request resolves to when the worker is gone. */
  gone: unknown;
}

const waiting = new Map<number, Waiting>();
let nextId = 1;

/**
 * Called while the strings of a big document are counted, when they are,
 * and when the sizes through gzip of a small one are in. `stamp` says which
 * strings: the summary of the document has the same number.
 */
export const listeners: {
  sizing?: (stamp: number, done: number, total: number) => void;
  sizes?: (stamp: number, sizes: Sizes, texts: Texts, ms: number) => void;
  gzip?: (stamp: number, gzip: NonNullable<Sizes['gzip']>) => void;
  /** The document as one string: how far a long one is, 0 to 1, and the string. */
  wholing?: (stamp: number, done: number) => void;
  whole?: (whole: Whole) => void;
} = {};

const DEAD: Done = {
  ok: false,
  problem: { message: "The page's worker stopped. Reload the page to go on." },
};

function start(): Worker {
  const w = new Worker(new URL('./data.worker.ts', import.meta.url), {
    type: 'module',
    name: 'data',
  });
  w.onmessage = (e: MessageEvent<Reply>) => {
    const m = e.data;
    switch (m.t) {
      case 'progress':
        waiting.get(m.id)?.progress?.(m);
        return;
      case 'sizing':
        listeners.sizing?.(m.stamp, m.done, m.total);
        return;
      case 'sizes':
        listeners.sizes?.(m.stamp, m.sizes, m.texts, m.ms);
        return;
      case 'gzip':
        listeners.gzip?.(m.stamp, m.gzip);
        return;
      case 'wholing':
        listeners.wholing?.(m.stamp, m.done);
        return;
      case 'whole':
        listeners.whole?.(m.whole);
        return;
      default: {
        const w = waiting.get(m.id);
        waiting.delete(m.id);
        // A value for rows, a feature or a text; the whole message for the rest.
        w?.resolve((m.t === 'value' ? m.value : m) as never);
      }
    }
  };
  w.onerror = () => {
    // The script didn't load or threw at its top: nothing will be answered.
    for (const [, w] of waiting) w.resolve(w.gone as never);
    waiting.clear();
    dead = true;
  };
  return w;
}

const ANSWERS = new Set([
  'feature',
  'bounds',
  'inspect',
  'form',
  'columns',
  'order',
  'pick',
  'export',
  'one',
]);

let dead = false;
const worker = start();

function ask<T>(
  request: Request & { id: number },
  progress?: (p: Progress) => void,
  transfer: Transferable[] = [],
): Promise<T> {
  // The requests that change the document say why they couldn't. The ones
  // that ask about it get nothing.
  const gone =
    request.t === 'rows' ? [] : request.t === 'text' ? '' : ANSWERS.has(request.t) ? null : DEAD;
  if (dead) return Promise.resolve(gone as T);
  return new Promise<T>((resolve) => {
    waiting.set(request.id, progress ? { resolve, progress, gone } : { resolve, gone });
    worker.postMessage(request, transfer);
  });
}

/** Text from a tab's box becomes the document. `apart`: as a step of undo of its own. */
export const convert = (
  format: TextFormat,
  text: string,
  options: Options,
  apart = false,
): Promise<Done> => ask({ t: 'convert', id: nextId++, format, text, options, apart });

/** A file becomes the document. The id is what `cancel` takes. */
export function open(
  blob: Blob,
  name: string,
  options: Options,
  progress: (p: Progress) => void,
  extra: { parts?: Record<string, Blob>; whole?: boolean } = {},
): { id: number; done: Promise<Done> } {
  const id = nextId++;
  const request: Request & { id: number } = { t: 'open', id, blob, name, options };
  if (extra.whole) request.whole = true;
  if (extra.parts) request.parts = extra.parts;
  return { id, done: ask(request, progress) };
}

export const cancel = (id: number): void =>
  worker.postMessage({ t: 'cancel', id } satisfies Request);

/** No document. */
export const clear = (): Promise<Done> => ask({ t: 'clear', id: nextId++ });

/** The strings of the document are written again, at these options. */
export const reencode = (options: Options): Promise<Done> =>
  ask({ t: 'options', id: nextId++, options });

/** Strings shown as they were given are replaced by their canonical spelling. */
export const canonicalize = (): Promise<Done> => ask({ t: 'canonical', id: nextId++ });

/** Rows `start` to `end` of the document, for a list. */
export const rows = (start: number, end: number): Promise<Row[]> =>
  ask({ t: 'rows', id: nextId++, start, end });

/** One row as a GeoJSON Feature, or null when there is no such row. */
export const feature = (row: number): Promise<unknown> => ask({ t: 'feature', id: nextId++, row });

/** West, south, east and north of a row, or null when it has no position. */
export const bounds = (row: number): Promise<Bounds | null> =>
  ask({ t: 'bounds', id: nextId++, row });

/** A row's string, settings, binary value and canonical spelling. Null when it has no string. */
export const inspect = (row: number): Promise<Inspection | null> =>
  ask({ t: 'inspect', id: nextId++, row });

/** All of one form of a row, for copying. */
export const form = (row: number, which: Form): Promise<string | null> =>
  ask({ t: 'form', id: nextId++, row, form: which });

/** Says up to how many positions a document is written as one string: see the request. */
export const whole = (upTo: number): void =>
  worker.postMessage({ t: 'whole', upTo } satisfies Request);

/** The one string of the document looked at closely, or all of one form of it. */
export const one = <T = string | null>(what: 'inspect' | 'string' | 'hex' | 'base64'): Promise<T> =>
  ask({ t: 'one', id: nextId++, what });

/** Rows `start` to `end` as text: strings one per line, or a FeatureCollection. */
export const text = (format: TextFormat, start: number, end: number): Promise<string> =>
  ask({ t: 'text', id: nextId++, format, start, end });

/**
 * Any other request: the edits and the table have theirs in state/edits.ts,
 * and an export, which says how far it is, in ui/Share.tsx.
 */
export const send = <T>(request: object, progress?: (p: Progress) => void): Promise<T> =>
  ask({ ...request, id: nextId++ } as Request & { id: number }, progress);

/** Gives the data worker its line to the tiler worker. */
export const connectTiler = (port: MessagePort): void =>
  worker.postMessage({ t: 'tiler', port } satisfies Request, [port]);
