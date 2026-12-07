// The main thread's end of the data worker: requests with an id, answers
// matched by that id. The worker starts with the first module of the page,
// so it is up by the time anything is typed.

import type { Problem, Reply, Request, Row, Sizes, Summary, TextFormat, Texts } from './types.ts';

export type Done =
  | { ok: true; summary: Summary | null; texts: Texts; ms: number }
  | { ok: false; problem: Problem; cancelled?: boolean };

export interface Progress {
  done: number;
  total: number;
  features: number;
}

interface Waiting {
  resolve(value: never): void;
  progress?: (p: Progress) => void;
}

const waiting = new Map<number, Waiting>();
let nextId = 1;

/** Called while the strings of a big document are counted, and when they are. */
export const listeners: {
  sizing?: (revision: number, done: number, total: number) => void;
  sizes?: (revision: number, sizes: Sizes, texts: Texts, ms: number) => void;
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
        listeners.sizing?.(m.revision, m.done, m.total);
        return;
      case 'sizes':
        listeners.sizes?.(m.revision, m.sizes, m.texts, m.ms);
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
    for (const [, w] of waiting) w.resolve(DEAD as never);
    waiting.clear();
    dead = true;
  };
  return w;
}

let dead = false;
const worker = start();

function ask<T>(
  request: Request & { id: number },
  progress?: (p: Progress) => void,
  transfer: Transferable[] = [],
): Promise<T> {
  if (dead) return Promise.resolve(DEAD as T);
  return new Promise<T>((resolve) => {
    waiting.set(request.id, progress ? { resolve, progress } : { resolve });
    worker.postMessage(request, transfer);
  });
}

/** Text from a tab's box becomes the document. */
export const convert = (format: TextFormat, text: string, precision: number): Promise<Done> =>
  ask({ t: 'convert', id: nextId++, format, text, precision });

/** A file becomes the document. The id is what `cancel` takes. */
export function open(
  blob: Blob,
  name: string,
  precision: number,
  progress: (p: Progress) => void,
  options: { parts?: Record<string, Blob>; whole?: boolean } = {},
): { id: number; done: Promise<Done> } {
  const id = nextId++;
  const request: Request & { id: number } = { t: 'open', id, blob, name, precision };
  if (options.whole) request.whole = true;
  if (options.parts) request.parts = options.parts;
  return { id, done: ask(request, progress) };
}

export const cancel = (id: number): void =>
  worker.postMessage({ t: 'cancel', id } satisfies Request);

/** No document. */
export const clear = (): Promise<Done> => ask({ t: 'clear', id: nextId++ });

/** Rows `start` to `end` of the document, for a list. */
export const rows = (start: number, end: number): Promise<Row[]> =>
  ask({ t: 'rows', id: nextId++, start, end });

/** One row as a GeoJSON Feature, or null when there is no such row. */
export const feature = (row: number): Promise<unknown> => ask({ t: 'feature', id: nextId++, row });

/** Rows `start` to `end` as text: strings one per line, or a FeatureCollection. */
export const text = (format: TextFormat, start: number, end: number): Promise<string> =>
  ask({ t: 'text', id: nextId++, format, start, end });

/** Gives the data worker its line to the tiler worker. */
export const connectTiler = (port: MessagePort): void =>
  worker.postMessage({ t: 'tiler', port } satisfies Request, [port]);
