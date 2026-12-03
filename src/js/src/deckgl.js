// deck.gl: geotini strings as layer data.
//
//   import { GeoJsonLayer, PathLayer, SolidPolygonLayer } from '@deck.gl/layers';
//   import { geotiniData, binaryPaths, flatPolygons } from '@duoquote/geotini/deckgl';
//   new GeoJsonLayer({ id: 'all', data: geotiniData(strings) });          // every type
//   new PathLayer({ id: 'lines', data: binaryPaths(strings), _pathType: 'open' });
//   new SolidPolygonLayer({ id: 'fill', data: flatPolygons(strings), getPolygon: (d) => d, positionFormat: 'XY' });
//
// geotiniData is a GeoJSON FeatureCollection, which GeoJsonLayer draws
// whatever the types. binaryPaths is deck.gl's binary format for PathLayer
// (and TripsLayer): one typed array for every vertex, no array per point.
// flatPolygons gives each polygon as deck.gl's flat polygon,
// { positions, holeIndices }, which SolidPolygonLayer and PolygonLayer
// read with holes; the binary polygon format has no holes. No deck.gl code
// is imported.
/* @ts-self-types="../types/deckgl.d.ts" */
import { decode } from './geotini.js';
import { toFeatureCollection } from './turf.js';

const list = (encoded) => {
  if (typeof encoded == 'string') return [encoded];
  if (!Array.isArray(encoded)) throw new TypeError('Expected a geotini string or an array of them');
  return encoded;
};

/** A FeatureCollection for GeoJsonLayer, one Feature per string. Options: `properties`, `id`, `bbox` and decode's. */
export const geotiniData = (encoded, options) => toFeatureCollection(encoded, options);

// Every line and ring of a geometry, in order; points are skipped.
function paths(g, out) {
  switch (g.type) {
    case 'LineString':
      if (g.coordinates.length) out.push(g.coordinates);
      return;
    case 'MultiLineString':
    case 'Polygon':
      for (const c of g.coordinates) if (c.length) out.push(c);
      return;
    case 'MultiPolygon':
      for (const p of g.coordinates) for (const c of p) if (c.length) out.push(c);
      return;
    case 'GeometryCollection':
      for (const m of g.geometries) paths(m, out);
  }
}

const sizeOf = (o) => (o?.z ? 3 : 2);
const Float = (o) => (o?.float32 ? Float32Array : Float64Array);

/**
 * deck.gl binary data for PathLayer: one path per line of every string
 * (each part of a MultiLineString, each ring of a polygon, as its outline),
 * `[lng, lat]` per vertex, or `[lng, lat, z]` with `{ z: true }`. Points are
 * skipped. `featureIds` has the index of the string each path came from.
 * Options: `z` and `float32` (Float32Array instead of Float64Array), and
 * decode's `checksum`, `maxLength` and `maxPositions`, for each string.
 */
export function binaryPaths(encoded, options) {
  const all = [], featureIds = [], size = sizeOf(options);
  list(encoded).forEach((s, i) => {
    const before = all.length;
    paths(decode(s, options), all);
    for (let k = before; k < all.length; k++) featureIds.push(i);
  });
  let n = 0;
  for (const p of all) n += p.length;
  const value = new (Float(options))(n * size), startIndices = new Uint32Array(all.length + 1);
  let k = 0;
  all.forEach((p, i) => {
    startIndices[i] = k;
    for (const pos of p) {
      value[k * size] = pos[0];
      value[k * size + 1] = pos[1];
      if (size == 3) value[k * size + 2] = pos[2] ?? 0;
      k++;
    }
  });
  startIndices[all.length] = k;
  return { length: all.length, startIndices, attributes: { getPath: { value, size } }, featureIds: Uint32Array.from(featureIds) };
}

/**
 * Each polygon of every string as deck.gl's flat polygon:
 * `{ positions, holeIndices, featureId }`, where `positions` has every
 * ring's vertices in one typed array, `holeIndices` the offset (in values)
 * where each hole starts, and `featureId` the index of the string. A
 * MultiPolygon gives one entry per polygon. Lines and points are skipped.
 * For SolidPolygonLayer or PolygonLayer with `getPolygon: (d) => d` and
 * `positionFormat: 'XY'` (or 'XYZ' with `{ z: true }`). Options: `z`,
 * `float32` and decode's, as for binaryPaths.
 */
export function flatPolygons(encoded, options) {
  const out = [], size = sizeOf(options), F = Float(options);
  const polygon = (rings, featureId) => {
    rings = rings.filter((r) => r.length);
    if (!rings.length) return;
    let n = 0;
    for (const r of rings) n += r.length;
    const positions = new F(n * size), holeIndices = [];
    let k = 0;
    rings.forEach((r, i) => {
      if (i > 0) holeIndices.push(k * size);
      for (const pos of r) {
        positions[k * size] = pos[0];
        positions[k * size + 1] = pos[1];
        if (size == 3) positions[k * size + 2] = pos[2] ?? 0;
        k++;
      }
    });
    out.push(holeIndices.length ? { positions, holeIndices, featureId } : { positions, featureId });
  };
  const walk = (g, i) => {
    if (g.type == 'Polygon') polygon(g.coordinates, i);
    else if (g.type == 'MultiPolygon') for (const p of g.coordinates) polygon(p, i);
    else if (g.type == 'GeometryCollection') for (const m of g.geometries) walk(m, i);
  };
  list(encoded).forEach((s, i) => walk(decode(s, options), i));
  return out;
}

