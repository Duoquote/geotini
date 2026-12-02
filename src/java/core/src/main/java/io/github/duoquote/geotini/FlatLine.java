package io.github.duoquote.geotini;

/**
 * A decoded line as one flat array: latitude, longitude, then Z and M when the
 * string has them, point after point. {@link Decoder#decodeLineFlat(String)}
 * returns it.
 *
 * <p>{@link #values()} returns the array itself, not a copy: it belongs to
 * the caller, and nothing else holds it.
 */
public final class FlatLine {
  private final double[] values;
  private final int dimension;

  FlatLine(double[] values, int dimension) {
    this.values = values;
    this.dimension = dimension;
  }

  /**
   * The values, {@code size() * dimension()} of them, latitude first. Not a
   * copy.
   *
   * @return the values
   */
  public double[] values() {
    return values;
  }

  /**
   * Values per point: 2, 3 with Z, or 4 with Z and M.
   *
   * @return the dimension
   */
  public int dimension() {
    return dimension;
  }

  /**
   * The number of points.
   *
   * @return the size
   */
  public int size() {
    return values.length / dimension;
  }

  /**
   * The latitude of point i.
   *
   * @param i the point
   * @return its latitude
   */
  public double lat(int i) {
    return values[i * dimension];
  }

  /**
   * The longitude of point i.
   *
   * @param i the point
   * @return its longitude
   */
  public double lng(int i) {
    return values[i * dimension + 1];
  }

  /**
   * The points as {@code [lat, lng]} arrays (with Z and M), the same as
   * {@link Geotini#decodeLine(String)} gives.
   *
   * @return a new array of arrays
   */
  public double[][] toArray() {
    int n = size();
    double[][] out = new double[n][];
    for (int i = 0; i < n; i++) {
      double[] p = new double[dimension];
      System.arraycopy(values, i * dimension, p, 0, dimension);
      out[i] = p;
    }
    return out;
  }
}
