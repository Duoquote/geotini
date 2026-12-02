package io.github.duoquote.geotini;

/**
 * Thrown when a string is refused by a decoder, or when an input can't be
 * encoded.
 *
 * <p>Decoding refusals carry one of the stable codes of SPEC.md section 14
 * ({@link Code#isSpecCode()} is true for them). Every implementation of the
 * format, in any language, refuses a given string with the same code. The
 * other codes are this library's own, for input the format can't hold.
 *
 * <p>Decoding never throws anything else, whatever the string.
 */
public final class GeotiniException extends RuntimeException {
  private static final long serialVersionUID = 1L;

  /** Why a string was refused, or why an input couldn't be encoded. */
  public enum Code {
    /**
     * The string is empty, a read goes past its end (or into the checksum),
     * or a checksummed string has fewer than 9 characters.
     */
    TRUNCATED(true, "the string ends too soon"),
    /** A character outside the base64url alphabet. Checked before anything else. */
    BAD_CHARACTER(true, "a character is outside the base64url alphabet"),
    /** A header, type or option bit reserved for a later version of the format. */
    UNSUPPORTED_VERSION(true, "the string is from a later version of the format"),
    /** {@code hasM} without {@code hasZ}, or a precision above 7 without {@code wide}. */
    BAD_HEADER(true, "the header is inconsistent"),
    /** A longer form where the format requires the shortest one. */
    NON_CANONICAL(true, "a field is not in its shortest form"),
    /** The CRC-32C doesn't match, or its 4 padding bits aren't 0. */
    CHECKSUM(true, "the checksum does not match"),
    /** Predictor mode 2, 3 or 5 in a wide string. */
    BAD_MODE(true, "the predictor mode is not allowed in a wide string"),
    /**
     * A count with more than 23 leading zeros, or one the rest of the string
     * can't hold (the bounds rule, SPEC.md section 15). The encoder uses it
     * too, for more than 134,217,719 points in a path or parts in a geometry.
     */
    COUNT_TOO_LARGE(true, "a count is too large for the rest of the string"),
    /** A value outside its range. */
    OUT_OF_RANGE(true, "a value is out of range"),
    /** A closed path with no points. */
    EMPTY_CLOSED_PATH(true, "a closed path has no points"),
    /**
     * Geometry collections nested more than 32 deep, in a string or in an
     * input to the encoder.
     */
    TOO_DEEP(true, "geometry collections are nested more than 32 deep"),
    /** Six or more bits left after the geometry, or a 1 bit in the padding. */
    TRAILING_DATA(true, "there is data after the geometry"),
    /** A line was asked for and the string holds another geometry type. */
    WRONG_TYPE(true, "the string is not a LineString"),

    /** Encoding: a precision outside 0 to 15. */
    INVALID_PRECISION(false, "precision must be 0 to 15"),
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
    INVALID_GEOJSON(false, "the GeoJSON text is not a valid geometry"),
    /**
     * Decoding: a string longer than 357,913,936 characters, which this
     * library can't index. Not one of the codes of SPEC.md.
     */
    INPUT_TOO_LONG(false, "the string is too long for this decoder");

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
