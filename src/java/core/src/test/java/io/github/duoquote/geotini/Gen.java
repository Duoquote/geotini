package io.github.duoquote.geotini;

import java.util.ArrayList;
import java.util.List;
import java.util.SplittableRandom;

/**
 * Random geometries, lines and options aimed at the encoder's branches: GPS
 * noise, right-angled buildings (ortho), straight runs (slope modes), repeated
 * points (all-zero and sparse blocks), half-way values, the edges of the globe
 * and of 32 bits, wide strings, Z and M.
 */
final class Gen {
  final SplittableRandom r;

  Gen(long seed) {
    r = new SplittableRandom(seed);
  }

  int below(int n) {
    return r.nextInt(n);
  }

  boolean chance(double p) {
    return r.nextDouble() < p;
  }

  Options options() {
    Options.Builder b = Options.builder();
    int p;
    switch (below(6)) {
      case 0:
        p = below(16);
        break;
      case 1:
        p = below(5);
        break;
      case 2:
        p = 8 + below(8);
        break;
      default:
        p = 5 + below(3);
    }
    b.precision(p);
    if (chance(0.3)) b.zPrecision(below(16));
    if (chance(0.2)) b.mPrecision(below(16));
    if (chance(0.2)) b.checksum(chance(0.5) ? Checksum.FULL : Checksum.SHORT);
    int f = below(3);
    b.favor(f == 0 ? Favor.DEFAULT : f == 1 ? Favor.SIZE : Favor.SPEED);
    return b.build();
  }

  int dim() {
    double x = r.nextDouble();
    return x < 0.7 ? 2 : x < 0.9 ? 3 : 4;
  }

  /** A number with digits past the precision, or exactly half way, or an integer. */
  double jitter(double v, int prec) {
    double unit = Math.pow(10, -prec);
    switch (below(8)) {
      case 0:
        return Math.floor(v / unit) * unit + unit / 2; // half way, as near as a double gets
      case 1:
        return Math.rint(v);
      case 2:
        return v + r.nextDouble() * unit;
      default:
        return v;
    }
  }

  /** A path of n positions, GeoJSON order, in one of several shapes. */
  double[][] path(int n, int prec, int dim, boolean closed) {
    double unit = Math.pow(10, -Math.min(prec, 9));
    double x, y;
    int start = below(10);
    if (start == 0) {
      x = (r.nextDouble() * 2 - 1) * 180;
      y = (r.nextDouble() * 2 - 1) * 90;
    } else if (start == 1) {
      x = chance(0.5) ? 180 : -180;
      y = chance(0.5) ? 90 : -90;
    } else if (start == 2 && prec >= 7) {
      x = (r.nextDouble() * 2 - 1) * 400; // off the globe: wide
      y = (r.nextDouble() * 2 - 1) * 400;
    } else {
      x = -10 + r.nextDouble() * 40;
      y = 35 + r.nextDouble() * 25;
    }
    int shape = below(6);
    double step = unit * Math.pow(10, r.nextDouble() * 4);
    double dx = (r.nextDouble() * 2 - 1) * step, dy = (r.nextDouble() * 2 - 1) * step;
    double z = r.nextDouble() * 1000, m = r.nextDouble() * 1e6;
    double[][] out = new double[n][];
    for (int i = 0; i < n; i++) {
      double[] p = new double[dim];
      p[0] = jitter(x, prec);
      p[1] = jitter(y, prec);
      if (dim >= 3) p[2] = chance(0.1) ? Math.rint(z) : z;
      if (dim == 4) p[3] = m;
      out[i] = p;
      switch (shape) {
        case 0: // GPS noise
          x += (r.nextDouble() * 2 - 1) * step;
          y += (r.nextDouble() * 2 - 1) * step;
          break;
        case 1: // right angles
          if (i % 2 == 0) x += dx;
          else y += dy;
          if (chance(0.3)) {
            double t = dx;
            dx = -dy;
            dy = t;
          }
          break;
        case 2: // a straight run with small errors
          x += dx + (r.nextDouble() - 0.5) * unit * 3;
          y += dy + (r.nextDouble() - 0.5) * unit * 3;
          break;
        case 3: // mostly repeated points
          if (chance(0.15)) {
            x += (r.nextDouble() * 2 - 1) * step;
            y += (r.nextDouble() * 2 - 1) * step;
          }
          break;
        case 4: // rare large jumps
          x += chance(0.05) ? (r.nextDouble() * 2 - 1) * 50 : dx;
          y += chance(0.05) ? (r.nextDouble() * 2 - 1) * 20 : dy;
          break;
        default: // accelerating
          dx *= 1.1;
          dy *= 0.95;
          x += dx;
          y += dy;
      }
      z += (r.nextDouble() * 2 - 1) * 3;
      m += 1 + r.nextDouble();
    }
    if (closed && n > 1) out[n - 1] = out[0].clone();
    return out;
  }

  int length() {
    switch (below(7)) {
      case 0:
        return below(19);
      case 1:
        return 65 + below(600);
      case 2:
        return 19 + below(50);
      case 3:
        return new int[] {0, 1, 2, 3, 4, 5, 16, 17, 18, 19, 33, 64, 65, 66, 161, 162}[below(16)];
      default:
        return below(120);
    }
  }

  Coords coords(int prec, int dim, boolean closed) {
    int n = length();
    if (closed && n > 0 && n < 4) n = 4 + below(30);
    return Coords.of(path(n, prec, dim, closed));
  }

  Polygon polygon(int prec, int dim) {
    int rings = chance(0.7) ? 1 : below(4);
    List<Coords> rs = new ArrayList<>();
    for (int i = 0; i < rings; i++) rs.add(coords(prec, dim, !chance(0.05)));
    return Polygon.of(rs);
  }

  Geometry geometry(int prec, int dim, int depth) {
    int t = below(depth > 3 ? 6 : 7);
    switch (t) {
      case 0: {
        if (chance(0.05)) return Point.empty();
        double[] p = path(1, prec, dim, false)[0];
        return Point.of(p);
      }
      case 1:
        return LineString.of(coords(prec, dim, chance(0.15)));
      case 2:
        return polygon(prec, dim);
      case 3:
        return MultiPoint.of(coords(prec, dim, false));
      case 4: {
        int n = below(5);
        List<Coords> ls = new ArrayList<>();
        for (int i = 0; i < n; i++) ls.add(coords(prec, dim, chance(0.1)));
        return MultiLineString.of(ls);
      }
      case 5: {
        int n = below(4);
        List<Polygon> ps = new ArrayList<>();
        for (int i = 0; i < n; i++) ps.add(polygon(prec, dim));
        return MultiPolygon.of(ps);
      }
      default: {
        int n = below(4);
        List<Geometry> gs = new ArrayList<>();
        for (int i = 0; i < n; i++) gs.add(geometry(prec, dim, depth + 1));
        return GeometryCollection.of(gs);
      }
    }
  }

  /** Damages a string: a character changed, dropped, added or swapped, or the string cut. */
  String mutate(String s) {
    StringBuilder b = new StringBuilder(s);
    int times = 1 + below(3);
    for (int t = 0; t < times; t++) {
      int i = b.length() == 0 ? 0 : below(b.length());
      char c = Tables.ALPHABET.charAt(below(64));
      switch (below(6)) {
        case 0:
          if (b.length() > 0) b.setCharAt(i, c);
          break;
        case 1:
          if (b.length() > 0) b.deleteCharAt(i);
          break;
        case 2:
          b.insert(i, c);
          break;
        case 3:
          if (b.length() > 1) {
            int j = (i + 1) % b.length();
            char a = b.charAt(i);
            b.setCharAt(i, b.charAt(j));
            b.setCharAt(j, a);
          }
          break;
        case 4:
          b.setLength(i);
          break;
        default:
          if (b.length() > 0) {
            char ch = b.charAt(i);
            int v = ch < 128 && Tables.B64[ch] >= 0 ? Tables.B64[ch] ^ (1 << below(6)) : below(64);
            b.setCharAt(i, Tables.ALPHABET.charAt(v));
          }
      }
    }
    return b.toString();
  }
}
