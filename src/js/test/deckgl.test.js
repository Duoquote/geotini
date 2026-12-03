// /deckgl: the data shapes against deck.gl's own path and polygon
// tesselators (they read the buffers the way the layers do and need no GPU),
// on vectors of every type.
import { test, exact, ok, throws, decoderOptions } from './lib.js';
import { decode, encode } from '../src/geotini.js';
import { geotiniData, binaryPaths, flatPolygons } from '../src/deckgl.js';
import { sample } from './sample.js';

const layersDist = import.meta.resolve('@deck.gl/layers');
const { default: PathTesselator } = await import(new URL('./path-layer/path-tesselator.js', layersDist).href);
const { default: PolygonTesselator } = await import(new URL('./solid-polygon-layer/polygon-tesselator.js', layersDist).href);

const cases = sample(() => true, 200);

// Every line and ring of a geometry, as GeoJSON positions.
const pathsOf = (g) =>
  g.type === 'LineString' ? [g.coordinates]
  : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates
  : g.type === 'MultiPolygon' ? g.coordinates.flat()
  : g.type === 'GeometryCollection' ? g.geometries.flatMap(pathsOf)
  : [];

test('deckgl: binaryPaths has every line and ring, [lng, lat] per vertex, and deck.gl reads it', () => {
  const strings = cases.map((c) => c.string);
  const data = binaryPaths(strings);
  const want = cases.flatMap((c, i) => pathsOf(c.geometry).filter((p) => p.length).map((p) => [p, i]));
  ok(data.length === want.length, `${data.length} paths, expected ${want.length}`);
  exact(Array.from(data.featureIds), want.map(([, i]) => i), 'featureIds');
  exact(Array.from(data.attributes.getPath.value), want.flatMap(([p]) => p.flatMap((pos) => [pos[0], pos[1]])), 'values');
  ok(data.startIndices[data.length] === data.attributes.getPath.value.length / 2, 'last start index');
  // deck.gl reads the binary data the same as the same paths given as arrays.
  const opts = { fp64: true, positionFormat: 'XY' };
  const plain = new PathTesselator({ ...opts, data: want.map(([p]) => ({ path: p.map((q) => [q[0], q[1]]) })), getGeometry: (o) => o.path, normalize: true });
  const binary = new PathTesselator({ ...opts, data, geometryBuffer: data.attributes.getPath, buffers: { ...data.attributes }, normalize: true });
  ok(binary.instanceCount === plain.instanceCount && binary.instanceCount > 0, 'instance counts');
  exact(Array.from(binary.vertexStarts), Array.from(plain.vertexStarts), 'vertexStarts');
  exact(Array.from(binary.get('positions').slice(0, binary.instanceCount * 3)), Array.from(plain.get('positions').slice(0, plain.instanceCount * 3)), 'positions');
  const z = binaryPaths(strings, { z: true, float32: true });
  ok(z.attributes.getPath.size === 3 && z.attributes.getPath.value instanceof Float32Array, 'z and float32');
  throws(() => binaryPaths(42), (e) => e instanceof TypeError);
});

test('deckgl: flatPolygons keeps holes, and deck.gl tesselates them', () => {
  const polys = cases.filter((c) => /Polygon|Collection/.test(c.geometry.type));
  const rows = flatPolygons(polys.map((c) => c.string));
  const want = [];
  polys.forEach((c, i) => {
    const each = (g) => (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.flatMap(each) : []);
    for (const rings of each(c.geometry)) {
      const r = rings.filter((x) => x.length);
      if (r.length) want.push([r, i]);
    }
  });
  ok(rows.length === want.length && rows.length > 20, `${rows.length} polygons, expected ${want.length}`);
  rows.forEach((row, k) => {
    const [rings, i] = want[k];
    ok(row.featureId === i, 'featureId');
    exact(Array.from(row.positions), rings.flat().flatMap((p) => [p[0], p[1]]), 'positions');
    let at = 0;
    const holes = rings.slice(0, -1).map((r) => (at += r.length * 2));
    exact(row.holeIndices ?? [], holes, 'holeIndices');
  });
  const holed = rows.filter((r) => r.holeIndices).slice(0, 30);
  ok(holed.length > 0, 'some polygons have holes');
  // deck.gl triangulates the flat polygons the same as the nested rings.
  const opts = { fp64: true, positionFormat: 'XY', preproject: null, full3d: false, normalize: true };
  const holedRings = want.filter((_, k) => rows[k].holeIndices).slice(0, 30).map(([r]) => r.map((ring) => ring.map((p) => [p[0], p[1]])));
  const flat = new PolygonTesselator({ ...opts, data: holed, getGeometry: (d) => d });
  const nested = new PolygonTesselator({ ...opts, data: holedRings, getGeometry: (d) => d });
  ok(flat.instanceCount === nested.instanceCount && flat.instanceCount > 0, 'instance counts');
  exact(Array.from(flat.get('indices')), Array.from(nested.get('indices')), 'triangles');
  exact(Array.from(flat.get('positions').slice(0, flat.instanceCount * 3)), Array.from(nested.get('positions').slice(0, nested.instanceCount * 3)), 'positions');
});

test('deckgl: geotiniData is GeoJSON for GeoJsonLayer', () => {
  const s = encode({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] });
  exact(geotiniData([s], { id: [7] }), { type: 'FeatureCollection', features: [{ type: 'Feature', id: 7, properties: {}, geometry: decode(s) }] });
});

test('deckgl: decoder options reach decode for each string', () => {
  const poly = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const plain = encode(poly), checked = encode(poly, { checksum: true });
  decoderOptions(geotiniData, plain, checked, 'geotiniData');
  decoderOptions((s, o) => binaryPaths([s, s], o), plain, checked, 'binaryPaths');
  decoderOptions((s, o) => flatPolygons(s, o && { ...o, z: true }), plain, checked, 'flatPolygons');
  ok(binaryPaths(checked, { checksum: true, float32: true }).attributes.getPath.value instanceof Float32Array, 'array options next to them');
});
