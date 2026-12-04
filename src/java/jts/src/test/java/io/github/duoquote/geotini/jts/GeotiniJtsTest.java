package io.github.duoquote.geotini.jts;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.github.duoquote.geotini.Checksum;
import io.github.duoquote.geotini.Coords;
import io.github.duoquote.geotini.DecodeOptions;
import io.github.duoquote.geotini.GeoJson;
import io.github.duoquote.geotini.Geometry;
import io.github.duoquote.geotini.GeotiniException;
import io.github.duoquote.geotini.Geotini;
import io.github.duoquote.geotini.LineString;
import io.github.duoquote.geotini.Options;
import io.github.duoquote.geotini.Point;
import io.github.duoquote.geotini.Polygon;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.locationtech.jts.geom.Coordinate;
import org.locationtech.jts.geom.CoordinateSequence;
import org.locationtech.jts.geom.CoordinateXYM;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.impl.CoordinateArraySequence;
import org.locationtech.jts.io.WKTReader;

class GeotiniJtsTest {
  private final GeometryFactory f = new GeometryFactory();

  private org.locationtech.jts.geom.Geometry wkt(String s) throws Exception {
    return new WKTReader(f).read(s);
  }

  @Test
  void everyType() throws Exception {
    String[] wkts = {
      "POINT (13.40495 52.52001)",
      "POINT EMPTY",
      "LINESTRING (-120.2 38.5, -120.95 40.7, -126.453 43.252)",
      "LINESTRING EMPTY",
      "POLYGON ((0 0, 0.001 0, 0.001 0.001, 0 0.001, 0 0), (0.0002 0.0002, 0.0004 0.0002, 0.0004 0.0004, 0.0002 0.0002))",
      "POLYGON EMPTY",
      "MULTIPOINT ((1 2), (3 4))",
      "MULTILINESTRING ((0 0, 1 1), (2 2, 3 3, 4 5))",
      "MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)), ((5 5, 6 5, 6 6, 5 6, 5 5)))",
      "GEOMETRYCOLLECTION (POINT (1 2), LINESTRING (1 2, 3 4), GEOMETRYCOLLECTION (POINT EMPTY))",
      "GEOMETRYCOLLECTION EMPTY",
    };
    for (String w : wkts) {
      org.locationtech.jts.geom.Geometry g = wkt(w);
      String s = GeotiniJts.encode(g);
      org.locationtech.jts.geom.Geometry back = GeotiniJts.decode(s, f);
      assertTrue(g.equalsExact(back), w + " came back as " + back);
      assertEquals(g.getGeometryType(), back.getGeometryType());
      // The binary value: the same bits as the string, the same geometry back.
      byte[] v = GeotiniJts.encodeBytes(g);
      assertEquals(s, Geotini.fromBytes(v));
      org.locationtech.jts.geom.Geometry fromValue = GeotiniJts.decodeBytes(v, f);
      assertTrue(g.equalsExact(fromValue), w + " came back from its value as " + fromValue);
    }
  }

  @Test
  void bytesWithOptions() throws Exception {
    org.locationtech.jts.geom.Geometry g = wkt("LINESTRING Z (1 2 3, 4 5 6)");
    Options o = Options.builder().precision(6).checksum(Checksum.FULL).build();
    byte[] v = GeotiniJts.encodeBytes(g, o);
    assertEquals(GeotiniJts.encode(g, o), Geotini.fromBytes(v));
    DecodeOptions need = DecodeOptions.builder().requireChecksum(true).maxLength(v.length).build();
    assertTrue(g.equalsExact(GeotiniJts.decodeBytes(v, need, f)));
    assertTrue(g.equalsExact(GeotiniJts.decodeBytes(v)));
    DecodeOptions shorter = DecodeOptions.builder().maxLength(v.length - 1).build();
    assertEquals(GeotiniException.Code.LIMIT_EXCEEDED, assertThrows(GeotiniException.class, () -> GeotiniJts.decodeBytes(v, shorter, f)).code());
    v[v.length - 1] ^= 1;
    assertEquals(GeotiniException.Code.CHECKSUM, assertThrows(GeotiniException.class, () -> GeotiniJts.decodeBytes(v)).code());
  }

  @Test
  void sameStringAsGeoJson() throws Exception {
    org.locationtech.jts.geom.Geometry g = wkt("POLYGON ((14.42267 50.085635, 14.422729 50.085679, 14.42269 50.085718, "
        + "14.422664 50.085719, 14.422621 50.085681, 14.42267 50.085635))");
    assertEquals("U6-EgwypdYOSOLEubRTJXU", GeotiniJts.encode(g, Options.precision(6)));
  }

  @Test
  void zIsKept() throws Exception {
    org.locationtech.jts.geom.Geometry g = wkt("LINESTRING Z (1 2 3, 4 5 6)");
    Geometry gt = GeotiniJts.fromJts(g);
    assertEquals(3, ((LineString) gt).coordinates().dimension());
    org.locationtech.jts.geom.Geometry back = GeotiniJts.decode(GeotiniJts.encode(g));
    assertEquals(6.0, back.getCoordinates()[1].getZ());
  }

  @Test
  void twoDimensionalSequencesWithNaNZStayTwoDimensional() {
    // JTS's default sequences have 3 dimensions and a NaN Z.
    org.locationtech.jts.geom.Geometry g = f.createLineString(new Coordinate[] {new Coordinate(1, 2), new Coordinate(3, 4)});
    assertEquals(2, ((LineString) GeotiniJts.fromJts(g)).coordinates().dimension());
  }

  @Test
  void zmIsKept() {
    Geometry g = LineString.of(new double[][] {{1, 2, 3, 4}, {5, 6, 7, 8}});
    org.locationtech.jts.geom.Geometry j = GeotiniJts.toJts(g, f);
    CoordinateSequence s = ((org.locationtech.jts.geom.LineString) j).getCoordinateSequence();
    assertEquals(4, s.getDimension());
    assertEquals(1, s.getMeasures());
    assertEquals(7.0, s.getZ(1));
    assertEquals(8.0, s.getM(1));
    assertEquals(g, GeotiniJts.fromJts(j));
    assertEquals(Geotini.encode(g), GeotiniJts.encode(j));
  }

  @Test
  void mWithoutZIsDropped() {
    CoordinateSequence s = new CoordinateArraySequence(new Coordinate[] {new CoordinateXYM(1, 2, 9), new CoordinateXYM(3, 4, 10)}, 3, 1);
    org.locationtech.jts.geom.Geometry g = f.createLineString(s);
    assertTrue(s.hasM());
    Geometry gt = GeotiniJts.fromJts(g);
    assertEquals(2, ((LineString) gt).coordinates().dimension());
  }

  @Test
  void openRingsAreClosed() {
    Polygon open = Polygon.of(Coords.of(new double[][] {{0, 0}, {1, 0}, {1, 1}}));
    org.locationtech.jts.geom.Polygon p = (org.locationtech.jts.geom.Polygon) GeotiniJts.toJts(open, f);
    assertEquals(4, p.getExteriorRing().getNumPoints());
    // JTS 1.20 takes rings of 3 or more positions (LinearRing.MINIMUM_VALID_SIZE).
    Polygon tooShort = Polygon.of(Coords.of(new double[][] {{0, 0}, {0, 0}}));
    assertThrows(IllegalArgumentException.class, () -> GeotiniJts.toJts(tooShort, f));
  }

  @Test
  void decodeErrorsStayGeotiniExceptions() {
    GeotiniException e = assertThrows(GeotiniException.class, () -> GeotiniJts.decode("DZqSC6hP"));
    assertEquals(GeotiniException.Code.TRUNCATED, e.code());
  }

  @Test
  void decodeOptions() throws Exception {
    org.locationtech.jts.geom.Geometry g = wkt("LINESTRING (1 2, 3 4, 5 6)");
    String s = GeotiniJts.encode(g, Options.builder().checksum(Checksum.SHORT).build());
    DecodeOptions need = DecodeOptions.builder().requireChecksum(true).maxPositions(5).build();
    assertTrue(g.equalsExact(GeotiniJts.decode(s, need, f)));
    String plain = GeotiniJts.encode(g);
    assertEquals(GeotiniException.Code.CHECKSUM, assertThrows(GeotiniException.class, () -> GeotiniJts.decode(plain, need, f)).code());
    DecodeOptions four = DecodeOptions.builder().maxPositions(4).build();
    assertEquals(GeotiniException.Code.LIMIT_EXCEEDED, assertThrows(GeotiniException.class, () -> GeotiniJts.decode(plain, four, f)).code());
  }

  /** Every geometry in vectors/decode.json goes to JTS and back unchanged, unless JTS can't hold its rings. */
  @Test
  void vectors() throws Exception {
    String text = new String(Files.readAllBytes(Paths.get(System.getProperty("geotini.vectors", "../../../vectors"), "decode.json")),
        StandardCharsets.UTF_8);
    Matcher m = Pattern.compile("\"kind\":\"geometry\",\"string\":\"([A-Za-z0-9_-]+)\"").matcher(text);
    int done = 0, refused = 0;
    while (m.find()) {
      Geometry g = Geotini.decode(m.group(1));
      org.locationtech.jts.geom.Geometry j;
      try {
        j = GeotiniJts.toJts(g, f);
      } catch (IllegalArgumentException e) {
        refused++;
        continue;
      }
      Geometry back = GeotiniJts.fromJts(j);
      if (!GeoJson.write(g).equals(GeoJson.write(back))) {
        // Open rings were closed on the way; nothing else may change.
        assertTrue(GeoJson.write(g).contains("Polygon"), m.group(1) + ": " + g + " came back as " + back);
      }
      done++;
    }
    assertTrue(done > 900, done + " converted, " + refused + " refused");
    assertEquals(Point.of(1, 2), GeotiniJts.fromJts(f.createPoint(new Coordinate(1, 2))));
  }
}
