// How the panel writes numbers.

// One formatter for every number in the panel. Number.toLocaleString makes a
// new one on each call, and while a file loads the summary is drawn again
// with every progress report: that was 9 ms of a load, 36 on a phone.
const numbers = new Intl.NumberFormat('en-US');

export const n = (v: number): string => numbers.format(v);

export const count = (v: number, one: string, many = `${one}s`): string =>
  `${n(v)} ${v === 1 ? one : many}`;

/** A count that may be in the millions, short enough for the summary. */
export const short = (v: number): string => (v < 1e6 ? n(v) : `${(v / 1e6).toFixed(1)} million`);

export function bytes(v: number): string {
  if (v < 1000) return `${v} B`;
  if (v < 1e6) return `${(v / 1000).toFixed(v < 1e4 ? 1 : 0)} kB`;
  return `${(v / 1e6).toFixed(v < 1e8 ? 1 : 0)} MB`;
}

/** One number as a share of another: "13%", "under 1%", or a dash when there is nothing to divide by. */
export function share(part: number, whole: number): string {
  if (whole <= 0) return '-';
  const percent = (part / whole) * 100;
  return percent < 1 && part > 0 ? 'under 1%' : `${Math.round(percent)}%`;
}
