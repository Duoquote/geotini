// The codec is its own chunk. The request starts with the first module, so it
// is in flight while the shell paints, and it stays out of the entry file.
// The same module is what a worker imports later.

export type Codec = typeof import('geotini');

let loaded: Codec | undefined;

export const codecReady: Promise<Codec> = import('geotini').then((m) => {
  loaded = m;
  return m;
});

/** The codec if it has arrived, for code that must not wait. */
export function codecNow(): Codec | undefined {
  return loaded;
}
