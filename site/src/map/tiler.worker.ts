// The tiler worker. It keeps the map's copy of the document and answers
// tile requests with vector tile bytes. The data worker sends it the
// geometry over a channel of their own, so nothing big passes through the
// main thread, and a pan never waits behind an import.

import type { TileReply, TileRequest, TilerData } from '../data/types.ts';
import { Tiler } from './tiler.ts';

const scope = self as unknown as {
  postMessage(message: TileReply, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<TileRequest>) => void) | null;
};

let tiler: Tiler | null = null;

// Requests wait here, so that one the map has given up on can be dropped
// before any work is done for it.
const queue: Extract<TileRequest, { t: 'tile' }>[] = [];
let running = false;

const channel = new MessageChannel();
channel.port1.onmessage = () => {
  running = false;
  const next = queue.shift();
  if (!next) return;
  let bytes: Uint8Array | null = null;
  try {
    bytes = tiler?.tile(next.z, next.x, next.y) ?? null;
  } catch (e) {
    console.error(e);
  }
  // The bytes are moved, not copied. A view into a bigger buffer is cut out
  // first, since a buffer moves whole.
  const data = !bytes
    ? new ArrayBuffer(0)
    : bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : bytes.slice().buffer;
  scope.postMessage({ t: 'tile', id: next.id, data }, [data]);
  pump();
};

function pump(): void {
  if (running || queue.length === 0) return;
  running = true;
  channel.port2.postMessage(0);
}

function onData(e: MessageEvent<TilerData>): void {
  const t0 = performance.now();
  const m = e.data;
  let same = false;
  try {
    if (m.t === 'data') tiler = new Tiler(m.arrays);
    else if (m.same) same = true;
    // What an edit changed in the document the tiler has.
    else tiler?.patch(m.remap ?? null, m.extra ? new Tiler(m.extra, m.ids ?? null) : null);
  } catch (error) {
    console.error(error);
    tiler = null;
  }
  const ready: TileReply = { t: 'ready', revision: m.revision, ms: performance.now() - t0 };
  if (same) ready.same = true;
  scope.postMessage(ready);
}

scope.onmessage = (e) => {
  const m = e.data;
  if (m.t === 'tile') {
    queue.push(m);
    pump();
  } else if (m.t === 'abort') {
    const at = queue.findIndex((q) => q.id === m.id);
    if (at >= 0) {
      queue.splice(at, 1);
      scope.postMessage({ t: 'tile', id: m.id, data: new ArrayBuffer(0) });
    }
  } else m.port.onmessage = onData;
};
