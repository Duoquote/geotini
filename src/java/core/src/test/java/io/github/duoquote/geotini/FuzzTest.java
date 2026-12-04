package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assertions.fail;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * A long randomized loop over random, mutated and cut strings, and over
 * hostile encoder input. Decoding must give a geometry or a
 * GeotiniException, never anything else, and the same answer for a string
 * whatever was decoded before it. {@code -Dgeotini.fuzz=N} sets the number
 * of strings (default 300,000).
 */
class FuzzTest {
  private static String outcome(Decoder d, String s, boolean line, DecodeOptions o) {
    try {
      if (line) return "line " + java.util.Arrays.deepToString(d.decodeLine(s, o));
      return d.decode(s, o).toString();
    } catch (GeotiniException e) {
      if (!e.code().isSpecCode()) fail(s + ": " + e.code());
      return e.code().name();
    } catch (Throwable t) {
      throw new AssertionError("decoding " + s + " threw " + t, t);
    }
  }

  @Test
  void decoderOnlyThrowsGeotiniException() {
    int n = Integer.getInteger("geotini.fuzz", 300_000);
    Gen g = new Gen(Long.getLong("geotini.fuzz.seed", 2024L));
    // Seeds: every valid and invalid vector, and strings from the encoder.
    List<String> seeds = new ArrayList<>();
    for (Map<String, Object> c : TestUtil.cases("decode.json")) seeds.add((String) c.get("string"));
    for (Map<String, Object> c : TestUtil.cases("invalid.json")) seeds.add((String) c.get("string"));
    for (int i = 0; i < 300; i++) {
      Options o = g.options();
      try {
        seeds.add(Geotini.encode(g.geometry(o.precision(), g.dim(), 0), o));
      } catch (GeotiniException e) {
        // out of range for the precision
      }
    }
    Decoder reused = new Decoder();
    long accepted = 0, canonical = 0, limited = 0;
    long start = System.nanoTime();
    for (int i = 0; i < n; i++) {
      String s;
      int how = g.below(10);
      if (how < 6) {
        s = g.mutate(seeds.get(g.below(seeds.size())));
      } else if (how < 9) {
        int len = g.below(how == 8 ? 400 : 24);
        StringBuilder b = new StringBuilder(len);
        for (int j = 0; j < len; j++) b.append(Tables.ALPHABET.charAt(g.below(64)));
        s = b.toString();
      } else {
        // Characters outside the alphabet, ASCII and not.
        StringBuilder b = new StringBuilder(seeds.get(g.below(seeds.size())));
        if (b.length() > 0) b.setCharAt(g.below(b.length()), (char) g.below(0x10000));
        s = b.toString();
      }
      boolean line = g.chance(0.3);
      // Mostly the defaults; else a required check and a maxPositions drawn for the string.
      DecodeOptions o = DecodeOptions.DEFAULT;
      if (g.chance(0.25)) {
        o = DecodeOptions.builder().requireChecksum(g.chance(0.2))
            .maxPositions(g.chance(0.5) ? g.below(16) : g.below(4 * s.length() + 2)).build();
      }
      String a = outcome(reused, s, line, o);
      boolean ok = a.startsWith("{") || a.startsWith("line");
      if (ok) accepted++;
      if ("LIMIT_EXCEEDED".equals(a)) limited++;
      // Every 16th string: a fresh decoder must agree with the reused one.
      if ((i & 15) == 0) assertEquals(a, outcome(new Decoder(), s, line, o), s);
      // A decoded geometry's canonical string holds the same geometry, and is its own canonical string.
      if (!line && ok && (i & 3) == 0) {
        String c = Geotini.canonical(s, o);
        TestUtil.sameGeometry(reused.decode(s, o), Geotini.decode(c, DecodeOptions.DEFAULT.toBuilder().maxPositions(DecodeOptions.NO_LIMIT).build()), s);
        assertEquals(c, Geotini.canonical(c), s);
        if (c.equals(s)) canonical++;
      }
      // In a string whose header says no check follows, a refusal other
      // than TRUNCATED and TRAILING_DATA keeps its code with characters
      // appended: the code depends on the string up to where it broke a rule.
      if (!ok && o == DecodeOptions.DEFAULT && !a.equals("TRUNCATED") && !a.equals("TRAILING_DATA") && !a.equals("BAD_CHARACTER")
          && !hasCheck(s)) {
        StringBuilder b = new StringBuilder(s);
        for (int k = 1 + g.below(8); k > 0; k--) b.append(Tables.ALPHABET.charAt(g.below(64)));
        assertEquals(a, outcome(reused, b.toString(), line, o), s + " and " + b);
      }
    }
    double secs = (System.nanoTime() - start) / 1e9;
    System.out.printf("[fuzz] %d strings in %.1f s, %d decoded (%d canonical), %d refused by a limit%n", n, secs, accepted, canonical,
        limited);
  }

  /**
   * Whether the header of s is an extended one whose check field isn't 00:
   * 1110, then 3 bits of type, 4 of precision and 6 of options, the check
   * field being bits 15 and 16.
   */
  private static boolean hasCheck(String s) {
    if (s.length() < 3) return false;
    int c = Tables.B64[s.charAt(0) & 127];
    if (c < 56 || c >= 60) return false;
    return ((Tables.B64[s.charAt(2) & 127] >> 1) & 3) != 0;
  }

  private static String outcome(Decoder d, byte[] v, boolean line, DecodeOptions o) {
    try {
      if (line) return "line " + java.util.Arrays.deepToString(d.decodeLineValue(v, o));
      return d.decodeValue(v, o).toString();
    } catch (GeotiniException e) {
      if (!e.code().isSpecCode() || e.code() == GeotiniException.Code.BAD_CHARACTER) fail(TestUtil.hex(v) + ": " + e.code());
      return e.code().name();
    } catch (Throwable t) {
      throw new AssertionError("decoding " + TestUtil.hex(v) + " threw " + t, t);
    }
  }

  /**
   * Binary values (SPEC.md section 23): random, mutated and cut values. The
   * decoder gives a geometry or a GeotiniException and never
   * BAD_CHARACTER, the same answer whatever was decoded before, and every
   * value it takes converts to a string and back to the same bytes, and
   * that string decodes to the same geometry. {@code -Dgeotini.fuzz=N} sets
   * the number of values too.
   */
  @Test
  void valueDecoderOnlyThrowsGeotiniException() {
    int n = Integer.getInteger("geotini.fuzz", 300_000);
    Gen g = new Gen(Long.getLong("geotini.fuzz.seed", 2024L) ^ 0xb7e5L);
    List<byte[]> seeds = new ArrayList<>();
    for (Map<String, Object> c : TestUtil.cases("decode.json")) seeds.add(TestUtil.unhex((String) c.get("binary")));
    for (Map<String, Object> c : TestUtil.cases("binary-invalid.json")) seeds.add(TestUtil.unhex((String) c.get("binary")));
    for (int i = 0; i < 300; i++) {
      Options o = g.options();
      try {
        seeds.add(Geotini.encodeValue(g.geometry(o.precision(), g.dim(), 0), o));
      } catch (GeotiniException e) {
        // out of range for the precision
      }
    }
    Decoder reused = new Decoder();
    DecodeOptions lifted = DecodeOptions.DEFAULT.toBuilder().maxPositions(DecodeOptions.NO_LIMIT).build();
    long accepted = 0;
    long start = System.nanoTime();
    for (int i = 0; i < n; i++) {
      byte[] v;
      int how = g.below(10);
      if (how < 7) {
        v = seeds.get(g.below(seeds.size())).clone();
        for (int k = 1 + g.below(3); k > 0 && v.length > 0; k--) {
          int at = g.below(v.length);
          switch (g.below(4)) {
            case 0:
              v[at] = (byte) g.below(256);
              break;
            case 1:
              v[at] ^= (byte) (1 << g.below(8));
              break;
            case 2:
              v = java.util.Arrays.copyOf(v, at);
              break;
            default:
              v = java.util.Arrays.copyOf(v, v.length + 1 + g.below(4));
          }
        }
        // Half the values whose header names a check get the check of their new bytes.
        if (v.length >= 3 && (v[0] & 0xF0) == 0xE0 && g.chance(0.5)) {
          int check = (v[1] & 1) << 1 | (v[2] & 0xFF) >>> 7;
          int tail = check == 2 ? 4 : check == 1 ? 2 : 0;
          if (tail > 0 && v.length >= 3 + tail) Tables.putCheckBytes(v, v.length - tail, tail);
        }
      } else {
        v = new byte[g.below(how == 9 ? 300 : 20)];
        for (int j = 0; j < v.length; j++) v[j] = (byte) g.below(256);
      }
      boolean line = g.chance(0.3);
      DecodeOptions o = DecodeOptions.DEFAULT;
      if (g.chance(0.25)) {
        o = DecodeOptions.builder().requireChecksum(g.chance(0.2))
            .maxPositions(g.chance(0.5) ? g.below(16) : g.below(4 * v.length + 2)).build();
      }
      String a = outcome(reused, v, line, o);
      boolean ok = a.startsWith("{") || a.startsWith("line");
      if (ok) accepted++;
      if ((i & 15) == 0) assertEquals(a, outcome(new Decoder(), v, line, o), TestUtil.hex(v));
      if (ok && !line) {
        String s = Geotini.fromValue(v, o);
        assertEquals(TestUtil.hex(v), TestUtil.hex(Geotini.toValue(s, lifted)), s);
        TestUtil.sameGeometry(reused.decodeValue(v, o), Geotini.decode(s, lifted), s);
        if ((i & 3) == 0) {
          byte[] c = Geotini.canonicalValue(v, o);
          assertEquals(TestUtil.hex(c), TestUtil.hex(Geotini.toValue(Geotini.canonical(s, lifted))), s);
        }
      } else if (!ok) {
        if (!line) {
          try {
            Geotini.fromValue(v, o);
            fail("fromValue took " + TestUtil.hex(v));
          } catch (GeotiniException e) {
            assertEquals(a, e.code().name(), TestUtil.hex(v));
          }
        }
        // Bytes appended to a value whose header says no check follows keep
        // a refusal other than TRUNCATED and TRAILING_DATA (SPEC.md section 23.4).
        if (o == DecodeOptions.DEFAULT && !a.equals("TRUNCATED") && !a.equals("TRAILING_DATA") && !(v.length >= 3 && (v[0] & 0xF0) == 0xE0
            && ((v[1] & 1) | (v[2] & 0x80)) != 0)) {
          byte[] longer = java.util.Arrays.copyOf(v, v.length + 1 + g.below(8));
          for (int j = v.length; j < longer.length; j++) longer[j] = (byte) g.below(256);
          assertEquals(a, outcome(reused, longer, line, o), TestUtil.hex(v) + " and " + TestUtil.hex(longer));
        }
      }
    }
    double secs = (System.nanoTime() - start) / 1e9;
    System.out.printf("[fuzz] %d values in %.1f s, %d decoded%n", n, secs, accepted);
  }

  @Test
  void encoderOnlyThrowsGeotiniException() {
    Gen g = new Gen(7);
    double[] odd = {Double.NaN, Double.POSITIVE_INFINITY, Double.NEGATIVE_INFINITY, 1e300, -1e300, Double.MIN_VALUE, -0.0,
      Double.MAX_VALUE, 2147483647.5, -2147483648.5, 1125899906842624.0, 4.6e9, 1e-320};
    for (int i = 0; i < 20000; i++) {
      Options o = g.options();
      int d = g.dim();
      double[][] pts = g.path(1 + g.below(40), o.precision(), d, g.chance(0.2));
      for (int k = g.below(3); k > 0; k--) pts[g.below(pts.length)][g.below(d)] = odd[g.below(odd.length)];
      try {
        String s = g.chance(0.5) ? Geotini.encode(LineString.of(pts), o) : Geotini.encodeLine(pts, o);
        Geotini.decode(s);
      } catch (GeotiniException e) {
        GeotiniException.Code c = e.code();
        assertTrue(c == GeotiniException.Code.INVALID_COORDINATE || c == GeotiniException.Code.COORDINATE_TOO_LARGE, c.name());
      } catch (Throwable t) {
        throw new AssertionError("encoding threw " + t, t);
      }
    }
  }
}
