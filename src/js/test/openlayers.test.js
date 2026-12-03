// /openlayers against the real ol/format/GeoJSON: vectors in and out, with
// and without a projection, and features.
import { test, exact, ok, throws, decoderOptions } from './lib.js';
import GeoJSON from 'ol/format/GeoJSON.js';
import Feature from 'ol/Feature.js';
import { decode, encode } from '../src/geotini.js';
import { createGeotiniFormat } from '../src/openlayers.js';
import { sample, empty } from './sample.js';

const Geotini = createGeotiniFormat({ GeoJSON });
// ol has no empty geometries: an empty Point, LineString, Polygon or MultiPoint
// reads as null, and drops out of a collection. So no vector with an empty part.
const hasEmpty = (g) => (g.type === 'GeometryCollection' ? g.geometries.some(hasEmpty) : g.coordinates.length === 0);
const cases = sample((g) => !empty(g) && !hasEmpty(g), 200);

test('openlayers: every sampled vector reads to an ol geometry and writes back the same', () => {
  for (const c of cases) {
    const format = new Geotini(c.options);
    const geometry = format.readGeometry(c.string);
    ok(typeof geometry.getType === 'function', 'an ol geometry');
    exact(decode(format.writeGeometry(geometry)), c.geometry, c.string);
    const feature = format.readFeature(c.string);
    ok(feature instanceof Feature, 'an ol Feature');
    exact(decode(format.writeFeature(feature)), c.geometry, 'feature ' + c.string);
  }
});

test('openlayers: projections go through ol, and features as arrays', () => {
  // Web Mercator stops at about 85.05 degrees of latitude, and ol clamps there.
  const walk = (c) => (typeof c[0] === 'number' ? [Math.abs(c[1])] : c.flatMap(walk));
  const lats = (g) => (g.type === 'GeometryCollection' ? g.geometries.flatMap(lats) : g.coordinates.length ? walk(g.coordinates) : []);
  const near = cases.filter((c) => c.precision <= 6 && c.zPrecision === undefined && c.geometry.type !== 'GeometryCollection' && Math.max(0, ...lats(c.geometry)) < 85).slice(0, 40);
  for (const c of near) {
    const format = new Geotini({ precision: c.precision, featureProjection: 'EPSG:3857' });
    const geometry = format.readGeometry(c.string);
    const plain = new Geotini({ precision: c.precision }).readGeometry(c.string);
    // In map units now, not degrees, unless it's all zeros.
    const a = geometry.getFlatCoordinates(), b = plain.getFlatCoordinates();
    ok(a.length === b.length, 'same vertex count');
    // Back to degrees and rounded at the same precision: the same string as the input (projection round trips are within far less than a unit).
    exact(decode(format.writeGeometry(geometry)), c.geometry, 'projected ' + c.string);
  }
  // Several strings into one: at 7 decimals, every vector with 7 or fewer stays exact if its numbers fit.
  const fits = (g) => { try { encode(g, 7); return true; } catch { return false; } };
  const ten = cases.filter((c) => c.precision <= 7 && c.zPrecision === undefined && c.mPrecision === undefined && fits(c.geometry)).slice(0, 10);
  const strings = ten.map((c) => c.string);
  const format = new Geotini({ precision: 7 });
  const features = format.readFeatures(strings);
  ok(features.length === 10, 'readFeatures takes an array of strings');
  const back = decode(format.writeFeatures(features));
  exact(back, { type: 'GeometryCollection', geometries: ten.map((c) => c.geometry) }, 'writeFeatures');
  exact(decode(format.writeFeatures(features.slice(0, 1))), { type: 'GeometryCollection', geometries: [ten[0].geometry] }, 'one feature is a collection too');
  ok(format.readFeatures(strings[0]).length === 1, 'one string, one feature');
  ok(new Geotini().readFeatures({ type: 'FeatureCollection', features: [] }).length === 0, 'GeoJSON still reads');
  throws(() => format.writeFeature(new Feature()), (e) => e instanceof TypeError, 'no geometry');
});

test('openlayers: decoder options in the constructor reach decode on every read', () => {
  const poly = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const plain = encode(poly), checked = encode(poly, { checksum: true });
  decoderOptions((s, o) => new Geotini({ decode: o }).readGeometry(s), plain, checked, 'readGeometry');
  decoderOptions((s, o) => new Geotini({ decode: o }).readFeature(s), plain, checked, 'readFeature');
  decoderOptions((s, o) => new Geotini({ decode: o }).readFeatures([s, s]), plain, checked, 'readFeatures');
  // encode's checksum writes a check; decode's requires one. They don't mix.
  const both = new Geotini({ checksum: true, decode: { checksum: true, maxPositions: 100 } });
  exact(decode(both.writeFeature(both.readFeature(checked)), { checksum: true }), poly, 'both checks');
  ok(new Geotini({ checksum: true }).readFeature(plain).getGeometry(), "encode's checksum doesn't require a check");
  ok(new Geotini().decodeOptions === undefined, 'no decode options by default');
});
