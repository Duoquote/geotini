package io.github.duoquote.geotini;

import static io.github.duoquote.geotini.Tables.*;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.util.ArrayList;
import java.util.List;

/**
 * The general exact encoder of the JavaScript implementation (slowEncode,
 * SPEC.md section 16 step 6): wide strings, Z and M, and anything the fast
 * paths leave. Every integer here is exact in a double, so long arithmetic
 * gives the same results as JavaScript's numbers.
 */
final class SlowEncoder {
  private static final int KIND_LINE = 0;
  private static final int KIND_RING = 1;
  private static final int KIND_POINTS = 2;

  private static final class Path {
    final int kind;
    /** Latitude, longitude, Z and M of each point, 4 per point. */
    final long[] pts;
    final int closed;
    final int m;

    Path(int kind, long[] pts, int closed, int m) {
      this.kind = kind;
      this.pts = pts;
      this.closed = closed;
      this.m = m;
    }
  }

  private static final class Node {
    int typ;
    long[] point;
    Path[] paths;
    Path[][] polygons;
    Node[] members;
  }

  private final Encoder enc;
  private int prec;
  private double f;
  private final double[] xf = new double[2];
  private int dims;
  private long big;
  private long[] first;
  private int open;
  private int nx;
  private boolean wide;
  private int kMax;
  private int width;
  private int far;
  private final boolean[] xpred = new boolean[2];
  private boolean started;
  private long lat;
  private long lng;
  private int k1;
  private final long[] xv = new long[2];
  private final int[] xk = new int[2];
  private final long[] vals = new long[2 * BLOCK];
  private final long[] ex = new long[BLOCK];
  private int bestCost;
  private int planK;

  SlowEncoder(Encoder enc) {
    this.enc = enc;
  }

  private static long quant(double x, double sc) {
    double v = x * sc;
    if (Double.isNaN(v) || Double.isInfinite(v)) {
      throw new GeotiniException(Code.INVALID_COORDINATE, "coordinate " + x + " is not a finite number");
    }
    double r = roundHalfAway(v);
    if (r < -LIMIT50 || r > LIMIT50) {
      throw new GeotiniException(Code.COORDINATE_TOO_LARGE, "coordinate " + x + " is past 2^50 after rounding");
    }
    return (long) r;
  }

  /** Rounds one position of d values from v[at] on into q[o], latitude first. */
  private void pos(double[] v, int at, int d, long[] q, int o) {
    if (dims != 0 && dims != d) {
      throw new GeotiniException(Code.DIMENSION_MISMATCH, "positions with " + dims + " and " + d + " values in one geometry");
    }
    dims = d;
    q[o] = quant(v[at + 1], f);
    q[o + 1] = quant(v[at], f);
    for (int x = 2; x < d; x++) q[o + x] = quant(v[at + x], xf[x - 2]);
    big = Math.max(big, Math.max(Math.abs(q[o]), Math.abs(q[o + 1])));
    if (first == null) first = new long[] {q[o], q[o + 1]};
  }

  private Path path(Coords c, int kind) {
    int n = c.size();
    long[] pts = new long[n * 4];
    for (int i = 0; i < n; i++) pos(c.v, i * c.dim, c.dim, pts, i * 4);
    int closed = 0;
    if (kind != KIND_POINTS && n > 1) {
      int l = (n - 1) * 4;
      if (pts[0] == pts[l] && pts[1] == pts[l + 1] && pts[2] == pts[l + 2] && pts[3] == pts[l + 3]) closed = 1;
    }
    if (kind == KIND_RING && closed == 0) open = 1;
    return new Path(kind, pts, closed, n - closed);
  }

  private Path[] rings(List<Coords> rs) {
    Path[] out = new Path[rs.size()];
    for (int i = 0; i < out.length; i++) out[i] = path(rs.get(i), KIND_RING);
    return out;
  }

  private Node prep(Geometry g, int depth) {
    if (g == null) throw new GeotiniException(Code.INVALID_GEOMETRY, "null geometry");
    Node node = new Node();
    node.typ = g.type().ordinal();
    switch (g.type()) {
      case POINT: {
        double[] p = ((Point) g).pos;
        if (p.length > 0) {
          long[] q = new long[4];
          pos(p, 0, p.length, q, 0);
          node.point = q;
        }
        return node;
      }
      case LINE_STRING:
        node.paths = new Path[] {path(((LineString) g).coords, KIND_LINE)};
        return node;
      case MULTI_POINT:
        node.paths = new Path[] {path(((MultiPoint) g).coords, KIND_POINTS)};
        return node;
      case MULTI_LINE_STRING: {
        List<Coords> lines = ((MultiLineString) g).lines;
        node.paths = new Path[lines.size()];
        for (int i = 0; i < node.paths.length; i++) node.paths[i] = path(lines.get(i), KIND_LINE);
        return node;
      }
      case POLYGON:
        node.polygons = new Path[][] {rings(((Polygon) g).rings)};
        return node;
      case MULTI_POLYGON: {
        List<Polygon> polys = ((MultiPolygon) g).polygons;
        node.polygons = new Path[polys.size()][];
        for (int i = 0; i < node.polygons.length; i++) node.polygons[i] = rings(polys.get(i).rings);
        return node;
      }
      default: {
        if (depth >= MAX_DEPTH) throw new GeotiniException(Code.TOO_DEEP);
        List<Geometry> ms = ((GeometryCollection) g).geometries;
        node.members = new Node[ms.size()];
        for (int i = 0; i < node.members.length; i++) node.members[i] = prep(ms.get(i), depth + 1);
        return node;
      }
    }
  }

  private static void allPaths(Node n, List<Path> out) {
    if (n.paths != null) {
      for (Path p : n.paths) out.add(p);
    } else if (n.polygons != null) {
      for (Path[] r : n.polygons) for (Path p : r) out.add(p);
    } else if (n.members != null) {
      for (Node m : n.members) allPaths(m, out);
    }
  }

  private static int costBig(long z, int k) {
    long q = z >>> k;
    if (q < 6) return (int) q + 1 + k;
    return 2 * (bitLen(q - 2) - 1) + 5 + k;
  }

  /** The exact Rice parameter search of the general encoder. Returns the parameter; the cost goes to bestCost. */
  private int bestKBig(long[] v, int n, int pk, int kmax, int farCost, boolean isPaired, boolean allowZeroMinor) {
    boolean allZero = true;
    for (int i = 0; i < n; i++) {
      if (v[i] != 0) {
        allZero = false;
        break;
      }
    }
    int best = Integer.MAX_VALUE, bk = 0;
    if (allZero) {
      if (allowZeroMinor && pk <= 3) {
        best = 2 * (pk + 1);
        bk = -1;
      }
      if (isPaired && pk <= 2) {
        int c = 2 * (pk + 2);
        if (c < best) {
          best = c;
          bk = -2;
        }
      }
    }
    if (isPaired && !allZero && pk <= 2) {
      int cnt = n >> 1;
      int c = 2 * (pk + 1) + cnt;
      for (int i = 0; i < cnt; i++) {
        long a = v[i], b = v[cnt + i];
        if (a != 0 || b != 0) {
          if (a == 0) b--;
          c += costBig(a, 0) + costBig(b, 0);
        }
      }
      if (c < best) {
        best = c;
        bk = -1;
      }
    }
    for (int k = 0; k <= kmax; k++) {
      int dz = k < pk ? 2 * (pk - k) - 1 : 2 * (k - pk);
      int c = dz < 8 ? dz + 1 : farCost;
      for (int i = 0; i < n && c < best; i++) c += costBig(v[i], k);
      if (c < best) {
        best = c;
        bk = k;
      }
    }
    bestCost = best;
    return bk;
  }

  private void putPos(long[] q, int o) {
    BitWriter w = enc.w;
    if (!started) {
      started = true;
      if (wide) {
        w.putSized(zig64(q[o]));
        w.putSized(zig64(q[o + 1]));
      } else {
        w.putAnchor(q[o], q[o + 1], prec);
      }
    } else {
      long a, b;
      if (wide) {
        a = zig64(q[o] - lat);
        b = zig64(q[o + 1] - lng);
      } else {
        a = zig32((int) (q[o] - lat));
        b = zig32((int) (q[o + 1] - lng));
      }
      int len = Math.max(bitLen(a), bitLen(b));
      if (len == 0) {
        w.put(1, 0);
      } else {
        w.put(1, 1);
        w.put(width, len - 1);
        w.putBig(len, a);
        w.putBig(len, b);
      }
    }
    lat = q[o];
    lng = q[o + 1];
    for (int x = 0; x < nx; x++) {
      w.putSized(zig64(q[o + 2 + x] - xv[x]));
      xv[x] = q[o + 2 + x];
    }
  }

  /**
   * Prices the blocks of a path in a paired mode, from parameter pk, and
   * writes them when emit is set. Returns the cost, or -1 when a value
   * doesn't fit 53 bits in a wide string; the last parameter goes to planK.
   */
  private int blocks(Path p, int mode, int pk, boolean emit) {
    BitWriter w = enc.w;
    long[] pts = p.pts;
    long[] vals = this.vals;
    long va = 0, vb = 0;
    long ve0 = 0, ve1 = 0;
    int cost = 0;
    for (int i = 1; i < p.m; i += BLOCK) {
      int cnt = Math.min(BLOCK, p.m - i);
      for (int j = 0; j < cnt; j++) {
        int idx = i + j;
        long da = pts[idx * 4] - pts[idx * 4 - 4], db = pts[idx * 4 + 1] - pts[idx * 4 - 3];
        if (!wide) {
          da = (int) da;
          db = (int) db;
        }
        long ra = da, rb = db;
        if (mode != 0) {
          ra = da - va;
          rb = db - vb;
          if (!wide) {
            ra = (int) ra;
            rb = (int) rb;
          }
        }
        if (mode == 1) {
          va = da;
          vb = db;
        } else if (mode == 4) {
          if (idx == 1) {
            va = da;
            vb = db;
          } else if (wide) {
            va = (va + da) >> 1;
            vb = (vb + db) >> 1;
          } else {
            va = ((int) (va + da)) >> 1;
            vb = ((int) (vb + db)) >> 1;
          }
        }
        long za, zb;
        if (wide) {
          za = zig64(ra);
          zb = zig64(rb);
          if (za >= 1L << 53 || zb >= 1L << 53) return -1;
        } else {
          za = zig32((int) ra);
          zb = zig32((int) rb);
        }
        vals[j] = za;
        vals[cnt + j] = zb;
      }
      int bk = bestKBig(vals, 2 * cnt, pk, kMax, far, true, false);
      cost += bestCost;
      if (emit) {
        w.putParam(bk, pk, width);
        if (bk == -1) {
          long mask = 0;
          for (int j = 0; j < cnt; j++) {
            mask <<= 1;
            if ((vals[j] | vals[cnt + j]) != 0) mask |= 1;
          }
          w.put(cnt, mask);
          for (int j = 0; j < cnt; j++) {
            long a = vals[j], b = vals[cnt + j];
            if ((a | b) != 0) {
              if (a == 0) b--;
              w.putPair(a, b, 0, 0);
            }
          }
        } else if (bk >= 0) {
          for (int j = 0; j < cnt; j++) w.putPair(vals[j], vals[cnt + j], bk, bk);
        }
        for (int x = 0; x < nx; x++) {
          long ve = x == 0 ? ve0 : ve1;
          for (int j = 0; j < cnt; j++) {
            int idx = i + j;
            long dv = pts[idx * 4 + 2 + x] - pts[idx * 4 - 2 + x];
            long rv = xpred[x] ? dv - ve : dv;
            ve = dv;
            ex[j] = zig64(rv);
            xv[x] = pts[idx * 4 + 2 + x];
          }
          if (x == 0) ve0 = ve;
          else ve1 = ve;
          int ek = bestKBig(ex, cnt, xk[x], KMAX_WIDE, 14, false, true);
          w.putParam(ek, xk[x], 6);
          xk[x] = Math.max(ek, 0);
          if (ek >= 0) for (int j = 0; j < cnt; j++) w.putSingle(ex[j], ek);
        }
      }
      pk = Math.max(bk, 0);
    }
    planK = pk;
    return cost;
  }

  private int pickMode(List<Path> paths) {
    int best = Integer.MAX_VALUE, bestM = 0;
    for (int m : new int[] {0, 1, 4}) {
      int c = MODE_LEN[m], pk = k1;
      boolean ok = true;
      for (Path p : paths) {
        int bits = blocks(p, m, pk, false);
        if (bits < 0) {
          ok = false;
          break;
        }
        c += bits;
        pk = planK;
      }
      if (ok && c < best) {
        best = c;
        bestM = m;
      }
    }
    return bestM;
  }

  private void emitPath(Path p, int mode) {
    BitWriter w = enc.w;
    if (p.kind == KIND_LINE || (p.kind == KIND_RING && open == 1)) w.put(1, p.closed);
    if (!w.putCount(p.m)) throw Encoder.tooMany();
    if (p.m == 0) return;
    putPos(p.pts, 0);
    if (blocks(p, mode, k1, true) < 0) {
      throw new GeotiniException(Code.COORDINATE_TOO_LARGE, "a value too large for the format");
    }
    k1 = planK;
    lat = p.pts[(p.m - 1) * 4];
    lng = p.pts[(p.m - 1) * 4 + 1];
  }

  private void emitBody(Node n) {
    BitWriter w = enc.w;
    switch (n.typ) {
      case 0:
        if (n.point == null) {
          w.put(1, 0);
          return;
        }
        w.put(1, 1);
        putPos(n.point, 0);
        return;
      case 6:
        if (!w.putCount(n.members.length)) throw Encoder.tooMany();
        for (Node m : n.members) {
          w.put(3, m.typ);
          emitBody(m);
        }
        return;
      case 1:
      case 3:
      case 4: {
        List<Path> ps = new ArrayList<>(n.paths.length);
        for (Path p : n.paths) ps.add(p);
        int md = pickMode(ps);
        w.putMode(md);
        if (n.typ == 4 && !w.putCount(n.paths.length)) throw Encoder.tooMany();
        for (Path p : n.paths) emitPath(p, md);
        return;
      }
      default: {
        List<Path> all = new ArrayList<>();
        for (Path[] r : n.polygons) for (Path p : r) all.add(p);
        int md = pickMode(all);
        w.putMode(md);
        if (n.typ == 5 && !w.putCount(n.polygons.length)) throw Encoder.tooMany();
        for (Path[] rings : n.polygons) {
          if (rings.length == 1) {
            w.put(1, 1);
          } else {
            w.put(1, 0);
            if (!w.putCount(rings.length)) throw Encoder.tooMany();
          }
          for (Path r : rings) emitPath(r, md);
        }
      }
    }
  }

  String encode(Geometry g, int prec, int zp, int mp, boolean checksum) {
    this.prec = prec;
    f = POW10[prec];
    xf[0] = POW10[zp];
    xf[1] = POW10[mp];
    dims = 0;
    big = 0;
    first = null;
    open = 0;
    nx = 0;
    xpred[0] = xpred[1] = false;
    started = false;
    lat = lng = 0;
    xv[0] = xv[1] = 0;
    xk[0] = xk[1] = 0;
    Node tree = prep(g, 0);
    if (dims > 2) nx = dims - 2;
    long fi = POW10I[prec];
    wide = prec > 7 || big > 2147483647L || (first != null && (Math.abs(first[0]) > 90 * fi || Math.abs(first[1]) > 180 * fi));
    kMax = wide ? KMAX_WIDE : KMAX_NARROW;
    width = wide ? 6 : 5;
    far = 8 + width;
    List<Path> all = new ArrayList<>();
    allPaths(tree, all);
    for (int d = 0; d < nx; d++) {
      long c0 = 0, c1 = 0;
      boolean safe = true;
      for (Path p : all) {
        long pv = 0;
        for (int i = 1; i < p.m; i++) {
          long dv = p.pts[i * 4 + 2 + d] - p.pts[i * 4 - 2 + d];
          long d2 = dv - pv;
          pv = dv;
          c0 += bitLen(zig64(dv));
          if (zig64(d2) >= 1L << 53) safe = false;
          c1 += bitLen(zig64(d2));
        }
      }
      xpred[d] = safe && c1 < c0;
    }
    int o = 0;
    if (wide) o |= 32;
    if (open == 1) o |= 16;
    if (nx > 0) o |= 8;
    if (nx > 1) o |= 4;
    if (checksum) o |= 2;
    enc.w.putHeader(tree.typ, prec, o, zp, xpred[0], mp, xpred[1]);
    k1 = KI[prec];
    emitBody(tree);
    return enc.w.text(checksum);
  }
}
