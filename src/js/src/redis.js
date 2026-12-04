// Geometries in Redis as geotini strings: one key or one hash field per
// geometry, with its centroid in a GEO set so GEOSEARCH finds it, and a
// cache keyed by the canonical string. Redis GEO holds points only, so the
// string keeps the geometry and the point makes it searchable. No Redis
// code is imported: you pass a client of node-redis (4 and newer) or
// ioredis (5 and newer), and the functions send it raw commands.
//
//   import { createStore, cached } from '@duoquote/geotini/redis';
//   const parcels = createStore(client, { prefix: 'parcel:', geoKey: 'parcels:geo', precision: 6 });
//   await parcels.set('p1', geometry);
//   const near = await parcels.search({ lng: 14.42, lat: 50.08, radius: 500, withGeometry: true });
//   const area = await cached(client, str, (g) => String(turf.area(g)), { to: { precision: 6 }, ttl: 3600 });
//
// With `binary: true` a store keeps each geometry's binary value (SPEC.md
// section 23) instead of its string, about three quarters of the bytes, and
// reads it back with buffer replies.
/* @ts-self-types="../types/redis.d.ts" */
import { encode, decode, canonical, encodeValue, decodeValue, canonicalValue, toValue, fromValue } from './geotini.js';
import { centroid, onGlobe } from './geoindex.js';

// Redis keeps GEO points as 52-bit geohashes in Web Mercator's latitude range.
const MAX_LAT = 85.05112878;
const OWN = { maxLength: Infinity, maxPositions: Infinity };
const reading = (o) => (o == null ? undefined : { checksum: o.checksum, maxLength: o.maxLength, maxPositions: o.maxPositions });

// Bytes as the clients send them: a Buffer, which both take as a binary
// argument. A plain Uint8Array would be turned into text.
const arg = (b) => (globalThis.Buffer ? globalThis.Buffer.from(b.buffer, b.byteOffset, b.byteLength) : b);

// send(args), sendBuffer(args) for a reply of bytes, and transaction(list
// of args) for the two clients, from what they have: ioredis has call()
// and callBuffer(), node-redis has sendCommand(args, options). node-redis 4
// takes returnBuffers there, and 5 and newer a typeMapping of blob strings
// (RESP type 36, '$') to Buffer; each ignores the other's option.
function driver(client) {
  if (client && typeof client.call === 'function' && typeof client.multi === 'function') {
    return {
      send: (args) => client.call(...args),
      sendBuffer: (args) => client.callBuffer(...args),
      async transaction(cmds) {
        const out = await client.multi(cmds.map((c) => [c[0].toLowerCase(), ...c.slice(1)])).exec();
        for (const [err] of out ?? []) if (err) throw err;
        return out.map((r) => r[1]);
      },
    };
  }
  if (client && typeof client.sendCommand === 'function' && typeof client.multi === 'function') {
    return {
      send: (args) => client.sendCommand(args),
      sendBuffer: (args) => client.sendCommand(args, { returnBuffers: true, typeMapping: { 36: globalThis.Buffer } }),
      transaction(cmds) {
        const m = client.multi();
        for (const c of cmds) (typeof m.addCommand === 'function' ? m.addCommand(c) : m.sendCommand(c));
        return m.exec();
      },
    };
  }
  throw new TypeError('Expected a node-redis or ioredis client');
}

const text = (v) => (v == null ? null : typeof v === 'string' ? v : String(v));

const target = (o) => {
  if (o?.favor !== undefined) throw new RangeError("the strings are always written with favor 'size', the canonical encoder");
  return { precision: o?.precision, zPrecision: o?.zPrecision, mPrecision: o?.mPrecision, checksum: o?.checksum };
};

// The canonical string at the store's or the cache's settings, or with
// binary its value. The input is a geometry, a geotini string or a value.
const write = (input, to, read, binary) => {
  if (typeof input === 'string') return binary ? toValue(canonical(input, { ...read, to }), OWN) : canonical(input, { ...read, to });
  if (input instanceof Uint8Array) return binary ? canonicalValue(input, { ...read, to }) : canonical(fromValue(input, read), { ...OWN, to });
  return binary ? encodeValue(input, { ...to, favor: 'size' }) : encode(input, { ...to, favor: 'size' });
};

/**
 * The point a geometry goes into a GEO set at: its centroid (planar, by
 * area, length or count, unwrapped across the antimeridian), with the
 * latitude kept within the ±85.05112878 degrees Redis takes. null for a
 * geometry without positions.
 */
export function geoPoint(geometry) {
  if (geometry?.type === 'Feature') geometry = geometry.geometry;
  onGlobe(geometry, 'a Redis GEO set');
  const c = centroid(geometry);
  if (!c) return null;
  return [c[0], Math.max(-MAX_LAT, Math.min(MAX_LAT, c[1]))];
}

/**
 * A store of geometries under ids. Each is the canonical string at the
 * store's settings, or with `binary: true` its binary value, in its own key
 * (prefix + id) or, with `hash`, a field of one hash; and its point is in
 * the GEO set geoKey (prefix + 'geo' unless given, false for none). Writes
 * go in one MULTI, so the geometry and the point change together.
 */
export function createStore(client, options = {}) {
  const r = driver(client);
  const prefix = options.prefix ?? 'geotini:', hash = options.hash, read = reading(options.decode), binary = options.binary ?? false;
  if (typeof binary !== 'boolean') throw new TypeError('binary must be true or false');
  const geoKey = options.geoKey === undefined ? prefix + 'geo' : options.geoKey;
  const to = target(options);
  if (hash !== undefined && (typeof hash !== 'string' || !hash)) throw new TypeError('hash must be a non-empty string');
  if (geoKey !== false && (typeof geoKey !== 'string' || !geoKey || geoKey === hash)) throw new TypeError('geoKey must be a non-empty string other than hash, or false');
  const id = (v) => {
    if (typeof v !== 'string' && typeof v !== 'number') throw new TypeError('An id is a string or a number');
    v = String(v);
    if (!hash && prefix + v === geoKey) throw new RangeError(`The id ${v} would be the key of the GEO set`);
    return v;
  };
  const getCmd = (k) => (hash ? ['HGET', hash, k] : ['GET', prefix + k]);
  // A store's own form: a value comes back as a Buffer, a string as text.
  const fetch = (args) => (binary ? r.sendBuffer(args) : r.send(args));
  const decodeOr = (s) => (s == null ? null : binary ? decodeValue(s, read) : decode(text(s), read));
  const store = {
    /**
     * Writes a geometry, a Feature, a geotini string or a binary value under
     * id, and returns what it wrote: the string, or the value in a binary
     * store. `point` overrides the centroid.
     */
    async set(k, input, o) {
      k = id(k);
      const s = write(input, to, read, binary);
      const v = binary ? arg(s) : s;
      const cmds = [hash ? ['HSET', hash, k, v] : ['SET', prefix + k, v]];
      if (geoKey !== false) {
        const p = o?.point ?? geoPoint(binary ? decodeValue(s, OWN) : decode(s, OWN));
        if (p) {
          if (!(p[0] >= -180 && p[0] <= 180 && p[1] >= -MAX_LAT && p[1] <= MAX_LAT)) throw new RangeError('A GEO point needs a longitude and a latitude within ±85.05112878');
          cmds.push(['GEOADD', geoKey, String(p[0]), String(p[1]), k]);
        } else cmds.push(['ZREM', geoKey, k]);
      }
      await r.transaction(cmds);
      return s;
    },
    /** The geometry under id, or null. */
    async get(k) {
      return decodeOr(await fetch(getCmd(id(k))));
    },
    /** The string under id, or null. A binary store converts its value. */
    async getString(k) {
      if (!binary) return text(await r.send(getCmd(id(k))));
      const b = await fetch(getCmd(id(k)));
      return b == null ? null : fromValue(b, read);
    },
    /** The geometries under several ids, in order, null where there's none. */
    async getMany(ids) {
      if (!ids.length) return [];
      const ks = ids.map(id);
      const out = await fetch(hash ? ['HMGET', hash, ...ks] : ['MGET', ...ks.map((k) => prefix + k)]);
      return out.map(decodeOr);
    },
    /** Removes the geometry under id and its point. */
    async delete(k) {
      k = id(k);
      const cmds = [hash ? ['HDEL', hash, k] : ['DEL', prefix + k]];
      if (geoKey !== false) cmds.push(['ZREM', geoKey, k]);
      await r.transaction(cmds);
    },
    /**
     * GEOSEARCH on the GEO set: from { lng, lat } or { member }, within
     * `radius` or a `width` by `height` box, in `unit` (m, km, mi or ft;
     * m by default), nearest first unless `order: 'DESC'`, at most `count`.
     * Gives [{ id, distance }], and each geometry too with `withGeometry`.
     * Redis 6.2 and newer.
     */
    async search(q) {
      if (geoKey === false) throw new TypeError('This store has no GEO set');
      const unit = q.unit ?? 'm';
      const args = ['GEOSEARCH', geoKey];
      if (q.member != null) args.push('FROMMEMBER', String(q.member));
      else args.push('FROMLONLAT', String(q.lng), String(q.lat));
      if (q.radius != null) args.push('BYRADIUS', String(q.radius), unit);
      else args.push('BYBOX', String(q.width), String(q.height), unit);
      args.push(q.order === 'DESC' ? 'DESC' : 'ASC');
      if (q.count != null) args.push('COUNT', String(q.count), ...(q.any ? ['ANY'] : []));
      args.push('WITHDIST');
      const rows = (await r.send(args)).map((x) => ({ id: text(x[0]), distance: Number(text(x[1])) }));
      if (q.withGeometry && rows.length) {
        const gs = await store.getMany(rows.map((x) => x.id));
        rows.forEach((x, i) => (x.geometry = gs[i]));
      }
      return rows;
    },
  };
  return store;
}

/**
 * The cache key for a geometry, a Feature or a geotini string: prefix
 * ('geotini:cache:') and the canonical string at options.to, the settings
 * your application fixes (a precision or encode's options). `to` is
 * required: a key at the string's own settings would give one geometry
 * several keys. A string is read with checksum, maxLength and maxPositions.
 */
export function cacheKey(input, options) {
  const to = options?.to;
  if (to == null) throw new TypeError('cacheKey needs options.to, the settings every key is written at');
  const prefix = options.prefix ?? 'geotini:cache:';
  const t = typeof to === 'number' ? { precision: to } : to;
  return prefix + write(input, t, reading(options));
}

/**
 * The cached value for a geometry, or compute(geometry) stored under its
 * cacheKey, with an expiry of `ttl` seconds when given. Values are strings:
 * serialize anything else yourself.
 */
export async function cached(client, input, compute, options) {
  const r = driver(client), k = cacheKey(input, options);
  const hit = await r.send(['GET', k]);
  if (hit != null) return text(hit);
  const v = await compute(decode(k.slice((options.prefix ?? 'geotini:cache:').length), OWN));
  if (typeof v !== 'string') throw new TypeError('compute must return a string');
  await r.send(options.ttl != null ? ['SET', k, v, 'EX', String(options.ttl)] : ['SET', k, v]);
  return v;
}
