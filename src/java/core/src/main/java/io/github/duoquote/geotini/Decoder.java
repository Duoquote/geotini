package io.github.duoquote.geotini;

import static io.github.duoquote.geotini.Tables.*;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.nio.ByteBuffer;
import java.util.Arrays;

/**
 * A reusable decoder. It keeps its bit buffer between calls, which saves an
 * allocation per string when decoding many of them.
 *
 * <p>A {@code Decoder} is not thread-safe: use one per thread, or the static
 * methods of {@link Geotini}, which keep one per thread. The geometries and
 * arrays it returns are new on every call and never shared with it.
 *
 * <p>Every refusal is a {@link GeotiniException} with the code SPEC.md section
 * 14 gives for the string and the {@link DecodeOptions}, whatever was decoded
 * before. Nothing else is ever thrown for any string, and the output is at
 * most 24 points per character.
 *
 * <p>The methods named {@code *Bytes} read binary values (SPEC.md section 23)
 * the same way, with the codes of section 23.4: at most 32 points per byte,
 * and never {@code BAD_CHARACTER}. The decoder doesn't keep the caller's
 * array or buffer after a call, and doesn't move a buffer's position.
 */
public final class Decoder {
  /**
   * The longest string a decoder takes, whatever its options: its bit
   * positions must fit an int with room to spare. A longer one is refused
   * with LIMIT_EXCEEDED.
   */
  static final int MAX_CHARS = 357_913_920;

  /** The longest binary value a decoder takes: as many bits as MAX_CHARS characters. */
  static final int MAX_BYTES = MAX_CHARS / 4 * 3;

  /**
   * How much a count sizes up front (SPEC.md section 15). The bounds rule
   * lets a refused string pass a count at every level at once: 32 nested
   * collections of 1.5 million members each fit in a megabyte, and so does a
   * path of 24 million points, before any of them is read. So a collection
   * or a polygon sizes at most RESERVE_PARTS parts, a MultiLineString or
   * MultiPolygon at most RESERVE_PARTS or one per 32 bits left, and a path at
   * most RESERVE_POINTS positions or one value per bit left (a position is 2
   * values, 3 with Z, 4 with Z and M); the arrays grow with the elements that
   * are really there. Real strings take more bits than that per part and per
   * value, so they keep their exact size.
   */
  private static final int RESERVE_PARTS = 1 << 10;

  private static final int RESERVE_POINTS = 1 << 16;

  private static final int KIND_LINE = 0;
  private static final int KIND_RING = 1;
  private static final int KIND_POINTS = 2;

  /** Types of the 4-bit and 6-bit short headers (SPEC.md section 3). */
  private static final int[] SHORT4 = {0, 1, 2, 5};
  private static final int[] SHORT6 = {0, 3, 4, 5, 6};

  /**
   * The string's bits, 64 to a word, most significant first, with at least
   * two zero words after the data. Every bit at or after {@code end} is zero,
   * so a peek never reads garbage and a run of zeros never finds a one bit
   * past the end.
   */
  private long[] words = new long[32];

  private int pos;
  private int end;
  /** The most padding bits after the geometry: 5 in a string, 7 in a binary value. */
  private int pad;
  /** A copy of a ByteBuffer that has no array, kept between calls like words. */
  private byte[] copy = new byte[0];

  // The header.
  private int prec;
  private double f;
  private boolean wide;
  private boolean open;
  private int nx;
  private int check;
  /** The six option bits of an extended header, 0 for a short one. */
  private int opts;
  private final int[] xp = new int[2];
  private final double[] xf = new double[2];
  private final boolean[] xpred = new boolean[2];

  // State carried through the string (SPEC.md section 4).
  private boolean started;
  private long lat;
  private long lng;
  private int k1;
  private int k2;
  private final long[] xv = new long[2];
  private final int[] xk = new int[2];
  private final long[] ve = new long[2];

  // What the end of the string is judged by (SPEC.md section 13): the
  // block-coded points so far, whether the string needed wide, and whether a
  // ring was open.
  private long steps;
  private boolean needWide;
  private boolean openRing;

  // The caller's options for this call, and what the string has counted
  // against maxPositions so far (SPEC.md section 14).
  private boolean needCheck;
  private long maxPositions;
  private long counted;

  private int stride;
  /** Values in the path being decoded, the closing copy included. */
  private int size;
  private int latIdx;
  private int lngIdx;

  /** Creates a decoder. */
  public Decoder() {}

  private static GeotiniException err(Code c) {
    return new GeotiniException(c);
  }

  // ------------------------------------------------------------------ bits

  /** The 64 bits at pos. */
  private long peek() {
    int p = pos;
    int i = p >>> 6;
    int sh = p & 63;
    return (words[i] << sh) | ((words[i + 1] >>> 1) >>> (63 - sh));
  }

  /** Reads n bits, n from 0 to 63. */
  private long read(int n) {
    if (pos + n > end) throw err(Code.TRUNCATED);
    long v = (peek() >>> 1) >>> (63 - n);
    pos += n;
    return v;
  }

  private int bit() {
    if (pos >= end) throw err(Code.TRUNCATED);
    int v = (int) (peek() >>> 63);
    pos++;
    return v;
  }

  /** Zero bits up to a one bit; reaching limit zeros refuses with OUT_OF_RANGE. */
  private int unary(int limit) {
    int z = Long.numberOfLeadingZeros(peek());
    if (z >= limit) {
      if (pos + limit > end) throw err(Code.TRUNCATED);
      throw err(Code.OUT_OF_RANGE);
    }
    if (pos + z + 1 > end) throw err(Code.TRUNCATED);
    pos += z + 1;
    return z;
  }

  /** An Exp-Golomb count of order 3 (SPEC.md section 5). */
  private int count() {
    long w = peek();
    int z = Long.numberOfLeadingZeros(w);
    if (z >= 24) {
      if (pos + 24 > end) throw err(Code.TRUNCATED);
      throw err(Code.COUNT_TOO_LARGE);
    }
    int n = 2 * z + 4;
    if (pos + n > end) throw err(Code.TRUNCATED);
    pos += n;
    return (int) (w >>> (64 - n)) - 8;
  }

  /** A container count, with the bounds rule (SPEC.md section 15): every part takes at least 4 bits. */
  private int bounded() {
    int n = count();
    if (4L * n > end - pos) throw err(Code.TRUNCATED);
    return n;
  }

  /** Adds n to what the string holds, against maxPositions (SPEC.md section 14). */
  private void hold(long n) {
    if ((counted += n) > maxPositions) throw err(Code.LIMIT_EXCEEDED);
  }

  /**
   * A Rice parameter (SPEC.md section 8.1). The long form's codes kMax + 1
   * and kMax + 2 are -1 and -2.
   */
  private int param(int prev, int width, int kMax, int minT) {
    long w = peek();
    int z = Long.numberOfLeadingZeros(w);
    int k;
    if (z < 8) {
      if (pos + z + 1 > end) throw err(Code.TRUNCATED);
      pos += z + 1;
      k = prev + ((z >>> 1) ^ -(z & 1));
      if (k > kMax) throw err(Code.OUT_OF_RANGE);
    } else {
      if (pos + 8 + width > end) throw err(Code.TRUNCATED);
      pos += 8 + width;
      k = (int) ((w << 8) >>> (64 - width));
      if (k > kMax) {
        if (k > kMax + 2) throw err(Code.OUT_OF_RANGE);
        k = kMax - k;
      }
      int d = k - prev;
      if (d < 0 ? -2 * d - 1 < 8 : 2 * d < 8) throw err(Code.NON_CANONICAL);
    }
    if (k < minT) throw err(Code.OUT_OF_RANGE);
    return k;
  }

  /** A predictor mode (SPEC.md section 9). */
  private int mode() {
    long w = peek();
    int m;
    int n;
    if (w >= 0) {
      m = (int) (w >>> 62) & 1;
      n = 2;
    } else if (((w >>> 62) & 1) == 0) {
      m = 2;
      n = 2;
    } else if (((w >>> 61) & 1) == 0) {
      m = 3;
      n = 3;
    } else {
      m = 4 + ((int) (w >>> 60) & 1);
      n = 4;
    }
    if (pos + n > end) throw err(Code.TRUNCATED);
    pos += n;
    return m;
  }

  /** A sized number: a 6-bit length and that many bits (SPEC.md section 10). */
  private long sized() {
    int n = (int) read(6);
    if (n > 53) throw err(Code.OUT_OF_RANGE);
    long z = read(n);
    if (n > 0 && z < 1L << (n - 1)) throw err(Code.NON_CANONICAL);
    return z;
  }

  /** Finishes a Rice-T6 value of class c (SPEC.md section 8.4). */
  private long quotient(int c, int k, int maxBits) {
    long q = c;
    if (c >= 6) {
      int n = c - 4;
      if (n + k >= maxBits) throw err(Code.OUT_OF_RANGE);
      long e = read(n);
      q = (1L << n) + e + 2;
    }
    if (q >= 1L << (maxBits - k)) throw err(Code.OUT_OF_RANGE);
    return q;
  }

  // A pair comes back in these two fields, so reading one allocates nothing.
  private long pz1;
  private long pz2;

  /**
   * Reads a Rice-T6 pair into pz1 and pz2. The common case, both classes
   * below 6 and everything within the next 64 bits, takes one peek.
   */
  private void pair(int ka, int kb, int maxBits) {
    if (ka <= maxBits - 3 && kb <= maxBits - 3) {
      long w = peek();
      int c1 = Long.numberOfLeadingZeros(w);
      if (c1 < 6) {
        w <<= c1 + 1;
        int c2 = Long.numberOfLeadingZeros(w);
        if (c2 < 6) {
          int n = c1 + c2 + 2 + ka + kb;
          if (n <= 64 && pos + n <= end) {
            w <<= c2 + 1;
            pz1 = ((long) c1 << ka) | ((w >>> 1) >>> (63 - ka));
            w <<= ka;
            pz2 = ((long) c2 << kb) | ((w >>> 1) >>> (63 - kb));
            pos += n;
            return;
          }
        }
      }
    }
    pairSlow(ka, kb, maxBits);
  }

  /** Reads a pair one field at a time, in the order of SPEC.md section 8.4. */
  private void pairSlow(int ka, int kb, int maxBits) {
    int c1 = unary(maxBits + 4 - ka);
    int c2 = unary(maxBits + 4 - kb);
    long f1 = read(ka);
    long f2 = read(kb);
    long q1 = quotient(c1, ka, maxBits);
    long q2 = quotient(c2, kb, maxBits);
    pz1 = (q1 << ka) | f1;
    pz2 = (q2 << kb) | f2;
  }

  /** One Rice-T6 value with parameter k. */
  private long single(int k, int maxBits) {
    int c = unary(maxBits + 4 - k);
    long fl = read(k);
    long q = quotient(c, k, maxBits);
    return (q << k) | fl;
  }

  /**
   * The end of the string (SPEC.md section 13): the options the string
   * didn't need, in order, then the padding.
   */
  private void finish() {
    // A short header has no option to judge: one test for most strings.
    if (opts != 0) {
      if (wide && !needWide) throw err(Code.NON_CANONICAL);
      if (open && !openRing) throw err(Code.NON_CANONICAL);
      if (nx > 0 && !started) throw err(Code.NON_CANONICAL);
      if (steps == 0 && ((nx > 0 && xpred[0]) || (nx > 1 && xpred[1]))) throw err(Code.NON_CANONICAL);
    }
    int left = end - pos;
    if (left > pad) throw err(Code.TRAILING_DATA);
    if (left > 0 && (peek() >>> (64 - left)) != 0) throw err(Code.TRAILING_DATA);
  }

  // ------------------------------------------------------------------ header

  /**
   * Checks the length and every character of s and turns it into bits. Four
   * characters at a time make 24 bits, which go into the words without a
   * branch per bit.
   */
  private void load(String s, long maxLength) {
    int n = s.length();
    // The length is judged first of all, before any character is looked at.
    if (n > maxLength || n > MAX_CHARS) throw err(Code.LIMIT_EXCEEDED);
    if (n == 0) throw err(Code.TRUNCATED);
    int need = (int) ((n * 6L + 63) >>> 6) + 2;
    if (words.length < need) words = new long[need + (need >> 2)];
    long[] wd = words;
    byte[] t = B64;
    int bad = 0;
    long acc = 0;
    int nb = 0;
    int wi = 0;
    int i = 0;
    for (; i + 4 <= n; i += 4) {
      int a = s.charAt(i), b = s.charAt(i + 1), c = s.charAt(i + 2), d = s.charAt(i + 3);
      // (127 - ch) >> 31 is -1 for a character past ASCII, which makes u negative.
      int u = (t[a & 127] | ((127 - a) >> 31)) << 18 | (t[b & 127] | ((127 - b) >> 31)) << 12
          | (t[c & 127] | ((127 - c) >> 31)) << 6 | (t[d & 127] | ((127 - d) >> 31));
      bad |= u;
      if (nb < 40) {
        acc = (acc << 24) | (u & 0xFFFFFFL);
        nb += 24;
      } else {
        int r = nb - 40;
        wd[wi++] = (acc << (24 - r)) | ((u & 0xFFFFFFL) >>> r);
        acc = u & ((1L << r) - 1);
        nb = r;
      }
    }
    for (; i < n; i++) {
      int a = s.charAt(i);
      int v = t[a & 127] | ((127 - a) >> 31);
      bad |= v;
      if (nb < 58) {
        acc = (acc << 6) | (v & 63);
        nb += 6;
      } else {
        int r = nb - 58;
        wd[wi++] = (acc << (6 - r)) | ((v & 63L) >>> r);
        acc = v & ((1L << r) - 1);
        nb = r;
      }
    }
    // maxLength counts UTF-8 bytes (SPEC.md section 14), and s.length()
    // counts UTF-16 units, which are never more. They differ only when s
    // has a character past ASCII, and such a string is refused here: so its
    // bytes are counted only now, and a valid string never pays for it.
    if (bad < 0) throw err(utf8Length(s) > maxLength ? Code.LIMIT_EXCEEDED : Code.BAD_CHARACTER);
    if (nb > 0) wd[wi++] = acc << (64 - nb);
    Arrays.fill(wd, wi, need, 0L);
    pos = 0;
    end = n * 6;
    pad = 5;
  }

  /**
   * The UTF-8 bytes of s: 1, 2 or 3 a char, and 4 for a surrogate pair. A
   * lone surrogate counts 3, as it would encoded on its own.
   */
  static long utf8Length(String s) {
    long n = 0;
    for (int i = 0, len = s.length(); i < len; i++) {
      char c = s.charAt(i);
      if (c < 0x80) n++;
      else if (c < 0x800) n += 2;
      else if (Character.isHighSurrogate(c) && i + 1 < len && Character.isLowSurrogate(s.charAt(i + 1))) {
        n += 4;
        i++;
      } else n += 3;
    }
    return n;
  }

  /**
   * Checks the length of a binary value and loads its n bytes from off into
   * the words, 8 at a time (SPEC.md section 23.1). Every byte is a valid one.
   */
  private void loadBytes(byte[] b, int off, int n, long maxLength) {
    // The length is judged first of all, before any byte is looked at.
    if (n > maxLength || n > MAX_BYTES) throw err(Code.LIMIT_EXCEEDED);
    if (n == 0) throw err(Code.TRUNCATED);
    int need = (int) ((n * 8L + 63) >>> 6) + 2;
    if (words.length < need) words = new long[need + (need >> 2)];
    long[] wd = words;
    int wi = 0;
    int i = off;
    int e = off + n;
    for (; i + 8 <= e; i += 8) {
      wd[wi++] = (b[i] & 0xFFL) << 56 | (b[i + 1] & 0xFFL) << 48 | (b[i + 2] & 0xFFL) << 40 | (b[i + 3] & 0xFFL) << 32
          | (b[i + 4] & 0xFFL) << 24 | (b[i + 5] & 0xFFL) << 16 | (b[i + 6] & 0xFFL) << 8 | (b[i + 7] & 0xFFL);
    }
    if (i < e) {
      long acc = 0;
      for (int sh = 56; i < e; i++, sh -= 8) acc |= (b[i] & 0xFFL) << sh;
      wd[wi++] = acc;
    }
    Arrays.fill(wd, wi, need, 0L);
    pos = 0;
    end = n * 8;
    pad = 7;
  }

  /** Sets every bit from bit p on to zero. */
  private void clearFrom(int p) {
    int i = p >>> 6;
    int sh = p & 63;
    words[i] &= sh == 0 ? 0L : -1L << (64 - sh);
    Arrays.fill(words, i + 1, words.length, 0L);
  }

  /**
   * Verifies the check in the last tail characters of s against the CRC-32C
   * of the characters before them (SPEC.md section 12). From then on the
   * string ends where the check starts.
   */
  private void verify(String s, int tail) {
    int n = s.length();
    if (n < 3 + tail) throw err(Code.TRUNCATED);
    int body = n - tail;
    int at = body * 6;
    int crc = crc32c(s, body);
    int save = pos;
    pos = at;
    if (tail == 6) {
      long sum = read(36);
      if ((int) (sum >>> 4) != crc || (sum & 15) != 0) throw err(Code.CHECKSUM);
    } else {
      if (read(12) != crc >>> 20) throw err(Code.CHECKSUM);
    }
    pos = save;
    end = at;
    clearFrom(at);
  }

  /**
   * Verifies the check in the last tail bytes of a binary value against the
   * CRC-32C of the bytes before them (SPEC.md section 23.2): all 4 bytes of
   * it, or its high 2. From then on the value ends where the check starts.
   */
  private void verifyBytes(byte[] b, int off, int n, int tail) {
    if (n < 3 + tail) throw err(Code.TRUNCATED);
    int body = n - tail;
    int crc = crc32c(b, off, body);
    int at = off + body;
    int got = (b[at] & 0xFF) << 8 | (b[at + 1] & 0xFF);
    if (tail == 4) {
      got = got << 16 | (b[at + 2] & 0xFF) << 8 | (b[at + 3] & 0xFF);
      if (got != crc) throw err(Code.CHECKSUM);
    } else if (got != crc >>> 16) {
      throw err(Code.CHECKSUM);
    }
    end = body * 8;
    clearFrom(end);
  }

  /**
   * Takes the options, reads the header and verifies the check (SPEC.md
   * sections 3 and 12), and resets the carried state. Returns the type. The
   * input is the string s, or when s is null the n bytes of b from off, a
   * binary value (SPEC.md section 23).
   */
  private int header(String s, byte[] b, int off, int n, boolean line, DecodeOptions o) {
    if (o == null) o = DecodeOptions.DEFAULT;
    needCheck = o.requireChecksum();
    maxPositions = o.maxPositions();
    counted = 0;
    if (s != null) load(s, o.maxLength());
    else loadBytes(b, off, n, o.maxLength());
    wide = false;
    open = false;
    nx = 0;
    check = 0;
    opts = 0;
    xpred[0] = xpred[1] = false;
    started = false;
    lat = 0;
    lng = 0;
    xv[0] = xv[1] = 0;
    xk[0] = xk[1] = 0;
    steps = 0;
    openRing = false;
    int typ;
    int p;
    boolean hasZ = false;
    boolean hasM = false;
    if (bit() == 0) {
      int v = (int) read(3);
      typ = SHORT4[v >> 1];
      p = 5 + (v & 1);
    } else if (bit() == 0) {
      int v = (int) read(3);
      int s2 = v >> 1;
      int p6 = v & 1;
      if (s2 < 3) {
        typ = s2 == 0 ? 3 : s2 == 1 ? 4 : 6;
        p = 5 + p6;
      } else {
        typ = 1 + p6;
        p = 7;
      }
    } else if (bit() == 0) {
      int s3 = (int) read(3);
      if (s3 >= 5) throw err(Code.UNSUPPORTED_VERSION);
      typ = SHORT6[s3];
      p = 7;
    } else {
      if (bit() == 1) throw err(Code.UNSUPPORTED_VERSION);
      // The extended header: all 13 bits are read before any is judged, and
      // the check, when there is one, is verified before the other fields.
      int h = (int) read(13);
      typ = h >>> 10;
      p = (h >>> 6) & 15;
      opts = h & 63;
      check = opts & 3;
      if (check == 3) throw err(Code.UNSUPPORTED_VERSION);
      if (check == 0 && needCheck) throw err(Code.CHECKSUM);
      if (check != 0) {
        if (s != null) verify(s, check == 2 ? 6 : 2);
        else verifyBytes(b, off, n, check == 2 ? 4 : 2);
      }
      if (typ == 7) throw err(Code.UNSUPPORTED_VERSION);
      wide = (opts & 32) != 0;
      open = (opts & 16) != 0;
      hasZ = (opts & 8) != 0;
      hasM = (opts & 4) != 0;
      if (hasM && !hasZ) throw err(Code.UNSUPPORTED_VERSION);
      if (p > 7 && !wide) throw err(Code.BAD_HEADER);
      if (opts == 0 && p >= 5 && p <= 7) throw err(Code.NON_CANONICAL);
      if (open && (typ == 0 || typ == 1 || typ == 3 || typ == 4)) throw err(Code.NON_CANONICAL);
    }
    if (needCheck && check == 0) throw err(Code.CHECKSUM);
    if (line && typ != 1) throw err(Code.WRONG_TYPE);
    if (hasZ) {
      int v = (int) read(5);
      xp[0] = v >> 1;
      xf[0] = POW10[v >> 1];
      xpred[0] = (v & 1) != 0;
      nx = 1;
    }
    if (hasM) {
      int v = (int) read(5);
      xp[1] = v >> 1;
      xf[1] = POW10[v >> 1];
      xpred[1] = (v & 1) != 0;
      nx = 2;
    }
    prec = p;
    f = POW10[p];
    k1 = KI[p];
    k2 = 0;
    needWide = p > 7;
    return typ;
  }

  // ------------------------------------------------------------------ positions

  /** Range checks of a point of a wide string (SPEC.md section 10). */
  private void wideRange(long a, long b) {
    if (Math.abs(a) > LIMIT50 || Math.abs(b) > LIMIT50) throw err(Code.OUT_OF_RANGE);
    if (a != (int) a || b != (int) b) needWide = true;
  }

  /** Reads a position (SPEC.md section 7) into the carried state. */
  private void position() {
    if (!started) {
      started = true;
      if (wide) {
        long a = sized();
        long b = sized();
        lat = unzig64(a);
        lng = unzig64(b);
        long fi = POW10I[prec];
        if (Math.abs(lat) > 90 * fi || Math.abs(lng) > 180 * fi) needWide = true;
      } else {
        long a = anchor(2 * prec);
        long b = anchor(2 * prec + 1);
        lat = a;
        lng = b;
      }
    } else if (bit() == 1) {
      int len = (int) read(wide ? 6 : 5) + 1;
      if (len > 53) throw err(Code.OUT_OF_RANGE);
      long a = read(len);
      long b = read(len);
      if (((a | b) >>> (len - 1)) == 0) throw err(Code.NON_CANONICAL);
      if (wide) {
        lat += unzig64(a);
        lng += unzig64(b);
      } else {
        lat = (int) lat + unzig32(a);
        lng = (int) lng + unzig32(b);
      }
    }
    for (int x = 0; x < nx; x++) {
      long z = sized();
      xv[x] += unzig64(z);
      if (Math.abs(xv[x]) > LIMIT50) throw err(Code.OUT_OF_RANGE);
    }
    if (wide) wideRange(lat, lng);
  }

  /** One rotated truncated binary coordinate. */
  private long anchor(int a) {
    long u = read(AB[a]);
    if (u >= AT[a]) {
      u = 2 * u + bit() - AT[a];
      if (u >= AN[a]) throw err(Code.OUT_OF_RANGE);
    }
    long val = u - AOFF[a];
    if (val > AMAX[a]) val -= AN[a];
    if (val < -AMAX[a]) val += AN[a];
    return val;
  }

  /** Writes the carried position as point o of flat. */
  private void putPoint(double[] flat, int o) {
    int at = o * stride;
    flat[at + latIdx] = lat / f;
    flat[at + lngIdx] = lng / f;
    for (int x = 0; x < nx; x++) flat[at + 2 + x] = xv[x] / xf[x];
  }

  // ------------------------------------------------------------------ paths

  /**
   * Decodes one path (SPEC.md section 6) into a new array of stride values
   * per point, the closing copy included, or null for an empty path.
   */
  private double[] path(int mode, int kind) {
    boolean hasBit = kind == KIND_LINE || (kind == KIND_RING && open);
    boolean closed = hasBit ? bit() == 1 : kind == KIND_RING;
    if (kind == KIND_RING && !closed) openRing = true;
    int m = count();
    if (m == 0) {
      if (closed) throw err(Code.EMPTY_CLOSED_PATH);
      hold(1);
      return null;
    }
    boolean split = mode == 2 || mode == 3 || mode == 5;
    long left = end - pos;
    if (split ? m - 1 > left : m - 1 > 4 * left) throw err(Code.TRUNCATED);
    int tot = closed ? m + 1 : m;
    // The path counts before anything is sized for it: itself, and its
    // positions with the first one again at the end of a closed path.
    hold(1 + (long) tot);
    size = tot * stride;
    double[] flat = new double[tot > RESERVE_POINTS && (long) stride * m > left ? RESERVE_POINTS * stride : size];
    position();
    putPoint(flat, 0);
    if (m > 1) {
      steps += m - 1;
      ve[0] = ve[1] = 0;
      if (hasBit && !closed) {
        // An open path that ends on its first point is written closed.
        long lat0 = lat, lng0 = lng, x0 = xv[0], x1 = xv[1];
        flat = blocks(mode, flat, m, false);
        if (lat == lat0 && lng == lng0 && xv[0] == x0 && xv[1] == x1) throw err(Code.NON_CANONICAL);
      } else {
        flat = blocks(mode, flat, m, closed);
      }
    }
    if (flat.length < size) flat = grow(flat, size);
    if (closed) System.arraycopy(flat, 0, flat, m * stride, stride);
    return flat;
  }

  /** The m - 1 points after the first, in the loop of the mode and the string's kind. */
  private double[] blocks(int mode, double[] flat, int m, boolean closed) {
    if (mode == 2 || mode == 3 || mode == 5) return wide ? split(mode, flat, m, closed) : splitNarrow(mode, flat, m, closed);
    return wide ? pairedWide(mode, flat, m) : paired(mode, flat, m);
  }

  /**
   * Room for need values in the path being decoded: four times as many as
   * there are, but never more than the path's size. The blocks call it only
   * when a path has more points than path() reserved. Four times, not two: a
   * new array is zeroed, and a line of a million points then takes two
   * arrays past the first instead of five.
   */
  private double[] grow(double[] flat, int need) {
    return Arrays.copyOf(flat, (int) Math.min(Math.max(need, 4L * flat.length), size));
  }

  /** The Z and M values of a block (SPEC.md section 11), for cnt points from o on. */
  private void extras(double[] flat, int o, int cnt) {
    for (int x = 0; x < nx; x++) {
      int ke = param(xk[x], 6, KMAX_WIDE, -1);
      xk[x] = Math.max(ke, 0);
      double sc = xf[x];
      boolean pred = xpred[x];
      for (int j = 0; j < cnt; j++) {
        long z = ke >= 0 ? single(ke, 53) : 0;
        long dv = unzig64(z);
        if (pred) dv += ve[x];
        ve[x] = dv;
        long v = xv[x] + dv;
        xv[x] = v;
        if (Math.abs(v) > LIMIT50) throw err(Code.OUT_OF_RANGE);
        flat[(o + j) * stride + 2 + x] = v / sc;
      }
    }
  }

  /**
   * The m - 1 points after the first in modes 0, 1 and 4 of an ordinary
   * string (SPEC.md sections 8.2 and 9.1). The hot loop: the common pair is
   * read inline from one peek, with no call.
   */
  private double[] paired(int mode, double[] flat, int m) {
    final long[] wd = words;
    final int s = stride;
    final int li = latIdx;
    final int gi = lngIdx;
    final double fs = f;
    int la = (int) lat;
    int ln = (int) lng;
    int va = 0;
    int vb = 0;
    int n = m - 1;
    for (int i = 0; i < n; i += BLOCK) {
      int cnt = Math.min(BLOCK, n - i);
      if ((i + 1 + cnt) * s > flat.length) flat = grow(flat, (i + 1 + cnt) * s);
      int k = param(k1, 5, KMAX_NARROW, -2);
      k1 = Math.max(k, 0);
      long mask = 0;
      if (k == -1) {
        mask = read(cnt);
        if (mask == 0) throw err(Code.NON_CANONICAL);
      }
      int at = (i + 1) * s;
      for (int j = 0; j < cnt; j++) {
        int z1 = 0;
        int z2 = 0;
        if (k >= 0) {
          // k is at most 24, so the pair fits the 64 bits of one peek
          // whenever both classes are below 6.
          int p = pos;
          int wi = p >>> 6;
          int sh = p & 63;
          long w = (wd[wi] << sh) | ((wd[wi + 1] >>> 1) >>> (63 - sh));
          int c1 = Long.numberOfLeadingZeros(w);
          boolean fast = false;
          if (c1 < 6) {
            w <<= c1 + 1;
            int c2 = Long.numberOfLeadingZeros(w);
            if (c2 < 6) {
              int nb = c1 + c2 + 2 + 2 * k;
              if (p + nb <= end) {
                w <<= c2 + 1;
                int sk = 63 - k;
                z1 = (c1 << k) | (int) ((w >>> 1) >>> sk);
                w <<= k;
                z2 = (c2 << k) | (int) ((w >>> 1) >>> sk);
                pos = p + nb;
                fast = true;
              }
            }
          }
          if (!fast) {
            pairSlow(k, k, 32);
            z1 = (int) pz1;
            z2 = (int) pz2;
          }
        } else if (k == -1 && ((mask >>> (cnt - 1 - j)) & 1) != 0) {
          pair(0, 0, 32);
          long a = pz1;
          long b = pz2;
          if (a == 0) {
            if (b >= 0xFFFFFFFFL) throw err(Code.OUT_OF_RANGE);
            b++;
          }
          z1 = (int) a;
          z2 = (int) b;
        }
        // unzig32 of the 32-bit pattern in an int.
        int da = (z1 >>> 1) ^ -(z1 & 1);
        int db = (z2 >>> 1) ^ -(z2 & 1);
        if (mode == 1) {
          da += va;
          db += vb;
          va = da;
          vb = db;
        } else if (mode == 4) {
          da += va;
          db += vb;
          if (i + j == 0) {
            va = da;
            vb = db;
          } else {
            va = (va + da) >> 1;
            vb = (vb + db) >> 1;
          }
        }
        la += da;
        ln += db;
        flat[at + li] = la / fs;
        flat[at + gi] = ln / fs;
        at += s;
      }
      if (nx > 0) extras(flat, i + 1, cnt);
    }
    lat = la;
    lng = ln;
    return flat;
  }

  /** paired for wide strings: exact integers, 53-bit values, range checks per point. */
  private double[] pairedWide(int mode, double[] flat, int m) {
    long va = 0;
    long vb = 0;
    int n = m - 1;
    for (int i = 0; i < n; i += BLOCK) {
      int cnt = Math.min(BLOCK, n - i);
      if ((i + 1 + cnt) * stride > flat.length) flat = grow(flat, (i + 1 + cnt) * stride);
      int k = param(k1, 6, KMAX_WIDE, -2);
      k1 = Math.max(k, 0);
      long mask = 0;
      if (k == -1) {
        mask = read(cnt);
        if (mask == 0) throw err(Code.NON_CANONICAL);
      }
      for (int j = 0; j < cnt; j++) {
        long z1 = 0;
        long z2 = 0;
        if (k >= 0) {
          pair(k, k, 53);
          z1 = pz1;
          z2 = pz2;
        } else if (k == -1 && ((mask >>> (cnt - 1 - j)) & 1) != 0) {
          pair(0, 0, 53);
          z1 = pz1;
          z2 = pz2;
          if (z1 == 0) {
            if (z2 >= (1L << 53) - 1) throw err(Code.OUT_OF_RANGE);
            z2++;
          }
        }
        long da = unzig64(z1);
        long db = unzig64(z2);
        if (mode == 1) {
          da += va;
          db += vb;
          va = da;
          vb = db;
        } else if (mode == 4) {
          da += va;
          db += vb;
          if (i + j == 0) {
            va = da;
            vb = db;
          } else {
            // floor((va + da) / 2), negative sums included.
            va = (va + da) >> 1;
            vb = (vb + db) >> 1;
          }
        }
        lat += da;
        lng += db;
        wideRange(lat, lng);
        int at = (i + j + 1) * stride;
        flat[at + latIdx] = lat / f;
        flat[at + lngIdx] = lng / f;
      }
      if (nx > 0) extras(flat, i + 1, cnt);
    }
    return flat;
  }

  // The U and V frame of mode 3 (SPEC.md section 9.4).
  private int fc2;
  private boolean fswU;
  private boolean fswV;
  private int fsU;
  private int fsV;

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

  /**
   * The m - 1 points after the first in modes 2, 3 and 5 (SPEC.md sections
   * 8.3, 9.3 and 9.4). The steps are 32-bit in every string; a wide string
   * only adds them to the position exactly.
   */
  private double[] split(int mode, double[] flat, int m, boolean closed) {
    int n = m - 1;
    long la = lat;
    long ln = lng;
    final long lat0 = la;
    final long lng0 = ln;
    boolean closingK2 = mode == 3 && closed && m >= 4;
    // slope state
    boolean sw = true;
    int s = 0;
    int g = 0;
    int pM = 0;
    // ortho state
    int c2s = 0;
    if (mode == 3) {
      fc2 = cos2Spec(lat0, prec);
      c2s = fc2 >> 4;
    }
    long maxL1 = 0;
    boolean nextV = true;
    int da1 = 0;
    int db1 = 0;
    for (int i = 0; i < n; i += BLOCK) {
      int cnt = Math.min(BLOCK, n - i);
      if ((i + 1 + cnt) * stride > flat.length) flat = grow(flat, (i + 1 + cnt) * stride);
      int bk1 = k1;
      int bk2 = k2;
      // Only a block that holds just the closing corner has no k1, and only
      // the block of a path with one step has no k2.
      if (!(closingK2 && i == n - 1)) {
        bk1 = param(k1, 5, KMAX_NARROW, 0);
        k1 = bk1;
      }
      if (!(i == 0 && n == 1)) {
        bk2 = param(k2, 5, KMAX_NARROW, -1);
        k2 = Math.max(bk2, 0);
      }
      for (int j = 0; j < cnt; j++) {
        int idx = i + j;
        int da;
        int db;
        if (idx == 0) {
          pair(bk1, bk1, 32);
          da = unzig32(pz1);
          db = unzig32(pz2);
          if (mode == 3) {
            da1 = da;
            db1 = db;
            setFrame(da, db);
            maxL1 = abs32(da) + abs32(db);
            nextV = true;
          } else {
            sw = abs32(db) >= abs32(da);
            int dM = sw ? db : da;
            int dm = sw ? da : db;
            s = 0;
            pM = dM;
            g = 0;
            if (dM != 0) {
              s = divSlope(dm, dM);
              g = dM >> 31;
            }
          }
        } else if (closingK2 && idx == n - 1) {
          int ea = 0;
          int eb = 0;
          if (bk2 >= 0) {
            pair(bk2, bk2, 32);
            ea = unzig32(pz1);
            eb = unzig32(pz2);
          }
          int pda = 0;
          int pdb = 0;
          if (m == 4) {
            pda = -da1;
            pdb = -db1;
          } else {
            boolean fsw = nextV ? fswV : fswU;
            int fs = nextV ? fsV : fsU;
            long pA = fsw ? fs >> 4 : 256;
            long pB = fsw ? 256 : fs >> 4;
            long wB = (c2s * pB + 128) >> 8;
            long denom = pA * pA + wB * pB;
            if (denom > 0) {
              // What's left to close, wrapped to 32 bits; exact integers
              // after that, truncated toward zero.
              long num = (long) (int) (lat0 - la) * pA + (long) (int) (lng0 - ln) * wB;
              pda = (int) (num * pA / denom);
              pdb = (int) (num * pB / denom);
            }
          }
          da = pda + ea;
          db = pdb + eb;
        } else {
          long z1;
          long z2 = 0;
          if (bk2 < 0) {
            z1 = single(bk1, 32);
          } else {
            pair(bk1, bk2, 32);
            z1 = pz1;
            z2 = pz2;
          }
          int ev = unzig32(z2);
          if (mode == 3) {
            boolean fsw = nextV ? fswV : fswU;
            int fs = nextV ? fsV : fsU;
            boolean osw = nextV ? fswU : fswV;
            int os = nextV ? fsU : fsV;
            int dM = unzig32(z1);
            int dm = ((dM * fs + 2048) >> 12) + ev;
            da = fsw ? dm : dM;
            db = fsw ? dM : dm;
            int oM = osw ? db : da;
            int om = osw ? da : db;
            int oerr = om - ((oM * os + 2048) >> 12);
            boolean stayed = abs32(ev) <= abs32(oerr);
            boolean wasU = nextV ? !stayed : stayed;
            nextV = wasU;
            long ada = abs32(da);
            long adb = abs32(db);
            if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
              maxL1 = ada + adb;
              if (wasU) setFrame(da, db);
              else setFrame(db, -div32(da << 12, fc2));
            }
          } else {
            int dM;
            if (mode == 5) {
              dM = pM + unzig32(z1);
            } else {
              int u = (int) z1;
              int uf = (u & 7) == 7 ? ~(u >>> 3) : u - (u >>> 3);
              dM = (uf ^ g) - g;
            }
            int dm = ((dM * s + 2048) >> 12) + ev;
            da = sw ? dm : dM;
            db = sw ? dM : dm;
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
            if (pM != 0) g = pM >> 31;
          }
        }
        la += da;
        ln += db;
        wideRange(la, ln);
        int at = (idx + 1) * stride;
        flat[at + latIdx] = la / f;
        flat[at + lngIdx] = ln / f;
      }
      if (nx > 0) extras(flat, i + 1, cnt);
    }
    lat = la;
    lng = ln;
    return flat;
  }

  /**
   * split for ordinary strings: the same loop with positions in 32 bits,
   * wrapping. Kept apart from the wide one, which adds steps exactly in 64
   * bits. With one loop for both, and the open-path and end checks on every
   * string, building polygons decoded 4 to 9% slower than before the format
   * change (JMH, 3 paired runs); apart, the median is within 5% either way
   * on every benchmark set, inside the noise of the machine they ran on.
   */
  private double[] splitNarrow(int mode, double[] flat, int m, boolean closed) {
    int n = m - 1;
    int la = (int) lat;
    int ln = (int) lng;
    final int lat0 = la;
    final int lng0 = ln;
    boolean closingK2 = mode == 3 && closed && m >= 4;
    // slope state
    boolean sw = true;
    int s = 0;
    int g = 0;
    int pM = 0;
    // ortho state
    int c2s = 0;
    if (mode == 3) {
      fc2 = cos2Spec(lat0, prec);
      c2s = fc2 >> 4;
    }
    long maxL1 = 0;
    boolean nextV = true;
    int da1 = 0;
    int db1 = 0;
    for (int i = 0; i < n; i += BLOCK) {
      int cnt = Math.min(BLOCK, n - i);
      if ((i + 1 + cnt) * stride > flat.length) flat = grow(flat, (i + 1 + cnt) * stride);
      int bk1 = k1;
      int bk2 = k2;
      // Only a block that holds just the closing corner has no k1, and only
      // the block of a path with one step has no k2.
      if (!(closingK2 && i == n - 1)) {
        bk1 = param(k1, 5, KMAX_NARROW, 0);
        k1 = bk1;
      }
      if (!(i == 0 && n == 1)) {
        bk2 = param(k2, 5, KMAX_NARROW, -1);
        k2 = Math.max(bk2, 0);
      }
      for (int j = 0; j < cnt; j++) {
        int idx = i + j;
        int da;
        int db;
        if (idx == 0) {
          pair(bk1, bk1, 32);
          da = unzig32(pz1);
          db = unzig32(pz2);
          if (mode == 3) {
            da1 = da;
            db1 = db;
            setFrame(da, db);
            maxL1 = abs32(da) + abs32(db);
            nextV = true;
          } else {
            sw = abs32(db) >= abs32(da);
            int dM = sw ? db : da;
            int dm = sw ? da : db;
            s = 0;
            pM = dM;
            g = 0;
            if (dM != 0) {
              s = divSlope(dm, dM);
              g = dM >> 31;
            }
          }
        } else if (closingK2 && idx == n - 1) {
          int ea = 0;
          int eb = 0;
          if (bk2 >= 0) {
            pair(bk2, bk2, 32);
            ea = unzig32(pz1);
            eb = unzig32(pz2);
          }
          int pda = 0;
          int pdb = 0;
          if (m == 4) {
            pda = -da1;
            pdb = -db1;
          } else {
            boolean fsw = nextV ? fswV : fswU;
            int fs = nextV ? fsV : fsU;
            long pA = fsw ? fs >> 4 : 256;
            long pB = fsw ? 256 : fs >> 4;
            long wB = (c2s * pB + 128) >> 8;
            long denom = pA * pA + wB * pB;
            if (denom > 0) {
              // What's left to close, wrapped to 32 bits; exact integers
              // after that, truncated toward zero.
              long num = (long) (lat0 - la) * pA + (long) (lng0 - ln) * wB;
              pda = (int) (num * pA / denom);
              pdb = (int) (num * pB / denom);
            }
          }
          da = pda + ea;
          db = pdb + eb;
        } else {
          long z1;
          long z2 = 0;
          if (bk2 < 0) {
            z1 = single(bk1, 32);
          } else {
            pair(bk1, bk2, 32);
            z1 = pz1;
            z2 = pz2;
          }
          int ev = unzig32(z2);
          if (mode == 3) {
            boolean fsw = nextV ? fswV : fswU;
            int fs = nextV ? fsV : fsU;
            boolean osw = nextV ? fswU : fswV;
            int os = nextV ? fsU : fsV;
            int dM = unzig32(z1);
            int dm = ((dM * fs + 2048) >> 12) + ev;
            da = fsw ? dm : dM;
            db = fsw ? dM : dm;
            int oM = osw ? db : da;
            int om = osw ? da : db;
            int oerr = om - ((oM * os + 2048) >> 12);
            boolean stayed = abs32(ev) <= abs32(oerr);
            boolean wasU = nextV ? !stayed : stayed;
            nextV = wasU;
            long ada = abs32(da);
            long adb = abs32(db);
            if (ada < 262144 && adb < 262144 && ada + adb > maxL1) {
              maxL1 = ada + adb;
              if (wasU) setFrame(da, db);
              else setFrame(db, -div32(da << 12, fc2));
            }
          } else {
            int dM;
            if (mode == 5) {
              dM = pM + unzig32(z1);
            } else {
              int u = (int) z1;
              int uf = (u & 7) == 7 ? ~(u >>> 3) : u - (u >>> 3);
              dM = (uf ^ g) - g;
            }
            int dm = ((dM * s + 2048) >> 12) + ev;
            da = sw ? dm : dM;
            db = sw ? dM : dm;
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
            if (pM != 0) g = pM >> 31;
          }
        }
        la += da;
        ln += db;
        int at = (idx + 1) * stride;
        flat[at + latIdx] = la / f;
        flat[at + lngIdx] = ln / f;
      }
      if (nx > 0) extras(flat, i + 1, cnt);
    }
    lat = la;
    lng = ln;
    return flat;
  }

  // ------------------------------------------------------------------ structure

  private Coords geoPath(int mode, int kind) {
    double[] flat = path(mode, kind);
    return flat == null ? Coords.empty(stride) : new Coords(flat, stride);
  }

  private Polygon polygon(int mode) {
    hold(1);
    int n = 1;
    if (bit() == 0) {
      n = bounded();
      if (n == 1) throw err(Code.NON_CANONICAL);
    }
    Coords[] rings = new Coords[Math.min(n, RESERVE_PARTS)];
    for (int i = 0; i < n; i++) {
      if (i == rings.length) rings = Arrays.copyOf(rings, more(i, n));
      rings[i] = geoPath(mode, KIND_RING);
    }
    return new Polygon(Geometry.<Coords>wrap(rings));
  }

  private Geometry body(int t, int depth) {
    hold(1);
    if (t == 0) {
      if (bit() == 0) return Point.empty();
      hold(1);
      position();
      double[] p = new double[stride];
      putPoint(p, 0);
      return new Point(p);
    }
    if (t == 6) {
      if (depth >= MAX_DEPTH) throw err(Code.TOO_DEEP);
      int n = bounded();
      Geometry[] members = new Geometry[Math.min(n, RESERVE_PARTS)];
      for (int i = 0; i < n; i++) {
        int mt = (int) read(3);
        if (mt == 7) throw err(Code.UNSUPPORTED_VERSION);
        if (i == members.length) members = Arrays.copyOf(members, more(i, n));
        members[i] = body(mt, depth + 1);
      }
      return new GeometryCollection(Geometry.<Geometry>wrap(members));
    }
    int mode = mode();
    long before = steps;
    Geometry g;
    switch (t) {
      case 1:
        g = new LineString(geoPath(mode, KIND_LINE));
        break;
      case 2:
        g = polygon(mode);
        break;
      case 3:
        g = new MultiPoint(geoPath(mode, KIND_POINTS));
        break;
      case 4: {
        int n = bounded();
        Coords[] lines = new Coords[parts(n)];
        for (int i = 0; i < n; i++) {
          if (i == lines.length) lines = Arrays.copyOf(lines, more(i, n));
          lines[i] = geoPath(mode, KIND_LINE);
        }
        g = new MultiLineString(Geometry.<Coords>wrap(lines));
        break;
      }
      default: {
        int n = bounded();
        Polygon[] polys = new Polygon[parts(n)];
        for (int i = 0; i < n; i++) {
          if (i == polys.length) polys = Arrays.copyOf(polys, more(i, n));
          polys[i] = polygon(mode);
        }
        g = new MultiPolygon(Geometry.<Polygon>wrap(polys));
      }
    }
    // A mode that predicted nothing must be 0 (SPEC.md section 4).
    if (mode != 0 && steps == before) throw err(Code.NON_CANONICAL);
    return g;
  }

  /** How many parts of a MultiLineString or MultiPolygon to size up front: all n when there's room for 32 bits each. */
  private int parts(int n) {
    return n > RESERVE_PARTS && 32L * n > end - pos ? RESERVE_PARTS : n;
  }

  /** The next length of a container array that is full at i of n parts: double, up to n. */
  private static int more(int i, int n) {
    return Math.min(2 * i, n);
  }

  /**
   * Decodes a string into a geometry, with positions in GeoJSON order:
   * longitude, latitude, then Z and M when the string has them. Each number
   * is the integer in the string divided by 10^precision, one correctly
   * rounded division, so the doubles are exactly what every other
   * implementation returns. The default {@link DecodeOptions} apply.
   *
   * @param s the string
   * @return the geometry
   * @throws GeotiniException with the code of the first rule the string breaks
   * @throws NullPointerException if s is null
   */
  public Geometry decode(String s) {
    return decode(s, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decode(String)} with options: a required check, and limits on
   * the length of the string and on what it holds.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return the geometry
   * @throws GeotiniException with the code of the first rule the string breaks
   * @throws NullPointerException if s is null
   */
  public Geometry decode(String s, DecodeOptions options) {
    if (s == null) throw new NullPointerException("s");
    // The lines of geometry() again, so that a string's decode is no call
    // deeper than it was before values.
    int t = header(s, null, 0, 0, false, options);
    stride = 2 + nx;
    latIdx = 1;
    lngIdx = 0;
    Geometry g = body(t, 0);
    finish();
    return g;
  }

  private Geometry geometry(String s, byte[] b, int off, int n, DecodeOptions options) {
    int t = header(s, b, off, n, false, options);
    stride = 2 + nx;
    latIdx = 1;
    lngIdx = 0;
    Geometry g = body(t, 0);
    finish();
    return g;
  }

  /** Decodes a LineString string, latitude first, and returns its flat values. */
  private double[] line(String s, byte[] b, int off, int n, DecodeOptions options) {
    header(s, b, off, n, true, options);
    stride = 2 + nx;
    latIdx = 0;
    lngIdx = 1;
    // The line is a geometry like any other, and counts as one.
    hold(1);
    int mode = mode();
    double[] flat = path(mode, KIND_LINE);
    if (mode != 0 && steps == 0) throw err(Code.NON_CANONICAL);
    finish();
    return flat == null ? new double[0] : flat;
  }

  /**
   * Decodes a LineString string into points in polyline order: latitude,
   * longitude, then Z and M when the string has them. Any other geometry type
   * is refused with {@code WRONG_TYPE}.
   *
   * @param s the string
   * @return one array per point
   * @throws GeotiniException with the code of the first rule the string breaks
   */
  public double[][] decodeLine(String s) {
    return decodeLine(s, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decodeLine(String)} with options.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return one array per point
   * @throws GeotiniException with the code of the first rule the string breaks
   */
  public double[][] decodeLine(String s, DecodeOptions options) {
    if (s == null) throw new NullPointerException("s");
    return points(line(s, null, 0, 0, options));
  }

  /** The flat values of a line as one array per point. */
  private double[][] points(double[] flat) {
    int st = stride;
    int n = flat.length / st;
    double[][] out = new double[n][];
    for (int i = 0; i < n; i++) {
      double[] p = new double[st];
      System.arraycopy(flat, i * st, p, 0, st);
      out[i] = p;
    }
    return out;
  }

  /**
   * {@link #decodeLine(String)} into one flat array, without an array per
   * point.
   *
   * @param s the string
   * @return the values, latitude first, and their dimension
   * @throws GeotiniException with the code of the first rule the string breaks
   */
  public FlatLine decodeLineFlat(String s) {
    return decodeLineFlat(s, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decodeLineFlat(String)} with options.
   *
   * @param s the string
   * @param options the options, or null for the defaults
   * @return the values, latitude first, and their dimension
   * @throws GeotiniException with the code of the first rule the string breaks
   */
  public FlatLine decodeLineFlat(String s, DecodeOptions options) {
    if (s == null) throw new NullPointerException("s");
    double[] flat = line(s, null, 0, 0, options);
    return new FlatLine(flat, stride);
  }

  // ------------------------------------------------------------------ binary values

  /**
   * Decodes a binary value (SPEC.md section 23) into a geometry, longitude
   * first: the geometry {@link #decode(String)} gives for its string. The
   * default {@link DecodeOptions} apply.
   *
   * @param b the value
   * @return the geometry
   * @throws GeotiniException with the code of the first rule the value breaks
   * @throws NullPointerException if b is null
   */
  public Geometry decodeBytes(byte[] b) {
    return decodeBytes(b, 0, b.length, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decodeBytes(byte[])} with options. {@link DecodeOptions#maxLength()}
   * counts bytes.
   *
   * @param b the value
   * @param options the options, or null for the defaults
   * @return the geometry
   * @throws GeotiniException with the code of the first rule the value breaks
   * @throws NullPointerException if b is null
   */
  public Geometry decodeBytes(byte[] b, DecodeOptions options) {
    return decodeBytes(b, 0, b.length, options);
  }

  /**
   * {@link #decodeBytes(byte[], DecodeOptions)} for the len bytes of b from off.
   *
   * @param b the array that holds the value
   * @param off where the value starts
   * @param len how many bytes it has
   * @param options the options, or null for the defaults
   * @return the geometry
   * @throws GeotiniException with the code of the first rule the value breaks
   * @throws IndexOutOfBoundsException if off and len aren't within b
   */
  public Geometry decodeBytes(byte[] b, int off, int len, DecodeOptions options) {
    checkRange(b, off, len);
    return geometry(null, b, off, len, options);
  }

  /**
   * {@link #decodeBytes(byte[], DecodeOptions)} for the bytes from the
   * buffer's position to its limit. The buffer's position, limit and mark
   * are left as they were.
   *
   * @param buf the value
   * @param options the options, or null for the defaults
   * @return the geometry
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public Geometry decodeBytes(ByteBuffer buf, DecodeOptions options) {
    byte[] b = array(buf, options);
    return geometry(null, b, start(buf, b), buf.remaining(), options);
  }

  /**
   * Decodes a binary LineString value into points in polyline order:
   * latitude, longitude, then Z and M when the value has them. Any other
   * type is refused with {@code WRONG_TYPE}.
   *
   * @param b the value
   * @return one array per point
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public double[][] decodeLineBytes(byte[] b) {
    return decodeLineBytes(b, 0, b.length, DecodeOptions.DEFAULT);
  }

  /**
   * {@link #decodeLineBytes(byte[])} with options.
   *
   * @param b the value
   * @param options the options, or null for the defaults
   * @return one array per point
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public double[][] decodeLineBytes(byte[] b, DecodeOptions options) {
    return decodeLineBytes(b, 0, b.length, options);
  }

  /**
   * {@link #decodeLineBytes(byte[], DecodeOptions)} for the len bytes of b from off.
   *
   * @param b the array that holds the value
   * @param off where the value starts
   * @param len how many bytes it has
   * @param options the options, or null for the defaults
   * @return one array per point
   * @throws GeotiniException with the code of the first rule the value breaks
   * @throws IndexOutOfBoundsException if off and len aren't within b
   */
  public double[][] decodeLineBytes(byte[] b, int off, int len, DecodeOptions options) {
    checkRange(b, off, len);
    return points(line(null, b, off, len, options));
  }

  /**
   * {@link #decodeLineBytes(byte[], DecodeOptions)} for the bytes from the
   * buffer's position to its limit, which are left as they were.
   *
   * @param buf the value
   * @param options the options, or null for the defaults
   * @return one array per point
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public double[][] decodeLineBytes(ByteBuffer buf, DecodeOptions options) {
    byte[] b = array(buf, options);
    return points(line(null, b, start(buf, b), buf.remaining(), options));
  }

  /**
   * {@link #decodeLineBytes(byte[], DecodeOptions)} into one flat array.
   *
   * @param b the value
   * @param options the options, or null for the defaults
   * @return the values, latitude first, and their dimension
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public FlatLine decodeLineFlatBytes(byte[] b, DecodeOptions options) {
    return decodeLineFlatBytes(b, 0, b.length, options);
  }

  /**
   * {@link #decodeLineFlatBytes(byte[], DecodeOptions)} for the len bytes of b from off.
   *
   * @param b the array that holds the value
   * @param off where the value starts
   * @param len how many bytes it has
   * @param options the options, or null for the defaults
   * @return the values, latitude first, and their dimension
   * @throws GeotiniException with the code of the first rule the value breaks
   * @throws IndexOutOfBoundsException if off and len aren't within b
   */
  public FlatLine decodeLineFlatBytes(byte[] b, int off, int len, DecodeOptions options) {
    checkRange(b, off, len);
    double[] flat = line(null, b, off, len, options);
    return new FlatLine(flat, stride);
  }

  /**
   * {@link #decodeLineFlatBytes(byte[], DecodeOptions)} for the bytes from
   * the buffer's position to its limit, which are left as they were.
   *
   * @param buf the value
   * @param options the options, or null for the defaults
   * @return the values, latitude first, and their dimension
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public FlatLine decodeLineFlatBytes(ByteBuffer buf, DecodeOptions options) {
    byte[] b = array(buf, options);
    double[] flat = line(null, b, start(buf, b), buf.remaining(), options);
    return new FlatLine(flat, stride);
  }

  /**
   * The value for a string (SPEC.md section 23.6). The string is decoded
   * with the options, so it's refused with the code {@link #decode} gives,
   * and its payload, the bits up to the end of the geometry, is written 8 to
   * a byte with the value's own check.
   *
   * @param s the string
   * @param options the options, or null for the defaults; maxLength counts the string's UTF-8 bytes
   * @return the value
   * @throws GeotiniException with the code of the first rule the string breaks
   */
  public byte[] toBytes(String s, DecodeOptions options) {
    decode(s, options);
    int n = (pos + 7) >>> 3;
    int tail = check == 2 ? 4 : check == 1 ? 2 : 0;
    byte[] out = new byte[n + tail];
    // Every bit after the payload is zero: the padding is, or the string was
    // refused, and the check was cleared from the words once verified.
    long[] wd = words;
    for (int i = 0; i < n; i++) out[i] = (byte) (wd[i >>> 3] >>> (56 - ((i & 7) << 3)));
    if (tail > 0) putCheckBytes(out, n, tail);
    return out;
  }

  /**
   * The string for a binary value (SPEC.md section 23.6): the value is
   * decoded with the options, so it's refused with the code
   * {@link #decodeBytes(byte[], DecodeOptions)} gives, and its payload is
   * written 6 bits to a character with the string's own check.
   *
   * @param b the array that holds the value
   * @param off where the value starts
   * @param len how many bytes it has
   * @param options the options, or null for the defaults; maxLength counts bytes
   * @return the string
   * @throws GeotiniException with the code of the first rule the value breaks
   * @throws IndexOutOfBoundsException if off and len aren't within b
   */
  public String fromBytes(byte[] b, int off, int len, DecodeOptions options) {
    decodeBytes(b, off, len, options);
    return payloadText();
  }

  /**
   * {@link #fromBytes(byte[], int, int, DecodeOptions)} for the bytes from
   * the buffer's position to its limit, which are left as they were.
   *
   * @param buf the value
   * @param options the options, or null for the defaults
   * @return the string
   * @throws GeotiniException with the code of the first rule the value breaks
   */
  public String fromBytes(ByteBuffer buf, DecodeOptions options) {
    decodeBytes(buf, options);
    return payloadText();
  }

  /** The payload of the value decoded last as a string, with the string's check. */
  private String payloadText() {
    int n = (pos + 5) / 6;
    int tail = check == 2 ? 6 : check == 1 ? 2 : 0;
    byte[] out = new byte[n + tail];
    byte[] al = ALPHA;
    long[] wd = words;
    for (int i = 0, p = 0; i < n; i++, p += 6) {
      int wi = p >>> 6;
      int sh = p & 63;
      long w = (wd[wi] << sh) | ((wd[wi + 1] >>> 1) >>> (63 - sh));
      out[i] = al[(int) (w >>> 58)];
    }
    if (tail > 0) putCheckChars(out, n, tail);
    return BitWriter.ascii(out);
  }

  private static void checkRange(byte[] b, int off, int len) {
    if (off < 0 || len < 0 || off > b.length - len) {
      throw new IndexOutOfBoundsException("off " + off + ", len " + len + ", length " + b.length);
    }
  }

  /**
   * The array that holds the bytes of buf: its own when it has one, or a
   * copy in this decoder's buffer. The limit is judged before anything is
   * copied.
   */
  private byte[] array(ByteBuffer buf, DecodeOptions o) {
    if (buf.hasArray()) return buf.array();
    int n = buf.remaining();
    long max = o == null ? DecodeOptions.DEFAULT_MAX_LENGTH : o.maxLength();
    if (n > max || n > MAX_BYTES) throw err(Code.LIMIT_EXCEEDED);
    if (copy.length < n) copy = new byte[Math.max(n, 64)];
    buf.duplicate().get(copy, 0, n);
    return copy;
  }

  /** Where the bytes of buf start in the array {@link #array} gave. */
  private static int start(ByteBuffer buf, byte[] b) {
    return buf.hasArray() ? buf.arrayOffset() + buf.position() : 0;
  }

  /** The settings of the string decoded last, for canonical(): precision, Z and M precisions, and check. */
  Options settings() {
    Options.Builder b = Options.builder().precision(prec).favor(Favor.SIZE)
        .checksum(check == 2 ? Checksum.FULL : check == 1 ? Checksum.SHORT : Checksum.NONE);
    if (nx > 0) b.zPrecision(xp[0]);
    if (nx > 1) b.mPrecision(xp[1]);
    return b.build();
  }

  /** Shrinks the internal buffer if a long string made it large. */
  void trim() {
    if (words.length > 1 << 16) words = new long[32];
    if (copy.length > 1 << 16) copy = new byte[0];
  }
}
