// GeoJSON Features and FeatureCollections from geotini strings, in the shape
// Turf.js builds them (type, id, bbox, properties, geometry), and strings
// from the Features Turf hands back. No Turf code is imported. The MapLibre,
// Mapbox and deck.gl modules build their data with these too.
//
//   import { toFeature, fromFeature } from '@duoquote/geotini/turf';
//   const area = turf.area(toFeature(str));
//   const smaller = fromFeature(turf.simplify(toFeature(str), { tolerance: 0.0001 }), 6);
/* @ts-self-types="../types/turf.d.ts" */
import { encode, decode } from './geotini.js';

// [west, south, east, north] over every position, or undefined when there
// are none.
function bbox(g) {
  const b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => {
    if (typeof c[0] == 'number') {
      if (c[0] < b[0]) b[0] = c[0];
      if (c[1] < b[1]) b[1] = c[1];
      if (c[0] > b[2]) b[2] = c[0];
      if (c[1] > b[3]) b[3] = c[1];
    } else c.forEach(walk);
  };
  const geom = (g) => (g.type == 'GeometryCollection' ? g.geometries.forEach(geom) : walk(g.coordinates));
  geom(g);
  return b[0] <= b[2] ? b : undefined;
}

function feature(geometry, o, i) {
  const f = { type: 'Feature' }, p = o?.properties;
  if (o?.id != null) f.id = Array.isArray(o.id) ? o.id[i] : o.id;
  if (o?.bbox) {
    const b = bbox(geometry);
    if (b) f.bbox = b;
  }
  f.properties = (Array.isArray(p) ? p[i] : p) ?? {};
  f.geometry = geometry;
  return f;
}

const list = (encoded) => {
  if (typeof encoded == 'string') return [encoded];
  if (!Array.isArray(encoded)) throw new TypeError('Expected a geotini string or an array of them');
  return encoded;
};

// The options go to decode as they are. It reads checksum, maxLength and
// maxPositions and ignores the rest, so one object serves both.

/**
 * A Feature with the decoded geometry. Options: `properties`, `id` and
 * `bbox` (true to add one), and decode's `checksum`, `maxLength` and
 * `maxPositions`.
 */
export const toFeature = (str, options) => feature(decode(str, options), options, 0);

/**
 * A FeatureCollection, one Feature per string. `properties` and `id` may be
 * arrays, one entry per string. The decoder options hold for each string.
 */
export const toFeatureCollection = (encoded, options) => ({ type: 'FeatureCollection', features: list(encoded).map((s, i) => feature(decode(s, options), options, i)) });

const geometryOf = (g) => {
  if (g?.type == 'Feature') {
    if (!g.geometry) throw new TypeError('The Feature has no geometry');
    return g.geometry;
  }
  return g;
};

/** Encodes a Feature's geometry, or a bare geometry. Properties aren't kept. Options are encode's. */
export const fromFeature = (feature, options) => encode(geometryOf(feature), options);

/** Encodes each Feature of a FeatureCollection: one string per Feature, in order. */
export function fromFeatureCollection(fc, options) {
  if (fc?.type != 'FeatureCollection' || !Array.isArray(fc.features)) throw new TypeError('Expected a FeatureCollection');
  return fc.features.map((f) => fromFeature(f, options));
}

