package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.fail;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.List;
import java.util.Map;

/** Shared helpers: the vector files, options from JSON, and exact comparisons. */
final class TestUtil {
  private TestUtil() {}

  static Path vectors() {
    String p = System.getProperty("geotini.vectors");
    if (p != null) return Paths.get(p);
    return Paths.get("../../../vectors");
  }

  static Path jsSource() {
    String p = System.getProperty("geotini.js");
    if (p != null) return Paths.get(p);
    return Paths.get("../../js/src");
  }

  static String read(Path p) {
    try {
      return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
    } catch (IOException e) {
      throw new RuntimeException(e);
    }
  }

  @SuppressWarnings("unchecked")
  static List<Map<String, Object>> cases(String file) {
    Map<String, Object> doc = (Map<String, Object>) Json.parse(read(vectors().resolve(file)));
    return (List<Map<String, Object>>) doc.get("cases");
  }

  static Options options(Map<String, Object> o) {
    Options.Builder b = Options.builder();
    if (o == null) return b.build();
    if (o.get("precision") != null) b.precision(((Double) o.get("precision")).intValue());
    if (o.get("zPrecision") != null) b.zPrecision(((Double) o.get("zPrecision")).intValue());
    if (o.get("mPrecision") != null) b.mPrecision(((Double) o.get("mPrecision")).intValue());
    b.checksum(checksum(o.get("checksum")));
    Object f = o.get("favor");
    if ("size".equals(f)) b.favor(Favor.SIZE);
    else if ("speed".equals(f)) b.favor(Favor.SPEED);
    else if (f != null) throw new IllegalArgumentException("favor " + f);
    return b.build();
  }

  /** The vectors' checksum: false or missing, true (full) or "short". Anything else is a broken test. */
  static Checksum checksum(Object c) {
    if (c == null || Boolean.FALSE.equals(c)) return Checksum.NONE;
    if (Boolean.TRUE.equals(c)) return Checksum.FULL;
    if ("short".equals(c)) return Checksum.SHORT;
    throw new IllegalArgumentException("checksum " + c);
  }

  /** The decoder options of a decode or invalid case: a required check (true or "short") and the two limits. */
  static DecodeOptions decodeOptions(Map<String, Object> o) {
    DecodeOptions.Builder b = DecodeOptions.builder();
    if (o == null) return b.build();
    for (String k : o.keySet()) {
      if (!k.equals("checksum") && !k.equals("maxLength") && !k.equals("maxPositions")) throw new IllegalArgumentException("option " + k);
    }
    b.requireChecksum(checksum(o.get("checksum")) != Checksum.NONE);
    if (o.get("maxLength") != null) b.maxLength(((Double) o.get("maxLength")).longValue());
    if (o.get("maxPositions") != null) b.maxPositions(((Double) o.get("maxPositions")).longValue());
    return b.build();
  }

  /** Lower-case hexadecimal, two digits a byte, as the vectors write binary values. */
  static String hex(byte[] b) {
    StringBuilder sb = new StringBuilder(b.length * 2);
    for (byte x : b) sb.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
    return sb.toString();
  }

  static byte[] unhex(String h) {
    byte[] b = new byte[h.length() / 2];
    for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(h.substring(2 * i, 2 * i + 2), 16);
    return b;
  }

  @SuppressWarnings("unchecked")
  static double[][] line(Object input) {
    List<Object> pts = (List<Object>) input;
    double[][] out = new double[pts.size()][];
    for (int i = 0; i < out.length; i++) {
      List<Object> p = (List<Object>) pts.get(i);
      out[i] = new double[p.size()];
      for (int j = 0; j < p.size(); j++) out[i][j] = (Double) p.get(j);
    }
    return out;
  }

  static void sameBits(double want, double got, String where) {
    if (Double.doubleToRawLongBits(want) != Double.doubleToRawLongBits(got)) {
      fail(where + ": want " + want + " got " + got);
    }
  }

  static void sameLine(double[][] want, double[][] got, String where) {
    assertEquals(want.length, got.length, where + ": points");
    for (int i = 0; i < want.length; i++) {
      assertEquals(want[i].length, got[i].length, where + "[" + i + "] dimension");
      for (int j = 0; j < want[i].length; j++) sameBits(want[i][j], got[i][j], where + "[" + i + "][" + j + "]");
    }
  }

  static void sameCoords(Coords want, Coords got, String where) {
    assertEquals(want.size(), got.size(), where + ": positions");
    if (want.isEmpty()) return;
    assertEquals(want.dimension(), got.dimension(), where + ": dimension");
    for (int i = 0; i < want.v.length; i++) sameBits(want.v[i], got.v[i], where + "[" + i + "]");
  }

  static void sameCoordsList(List<Coords> want, List<Coords> got, String where) {
    assertEquals(want.size(), got.size(), where + ": parts");
    for (int i = 0; i < want.size(); i++) sameCoords(want.get(i), got.get(i), where + "/" + i);
  }

  /** Same type and structure, and every double bit for bit. Empty paths match whatever their dimension. */
  static void sameGeometry(Geometry want, Geometry got, String where) {
    assertEquals(want.type(), got.type(), where + ": type");
    switch (want.type()) {
      case POINT: {
        double[] a = ((Point) want).pos, b = ((Point) got).pos;
        assertEquals(a.length, b.length, where + ": point dimension");
        for (int i = 0; i < a.length; i++) sameBits(a[i], b[i], where + "[" + i + "]");
        break;
      }
      case LINE_STRING:
        sameCoords(((LineString) want).coords, ((LineString) got).coords, where);
        break;
      case MULTI_POINT:
        sameCoords(((MultiPoint) want).coords, ((MultiPoint) got).coords, where);
        break;
      case MULTI_LINE_STRING:
        sameCoordsList(((MultiLineString) want).lines, ((MultiLineString) got).lines, where);
        break;
      case POLYGON:
        sameCoordsList(((Polygon) want).rings, ((Polygon) got).rings, where);
        break;
      case MULTI_POLYGON: {
        List<Polygon> a = ((MultiPolygon) want).polygons, b = ((MultiPolygon) got).polygons;
        assertEquals(a.size(), b.size(), where + ": polygons");
        for (int i = 0; i < a.size(); i++) sameCoordsList(a.get(i).rings, b.get(i).rings, where + "/" + i);
        break;
      }
      default: {
        List<Geometry> a = ((GeometryCollection) want).geometries, b = ((GeometryCollection) got).geometries;
        assertEquals(a.size(), b.size(), where + ": members");
        for (int i = 0; i < a.size(); i++) sameGeometry(a.get(i), b.get(i), where + "/" + i);
      }
    }
  }
}
