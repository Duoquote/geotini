// The error both codecs throw for a string they refuse. It has its own
// module so that @duoquote/geotini and @duoquote/geotini/reference throw the
// same class, and `instanceof GeotiniError` works whichever one decoded.
//
// `code` is one of the stable codes in SPEC.md section 14: TRUNCATED,
// BAD_CHARACTER, UNSUPPORTED_VERSION, BAD_HEADER, NON_CANONICAL, CHECKSUM,
// COUNT_TOO_LARGE, OUT_OF_RANGE, EMPTY_CLOSED_PATH, TOO_DEEP and
// TRAILING_DATA, plus WRONG_TYPE from decodeLine and LIMIT_EXCEEDED for a
// string that's longer, or holds more, than the decoder was told to take.
export class GeotiniError extends Error {
  constructor(code, message) {
    super(message || 'Invalid geotini string: ' + code);
    this.name = 'GeotiniError';
    this.code = code;
  }
}
