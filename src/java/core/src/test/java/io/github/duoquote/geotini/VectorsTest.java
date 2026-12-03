package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/**
 * Every case in ../../vectors: the canonical encoder byte for byte, decoding
 * bit for bit and the canonical string of every valid string, refusals by
 * code, each with the decoder options the case carries.
 */
class VectorsTest {
  private static String describe(Map<String, Object> c) {
    String s = c.toString();
    return s.length() > 400 ? s.substring(0, 400) + "..." : s;
  }

  private static String failed(List<String> failures, int of) {
    return failures.size() + " of " + of + " differ:\n" + String.join("\n", failures.subList(0, Math.min(10, failures.size())));
  }

  /** encode.json: what favor "size" writes, through every entry point. */
  @Test
  void encode() {
    List<Map<String, Object>> cases = TestUtil.cases("encode.json");
    assertTrue(cases.size() > 1500, "cases: " + cases.size());
    Encoder enc = new Encoder();
    List<String> failures = new ArrayList<>();
    for (Map<String, Object> c : cases) {
      Options o = TestUtil.options(cast(c.get("options")));
      assertEquals(Favor.SIZE, o.favor(), describe(c));
      String want = (String) c.get("string");
      String got;
      try {
        if ("line".equals(c.get("kind"))) got = enc.encodeLine(TestUtil.line(c.get("input")), o);
        else got = enc.encode(GeoJson.geometry(c.get("input"), 0), o);
      } catch (RuntimeException e) {
        got = e.toString();
      }
      if (!want.equals(got)) {
        failures.add("want " + want + "\n got  " + got + "\n  " + describe(c));
        continue;
      }
      // The static API and a fresh encoder agree with a reused one, a line
      // and its LineString give the same string, and the string is canonical.
      if ("geometry".equals(c.get("kind"))) {
        assertEquals(want, Geotini.encode(GeoJson.geometry(c.get("input"), 0), o), describe(c));
      } else {
        double[][] pts = TestUtil.line(c.get("input"));
        double[][] lngLat = new double[pts.length][];
        for (int i = 0; i < pts.length; i++) {
          lngLat[i] = pts[i].clone();
          lngLat[i][0] = pts[i][1];
          lngLat[i][1] = pts[i][0];
        }
        assertEquals(want, new Encoder().encode(LineString.of(lngLat), o), describe(c));
      }
      assertEquals(want, Geotini.canonical(want), describe(c));
    }
    assertTrue(failures.isEmpty(), failed(failures, cases.size()));
  }

  @Test
  void encodeLineFlatMatches() {
    for (Map<String, Object> c : TestUtil.cases("encode.json")) {
      if (!"line".equals(c.get("kind"))) continue;
      double[][] pts = TestUtil.line(c.get("input"));
      if (pts.length == 0) continue;
      int d = pts[0].length;
      boolean same = true;
      for (double[] p : pts) same &= p.length == d;
      if (!same) continue;
      double[] flat = new double[pts.length * d];
      for (int i = 0; i < pts.length; i++) System.arraycopy(pts[i], 0, flat, i * d, d);
      Options o = TestUtil.options(cast(c.get("options")));
      assertEquals(c.get("string"), Geotini.encodeLineFlat(flat, d, o), describe(c));
    }
  }

  /**
   * encode-informative.json, which isn't normative: what the JavaScript
   * default and "speed" encoders write today. Every string this port writes
   * for those cases must be valid and hold the same geometry as the
   * canonical one. How many are the same string as JavaScript's is printed,
   * not asserted: they may part when either side changes its heuristics.
   */
  @Test
  void informative() {
    List<Map<String, Object>> cases = TestUtil.cases("encode-informative.json");
    Encoder enc = new Encoder();
    int same = 0;
    List<String> differ = new ArrayList<>();
    for (Map<String, Object> c : cases) {
      Options o = TestUtil.options(cast(c.get("options")));
      String got;
      Geometry g;
      if ("line".equals(c.get("kind"))) {
        double[][] pts = TestUtil.line(c.get("input"));
        got = enc.encodeLine(pts, o);
        g = Geotini.decode(Geotini.encodeLine(pts, o.toBuilder().favor(Favor.SIZE).build()));
      } else {
        g = GeoJson.geometry(c.get("input"), 0);
        got = enc.encode(g, o);
      }
      String size = Geotini.encode(g, o.toBuilder().favor(Favor.SIZE).build());
      assertEquals(size, Geotini.canonical(got), describe(c));
      if (got.equals(c.get("string"))) same++;
      else differ.add("js " + c.get("string") + "\n java " + got + "\n  " + describe(c));
    }
    System.out.println("[vectors] encode-informative.json: " + same + " of " + cases.size() + " the same string as JavaScript");
    if (!differ.isEmpty()) System.out.println(String.join("\n", differ.subList(0, Math.min(5, differ.size()))));
  }

  @Test
  void decode() {
    List<Map<String, Object>> cases = TestUtil.cases("decode.json");
    assertTrue(cases.size() > 4000, "cases: " + cases.size());
    Decoder dec = new Decoder();
    int n = 0, withOptions = 0;
    List<String> failures = new ArrayList<>();
    for (Map<String, Object> c : cases) {
      try {
        decodeOne(dec, c);
      } catch (AssertionError | RuntimeException e) {
        failures.add(e + "\n  " + describe(c));
      }
      if (c.get("options") != null) withOptions++;
      n++;
    }
    assertTrue(failures.isEmpty(), failed(failures, cases.size()));
    assertEquals(cases.size(), n);
    assertTrue(withOptions > 20, "cases with options: " + withOptions);
  }

  private static void decodeOne(Decoder dec, Map<String, Object> c) {
    {
      String s = (String) c.get("string");
      DecodeOptions o = TestUtil.decodeOptions(cast(c.get("options")));
      if ("line".equals(c.get("kind"))) {
        double[][] want = TestUtil.line(c.get("line"));
        TestUtil.sameLine(want, dec.decodeLine(s, o), s);
        FlatLine fl = dec.decodeLineFlat(s, o);
        TestUtil.sameLine(want, fl.toArray(), s + " flat");
      } else {
        Geometry want = GeoJson.geometry(c.get("geometry"), 0);
        Geometry got = dec.decode(s, o);
        TestUtil.sameGeometry(want, got, s);
        // The GeoJSON text reads back to the same doubles.
        TestUtil.sameGeometry(got, GeoJson.parse(Geotini.decodeToGeoJson(s, o)), s + " via GeoJSON");
      }
      Object canon = c.get("canonical");
      String wantCanon = Boolean.TRUE.equals(canon) ? s : (String) canon;
      assertEquals(wantCanon, Geotini.canonical(s, o), "canonical of " + s);
    }
  }

  @Test
  void invalid() {
    List<Map<String, Object>> cases = TestUtil.cases("invalid.json");
    assertTrue(cases.size() > 3000, "cases: " + cases.size());
    Decoder dec = new Decoder();
    List<String> failures = new ArrayList<>();
    int limits = 0;
    for (Map<String, Object> c : cases) {
      String s = (String) c.get("string");
      String want = (String) c.get("code");
      if ("LIMIT_EXCEEDED".equals(want)) limits++;
      DecodeOptions o = TestUtil.decodeOptions(cast(c.get("options")));
      String got;
      try {
        if ("line".equals(c.get("kind"))) dec.decodeLine(s, o);
        else dec.decode(s, o);
        got = "accepted";
      } catch (GeotiniException e) {
        got = e.code().name();
        assertTrue(e.code().isSpecCode(), s);
      }
      if (!want.equals(got)) failures.add(s + ": want " + want + ", got " + got + " (" + c.get("why") + ", " + c.get("options") + ")");
    }
    assertTrue(failures.isEmpty(), failed(failures, cases.size()));
    assertTrue(limits > 20, "LIMIT_EXCEEDED cases: " + limits);
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> cast(Object o) {
    return (Map<String, Object>) o;
  }
}
