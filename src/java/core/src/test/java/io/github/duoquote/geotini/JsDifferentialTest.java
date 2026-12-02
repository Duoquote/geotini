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
 * beyond the fixed vectors: the encoders write the same strings byte for
 * byte, and the decoder gives the same doubles and the same error codes as
 * the JavaScript reference decoder, on valid and damaged strings.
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

  private static final class Case {
    final Geometry geometry; // or
    final double[][] line; // [lat, lng, ...]
    final Options options;

    Case(Geometry g, double[][] line, Options o) {
      this.geometry = g;
      this.line = line;
      this.options = o;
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
      Options o = options;
      sb.append(",\"options\":{\"precision\":").append(o.precision())
          .append(",\"zPrecision\":").append(o.zPrecision())
          .append(",\"mPrecision\":").append(o.mPrecision());
      if (o.checksum()) sb.append(",\"checksum\":true");
      if (o.favor() == Favor.SIZE) sb.append(",\"favor\":\"size\"");
      if (o.favor() == Favor.SPEED) sb.append(",\"favor\":\"speed\"");
      sb.append("}}");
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
    for (Favor f : Favor.values()) {
      for (boolean cs : new boolean[] {false, true}) out.add(Options.builder().precision(p).favor(f).checksum(cs).build());
    }
    return out;
  }

  /** Inputs aimed at rare branches. */
  private static List<Case> edges() {
    List<Case> out = new ArrayList<>();
    // A straight line with one reversal of more than 2^29 units: slope-fold
    // can't fold it, and the geometry is written again with favor "speed".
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
    // where the ortho scale's quotient passes 2^31.
    for (double lat : new double[] {7.0e8, 7.6e8, 1.0e9, 1.9e9, 2.1e9}) {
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
    double[][] pts = {{180, 90}, {-180, -90}, {180.00001, 0}, {0, 90.000001}, {214.7483647, 0}, {1e3, 1e3}, {48.05, 48.05}, {-0.0, -0.0}};
    for (double[] p : pts) {
      for (int prec = 0; prec < 16; prec++) out.add(new Case(Point.of(p[0], p[1]), null, Options.precision(prec)));
    }
    return out;
  }

  private static Polygon ring(double x0, double y0, double w, double h) {
    return Polygon.of(Coords.of(new double[][] {{x0, y0}, {x0 + w, y0}, {x0 + w, y0 + h}, {x0, y0 + h}, {x0, y0}}));
  }

  @Test
  void encodersWriteTheSameStrings() throws Exception {
    assumeTrue(node, "node is not on the PATH");
    List<Case> cases = edges();
    cases.addAll(random(new Gen(seed()), cases()));
    List<String> items = new ArrayList<>(cases.size());
    for (Case c : cases) {
      StringBuilder sb = new StringBuilder();
      c.json(sb);
      items.add(sb.toString());
    }
    List<?> want = runBatched("encode.mjs", items, "enc" + seed());
    Encoder enc = new Encoder();
    List<String> failures = new ArrayList<>();
    int refused = 0;
    for (int i = 0; i < cases.size(); i++) {
      Case c = cases.get(i);
      Object w = want.get(i);
      String got;
      try {
        got = c.encode(enc);
      } catch (GeotiniException e) {
        got = null;
      }
      if (got == null && w instanceof Map) {
        refused++;
      } else if (got == null || !got.equals(w)) {
        StringBuilder d = new StringBuilder();
        c.json(d);
        String in = d.length() > 2000 ? d.substring(0, 2000) + "..." : d.toString();
        failures.add("case " + i + ": java " + got + ", js " + w + "\n  " + in);
      }
    }
    System.out.println("[js] " + cases.size() + " encode cases, " + refused + " refused by both, " + failures.size() + " differ");
    assertTrue(failures.isEmpty(), failures.size() + " of " + cases.size() + " differ:\n"
        + String.join("\n", failures.subList(0, Math.min(5, failures.size()))));
  }

  @Test
  void decoderAgreesWithTheReferenceDecoder() throws Exception {
    assumeTrue(node, "node is not on the PATH");
    Gen g = new Gen(seed() ^ 0x5eedL);
    Encoder enc = new Encoder();
    List<String> kinds = new ArrayList<>(), strings = new ArrayList<>();
    for (Case c : random(g, cases() / 2)) {
      String s;
      try {
        s = c.encode(enc);
      } catch (GeotiniException e) {
        continue;
      }
      String kind = c.geometry != null ? "geometry" : "line";
      kinds.add(kind);
      strings.add(s);
      for (int k = 0; k < 3; k++) {
        kinds.add(kind);
        strings.add(g.mutate(s));
      }
      // The other entry point too, for WRONG_TYPE and the line decoder's own loops.
      kinds.add(kind.equals("line") ? "geometry" : "line");
      strings.add(g.mutate(s));
    }
    List<String> items = new ArrayList<>(strings.size());
    for (int i = 0; i < strings.size(); i++) items.add("{\"kind\":\"" + kinds.get(i) + "\",\"string\":\"" + strings.get(i) + "\"}");
    List<?> want = runBatched("decode.mjs", items, "dec" + seed());
    Decoder dec = new Decoder();
    List<String> failures = new ArrayList<>();
    int refused = 0, jsSplit = 0;
    for (int i = 0; i < strings.size(); i++) {
      String kind = kinds.get(i), s = strings.get(i);
      Map<?, ?> w = (Map<?, ?>) want.get(i);
      Object ref = w.get("ref");
      if (!String.valueOf(ref).equals(String.valueOf(w.get("fast")))) {
        if (jsSplit++ < 3) {
          System.out.println("[js] reference and fast JavaScript decoders differ on " + kind + " " + s
              + ": reference " + abbreviate(ref) + ", fast " + abbreviate(w.get("fast")));
        }
      }
      String wantCode = ref instanceof Map && ((Map<?, ?>) ref).containsKey("code") ? (String) ((Map<?, ?>) ref).get("code") : null;
      if (wantCode != null) refused++;
      try {
        if (kind.equals("line")) {
          double[][] got = dec.decodeLine(s);
          if (wantCode != null) throw new AssertionError("accepted, reference refused with " + wantCode);
          TestUtil.sameLine(TestUtil.line(ref), got, s);
        } else {
          Geometry got = dec.decode(s);
          if (wantCode != null) throw new AssertionError("accepted, reference refused with " + wantCode);
          TestUtil.sameGeometry(GeoJson.geometry(ref, 0), got, s);
        }
      } catch (GeotiniException e) {
        if (!e.code().name().equals(wantCode)) failures.add(kind + " " + s + ": java " + e.code() + ", reference " + abbreviate(ref));
      } catch (AssertionError e) {
        failures.add(kind + " " + s + ": " + e.getMessage());
      }
    }
    System.out.println("[js] " + strings.size() + " strings decoded, " + refused + " refused; the two JavaScript decoders differ on " + jsSplit);
    assertTrue(failures.isEmpty(), failures.size() + " of " + strings.size() + " differ:\n"
        + String.join("\n", failures.subList(0, Math.min(10, failures.size()))));
  }

  private static String abbreviate(Object o) {
    String s = String.valueOf(o);
    return s.length() > 300 ? s.substring(0, 300) + "..." : s;
  }
}
