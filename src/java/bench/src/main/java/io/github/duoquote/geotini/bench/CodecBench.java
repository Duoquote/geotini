package io.github.duoquote.geotini.bench;

import io.github.duoquote.geotini.Coords;
import io.github.duoquote.geotini.Decoder;
import io.github.duoquote.geotini.Encoder;
import io.github.duoquote.geotini.Favor;
import io.github.duoquote.geotini.FlatLine;
import io.github.duoquote.geotini.Geometry;
import io.github.duoquote.geotini.LineString;
import io.github.duoquote.geotini.MultiPolygon;
import io.github.duoquote.geotini.Options;
import io.github.duoquote.geotini.Point;
import io.github.duoquote.geotini.Polygon;
import java.util.ArrayList;
import java.util.List;
import java.util.SplittableRandom;
import java.util.concurrent.TimeUnit;
import org.openjdk.jmh.annotations.Benchmark;
import org.openjdk.jmh.annotations.BenchmarkMode;
import org.openjdk.jmh.annotations.Fork;
import org.openjdk.jmh.annotations.Measurement;
import org.openjdk.jmh.annotations.Mode;
import org.openjdk.jmh.annotations.OperationsPerInvocation;
import org.openjdk.jmh.annotations.OutputTimeUnit;
import org.openjdk.jmh.annotations.Scope;
import org.openjdk.jmh.annotations.Setup;
import org.openjdk.jmh.annotations.State;
import org.openjdk.jmh.annotations.Warmup;
import org.openjdk.jmh.infra.Blackhole;

/**
 * Encode and decode time per position, on four sets of 100,000 positions
 * each at precision 6:
 *
 * <ul>
 *   <li>short: 10,000 GPS-like lines of 10 points,
 *   <li>long: 100 GPS-like lines of 1,000 points,
 *   <li>buildings: 20,000 right-angled polygons of 5 positions (4 corners and
 *       the closing one), the ortho predictor's case,
 *   <li>multi: 1,000 MultiPolygons of 10 polygons of 10 positions.
 * </ul>
 *
 * <p>The benchmarks named {@code *Bytes} do the same with binary values
 * (SPEC.md section 23), and {@code decodePoints} and
 * {@code decodePointsBytes} decode 100,000 Points at precision 5, where
 * what a call costs on top of its positions shows most.
 *
 * <p>Every benchmark goes through a whole set, so the score is nanoseconds
 * per position. Run with {@code java -jar bench/target/benchmarks.jar}.
 */
@State(Scope.Thread)
@BenchmarkMode(Mode.AverageTime)
@OutputTimeUnit(TimeUnit.NANOSECONDS)
@Warmup(iterations = 5, time = 1)
@Measurement(iterations = 5, time = 1)
@Fork(value = 2, jvmArgsAppend = {"-Xms1g", "-Xmx1g"})
public class CodecBench {
  static final int POSITIONS = 100_000;
  static final Options OPTS = Options.precision(6);
  static final Options SIZE = Options.builder().precision(6).favor(Favor.SIZE).build();

  Encoder enc;
  Decoder dec;

  double[][] shortFlat;
  double[][] longFlat;
  double[][][] shortRows;
  double[][][] longRows;
  Geometry[] buildings;
  Geometry[] multis;
  Geometry[] longGeoms;

  String[] shortStrings;
  String[] longStrings;
  String[] buildingStrings;
  String[] multiStrings;

  byte[][] shortValues;
  byte[][] longValues;
  byte[][] buildingValues;
  byte[][] multiValues;
  String[] pointStrings;
  byte[][] pointValues;

  /** A GPS-like line in [lat, lng] order, flat. */
  static double[] track(SplittableRandom r, int n) {
    double lat = 48 + r.nextDouble() * 4, lng = 2 + r.nextDouble() * 10;
    double vlat = (r.nextDouble() - 0.5) * 2e-4, vlng = (r.nextDouble() - 0.5) * 2e-4;
    double[] out = new double[2 * n];
    for (int i = 0; i < n; i++) {
      out[2 * i] = lat;
      out[2 * i + 1] = lng;
      vlat += (r.nextDouble() - 0.5) * 3e-5;
      vlng += (r.nextDouble() - 0.5) * 3e-5;
      lat += vlat;
      lng += vlng;
    }
    return out;
  }

  /** A rotated rectangle, closed, in GeoJSON order. */
  static Coords building(SplittableRandom r, double x, double y) {
    double a = r.nextDouble() * Math.PI, w = 5e-5 + r.nextDouble() * 2e-4, h = 5e-5 + r.nextDouble() * 2e-4;
    double ux = Math.cos(a) * w, uy = Math.sin(a) * w * 0.66, vx = -Math.sin(a) * h, vy = Math.cos(a) * h * 0.66;
    return Coords.of(new double[][] {{x, y}, {x + ux, y + uy}, {x + ux + vx, y + uy + vy}, {x + vx, y + vy}, {x, y}});
  }

  static double[][] rows(double[] flat) {
    double[][] out = new double[flat.length / 2][];
    for (int i = 0; i < out.length; i++) out[i] = new double[] {flat[2 * i], flat[2 * i + 1]};
    return out;
  }

  @Setup
  public void setup() {
    enc = new Encoder();
    dec = new Decoder();
    SplittableRandom r = new SplittableRandom(1);
    shortFlat = new double[10_000][];
    shortRows = new double[10_000][][];
    for (int i = 0; i < shortFlat.length; i++) {
      shortFlat[i] = track(r, 10);
      shortRows[i] = rows(shortFlat[i]);
    }
    longFlat = new double[100][];
    longRows = new double[100][][];
    longGeoms = new Geometry[100];
    for (int i = 0; i < longFlat.length; i++) {
      longFlat[i] = track(r, 1000);
      longRows[i] = rows(longFlat[i]);
      double[] lngLat = new double[longFlat[i].length];
      for (int j = 0; j < lngLat.length; j += 2) {
        lngLat[j] = longFlat[i][j + 1];
        lngLat[j + 1] = longFlat[i][j];
      }
      longGeoms[i] = LineString.of(Coords.ofFlat(lngLat, 2));
    }
    buildings = new Geometry[20_000];
    for (int i = 0; i < buildings.length; i++) buildings[i] = Polygon.of(building(r, 2.3 + r.nextDouble() * 0.1, 48.8 + r.nextDouble() * 0.1));
    multis = new Geometry[1_000];
    for (int i = 0; i < multis.length; i++) {
      List<Polygon> ps = new ArrayList<>();
      double x = 2.3 + r.nextDouble() * 0.1, y = 48.8 + r.nextDouble() * 0.1;
      for (int k = 0; k < 10; k++) {
        double[] t = track(r, 9);
        double[][] ring = new double[10][];
        for (int j = 0; j < 9; j++) ring[j] = new double[] {x + (t[2 * j + 1] - t[1]), y + (t[2 * j] - t[0])};
        ring[9] = ring[0];
        ps.add(Polygon.of(Coords.of(ring)));
        x += 1e-3;
      }
      multis[i] = MultiPolygon.of(ps);
    }
    shortStrings = new String[shortFlat.length];
    for (int i = 0; i < shortFlat.length; i++) shortStrings[i] = enc.encodeLineFlat(shortFlat[i], 2, OPTS);
    longStrings = new String[longFlat.length];
    for (int i = 0; i < longFlat.length; i++) longStrings[i] = enc.encodeLineFlat(longFlat[i], 2, OPTS);
    buildingStrings = new String[buildings.length];
    for (int i = 0; i < buildings.length; i++) buildingStrings[i] = enc.encode(buildings[i], OPTS);
    multiStrings = new String[multis.length];
    for (int i = 0; i < multis.length; i++) multiStrings[i] = enc.encode(multis[i], OPTS);
    // The values are written by the encoder, not converted from the strings:
    // toBytes decodes, and decoding every set here gave the JIT a profile of
    // all of them before a benchmark of one. Text decoding then measured 3 to
    // 18% slower than in a build whose setup didn't decode.
    shortValues = new byte[shortFlat.length][];
    for (int i = 0; i < shortFlat.length; i++) shortValues[i] = enc.encodeLineFlatBytes(shortFlat[i], 2, OPTS);
    longValues = new byte[longFlat.length][];
    for (int i = 0; i < longFlat.length; i++) longValues[i] = enc.encodeLineFlatBytes(longFlat[i], 2, OPTS);
    buildingValues = new byte[buildings.length][];
    for (int i = 0; i < buildings.length; i++) buildingValues[i] = enc.encodeBytes(buildings[i], OPTS);
    multiValues = new byte[multis.length][];
    for (int i = 0; i < multis.length; i++) multiValues[i] = enc.encodeBytes(multis[i], OPTS);
    pointStrings = new String[POSITIONS];
    pointValues = new byte[POSITIONS][];
    for (int i = 0; i < POSITIONS; i++) {
      Geometry p = Point.of(-180 + r.nextDouble() * 360, -90 + r.nextDouble() * 180);
      pointStrings[i] = enc.encode(p, Options.DEFAULT);
      pointValues[i] = enc.encodeBytes(p, Options.DEFAULT);
    }
  }

  // ------------------------------------------------------------------ decode

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeShortLinesFlat(Blackhole bh) {
    for (String s : shortStrings) bh.consume(dec.decodeLineFlat(s));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeShortLinesArrays(Blackhole bh) {
    for (String s : shortStrings) bh.consume(dec.decodeLine(s));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeLongLinesFlat(Blackhole bh) {
    for (String s : longStrings) bh.consume(dec.decodeLineFlat(s));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeLongLinesGeometry(Blackhole bh) {
    for (String s : longStrings) bh.consume(dec.decode(s));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeBuildings(Blackhole bh) {
    for (String s : buildingStrings) bh.consume(dec.decode(s));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeMultiPolygons(Blackhole bh) {
    for (String s : multiStrings) bh.consume(dec.decode(s));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodePoints(Blackhole bh) {
    for (String s : pointStrings) bh.consume(dec.decode(s));
  }

  // ------------------------------------------------------------------ decode binary values

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeShortLinesFlatBytes(Blackhole bh) {
    for (byte[] v : shortValues) bh.consume(dec.decodeLineFlatBytes(v, null));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeShortLinesArraysBytes(Blackhole bh) {
    for (byte[] v : shortValues) bh.consume(dec.decodeLineBytes(v));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeLongLinesFlatBytes(Blackhole bh) {
    for (byte[] v : longValues) bh.consume(dec.decodeLineFlatBytes(v, null));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeLongLinesGeometryBytes(Blackhole bh) {
    for (byte[] v : longValues) bh.consume(dec.decodeBytes(v));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeBuildingsBytes(Blackhole bh) {
    for (byte[] v : buildingValues) bh.consume(dec.decodeBytes(v));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodeMultiPolygonsBytes(Blackhole bh) {
    for (byte[] v : multiValues) bh.consume(dec.decodeBytes(v));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void decodePointsBytes(Blackhole bh) {
    for (byte[] v : pointValues) bh.consume(dec.decodeBytes(v));
  }

  // ------------------------------------------------------------------ converting between the forms

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void toBytesBuildings(Blackhole bh) {
    for (String s : buildingStrings) bh.consume(dec.toBytes(s, null));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void fromBytesBuildings(Blackhole bh) {
    for (byte[] v : buildingValues) bh.consume(dec.fromBytes(v, 0, v.length, null));
  }

  // ------------------------------------------------------------------ encode

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeShortLinesFlat(Blackhole bh) {
    for (double[] l : shortFlat) bh.consume(enc.encodeLineFlat(l, 2, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeShortLinesArrays(Blackhole bh) {
    for (double[][] l : shortRows) bh.consume(enc.encodeLine(l, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeLongLinesFlat(Blackhole bh) {
    for (double[] l : longFlat) bh.consume(enc.encodeLineFlat(l, 2, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeLongLinesGeometry(Blackhole bh) {
    for (Geometry g : longGeoms) bh.consume(enc.encode(g, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeBuildings(Blackhole bh) {
    for (Geometry g : buildings) bh.consume(enc.encode(g, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeMultiPolygons(Blackhole bh) {
    for (Geometry g : multis) bh.consume(enc.encode(g, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeShortLinesFlatBytes(Blackhole bh) {
    for (double[] l : shortFlat) bh.consume(enc.encodeLineFlatBytes(l, 2, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeBuildingsBytes(Blackhole bh) {
    for (Geometry g : buildings) bh.consume(enc.encodeBytes(g, OPTS));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeBuildingsSizeBytes(Blackhole bh) {
    for (Geometry g : buildings) bh.consume(enc.encodeBytes(g, SIZE));
  }

  // ------------------------------------------------------------------ canonical encoder (Favor.SIZE)

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeShortLinesSize(Blackhole bh) {
    for (double[] l : shortFlat) bh.consume(enc.encodeLineFlat(l, 2, SIZE));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeLongLinesSize(Blackhole bh) {
    for (double[] l : longFlat) bh.consume(enc.encodeLineFlat(l, 2, SIZE));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeBuildingsSize(Blackhole bh) {
    for (Geometry g : buildings) bh.consume(enc.encode(g, SIZE));
  }

  @Benchmark
  @OperationsPerInvocation(POSITIONS)
  public void encodeMultiPolygonsSize(Blackhole bh) {
    for (Geometry g : multis) bh.consume(enc.encode(g, SIZE));
  }

  /** Characters per position for each set, printed once so the sizes go with the times. */
  public static void main(String[] args) {
    CodecBench b = new CodecBench();
    b.setup();
    long[] chars = new long[4];
    for (String s : b.shortStrings) chars[0] += s.length();
    for (String s : b.longStrings) chars[1] += s.length();
    for (String s : b.buildingStrings) chars[2] += s.length();
    for (String s : b.multiStrings) chars[3] += s.length();
    String[] names = {"short", "long", "buildings", "multi"};
    for (int i = 0; i < 4; i++) System.out.printf("%-10s %.2f characters per position%n", names[i], chars[i] / (double) POSITIONS);
    // The same with the canonical encoder.
    long[] size = new long[4];
    for (double[] l : b.shortFlat) size[0] += b.enc.encodeLineFlat(l, 2, SIZE).length();
    for (double[] l : b.longFlat) size[1] += b.enc.encodeLineFlat(l, 2, SIZE).length();
    for (Geometry g : b.buildings) size[2] += b.enc.encode(g, SIZE).length();
    for (Geometry g : b.multis) size[3] += b.enc.encode(g, SIZE).length();
    for (int i = 0; i < 4; i++) System.out.printf("%-10s %.2f characters per position with Favor.SIZE%n", names[i], size[i] / (double) POSITIONS);
    long[] bytes = new long[4];
    for (byte[] v : b.shortValues) bytes[0] += v.length;
    for (byte[] v : b.longValues) bytes[1] += v.length;
    for (byte[] v : b.buildingValues) bytes[2] += v.length;
    for (byte[] v : b.multiValues) bytes[3] += v.length;
    for (int i = 0; i < 4; i++) System.out.printf("%-10s %.2f bytes per position as binary values%n", names[i], bytes[i] / (double) POSITIONS);
    // Each value is the value of its string.
    int wrong = 0;
    String[][] ss = {b.shortStrings, b.longStrings, b.buildingStrings, b.multiStrings, b.pointStrings};
    byte[][][] vs = {b.shortValues, b.longValues, b.buildingValues, b.multiValues, b.pointValues};
    for (int k = 0; k < ss.length; k++) {
      for (int i = 0; i < ss[k].length; i++) if (!java.util.Arrays.equals(vs[k][i], b.dec.toBytes(ss[k][i], null))) wrong++;
    }
    System.out.println("values that aren't their string's: " + wrong);
    // A hash of the strings, to tell whether two builds decode the same strings.
    long h = 0;
    for (String[] set : new String[][] {b.shortStrings, b.longStrings, b.buildingStrings, b.multiStrings}) {
      for (String s : set) h = h * 31 + s.hashCode();
    }
    System.out.println("strings: " + Long.toHexString(h));
    FlatLine f = b.dec.decodeLineFlat(b.longStrings[0]);
    System.out.println("check: " + f.size() + " points in the first long line");
  }
}
