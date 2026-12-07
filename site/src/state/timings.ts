// How long each worker took over the last document, in milliseconds.
// Nothing in the app reads this. scripts/bench.mjs does: Chromium can slow
// the main thread to imitate a phone, but not the workers, so the script
// needs their share of the time to say what a phone would make of it.

export const timings: { read?: number; tiler?: number; sizes?: number } = {};

(window as unknown as { __timings: typeof timings }).__timings = timings;
