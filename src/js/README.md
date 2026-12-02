# geotini for JavaScript

`@duoquote/geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It has no dependencies and runs on Node 22 and newer, Bun, Deno and in browsers. The format is described in [SPEC.md](https://github.com/Duoquote/geotini/blob/main/SPEC.md).

```sh
npm i @duoquote/geotini
```

```sh
deno add jsr:@duoquote/geotini
```

It's ESM with TypeScript types. On Node, `require('@duoquote/geotini')` works too, since Node 22 can require an ES module.

## Usage

```js
import { encode, decode } from '@duoquote/geotini';

encode({ type: 'Point', coordinates: [13.40495, 52.52001] });
// 'DZqSC6hPP'

decode('TKxjLqBqz8AWAhCAYVzz5RyEHA');
// { type: 'Polygon', coordinates: [
//   [[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001], [0, 0]],
//   [[0.0002, 0.0002], [0.0004, 0.0002], [0.0004, 0.0004], [0.0002, 0.0002]] ] }

encode(track, { precision: 6, zPrecision: 1 });  // [lng, lat, elevation] at 0.1 m
encode(geometry, { checksum: true });            // 6 more characters, and a damaged copy is refused
```

For a single line in polyline order, `[lat, lng]`, there's `encodeLine` and `decodeLine`:

```js
import { encodeLine, decodeLine } from '@duoquote/geotini';

encodeLine([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]); // 'JXO9tgHjZgAJOtsCSe-KJgFAo4'
decodeLine('JXO9tgHjZgAJOtsCSe-KJgFAo4');                           // [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
```

## API

| Function | Does |
|---|---|
| `encode(geometry, options?)` | A GeoJSON geometry (or a Feature's geometry) to a string. `[lng, lat]`, then `z` and `m`. |
| `decode(str)` | A string back to a GeoJSON geometry. The precision travels in the string. |
| `encodeLine(points, options?)` | `[lat, lng]` points to a LineString string. `[lat, lng, z]` and `[lat, lng, z, m]` work too, with the same options as `encode`. |
| `decodeLine(str)` | A LineString string to `[lat, lng]` points. Other types throw `WRONG_TYPE`. |
| `GeotiniError` | What decoding throws, with a `code`. |

Options are a precision number, or `{ precision, zPrecision, mPrecision, checksum, favor }`:

- `precision` is the number of decimals kept, from 0 to 15. The default is 5, about a metre. 6 is about 10 cm, 7 about a centimetre. Rounding is half away from zero, the same as Google's polyline algorithm, so the decoded numbers are exactly what [polytini](https://github.com/Duoquote/polytini) gives for the same points.
- `zPrecision` and `mPrecision` are the decimals for the third and fourth values. They default to `precision`. A Unix time in seconds needs `mPrecision: 0`, because values past 2^50 after rounding are refused.
- `checksum: true` adds a CRC-32C in 6 more characters. It's worth it when strings get typed or copied by hand. In a test with random edits (a character changed, dropped, added or swapped, or the string cut), about 44% of the damaged strings without a checksum still decoded, to a different geometry. With the checksum, none of the damaged lines and 0.03% of the damaged geometries did.
- `favor` picks the encoder's trade-off: `'size'` for strings about 1% smaller and a slower encode, `'speed'` for a faster encode and strings 3 to 4% larger. All three decode the same way.

Decoding is strict. A string that isn't valid throws a `GeotiniError` whose `code` says why: `TRUNCATED`, `BAD_CHARACTER`, `TRAILING_DATA`, `CHECKSUM`, `NON_CANONICAL`, `COUNT_TOO_LARGE`, `OUT_OF_RANGE`, `UNSUPPORTED_VERSION` and a few more, listed in SPEC.md section 14. The codes are the same in every implementation of the format. A decoder also never produces more than 24 points per character, so a forged string can't make it allocate gigabytes.

## The same string everywhere

For the same input and options, `encode` writes the same string on every runtime and in every version of the format, and so will ports to other languages: the [conformance vectors](https://github.com/Duoquote/geotini/tree/main/vectors) pin about 1,700 encoder outputs byte for byte. `encode` and `encodeLine` are two encoders, though, and for a few lines they pick different predictors: on 32 of 102,954 real-world lines they gave different strings for the same points. Both decode to the same coordinates.

## The reference codec

`@duoquote/geotini/reference` is the same format written as plainly as I could, one bit at a time, following SPEC.md section by section. It's what the tests check the default codec against. It decodes the same strings to the same numbers and refuses the same strings with the same codes, and it's smaller (9.3 KB gzipped against 26 KB), but it's several times slower. Its encoder tries every predictor and every Rice parameter, so its strings can differ from the default encoder's; they're valid, just not the normative ones. It also takes `{ mode }` to force a predictor, and a `trace` callback that prints each field's bits. `scripts/example.js` uses it to print SPEC.md's worked examples.

I made the fast codec the default because it's the one measured against everything else, and because only its encoder writes the normative strings. If bundle size matters more to you than speed and you only decode, the reference is the smaller choice.

## Size and speed

Gzipped, bundled with esbuild:

| Import | Size |
|---|--:|
| everything | 26,059 B |
| `import { decode }` | 11,131 B |
| `import { encode }` | 13,453 B |
| `@duoquote/geotini/reference` | 9,334 B |

It's large for a codec because the decoder has a separate loop for each predictor with no function calls inside, which is what made it fast on V8.

Decoding a geometry took 0.15 to 0.16 of the time `JSON.parse` takes for the same geometry as GeoJSON on Node 25 and Deno 2.5, and 0.30 on Bun 1.4.3. Encoding took 0.75 to 0.81 of `JSON.stringify`'s time, and 0.51 to 0.55 with `favor: 'speed'`. A single line decodes at about the speed of a Google polyline with polytini: 1.02 to 1.12 of its time by default and 0.93 to 1.04 with strings written using `favor: 'speed'`. All of these are medians of paired runs in fresh processes on one Windows machine.

## Adapters

Each adapter is its own import and doesn't load its map library: you pass the library in, or the functions call methods on the objects you give them. So none of them adds a dependency, and a bundle that doesn't import an adapter doesn't contain it.

### Leaflet

```js
import L from 'leaflet';
import { install } from '@duoquote/geotini/leaflet';

install(L);
L.GeoJSON.fromGeotini(str).addTo(map);                      // any geometry type
L.Polygon.fromGeotini(str, { color: '#c00' }).addTo(map);  // Polygon or MultiPolygon, holes included
L.Polyline.fromGeotini(str).addTo(map);                     // LineString or MultiLineString
const back = layer.toGeotini(6);                            // any layer with toGeoJSON()
```

Without `install`, the same things are `toLayer(L, str)`, `toLatLngs(str)` and `fromLayer(layer, options)`. A group of several layers encodes as one GeometryCollection string. It reads coordinates with `toGeoJSON(false)`, so Leaflet doesn't round them to 6 decimals first. Leaflet has no M values, so they're left out, and no empty parts: Leaflet 1.9's `toGeoJSON()` throws on a MultiPolygon with an empty polygon in it. Leaflet 1.9 and the Leaflet 2 betas both work; on Leaflet 2 there's no lower-case `L.geotini` factory, because its namespace can't take new properties.

### MapLibre GL and Mapbox GL

```js
import { addGeotiniLayer, setGeotiniData } from '@duoquote/geotini/maplibre';

map.on('load', () => {
  addGeotiniLayer(map, 'parcels', strings, { layer: { paint: { 'fill-color': '#0a7', 'fill-opacity': 0.5 } } });
});
setGeotiniData(map, 'parcels', newStrings);
```

`addGeotiniLayer` adds a GeoJSON source and one layer, a `fill`, `line` or `circle` layer depending on the first geometry, unless `layer.type` says otherwise. For strings of mixed types, add more layers on the same source with a `['geometry-type']` filter. `geotiniData` and `geotiniSource` give the FeatureCollection and the source specification on their own. `@duoquote/geotini/mapbox` has the same functions for Mapbox GL 3.

### OpenLayers

```js
import GeoJSON from 'ol/format/GeoJSON.js';
import { createGeotiniFormat } from '@duoquote/geotini/openlayers';

const Geotini = createGeotiniFormat({ GeoJSON });
const format = new Geotini({ precision: 6, featureProjection: 'EPSG:3857' });
const feature = format.readFeature(str);
source.addFeature(feature);
const back = format.writeFeature(feature);
```

The format is a subclass of ol's GeoJSON format, so projections and every geometry type work the way they do there. It takes the GeoJSON class from you instead of importing ol. Strings hold geometry only, so properties are left out when writing, and `writeFeatures` writes one GeometryCollection string, even for one feature. ol has no empty geometries: an empty Point, LineString, Polygon or MultiPoint reads as no geometry, and drops out of a collection.

### deck.gl

```js
import { GeoJsonLayer, PathLayer, SolidPolygonLayer } from '@deck.gl/layers';
import { geotiniData, binaryPaths, flatPolygons } from '@duoquote/geotini/deckgl';

new GeoJsonLayer({ id: 'all', data: geotiniData(strings) });
new PathLayer({ id: 'outlines', data: binaryPaths(strings), _pathType: 'open', getWidth: 2 });
new SolidPolygonLayer({ id: 'fill', data: flatPolygons(strings), getPolygon: (d) => d, positionFormat: 'XY' });
```

`geotiniData` is a FeatureCollection for `GeoJsonLayer`, which draws every type. `binaryPaths` is deck.gl's binary format for `PathLayer`, one typed array for every vertex: each line, and each polygon ring as an outline. `flatPolygons` gives every polygon with its holes as `{ positions, holeIndices }`; deck.gl's binary polygon format has no holes, so this is the way to fill polygons that have them. Both say which string each path or polygon came from, in `featureIds` and `featureId`.

### Turf

```js
import { toFeature, fromFeature } from '@duoquote/geotini/turf';

const area = turf.area(toFeature(str));
const simpler = fromFeature(turf.simplify(toFeature(str), { tolerance: 0.0001 }), 6);
```

`toFeature` and `toFeatureCollection` build Features the way Turf does, with optional `properties`, `id` and `bbox`. `fromFeature` and `fromFeatureCollection` encode what Turf gives back.

### Google Maps

```js
import { toPaths, toPolygons, encodePolygon, addGeoJson } from '@duoquote/geotini/google';

const polygon = new google.maps.Polygon({ paths: toPaths(str), map });
const back = encodePolygon(polygon.getPaths(), 6);
addGeoJson(map.data, strings);   // any geometry type, through the Data layer
```

`toPaths` covers a LineString, MultiLineString or Polygon, and `toPolygons` a MultiPolygon, one `paths` array per polygon. Paths come out as `{ lat, lng }` literals, or as LatLng objects with `{ LatLng: google.maps.LatLng }`. Google's polygon paths don't repeat the first point at the end, so `toPaths` drops the closing point and `encodePolygon` adds it back, unless the path already ends with its first point. `decodePath` and `encodePath` work like `google.maps.geometry.encoding`'s, for a LineString. `addGeoJson` and `encodeData` go through a `google.maps.Data` layer for every other type.

## Tests

```sh
npm test            # Node
npm run test:bun
npm run test:deno
```

The suite checks the conformance vectors, exactness against polytini by `Object.is`, every geometry type and predictor mode, every refusal rule with its code, decompression bombs, and 30,000 random plus mutated and cut strings on which the default and reference codecs must agree.

## License

MIT, see [LICENSE](LICENSE).
