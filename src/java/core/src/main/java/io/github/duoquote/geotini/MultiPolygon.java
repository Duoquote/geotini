package io.github.duoquote.geotini;

import java.util.Arrays;
import java.util.List;

/** A GeoJSON MultiPolygon. */
public final class MultiPolygon extends Geometry {
  final List<Polygon> polygons;

  MultiPolygon(List<Polygon> polygons) {
    this.polygons = polygons;
  }

  /**
   * A MultiPolygon of the given polygons.
   *
   * @param polygons the polygons
   * @return the MultiPolygon
   */
  public static MultiPolygon of(List<Polygon> polygons) {
    return new MultiPolygon(copyOf(polygons, "polygons"));
  }

  /**
   * A MultiPolygon of the given polygons.
   *
   * @param polygons the polygons
   * @return the MultiPolygon
   */
  public static MultiPolygon of(Polygon... polygons) {
    return of(Arrays.asList(polygons));
  }

  @Override
  public GeometryType type() {
    return GeometryType.MULTI_POLYGON;
  }

  @Override
  public boolean isEmpty() {
    for (Polygon p : polygons) if (!p.isEmpty()) return false;
    return true;
  }

  /**
   * The polygons, an unmodifiable list.
   *
   * @return the polygons
   */
  public List<Polygon> polygons() {
    return polygons;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof MultiPolygon && polygons.equals(((MultiPolygon) o).polygons);
  }

  @Override
  public int hashCode() {
    return 19 + polygons.hashCode();
  }
}
