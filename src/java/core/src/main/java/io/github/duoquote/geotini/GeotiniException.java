package io.github.duoquote.geotini;

/**
 * Thrown when a string is refused by a decoder, or when an input can't be
 * encoded.
 *
 * <p>Decoding refusals carry one of the stable codes of SPEC.md section 14
 * ({@link Code#isSpecCode()} is true for them). Every implementation of the
 * format, in any language, refuses a given string with the same code, given
 * the same decoder options. The other codes are this library's own, for input
 * the format can't hold.
 *
 * <p>Decoding never throws anything else, whatever the string. Options that
 * aren't one of their values are the caller's error: they throw
 * {@link IllegalArgumentException} when they're made.
 */
public final class GeotiniException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  /** Why a string was refused, or why an input couldn't be encoded. */
  public enum Code {
    /**
     * The string is empty, a read goes past its end (or into the check), a
     * string with a check is too short to hold it, or a count is larger than
     * the rest of the string can hold (the bounds rule, SPEC.md section 15).
     */
    TRUNCATED(true, "the string ends too soon"),
    /** A character outside the base64url alphabet. Checked before any bit is read. */
    BAD_CHARACTER(true, "a character is outside the base64url alphabet"),
    /**
     * Something reserved for a later version of the format: a reserved
     * header, type 7, the check field {@code 11}, or {@code hasM} without
     * {@code hasZ}.
     */
    UNSUPPORTED_VERSION(true, "the string is from a later version of the format"),
    /** A precision above 7 without {@code wide}. */
    BAD_HEADER(true, "the header is inconsistent"),
    /**
     * A second spelling of something that has one: a longer form where the
     * format requires the shortest, an option the string doesn't use, or an
     * open path that ends on its first point.
     */
    NON_CANONICAL(true, "the string spells its geometry in a second way"),
    /**
     * The check doesn't match, the full check's 4 padding bits aren't 0, or
     * the caller required a check and the string has none.
     */
    CHECKSUM(true, "the check does not match"),
    /**
     * A count with more than 23 leading zeros. The encoder uses it too, for
     * more than 134,217,719 points in a path or parts in a geometry.
     */
    COUNT_TOO_LARGE(true, "a count is too large for the format"),
    /** A value outside its range. */
    OUT_OF_RANGE(true, "a value is out of range"),
    /** A closed path with no points. */
    EMPTY_CLOSED_PATH(true, "a closed path has no points"),
    /**
     * Geometry collections nested more than 32 deep, in a string or in an
     * input to the encoder.
     */
    TOO_DEEP(true, "geometry collections are nested more than 32 deep"),
    /**
     * Six or more bits left after the geometry (eight or more in a binary
     * value), or a 1 bit in the padding.
     */
    TRAILING_DATA(true, "there is data after the geometry"),
    /** A line was asked for and the string holds another geometry type. */
    WRONG_TYPE(true, "the string is not a LineString"),
    /**
     * The string is longer than {@link DecodeOptions#maxLength()} allows, or
     * holds more than {@link DecodeOptions#maxPositions()}. This says nothing
     * about the string, which may be valid: with other limits it may decode.
     * A string of more than 357,913,920 characters, or a binary value of
     * more than 268,435,440 bytes, gets it whatever the limits, because this
     * decoder keeps bit positions in an {@code int}.
     */
    LIMIT_EXCEEDED(true, "the string is longer, or holds more, than this decoder was told to take"),

    /** Encoding: a coordinate that isn't a finite number. */
    INVALID_COORDINATE(false, "a coordinate is not a finite number"),
    /** Encoding: a coordinate whose rounded integer is outside plus or minus 2^50. */
    COORDINATE_TOO_LARGE(false, "a coordinate is past 2^50 after rounding"),
    /** Encoding: positions with different numbers of values in one geometry. */
    DIMENSION_MISMATCH(false, "positions with different numbers of values"),
    /**
     * Encoding: a null where a geometry, a list or a position was expected,
     * or a position without 2 to 4 values.
     */
    INVALID_GEOMETRY(false, "the input is not a valid geometry"),
    /** GeoJSON text that can't be read as a geometry. */
    INVALID_GEOJSON(false, "the GeoJSON text is not a valid geometry");

    private final boolean spec;
    private final String text;

    Code(boolean spec, String text) {
      this.spec = spec;
      this.text = text;
    }

    /**
     * True for the codes of SPEC.md section 14, which every implementation
     * shares; false for this library's own codes.
     *
     * @return whether the code is one of the format's
     */
    public boolean isSpecCode() {
      return spec;
    }

    /**
     * A short description in English.
     *
     * @return the description
     */
    public String description() {
      return text;
    }
  }

  /** The reason for the refusal. */
  private final Code code;

  /**
   * Creates an exception with a code and the code's description.
   *
   * @param code the code
   */
  public GeotiniException(Code code) {
    super("geotini: " + code.name() + ": " + code.text);
    this.code = code;
  }

  /**
   * Creates an exception with a code and a more specific message.
   *
   * @param code the code
   * @param detail what went wrong
   */
  public GeotiniException(Code code, String detail) {
    super("geotini: " + code.name() + ": " + detail);
    this.code = code;
  }

  /**
   * The reason for the refusal.
   *
   * @return the code
   */
  public Code code() {
    return code;
  }
}
