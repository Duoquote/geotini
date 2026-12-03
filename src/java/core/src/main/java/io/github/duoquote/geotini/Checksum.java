package io.github.duoquote.geotini;

/**
 * The check a string ends with (SPEC.md section 12): none, the short check
 * of 2 characters or the full check of 6. Both are CRC-32C of the characters
 * before them; the short one keeps its 12 high bits, the full one all 32.
 */
public enum Checksum {
  /** No check. */
  NONE,
  /**
   * The 12 high bits of the CRC in 2 characters. It catches every single
   * replaced character in a string of up to 24 characters; other damage
   * gets past it when the 12 bits happen to match, about 1 time in 4,096.
   */
  SHORT,
  /** All 32 bits of the CRC in 6 characters. */
  FULL
}
