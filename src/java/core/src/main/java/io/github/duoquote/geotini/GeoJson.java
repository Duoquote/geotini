package io.github.duoquote.geotini;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.math.BigDecimal;
import java.util.List;
import java.util.Map;

/**
 * A minimal GeoJSON reader and writer for geometries, so the library needs no
 * JSON dependency. It reads and writes geometry objects (RFC 7946 section
 * 3.1); the reader also takes a Feature and returns its geometry, as the
 * JavaScript encoder does. Members other than {@code type},
 * {@code coordinates} and {@code geometries} are ignored.
 */
public final class GeoJson {
  private GeoJson() {}

  /**
   * Reads a GeoJSON geometry object, or a Feature's geometry.
   *
   * @param json the text
   * @return the geometry
   * @throws GeotiniException with {@code INVALID_GEOJSON} for text that isn't
   *     a geometry, or {@code INVALID_GEOMETRY} or {@code DIMENSION_MISMATCH}
   *     for positions that aren't 2 to 4 numbers of one size per path
   */
  public static Geometry parse(String json) {
    return geometry(Json.parse(json), 0);
  }

  static GeotiniException bad(String what) {
    return new GeotiniException(Code.INVALID_GEOJSON, what);
  }

  @SuppressWarnings("unchecked")
  static Geometry geometry(Object o, int depth) {
    if (!(o instanceof Map)) throw bad("a geometry must be a JSON object");
    if (depth > 1000) throw bad("nested too deep");
    Map<String, Object> m = (Map<String, Object>) o;
    Object t = m.get("type");
    if (!(t instanceof String)) throw bad("a geometry needs a \"type\"");
    String type = (String) t;
    if (type.equals("Feature")) {
      Object g = m.get("geometry");
      if (g == null) throw bad("a Feature without a geometry");
      return geometry(g, depth + 1);
    }
    if (type.equals("GeometryCollection")) {
      Object gs = m.get("geometries");
      if (!(gs instanceof List)) throw bad("a GeometryCollection needs \"geometries\"");
      List<Object> list = (List<Object>) gs;
      Geometry[] out = new Geometry[list.size()];
      for (int i = 0; i < out.length; i++) out[i] = geometry(list.get(i), depth + 1);
      return new GeometryCollection(Geometry.<Geometry>wrap(out));
    }
    Object c = m.get("coordinates");
    if (!(c instanceof List)) throw bad(type + " needs \"coordinates\"");
    List<Object> coords = (List<Object>) c;
    switch (type) {
      case "Point":
        return coords.isEmpty() ? Point.empty() : new Point(position(coords));
      case "MultiPoint":
        return new MultiPoint(path(coords));
      case "LineString":
        return new LineString(path(coords));
      case "MultiLineString":
        return new MultiLineString(paths(coords));
      case "Polygon":
        return new Polygon(paths(coords));
      case "MultiPolygon": {
        Polygon[] out = new Polygon[coords.size()];
        for (int i = 0; i < out.length; i++) out[i] = new Polygon(paths(list(coords.get(i))));
        return new MultiPolygon(Geometry.<Polygon>wrap(out));
      }
      default:
        throw bad("unknown geometry type " + type);
    }
  }

  @SuppressWarnings("unchecked")
  private static List<Object> list(Object o) {
    if (!(o instanceof List)) throw bad("expected an array");
    return (List<Object>) o;
  }

  private static double[] position(List<Object> p) {
    if (p.size() < 2 || p.size() > 4) {
      throw new GeotiniException(Code.INVALID_GEOMETRY, "a position needs 2 to 4 numbers, not " + p.size());
    }
    double[] out = new double[p.size()];
    for (int i = 0; i < out.length; i++) {
      Object v = p.get(i);
      if (!(v instanceof Double)) throw bad("a coordinate must be a number");
      out[i] = (Double) v;
    }
    return out;
  }

  private static Coords path(List<Object> ps) {
    if (ps.isEmpty()) return Coords.empty();
    double[][] pts = new double[ps.size()][];
    for (int i = 0; i < pts.length; i++) pts[i] = position(list(ps.get(i)));
    return Coords.of(pts);
  }

  private static List<Coords> paths(List<Object> ls) {
    Coords[] out = new Coords[ls.size()];
    for (int i = 0; i < out.length; i++) out[i] = path(list(ls.get(i)));
    return Geometry.<Coords>wrap(out);
  }

  // ------------------------------------------------------------------ writing

  /**
   * Writes a geometry as a GeoJSON geometry object, without spaces. Numbers
   * are written the way JavaScript writes them where it matters for reading
   * them back: integers without a fraction, and every value as a decimal that
   * parses back to the same double.
   *
   * @param g the geometry
   * @return the text
   */
  public static String write(Geometry g) {
    StringBuilder sb = new StringBuilder(64);
    write(sb, g);
    return sb.toString();
  }

  /**
   * Appends a geometry as a GeoJSON geometry object.
   *
   * @param sb where to write
   * @param g the geometry
   */
  public static void write(StringBuilder sb, Geometry g) {
    sb.append("{\"type\":\"").append(g.type().geoJsonName()).append('"');
    switch (g.type()) {
      case POINT:
        sb.append(",\"coordinates\":[");
        double[] p = ((Point) g).pos;
        for (int i = 0; i < p.length; i++) {
          if (i > 0) sb.append(',');
          number(sb, p[i]);
        }
        sb.append(']');
        break;
      case LINE_STRING:
        sb.append(",\"coordinates\":");
        writePath(sb, ((LineString) g).coords);
        break;
      case MULTI_POINT:
        sb.append(",\"coordinates\":");
        writePath(sb, ((MultiPoint) g).coords);
        break;
      case MULTI_LINE_STRING:
        sb.append(",\"coordinates\":");
        writePaths(sb, ((MultiLineString) g).lines);
        break;
      case POLYGON:
        sb.append(",\"coordinates\":");
        writePaths(sb, ((Polygon) g).rings);
        break;
      case MULTI_POLYGON: {
        sb.append(",\"coordinates\":[");
        List<Polygon> ps = ((MultiPolygon) g).polygons;
        for (int i = 0; i < ps.size(); i++) {
          if (i > 0) sb.append(',');
          writePaths(sb, ps.get(i).rings);
        }
        sb.append(']');
        break;
      }
      default: {
        sb.append(",\"geometries\":[");
        List<Geometry> gs = ((GeometryCollection) g).geometries;
        for (int i = 0; i < gs.size(); i++) {
          if (i > 0) sb.append(',');
          write(sb, gs.get(i));
        }
        sb.append(']');
      }
    }
    sb.append('}');
  }

  static void writePath(StringBuilder sb, Coords c) {
    sb.append('[');
    int n = c.size(), d = c.dim;
    for (int i = 0; i < n; i++) {
      if (i > 0) sb.append(',');
      sb.append('[');
      for (int j = 0; j < d; j++) {
        if (j > 0) sb.append(',');
        number(sb, c.v[i * d + j]);
      }
      sb.append(']');
    }
    sb.append(']');
  }

  private static void writePaths(StringBuilder sb, List<Coords> cs) {
    sb.append('[');
    for (int i = 0; i < cs.size(); i++) {
      if (i > 0) sb.append(',');
      writePath(sb, cs.get(i));
    }
    sb.append(']');
  }

  /**
   * A double the way JavaScript's JSON.stringify writes it: plain decimals
   * from 1e-6 to below 1e21, exponents outside that, no ".0" on integers.
   * The digits are Double.toString's, which always read back as the same
   * double. Before Java 19 they're sometimes one digit longer than
   * JavaScript's shortest form.
   */
  static void number(StringBuilder sb, double v) {
    if (Double.isNaN(v) || Double.isInfinite(v)) {
      sb.append("null");
      return;
    }
    if (v == (long) v && Math.abs(v) < 1e15) {
      sb.append((long) v);
      return;
    }
    String s = Double.toString(v);
    int e = s.indexOf('E');
    if (e < 0) {
      sb.append(s);
      return;
    }
    int exp = Integer.parseInt(s.substring(e + 1));
    if (exp >= -6 && exp < 21) {
      sb.append(new BigDecimal(s).stripTrailingZeros().toPlainString());
      return;
    }
    String mant = s.substring(0, e);
    if (mant.endsWith(".0")) mant = mant.substring(0, mant.length() - 2);
    sb.append(mant).append('e').append(exp > 0 ? "+" : "").append(exp);
  }
}
