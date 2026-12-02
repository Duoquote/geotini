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
  private static String outcome(Decoder d, String s, boolean line) {
    try {
      if (line) return "line " + java.util.Arrays.deepToString(d.decodeLine(s));
      return d.decode(s).toString();
    } catch (GeotiniException e) {
      if (!e.code().isSpecCode() && e.code() != GeotiniException.Code.INPUT_TOO_LONG) fail(s + ": " + e.code());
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
    long accepted = 0;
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
      String a = outcome(reused, s, line);
      if (a.startsWith("{") || a.startsWith("line")) accepted++;
      // Every 16th string: a fresh decoder must agree with the reused one.
      if ((i & 15) == 0) assertEquals(a, outcome(new Decoder(), s, line), s);
      // A decoded geometry re-encodes and decodes to itself at its precision.
      if (!line && a.startsWith("{") && (i & 7) == 0) {
        Geometry geo = reused.decode(s);
        int p = precisionOf(s);
        if (p >= 0 && !hasZ(geo)) TestUtil.sameGeometry(geo, Geotini.decode(Geotini.encode(geo, Options.precision(p))), s);
      }
    }
    double secs = (System.nanoTime() - start) / 1e9;
    System.out.printf("[fuzz] %d strings in %.1f s, %d decoded%n", n, secs, accepted);
  }

  /** The precision in a string's header, or -1 if it can't be read. */
  private static int precisionOf(String s) {
    int c = Tables.B64[s.charAt(0)];
    if (c < 32) return 5 + ((c >> 2) & 1);
    if (c < 48) return ((c >> 2) & 3) == 3 ? 7 : 5 + ((c >> 1) & 1);
    if (c < 56) return 7;
    if (c < 60 && s.length() > 2) {
      int bits = (c << 12) | (Tables.B64[s.charAt(1)] << 6) | Tables.B64[s.charAt(2)];
      return (bits >> 7) & 15;
    }
    return -1;
  }

  private static boolean hasZ(Geometry g) {
    switch (g.type()) {
      case POINT:
        return ((Point) g).dimension() > 2;
      case LINE_STRING:
        return ((LineString) g).coordinates().dimension() > 2;
      case MULTI_POINT:
        return ((MultiPoint) g).coordinates().dimension() > 2;
      case MULTI_LINE_STRING:
        for (Coords c : ((MultiLineString) g).lines()) if (c.dimension() > 2) return true;
        return false;
      case POLYGON:
        for (Coords c : ((Polygon) g).rings()) if (c.dimension() > 2) return true;
        return false;
      case MULTI_POLYGON:
        for (Polygon p : ((MultiPolygon) g).polygons()) if (hasZ(p)) return true;
        return false;
      default:
        for (Geometry m : ((GeometryCollection) g).geometries()) if (hasZ(m)) return true;
        return false;
    }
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
