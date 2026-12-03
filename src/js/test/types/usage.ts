// Compiles against the published types through the package's own name, the
// way an app resolves them: `npx tsc -p test/types`.
import { encode, decode, encodeLine, decodeLine, canonical, encodeBytes, decodeBytes, encodeLineBytes, decodeLineBytes, canonicalBytes, toBytes, fromBytes, GeotiniError, type Geometry, type GeotiniErrorCode, type Polygon, type DecodeOptions, type CanonicalOptions, type CanonicalTarget } from '@duoquote/geotini';
import * as ref from '@duoquote/geotini/reference';
import { toFeature, toFeatureCollection, fromFeature, fromFeatureCollection } from '@duoquote/geotini/turf';
import { geotiniData, geotiniSource, addGeotiniLayer, setGeotiniData } from '@duoquote/geotini/maplibre';
import * as mapbox from '@duoquote/geotini/mapbox';
import { install, toLatLngs, toLayer, fromLayer } from '@duoquote/geotini/leaflet';
import { createGeotiniFormat } from '@duoquote/geotini/openlayers';
import { geotiniData as deckData, binaryPaths, flatPolygons } from '@duoquote/geotini/deckgl';
import { toPaths, toPolygons, decodePath, encodePath, encodePolygon, addGeoJson, encodeData } from '@duoquote/geotini/google';

const poly: Polygon = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
const s: string = encode(poly, { precision: 6, zPrecision: 1, checksum: true, favor: 'size' });
const g: Geometry = decode(s);
if (g.type === 'Polygon') g.coordinates[0][0][1].toFixed();
encode({ type: 'Feature', properties: { a: 1 }, geometry: g }, 6);
const line: number[][] = decodeLine(encodeLine([[38.5, -120.2], [40.7, -120.95]] as const));
try {
  decode('');
} catch (e) {
  if (e instanceof GeotiniError) {
    const code: GeotiniErrorCode = e.code;
    code.toLowerCase();
  }
}
const need: DecodeOptions = { checksum: true };
const short: string = encode(poly, { checksum: 'short' });
decode(short, need).type;
decodeLine(encodeLine([[1, 2]], { checksum: true }), { checksum: true });
const key: string = canonical(s);
key.length;
decode(short, { checksum: 'short' }).type;
canonical(s, { checksum: true }).length;
// the limits of a decoder, on decode, decodeLine and canonical
const caps: DecodeOptions = { maxLength: 4096, maxPositions: 1000, checksum: true };
decode(s, caps).type + decodeLine(encodeLine([[1, 2]]), { maxPositions: Infinity }).length + canonical(s, { maxLength: 1e6 }).length;
// @ts-expect-error a limit is a number
decode(s, { maxPositions: '1000' });
// canonical at settings the caller fixes: a precision, or the options of encode without favor
const target: CanonicalTarget = { precision: 6, zPrecision: 1, mPrecision: 0, checksum: 'short' };
const how: CanonicalOptions = { checksum: true, maxPositions: 5000, to: target };
canonical(s, how).length + canonical(s, { to: 6 }).length + canonical(s, { to: {} }).length;
// @ts-expect-error the target has no favor: canonical is favor 'size'
canonical(s, { to: { favor: 'speed' } });
// @ts-expect-error the target is a precision or an object
canonical(s, { to: '6' });
// @ts-expect-error checksum is a boolean or 'short'
encode(poly, { checksum: 'long' });
// @ts-expect-error BAD_MODE is not a code any more
const gone: GeotiniErrorCode = 'BAD_MODE';
const limit: GeotiniErrorCode = 'LIMIT_EXCEEDED';
gone + limit;
// @ts-expect-error favor is 'size' or 'speed'
encode(g, { favor: 'small' });

// the binary form: bytes in and out, with the options of the string functions
const value: Uint8Array = encodeBytes(g, { precision: 6, checksum: 'short' });
const fromValue: Geometry = decodeBytes(value, { checksum: true, maxLength: 64 });
const lineValue: Uint8Array = encodeLineBytes([[1, 2], [3, 4]], 5);
const latLngs: number[][] = decodeLineBytes(lineValue, caps);
const keyValue: Uint8Array = canonicalBytes(value, { to: 6 });
const asValue: Uint8Array = toBytes(s, { maxPositions: 1000 });
const asString: string = fromBytes(asValue);
fromValue.type + latLngs.length + keyValue.length + asString.length;
// @ts-expect-error a value is a Uint8Array, not a string
decodeBytes(s);
// @ts-expect-error and a string isn't bytes
toBytes(value);
// @ts-expect-error an ArrayBuffer isn't a Uint8Array either
decodeBytes(value.buffer);
const refValue: Uint8Array = ref.encodeBytes(g, { precision: 5, mode: 3 });
ref.decodeBytes(refValue).type + ref.decodeLineBytes(ref.encodeLineBytes([[1, 2]])).length + ref.inspectBytes(refValue).bits + ref.inspect(s).bits;
ref.fromBytes(ref.toBytes(s)).length + ref.canonicalBytes(refValue, { to: 5 }).length + ref.crc32c(refValue) + ref.crc32c(s, 2);

ref.encode(g, { precision: 5, mode: 3 }, (label: string, bits: string) => label + bits);
ref.decode(s, { checksum: true }).type;
ref.encode(g, { favor: 'size' });
// @ts-expect-error the reference encoder has no favor: 'speed'
ref.encode(g, { favor: 'speed' });
ref.inspect(s, { checksum: true }).precision + ref.canonical(s, { checksum: 'short' }).length;
ref.decode(s, { maxLength: 100, maxPositions: 10 }).type + ref.decodeLine(s, caps).length + ref.inspect(s, caps).precision + ref.canonical(s, how).length + ref.crc32c('xyz', 2);
const seen = ref.inspect(s);
ref.encode(seen.geometry, { precision: seen.precision, checksum: seen.checksum, choices: seen.choices, force: { wide: false } });
const modes: number[] = seen.choices.modes;
modes.length + ref.canonical(s).length;
const k: number = ref.KI[5] + ref.divSlope(1, 2) + ref.crc32c('x');
try { ref.decode(''); } catch (e) { if (e instanceof ref.GeotiniError) e.code.toLowerCase(); }

const f = toFeature<{ name: string }>(s, { properties: { name: 'a' }, bbox: true });
f.properties.name.toUpperCase();
toFeatureCollection([s, s], { id: [1, 2] }).features[1].geometry;
fromFeature(f, 6);
fromFeatureCollection({ type: 'FeatureCollection', features: [f] });
toFeature(s, { checksum: true, maxLength: 4096, maxPositions: 1000, bbox: true }).bbox;
toFeatureCollection([s], { maxPositions: Infinity, checksum: 'short' });
// @ts-expect-error a limit is a number
toFeature(s, { maxLength: '4096' });

const map = { addSource() {}, addLayer() {}, getSource(): any { return null; } };
addGeotiniLayer(map, 'id', [s], { layer: { type: 'fill', paint: {} }, beforeId: 'x', properties: [{}] }).addSource;
geotiniSource(s, { source: { promoteId: 'id' } }).data.features;
geotiniData(s);
setGeotiniData(map, 'id', s);
mapbox.addGeotiniLayer(map, 'id', s);
addGeotiniLayer(map, 'id', [s], { checksum: true, maxPositions: 1000, layer: { type: 'line' } });
setGeotiniData(map, 'id', s, { maxLength: 4096 });
geotiniSource(s, { maxPositions: 10, source: {} });
mapbox.setGeotiniData(map, 'id', s, { checksum: true });

const L = { Polyline: class {}, Polygon: class {}, GeoJSON: class {}, Layer: class {} };
install(L).Polyline;
toLatLngs(s);
toLayer(L, [s]);
toLatLngs(s, { checksum: true, maxPositions: 1000 });
toLayer(L, s, { maxLength: 4096, style: {} });
fromLayer({ toGeoJSON: () => ({}) }, 6);

class GeoJSON { constructor(_options?: object) {} readFeature(_s: unknown): object { return {}; } }
const Format = createGeotiniFormat({ GeoJSON });
const format = new Format({ precision: 6, featureProjection: 'EPSG:3857' });
format.readFeature(s);
const w: string = format.writeGeometry({});
format.encodeOptions.precision;
new Format({ checksum: true, decode: { checksum: true, maxLength: 4096, maxPositions: 1000 } }).decodeOptions?.maxPositions;
// @ts-expect-error decode takes decode's options
new Format({ decode: { maxPositions: 'many' } });

deckData(s).features;
const bp = binaryPaths([s], { z: true, float32: true });
bp.attributes.getPath.value.length + bp.featureIds.length + bp.startIndices.length;
flatPolygons(s)[0].holeIndices?.length;
binaryPaths(s, { checksum: true, maxPositions: 1000 }).length + flatPolygons([s], { z: true, maxLength: 4096 }).length + deckData(s, { maxPositions: 5 }).features.length;

class LatLng { constructor(public la: number, public ln: number) {} lat() { return this.la; } lng() { return this.ln; } }
toPaths(s)[0][0].lat.toFixed();
toPaths(s, { LatLng })[0][0].lat().toFixed();
toPolygons(s)[0][0][0].lng;
decodePath(s);
toPaths(s, { LatLng, checksum: true, maxPositions: 1000 });
decodePath(s, { maxLength: 4096 }).length + toPolygons(s, { checksum: 'short' }).length;
addGeoJson({ addGeoJson: () => [] }, s, { maxPositions: 100 });
encodePath([{ lat: 1, lng: 2 }, [3, 4], new LatLng(5, 6)]);
encodePolygon({ getArray: () => [[{ lat: 1, lng: 2 }]] });
addGeoJson({ addGeoJson: () => [] }, [s], { idPropertyName: 'id' });
encodeData({ toGeoJson: (cb) => cb({ features: [] }) }).then((a: string[]) => a.length);

export { line, k, w };
