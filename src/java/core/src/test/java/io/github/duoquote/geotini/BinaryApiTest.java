package io.github.duoquote.geotini;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotSame;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.nio.ByteBuffer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.function.Executable;

/** The binary form's API (SPEC.md section 23): SPEC.md's own values, arrays, offsets and buffers, limits and errors. */
class BinaryApiTest {
  private static Code code(Executable e) {
    return assertThrows(GeotiniException.class, e).code();
  }

  private static String hex(byte[] b) {
    return TestUtil.hex(b);
  }

  private static byte[] unhex(String h) {
    return TestUtil.unhex(h.replace(" ", ""));
  }

  /** SPEC.md section 23.9: the strings of section 21 and their values. */
  @Test
  void conformanceValues() {
    String[][] cases = {
      {"A", "00"},
      {"Cxl1A1Z-A", "0b 19 75 03 56 7e 00"},
      {"D2QXD4XuAA", "0f 64 17 0f 85 ee 00"},
      {"wvwfrf5qsDv8", "c2 fc 1f ad fe 6a b0 3b fc"},
      {"DZqSC6hPP", "0d 9a 92 0b a8 4f 3c"},
      {"HAZGCClk6a", "1c 06 46 08 29 64 e9 a0"},
      {"4EBt5mwg", "e0 40 6d e6 6c 20"},
      {"4LBbvrwgDd9eEA", "e0 b0 5b be bc 20 0d df 5e 10 00"},
      {"4MQLAZGCClk6aKrI", "e0 c4 0b 01 91 82 0a 59 3a 68 aa c8"},
      {"4MFgMjBBSydNAh6svhg", "e0 c1 60 32 30 41 4b 27 4d 00 80 3f 65 f9"},
      {"4MDgMjBBSydNArK", "e0 c0 e0 32 30 41 4b 27 4d 00 40 00"},
      {"IQ", "21 00"},
      {"ISzHfA1yYg", "21 2c c7 7c 0d 72 62 00"},
      {"IyzHfA1yYg", "23 2c c7 7c 0d 72 62 00"},
      {"IUxl1A1Z-Aeg", "21 4c 65 d4 0d 59 f8 07 a0"},
      {"4lAse_qGNkbvrwmTAACAAKJHC", "e2 50 2c 7b fa 86 36 46 ef af 09 93 00 00 80 00 a2 47 08"},
      {"QQ", "41 00"},
      {"TcscPQarw4FggA4", "4d cb 1c 3d 06 ab c3 81 60 80 0e 00"},
      {"5Khq2MuoGrPwABFoAAIagMNQA", "e4 a8 6a d8 cb a8 1a b3 f0 00 11 68 00 02 1a 80 c3 50 00"},
      {"kUljLqBqz8AmHg", "91 49 63 2e a0 6a cf c0 26 1e"},
      {"pA", "a4 00"},
      {"pQsx3wNcmICKAElhqAhqA", "a5 0b 31 df 03 5c 98 80 8a 00 49 61 a8 08 6a 00"},
    };
    for (String[] c : cases) {
      byte[] v = unhex(c[1]);
      assertEquals(hex(v), hex(Geotini.toBytes(c[0])), c[0]);
      assertEquals(c[0], Geotini.fromBytes(v), c[1]);
      assertEquals(Geotini.decode(c[0]).toString(), Geotini.decodeBytes(v).toString(), c[1]);
    }
    // Section 20's worked examples.
    assertEquals("0d9a920ba84f3c", hex(Geotini.encodeBytes(Point.of(13.40495, 52.52001))));
    assertEquals("2573bdb601e36600093adb0249ef8a260140a380",
        hex(Geotini.encodeLineBytes(new double[][] {{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}})));
  }

  /** SPEC.md section 23.9: some values a decoder refuses. */
  @Test
  void refusedValues() {
    String[][] cases = {
      {"", "TRUNCATED"},
      {"01", "TRAILING_DATA"},
      {"00 00", "TRAILING_DATA"},
      {"0d 9a 92 0b a8 4f 3c 00", "TRAILING_DATA"},
      {"0d 9a 92 0b a8 4f 3d", "TRAILING_DATA"},
      {"0d 9a 92 0b a8 4f", "TRUNCATED"},
      {"e0 00", "TRUNCATED"},
      {"e0 00 80", "TRUNCATED"},
      {"e0 c1 60 32 30 41 4b 27 4d 00 80 3f 65 f8", "CHECKSUM"},
      {"e0 c0 e0 32 30 41 4b 27 4d 00 40", "CHECKSUM"},
      {"44 5a 71 53 43 36 68 50 50", "TRUNCATED"},
      {"01 01 00 00 00 00 00 00 00 00 00 f0 3f 00 00 00 00 00 00 00 40", "TRAILING_DATA"},
    };
    for (String[] c : cases) {
      byte[] v = unhex(c[0]);
      assertEquals(c[1], code(() -> Geotini.decodeBytes(v)).name(), c[0]);
      assertEquals(c[1], code(() -> Geotini.fromBytes(v)).name(), c[0]);
      assertEquals(c[1], code(() -> Geotini.canonicalBytes(v)).name(), c[0]);
    }
    DecodeOptions need = DecodeOptions.builder().requireChecksum(true).build();
    assertEquals(Code.CHECKSUM, code(() -> Geotini.decodeBytes(unhex("00"), need)));
    // A string's characters aren't its value, and a value's bytes aren't its string.
    assertEquals(Code.BAD_CHARACTER, code(() -> Geotini.decode(new String(unhex("0d 9a 92 0b a8 4f 3c"), "ISO-8859-1"))));
    assertEquals(Code.WRONG_TYPE, code(() -> Geotini.decodeLineBytes(unhex("00"))));
  }

  @Test
  void limitsCountTheFormThatIsRead() {
    byte[] v = unhex("2573bdb601e36600093adb0249ef8a260140a380");
    String s = "JXO9tgHjZgAJOtsCSe-KJgFAo4";
    DecodeOptions twenty = DecodeOptions.builder().maxLength(20).build();
    DecodeOptions nineteen = DecodeOptions.builder().maxLength(19).build();
    assertEquals(3, Geotini.decodeLineBytes(v, twenty).length);
    assertEquals(s, Geotini.fromBytes(v, twenty));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decodeBytes(v, nineteen)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.fromBytes(v, nineteen)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.canonicalBytes(v, nineteen)));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decodeBytes(directOf(v), nineteen)));
    assertEquals(3, Geotini.decodeLineBytes(directOf(v), twenty).length);
    // toBytes reads a string: its limit counts characters.
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.toBytes(s, DecodeOptions.builder().maxLength(25).build())));
    assertEquals(hex(v), hex(Geotini.toBytes(s, DecodeOptions.builder().maxLength(26).maxPositions(5).build())));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.toBytes(s, DecodeOptions.builder().maxPositions(4).build())));
    // The empty value is TRUNCATED at any limit, and a limit of 0 refuses everything else.
    assertEquals(Code.TRUNCATED, code(() -> Geotini.decodeBytes(new byte[0], DecodeOptions.builder().maxLength(0).build())));
    assertEquals(Code.LIMIT_EXCEEDED, code(() -> Geotini.decodeBytes(new byte[1], DecodeOptions.builder().maxLength(0).build())));
  }

  private static ByteBuffer directOf(byte[] v) {
    ByteBuffer b = ByteBuffer.allocateDirect(v.length);
    b.put(v);
    b.flip();
    return b;
  }

  @Test
  void offsetsAndBuffers() {
    byte[] v = unhex("2573bdb601e36600093adb0249ef8a260140a380");
    byte[] big = new byte[v.length + 10];
    java.util.Arrays.fill(big, (byte) 0xFF);
    System.arraycopy(v, 0, big, 4, v.length);
    String want = java.util.Arrays.deepToString(Geotini.decodeLineBytes(v));
    assertEquals(want, java.util.Arrays.deepToString(Geotini.decodeLineBytes(big, 4, v.length, null)));
    assertEquals(Code.TRAILING_DATA, code(() -> Geotini.decodeLineBytes(big, 4, v.length + 1, null)));
    assertEquals(Code.TRUNCATED, code(() -> Geotini.decodeLineBytes(big, 4, v.length - 1, null)));
    assertThrows(IndexOutOfBoundsException.class, () -> Geotini.decodeBytes(big, 11, v.length, null));
    assertThrows(IndexOutOfBoundsException.class, () -> Geotini.decodeBytes(big, -1, 2, null));
    assertThrows(IndexOutOfBoundsException.class, () -> Geotini.fromBytes(big, 0, -1, null));
    assertThrows(NullPointerException.class, () -> Geotini.decodeBytes((byte[]) null));
    assertThrows(NullPointerException.class, () -> Geotini.toBytes(null));
    assertThrows(NullPointerException.class, () -> Geotini.decode(null));

    // Heap, sliced, read-only and direct buffers: the bytes from position to
    // limit, and the position, limit and mark don't move.
    ByteBuffer heap = ByteBuffer.wrap(big);
    heap.position(4);
    heap.limit(4 + v.length);
    heap.mark();
    ByteBuffer[] buffers = {heap, heap.slice(), heap.asReadOnlyBuffer(), direct(big, 4, v.length)};
    for (ByteBuffer b : buffers) {
      int p = b.position(), l = b.limit();
      assertEquals(want, java.util.Arrays.deepToString(Geotini.decodeLineBytes(b, null)), b.toString());
      assertEquals("JXO9tgHjZgAJOtsCSe-KJgFAo4", Geotini.fromBytes(b, null));
      assertEquals(hex(v), hex(Geotini.canonicalBytes(b, null, null)));
      assertEquals(want, java.util.Arrays.deepToString(Geotini.decodeLineFlatBytes(b, null).toArray()));
      assertEquals(p, b.position());
      assertEquals(l, b.limit());
    }
    heap.reset();
    assertEquals(4, heap.position());
  }

  private static ByteBuffer direct(byte[] big, int off, int len) {
    ByteBuffer b = ByteBuffer.allocateDirect(big.length);
    b.put(big);
    b.position(off);
    b.limit(off + len);
    return b;
  }

  /** Every call returns a new array, and nothing the caller does to one changes another. */
  @Test
  void freshArrays() {
    Geometry g = LineString.of(new double[][] {{1, 2}, {3, 4}});
    byte[] a = Geotini.encodeBytes(g);
    byte[] b = Geotini.encodeBytes(g);
    assertNotSame(a, b);
    assertEquals(hex(a), hex(b));
    a[0] = 0;
    assertEquals(hex(b), hex(Geotini.encodeBytes(g)));
    byte[] c = Geotini.canonicalBytes(b);
    assertNotSame(b, c);
    // A decoder holds no reference to a value: decoding another one, or a
    // string, between two calls doesn't change what the first gives.
    Decoder d = new Decoder();
    byte[] v = Geotini.encodeBytes(g);
    String first = d.decodeBytes(v).toString();
    d.decode("A");
    v[1] ^= 1;
    d.decodeBytes(unhex("00"));
    v[1] ^= 1;
    assertEquals(first, d.decodeBytes(v).toString());
  }

  @Test
  void canonicalBytesAtATarget() {
    byte[] v = Geotini.encodeBytes(Point.of(13.404954, 52.520008), Options.builder().precision(6).build());
    Options to = Options.builder().precision(5).checksum(Checksum.SHORT).build();
    assertEquals(hex(Geotini.toBytes(Geotini.canonical(Geotini.fromBytes(v), to))), hex(Geotini.canonicalBytes(v, to)));
    byte[] c = Geotini.canonicalBytes(v, to);
    assertEquals(c.length, Geotini.encodeBytes(Point.of(13.40495, 52.52001), to).length);
    assertThrows(IllegalArgumentException.class, () -> Geotini.canonicalBytes(v, Options.builder().favor(Favor.SPEED).build()));
    // The target is judged before the value: a wrong one is the caller's error whatever the value is.
    assertThrows(IllegalArgumentException.class, () -> Geotini.canonicalBytes(new byte[0], Options.builder().favor(Favor.SPEED).build()));
  }

  /** Every encoder writes for a value the bits it writes for the string, with each kind of check. */
  @Test
  void encodersWriteTheBitsOfTheString() {
    Gen g = new Gen(11);
    for (int i = 0; i < 3000; i++) {
      Options o = g.options();
      Geometry geo = g.geometry(o.precision(), g.dim(), 0);
      String s;
      try {
        s = Geotini.encode(geo, o);
      } catch (GeotiniException e) {
        continue;
      }
      byte[] v = Geotini.encodeBytes(geo, o);
      assertEquals(hex(Geotini.toBytes(s, DecodeOptions.builder().maxPositions(DecodeOptions.NO_LIMIT).build())), hex(v), s);
      assertEquals(s, Geotini.fromBytes(v, DecodeOptions.builder().maxPositions(DecodeOptions.NO_LIMIT).build()), s);
      int tail = o.checksum() == Checksum.FULL ? 4 : o.checksum() == Checksum.SHORT ? 2 : 0;
      int charTail = o.checksum() == Checksum.FULL ? 6 : o.checksum() == Checksum.SHORT ? 2 : 0;
      // ceil(B / 8) bytes and ceil(B / 6) characters before the check.
      // The payload has B bits: ceil(B / 6) characters and ceil(B / 8) bytes before the check.
      int nc = s.length() - charTail, nb = v.length - tail;
      assertTrue(nb >= (6 * nc - 5 + 7) / 8 && nb <= (6 * nc + 7) / 8, s + ": " + nc + " characters, " + nb + " bytes");
      assertTrue(v.length <= s.length(), s);
    }
  }
}
