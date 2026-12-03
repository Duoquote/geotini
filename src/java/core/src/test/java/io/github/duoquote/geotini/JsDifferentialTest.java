package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

/**
 * Agreement with the JavaScript implementation in src/js on random input,
 * beyond the fixed vectors:
 *
 * <ul>
 *   <li>the canonical encoder (favor "size") writes the same strings byte for
 *       byte, and the default and "speed" encoders write valid strings of the
 *       same geometry;
 *   <li>the decoder gives the same doubles and the same error codes as both
 *       JavaScript decoders, on valid and damaged strings, with random
 *       decoder options (a required check, maxLength, maxPositions);
 *   <li>canonical() gives the same string, at the string's own settings and
 *       at a random target.
 * </ul>
 *
 * <p>Needs {@code node} on the PATH, and is skipped without it.
 * {@code -Dgeotini.js.cases=N} sets the number of random cases (default
 * 3,000) and {@code -Dgeotini.js.seed=S} the seed.
 */
class JsDifferentialTest {
  private static boolean node;

  @BeforeAll
  static void findNode() {
    try {
      Process p = new ProcessBuilder("node", "--version").redirectErrorStream(true).start();
      node = p.waitFor(30, TimeUnit.SECONDS) && p.exitValue() == 0;
    } catch (IOException | InterruptedException e) {
      node = false;
    }
  }

  private static int cases() {
    return Integer.getInteger("geotini.js.cases", 3000);
  }

  private static long seed() {
    return Long.getLong("geotini.js.seed", 1L);
  }

  private static Object runNode(String script, String json, String tag) throws Exception {
    Path dir = Files.createTempDirectory("geotini-js");
    try {
      Path in = dir.resolve(tag + "_in.json"), out = dir.resolve(tag + "_out.json");
      Files.write(in, json.getBytes(StandardCharsets.UTF_8));
      File scripts = new File("src/test/js");
      Process p = new ProcessBuilder("node", new File(scripts, script).getAbsolutePath(),
              TestUtil.jsSource().toAbsolutePath().toString(), in.toString(), out.toString())
          .inheritIO()
          .start();
      assertTrue(p.waitFor(20, TimeUnit.MINUTES), "node timed out");
      assertTrue(p.exitValue() == 0, "node " + script + " failed");
      return Json.parse(new String(Files.readAllBytes(out), StandardCharsets.UTF_8));
    } finally {
      for (File f : dir.toFile().listFiles()) f.delete();
      dir.toFile().delete();
    }
  }

  /**
   * Runs a script on JSON items in batches, so no file gets near Node's
   * limit on string length (about 512 MB), and returns the results in order.
   */
  private static List<Object> runBatched(String script, List<String> items, String tag) throws Exception {
    List<Object> out = new ArrayList<>(items.size());
    int batch = 5000;
    for (int from = 0; from < items.size(); from += batch) {
      int to = Math.min(items.size(), from + batch);
      StringBuilder sb = new StringBuilder("[");
      for (int i = from; i < to; i++) {
        if (i > from) sb.append(',');
        sb.append(items.get(i));
      }
      sb.append(']');
      out.addAll((List<?>) runNode(script, sb.toString(), tag + "_" + from));
    }
    return out;
  }

  private static void options(StringBuilder sb, Options o) {
    sb.append("{\"precision\":").append(o.precision())
        .append(",\"zPrecision\":").append(o.zPrecision())
        .append(",\"mPrecision\":").append(o.mPrecision());
    if (o.checksum() == Checksum.FULL) sb.append(",\"checksum\":true");
    if (o.checksum() == Checksum.SHORT) sb.append(",\"checksum\":\"short\"");
    if (o.favor() == Favor.SIZE) sb.append(",\"favor\":\"size\"");
    if (o.favor() == Favor.SPEED) sb.append(",\"favor\":\"speed\"");
    sb.append('}');
  }

  private static final class Case {
    final Geometry geometry; // or
    final double[][] line; // [lat, lng, ...]
    final Options options;

    Case(Geometry g, double[][] line, Options o) {
      this.geometry = g;
      this.line = line;
      this.options = o;
    }

    Case with(Favor f) {
      return new Case(geometry, line, options.toBuilder().favor(f).build());
    }

    String encode(Encoder e) {
      return geometry != null ? e.encode(geometry, options) : e.encodeLine(line, options);
    }

    void json(StringBuilder sb) {
      sb.append("{\"kind\":\"").append(geometry != null ? "geometry" : "line").append("\",\"input\":");
      if (geometry != null) {
        GeoJson.write(sb, geometry);
      } else {
        sb.append('[');
        for (int i = 0; i < line.length; i++) {
          if (i > 0) sb.append(',');
          sb.append('[');
          for (int j = 0; j < line[i].length; j++) {
            if (j > 0) sb.append(',');
            GeoJson.number(sb, line[i][j]);
          }
          sb.append(']');
        }
        sb.append(']');
      }
      sb.append(",\"options\":");
      options(sb, options);
      sb.append('}');
    }
  }

  /** [lng, lat, ...] to [lat, lng, ...]. */
  private static double[][] swap(double[][] pts) {
    double[][] out = new double[pts.length][];
    for (int i = 0; i < pts.length; i++) {
      out[i] = pts[i].clone();
      out[i][0] = pts[i][1];
      out[i][1] = pts[i][0];
    }
    return out;
  }

  private static List<Case> random(Gen g, int n) {
    List<Case> out = new ArrayList<>();
    for (int i = 0; i < n; i++) {
      Options o = g.options();
      int dim = g.dim();
      if (g.chance(0.45)) {
        double[][] pts = g.path(g.length(), o.precision(), dim, g.chance(0.15));
        out.add(new Case(null, swap(pts), o));
      } else {
        out.add(new Case(g.geometry(o.precision(), dim, 0), null, o));
      }
    }
    return out;
  }

  private static List<Options> all(int p) {
    List<Options> out = new ArrayList<>();
    for (Checksum cs : Checksum.values()) out.add(Options.builder().precision(p).favor(Favor.SIZE).checksum(cs).build());
    return out;
  }

  /** Inputs aimed at rare branches. */
  private static List<Case> edges() {
    List<Case> out = new ArrayList<>();
    // A straight line with one reversal of more than 2^29 units, which
    // slope-fold writes as the large positive step that wraps to it.
    for (int len : new int[] {40, 120, 200, 400}) {
      for (int at : new int[] {5, 30, len / 2, len - 3}) {
        double[][] pts = new double[len][];
        double x = 10, y = 50;
        for (int i = 0; i < len; i++) {
          pts[i] = new double[] {x, y};
          if (i == at) {
            y -= 100;
          } else {
            x += 0.0000371;
            y += 0.0000100;
          }
        }
        for (Options o : all(7)) {
          out.add(new Case(LineString.of(pts), null, o));
          out.add(new Case(null, swap(pts), o));
          out.add(new Case(MultiLineString.of(Coords.of(pts)), null, o));
        }
      }
    }
    // Rings far off the globe at precision 0, both sides of 754,974,720,
    // where the ortho scale's quotient passes 2^31, and of 2^31 itself.
    for (double lat : new double[] {7.0e8, 7.6e8, 1.0e9, 1.9e9, 2.1e9, 2.2e9, 5e12}) {
      Polygon a = ring(0, 0, 10, 10);
      Polygon b = ring(5, lat, 300, 200);
      Polygon c = Polygon.of(Coords.of(new double[][] {
        {-40, -lat}, {10, -lat}, {10, -lat + 20}, {-10, -lat + 20}, {-10, -lat + 40}, {-40, -lat + 40}, {-40, -lat}
      }));
      for (Options o : all(0)) out.add(new Case(MultiPolygon.of(a, b, c), null, o));
    }
    // Lengths around the short-path and streaming limits.
    Gen g = new Gen(99);
    for (int len : new int[] {1, 2, 3, 4, 5, 16, 17, 18, 19, 20, 63, 64, 65, 66, 67}) {
      for (boolean closed : new boolean[] {false, true}) {
        for (int p = 5; p <= 7; p++) {
          double[][] pts = g.path(len, p, 2, closed);
          for (Options o : all(p)) {
            out.add(new Case(null, swap(pts), o));
            out.add(new Case(LineString.of(pts), null, o));
            if (closed && len >= 4) out.add(new Case(Polygon.of(Coords.of(pts)), null, o));
          }
        }
      }
    }
    // Points on the edges of the globe and of 32 bits, and half-way values.
    double[][] pts = {{180, 90}, {-180, -90}, {180.00001, 0}, {0, 90.000001}, {214.7483647, 0}, {-214.7483648, 0},
      {1e3, 1e3}, {48.05, 48.05}, {-0.0, -0.0}};
    for (double[] p : pts) {
      for (int prec = 0; prec < 16; prec++) {
        out.add(new Case(Point.of(p[0], p[1]), null, Options.builder().precision(prec).favor(Favor.SIZE).build()));
      }
    }
    return out;
  }

  private static Polygon ring(double x0, double y0, double w, double h) {
    return Polygon.of(Coords.of(new double[][] {{x0, y0}, {x0 + w, y0}, {x0 + w, y0 + h}, {x0, y0 + h}, {x0, y0}}));
  }

  /**
   * favor "size" byte for byte. The default and "speed" encoders aren't
   * normative: their strings must hold the same geometry as the canonical
   * one, and how many are also JavaScript's strings is only printed.
   */
  @Test
  void encodersWriteTheSameStrings() throws Exception {
    assumeTrue(node, "node is not on the PATH");
    List<Case> cases = edges();
    for (Case c : random(new Gen(seed()), cases())) {
      cases.add(c.with(Favor.SIZE));
      cases.add(c.with(c.options.favor() == Favor.SIZE ? Favor.DEFAULT : c.options.favor()));
    }
    List<String> items = new ArrayList<>(cases.size());
    for (Case c : cases) {
      StringBuilder sb = new StringBuilder();
      c.json(sb);
      items.add(sb.toString());
    }
    List<?> want = runBatched("encode.mjs", items, "enc" + seed());
    Encoder enc = new Encoder();
    List<String> failures = new ArrayList<>();
    int refused = 0, informative = 0, sameAsJs = 0;
    for (int i = 0; i < cases.size(); i++) {
      Case c = cases.get(i);
      Object w = want.get(i);
      String got;
      try {
        got = c.encode(enc);
      } catch (GeotiniException e) {
        got = null;
      }
      if (got == null || w instanceof Map) {
        if (got == null && w instanceof Map) refused++;
        else failures.add("case " + i + ": java " + got + ", js " + w);
        continue;
      }
      if (c.options.favor() == Favor.SIZE) {
        if (!got.equals(w)) {
          StringBuilder d = new StringBuilder();
          c.json(d);
          String in = d.length() > 2000 ? d.substring(0, 2000) + "..." : d.toString();
          failures.add("case " + i + ": java " + got + ", js " + w + "\n  " + in);
        }
      } else {
        informative++;
        if (got.equals(w)) sameAsJs++;
        String size = c.with(Favor.SIZE).encode(enc);
        if (!size.equals(Geotini.canonical(got))) failures.add("case " + i + ": " + got + " isn't the geometry of " + size);
      }
    }
    System.out.println("[js] " + cases.size() + " encode cases, " + refused + " refused by both, " + failures.size() + " differ; "
        + sameAsJs + " of " + informative + " default and speed strings are JavaScript's");
    assertTrue(failures.isEmpty(), failures.size() + " of " + cases.size() + " differ:\n"
        + String.join("\n", failures.subList(0, Math.min(5, failures.size()))));
  }

  /** Random decoder options: often none, else a required check and limits near what the string holds. */
  private static String decodeOptions(Gen g, String s) {
    if (g.chance(0.5)) return null;
    StringBuilder sb = new StringBuilder("{");
    if (g.chance(0.3)) sb.append("\"checksum\":").append(g.chance(0.5) ? "true" : "\"short\"");
    if (g.chance(0.3)) {
      if (sb.length() > 1) sb.append(',');
      sb.append("\"maxLength\":").append(Math.max(0, s.length() - 2 + g.below(5)));
    }
    if (g.chance(0.7)) {
      if (sb.length() > 1) sb.append(',');
      int n = g.chance(0.5) ? g.below(12) : g.below(Math.max(1, 4 * s.length()));
      sb.append("\"maxPositions\":").append(n);
    }
    return sb.append('}').toString();
  }

  private static DecodeOptions parse(String json) {
    if (json == null) return null;
    @SuppressWarnings("unchecked")
    Map<String, Object> m = (Map<String, Object>) Json.parse(json);
    return TestUtil.decodeOptions(m);
  }

  /** What a call gave: the code of a refusal, ENCODER for an encoder's own error, or null. */
  private static String codeOf(Object o) {
    return o instanceof Map && ((Map<?, ?>) o).containsKey("code") ? String.valueOf(((Map<?, ?>) o).get("code")) : null;
  }

  @Test
  void decoderAndCanonicalAgreeWithJavaScript() throws Exception {
    assumeTrue(node, "node is not on the PATH");
    Gen g = new Gen(seed() ^ 0x5eedL);
    Encoder enc = new Encoder();
    List<String> kinds = new ArrayList<>(), strings = new ArrayList<>(), opts = new ArrayList<>();
    List<Options> targets = new ArrayList<>();
    for (Case c : random(g, cases() / 2)) {
      String s;
      try {
        s = c.encode(enc);
      } catch (GeotiniException e) {
        continue;
      }
      String kind = c.geometry != null ? "geometry" : "line";
      for (int k = 0; k < 5; k++) {
        // The string itself, three damaged copies, and one through the other entry point.
        kinds.add(k == 4 ? (kind.equals("line") ? "geometry" : "line") : kind);
        String str = k == 0 ? s : g.mutate(s);
        strings.add(str);
        opts.add(decodeOptions(g, str));
        targets.add(g.chance(0.3) ? g.options().toBuilder().favor(Favor.SIZE).build() : null);
      }
    }
    List<String> items = new ArrayList<>(strings.size());
    for (int i = 0; i < strings.size(); i++) {
      StringBuilder sb = new StringBuilder("{\"kind\":\"").append(kinds.get(i)).append("\",\"string\":\"").append(strings.get(i)).append('"');
      if (opts.get(i) != null) sb.append(",\"options\":").append(opts.get(i));
      if (targets.get(i) != null) {
        sb.append(",\"to\":");
        options(sb, targets.get(i));
      }
      items.add(sb.append('}').toString());
    }
    List<?> want = runBatched("decode.mjs", items, "dec" + seed());
    Decoder dec = new Decoder();
    List<String> failures = new ArrayList<>();
    int refused = 0, limits = 0, jsSplit = 0, canons = 0;
    for (int i = 0; i < strings.size(); i++) {
      String kind = kinds.get(i), s = strings.get(i);
      DecodeOptions o = parse(opts.get(i));
      Options to = targets.get(i);
      Map<?, ?> w = (Map<?, ?>) want.get(i);
      Object ref = w.get("ref");
      if (!String.valueOf(ref).equals(String.valueOf(w.get("fast")))
          || !String.valueOf(w.get("canonRef")).equals(String.valueOf(w.get("canonFast")))) {
        if (jsSplit++ < 3) {
          System.out.println("[js] reference and fast JavaScript codecs differ on " + items.get(i) + ": " + abbreviate(w));
        }
      }
      String wantCode = codeOf(ref);
      if (wantCode != null) refused++;
      if ("LIMIT_EXCEEDED".equals(wantCode)) limits++;
      try {
        if (kind.equals("line")) {
          double[][] got = dec.decodeLine(s, o);
          if (wantCode != null) throw new AssertionError("accepted, reference refused with " + wantCode);
          TestUtil.sameLine(TestUtil.line(ref), got, s);
        } else {
          Geometry got = dec.decode(s, o);
          if (wantCode != null) throw new AssertionError("accepted, reference refused with " + wantCode);
          TestUtil.sameGeometry(GeoJson.geometry(ref, 0), got, s);
        }
      } catch (GeotiniException e) {
        if (!e.code().name().equals(wantCode)) failures.add(items.get(i) + ": java " + e.code() + ", reference " + abbreviate(ref));
      } catch (AssertionError e) {
        failures.add(items.get(i) + ": " + e.getMessage());
      }
      // canonical(), at the string's settings or at the target.
      Object wc = w.get("canonFast");
      String got;
      try {
        got = Geotini.canonical(s, to, o);
      } catch (GeotiniException e) {
        got = e.code().isSpecCode() ? "{code=" + e.code().name() + "}" : "{code=ENCODER}";
      }
      String wcs = codeOf(wc) != null ? "{code=" + codeOf(wc) + "}" : String.valueOf(wc);
      if (!got.equals(wcs)) failures.add(items.get(i) + ": canonical java " + got + ", js " + wcs);
      if (codeOf(wc) == null) canons++;
    }
    System.out.println("[js] " + strings.size() + " strings decoded, " + refused + " refused (" + limits + " by a limit), "
        + canons + " canonical strings; the two JavaScript codecs differ on " + jsSplit);
    assertTrue(failures.isEmpty(), failures.size() + " of " + strings.size() + " differ:\n"
        + String.join("\n", failures.subList(0, Math.min(10, failures.size()))));
  }

  private static String abbreviate(Object o) {
    String s = String.valueOf(o);
    return s.length() > 300 ? s.substring(0, 300) + "..." : s;
  }
}
