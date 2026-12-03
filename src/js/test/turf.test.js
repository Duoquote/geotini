// /turf and /maplibre and /mapbox: Features and sources from the vectors,
// against real Turf functions, the MapLibre style validator and a mock map.
import { test, exact, ok, throws, decoderOptions } from './lib.js';
import * as turf from '@turf/turf';
import { validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { decode, encode } from '../src/geotini.js';
import { toFeature, toFeatureCollection, fromFeature, fromFeatureCollection } from '../src/turf.js';
import * as maplibre from '../src/maplibre.js';
import * as mapbox from '../src/mapbox.js';
import { sample } from './sample.js';

const cases = sample();

test('turf: every sampled vector round-trips through a Feature and a FeatureCollection', () => {
  for (const c of cases) {
    const f = toFeature(c.string);
    exact(f, { type: 'Feature', properties: {}, geometry: c.geometry }, c.string);
    exact(decode(fromFeature(f, c.options)), c.geometry, 'fromFeature ' + c.string);
  }
  // One precision for the whole collection: 7 keeps every vector at 7 or fewer
  // decimals exact, as long as its numbers fit at 7.
  const fits = (g) => { try { encode(g, 7); return true; } catch { return false; } };
  const some = cases.filter((c) => c.precision <= 7 && c.zPrecision === undefined && c.mPrecision === undefined && fits(c.geometry));
  ok(some.length > 50, 'too few cases at 7 decimals or fewer');
  const strings = some.map((c) => c.string);
  const fc = toFeatureCollection(strings, { id: strings.map((_, i) => i), properties: { a: 1 } });
  ok(fc.features.length === strings.length && fc.features[3].id === 3 && fc.features[3].properties.a === 1, 'ids and properties');
  const back = fromFeatureCollection(fc, { precision: 7 });
  some.forEach((c, i) => exact(decode(back[i]), c.geometry, 'fromFeatureCollection ' + c.string));
});

test('turf: Turf reads the Features, and what it returns encodes', () => {
  // The vectors also hold shapes far off the globe, which Turf's spherical area has no answer for.
  const onGlobe = (ring) => ring.every(([x, y]) => Math.abs(x) <= 180 && Math.abs(y) <= 90);
  const blocks = sample((g) => g.type === 'Polygon' && g.coordinates.length > 0 && g.coordinates[0].length >= 4 && g.coordinates.every(onGlobe), 40);
  ok(blocks.length >= 10, 'too few polygons in the sample');
  for (const c of blocks) {
    const f = toFeature(c.string, { bbox: true });
    ok(Number.isFinite(turf.area(f)), 'area');
    exact(f.bbox, turf.bbox(f), 'bbox matches Turf ' + c.string);
    const s = fromFeature(turf.centroid(f), 6);
    ok(decode(s).type === 'Point', 'centroid');
  }
  const lines = sample((g) => g.type === 'LineString' && g.coordinates.length > 2 && onGlobe(g.coordinates) && g.coordinates.some((c) => c[0] !== g.coordinates[0][0] || c[1] !== g.coordinates[0][1]), 20);
  for (const c of lines) ok(turf.length(toFeature(c.string)) > 0, 'length');
  throws(() => fromFeature({ type: 'Feature', properties: {}, geometry: null }), (e) => e instanceof TypeError, 'no geometry');
  throws(() => fromFeatureCollection({ type: 'Feature' }), (e) => e instanceof TypeError, 'not a collection');
  throws(() => toFeatureCollection(42), (e) => e instanceof TypeError, 'not a string');
});

test('maplibre and mapbox: sources and layers pass the style validator, and the mock map gets them', () => {
  for (const lib of [maplibre, mapbox]) {
    const calls = [];
    let data = null;
    const map = {
      addSource: (id, s) => calls.push(['source', id, s]),
      addLayer: (l, before) => calls.push(['layer', l, before]),
      getSource: (id) => (id === 'a' ? { setData: (d) => ((data = d), 'set') } : undefined),
    };
    const poly = encode({ type: 'MultiPolygon', coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]], [[0.2, 0.2], [0.4, 0.2], [0.4, 0.4], [0.2, 0.2]]]] });
    const line = encode({ type: 'LineString', coordinates: [[0, 0], [1, 1]] });
    const pts = encode({ type: 'MultiPoint', coordinates: [[0, 0], [1, 1]] });
    lib.addGeotiniLayer(map, 'a', [poly, line], { layer: { paint: { 'fill-color': '#0a7' } }, beforeId: 'labels', source: { promoteId: 'id' }, id: ['p', 'l'] });
    lib.addGeotiniLayer(map, 'b', line);
    lib.addGeotiniLayer(map, 'c', [encode({ type: 'Point', coordinates: [] }), pts]);
    lib.addGeotiniLayer(map, 'd', poly, { layer: { type: 'line' } });
    ok(calls[1][1].type === 'fill' && calls[3][1].type === 'line' && calls[5][1].type === 'circle' && calls[7][1].type === 'line', 'layer types: ' + calls.filter((x) => x[0] === 'layer').map((x) => x[1].type));
    ok(calls[1][2] === 'labels', 'beforeId');
    exact(calls[0][2].data.features.map((f) => f.geometry), [decode(poly), decode(line)], 'data');
    const style = { version: 8, sources: {}, layers: [] };
    for (const [kind, a, b] of calls) {
      if (kind === 'source') style.sources[a] = b;
      else style.layers.push(a);
    }
    const errors = validateStyleMin(style);
    ok(errors.length === 0, 'style errors: ' + errors.map((e) => e.message).join('; '));
    ok(lib.setGeotiniData(map, 'a', [line]) === 'set' && data.features.length === 1, 'setData');
    throws(() => lib.setGeotiniData(map, 'missing', line), (e) => e instanceof TypeError, 'no source');
  }
});

test('turf, maplibre and mapbox: decoder options reach decode for each string', () => {
  const poly = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const plain = encode(poly), checked = encode(poly, { checksum: true });
  decoderOptions(toFeature, plain, checked, 'toFeature');
  decoderOptions((s, o) => toFeatureCollection([s, s], o), plain, checked, 'toFeatureCollection');
  ok(toFeature(checked, { checksum: true, bbox: true, id: 3 }).bbox.length === 4, 'feature options next to them');
  for (const [name, lib] of [['maplibre', maplibre], ['mapbox', mapbox]]) {
    const map = { addSource() {}, addLayer() {}, getSource: () => ({ setData: () => 'set' }) };
    decoderOptions(lib.geotiniData, plain, checked, name + ' geotiniData');
    decoderOptions(lib.geotiniSource, plain, checked, name + ' geotiniSource');
    decoderOptions((s, o) => lib.addGeotiniLayer(map, 'a', [s], o), plain, checked, name + ' addGeotiniLayer');
    decoderOptions((s, o) => lib.setGeotiniData(map, 'a', s, o), plain, checked, name + ' setGeotiniData');
  }
});
