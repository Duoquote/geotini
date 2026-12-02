package io.github.duoquote.geotini;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * A GeoJSON geometry: one of {@link Point}, {@link MultiPoint},
 * {@link LineString}, {@link MultiLineString}, {@link Polygon},
 * {@link MultiPolygon} and {@link GeometryCollection}. No other subclasses
 * exist.
 *
 * <p>Geometries are immutable and safe to share between threads. Positions
 * are in GeoJSON order: longitude, latitude, then Z and M when present.
 * {@link #toString()} gives the geometry as GeoJSON text.
 */
public abstract class Geometry {
  Geometry() {}

  /**
   * The geometry's type.
   *
   * @return the type
   */
  public abstract GeometryType type();

  /**
   * Whether the geometry has no positions at all.
   *
   * @return true if empty
   */
  public abstract boolean isEmpty();

  /**
   * The geometry as a GeoJSON geometry object, the same text
   * {@link GeoJson#write(Geometry)} gives.
   *
   * @return the GeoJSON text
   */
  public String toGeoJson() {
    return GeoJson.write(this);
  }

  /** The geometry as GeoJSON text. */
  @Override
  public String toString() {
    return GeoJson.write(this);
  }

  static <T> List<T> copyOf(List<? extends T> items, String what) {
    if (items == null) throw new NullPointerException(what);
    ArrayList<T> out = new ArrayList<>(items.size());
    for (T t : items) {
      if (t == null) throw new NullPointerException("null in " + what);
      out.add(t);
    }
    return Collections.unmodifiableList(out);
  }

  @SuppressWarnings("unchecked")
  static <T> List<T> wrap(Object[] items) {
    return (List<T>) Collections.unmodifiableList(java.util.Arrays.asList(items));
  }
}
