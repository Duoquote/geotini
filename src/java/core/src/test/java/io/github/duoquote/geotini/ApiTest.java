package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

/** The public API: SPEC.md's own strings, options, errors, GeoJSON, immutability and threads. */
class ApiTest {
  private static Code code(Executable e) {
    return assertThrows(GeotiniException.class, e).code();
  }

  /** SPEC.md section 21. */
  @Test
  void conformanceStrings() {
    String[][] cases = {
      {"A", "{\"type\":\"Point\",\"coordinates\":[]}"},
      {"Cxl1A1Z-A", "{\"type\":\"Point\",\"coordinates\":[0,0]}"},
      {"D2QXD4XuAA", "{\"type\":\"Point\",\"coordinates\":[-180,-90]}"},
      {"w__________8", "{\"type\":\"Point\",\"coordinates\":[180,90]}"},
      {"DZqSC6hPP", "{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}"},
      {"HAZGCClk6a", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}"},
      {"4EB3qpcY", "{\"type\":\"Point\",\"coordinates\":[13.4,52.5]}"},
      {"4LBbvrwgDd9eEA", "{\"type\":\"Point\",\"coordinates\":[500,500]}"},
      {"4MQLAZGCClk6aKrI", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008,34.5]}"},
      {"4MFgMjBBSydNAh6svhg", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}"},
      {"IQ", "{\"type\":\"LineString\",\"coordinates\":[]}"},
      {"ISzHfA1yYg", "{\"type\":\"LineString\",\"coordinates\":[[1,2]]}"},
      {"IyzHfA1yYg", "{\"type\":\"LineString\",\"coordinates\":[[1,2],[1,2]]}"},
      {"IUxl1A1Z-Aeg", "{\"type\":\"LineString\",\"coordinates\":[[0,0],[0.00001,0.00001]]}"},
      {"QQ", "{\"type\":\"Polygon\",\"coordinates\":[]}"},
      {"TcscPQarw4FggA4", "{\"type\":\"Polygon\",\"coordinates\":[[[-0.1,51.5],[-0.0996,51.5],[-0.0996,51.5003],[-0.1,51.5003],[-0.1,51.5]]]}"},
      {"5KgVsZdQNWfgACEQAADUAYagAAA", "{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[1,0],[1,1]]]}"},
      {"kUljLqBqz8AmHg", "{\"type\":\"MultiLineString\",\"coordinates\":[[[0,0]],[[0.00001,-0.00002]]]}"},
      {"pA", "{\"type\":\"GeometryCollection\",\"geometries\":[]}"},
      {"pQsx3wNcmICKAElhqAhqA", "{\"type\":\"GeometryCollection\",\"geometries\":[{\"type\":\"Point\",\"coordinates\":[1,2]},{\"type\":\"LineString\",\"coordinates\":[[1,2],[3,4]]}]}"},
    };
    for (String[] c : cases) assertEquals(c[1], Geotini.decodeToGeoJson(c[0]), c[0]);
  }

  /** SPEC.md section 20: the default encoder's strings for the worked examples. */
  @Test
  void workedExamples() {
    assertEquals("DZqSC6hPP", Geotini.encodeGeoJson("{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}"));
    assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4", Geotini.encodeGeoJson("{\"type\":\"LineString\",\"coordinates\":[[-120.2,38.5],[-120.95,40.7],[-126.453,43.252]]}"));
    assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4", Geotini.encodeLine(new double[][] {{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}));
    assertEquals("TKxjLqBqz8AWAhCAYVzz5RyEHA", Geotini.encodeGeoJson("{\"type\":\"Polygon\",\"coordinates\":["
        + "[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}"));
    assertEquals("bVutuzxsmyoHAgQDxycntLEBBI", Geotini.encodeGeoJson("{\"type\":\"MultiPolygon\",\"coordinates\":["
        + "[[[2.3522,48.8566],[2.3532,48.8566],[2.3532,48.8572],[2.3522,48.8566]]],"
        + "[[[2.3541,48.857],[2.3546,48.857],[2.3546,48.8575],[2.3541,48.8575],[2.3541,48.857]]]]}"));
    assertEquals("U6-EgwypdYOSOLEubRTJXU", Geotini.encodeGeoJson("{\"type\":\"Polygon\",\"coordinates\":[[[14.42267,50.085635],"
        + "[14.422729,50.085679],[14.42269,50.085718],[14.422664,50.085719],[14.422621,50.085681],[14.42267,50.085635]]]}",
        Options.precision(6)));
    // A Feature is read as its geometry.
    assertEquals("DZqSC6hPP", Geotini.encodeGeoJson("{\"type\":\"Feature\",\"properties\":{\"a\":[1,{}]},"
        + "\"geometry\":{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}}"));
    assertEquals("4MQLAZGCClk6aKrI", Geotini.encode(Point.of(13.404954, 52.520008, 34.5),
        Options.builder().precision(6).zPrecision(1).build()));
    assertEquals("4MFgMjBBSydNAh6svhg", Geotini.encode(Point.of(13.404954, 52.520008),
        Options.builder().precision(6).checksum(true).build()));
  }

  @Test
  void decodeLine() {
    double[][] pts = Geotini.decodeLine("JXO9tgHjZgAJOtsCSe-KJgFAo4");
    assertArrayEquals(new double[] {38.5, -120.2}, pts[0]);
    assertArrayEquals(new double[] {43.252, -126.453}, pts[2]);
    FlatLine f = Geotini.decodeLineFlat("JXO9tgHjZgAJOtsCSe-KJgFAo4");
    assertEquals(3, f.size());
    assertEquals(2, f.dimension());
    assertEquals(40.7, f.lat(1));
    assertEquals(-120.95, f.lng(1));
    assertEquals(Code.WRONG_TYPE, code(() -> Geotini.decodeLine("DZqSC6hPP")));
    assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4",
        Geotini.encodeLineFlat(new double[] {38.5, -120.2, 40.7, -120.95, 43.252, -126.453}, 2, Options.DEFAULT));
  }

  @Test
  void options() {
    Options o = Options.builder().precision(6).zPrecision(2).checksum(true).favor(Favor.SIZE).build();
    assertEquals(6, o.precision());
    assertEquals(2, o.zPrecision());
    assertEquals(6, o.mPrecision());
    assertTrue(o.checksum());
    assertEquals(Favor.SIZE, o.favor());
    assertEquals(o, o.toBuilder().build());
    assertEquals(5, Options.DEFAULT.precision());
    assertEquals(Code.INVALID_PRECISION, code(() -> Options.precision(16)));
    assertEquals(Code.INVALID_PRECISION, code(() -> Options.builder().precision(-1)));
    assertEquals(Code.INVALID_PRECISION, code(() -> Options.builder().mPrecision(99)));
  }

  @Test
  void encodeErrors() {
    assertEquals(Code.INVALID_COORDINATE, code(() -> Geotini.encode(Point.of(Double.NaN, 0))));
    assertEquals(Code.INVALID_COORDINATE, code(() -> Geotini.encode(LineString.of(new double[][] {{0, 0}, {Double.POSITIVE_INFINITY, 1}}))));
    assertEquals(Code.INVALID_COORDINATE, code(() -> Geotini.encode(Point.of(1e308, 0), Options.precision(15))));
    assertEquals(Code.COORDINATE_TOO_LARGE, code(() -> Geotini.encode(Point.of(1e10, 0), Options.precision(8))));
    assertEquals(Code.COORDINATE_TOO_LARGE, code(() -> Geotini.encodeLine(new double[][] {{0, 0, 1e20}})));
    assertEquals(Code.DIMENSION_MISMATCH, code(() -> Coords.of(new double[][] {{0, 0}, {1, 1, 1}})));
    assertEquals(Code.DIMENSION_MISMATCH, code(() -> Geotini.encode(MultiLineString.of(Coords.of(new double[][] {{0, 0}}), Coords.of(new double[][] {{0, 0, 1}})))));
    assertEquals(Code.DIMENSION_MISMATCH, code(() -> Geotini.encodeLine(new double[][] {{0, 0}, {1, 1, 1}})));
    assertEquals(Code.INVALID_GEOMETRY, code(() -> Geotini.encodeLine(new double[][] {{0}})));
    assertEquals(Code.INVALID_GEOMETRY, code(() -> Point.of(new double[] {1, 2, 3, 4, 5})));
    assertEquals(Code.INVALID_GEOMETRY, code(() -> Geotini.encode(null)));
    assertEquals(Code.INVALID_GEOMETRY, code(() -> Coords.ofFlat(new double[] {1, 2, 3}, 2)));
    assertFalse(Code.INVALID_COORDINATE.isSpecCode());
    assertTrue(Code.TRUNCATED.isSpecCode());
  }

  @Test
  void decodeErrors() {
    assertEquals(Code.TRUNCATED, code(() -> Geotini.decode("")));
    assertEquals(Code.BAD_CHARACTER, code(() -> Geotini.decode("DZqSC6hP.")));
    assertEquals(Code.BAD_CHARACTER, code(() -> Geotini.decode("DZqSC6hPé")));
    assertEquals(Code.BAD_CHARACTER, code(() -> Geotini.decode("DZqS C6hP")));
    assertEquals(Code.UNSUPPORTED_VERSION, code(() -> Geotini.decode("8AAA")));
    assertEquals(Code.TRUNCATED, code(() -> Geotini.decode("DZqSC6hP")));
    GeotiniException e = assertThrows(GeotiniException.class, () -> Geotini.decode("DZqSC6hP"));
    assertTrue(e.getMessage().contains("TRUNCATED"), e.getMessage());
  }

  @Test
  void geoJson() {
    String text = "{\"type\":\"GeometryCollection\",\"geometries\":[{\"type\":\"Point\",\"coordinates\":[1.5,-2,3]},"
        + "{\"type\":\"MultiPolygon\",\"coordinates\":[[[[0,0],[1,0],[1,1],[0,0]]],[]]}]}";
    Geometry g = GeoJson.parse(text);
    assertEquals(text, GeoJson.write(g));
    assertEquals(g, GeoJson.parse(g.toGeoJson()));
    assertEquals(g.hashCode(), GeoJson.parse(text).hashCode());
    assertEquals(" spaced ", ((String) Json.parse(" \" spaced \" ")));
    assertEquals("a\"bé", Json.parse("\"a\\\"b\\u00e9\""));
    assertEquals(Code.INVALID_GEOJSON, code(() -> GeoJson.parse("{\"type\":\"Pointy\",\"coordinates\":[1,2]}")));
    assertEquals(Code.INVALID_GEOJSON, code(() -> GeoJson.parse("{\"type\":\"Point\",\"coordinates\":[1,2]")));
    assertEquals(Code.INVALID_GEOJSON, code(() -> GeoJson.parse("{\"type\":\"Point\",\"coordinates\":[1,\"2\"]}")));
    assertEquals(Code.INVALID_GEOJSON, code(() -> GeoJson.parse("[1,2]")));
    assertEquals(Code.INVALID_GEOJSON, code(() -> GeoJson.parse("01")));
    StringBuilder deep = new StringBuilder();
    for (int i = 0; i < 100_000; i++) deep.append('[');
    assertEquals(Code.INVALID_GEOJSON, code(() -> GeoJson.parse(deep.toString())));
    assertEquals(Code.INVALID_GEOMETRY, code(() -> GeoJson.parse("{\"type\":\"Point\",\"coordinates\":[1]}")));
    // Numbers as JavaScript writes them.
    StringBuilder sb = new StringBuilder();
    for (double v : new double[] {0, -0.0, 13, 13.5, 1e-7, 0.000001, 1.5e-5, 1e21, 123456789012.5, -0.1}) {
      GeoJson.number(sb, v);
      sb.append(' ');
    }
    assertEquals("0 0 13 13.5 1e-7 0.000001 0.000015 1e+21 123456789012.5 -0.1 ", sb.toString());
  }

  @Test
  void immutability() {
    double[][] in = {{1, 2}, {3, 4}};
    Coords c = Coords.of(in);
    in[0][0] = 99;
    assertEquals(1, c.x(0));
    c.toArray()[0][0] = 99;
    c.toFlatArray()[0] = 99;
    c.position(0)[0] = 99;
    assertEquals(1, c.x(0));
    Point p = Point.of(new double[] {1, 2});
    p.coordinates()[0] = 99;
    assertEquals(1, p.x());
    Polygon poly = Polygon.of(c);
    assertThrows(UnsupportedOperationException.class, () -> poly.rings().clear());
    List<Coords> rings = new ArrayList<>();
    rings.add(c);
    Polygon fromList = Polygon.of(rings);
    rings.clear();
    assertEquals(1, fromList.rings().size());
    assertEquals(Double.NaN, c.z(0));
    assertEquals(Double.NaN, Point.of(1, 2).m());
    assertEquals(3, Point.of(1, 2, 3).z());
    assertNotEquals(Point.of(0.0, 0), Point.of(-0.0, 0));
  }

  @Test
  void threads() throws Exception {
    Gen g = new Gen(11);
    List<Geometry> gs = new ArrayList<>();
    List<Options> os = new ArrayList<>();
    List<String> want = new ArrayList<>();
    for (int i = 0; i < 400; i++) {
      Options o = g.options();
      Geometry geo = g.geometry(o.precision(), g.dim(), 0);
      try {
        want.add(Geotini.encode(geo, o));
        gs.add(geo);
        os.add(o);
      } catch (GeotiniException e) {
        // out of range
      }
    }
    ExecutorService pool = Executors.newFixedThreadPool(8);
    try {
      List<Future<?>> fs = new ArrayList<>();
      for (int t = 0; t < 8; t++) {
        final int seed = t;
        fs.add(pool.submit(() -> {
          for (int round = 0; round < 5; round++) {
            for (int k = 0; k < gs.size(); k++) {
              int i = (k * 7 + seed * 13 + round) % gs.size();
              String s = Geotini.encode(gs.get(i), os.get(i));
              assertEquals(want.get(i), s);
              assertEquals(Geotini.decode(want.get(i)), Geotini.decode(s));
            }
          }
          return null;
        }));
      }
      for (Future<?> f : fs) f.get(5, TimeUnit.MINUTES);
    } finally {
      pool.shutdownNow();
    }
  }
}
