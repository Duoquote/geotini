// A sample of the conformance vectors for the adapter tests: decode cases
// (kind 'geometry') whose geometry passes `keep`, spread over the file.
import { readFileSync } from 'node:fs';

let all;
export function sample(keep = () => true, n = 150) {
  all ??= JSON.parse(readFileSync(new URL('../../../vectors/decode.json', import.meta.url), 'utf8')).cases.filter((c) => c.kind === 'geometry');
  const hits = all.filter((c) => keep(c.geometry, c));
  const step = Math.max(1, Math.floor(hits.length / n));
  return hits.filter((_, i) => i % step === 0).map((c) => ({ ...c, options: { precision: c.precision, zPrecision: c.zPrecision, mPrecision: c.mPrecision } }));
}

/** Values per position of a geometry: 2, 3 or 4. */
export function dims(g) {
  if (g.type === 'GeometryCollection') return Math.max(2, ...g.geometries.map(dims));
  const walk = (c) => (c.length === 0 ? 2 : typeof c[0] === 'number' ? c.length : Math.max(...c.map(walk)));
  return walk(g.coordinates);
}

/** True when a geometry has no positions at all. */
export function empty(g) {
  if (g.type === 'GeometryCollection') return g.geometries.every(empty);
  const walk = (c) => c.length === 0 || (typeof c[0] !== 'number' && c.every(walk));
  return walk(g.coordinates);
}
