package io.github.duoquote.geotini;

import java.util.Arrays;
import java.util.List;

/**
 * A GeoJSON GeometryCollection. Collections can hold collections; the format
 * allows 32 levels of nesting, and the encoder refuses more with
 * {@code TOO_DEEP}.
 */
public final class GeometryCollection extends Geometry {
  final List<Geometry> geometries;

  GeometryCollection(List<Geometry> geometries) {
    this.geometries = geometries;
  }

  /**
   * A collection of the given geometries.
   *
   * @param geometries the members
   * @return the collection
   */
  public static GeometryCollection of(List<? extends Geometry> geometries) {
    return new GeometryCollection(Geometry.<Geometry>copyOf(geometries, "geometries"));
  }

  /**
   * A collection of the given geometries.
   *
   * @param geometries the members
   * @return the collection
   */
  public static GeometryCollection of(Geometry... geometries) {
    return of(Arrays.asList(geometries));
  }

  @Override
  public GeometryType type() {
    return GeometryType.GEOMETRY_COLLECTION;
  }

  @Override
  public boolean isEmpty() {
    for (Geometry g : geometries) if (!g.isEmpty()) return false;
    return true;
  }

  /**
   * The members, an unmodifiable list.
   *
   * @return the members
   */
  public List<Geometry> geometries() {
    return geometries;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof GeometryCollection && geometries.equals(((GeometryCollection) o).geometries);
  }

  @Override
  public int hashCode() {
    return 23 + geometries.hashCode();
  }
}
