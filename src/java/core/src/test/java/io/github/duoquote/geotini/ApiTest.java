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
      {"wvwfrf5qsDv8", "{\"type\":\"Point\",\"coordinates\":[180,90]}"},
      {"DZqSC6hPP", "{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}"},
      {"HAZGCClk6a", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}"},
      {"4EBt5mwg", "{\"type\":\"Point\",\"coordinates\":[13.4,52.5]}"},
      {"4LBbvrwgDd9eEA", "{\"type\":\"Point\",\"coordinates\":[500,500]}"},
      {"4MQLAZGCClk6aKrI", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008,34.5]}"},
      {"4MFgMjBBSydNAh6svhg", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}"},
      {"4MDgMjBBSydNArK", "{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}"},
      {"IQ", "{\"type\":\"LineString\",\"coordinates\":[]}"},
      {"ISzHfA1yYg", "{\"type\":\"LineString\",\"coordinates\":[[1,2]]}"},
      {"IyzHfA1yYg", "{\"type\":\"LineString\",\"coordinates\":[[1,2],[1,2]]}"},
      {"IUxl1A1Z-Aeg", "{\"type\":\"LineString\",\"coordinates\":[[0,0],[0.00001,0.00001]]}"},
      {"4lAse_qGNkbvrwmTAACAAKJHC", "{\"type\":\"LineString\",\"coordinates\":[[500000.25,5340000.5],[500012.75,5340007],"
          + "[500025.25,5340013.5],[500037.75,5340020]]}"},
      {"QQ", "{\"type\":\"Polygon\",\"coordinates\":[]}"},
      {"TcscPQarw4FggA4", "{\"type\":\"Polygon\",\"coordinates\":[[[-0.1,51.5],[-0.0996,51.5],[-0.0996,51.5003],[-0.1,51.5003],[-0.1,51.5]]]}"},
      {"5Khq2MuoGrPwABFoAAIagMNQA", "{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[1,0],[1,1]]]}"},
      {"kUljLqBqz8AmHg", "{\"type\":\"MultiLineString\",\"coordinates\":[[[0,0]],[[0.00001,-0.00002]]]}"},
      {"pA", "{\"type\":\"GeometryCollection\",\"geometries\":[]}"},
      {"pQsx3wNcmICKAElhqAhqA", "{\"type\":\"GeometryCollection\",\"geometries\":[{\"type\":\"Point\",\"coordinates\":[1,2]},{\"type\":\"LineString\",\"coordinates\":[[1,2],[3,4]]}]}"},
    };
    for (String[] c : cases) {
      assertEquals(c[1], Geotini.decodeToGeoJson(c[0]), c[0]);
      // Each is canonical.
      assertEquals(c[0], Geotini.canonical(c[0]), c[0]);
    }
    // Spellings that decoded in earlier drafts.
    assertEquals(Code.NON_CANONICAL, code(() -> Geotini.decode("4KQI")));
    assertEquals(Code.NON_CANONICAL, code(() -> Geotini.decode("JSzHfA1yYg")));
    assertEquals(Code.NON_CANONICAL, code(() -> Geotini.decode("IWxl1A1Z-ABJU")));
    assertEquals(Code.NON_CANONICAL, code(() -> Geotini.decode("43xoQ")));
  }

  /** SPEC.md section 20: the canonical strings of the worked examples, and the default encoder's. */
  @Test
  void workedExamples() {
    Options size = Options.builder().favor(Favor.SIZE).build();
    String point = "{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}";
    String line = "{\"type\":\"LineString\",\"coordinates\":[[-120.2,38.5],[-120.95,40.7],[-126.453,43.252]]}";
    String polygon = "{\"type\":\"Polygon\",\"coordinates\":["
        + "[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}";
    String multi = "{\"type\":\"MultiPolygon\",\"coordinates\":["
        + "[[[2.3522,48.8566],[2.3532,48.8566],[2.3532,48.8572],[2.3522,48.8566]]],"
        + "[[[2.3541,48.857],[2.3546,48.857],[2.3546,48.8575],[2.3541,48.8575],[2.3541,48.857]]]]}";
    assertEquals("DZqSC6hPP", Geotini.encodeGeoJson(point, size));
    assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4", Geotini.encodeGeoJson(line, size));
    assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4", Geotini.encodeLine(new double[][] {{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}, size));
    assertEquals("TKxjLqBqz8ABYgECRc8-ULQIUA", Geotini.encodeGeoJson(polygon, size));
    assertEquals("bVutuzxsmyoBYgEPHJye0tAkZA", Geotini.encodeGeoJson(multi, size));
    // The default encoder, as SPEC.md gives it for section 20.3 and as
    // JavaScript writes the others: valid, and the same geometry.
    assertEquals("DZqSC6hPP", Geotini.encodeGeoJson(point));
    assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4", Geotini.encodeGeoJson(line));
    assertEquals("TKxjLqBqz8AWAhCAYVzz5RyEHA", Geotini.encodeGeoJson(polygon));
    assertEquals("bVutuzxsmyoHAgQDxycntLEBBI", Geotini.encodeGeoJson(multi));
    assertEquals("bVutuzxsmyoBYgEPHJye0tAkZA", Geotini.canonical("bVutuzxsmyoHAgQDxycntLEBBI"));
    // A Feature is read as its geometry.
    assertEquals("DZqSC6hPP", Geotini.encodeGeoJson("{\"type\":\"Feature\",\"properties\":{\"a\":[1,{}]},"
        + "\"geometry\":{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}}"));
    assertEquals("4MQLAZGCClk6aKrI", Geotini.encode(Point.of(13.404954, 52.520008, 34.5),
        Options.builder().precision(6).zPrecision(1).build()));
    assertEquals("4MFgMjBBSydNAh6svhg", Geotini.encode(Point.of(13.404954, 52.520008),
        Options.builder().precision(6).checksum(true).build()));
    assertEquals("4MDgMjBBSydNArK", Geotini.encode(Point.of(13.404954, 52.520008),
        Options.builder().precision(6).checksum(Checksum.SHORT).build()));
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
    assertEquals(Checksum.FULL, o.checksum());
    assertEquals(Favor.SIZE, o.favor());
    assertEquals(o, o.toBuilder().build());
    assertEquals(Checksum.SHORT, o.toBuilder().checksum(Checksum.SHORT).build().checksum());
    assertEquals(Checksum.NONE, o.toBuilder().checksum(false).build().checksum());
    assertNotEquals(o, o.toBuilder().checksum(Checksum.SHORT).build());
    assertEquals(5, Options.DEFAULT.precision());
    assertEquals(Checksum.NONE, Options.DEFAULT.checksum());
    // A value that isn't one of an option's values is the caller's error,
    // never a GeotiniException and never read as a default.
    assertThrows(IllegalArgumentException.class, () -> Options.precision(16));
    assertThrows(IllegalArgumentException.class, () -> Options.precision(-1));
    assertThrows(IllegalArgumentException.class, () -> Options.builder().precision(-1));
    assertThrows(IllegalArgumentException.class, () -> Options.builder().zPrecision(-1));
    assertThrows(IllegalArgumentException.class, () -> Options.builder().mPrecision(99));
    assertThrows(NullPointerException.class, () -> Options.builder().checksum((Checksum) null));
    assertThrows(NullPointerException.class, () -> Options.builder().favor(null));
  }

  @Test
  void decodeOptions() {
    DecodeOptions d = DecodeOptions.DEFAULT;
    assertFalse(d.requireChecksum());
    assertEquals(1L << 24, d.maxLength());
    assertEquals(1L << 20, d.maxPositions());
    DecodeOptions o = DecodeOptions.builder().requireChecksum(true).maxLength(0).maxPositions(DecodeOptions.NO_LIMIT).build();
    assertTrue(o.requireChecksum());
    assertEquals(0, o.maxLength());
    assertEquals(Long.MAX_VALUE, o.maxPositions());
    assertEquals(o, o.toBuilder().build());
    assertThrows(IllegalArgumentException.class, () -> DecodeOptions.builder().maxLength(-1));
    assertThrows(IllegalArgumentException.class, () -> DecodeOptions.builder().maxPositions(Long.MIN_VALUE));
    // A required check: either kind satisfies it, and a string without one is CHECKSUM.
    DecodeOptions need = DecodeOptions.builder().requireChecksum(true).build();
    assertEquals(Code.CHECKSUM, code(() -> Geotini.decode("DZqSC6hPP", need)));
    assertEquals(Code.CHECKSUM, code(() -> Geotini.decode("A", need)));
    assertEquals(Point.of(13.404954, 52.520008), Geotini.decode("4MFgMjBBSydNAh6svhg", need));
    assertEquals(Point.of(13.404954, 52.520008), Geotini.decode("4MDgMjBBSydNArK", need));
    // A reserved header is refused as one before the requirement is judged.
    assertEquals(Code.UNSUPPORTED_VERSION, code(() -> Geotini.decode("8AAA", need)));
    // The length comes first of all, before the characters; the empty string is TRUNCATED at any limit.
    DecodeOptions short8 = DecodeOptions.builder().maxLength(8).build();
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decode("DZqSC6hPP", short8)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decode("D!qSC6hPP", short8)));
    assertEquals(Code.TRUNCATED, code(() -> Geotini.decode("", DecodeOptions.builder().maxLength(0).build())));
    assertEquals(Point.of(13.40495, 52.52001), Geotini.decode("DZqSC6hPP", DecodeOptions.builder().maxLength(9).build()));
    // A LineString of n positions counts n + 2, through decodeLine too.
    String line = Geotini.encodeLine(new double[][] {{1, 2}, {3, 4}, {5, 6}});
    DecodeOptions five = DecodeOptions.builder().maxPositions(5).build();
    DecodeOptions four = DecodeOptions.builder().maxPositions(4).build();
    assertEquals(3, Geotini.decodeLine(line, five).length);
    assertEquals(3, ((LineString) Geotini.decode(line, five)).coordinates().size());
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decodeLine(line, four)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decodeLineFlat(line, four)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decode(line, four)));
    // null is the defaults.
    assertEquals(Geotini.decode(line), Geotini.decode(line, null));
    // The default maxLength, which no vector has: 2^24 characters are read, one more isn't.
    char[] as = new char[(1 << 24) + 1];
    java.util.Arrays.fill(as, 'A');
    String longest = new String(as, 0, 1 << 24), over = new String(as);
    assertEquals(Code.TRAILING_DATA, code(() -> Geotini.decode(longest)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decode(over)));
    assertEquals(Code.TRAILING_DATA, code(() -> Geotini.decode(over, DecodeOptions.builder().maxLength(DecodeOptions.NO_LIMIT).build())));
  }

  /** SPEC.md section 16.5, and canonical(str, to). */
  @Test
  void canonical() {
    // The JavaScript default encoder's string for section 20.3 isn't canonical; its canonical string is.
    assertEquals("TKxjLqBqz8ABYgECRc8-ULQIUA", Geotini.canonical("TKxjLqBqz8AWAhCAYVzz5RyEHA"));
    assertEquals("TKxjLqBqz8ABYgECRc8-ULQIUA", Geotini.canonical("TKxjLqBqz8ABYgECRc8-ULQIUA"));
    // A string keeps its own settings; a target replaces them.
    String p6 = "4MFgMjBBSydNAh6svhg";
    assertEquals(p6, Geotini.canonical(p6));
    assertEquals("HAZGCClk6a", Geotini.canonical(p6, Options.precision(6)));
    assertEquals("4MDgMjBBSydNArK", Geotini.canonical(p6, Options.builder().precision(6).checksum(Checksum.SHORT).build()));
    assertEquals("DZqSC6hPP", Geotini.canonical("HAZGCClk6a", Options.precision(5)));
    // Strings of one geometry at different settings meet at a fixed target.
    Options key = Options.precision(5);
    assertEquals(Geotini.canonical("HAZGCClk6a", key), Geotini.canonical(p6, key));
    // The favor of the target can only be the canonical encoder's, and that's judged before the string.
    Options speed = Options.builder().favor(Favor.SPEED).build();
    assertThrows(IllegalArgumentException.class, () -> Geotini.canonical("not a string!", speed));
    assertEquals("DZqSC6hPP", Geotini.canonical(p6, Options.builder().favor(Favor.SIZE).build()));
    // The decoder's options apply to the string.
    assertEquals(Code.CHECKSUM, code(() -> Geotini.canonical("DZqSC6hPP", DecodeOptions.builder().requireChecksum(true).build())));
    assertEquals(Code.TRUNCATED, code(() -> Geotini.canonical("DZqSC6hP")));
    // A geometry that doesn't fit the target fails like encode does.
    assertEquals(Code.COORDINATE_TOO_LARGE, code(() -> Geotini.canonical("D2QXD4XuAA", Options.precision(15))));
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
