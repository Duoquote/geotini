package io.github.duoquote.geotini;

import io.github.duoquote.geotini.GeotiniException.Code;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * A small strict JSON reader (RFC 8259): objects become LinkedHashMaps,
 * arrays ArrayLists, numbers Doubles (parsed to the nearest double), and
 * strings, booleans and null what you'd expect. Nesting is limited to 1,000
 * levels so hostile input can't overflow the stack. Errors are
 * {@code INVALID_GEOJSON}.
 */
final class Json {
  private static final int MAX_DEPTH = 1000;

  private final String s;
  private int i;

  private Json(String s) {
    this.s = s;
  }

  static Object parse(String s) {
    if (s == null) throw new GeotiniException(Code.INVALID_GEOJSON, "null text");
    Json p = new Json(s);
    p.ws();
    Object v = p.value(0);
    p.ws();
    if (p.i != s.length()) throw p.error("unexpected text after the value");
    return v;
  }

  private GeotiniException error(String what) {
    return new GeotiniException(Code.INVALID_GEOJSON, what + " at offset " + i);
  }

  private void ws() {
    while (i < s.length()) {
      char c = s.charAt(i);
      if (c != ' ' && c != '\t' && c != '\n' && c != '\r') break;
      i++;
    }
  }

  private Object value(int depth) {
    if (depth > MAX_DEPTH) throw error("nested too deep");
    if (i >= s.length()) throw error("unexpected end");
    char c = s.charAt(i);
    switch (c) {
      case '{':
        return object(depth);
      case '[':
        return array(depth);
      case '"':
        return string();
      case 't':
        return literal("true", Boolean.TRUE);
      case 'f':
        return literal("false", Boolean.FALSE);
      case 'n':
        return literal("null", null);
      default:
        if (c == '-' || (c >= '0' && c <= '9')) return number();
        throw error("unexpected character");
    }
  }

  private Object literal(String word, Object v) {
    if (!s.startsWith(word, i)) throw error("unexpected character");
    i += word.length();
    return v;
  }

  private Map<String, Object> object(int depth) {
    Map<String, Object> m = new LinkedHashMap<>();
    i++;
    ws();
    if (i < s.length() && s.charAt(i) == '}') {
      i++;
      return m;
    }
    while (true) {
      ws();
      if (i >= s.length() || s.charAt(i) != '"') throw error("expected a member name");
      String k = string();
      ws();
      if (i >= s.length() || s.charAt(i) != ':') throw error("expected ':'");
      i++;
      ws();
      m.put(k, value(depth + 1));
      ws();
      if (i >= s.length()) throw error("unexpected end");
      char c = s.charAt(i++);
      if (c == '}') return m;
      if (c != ',') throw error("expected ',' or '}'");
    }
  }

  private List<Object> array(int depth) {
    List<Object> a = new ArrayList<>();
    i++;
    ws();
    if (i < s.length() && s.charAt(i) == ']') {
      i++;
      return a;
    }
    while (true) {
      ws();
      a.add(value(depth + 1));
      ws();
      if (i >= s.length()) throw error("unexpected end");
      char c = s.charAt(i++);
      if (c == ']') return a;
      if (c != ',') throw error("expected ',' or ']'");
    }
  }

  private String string() {
    i++;
    StringBuilder sb = null;
    int start = i;
    while (true) {
      if (i >= s.length()) throw error("unterminated string");
      char c = s.charAt(i);
      if (c == '"') {
        String out = sb == null ? s.substring(start, i) : sb.append(s, start, i).toString();
        i++;
        return out;
      }
      if (c < 0x20) throw error("control character in a string");
      if (c == '\\') {
        if (sb == null) sb = new StringBuilder();
        sb.append(s, start, i);
        if (i + 1 >= s.length()) throw error("unterminated string");
        char e = s.charAt(i + 1);
        i += 2;
        switch (e) {
          case '"':
          case '\\':
          case '/':
            sb.append(e);
            break;
          case 'b':
            sb.append('\b');
            break;
          case 'f':
            sb.append('\f');
            break;
          case 'n':
            sb.append('\n');
            break;
          case 'r':
            sb.append('\r');
            break;
          case 't':
            sb.append('\t');
            break;
          case 'u':
            if (i + 4 > s.length()) throw error("bad escape");
            int v = 0;
            for (int k = 0; k < 4; k++) {
              int d = Character.digit(s.charAt(i + k), 16);
              if (d < 0) throw error("bad escape");
              v = v * 16 + d;
            }
            sb.append((char) v);
            i += 4;
            break;
          default:
            throw error("bad escape");
        }
        start = i;
        continue;
      }
      i++;
    }
  }

  private Double number() {
    int start = i;
    if (s.charAt(i) == '-') i++;
    if (i >= s.length()) throw error("bad number");
    char c = s.charAt(i);
    if (c == '0') {
      i++;
    } else if (c >= '1' && c <= '9') {
      while (i < s.length() && isDigit(s.charAt(i))) i++;
    } else {
      throw error("bad number");
    }
    if (i < s.length() && s.charAt(i) == '.') {
      i++;
      int d = i;
      while (i < s.length() && isDigit(s.charAt(i))) i++;
      if (i == d) throw error("bad number");
    }
    if (i < s.length() && (s.charAt(i) == 'e' || s.charAt(i) == 'E')) {
      i++;
      if (i < s.length() && (s.charAt(i) == '+' || s.charAt(i) == '-')) i++;
      int d = i;
      while (i < s.length() && isDigit(s.charAt(i))) i++;
      if (i == d) throw error("bad number");
    }
    // Double.parseDouble rounds to the nearest double, as JSON.parse does.
    return Double.valueOf(s.substring(start, i));
  }

  private static boolean isDigit(char c) {
    return c >= '0' && c <= '9';
  }
}
