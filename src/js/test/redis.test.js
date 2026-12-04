// /redis: the store and the cache against an in-memory stand-in for Redis,
// reached the way ioredis and node-redis 4 and 5 are reached. The real
// thing is integrations/redis/test.mjs.
import { test, exact, ok, throws } from './lib.js';
import { decode, encode, canonical, encodeValue, toValue, GeotiniError } from '../src/geotini.js';
import { createStore, cacheKey, cached, geoPoint } from '../src/redis.js';
import { sample } from './sample.js';

// Just enough of Redis: strings, hashes, and GEO sets as maps of points.
function fakeRedis() {
  const db = new Map(), log = [];
  const dist = ([x1, y1], [x2, y2]) => {
    const r = Math.PI / 180, a = Math.sin(((y2 - y1) * r) / 2) ** 2 + Math.cos(y1 * r) * Math.cos(y2 * r) * Math.sin(((x2 - x1) * r) / 2) ** 2;
    return 2 * 6372797.560856 * Math.asin(Math.sqrt(a));
  };
  const run = (args, buffers) => {
    log.push(args);
    for (const a of args) if (typeof a !== 'string' && !Buffer.isBuffer(a)) throw new TypeError('arguments are strings or Buffers');
    // Replies of bytes come back as Buffers only when asked for, as in the clients.
    if (buffers) {
      const out = run(args, false);
      const b = (x) => (x == null ? null : Buffer.isBuffer(x) ? x : Buffer.from(x));
      return Array.isArray(out) ? out.map(b) : b(out);
    }
    const [cmd, k, ...rest] = args;
    switch (cmd) {
      case 'SET': db.set(k, rest[0]); return 'OK';
      case 'GET': return db.get(k) ?? null;
      case 'MGET': return [k, ...rest].map((x) => db.get(x) ?? null);
      case 'DEL': return db.delete(k) ? 1 : 0;
      case 'HSET': (db.get(k) ?? db.set(k, new Map()).get(k)).set(rest[0], rest[1]); return 1;
      case 'HGET': return db.get(k)?.get(rest[0]) ?? null;
      case 'HMGET': return rest.map((f) => db.get(k)?.get(f) ?? null);
      case 'HDEL': return db.get(k)?.delete(rest[0]) ? 1 : 0;
      case 'GEOADD': (db.get(k) ?? db.set(k, new Map()).get(k)).set(rest[2], [+rest[0], +rest[1]]); return 1;
      case 'ZREM': return db.get(k)?.delete(rest[0]) ? 1 : 0;
      case 'GEOSEARCH': {
        const set = db.get(k) ?? new Map();
        const from = rest[0] === 'FROMMEMBER' ? set.get(rest[1]) : [+rest[1], +rest[2]];
        const at = rest.indexOf('BYRADIUS');
        const radius = +rest[at + 1];
        const rows = [...set].map(([m, p]) => [m, dist(from, p)]).filter((x) => x[1] <= radius).sort((a, b) => a[1] - b[1]);
        if (rest.includes('DESC')) rows.reverse();
        const c = rest.indexOf('COUNT');
        return (c >= 0 ? rows.slice(0, +rest[c + 1]) : rows).map(([m, d]) => [m, d.toFixed(4)]);
      }
      default: throw new Error('unknown command ' + cmd);
    }
  };
  return { db, log, run };
}

const ioredisLike = (f) => ({
  call: async (...args) => f.run(args),
  callBuffer: async (...args) => f.run(args, true),
  multi: (cmds) => ({ exec: async () => cmds.map((c) => [null, f.run([c[0].toUpperCase(), ...c.slice(1)])]) }),
});
const nodeRedisLike = (f, v4) => ({
  sendCommand: async (args, o) => f.run(args, v4 ? o?.returnBuffers : o?.typeMapping?.[36] === Buffer),
  multi() {
    const q = [];
    const m = { exec: async () => q.map((c) => f.run(c)) };
    m[v4 ? 'addCommand' : 'sendCommand'] = (c) => (q.push(c), m);
    return m;
  },
});
const clients = [['ioredis', ioredisLike], ['node-redis 4', (f) => nodeRedisLike(f, true)], ['node-redis 5', (f) => nodeRedisLike(f, false)]];

const prague = { type: 'Polygon', coordinates: [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]] };

test('redis: every sampled vector round-trips through the store, in keys and in a hash', async () => {
  const onGlobe = (g) => {
    const walk = (c) => (typeof c[0] === 'number' ? c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90 : c.every(walk));
    const geom = (m) => (m.type === 'GeometryCollection' ? m.geometries.every(geom) : walk(m.coordinates));
    return geom(g);
  };
  for (const [name, make] of clients) {
    const f = fakeRedis();
    const keys = createStore(make(f), { prefix: 'k:', geoKey: 'k-geo' }), hash = createStore(make(f), { hash: 'h', geoKey: false });
    for (const [i, c] of sample().entries()) {
      const globe = onGlobe(c.geometry);
      const s = encode(c.geometry, { ...c.options, favor: 'size' });
      if (globe) exact(await createStore(make(f), { prefix: 'k:', geoKey: 'k-geo', ...c.options }).set(i, c.geometry), s, name + ' ' + c.string);
      else await throwsAsync(() => keys.set(i, c.geometry), RangeError);
      exact(await createStore(make(f), { hash: 'h', geoKey: false, ...c.options }).set(i, c.string), s, name + ' ' + c.string);
      if (globe) exact(await keys.get(i), c.geometry, name + ' ' + c.string);
      exact(await hash.get(i), c.geometry, name + ' ' + c.string);
      exact(await hash.getString(String(i)), s);
    }
    exact(await keys.get('nothing'), null);
    exact(await hash.getMany([0, 'nothing', 1]), [decode(f.db.get('h').get('0')), null, decode(f.db.get('h').get('1'))]);
  }
});

test('redis: a binary store keeps values, and reads them with buffer replies', async () => {
  for (const [name, make] of clients) {
    const f = fakeRedis();
    for (const [i, c] of sample().entries()) {
      const v = encodeValue(c.geometry, { ...c.options, favor: 'size' });
      const s = encode(c.geometry, { ...c.options, favor: 'size' });
      const keys = createStore(make(f), { prefix: 'b:', geoKey: false, binary: true, ...c.options });
      const hash = createStore(make(f), { hash: 'bh', geoKey: false, binary: true, ...c.options });
      // a geometry, its string and its value all write the same value
      for (const input of [c.geometry, c.string, toValue(c.string)]) {
        const w = await keys.set(i, input);
        ok(w instanceof Uint8Array, 'a value');
        exact([...w], [...v], name + ' ' + c.string);
      }
      await hash.set(i, c.string);
      exact([...f.db.get('b:' + i)], [...v], 'stored as bytes');
      exact(await keys.get(i), c.geometry, name + ' ' + c.string);
      exact(await hash.get(i), c.geometry, name + ' ' + c.string);
      exact(await keys.getString(i), s);
    }
    const keys = createStore(make(f), { prefix: 'b:', geoKey: false, binary: true });
    exact((await keys.getMany([0, 'nothing'])).map((g) => g && g.type), [decode(sample()[0].string).type, null]);
    exact(await keys.getString('nothing'), null);
    // its decoder options hold for values: a limit on bytes
    f.db.set('b:big', Buffer.from(encodeValue({ type: 'LineString', coordinates: [[1, 2], [3, 4], [5, 6]] })));
    await throwsAsync(() => createStore(make(f), { prefix: 'b:', binary: true, decode: { maxLength: 5 } }).get('big'), GeotiniError, 'LIMIT_EXCEEDED');
    // the GEO point comes from the value
    const geo = createStore(make(f), { prefix: 'g:', binary: true, precision: 6 });
    await geo.set('p', { type: 'Point', coordinates: [14.42, 50.08] });
    exact((await geo.search({ lng: 14.42, lat: 50.08, radius: 10 })).map((r) => r.id), ['p']);
  }
  throws(() => createStore(make0(), { binary: 'yes' }), (e) => e instanceof TypeError, 'binary is a boolean');
});
const make0 = () => clients[0][1](fakeRedis());

async function throwsAsync(fn, type, code) {
  try {
    await fn();
  } catch (e) {
    ok(e instanceof type && (!code || e.code === code), `wrong error ${e?.name} ${e?.code} ${e?.message}`);
    return e;
  }
  throw new Error('expected a throw');
}

test('redis: the string and the point go in one MULTI, and search finds them', async () => {
  for (const [name, make] of clients) {
    const f = fakeRedis();
    const store = createStore(make(f), { prefix: 'parcel:', geoKey: 'parcels:geo', precision: 6 });
    const s = await store.set('p1', prague);
    exact(s, encode(prague, { precision: 6, favor: 'size' }));
    exact(f.log[0], ['SET', 'parcel:p1', s], name);
    exact(f.log[1].slice(0, 2), ['GEOADD', 'parcels:geo'], name);
    exact(f.log[1].slice(2).map(Number).slice(0, 2), geoPoint(decode(s)));
    await store.set('p2', { type: 'Point', coordinates: [14.43, 50.09] });
    await store.set('far', { type: 'Point', coordinates: [16.6, 49.2] });
    const rows = await store.search({ lng: 14.4227, lat: 50.0857, radius: 2000, withGeometry: true });
    exact(rows.map((r) => r.id), ['p1', 'p2'], name);
    ok(rows[0].distance < rows[1].distance && typeof rows[0].distance === 'number', 'distances');
    exact(rows[0].geometry, decode(s));
    exact((await store.search({ member: 'p1', radius: 1000, count: 1 })).map((r) => r.id), ['p1']);
    // an empty geometry has no point: its member goes
    await store.set('p2', { type: 'Polygon', coordinates: [] });
    exact(f.log.at(-1), ['ZREM', 'parcels:geo', 'p2']);
    await store.delete('p1');
    exact(f.log.slice(-2), [['DEL', 'parcel:p1'], ['ZREM', 'parcels:geo', 'p1']]);
    exact(await store.get('p1'), null);
    // a point given beats the centroid
    await store.set('p3', prague, { point: [14, 50] });
    exact(f.log.at(-1), ['GEOADD', 'parcels:geo', '14', '50', 'p3']);
  }
});

test('redis: options, ids, limits and the GEO set latitude', async () => {
  const f = fakeRedis(), c = ioredisLike(f);
  throws(() => createStore({}), (e) => e instanceof TypeError, 'not a client');
  throws(() => createStore(c, { hash: 'x', geoKey: 'x' }), (e) => e instanceof TypeError, 'same key');
  throws(() => createStore(c, { favor: 'speed' }), (e) => e instanceof RangeError, 'favor');
  const store = createStore(c);
  await throwsAsync(() => store.set('geo', prague), RangeError);
  await throwsAsync(() => store.set({}, prague), TypeError);
  await throwsAsync(() => createStore(c, { geoKey: false }).search({ lng: 0, lat: 0, radius: 1 }), TypeError);
  // decoder options pass through, with their codes
  f.run(['SET', 'geotini:plain', encode(prague)]);
  await throwsAsync(() => createStore(c, { decode: { checksum: true } }).get('plain'), GeotiniError, 'CHECKSUM');
  await throwsAsync(() => createStore(c, { decode: { maxPositions: 4 } }).get('plain'), GeotiniError, 'LIMIT_EXCEEDED');
  await throwsAsync(() => createStore(c, { decode: { maxLength: 4 } }).set('x', encode(prague)), GeotiniError, 'LIMIT_EXCEEDED');
  // Redis takes latitudes to 85.05112878 only
  exact(geoPoint({ type: 'Point', coordinates: [10, 89] }), [10, 85.05112878]);
  exact(geoPoint({ type: 'Point', coordinates: [] }), null);
  throws(() => geoPoint({ type: 'Point', coordinates: [190, 0] }), (e) => e instanceof RangeError, 'off the globe');
  await throwsAsync(() => store.set('x', prague, { point: [0, 89] }), RangeError);
});

test('redis: the cache is keyed by the canonical string at fixed settings', async () => {
  for (const [name, make] of clients) {
    const f = fakeRedis(), c = make(f);
    const to = { precision: 6 };
    const k = cacheKey(prague, { to });
    exact(k, 'geotini:cache:' + encode(prague, { precision: 6, favor: 'size' }));
    for (const s of [encode(prague, 6), encode(prague, { precision: 7, checksum: true }), canonical(encode(prague, 6))]) exact(cacheKey(s, { to }), k, s);
    exact(cacheKey(prague, { to: 6, prefix: 'a:' }), 'a:' + encode(prague, { precision: 6, favor: 'size' }));
    throws(() => cacheKey(prague, {}), (e) => e instanceof TypeError, 'to is required');
    throws(() => cacheKey(encode(prague), { to, checksum: true }), (e) => e.code === 'CHECKSUM', 'checksum');
    let calls = 0;
    const area = (g) => { calls++; return JSON.stringify(g.coordinates[0].length); };
    exact(await cached(c, prague, area, { to, ttl: 60 }), '6', name);
    exact(await cached(c, encode(prague, { precision: 7 }), area, { to }), '6', name);
    exact(calls, 1, name);
    exact(f.log.find((x) => x[0] === 'SET'), ['SET', k, '6', 'EX', '60'], name);
    await throwsAsync(() => cached(c, { type: 'Point', coordinates: [1, 2] }, () => 5, { to }), TypeError);
  }
});
