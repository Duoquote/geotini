// /leaflet against the real Leaflet 1.9 and the Leaflet 2 beta, in jsdom:
// vectors to layers and back, every type Leaflet has.
import { test, exact, ok, throws, decoderOptions } from './lib.js';
import { JSDOM } from 'jsdom';
import { createRequire } from 'node:module';
import { decode, encode } from '../src/geotini.js';
import { sample, dims, empty } from './sample.js';

const dom = new JSDOM('<!doctype html><div id="map"></div>', { pretendToBeVisual: true });
for (const k of ['window', 'document', 'navigator', 'HTMLElement', 'Element', 'Node', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame']) {
  if (!(k in globalThis) || k === 'window' || k === 'document') {
    try {
      globalThis[k] = k === 'window' ? dom.window : dom.window[k];
    } catch {}
  }
}
// Deno has its own navigator without the fields Leaflet 1.9 reads at load.
if (globalThis.Deno) Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

const require = createRequire(import.meta.url);
const leaflets = [['1.9', require('leaflet')], ['2.0 beta', await import('leaflet-2')]];
const { install, toLatLngs, toLayer, fromLayer } = await import('../src/leaflet.js');

// Leaflet has no M value, and closes every polygon ring.
const closed = (g) => {
  const rings = g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? g.coordinates.flat() : [];
  return rings.every((r) => r.length > 1 && r[0].every((v, i) => v === r[r.length - 1][i]));
};
// It also has no empty parts: Leaflet 1.9's toGeoJSON() throws on a
// MultiPolygon with an empty polygon in it.
const hollow = (c) => c.length === 0 || (typeof c[0] !== 'number' && c.some(hollow));
const fits = (g) => !empty(g) && dims(g) <= 3 && closed(g) && (g.type === 'GeometryCollection' ? g.geometries.every((m) => m.type !== 'GeometryCollection' && fits(m)) : !hollow(g.coordinates));

test('leaflet: lines and polygons, holes and multi-parts, through L.Polyline and L.Polygon and back', () => {
  const cases = sample((g) => ['LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(g.type) && fits(g) && g.coordinates.every((c) => c.length), 120);
  ok(cases.length > 30, 'too few cases');
  for (const [name, L] of leaflets) {
    install(L);
    for (const c of cases) {
      const isPoly = c.geometry.type.endsWith('Polygon');
      const layer = isPoly ? L.Polygon.fromGeotini(c.string) : L.Polyline.fromGeotini(c.string);
      ok(layer instanceof (isPoly ? L.Polygon : L.Polyline), name + ' class');
      exact(decode(layer.toGeotini(c.options)), c.geometry, `${name} ${c.string}`);
      exact(decode(fromLayer(layer, c.options)), c.geometry, `${name} fromLayer ${c.string}`);
    }
    const poly = cases.find((c) => c.geometry.type === 'Polygon').string;
    throws(() => L.Polyline.fromGeotini(poly), (e) => e.code === 'WRONG_TYPE', name);
    throws(() => L.Polygon.fromGeotini(encode({ type: 'LineString', coordinates: [[0, 0], [1, 1]] })), (e) => e.code === 'WRONG_TYPE', name);
  }
});

test('leaflet: every type through L.GeoJSON, alone and as a group', () => {
  const cases = sample((g) => fits(g) && g.type !== 'GeometryCollection', 150);
  for (const [name, L] of leaflets) {
    install(L);
    for (const c of cases) exact(decode(L.GeoJSON.fromGeotini(c.string).toGeotini(c.options)), c.geometry, `${name} ${c.string}`);
    const some = cases.slice(0, 5).filter((c) => c.precision <= 7 && c.zPrecision === undefined);
    const group = toLayer(L, some.map((c) => c.string), { properties: { a: 1 } });
    exact(decode(fromLayer(group, 7)), { type: 'GeometryCollection', geometries: some.map((c) => c.geometry) }, name + ' group');
    if (name === '1.9') ok(typeof L.geotini === 'function', 'factory on 1.9');
  }
});

test('leaflet: toLatLngs nests the way Leaflet does, [lat, lng]', () => {
  const s = encode({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.2]]], [[[5, 5], [6, 5], [6, 6], [5, 5]]]] });
  exact(toLatLngs(s)[0][1][1], [0.2, 0.4]);
  exact(toLatLngs(encode({ type: 'LineString', coordinates: [[1, 2, 3], [4, 5, 6]] }, { zPrecision: 0 })), [[2, 1, 3], [5, 4, 6]]);
  throws(() => toLatLngs(encode({ type: 'Point', coordinates: [1, 2] })), (e) => e.code === 'WRONG_TYPE');
  throws(() => fromLayer({}), (e) => e instanceof TypeError);
});

test('leaflet: decoder options reach decode from every reader', () => {
  const poly = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const plain = encode(poly), checked = encode(poly, { checksum: true });
  decoderOptions(toLatLngs, plain, checked, 'toLatLngs');
  for (const [name, L] of leaflets) {
    install(L);
    decoderOptions((s, o) => toLayer(L, s, o), plain, checked, name + ' toLayer');
    decoderOptions((s, o) => toLayer(L, [s, s], o), plain, checked, name + ' toLayer of many');
    decoderOptions((s, o) => L.GeoJSON.fromGeotini(s, o), plain, checked, name + ' L.GeoJSON.fromGeotini');
    decoderOptions((s, o) => L.Polygon.fromGeotini(s, o), plain, checked, name + ' L.Polygon.fromGeotini');
    const line = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
    decoderOptions((s, o) => L.Polyline.fromGeotini(s, o), encode(line), encode(line, { checksum: 'short' }), name + ' L.Polyline.fromGeotini');
    // Leaflet's own options still arrive next to them.
    const layer = L.Polygon.fromGeotini(checked, { color: '#c00', checksum: true });
    ok(layer.options.color === '#c00', name + ' layer options');
    exact(decode(layer.toGeotini()), poly, name + ' read with options');
  }
});
