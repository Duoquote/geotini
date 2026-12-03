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
