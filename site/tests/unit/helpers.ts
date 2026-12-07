// What the unit tests share. They run in Node, `npm run test:unit`, on the
// same modules the workers run: Node reads TypeScript by dropping the types.

import { readFile } from 'node:fs/promises';
import type { Codec, ImportContext } from '../../src/data/context.ts';
import { Host } from '../../src/data/host.ts';
import { Builder, toGeoJson, type Model } from '../../src/data/model.ts';
import { open } from '../../src/data/open.ts';
import type { Reply, Request, Root } from '../../src/data/types.ts';

// The codec from the repository, as the playground uses it. The path is
// computed, so the type checker takes the types from the `geotini` alias
// and doesn't go looking for a declaration next to the .js file.
const path = new URL('../../../src/js/src/geotini.js', import.meta.url).href;
export const codec = (await import(path)) as Codec;

export interface TestContext extends ImportContext {
  notes: string[];
}

export function context(): TestContext {
  const notes: string[] = [];
  return {
    builder: new Builder(),
    codec,
    notes,
    note: (message) => void notes.push(message),
    tick: () => undefined,
  };
}

export const fixture = async (name: string): Promise<Blob> =>
  new Blob([await readFile(new URL(`../fixtures/${name}`, import.meta.url))]);

export interface Read {
  model: Model;
  format: string;
  root: Root;
  notes: string[];
  /** The document as GeoJSON. */
  geojson: { type: string; features: { geometry: unknown; properties: unknown; id?: unknown }[] };
}

/** Opens a blob the way the data worker does, and returns what it became. */
export async function read(blob: Blob, name: string): Promise<Read> {
  const ctx = context();
  const { format, root } = await open(blob, name, ctx);
  const model = ctx.builder.finish(root);
  return { model, format, root, notes: ctx.notes, geojson: toGeoJson(model) as Read['geojson'] };
}

/** The same for a fixture file. */
export const readFixture = async (name: string): Promise<Read> => read(await fixture(name), name);

/** Text as a file. */
export const readText = (text: string, name = ''): Promise<Read> => read(new Blob([text]), name);

/** A data worker's host without the worker, and everything it posts. */
export function host(): { host: Host; replies: Reply[]; ask: (m: Request) => Promise<Reply> } {
  const replies: Reply[] = [];
  const h = new Host(
    codec,
    (reply) => void replies.push(reply),
    () => new Promise((resolve) => setImmediate(resolve)),
  );
  return {
    host: h,
    replies,
    // The answer to a request is the first `done` or `value` with its id.
    async ask(m) {
      await h.handle(m);
      const id = 'id' in m ? m.id : -1;
      const reply = replies.find((r) => (r.t === 'done' || r.t === 'value') && r.id === id);
      if (!reply) throw new Error(`no answer to request ${id}`);
      return reply;
    },
  };
}

/** Waits until something is true. Gzip runs on a thread of its own, so its answer takes real time. */
export async function until(done: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!done()) {
    if (Date.now() > end) throw new Error('waited too long');
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}
