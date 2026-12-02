package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Every case in ../../vectors: encoding byte for byte, decoding bit for bit, refusals by code. */
class VectorsTest {
  private static String describe(Map<String, Object> c) {
    String s = c.toString();
    return s.length() > 400 ? s.substring(0, 400) + "..." : s;
  }

  @Test
  void encode() {
    List<Map<String, Object>> cases = TestUtil.cases("encode.json");
    assertTrue(cases.size() > 1700, "cases: " + cases.size());
    Encoder enc = new Encoder();
    List<String> failures = new ArrayList<>();
    for (Map<String, Object> c : cases) {
      Options o = TestUtil.options(cast(c.get("options")));
      String want = (String) c.get("string");
      String got;
      try {
        if ("line".equals(c.get("kind"))) got = enc.encodeLine(TestUtil.line(c.get("input")), o);
        else got = enc.encode(GeoJson.geometry(c.get("input"), 0), o);
      } catch (RuntimeException e) {
        got = e.toString();
      }
      if (!want.equals(got)) failures.add("want " + want + "\n got  " + got + "\n  " + describe(c));
      // The static API and a fresh encoder agree with a reused one.
      if ("geometry".equals(c.get("kind"))) {
        assertEquals(got, Geotini.encode(GeoJson.geometry(c.get("input"), 0), o));
      }
    }
    assertTrue(failures.isEmpty(), failures.size() + " of " + cases.size() + " differ:\n"
        + String.join("\n", failures.subList(0, Math.min(8, failures.size()))));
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

  @Test
  void decode() {
    List<Map<String, Object>> cases = TestUtil.cases("decode.json");
    assertTrue(cases.size() > 1700, "cases: " + cases.size());
    Decoder dec = new Decoder();
    int n = 0;
    for (Map<String, Object> c : cases) {
      String s = (String) c.get("string");
      if ("line".equals(c.get("kind"))) {
        double[][] want = TestUtil.line(c.get("line"));
        TestUtil.sameLine(want, dec.decodeLine(s), s);
        FlatLine fl = dec.decodeLineFlat(s);
        TestUtil.sameLine(want, fl.toArray(), s + " flat");
      } else {
        Geometry want = GeoJson.geometry(c.get("geometry"), 0);
        Geometry got = dec.decode(s);
        TestUtil.sameGeometry(want, got, s);
        // The GeoJSON text reads back to the same doubles.
        TestUtil.sameGeometry(got, GeoJson.parse(Geotini.decodeToGeoJson(s)), s + " via GeoJSON");
      }
      n++;
    }
    assertEquals(cases.size(), n);
  }

  @Test
  void invalid() {
    List<Map<String, Object>> cases = TestUtil.cases("invalid.json");
    assertTrue(cases.size() > 1700, "cases: " + cases.size());
    Decoder dec = new Decoder();
    List<String> failures = new ArrayList<>();
    for (Map<String, Object> c : cases) {
      String s = (String) c.get("string");
      String want = (String) c.get("code");
      String got;
      try {
        if ("line".equals(c.get("kind"))) dec.decodeLine(s);
        else dec.decode(s);
        got = "accepted";
      } catch (GeotiniException e) {
        got = e.code().name();
        assertTrue(e.code().isSpecCode(), s);
      }
      if (!want.equals(got)) failures.add(s + ": want " + want + ", got " + got + " (" + c.get("why") + ")");
    }
    assertTrue(failures.isEmpty(), failures.size() + " of " + cases.size() + " differ:\n"
        + String.join("\n", failures.subList(0, Math.min(10, failures.size()))));
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> cast(Object o) {
    return (Map<String, Object>) o;
  }
}
