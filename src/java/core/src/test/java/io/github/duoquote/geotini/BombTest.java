package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import org.junit.jupiter.api.Test;

/**
 * Decompression bombs and forged counts (SPEC.md section 15): every count is
 * checked against the rest of the string before anything is allocated, so a
 * short string can't make the decoder allocate much or run long.
 */
class BombTest {
  private static GeotiniException.Code code(String s, boolean line) {
    GeotiniException e = assertThrows(GeotiniException.class, () -> {
      if (line) Geotini.decodeLine(s);
      else Geotini.decode(s);
    });
    return e.code();
  }

  /** Bits written by hand, after a header. */
  private static String bits(int type, java.util.function.Consumer<BitWriter> body) {
    BitWriter w = new BitWriter();
    w.putHeader(type, 5, 0, 0, false, 0, false);
    body.accept(w);
    return w.text(false);
  }

  @Test
  void forgedPointCount() {
    for (int mode = 0; mode < 6; mode++) {
      final int md = mode;
      String s = bits(1, w -> {
        w.putMode(md);
        w.put(1, 0);
        w.putCount(Tables.MAX_COUNT);
        w.put(32, 0);
      });
      long t = System.nanoTime();
      assertEquals(GeotiniException.Code.COUNT_TOO_LARGE, code(s, false), "mode " + mode);
      assertEquals(GeotiniException.Code.COUNT_TOO_LARGE, code(s, true), "mode " + mode);
      assertTrue(System.nanoTime() - t < 500_000_000L, "took too long");
    }
  }

  @Test
  void countWithTooManyZeros() {
    String s = bits(1, w -> {
      w.putMode(0);
      w.put(1, 0);
      w.put(24, 0);
      w.put(30, -1);
    });
    assertEquals(GeotiniException.Code.COUNT_TOO_LARGE, code(s, false));
  }

  @Test
  void forgedContainerCounts() {
    // MultiLineString, MultiPolygon, Polygon rings, GeometryCollection members.
    String mls = bits(4, w -> {
      w.putMode(0);
      w.putCount(1_000_000);
      w.put(32, 0);
    });
    String mpoly = bits(5, w -> {
      w.putMode(0);
      w.putCount(1_000_000);
      w.put(32, 0);
    });
    String rings = bits(2, w -> {
      w.putMode(0);
      w.put(1, 0);
      w.putCount(1_000_000);
      w.put(32, 0);
    });
    String gc = bits(6, w -> {
      w.putCount(Tables.MAX_COUNT);
      w.put(32, 0);
    });
    for (String s : new String[] {mls, mpoly, rings, gc}) assertEquals(GeotiniException.Code.COUNT_TOO_LARGE, code(s, false), s);
  }

  @Test
  void nestingLimit() {
    // 32 nested collections decode; 33 are refused, on both sides.
    Geometry g = Point.of(1, 2);
    for (int i = 0; i < 32; i++) g = GeometryCollection.of(g);
    String s = Geotini.encode(g);
    assertEquals(g.toString(), Geotini.decode(s).toString());
    final Geometry deeper = GeometryCollection.of(g);
    GeotiniException e = assertThrows(GeotiniException.class, () -> Geotini.encode(deeper));
    assertEquals(GeotiniException.Code.TOO_DEEP, e.code());
    String tooDeep = bits(6, w -> {
      for (int i = 0; i < 32; i++) {
        w.putCount(1);
        w.put(3, 6);
      }
      w.putCount(0);
    });
    assertEquals(GeotiniException.Code.TOO_DEEP, code(tooDeep, false));
  }

  @Test
  void atMost24PointsPerCharacter() {
    // A line that stays put: all-zero blocks, the densest the format gets.
    double[][] pts = new double[200_001][];
    for (int i = 0; i < pts.length; i++) pts[i] = new double[] {52.5, 13.4};
    pts[pts.length - 1] = new double[] {52.5, 13.40001};
    for (Favor f : Favor.values()) {
      String s = Geotini.encodeLine(pts, Options.builder().favor(f).build());
      double[][] back = Geotini.decodeLine(s);
      assertEquals(pts.length, back.length);
      assertTrue(back.length <= 24L * s.length(), back.length + " points from " + s.length() + " characters");
    }
  }

  @Test
  void longGarbageIsQuick() {
    StringBuilder b = new StringBuilder();
    Gen g = new Gen(5);
    for (int i = 0; i < 2_000_000; i++) b.append(Tables.ALPHABET.charAt(g.below(64)));
    String s = b.toString();
    long t = System.nanoTime();
    for (int i = 0; i < 20; i++) {
      String cut = "I" + s.substring(i);
      try {
        Geotini.decode(cut);
      } catch (GeotiniException e) {
        // expected for nearly every string
      }
    }
    assertTrue(System.nanoTime() - t < 5_000_000_000L, "20 strings of 2 MB took too long");
  }

  @Test
  void hugeCountWithEnoughBitsStillAllocatesLinearly() {
    // m - 1 <= 4 * bitsLeft passes the bounds rule, and the zeros after it
    // are refused (a Rice parameter in the long form): the array allocated
    // was proportional to the string, not to a forged count.
    String s = bits(1, w -> {
      w.putMode(0);
      w.put(1, 0);
      w.putCount(4000);
      for (int i = 0; i < 1000; i++) w.put(1, 0);
    });
    assertEquals(GeotiniException.Code.NON_CANONICAL, code(s, false));
  }
}
