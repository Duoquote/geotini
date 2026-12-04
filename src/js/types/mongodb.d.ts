// Types for @duoquote/geotini/mongodb.
/**
 * Geometries in MongoDB as geotini strings. A document keeps the canonical
 * string next to a small GeoJSON geometry for the 2dsphere index: the
 * geometry's box as a polygon, its centroid, or the whole geometry. No
 * MongoDB code is imported: documents, index specifications and filters are
 * plain objects for any driver.
 *
 * ```js
 * import { toDocument, fromDocument, indexSpec, geoIntersects } from '@duoquote/geotini/mongodb';
 * await parcels.createIndex(indexSpec());
 * await parcels.insertOne({ name, ...toDocument(geometry, { precision: 6 }) });
 * for await (const doc of parcels.find(geoIntersects(viewport))) draw(fromDocument(doc));
 * ```
 *
 * With `binary: true` the field holds the binary value (SPEC.md section 23)
 * instead of the string, which the driver stores as BSON Binary.
 *
 * @module
 */
import type { Geometry, Point, Polygon, MultiPolygon, Feature, CanonicalTarget, DecodeOptions } from './index.d.ts';

/** What goes in the index field. */
export type IndexMode = 'bbox' | 'centroid' | 'geometry';

/** Where the two fields are. */
export interface FieldOptions {
  /** The field of the geotini string. 'geom' by default. fromDocument also takes a dotted path. */
  field?: string;
  /** The field of the index geometry. field + '_index' by default. */
  indexField?: string;
}

/** The settings strings are written at: encode's, without favor (it's always 'size'), and decode's for a string given. */
export interface KeyOptions extends CanonicalTarget {
  /** decode's options, for reading a geotini string or a binary value given as input. */
  decode?: DecodeOptions;
  /** Write the canonical binary value, a Uint8Array the driver stores as BSON Binary, instead of the string. */
  binary?: boolean;
}

/** The options of toDocument. */
export interface DocumentOptions extends KeyOptions, FieldOptions {
  /** 'bbox' (the default), 'centroid', 'geometry', or false for no index field. */
  index?: IndexMode | false;
}

/** The two fields toDocument gives: the string (or the binary value), and the index geometry or null. */
export type GeotiniFields = Record<string, string | Uint8Array | Geometry | null>;

/** Options of the query filters. */
export interface QueryOptions extends FieldOptions {
  /** decode's options, for a geotini string given as the query geometry. */
  decode?: DecodeOptions;
}

/** Options of geoWithin and geoIntersects. */
export interface AreaOptions extends QueryOptions {
  /** Read a Polygon by its winding, for one larger than a hemisphere. */
  strict?: boolean;
}

/** Options of near. */
export interface NearOptions extends QueryOptions {
  /** The farthest a document may be, in metres. */
  maxDistance?: number;
  /** The nearest a document may be, in metres. */
  minDistance?: number;
}

/**
 * A BSON Binary as the driver gives one back, from the `bson` package. Only
 * these fields are read; the generic subtype, 0, is a binary value.
 */
export interface BsonBinary {
  /** The `bson` package's tag for this type. */
  readonly _bsontype: 'Binary';
  /** The bytes; only the first `position` of them are the value. */
  readonly buffer: Uint8Array;
  /** How many bytes of `buffer` are in use. */
  readonly position: number;
  /** The BSON binary subtype; 0, generic, holds a geotini value. */
  readonly sub_type: number;
}

/** A geometry, a Feature, a geotini string, or a binary value. */
export type GeometryInput = Geometry | Feature | string | Uint8Array | BsonBinary;

/** The canonical string toDocument writes for an input, at the settings in options. */
export function key(input: GeometryInput, options?: KeyOptions & { binary?: false }): string;
/** The canonical binary value toDocument writes for an input with `binary: true`. */
export function key(input: GeometryInput, options: KeyOptions & { binary: true }): Uint8Array;
/** The canonical string, or with `binary: true` the binary value. */
export function key(input: GeometryInput, options?: KeyOptions): string | Uint8Array;
/** The index geometry for a geometry: its box on the sphere as a polygon, its centroid, or the geometry in 2D. null when it has no positions. */
export function indexGeometry(geometry: Geometry | Feature, index?: IndexMode): Geometry | null;
/** The string field and the index field to put in a document. */
export function toDocument(input: GeometryInput, options?: DocumentOptions): GeotiniFields;
/** The geometry of a document, or null when it has none: a string field as a string, a binary one as a value. Options are decode's, and field. */
export function fromDocument(doc: unknown, options?: DecodeOptions & Pick<FieldOptions, 'field'>): Geometry | null;
/** The 2dsphere index on the index field, for createIndex. */
export function indexSpec(options?: FieldOptions): Record<string, '2dsphere'>;
/** A filter for documents whose index geometry lies inside an area. */
export function geoWithin(area: Polygon | MultiPolygon | Feature | string | Uint8Array | BsonBinary, options?: AreaOptions): Record<string, { $geoWithin: { $geometry: Geometry } }>;
/** A filter for documents whose index geometry meets a geometry. */
export function geoIntersects(geometry: GeometryInput, options?: AreaOptions): Record<string, { $geoIntersects: { $geometry: Geometry } }>;
/** A filter that sorts documents by distance from a point, nearest first. Needs the 2dsphere index. */
export function near(point: readonly number[] | Point | Feature | string | Uint8Array | BsonBinary, options?: NearOptions): Record<string, { $near: { $geometry: Point; $maxDistance?: number; $minDistance?: number } }>;
