package io.github.duoquote.geotini.jts;

import io.github.duoquote.geotini.Coords;
import io.github.duoquote.geotini.DecodeOptions;
import io.github.duoquote.geotini.Geometry;
import io.github.duoquote.geotini.GeometryCollection;
import io.github.duoquote.geotini.Geotini;
import io.github.duoquote.geotini.LineString;
import io.github.duoquote.geotini.MultiLineString;
import io.github.duoquote.geotini.MultiPoint;
import io.github.duoquote.geotini.MultiPolygon;
import io.github.duoquote.geotini.Options;
import io.github.duoquote.geotini.Point;
import io.github.duoquote.geotini.Polygon;
import java.util.ArrayList;
import java.util.List;
import org.locationtech.jts.geom.CoordinateSequence;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.LinearRing;

/**
 * Converts between geotini geometries and JTS Topology Suite geometries, and
 * encodes and decodes JTS geometries directly.
 *
 * <p>JTS x is the longitude and y the latitude, as in GeoJSON. All methods
 * are thread-safe.
 *
 * <p>What happens on the way:
 *
 * <ul>
 *   <li>Z is kept both ways. A JTS geometry has Z when any of its
 *       coordinates has a Z that isn't NaN; then every coordinate needs one,
 *       and a NaN Z is refused by the encoder with {@code INVALID_COORDINATE}.
 *   <li>M is kept both ways when the geometry also has Z: geotini's XYZM
 *       becomes a JTS coordinate sequence of dimension 4 with 1 measure, and
 *       back. geotini can't hold M without Z, so a JTS XYM geometry is
 *       converted without its M values.
 *   <li>A JTS {@code LinearRing} on its own becomes a geotini LineString.
 *   <li>JTS needs closed polygon rings, of at least 3 positions in JTS 1.20
 *       ({@code LinearRing.MINIMUM_VALID_SIZE}). A geotini ring that isn't
 *       closed is closed by repeating its first position, so it comes back
 *       one position longer. A ring JTS still refuses (too short, or an empty
 *       outer ring with holes) throws JTS's IllegalArgumentException.
 *   <li>The SRID and precision model are the GeometryFactory's; geotini
 *       strings don't carry either.
 * </ul>
 */
public final class GeotiniJts {
  private static final GeometryFactory DEFAULT = new GeometryFactory();

  private GeotiniJts() {}

  /**
   * Encodes a JTS geometry.
   *
   * @param g the geometry
   * @param options the options
   * @return the string
   * @throws io.github.duoquote.geotini.GeotiniException for input the format can't hold
   */
  public static String encode(org.locationtech.jts.geom.Geometry g, Options options) {
    return Geotini.encode(fromJts(g), options);
  }

  /**
   * Encodes a JTS geometry at precision 5.
   *
   * @param g the geometry
   * @return the string
   * @throws io.github.duoquote.geotini.GeotiniException for input the format can't hold
   */
  public static String encode(org.locationtech.jts.geom.Geometry g) {
    return Geotini.encode(fromJts(g));
  }

  /**
   * Decodes a string into a JTS geometry made by a default GeometryFactory.
   *
   * @param s the string
   * @return the geometry
   * @throws io.github.duoquote.geotini.GeotiniException with the code of the
   *     first rule the string breaks
   */
  public static org.locationtech.jts.geom.Geometry decode(String s) {
    return toJts(Geotini.decode(s), DEFAULT);
  }

  /**
   * Decodes a string into a JTS geometry made by the given factory.
   *
   * @param s the string
   * @param factory the factory
   * @return the geometry
   * @throws io.github.duoquote.geotini.GeotiniException with the code of the
   *     first rule the string breaks
   */
  public static org.locationtech.jts.geom.Geometry decode(String s, GeometryFactory factory) {
    return toJts(Geotini.decode(s), factory);
  }

  /**
   * Decodes a string into a JTS geometry made by the given factory, with
   * decoder options: a required check, and limits on the length of the
   * string and on what it holds. Set the limits for strings from outside.
   *
   * @param s the string
   * @param options the decoder's options, or null for the defaults
   * @param factory the factory
   * @return the geometry
   * @throws io.github.duoquote.geotini.GeotiniException with the code of the
   *     first rule the string breaks, or {@code LIMIT_EXCEEDED}
   */
  public static org.locationtech.jts.geom.Geometry decode(String s, DecodeOptions options, GeometryFactory factory) {
    return toJts(Geotini.decode(s, options), factory);
  }

  // ------------------------------------------------------------------ binary values

  /**
   * Encodes a JTS geometry as a geotini binary value (SPEC.md section 23):
   * the bits of its string, 8 to a byte. For a {@code bytea} or {@code BLOB}
   * column where WKB would otherwise go.
   *
   * @param g the geometry
   * @param options the options
   * @return the value
   * @throws io.github.duoquote.geotini.GeotiniException for input the format can't hold
   */
  public static byte[] encodeBytes(org.locationtech.jts.geom.Geometry g, Options options) {
    return Geotini.encodeBytes(fromJts(g), options);
  }

  /**
   * Encodes a JTS geometry as a binary value at precision 5.
   *
   * @param g the geometry
   * @return the value
   * @throws io.github.duoquote.geotini.GeotiniException for input the format can't hold
   */
  public static byte[] encodeBytes(org.locationtech.jts.geom.Geometry g) {
    return Geotini.encodeBytes(fromJts(g));
  }

  /**
   * Decodes a binary value into a JTS geometry made by a default GeometryFactory.
   *
   * @param value the value
   * @return the geometry
   * @throws io.github.duoquote.geotini.GeotiniException with the code of the
   *     first rule the value breaks
   */
  public static org.locationtech.jts.geom.Geometry decodeBytes(byte[] value) {
    return toJts(Geotini.decodeBytes(value), DEFAULT);
  }

  /**
   * Decodes a binary value into a JTS geometry made by the given factory.
   *
   * @param value the value
   * @param factory the factory
   * @return the geometry
   * @throws io.github.duoquote.geotini.GeotiniException with the code of the
   *     first rule the value breaks
   */
  public static org.locationtech.jts.geom.Geometry decodeBytes(byte[] value, GeometryFactory factory) {
    return toJts(Geotini.decodeBytes(value), factory);
  }

  /**
   * Decodes a binary value into a JTS geometry made by the given factory,
   * with decoder options. The length limit counts bytes.
   *
   * @param value the value
   * @param options the decoder's options, or null for the defaults
   * @param factory the factory
   * @return the geometry
   * @throws io.github.duoquote.geotini.GeotiniException with the code of the
   *     first rule the value breaks, or {@code LIMIT_EXCEEDED}
   */
  public static org.locationtech.jts.geom.Geometry decodeBytes(byte[] value, DecodeOptions options, GeometryFactory factory) {
    return toJts(Geotini.decodeBytes(value, options), factory);
  }

  // ------------------------------------------------------------------ to JTS

  /**
   * Converts a geotini geometry with a default GeometryFactory.
   *
   * @param g the geometry
   * @return the JTS geometry
   */
  public static org.locationtech.jts.geom.Geometry toJts(Geometry g) {
    return toJts(g, DEFAULT);
  }

  /**
   * Converts a geotini geometry with the given factory.
   *
   * @param g the geometry
   * @param f the factory
   * @return the JTS geometry
   * @throws IllegalArgumentException for a polygon ring JTS can't hold
   */
  public static org.locationtech.jts.geom.Geometry toJts(Geometry g, GeometryFactory f) {
    switch (g.type()) {
      case POINT: {
        Point p = (Point) g;
        if (p.isEmpty()) return f.createPoint();
        return f.createPoint(sequence(Coords.of(p.coordinates()), f, false));
      }
      case LINE_STRING:
        return f.createLineString(sequence(((LineString) g).coordinates(), f, false));
      case MULTI_POINT: {
        Coords c = ((MultiPoint) g).coordinates();
        org.locationtech.jts.geom.Point[] pts = new org.locationtech.jts.geom.Point[c.size()];
        for (int i = 0; i < pts.length; i++) pts[i] = f.createPoint(sequence(Coords.of(c.position(i)), f, false));
        return f.createMultiPoint(pts);
      }
      case MULTI_LINE_STRING: {
        List<Coords> ls = ((MultiLineString) g).lines();
        org.locationtech.jts.geom.LineString[] out = new org.locationtech.jts.geom.LineString[ls.size()];
        for (int i = 0; i < out.length; i++) out[i] = f.createLineString(sequence(ls.get(i), f, false));
        return f.createMultiLineString(out);
      }
      case POLYGON:
        return polygon((Polygon) g, f);
      case MULTI_POLYGON: {
        List<Polygon> ps = ((MultiPolygon) g).polygons();
        org.locationtech.jts.geom.Polygon[] out = new org.locationtech.jts.geom.Polygon[ps.size()];
        for (int i = 0; i < out.length; i++) out[i] = polygon(ps.get(i), f);
        return f.createMultiPolygon(out);
      }
      default: {
        List<Geometry> gs = ((GeometryCollection) g).geometries();
        org.locationtech.jts.geom.Geometry[] out = new org.locationtech.jts.geom.Geometry[gs.size()];
        for (int i = 0; i < out.length; i++) out[i] = toJts(gs.get(i), f);
        return f.createGeometryCollection(out);
      }
    }
  }

  private static org.locationtech.jts.geom.Polygon polygon(Polygon p, GeometryFactory f) {
    List<Coords> rings = p.rings();
    if (rings.isEmpty()) return f.createPolygon();
    LinearRing shell = f.createLinearRing(sequence(rings.get(0), f, true));
    LinearRing[] holes = new LinearRing[rings.size() - 1];
    for (int i = 1; i < rings.size(); i++) holes[i - 1] = f.createLinearRing(sequence(rings.get(i), f, true));
    return f.createPolygon(shell, holes);
  }

  /** A JTS sequence of the positions, closed by repeating the first one when close is set and they aren't. */
  private static CoordinateSequence sequence(Coords c, GeometryFactory f, boolean close) {
    int n = c.size(), d = c.dimension();
    boolean addFirst = false;
    if (close && n > 0) {
      for (int j = 0; j < d; j++) {
        if (Double.doubleToLongBits(c.get(0, j)) != Double.doubleToLongBits(c.get(n - 1, j))) {
          addFirst = true;
          break;
        }
      }
    }
    int size = addFirst ? n + 1 : n;
    CoordinateSequence s = f.getCoordinateSequenceFactory().create(size, d, d == 4 ? 1 : 0);
    for (int i = 0; i < size; i++) {
      int at = i < n ? i : 0;
      s.setOrdinate(i, CoordinateSequence.X, c.x(at));
      s.setOrdinate(i, CoordinateSequence.Y, c.y(at));
      if (d >= 3) s.setOrdinate(i, CoordinateSequence.Z, c.get(at, 2));
      if (d == 4) s.setOrdinate(i, CoordinateSequence.M, c.get(at, 3));
    }
    return s;
  }

  // ------------------------------------------------------------------ from JTS

  /**
   * Converts a JTS geometry. See the class description for Z and M.
   *
   * @param g the JTS geometry
   * @return the geotini geometry
   * @throws IllegalArgumentException for a JTS geometry type other than the
   *     seven GeoJSON ones and LinearRing
   */
  public static Geometry fromJts(org.locationtech.jts.geom.Geometry g) {
    if (g == null) throw new NullPointerException("geometry");
    boolean[] zm = new boolean[2];
    scan(g, zm);
    // Without Z there's no M: geotini can't write XYM.
    int d = zm[0] ? (zm[1] ? 4 : 3) : 2;
    return convert(g, d);
  }

  /** Whether any coordinate has a Z (zm[0]) or an M (zm[1]) that isn't NaN. */
  private static void scan(org.locationtech.jts.geom.Geometry g, boolean[] zm) {
    if (g instanceof org.locationtech.jts.geom.GeometryCollection) {
      for (int i = 0; i < g.getNumGeometries(); i++) scan(g.getGeometryN(i), zm);
    } else if (g instanceof org.locationtech.jts.geom.Polygon) {
      org.locationtech.jts.geom.Polygon p = (org.locationtech.jts.geom.Polygon) g;
      scan(p.getExteriorRing().getCoordinateSequence(), zm);
      for (int i = 0; i < p.getNumInteriorRing(); i++) scan(p.getInteriorRingN(i).getCoordinateSequence(), zm);
    } else if (g instanceof org.locationtech.jts.geom.LineString) {
      scan(((org.locationtech.jts.geom.LineString) g).getCoordinateSequence(), zm);
    } else if (g instanceof org.locationtech.jts.geom.Point) {
      scan(((org.locationtech.jts.geom.Point) g).getCoordinateSequence(), zm);
    }
  }

  private static void scan(CoordinateSequence s, boolean[] zm) {
    boolean z = s.hasZ(), m = s.hasM();
    for (int i = 0; i < s.size() && (z || m); i++) {
      if (z && !Double.isNaN(s.getZ(i))) {
        zm[0] = true;
        z = false;
      }
      if (m && !Double.isNaN(s.getM(i))) {
        zm[1] = true;
        m = false;
      }
    }
  }

  private static Coords coords(CoordinateSequence s, int d) {
    int n = s.size();
    double[] v = new double[n * d];
    for (int i = 0; i < n; i++) {
      v[i * d] = s.getX(i);
      v[i * d + 1] = s.getY(i);
      if (d >= 3) v[i * d + 2] = s.getZ(i);
      if (d == 4) v[i * d + 3] = s.getM(i);
    }
    return n == 0 ? Coords.empty(d) : Coords.ofFlat(v, d);
  }

  private static Polygon polygon(org.locationtech.jts.geom.Polygon p, int d) {
    if (p.isEmpty()) return Polygon.empty();
    List<Coords> rings = new ArrayList<>();
    rings.add(coords(p.getExteriorRing().getCoordinateSequence(), d));
    for (int i = 0; i < p.getNumInteriorRing(); i++) rings.add(coords(p.getInteriorRingN(i).getCoordinateSequence(), d));
    return Polygon.of(rings);
  }

  private static Geometry convert(org.locationtech.jts.geom.Geometry g, int d) {
    if (g instanceof org.locationtech.jts.geom.Point) {
      org.locationtech.jts.geom.Point p = (org.locationtech.jts.geom.Point) g;
      if (p.isEmpty()) return Point.empty();
      return Point.of(coords(p.getCoordinateSequence(), d).position(0));
    }
    if (g instanceof org.locationtech.jts.geom.LineString) {
      return LineString.of(coords(((org.locationtech.jts.geom.LineString) g).getCoordinateSequence(), d));
    }
    if (g instanceof org.locationtech.jts.geom.Polygon) return polygon((org.locationtech.jts.geom.Polygon) g, d);
    if (g instanceof org.locationtech.jts.geom.MultiPoint) {
      int n = g.getNumGeometries();
      double[] v = new double[n * d];
      for (int i = 0; i < n; i++) {
        org.locationtech.jts.geom.Point p = (org.locationtech.jts.geom.Point) g.getGeometryN(i);
        if (p.isEmpty()) throw new IllegalArgumentException("a MultiPoint with an empty Point can't be written as GeoJSON");
        coords(p.getCoordinateSequence(), d).copyTo(v, i * d);
      }
      return MultiPoint.of(n == 0 ? Coords.empty(d) : Coords.ofFlat(v, d));
    }
    if (g instanceof org.locationtech.jts.geom.MultiLineString) {
      List<Coords> ls = new ArrayList<>();
      for (int i = 0; i < g.getNumGeometries(); i++) {
        ls.add(coords(((org.locationtech.jts.geom.LineString) g.getGeometryN(i)).getCoordinateSequence(), d));
      }
      return MultiLineString.of(ls);
    }
    if (g instanceof org.locationtech.jts.geom.MultiPolygon) {
      List<Polygon> ps = new ArrayList<>();
      for (int i = 0; i < g.getNumGeometries(); i++) ps.add(polygon((org.locationtech.jts.geom.Polygon) g.getGeometryN(i), d));
      return MultiPolygon.of(ps);
    }
    if (g instanceof org.locationtech.jts.geom.GeometryCollection) {
      List<Geometry> gs = new ArrayList<>();
      for (int i = 0; i < g.getNumGeometries(); i++) gs.add(convert(g.getGeometryN(i), d));
      return GeometryCollection.of(gs);
    }
    throw new IllegalArgumentException("unsupported JTS geometry type " + g.getGeometryType());
  }
}
