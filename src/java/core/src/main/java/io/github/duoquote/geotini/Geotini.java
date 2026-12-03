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
   * Encodes a geometry. With {@link Favor#SIZE} the string is the canonical
   * one, byte for byte what every other implementation writes for the same
   * input and options. The other encoders write valid strings that decode to
   * the same numbers, with other coding choices.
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
   * in the string. The default {@link DecodeOptions} apply: no check
   * required, at most 2^24 characters and 2^20 positions.
   *
   * @param s the string
   * @return the geometry
   * @throws GeotiniException with the code SPEC.md section 14 gives for a
   *     string that breaks a rule of the format, or {@code LIMIT_EXCEEDED}
   */
  public static Geometry decode(String s) {
    return decode(s, DecodeOptions.DEFAULT);
  }

  /**
   * Decodes a string into a geometry, longitude first, with options: a
   * required check, and limits on the length of the string and on what it
   * holds.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return the geometry
   * @throws GeotiniException with the code SPEC.md section 14 gives for the
   *     string and the options
   */
  public static Geometry decode(String s, DecodeOptions options) {
    Decoder d = decoder();
    try {
      return d.decode(s, options);
    } finally {
      d.trim();
    }
  }

  /**
   * The canonical string for what s decodes to (SPEC.md section 16.5): what
   * {@link Favor#SIZE} writes for it, at the string's own precisions and with
   * its own kind of check. A string is canonical when this returns the string
   * itself, and two canonical strings with the same settings are equal
   * exactly when their geometries are.
   *
   * <p>The settings are the sender's, though: one Point has a canonical
   * string at each of 16 precisions and with each of 3 kinds of check. For a
   * key, a set or an allow-list of strings from elsewhere, use
   * {@link #canonical(String, Options)} with the settings your application
   * fixes.
   *
   * @param s the string
   * @return the canonical string
   * @throws GeotiniException with the code SPEC.md section 14 gives for a
   *     string that doesn't decode
   */
  public static String canonical(String s) {
    return canonical(s, null, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #canonical(String)}, reading s with options.
   *
   * @param s the string
   * @param options the decoder's options, or null for the defaults
   * @return the canonical string
   * @throws GeotiniException with the code SPEC.md section 14 gives for the
   *     string and the options
   */
  public static String canonical(String s, DecodeOptions options) {
    return canonical(s, null, options);
  }

  /**
   * The canonical string for what s decodes to, at settings the caller
   * fixes: exactly {@code encode(decode(s), to)} with {@link Favor#SIZE}.
   * Nothing is taken from s but its geometry, so two strings give the same
   * result if and only if their geometries are equal at those precisions,
   * whatever settings and coding choices they arrived with.
   *
   * @param s the string
   * @param to the precisions and the kind of check to write at; its favor
   *     must be {@link Favor#DEFAULT} or {@link Favor#SIZE}, and is ignored
   * @return the canonical string
   * @throws IllegalArgumentException if to asks for {@link Favor#SPEED}
   * @throws GeotiniException with the code SPEC.md section 14 gives for a
   *     string that doesn't decode, or the encoder's code for a geometry
   *     that doesn't fit the target
   */
  public static String canonical(String s, Options to) {
    return canonical(s, to, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #canonical(String, Options)}, reading s with options.
   *
   * @param s the string
   * @param to the settings to write at, or null for the string's own
   * @param options the decoder's options, or null for the defaults
   * @return the canonical string
   * @throws IllegalArgumentException if to asks for {@link Favor#SPEED}
   * @throws GeotiniException as {@link #canonical(String, Options)} does
   */
  public static String canonical(String s, Options to, DecodeOptions options) {
    // The target is judged before the string is read, so that a wrong one is
    // the caller's error whatever the string is.
    if (to != null && to.favor() == Favor.SPEED) throw new IllegalArgumentException("canonical writes with Favor.SIZE, not SPEED");
    Decoder d = decoder();
    Geometry g;
    Options at;
    try {
      g = d.decode(s, options);
      at = to != null ? to : d.settings();
    } finally {
      d.trim();
    }
    Encoder e = encoder();
    try {
      return e.canonical(g, at);
    } finally {
      e.trim();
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
   * may carry Z and M after the longitude. The string is the one
   * {@link #encode} writes for the LineString with the same positions, at
   * every setting.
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
    return decodeLine(s, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decodeLine(String)} with options. A line counts against
   * {@link DecodeOptions#maxPositions()} as the LineString does: n positions
   * count n + 2.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return one array per point
   * @throws GeotiniException with the code SPEC.md section 14 gives
   */
  public static double[][] decodeLine(String s, DecodeOptions options) {
    Decoder d = decoder();
    try {
      return d.decodeLine(s, options);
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
    return decodeLineFlat(s, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decodeLineFlat(String)} with options.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return the values and their dimension
   * @throws GeotiniException with the code SPEC.md section 14 gives
   */
  public static FlatLine decodeLineFlat(String s, DecodeOptions options) {
    Decoder d = decoder();
    try {
      return d.decodeLineFlat(s, options);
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

  /**
   * Decodes a string into GeoJSON text, with options.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return a GeoJSON geometry object
   * @throws GeotiniException with the code SPEC.md section 14 gives
   */
  public static String decodeToGeoJson(String s, DecodeOptions options) {
    return GeoJson.write(decode(s, options));
  }
}
