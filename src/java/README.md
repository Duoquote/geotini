# geotini for Java

This library encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. It's the Java port of the JavaScript package in this repository: the same format ([SPEC.md](../../SPEC.md)), the same strings for the same input, and the same error codes. It's pure Java compiled for Java 8, with no dependencies, so it runs on any JVM from 8 on. It only uses Java 8 APIs, so it should work on Android too, but I haven't tried it on a device yet.

It isn't on Maven Central yet. Once it is:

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
Options o = Options.builder().precision(6).zPrecision(1).checksum(true).favor(Favor.SIZE).build();
```

- `precision` is the number of decimals kept, 0 to 15, 5 by default. 5 is about a metre, like Google's polyline format, 6 about 10 cm and 7 about a centimetre. Rounding is half away from zero. `Options.precision(6)` is the short form.
- `zPrecision` and `mPrecision` are the decimals for Z and M, the same as `precision` unless you set them. A Unix time in seconds needs `mPrecision(0)`, because values past 2^50 after rounding are refused.
- `checksum(true)` adds a CRC-32C in 6 more characters, so a damaged copy of a string is refused instead of decoding to some other geometry.
- `favor` picks the encoder: `Favor.SIZE` for strings about 1% smaller and a slower encode, `Favor.SPEED` for a faster encode and strings 3 to 4% larger. All three decode the same way.

## Errors

Decoding is strict. A string that breaks a rule of the format throws a `GeotiniException`, which is unchecked, with a `Code` named as in SPEC.md section 14, the same codes every other implementation gives:

```java
try {
  Geotini.decode("DZqSC6hP"); // cut short
} catch (GeotiniException e) {
  e.code(); // Code.TRUNCATED
}
```

Decoding never throws anything else, whatever the string, and it never produces more than 24 points per character, because every count is checked against the bits left before anything is allocated. A forged count of 134 million points is refused without allocating anything.

The encoder throws `GeotiniException` too, with codes of its own for input the format can't hold: `INVALID_COORDINATE` for NaN or infinity, `COORDINATE_TOO_LARGE` past 2^50 after rounding, `DIMENSION_MISMATCH` for positions of different sizes in one geometry, `TOO_DEEP` for collections nested more than 32 deep, `INVALID_GEOMETRY` for a position without 2 to 4 values, and `INVALID_PRECISION` for options outside 0 to 15. GeoJSON text that isn't a geometry gets `INVALID_GEOJSON`. `Code.isSpecCode()` tells the format's codes from the library's own.

## Threads

The static methods on `Geotini` are safe to call from any number of threads. Each thread gets its own `Encoder` and `Decoder` through a `ThreadLocal`; they hold scratch buffers only, which shrink again after a big input. If you'd rather manage that yourself, make an `Encoder` or a `Decoder` and keep it per thread. Neither is thread-safe on its own, and both are cheap to create. Geometries and options are immutable, so share them freely.

## The same string everywhere

Decoding gives exactly the same doubles as the JavaScript decoder: the integer in the string divided by 10^precision, one correctly rounded division, and never a `-0.0`. Encoding writes the same string as the JavaScript encoder, byte for byte, for each `Favor`. That meant porting the JavaScript encoder's choices one for one, including its 32-bit integer arithmetic and the double arithmetic in its estimates. Java's `int` wraps the way JavaScript's `| 0` does, so most of it carried over directly.

SPEC.md section 17 forbids fused multiply-adds in the rounding step. Java never fuses `x * f + h` on its own, and the library never calls `Math.fma`.

The tests check all of `vectors/`: 1,780 encoder strings, 1,710 decoded values and 1,775 refused strings with their codes, on Java 8, 17 and 21. A differential test runs the JavaScript encoder and both JavaScript decoders through Node on random input. On 263,484 random encodes and 577,595 random, mutated and cut strings, over two seeds, there was no difference in a string, a number or an error code. A fuzz run of 10 million strings threw nothing but `GeotiniException`.

## Speed

JMH benchmarks on synthetic data at precision 6, in nanoseconds per position, with a reused `Encoder` or `Decoder`. Each set has 100,000 positions: 10,000 GPS-like lines of 10 points, 100 lines of 1,000 points, 20,000 rotated rectangular buildings (5 positions with the closing one), and 1,000 MultiPolygons of 10 rings of 10 positions.

| Set | Characters per position | Call | Decode, Java 21 | Decode, Java 8 | Encode, Java 21 | Encode, Java 8 |
|---|--:|---|--:|--:|--:|--:|
| short lines | 3.06 | `decodeLineFlat` / `encodeLineFlat` | 16.7 | 23.2 | 41.6 | 59.3 |
| short lines | | `decodeLine` / `encodeLine` on `double[][]` | 29.4 | 34.0 | 41.3 | 62.2 |
| long lines | 1.82 | `decodeLineFlat` / `encodeLineFlat` | 9.3 | 12.7 | 18.7 | 22.3 |
| long lines | | `decode` / `encode`, as LineStrings | 12.9 | 12.6 | 19.8 | 24.4 |
| buildings | 3.50 | `decode` / `encode` | 24.9 | 45.8 | 43.7 | 72.5 |
| MultiPolygons | 2.32 | `decode` / `encode` | 14.9 | 21.2 | 34.6 | 48.0 |

The Java 21 numbers are means of 2 forks of 5 one-second iterations, the Java 8 ones of 1 fork; the error bars were mostly within ±10%, wider for the buildings and for long lines as geometries. They're from a Ryzen 7 5800X on Windows, Temurin 21.0.3 and 8u412. Encoding takes about twice as long as decoding, because the encoder picks a predictor and a Rice parameter per block of 16 points. `java -jar bench/target/benchmarks.jar` runs them after `./mvnw package`.

## JTS

`io.github.duoquote:geotini-jts` converts to and from [JTS](https://github.com/locationtech/jts) geometries. It's a separate artifact, so the core doesn't pull in JTS:

```java
import io.github.duoquote.geotini.jts.GeotiniJts;

String s = GeotiniJts.encode(new WKTReader().read("POLYGON ((0 0, 1 0, 1 1, 0 1, 0 0))"), Options.precision(6));
org.locationtech.jts.geom.Geometry g = GeotiniJts.decode(s, new GeometryFactory());
```

Z is kept both ways. M is kept too when there's Z: geotini XYZM becomes a JTS sequence of dimension 4 with one measure, and back. geotini can't hold M without Z, so a JTS XYM geometry loses its M. JTS keeps a NaN Z on 2D coordinates, so a geometry only counts as having Z when some coordinate has a real one. JTS rings must be closed, so an open geotini ring gets its first position repeated at the end. It's tested against JTS 1.20.0.

## Building and tests

```sh
cd src/java
./mvnw verify
```

That needs JDK 9 or newer for `--release 8`; the wrapper downloads Maven itself. `-Djvm=/path/to/jdk8/bin/java` runs the tests on another JVM, which is how Java 8 gets tested. I picked Maven over Gradle because Sonatype's own plugin publishes to the Central Portal, the wrapper is two scripts and no binary jar, and the POM is the build file.

The tests read the vectors from `../../vectors/`. They also cover round trips of every type with and without Z and M, a fuzz loop of 300,000 random, mutated and cut strings (`-Dgeotini.fuzz=N` for more), forged counts and deep nesting, and the comparison with the JavaScript implementation, which needs `node` on the PATH and is skipped without it (`-Dgeotini.js.cases=N` for more cases). `bench/` has the JMH benchmarks, run with `java -jar bench/target/benchmarks.jar`.

## License

MIT, see [LICENSE](../../LICENSE).
