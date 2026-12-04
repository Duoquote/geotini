package io.github.duoquote.geotini;

/**
 * Constant tables and the 32-bit arithmetic of SPEC.md section 1.
 *
 * <p>Java's {@code int} is two's complement and wraps on overflow, exactly
 * like SPEC.md's {@code i32}: {@code a + b}, {@code a * b} and {@code a << n}
 * on ints are {@code i32(a + b)}, {@code mul32(a, b)} and {@code a << n}.
 * {@code >>} is the arithmetic shift and {@code >>>} the logical one. Unsigned
 * 32-bit values (zigzag codes, Rice values) live in the low 32 bits of a
 * {@code long}, so comparisons on them are never signed by accident.
 *
 * <p>No floating-point expression in this library calls {@code Math.fma}.
 * SPEC.md section 17 requires every product to be rounded to a double before
 * anything is added to it, and Java guarantees that for plain {@code *} and
 * {@code +}: since Java 17 every method is strict, and HotSpot has never
 * contracted a multiply and an add into one instruction on its own. A fused
 * multiply-add would turn 48.05 at precision 1 into 480 instead of 481.
 */
final class Tables {
  private Tables() {}

  static final String ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  static final byte[] ALPHA = new byte[64];
  /** Character value for ASCII characters, -1 for anything outside the alphabet. */
  static final byte[] B64 = new byte[128];

  static final int BLOCK = 16;
  static final int MAX_DEPTH = 32;
  static final int MAX_COUNT = 134217719;
  static final long LIMIT50 = 1L << 50;
  static final int KMAX_NARROW = 24;
  static final int KMAX_WIDE = 52;

  /** 10^p for p = 0 to 15. Every one is exact in a double. */
  static final double[] POW10 = {
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15
  };

  static final long[] POW10I = new long[16];

  /** The starting Rice parameter for each precision (SPEC.md section 4). */
  static final int[] KI = {0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36};

  /** 4096 * cos^2 at 5.625 degree steps (SPEC.md section 9.4). */
  static final int[] COS2 = {
    4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16
  };

  /** The reciprocal table of divSlope (SPEC.md section 9.2). */
  static final int[] INV = new int[512];

  /**
   * Where the short codes of a first position start, in whole degrees of
   * latitude and longitude, for precisions 0 to 7 (SPEC.md section 7).
   */
  private static final long[] SHORT_LAT = {-10, 29, -65, -15, 23, -65, -15, 19};
  private static final long[] SHORT_LNG = {-10, -5, -125, -10, -10, -140, -30, -10};

  /**
   * Rotated truncated binary parameters (SPEC.md section 7), for precisions 0
   * to 7, latitude then longitude: index {@code 2 * p + axis}.
   */
  static final long[] AN = new long[16];
  static final long[] AT = new long[16];
  static final long[] AOFF = new long[16];
  static final long[] AMAX = new long[16];
  static final int[] AB = new int[16];

  static final int[] CRC = new int[256];

  /** The 2, 2, 2, 3, 4 and 4 bits of each predictor mode, and their values. */
  static final int[] MODE_LEN = {2, 2, 2, 3, 4, 4};
  static final int[] MODE_VAL = {0, 1, 2, 6, 14, 15};

  static {
    for (int i = 0; i < 128; i++) B64[i] = -1;
    for (int i = 0; i < 64; i++) {
      char c = ALPHABET.charAt(i);
      ALPHA[i] = (byte) c;
      B64[c] = (byte) i;
    }
    long f = 1;
    for (int p = 0; p < 16; p++) {
      POW10I[p] = f;
      f *= 10;
    }
    for (int d = 1; d < 512; d++) INV[d] = (16777216 + d / 2) / d;
    for (int p = 0; p < 8; p++) {
      long s = POW10I[p];
      long offA = -SHORT_LAT[p] * s, offB = -SHORT_LNG[p] * s;
      for (int axis = 0; axis < 2; axis++) {
        long max = axis == 0 ? 90 * s : 180 * s;
        long n = 2 * max + 1;
        int b = 63 - Long.numberOfLeadingZeros(n);
        int i = 2 * p + axis;
        AN[i] = n;
        AT[i] = (1L << (b + 1)) - n;
        AOFF[i] = axis == 0 ? offA : offB;
        AMAX[i] = max;
        AB[i] = b;
      }
    }
    for (int i = 0; i < 256; i++) {
      int c = i;
      for (int b = 0; b < 8; b++) c = (c & 1) != 0 ? (c >>> 1) ^ 0x82F63B78 : c >>> 1;
      CRC[i] = c;
    }
  }

  /** CRC-32C of the characters of s from 0 to end, which are all ASCII. */
  static int crc32c(CharSequence s, int end) {
    int crc = -1;
    for (int i = 0; i < end; i++) crc = CRC[(crc ^ s.charAt(i)) & 0xFF] ^ (crc >>> 8);
    return ~crc;
  }

  static int crc32c(byte[] s, int end) {
    return crc32c(s, 0, end);
  }

  /** CRC-32C of len bytes of s from off. */
  static int crc32c(byte[] s, int off, int len) {
    int crc = -1;
    for (int i = off, e = off + len; i < e; i++) crc = CRC[(crc ^ s[i]) & 0xFF] ^ (crc >>> 8);
    return ~crc;
  }

  /**
   * Writes the check of a binary value after its first n bytes (SPEC.md
   * section 23.2): the CRC-32C of those bytes, most significant byte first,
   * all 4 bytes of it when tail is 4 and the high 2 when it's 2.
   */
  static void putCheckBytes(byte[] out, int n, int tail) {
    int c = crc32c(out, 0, n);
    out[n] = (byte) (c >>> 24);
    out[n + 1] = (byte) (c >>> 16);
    if (tail == 4) {
      out[n + 2] = (byte) (c >>> 8);
      out[n + 3] = (byte) c;
    }
  }

  /**
   * Writes the check of a string after its first n characters, held in out
   * as ASCII (SPEC.md section 12): the 12 high bits of the CRC-32C in 2
   * characters when tail is 2, or all 32 and 4 zero bits in 6.
   */
  static void putCheckChars(byte[] out, int n, int tail) {
    byte[] al = ALPHA;
    int c = crc32c(out, 0, n);
    out[n] = al[c >>> 26];
    out[n + 1] = al[(c >>> 20) & 63];
    if (tail == 6) {
      out[n + 2] = al[(c >>> 14) & 63];
      out[n + 3] = al[(c >>> 8) & 63];
      out[n + 4] = al[(c >>> 2) & 63];
      out[n + 5] = al[(c << 4) & 63];
    }
  }

  /** zig32, as an unsigned 32-bit value in a long. */
  static long zig32(int v) {
    return ((v << 1) ^ (v >> 31)) & 0xFFFFFFFFL;
  }

  /** unzig32 of an unsigned 32-bit value. */
  static int unzig32(long z) {
    return (int) (z >>> 1) ^ -(int) (z & 1);
  }

  static long unzig64(long z) {
    return (z >>> 1) ^ -(z & 1);
  }

  static long zig64(long v) {
    return v < 0 ? -2 * v - 1 : 2 * v;
  }

  /** |v| without wrapping: |-2^31| is 2^31. */
  static long abs32(int v) {
    return Math.abs((long) v);
  }

  /** div32: truncating division, 0 for b = 0. Java's MIN_VALUE / -1 is MIN_VALUE, as i32 wants. */
  static int div32(int a, int b) {
    return b == 0 ? 0 : a / b;
  }

  /** divSlope (SPEC.md section 9.2). */
  static int divSlope(int a, int b) {
    if (b == 0) return 0;
    long ad = abs32(b);
    if (ad < 512) {
      int q = (a * INV[(int) ad]) >> 12;
      return b < 0 ? -q : q;
    }
    return div32(a << 12, b);
  }

  /**
   * The ortho scale c2 of SPEC.md section 9.4 for a path that starts at the
   * integer latitude lat0: 4096 when lat0 is beyond 90 degrees (the path is
   * taken as planar), and otherwise from u = floor(|lat0| * 256 / (90 *
   * 10^p)), an exact quotient in 64 bits. lat0 is the exact integer, past 32
   * bits in a wide string.
   */
  static int cos2Spec(long lat0, int prec) {
    long a = Math.abs(lat0), d = 90 * POW10I[prec];
    if (a > d) return 4096;
    // a <= 90 * 10^15 here, so a * 256 is far below 2^63.
    long u = a * 256 / d;
    int i = (int) (u >> 4);
    if (i >= 16) return 16;
    int rem = (int) (u & 15);
    return (COS2[i] * (16 - rem) + COS2[i + 1] * rem + 8) >> 4;
  }

  /** bitlen of an unsigned 32-bit value. */
  static int clz32(long x) {
    return Integer.numberOfLeadingZeros((int) x);
  }

  static int bitLen(long x) {
    return 64 - Long.numberOfLeadingZeros(x);
  }

  /** JavaScript's ToInt32: truncate, then wrap modulo 2^32. NaN and infinities give 0. */
  static int jsToInt32(double f) {
    // Inside the int range Java's cast truncates toward zero, as ToInt32 does,
    // and a NaN casts to 0. The estimates call this once or more per point.
    if (f > -2147483649.0 && f < 2147483648.0) return (int) f;
    if (Double.isNaN(f) || Double.isInfinite(f)) return 0;
    double t = f < 0 ? Math.ceil(f) : Math.floor(f);
    if (Math.abs(t) < 0x1p62) return (int) (long) t;
    return (int) (long) (t % 4294967296.0);
  }

  /**
   * Rounds half away from zero, exactly: 0.49999999999999994 gives 0, where
   * {@code Math.floor(x + 0.5)} would give 1. {@code Math.round} rounds half
   * up, so it would round -2.5 to -2.
   */
  static double roundHalfAway(double v) {
    double a = Math.abs(v);
    double r = Math.floor(a);
    if (a - r >= 0.5) r += 1;
    return v < 0 ? -r : r;
  }
}
