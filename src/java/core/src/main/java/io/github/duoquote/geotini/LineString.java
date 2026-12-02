package io.github.duoquote.geotini;

import java.util.Objects;

/** A GeoJSON LineString. */
public final class LineString extends Geometry {
  final Coords coords;

  LineString(Coords coords) {
    this.coords = coords;
  }

  /**
   * A LineString through the given positions.
   *
   * @param coordinates the positions, longitude first
   * @return the LineString
   */
  public static LineString of(Coords coordinates) {
    return new LineString(Objects.requireNonNull(coordinates, "coordinates"));
  }

  /**
   * A LineString through the given positions.
   *
   * @param positions {@code [lng, lat]} arrays, optionally with Z and M
   * @return the LineString
   */
  public static LineString of(double[]... positions) {
    return new LineString(Coords.of(positions));
  }

  @Override
  public GeometryType type() {
    return GeometryType.LINE_STRING;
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
    return o instanceof LineString && coords.equals(((LineString) o).coords);
  }

  @Override
  public int hashCode() {
    return 7 + coords.hashCode();
  }
}
