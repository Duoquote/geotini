// Writes the real geometry sets the storage numbers are measured on, from
// a checkout of the research repository (not public), as one JSON file:
// { sets: [{ name, precision, geometries }] }.
//
//   node integrations/scripts/research-data.mjs <polytini-research> out.json
//
// The sets are the held-out real ones of encoding-geo/data/datasets.mjs
// (none of them was used to design the format), grouped by kind across
// places: OpenStreetMap buildings, streets and points of interest from
// Prague, Milan, Buenos Aires, New York and Seoul at precision 6, lakes and
// woods in Algonquin Park and transit routes in Wellington at 6, and Natural
// Earth's 1:50m countries, lakes, coastlines and populated places at 5.
// Coordinates are rounded to the set's precision, half away from zero, so
// GeoJSON and geotini hold the same numbers.
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const [root, out] = process.argv.slice(2);
if (!root || !out) {
  console.error('usage: node research-data.mjs <polytini-research> <out.json>');
  process.exit(2);
}
const { datasets } = await import(pathToFileURL(join(root, 'encoding-geo/data/datasets.mjs')).href);
const all = datasets();
const cities = ['prague', 'milan', 'buenosaires', 'newyork', 'seoul'];
const groups = [
  ['osm-buildings', 6, cities.map((c) => `osm-${c}-buildings`)],
  ['osm-streets', 6, cities.map((c) => `osm-${c}-streets`)],
  ['osm-pois', 6, cities.map((c) => `osm-${c}-pois`)],
  ['osm-nature', 6, ['osm-algonquin-nature']],
  ['osm-routes', 6, ['osm-wellington-routes']],
  ['ne-countries', 5, ['ne50-countries']],
  ['ne-lakes', 5, ['ne50-lakes']],
  ['ne-coastlines', 5, ['ne50-coast']],
  ['ne-places', 5, ['ne50-places']],
];
const round = (x, f) => {
  const v = x * f;
  return (v < 0 ? -Math.round(-v) : Math.round(v)) / f;
};
const quantize = (g, f) => {
  const walk = (c) => (typeof c[0] === 'number' ? c.map((x) => round(x, f)) : c.map(walk));
  return g.type === 'GeometryCollection' ? { type: g.type, geometries: g.geometries.map((m) => quantize(m, f)) } : { type: g.type, coordinates: walk(g.coordinates) };
};
const sets = [];
for (const [name, precision, members] of groups) {
  const geometries = [];
  for (const m of members) {
    const d = all.find((x) => x.set === m && x.precision === precision);
    if (!d) throw new Error(`missing set ${m} at precision ${precision}`);
    for (const g of d.geometries) geometries.push(quantize(g, 10 ** precision));
  }
  sets.push({ name, precision, geometries });
  console.error(`${name}: ${geometries.length} geometries at precision ${precision}`);
}
writeFileSync(out, JSON.stringify({ sets }));
