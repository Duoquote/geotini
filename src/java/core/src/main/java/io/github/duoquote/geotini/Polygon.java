package io.github.duoquote.geotini;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * A GeoJSON Polygon: an outer ring, then any holes. Each ring keeps its
 * winding order exactly as given. A ring is normally closed (its last
 * position repeats the first); an open ring is kept open.
 */
public final class Polygon extends Geometry {
  private static final Polygon EMPTY = new Polygon(Collections.<Coords>emptyList());

  final List<Coords> rings;

  Polygon(List<Coords> rings) {
    this.rings = rings;
  }

  /**
   * The empty Polygon, {@code "coordinates": []}.
   *
   * @return the empty Polygon
   */
  public static Polygon empty() {
    return EMPTY;
  }

  /**
   * A Polygon of the given rings, the outer ring first.
   *
   * @param rings the rings
   * @return the Polygon
   */
  public static Polygon of(List<Coords> rings) {
    return new Polygon(copyOf(rings, "rings"));
  }

  /**
   * A Polygon of the given rings, the outer ring first.
   *
   * @param rings the rings
   * @return the Polygon
   */
  public static Polygon of(Coords... rings) {
    return of(Arrays.asList(rings));
  }

  @Override
  public GeometryType type() {
    return GeometryType.POLYGON;
  }

  @Override
  public boolean isEmpty() {
    for (Coords c : rings) if (!c.isEmpty()) return false;
    return true;
  }

  /**
   * The rings, an unmodifiable list: the outer ring, then the holes.
   *
   * @return the rings
   */
  public List<Coords> rings() {
    return rings;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof Polygon && rings.equals(((Polygon) o).rings);
  }

  @Override
  public int hashCode() {
    return 17 + rings.hashCode();
  }
}
