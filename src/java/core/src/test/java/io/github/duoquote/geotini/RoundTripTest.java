package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Property tests with a seeded generator: whatever the geometry and options,
 * decoding the string gives each coordinate rounded half away from zero to
 * its precision, divided by 10^precision, bit for bit.
 */
class RoundTripTest {
  private static double q(double x, int p) {
    // (long) drops a negative zero, as the decoder never returns one.
    return (double) (long) Tables.roundHalfAway(x * Tables.POW10[p]) / Tables.POW10[p];
  }

  /** The geometry each coordinate rounded as the decoder will return it, with closed paths' last position copied from the first. */
  private static Coords expect(Coords c, Options o) {
    int n = c.size(), d = c.dim;
    double[] v = new double[c.v.length];
    for (int i = 0; i < n; i++) {
      v[i * d] = q(c.v[i * d], o.precision());
      v[i * d + 1] = q(c.v[i * d + 1], o.precision());
      if (d >= 3) v[i * d + 2] = q(c.v[i * d + 2], o.zPrecision());
      if (d == 4) v[i * d + 3] = q(c.v[i * d + 3], o.mPrecision());
    }
    return new Coords(v, d);
  }

  private static List<Coords> expect(List<Coords> cs, Options o) {
    List<Coords> out = new ArrayList<>();
    for (Coords c : cs) out.add(expect(c, o));
    return out;
  }

  static Geometry expect(Geometry g, Options o) {
    switch (g.type()) {
      case POINT: {
        Point p = (Point) g;
        if (p.isEmpty()) return p;
        return new Point(expect(new Coords(p.pos, p.pos.length), o).v);
      }
      case LINE_STRING:
        return new LineString(expect(((LineString) g).coords, o));
      case MULTI_POINT:
        return new MultiPoint(expect(((MultiPoint) g).coords, o));
      case MULTI_LINE_STRING:
        return new MultiLineString(expect(((MultiLineString) g).lines, o));
      case POLYGON:
        return new Polygon(expect(((Polygon) g).rings, o));
      case MULTI_POLYGON: {
        List<Polygon> ps = new ArrayList<>();
        for (Polygon p : ((MultiPolygon) g).polygons) ps.add(new Polygon(expect(p.rings, o)));
        return new MultiPolygon(ps);
      }
      default: {
        List<Geometry> gs = new ArrayList<>();
        for (Geometry m : ((GeometryCollection) g).geometries) gs.add(expect(m, o));
        return new GeometryCollection(gs);
      }
    }
  }

  @Test
  void randomGeometries() {
    Gen gen = new Gen(42);
    int n = Integer.getInteger("geotini.roundtrip", 4000), done = 0, refused = 0;
    for (int i = 0; i < n; i++) {
      Options o = gen.options();
      Geometry g = gen.geometry(o.precision(), gen.dim(), 0);
      String s;
      try {
        s = Geotini.encode(g, o);
      } catch (GeotiniException e) {
        assertEquals(GeotiniException.Code.COORDINATE_TOO_LARGE, e.code(), g.toString());
        refused++;
        continue;
      }
      TestUtil.sameGeometry(expect(g, o), Geotini.decode(s), s);
      // Whatever the encoder, the canonical string of its string is what favor "size" writes.
      assertEquals(Geotini.encode(g, o.toBuilder().favor(Favor.SIZE).build()), Geotini.canonical(s), s);
      done++;
    }
    assertTrue(done > n * 3 / 4, done + " round trips, " + refused + " refused");
  }

  @Test
  void randomLines() {
    Gen gen = new Gen(43);
    for (int i = 0; i < 3000; i++) {
      Options o = gen.options();
      int d = gen.dim();
      double[][] pts = gen.path(gen.length(), o.precision(), d, gen.chance(0.2));
      double[][] latLng = new double[pts.length][];
      for (int j = 0; j < pts.length; j++) {
        latLng[j] = pts[j].clone();
        latLng[j][0] = pts[j][1];
        latLng[j][1] = pts[j][0];
      }
      String s;
      try {
        s = Geotini.encodeLine(latLng, o);
      } catch (GeotiniException e) {
        assertEquals(GeotiniException.Code.COORDINATE_TOO_LARGE, e.code());
        continue;
      }
      Coords want = expect(Coords.of(latLng.length == 0 ? new double[0][] : latLng), o);
      double[][] got = Geotini.decodeLine(s);
      TestUtil.sameLine(want.toArray(), got, s);
      FlatLine flat = Geotini.decodeLineFlat(s);
      assertEquals(got.length, flat.size());
      // One line, one string: through encode the same line gives the same
      // string, at every setting (SPEC.md section 16.1).
      assertEquals(s, Geotini.encode(LineString.of(Coords.of(pts.length == 0 ? new double[0][] : pts)), o), o.toString());
      // Its canonical string holds the same line.
      String c = Geotini.canonical(s);
      TestUtil.sameLine(got, Geotini.decodeLine(c), s + " canonical");
      if (o.favor() == Favor.SIZE) assertEquals(s, c);
    }
  }

  @Test
  void everyTypeAndEmpty() {
    Coords sq = Coords.of(new double[][] {{0, 0}, {0.001, 0}, {0.001, 0.001}, {0, 0.001}, {0, 0}});
    Coords hole = Coords.of(new double[][] {{0.0002, 0.0002}, {0.0004, 0.0002}, {0.0004, 0.0004}, {0.0002, 0.0002}});
    Geometry[] gs = {
      Point.empty(),
      Point.of(13.40495, 52.52001),
      Point.of(13.4, 52.5, 34.5),
      Point.of(13.4, 52.5, 34.5, 1700000000),
      LineString.of(Coords.empty()),
      LineString.of(new double[][] {{1, 2}}),
      LineString.of(new double[][] {{1, 2}, {1, 2}}),
      LineString.of(new double[][] {{-120.2, 38.5}, {-120.95, 40.7}, {-126.453, 43.252}}),
      MultiPoint.of(Coords.empty()),
      MultiPoint.of(new double[][] {{1, 2}, {3, 4}, {1, 2}}),
      MultiLineString.of(),
      MultiLineString.of(Coords.empty(), sq),
      Polygon.empty(),
      Polygon.of(sq, hole),
      Polygon.of(Coords.of(new double[][] {{0, 0}, {1, 0}, {1, 1}})),
      Polygon.of(Coords.empty()),
      MultiPolygon.of(),
      MultiPolygon.of(Polygon.of(sq), Polygon.empty(), Polygon.of(sq, hole)),
      GeometryCollection.of(),
      GeometryCollection.of(Point.empty(), GeometryCollection.of(LineString.of(sq)), Polygon.of(sq)),
    };
    for (Geometry g : gs) {
      for (int p = 0; p < 16; p++) {
        for (Favor f : Favor.values()) {
          for (Checksum cs : Checksum.values()) {
            Options o = Options.builder().precision(p).favor(f).checksum(cs).build();
            String s;
            try {
              s = Geotini.encode(g, o);
            } catch (GeotiniException e) {
              // M = 1.7e9 at precision 6 and up, or Z = 34.5 at 14 and up, is past 2^50.
              assertEquals(GeotiniException.Code.COORDINATE_TOO_LARGE, e.code());
              assertTrue(p >= 6, g + " " + o);
              continue;
            }
            TestUtil.sameGeometry(expect(g, o), Geotini.decode(s), g + " " + o);
            assertEquals(g.isEmpty(), Geotini.decode(s).isEmpty());
            // Every encoder's string has the canonical string as its canonical form.
            assertEquals(Geotini.encode(g, o.toBuilder().favor(Favor.SIZE).build()), Geotini.canonical(s), g + " " + o);
            // A string with a check of either kind satisfies a reader that requires one.
            if (cs != Checksum.NONE) {
              TestUtil.sameGeometry(expect(g, o), Geotini.decode(s, DecodeOptions.builder().requireChecksum(true).build()), g + " " + o);
            }
          }
        }
      }
    }
  }

  @Test
  void neverNegativeZero() {
    Geometry g = LineString.of(new double[][] {{-0.0, -0.0}, {-0.000001, 0.000001}, {1, 1}});
    for (int p = 0; p < 16; p++) {
      Geometry back = Geotini.decode(Geotini.encode(g, Options.precision(p)));
      for (double v : ((LineString) back).coordinates().toFlatArray()) {
        assertTrue(Double.doubleToRawLongBits(v) != Double.doubleToRawLongBits(-0.0), "precision " + p);
      }
    }
  }

  /** Values within an ulp of .5 at their precision, where a fused multiply-add would round the other way. */
  @Test
  void halfway() {
    double[][] cases = {{48.05, 1}, {0.15, 1}, {1.005, 2}, {2.675, 2}, {-48.05, 1}, {0.49999999999999994, 0}, {-0.5, 0}, {2.5, 0}};
    for (double[] c : cases) {
      int p = (int) c[1];
      Geometry back = Geotini.decode(Geotini.encode(Point.of(c[0], c[0]), Options.precision(p)));
      TestUtil.sameBits(q(c[0], p), ((Point) back).x(), c[0] + " at " + p);
    }
    // 48.05 is just below 48.05, and so is its exact product with 10, but the
    // product rounds to 480.5 as a double, which rounds to 481. A fused
    // multiply-add skips that rounding and gives 480.
    assertEquals(481, (long) Tables.roundHalfAway(48.05 * 10));
  }
}
