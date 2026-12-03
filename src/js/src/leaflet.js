// Leaflet: geotini strings to layers, and layers back to strings.
//
//   import L from 'leaflet';
//   import { install } from '@duoquote/geotini/leaflet';
//   install(L);
//   L.GeoJSON.fromGeotini(str).addTo(map);              // any geometry type
//   L.Polygon.fromGeotini(str, { color: 'red' }).addTo(map);
//   const str = layer.toGeotini(6);                     // any layer with toGeoJSON
//
// Works with Leaflet 1.9 and the Leaflet 2 betas. In Leaflet 2, L is a
// frozen module namespace of ES classes: the static and prototype methods
// are added, and the lower-case factory L.geotini is skipped because the
// namespace can't take new properties. Leaflet isn't imported; install()
// and the functions take it from you.
/* @ts-self-types="../types/leaflet.d.ts" */
import { encode, decode, GeotiniError } from './geotini.js';
import { toFeatureCollection } from './turf.js';

// GeoJSON [lng, lat, z] to Leaflet's [lat, lng, alt]. An M value has no
// place in a LatLng and is left out.
const ll = (p) => (p.length > 2 ? [p[1], p[0], p[2]] : [p[1], p[0]]);
const LINES = { LineString: 0, MultiLineString: 1 }, POLYS = { Polygon: 1, MultiPolygon: 2 };

/**
 * Leaflet's latlngs for a line or polygon string: LatLng arrays, nested the
 * way L.Polyline (LineString, MultiLineString) and L.Polygon (Polygon with
 * holes, MultiPolygon) take them. Options are decode's.
 */
export const toLatLngs = (str, options) => latLngs(decode(str, options), { ...LINES, ...POLYS }, 'a line or polygon');

function latLngs(g, kinds, what) {
  const depth = kinds[g.type];
  if (depth === undefined) throw new GeotiniError('WRONG_TYPE', `Expected ${what}, got a ${g.type}`);
  const walk = (c, d) => (d === 0 ? c.map(ll) : c.map((x) => walk(x, d - 1)));
  return walk(g.coordinates, depth);
}

/**
 * An L.GeoJSON layer for one string or many, any geometry type. `options`
 * are L.GeoJSON's, plus `properties` and `id` for the Features and decode's
 * `checksum`, `maxLength` and `maxPositions`.
 */
export function toLayer(L, encoded, options) {
  const data = typeof encoded == 'string' ? decode(encoded, options) : toFeatureCollection(encoded, options);
  return new L.GeoJSON(data, options);
}

/**
 * Encodes a layer through its toGeoJSON(): a Marker, CircleMarker,
 * Polyline, Polygon, or a group such as L.GeoJSON or L.FeatureGroup. A group
 * of more than one geometry becomes one GeometryCollection string.
 * Coordinates are taken at full precision (toGeoJSON(false)), then rounded
 * to `options`' precision.
 */
export function fromLayer(layer, options) {
  if (typeof layer?.toGeoJSON != 'function') throw new TypeError('Expected a Leaflet layer with toGeoJSON()');
  const g = layer.toGeoJSON(false);
  if (g.type == 'FeatureCollection') {
    const geometries = g.features.map((f) => f.geometry).filter(Boolean);
    return encode(geometries.length == 1 ? geometries[0] : { type: 'GeometryCollection', geometries }, options);
  }
  return encode(g.type == 'Feature' ? g.geometry : g, options);
}

/**
 * Adds L.Polyline.fromGeotini, L.Polygon.fromGeotini, L.GeoJSON.fromGeotini
 * and layer.toGeotini() to the Leaflet you pass, and the factory L.geotini
 * where L can take new properties (Leaflet 1.9). Returns L. The layer
 * options of each fromGeotini also take decode's `checksum`, `maxLength` and
 * `maxPositions`; Leaflet keeps them in layer.options and doesn't use them.
 */
export function install(L) {
  L.Polyline.fromGeotini = (s, o) => new L.Polyline(latLngs(decode(s, o), LINES, 'a LineString or MultiLineString'), o);
  L.Polygon.fromGeotini = (s, o) => new L.Polygon(latLngs(decode(s, o), POLYS, 'a Polygon or MultiPolygon'), o);
  L.GeoJSON.fromGeotini = (s, o) => toLayer(L, s, o);
  L.Layer.prototype.toGeotini = function (o) {
    return fromLayer(this, o);
  };
  if (Object.isExtensible(L)) L.geotini = L.GeoJSON.fromGeotini;
  return L;
}

