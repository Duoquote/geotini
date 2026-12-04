package io.github.duoquote.geotini;

import static io.github.duoquote.geotini.Tables.*;

/** Collects bits, most significant first, and turns them into base64url text. */
final class BitWriter {
  byte[] buf = new byte[256];
  int len;
  /** Bits waiting to be written; the low n of them are the pending ones. */
  long acc;
  /** Pending bits in acc, fewer than 32. */
  int n;

  void reset() {
    len = 0;
    acc = 0;
    n = 0;
  }

  private void flush32() {
    n -= 32;
    if (len + 4 > buf.length) buf = java.util.Arrays.copyOf(buf, buf.length * 2);
    int w = (int) (acc >>> n);
    buf[len] = (byte) (w >>> 24);
    buf[len + 1] = (byte) (w >>> 16);
    buf[len + 2] = (byte) (w >>> 8);
    buf[len + 3] = (byte) w;
    len += 4;
  }

  /** Writes the low c bits of v, c from 0 to 32. */
  void put(int c, long v) {
    acc =(acc << c) | (v & ((1L << c) - 1));
    n += c;
    if (n >= 32) flush32();
  }

  /** Writes the low c bits of v, c from 0 to 64. */
  void putBig(int c, long v) {
    if (c > 32) {
      put(c - 32, v >>> 32);
      c = 32;
    }
    put(c, v);
  }

  /** c zero bits and a one bit. */
  void putUnary(int c) {
    for (; c >= 32; c -= 32) put(32, 0);
    put(c + 1, 1);
  }

  /** An Exp-Golomb count of order 3 (SPEC.md section 5). False if it's too large. */
  boolean putCount(int c) {
    if (c > MAX_COUNT || c < 0) return false;
    long v = c + 8;
    int z = bitLen(v) - 4;
    putBig(2 * z + 4, v);
    return true;
  }

  /**
   * A Rice parameter k after prev (SPEC.md section 8.1). The long form
   * writes -1 and -2 as kMax + 1 and kMax + 2: 25 and 26 in 5 bits, 53 and 54
   * in 6.
   */
  void putParam(int k, int prev, int width) {
    int dz = k < prev ? 2 * (prev - k) - 1 : 2 * (k - prev);
    if (dz < 8) put(dz + 1, 1);
    else put(8 + width, k >= 0 ? k : (width == 6 ? KMAX_WIDE : KMAX_NARROW) - k);
  }

  /** The check field of an extended header (SPEC.md section 3): 01 short, 10 full. */
  static int checkBits(Checksum c) {
    return c == Checksum.FULL ? 2 : c == Checksum.SHORT ? 1 : 0;
  }

  void putMode(int m) {
    put(MODE_LEN[m], MODE_VAL[m]);
  }

  /** The shortest header for a type, precision and options (SPEC.md section 3). Starts the string. */
  void putHeader(int typ, int prec, int o, int zp, boolean zpred, int mp, boolean mpred) {
    reset();
    if (o == 0 && (prec == 5 || prec == 6)) {
      int p6 = prec - 5;
      switch (typ) {
        case 0:
        case 1:
        case 2:
          put(4, (typ << 1) | p6);
          break;
        case 5:
          put(4, 6 | p6);
          break;
        case 3:
          put(5, 16 | p6);
          break;
        case 4:
          put(5, 18 | p6);
          break;
        default:
          put(5, 20 | p6);
      }
    } else if (o == 0 && prec == 7) {
      switch (typ) {
        case 1:
        case 2:
          put(5, 21 + typ);
          break;
        case 0:
          put(6, 48);
          break;
        case 3:
          put(6, 49);
          break;
        case 4:
          put(6, 50);
          break;
        case 5:
          put(6, 51);
          break;
        default:
          put(6, 52);
      }
    } else {
      put(17, (14L << 13) | ((long) typ << 10) | ((long) prec << 6) | o);
      if ((o & 8) != 0) put(5, (zp << 1) | (zpred ? 1 : 0));
      if ((o & 4) != 0) put(5, (mp << 1) | (mpred ? 1 : 0));
    }
  }

  /** The first position of an ordinary string (SPEC.md section 7). */
  void putAnchor(long lat, long lng, int prec) {
    for (int axis = 0; axis < 2; axis++) {
      int a = 2 * prec + axis;
      long u = (axis == 0 ? lat : lng) + AOFF[a];
      if (u < 0) u += AN[a];
      if (u >= AN[a]) u -= AN[a];
      if (u < AT[a]) put(AB[a], u);
      else put(AB[a] + 1, u + AT[a]);
    }
  }

  /** A 6-bit length and the value (SPEC.md section 10). */
  void putSized(long z) {
    int c = bitLen(z);
    put(6, c);
    putBig(c, z);
  }

  /** The class of a Rice-T6 quotient (SPEC.md section 8.4). */
  private static int t6Class(long q) {
    if (q < 6) return (int) q;
    return bitLen(q - 2) - 1 + 4;
  }

  /** Writes the extra part of a quotient of class 6 or more. */
  private void putExtra(long q) {
    if (q < 6) return;
    long v = q - 2;
    int e = bitLen(v) - 1;
    putBig(e, v - (1L << e));
  }

  /** A Rice-T6 pair. */
  void putPair(long z1, long z2, int ka, int kb) {
    long q1 = z1 >>> ka;
    long q2 = z2 >>> kb;
    if (q1 < 6 && q2 < 6) {
      int c = (int) (q1 + q2) + 2 + ka + kb;
      if (c <= 56) {
        long v = (((1L << (q2 + 1)) | 1) << (ka + kb)) | ((z1 & ((1L << ka) - 1)) << kb) | (z2 & ((1L << kb) - 1));
        putBig(c, v);
        return;
      }
    }
    putUnary(t6Class(q1));
    putUnary(t6Class(q2));
    putBig(ka, z1);
    putBig(kb, z2);
    putExtra(q1);
    putExtra(q2);
  }

  /** One Rice-T6 value. */
  void putSingle(long z, int k) {
    long q = z >>> k;
    putUnary(t6Class(q));
    putBig(k, z);
    putExtra(q);
  }

  /**
   * The bits as base64url text, zero-padded, then the check of SPEC.md
   * section 12 when one is asked for: the 12 high bits of the CRC-32C in 2
   * characters, or all 32 and 4 zero bits in 6.
   */
  String text(Checksum check) {
    boolean checksum = check != Checksum.NONE;
    int tail = check == Checksum.FULL ? 6 : check == Checksum.SHORT ? 2 : 0;
    int total = len * 8 + n;
    int chars = (total + 5) / 6;
    if (len + 8 > buf.length) buf = java.util.Arrays.copyOf(buf, buf.length + 16);
    int bl = len;
    if (n > 0) {
      int x = (int) (acc << (32 - n));
      for (int i = 0; i < n; i += 8) {
        buf[bl++] = (byte) (x >>> 24);
        x <<= 8;
      }
    }
    buf[bl] = 0;
    buf[bl + 1] = 0;
    buf[bl + 2] = 0;
    byte[] out = new byte[chars + tail];
    byte[] b = buf;
    byte[] al = ALPHA;
    int o = 0;
    for (int j = 0; o < chars; j += 3) {
      int v = (b[j] & 0xFF) << 16 | (b[j + 1] & 0xFF) << 8 | (b[j + 2] & 0xFF);
      out[o++] = al[v >>> 18];
      if (o < chars) out[o++] = al[(v >>> 12) & 63];
      if (o < chars) out[o++] = al[(v >>> 6) & 63];
      if (o < chars) out[o++] = al[v & 63];
    }
    if (checksum) putCheckChars(out, chars, tail);
    return ascii(out);
  }

  /**
   * The bits as a binary value (SPEC.md section 23.5): 8 to a byte, the last
   * byte filled with zero bits, then the check of section 23.2 when one is
   * asked for, the 16 high bits of the CRC-32C or all 32.
   */
  byte[] bytes(Checksum check) {
    int tail = check == Checksum.FULL ? 4 : check == Checksum.SHORT ? 2 : 0;
    int nb = len + ((n + 7) >> 3);
    byte[] out = new byte[nb + tail];
    System.arraycopy(buf, 0, out, 0, len);
    if (n > 0) {
      int x = (int) (acc << (32 - n));
      for (int i = len; i < nb; i++) {
        out[i] = (byte) (x >>> 24);
        x <<= 8;
      }
    }
    if (tail > 0) putCheckBytes(out, nb, tail);
    return out;
  }

  @SuppressWarnings("deprecation")
  static String ascii(byte[] b) {
    // The deprecated constructor copies ASCII bytes straight into the string,
    // without a charset decoder.
    return new String(b, 0, 0, b.length);
  }
}
