// @duoquote/geotini/mongodb against a real MongoDB, through the official
// driver: inserts, the 2dsphere index, queries, and round trips.
//
//   docker run -d --rm -p 27017:27017 mongo
//   GEOTINI_MONGODB_URL=mongodb://127.0.0.1:27017 node --test integrations/mongodb/test.mjs
//
// GEOTINI_RESEARCH_DATA, a file from integrations/scripts/research-data.mjs,
// adds every geometry of the research sets.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { encode, encodeValue, toValue } from '../../src/js/src/geotini.js';
import { toDocument, fromDocument, key, indexSpec, geoWithin, geoIntersects, near } from '../../src/js/src/mongodb.js';

const url = process.env.GEOTINI_MONGODB_URL ?? 'mongodb://127.0.0.1:27017';
let client, db;

const vectors = JSON.parse(readFileSync(new URL('../../vectors/decode.json', import.meta.url), 'utf8')).cases;
const onGlobe = (g) => {
  const walk = (c) => (typeof c[0] === 'number' ? c[0] >= -180 && c[0] <= 180 && c[1] >= -90 && c[1] <= 90 : c.every(walk));
  const geom = (m) => (m.type === 'GeometryCollection' ? m.geometries.every(geom) : walk(m.coordinates));
  return geom(g);
};
const positions = (g, out = []) => {
  const walk = (c) => (typeof c[0] === 'number' ? out.push(c) : c.forEach(walk));
  if (g.type === 'GeometryCollection') g.geometries.forEach((m) => positions(m, out));
  else walk(g.coordinates);
  return out;
};
// Every edge of a geometry, a ring's closing edge included, as [a, b].
const edgesOf = (g, out = []) => {
  const path = (p, ring) => {
    for (let i = 1; i < p.length; i++) out.push([p[i - 1], p[i]]);
    if (ring && p.length > 1) out.push([p[p.length - 1], p[0]]);
  };
  const c = g.coordinates;
  if (g.type === 'GeometryCollection') g.geometries.forEach((m) => edgesOf(m, out));
  else if (g.type === 'LineString') path(c, false);
  else if (g.type === 'MultiLineString') c.forEach((l) => path(l, false));
  else if (g.type === 'Polygon') c.forEach((r) => path(r, true));
  else if (g.type === 'MultiPolygon') c.forEach((p) => p.forEach((r) => path(r, true)));
  return out.filter(([a, b]) => (a[0] !== b[0] || a[1] !== b[1]) && Math.abs(a[1]) !== 90 && Math.abs(b[1]) !== 90);
};
// The settings a vector's string was written at.
const settings = (c) => ({ precision: c.precision, zPrecision: c.zPrecision, mPrecision: c.mPrecision });
const geometryCases = vectors.filter((c) => c.kind === 'geometry' && !c.options && onGlobe(c.geometry));

before(async () => {
  client = await MongoClient.connect(url, { serverSelectionTimeoutMS: 10000 });
  db = client.db('geotini_test_' + process.pid);
  await db.dropDatabase();
  const info = await db.admin().serverInfo();
  console.log(`MongoDB ${info.version}, driver ${JSON.parse(readFileSync(new URL('../node_modules/mongodb/package.json', import.meta.url), 'utf8')).version}`);
});
after(async () => {
  await db?.dropDatabase();
  await client?.close();
});

// Inserts one document per geometry, unordered, and returns the ids MongoDB refused.
async function insertAll(coll, docs) {
  try {
    await coll.insertMany(docs, { ordered: false });
    return [];
  } catch (e) {
    if (!e.writeErrors) throw e;
    const errs = Array.isArray(e.writeErrors) ? e.writeErrors : Object.values(e.writeErrors);
    return errs.map((w) => docs[w.index]._id);
  }
}

test('every vector on the globe goes in with a bbox and a centroid index, and comes back exact', async () => {
  for (const index of ['bbox', 'centroid']) {
    const coll = db.collection('vectors_' + index);
    await coll.createIndex(indexSpec());
    const docs = geometryCases.map((c, i) => ({ _id: i, ...toDocument(c.geometry, { ...settings(c), index }) }));
    const refused = await insertAll(coll, docs);
    assert.deepEqual(refused, [], `${index}: MongoDB refused ${refused.length}`);
    for await (const doc of coll.find()) assert.deepStrictEqual(fromDocument(doc), geometryCases[doc._id].geometry, geometryCases[doc._id].string);
    console.log(`${index}: ${docs.length} vectors in, ${docs.filter((d) => d.geom_index === null).length} of them empty (null index)`);
  }
});

// The middle of the great-circle arc from a to b, as MongoDB draws the edge.
function midpoint(a, b) {
  const r = Math.PI / 180, u = (p) => [Math.cos(p[1] * r) * Math.cos(p[0] * r), Math.cos(p[1] * r) * Math.sin(p[0] * r), Math.sin(p[1] * r)];
  const [x1, y1, z1] = u(a), [x2, y2, z2] = u(b), x = x1 + x2, y = y1 + y2, z = z1 + z2, l = Math.hypot(x, y, z);
  return l < 1e-9 ? null : [Math.atan2(y, x) / r, Math.atan2(z, Math.hypot(x, y)) / r];
}

test('the bbox index holds its geometry, positions and edges, read the way MongoDB reads them', async () => {
  const coll = db.collection('vectors_bbox');
  let checked = 0;
  for (const [i, c] of geometryCases.entries()) {
    const ps = positions(c.geometry), es = edgesOf(c.geometry);
    if (!ps.length) continue;
    // up to 8 positions and the middles of up to 8 edges, spread over the geometry
    const pick = (list) => list.filter((_, j) => j % Math.max(1, Math.floor(list.length / 8)) === 0);
    const points = [...pick(ps), ...pick(es).map(([a, b]) => midpoint(a, b)).filter(Boolean)];
    for (const p of points) {
      const hit = await coll.findOne({ _id: i, geom_index: { $geoIntersects: { $geometry: { type: 'Point', coordinates: [p[0], p[1]] } } } });
      assert.ok(hit, `${c.string}: [${p}] isn't in its bbox index`);
      checked++;
    }
  }
  console.log(`${checked} positions and edge middles checked against their geometry's bbox index`);
});

test('the whole geometry as the index: what MongoDB takes and what it refuses', async () => {
  const coll = db.collection('vectors_geometry');
  await coll.createIndex(indexSpec());
  const docs = geometryCases.map((c, i) => ({ _id: i, ...toDocument(c.geometry, { ...settings(c), index: 'geometry' }) }));
  const refused = await insertAll(coll, docs);
  const types = {};
  for (const id of refused) types[geometryCases[id].geometry.type] = (types[geometryCases[id].geometry.type] ?? 0) + 1;
  console.log(`geometry: ${docs.length - refused.length} of ${docs.length} vectors in; refused by type ${JSON.stringify(types)}`);
  // The vectors hold random rings that cross themselves; points and lines must all go in.
  for (const t of ['Point', 'MultiPoint', 'LineString', 'MultiLineString']) assert.equal(types[t] ?? 0, 0, t);
});

test('queries: intersects, within, near, across the antimeridian and round a pole', async () => {
  const coll = db.collection('places');
  await coll.createIndex(indexSpec());
  const places = {
    building: { type: 'Polygon', coordinates: [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]] },
    fiji: { type: 'MultiPolygon', coordinates: [[[[177, -17], [180, -17], [180, -16], [177, -17]]], [[[-180, -17], [-178, -17], [-178, -16], [-180, -16], [-180, -17]]]] },
    antarctica: { type: 'Polygon', coordinates: [[[-180, -90], [-180, -63], [-90, -65], [0, -70], [90, -66], [180, -63], [180, -90], [-180, -90]]] },
    river: { type: 'LineString', coordinates: [[14.41, 50.05], [14.415, 50.08], [14.413, 50.1]], },
    empty: { type: 'Polygon', coordinates: [] },
  };
  for (const [name, g] of Object.entries(places)) await coll.insertOne({ _id: name, ...toDocument(g, { precision: 6 }) });
  const ids = async (filter) => (await coll.find(filter).toArray()).map((d) => d._id).sort();
  const prague = { type: 'Polygon', coordinates: [[[14.3, 50], [14.6, 50], [14.6, 50.2], [14.3, 50.2], [14.3, 50]]] };
  assert.deepEqual(await ids(geoWithin(prague)), ['building', 'river']);
  assert.deepEqual(await ids(geoIntersects(encode(prague))), ['building', 'river']);
  assert.deepEqual(await ids(geoIntersects({ type: 'Point', coordinates: [-179.5, -16.5] })), ['fiji']);
  assert.deepEqual(await ids(geoIntersects({ type: 'Point', coordinates: [178, -16.9] })), ['fiji']);
  assert.deepEqual(await ids(geoIntersects({ type: 'Point', coordinates: [0, -89.9] })), ['antarctica']);
  assert.deepEqual(await ids(geoIntersects({ type: 'Point', coordinates: [45, -80] })), ['antarctica']);
  const nearest = (await coll.find(near([14.4227, 50.0857], { maxDistance: 5000 })).toArray()).map((d) => d._id);
  assert.deepEqual(nearest, ['building', 'river']);
  // a polygon larger than a hemisphere, by its winding: everything but a box round Prague
  const rest = { type: 'Polygon', coordinates: [[[14.3, 50], [14.3, 50.2], [14.6, 50.2], [14.6, 50], [14.3, 50]]] };
  assert.deepEqual(await ids(geoIntersects(rest, { strict: true })), ['antarctica', 'fiji']);
  // the empty geometry is stored, with a null index field that no query finds
  assert.equal(fromDocument(await coll.findOne({ _id: 'empty' })).type, 'Polygon');
  assert.deepEqual(await ids({ geom_index: null }), ['empty']);
});

test('a unique index on the canonical string keeps one document per geometry', async () => {
  const coll = db.collection('unique');
  await coll.createIndex({ geom: 1 }, { unique: true });
  const g = { type: 'LineString', coordinates: [[13.404954, 52.520008], [13.405, 52.521], [13.41, 52.52]] };
  await coll.insertOne(toDocument(g, { precision: 6 }));
  for (const s of [encode(g, 6), encode(g, { precision: 6, favor: 'speed', checksum: true }), encode(g, 7)]) {
    await assert.rejects(coll.insertOne(toDocument(s, { precision: 6 })), (e) => e.code === 11000, s);
    assert.ok(await coll.findOne({ geom: key(s, { precision: 6 }) }), 'found by key ' + s);
  }
});

test('binary: true stores BSON Binary, which comes back as a value and decodes the same', async () => {
  const coll = db.collection('binary');
  await coll.createIndex(indexSpec());
  await coll.insertMany(geometryCases.map((c, i) => ({ _id: i, ...toDocument(c.geometry, { ...settings(c), binary: true }) })));
  let n = 0;
  for await (const doc of coll.find()) {
    const c = geometryCases[doc._id];
    assert.equal(doc.geom._bsontype, 'Binary', 'a BSON Binary');
    assert.deepEqual([...doc.geom.buffer.subarray(0, doc.geom.position)], [...encodeValue(c.geometry, { ...settings(c), favor: 'size' })]);
    assert.deepStrictEqual(fromDocument(doc), c.geometry, c.string);
    n++;
  }
  assert.equal(n, geometryCases.length);
  // with promoteBuffers the driver gives a Buffer, which reads the same
  const doc = await coll.findOne({ _id: 0 }, { promoteBuffers: true });
  assert.ok(doc.geom instanceof Uint8Array);
  assert.deepStrictEqual(fromDocument(doc), geometryCases[0].geometry);
  // a unique index on the value, and a lookup by key
  const unique = db.collection('unique_binary');
  await unique.createIndex({ geom: 1 }, { unique: true });
  const g = { type: 'LineString', coordinates: [[13.404954, 52.520008], [13.405, 52.521], [13.41, 52.52]] };
  await unique.insertOne(toDocument(g, { precision: 6, binary: true }));
  for (const s of [encode(g, 7), toValue(encode(g, { precision: 6, checksum: true }))]) {
    await assert.rejects(unique.insertOne(toDocument(s, { precision: 6, binary: true })), (e) => e.code === 11000);
    assert.ok(await unique.findOne({ geom: key(s, { precision: 6, binary: true }) }), 'found by key');
  }
  console.log(`${n} values as BSON Binary`);
});

test('Z and M stay in the string, and the index is 2D', async () => {
  const coll = db.collection('zm');
  await coll.createIndex(indexSpec());
  const g = { type: 'LineString', coordinates: [[13.4, 52.5, 34.5, 1700000000], [13.41, 52.51, 36, 1700000060]] };
  for (const index of ['bbox', 'centroid', 'geometry']) {
    const doc = toDocument(g, { precision: 6, zPrecision: 1, mPrecision: 0, index });
    const { insertedId } = await coll.insertOne(doc);
    assert.deepStrictEqual(fromDocument(await coll.findOne({ _id: insertedId })), g);
  }
});

const research = process.env.GEOTINI_RESEARCH_DATA;
test('the research sets: every geometry goes in with each kind of index', { skip: !research || !existsSync(research) }, async () => {
  const sets = JSON.parse(readFileSync(research, 'utf8')).sets;
  for (const set of sets) {
    const out = [];
    for (const index of ['bbox', 'centroid', 'geometry']) {
      const coll = db.collection(`research_${set.name}_${index}`);
      await coll.createIndex(indexSpec());
      const refused = await insertAll(coll, set.geometries.map((g, i) => ({ _id: i, ...toDocument(g, { precision: set.precision, index }) })));
      if (index !== 'geometry') assert.deepEqual(refused, [], `${set.name} ${index}`);
      out.push(`${index} ${set.geometries.length - refused.length}/${set.geometries.length}`);
      await coll.drop();
    }
    console.log(`${set.name}: ${out.join(', ')}`);
  }
});
