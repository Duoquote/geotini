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
   * from estimates. On the benchmark sets of this library its strings are at
   * most 0.6% longer than {@link #SIZE}'s, and it encodes 4 to 9 times
   * faster. It writes what the JavaScript default encoder writes today.
   */
  DEFAULT,
  /**
   * The canonical encoder of SPEC.md section 16.4: it costs every mode and
   * every parameter exactly and keeps the cheapest. Its strings are the
   * shortest of the three, and the same in every implementation.
   */
  SIZE,
  /**
   * Skips the predictors that cost the most to try. What that costs in size
   * depends on the data: nothing on the GPS-like lines of the benchmarks,
   * 18% on rectangular buildings, which need the ortho predictor.
   */
  SPEED
}
