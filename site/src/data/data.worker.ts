// The data worker. It owns the document: it reads files and text, keeps the
// model, counts the strings and answers questions about rows. host.ts has
// all of it; this file only connects it to the worker's messages.

import * as codec from 'geotini';
import { Host } from './host.ts';
import type { Reply, Request } from './types.ts';

// The page's types are loaded, not a worker's, so say what `self` is here.
const scope = self as unknown as {
  postMessage(message: Reply): void;
  onmessage: ((e: MessageEvent<Request>) => void) | null;
};

// A message to ourselves comes back after the messages that were already
// waiting, without the 4 ms a nested setTimeout would add.
const channel = new MessageChannel();
const waiting: (() => void)[] = [];
channel.port1.onmessage = () => waiting.shift()?.();
const pause = (): Promise<void> =>
  new Promise((resolve) => {
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });

const host = new Host(codec, (reply) => scope.postMessage(reply), pause);

scope.onmessage = (e) => {
  host.handle(e.data).catch((error: unknown) => {
    // A request with an id gets an answer, whatever happened.
    scope.postMessage({
      t: 'done',
      id: 'id' in e.data ? e.data.id : -1,
      ok: false,
      problem: {
        message: `Reading this failed: ${error instanceof Error ? error.message : String(error)}`,
      },
    });
  });
};
