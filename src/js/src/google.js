// Google Maps JavaScript API: geotini strings to paths for google.maps
// Polyline and Polygon, to features of a google.maps.Data layer, and back.
//
//   import { toPaths, encodePolygon, addGeoJson } from '@duoquote/geotini/google';
//   new google.maps.Polygon({ paths: toPaths(str), map });
//   const str = encodePolygon(polygon.getPaths(), 6);
//   addGeoJson(map.data, strings);      // any geometry type, through the Data layer
//
// The Maps API isn't loaded or imported. Paths come out as LatLngLiteral
// objects ({ lat, lng }), which Polyline, Polygon and most Maps API methods
// take, or as google.maps.LatLng objects with `{ LatLng }` in the options.
// The encoders take arrays or MVCArrays of LatLng objects, literals or
// [lat, lng] tuples.
//
// Google's polygon paths don't repeat the first point at the end, and
// GeoJSON rings do: toPaths drops the closing point, and encodePolygon adds
// it back.
/* @ts-self-types="../types/google.d.ts" */
import { encode, decode, encodeLine, GeotiniError } from './geotini.js';
import { toFeatureCollection } from './turf.js';

const point = (C) => (C ? (p) => new C(p[1], p[0]) : (p) => ({ lat: p[1], lng: p[0] }));
const open = (ring) => (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring);

/**
 * The paths of a line or polygon string, ready for google.maps.Polyline
 * (`path`) or google.maps.Polygon (`paths`):
 * - LineString: one path.
 * - MultiLineString: one path per line.
 * - Polygon: one path per ring, the outer ring first, without the closing point.
 * Use toPolygons for a MultiPolygon. Options: `LatLng`, a constructor, for
 * LatLng objects instead of literals, and decode's `checksum`, `maxLength`
 * and `maxPositions`. toPolygons, decodePath and addGeoJson take them too.
 */
export function toPaths(str, options) {
  const g = decode(str, options), p = point(options?.LatLng);
  if (g.type == 'LineString') return [g.coordinates.map(p)];
  if (g.type == 'MultiLineString') return g.coordinates.map((l) => l.map(p));
  if (g.type == 'Polygon') return g.coordinates.map((r) => open(r).map(p));
  throw new GeotiniError('WRONG_TYPE', `Expected a LineString, MultiLineString or Polygon, got a ${g.type}${g.type == 'MultiPolygon' ? '; use toPolygons' : ''}`);
}

/** The path of a LineString string, like google.maps.geometry.encoding.decodePath. */
export const decodePath = (str, options) => {
  const g = decode(str, options);
  if (g.type != 'LineString') throw new GeotiniError('WRONG_TYPE', `Expected a LineString, got a ${g.type}`);
  return g.coordinates.map(point(options?.LatLng));
};

/** One `paths` array per polygon of a Polygon or MultiPolygon string, for a google.maps.Polygon each. */
export function toPolygons(str, options) {
  const g = decode(str, options), p = point(options?.LatLng);
  const paths = (rings) => rings.map((r) => open(r).map(p));
  if (g.type == 'Polygon') return [paths(g.coordinates)];
  if (g.type == 'MultiPolygon') return g.coordinates.map(paths);
  throw new GeotiniError('WRONG_TYPE', `Expected a Polygon or MultiPolygon, got a ${g.type}`);
}

// [lat, lng] from a LatLng object, a literal or a tuple; an MVCArray to an array.
const array = (a) => (a && typeof a.getArray == 'function' ? a.getArray() : a);
const latLng = (p) => (typeof p?.lat == 'function' ? [p.lat(), p.lng()] : Array.isArray(p) ? p : [p?.lat, p?.lng]);

/** Encodes a path (array or MVCArray of LatLng, LatLngLiteral or [lat, lng]) as a LineString, like google.maps.geometry.encoding.encodePath. */
export function encodePath(path, options) {
  const a = array(path);
  if (!Array.isArray(a)) throw new TypeError('Expected an array or MVCArray of points');
  return encodeLine(a.map(latLng), options);
}

/**
 * Encodes a polygon's paths (from Polygon.getPaths(), or arrays of points)
 * as a Polygon: the first path is the outer ring, the others are holes.
 * Each ring is closed for GeoJSON: the first point is added at the end,
 * unless the path already ends with it.
 */
export function encodePolygon(paths, options) {
  const rings = array(paths);
  if (!Array.isArray(rings)) throw new TypeError('Expected an array or MVCArray of paths');
  const coordinates = rings.map((r) => {
    const ring = array(r).map((p) => {
      const [lat, lng] = latLng(p);
      return [lng, lat];
    });
    if (ring.length && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) ring.push(ring[0].slice());
    return ring;
  });
  return encode({ type: 'Polygon', coordinates }, options);
}

/**
 * Adds one Feature per string to a google.maps.Data layer (map.data, or a
 * new google.maps.Data), any geometry type, and returns the Data.Features
 * it made. Options: `properties` and `id` for the Features, `idPropertyName`
 * for Data.addGeoJson, and decode's.
 */
export function addGeoJson(data, encoded, options) {
  const opts = options?.idPropertyName ? { idPropertyName: options.idPropertyName } : undefined;
  return data.addGeoJson(toFeatureCollection(encoded, options), opts);
}

/** Encodes every feature of a google.maps.Data layer, one string per feature, through Data.toGeoJson. */
export function encodeData(data, options) {
  return new Promise((resolve, reject) => {
    data.toGeoJson((fc) => {
      try {
        resolve(fc.features.filter((f) => f.geometry).map((f) => encode(f.geometry, options)));
      } catch (e) {
        reject(e);
      }
    });
  });
}

