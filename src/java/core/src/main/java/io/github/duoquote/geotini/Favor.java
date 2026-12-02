package io.github.duoquote.geotini;

/**
 * Picks one of the three normative encoders of SPEC.md section 16. All three
 * write strings that decode to the same numbers, and each writes the same
 * string as every other implementation of the format for the same input.
 */
public enum Favor {
  /** The default encoder. */
  DEFAULT,
  /** Tries harder for a smaller string: about 1% smaller, and a slower encode. */
  SIZE,
  /** Encodes faster, with strings 3 to 4% larger. */
  SPEED
}
