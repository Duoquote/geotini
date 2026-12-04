// Geometries in MongoDB as geotini strings. MongoDB's 2dsphere index only
// reads GeoJSON, so a document keeps the string, which holds the geometry
// exactly, next to a small GeoJSON geometry for the index: the geometry's
// box as a polygon, its centroid, or the whole geometry when queries must
// be exact. No MongoDB code is imported: these functions build documents,
// index specifications and query filters as plain objects for any driver.
//
//   import { toDocument, fromDocument, indexSpec, geoIntersects } from '@duoquote/geotini/mongodb';
//   await parcels.createIndex(indexSpec());               // { geom_index: '2dsphere' }
//   await parcels.insertOne({ name, ...toDocument(geometry, { precision: 6 }) });
//   for await (const doc of parcels.find(geoIntersects(viewport))) draw(fromDocument(doc));
//
// With `binary: true` the field holds the geometry's binary value (SPEC.md
// section 23) instead of its string: a Uint8Array, which the driver stores
// as BSON Binary, about three quarters of the string's bytes.
/* @ts-self-types="../types/mongodb.d.ts" */
import { encode, decode, canonical, encodeValue, decodeValue, canonicalValue, toValue, fromValue } from './geotini.js';
import { bounds, cover, centroid, sphereGeometry, onGlobe as check } from './geoindex.js';

const onGlobe = (g) => check(g, "MongoDB's 2dsphere index");

const STRICT = { type: 'name', properties: { name: 'urn:x-mongodb:crs:strictwinding:EPSG:4326' } };
const MODES = ['bbox', 'centroid', 'geometry'];
// Our own strings, read back to build the index: no limits.
const OWN = { maxLength: Infinity, maxPositions: Infinity };

const fields = (o) => {
  const field = o?.field ?? 'geom';
  if (typeof field !== 'string' || !field) throw new TypeError('field must be a non-empty string');
  const index = o?.indexField ?? `${field}_index`;
  if (typeof index !== 'string' || !index || index === field) throw new TypeError('indexField must be a non-empty string other than field');
  return [field, index];
};

// The options of decode, from an object that may hold others.
const reading = (o) => (o == null ? undefined : { checksum: o.checksum, maxLength: o.maxLength, maxPositions: o.maxPositions });

// A binary value as the driver gives it back: a Uint8Array (a Buffer with
// promoteBuffers), or a BSON Binary of the generic subtype, whose buffer
// can be longer than its content. null for anything else.
const bytesOf = (v) => {
  if (v instanceof Uint8Array) return v;
  if (v?._bsontype === 'Binary' && v.buffer instanceof Uint8Array && (v.sub_type ?? 0) === 0) return v.buffer.subarray(0, v.position ?? v.buffer.length);
  return null;
};

// What a geometry input decodes to: a geotini string, a binary value, or a
// geometry or Feature as it is.
const geometryOf = (input, read) => {
  if (typeof input === 'string') return decode(input, read);
  const b = bytesOf(input);
  return b ? decodeValue(b, read) : input;
};

const target = (o) => {
  if (o?.favor !== undefined) throw new RangeError("the strings are always written with favor 'size', the canonical encoder");
  return { precision: o?.precision, zPrecision: o?.zPrecision, mPrecision: o?.mPrecision, checksum: o?.checksum };
};

/**
 * The canonical string for a geometry, a Feature, a geotini string or a
 * binary value, at the settings in options (encode's, defaults included):
 * what toDocument writes, and so the value to look a geometry up by, or to
 * keep unique. With `binary: true` it's the canonical binary value, a
 * Uint8Array. A string or a value is read with options.decode, decode's
 * options, and written again at the settings, so its own precision doesn't
 * carry over.
 */
export function key(input, options) {
  const to = target(options), read = reading(options?.decode), binary = options?.binary === true;
  if (options?.binary !== undefined && typeof options.binary !== 'boolean') throw new TypeError('binary must be true or false');
  if (typeof input === 'string') return binary ? toValue(canonical(input, { ...read, to }), OWN) : canonical(input, { ...read, to });
  const b = bytesOf(input);
  if (b) return binary ? canonicalValue(b, { ...read, to }) : canonical(fromValue(b, read), { ...OWN, to });
  return binary ? encodeValue(input, { ...to, favor: 'size' }) : encode(input, { ...to, favor: 'size' });
}

/**
 * The GeoJSON geometry the index field gets for a geometry, or null when it
 * has no positions. 'bbox' covers its box on the sphere, 'centroid' is a
 * Point, and 'geometry' is the geometry itself in 2D with its rings closed.
 * Throws a RangeError for a position that isn't a longitude and latitude.
 */
export function indexGeometry(geometry, index = 'bbox') {
  if (!MODES.includes(index)) throw new RangeError(`index must be one of ${MODES.join(', ')}, or false`);
  if (geometry?.type === 'Feature') geometry = geometry.geometry;
  onGlobe(geometry);
  if (index === 'geometry') return sphereGeometry(geometry);
  if (index === 'centroid') {
    const c = centroid(geometry);
    return c && { type: 'Point', coordinates: c };
  }
  const b = bounds(geometry);
  return b && cover(b);
}

/**
 * The fields to put in a document: the canonical geotini string at
 * options.field ('geom'), or its binary value with `binary: true`, and the
 * index geometry at options.indexField (field + '_index'), null when
 * there's nothing to index. options.index is 'bbox' (the default),
 * 'centroid', 'geometry', or false for no index field. The other options
 * are encode's, and options.decode reads a string or a value.
 */
export function toDocument(input, options) {
  const [field, indexField] = fields(options);
  const index = options?.index ?? 'bbox';
  if (index !== false && !MODES.includes(index)) throw new RangeError(`index must be one of ${MODES.join(', ')}, or false`);
  const s = key(input, options);
  const out = { [field]: s };
  if (index !== false) out[indexField] = indexGeometry(typeof s === 'string' ? decode(s, OWN) : decodeValue(s, OWN), index);
  return out;
}

/**
 * The geometry of a document, decoded from options.field ('geom', a dotted
 * path works), or null when the document has none. A string field is
 * decoded as a string, and a binary one (a BSON Binary, a Buffer or a
 * Uint8Array) as a binary value: BSON says which it is. The other options
 * are decode's: set them for documents others can write.
 */
export function fromDocument(doc, options) {
  const [field] = fields(options);
  let v = doc;
  for (const part of field.split('.')) v = v?.[part];
  if (v == null) return null;
  const b = bytesOf(v);
  return b ? decodeValue(b, reading(options)) : decode(v, reading(options));
}

/** The 2dsphere index on the index field, for createIndex: `{ geom_index: '2dsphere' }`. */
export function indexSpec(options) {
  return { [fields(options)[1]]: '2dsphere' };
}

function area(input, options) {
  let g = geometryOf(input, reading(options?.decode));
  if (g?.type === 'Feature') g = g.geometry;
  if (g == null || typeof g.type !== 'string') throw new TypeError('Expected a geometry, a Feature, a geotini string or a binary value');
  onGlobe(g);
  const out = sphereGeometry(g);
  if (!out) throw new RangeError('The query geometry is empty');
  if (options?.strict) {
    if (out.type !== 'Polygon') throw new RangeError('strict works on a Polygon only');
    out.crs = STRICT;
  }
  return out;
}

/**
 * A filter for documents whose index geometry lies inside an area: a
 * Polygon or MultiPolygon, a Feature, or a geotini string. `strict: true`
 * reads a Polygon by its winding, for one larger than a hemisphere.
 */
export function geoWithin(input, options) {
  return { [fields(options)[1]]: { $geoWithin: { $geometry: area(input, options) } } };
}

/** A filter for documents whose index geometry meets a geometry, a Feature or a geotini string. */
export function geoIntersects(input, options) {
  return { [fields(options)[1]]: { $geoIntersects: { $geometry: area(input, options) } } };
}

/**
 * A filter that sorts documents by distance from a point, nearest first:
 * [lng, lat], a GeoJSON Point, or a geotini string of one. maxDistance and
 * minDistance are in metres. It needs the 2dsphere index.
 */
export function near(point, options) {
  let p = Array.isArray(point) ? point : geometryOf(point, reading(options?.decode));
  if (p?.type === 'Feature') p = p.geometry;
  if (p?.type === 'Point') p = p.coordinates;
  if (!Array.isArray(p) || p.length < 2) throw new TypeError('Expected [lng, lat], a Point or a geotini string of one');
  const q = { $geometry: { type: 'Point', coordinates: [p[0], p[1]] } };
  onGlobe(q.$geometry);
  if (options?.maxDistance != null) q.$maxDistance = options.maxDistance;
  if (options?.minDistance != null) q.$minDistance = options.minDistance;
  return { [fields(options)[1]]: { $near: q } };
}
