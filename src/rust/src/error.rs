use core::fmt;

/// Why a string was refused, or why an input couldn't be encoded.
///
/// The decoding variants are the stable codes of SPEC.md section 14. Every
/// implementation of the format refuses a given string with the same code,
/// and [`Error::code`] gives its name, spelled as in the spec. The encoding
/// variants are this crate's own.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum Error {
    /// The string is empty, a read goes past its end (or into the check), a
    /// string with a check is too short to hold it, or a count is larger than
    /// the rest of the string can hold (the bounds rule).
    Truncated,
    /// A character outside the base64url alphabet.
    BadCharacter,
    /// Something reserved for a later version of the format: a reserved
    /// header, type 7, the check field `11`, or `hasM` without `hasZ`.
    UnsupportedVersion,
    /// A precision above 7 without `wide`.
    BadHeader,
    /// A second spelling of something that has one: a longer form where the
    /// format requires the shortest, an option the string doesn't use, or an
    /// open path that ends on its first point.
    NonCanonical,
    /// The check doesn't match, the full check's padding bits aren't 0, or a
    /// check was required and the string has none.
    Checksum,
    /// A count with more than 23 leading zeros. Also returned by the encoder
    /// for a path of more than 134,217,719 points.
    CountTooLarge,
    /// A value outside its range.
    OutOfRange,
    /// A closed path with no points.
    EmptyClosedPath,
    /// More than 32 nested collections, in a string or in an input.
    TooDeep,
    /// Six or more bits left after the geometry, or a 1 bit in the padding.
    TrailingData,
    /// A line was asked for and the string holds another type.
    WrongType,
    /// The string is longer than [`DecodeOptions::max_length`], or holds
    /// more than [`DecodeOptions::max_positions`]. It says nothing about the
    /// string, which may be valid.
    ///
    /// [`DecodeOptions::max_length`]: crate::DecodeOptions::max_length
    /// [`DecodeOptions::max_positions`]: crate::DecodeOptions::max_positions
    LimitExceeded,
    /// Encoding: a precision outside 0 to 15.
    InvalidPrecision,
    /// Encoding: a coordinate that isn't a finite number.
    InvalidCoordinate,
    /// Encoding: a coordinate whose rounded integer is outside ±2^50.
    CoordinateTooLarge,
    /// Encoding: positions with different numbers of values in one geometry.
    DimensionMismatch,
    /// Batch input: offsets that aren't increasing or point past the data.
    InvalidOffsets,
    /// An option outside its values: [`Favor::Speed`] as the target of
    /// [`canonical_with`], which always writes with the canonical encoder.
    ///
    /// [`Favor::Speed`]: crate::Favor::Speed
    /// [`canonical_with`]: crate::canonical_with
    InvalidOption,
}

impl Error {
    /// The error's stable name: `"TRUNCATED"`, `"BAD_CHARACTER"` and so on.
    pub const fn code(&self) -> &'static str {
        match self {
            Error::Truncated => "TRUNCATED",
            Error::BadCharacter => "BAD_CHARACTER",
            Error::UnsupportedVersion => "UNSUPPORTED_VERSION",
            Error::BadHeader => "BAD_HEADER",
            Error::NonCanonical => "NON_CANONICAL",
            Error::Checksum => "CHECKSUM",
            Error::CountTooLarge => "COUNT_TOO_LARGE",
            Error::OutOfRange => "OUT_OF_RANGE",
            Error::EmptyClosedPath => "EMPTY_CLOSED_PATH",
            Error::TooDeep => "TOO_DEEP",
            Error::TrailingData => "TRAILING_DATA",
            Error::WrongType => "WRONG_TYPE",
            Error::LimitExceeded => "LIMIT_EXCEEDED",
            Error::InvalidPrecision => "INVALID_PRECISION",
            Error::InvalidCoordinate => "INVALID_COORDINATE",
            Error::CoordinateTooLarge => "COORDINATE_TOO_LARGE",
            Error::DimensionMismatch => "DIMENSION_MISMATCH",
            Error::InvalidOffsets => "INVALID_OFFSETS",
            Error::InvalidOption => "INVALID_OPTION",
        }
    }

    /// True for the codes a decoder refuses a string with (SPEC.md section 14).
    pub const fn is_decode_error(&self) -> bool {
        !matches!(
            self,
            Error::InvalidPrecision
                | Error::InvalidCoordinate
                | Error::CoordinateTooLarge
                | Error::DimensionMismatch
                | Error::InvalidOffsets
                | Error::InvalidOption
        )
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let what = match self {
            Error::Truncated => "the string or value ends too early",
            Error::BadCharacter => "a character outside base64url",
            Error::UnsupportedVersion => "a later version of the format",
            Error::BadHeader => "an invalid header",
            Error::NonCanonical => "a second spelling of something that has one",
            Error::Checksum => "the check doesn't match, or a required check is missing",
            Error::CountTooLarge => "a count larger than the format can hold",
            Error::OutOfRange => "a value out of range",
            Error::EmptyClosedPath => "a closed path with no points",
            Error::TooDeep => "collections nested more than 32 deep",
            Error::TrailingData => "data after the geometry",
            Error::WrongType => "not a LineString",
            Error::LimitExceeded => "longer, or holding more, than the decoder's limits allow",
            Error::InvalidPrecision => "precision must be 0 to 15",
            Error::InvalidCoordinate => "a coordinate that isn't a finite number",
            Error::CoordinateTooLarge => "a coordinate past 2^50 after rounding",
            Error::DimensionMismatch => "positions with different numbers of values",
            Error::InvalidOffsets => "offsets out of order or out of bounds",
            Error::InvalidOption => "an option outside its values",
        };
        write!(f, "{} ({})", what, self.code())
    }
}

impl std::error::Error for Error {}

/// An error from a batch call, with the index of the item that failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct BatchError {
    /// The item that failed: a string for decoding, a geometry for encoding.
    pub index: usize,
    /// What went wrong with it.
    pub error: Error,
}

impl fmt::Display for BatchError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "item {}: {}", self.index, self.error)
    }
}

impl std::error::Error for BatchError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.error)
    }
}
