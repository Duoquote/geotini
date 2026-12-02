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

  /** Bits of a string of a given length, every count the largest the bounds rule lets through. */
  private static final class Forge {
    final int total;
    final StringBuilder bits = new StringBuilder();

    Forge(int chars) {
      total = 6 * chars;
    }

    static String eg3(long n) {
      String b = Long.toBinaryString(n + 8);
      StringBuilder z = new StringBuilder();
      for (int i = 4; i < b.length(); i++) z.append('0');
      return z.append(b).toString();
    }

    Forge put(String s) {
      bits.append(s.replace(" ", ""));
      return this;
    }

    long left(String c) {
      return total - bits.length() - c.length();
    }

    /** The largest container count with per bits left per part; 4 is the bounds rule. */
    Forge container(int per) {
      long n = total / 4;
      while (n > left(eg3(n)) / per) n = left(eg3(n)) / per;
      return put(eg3(n));
    }

    Forge container() {
      return container(4);
    }

    /** The largest point count with pct points per 100 bits left; 400 is the bounds rule. */
    Forge points(int pct) {
      long n = 4L * total;
      while (n > pct * left(eg3(n)) / 100 + 1) n = pct * left(eg3(n)) / 100 + 1;
      return put(eg3(n));
    }

    Forge path(boolean split) {
      return points(split ? 100 : 400);
    }

    Forge collections() {
      put("10100").container();
      for (int i = 0; i < 31; i++) put("110").container();
      return this;
    }

    String text() {
      while (bits.length() < total) bits.append('1');
      String a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      char[] out = new char[total / 6];
      for (int i = 0; i < out.length; i++) out[i] = a.charAt(Integer.parseInt(bits.substring(6 * i, 6 * i + 6), 2));
      return new String(out);
    }
  }

  /** Bytes this thread has allocated, or -1 where the JVM doesn't count them. */
  private static long allocated() {
    try {
      Class<?> c = Class.forName("com.sun.management.ThreadMXBean");
      Object bean = java.lang.management.ManagementFactory.getThreadMXBean();
      if (!c.isInstance(bean)) return -1;
      @SuppressWarnings("deprecation")
      long id = Thread.currentThread().getId();
      return (Long) c.getMethod("getThreadAllocatedBytes", long.class).invoke(bean, id);
    } catch (ReflectiveOperationException | RuntimeException e) {
      return -1;
    }
  }

  @Test
  void countsWithNothingBehindThemAllocateLittle() {
    // A string can pass the bounds rule at every level at once: 32 nested
    // collections of 1.5 million members each fit in a megabyte, and so does
    // a path of 24 million points. With arrays sized from the counts, a
    // megabyte took 385 MB for one path and 589 MB for the collections with
    // a MultiPolygon inside.
    // After a path's count: a p5 first position of zero bits, then a block
    // parameter in the long form the short one could write.
    String fail = "0000000000000000000000000000000000000000000000000 00000000 00011";
    GeotiniException.Code nc = GeotiniException.Code.NON_CANONICAL;
    for (int chars : new int[] {10_000, 100_000, 1_000_000}) {
      Object[][] cases = {
        {"path", new Forge(chars).put("0010 00 0").path(false).put(fail), nc},
        {"split path", new Forge(chars).put("0010 10 0").path(true).put(fail), nc},
        {"wide path with Z", new Forge(chars).put("1110 001 0101 101000 0101 0 00 0").path(false)
            .put("000000000000000000 00000000 000011"), nc},
        {"MultiLineString", new Forge(chars).put("10010 00").container().put("0").path(false).put(fail), nc},
        {"MultiPolygon", new Forge(chars).put("0110 00").container().put("0").container().path(false).put(fail), nc},
        // Just under the most the decoder sizes exactly: one part per 32 bits
        // left, one point per 2 bits left.
        {"MultiPolygon at the exact-size limits", new Forge(chars).put("0110 00").container(33).put("0").container()
            .points(49).put(fail), nc},
        {"32 collections", new Forge(chars).collections().put("111"), GeotiniException.Code.UNSUPPORTED_VERSION},
        {"32 collections, MultiPolygon", new Forge(chars).collections().put("101 00").container().put("0")
            .container().path(false).put(fail), nc},
      };
      for (Object[] c : cases) {
        String name = (String) c[0];
        String s = ((Forge) c[1]).text();
        for (boolean line : name.contains("path") ? new boolean[] {false, true} : new boolean[] {false}) {
          long a = allocated();
          long t = System.nanoTime();
          GeotiniException.Code got = code(s, line);
          long took = System.nanoTime() - t;
          long b = allocated();
          assertEquals(c[2], got, name + " (" + chars + ")");
          // The decoder's copy of the string and the first part of a path
          // and of each count: a few megabytes. At the exact-size limits, 16
          // bytes a point for half a point a bit.
          if (a >= 0 && b >= 0) {
            long limit = 2L * chars + (4 << 20) + (name.contains("limits") ? 52L * chars : 0);
            assertTrue(b - a < limit, name + " (" + chars + "): " + (b - a) + " bytes allocated");
          }
          assertTrue(took < 500_000_000L, name + " (" + chars + "): " + took / 1e6 + " ms");
        }
      }
    }
  }
}
