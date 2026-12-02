package io.github.duoquote.geotini;

import java.util.Arrays;

/** A GeoJSON Point: one position, or none for the empty Point. */
public final class Point extends Geometry {
  private static final Point EMPTY = new Point(new double[0]);

  final double[] pos;

  Point(double[] position) {
    this.pos = position;
  }

  /**
   * The empty Point, {@code "coordinates": []}.
   *
   * @return the empty Point
   */
  public static Point empty() {
    return EMPTY;
  }

  /**
   * A Point at a longitude and latitude.
   *
   * @param x the longitude
   * @param y the latitude
   * @return the Point
   */
  public static Point of(double x, double y) {
    return new Point(new double[] {x, y});
  }

  /**
   * A Point with Z.
   *
   * @param x the longitude
   * @param y the latitude
   * @param z the Z value
   * @return the Point
   */
  public static Point of(double x, double y, double z) {
    return new Point(new double[] {x, y, z});
  }

  /**
   * A Point with Z and M.
   *
   * @param x the longitude
   * @param y the latitude
   * @param z the Z value
   * @param m the M value
   * @return the Point
   */
  public static Point of(double x, double y, double z, double m) {
    return new Point(new double[] {x, y, z, m});
  }

  /**
   * A Point from a position of 2 to 4 values, or the empty Point for an empty
   * array.
   *
   * @param position {@code [x, y]}, {@code [x, y, z]} or {@code [x, y, z, m]}
   * @return the Point
   * @throws GeotiniException with {@code INVALID_GEOMETRY} for 1 or more than 4 values
   */
  public static Point of(double[] position) {
    if (position.length == 0) return EMPTY;
    Coords.checkDimension(position.length);
    return new Point(position.clone());
  }

  @Override
  public GeometryType type() {
    return GeometryType.POINT;
  }

  @Override
  public boolean isEmpty() {
    return pos.length == 0;
  }

  /**
   * The number of values, 2 to 4, or 0 for the empty Point.
   *
   * @return the dimension
   */
  public int dimension() {
    return pos.length;
  }

  /**
   * The longitude.
   *
   * @return x
   * @throws IllegalStateException for the empty Point
   */
  public double x() {
    return value(0);
  }

  /**
   * The latitude.
   *
   * @return y
   * @throws IllegalStateException for the empty Point
   */
  public double y() {
    return value(1);
  }

  /**
   * The Z value, or NaN without one.
   *
   * @return z
   */
  public double z() {
    return pos.length >= 3 ? pos[2] : Double.NaN;
  }

  /**
   * The M value, or NaN without one.
   *
   * @return m
   */
  public double m() {
    return pos.length == 4 ? pos[3] : Double.NaN;
  }

  private double value(int i) {
    if (pos.length == 0) throw new IllegalStateException("empty Point");
    return pos[i];
  }

  /**
   * A copy of the position, empty for the empty Point.
   *
   * @return the values
   */
  public double[] coordinates() {
    return pos.clone();
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof Point && Arrays.equals(pos, ((Point) o).pos);
  }

  @Override
  public int hashCode() {
    return Arrays.hashCode(pos);
  }
}
