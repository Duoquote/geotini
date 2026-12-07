<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for JavaScript

`@duoquote/geotini` encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. Points, lines, polygons with holes, the multi-geometries and collections all work, with optional Z and M values. It has no dependencies and runs on Node 22 and newer, Bun, Deno and in browsers. The format is described in [SPEC.md](https://github.com/Duoquote/geotini/blob/main/SPEC.md).

```sh
npm i @duoquote/geotini
```

```sh
deno add jsr:@duoquote/geotini
```

It's on [npm](https://www.npmjs.com/package/@duoquote/geotini) and [JSR](https://jsr.io/@duoquote/geotini), the same code on both. Bun takes it from npm with `bun add @duoquote/geotini`.

It's ESM with TypeScript types. `require('@duoquote/geotini')` works too on Node 22.12 and newer, which can require an ES module. Node 22.0 to 22.11 need `import`.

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
encode(geometry, { favor: 'size' });             // the canonical string, the same in every implementation

const checked = encode(geometry, { checksum: true });  // a CRC-32C at the end
decode(checked, { checksum: true });                   // refuses a damaged copy, and a string without a check
```

Use the last two together. A string says in its first characters whether it has a check, so damage there can turn it into a string without one, and plain `decode(checked)` would read that as if nothing had happened. `{ checksum: true }` on `decode` refuses every string that has no check.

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
| `decode(str, options?)` | A string back to a GeoJSON geometry. The precision travels in the string. `checksum: true` refuses a string that has no check, and `maxLength` and `maxPositions` limit how long a string may be and how much it may hold. |
| `encodeLine(points, options?)` | `[lat, lng]` points to a LineString string, the same one `encode` writes for that LineString. `[lat, lng, z]` and `[lat, lng, z, m]` work too, with the same options as `encode`. |
| `decodeLine(str, options?)` | A LineString string to `[lat, lng]` points, with the options of `decode`. Other types throw `WRONG_TYPE`. |
| `canonical(str, options?)` | The canonical string for the geometry `str` decodes to: at the settings `str` has, or at the ones in `options.to`. It reads `str` with the options of `decode`. |
| `encodeValue(geometry, options?)`, `decodeValue(bytes, options?)` | The same as a `Uint8Array` three quarters as long as the string: see [Binary values](#binary-values). `encodeLineValue`, `decodeLineValue` and `canonicalValue` are the other three. |
| `toValue(str, options?)`, `fromValue(bytes, options?)` | A string to its binary value, and back. |
| `GeotiniError` | What decoding throws, with a `code`. |

Options are a precision number, or `{ precision, zPrecision, mPrecision, checksum, favor }`:

- `precision` is the number of decimals kept, from 0 to 15. The default is 5, about a metre. 6 is about 10 cm, 7 about a centimetre. Rounding is half away from zero, the same as Google's polyline algorithm, so the decoded numbers are exactly what [polytini](https://github.com/Duoquote/polytini) gives for the same points.
- `zPrecision` and `mPrecision` are the decimals for the third and fourth values. They default to `precision`. A value whose rounded integer passes 2^50 is refused, so a Unix time in seconds fits with up to 5 decimals: it works at the default precision, and at `precision: 6` `encode` throws unless you set `mPrecision`. For whole seconds use `mPrecision: 0`, which also makes the string shorter.
- `checksum: true` adds a CRC-32C at the end, 6 characters, and `checksum: 'short'` adds 12 bits of it, 2 characters. A string with a check also takes the 3-character header. So at precision 5, 6 or 7 with no other option the full check costs 8 or 9 characters in all and the short one 4 or 5, now and then one less. It's worth it when strings get typed or copied by hand. Without a check, 68% of our test strings with one wrong character still decoded. The full check catches every single wrong character. The short one catches all of them in a string of up to 24 characters, and over all kinds of damage it let about 1 string in 25,000 through.
- `favor` picks the encoder. `'size'` is the format's canonical encoder: it tries every predictor and every parameter, and its strings are about 1% smaller than the default's, but it takes 5 to 17 times as long. `'speed'` skips the costly predictors for a faster encode, and what that costs in size depends on the data: nothing on points, up to 2.5% on GPS tracks, 2 to 4% on OpenStreetMap buildings and streets, 8% on transit routes, and 11 to 23% on driving routes from a routing engine. All three decode the same way.

A check only protects when `decode` requires it. The header says whether a check follows, so an edit to the first characters can turn it into a header without one. That's how every damaged string got past the full check in our test, 531 of 7.4 million. With `decode(str, { checksum: true })` none did, and 277 of 7.1 million got past the short check, each by a chance match of its 12 bits. `node scripts/damage.js` prints the whole table by kind of damage, and SPEC.md section 12 has it.

Decoding is strict. A string that isn't valid throws a `GeotiniError` whose `code` says why: `TRUNCATED`, `BAD_CHARACTER`, `TRAILING_DATA`, `CHECKSUM`, `NON_CANONICAL`, `OUT_OF_RANGE`, `UNSUPPORTED_VERSION` and a few more, listed in SPEC.md section 14. The codes are the same in every implementation of the format.

## Limits

A string can't expand without bound, but it can expand a lot: up to 24 positions per character. A valid string of a million characters can hold 24 million positions, and decoding one took 1.8 GB of arrays on Node. So `decode`, `decodeLine` and `canonical` have two limits, and a string over either is refused with `LIMIT_EXCEEDED` before the work is done:

- `maxLength` is the most characters a string may have. The default is 2^24, about 16.7 million. It counts UTF-8 bytes, as every implementation does, so a character outside ASCII counts 2 to 4: `decode('é', { maxLength: 1 })` is `LIMIT_EXCEEDED`, and at 2 it's `BAD_CHARACTER`.
- `maxPositions` is the most a string may hold: its positions, plus one for every line, ring, polygon and geometry, because those take memory even when they're empty. The default is 2^20, about a million. A string says how many points each line has before the points come, so one that holds too much is refused at that count.

```js
decode(str, { maxLength: 4096, maxPositions: 1000 });  // a string from a URL
decode(big, { maxPositions: 5_000_000 });              // a large geometry of your own
decode(big, { maxPositions: Infinity });               // no limit
```

With the defaults one call builds at most about 95 MB on Node and Deno and 115 MB on Bun, whatever the string is. I picked them so that real geometries don't meet them. The largest geometry in the datasets we measure with has 11,573 positions and the longest line 100,000, a tenth of the default. A real geometry takes 1 to 6 characters a position, so one of a million positions is 1 to 7 million characters, under half the default length. For strings from strangers the defaults are still generous, so set both to what your application expects. A string longer than 2^28 characters is refused whatever `maxLength` says, because the decoder keeps bit positions in 32-bit integers.

The adapters below take the same options wherever they decode, `checksum` included (see [Adapters](#adapters)).

## Canonical strings

An encoder has a few choices: which predictor a geometry uses, and which Rice parameter each block of 16 points gets. So two valid strings can decode to the same geometry, and the default encoder may choose differently in a later release. Nothing else about a string is free. A decoder refuses any other second spelling with `NON_CANONICAL`.

When the string itself is the key, use the canonical one. The format defines one canonical encoder down to the last bit, and here it's `favor: 'size'`. For the same geometry and the same settings it writes the same string on every runtime, in every implementation and in every release: the [conformance vectors](https://github.com/Duoquote/geotini/tree/main/vectors) pin about 1,700 of its strings byte for byte. `canonical(str)` gives that string for any valid string:

```js
import { encode, canonical } from '@duoquote/geotini';

const a = encode(polygon);                     // 'TKxjLqBqz8AWAhCAYVzz5RyEHA'
const b = encode(polygon, { favor: 'size' });  // 'TKxjLqBqz8ABYgECRc8-ULQIUA'
canonical(a) === b;                            // true
canonical(b) === b;                            // true: b is canonical
```

The settings are part of the string, though: the precision of the coordinates, of Z and of M, and the kind of check. `canonical(str)` keeps the ones `str` came with. So the same Point written at precision 5 and at precision 6, or with and without a check, has different canonical strings: 48 of them for a plain Point, and 12,288 for one with Z and M. That's fine for strings you wrote yourself at one setting. For strings from elsewhere a key has to be one string per geometry, so fix the settings in your application and pass them as `to`:

```js
const KEY = { precision: 6 };                // decided once, for every key
canonical(a, { to: KEY }) === canonical(b, { to: KEY });  // true exactly when a and b hold the same geometry at 6 decimals

// a string from outside: require its check, limit it, and write the key
canonical(str, { checksum: true, maxPositions: 100_000, to: KEY });
```

`canonical(str, { to })` is `encode(decode(str), { ...to, favor: 'size' })`. So `to` takes what `encode` takes, a precision or an object, and anything left out is `encode`'s default and not the string's own value: the key above has no check, whatever `str` had. It throws a `RangeError` when the geometry doesn't fit the target, for example a coordinate too large for the precision. A lower precision rounds, so two geometries that only differ below it get the same key.

`canonical` runs the slow encoder: about half a microsecond per position here, so 0.4 to 0.6 seconds for a string that holds the default limit of a million positions, and 60 ms for a line of 100,000. Where strangers can call it, set `maxPositions` to what you expect.

The canonical encoder doesn't always write the shortest possible string, by the way. It picks the cheapest parameter block by block, and now and then a dearer one would have paid off later.

`encodeLine(points)` and `encode` of the LineString with the same positions write the same string, at every setting.

## Binary values

A string spends a character on every 6 bits, which is what makes it safe in a URL. Where bytes can be stored as they are, `encodeValue` writes the same bits 8 to a byte:

```js
import { encodeValue, decodeValue, toValue, fromValue } from '@duoquote/geotini';

const value = encodeValue({ type: 'Point', coordinates: [13.40495, 52.52001] });
// Uint8Array(7) [0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c]. The string, 'DZqSC6hPP', has 9 characters.

decodeValue(value);    // { type: 'Point', coordinates: [13.40495, 52.52001] }
fromValue(value);      // 'DZqSC6hPP'
toValue('DZqSC6hPP');  // the same 7 bytes
```

It isn't a second format. A value holds the bits of its string, every valid string has exactly one value, and both decode to the same numbers. So `encodeValue`, `decodeValue`, `encodeLineValue`, `decodeLineValue` and `canonicalValue` take the options of the functions without `Value` and refuse with the same codes, except that `maxLength` counts bytes and there's no `BAD_CHARACTER`. Any `Uint8Array` goes in, a Node `Buffer`, a view into a larger buffer and one from another realm (an iframe, a `vm` context) included, and a new `Uint8Array` comes out. SPEC.md section 23 has the rules.

A value is 0.75 of its string for long geometries and a little more for short ones: 0.753 on buildings, 0.754 on lines of 3 to 17 points, and 0.775 on Points, which are 7 bytes for 9 or 10 characters. That's for a `bytea` or `BLOB` column, a Redis value, a field of MessagePack or Protocol Buffers. It doesn't help where something compresses the data anyway, because a compressor finds the 6 bits in a character on its own. On 27 sets of real geometries, each written as a column both ways and compressed, the values came out between 0.7% smaller and 4.7% larger than the strings with gzip, up to 9.7% larger with brotli and up to 16% larger with zstd. The worst were the short geometries, points of interest and streets of a few points, not the long ones. Over HTTP, in JSON and in URLs, use strings.

Three things differ from strings:

- The check. A value's check covers its bytes. `checksum: true` is the CRC-32C in 4 bytes, and `'short'` is 16 bits of it in 2, which catches every single wrong byte in a value of up to 1,139 bytes. So `toValue` and `fromValue` compute the check again and don't copy it. As with strings, it only protects when the reader requires it.
- Converting costs a decode. Nothing in a string or a value marks where its padding starts, so `toValue` and `fromValue` read the whole geometry to know how long the other form is. They also refuse whatever `decode` or `decodeValue` would refuse, with the same code. If you need both forms of the same geometries often, keep both.
- A value isn't marked. Nothing in it says geotini, and bytes that were never a value can decode as one. The characters of a string given to `decodeValue` are usually refused, but 4 of our 6,470 test strings decoded to some other geometry that way, and Points do it far more often: 5 to 6% of random Points at precision 5, whose first character is a byte that starts a Polygon, and 0.7 to 5.8% of real ones. WKB never does: it starts with a byte `00` or `01`, and no value does unless it's the single byte `00`. WKB as hex text, what PostGIS prints, decoded for about 0.1% of real geometries. Keep values and strings in fields of their own type. Where values come from elsewhere, write them with `checksum` and read them with `{ checksum: true }`, which refuses every string and let none of 13 million random byte sequences through. `node scripts/foreign-bytes.js` prints these numbers.

Decoding a value skips base64, and that shows on short geometries. `decodeValue` took 0.62 of `decode`'s time for Points on Node and 0.68 on Deno, 0.72 to 0.74 for lines of 3 to 17 points, and 0.74 to 0.91 for buildings. On Bun the gain is smaller: 0.85 to 0.90 for lines and buildings, and Points came out anywhere from 0.92 to 1.05. Long lines decode in about the same time either way, because base64 is a small part of the work there: 0.98 to 1.01 of it with both forms decoded in turn in one process. The paired runs can't tell them apart. Their ratios were between 0.92 and 1.11 on a machine that was busy with other work, and two runs of the same code differed by as much.

`encodeValue` takes the time of `encode` on Node and Bun: 0.99 and 0.97 as geometric means over 15 kinds of input. On Deno it's slower for small geometries, 6.5 times for Points and 1.2 times for short lines and building outlines. A new `Uint8Array` took 0.5 to 1 microsecond there, even one of 7 bytes, which is more than encoding a Point takes. Each call returns an array of its own with its own buffer and not a view into a shared one, and that's what it costs. `toValue` took 0.9 to 1.5 times as long as decoding the string for lines and polygons on Node and Bun, and 2.5 to 3.2 times for Points, where `decode` has a shortcut. These are medians of paired runs in fresh processes on a Linux machine with Node 26, Bun 1.4.5 and Deno 2.9.8.

The Rust crate has the binary form too, and so has everything built on it: libgeotini in C, the SQLite and DuckDB extensions and the native PostgreSQL extension. So have the PL/pgSQL version and the Go, Java and Python packages.

## The reference codec

`@duoquote/geotini/reference` is the same format written as plainly as I could, one bit at a time, following SPEC.md section by section. It's what the tests check the default codec against. It decodes the same strings to the same numbers and refuses the same strings with the same codes, and it's smaller (11.5 KB gzipped against 31.9 KB), but it's several times slower. Its encoder is the canonical encoder written the plain way, so it writes what `favor: 'size'` writes. It has the functions for binary values too, and `inspect(str)`, which returns a string's header fields and coding choices next to its geometry, a `{ mode }` option to force a predictor, and a `trace` callback that prints each field's bits. `scripts/example.js` uses it to print SPEC.md's worked examples.

I made the fast codec the default because it's the one measured against everything else. If bundle size matters more to you than speed and you only decode, the reference is the smaller choice.

## Size and speed

Gzipped, bundled with esbuild:

| Import | Size |
|---|--:|
| everything | 31,888 B |
| `import { decode }` | 12,512 B |
| `import { encode }` | 16,233 B |
| `import { decodeValue }` | 11,593 B |
| `import { encodeValue, decodeValue }` | 26,922 B |
| `@duoquote/geotini/reference` | 11,488 B |

It's large for a codec because the decoder has a separate loop for each predictor with no function calls inside, which is what made it fast on V8. `encode` is two encoders: the fast one, and the canonical one that also writes every wide string and every string with Z or M. The functions for binary values add about 2.9 KB to "everything" and almost nothing to an import that doesn't use them: `decodeValue` has its own copy of the header and of the two short paths, so that decoding a string costs what it did.

Decoding a geometry took 0.15 to 0.16 of the time `JSON.parse` takes for the same geometry as GeoJSON on Node 25 and Deno 2.5, and 0.30 on Bun 1.4.3. Encoding took 0.75 to 0.81 of `JSON.stringify`'s time, and 0.51 to 0.55 with `favor: 'speed'`. A single line decodes at about the speed of a Google polyline with polytini: 1.02 to 1.12 of its time by default and 0.93 to 1.04 with strings written using `favor: 'speed'`. All of these are medians of paired runs in fresh processes on one Windows machine.

`favor: 'size'` is the slow one. Against the default encoder it took 5 times as long on buildings, 11 times on country outlines and 17 times on GPS tracks, on all three runtimes. Its strings also decode slower on most data, because the smallest predictor isn't always the fastest one to decode: 10 to 16% on buildings and country outlines and 3 to 17% on GPS tracks on Node, and up to 19% on Bun. Driving routes decode as fast either way. Strings with Z or M and wide strings always come from that encoder, at about 0.4 microseconds per point for 3D tracks and 0.5 for buildings at 8 decimals.

## Adapters

Each adapter is its own import and doesn't load its map library: you pass the library in, or the functions call methods on the objects you give them. So none of them adds a dependency, and a bundle that doesn't import an adapter doesn't contain it.

Every function that reads strings takes `decode`'s options, `checksum`, `maxLength` and `maxPositions`, in the options object it already has, and they hold for each string. OpenLayers is the exception: there they go in the format's constructor under `decode`. For strings that come from users or from a URL, set them:

```js
const limits = { checksum: true, maxLength: 4096, maxPositions: 10_000 };
L.GeoJSON.fromGeotini(str, { ...limits, style: { color: '#c00' } });   // Leaflet
addGeotiniLayer(map, 'shared', str, { ...limits, layer: { type: 'line' } });  // MapLibre, Mapbox
new Geotini({ precision: 6, decode: limits });                            // OpenLayers
binaryPaths(strings, { ...limits, z: true });                            // deck.gl
toFeature(str, { ...limits, bbox: true });                               // Turf
toPaths(str, { ...limits, LatLng: google.maps.LatLng });                 // Google Maps
```

A string over a limit throws a `GeotiniError` with `LIMIT_EXCEEDED`, and one without a check under `checksum: true` throws with `CHECKSUM`, as `decode` does. The options the adapter has for itself (`properties`, `layer`, `z`, Leaflet's style options and so on) sit in the same object, and `decode` ignores them.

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

Without `install`, the same things are `toLayer(L, str)`, `toLatLngs(str)` and `fromLayer(layer, options)`. A group of several layers encodes as one GeometryCollection string. It reads coordinates with `toGeoJSON(false)`, so Leaflet doesn't round them to 6 decimals first. Leaflet has no M values, so they're left out, and no empty parts: Leaflet 1.9's `toGeoJSON()` throws on a MultiPolygon with an empty polygon in it. Decoder options go with the layer options, `L.Polygon.fromGeotini(str, { color: '#c00', maxPositions: 10_000 })`, and Leaflet keeps them in `layer.options` without using them. Leaflet 1.9 and the Leaflet 2 betas both work; on Leaflet 2 there's no lower-case `L.geotini` factory, because its namespace can't take new properties.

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

The format is a subclass of ol's GeoJSON format, so projections and every geometry type work the way they do there. It takes the GeoJSON class from you instead of importing ol. Strings hold geometry only, so properties are left out when writing, and `writeFeatures` writes one GeometryCollection string, even for one feature. ol has no empty geometries: an empty Point, LineString, Polygon or MultiPoint reads as no geometry, and drops out of a collection. Decoder options go in the constructor as `decode: { checksum, maxLength, maxPositions }`, apart from encode's options, because `checksum` there means to write a check, and here to require one.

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

## Databases

Two more imports keep geometries in databases that don't know the format, MongoDB and Redis. Like the map adapters, they import nothing: you pass a client, or they build plain objects for your driver. Each is about 31 KB gzipped, with the codec it imports. [integrations/](https://github.com/Duoquote/geotini/tree/main/integrations) has the details, the storage measured on real data, and recipes for BigQuery and Snowflake.

### MongoDB

```js
import { toDocument, fromDocument, key, indexSpec, geoIntersects, near } from '@duoquote/geotini/mongodb';

await parcels.createIndex(indexSpec());                          // { geom_index: '2dsphere' }
await parcels.createIndex({ geom: 1 }, { unique: true });        // one document per geometry
await parcels.insertOne({ name, ...toDocument(geometry, { precision: 6 }) });
const docs = await parcels.find(geoIntersects(viewport)).toArray();
const g = fromDocument(docs[0], { maxPositions: 100_000 });
await parcels.find(near([14.42, 50.08], { maxDistance: 500 })).toArray();
```

MongoDB's 2dsphere index only reads GeoJSON, so `toDocument` gives two fields: `geom`, the canonical string at the settings you pass, and `geom_index`, a small GeoJSON geometry for the index. `index` picks it: `'bbox'` (the default) is the geometry's box as a polygon, `'centroid'` a Point, `'geometry'` the whole geometry in 2D with open rings closed, and `false` none. `field` and `indexField` rename the two. The box is built for MongoDB's sphere: it holds the geometry's great-circle edges, crosses the antimeridian where the geometry does, turns into a cap round a pole, and is cut into slices when it's near half the sphere. A geometry with no positions gets `null`, which no geo query finds, and a position that isn't a longitude and latitude throws a RangeError.

The string is always the canonical one (`favor: 'size'`), at `precision`, `zPrecision`, `mPrecision` and `checksum` as given, and a geotini string passed in is written again at those settings, so a unique index on `geom` keeps one document per geometry. `key(input, options)` gives that string alone, for lookups. A string passed in is read with `options.decode`, `decode`'s options.

`fromDocument` decodes `geom` (a dotted `field` works) with `decode`'s options, and gives null when the document has none. `geoWithin`, `geoIntersects` and `near` build filters on the index field from a GeoJSON geometry, a Feature or a geotini string. On a box they're a first pass: check the geometries they return yourself, and use `'geometry'` where `$geoWithin` must find everything. `strict: true` reads a Polygon by its winding, for one larger than a hemisphere. `indexGeometry(geometry, index)` gives the index field's geometry on its own.

Z and M stay in the string; the index field is 2D.

With `binary: true`, `geom` holds the canonical binary value instead of the string (SPEC.md section 23): a `Uint8Array`, which the driver stores as BSON Binary. `key(input, { binary: true })` gives that value, for lookups on a unique index of values. `fromDocument` reads either form, because BSON says whether a field is a string or binary: a string field is decoded as a string, and a Binary (or a Buffer, with `promoteBuffers`) as a value. `key`, `toDocument` and the filters also take a value as their input. On the 11,967 real geometries of [integrations/mongodb](https://github.com/Duoquote/geotini/tree/main/integrations/mongodb), the geometry field as a value took 0.78 of the string's BSON and 0.81 of its space on disk, and documents with a centroid field 0.86 and 0.83 of the same documents with strings. Points gain least: 7 bytes in place of 9 or 10 characters.

### Redis

```js
import { createStore, cacheKey, cached } from '@duoquote/geotini/redis';

const parcels = createStore(client, { prefix: 'parcel:', geoKey: 'parcels:geo', precision: 6 });
await parcels.set('p1', geometry);    // SET parcel:p1 and GEOADD parcels:geo, in one MULTI
await parcels.get('p1');              // the geometry, or null
await parcels.search({ lng: 14.42, lat: 50.08, radius: 2, unit: 'km', withGeometry: true });
const area = await cached(client, str, (g) => String(turf.area(g)), { to: { precision: 6 }, ttl: 3600 });
```

`client` is a node-redis client (4 and newer) or an ioredis one (5 and newer). A store keeps each geometry as its canonical string in a key of its own (`prefix + id`) or, with `hash`, in fields of one hash, and its centroid in the GEO set `geoKey` (`prefix + 'geo'` unless given, `false` for none). `set` writes both in one MULTI, and `delete` removes both. `getString` and `getMany` read the string, or several geometries with one MGET or HMGET. `search` runs GEOSEARCH (Redis 6.2 and newer) from `{ lng, lat }` or a `member`, by `radius` or a `width` by `height` box, and gives `[{ id, distance }]`, nearest first. `decode` on a store holds `decode`'s options for every string it reads.

The centroid is the same as MongoDB's `'centroid'`, with the latitude kept within the ±85.05112878 degrees Redis takes. `geoPoint(geometry)` gives it, and `set(id, geometry, { point })` takes your own.

With `binary: true` a store keeps each geometry's canonical binary value (SPEC.md section 23) instead of its string, and `set` returns the `Uint8Array` it wrote. It reads values back as bytes without any setting on the client: `callBuffer` on ioredis, `returnBuffers` on node-redis 4, and a type mapping of blob strings to `Buffer` on node-redis 5 and newer. `getString` converts the value to its string. On the same 11,967 geometries, values took 0.82 of the memory of strings with a key per geometry and 0.77 in hashes of 100 fields: 0.18 and 0.15 of GeoJSON text. Points gain nothing with a key each. I think that's Redis's allocator rounding a value of 7 bytes and one of 10 up to the same size; in hashes of 100 fields they take 0.86.

`cacheKey(input, { to })` is the cache key for a geometry: `prefix` ('geotini:cache:') and the canonical string at `to`, the settings your application fixes. `to` is required, since a key at each string's own settings would give one geometry several keys. `cached` reads the key, and otherwise stores `compute(geometry)` there, with `ttl` seconds when given. Values are strings.

## Tests

```sh
npm test            # Node
npm run test:bun
npm run test:deno
```

The suite checks the conformance vectors, exactness against polytini by `Object.is`, every geometry type and predictor mode, every refusal rule with its code, decompression bombs, the two limits and what they count, canonical form on every valid string it can make, and 30,000 random plus mutated and cut strings on which the default and reference codecs must agree, with the limits and without. Binary values get the same: every vector in both forms, each form turned into the other and back, and random, changed and cut values on both codecs.

## License

MIT, see [LICENSE](LICENSE).
