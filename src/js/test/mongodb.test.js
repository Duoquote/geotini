// /mongodb: documents, keys, index geometries and query filters, without a
// server. integrations/mongodb/test.mjs runs the same against MongoDB.
import { test, exact, ok, throws, rng } from './lib.js';
import { decode, encode, canonical, encodeValue, toValue, fromValue, GeotiniError } from '../src/geotini.js';
import { toDocument, fromDocument, key, indexGeometry, indexSpec, geoWithin, geoIntersects, near } from '../src/mongodb.js';
import { bounds, cover, centroid, sphereGeometry } from '../src/geoindex.js';
import { sample } from './sample.js';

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
// Inside the box, with the box possibly across the antimeridian.
const inBox = ([w, s, e, n], p) => p[1] >= s && p[1] <= n && (Math.abs(p[1]) === 90 || (w <= e ? p[0] >= w && p[0] <= e : p[0] >= w || p[0] <= e));

test('mongodb: every sampled vector round-trips through a document, the index in each mode', () => {
  const cases = sample();
  for (const c of cases) {
    const globe = onGlobe(c.geometry);
    for (const index of globe ? ['bbox', 'centroid', 'geometry', false] : [false]) {
      const doc = toDocument(c.geometry, { ...c.options, index });
      exact(doc.geom, encode(c.geometry, { ...c.options, favor: 'size' }), c.string);
      exact(fromDocument(doc), c.geometry, c.string);
      ok(index === false ? !('geom_index' in doc) : 'geom_index' in doc, 'index field ' + index);
    }
    // a string goes in as its canonical string at the settings given
    exact(toDocument(c.string, { ...c.options, index: false }).geom, canonical(c.string, { to: c.options }), c.string);
    if (globe) throws(() => indexGeometry(c.geometry, 'box'), (e) => e instanceof RangeError, 'mode');
    else throws(() => toDocument(c.geometry, c.options), (e) => e instanceof RangeError, 'off the globe ' + c.string);
  }
});

test('mongodb: binary: true keeps the binary value, and fromDocument reads either form', () => {
  for (const c of sample()) {
    const globe = onGlobe(c.geometry);
    const v = encodeValue(c.geometry, { ...c.options, favor: 'size' });
    const doc = toDocument(c.geometry, { ...c.options, binary: true, index: globe ? 'bbox' : false });
    ok(doc.geom instanceof Uint8Array, 'a Uint8Array');
    exact([...doc.geom], [...v], c.string);
    exact(fromDocument(doc), c.geometry, c.string);
    if (globe) exact(doc.geom_index, toDocument(c.geometry, c.options).geom_index, c.string);
    // a string, a value and a BSON Binary as the driver gives it back all give the same key
    const s = encode(c.geometry, { ...c.options, favor: 'size' });
    const binary = { _bsontype: 'Binary', buffer: Uint8Array.from([...v, 0, 0, 0]), position: v.length, sub_type: 0 };
    for (const input of [c.string, s, v, toValue(c.string), binary]) {
      exact([...key(input, { ...c.options, binary: true })], [...v], c.string);
      exact(key(input, c.options), s, c.string);
    }
    exact(fromDocument({ geom: binary }), c.geometry, c.string);
    exact(fromValue(key(c.string, { ...c.options, binary: true })), s, c.string);
  }
  throws(() => key('A', { binary: 1 }), (e) => e instanceof TypeError, 'binary is a boolean');
  // A value's refusals keep their codes, and the options pass through.
  throws(() => fromDocument({ geom: new Uint8Array([0, 0]) }), (e) => e instanceof GeotiniError && e.code === 'TRAILING_DATA', 'trailing');
  throws(() => fromDocument({ geom: Uint8Array.of(0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c) }, { maxLength: 6 }), (e) => e.code === 'LIMIT_EXCEEDED', 'limit');
  // A Binary of another subtype is not a value.
  throws(() => fromDocument({ geom: { _bsontype: 'Binary', buffer: new Uint8Array(1), position: 1, sub_type: 4 } }), (e) => e instanceof TypeError, 'UUID');
  exact(geoIntersects(encodeValue({ type: 'Point', coordinates: [1, 2] })), geoIntersects('CzHfA1yYg'), 'a value as the query geometry');
  exact(near(encodeValue({ type: 'Point', coordinates: [1, 2] })), near([1, 2]), 'near a value');
});

test('mongodb: the key is one string per geometry at fixed settings, however it was written', () => {
  const g = { type: 'Polygon', coordinates: [[[14.42267, 50.085635], [14.422729, 50.085679], [14.42269, 50.085718], [14.422664, 50.085719], [14.422621, 50.085681], [14.42267, 50.085635]]] };
  const k = key(g, { precision: 6 });
  exact(k, encode(g, { precision: 6, favor: 'size' }));
  for (const s of [encode(g, 6), encode(g, { precision: 6, favor: 'speed' }), encode(g, { precision: 7, checksum: true }), encode(g, { precision: 6, checksum: 'short' })]) exact(key(s, { precision: 6 }), k, s);
  exact(key({ type: 'Feature', properties: {}, geometry: g }, { precision: 6 }), k);
  throws(() => key(g, { precision: 6, favor: 'speed' }), (e) => e instanceof RangeError, 'favor');
});

test('mongodb: decoder options pass through, and refusals keep their codes', () => {
  const s = encode({ type: 'LineString', coordinates: [[0, 0], [1, 1], [2, 0]] });
  throws(() => fromDocument({ geom: s }, { checksum: true }), (e) => e instanceof GeotiniError && e.code === 'CHECKSUM', 'checksum');
  throws(() => fromDocument({ geom: s }, { maxPositions: 3 }), (e) => e.code === 'LIMIT_EXCEEDED', 'maxPositions');
  throws(() => fromDocument({ geom: s }, { maxLength: 3 }), (e) => e.code === 'LIMIT_EXCEEDED', 'maxLength');
  throws(() => toDocument(s, { decode: { checksum: true } }), (e) => e.code === 'CHECKSUM', 'toDocument decode');
  throws(() => geoIntersects(s, { decode: { maxPositions: 2 } }), (e) => e.code === 'LIMIT_EXCEEDED', 'query decode');
  throws(() => fromDocument({ geom: s.slice(0, -1) }), (e) => e instanceof GeotiniError, 'damaged');
  exact(fromDocument({}), null);
  exact(fromDocument({ a: { b: s } }, { field: 'a.b' }), decode(s));
  exact(fromDocument({ a: null }, { field: 'a.b' }), null);
});

test('mongodb: field names, the index spec and the query filters', () => {
  const g = { type: 'Point', coordinates: [13.40495, 52.52001] };
  exact(Object.keys(toDocument(g, { field: 'shape' })), ['shape', 'shape_index']);
  exact(Object.keys(toDocument(g, { field: 'shape', indexField: 'loc' })), ['shape', 'loc']);
  exact(toDocument(g).geom_index, { type: 'Point', coordinates: [13.40495, 52.52001] });
  exact(toDocument({ type: 'Polygon', coordinates: [] }).geom_index, null);
  exact(indexSpec(), { geom_index: '2dsphere' });
  exact(indexSpec({ field: 'shape' }), { shape_index: '2dsphere' });
  throws(() => toDocument(g, { field: 'a', indexField: 'a' }), (e) => e instanceof TypeError, 'same field');
  throws(() => toDocument(g, { field: '' }), (e) => e instanceof TypeError, 'empty field');
  const area = { type: 'Polygon', coordinates: [[[13, 52], [14, 52], [14, 53], [13, 53]]] };  // open ring
  const closed = { type: 'Polygon', coordinates: [[[13, 52], [14, 52], [14, 53], [13, 53], [13, 52]]] };
  exact(geoWithin(area), { geom_index: { $geoWithin: { $geometry: closed } } });
  exact(geoIntersects(encode(area)), { geom_index: { $geoIntersects: { $geometry: closed } } });
  exact(geoWithin(area, { strict: true, indexField: 'x' }).x.$geoWithin.$geometry.crs.properties.name, 'urn:x-mongodb:crs:strictwinding:EPSG:4326');
  throws(() => geoWithin({ type: 'MultiPoint', coordinates: [[0, 0]] }, { strict: true }), (e) => e instanceof RangeError, 'strict on a MultiPoint');
  throws(() => geoWithin({ type: 'Polygon', coordinates: [] }), (e) => e instanceof RangeError, 'empty');
  throws(() => geoWithin({ type: 'Point', coordinates: [200, 0] }), (e) => e instanceof RangeError, 'off the globe');
  exact(near([13.4, 52.5], { maxDistance: 500, minDistance: 10 }), { geom_index: { $near: { $geometry: { type: 'Point', coordinates: [13.4, 52.5] }, $maxDistance: 500, $minDistance: 10 } } });
  exact(near(encode(g)).geom_index.$near.$geometry, g);
  exact(near({ type: 'Point', coordinates: [1, 2, 3] }).geom_index.$near.$geometry, { type: 'Point', coordinates: [1, 2] });
  throws(() => near(encode({ type: 'LineString', coordinates: [[0, 0], [1, 1]] })), (e) => e instanceof TypeError, 'not a point');
});

test('mongodb: the 2dsphere geometry is 2D, closes rings, and drops what MongoDB refuses', () => {
  exact(sphereGeometry({ type: 'LineString', coordinates: [[0, 0, 5], [0, 0, 6], [1, 1, 7, 8]] }), { type: 'LineString', coordinates: [[0, 0], [1, 1]] });
  exact(sphereGeometry({ type: 'LineString', coordinates: [[0, 0], [0, 0]] }), { type: 'Point', coordinates: [0, 0] });
  exact(sphereGeometry({ type: 'MultiPolygon', coordinates: [[], [[[0, 0], [1, 0], [1, 1]]]] }), { type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]]]] });
  exact(sphereGeometry({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [] }] }), null);
  exact(sphereGeometry({ type: 'MultiLineString', coordinates: [[[0, 0]], [[1, 1], [2, 2]]] }), { type: 'MultiLineString', coordinates: [[[1, 1], [2, 2]]] });
});

test('mongodb: bounds hold every position, across the antimeridian and round the poles', () => {
  exact(bounds({ type: 'MultiPoint', coordinates: [[177, -17], [-178, -16]] }), [177, -17, -178, -16]);
  exact(bounds({ type: 'MultiPoint', coordinates: [[170, 0], [180, 1]] }), [170, 0, 180, 1]);
  exact(bounds({ type: 'Point', coordinates: [] }), null);
  // a great circle bulges toward the pole: 60 N to 60 N across 200 degrees goes near the pole
  const b = bounds({ type: 'LineString', coordinates: [[-100, 60], [100, 60]] });
  ok(b[3] > 84 && b[3] < 85 && b[0] === 100 && b[2] === -100, 'great circle ' + b);
  // a ring round the pole holds it
  exact(bounds({ type: 'Polygon', coordinates: [[[0, 80], [120, 80], [-120, 80], [0, 80]]] }).slice(0, 3), [-180, 80, 180]);
  ok(bounds({ type: 'Polygon', coordinates: [[[0, 80], [120, 80], [-120, 80], [0, 80]]] })[3] === 90, 'north pole');
  // random geometries: every position inside, the cover's rings closed and valid in shape
  const r = rng(7);
  for (let i = 0; i < 2000; i++) {
    const n = 1 + Math.floor(r() * 6), cx = r() * 360 - 180, cy = r() * 170 - 85, spread = [0.001, 1, 30, 200][i % 4];
    const pts = Array.from({ length: n }, () => [Math.max(-180, Math.min(180, cx + (r() - 0.5) * spread)), Math.max(-90, Math.min(90, cy + (r() - 0.5) * spread))]);
    const g = i % 2 ? { type: 'LineString', coordinates: pts } : { type: 'MultiPoint', coordinates: pts };
    const box = bounds(g);
    for (const p of pts) ok(inBox(box, p), `${JSON.stringify(p)} outside ${box}`);
    const c = cover(box);
    const rings = c.type === 'Point' ? [] : c.type === 'Polygon' ? c.coordinates : c.coordinates.map((p) => p[0]);
    for (const ring of rings) {
      ok(ring.length >= 4, 'ring length');
      exact(ring[0], ring[ring.length - 1]);
      for (let j = 1; j < ring.length; j++) {
        const [a, b2] = [ring[j - 1], ring[j]];
        ok(a[0] >= -180 && a[0] <= 180 && a[1] >= -90 && a[1] <= 90, 'on the globe');
        ok(a[0] !== b2[0] || a[1] !== b2[1], 'no repeated position');
        const d = Math.abs(b2[0] - a[0]);
        ok(Math.abs(a[1]) === 90 || Math.abs(b2[1]) === 90 || Math.min(d, 360 - d) <= 90, 'short edges');
      }
    }
    const cen = centroid(g);
    // A position at a pole has any longitude, so the centroid's can be anywhere.
    if (!pts.some((p) => Math.abs(p[1]) === 90)) ok(cen[0] >= -180 && cen[0] <= 180 && (box[0] > box[2] || inBox([box[0] - 1e-9, box[1] - 1e-9, box[2] + 1e-9, box[3] + 1e-9], cen)), 'centroid in the box');
  }
});

test('mongodb: the centroid', () => {
  exact(centroid({ type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]], [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]] }), [7 / 6, 7 / 6]);
  exact(centroid({ type: 'LineString', coordinates: [[0, 0], [2, 0], [2, 1]] }), [4 / 3, 1 / 6]);
  exact(centroid({ type: 'MultiPoint', coordinates: [[179, 0], [-179, 0]] }), [180, 0]);
  exact(centroid({ type: 'GeometryCollection', geometries: [{ type: 'Point', coordinates: [50, 50] }, { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] }] }), [1, 1]);
});
