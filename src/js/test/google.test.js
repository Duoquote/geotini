// /google against small mocks of google.maps.LatLng, MVCArray and Data.
// The Maps JavaScript API is never loaded and no API key is used. The mocks
// follow the documented interfaces: LatLng(lat, lng) with lat() and lng(),
// MVCArray with getArray(), and Data with addGeoJson() and toGeoJson(callback).
import { test, exact, ok, throws, decoderOptions } from './lib.js';
import { decode, encode, encodeLine } from '../src/geotini.js';
import { toPaths, toPolygons, decodePath, encodePath, encodePolygon, addGeoJson, encodeData } from '../src/google.js';
import { sample, dims, empty } from './sample.js';

class LatLng {
  constructor(lat, lng) {
    this._lat = lat;
    this._lng = lng;
  }
  lat() {
    return this._lat;
  }
  lng() {
    return this._lng;
  }
}
class MVCArray {
  constructor(a) {
    this.a = a;
  }
  getArray() {
    return this.a;
  }
}
class Data {
  features = [];
  addGeoJson(fc) {
    const added = fc.features.map((f) => ({ geometry: f.geometry, id: f.id }));
    this.features.push(...added);
    return added;
  }
  toGeoJson(cb) {
    setTimeout(() => cb({ type: 'FeatureCollection', features: this.features.map((f) => ({ type: 'Feature', properties: {}, geometry: f.geometry })) }), 0);
  }
}

const flat = (g) => dims(g) === 2 && !empty(g);
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
// Closed rings, leaving out degenerate ones whose last two points are both the
// first point: without its closing point such a path still looks closed, so
// encodePolygon doesn't add one back.
const closedRings = (rings) => rings.every((r) => r.length > 2 && same(r[0], r[r.length - 1]) && !same(r[0], r[r.length - 2]));

test('google: lines and polygons through paths and back, literals and LatLng objects', () => {
  const lines = sample((g) => g.type === 'LineString' && flat(g), 60);
  for (const c of lines) {
    const [path] = toPaths(c.string);
    exact(decode(encodePath(path, c.options)), c.geometry, c.string);
    exact(decode(encodePath(new MVCArray(decodePath(c.string, { LatLng })), c.options)), c.geometry, 'LatLng ' + c.string);
  }
  const polys = sample((g) => g.type === 'Polygon' && flat(g) && closedRings(g.coordinates) && g.coordinates.every((r) => r.length > 1), 60);
  ok(polys.length > 10, 'too few polygons');
  for (const c of polys) {
    const paths = toPaths(c.string);
    ok(paths.every((p, i) => p.length === c.geometry.coordinates[i].length - 1), 'closing point dropped');
    exact(decode(encodePolygon(paths, c.options)), c.geometry, c.string);
    exact(decode(encodePolygon(new MVCArray(toPaths(c.string, { LatLng }).map((p) => new MVCArray(p))), c.options)), c.geometry, 'MVCArray ' + c.string);
  }
  const multi = sample((g) => g.type === 'MultiPolygon' && flat(g) && g.coordinates.every((p) => closedRings(p) && p.length), 30);
  for (const c of multi) {
    const polygons = toPolygons(c.string);
    exact({ type: 'MultiPolygon', coordinates: polygons.map((p) => decode(encodePolygon(p, c.options)).coordinates) }, c.geometry, c.string);
  }
  const mls = sample((g) => g.type === 'MultiLineString' && flat(g), 20);
  for (const c of mls) exact(toPaths(c.string).map((p) => p.map(({ lat, lng }) => [lng, lat])), c.geometry.coordinates, c.string);
  throws(() => toPaths(multi[0].string), (e) => e.code === 'WRONG_TYPE');
  throws(() => decodePath(polys[0].string), (e) => e.code === 'WRONG_TYPE');
  throws(() => toPolygons(lines[0].string), (e) => e.code === 'WRONG_TYPE');
  ok(encodePath([[38.5, -120.2], { lat: 40.7, lng: -120.95 }, new LatLng(43.252, -126.453)]) === encodeLine([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]), 'mixed points');
});

test('google: every type through a Data layer and back', async () => {
  const cases = sample((g, c) => !empty(g) && c.precision === 6 && c.zPrecision === undefined, 100);
  ok(cases.length > 30, 'too few cases');
  const data = new Data();
  const added = addGeoJson(data, cases.map((c) => c.string), { id: cases.map((_, i) => i) });
  ok(added.length === cases.length && added[4].id === 4, 'features added');
  const back = await encodeData(data, 6);
  cases.forEach((c, i) => exact(decode(back[i]), c.geometry, c.string));
});

test('google: decoder options reach decode from every reader', () => {
  const poly = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
  const line = { type: 'LineString', coordinates: [[0, 0], [1, 1]] };
  const plain = encode(poly), checked = encode(poly, { checksum: true });
  decoderOptions(toPaths, plain, checked, 'toPaths');
  decoderOptions((s, o) => toPaths(s, { ...o, LatLng }), plain, checked, 'toPaths with LatLng');
  decoderOptions(toPolygons, plain, checked, 'toPolygons');
  decoderOptions(decodePath, encode(line), encode(line, { checksum: 'short' }), 'decodePath');
  decoderOptions((s, o) => addGeoJson(new Data(), [s, s], o), plain, checked, 'addGeoJson');
  ok(toPaths(checked, { LatLng, checksum: true })[0][0] instanceof LatLng, 'LatLng next to them');
});
