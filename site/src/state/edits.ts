// Changes to the document that aren't a new text: a feature drawn, a vertex
// moved, a property set, a feature deleted, and undo and redo. They go to
// the data worker one by one and come back as a new summary and new texts.
//
// A module of its own, shared by the chunks that edit (the drawing tools,
// the table, the editor): the first screen makes no edits.

import { signal } from '@preact/signals';
import * as data from '../data/client.ts';
import type { Columns, EditOp, Row } from '../data/types.ts';
import { applied, history } from './store.ts';
import { timings } from './timings.ts';

/** Why the last edit wasn't made, in the worker's words. */
export const refused = signal<string | null>(null);

async function ask(request: object): Promise<boolean> {
  const start = performance.now();
  const result = await data.send<data.Done>(request);
  if (!result.ok) {
    refused.value = result.problem.message;
    return false;
  }
  refused.value = null;
  applied(result);
  // For the benchmark: when the edit was asked for, how long the worker
  // took, how long until the panel had it, and which revision to wait for
  // on the map (ui/MapView.tsx adds `editDrawn`).
  timings.editAt = start;
  timings.editWorker = result.ms;
  timings.edit = performance.now() - start;
  delete timings.editDrawn;
  if (result.summary) {
    const { revision } = result.summary;
    timings.editRevision = revision;
    // The tiler hears of an edit before the page does, and when the data
    // worker is slow over its answer the map has drawn the edit already.
    if (timings.drawn?.[0] === revision) timings.editDrawn = timings.drawn[1] - start;
  }
  return true;
}

/** Makes one edit. False when the worker refused it: `refused` says why. */
export const edit = (op: EditOp): Promise<boolean> => ask({ t: 'edit', op });

export const undo = (): Promise<boolean> => ask({ t: 'undo' });
export const redo = (): Promise<boolean> => ask({ t: 'redo' });

/** The document's property names, each with how many features have it. */
export const columns = (): Promise<Columns | null> => data.send({ t: 'columns' });

/** The rows in the order of a property's values. Null when the document is too big to sort. */
export const order = (key: string, desc: boolean): Promise<Uint32Array | null> =>
  data.send({ t: 'order', key, desc });

/** These rows, in this order. */
export const pick = (rows: number[]): Promise<Row[] | null> => data.send({ t: 'pick', rows });

// Ctrl or Cmd with Z undoes, with Shift and Z or with Y does again. A text
// field keeps its own undo: the keys mean the document's only outside one.
window.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.defaultPrevented) return;
  const key = e.key.toLowerCase();
  if (key !== 'z' && key !== 'y') return;
  const t = e.target;
  if (
    t instanceof HTMLElement &&
    (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
  ) {
    return;
  }
  e.preventDefault();
  const [undone, redone] = history.peek();
  if (key === 'y' || e.shiftKey) {
    if (redone > 0) void redo();
  } else if (undone > 0) void undo();
});
