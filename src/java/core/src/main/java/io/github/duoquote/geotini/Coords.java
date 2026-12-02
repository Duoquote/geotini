package io.github.duoquote.geotini;

import java.util.Arrays;

/**
 * An immutable sequence of positions, all with the same number of values: 2
 * (x and y), 3 (with Z) or 4 (with Z and M).
 *
 * <p>In a geometry, x is the longitude and y the latitude, the GeoJSON order.
 * The values are kept in one flat array, position after position, so a path
 * of n positions is one array of {@code n * dimension()} doubles.
 *
 * <p>The factories copy their input, and the methods that return arrays
 * return copies, so a {@code Coords} never changes and can be shared between
 * threads.
 */
public final class Coords {
  private static final double[] NONE = new double[0];
  private static final Coords[] EMPTY = {null, null, new Coords(NONE, 2), new Coords(NONE, 3), new Coords(NONE, 4)};

  final double[] v;
  final int dim;

  /** Takes the array without copying it. */
  Coords(double[] values, int dimension) {
    this.v = values;
    this.dim = dimension;
  }

  static void checkDimension(int dimension) {
    if (dimension < 2 || dimension > 4) {
      throw new GeotiniException(GeotiniException.Code.INVALID_GEOMETRY, "a position needs 2 to 4 values, not " + dimension);
    }
  }

  /**
   * An empty sequence of 2-value positions.
   *
   * @return the empty sequence
   */
  public static Coords empty() {
    return EMPTY[2];
  }

  /**
   * An empty sequence with the given number of values per position.
   *
   * @param dimension 2, 3 or 4
   * @return the empty sequence
   */
  public static Coords empty(int dimension) {
    checkDimension(dimension);
    return EMPTY[dimension];
  }

  /**
   * Positions from an array of arrays, each {@code [x, y]}, {@code [x, y, z]}
   * or {@code [x, y, z, m]}. In a geometry x is the longitude.
   *
   * @param positions the positions, all the same length
   * @return a copy of them
   * @throws GeotiniException with {@code INVALID_GEOMETRY} for a null
   *     position or one without 2 to 4 values, and
   *     {@code DIMENSION_MISMATCH} for positions of different lengths
   */
  public static Coords of(double[]... positions) {
    if (positions == null) throw new GeotiniException(GeotiniException.Code.INVALID_GEOMETRY, "null positions");
    if (positions.length == 0) return EMPTY[2];
    int d = -1;
    for (double[] p : positions) {
      if (p == null) throw new GeotiniException(GeotiniException.Code.INVALID_GEOMETRY, "null position");
      checkDimension(p.length);
      if (d < 0) d = p.length;
      else if (d != p.length) {
        throw new GeotiniException(GeotiniException.Code.DIMENSION_MISMATCH, "positions with " + d + " and " + p.length + " values");
      }
    }
    double[] flat = new double[positions.length * d];
    for (int i = 0; i < positions.length; i++) System.arraycopy(positions[i], 0, flat, i * d, d);
    return new Coords(flat, d);
  }

  /**
   * Positions from a flat array: {@code [x0, y0, x1, y1, ...]} for dimension
   * 2, with Z (and M) after each y for 3 (and 4).
   *
   * @param values the values, a multiple of {@code dimension} long
   * @param dimension 2, 3 or 4
   * @return a copy of them
   * @throws GeotiniException with {@code INVALID_GEOMETRY} for a bad dimension
   *     or length
   */
  public static Coords ofFlat(double[] values, int dimension) {
    checkDimension(dimension);
    if (values == null || values.length % dimension != 0) {
      throw new GeotiniException(GeotiniException.Code.INVALID_GEOMETRY, "flat values must be a multiple of the dimension long");
    }
    if (values.length == 0) return EMPTY[dimension];
    return new Coords(values.clone(), dimension);
  }

  /**
   * The number of positions.
   *
   * @return the size
   */
  public int size() {
    return v.length / dim;
  }

  /**
   * Whether there are no positions.
   *
   * @return true if empty
   */
  public boolean isEmpty() {
    return v.length == 0;
  }

  /**
   * The number of values per position, 2 to 4.
   *
   * @return the dimension
   */
  public int dimension() {
    return dim;
  }

  /**
   * Whether the positions have a Z value.
   *
   * @return true for dimension 3 or 4
   */
  public boolean hasZ() {
    return dim >= 3;
  }

  /**
   * Whether the positions have an M value.
   *
   * @return true for dimension 4
   */
  public boolean hasM() {
    return dim == 4;
  }

  /**
   * The x value (longitude in a geometry) of position i.
   *
   * @param i the position
   * @return its x
   */
  public double x(int i) {
    return v[i * dim];
  }

  /**
   * The y value (latitude in a geometry) of position i.
   *
   * @param i the position
   * @return its y
   */
  public double y(int i) {
    return v[i * dim + 1];
  }

  /**
   * The Z value of position i, or NaN without Z.
   *
   * @param i the position
   * @return its Z
   */
  public double z(int i) {
    if (i < 0 || i >= size()) throw new IndexOutOfBoundsException("position " + i);
    return dim >= 3 ? v[i * dim + 2] : Double.NaN;
  }

  /**
   * The M value of position i, or NaN without M.
   *
   * @param i the position
   * @return its M
   */
  public double m(int i) {
    if (i < 0 || i >= size()) throw new IndexOutOfBoundsException("position " + i);
    return dim == 4 ? v[i * dim + 3] : Double.NaN;
  }

  /**
   * Value j of position i, j from 0 to {@code dimension() - 1}.
   *
   * @param i the position
   * @param j the value
   * @return the value
   */
  public double get(int i, int j) {
    if (j < 0 || j >= dim) throw new IndexOutOfBoundsException("value " + j);
    return v[i * dim + j];
  }

  /**
   * A copy of position i.
   *
   * @param i the position
   * @return its values
   */
  public double[] position(int i) {
    if (i < 0 || i >= size()) throw new IndexOutOfBoundsException("position " + i);
    return Arrays.copyOfRange(v, i * dim, i * dim + dim);
  }

  /**
   * A copy of the positions as an array of arrays.
   *
   * @return the positions
   */
  public double[][] toArray() {
    int n = size();
    double[][] out = new double[n][];
    for (int i = 0; i < n; i++) out[i] = Arrays.copyOfRange(v, i * dim, i * dim + dim);
    return out;
  }

  /**
   * A copy of the flat values.
   *
   * @return the values, {@code size() * dimension()} of them
   */
  public double[] toFlatArray() {
    return v.clone();
  }

  /**
   * Copies the flat values into an array.
   *
   * @param dst where to write
   * @param offset where in dst to start
   */
  public void copyTo(double[] dst, int offset) {
    System.arraycopy(v, 0, dst, offset, v.length);
  }

  /**
   * Same dimension and the same values, compared as {@link Double#equals}
   * does: NaN equals NaN, and 0.0 differs from -0.0.
   */
  @Override
  public boolean equals(Object o) {
    if (this == o) return true;
    if (!(o instanceof Coords)) return false;
    Coords c = (Coords) o;
    return dim == c.dim && Arrays.equals(v, c.v);
  }

  @Override
  public int hashCode() {
    return 31 * dim + Arrays.hashCode(v);
  }

  @Override
  public String toString() {
    StringBuilder sb = new StringBuilder();
    GeoJson.writePath(sb, this);
    return sb.toString();
  }
}
