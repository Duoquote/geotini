package io.github.duoquote.geotini;

/**
 * Encoding options: the precision of each coordinate, the check and the
 * encoder. Immutable; make one with {@link #builder()} or
 * {@link #precision(int)}.
 *
 * <pre>{@code
 * Options o = Options.builder().precision(6).zPrecision(2).checksum(Checksum.SHORT).build();
 * }</pre>
 *
 * <p>A value that isn't one of an option's values is refused when it's set,
 * with {@link IllegalArgumentException}, and never read as a default.
 */
public final class Options {
  /** Precision 5, no check, the default encoder: what {@code Geotini.encode(g)} uses. */
  public static final Options DEFAULT = new Options(5, -1, -1, Checksum.NONE, Favor.DEFAULT);

  private static final Options[] BY_PRECISION = new Options[16];

  static {
    for (int p = 0; p < 16; p++) BY_PRECISION[p] = new Options(p, -1, -1, Checksum.NONE, Favor.DEFAULT);
  }

  private final int precision;
  /** -1 when it wasn't set: the same as precision. Never anything else outside 0 to 15. */
  private final int zPrecision;
  private final int mPrecision;
  private final Checksum checksum;
  private final Favor favor;

  private Options(int precision, int zPrecision, int mPrecision, Checksum checksum, Favor favor) {
    this.precision = precision;
    this.zPrecision = zPrecision;
    this.mPrecision = mPrecision;
    this.checksum = checksum;
    this.favor = favor;
  }

  /**
   * The default options with another precision.
   *
   * @param precision decimals kept, 0 to 15
   * @return the options
   * @throws IllegalArgumentException outside 0 to 15
   */
  public static Options precision(int precision) {
    check(precision);
    return BY_PRECISION[precision];
  }

  /**
   * A builder starting from the defaults: precision 5, Z and M at the same
   * precision, no check, the default encoder.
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
    b.precision = precision;
    b.zPrecision = zPrecision;
    b.mPrecision = mPrecision;
    b.checksum = checksum;
    b.favor = favor;
    return b;
  }

  static void check(int p) {
    if (p < 0 || p > 15) throw new IllegalArgumentException("precision, zPrecision and mPrecision must be 0 to 15, not " + p);
  }

  /**
   * Decimals kept for longitude and latitude, 0 to 15.
   *
   * @return the precision
   */
  public int precision() {
    return precision;
  }

  /**
   * Decimals kept for Z, 0 to 15. The same as {@link #precision()} unless set.
   *
   * @return the Z precision
   */
  public int zPrecision() {
    return zPrecision < 0 ? precision : zPrecision;
  }

  /**
   * Decimals kept for M, 0 to 15. The same as {@link #precision()} unless set.
   *
   * @return the M precision
   */
  public int mPrecision() {
    return mPrecision < 0 ? precision : mPrecision;
  }

  /**
   * The check the string ends with.
   *
   * @return the kind of check
   */
  public Checksum checksum() {
    return checksum;
  }

  /**
   * The encoder.
   *
   * @return the favor setting
   */
  public Favor favor() {
    return favor;
  }

  @Override
  public boolean equals(Object o) {
    if (!(o instanceof Options)) return false;
    Options x = (Options) o;
    return precision == x.precision && zPrecision() == x.zPrecision() && mPrecision() == x.mPrecision()
        && checksum == x.checksum && favor == x.favor;
  }

  @Override
  public int hashCode() {
    return (((precision * 16 + zPrecision()) * 16 + mPrecision()) * 3 + checksum.ordinal()) * 3 + favor.ordinal();
  }

  @Override
  public String toString() {
    return "Options{precision=" + precision + ", zPrecision=" + zPrecision() + ", mPrecision=" + mPrecision()
        + ", checksum=" + checksum + ", favor=" + favor + "}";
  }

  /** Builds {@link Options}. Not thread-safe; the options it builds are. */
  public static final class Builder {
    private int precision = 5;
    private int zPrecision = -1;
    private int mPrecision = -1;
    private Checksum checksum = Checksum.NONE;
    private Favor favor = Favor.DEFAULT;

    private Builder() {}

    /**
     * Decimals kept for longitude and latitude, 0 to 15. 5 keeps about a
     * metre, like Google's polyline format, 6 about 10 cm and 7 about 1 cm.
     *
     * @param p the precision
     * @return this builder
     * @throws IllegalArgumentException outside 0 to 15
     */
    public Builder precision(int p) {
      check(p);
      precision = p;
      return this;
    }

    /**
     * Decimals kept for Z, 0 to 15. Without it, Z keeps {@link #precision(int)}.
     *
     * @param p the Z precision
     * @return this builder
     * @throws IllegalArgumentException outside 0 to 15
     */
    public Builder zPrecision(int p) {
      check(p);
      zPrecision = p;
      return this;
    }

    /**
     * Decimals kept for M, 0 to 15. Without it, M keeps {@link #precision(int)}.
     *
     * @param p the M precision
     * @return this builder
     * @throws IllegalArgumentException outside 0 to 15
     */
    public Builder mPrecision(int p) {
      check(p);
      mPrecision = p;
      return this;
    }

    /**
     * Ends the string with a check (SPEC.md section 12), so that a damaged
     * copy is refused instead of decoding to something else. A reader that
     * expects checked strings should require the check with
     * {@link DecodeOptions.Builder#requireChecksum(boolean)}.
     *
     * @param c the kind of check
     * @return this builder
     * @throws NullPointerException if c is null
     */
    public Builder checksum(Checksum c) {
      if (c == null) throw new NullPointerException("checksum");
      checksum = c;
      return this;
    }

    /**
     * {@link #checksum(Checksum)} with {@link Checksum#FULL} for true and
     * {@link Checksum#NONE} for false.
     *
     * @param on whether to add the full check
     * @return this builder
     */
    public Builder checksum(boolean on) {
      checksum = on ? Checksum.FULL : Checksum.NONE;
      return this;
    }

    /**
     * Picks the encoder.
     *
     * @param f the favor setting
     * @return this builder
     * @throws NullPointerException if f is null
     */
    public Builder favor(Favor f) {
      if (f == null) throw new NullPointerException("favor");
      favor = f;
      return this;
    }

    /**
     * The options.
     *
     * @return the options
     */
    public Options build() {
      return new Options(precision, zPrecision, mPrecision, checksum, favor);
    }
  }
}
