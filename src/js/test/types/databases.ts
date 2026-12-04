// The types of /mongodb and /redis, through the package's own name, the way
// an app resolves them: `npx tsc -p test/types`.
import { encode, type Geometry, type Polygon } from '@duoquote/geotini';
import { toDocument, fromDocument, key, indexGeometry, indexSpec, geoWithin, geoIntersects, near, type DocumentOptions } from '@duoquote/geotini/mongodb';
import { createStore, cacheKey, cached, geoPoint, type SearchResult } from '@duoquote/geotini/redis';

const poly: Polygon = { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] };
const opts: DocumentOptions = { precision: 6, field: 'shape', index: 'centroid', decode: { checksum: true, maxPositions: 1000 } };
const doc = { name: 'a', ...toDocument(poly, opts), ...toDocument(encode(poly), { index: false }) };
const back: Geometry | null = fromDocument(doc, { field: 'shape', maxLength: 4096 });
const k: string = key(poly, { precision: 6, checksum: 'short' });
indexGeometry(poly, 'bbox');
const spec: Record<string, '2dsphere'> = indexSpec({ field: 'shape' });
geoWithin(poly, { strict: true }).geom_index.$geoWithin.$geometry.type;
geoIntersects(k, { decode: { checksum: true } });
near([13.4, 52.5], { maxDistance: 500 });
// @ts-expect-error favor is always 'size'
key(poly, { favor: 'speed' });
// @ts-expect-error an index mode is one of three
toDocument(poly, { index: 'box' });

declare const client: { sendCommand(args: string[]): Promise<unknown>; multi(): unknown };
const store = createStore(client, { prefix: 'parcel:', geoKey: 'parcels:geo', precision: 6, decode: { maxPositions: 100 } });
store.set('p1', poly, { point: [1, 2] }).then((s: string) => s.length);
const values = createStore(client, { prefix: 'v:', binary: true });
values.set('p1', poly).then((v: Uint8Array) => v.byteLength);
values.getString('p1').then((s: string | null) => s);
const bdoc = toDocument(poly, { binary: true, precision: 6 });
const v: Uint8Array = key(poly, { binary: true });
const s2: string = key(v);
fromDocument(bdoc);
store.search({ lng: 1, lat: 2, radius: 100, unit: 'km', withGeometry: true }).then((r: SearchResult[]) => r[0].distance);
const p: [number, number] | null = geoPoint(poly);
cacheKey(poly, { to: 6 });
cached(client, poly, (g) => g.type, { to: { precision: 6 }, ttl: 60 });
// @ts-expect-error to is required
cacheKey(poly, {});

export { back, spec, p };
