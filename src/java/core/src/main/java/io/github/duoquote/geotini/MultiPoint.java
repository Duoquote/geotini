package io.github.duoquote.geotini;

import java.util.Objects;

/** A GeoJSON MultiPoint. */
public final class MultiPoint extends Geometry {
  final Coords coords;

  MultiPoint(Coords coords) {
    this.coords = coords;
  }

  /**
   * A MultiPoint of the given positions.
   *
   * @param coordinates the positions, longitude first
   * @return the MultiPoint
   */
  public static MultiPoint of(Coords coordinates) {
    return new MultiPoint(Objects.requireNonNull(coordinates, "coordinates"));
  }

  /**
   * A MultiPoint of the given positions.
   *
   * @param positions {@code [lng, lat]} arrays, optionally with Z and M
   * @return the MultiPoint
   */
  public static MultiPoint of(double[]... positions) {
    return new MultiPoint(Coords.of(positions));
  }

  @Override
  public GeometryType type() {
    return GeometryType.MULTI_POINT;
  }

  @Override
  public boolean isEmpty() {
    return coords.isEmpty();
  }

  /**
   * The positions.
   *
   * @return the positions
   */
  public Coords coordinates() {
    return coords;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof MultiPoint && coords.equals(((MultiPoint) o).coords);
  }

  @Override
  public int hashCode() {
    return 11 + coords.hashCode();
  }
}
