package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.ByteBuffer;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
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

  // ------------------------------------------------------------------ the binary form (SPEC.md section 23)

  /**
   * encode.json: the canonical encoder writes each case's binary value byte
   * for byte, through every entry point, and it converts to the case's
   * string and back.
   */
  @Test
  void encodeValue() {
    List<Map<String, Object>> cases = TestUtil.cases("encode.json");
    Encoder enc = new Encoder();
    List<String> failures = new ArrayList<>();
    int n = 0;
    for (Map<String, Object> c : cases) {
      Options o = TestUtil.options(cast(c.get("options")));
      String want = (String) c.get("binary");
      String s = (String) c.get("string");
      try {
        byte[] got;
        if ("line".equals(c.get("kind"))) {
          double[][] pts = TestUtil.line(c.get("input"));
          got = enc.encodeLineValue(pts, o);
          assertEquals(want, TestUtil.hex(Geotini.encodeLineValue(pts, o)), "static encodeLineValue");
          double[] flat = flat(pts);
          if (flat != null) assertEquals(want, TestUtil.hex(Geotini.encodeLineFlatValue(flat, pts[0].length, o)), "encodeLineFlatValue");
        } else {
          Geometry g = GeoJson.geometry(c.get("input"), 0);
          got = enc.encodeValue(g, o);
          assertEquals(want, TestUtil.hex(Geotini.encodeValue(g, o)), "static encodeValue");
        }
        assertEquals(want, TestUtil.hex(got), "encodeValue");
        assertEquals(want, TestUtil.hex(Geotini.toValue(s)), "toValue");
        assertEquals(s, Geotini.fromValue(got), "fromValue");
        assertEquals(want, TestUtil.hex(Geotini.canonicalValue(got)), "canonicalValue");
      } catch (AssertionError | RuntimeException e) {
        failures.add(e + "\n  " + describe(c));
      }
      n++;
    }
    assertTrue(failures.isEmpty(), failed(failures, cases.size()));
    assertTrue(n > 1500, "cases: " + n);
    System.out.println("[vectors] encode.json: " + n + " values written byte for byte");
  }

  /** The points of a line as one flat array, or null when they don't all have the same dimension. */
  private static double[] flat(double[][] pts) {
    if (pts.length == 0) return null;
    int d = pts[0].length;
    for (double[] p : pts) if (p.length != d) return null;
    double[] flat = new double[pts.length * d];
    for (int i = 0; i < pts.length; i++) System.arraycopy(pts[i], 0, flat, i * d, d);
    return flat;
  }

  /**
   * encode-informative.json, which isn't normative: the default and "speed"
   * encoders write as a value the bits they write as a string.
   */
  @Test
  void informativeBytes() {
    for (Map<String, Object> c : TestUtil.cases("encode-informative.json")) {
      Options o = TestUtil.options(cast(c.get("options")));
      String s;
      byte[] v;
      if ("line".equals(c.get("kind"))) {
        double[][] pts = TestUtil.line(c.get("input"));
        s = Geotini.encodeLine(pts, o);
        v = Geotini.encodeLineValue(pts, o);
      } else {
        Geometry g = GeoJson.geometry(c.get("input"), 0);
        s = Geotini.encode(g, o);
        v = Geotini.encodeValue(g, o);
      }
      assertEquals(TestUtil.hex(Geotini.toValue(s)), TestUtil.hex(v), describe(c));
      assertEquals(s, Geotini.fromValue(v), describe(c));
    }
  }

  /**
   * decode.json and binary-decode.json: each value decodes to the case's
   * numbers under the case's options, converts to its string and back, and
   * gives the canonical value. The options of binary-decode.json are for the
   * value alone, so its string is converted without them.
   */
  @Test
  void decodeValue() {
    Decoder dec = new Decoder();
    int n = 0, other = 0, optioned = 0;
    List<String> failures = new ArrayList<>();
    for (String file : new String[] {"decode.json", "binary-decode.json"}) {
      for (Map<String, Object> c : TestUtil.cases(file)) {
        try {
          decodeValueOne(dec, c, file.equals("decode.json"));
        } catch (AssertionError | RuntimeException e) {
          failures.add(file + ": " + e + "\n  " + describe(c));
        }
        if (!Boolean.TRUE.equals(c.get("canonical"))) other++;
        if (c.get("options") != null) optioned++;
        n++;
      }
    }
    assertTrue(failures.isEmpty(), failed(failures, n));
    assertTrue(n > 4000 && other > 500 && optioned > 30, n + " cases, " + other + " not canonical, " + optioned + " with options");
    assertTrue(TARGETS[0] >= 6, TARGETS[0] + " cases with a target");
    System.out.println("[vectors] decode.json and binary-decode.json: " + n + " values decoded, converted both ways and made canonical");
  }

  private static void decodeValueOne(Decoder dec, Map<String, Object> c, boolean own) {
    String hex = (String) c.get("binary");
    byte[] v = TestUtil.unhex(hex);
    String s = (String) c.get("string");
    DecodeOptions o = TestUtil.decodeOptions(cast(c.get("options")));
    assertTrue(v.length <= s.length(), "longer than its string");
    // The same value inside a larger array, and in a direct buffer.
    byte[] big = new byte[v.length + 7];
    Arrays.fill(big, (byte) 0xA5);
    System.arraycopy(v, 0, big, 3, v.length);
    ByteBuffer direct = ByteBuffer.allocateDirect(v.length + 2);
    direct.put((byte) 1).put(v).put((byte) 0xFF);
    direct.position(1).limit(1 + v.length);
    ByteBuffer heap = ByteBuffer.wrap(big, 3, v.length).slice();
    if ("line".equals(c.get("kind"))) {
      double[][] want = TestUtil.line(c.get("line"));
      TestUtil.sameLine(want, dec.decodeLineValue(v, o), hex);
      TestUtil.sameLine(want, Geotini.decodeLineValue(big, 3, v.length, o), hex + " at an offset");
      TestUtil.sameLine(want, Geotini.decodeLineValue(direct, o), hex + " direct");
      TestUtil.sameLine(want, Geotini.decodeLineFlatValue(heap, o).toArray(), hex + " flat");
    } else {
      Geometry want = GeoJson.geometry(c.get("geometry"), 0);
      TestUtil.sameGeometry(want, dec.decodeValue(v, o), hex);
      TestUtil.sameGeometry(want, Geotini.decodeValue(big, 3, v.length, o), hex + " at an offset");
      TestUtil.sameGeometry(want, Geotini.decodeValue(direct, o), hex + " direct");
      TestUtil.sameGeometry(want, Geotini.decodeValue(heap, o), hex + " heap");
    }
    assertEquals(1, direct.position(), "the buffer's position moved");
    assertEquals(s, Geotini.fromValue(v, o), "fromValue");
    assertEquals(s, Geotini.fromValue(direct, o), "fromValue direct");
    assertEquals(hex, TestUtil.hex(Geotini.toValue(s, own ? o : null)), "toValue");
    Object canon = c.get("canonical");
    String wantCanon = Boolean.TRUE.equals(canon) ? hex : (String) c.get("canonicalBinary");
    assertEquals(wantCanon, TestUtil.hex(Geotini.canonicalValue(v, o)), "canonicalValue");
    assertEquals(wantCanon, TestUtil.hex(Geotini.canonicalValue(big, 3, v.length, null, o)), "canonicalValue at an offset");
    if (!Boolean.TRUE.equals(canon)) assertEquals(wantCanon, TestUtil.hex(Geotini.toValue((String) canon)), "canonicalBinary is the value of canonical");
    // At a target, nothing but the geometry comes from the value or the string.
    if (c.get("to") != null) {
      TARGETS[0]++;
      Options to = TestUtil.options(cast(c.get("to")));
      String wantTo = (String) c.get("canonicalBinaryTo");
      assertEquals(c.get("canonicalTo"), Geotini.canonical(s, to), "canonical at the target");
      assertEquals(wantTo, TestUtil.hex(Geotini.canonicalValue(v, to, o)), "canonicalValue at the target");
      assertEquals(wantTo, TestUtil.hex(Geotini.canonicalValue(direct, to, o)), "canonicalValue direct at the target");
      assertEquals(wantTo, TestUtil.hex(Geotini.toValue((String) c.get("canonicalTo"))), "canonicalBinaryTo is the value of canonicalTo");
    }
  }

  /** How many binary-decode.json cases had a target. */
  private static final int[] TARGETS = {0};

  /**
   * binary-invalid.json: every value is refused with its code by the
   * decoder its kind names, whatever was decoded before, and a geometry by
   * fromValue and canonicalValue too.
   */
  @Test
  void invalidBytes() {
    List<Map<String, Object>> cases = TestUtil.cases("binary-invalid.json");
    assertTrue(cases.size() > 3000, "cases: " + cases.size());
    Decoder dec = new Decoder();
    byte[] long_ = Geotini.encodeValue(GeoJson.parse(longLine(3000)));
    List<String> failures = new ArrayList<>();
    Set<String> codes = new HashSet<>();
    int optioned = 0;
    for (Map<String, Object> c : cases) {
      String hex = (String) c.get("binary");
      byte[] v = TestUtil.unhex(hex);
      String want = (String) c.get("code");
      DecodeOptions o = TestUtil.decodeOptions(cast(c.get("options")));
      boolean line = "line".equals(c.get("kind"));
      List<String> got = new ArrayList<>();
      for (int prior = 0; prior < 3; prior++) {
        if (prior == 1) dec.decodeValue(long_);
        if (prior == 2) dec.decodeValue(new byte[1]);
        got.add(code(() -> {
          if (line) dec.decodeLineValue(v, o);
          else dec.decodeValue(v, o);
        }));
      }
      ByteBuffer direct = ByteBuffer.allocateDirect(v.length);
      direct.put(v).flip();
      got.add(code(() -> {
        if (line) Geotini.decodeLineValue(direct, o);
        else Geotini.decodeValue(direct, o);
      }));
      if (!line) {
        got.add(code(() -> Geotini.fromValue(v, o)));
        got.add(code(() -> Geotini.canonicalValue(v, o)));
        got.add(code(() -> Geotini.fromValue(direct, o)));
      }
      for (String g : got) {
        if (!want.equals(g)) {
          failures.add(hex + " " + c.get("kind") + ": want " + want + ", got " + got + " (" + c.get("why") + ", " + c.get("options") + ")");
          break;
        }
      }
      codes.add(want);
      if (c.get("options") != null) optioned++;
    }
    assertTrue(failures.isEmpty(), failed(failures, cases.size()));
    assertTrue(optioned > 40, "cases with options: " + optioned);
    System.out.println("[vectors] binary-invalid.json: " + cases.size() + " values refused with their codes");
    assertEquals(12, codes.size(), "codes: " + codes);
    assertTrue(!codes.contains("BAD_CHARACTER"));
  }

  /** invalid.json: a string that's refused has no value, and toValue refuses it with the same code. */
  @Test
  void invalidToValue() {
    List<String> failures = new ArrayList<>();
    int n = 0;
    for (Map<String, Object> c : TestUtil.cases("invalid.json")) {
      if (!"geometry".equals(c.get("kind"))) continue;
      String s = (String) c.get("string");
      String want = (String) c.get("code");
      DecodeOptions o = TestUtil.decodeOptions(cast(c.get("options")));
      String got = code(() -> Geotini.toValue(s, o));
      if (!want.equals(got)) failures.add(s + ": want " + want + ", got " + got + " (" + c.get("why") + ")");
      n++;
    }
    assertTrue(failures.isEmpty(), failed(failures, n));
    assertTrue(n > 1500, "cases: " + n);
    System.out.println("[vectors] invalid.json: " + n + " strings refused by toValue with their codes");
  }

  static String longLine(int n) {
    StringBuilder sb = new StringBuilder("{\"type\":\"LineString\",\"coordinates\":[");
    for (int i = 0; i < n; i++) sb.append(i == 0 ? "" : ",").append('[').append(i * 0.001).append(',').append(i * 0.002).append(']');
    return sb.append("]}").toString();
  }

  /** The code a call is refused with, or "accepted". */
  static String code(Runnable r) {
    try {
      r.run();
      return "accepted";
    } catch (GeotiniException e) {
      assertTrue(e.code().isSpecCode(), e.toString());
      return e.code().name();
    }
  }

  @SuppressWarnings("unchecked")
  private static Map<String, Object> cast(Object o) {
    return (Map<String, Object>) o;
  }
}
