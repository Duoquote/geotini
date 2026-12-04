package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.github.duoquote.geotini.GeotiniException.Code;
import org.junit.jupiter.api.Test;

/**
 * Decompression bombs and forged counts (SPEC.md sections 14 and 15): every
 * count is checked against the rest of the string, and against
 * maxPositions, before anything is allocated from it, so a short string
 * can't make the decoder allocate much or run long.
 */
class BombTest {
  /** No limits: what the bounds rule and the allocation rule hold alone. */
  private static final DecodeOptions LIFTED =
      DecodeOptions.builder().maxLength(DecodeOptions.NO_LIMIT).maxPositions(DecodeOptions.NO_LIMIT).build();

  private static Code code(String s, boolean line, DecodeOptions o) {
    GeotiniException e = assertThrows(GeotiniException.class, () -> {
      if (line) Geotini.decodeLine(s, o);
      else Geotini.decode(s, o);
    });
    return e.code();
  }

  private static Code code(String s, boolean line) {
    return code(s, line, DecodeOptions.DEFAULT);
  }

  /** Bits written by hand, after a header. */
  private static String bits(int type, java.util.function.Consumer<BitWriter> body) {
    BitWriter w = new BitWriter();
    w.putHeader(type, 5, 0, 0, false, 0, false);
    body.accept(w);
    return w.text(Checksum.NONE);
  }

  @Test
  void forgedPointCount() {
    // A count the rest of the string can't hold is a string cut short.
    for (int mode = 0; mode < 6; mode++) {
      final int md = mode;
      String s = bits(1, w -> {
        w.putMode(md);
        w.put(1, 0);
        w.putCount(Tables.MAX_COUNT);
        w.put(32, 0);
      });
      long t = System.nanoTime();
      assertEquals(Code.TRUNCATED, code(s, false), "mode " + mode);
      assertEquals(Code.TRUNCATED, code(s, true), "mode " + mode);
      assertEquals(Code.TRUNCATED, code(s, false, LIFTED), "mode " + mode);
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
    assertEquals(Code.COUNT_TOO_LARGE, code(s, false));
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
    for (String s : new String[] {mls, mpoly, rings, gc}) assertEquals(Code.TRUNCATED, code(s, false), s);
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
    assertEquals(Code.TOO_DEEP, e.code());
    String tooDeep = bits(6, w -> {
      for (int i = 0; i < 32; i++) {
        w.putCount(1);
        w.put(3, 6);
      }
      w.putCount(0);
    });
    assertEquals(Code.TOO_DEEP, code(tooDeep, false));
    // A collection counts before its depth is judged: the 33rd is TOO_DEEP
    // only if the limit allows 33 (SPEC.md section 14).
    assertEquals(Code.TOO_DEEP, code(tooDeep, false, DecodeOptions.builder().maxPositions(33).build()));
    assertEquals(Code.LIMIT_EXCEEDED, code(tooDeep, false, DecodeOptions.builder().maxPositions(32).build()));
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

  /** The same as a binary value: 32 positions per byte at most (SPEC.md section 23.4). */
  @Test
  void atMost32PointsPerByte() {
    double[][] pts = new double[200_001][];
    for (int i = 0; i < pts.length; i++) pts[i] = new double[] {52.5, 13.4};
    pts[pts.length - 1] = new double[] {52.5, 13.40001};
    for (Favor f : Favor.values()) {
      byte[] v = Geotini.encodeLineValue(pts, Options.builder().favor(f).build());
      double[][] back = Geotini.decodeLineValue(v, LIFTED);
      assertEquals(pts.length, back.length);
      assertTrue(back.length <= 32L * v.length, back.length + " points from " + v.length + " bytes");
    }
  }

  /** Forged counts in binary values: the bounds rule counts the bits of the value. */
  @Test
  void forgedCountsInValues() {
    for (int type : new int[] {1, 2, 4, 5, 6}) {
      final int t = type;
      BitWriter w = new BitWriter();
      w.putHeader(t, 5, 0, 0, false, 0, false);
      if (t != 6) w.putMode(0);
      if (t == 1 || t == 2) w.put(1, 0);
      w.putCount(t == 6 || t == 1 ? Tables.MAX_COUNT : 1_000_000);
      w.put(32, 0);
      byte[] v = w.bytes(Checksum.NONE);
      long start = System.nanoTime();
      for (DecodeOptions o : new DecodeOptions[] {DecodeOptions.DEFAULT, LIFTED}) {
        GeotiniException e = assertThrows(GeotiniException.class, () -> Geotini.decodeValue(v, o));
        assertEquals(Code.TRUNCATED, e.code(), "type " + t);
        e = assertThrows(GeotiniException.class, () -> Geotini.fromValue(v, o));
        assertEquals(Code.TRUNCATED, e.code(), "type " + t);
      }
      assertTrue(System.nanoTime() - start < 500_000_000L, "took too long");
    }
  }

  @Test
  void longGarbageBytesIsQuick() {
    Gen g = new Gen(6);
    byte[] b = new byte[2_000_001];
    for (int i = 1; i < b.length; i++) b[i] = (byte) g.below(256);
    b[0] = 0x20; // a LineString at precision 5
    long t = System.nanoTime();
    for (int i = 0; i < 20; i++) {
      b[i] = 0x20;
      for (DecodeOptions o : new DecodeOptions[] {DecodeOptions.DEFAULT, LIFTED}) {
        try {
          Geotini.decodeValue(b, i, b.length - i, o);
        } catch (GeotiniException e) {
          // expected for nearly every value
        }
      }
    }
    assertTrue(System.nanoTime() - t < 5_000_000_000L, "40 values of 2 MB took too long");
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
      for (DecodeOptions o : new DecodeOptions[] {DecodeOptions.DEFAULT, LIFTED}) {
        try {
          Geotini.decode(cut, o);
        } catch (GeotiniException e) {
          // expected for nearly every string
        }
      }
    }
    assertTrue(System.nanoTime() - t < 5_000_000_000L, "40 strings of 2 MB took too long");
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
    assertEquals(Code.NON_CANONICAL, code(s, false));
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

    /** The largest point count m with v * m <= bitsLeft, plus extra. */
    Forge sized(int v, int extra) {
      long n = total;
      while (n > left(eg3(n)) / v) n = left(eg3(n)) / v;
      // A shorter count leaves more bits, so the largest may be a little higher.
      while (n + 1 <= left(eg3(n + 1)) / v) n++;
      return put(eg3(n + extra));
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

  // After a path's count: a p5 first position of zero bits, then a block
  // parameter in the long form the short one could write.
  private static final String FAIL = "0000000000000000000000000000000000000000000000000 00000000 00011";
  // The same with a Z and an M of length 0 after the position.
  private static final String FAIL_Z = "0000000000000000000000000000000000000000000000000 000000 00000000 00011";
  private static final String FAIL_ZM = "0000000000000000000000000000000000000000000000000 000000 000000 00000000 00011";
  // Headers of a LineString at precision 5, mode 0, open: 2D, with Z, with Z and M.
  private static final String LINE = "0010 00 0";
  private static final String LINE_Z = "1110 001 0101 001000 0101 0 00 0";
  private static final String LINE_ZM = "1110 001 0101 001100 0101 0 0101 0 00 0";

  @Test
  void countsWithNothingBehindThemAllocateLittle() {
    // A string can pass the bounds rule at every level at once: 32 nested
    // collections of 1.5 million members each fit in a megabyte, and so does
    // a path of 24 million points. With arrays sized from the counts, a
    // megabyte took 385 MB for one path and 589 MB for the collections with
    // a MultiPolygon inside. These run with the limits lifted, so the
    // allocation rule holds them alone.
    Code nc = Code.NON_CANONICAL;
    for (int chars : new int[] {10_000, 100_000, 1_000_000}) {
      Object[][] cases = {
        {"path", new Forge(chars).put(LINE).path(false).put(FAIL), nc},
        {"split path", new Forge(chars).put("0010 10 0").path(true).put(FAIL), nc},
        {"wide path with Z", new Forge(chars).put("1110 001 0101 101000 0101 0 00 0").path(false)
            .put("000000000000000000 00000000 000011"), nc},
        {"path with Z and M", new Forge(chars).put(LINE_ZM).path(false).put(FAIL_ZM), nc},
        {"MultiLineString", new Forge(chars).put("10010 00").container().put("0").path(false).put(FAIL), nc},
        {"MultiPolygon", new Forge(chars).put("0110 00").container().put("0").container().path(false).put(FAIL), nc},
        // Just under the most the decoder sizes exactly: one part per 32 bits
        // left, one value per bit left.
        {"MultiPolygon at the exact-size limits", new Forge(chars).put("0110 00").container(33).put("0").container()
            .points(49).put(FAIL), nc},
        {"32 collections", new Forge(chars).collections().put("111"), Code.UNSUPPORTED_VERSION},
        {"32 collections, MultiPolygon", new Forge(chars).collections().put("101 00").container().put("0")
            .container().path(false).put(FAIL), nc},
      };
      for (Object[] c : cases) {
        String name = (String) c[0];
        String s = ((Forge) c[1]).text();
        for (boolean line : name.contains("path") ? new boolean[] {false, true} : new boolean[] {false}) {
          long a = allocated();
          long t = System.nanoTime();
          Code got = code(s, line, LIFTED);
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
          // With the default limits, a count past 2^20 positions is refused
          // where it's read, with less still allocated.
          if (chars == 1_000_000) {
            Code want = name.equals("32 collections") ? Code.UNSUPPORTED_VERSION : Code.LIMIT_EXCEEDED;
            a = allocated();
            assertEquals(want, code(s, line), name + " at the default limits");
            b = allocated();
            if (a >= 0 && b >= 0) assertTrue(b - a < 2L * chars + (1 << 20), name + ": " + (b - a) + " bytes at the default limits");
          }
        }
      }
    }
  }

  /**
   * The allocation rule of SPEC.md section 15 by values per position: a path
   * is sized exactly when v * m fits the bits left (v = 2, 3 with Z, 4 with Z
   * and M), and to at most 65,536 positions when it doesn't. Before, it was
   * 2m for every v, and a path with Z and M was sized at twice what the bits
   * could back.
   */
  @Test
  void pathsAreSizedByValuesPerBit() {
    int chars = 200_000;
    String[] headers = {LINE, LINE_Z, LINE_ZM};
    String[] fails = {FAIL, FAIL_Z, FAIL_ZM};
    for (int v = 2; v <= 4; v++) {
      for (int extra : new int[] {0, 1}) {
        Forge f = new Forge(chars).put(headers[v - 2]).sized(v, extra).put(fails[v - 2]);
        String s = f.text();
        long m = (long) 6 * chars / v;
        long a = allocated();
        assertEquals(Code.NON_CANONICAL, code(s, false, LIFTED), "v " + v + " extra " + extra);
        long b = allocated();
        if (a < 0 || b < 0) continue;
        long exact = 8L * v * (m - 200);
        long reserve = 8L * v * 65_536 + 3L * chars + (1 << 20);
        if (extra == 0) assertTrue(b - a > exact, "v " + v + ": " + (b - a) + " bytes, a path of about " + m + " positions sized exactly");
        else assertTrue(b - a < reserve, "v " + v + ": " + (b - a) + " bytes past v * m = bitsLeft");
      }
    }
  }
}
