// The main thread's end of the tiler worker. The map asks for tiles here;
// the worker starts with the first document, and the data worker feeds it
// over a channel of their own.

import { signal } from '@preact/signals';
import { connectTiler } from '../data/client.ts';
import type { TileReply, TileRequest } from '../data/types.ts';
import { timings } from '../state/timings.ts';

/** The revision of the document the tiles are cut from. 0 before there is one. */
export const tilesRevision = signal(0);

/**
 * True when the tiles of that revision are the tiles of the one before: an
 * edit that changed no geometry. The map then has nothing to ask for again.
 */
export const tiles = { same: false };

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, (data: ArrayBuffer) => void>();

/** Starts the tiler worker, once. */
export function ensureTiler(): void {
  if (worker) return;
  worker = new Worker(new URL('./tiler.worker.ts', import.meta.url), {
    type: 'module',
    name: 'tiler',
  });
  worker.onmessage = (e: MessageEvent<TileReply>) => {
    const m = e.data;
    if (m.t === 'tile') {
      waiting.get(m.id)?.(m.data);
      waiting.delete(m.id);
    } else {
      timings.tiler = m.ms;
      tiles.same = m.same === true;
      tilesRevision.value = m.revision;
    }
  };
  const channel = new MessageChannel();
  worker.postMessage({ t: 'port', port: channel.port1 } satisfies TileRequest, [channel.port1]);
  connectTiler(channel.port2);
}

/** The bytes of a tile. Empty when the tile, or the document, is. */
export function requestTile(
  z: number,
  x: number,
  y: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  const w = worker;
  if (!w) return Promise.resolve(new ArrayBuffer(0));
  return new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    w.postMessage({ t: 'tile', id, z, x, y } satisfies TileRequest);
    signal?.addEventListener('abort', () => {
      if (waiting.has(id)) w.postMessage({ t: 'abort', id } satisfies TileRequest);
    });
  });
}
