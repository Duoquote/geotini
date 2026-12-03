package io.github.duoquote.geotini.geotools;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.github.duoquote.geotini.Checksum;
import io.github.duoquote.geotini.DecodeOptions;
import io.github.duoquote.geotini.GeoJson;
import io.github.duoquote.geotini.Geotini;
import io.github.duoquote.geotini.GeotiniException;
import io.github.duoquote.geotini.Options;
import io.github.duoquote.geotini.jts.GeotiniJts;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.geotools.api.data.SimpleFeatureSource;
import org.geotools.api.feature.simple.SimpleFeature;
import org.geotools.api.feature.simple.SimpleFeatureType;
import org.geotools.api.filter.Filter;
import org.geotools.api.filter.FilterFactory;
import org.geotools.data.DataUtilities;
import org.geotools.data.memory.MemoryDataStore;
import org.geotools.data.simple.SimpleFeatureCollection;
import org.geotools.data.simple.SimpleFeatureIterator;
import org.geotools.factory.CommonFactoryFinder;
import org.geotools.feature.simple.SimpleFeatureBuilder;
import org.geotools.geometry.jts.JTSFactoryFinder;
import org.junit.jupiter.api.Test;
import org.locationtech.jts.geom.Geometry;
import org.locationtech.jts.geom.GeometryFactory;
import org.locationtech.jts.geom.Polygon;
import org.locationtech.jts.geom.PrecisionModel;

/**
 * geotini-jts inside GeoTools: strings to SimpleFeatures in a DataStore,
 * queried with GeoTools filters, and back to strings. GeoTools' geometries
 * are JTS geometries, so GeotiniJts is all it takes; these tests hold that
 * on the JTS GeoTools brings.
 */
class GeoToolsTest {
  private static final GeometryFactory FACTORY = JTSFactoryFinder.getGeometryFactory();
  private static final DecodeOptions UNTRUSTED =
      DecodeOptions.builder().requireChecksum(true).maxLength(4096).maxPositions(10_000).build();

  private static String text(String file) throws Exception {
    Path p = Paths.get(System.getProperty("geotini.vectors", "../../../vectors"), file);
    return new String(Files.readAllBytes(p), StandardCharsets.UTF_8);
  }

  /** Lines of geotini strings, as from a file, into a memory DataStore, then a bbox query. */
  @Test
  void linesIntoADataStore() throws Exception {
    Options write = Options.builder().precision(6).checksum(Checksum.FULL).build();
    List<String> lines = new ArrayList<>();
    for (int i = 0; i < 50; i++) {
      double x = 14.40 + i * 0.001, y = 50.08;
      lines.add(GeotiniJts.encode(FACTORY.toGeometry(new org.locationtech.jts.geom.Envelope(x, x + 0.0005, y, y + 0.0005)), write));
    }
    SimpleFeatureType type = DataUtilities.createType("parcel", "geom:Polygon,id:Integer,g:String");
    SimpleFeatureBuilder b = new SimpleFeatureBuilder(type);
    List<SimpleFeature> features = new ArrayList<>();
    for (int i = 0; i < lines.size(); i++) {
      // The string stays in an attribute too, for writing back unchanged.
      b.addAll(new Object[] {GeotiniJts.decode(lines.get(i), UNTRUSTED, FACTORY), i, lines.get(i)});
      features.add(b.buildFeature("parcel." + i));
    }
    MemoryDataStore store = new MemoryDataStore();
    store.addFeatures(features);

    FilterFactory ff = CommonFactoryFinder.getFilterFactory();
    Filter west = ff.bbox("geom", 14.40, 50.0, 14.4095, 50.1, null);
    SimpleFeatureSource source = store.getFeatureSource("parcel");
    SimpleFeatureCollection hits = source.getFeatures(west);
    int n = 0;
    try (SimpleFeatureIterator it = hits.features()) {
      while (it.hasNext()) {
        SimpleFeature f = it.next();
        Geometry g = (Geometry) f.getDefaultGeometry();
        assertTrue(g instanceof Polygon);
        // Written again at the same settings, the same string.
        assertEquals(f.getAttribute("g"), GeotiniJts.encode(g, write));
        n++;
      }
    }
    assertEquals(10, n);
    assertEquals(50, source.getCount(org.geotools.api.data.Query.ALL));
  }

  /** The decoder options hold for a string on its way into a feature. */
  @Test
  void decoderOptionsKeepTheirCodes() {
    String plain = "U6-EgwypdYOSOLEubRTJXU";
    GeotiniException e = assertThrows(GeotiniException.class, () -> GeotiniJts.decode(plain, UNTRUSTED, FACTORY));
    assertEquals(GeotiniException.Code.CHECKSUM, e.code());
    DecodeOptions few = DecodeOptions.builder().maxPositions(3).build();
    e = assertThrows(GeotiniException.class, () -> GeotiniJts.decode(plain, few, FACTORY));
    assertEquals(GeotiniException.Code.LIMIT_EXCEEDED, e.code());
  }

  /**
   * Every geometry of vectors/decode.json that JTS can hold goes into a
   * SimpleFeature with a Geometry attribute, through a DataStore, and comes
   * out as the same geotini geometry, Z and M included. JTS closes open
   * rings, which is the one change (GeotiniJts documents it).
   */
  @Test
  void everyVectorThroughAFeature() throws Exception {
    Matcher m = Pattern.compile("\"kind\":\"geometry\",\"string\":\"([A-Za-z0-9_-]+)\"").matcher(text("decode.json"));
    DecodeOptions all = DecodeOptions.builder().maxLength(Long.MAX_VALUE).maxPositions(Long.MAX_VALUE).build();
    SimpleFeatureType type = DataUtilities.createType("v", "geom:Geometry,s:String");
    SimpleFeatureBuilder b = new SimpleFeatureBuilder(type);
    List<SimpleFeature> features = new ArrayList<>();
    int refused = 0;
    while (m.find()) {
      Geometry g;
      try {
        g = GeotiniJts.decode(m.group(1), all, FACTORY);
      } catch (IllegalArgumentException jtsRefusedARing) {
        refused++;
        continue;
      }
      b.addAll(new Object[] {g, m.group(1)});
      features.add(b.buildFeature(null));
    }
    MemoryDataStore store = new MemoryDataStore();
    store.addFeatures(features);
    int same = 0, closed = 0;
    try (SimpleFeatureIterator it = store.getFeatureSource("v").getFeatures().features()) {
      while (it.hasNext()) {
        SimpleFeature f = it.next();
        String s = (String) f.getAttribute("s");
        String want = GeoJson.write(Geotini.decode(s, all));
        String got = GeoJson.write(GeotiniJts.fromJts((Geometry) f.getDefaultGeometry()));
        if (want.equals(got)) {
          same++;
        } else {
          assertTrue(want.contains("Polygon"), s + ": " + want + " came back as " + got);
          closed++;
        }
      }
    }
    assertTrue(same > 900 && features.size() == same + closed, same + " same, " + closed + " closed, " + refused + " refused");
    System.out.println("[geotools] GeoTools " + org.geotools.util.factory.GeoTools.getVersion() + ", JTS "
        + org.locationtech.jts.JTSVersion.CURRENT_VERSION + ": " + same + " vectors the same through a DataStore, "
        + closed + " with a ring closed, " + refused + " refused by JTS");
  }

  /** The factory decides the SRID and the precision model, as GeoTools expects. */
  @Test
  void factoryGivesTheSrid() {
    GeometryFactory f = new GeometryFactory(new PrecisionModel(), 4326);
    Geometry g = GeotiniJts.decode("U6-EgwypdYOSOLEubRTJXU", DecodeOptions.DEFAULT, f);
    assertEquals(4326, g.getSRID());
    assertEquals("U6-EgwypdYOSOLEubRTJXU", GeotiniJts.encode(g, Options.precision(6)));
  }
}
