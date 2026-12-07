<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for Java

This library encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. It's the Java port of the JavaScript package in this repository: the same format ([SPEC.md](../../SPEC.md), version 1 as a release candidate), the same canonical strings for the same input, and the same error codes. It's pure Java compiled for Java 8, with no dependencies, so it runs on any JVM from 8 on. It only uses Java 8 APIs, so it should work on Android too, but I haven't tried it on a device yet.

It's on [Maven Central](https://central.sonatype.com/artifact/io.github.duoquote/geotini):

```xml
<dependency>
  <groupId>io.github.duoquote</groupId>
  <artifactId>geotini</artifactId>
  <version>0.1.0</version>
</dependency>
```

or in Gradle, `implementation("io.github.duoquote:geotini:0.1.0")`. The module name is `io.github.duoquote.geotini`.

## Usage

```java
import io.github.duoquote.geotini.*;

String s = Geotini.encode(Point.of(13.40495, 52.52001));
// "DZqSC6hPP"

Geometry g = Geotini.decode("TKxjLqBqz8AWAhCAYVzz5RyEHA");
// a Polygon with two rings:
// [[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]] and [[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]
if (g instanceof Polygon) {
  Coords outer = ((Polygon) g).rings().get(0);
  double lng = outer.x(1), lat = outer.y(1);
}
```

The geometry types are `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon`, `MultiPolygon` and `GeometryCollection`, all subclasses of `Geometry`. They're immutable, and so is `Coords`, the sequence of positions inside them: one flat `double[]` in GeoJSON order, longitude, latitude, then Z and M if you have them. `Coords.of(double[]...)` and `Coords.ofFlat(double[], int)` copy what you give them, and the getters that return arrays return copies. `toString()` gives the geometry as GeoJSON.

For a single line in polyline order, latitude first, there are `encodeLine` and `decodeLine` on `double[][]`:

```java
String s = Geotini.encodeLine(new double[][] {{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}});
// "JXO9tgHjZgAJOtsCSe-KJgFAo4"
double[][] pts = Geotini.decodeLine(s); // [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]
```

A point can carry Z and M after the longitude, `{lat, lng, z, m}`, and `decodeLine` returns them when the string has them. `encodeLineFlat` and `decodeLineFlat` do the same on one flat `double[]`, without an array per point, which is the faster way for long lines.

GeoJSON text works without a JSON library. The library has a small JSON reader of its own, so there's still no dependency:

```java
String s = Geotini.encodeGeoJson("{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}");
String json = Geotini.decodeToGeoJson(s); // {"type":"Point","coordinates":[13.40495,52.52001]}
Geometry g = GeoJson.parse(json);         // a Feature works too, and gives its geometry
```

### Kotlin

It works from Kotlin as it is, with no wrapper. The geometry classes are ordinary final classes, so `when` and smart casts work on them:

```kotlin
val s = Geotini.encode(LineString.of(doubleArrayOf(13.4, 52.5), doubleArrayOf(13.41, 52.51)), Options.precision(6))
when (val g = Geotini.decode(s)) {
    is LineString -> println(g.coordinates().size())
    is Polygon -> println(g.rings().size)
    else -> println(g.type())
}
```

## Options

```java
Options o = Options.builder().precision(6).zPrecision(1).checksum(Checksum.SHORT).favor(Favor.SIZE).build();
```

- `precision` is the number of decimals kept, 0 to 15, 5 by default. 5 is about a metre, like Google's polyline format, 6 about 10 cm and 7 about a centimetre. Rounding is half away from zero. `Options.precision(6)` is the short form.
- `zPrecision` and `mPrecision` are the decimals for Z and M, the same as `precision` unless you set them. A Unix time in seconds needs `mPrecision(0)`, because values past 2^50 after rounding are refused.
- `checksum` adds a CRC-32C at the end: `Checksum.FULL` in 6 characters, `Checksum.SHORT` (12 bits of it) in 2. `checksum(true)` is the full one. A damaged copy of a string is then refused instead of decoding to some other geometry. The short check catches every single wrong character in a string of up to 24 characters; past that, damage gets through when 12 bits happen to match. SPEC.md section 12 has the measurements.
- `favor` picks the encoder. `Favor.SIZE` is the format's canonical encoder: it costs every predictor and every parameter, it writes the same string as every other implementation, and its strings are a little smaller: 0.3% on the short lines below, 0.5% on the buildings, nothing to speak of on the rest. It takes 4 to 9 times as long as the default (numbers below). `Favor.SPEED` skips the predictors that cost the most to try. On the GPS-like lines below that costs nothing in size, and on the buildings, which need the ortho predictor, 18%. All three decode the same way.

A value that isn't one of an option's values, like `precision(16)`, throws `IllegalArgumentException` when you set it. A null `Checksum` or `Favor` throws `NullPointerException`.

The default and `SPEED` encoders are ports of the JavaScript ones and write the same strings today: all 1,448 cases of `vectors/encode-informative.json`, and every one of about 89,000 random cases. That isn't promised, though. Either side can change its heuristics, and then the strings differ while they still decode to the same numbers. When the string itself matters, use `Favor.SIZE`.

A check only protects when the reader requires it. The header says whether a check follows, so damage to the first characters can turn a checked string into one without a check, and a plain `decode` would take it. So read checked strings with a decoder option:

```java
DecodeOptions need = DecodeOptions.builder().requireChecksum(true).build();
Geotini.decode(s, need); // CHECKSUM for a string without a check, short or full
```

## Limits

A string can expand to 24 positions per character, so a megabyte of characters can hold 24 million positions. Every decode method takes a `DecodeOptions` with two limits, and a string over either is refused with `LIMIT_EXCEEDED` before the work is done:

- `maxLength` is the most UTF-8 bytes a string may have, 2^24 (16,777,216) by default. For a string of the base64url alphabet that's its characters, and a string with `é` in it is judged by its bytes before it's refused for the `é`. It's checked before anything else.
- `maxPositions` is the most a string may hold: its positions, plus one for every line, ring, polygon and geometry, which take memory even when empty. The default is 2^20, about a million. A LineString of n positions counts n + 2. A path's count comes before its points, so a string that holds too much is refused at that count.

```java
DecodeOptions url = DecodeOptions.builder().maxLength(4096).maxPositions(1000).build();
Geotini.decode(s, url);
DecodeOptions none = DecodeOptions.builder().maxLength(DecodeOptions.NO_LIMIT).maxPositions(DecodeOptions.NO_LIMIT).build();
```

Both count exactly the way SPEC.md section 14 says, so every implementation refuses the same strings with the same limits. This decoder also refuses any string of more than 357,913,920 characters with `LIMIT_EXCEEDED`, because it keeps bit positions in an `int`.

## Canonical strings

A geometry has more than one valid string: the encoders make different coding choices, and the precisions and the kind of check are part of the string. `Geotini.canonical(s)` gives the string `Favor.SIZE` writes for the geometry `s` holds, at the settings `s` has:

```java
Geotini.canonical("TKxjLqBqz8AWAhCAYVzz5RyEHA"); // "TKxjLqBqz8ABYgECRc8-ULQIUA", the default encoder's string made canonical
```

For strings from elsewhere, the settings are the sender's: one Point has 48 canonical strings, at 16 precisions and 3 kinds of check. So for a cache key, a set or an allow-list, fix the settings yourself and pass them as the target:

```java
Options key = Options.precision(6);
Geotini.canonical(a, key).equals(Geotini.canonical(b, key)); // true exactly when a and b hold the same geometry at 6 decimals
Geotini.canonical(s, key, DecodeOptions.builder().maxPositions(100_000).build());
```

With a target, the result is `encode(decode(s), to)` with `Favor.SIZE`, and nothing but the geometry is taken from `s`: the key above has no check, whatever `s` had. A target with `Favor.SPEED` throws `IllegalArgumentException`, and a geometry that doesn't fit the target fails like `encode` does.

## Binary values

Where bytes are stored as they are, like a `bytea` or `BLOB` column, a Redis value or a field of a binary message, the same bits fit 8 to a byte instead of 6 to a character. That's the binary form of SPEC.md section 23. A value is about three quarters of its string: the buildings below take 2.64 bytes a position, where their strings take 3.50 characters. Each method has a `Value` twin:

```java
byte[] v = Geotini.encodeValue(Point.of(13.40495, 52.52001)); // 0d 9a 92 0b a8 4f 3c, the 7 bytes of "DZqSC6hPP"
Geometry g = Geotini.decodeValue(v);
byte[] line = Geotini.encodeLineValue(new double[][] {{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}});
double[][] pts = Geotini.decodeLineValue(line);
byte[] key = Geotini.canonicalValue(v, Options.precision(6));
```

The encoders (`encodeValue`, `encodeLineValue`, `encodeLineFlatValue`) write the bits they'd write for the string and fill the last byte with zero bits. A check is the CRC-32C of the bytes before it: `Checksum.SHORT` keeps its 16 high bits in 2 bytes, `Checksum.FULL` all 32 in 4. The readers (`decodeValue`, `decodeLineValue`, `decodeLineFlatValue`, `canonicalValue`, `fromValue`) take a `byte[]`, a `byte[]` with an offset and a length, or a `ByteBuffer`. For a buffer they read from its position to its limit and leave both where they were. Nothing keeps your array or buffer after the call returns.

`toValue(String)` and `fromValue(byte[])` convert between the two forms, and each undoes the other. Neither can just repack the bits, because only decoding tells where the geometry ends and so how many bytes or characters there are. So a conversion costs a decode, and refuses what the decoder refuses, with the same code. If you often need both forms of the same geometries, keep both.

Some things work a little differently for values:

- `maxLength` counts bytes when a value is read. `toValue` reads a string, so there it counts the string's bytes.
- A value can expand to 32 positions per byte. The decoder refuses a value of more than 268,435,440 bytes, the same number of bits as its longest string.
- `BAD_CHARACTER` never happens, since every byte is allowed.
- A value doesn't say that it's a geotini value. Whatever stores it has to know. WKB is refused (`TRAILING_DATA`), and so are nearly all strings given as bytes, but random bytes do decode now and then. Where a value could be taken for something else, write it with a check and read it with `requireChecksum(true)`.
- A `byte[]` has no equality of its own. Compare values with `Arrays.equals`, or use `ByteBuffer.wrap(v)` as a map key. Values don't sort in the order of their strings either, because the base64url alphabet isn't in ASCII order.

Under compression there's nothing to gain: gzip and brotli find the 6 bits in each character by themselves (SPEC.md section 23.8 has the numbers). The binary form is for bytes stored or sent as they are.

## Errors

Decoding is strict. A string that breaks a rule of the format throws a `GeotiniException`, which is unchecked, with a `Code` named as in SPEC.md section 14, the same codes every other implementation gives:

```java
try {
  Geotini.decode("DZqSC6hP"); // cut short
} catch (GeotiniException e) {
  e.code(); // Code.TRUNCATED
}
```

Decoding never throws anything else, whatever the string, and it never produces more than 24 points per character, because every count is checked against the bits left before anything is allocated. A forged count of 134 million points is refused without allocating anything. The code depends only on the string and the `DecodeOptions`, never on what was decoded before.

The encoder throws `GeotiniException` too, with codes of its own for input the format can't hold: `INVALID_COORDINATE` for NaN or infinity, `COORDINATE_TOO_LARGE` past 2^50 after rounding, `DIMENSION_MISMATCH` for positions of different sizes in one geometry, `TOO_DEEP` for collections nested more than 32 deep, and `INVALID_GEOMETRY` for a position without 2 to 4 values. GeoJSON text that isn't a geometry gets `INVALID_GEOJSON`. `Code.isSpecCode()` tells the format's codes from the library's own. Bad options aren't a `GeotiniException`: they throw `IllegalArgumentException` when they're set.

## Threads

The static methods on `Geotini` are safe to call from any number of threads. Each thread gets its own `Encoder` and `Decoder` through a `ThreadLocal`; they hold scratch buffers only, which shrink again after a big input. If you'd rather manage that yourself, make an `Encoder` or a `Decoder` and keep it per thread. Neither is thread-safe on its own, and both are cheap to create. Geometries and options are immutable, so share them freely.

## The same string everywhere

Decoding gives exactly the same doubles as the JavaScript decoder: the integer in the string divided by 10^precision, one correctly rounded division, and never a `-0.0`. `Favor.SIZE` writes the same string as every other implementation, byte for byte, because SPEC.md section 16.4 defines that encoder down to the last bit, in integers. Its costs are summed in `long`: a mode that doesn't suit a long path can pass 2^32 bits, and a sum that wrapped would pick another mode and write another string.

The default and `SPEED` encoders were ported from the JavaScript ones choice for choice, including the 32-bit integer arithmetic and the double arithmetic in their estimates. Java's `int` wraps the way JavaScript's `| 0` does, so most of it carried over directly.

SPEC.md section 17 forbids fused multiply-adds in the rounding step. Java never fuses `x * f + h` on its own, and the library never calls `Math.fma`.

The tests check all of `vectors/`, on Java 8, 17 and 21: the 1,703 canonical encoder strings, the 4,416 decoded values with the canonical string of each, and the 3,270 refused strings with their codes, the 130 cases with decoder options included. A differential test runs the JavaScript encoders, both JavaScript decoders and both `canonical` functions through Node on random input, with random decoder options and random targets. On one run of 200,957 encodes and 221,910 random, mutated and cut strings, there was no difference in a canonical string, a number or an error code. A fuzz run of 10 million strings threw nothing but `GeotiniException`, and for every fourth valid string among them, the canonical string held the same geometry and was its own canonical string.

Binary values get the same treatment. The tests check every `binary` field and both `vectors/binary-*.json` files: the 1,703 values the canonical encoder writes, 4,454 values decoded, converted both ways and made canonical, 5,930 refused values through the decoder and through `fromValue`, and 1,935 refused strings through `toValue`. On one differential run of 60,957 encodes and 186,578 values and strings, valid and damaged, against both JavaScript codecs, nothing differed. A fuzz run of 5 million mutated, cut and random values threw nothing but `GeotiniException`, and every value that decoded turned into a string and back into the same bytes.

## Speed

JMH benchmarks on synthetic data at precision 6, in nanoseconds per position, with a reused `Encoder` or `Decoder`. Each set has 100,000 positions: 10,000 GPS-like lines of 10 points, 100 lines of 1,000 points, 20,000 rotated rectangular buildings (5 positions with the closing one), and 1,000 MultiPolygons of 10 rings of 10 positions.

| Set | Characters per position | Call | Decode, Java 21 | Decode, Java 8 | Encode, Java 21 | Encode, Java 8 | `Favor.SIZE`, Java 21 | `Favor.SIZE`, Java 8 |
|---|--:|---|--:|--:|--:|--:|--:|--:|
| short lines | 3.06 | `decodeLineFlat` / `encodeLineFlat` | 18.1 | 18.0 | 41.0 | 42.8 | 213 | 220 |
| short lines | | `decodeLine` / `encodeLine` on `double[][]` | 29.5 | 25.1 | 41.2 | 42.9 | | |
| long lines | 1.82 | `decodeLineFlat` / `encodeLineFlat` | 9.7 | 9.3 | 18.7 | 15.5 | 159 | 162 |
| long lines | | `decode` / `encode`, as LineStrings | 9.6 | 9.5 | 18.0 | 16.1 | | |
| buildings | 3.50 | `decode` / `encode` | 29.3 | 33.9 | 46.8 | 48.7 | 237 | 240 |
| MultiPolygons | 2.32 | `decode` / `encode` | 15.9 | 18.2 | 34.6 | 38.6 | 200 | 191 |

They're from a Ryzen 7 5800X on Windows, Temurin 21.0.3 and 8u412, on a machine that had other work running, so treat them as about ±10%. Decoding on Java 21 is the median of 5 runs of 5 one-second iterations each; the rest is one run. Against the decoder before the format change, the same strings decoded within 5% either way on every set, paired in alternating runs, which is inside that noise. The default encoder takes about twice as long as decoding, because it picks a predictor and a Rice parameter per block of 16 points. The canonical encoder (`Favor.SIZE`, also what `Geotini.canonical` runs) costs every predictor and every parameter exactly, and takes 160 to 240 ns a position: 0.2 seconds for a string that holds the default limit of a million positions. Where strangers can call `canonical`, set `maxPositions` to what you expect. `java -jar bench/target/benchmarks.jar` runs them after `./mvnw package`.

Binary values decode faster than strings, by 13 to 28% here. A value is shorter, and its bytes go into the decoder's buffer 8 at a time without the base64url step. The same sets as values, on Java 21, the median of 2 runs, with 100,000 Points at precision 5 added:

| Set | Bytes per position | Call | Decode a string | Decode a value |
|---|--:|---|--:|--:|
| short lines | 2.31 | `decodeLineFlat` / `decodeLineFlatValue` | 16.3 | 12.2 |
| short lines | | `decodeLine` / `decodeLineValue` | 27.1 | 23.5 |
| long lines | 1.37 | `decodeLineFlat` / `decodeLineFlatValue` | 8.7 | 6.9 |
| long lines | | `decode` / `decodeValue` | 9.1 | 7.1 |
| buildings | 2.64 | `decode` / `decodeValue` | 25.5 | 19.6 |
| MultiPolygons | 1.74 | `decode` / `decodeValue` | 14.0 | 11.2 |
| Points | 7 bytes each | `decode` / `decodeValue` | 41.9 | 30.2 |

Writing a value takes about as long as writing the string, or a little less: 31.8 ns a position for the buildings against 40.8 with the default encoder, and the same 202 with `Favor.SIZE`. `toValue` and `fromValue` decode, so they cost what decoding costs, 31.9 and 28.8 ns a position for the buildings. Adding values didn't change how fast strings decode: in 5 paired rounds against the decoder before them, every set came out within 2%, inside the noise of this machine.

## JTS

`io.github.duoquote:geotini-jts` converts to and from [JTS](https://github.com/locationtech/jts) geometries. It's a separate artifact, so the core doesn't pull in JTS:

```java
import io.github.duoquote.geotini.jts.GeotiniJts;

String s = GeotiniJts.encode(new WKTReader().read("POLYGON ((0 0, 1 0, 1 1, 0 1, 0 0))"), Options.precision(6));
org.locationtech.jts.geom.Geometry g = GeotiniJts.decode(s, new GeometryFactory());
org.locationtech.jts.geom.Geometry h = GeotiniJts.decode(s, DecodeOptions.builder().maxPositions(10_000).build(), new GeometryFactory());
```

`GeotiniJts.encodeValue` and `GeotiniJts.decodeValue` do the same with binary values, for a `bytea` or `BLOB` column where WKB would otherwise go.

Z is kept both ways. M is kept too when there's Z: geotini XYZM becomes a JTS sequence of dimension 4 with one measure, and back. geotini can't hold M without Z, so a JTS XYM geometry loses its M. JTS keeps a NaN Z on 2D coordinates, so a geometry only counts as having Z when some coordinate has a real one. JTS rings must be closed, so an open geotini ring gets its first position repeated at the end. It's tested against JTS 1.20.0, and 1.19.0 through GeoTools 30.5.

### GeoTools

GeoTools geometries are JTS geometries, so `geotini-jts` is all you need. Decode into a feature's geometry attribute, and encode what a query returns:

```java
GeometryFactory factory = JTSFactoryFinder.getGeometryFactory();
DecodeOptions untrusted = DecodeOptions.builder().requireChecksum(true).maxLength(4096).maxPositions(10_000).build();
SimpleFeatureType type = DataUtilities.createType("parcel", "geom:Polygon,id:Integer");
SimpleFeatureBuilder b = new SimpleFeatureBuilder(type);

List<SimpleFeature> features = new ArrayList<>();
int id = 0;
for (String line : Files.readAllLines(Paths.get("parcels.txt"))) {
  b.addAll(new Object[] {GeotiniJts.decode(line, untrusted, factory), id});
  features.add(b.buildFeature("parcel." + id++));
}
MemoryDataStore store = new MemoryDataStore();
store.addFeatures(features);

Filter west = CommonFactoryFinder.getFilterFactory().bbox("geom", 14.40, 50.0, 14.41, 50.1, null);
try (SimpleFeatureIterator it = store.getFeatureSource("parcel").getFeatures(west).features()) {
  while (it.hasNext()) {
    String s = GeotiniJts.encode((Geometry) it.next().getDefaultGeometry(), Options.precision(6));
  }
}
```

The factory sets the SRID and precision model; the strings carry neither. A `srid=4326` in the type spec needs an EPSG database such as `gt-epsg-hsql` on the classpath. A geotini string in a `String` attribute stays a string, and `GeotiniJts.decode` turns it into a geometry where you need one.

There's no `geotini-geotools` artifact, on purpose. The binding above is the whole adapter, and a module would cost more than it gives. GeoTools 34 and newer need Java 17, and these jars are Java 8 bytecode. Its API also moved from `org.opengis` to `org.geotools.api` in 30, so a DataStore for files of geotini lines would need a release per GeoTools line. `src/java/geotools` runs the example above, and every vector through a SimpleFeature and a `MemoryDataStore`, on GeoTools 30.5 (with its JTS 1.19.0) and 35.2 (JTS 1.20.0) from the [OSGeo repository](https://repo.osgeo.org/repository/release/). Of the 3,478 geometry vectors, 3,110 come back the same, 256 with an open ring closed, and JTS refuses the rings of 112, as it does without GeoTools. It's tests only, not published, and not in the default build: `./mvnw -Pgeotools -pl geotools -am verify`, with `-Dgeotools.version=30.5` for the older one.

## Building and tests

```sh
cd src/java
./mvnw verify
```

That needs JDK 9 or newer for `--release 8`; the wrapper downloads Maven itself. `-Djvm=/path/to/jdk8/bin/java` runs the tests on another JVM, which is how Java 8 gets tested. I picked Maven over Gradle because Sonatype's own plugin publishes to the Central Portal, the wrapper is two scripts and no binary jar, and the POM is the build file.

The tests read the vectors from `../../vectors/`. They also cover round trips of every type with and without Z and M, fuzz loops of 300,000 random, mutated and cut strings and as many binary values (`-Dgeotini.fuzz=N` for more), forged counts, deep nesting and the allocation rule by values per position, and the comparison with the JavaScript implementation, which needs `node` on the PATH and is skipped without it (`-Dgeotini.js.cases=N` for more cases). `bench/` has the JMH benchmarks, run with `java -jar bench/target/benchmarks.jar`.

## License

MIT, see [LICENSE](../../LICENSE).
