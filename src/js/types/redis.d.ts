// Types for @duoquote/geotini/redis.
/**
 * Geometries in Redis as geotini strings, one key or one hash field each,
 * with the centroid in a GEO set for GEOSEARCH, and a cache keyed by the
 * canonical string. You pass a node-redis (4 and newer) or ioredis (5 and
 * newer) client; no Redis code is imported.
 *
 * ```js
 * import { createStore, cached } from '@duoquote/geotini/redis';
 * const parcels = createStore(client, { prefix: 'parcel:', geoKey: 'parcels:geo', precision: 6 });
 * await parcels.set('p1', geometry);
 * const near = await parcels.search({ lng: 14.42, lat: 50.08, radius: 500, withGeometry: true });
 * ```
 *
 * @module
 */
import type { Geometry, Feature, CanonicalTarget, DecodeOptions } from './index.d.ts';

/** A node-redis client (it has sendCommand and multi) or an ioredis one (it has call and multi). */
export type RedisClient =
  | { sendCommand(args: string[]): Promise<unknown>; multi(): unknown }
  | { call(...args: string[]): Promise<unknown>; multi(commands?: unknown[]): unknown };

/** A geometry, a Feature, or a geotini string. */
export type GeometryInput = Geometry | Feature | string;

/** The options of createStore. */
export interface StoreOptions extends CanonicalTarget {
  /** The prefix of each geometry's key. 'geotini:' by default. */
  prefix?: string;
  /** Keep the strings as fields of this one hash, not in keys of their own. */
  hash?: string;
  /** The GEO set of the points: prefix + 'geo' by default, false for none. */
  geoKey?: string | false;
  /** decode's options, for every string the store reads. */
  decode?: DecodeOptions;
}

/** What GEOSEARCH looks for. */
export interface SearchQuery {
  /** Longitude of the centre, with lat. */
  lng?: number;
  /** Latitude of the centre, with lng. */
  lat?: number;
  /** An id in the store, as the centre, in place of lng and lat. */
  member?: string | number;
  /** Search within this distance. */
  radius?: number;
  /** Or within a box this wide, with height. */
  width?: number;
  /** The box's height, with width. */
  height?: number;
  /** The unit of the distances: 'm' (the default), 'km', 'mi' or 'ft'. */
  unit?: 'm' | 'km' | 'mi' | 'ft';
  /** At most this many results. */
  count?: number;
  /** With count, stop at the first count found, not the nearest count. */
  any?: boolean;
  /** 'ASC', nearest first (the default), or 'DESC'. */
  order?: 'ASC' | 'DESC';
  /** Fetch each geometry too. */
  withGeometry?: boolean;
}

/** One result of a search. */
export interface SearchResult {
  /** The id. */
  id: string;
  /** Its distance from the centre, in the query's unit. */
  distance: number;
  /** The geometry, with withGeometry. */
  geometry?: Geometry | null;
}

/** The store createStore returns. */
export interface GeotiniStore {
  /** Writes a geometry under id in one MULTI with its point, and returns the string written. */
  set(id: string | number, input: GeometryInput, options?: { point?: readonly [number, number] }): Promise<string>;
  /** The geometry under id, or null. */
  get(id: string | number): Promise<Geometry | null>;
  /** The string under id, or null. */
  getString(id: string | number): Promise<string | null>;
  /** The geometries under several ids, in order, null where there's none. */
  getMany(ids: readonly (string | number)[]): Promise<(Geometry | null)[]>;
  /** Removes the geometry under id and its point. */
  delete(id: string | number): Promise<void>;
  /** GEOSEARCH on the GEO set. Redis 6.2 and newer. */
  search(query: SearchQuery): Promise<SearchResult[]>;
}

/** The options of cacheKey and cached. */
export interface CacheOptions extends DecodeOptions {
  /** The settings every key is written at: a precision, or encode's options without favor. Required. */
  to: number | CanonicalTarget;
  /** The prefix of the keys. 'geotini:cache:' by default. */
  prefix?: string;
  /** Seconds until a cached value expires. */
  ttl?: number;
}

/** The point a geometry goes into a GEO set at: its centroid, latitude within ±85.05112878. null without positions. */
export function geoPoint(geometry: Geometry | Feature): [number, number] | null;
/** A store of geometries under ids, in keys or one hash, with their points in a GEO set. */
export function createStore(client: RedisClient, options?: StoreOptions): GeotiniStore;
/** The cache key: prefix and the canonical string at options.to. */
export function cacheKey(input: GeometryInput, options: CacheOptions): string;
/** The cached value for a geometry, or compute(geometry) stored under its key. */
export function cached(client: RedisClient, input: GeometryInput, compute: (geometry: Geometry) => string | Promise<string>, options: CacheOptions): Promise<string>;
