package io.github.duoquote.geotini;

/**
 * Encodes GeoJSON geometries as geotini strings and decodes them back.
 *
 * <p>geotini is a compact, URL-safe text format for whole geometries (Point,
 * MultiPoint, LineString, MultiLineString, Polygon, MultiPolygon and
 * GeometryCollection, with optional Z and M). The strings use only
 * {@code A-Z a-z 0-9 - _}. See SPEC.md in the repository for the format.
 *
 * <pre>{@code
 * Geometry g = Point.of(13.40495, 52.52001);
 * String s = Geotini.encode(g);          // "DZqSC6hPP"
 * Geometry back = Geotini.decode(s);
 * }</pre>
 *
 * <p>Axis order: {@link #encode} and {@link #decode} use GeoJSON order,
 * longitude first. The line methods use polyline order, latitude first.
 *
 * <p>All methods are thread-safe. Each thread gets its own {@link Encoder}
 * and {@link Decoder}, which hold only scratch buffers (shrunk again after a
 * large input); nothing is shared between threads, and nothing from one call
 * can change the result of another.
 */
public final class Geotini {
  private Geotini() {}

  private static final ThreadLocal<Encoder> ENCODER = new ThreadLocal<Encoder>() {
    @Override
    protected Encoder initialValue() {
      return new Encoder();
    }
  };

  private static final ThreadLocal<Decoder> DECODER = new ThreadLocal<Decoder>() {
    @Override
    protected Decoder initialValue() {
      return new Decoder();
    }
  };

  private static Encoder encoder() {
    return ENCODER.get();
  }

  private static Decoder decoder() {
    return DECODER.get();
  }

  /**
   * Encodes a geometry at precision 5 (about a metre).
   *
   * @param geometry the geometry, longitude first
   * @return the string
   * @throws GeotiniException for input the format can't hold
   */
  public static String encode(Geometry geometry) {
    return encode(geometry, Options.DEFAULT);
  }

  /**
   * Encodes a geometry. The string is byte for byte what every other
   * implementation writes for the same input and options.
   *
   * @param geometry the geometry, longitude first
   * @param options the options
   * @return the string
   * @throws GeotiniException for input the format can't hold: a coordinate
   *     that isn't finite ({@code INVALID_COORDINATE}) or is past 2^50 after
   *     rounding ({@code COORDINATE_TOO_LARGE}), positions of different sizes
   *     ({@code DIMENSION_MISMATCH}), collections nested more than 32 deep
   *     ({@code TOO_DEEP}) or more than 134,217,719 points in a path
   *     ({@code COUNT_TOO_LARGE})
   */
  public static String encode(Geometry geometry, Options options) {
    Encoder e = encoder();
    try {
      return e.encode(geometry, options);
    } finally {
      e.trim();
    }
  }

  /**
   * Decodes a string into a geometry, longitude first. The precision travels
   * in the string.
   *
   * @param s the string
   * @return the geometry
   * @throws GeotiniException with the code SPEC.md section 14 gives for a
   *     string that breaks a rule of the format
   */
  public static Geometry decode(String s) {
    Decoder d = decoder();
    try {
      return d.decode(s);
    } finally {
      d.trim();
    }
  }

  /**
   * Encodes {@code [lat, lng]} points (polyline order) as a LineString, at
   * precision 5. Points may carry Z and M after the longitude.
   *
   * @param latLng the points
   * @return the string
   * @throws GeotiniException for input the format can't hold
   */
  public static String encodeLine(double[][] latLng) {
    return encodeLine(latLng, Options.DEFAULT);
  }

  /**
   * Encodes {@code [lat, lng]} points (polyline order) as a LineString. Points
   * may carry Z and M after the longitude. For a few lines this picks a
   * different predictor than {@link #encode} would for the same LineString,
   * as the JavaScript encoder does; both strings decode the same.
   *
   * @param latLng the points
   * @param options the options
   * @return the string
   * @throws GeotiniException for input the format can't hold
   */
  public static String encodeLine(double[][] latLng, Options options) {
    Encoder e = encoder();
    try {
      return e.encodeLine(latLng, options);
    } finally {
      e.trim();
    }
  }

  /**
   * {@link #encodeLine(double[][], Options)} from one flat array: latitude,
   * longitude (then Z, then M) point after point.
   *
   * @param values the values
   * @param dimension values per point: 2, 3 or 4
   * @param options the options
   * @return the string
   * @throws GeotiniException for input the format can't hold
   */
  public static String encodeLineFlat(double[] values, int dimension, Options options) {
    Encoder e = encoder();
    try {
      return e.encodeLineFlat(values, dimension, options);
    } finally {
      e.trim();
    }
  }

  /**
   * Decodes a LineString string into {@code [lat, lng]} points, with Z and M
   * after them when the string has them. Any other type is refused with
   * {@code WRONG_TYPE}.
   *
   * @param s the string
   * @return one array per point
   * @throws GeotiniException with the code SPEC.md section 14 gives
   */
  public static double[][] decodeLine(String s) {
    Decoder d = decoder();
    try {
      return d.decodeLine(s);
    } finally {
      d.trim();
    }
  }

  /**
   * {@link #decodeLine(String)} into one flat array, without an array per
   * point.
   *
   * @param s the string
   * @return the values and their dimension
   * @throws GeotiniException with the code SPEC.md section 14 gives
   */
  public static FlatLine decodeLineFlat(String s) {
    Decoder d = decoder();
    try {
      return d.decodeLineFlat(s);
    } finally {
      d.trim();
    }
  }

  /**
   * Encodes GeoJSON text (a geometry object or a Feature) at precision 5.
   *
   * @param geoJson the text
   * @return the string
   * @throws GeotiniException with {@code INVALID_GEOJSON} for text that isn't
   *     a geometry, or the codes of {@link #encode(Geometry, Options)}
   */
  public static String encodeGeoJson(String geoJson) {
    return encode(GeoJson.parse(geoJson), Options.DEFAULT);
  }

  /**
   * Encodes GeoJSON text (a geometry object or a Feature).
   *
   * @param geoJson the text
   * @param options the options
   * @return the string
   * @throws GeotiniException with {@code INVALID_GEOJSON} for text that isn't
   *     a geometry, or the codes of {@link #encode(Geometry, Options)}
   */
  public static String encodeGeoJson(String geoJson, Options options) {
    return encode(GeoJson.parse(geoJson), options);
  }

  /**
   * Decodes a string into GeoJSON text.
   *
   * @param s the string
   * @return a GeoJSON geometry object
   * @throws GeotiniException with the code SPEC.md section 14 gives
   */
  public static String decodeToGeoJson(String s) {
    return GeoJson.write(decode(s));
  }
}
