package io.github.duoquote.geotini;

/**
 * What a caller asks of the decoder (SPEC.md sections 12 and 14): whether a
 * string must carry a check, and how long a string may be and how much it
 * may hold. Immutable; make one with {@link #builder()}.
 *
 * <pre>{@code
 * DecodeOptions o = DecodeOptions.builder().requireChecksum(true).maxLength(10_000).build();
 * Geometry g = Geotini.decode(s, o);
 * }</pre>
 *
 * <p>The defaults are no check required, 2^24 bytes (16,777,216) and
 * 2^20 positions (1,048,576), so no call builds more than about a million
 * positions, paths and geometries, whatever the string. For strings from
 * outside, set both limits to what the application expects: the longest
 * string it writes, and its largest geometry.
 */
public final class DecodeOptions {
  /** A limit that never refuses a string. */
  public static final long NO_LIMIT = Long.MAX_VALUE;

  /** The default {@link #maxLength()}: 2^24 bytes. */
  public static final long DEFAULT_MAX_LENGTH = 1L << 24;

  /** The default {@link #maxPositions()}: 2^20. */
  public static final long DEFAULT_MAX_POSITIONS = 1L << 20;

  /** No check required, and the default limits. */
  public static final DecodeOptions DEFAULT = new DecodeOptions(false, DEFAULT_MAX_LENGTH, DEFAULT_MAX_POSITIONS);

  private final boolean requireChecksum;
  private final long maxLength;
  private final long maxPositions;

  private DecodeOptions(boolean requireChecksum, long maxLength, long maxPositions) {
    this.requireChecksum = requireChecksum;
    this.maxLength = maxLength;
    this.maxPositions = maxPositions;
  }

  /**
   * A builder starting from the defaults.
   *
   * @return a new builder
   */
  public static Builder builder() {
    return new Builder();
  }

  /**
   * A builder starting from these options.
   *
   * @return a new builder
   */
  public Builder toBuilder() {
    Builder b = new Builder();
    b.requireChecksum = requireChecksum;
    b.maxLength = maxLength;
    b.maxPositions = maxPositions;
    return b;
  }

  /**
   * Whether a string without a check is refused with {@code CHECKSUM}.
   *
   * @return true when a check is required
   */
  public boolean requireChecksum() {
    return requireChecksum;
  }

  /**
   * The most UTF-8 bytes a string may have, which are its characters when
   * it holds only the base64url alphabet, or the most bytes a binary value
   * may have; or {@link #NO_LIMIT}. A string with a character outside the
   * alphabet is judged by its UTF-8 bytes before it is refused for it.
   *
   * @return the limit
   */
  public long maxLength() {
    return maxLength;
  }

  /**
   * The most a string may hold, or {@link #NO_LIMIT}: its positions as they
   * are in the result, the repeated first position of a closed path
   * included, plus one for each path, polygon and geometry (SPEC.md section
   * 14). A LineString of n positions counts n + 2.
   *
   * @return the limit
   */
  public long maxPositions() {
    return maxPositions;
  }

  @Override
  public boolean equals(Object o) {
    if (!(o instanceof DecodeOptions)) return false;
    DecodeOptions x = (DecodeOptions) o;
    return requireChecksum == x.requireChecksum && maxLength == x.maxLength && maxPositions == x.maxPositions;
  }

  @Override
  public int hashCode() {
    return Long.hashCode(maxLength) * 31 + Long.hashCode(maxPositions) * 2 + (requireChecksum ? 1 : 0);
  }

  @Override
  public String toString() {
    return "DecodeOptions{requireChecksum=" + requireChecksum + ", maxLength=" + limit(maxLength)
        + ", maxPositions=" + limit(maxPositions) + "}";
  }

  private static String limit(long v) {
    return v == NO_LIMIT ? "none" : Long.toString(v);
  }

  /** Builds {@link DecodeOptions}. Not thread-safe; the options it builds are. */
  public static final class Builder {
    private boolean requireChecksum;
    private long maxLength = DEFAULT_MAX_LENGTH;
    private long maxPositions = DEFAULT_MAX_POSITIONS;

    private Builder() {}

    /**
     * Requires a check, short or full. A string without one is then refused
     * with {@code CHECKSUM}, like one whose check fails: damage to the first
     * characters can turn a checked string into one without a check, and
     * only the reader knows a check was meant to be there.
     *
     * @param on whether a check is required
     * @return this builder
     */
    public Builder requireChecksum(boolean on) {
      requireChecksum = on;
      return this;
    }

    /**
     * The most characters a string may have. A longer one is refused with
     * {@code LIMIT_EXCEEDED} before anything else is looked at.
     *
     * @param n a limit from 0 up, or {@link #NO_LIMIT}
     * @return this builder
     * @throws IllegalArgumentException if n is negative
     */
    public Builder maxLength(long n) {
      maxLength = checkLimit(n, "maxLength");
      return this;
    }

    /**
     * The most a string may hold (see {@link DecodeOptions#maxPositions()}).
     * A string that holds more is refused with {@code LIMIT_EXCEEDED} at the
     * count that says so, before the positions are read.
     *
     * @param n a limit from 0 up, or {@link #NO_LIMIT}
     * @return this builder
     * @throws IllegalArgumentException if n is negative
     */
    public Builder maxPositions(long n) {
      maxPositions = checkLimit(n, "maxPositions");
      return this;
    }

    private static long checkLimit(long n, String what) {
      if (n < 0) throw new IllegalArgumentException(what + " must be 0 or more, not " + n);
      return n;
    }

    /**
     * The options.
     *
     * @return the options
     */
    public DecodeOptions build() {
      return new DecodeOptions(requireChecksum, maxLength, maxPositions);
    }
  }
}
