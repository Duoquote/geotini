// @duoquote/geotini/redis against a real Redis, through node-redis and
// ioredis: the store in keys and in a hash, GEOSEARCH, and the cache.
//
//   docker run -d --rm -p 6379:6379 redis
//   GEOTINI_REDIS_URL=redis://127.0.0.1:6379 node --test integrations/redis/test.mjs
//
// GEOTINI_REDIS_CLIENTS picks the clients, 'node-redis,ioredis' by default.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { encode, decode, canonical, encodeValue } from '../../src/js/src/geotini.js';
import { createStore, cacheKey, cached, geoPoint } from '../../src/js/src/redis.js';

const url = process.env.GEOTINI_REDIS_URL ?? 'redis://127.0.0.1:6379';
const wanted = (process.env.GEOTINI_REDIS_CLIENTS ?? 'node-redis,ioredis').split(',');
const version = (name) => JSON.parse(readFileSync(new URL(`../node_modules/${name}/package.json`, import.meta.url), 'utf8')).version;

const clients = [];
if (wanted.includes('node-redis')) {
  const { createClient } = await import('redis');
  const c = createClient({ url });
  await c.connect();
  clients.push([`node-redis ${version('redis')}`, c, () => c.quit()]);
}
if (wanted.includes('ioredis')) {
  const { default: Redis } = await import('ioredis');
  const c = new Redis(url);
  clients.push([`ioredis ${version('ioredis')}`, c, () => c.quit()]);
}
after(async () => {
  for (const [, , quit] of clients) await quit();
});

const vectors = JSON.parse(readFileSync(new URL('../../vectors/decode.json', import.meta.url), 'utf8')).cases;
const onGlobe = (g) => {
  const walk = (c) => (typeof c[0] === 'number' ? c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90 : c.every(walk));
  const geom = (m) => (m.type === 'GeometryCollection' ? m.geometries.every(geom) : walk(m.coordinates));
  return geom(g);
};
const cases = vectors.filter((c) => c.kind === 'geometry' && !c.options);
const settings = (c) => ({ precision: c.precision, zPrecision: c.zPrecision, mPrecision: c.mPrecision });
const send = (c, args) => (typeof c.call === 'function' ? c.call(...args) : c.sendCommand(args));

for (const [name, client] of clients) {
  const ns = `geotini-test-${process.pid}-${name.split(' ')[0]}:`;

  test(`${name}: every vector round-trips through keys and a hash, with its point in the GEO set`, async () => {
    console.log(`${name}, Redis ${String(await send(client, ['INFO', 'server'])).match(/redis_version:(\S+)/)[1]}`);
    let points = 0;
    for (const [i, c] of cases.entries()) {
      const globe = onGlobe(c.geometry);
      const keys = createStore(client, { prefix: ns + 'k:', geoKey: globe ? ns + 'geo' : false, ...settings(c) });
      const hash = createStore(client, { hash: ns + 'h', geoKey: false, ...settings(c) });
      const s = encode(c.geometry, { ...settings(c), favor: 'size' });
      assert.equal(await keys.set(i, c.geometry), s);
      assert.equal(await hash.set(i, c.string), s);
      assert.deepStrictEqual(await keys.get(i), c.geometry, c.string);
      assert.deepStrictEqual(await hash.get(i), c.geometry, c.string);
      if (globe && geoPoint(c.geometry)) points++;
    }
    assert.equal(Number(await send(client, ['ZCARD', ns + 'geo'])), points);
    // GEOPOS gives back each point to Redis's 52-bit precision, about 0.6 mm
    for (const [i, c] of cases.entries()) {
      if (!onGlobe(c.geometry) || !geoPoint(c.geometry)) continue;
      const [pos] = await send(client, ['GEOPOS', ns + 'geo', String(i)]);
      const want = geoPoint(decode(encode(c.geometry, { ...settings(c), favor: 'size' })));
      assert.ok(Math.abs(Number(pos[0]) - want[0]) < 1e-5 && Math.abs(Number(pos[1]) - want[1]) < 1e-5, `${c.string}: ${pos} vs ${want}`);
    }
    console.log(`${cases.length} vectors in keys and a hash, ${points} points in the GEO set`);
  });

  test(`${name}: search finds geometries by distance, and delete takes the point too`, async () => {
    const store = createStore(client, { prefix: ns + 'parcel:', geoKey: ns + 'parcels', precision: 6 });
    const building = { type: 'Polygon', coordinates: [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]] };
    await store.set('building', building);
    await store.set('bridge', { type: 'LineString', coordinates: [[14.4105, 50.0865], [14.4136, 50.0863]] });
    await store.set('brno', { type: 'Point', coordinates: [16.6068, 49.1951] });
    await store.set('fiji', { type: 'MultiPolygon', coordinates: [[[[177, -17], [180, -17], [180, -16], [177, -17]]], [[[-180, -17], [-178, -17], [-178, -16], [-180, -16], [-180, -17]]]] });
    const rows = await store.search({ lng: 14.4227, lat: 50.0857, radius: 2, unit: 'km', withGeometry: true });
    assert.deepEqual(rows.map((r) => r.id), ['building', 'bridge']);
    assert.ok(rows[0].distance < 0.01 && rows[1].distance > 0.5 && rows[1].distance < 1, JSON.stringify(rows));
    assert.deepStrictEqual(rows[0].geometry, decode(encode(building, { precision: 6, favor: 'size' })));
    assert.deepEqual((await store.search({ member: 'building', radius: 300, unit: 'km', order: 'DESC' })).map((r) => r.id), ['brno', 'bridge', 'building']);
    assert.deepEqual((await store.search({ lng: 14.42, lat: 50.08, width: 400, height: 200, unit: 'km', count: 1 })).map((r) => r.id), ['building']);
    // The Fiji point is the centroid across the antimeridian, not near 0
    // degrees, and a search from the other side finds it. (GEOSEARCH from
    // exactly 180 found nothing in Redis 6.2 and 8.12; -180 works.)
    assert.deepEqual((await store.search({ lng: 179.99, lat: -16.5, radius: 200, unit: 'km' })).map((r) => r.id), ['fiji']);
    await store.delete('bridge');
    assert.equal(await store.get('bridge'), null);
    assert.deepEqual((await store.search({ member: 'building', radius: 2, unit: 'km' })).map((r) => r.id), ['building']);
    // a set that fails leaves nothing behind: the MULTI is one write
    await assert.rejects(store.set('x', { type: 'Point', coordinates: [0, 89] }, { point: [0, 89] }), RangeError);
    assert.equal(await store.get('x'), null);
  });

  test(`${name}: a binary store keeps values as bytes and reads them with buffer replies`, async () => {
    for (const [i, c] of cases.entries()) {
      const keys = createStore(client, { prefix: ns + 'bk:', geoKey: false, binary: true, ...settings(c) });
      const hash = createStore(client, { hash: ns + 'bh', geoKey: false, binary: true, ...settings(c) });
      const v = encodeValue(c.geometry, { ...settings(c), favor: 'size' });
      assert.deepEqual([...await keys.set(i, c.geometry)], [...v]);
      await hash.set(i, c.string);
      assert.deepStrictEqual(await keys.get(i), c.geometry, c.string);
      assert.deepStrictEqual(await hash.get(i), c.geometry, c.string);
      assert.equal(await keys.getString(i), encode(c.geometry, { ...settings(c), favor: 'size' }));
    }
    const keys = createStore(client, { prefix: ns + 'bk:', geoKey: false, binary: true });
    const many = await keys.getMany([0, 'nothing', 1]);
    assert.deepStrictEqual(many, [cases[0].geometry, null, cases[1].geometry]);
    assert.equal(Number(await send(client, ['STRLEN', ns + 'bk:0'])), encodeValue(cases[0].geometry, { ...settings(cases[0]), favor: 'size' }).length);
    console.log(`${cases.length} values in keys and a hash`);
  });

  test(`${name}: the cache is keyed by the canonical string, and expires`, async () => {
    const g = { type: 'LineString', coordinates: [[13.404954, 52.520008], [13.405, 52.521], [13.41, 52.52]] };
    const to = { precision: 6 }, prefix = ns + 'cache:';
    let calls = 0;
    const compute = (geom) => { calls++; return String(geom.coordinates.length); };
    assert.equal(await cached(client, g, compute, { to, prefix, ttl: 100 }), '3');
    for (const s of [encode(g, 6), encode(g, { precision: 7, checksum: true }), canonical(encode(g, { precision: 6, favor: 'speed' }))]) {
      assert.equal(await cached(client, s, compute, { to, prefix }), '3');
    }
    assert.equal(calls, 1);
    const ttl = Number(await send(client, ['TTL', cacheKey(g, { to, prefix })]));
    assert.ok(ttl > 0 && ttl <= 100, 'ttl ' + ttl);
  });

  test(`${name}: clean up`, async () => {
    const keys = await send(client, ['KEYS', ns + '*']);
    if (keys.length) await send(client, ['DEL', ...keys]);
  });
}
