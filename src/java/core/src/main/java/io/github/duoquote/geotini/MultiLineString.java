package io.github.duoquote.geotini;

import java.util.Arrays;
import java.util.List;

/** A GeoJSON MultiLineString. */
public final class MultiLineString extends Geometry {
  final List<Coords> lines;

  MultiLineString(List<Coords> lines) {
    this.lines = lines;
  }

  /**
   * A MultiLineString of the given lines.
   *
   * @param lines the lines, each a sequence of positions
   * @return the MultiLineString
   */
  public static MultiLineString of(List<Coords> lines) {
    return new MultiLineString(copyOf(lines, "lines"));
  }

  /**
   * A MultiLineString of the given lines.
   *
   * @param lines the lines, each a sequence of positions
   * @return the MultiLineString
   */
  public static MultiLineString of(Coords... lines) {
    return of(Arrays.asList(lines));
  }

  @Override
  public GeometryType type() {
    return GeometryType.MULTI_LINE_STRING;
  }

  @Override
  public boolean isEmpty() {
    for (Coords c : lines) if (!c.isEmpty()) return false;
    return true;
  }

  /**
   * The lines, an unmodifiable list.
   *
   * @return the lines
   */
  public List<Coords> lines() {
    return lines;
  }

  @Override
  public boolean equals(Object o) {
    return o instanceof MultiLineString && lines.equals(((MultiLineString) o).lines);
  }

  @Override
  public int hashCode() {
    return 13 + lines.hashCode();
  }
}
