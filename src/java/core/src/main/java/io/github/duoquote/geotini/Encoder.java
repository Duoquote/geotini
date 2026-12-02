package io.github.duoquote.geotini;

import static io.github.duoquote.geotini.Tables.*;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.util.List;

/**
 * A reusable encoder. It keeps its buffers between calls, which saves
 * allocations when encoding many geometries.
 *
 * <p>An {@code Encoder} is not thread-safe: use one per thread, or the static
 * methods of {@link Geotini}, which make a new one per call.
 *
 * <p>The strings are the normative ones of SPEC.md section 16, byte for byte
 * what the JavaScript implementation writes for the same input and options,
 * for each {@link Favor}. This class is a port of the JavaScript encoder
 * (by way of the Go one): its estimates use the same 32-bit integer and
 * double arithmetic, in the same order, so they make the same choices.
 */
public final class Encoder {
  // Tuning constants of the JavaScript encoder.
  private static final double SLOPE_MIN = 0.08;
  private static final double ORTHO_MIN = 0.05;
  private static final double EMA_MIN = 0.015;
  private static final double HOPE0 = 0.06;
  private static final double HOPE1 = 0.08;
  private static final double CLEAR_MIN = 0.02;
  private static final double SEVENTH = 1.0 / 7;
  private static final double ROUND_H = 0.49999999999999994;
  private static final int SAMPLE_MIN = 64;
  private static final int SAMPLE_MAX = 160;
  private static final int SLOPE_FROM = 4;
  private static final long NO_COST = 1L << 50;
  private static final int BIG = 1_000_000_000;

  private static final int KIND_LINE = 0;
  private static final int KIND_RING = 1;
  private static final int KIND_POINTS = 2;

  /** INV_N[n] is ceil(65536 / n). */
  private static final int[] INV_N = new int[40];

  static {
    for (int n = 1; n < INV_N.length; n++) INV_N[n] = (65536 + n - 1) / n;
  }

  final BitWriter w = new BitWriter();
  private final SlowEncoder slow = new SlowEncoder(this);

  /** Rounded latitude and longitude of every collected position. */
  private int[] qa = new int[256];
  private int[] qb = new int[256];
  private int nq;
  /** Per path: first index in qa, coded points, and closed (0 or 1). */
  private int[] ps = new int[16];
  private int[] pm = new int[16];
  private int[] pc = new int[16];
  private int np;
  private int[] win = new int[48];
  private int nwin;

  /** Residuals, as unsigned 32-bit values, at the offsets of the JavaScript Z array. */
  private final long[] z = new long[192];
  /** Predictor state carried between blocks. */
  private final int[] st = new int[8];
  /** Bit lengths of the last block, per mode (3 is the slope minor axis). */
  private final int[] ls = new int[6];

  private boolean over;
  private boolean fail;
  private boolean bad;
  private int eopen;
  private boolean estart;
  private int elat;
  private int elng;
  private int ek1;
  private int ek2;
  private int pi;
  private int kbits;
  private int qbK;
  private int rk1;
  private int rk2;
  private int orN1;
  private int orN2;
  private int orK1;
  private int orK2;
  private int orSteps;
  private int hm;
  private int hl;
  private int hr;

  // The ortho frame (SPEC.md section 9.4).
  private int fc2;
  private boolean fswU;
  private boolean fswV;
  private int fsU;
  private int fsV;

  /** Creates an encoder. */
  public Encoder() {}

  // ------------------------------------------------------------------ public API

  /**
   * Encodes a geometry. Positions are GeoJSON order: longitude, latitude,
   * then Z and M.
   *
   * @param g the geometry
   * @param options the options
   * @return the string
   * @throws GeotiniException for input the format can't hold: see
   *     {@link GeotiniException.Code}
   */
  public String encode(Geometry g, Options options) {
    if (g == null) throw new GeotiniException(Code.INVALID_GEOMETRY, "null geometry");
    if (options == null) options = Options.DEFAULT;
    int prec = options.precision();
    boolean cs = options.checksum();
    Favor favor = options.favor();
    if (prec < 8) {
      resetCollect();
      if (collect(g, 0, POW10[prec])) {
        if (prec >= 5 && !cs && favor != Favor.SIZE) {
          if (g instanceof LineString) {
            int n = ((LineString) g).coords.size();
            if (n > 0 && n <= 17 && shortEncode(false, n, prec, favor)) return w.text(false);
          } else if (g instanceof Polygon) {
            List<Coords> rings = ((Polygon) g).rings;
            if (rings.size() == 1) {
              int n = rings.get(0).size();
              if (n > 1 && n <= 18 && shortEncode(true, n, prec, favor)) return w.text(false);
            }
          }
        }
        if (fastGeo(g, prec, cs, favor, false)) {
          if (bad) throw tooMany();
          return w.text(cs);
        }
      }
    }
    return slow.encode(g, prec, options.zPrecision(), options.mPrecision(), cs);
  }

  /**
   * Encodes points in polyline order, {@code [lat, lng]}, optionally with Z
   * and M after them, as a LineString.
   *
   * @param points the points, each of 2 to 4 values
   * @param options the options
   * @return the string
   * @throws GeotiniException for input the format can't hold
   */
  public String encodeLine(double[][] points, Options options) {
    if (points == null) throw new GeotiniException(Code.INVALID_GEOMETRY, "null points");
    if (options == null) options = Options.DEFAULT;
    int n = points.length;
    boolean two = true;
    for (double[] p : points) {
      if (p == null) throw new GeotiniException(Code.INVALID_GEOMETRY, "null point");
      if (p.length != 2) two = false;
    }
    if (two && options.precision() < 8) {
      resetCollect();
      grow(n);
      boolean ok = true;
      double f = POW10[options.precision()];
      for (int i = 0; i < n && ok; i++) ok = addPoint(points[i][0], points[i][1], f);
      if (ok || n == 0) {
        String s = encodeLineFast(n, options);
        if (s != null) return s;
      }
    }
    // [lat, lng, ...] to [lng, lat, ...] for the general encoder.
    double[][] coords = new double[n][];
    for (int i = 0; i < n; i++) {
      double[] p = points[i];
      double[] q = p.clone();
      if (q.length >= 2) {
        q[0] = p[1];
        q[1] = p[0];
      }
      coords[i] = q;
    }
    return slow.encode(new LineString(Coords.of(coords)), options.precision(), options.zPrecision(), options.mPrecision(), options.checksum());
  }

  /**
   * {@link #encodeLine(double[][], Options)} from one flat array: latitude,
   * longitude, then Z and M when dimension is 3 or 4, point after point.
   *
   * @param values the values
   * @param dimension values per point, 2 to 4
   * @param options the options
   * @return the string
   * @throws GeotiniException for input the format can't hold
   */
  public String encodeLineFlat(double[] values, int dimension, Options options) {
    Coords.checkDimension(dimension);
    if (values == null || values.length % dimension != 0) {
      throw new GeotiniException(Code.INVALID_GEOMETRY, "flat values must be a multiple of the dimension long");
    }
    if (options == null) options = Options.DEFAULT;
    int n = values.length / dimension;
    if (dimension == 2 && options.precision() < 8) {
      resetCollect();
      grow(n);
      boolean ok = true;
      double f = POW10[options.precision()];
      for (int i = 0; i < n && ok; i++) ok = addPoint(values[2 * i], values[2 * i + 1], f);
      if (ok || n == 0) {
        String s = encodeLineFast(n, options);
        if (s != null) return s;
      }
    }
    double[] flat = values.clone();
    for (int i = 0; i < n; i++) {
      flat[i * dimension] = values[i * dimension + 1];
      flat[i * dimension + 1] = values[i * dimension];
    }
    return slow.encode(new LineString(new Coords(flat, dimension)), options.precision(), options.zPrecision(), options.mPrecision(), options.checksum());
  }

  static GeotiniException tooMany() {
    return new GeotiniException(Code.COUNT_TOO_LARGE, "more than 134,217,719 points in a path, or parts in a geometry");
  }

  /** Lines already in qa and qb. Null when the general encoder has to take them. */
  private String encodeLineFast(int n, Options o) {
    int prec = o.precision();
    boolean cs = o.checksum();
    Favor favor = o.favor();
    if (n == 0) {
      w.putHeader(1, prec, cs ? 2 : 0, 0, false, 0, false);
      w.put(7, 8);
      return w.text(cs);
    }
    addEntry(0, n, KIND_LINE);
    if (prec >= 5 && !cs && favor != Favor.SIZE) {
      if (n <= 18) {
        if (shortEncode(false, n, prec, favor)) return w.text(false);
      } else if (n > 64) {
        if (streamLine(n, prec, favor)) return w.text(false);
      }
    }
    if (fastGeo(null, prec, cs, favor, true)) {
      if (bad) return null;
      return w.text(cs);
    }
    return null;
  }

  /** Shrinks buffers that a large input made large. */
  void trim() {
    if (qa.length > 1 << 18) {
      qa = new int[256];
      qb = new int[256];
    }
    if (ps.length > 1 << 16) {
      ps = new int[16];
      pm = new int[16];
      pc = new int[16];
    }
    if (w.buf.length > 1 << 20) w.buf = new byte[256];
  }

  // ------------------------------------------------------------------ helpers

  /** cls is the cost of a Rice-T6 quotient's class and extra part, in bits. */
  private static int cls(long q) {
    if (q < 6) return (int) q;
    return 2 * (31 - clz32(q - 2)) + 4;
  }

  /** The size of a Rice parameter k after pk, with width 5. */
  private static int paramCost(int k, int pk) {
    int q = k < pk ? 2 * (pk - k) - 1 : 2 * (k - pk);
    return q < 8 ? q + 1 : 13;
  }

  private static int roundJS(double x) {
    return (int) (x < 0 ? x - ROUND_H : x + ROUND_H);
  }

  // ------------------------------------------------------------------ collecting

  private void resetCollect() {
    nq = 0;
    np = 0;
    eopen = 0;
    bad = false;
  }

  private void grow(int more) {
    int need = nq + more;
    if (need > qa.length) {
      int c = Math.max(need, qa.length * 2);
      qa = java.util.Arrays.copyOf(qa, c);
      qb = java.util.Arrays.copyOf(qb, c);
    }
  }

  /**
   * Rounds one position the way the JavaScript fast paths do, and adds it.
   * False for anything those paths leave to the general encoder: NaN,
   * infinities and values past about 2^31. The products are plain double
   * multiplications, each rounded before anything is added (SPEC.md section
   * 17).
   */
  private boolean addPoint(double lat, double lng, double f) {
    double x = lat * f;
    double y = lng * f;
    if (!(x * x + y * y < 4.6e18)) return false;
    qa[nq] = roundJS(x);
    qb[nq] = roundJS(y);
    nq++;
    return true;
  }

  private void addEntry(int at, int n, int kind) {
    int closed = 0;
    if (kind != KIND_POINTS && n > 1 && qa[at] == qa[at + n - 1] && qb[at] == qb[at + n - 1]) closed = 1;
    if (kind == KIND_RING && closed == 0) eopen = 1;
    if (np == ps.length) {
      int c = ps.length * 2;
      ps = java.util.Arrays.copyOf(ps, c);
      pm = java.util.Arrays.copyOf(pm, c);
      pc = java.util.Arrays.copyOf(pc, c);
    }
    ps[np] = at;
    pm[np] = n - closed;
    pc[np] = closed;
    np++;
  }

  private boolean addPath(Coords c, int kind, double f) {
    int n = c.size();
    if (n > 0 && c.dim != 2) return false;
    int at = nq;
    grow(n);
    double[] v = c.v;
    for (int i = 0; i < n; i++) if (!addPoint(v[2 * i + 1], v[2 * i], f)) return false;
    addEntry(at, n, kind);
    return true;
  }

  /** Rounds every position into qa and qb; false for anything the fast encoder can't take. */
  private boolean collect(Geometry g, int depth, double f) {
    switch (g.type()) {
      case POINT: {
        double[] p = ((Point) g).pos;
        if (p.length == 0) return true;
        if (p.length != 2) return false;
        grow(1);
        if (!addPoint(p[1], p[0], f)) return false;
        addEntry(nq - 1, 1, KIND_POINTS);
        return true;
      }
      case LINE_STRING:
        return addPath(((LineString) g).coords, KIND_LINE, f);
      case MULTI_POINT:
        return addPath(((MultiPoint) g).coords, KIND_POINTS, f);
      case MULTI_LINE_STRING:
        for (Coords l : ((MultiLineString) g).lines) if (!addPath(l, KIND_LINE, f)) return false;
        return true;
      case POLYGON:
        for (Coords r : ((Polygon) g).rings) if (!addPath(r, KIND_RING, f)) return false;
        return true;
      case MULTI_POLYGON:
        for (Polygon p : ((MultiPolygon) g).polygons) {
          for (Coords r : p.rings) if (!addPath(r, KIND_RING, f)) return false;
        }
        return true;
      default:
        if (depth >= MAX_DEPTH) return false;
        for (Geometry m : ((GeometryCollection) g).geometries) if (!collect(m, depth + 1, f)) return false;
        return true;
    }
  }

  // ------------------------------------------------------------------ residuals

  /** The delta, d2 and ema residuals of cnt steps from qa[i] on, for the mode picker. */
  private void pairedValues(int i, int cnt, boolean isFirst, boolean withEma) {
    int[] qa = this.qa, qb = this.qb;
    long[] z = this.z;
    int va = st[0], vb = st[1], ea = st[2], eb = st[3];
    int pa = qa[i - 1], pb = qb[i - 1];
    int l0 = 0, l1 = 0, l4 = 0;
    for (int j = 0; j < cnt; j++, i++) {
      int a = qa[i], b = qb[i];
      int da = a - pa, db = b - pb;
      pa = a;
      pb = b;
      long x = zig32(da), y = zig32(db);
      z[j] = x;
      z[cnt + j] = y;
      l0 += 64 - clz32(x) - clz32(y);
      x = zig32(da - va);
      y = zig32(db - vb);
      va = da;
      vb = db;
      z[32 + j] = x;
      z[32 + cnt + j] = y;
      l1 += 64 - clz32(x) - clz32(y);
      if (withEma) {
        x = zig32(da - ea);
        y = zig32(db - eb);
        if (isFirst && j == 0) {
          ea = da;
          eb = db;
        } else {
          ea = (ea + da) >> 1;
          eb = (eb + db) >> 1;
        }
        z[64 + j] = x;
        z[64 + cnt + j] = y;
        l4 += 64 - clz32(x) - clz32(y);
      }
    }
    st[0] = va;
    st[1] = vb;
    st[2] = ea;
    st[3] = eb;
    ls[0] = l0;
    ls[1] = l1;
    ls[4] = l4;
  }

  /** The residuals of one paired mode at offset o. */
  private void pairedOne(int o, int mode, int i, int cnt, boolean isFirst) {
    int[] qa = this.qa, qb = this.qb;
    long[] z = this.z;
    int o2 = o + cnt;
    int va = st[0], vb = st[1];
    int pa = qa[i - 1], pb = qb[i - 1];
    int l = 0;
    for (int j = 0; j < cnt; j++, i++) {
      int a = qa[i], b = qb[i];
      int da = a - pa, db = b - pb;
      pa = a;
      pb = b;
      int x, y;
      if (mode == 4) {
        x = da - va;
        y = db - vb;
        if (isFirst && j == 0) {
          va = da;
          vb = db;
        } else {
          va = (va + da) >> 1;
          vb = (vb + db) >> 1;
        }
      } else if (mode == 1) {
        x = da - va;
        y = db - vb;
        va = da;
        vb = db;
      } else {
        x = da;
        y = db;
        va = da;
        vb = db;
      }
      long zx = zig32(x), zy = zig32(y);
      z[o + j] = zx;
      z[o2 + j] = zy;
      l += 64 - clz32(zx) - clz32(zy);
    }
    st[0] = va;
    st[1] = vb;
    ls[mode] = l;
  }

  /** The value slope-fold writes for a major step u. */
  private static long fold7(int u) {
    if (u < 0) return ((~u) * 8 + 7) & 0xFFFFFFFFL;
    return (u + (int) (u * SEVENTH)) & 0xFFFFFFFFL;
  }

  /** The slope-fold (96), slope-lin (112) and minor-axis (128) residuals of cnt steps from qa[i] on. */
  private void slopeValues(int i, int cnt, boolean isFirst) {
    int[] qa = this.qa, qb = this.qb;
    long[] z = this.z;
    int sw = st[4], s = st[5], g = st[6], pM = st[7];
    int pa = qa[i - 1], pb = qb[i - 1];
    int l2 = 0, l5 = 0, lm = 0;
    for (int j = 0; j < cnt; j++, i++) {
      int a = qa[i], b = qb[i];
      int da = a - pa, db = b - pb;
      pa = a;
      pb = b;
      if (isFirst && j == 0) {
        long x = zig32(da), y = zig32(db);
        z[96] = x;
        z[112] = x;
        z[128] = y;
        sw = abs32(db) >= abs32(da) ? -1 : 0;
        int dM = sw != 0 ? db : da;
        int dm = sw != 0 ? da : db;
        s = divSlope(dm, dM);
        pM = dM;
        g = dM != 0 ? dM >> 31 : 0;
        continue;
      }
      int dM = sw != 0 ? db : da;
      int dm = sw != 0 ? da : db;
      int ev = dm - ((dM * s + 2048) >> 12);
      long ez = zig32(ev);
      z[128 + j] = ez;
      lm += 32 - clz32(ez);
      int u = (dM ^ g) - g;
      if (u < -536870912) over = true;
      long fz = fold7(u);
      z[96 + j] = fz;
      l2 += 32 - clz32(fz);
      long lz = zig32(dM - pM);
      z[112 + j] = lz;
      l5 += 32 - clz32(lz);
      pM = dM;
      long adm = abs32(dm), adM = abs32(dM);
      if (adm > adM) {
        sw = ~sw;
        s = divSlope(dM, dm);
        pM = dm;
      } else if (ev != 0 && dM != 0) {
        int ds = divSlope(ev, dM);
        if (adM < 4) ds >>= 1;
        s += ds;
      }
      if (pM != 0) g = pM >> 31;
    }
    st[4] = sw;
    st[5] = s;
    st[6] = g;
    st[7] = pM;
    ls[2] = l2;
    ls[5] = l5;
    ls[3] = lm;
  }

  // ------------------------------------------------------------------ Rice parameters

  private static int startK(int length, int n) {
    int k = (((length + (n >> 1)) * INV_N[n]) >> 16) - 1;
    return Math.min(Math.max(k, 0), KMAX_NARROW - 1);
  }

  /** A block's cost from its average bit length and the parameter one up; the parameter goes to qbK. */
  private int quickBits(int off, int n, int length, boolean isPaired, boolean allowZero) {
    if (length == 0) {
      if (isPaired) {
        qbK = -2;
        return 4;
      }
      if (allowZero) {
        qbK = -1;
        return 2;
      }
      qbK = 0;
      return n + 1;
    }
    int k = startK(length, n);
    int ca = 0, cb = 0;
    long[] z = this.z;
    for (int i = off; i < off + n; i++) {
      long q = z[i] >>> k;
      ca += cls(q);
      cb += cls(q >>> 1);
    }
    if (cb + n < ca) {
      qbK = k + 1;
      return n * (k + 2) + cb;
    }
    qbK = k;
    return n * (k + 1) + ca;
  }

  /**
   * A block's Rice parameter: by estimate (mf 0, the default), by a cheaper
   * estimate (mf 1, speed) or exactly (mf 2, size). The cost goes to kbits.
   */
  private int chooseK(int off, int n, int pk, int length, boolean isPaired, boolean allowZeroMinor, int mf) {
    long[] z = this.z;
    int end = off + n;
    if (length == 0) {
      int cK0 = pk == 0 ? 1 : pk <= 4 ? 2 * pk : 13;
      cK0 += n;
      if (isPaired && pk <= 2 && 2 * (pk + 2) < cK0) {
        kbits = 2 * (pk + 2);
        return -2;
      }
      if (allowZeroMinor && pk <= 3 && 2 * (pk + 1) < cK0) {
        kbits = 2 * (pk + 1);
        return -1;
      }
      kbits = cK0;
      return 0;
    }
    int best = BIG, bk = 0;
    int k0 = startK(length, n);
    if (mf == 2) {
      for (int k = 0; k <= KMAX_NARROW; k++) {
        int c = paramCost(k, pk) + n * (k + 1);
        for (int i = off; i < end && c < best; i++) c += cls(z[i] >>> k);
        if (c < best) {
          best = c;
          bk = k;
        }
      }
    } else if (mf == 1) {
      int ca = 0, cb = 0;
      for (int i = off; i < end; i++) {
        long q = z[i] >>> k0;
        ca += cls(q);
        cb += cls(q >>> 1);
      }
      ca += n * (k0 + 1) + paramCost(k0, pk);
      cb += n * (k0 + 2) + paramCost(k0 + 1, pk);
      if (cb < ca) {
        kbits = cb;
        return k0 + 1;
      }
      kbits = ca;
      return k0;
    } else {
      long all = 0;
      int total = 0;
      int ca = 0, cb = 0;
      for (int i = off; i < end; i++) {
        long v = z[i];
        all |= v;
        total += (int) v;
        long q = v >>> k0;
        ca += cls(q);
        cb += cls(q >>> 1);
      }
      ca += n * (k0 + 1) + paramCost(k0, pk);
      cb += n * (k0 + 2) + paramCost(k0 + 1, pk);
      if (cb < ca) {
        best = cb;
        bk = k0 + 1;
      } else {
        best = ca;
        bk = k0;
      }
      if ((all >>> (k0 + 4)) != 0) {
        double mean = (double) total / n;
        if ((all >>> 26) != 0) {
          mean = 0;
          for (int i = off; i < end; i++) mean += z[i];
          mean /= n;
        }
        int kv = mean >= 1 ? 31 - Integer.numberOfLeadingZeros(jsToInt32(mean)) : 0;
        kv = Math.min(kv, KMAX_NARROW);
        if (kv > k0 + 1) {
          int c = n * (kv + 1) + paramCost(kv, pk);
          for (int i = off; i < end && c < best; i++) c += cls(z[i] >>> kv);
          if (c < best) {
            best = c;
            bk = kv;
          }
        }
      }
    }
    if (isPaired && pk <= 2 && (mf == 2 || length <= ((n >> 1) >> 1))) {
      int cnt = n >> 1;
      int cSp = 2 * (pk + 1) + cnt;
      for (int i = 0; i < cnt && cSp < best; i++) {
        long a = z[off + i], b = z[off + cnt + i];
        if ((a | b) == 0) continue;
        if (a == 0) b--;
        cSp += 2 + cls(a) + cls(b);
      }
      int extra = mf == 2 ? 0 : 3;
      if (cSp + extra < best) {
        best = cSp;
        bk = -1;
      }
    }
    kbits = best;
    return bk;
  }

  /**
   * Writes cnt residuals from z[o1] and z[o2] with parameters ka and kb: a
   * sparse block for ka = -1, nothing for -2, single values for kb &lt; 0.
   */
  private void putBlock(int o1, int o2, int cnt, int ka, int kb) {
    long[] z = this.z;
    BitWriter w = this.w;
    if (ka == -2) return;
    if (ka == -1) {
      long mask = 0;
      for (int j = 0; j < cnt; j++) {
        mask <<= 1;
        if ((z[o1 + j] | z[o2 + j]) != 0) mask |= 1;
      }
      w.put(cnt, mask);
      for (int j = 0; j < cnt; j++) {
        long a = z[o1 + j], b = z[o2 + j];
        if ((a | b) != 0) {
          if (a == 0) b--;
          w.putPair(a, b, 0, 0);
        }
      }
      return;
    }
    if (kb < 0) {
      for (int j = 0; j < cnt; j++) w.putSingle(z[o1 + j], ka);
      return;
    }
    // The common pair, both classes below 6 and at most 32 bits, is one put.
    long m1 = (1L << ka) - 1, m2 = (1L << kb) - 1;
    int kab = ka + kb;
    for (int j = 0; j < cnt; j++) {
      long z1 = z[o1 + j], z2 = z[o2 + j];
      long q1 = z1 >>> ka, q2 = z2 >>> kb;
      if (q1 < 6 && q2 < 6) {
        int nb = (int) (q1 + q2) + 2 + kab;
        if (nb <= 32) {
          w.put(nb, ((((1L << (q2 + 1)) | 1) << kab) | ((z1 & m1) << kb) | (z2 & m2)));
          continue;
        }
      }
      w.putPair(z1, z2, ka, kb);
    }
  }

  // ------------------------------------------------------------------ mode 3 (ortho)

  private void setFrame(int ua, int ub) {
    while (abs32(ua) >= 262144 || abs32(ub) >= 262144) {
      ua >>= 1;
      ub >>= 1;
    }
    int va = -((fc2 * ub + 2048) >> 12);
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

  private void emitOrthoBlock(int cnt, int i, int n, boolean closingK2, int ka, int kb) {
    long[] z = this.z;
    int p1 = 0, p2 = 0;
    for (int j = 0; j < cnt; j++) {
      int idx = i + j;
      if (idx == 0) {
        w.putPair(z[144 + p1], z[145 + p1], ka, ka);
        p1 += 2;
      } else if (closingK2 && idx == n - 1) {
        if (kb >= 0) w.putPair(z[162 + p2], z[163 + p2], kb, kb);
        p2 += 2;
      } else if (kb < 0) {
        w.putSingle(z[144 + p1], ka);
        p1++;
        p2++;
      } else {
        w.putPair(z[144 + p1], z[162 + p2], ka, kb);
        p1++;
        p2++;
      }
    }
  }

  /**
   * |a1*a2 + b1*b2*c2| &lt;= |a1*b2 - b1*a2| * 0.7 in doubles, each product
   * rounded before the sum, as in JavaScript.
   */
  private static boolean right(long a1, long b1, long a2, long b2, double c2) {
    double x1 = a1, y1 = b1, x2 = a2, y2 = b2;
    double dot = Math.abs(x1 * x2 + (y1 * y2) * c2);
    double cross = Math.abs(x1 * y2 - y1 * x2) * 0.7;
    return dot <= cross;
  }

  /** The cheap right-angle test that decides whether ortho is worth trying. */
  private boolean orthoHope(int at, int m, int prec) {
    int[] qa = this.qa, qb = this.qb;
    double c2 = cos2Spec(qa[at], prec) * (1.0 / 4096);
    long da1 = (long) qa[at + 1] - qa[at], db1 = (long) qb[at + 1] - qb[at];
    long da2 = (long) qa[at + 2] - qa[at + 1], db2 = (long) qb[at + 2] - qb[at + 1];
    if (((int) da1 | (int) db1) == 0 || right(da1, db1, da2, db2, c2)) return true;
    if (m >= 5) {
      long da3 = (long) qa[at + 3] - qa[at + 2], db3 = (long) qb[at + 3] - qb[at + 2];
      return right(da2, db2, da3, db3, c2);
    }
    return false;
  }

  /** Prices, and with emit writes, the blocks of a path in mode 3. */
  private int orthoPath(int at, int m, int closed, int prec, int ck1, int ck2, int mf, boolean emit, boolean quickOnly, int maxSteps) {
    int[] qa = this.qa, qb = this.qb;
    long[] z = this.z;
    int n = m - 1;
    int lat0 = qa[at], lng0 = qb[at];
    fc2 = cos2Spec(lat0, prec);
    int c2s = fc2 >> 4;
    if (m == 4 && closed == 1) {
      orSteps = 3;
      int da1 = qa[at + 1] - lat0, db1 = qb[at + 1] - lng0;
      int da2 = qa[at + 2] - qa[at + 1], db2 = qb[at + 2] - qb[at + 1];
      int da3 = qa[at + 3] - qa[at + 2], db3 = qb[at + 3] - qb[at + 2];
      int ua = da1, ub = db1;
      while (abs32(ua) >= 262144 || abs32(ub) >= 262144) {
        ua >>= 1;
        ub >>= 1;
      }
      int fva = -((fc2 * ub + 2048) >> 12);
      int fvb = ua;
      boolean swV = abs32(fvb) >= abs32(fva);
      int sV = swV ? divSlope(fva, fvb) : divSlope(fvb, fva);
      int dM = swV ? db2 : da2;
      int dm = swV ? da2 : db2;
      int ev = dm - ((dM * sV + 2048) >> 12);
      int ea = da3 + da1, eb = db3 + db1;
      long z0a = zig32(da1), z0b = zig32(db1), z1a = zig32(dM);
      long z1b = zig32(ev), z2a = zig32(ea), z2b = zig32(eb);
      z[144] = z0a;
      z[145] = z0b;
      z[146] = z1a;
      z[162] = z1b;
      z[163] = z2a;
      z[164] = z2b;
      int l1 = 96 - clz32(z0a) - clz32(z0b) - clz32(z1a);
      int l2 = 96 - clz32(z1b) - clz32(z2a) - clz32(z2b);
      if (quickOnly) return quickBits(144, 3, l1, false, false) + quickBits(162, 3, l2, false, true) + 2;
      int r1 = chooseK(144, 3, ck1, l1, false, false, mf);
      int cost = kbits;
      int r2 = chooseK(162, 3, ck2, l2, false, true, mf);
      cost += kbits;
      orN1 = 3;
      orN2 = 3;
      orK1 = r1;
      orK2 = r2;
      rk1 = r1;
      rk2 = Math.max(r2, 0);
      if (emit) {
        w.putParam(r1, ck1, 5);
        w.putParam(r2, ck2, 5);
        emitOrthoBlock(3, 0, 3, true, r1, r2);
      }
      return cost;
    }
    boolean closingK2 = closed == 1 && m >= 4;
    int lim = Math.min(maxSteps, n);
    long maxL1 = 0;
    boolean nextV = true;
    int cost = 0, k1 = ck1, k2 = ck2;
    orSteps = 0;
    for (int i = 0; i < lim; i += BLOCK) {
      int cnt = Math.min(BLOCK, n - i);
      orSteps += cnt;
      int n1 = 0, n2 = 0, l1 = 0, l2 = 0;
      for (int j = 0; j < cnt; j++) {
        int idx = i + j;
        int p = at + 1 + idx;
        int da = qa[p] - qa[p - 1], db = qb[p] - qb[p - 1];
        if (idx == 0) {
          long za = zig32(da), zb = zig32(db);
          z[144 + n1] = za;
          z[145 + n1] = zb;
          n1 += 2;
          l1 += 64 - clz32(za) - clz32(zb);
          setFrame(da, db);
          maxL1 = abs32(da) + abs32(db);
          nextV = true;
        } else if (closingK2 && idx == n - 1) {
          boolean fsw = nextV ? fswV : fswU;
          int fs = nextV ? fsV : fsU;
          int pA = fsw ? fs >> 4 : 256;
          int pB = fsw ? 256 : fs >> 4;
          int wB = (c2s * pB + 128) >> 8;
          double denom = pA * pA + wB * pB;
          long num = (long) (lat0 - qa[p - 1]) * pA + (long) (lng0 - qb[p - 1]) * wB;
          double ta = (double) (num * pA) / denom;
          double tb = (double) (num * pB) / denom;
          int ea = da - jsToInt32(ta < 0 ? Math.ceil(ta) : Math.floor(ta));
          int eb = db - jsToInt32(tb < 0 ? Math.ceil(tb) : Math.floor(tb));
          long za = zig32(ea), zb = zig32(eb);
          z[162 + n2] = za;
          z[163 + n2] = zb;
          n2 += 2;
          l2 += 64 - clz32(za) - clz32(zb);
        } else {
          boolean fsw = nextV ? fswV : fswU;
          int fs = nextV ? fsV : fsU;
          int dM = fsw ? db : da;
          int dm = fsw ? da : db;
          int ev = dm - ((dM * fs + 2048) >> 12);
          long za = zig32(dM), zb = zig32(ev);
          z[144 + n1] = za;
          z[162 + n2] = zb;
          n1++;
          n2++;
          l1 += 32 - clz32(za);
          l2 += 32 - clz32(zb);
          boolean wasU = !nextV;
          if (ev != 0) {
            boolean osw = nextV ? fswU : fswV;
            int os = nextV ? fsU : fsV;
            int oM = osw ? db : da;
            int om = osw ? da : db;
            int oerr = om - ((oM * os + 2048) >> 12);
            boolean stayed = abs32(ev) <= abs32(oerr);
            wasU = nextV ? !stayed : stayed;
          }
          nextV = wasU;
          long ada = abs32(da), adb = abs32(db);
          if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
            maxL1 = ada + adb;
            if (wasU) setFrame(da, db);
            else setFrame(db, -div32(da << 12, fc2));
          }
        }
      }
      if (quickOnly) {
        if (n1 > 0) cost += quickBits(144, n1, l1, false, false) + 1;
        if (n2 > 0) cost += quickBits(162, n2, l2, false, true) + 1;
        continue;
      }
      int r1 = k1, r2 = k2;
      if (n1 > 0) {
        r1 = chooseK(144, n1, k1, l1, false, false, mf);
        cost += kbits;
      }
      if (n2 > 0) {
        r2 = chooseK(162, n2, k2, l2, false, true, mf);
        cost += kbits;
      }
      orN1 = n1;
      orN2 = n2;
      orK1 = r1;
      orK2 = r2;
      if (emit) {
        if (n1 > 0) w.putParam(r1, k1, 5);
        if (n2 > 0) w.putParam(r2, k2, 5);
        emitOrthoBlock(cnt, i, n, closingK2, r1, r2);
      }
      if (n1 > 0) k1 = r1;
      if (n2 > 0) k2 = Math.max(r2, 0);
    }
    rk1 = k1;
    rk2 = k2;
    return cost;
  }

  // ------------------------------------------------------------------ mode picker

  /**
   * Adds one step to the slopeHope estimate: (da, db) is the step and (sa, sb)
   * the one before. Doubles, as in JavaScript.
   */
  private void hopeStep(double da, double db, double sa, double sb) {
    double r = Math.abs(sb);
    if (Math.abs(sa) > r) r = Math.abs(sa);
    double x = Math.abs(da), y = Math.abs(db);
    if (y > x) {
      double t = x;
      x = y;
      y = t;
    }
    if (x > 0) hm += 33 - Integer.numberOfLeadingZeros(jsToInt32(x));
    if (x != r) hl += 33 - Integer.numberOfLeadingZeros(jsToInt32(Math.abs(x - r)));
    if (r > 0) {
      double c = Math.abs(da * sb - db * sa);
      if (c > 0) {
        int t;
        if (c < 4294967296.0) t = 33 - Integer.numberOfLeadingZeros(jsToInt32(c));
        else t = 65 - Integer.numberOfLeadingZeros(jsToInt32(c / 4294967296.0));
        t -= 32 - Integer.numberOfLeadingZeros(jsToInt32(r));
        hr += Math.max(t, 1);
      }
    } else if (y > 0) {
      hr += 33 - Integer.numberOfLeadingZeros(jsToInt32(y));
    }
  }

  /** Whether a slope mode could win on steps i to end - 1. */
  private void slopeHope(int i, int end, boolean warm) {
    int[] qa = this.qa, qb = this.qb;
    double pa = qa[i - 1], pb = qb[i - 1];
    double sa = 0, sb = 0;
    if (warm) {
      sa = pa - qa[i - 2];
      sb = pb - qb[i - 2];
    }
    for (; i < end; i++) {
      double da = qa[i] - pa, db = qb[i] - pb;
      pa += da;
      pb += db;
      hopeStep(da, db, sa, sb);
      sa = da;
      sb = db;
    }
  }

  private void addWin(int a, int b, int c) {
    if (nwin + 3 > win.length) win = java.util.Arrays.copyOf(win, win.length * 2);
    win[nwin] = a;
    win[nwin + 1] = b;
    win[nwin + 2] = c;
    nwin += 3;
  }

  private static int mfOf(Favor favor) {
    return favor == Favor.SIZE ? 2 : favor == Favor.SPEED ? 1 : 0;
  }

  /** Picks one predictor mode for the paths first to last - 1. */
  private int pickModeGeo(int first, int last, int prec, Favor favor) {
    boolean exact = favor == Favor.SIZE, speed = favor == Favor.SPEED;
    int mf = mfOf(favor);
    int[] ps = this.ps, pm = this.pm, pc = this.pc;
    int total = 0, pts = 0;
    boolean hasClosed4 = false;
    over = false;
    for (int t = first; t < last; t++) {
      if (pm[t] > 1) total += pm[t] - 1;
      if (pc[t] == 1 && pm[t] >= 4 && (exact || (pm[t] <= 64 && orthoHope(ps[t], pm[t], prec)))) hasClosed4 = true;
    }
    if (total == 0) return 0;
    int sample = total;
    if (!exact) sample = Math.max(SAMPLE_MIN, Math.min(SAMPLE_MAX, total >> 2));
    nwin = 0;
    if (sample >= total) {
      for (int t = first; t < last; t++) if (pm[t] > 1) addWin(ps[t] + 1, ps[t] + pm[t], 0);
      pts = total;
    } else {
      int windows = sample >> 4;
      int t = first, before = 0;
      for (int wi = 0; wi < windows; wi++) {
        int g = (total - BLOCK) * wi / (windows - 1);
        while (t < last - 1 && (pm[t] < 2 || g >= before + pm[t] - 1)) {
          if (pm[t] > 1) before += pm[t] - 1;
          t++;
        }
        int from = ps[t] + 1;
        int at = from + g - before;
        int end = ps[t] + pm[t];
        int stop = Math.min(at + BLOCK, end);
        addWin(at, stop, at > from ? 1 : 0);
        pts += stop - at;
      }
    }
    int[] win = this.win;
    int nwin = this.nwin;

    boolean one = last - first == 1 && pm[first] - 1 <= BLOCK;
    boolean withEma = !speed && (exact || total >= 48);
    int c0 = 2, c1 = 2, c4 = 4, l0 = 0, l1 = 0;
    int k0 = ek1, kk1 = ek1, k4 = ek1;
    for (int wi = 0; wi < nwin; wi += 3) {
      int start = win[wi], end = win[wi + 1];
      boolean inside = win[wi + 2] == 1;
      st[0] = st[1] = st[2] = st[3] = 0;
      if (inside) pairedValues(start - 1, 1, false, withEma);
      for (int i = start; i < end; i += BLOCK) {
        int cnt = Math.min(BLOCK, end - i);
        pairedValues(i, cnt, !inside && i == start, withEma);
        if (one && !exact) {
          l0 = ls[0];
          l1 = ls[1];
        } else if (exact) {
          k0 = chooseK(0, cnt << 1, k0, ls[0], true, false, 2);
          c0 += kbits;
          k0 = Math.max(k0, 0);
          kk1 = chooseK(32, cnt << 1, kk1, ls[1], true, false, 2);
          c1 += kbits;
          kk1 = Math.max(kk1, 0);
          k4 = chooseK(64, cnt << 1, k4, ls[4], true, false, 2);
          c4 += kbits;
          k4 = Math.max(k4, 0);
        } else {
          c0 += quickBits(0, cnt << 1, ls[0], true, false) + 1;
          c1 += quickBits(32, cnt << 1, ls[1], true, false) + 1;
          if (withEma) c4 += quickBits(64, cnt << 1, ls[4], true, false) + 1;
        }
      }
    }
    int coord = 0, best;
    if (one && !exact) {
      int lc = l0, lo = l1;
      if (l1 < l0) {
        coord = 1;
        lc = l1;
        lo = l0;
      }
      if ((double) (lo - lc) > CLEAR_MIN * (lc + 3 * pts)) {
        if (speed || (!hasClosed4 && pts + 1 < SLOPE_FROM)) return coord;
        best = 2 + quickBits(coord << 5, pts << 1, lc, true, false) + 1;
      } else {
        c0 = 2 + quickBits(0, pts << 1, l0, true, false) + 1;
        c1 = 2 + quickBits(32, pts << 1, l1, true, false) + 1;
        coord = 0;
        best = c0;
        if (c1 < c0) {
          coord = 1;
          best = c1;
        }
      }
    } else {
      best = c0;
      coord = 0;
      if (c1 < best) {
        best = c1;
        coord = 1;
      }
      double factor = exact ? 1.0 : 1 - EMA_MIN;
      if (withEma && c4 < best * factor) {
        best = c4;
        coord = 4;
      }
    }
    if (speed) return coord;

    double bestSplit = 1e9;
    int splitMode = -1;
    if (hasClosed4) {
      int budget = exact ? BIG : 32;
      int co = 0, ok1 = ek1, ok2 = ek2, checked = 0;
      for (int t = first; t < last && checked < budget; t++) {
        if (pm[t] <= 1) continue;
        co += orthoPath(ps[t], pm[t], pc[t], prec, ok1, ok2, mf, false, !exact, budget - checked);
        ok1 = rk1;
        ok2 = rk2;
        checked += orSteps;
        if (!exact && checked >= 16 && (long) co * pts > (long) best * checked) break;
      }
      if (checked > 0) {
        double sc = 3 + co * ((double) pts / checked);
        if (sc < bestSplit) {
          bestSplit = sc;
          splitMode = 3;
        }
      }
    }

    if (exact || pts + 1 >= SLOPE_FROM) {
      boolean hope = true;
      if (!exact) {
        hm = hl = hr = 0;
        for (int wi = 0; wi < nwin; wi += 3) slopeHope(win[wi], win[wi + 1], win[wi + 2] == 1);
        double h = one ? 1 - HOPE1 : 1 - HOPE0;
        hope = (double) (Math.min(hl, hm) + hr + 3 * pts) < best * h;
      }
      if (hope) {
        long[] z = this.z;
        long c2 = 2, c5 = 4;
        int sk2 = ek1, sk5 = ek1, sm2 = ek2, sm5 = ek2;
        for (int wi = 0; wi < nwin; wi += 3) {
          int start = win[wi], end = win[wi + 1];
          boolean inside = win[wi + 2] == 1;
          st[4] = -1;
          st[5] = st[6] = st[7] = 0;
          if (inside) slopeValues(start - 1, 1, false);
          for (int i = start; i < end; i += BLOCK) {
            int cnt = Math.min(BLOCK, end - i);
            boolean firstBlk = !inside && i == start;
            slopeValues(i, cnt, firstBlk);
            if (firstBlk) {
              long z0a = z[96], z0b = z[128];
              int l0ab = 64 - clz32(z0a) - clz32(z0b);
              z[144] = z0a;
              z[145] = z0b;
              for (int j = 1; j < cnt; j++) z[145 + j] = z[96 + j];
              if (exact) {
                sk2 = chooseK(144, cnt + 1, sk2, ls[2] + l0ab, false, false, 2);
                c2 += kbits;
              } else {
                c2 += quickBits(144, cnt + 1, ls[2] + l0ab, false, false) + 1;
              }
              for (int j = 1; j < cnt; j++) z[145 + j] = z[112 + j];
              if (exact) {
                sk5 = chooseK(144, cnt + 1, sk5, ls[5] + l0ab, false, false, 2);
                c5 += kbits;
              } else {
                c5 += quickBits(144, cnt + 1, ls[5] + l0ab, false, false) + 1;
              }
              if (cnt > 1) {
                if (exact) {
                  sm2 = chooseK(129, cnt - 1, sm2, ls[3], false, true, 2);
                  c2 += kbits;
                  sm2 = Math.max(sm2, 0);
                  sm5 = chooseK(129, cnt - 1, sm5, ls[3], false, true, 2);
                  c5 += kbits;
                  sm5 = Math.max(sm5, 0);
                } else {
                  int cm = quickBits(129, cnt - 1, ls[3], false, true) + 1;
                  c2 += cm;
                  c5 += cm;
                }
              }
            } else if (exact) {
              sk2 = chooseK(96, cnt, sk2, ls[2], false, false, 2);
              c2 += kbits;
              sk5 = chooseK(112, cnt, sk5, ls[5], false, false, 2);
              c5 += kbits;
              sm2 = chooseK(128, cnt, sm2, ls[3], false, true, 2);
              c2 += kbits;
              sm2 = Math.max(sm2, 0);
              sm5 = chooseK(128, cnt, sm5, ls[3], false, true, 2);
              c5 += kbits;
              sm5 = Math.max(sm5, 0);
            } else {
              int cm = quickBits(128, cnt, ls[3], false, true) + 2;
              c2 += quickBits(96, cnt, ls[2], false, false) + cm;
              c5 += quickBits(112, cnt, ls[5], false, false) + cm;
            }
          }
        }
        if (over) c2 = NO_COST;
        if (c2 < bestSplit) {
          bestSplit = c2;
          splitMode = 2;
        }
        if (c5 < bestSplit) {
          bestSplit = c5;
          splitMode = 5;
        }
      }
    }
    double thresh = 0;
    if (!exact) thresh = splitMode == 3 ? ORTHO_MIN : SLOPE_MIN;
    if (splitMode >= 0 && bestSplit < best * (1 - thresh)) return splitMode;
    return coord;
  }

  // ------------------------------------------------------------------ emission

  private void putPathBlocks(int at, int m, int closed, int mode, int prec, int mf) {
    int end = at + m;
    long[] z = this.z;
    if (mode == 3) {
      orthoPath(at, m, closed, prec, ek1, ek2, mf, true, false, BIG);
      ek1 = rk1;
      ek2 = rk2;
      return;
    }
    if (mode == 0 || mode == 1 || mode == 4) {
      int o1 = mode == 1 ? 32 : mode == 4 ? 64 : 0;
      int k1 = ek1;
      st[0] = st[1] = 0;
      for (int i = at + 1; i < end; i += BLOCK) {
        int cnt = Math.min(BLOCK, end - i);
        pairedOne(o1, mode, i, cnt, i == at + 1);
        int k = chooseK(o1, cnt << 1, k1, ls[mode], true, false, mf);
        w.putParam(k, k1, 5);
        k1 = Math.max(k, 0);
        putBlock(o1, o1 + cnt, cnt, k, k);
      }
      ek1 = k1;
      return;
    }
    boolean isLin = mode == 5;
    int z1Off = isLin ? 112 : 96;
    int stIdx = isLin ? 5 : 2;
    st[4] = -1;
    st[5] = st[6] = st[7] = 0;
    over = false;
    int k1 = ek1, k2 = ek2;
    for (int i = at + 1; i < end; i += BLOCK) {
      int cnt = Math.min(BLOCK, end - i);
      boolean firstBlk = i == at + 1;
      slopeValues(i, cnt, firstBlk);
      if (!isLin && over) fail = true;
      if (firstBlk) {
        long z0a = z[96], z0b = z[128];
        int l0ab = 64 - clz32(z0a) - clz32(z0b);
        z[144] = z0a;
        z[145] = z0b;
        for (int j = 1; j < cnt; j++) z[145 + j] = z[z1Off + j];
        int r1 = chooseK(144, cnt + 1, k1, ls[stIdx] + l0ab, false, false, mf);
        w.putParam(r1, k1, 5);
        k1 = r1;
        int r2 = k2;
        if (cnt > 1) {
          r2 = chooseK(129, cnt - 1, k2, ls[3], false, true, mf);
          w.putParam(r2, k2, 5);
          k2 = Math.max(r2, 0);
        }
        w.putPair(z0a, z0b, r1, r1);
        if (cnt > 1) putBlock(z1Off + 1, 129, cnt - 1, r1, r2);
      } else {
        int r1 = chooseK(z1Off, cnt, k1, ls[stIdx], false, false, mf);
        int r2 = chooseK(128, cnt, k2, ls[3], false, true, mf);
        w.putParam(r1, k1, 5);
        w.putParam(r2, k2, 5);
        k1 = r1;
        k2 = Math.max(r2, 0);
        putBlock(z1Off, 128, cnt, r1, r2);
      }
    }
    ek1 = k1;
    ek2 = k2;
  }

  private void putPosition(int lat, int lng, int prec) {
    if (!estart) {
      estart = true;
      w.putAnchor(lat, lng, prec);
      return;
    }
    long a = zig32(lat - elat), b = zig32(lng - elng);
    int len = 32 - clz32(a | b);
    if (len == 0) {
      w.put(1, 0);
      return;
    }
    w.put(6, 31 + len);
    w.put(len, a);
    w.put(len, b);
  }

  private void putPathGeo(int t, int kind, int mode, int prec, int mf) {
    int m = pm[t], at = ps[t];
    if (kind == KIND_LINE || (kind == KIND_RING && eopen == 1)) w.put(1, pc[t]);
    if (!w.putCount(m)) bad = true;
    if (m == 0) return;
    putPosition(qa[at], qb[at], prec);
    if (m > 1) putPathBlocks(at, m, pc[t], mode, prec, mf);
    elat = qa[at + m - 1];
    elng = qb[at + m - 1];
  }

  private void putRingsGeo(int n, int mode, int prec, int mf) {
    if (n == 1) {
      w.put(1, 1);
    } else {
      w.put(1, 0);
      if (!w.putCount(n)) bad = true;
    }
    for (int i = 0; i < n; i++) {
      putPathGeo(pi, KIND_RING, mode, prec, mf);
      pi++;
    }
  }

  private void emitGeo(Geometry g, int prec, Favor favor) {
    int mf = mfOf(favor);
    switch (g.type()) {
      case POINT: {
        if (g.isEmpty()) {
          w.put(1, 0);
          return;
        }
        int at = ps[pi];
        pi++;
        w.put(1, 1);
        putPosition(qa[at], qb[at], prec);
        elat = qa[at];
        elng = qb[at];
        return;
      }
      case GEOMETRY_COLLECTION: {
        List<Geometry> members = ((GeometryCollection) g).geometries;
        if (!w.putCount(members.size())) bad = true;
        for (Geometry m : members) {
          w.put(3, m.type().ordinal());
          emitGeo(m, prec, favor);
        }
        return;
      }
      case LINE_STRING:
      case MULTI_POINT: {
        int md = pm[pi] > 1 ? pickModeGeo(pi, pi + 1, prec, favor) : 0;
        w.putMode(md);
        putPathGeo(pi, g.type() == GeometryType.MULTI_POINT ? KIND_POINTS : KIND_LINE, md, prec, mf);
        pi++;
        return;
      }
      case MULTI_LINE_STRING: {
        int n = ((MultiLineString) g).lines.size();
        int md = pickModeGeo(pi, pi + n, prec, favor);
        w.putMode(md);
        if (!w.putCount(n)) bad = true;
        for (int i = 0; i < n; i++) {
          putPathGeo(pi, KIND_LINE, md, prec, mf);
          pi++;
        }
        return;
      }
      case POLYGON: {
        int n = ((Polygon) g).rings.size();
        int md = pickModeGeo(pi, pi + n, prec, favor);
        w.putMode(md);
        putRingsGeo(n, md, prec, mf);
        return;
      }
      default: {
        List<Polygon> polys = ((MultiPolygon) g).polygons;
        int rings = 0;
        for (Polygon p : polys) rings += p.rings.size();
        int md = pickModeGeo(pi, pi + rings, prec, favor);
        w.putMode(md);
        if (!w.putCount(polys.size())) bad = true;
        for (Polygon p : polys) putRingsGeo(p.rings.size(), md, prec, mf);
      }
    }
  }

  /** Whether a rounded first position is inside [-90, 90] x [-180, 180] at precision prec. */
  private static boolean onGlobe(int lat, int lng, int prec) {
    long f = POW10I[prec];
    return lat >= -90 * f && lat <= 90 * f && lng >= -180 * f && lng <= 180 * f;
  }

  /** The short path for a LineString or a single closed ring of at most 17 coded points. */
  private boolean shortEncode(boolean ring, int n, int prec, Favor favor) {
    boolean speed = favor == Favor.SPEED;
    int mf = speed ? 1 : 0;
    int[] qa = this.qa, qb = this.qb;
    long[] z = this.z;
    int lat = qa[0], lng = qb[0];
    if (!onGlobe(lat, lng, prec)) return false;
    int m = n;
    if (n > 1 && qa[n - 1] == lat && qb[n - 1] == lng) m = n - 1;
    if ((ring && m == n) || m > 17) return false;
    int cnt = m - 1;
    boolean slope = !speed && !ring && m >= SLOPE_FROM && !(m <= 5 && m < n);
    int pa = lat, pb = lng;
    int va = 0, vb = 0;
    int l0 = 0, l1 = 0;
    hm = hl = hr = 0;
    for (int i = 1, j = 0; i < m; i++, j++) {
      int a = qa[i], b = qb[i];
      int da = a - pa, db = b - pb;
      pa = a;
      pb = b;
      long x = zig32(da), y = zig32(db);
      z[j] = x;
      z[cnt + j] = y;
      l0 += 64 - clz32(x) - clz32(y);
      x = zig32(da - va);
      y = zig32(db - vb);
      z[32 + j] = x;
      z[32 + cnt + j] = y;
      l1 += 64 - clz32(x) - clz32(y);
      if (slope) hopeStep(da, db, va, vb);
      va = da;
      vb = db;
    }

    int closed = n - m;
    int k1 = KI[prec], k2 = 0;
    int best = 0, knownK = -9;
    boolean orthoReady = false;
    int sk2 = 0, sk5 = 0, skm = 0;
    int mode = 0;
    if (cnt > 1) {
      if (l1 < l0) mode = 1;
      boolean needOrtho = !speed && closed == 1 && m >= 4 && (m == 4 || orthoHope(0, m, prec));
      int lc = mode == 1 ? l1 : l0;
      int lo = mode == 1 ? l0 : l1;
      if ((double) (lo - lc) > CLEAR_MIN * (lc + 3 * cnt)) {
        if (slope || needOrtho) {
          best = 2 + quickBits(mode << 5, cnt << 1, lc, true, false) + 1;
          knownK = qbK;
        }
      } else {
        int c0 = 2 + quickBits(0, cnt << 1, l0, true, false) + 1;
        int k0q = qbK;
        int c1 = 2 + quickBits(32, cnt << 1, l1, true, false) + 1;
        int k1q = qbK;
        if (c1 < c0) {
          mode = 1;
          best = c1;
          knownK = k1q;
        } else {
          mode = 0;
          best = c0;
          knownK = k0q;
        }
      }
      double bestSplit = 1e9;
      int sm = -1;
      if (needOrtho) {
        int co = 3 + orthoPath(0, m, 1, prec, k1, 0, 1, false, false, BIG);
        if (co < bestSplit) {
          bestSplit = co;
          sm = 3;
          orthoReady = true;
        }
      }
      if (slope && !(sm == 3 && bestSplit < best * 0.94) && (double) (Math.min(hl, hm) + hr + 3 * cnt) < best * (1 - HOPE1)) {
        st[4] = -1;
        st[5] = st[6] = st[7] = 0;
        over = false;
        slopeValues(1, cnt, true);
        long z0a = z[96], z0b = z[128];
        int l0ab = 64 - clz32(z0a) - clz32(z0b);
        z[144] = z0a;
        z[145] = z0b;
        for (int j = 1; j < cnt; j++) z[145 + j] = z[96 + j];
        int cm = quickBits(129, cnt - 1, ls[3], false, true) + 1;
        skm = qbK;
        double c2 = NO_COST;
        if (!over) c2 = 2 + quickBits(144, cnt + 1, ls[2] + l0ab, false, false) + 1 + cm;
        sk2 = qbK;
        for (int j = 1; j < cnt; j++) z[145 + j] = z[112 + j];
        double c5 = 4 + quickBits(144, cnt + 1, ls[5] + l0ab, false, false) + 1 + cm;
        sk5 = qbK;
        orthoReady = false;
        if (c2 < bestSplit) {
          bestSplit = c2;
          sm = 2;
        }
        if (c5 < bestSplit) {
          bestSplit = c5;
          sm = 5;
        }
      }
      if (sm >= 0) {
        double th = sm == 3 ? ORTHO_MIN : SLOPE_MIN;
        if (bestSplit < best * (1 - th)) mode = sm;
      }
    }

    int typ = ring ? 2 : 1;
    int closedBit = ring ? 1 : closed;
    w.putHeader(typ, prec, 0, 0, false, 0, false);
    w.putMode(mode);
    w.put(1, closedBit);
    w.putCount(m);
    w.putAnchor(lat, lng, prec);
    if (cnt > 0) {
      if (mode == 0 || mode == 1) {
        int o1 = mode << 5;
        int ml = mode == 1 ? l1 : l0;
        int k = knownK;
        if (!(knownK >= 0 && ml > 0)) k = chooseK(o1, cnt << 1, k1, ml, true, false, mf);
        w.putParam(k, k1, 5);
        putBlock(o1, o1 + cnt, cnt, k, k);
      } else if (mode == 3) {
        if (orthoReady) {
          if (orN1 > 0) w.putParam(orK1, k1, 5);
          if (orN2 > 0) w.putParam(orK2, 0, 5);
          emitOrthoBlock(cnt, 0, cnt, true, orK1, orK2);
        } else {
          orthoPath(0, m, 1, prec, k1, 0, 1, true, false, BIG);
        }
      } else {
        int z1Off = mode == 5 ? 112 : 96;
        int r1 = mode == 5 ? sk5 : sk2;
        int r2 = ls[3] == 0 ? -1 : skm;
        w.putParam(r1, k1, 5);
        w.putParam(r2, k2, 5);
        w.putPair(z[96], z[128], r1, r1);
        putBlock(z1Off + 1, 129, cnt - 1, r1, r2);
      }
    }
    return true;
  }

  /** The path for lines of more than 64 points: a mode from 4 to 10 sampled windows, then one pass. */
  private boolean streamLine(int n, int prec, Favor favor) {
    boolean speed = favor == Favor.SPEED;
    int mf = speed ? 1 : 0;
    int[] qa = this.qa, qb = this.qb;
    long[] z = this.z;
    int lat0 = qa[0], lng0 = qb[0];
    if (!onGlobe(lat0, lng0, prec)) return false;
    int m = n;
    if (qa[n - 1] == lat0 && qb[n - 1] == lng0) m = n - 1;
    if (m <= 64) return false;
    int total = m - 1;
    int windows = Math.max(4, Math.min(10, total >> 6));
    int c0 = 2, c1 = 2, c4 = 4, pts = 0;
    nwin = 0;
    for (int wi = 0; wi < windows; wi++) {
      int g = (total - BLOCK) * wi / (windows - 1);
      int at = 1 + g;
      boolean inside = at > 1;
      addWin(at, at + BLOCK, inside ? 1 : 0);
      pts += BLOCK;
      st[0] = st[1] = st[2] = st[3] = 0;
      if (inside) pairedValues(at - 1, 1, false, !speed);
      pairedValues(at, BLOCK, !inside, !speed);
      c0 += quickBits(0, 32, ls[0], true, false) + 1;
      c1 += quickBits(32, 32, ls[1], true, false) + 1;
      if (!speed) c4 += quickBits(64, 32, ls[4], true, false) + 1;
    }
    int[] win = this.win;
    int nwin = this.nwin;

    int mode = 0, best = c0;
    if (c1 < best) {
      best = c1;
      mode = 1;
    }
    if (!speed && c4 < best * (1 - EMA_MIN)) {
      best = c4;
      mode = 4;
    }
    if (!speed) {
      hm = hl = hr = 0;
      for (int wi = 0; wi < nwin; wi += 3) slopeHope(win[wi], win[wi + 1], win[wi + 2] == 1);
      if ((double) (Math.min(hl, hm) + hr + 3 * pts) < best * (1 - HOPE0)) {
        long c2 = 2, c5 = 4;
        over = false;
        for (int wi = 0; wi < nwin; wi += 3) {
          int start = win[wi];
          boolean inside = win[wi + 2] == 1;
          st[4] = -1;
          st[5] = st[6] = st[7] = 0;
          if (inside) slopeValues(start - 1, 1, false);
          slopeValues(start, BLOCK, !inside);
          if (!inside) {
            long z0a = z[96], z0b = z[128];
            int l0ab = 64 - clz32(z0a) - clz32(z0b);
            z[144] = z0a;
            z[145] = z0b;
            for (int j = 1; j < BLOCK; j++) z[145 + j] = z[96 + j];
            int cm = quickBits(129, 15, ls[3], false, true) + 1;
            c2 += quickBits(144, 17, ls[2] + l0ab, false, false) + 1 + cm;
            for (int j = 1; j < BLOCK; j++) z[145 + j] = z[112 + j];
            c5 += quickBits(144, 17, ls[5] + l0ab, false, false) + 1 + cm;
          } else {
            int cm = quickBits(128, BLOCK, ls[3], false, true) + 2;
            c2 += quickBits(96, BLOCK, ls[2], false, false) + cm;
            c5 += quickBits(112, BLOCK, ls[5], false, false) + cm;
          }
        }
        if (over) c2 = NO_COST;
        int sm = 2;
        long sb = c2;
        if (c5 < c2) {
          sm = 5;
          sb = c5;
        }
        if (sb < best * (1 - SLOPE_MIN)) mode = sm;
      }
    }

    w.putHeader(1, prec, 0, 0, false, 0, false);
    w.putMode(mode);
    w.put(1, n - m);
    w.putCount(m);
    w.putAnchor(lat0, lng0, prec);
    int pa = lat0, pb = lng0;
    int va = 0, vb = 0;
    int k1 = KI[prec], k2 = 0;
    if (mode == 0 || mode == 1 || mode == 4) {
      for (int i = 1; i < m; i += BLOCK) {
        int cnt = Math.min(BLOCK, m - i);
        int length = 0;
        for (int j = 0, idx = i; j < cnt; j++, idx++) {
          int a = qa[idx], b = qb[idx];
          int da = a - pa, db = b - pb;
          pa = a;
          pb = b;
          int ra, rb;
          if (mode == 4) {
            ra = da - va;
            rb = db - vb;
            if (idx == 1) {
              va = da;
              vb = db;
            } else {
              va = (va + da) >> 1;
              vb = (vb + db) >> 1;
            }
          } else if (mode == 1) {
            ra = da - va;
            rb = db - vb;
            va = da;
            vb = db;
          } else {
            ra = da;
            rb = db;
          }
          long x = zig32(ra), y = zig32(rb);
          z[j] = x;
          z[cnt + j] = y;
          length += 64 - clz32(x) - clz32(y);
        }
        int rk = chooseK(0, cnt << 1, k1, length, true, false, mf);
        w.putParam(rk, k1, 5);
        k1 = Math.max(rk, 0);
        putBlock(0, cnt, cnt, rk, rk);
      }
      return true;
    }
    // A slope-fold line meets an unfoldable step part way through: the bits
    // written so far are dropped and the line goes to the geometry path.
    boolean isLin = mode == 5;
    int sw = -1, s = 0, g = 0, pM = 0;
    for (int i = 1; i < m; i += BLOCK) {
      int cnt = Math.min(BLOCK, m - i);
      boolean firstBlk = i == 1;
      int l1 = 0, l2 = 0;
      long z0a = 0, z0b = 0;
      for (int j = 0, idx = i; j < cnt; j++, idx++) {
        int a = qa[idx], b = qb[idx];
        int da = a - pa, db = b - pb;
        pa = a;
        pb = b;
        if (idx == 1) {
          z0a = zig32(da);
          z0b = zig32(db);
          z[144] = z0a;
          z[145] = z0b;
          l1 += 64 - clz32(z0a) - clz32(z0b);
          sw = abs32(db) >= abs32(da) ? -1 : 0;
          int dM = sw != 0 ? db : da;
          int dm = sw != 0 ? da : db;
          s = divSlope(dm, dM);
          pM = dM;
          g = dM != 0 ? dM >> 31 : 0;
          continue;
        }
        int dM = sw != 0 ? db : da;
        int dm = sw != 0 ? da : db;
        int ev = dm - ((dM * s + 2048) >> 12);
        long ez = zig32(ev);
        z[128 + j] = ez;
        l2 += 32 - clz32(ez);
        long mz;
        if (isLin) {
          mz = zig32(dM - pM);
        } else {
          int u = (dM ^ g) - g;
          if (u < -536870912) return false;
          mz = fold7(u);
        }
        if (firstBlk) z[145 + j] = mz;
        else z[96 + j] = mz;
        l1 += 32 - clz32(mz);
        pM = dM;
        long adm = abs32(dm), adM = abs32(dM);
        if (adm > adM) {
          sw = ~sw;
          s = divSlope(dM, dm);
          pM = dm;
        } else {
          int ds = divSlope(ev, dM);
          if (adM < 4) ds >>= 1;
          s += ds;
        }
        if (pM != 0) g = pM >> 31;
      }
      if (firstBlk) {
        int r1 = chooseK(144, cnt + 1, k1, l1, false, false, mf);
        int r2 = chooseK(129, cnt - 1, k2, l2, false, true, mf);
        w.putParam(r1, k1, 5);
        w.putParam(r2, k2, 5);
        k1 = r1;
        k2 = Math.max(r2, 0);
        w.putPair(z0a, z0b, r1, r1);
        putBlock(146, 129, cnt - 1, r1, r2);
      } else {
        int r1 = chooseK(96, cnt, k1, l1, false, false, mf);
        int r2 = chooseK(128, cnt, k2, l2, false, true, mf);
        w.putParam(r1, k1, 5);
        w.putParam(r2, k2, 5);
        k1 = r1;
        k2 = Math.max(r2, 0);
        putBlock(96, 128, cnt, r1, r2);
      }
    }
    return true;
  }

  /**
   * The geometry path for everything collected in qa and qb. False when the
   * first position is off the globe.
   */
  private boolean fastGeo(Geometry g, int prec, boolean checksum, Favor favor, boolean isLine) {
    int mf = mfOf(favor);
    if (nq > 0 && !onGlobe(qa[0], qb[0], prec)) return false;
    while (true) {
      pi = 0;
      estart = false;
      fail = false;
      bad = false;
      int typ = isLine ? 1 : g.type().ordinal();
      int o = 0;
      if (eopen == 1) o |= 16;
      if (checksum) o |= 2;
      w.putHeader(typ, prec, o, 0, false, 0, false);
      ek1 = KI[prec];
      ek2 = 0;
      if (isLine) {
        int md = pm[0] > 1 ? pickModeGeo(0, 1, prec, favor) : 0;
        w.putMode(md);
        putPathGeo(0, KIND_LINE, md, prec, mf);
      } else {
        emitGeo(g, prec, favor);
      }
      if (!fail) return true;
      // Written again with "speed". As in JavaScript, a line keeps the
      // Rice parameter search of the favor it started with (mf); only the
      // mode picker changes.
      favor = Favor.SPEED;
    }
  }
}
