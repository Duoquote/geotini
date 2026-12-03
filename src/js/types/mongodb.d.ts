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
  /** decode's options, for reading a geotini string given as input. */
  decode?: DecodeOptions;
}

/** The options of toDocument. */
export interface DocumentOptions extends KeyOptions, FieldOptions {
  /** 'bbox' (the default), 'centroid', 'geometry', or false for no index field. */
  index?: IndexMode | false;
}

/** The two fields toDocument gives: the string, and the index geometry or null. */
export type GeotiniFields = Record<string, string | Geometry | null>;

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

/** A geometry, a Feature, or a geotini string. */
export type GeometryInput = Geometry | Feature | string;

/** The canonical string toDocument writes for an input, at the settings in options. */
export function key(input: GeometryInput, options?: KeyOptions): string;
/** The index geometry for a geometry: its box on the sphere as a polygon, its centroid, or the geometry in 2D. null when it has no positions. */
export function indexGeometry(geometry: Geometry | Feature, index?: IndexMode): Geometry | null;
/** The string field and the index field to put in a document. */
export function toDocument(input: GeometryInput, options?: DocumentOptions): GeotiniFields;
/** The geometry of a document, or null when it has none. Options are decode's, and field. */
export function fromDocument(doc: unknown, options?: DecodeOptions & Pick<FieldOptions, 'field'>): Geometry | null;
/** The 2dsphere index on the index field, for createIndex. */
export function indexSpec(options?: FieldOptions): Record<string, '2dsphere'>;
/** A filter for documents whose index geometry lies inside an area. */
export function geoWithin(area: Polygon | MultiPolygon | Feature | string, options?: AreaOptions): Record<string, { $geoWithin: { $geometry: Geometry } }>;
/** A filter for documents whose index geometry meets a geometry. */
export function geoIntersects(geometry: GeometryInput, options?: AreaOptions): Record<string, { $geoIntersects: { $geometry: Geometry } }>;
/** A filter that sorts documents by distance from a point, nearest first. Needs the 2dsphere index. */
export function near(point: readonly number[] | Point | Feature | string, options?: NearOptions): Record<string, { $near: { $geometry: Point; $maxDistance?: number; $minDistance?: number } }>;
