package io.github.duoquote.geotini;

import static io.github.duoquote.geotini.Tables.*;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.util.Arrays;
import java.util.List;

/**
 * The canonical encoder of SPEC.md section 16.4, what {@link Favor#SIZE}
 * means. It also writes every string the fast paths of {@link Encoder} don't:
 * wide ones and ones with Z or M. For each geometry it costs every mode
 * exactly, block by block with the carried parameters, and for each block
 * every parameter; a tie goes to the lowest. Integers only, and costs summed
 * in 64 bits, so every implementation writes the same string.
 */
final class CanonicalEncoder {
  private static final int KIND_LINE = 0;
  private static final int KIND_RING = 1;
  private static final int KIND_POINTS = 2;
  private static final int KIND_POINT = 3;
  /** A parameter the block doesn't read. */
  private static final int NONE = -9;
  private static final long NO_COST = Long.MAX_VALUE;

  private final BitWriter w;

  // Every position of the geometry as integers, in the order they're written:
  // latitude, longitude, Z and M.
  private long[] ca = new long[256];
  private long[] cb = new long[256];
  private long[] ce0 = new long[256];
  private long[] ce1 = new long[256];
  private int cn;

  // Per entry, a path or a Point's position: where it starts in ca, its
  // coded points, whether it's closed, and its kind.
  private int[] es = new int[16];
  private int[] em = new int[16];
  private int[] ec = new int[16];
  private int[] ek = new int[16];
  private int ne;

  // The values one mode writes for the steps of one path.
  private long[] r1 = new long[256];
  private long[] r2 = new long[256];
  private final long[] bv = new long[34];
  private final long[] bw = new long[34];

  private int prec;
  private double f;
  private final double[] xf = new double[2];
  private int dims;
  private boolean big;
  private int open;
  private int longest;

  private boolean wide;
  private int kMax;
  private int width;
  private int far;
  private int nx;
  private final int[] xpred = new int[2];

  // State carried through the string while it's written.
  private boolean started;
  private long lat;
  private long lng;
  private int k1;
  private int k2;
  private final long[] xv = new long[2];
  private final int[] xk = new int[2];
  private int pi;

  // What bestK and block leave behind.
  private long kbits;
  private int bk1;
  private int bk2;

  // The ortho frame (SPEC.md section 9.4).
  private boolean fswU;
  private boolean fswV;
  private int fsU;
  private int fsV;

  CanonicalEncoder(BitWriter w) {
    this.w = w;
  }

  // ------------------------------------------------------------------ input

  private static long quant(double x, double sc) {
    double v = x * sc;
    if (Double.isNaN(v) || Double.isInfinite(v)) {
      throw new GeotiniException(Code.INVALID_COORDINATE, "coordinate " + x + " is not a finite number");
    }
    double r = roundHalfAway(v);
    if (r < -LIMIT50 || r > LIMIT50) {
      throw new GeotiniException(Code.COORDINATE_TOO_LARGE, "coordinate " + x + " is past 2^50 after rounding");
    }
    // (long) -0.0 is 0: a zero is never negative.
    return (long) r;
  }

  /** Rounds one position of d values from v[at] on, latitude first, and adds it. */
  private void pos(double[] v, int at, int d) {
    if (dims != 0 && dims != d) {
      throw new GeotiniException(Code.DIMENSION_MISMATCH, "positions with " + dims + " and " + d + " values in one geometry");
    }
    dims = d;
    if (cn == ca.length) {
      int c = cn * 2;
      ca = Arrays.copyOf(ca, c);
      cb = Arrays.copyOf(cb, c);
      ce0 = Arrays.copyOf(ce0, c);
      ce1 = Arrays.copyOf(ce1, c);
    }
    long a = quant(v[at + 1], f), b = quant(v[at], f);
    ca[cn] = a;
    cb[cn] = b;
    if (a != (int) a || b != (int) b) big = true;
    if (d > 2) ce0[cn] = quant(v[at + 2], xf[0]);
    if (d > 3) ce1[cn] = quant(v[at + 3], xf[1]);
    cn++;
  }

  private void entry(int at, int m, int closed, int kind) {
    if (ne == es.length) {
      int c = ne * 2;
      es = Arrays.copyOf(es, c);
      em = Arrays.copyOf(em, c);
      ec = Arrays.copyOf(ec, c);
      ek = Arrays.copyOf(ek, c);
    }
    es[ne] = at;
    em[ne] = m;
    ec[ne] = closed;
    ek[ne] = kind;
    ne++;
  }

  /**
   * A line, a ring or the points of a MultiPoint. A line or ring whose last
   * position repeats its first in every value is closed, and the repeat
   * isn't written.
   */
  private void path(Coords c, int kind) {
    int at = cn, n = c.size();
    for (int i = 0; i < n; i++) pos(c.v, i * c.dim, c.dim);
    int e = cn - 1;
    int closed = 0;
    if (kind != KIND_POINTS && n > 1 && ca[at] == ca[e] && cb[at] == cb[e] && (dims < 3 || ce0[at] == ce0[e])
        && (dims < 4 || ce1[at] == ce1[e])) {
      closed = 1;
    }
    if (kind == KIND_RING && closed == 0) open = 1;
    if (n > longest) longest = n;
    entry(at, n - closed, closed, kind);
  }

  private void collect(Geometry g, int depth) {
    if (g == null) throw new GeotiniException(Code.INVALID_GEOMETRY, "null geometry");
    switch (g.type()) {
      case POINT: {
        double[] p = ((Point) g).pos;
        if (p.length > 0) {
          entry(cn, 1, 0, KIND_POINT);
          pos(p, 0, p.length);
        }
        return;
      }
      case LINE_STRING:
        path(((LineString) g).coords, KIND_LINE);
        return;
      case MULTI_POINT:
        path(((MultiPoint) g).coords, KIND_POINTS);
        return;
      case MULTI_LINE_STRING:
        for (Coords l : ((MultiLineString) g).lines) path(l, KIND_LINE);
        return;
      case POLYGON:
        for (Coords r : ((Polygon) g).rings) path(r, KIND_RING);
        return;
      case MULTI_POLYGON:
        for (Polygon p : ((MultiPolygon) g).polygons) {
          for (Coords r : p.rings) path(r, KIND_RING);
        }
        return;
      default:
        if (depth >= MAX_DEPTH) throw new GeotiniException(Code.TOO_DEEP);
        for (Geometry m : ((GeometryCollection) g).geometries) collect(m, depth + 1);
    }
  }

  // ------------------------------------------------------------------ costs

  /** The bits of a Rice-T6 value z with parameter k (SPEC.md section 16.4). */
  private static int rbits(long z, int k) {
    long q = z >>> k;
    if (q < 6) return (int) q + 1 + k;
    return 2 * (bitLen(q - 2) - 1) + 5 + k;
  }

  /** The bits of a parameter k after prev. */
  private static int pbits(int k, int prev, int far) {
    int dz = k < prev ? 2 * (prev - k) - 1 : 2 * (k - prev);
    return dz < 8 ? dz + 1 : far;
  }

  /**
   * The parameter of a block of n values after pk, and its bits in kbits.
   * kind 0: a paired block (every z1, then every z2), which can be -2 (all
   * zero) or -1 (sparse). kind 1: k1. kind 2: k2 or an extra coordinate,
   * which can be -1 (all zero).
   *
   * <p>The choice is the cheapest of every parameter, and the lowest of
   * those that cost the same. Not every one is costed, as in the JavaScript
   * encoder: a value of bit length L takes at least k + 1 bits at k, and at
   * least 2L - k - 1, so with s the sum of the bit lengths a block of n
   * values takes more than n(k + 1) and more than 2s - n(k + 1). Once one
   * parameter near s / n is costed, those two bounds rule out most of the
   * others, and none of them could have won.
   */
  private int bestK(long[] v, int n, int pk, int kMax, int far, int kind) {
    long best = NO_COST;
    int bk = 0;
    long s = 0;
    for (int i = 0; i < n; i++) s += bitLen(v[i]);
    if (s == 0) {
      if (kind != 1) {
        bk = kind == 0 ? -2 : -1;
        best = pbits(bk, pk, far);
      }
    } else if (kind == 0) {
      int cnt = n >> 1;
      long c = pbits(-1, pk, far) + cnt;
      for (int i = 0; i < cnt; i++) {
        long a = v[i], b = v[cnt + i];
        if ((a | b) != 0) c += rbits(a, 0) + rbits(a == 0 ? b - 1 : b, 0);
      }
      best = c;
      bk = -1;
    }
    int kg = (int) Math.min(s / n, kMax);
    long cg = pbits(kg, pk, far);
    for (int i = 0; i < n; i++) cg += rbits(v[i], kg);
    // kg or a parameter below it takes this over: nothing from here on is
    // accepted unless it costs less than best.
    if (cg < best) best = cg + 1;
    for (int k = 0; k <= kMax; k++) {
      long low = (long) n * (k + 1);
      if (low + 1 >= best) break;
      if (2 * s - low + 1 >= best) continue;
      long c;
      if (k == kg) {
        c = cg;
      } else {
        c = pbits(k, pk, far);
        for (int i = 0; i < n && c < best; i++) c += rbits(v[i], k);
      }
      if (c < best) {
        best = c;
        bk = k;
      }
    }
    kbits = best;
    return bk;
  }

  // ------------------------------------------------------------------ values

  private void setFrame(int ua, int ub, int c2) {
    while (abs32(ua) >= 262144 || abs32(ub) >= 262144) {
      ua >>= 1;
      ub >>= 1;
    }
    int va = -((c2 * ub + 2048) >> 12);
    int vb = ua;
    if (abs32(ub) >= abs32(ua)) {
      fswU = true;
      fsU = divSlope(ua, ub);
    } else {
      fswU = false;
      fsU = divSlope(ub, ua);
    }
    if (abs32(vb) >= abs32(va)) {
      fswV = true;
      fsV = divSlope(va, vb);
    } else {
      fswV = false;
      fsV = divSlope(vb, va);
    }
  }

  /** The value slope-fold writes for a major step u: below -2^29 the fold of u + 2^32, which unfold7 wraps back. */
  private static long fold7(int u) {
    if (u < -536870912) {
      long x = u + 4294967296L;
      return x + x / 7;
    }
    if (u < 0) return (-(long) u - 1) * 8 + 7;
    // In 64 bits: u + u / 7 passes 2^31 from u = 1,879,048,192.
    return u + (long) (u / 7);
  }

  /**
   * The values mode writes for the steps of entry t, into r1 and r2. False
   * when it can't: a value of 2^53 or more in a wide string, or, for a split
   * mode in a wide string, a step outside 32 bits.
   */
  private boolean resid(int t, int mode) {
    int at = es[t], m = em[t];
    long[] a = ca, b = cb, o1 = r1, o2 = r2;
    if (mode == 0 || mode == 1 || mode == 4) {
      long va = 0, vb = 0;
      for (int i = 1; i < m; i++) {
        long da = a[at + i] - a[at + i - 1], db = b[at + i] - b[at + i - 1];
        long za, zb;
        if (wide) {
          long ra = mode == 0 ? da : da - va, rb = mode == 0 ? db : db - vb;
          if (mode == 1) {
            va = da;
            vb = db;
          } else if (mode == 4) {
            va = i == 1 ? da : (va + da) >> 1;
            vb = i == 1 ? db : (vb + db) >> 1;
          }
          za = zig64(ra);
          zb = zig64(rb);
          if (za >= 1L << 53 || zb >= 1L << 53) return false;
        } else {
          int ia = (int) da, ib = (int) db;
          int ra = mode == 0 ? ia : ia - (int) va, rb = mode == 0 ? ib : ib - (int) vb;
          if (mode == 1) {
            va = ia;
            vb = ib;
          } else if (mode == 4) {
            va = i == 1 ? ia : ((int) va + ia) >> 1;
            vb = i == 1 ? ib : ((int) vb + ib) >> 1;
          }
          za = zig32(ra);
          zb = zig32(rb);
        }
        o1[i - 1] = za;
        o2[i - 1] = zb;
      }
      return true;
    }
    long lat0 = a[at], lng0 = b[at];
    int c2 = mode == 3 ? cos2Spec(lat0, prec) : 0, c2s = c2 >> 4;
    boolean closing = mode == 3 && ec[t] == 1 && m >= 4;
    boolean sw = true;
    int s = 0, sg = 0, pM = 0;
    long maxL1 = 0;
    boolean nextV = true;
    int da1 = 0, db1 = 0;
    for (int i = 1; i < m; i++) {
      long xa = a[at + i] - a[at + i - 1], xb = b[at + i] - b[at + i - 1];
      if (wide && (xa != (int) xa || xb != (int) xb)) return false;
      int da = (int) xa, db = (int) xb;
      if (i == 1) {
        o1[0] = zig32(da);
        o2[0] = zig32(db);
        if (mode == 3) {
          da1 = da;
          db1 = db;
          setFrame(da, db, c2);
          maxL1 = abs32(da) + abs32(db);
        } else {
          sw = abs32(db) >= abs32(da);
          int dM = sw ? db : da;
          s = divSlope(sw ? da : db, dM);
          pM = dM;
          sg = dM != 0 ? dM >> 31 : 0;
        }
      } else if (mode != 3) {
        int dM = sw ? db : da, dm = sw ? da : db;
        int ev = dm - ((dM * s + 2048) >> 12);
        if (mode == 5) o1[i - 1] = zig32(dM - pM);
        else o1[i - 1] = fold7((dM ^ sg) - sg);
        o2[i - 1] = zig32(ev);
        pM = dM;
        if (abs32(dm) > abs32(dM)) {
          sw = !sw;
          s = divSlope(dM, dm);
          pM = dm;
        } else if (ev != 0 && dM != 0) {
          int ds = divSlope(ev, dM);
          if (abs32(dM) < 4) ds >>= 1;
          s += ds;
        }
        if (pM != 0) sg = pM >> 31;
      } else if (closing && i == m - 1) {
        // The closing corner: what's left to the first point along the next edge direction.
        int pa = -da1, pb = -db1;
        if (m != 4) {
          boolean cw = nextV ? fswV : fswU;
          int cs = nextV ? fsV : fsU;
          long pA = cw ? cs >> 4 : 256, pB = cw ? 256 : cs >> 4;
          long wB = (c2s * pB + 128) >> 8, denom = pA * pA + wB * pB;
          long num = (long) (int) (lat0 - a[at + i - 1]) * pA + (long) (int) (lng0 - b[at + i - 1]) * wB;
          pa = (int) (num * pA / denom);
          pb = (int) (num * pB / denom);
        }
        o1[i - 1] = zig32(da - pa);
        o2[i - 1] = zig32(db - pb);
      } else {
        boolean cw = nextV ? fswV : fswU;
        int cs = nextV ? fsV : fsU;
        int dM = cw ? db : da;
        int ev = (cw ? da : db) - ((dM * cs + 2048) >> 12);
        o1[i - 1] = zig32(dM);
        o2[i - 1] = zig32(ev);
        boolean ow = nextV ? fswU : fswV;
        int os = nextV ? fsU : fsV;
        int oerr = (ow ? da : db) - (((ow ? db : da) * os + 2048) >> 12);
        boolean stayed = abs32(ev) <= abs32(oerr);
        boolean wasU = nextV ? !stayed : stayed;
        nextV = wasU;
        long ada = abs32(da), adb = abs32(db);
        if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
          maxL1 = ada + adb;
          if (wasU) setFrame(da, db, c2);
          else setFrame(db, -div32(da << 12, c2), c2);
        }
      }
    }
    return true;
  }

  /**
   * The parameters of the block of cnt steps from step i of a path of n
   * steps, after ck1 and ck2: bk1 and bk2 (NONE when the block doesn't read
   * one). Returns their bits with the values they code.
   */
  private long block(boolean split, boolean closing, int n, int i, int cnt, int ck1, int ck2) {
    if (!split) {
      for (int j = 0; j < cnt; j++) {
        bv[j] = r1[i + j];
        bv[cnt + j] = r2[i + j];
      }
      bk1 = bk2 = bestK(bv, 2 * cnt, ck1, kMax, far, 0);
      return kbits;
    }
    int n1 = 0, n2 = 0;
    long bits = 0;
    for (int j = i; j < i + cnt; j++) {
      if (j == 0) {
        bv[n1++] = r1[0];
        bv[n1++] = r2[0];
      } else if (closing && j == n - 1) {
        bw[n2++] = r1[j];
        bw[n2++] = r2[j];
      } else {
        bv[n1++] = r1[j];
        bw[n2++] = r2[j];
      }
    }
    bk1 = bk2 = NONE;
    if (n1 > 0) {
      bk1 = bestK(bv, n1, ck1, KMAX_NARROW, 13, 1);
      bits = kbits;
    }
    if (n2 > 0) {
      bk2 = bestK(bw, n2, ck2, KMAX_NARROW, 13, 2);
      bits += kbits;
    }
    return bits;
  }

  /**
   * The mode of the geometry whose paths are entries from to to - 1: the
   * cheapest, and the lowest of those. 0 when it has no step to predict.
   */
  private int pickMode(int from, int to) {
    boolean steps = false;
    for (int t = from; t < to; t++) if (em[t] > 1) steps = true;
    if (!steps) return 0;
    long best = NO_COST;
    int bm = 0;
    for (int md = 0; md < 6; md++) {
      boolean split = md == 2 || md == 3 || md == 5;
      long c = MODE_LEN[md];
      int ck1 = k1, ck2 = k2;
      for (int t = from; t < to && c != NO_COST; t++) {
        int n = em[t] - 1;
        if (n < 1) continue;
        if (!resid(t, md)) {
          c = NO_COST;
          break;
        }
        boolean closing = md == 3 && ec[t] == 1 && em[t] >= 4;
        for (int i = 0; i < n; i += BLOCK) {
          c += block(split, closing, n, i, Math.min(BLOCK, n - i), ck1, ck2);
          if (bk1 != NONE) ck1 = Math.max(bk1, 0);
          if (split && bk2 != NONE) ck2 = Math.max(bk2, 0);
        }
      }
      if (c < best) {
        best = c;
        bm = md;
      }
    }
    return bm;
  }

  // ------------------------------------------------------------------ writing

  private void putPos(int i) {
    long a = ca[i], b = cb[i];
    if (!started) {
      started = true;
      if (wide) {
        w.putSized(zig64(a));
        w.putSized(zig64(b));
      } else {
        w.putAnchor(a, b, prec);
      }
    } else {
      long za = wide ? zig64(a - lat) : zig32((int) (a - lat));
      long zb = wide ? zig64(b - lng) : zig32((int) (b - lng));
      int len = Math.max(bitLen(za), bitLen(zb));
      if (len == 0) {
        w.put(1, 0);
      } else {
        w.put(1, 1);
        w.put(width, len - 1);
        w.putBig(len, za);
        w.putBig(len, zb);
      }
    }
    lat = a;
    lng = b;
    if (nx > 0) {
      w.putSized(zig64(ce0[i] - xv[0]));
      xv[0] = ce0[i];
      if (nx > 1) {
        w.putSized(zig64(ce1[i] - xv[1]));
        xv[1] = ce1[i];
      }
    }
  }

  private void putCount(int n) {
    if (!w.putCount(n)) throw Encoder.tooMany();
  }

  private void putPath(int t, int mode) {
    int kind = ek[t], at = es[t], m = em[t];
    if (kind == KIND_LINE || (kind == KIND_RING && open == 1)) w.put(1, ec[t]);
    putCount(m);
    if (m == 0) return;
    putPos(at);
    int n = m - 1;
    boolean split = mode == 2 || mode == 3 || mode == 5;
    boolean closing = mode == 3 && ec[t] == 1 && m >= 4;
    long ve0 = 0, ve1 = 0;
    if (n > 0 && !resid(t, mode)) throw new IllegalStateException("mode " + mode + " can't write this path");
    for (int i = 0; i < n; i += BLOCK) {
      int cnt = Math.min(BLOCK, n - i);
      block(split, closing, n, i, cnt, k1, k2);
      int a = bk1, b = bk2;
      if (!split) {
        w.putParam(a, k1, width);
        k1 = Math.max(a, 0);
        if (a == -1) {
          long mask = 0;
          for (int j = i; j < i + cnt; j++) mask = (mask << 1) | ((r1[j] | r2[j]) != 0 ? 1 : 0);
          w.put(cnt, mask);
          for (int j = i; j < i + cnt; j++) {
            long u = r1[j], v = r2[j];
            if ((u | v) != 0) w.putPair(u, u == 0 ? v - 1 : v, 0, 0);
          }
        } else if (a >= 0) {
          for (int j = i; j < i + cnt; j++) w.putPair(r1[j], r2[j], a, a);
        }
      } else {
        if (a != NONE) {
          w.putParam(a, k1, 5);
          k1 = a;
        }
        if (b != NONE) {
          w.putParam(b, k2, 5);
          k2 = Math.max(b, 0);
        }
        for (int j = i; j < i + cnt; j++) {
          if (j == 0) {
            w.putPair(r1[0], r2[0], a, a);
          } else if (closing && j == n - 1) {
            if (b >= 0) w.putPair(r1[j], r2[j], b, b);
          } else if (b < 0) {
            w.putSingle(r1[j], a);
          } else {
            w.putPair(r1[j], r2[j], a, b);
          }
        }
      }
      for (int d = 0; d < nx; d++) {
        long[] e = d == 0 ? ce0 : ce1;
        long ve = d == 0 ? ve0 : ve1;
        for (int j = 0, x = at + 1 + i; j < cnt; j++, x++) {
          long dv = e[x] - e[x - 1];
          bv[j] = zig64(xpred[d] == 1 ? dv - ve : dv);
          ve = dv;
        }
        if (d == 0) ve0 = ve;
        else ve1 = ve;
        int k = bestK(bv, cnt, xk[d], KMAX_WIDE, 14, 2);
        w.putParam(k, xk[d], 6);
        xk[d] = Math.max(k, 0);
        if (k >= 0) for (int j = 0; j < cnt; j++) w.putSingle(bv[j], k);
      }
    }
    int e = at + n;
    lat = ca[e];
    lng = cb[e];
    xv[0] = ce0[e];
    xv[1] = ce1[e];
  }

  private void putRings(int n, int mode) {
    if (n == 1) {
      w.put(1, 1);
    } else {
      w.put(1, 0);
      putCount(n);
    }
    for (int i = 0; i < n; i++) putPath(pi++, mode);
  }

  private void emit(Geometry g) {
    switch (g.type()) {
      case POINT:
        if (g.isEmpty()) {
          w.put(1, 0);
        } else {
          w.put(1, 1);
          putPos(es[pi++]);
        }
        return;
      case GEOMETRY_COLLECTION: {
        List<Geometry> members = ((GeometryCollection) g).geometries;
        putCount(members.size());
        for (Geometry m : members) {
          w.put(3, m.type().ordinal());
          emit(m);
        }
        return;
      }
      case LINE_STRING:
      case MULTI_POINT: {
        int md = pickMode(pi, pi + 1);
        w.putMode(md);
        putPath(pi++, md);
        return;
      }
      case MULTI_LINE_STRING: {
        int n = ((MultiLineString) g).lines.size();
        int md = pickMode(pi, pi + n);
        w.putMode(md);
        putCount(n);
        for (int i = 0; i < n; i++) putPath(pi++, md);
        return;
      }
      case POLYGON: {
        int n = ((Polygon) g).rings.size();
        int md = pickMode(pi, pi + n);
        w.putMode(md);
        putRings(n, md);
        return;
      }
      default: {
        List<Polygon> polys = ((MultiPolygon) g).polygons;
        int rings = 0;
        for (Polygon p : polys) rings += p.rings.size();
        int md = pickMode(pi, pi + rings);
        w.putMode(md);
        putCount(polys.size());
        for (Polygon p : polys) putRings(p.rings.size(), md);
      }
    }
  }

  /** Writes the bits of the canonical string for g at these settings, all but its check, into the writer. */
  void write(Geometry g, int prec, int zp, int mp, Checksum check) {
    this.prec = prec;
    f = POW10[prec];
    xf[0] = POW10[zp];
    xf[1] = POW10[mp];
    dims = 0;
    big = false;
    open = 0;
    longest = 0;
    cn = 0;
    ne = 0;
    collect(g, 0);
    nx = dims > 2 ? dims - 2 : 0;
    long fi = POW10I[prec];
    // Wide when the string can't be ordinary: the precision, an integer
    // outside 32 bits, or a first position with no anchor code.
    wide = prec > 7 || big || (cn > 0 && (Math.abs(ca[0]) > 90 * fi || Math.abs(cb[0]) > 180 * fi));
    kMax = wide ? KMAX_WIDE : KMAX_NARROW;
    width = wide ? 6 : 5;
    far = 8 + width;
    if (r1.length < longest) {
      r1 = new long[longest + (longest >> 1)];
      r2 = new long[r1.length];
    }
    // An extra coordinate takes second differences when their bit lengths add up to less.
    for (int d = 0; d < 2; d++) {
      xpred[d] = 0;
      if (d >= nx) continue;
      long[] e = d == 0 ? ce0 : ce1;
      long c0 = 0, c1 = 0;
      boolean fits = true;
      for (int t = 0; t < ne; t++) {
        if (ek[t] == KIND_POINT) continue;
        long pv = 0;
        for (int i = es[t] + 1, end = es[t] + em[t]; i < end; i++) {
          long dv = e[i] - e[i - 1];
          long z = zig64(dv - pv);
          c0 += bitLen(zig64(dv));
          c1 += bitLen(z);
          if (z >= 1L << 53) fits = false;
          pv = dv;
        }
      }
      xpred[d] = fits && c1 < c0 ? 1 : 0;
    }
    int o = (wide ? 32 : 0) | (open << 4) | (nx > 0 ? 8 : 0) | (nx > 1 ? 4 : 0) | BitWriter.checkBits(check);
    w.putHeader(g.type().ordinal(), prec, o, zp, xpred[0] == 1, mp, xpred[1] == 1);
    started = false;
    lat = lng = 0;
    k1 = KI[prec];
    k2 = 0;
    xv[0] = xv[1] = 0;
    xk[0] = xk[1] = 0;
    pi = 0;
    emit(g);
  }

  /** Shrinks buffers that a large input made large. */
  void trim() {
    if (ca.length > 1 << 16) {
      ca = new long[256];
      cb = new long[256];
      ce0 = new long[256];
      ce1 = new long[256];
    }
    if (es.length > 1 << 16) {
      es = new int[16];
      em = new int[16];
      ec = new int[16];
      ek = new int[16];
    }
    if (r1.length > 1 << 16) {
      r1 = new long[256];
      r2 = new long[256];
    }
  }
}
