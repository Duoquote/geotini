package geotini

import "errors"

// Code is one of the stable error codes of SPEC.md section 14. Every
// implementation of the format refuses a given string with the same code.
type Code uint8

// The error codes, in the order SPEC.md section 14 lists them. Code.String
// returns the name the specification uses, such as "TRUNCATED".
const (
	CodeTruncated          Code = iota + 1 // TRUNCATED
	CodeBadCharacter                       // BAD_CHARACTER
	CodeUnsupportedVersion                 // UNSUPPORTED_VERSION
	CodeBadHeader                          // BAD_HEADER
	CodeNonCanonical                       // NON_CANONICAL
	CodeChecksum                           // CHECKSUM
	CodeCountTooLarge                      // COUNT_TOO_LARGE
	CodeOutOfRange                         // OUT_OF_RANGE
	CodeEmptyClosedPath                    // EMPTY_CLOSED_PATH
	CodeTooDeep                            // TOO_DEEP
	CodeTrailingData                       // TRAILING_DATA
	CodeWrongType                          // WRONG_TYPE
	CodeLimitExceeded                      // LIMIT_EXCEEDED
)

var codeNames = [...]string{
	"",
	"TRUNCATED",
	"BAD_CHARACTER",
	"UNSUPPORTED_VERSION",
	"BAD_HEADER",
	"NON_CANONICAL",
	"CHECKSUM",
	"COUNT_TOO_LARGE",
	"OUT_OF_RANGE",
	"EMPTY_CLOSED_PATH",
	"TOO_DEEP",
	"TRAILING_DATA",
	"WRONG_TYPE",
	"LIMIT_EXCEEDED",
}

var codeText = [...]string{
	"",
	"the string ends too soon",
	"a character is outside the base64url alphabet",
	"the string is from a later version of the format",
	"the header is inconsistent",
	"a field is not in its shortest form",
	"the check does not match, or a required check is missing",
	"a count has more leading zeros than the format allows",
	"a value is out of range",
	"a closed path has no points",
	"geometry collections are nested more than 32 deep",
	"there is data after the geometry",
	"the string is not a LineString",
	"the string is longer, or holds more, than the decoder was told to take",
}

// String returns the code's name as SPEC.md spells it, such as "OUT_OF_RANGE".
func (c Code) String() string {
	if int(c) < len(codeNames) && c != 0 {
		return codeNames[c]
	}
	return "UNKNOWN"
}

// Error is the error Decode, DecodeLine, DecodeLinePositions, Canonical and
// the methods of DecodeOptions return for a string they refuse, and their
// Value counterparts, ToValue and FromValue return for a string or a value
// they refuse. Its message speaks of a string either way. Compare it with
// errors.Is against the Err variables, or get the code with errors.As:
//
//	var gerr geotini.Error
//	if errors.As(err, &gerr) && gerr.Code == geotini.CodeChecksum { ... }
type Error struct {
	Code Code
}

func (e Error) Error() string {
	if int(e.Code) < len(codeText) && e.Code != 0 {
		return "geotini: " + codeNames[e.Code] + ": " + codeText[e.Code]
	}
	return "geotini: invalid string"
}

// One error per code. errors.Is(err, ErrChecksum) is true when a decoder
// refused a string with CHECKSUM.
var (
	ErrTruncated          error = Error{CodeTruncated}
	ErrBadCharacter       error = Error{CodeBadCharacter}
	ErrUnsupportedVersion error = Error{CodeUnsupportedVersion}
	ErrBadHeader          error = Error{CodeBadHeader}
	ErrNonCanonical       error = Error{CodeNonCanonical}
	ErrChecksum           error = Error{CodeChecksum}
	ErrCountTooLarge      error = Error{CodeCountTooLarge}
	ErrOutOfRange         error = Error{CodeOutOfRange}
	ErrEmptyClosedPath    error = Error{CodeEmptyClosedPath}
	ErrTooDeep            error = Error{CodeTooDeep}
	ErrTrailingData       error = Error{CodeTrailingData}
	ErrWrongType          error = Error{CodeWrongType}
	ErrLimitExceeded      error = Error{CodeLimitExceeded}
)

// codeErrs holds the boxed errors, so a refusal doesn't allocate.
var codeErrs = [...]error{
	nil,
	ErrTruncated,
	ErrBadCharacter,
	ErrUnsupportedVersion,
	ErrBadHeader,
	ErrNonCanonical,
	ErrChecksum,
	ErrCountTooLarge,
	ErrOutOfRange,
	ErrEmptyClosedPath,
	ErrTooDeep,
	ErrTrailingData,
	ErrWrongType,
	ErrLimitExceeded,
}

func (c Code) err() error { return codeErrs[c] }

// Encoding errors. The encoders wrap these with details, so test them with
// errors.Is.
var (
	// ErrInvalidOptions means an option that isn't one of its values: a
	// precision outside 0 to 15, an unknown Favor or Checksum, a negative
	// limit, or FavorSpeed as the target of CanonicalTo. It's never a
	// refusal of the string, which isn't looked at.
	ErrInvalidOptions = errors.New("geotini: invalid options")
	// ErrInvalidGeometry means input the format can't hold: a coordinate
	// that isn't finite or is past 2^50 after rounding, a position without
	// 2 to 4 values, positions of mixed sizes, collections nested more than
	// 32 deep, a nil geometry, or more than 134,217,719 points in a path.
	ErrInvalidGeometry = errors.New("geotini: invalid geometry")
)
