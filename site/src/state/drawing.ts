// What the drawing tools are doing, for their buttons to show. The buttons
// (ui/MapTools.tsx) set `tool`, and the code that draws (map/draw.ts, a
// chunk that loads with the first tool picked) follows it and sets the rest.

import { signal } from '@preact/signals';
import { edit } from './edits.ts';
import { selected } from './store.ts';

/**
 * `edit` reshapes and moves the selected feature. The rest draw a new one,
 * except `hole`, which draws a ring into the polygon being edited.
 */
export type Tool = 'edit' | 'point' | 'line' | 'polygon' | 'rectangle' | 'circle' | 'hole';

/** The tool that is picked, or null for none: the map only selects. */
export const tool = signal<Tool | null>(null);

/** True while a shape is being drawn: there is something to finish or to cancel. */
export const underWay = signal(false);

/** The feature the Edit tool has taken from the tiles. */
export interface Editing {
  row: number;
  /** It has a line or a ring, so a position can be taken out of it. */
  lines: boolean;
  /** It has a polygon, so a hole can be drawn into it. */
  polygon: boolean;
}

export const editing = signal<Editing | null>(null);

/** True while the next tap on a position takes it out. */
export const removing = signal(false);

/**
 * What map/draw.ts puts in the way of a delete, once it is there: the
 * feature may be the one it has taken from the tiles.
 */
export const hooks: { remove?: () => void } = {};

/** Deletes the selected feature. */
export function removeSelected(): void {
  const row = selected.peek();
  if (row === null) return;
  if (hooks.remove) hooks.remove();
  else void edit({ t: 'delete', rows: [row] });
}

/** Something to say about the last thing the tools did, or couldn't. */
export const drawNote = signal<string | null>(null);
