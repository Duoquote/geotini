// How long each worker took over the last document, in milliseconds:
// reading a file, cutting its tiles, counting its strings, and converting
// the text of a box.
// Nothing in the app reads this. scripts/bench.mjs does: Chromium can slow
// the main thread to imitate a phone, but not the workers, so the script
// needs their share of the time to say what a phone would make of it.

export const timings: {
  read?: number;
  tiler?: number;
  sizes?: number;
  convert?: number;
  /** From an option changing until the strings of a big document are counted again. */
  reencode?: number;
  /** How many reports of progress the last count sent. */
  sizingSteps?: number;
  /**
   * From one string being asked for until the page has it, until its sizes
   * are counted too, and how many reports of progress came on the way.
   */
  wholeString?: number;
  whole?: number;
  wholeSteps?: number;
  /**
   * The last edit: when it was asked for (performance.now), how long the
   * data worker took over it, how long until the panel showed it, which
   * revision it made, and how long until the map had drawn that revision.
   */
  editAt?: number;
  editWorker?: number;
  edit?: number;
  editRevision?: number;
  editDrawn?: number;
  /** The last revision the map drew from its tiles, and when. */
  drawn?: [revision: number, at: number];
} = {};

(window as unknown as { __timings: typeof timings }).__timings = timings;
