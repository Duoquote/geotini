package io.github.duoquote.geotini;

/** The seven GeoJSON geometry types, in the order of the format's type field. */
public enum GeometryType {
  /** A single position, or the empty Point. */
  POINT("Point"),
  /** A line of positions. */
  LINE_STRING("LineString"),
  /** An outer ring and its holes. */
  POLYGON("Polygon"),
  /** Positions without lines between them. */
  MULTI_POINT("MultiPoint"),
  /** Several lines. */
  MULTI_LINE_STRING("MultiLineString"),
  /** Several polygons. */
  MULTI_POLYGON("MultiPolygon"),
  /** Any geometries, collections included, nested up to 32 deep. */
  GEOMETRY_COLLECTION("GeometryCollection");

  private final String name;

  GeometryType(String name) {
    this.name = name;
  }

  /**
   * The GeoJSON {@code "type"} member, such as {@code "MultiPolygon"}.
   *
   * @return the GeoJSON name
   */
  public String geoJsonName() {
    return name;
  }

  static final GeometryType[] BY_INDEX = values();
}
