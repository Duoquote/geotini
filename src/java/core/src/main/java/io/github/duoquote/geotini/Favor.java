package io.github.duoquote.geotini;

/**
 * Picks the encoder. All three write valid strings that decode to the same
 * numbers; they differ in the coding choices they make (SPEC.md section
 * 16.3), so in length and in speed.
 *
 * <p>Only {@link #SIZE} is normative: it's the canonical encoder of SPEC.md
 * section 16.4, and every implementation of the format writes the same string
 * with it for the same input and options. Use it wherever a string stands for
 * its geometry, as a key, in a link or under a signature. The other two may
 * write other strings in a later release.
 */
public enum Favor {
  /**
   * The default encoder. It picks modes from samples and Rice parameters
   * from estimates, and writes strings about 1% longer than {@link #SIZE}
   * in a fraction of the time. It writes what the JavaScript default encoder
   * writes today.
   */
  DEFAULT,
  /**
   * The canonical encoder of SPEC.md section 16.4: it costs every mode and
   * every parameter exactly and keeps the cheapest. Its strings are the
   * shortest of the three, and the same in every implementation.
   */
  SIZE,
  /** Encodes faster than the default, with strings 3 to 4% longer. */
  SPEED
}
