//! libgeotini: the geotini codec behind a C ABI.
//!
//! Every `#[no_mangle]` function here is one symbol of the library, and
//! cbindgen turns this file into include/geotini.h, doc comments included.
//! So the doc comments are written for C programmers: they talk about NULL,
//! `size_t` and the header's names, not about Rust.
//!
//! The rules every function follows, which the header states once at the
//! top: a status code for every result, pointer arguments checked for NULL
//! and alignment, outputs written only on success (and zeroed first), no
//! panic ever crossing the boundary.
#![allow(non_camel_case_types)]
// The header's preamble states the pointer rules once for every function.
#![allow(clippy::missing_safety_doc)]
#![deny(unsafe_op_in_unsafe_fn)]

use std::cell::RefCell;
use std::ffi::{c_char, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;

use codec::wkb::{ByteOrder, Flavor, ReadOptions, WkbError, WkbErrorKind, WriteOptions};
use codec::{
    Checksum, DecodeOptions, Decoder, Dim, Encoder, Error, Favor, GeometryType, Info, Options, RaggedArray, RaggedRef,
};

mod geojson;

use geotini_status::*;

// ---------------------------------------------------------------- constants

/// The major version of the library, the same as geotini_version()'s.
pub const GEOTINI_VERSION_MAJOR: i32 = 0;
/// The minor version of the library.
pub const GEOTINI_VERSION_MINOR: i32 = 1;
/// The patch version of the library.
pub const GEOTINI_VERSION_PATCH: i32 = 0;
/// The version of the geotini format (SPEC.md) this library reads and
/// writes. It's separate from the library's version.
pub const GEOTINI_FORMAT_VERSION: i32 = 1;

/// As z_precision or m_precision in geotini_options: the same as precision.
/// In geotini_info: the string has no Z (or no M).
pub const GEOTINI_SAME_PRECISION: i32 = -1;
// cbindgen can't write usize::MAX, so these two are in cbindgen.toml's
// after_includes as SIZE_MAX, with their docs.
/// cbindgen:ignore
pub const GEOTINI_NUL_TERMINATED: usize = usize::MAX;
/// cbindgen:ignore
pub const GEOTINI_NO_INDEX: usize = usize::MAX;
/// As the geometry type of geotini_decode_ragged: take it from the strings.
pub const GEOTINI_AUTO: i32 = -1;
// cbindgen writes u64::MAX as a number, so this one is in after_includes
// as UINT64_MAX, with its doc.
/// cbindgen:ignore
pub const GEOTINI_NO_LIMIT: u64 = u64::MAX;
/// The default of geotini_decode_options.max_length: 2^24 characters.
pub const GEOTINI_DEFAULT_MAX_LENGTH: u64 = 16_777_216;
/// The default of geotini_decode_options.max_positions: 2^20.
pub const GEOTINI_DEFAULT_MAX_POSITIONS: u64 = 1_048_576;

/// A flag of geotini_encode_wkb(): drop every M value, so XYZM is read as
/// XYZ and XYM as XY. Without it, XYM is GEOTINI_UNSUPPORTED_GEOMETRY.
pub const GEOTINI_WKB_DROP_M: i32 = 1;
/// A flag of geotini_decode_wkb(): big-endian (XDR) instead of
/// little-endian.
pub const GEOTINI_WKB_BIG_ENDIAN: i32 = 2;
/// A flag of geotini_decode_wkb(): PostGIS EWKB instead of ISO WKB, with
/// the SRID when it isn't 0.
pub const GEOTINI_WKB_EWKB: i32 = 4;

/// The result of every function that can fail. The values are part of the
/// ABI: they never change, and new ones are only ever added.
///
/// 1 to 14 are the codes of SPEC.md section 14, the ones every geotini
/// implementation refuses a string with; geotini_error_name() gives the
/// spec's spelling ("TRUNCATED" and so on). 7 isn't a code: it was BAD_MODE
/// in drafts of the format, and it won't be reused. 100 and up are about
/// encoder input, 200 and up about how the library was called.
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum geotini_status {
    /// Success.
    GEOTINI_OK = 0,
    /// The string is empty, a read goes past its end (or into the check), a
    /// string with a check is too short to hold it, or a count is larger
    /// than the rest of the string can hold.
    GEOTINI_TRUNCATED = 1,
    /// A character outside the base64url alphabet, including any byte that
    /// isn't ASCII. Checked before anything else but max_length.
    GEOTINI_BAD_CHARACTER = 2,
    /// Something reserved for a later version of the format: a reserved
    /// header, type 7, the check field 11, or hasM without hasZ.
    GEOTINI_UNSUPPORTED_VERSION = 3,
    /// A precision above 7 without the wide flag.
    GEOTINI_BAD_HEADER = 4,
    /// A second spelling of something that has one: a longer form where the
    /// format requires the shortest, an option the string doesn't use, or an
    /// open path that ends on its first point.
    GEOTINI_NON_CANONICAL = 5,
    /// The check doesn't match, the full check's padding bits aren't 0, or a
    /// check was required and the string has none.
    GEOTINI_CHECKSUM = 6,
    /// A count with more than 23 leading zeros. Encoding: a path of more
    /// than 134,217,719 points.
    GEOTINI_COUNT_TOO_LARGE = 8,
    /// A value outside its range.
    GEOTINI_OUT_OF_RANGE = 9,
    /// A closed path with no points.
    GEOTINI_EMPTY_CLOSED_PATH = 10,
    /// More than 32 nested collections, in a string or in encoder input.
    GEOTINI_TOO_DEEP = 11,
    /// Six or more bits left after the geometry, or a 1 bit in the padding.
    GEOTINI_TRAILING_DATA = 12,
    /// A line was asked for and the string holds another type. The batch
    /// decoder also gives it for a string that doesn't fit the array's
    /// type.
    GEOTINI_WRONG_TYPE = 13,
    /// The string is longer than max_length, or holds more than
    /// max_positions (geotini_decode_options). It says nothing about the
    /// string, which may be valid: with other limits it may decode.
    GEOTINI_LIMIT_EXCEEDED = 14,
    /// Encoding: a precision outside 0 to 15.
    GEOTINI_INVALID_PRECISION = 100,
    /// Encoding: a coordinate that isn't a finite number.
    GEOTINI_INVALID_COORDINATE = 101,
    /// Encoding: a coordinate whose rounded integer is outside +-2^50.
    GEOTINI_COORDINATE_TOO_LARGE = 102,
    /// Positions with different numbers of values in one geometry, a
    /// coordinate count that isn't a multiple of dim, or a string whose
    /// dimension doesn't fit the batch array's.
    GEOTINI_DIMENSION_MISMATCH = 103,
    /// Batch input: offsets that aren't increasing, point past their data,
    /// or don't have the number of levels the geometry type needs.
    GEOTINI_INVALID_OFFSETS = 104,
    /// A pointer argument is NULL where it can't be.
    GEOTINI_NULL_POINTER = 200,
    /// An argument outside its range: a geometry type, a dim, a favor, a
    /// checksum, a decoder option, a length too large for memory, or a
    /// misaligned pointer.
    GEOTINI_INVALID_ARGUMENT = 201,
    /// The GeoJSON text isn't valid JSON (or isn't UTF-8).
    GEOTINI_INVALID_JSON = 202,
    /// The JSON isn't a GeoJSON geometry object.
    GEOTINI_INVALID_GEOJSON = 203,
    /// The bytes aren't WKB: they end early, a count is larger than the
    /// bytes left can hold, a byte order mark isn't 0 or 1, a part of a
    /// multi-geometry has another type, or bytes are left after it.
    GEOTINI_INVALID_WKB = 204,
    /// WKB a geotini string can't hold: a curve, surface, triangle or TIN,
    /// M without Z (see GEOTINI_WKB_DROP_M), or an empty point inside a
    /// MultiPoint.
    GEOTINI_UNSUPPORTED_GEOMETRY = 205,
    /// A bug in the library. Please report it with the input that caused it.
    GEOTINI_INTERNAL_ERROR = 299,
}

/// Geometry types, numbered as in the format. Function arguments and
/// struct fields that hold one are int32_t.
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum geotini_geometry_type {
    GEOTINI_POINT = 0,
    GEOTINI_LINESTRING = 1,
    GEOTINI_POLYGON = 2,
    GEOTINI_MULTIPOINT = 3,
    GEOTINI_MULTILINESTRING = 4,
    GEOTINI_MULTIPOLYGON = 5,
    GEOTINI_GEOMETRYCOLLECTION = 6,
}

/// Which encoder writes the string (geotini_options.favor). Every one writes
/// a valid string that decodes to the same numbers; only
/// GEOTINI_FAVOR_SIZE is normative.
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum geotini_favor {
    /// The default encoder, the same as JavaScript's default. What it writes
    /// can change between versions.
    GEOTINI_FAVOR_DEFAULT = 0,
    /// The canonical encoder of SPEC.md section 16.4: for a geometry and its
    /// settings, the one string every implementation writes. Strings about
    /// 1% smaller than the default's, and a slower encode.
    GEOTINI_FAVOR_SIZE = 1,
    /// A faster encode, strings 3 to 4% larger. Not normative either.
    GEOTINI_FAVOR_SPEED = 2,
}

/// The check at the end of a string (geotini_options.checksum,
/// geotini_info.checksum).
#[repr(i32)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum geotini_checksum {
    /// No check.
    GEOTINI_CHECKSUM_NONE = 0,
    /// A whole CRC-32C, in 6 characters.
    GEOTINI_CHECKSUM_FULL = 1,
    /// The 12 high bits of a CRC-32C, in 2 characters.
    GEOTINI_CHECKSUM_SHORT = 2,
}

// ---------------------------------------------------------------- structs

/// Encoding options. Fill it with geotini_options_init() and change the
/// fields you need; a NULL options pointer means the defaults. Its layout is
/// fixed: options added later come with a new struct and new functions.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct geotini_options {
    /// Decimals kept, 0 to 15. Default 5, about a metre.
    pub precision: i32,
    /// Decimals for Z, 0 to 15, or GEOTINI_SAME_PRECISION (the default).
    pub z_precision: i32,
    /// Decimals for M, 0 to 15, or GEOTINI_SAME_PRECISION (the default).
    pub m_precision: i32,
    /// A geotini_checksum value: the check to append. Default
    /// GEOTINI_CHECKSUM_NONE. 1 is the full check, as it always was.
    pub checksum: i32,
    /// A geotini_favor value. Default GEOTINI_FAVOR_DEFAULT.
    pub favor: i32,
}

/// What a decoder takes from its caller (SPEC.md sections 12 and 14). Fill
/// it with geotini_decode_options_init() and change the fields you need; a
/// NULL pointer means the defaults, which are also what the functions
/// without options use. Its layout is fixed: options added later come with
/// a new struct and new functions.
#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct geotini_decode_options {
    /// 1 refuses a string without a check, of either kind, with
    /// GEOTINI_CHECKSUM; 0 (the default) doesn't. A program that writes its
    /// strings with a check should read them this way: the bits that say a
    /// check follows can't be protected by it.
    pub require_checksum: i32,
    /// The most characters a string may have, or GEOTINI_NO_LIMIT. Default
    /// GEOTINI_DEFAULT_MAX_LENGTH (2^24). Judged first of all.
    pub max_length: u64,
    /// The most a string may hold, or GEOTINI_NO_LIMIT. Default
    /// GEOTINI_DEFAULT_MAX_POSITIONS (2^20). Each geometry, polygon and path
    /// counts one, and each position one more, as SPEC.md section 14 says;
    /// a string that holds too much is refused at the count that says so,
    /// before anything is built for it.
    pub max_positions: u64,
}

/// What a string's header says, from geotini_peek().
#[repr(C)]
#[derive(Debug, Clone, Copy, Default)]
pub struct geotini_info {
    /// A geotini_geometry_type value.
    pub geometry_type: i32,
    /// Values per position: 2, 3 (Z) or 4 (Z and M).
    pub dim: i32,
    /// Decimals of longitude and latitude.
    pub precision: i32,
    /// Decimals of Z, or GEOTINI_SAME_PRECISION (-1) without Z.
    pub z_precision: i32,
    /// Decimals of M, or GEOTINI_SAME_PRECISION (-1) without M.
    pub m_precision: i32,
    /// A geotini_checksum value: the check the string ends with.
    pub checksum: i32,
}

/// A decoded line, from geotini_decode_line(). Owned by the library: free it
/// with geotini_free_line().
#[repr(C)]
#[derive(Debug)]
pub struct geotini_line {
    /// The positions, interleaved in polyline order: lat, lng, then z and m
    /// when dim says so. NULL when len is 0.
    pub coords: *mut f64,
    /// The number of doubles in coords (positions times dim).
    pub len: usize,
    /// Values per position: 2, 3 or 4.
    pub dim: i32,
}

/// Many strings in one buffer, from the batch encoders. Owned by the
/// library: free it with geotini_free_strings().
///
/// String i is the bytes text[start, ends[i]), where start is 0 for the
/// first string and ends[i - 1] for the others. The strings are base64url,
/// so they're ASCII and have no NUL bytes between them.
#[repr(C)]
#[derive(Debug)]
pub struct geotini_strings {
    /// Every string, one after the other, then a NUL byte. Never NULL after
    /// a successful call.
    pub text: *mut c_char,
    /// The length of text, without the final NUL.
    pub text_len: usize,
    /// The end of each string, as a byte offset into text. NULL when count
    /// is 0.
    pub ends: *mut usize,
    /// The number of strings.
    pub count: usize,
}

/// Many geometries of one type in flat buffers, the layout of GeoArrow and
/// of Shapely's to_ragged_array(). It's the output of geotini_decode_ragged(),
/// and geotini_encode_ragged() takes its buffers in the same layout. Owned by
/// the library: free it with geotini_free_ragged().
///
/// offsets[0] is the innermost level, counted in positions:
///
/// - Point: no offsets. One position per geometry, all NaN for the empty
///   point.
/// - LineString, MultiPoint: [geometry].
/// - Polygon: [ring, geometry].
/// - MultiLineString: [line, geometry].
/// - MultiPolygon: [ring, polygon, geometry].
///
/// Each offsets array holds n + 1 increasing indices into the level below
/// it, starting at 0.
#[repr(C)]
#[derive(Debug)]
pub struct geotini_ragged {
    /// A geotini_geometry_type value, never GEOTINI_GEOMETRYCOLLECTION.
    pub geometry_type: i32,
    /// Values per position: 2, 3 or 4.
    pub dim: i32,
    /// Every position, interleaved in GeoJSON order: x (longitude), y
    /// (latitude), then z and m. NULL when coords_len is 0.
    pub coords: *mut f64,
    /// The number of doubles in coords.
    pub coords_len: usize,
    /// The offset arrays, innermost first. The first n_offsets are set,
    /// each with at least one value; the rest are NULL.
    pub offsets: [*mut i64; 3],
    /// The number of values in each offsets array.
    pub offsets_len: [usize; 3],
    /// How many offset arrays the type has: 0 to 3.
    pub n_offsets: usize,
}

/// Many binary values in one buffer, from the batch encoders of values.
/// Owned by the library: free it with geotini_free_values().
///
/// Value i is the bytes data[start, ends[i]), where start is 0 for the first
/// value and ends[i - 1] for the others. A value can hold any byte, so only
/// ends says where one stops.
#[repr(C)]
#[derive(Debug)]
pub struct geotini_values {
    /// Every value, one after the other. NULL when data_len is 0.
    pub data: *mut u8,
    /// The length of data in bytes.
    pub data_len: usize,
    /// The end of each value, as a byte offset into data. NULL when count
    /// is 0.
    pub ends: *mut usize,
    /// The number of values.
    pub count: usize,
}

// ---------------------------------------------------------------- plumbing

type R<T> = Result<T, geotini_status>;

/// Runs an entry point's body, turning a panic into GEOTINI_INTERNAL_ERROR
/// so it never unwinds into C.
fn guard(f: impl FnOnce() -> R<()>) -> geotini_status {
    match catch_unwind(AssertUnwindSafe(f)) {
        Ok(Ok(())) => GEOTINI_OK,
        Ok(Err(code)) => code,
        Err(_) => GEOTINI_INTERNAL_ERROR,
    }
}

fn status(e: Error) -> geotini_status {
    match e {
        Error::Truncated => GEOTINI_TRUNCATED,
        Error::BadCharacter => GEOTINI_BAD_CHARACTER,
        Error::UnsupportedVersion => GEOTINI_UNSUPPORTED_VERSION,
        Error::BadHeader => GEOTINI_BAD_HEADER,
        Error::NonCanonical => GEOTINI_NON_CANONICAL,
        Error::Checksum => GEOTINI_CHECKSUM,
        Error::CountTooLarge => GEOTINI_COUNT_TOO_LARGE,
        Error::OutOfRange => GEOTINI_OUT_OF_RANGE,
        Error::EmptyClosedPath => GEOTINI_EMPTY_CLOSED_PATH,
        Error::TooDeep => GEOTINI_TOO_DEEP,
        Error::TrailingData => GEOTINI_TRAILING_DATA,
        Error::WrongType => GEOTINI_WRONG_TYPE,
        Error::LimitExceeded => GEOTINI_LIMIT_EXCEEDED,
        Error::InvalidPrecision => GEOTINI_INVALID_PRECISION,
        Error::InvalidCoordinate => GEOTINI_INVALID_COORDINATE,
        Error::CoordinateTooLarge => GEOTINI_COORDINATE_TOO_LARGE,
        Error::DimensionMismatch => GEOTINI_DIMENSION_MISMATCH,
        Error::InvalidOffsets => GEOTINI_INVALID_OFFSETS,
        Error::InvalidOption => GEOTINI_INVALID_ARGUMENT,
        // The crate's Error is non_exhaustive. A new variant gets its own
        // code here when the crate adds one; until then it's a bug.
        _ => GEOTINI_INTERNAL_ERROR,
    }
}

fn wkb_status(e: WkbError) -> geotini_status {
    match e.kind() {
        WkbErrorKind::UnsupportedType(_) | WkbErrorKind::Xym | WkbErrorKind::EmptyPointInMultiPoint => {
            GEOTINI_UNSUPPORTED_GEOMETRY
        }
        WkbErrorKind::DimensionMismatch => GEOTINI_DIMENSION_MISMATCH,
        WkbErrorKind::TooDeep => GEOTINI_TOO_DEEP,
        WkbErrorKind::TooLarge => GEOTINI_COUNT_TOO_LARGE,
        WkbErrorKind::Encode(e) => status(e),
        _ => GEOTINI_INVALID_WKB,
    }
}

/// Every code with its name and message, for geotini_error_name() and
/// geotini_error_message().
const CODES: [(geotini_status, &CStr, &CStr); 26] = [
    (GEOTINI_OK, c"OK", c"success"),
    (GEOTINI_TRUNCATED, c"TRUNCATED", c"the string or value ends too early"),
    (
        GEOTINI_BAD_CHARACTER,
        c"BAD_CHARACTER",
        c"a character outside base64url",
    ),
    (
        GEOTINI_UNSUPPORTED_VERSION,
        c"UNSUPPORTED_VERSION",
        c"a later version of the format",
    ),
    (GEOTINI_BAD_HEADER, c"BAD_HEADER", c"an invalid header"),
    (
        GEOTINI_NON_CANONICAL,
        c"NON_CANONICAL",
        c"a second spelling of something that has one",
    ),
    (
        GEOTINI_CHECKSUM,
        c"CHECKSUM",
        c"the check doesn't match, or a required check is missing",
    ),
    (
        GEOTINI_COUNT_TOO_LARGE,
        c"COUNT_TOO_LARGE",
        c"a count larger than the format can hold",
    ),
    (GEOTINI_OUT_OF_RANGE, c"OUT_OF_RANGE", c"a value out of range"),
    (
        GEOTINI_EMPTY_CLOSED_PATH,
        c"EMPTY_CLOSED_PATH",
        c"a closed path with no points",
    ),
    (GEOTINI_TOO_DEEP, c"TOO_DEEP", c"collections nested more than 32 deep"),
    (GEOTINI_TRAILING_DATA, c"TRAILING_DATA", c"data after the geometry"),
    (GEOTINI_WRONG_TYPE, c"WRONG_TYPE", c"not the geometry type asked for"),
    (
        GEOTINI_LIMIT_EXCEEDED,
        c"LIMIT_EXCEEDED",
        c"longer, or holding more, than the decoder's limits allow",
    ),
    (
        GEOTINI_INVALID_PRECISION,
        c"INVALID_PRECISION",
        c"precision must be 0 to 15",
    ),
    (
        GEOTINI_INVALID_COORDINATE,
        c"INVALID_COORDINATE",
        c"a coordinate that isn't a finite number",
    ),
    (
        GEOTINI_COORDINATE_TOO_LARGE,
        c"COORDINATE_TOO_LARGE",
        c"a coordinate past 2^50 after rounding",
    ),
    (
        GEOTINI_DIMENSION_MISMATCH,
        c"DIMENSION_MISMATCH",
        c"positions with different numbers of values",
    ),
    (
        GEOTINI_INVALID_OFFSETS,
        c"INVALID_OFFSETS",
        c"offsets out of order or out of bounds",
    ),
    (
        GEOTINI_NULL_POINTER,
        c"NULL_POINTER",
        c"a NULL pointer where one isn't allowed",
    ),
    (
        GEOTINI_INVALID_ARGUMENT,
        c"INVALID_ARGUMENT",
        c"an argument out of range",
    ),
    (GEOTINI_INVALID_JSON, c"INVALID_JSON", c"the text isn't valid JSON"),
    (
        GEOTINI_INVALID_GEOJSON,
        c"INVALID_GEOJSON",
        c"the JSON isn't a GeoJSON geometry",
    ),
    (GEOTINI_INVALID_WKB, c"INVALID_WKB", c"the bytes aren't valid WKB"),
    (
        GEOTINI_UNSUPPORTED_GEOMETRY,
        c"UNSUPPORTED_GEOMETRY",
        c"WKB a geotini string can't hold: curves, surfaces, XYM, or an empty point in a MultiPoint",
    ),
    (GEOTINI_INTERNAL_ERROR, c"INTERNAL_ERROR", c"a bug in libgeotini"),
];

fn lookup(code: i32) -> Option<&'static (geotini_status, &'static CStr, &'static CStr)> {
    CODES.iter().find(|c| c.0 as i32 == code)
}

/// Checks an output pointer: not NULL, and aligned for T.
fn out_ptr<T>(p: *mut T) -> R<()> {
    if p.is_null() {
        Err(GEOTINI_NULL_POINTER)
    } else if !p.is_aligned() {
        Err(GEOTINI_INVALID_ARGUMENT)
    } else {
        Ok(())
    }
}

/// Writes `v` through an optional output pointer: nothing if it's NULL.
unsafe fn put_opt<T>(p: *mut T, v: T) {
    if !p.is_null() && p.is_aligned() {
        // SAFETY: the caller gives a pointer to writable memory for a T, or
        // NULL; it's aligned.
        unsafe { p.write(v) }
    }
}

/// An input array of `len` values. NULL is allowed when `len` is 0.
unsafe fn input<'a, T>(p: *const T, len: usize) -> R<&'a [T]> {
    if len == 0 {
        return Ok(&[]);
    }
    if p.is_null() {
        return Err(GEOTINI_NULL_POINTER);
    }
    if !p.is_aligned()
        || len
            .checked_mul(size_of::<T>())
            .map_or(true, |n| n > isize::MAX as usize)
    {
        return Err(GEOTINI_INVALID_ARGUMENT);
    }
    // SAFETY: the caller gives `len` readable values at `p`, which stay
    // valid for the call; NULL, alignment and size were checked above.
    Ok(unsafe { std::slice::from_raw_parts(p, len) })
}

/// An input string of `len` bytes, or up to its NUL for
/// GEOTINI_NUL_TERMINATED.
unsafe fn input_str<'a>(p: *const c_char, len: usize) -> R<&'a [u8]> {
    if len == GEOTINI_NUL_TERMINATED {
        if p.is_null() {
            return Err(GEOTINI_NULL_POINTER);
        }
        // SAFETY: the caller gives a NUL-terminated string.
        return Ok(unsafe { CStr::from_ptr(p) }.to_bytes());
    }
    // SAFETY: as for input().
    unsafe { input(p.cast::<u8>(), len) }
}

/// A geotini string to decode. Its length comes first of all (SPEC.md
/// section 14), in bytes, which is the unit max_length counts for a string
/// (UTF-8 bytes): a string over it is LIMIT_EXCEEDED whatever its bytes are,
/// without being looked at. Then anything that isn't UTF-8 has a byte outside
/// ASCII, which the format refuses with BAD_CHARACTER.
fn geotini_text<'a>(b: &'a [u8], o: &DecodeOptions) -> R<&'a str> {
    if o.max_length.is_some_and(|m| b.len() > m) {
        return Err(GEOTINI_LIMIT_EXCEEDED);
    }
    std::str::from_utf8(b).map_err(|_| GEOTINI_BAD_CHARACTER)
}

fn precision(p: i32, same: bool) -> R<Option<u8>> {
    match p {
        0..=15 => Ok(Some(p as u8)),
        GEOTINI_SAME_PRECISION if same => Ok(None),
        _ => Err(GEOTINI_INVALID_PRECISION),
    }
}

unsafe fn read_options(o: *const geotini_options) -> R<Options> {
    if o.is_null() {
        return Ok(Options::default());
    }
    if !o.is_aligned() {
        return Err(GEOTINI_INVALID_ARGUMENT);
    }
    // SAFETY: a readable geotini_options; every bit pattern is valid.
    let o = unsafe { o.read() };
    Ok(Options {
        precision: precision(o.precision, false)?.unwrap_or(5),
        z_precision: precision(o.z_precision, true)?,
        m_precision: precision(o.m_precision, true)?,
        checksum: match o.checksum {
            0 => Checksum::None,
            1 => Checksum::Full,
            2 => Checksum::Short,
            _ => return Err(GEOTINI_INVALID_ARGUMENT),
        },
        favor: match o.favor {
            0 => Favor::Default,
            1 => Favor::Size,
            2 => Favor::Speed,
            _ => return Err(GEOTINI_INVALID_ARGUMENT),
        },
    })
}

fn checksum_code(c: Checksum) -> i32 {
    (match c {
        Checksum::None => geotini_checksum::GEOTINI_CHECKSUM_NONE,
        Checksum::Full => geotini_checksum::GEOTINI_CHECKSUM_FULL,
        Checksum::Short => geotini_checksum::GEOTINI_CHECKSUM_SHORT,
    }) as i32
}

const DEFAULT_DECODE_OPTIONS: geotini_decode_options = geotini_decode_options {
    require_checksum: 0,
    max_length: GEOTINI_DEFAULT_MAX_LENGTH,
    max_positions: GEOTINI_DEFAULT_MAX_POSITIONS,
};

unsafe fn read_decode_options(o: *const geotini_decode_options) -> R<DecodeOptions> {
    if o.is_null() {
        return Ok(DecodeOptions::new());
    }
    if !o.is_aligned() {
        return Err(GEOTINI_INVALID_ARGUMENT);
    }
    // SAFETY: a readable geotini_decode_options; every bit pattern is valid.
    let o = unsafe { o.read() };
    let limit = |v: u64| (v != GEOTINI_NO_LIMIT).then_some(v);
    Ok(DecodeOptions {
        require_checksum: match o.require_checksum {
            0 => false,
            1 => true,
            _ => return Err(GEOTINI_INVALID_ARGUMENT),
        },
        // A length past what memory can hold is no limit.
        max_length: limit(o.max_length).and_then(|v| usize::try_from(v).ok()),
        max_positions: limit(o.max_positions),
    })
}

fn dim_of(d: i32) -> R<Dim> {
    match d {
        2 => Ok(Dim::Xy),
        3 => Ok(Dim::Xyz),
        4 => Ok(Dim::Xyzm),
        _ => Err(GEOTINI_INVALID_ARGUMENT),
    }
}

/// A geometry type that has a ragged layout (not GeometryCollection).
fn ragged_type(t: i32) -> R<GeometryType> {
    Ok(match t {
        0 => GeometryType::Point,
        1 => GeometryType::LineString,
        2 => GeometryType::Polygon,
        3 => GeometryType::MultiPoint,
        4 => GeometryType::MultiLineString,
        5 => GeometryType::MultiPolygon,
        _ => return Err(GEOTINI_INVALID_ARGUMENT),
    })
}

fn type_code(t: GeometryType) -> i32 {
    t as u8 as i32
}

/// Moves a vector to the C side: NULL for an empty one.
fn give<T>(v: Vec<T>) -> (*mut T, usize) {
    if v.is_empty() {
        return (ptr::null_mut(), 0);
    }
    let b = v.into_boxed_slice();
    let len = b.len();
    (Box::into_raw(b).cast::<T>(), len)
}

/// Takes back what give() moved out.
unsafe fn take<T>(p: *mut T, len: usize) {
    if !p.is_null() {
        // SAFETY: `p` and `len` come from give(), unchanged.
        drop(unsafe { Box::from_raw(ptr::slice_from_raw_parts_mut(p, len)) });
    }
}

/// Moves a string to the C side, NUL-terminated.
fn give_string(s: String) -> R<(*mut c_char, usize)> {
    let len = s.len();
    // Geotini strings are base64url, and serde_json escapes control
    // characters in JSON strings, so there's never a NUL inside.
    let c = CString::new(s).map_err(|_| GEOTINI_INTERNAL_ERROR)?;
    Ok((c.into_raw(), len))
}

thread_local! {
    static ENCODER: RefCell<Encoder> = RefCell::new(Encoder::new());
    static DECODER: RefCell<Decoder> = RefCell::new(Decoder::new());
}

// The library is reentrant: a call that finds this thread's encoder or
// decoder busy (only possible from a callback, which there are none of
// today) uses a fresh one.
fn with_encoder<T>(f: impl FnOnce(&mut Encoder) -> T) -> T {
    ENCODER.with(|e| match e.try_borrow_mut() {
        Ok(mut e) => f(&mut e),
        Err(_) => f(&mut Encoder::new()),
    })
}

/// This thread's decoder, with `o` for this call.
fn with_decoder<T>(o: &DecodeOptions, f: impl FnOnce(&mut Decoder) -> T) -> T {
    DECODER.with(|d| match d.try_borrow_mut() {
        Ok(mut d) => {
            d.set_options(*o);
            f(&mut d)
        }
        Err(_) => f(&mut Decoder::with_options(*o)),
    })
}

// ---------------------------------------------------------------- version and codes

/// The library's version, such as "0.1.0". A static string: don't free it.
#[no_mangle]
pub extern "C" fn geotini_version() -> *const c_char {
    concat!(env!("CARGO_PKG_VERSION"), "\0").as_ptr().cast()
}

/// The version of the geotini format the library reads and writes: 1.
#[no_mangle]
pub extern "C" fn geotini_format_version() -> i32 {
    GEOTINI_FORMAT_VERSION
}

/// The name of a geotini_status code: "OK", "TRUNCATED", "BAD_CHARACTER"
/// and so on, spelled as in SPEC.md section 14 for codes 1 to 13. "UNKNOWN"
/// for a value that isn't a code. A static string: don't free it.
#[no_mangle]
pub extern "C" fn geotini_error_name(code: i32) -> *const c_char {
    catch_unwind(|| lookup(code).map_or(c"UNKNOWN", |c| c.1).as_ptr()).unwrap_or(c"UNKNOWN".as_ptr())
}

/// A short English description of a geotini_status code, such as "the
/// string or value ends too early". "unknown error code" for a value that isn't a
/// code. A static string: don't free it.
#[no_mangle]
pub extern "C" fn geotini_error_message(code: i32) -> *const c_char {
    catch_unwind(|| lookup(code).map_or(c"unknown error code", |c| c.2).as_ptr())
        .unwrap_or(c"unknown error code".as_ptr())
}

/// Sets every field of *options to its default: precision 5, Z and M
/// precision GEOTINI_SAME_PRECISION, GEOTINI_CHECKSUM_NONE,
/// GEOTINI_FAVOR_DEFAULT. Does nothing if options is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_options_init(options: *mut geotini_options) {
    let defaults = geotini_options {
        precision: 5,
        z_precision: GEOTINI_SAME_PRECISION,
        m_precision: GEOTINI_SAME_PRECISION,
        checksum: 0,
        favor: geotini_favor::GEOTINI_FAVOR_DEFAULT as i32,
    };
    // SAFETY: NULL or a writable geotini_options.
    unsafe { put_opt(options, defaults) }
}

/// Sets every field of *options to its default: no check required,
/// max_length GEOTINI_DEFAULT_MAX_LENGTH (2^24 characters) and
/// max_positions GEOTINI_DEFAULT_MAX_POSITIONS (2^20). Does nothing if
/// options is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_options_init(options: *mut geotini_decode_options) {
    // SAFETY: NULL or a writable geotini_decode_options.
    unsafe { put_opt(options, DEFAULT_DECODE_OPTIONS) }
}

// ---------------------------------------------------------------- GeoJSON

/// Encodes a GeoJSON geometry object, given as UTF-8 JSON text, in GeoJSON
/// order ([lng, lat], then z and m).
///
/// json is json_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED.
/// It must be one geometry object: a Feature or FeatureCollection is
/// GEOTINI_INVALID_GEOJSON. Members other than type, coordinates and
/// geometries (such as bbox) are ignored. options may be NULL for the
/// defaults.
///
/// On success, *out is the geotini string, NUL-terminated, and *out_len its
/// length (out_len may be NULL). Free *out with geotini_free_string(). On
/// failure *out is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_geojson(
    json: *const c_char,
    json_len: usize,
    options: *const geotini_options,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above; out_len is NULL or writable.
        unsafe {
            out.write(ptr::null_mut());
            put_opt(out_len, 0);
        }
        // SAFETY: pointer rules of the header.
        let (text, o) = unsafe { (input_str(json, json_len)?, read_options(options)?) };
        let g = geojson::parse(text)?;
        let s = with_encoder(|e| e.encode(&g, &o)).map_err(status)?;
        let (p, n) = give_string(s)?;
        // SAFETY: as above.
        unsafe {
            out.write(p);
            put_opt(out_len, n);
        }
        Ok(())
    })
}

/// Decodes a geotini string to a GeoJSON geometry object, as UTF-8 JSON
/// text in GeoJSON order ([lng, lat], then z and m).
///
/// s is s_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED. Each
/// number in the JSON is the shortest text that reads back as the decoded
/// double, so a JSON parser that rounds correctly gets exactly the doubles
/// the format defines.
///
/// It decodes with the default decoder options; geotini_decode_geojson_with()
/// takes others.
///
/// On success, *out is the JSON, NUL-terminated, and *out_len its length
/// (out_len may be NULL). Free *out with geotini_free_string(). On failure
/// *out is NULL and the result is the string's refusal code.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_geojson(
    s: *const c_char,
    s_len: usize,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    // SAFETY: the same arguments, and NULL options.
    unsafe { geotini_decode_geojson_with(s, s_len, ptr::null(), out, out_len) }
}

/// Like geotini_decode_geojson(), with decoder options: a required check
/// and the limits. options may be NULL for the defaults. A bad option is
/// GEOTINI_INVALID_ARGUMENT, whatever the string.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_geojson_with(
    s: *const c_char,
    s_len: usize,
    options: *const geotini_decode_options,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above; out_len is NULL or writable.
        unsafe {
            out.write(ptr::null_mut());
            put_opt(out_len, 0);
        }
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        // SAFETY: pointer rules of the header.
        let text = geotini_text(unsafe { input_str(s, s_len)? }, &o)?;
        let g = with_decoder(&o, |d| d.decode(text)).map_err(status)?;
        let json = serde_json::to_string(&g).map_err(|_| GEOTINI_INTERNAL_ERROR)?;
        let (p, n) = give_string(json)?;
        // SAFETY: as above.
        unsafe {
            out.write(p);
            put_opt(out_len, n);
        }
        Ok(())
    })
}

/// The canonical string for what a string decodes to (SPEC.md section
/// 16.5): what the canonical encoder (GEOTINI_FAVOR_SIZE) writes for it.
///
/// s is s_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED, read
/// with the decoder options (NULL for the defaults). to is the settings to
/// write at, or NULL:
///
/// - NULL: the string's own precisions and kind of check. A string is
///   canonical when this gives the string back. Those settings are the
///   sender's, though: one Point has a canonical string at each of the 16
///   precisions and with each kind of check.
/// - Not NULL: exactly the canonical encoder's string for the decoded
///   geometry at to's precisions and check, and nothing but the geometry is
///   taken from s. Use this for keys of strings from elsewhere: at settings
///   you fix, one geometry has one string. to->favor must be
///   GEOTINI_FAVOR_DEFAULT or GEOTINI_FAVOR_SIZE (both mean the canonical
///   encoder); GEOTINI_FAVOR_SPEED is GEOTINI_INVALID_ARGUMENT. to is
///   judged before the string is read. A geometry the target can't hold
///   fails as geotini_encode_geojson() does.
///
/// On success, *out is the canonical string, NUL-terminated, and *out_len
/// its length (out_len may be NULL). Free *out with geotini_free_string().
/// On failure *out is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_canonical(
    s: *const c_char,
    s_len: usize,
    options: *const geotini_decode_options,
    to: *const geotini_options,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above; out_len is NULL or writable.
        unsafe {
            out.write(ptr::null_mut());
            put_opt(out_len, 0);
        }
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        let target = if to.is_null() {
            None
        } else {
            // SAFETY: pointer rules of the header.
            Some(unsafe { read_options(to)? })
        };
        // SAFETY: pointer rules of the header.
        let text = geotini_text(unsafe { input_str(s, s_len)? }, &o)?;
        let c = with_decoder(&o, |d| d.canonical(text, target.as_ref())).map_err(status)?;
        let (p, n) = give_string(c)?;
        // SAFETY: as above.
        unsafe {
            out.write(p);
            put_opt(out_len, n);
        }
        Ok(())
    })
}

// ---------------------------------------------------------------- lines

/// Encodes one line, given as flat doubles in polyline order: lat, lng,
/// then z and m when dim is 3 or 4. coords_len is the number of doubles, a
/// multiple of dim (else GEOTINI_DIMENSION_MISMATCH); coords may be NULL
/// when it's 0. Z and M use options->z_precision and m_precision like
/// geotini_encode_geojson().
///
/// It writes the same string as geotini_encode_geojson() of the LineString
/// with the same positions, at every setting.
///
/// On success, *out is the string, NUL-terminated, and *out_len its length
/// (out_len may be NULL). Free *out with geotini_free_string(). On failure
/// *out is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_line(
    coords: *const f64,
    coords_len: usize,
    dim: i32,
    options: *const geotini_options,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above; out_len is NULL or writable.
        unsafe {
            out.write(ptr::null_mut());
            put_opt(out_len, 0);
        }
        let d = dim_of(dim)?;
        // SAFETY: pointer rules of the header.
        let (c, o) = unsafe { (input(coords, coords_len)?, read_options(options)?) };
        let mut s = String::new();
        with_encoder(|e| e.encode_line_into(c, d, &o, &mut s)).map_err(status)?;
        let (p, n) = give_string(s)?;
        // SAFETY: as above.
        unsafe {
            out.write(p);
            put_opt(out_len, n);
        }
        Ok(())
    })
}

/// Decodes a string that holds a LineString into flat doubles in polyline
/// order (lat, lng, then z and m). Any other geometry type is refused with
/// GEOTINI_WRONG_TYPE.
///
/// s is s_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED. On
/// success *out holds the line; free it with geotini_free_line(). On
/// failure *out is zeroed (freeing it is still fine). It decodes with the
/// default decoder options; geotini_decode_line_with() takes others.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_line(s: *const c_char, s_len: usize, out: *mut geotini_line) -> geotini_status {
    // SAFETY: the same arguments, and NULL options.
    unsafe { geotini_decode_line_with(s, s_len, ptr::null(), out) }
}

/// Like geotini_decode_line(), with decoder options (NULL for the
/// defaults). A line counts against max_positions like the LineString it
/// is: its positions plus 2.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_line_with(
    s: *const c_char,
    s_len: usize,
    options: *const geotini_decode_options,
    out: *mut geotini_line,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        let empty = geotini_line {
            coords: ptr::null_mut(),
            len: 0,
            dim: 0,
        };
        // SAFETY: checked above.
        unsafe { out.write(empty) };
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        // SAFETY: pointer rules of the header.
        let text = geotini_text(unsafe { input_str(s, s_len)? }, &o)?;
        let mut flat = Vec::new();
        let (_, dim) = with_decoder(&o, |d| d.decode_line_into(text, &mut flat)).map_err(status)?;
        let (coords, len) = give(flat);
        let line = geotini_line {
            coords,
            len,
            dim: dim.size() as i32,
        };
        // SAFETY: as above.
        unsafe { out.write(line) };
        Ok(())
    })
}

/// Frees a line from geotini_decode_line() and zeroes *line. Does nothing
/// for NULL or a zeroed struct, so freeing twice is safe.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_line(line: *mut geotini_line) {
    let _ = catch_unwind(|| {
        if line.is_null() || !line.is_aligned() {
            return;
        }
        // SAFETY: a geotini_line from geotini_decode_line(), unchanged.
        unsafe {
            let l = line.read();
            take(l.coords, l.len);
            line.write(geotini_line {
                coords: ptr::null_mut(),
                len: 0,
                dim: 0,
            });
        }
    });
}

/// Frees a string from an encode or decode function. Does nothing for
/// NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_string(s: *mut c_char) {
    let _ = catch_unwind(|| {
        if !s.is_null() {
            // SAFETY: a string this library returned, unchanged.
            drop(unsafe { CString::from_raw(s) });
        }
    });
}

// ---------------------------------------------------------------- WKB

/// Encodes WKB straight to a geotini string, without a geometry in between.
///
/// wkb is wkb_len bytes of ISO WKB or PostGIS EWKB, in either byte order,
/// with or without an SRID (which is dropped), and Z and M in either
/// spelling. options may be NULL for the defaults. flags is 0 or
/// GEOTINI_WKB_DROP_M.
///
/// The string is the one geotini_encode_geojson() writes for the same
/// geometry. Bytes that aren't WKB are GEOTINI_INVALID_WKB, and what a
/// string can't hold is GEOTINI_UNSUPPORTED_GEOMETRY, GEOTINI_TOO_DEEP
/// (collections nested more than 32 deep) or GEOTINI_DIMENSION_MISMATCH
/// (positions of different dimensions); the encoder's own codes follow.
/// Options are judged before the bytes.
///
/// On success, *out is the string, NUL-terminated, and *out_len its length
/// (out_len may be NULL). Free *out with geotini_free_string(). On failure
/// *out is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_wkb(
    wkb: *const u8,
    wkb_len: usize,
    options: *const geotini_options,
    flags: i32,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above; out_len is NULL or writable.
        unsafe {
            out.write(ptr::null_mut());
            put_opt(out_len, 0);
        }
        if flags & !GEOTINI_WKB_DROP_M != 0 {
            return Err(GEOTINI_INVALID_ARGUMENT);
        }
        // SAFETY: pointer rules of the header.
        let (b, o) = unsafe { (input(wkb, wkb_len)?, read_options(options)?) };
        let read = ReadOptions::new().with_drop_m(flags & GEOTINI_WKB_DROP_M != 0);
        let mut s = String::new();
        with_encoder(|e| e.encode_wkb_into(b, &read, &o, &mut s)).map_err(wkb_status)?;
        let (p, n) = give_string(s)?;
        // SAFETY: as above.
        unsafe {
            out.write(p);
            put_opt(out_len, n);
        }
        Ok(())
    })
}

/// Decodes a geotini string straight to WKB.
///
/// s is s_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED, read
/// with the decoder options (NULL for the defaults). flags is 0 for
/// little-endian ISO WKB, the kind GDAL, GEOS, GeoPackage and DuckDB use,
/// or a combination of GEOTINI_WKB_BIG_ENDIAN and GEOTINI_WKB_EWKB. srid is
/// written with GEOTINI_WKB_EWKB when it isn't 0, and must be 0 without it.
///
/// Positions have the dimension the string's header says: an empty
/// geometry is 2D, and the empty point is all NaN, as GEOS, GDAL and
/// PostGIS write it.
///
/// On success, *out is the WKB and *out_len its length; free it with
/// geotini_free_wkb(*out, *out_len). On failure *out is NULL, *out_len 0,
/// and the result is the string's refusal code.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_wkb(
    s: *const c_char,
    s_len: usize,
    options: *const geotini_decode_options,
    flags: i32,
    srid: i32,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        out_ptr(out_len)?;
        // SAFETY: checked above.
        unsafe {
            out.write(ptr::null_mut());
            out_len.write(0);
        }
        let w = wkb_write_options(flags, srid)?;
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        // SAFETY: pointer rules of the header.
        let text = geotini_text(unsafe { input_str(s, s_len)? }, &o)?;
        let mut b = Vec::new();
        with_decoder(&o, |d| d.decode_wkb_into(text, &w, &mut b)).map_err(status)?;
        // WKB is never empty, so give() never gives NULL here.
        let (p, n) = give(b);
        // SAFETY: as above.
        unsafe {
            out.write(p);
            out_len.write(n);
        }
        Ok(())
    })
}

/// The WKB geotini_decode_wkb() writes for its flags and srid.
fn wkb_write_options(flags: i32, srid: i32) -> R<WriteOptions> {
    if flags & !(GEOTINI_WKB_BIG_ENDIAN | GEOTINI_WKB_EWKB) != 0 || (flags & GEOTINI_WKB_EWKB == 0 && srid != 0) {
        return Err(GEOTINI_INVALID_ARGUMENT);
    }
    Ok(WriteOptions {
        byte_order: if flags & GEOTINI_WKB_BIG_ENDIAN != 0 {
            ByteOrder::Big
        } else {
            ByteOrder::Little
        },
        flavor: if flags & GEOTINI_WKB_EWKB != 0 {
            Flavor::Ewkb {
                srid: (srid != 0).then_some(srid),
            }
        } else {
            Flavor::Iso
        },
    })
}

/// Frees WKB from geotini_decode_wkb(), with the length it gave. Does
/// nothing for NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_wkb(wkb: *mut u8, len: usize) {
    let _ = catch_unwind(|| {
        // SAFETY: WKB this library returned, with its length, unchanged.
        unsafe { take(wkb, len) };
    });
}

// ---------------------------------------------------------------- header

/// Reads a string's header: its geometry type, dimension, precisions and
/// check. The header and the check are judged; the rest of the string
/// isn't, so a string that peeks fine can still be refused by a decoder.
///
/// s is s_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED. On
/// failure *out is zeroed. It reads with the default decoder options;
/// geotini_peek_with() takes others.
#[no_mangle]
pub unsafe extern "C" fn geotini_peek(s: *const c_char, s_len: usize, out: *mut geotini_info) -> geotini_status {
    // SAFETY: the same arguments, and NULL options.
    unsafe { geotini_peek_with(s, s_len, ptr::null(), out) }
}

/// Like geotini_peek(), with decoder options (NULL for the defaults): a
/// string longer than max_length, or without a check when one is
/// required, is refused as a decoder refuses it.
#[no_mangle]
pub unsafe extern "C" fn geotini_peek_with(
    s: *const c_char,
    s_len: usize,
    options: *const geotini_decode_options,
    out: *mut geotini_info,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above.
        unsafe { out.write(geotini_info::default()) };
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        // SAFETY: pointer rules of the header.
        let text = geotini_text(unsafe { input_str(s, s_len)? }, &o)?;
        let info = with_decoder(&o, |d| d.peek(text)).map_err(status)?;
        let p = |x: Option<u8>| x.map_or(GEOTINI_SAME_PRECISION, i32::from);
        let i = geotini_info {
            geometry_type: type_code(info.geometry_type),
            dim: info.dim.size() as i32,
            precision: i32::from(info.precision),
            z_precision: p(info.z_precision),
            m_precision: p(info.m_precision),
            checksum: checksum_code(info.checksum),
        };
        // SAFETY: as above.
        unsafe { out.write(i) };
        Ok(())
    })
}

// ---------------------------------------------------------------- batches

fn empty_strings() -> geotini_strings {
    geotini_strings {
        text: ptr::null_mut(),
        text_len: 0,
        ends: ptr::null_mut(),
        count: 0,
    }
}

fn give_strings(text: String, ends: Vec<usize>) -> R<geotini_strings> {
    let (text, text_len) = give_string(text)?;
    let (ends, count) = give(ends);
    Ok(geotini_strings {
        text,
        text_len,
        ends,
        count,
    })
}

/// Validates the out and error_index arguments of a batch call and resets
/// them.
unsafe fn batch_start<T>(out: *mut T, empty: T, error_index: *mut usize) -> R<()> {
    // SAFETY: NULL or writable.
    unsafe { put_opt(error_index, GEOTINI_NO_INDEX) };
    out_ptr(out)?;
    // SAFETY: checked above.
    unsafe { out.write(empty) };
    Ok(())
}

/// Encodes many geometries of one type from flat buffers, in GeoJSON order
/// (see geotini_ragged for the layout). One string per geometry, all in
/// *out.
///
/// - geometry_type: a geotini_geometry_type value other than
///   GEOTINI_GEOMETRYCOLLECTION.
/// - dim: 2, 3 or 4 values per position.
/// - coords: coords_len doubles. For the Point type, a position of NaN
///   values is the empty point.
/// - offsets: n_offsets pointers to the offset arrays, innermost first, and
///   offsets_lens their lengths. Both may be NULL when n_offsets is 0.
/// - options: NULL for the defaults.
///
/// On success *out holds the strings; free it with geotini_free_strings().
/// On failure *out is zeroed, and *error_index (if error_index isn't NULL)
/// is the geometry that failed, or GEOTINI_NO_INDEX when the error is about
/// the arguments.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_ragged(
    geometry_type: i32,
    dim: i32,
    coords: *const f64,
    coords_len: usize,
    offsets: *const *const i64,
    offsets_lens: *const usize,
    n_offsets: usize,
    options: *const geotini_options,
    out: *mut geotini_strings,
    error_index: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { batch_start(out, empty_strings(), error_index)? };
        let ty = ragged_type(geometry_type)?;
        let d = dim_of(dim)?;
        // SAFETY: pointer rules of the header.
        let (c, o) = unsafe { (input(coords, coords_len)?, read_options(options)?) };
        if n_offsets > 3 {
            return Err(GEOTINI_INVALID_OFFSETS);
        }
        // SAFETY: pointer rules of the header.
        let (ptrs, lens) = unsafe { (input(offsets, n_offsets)?, input(offsets_lens, n_offsets)?) };
        let mut levels: Vec<&[i64]> = Vec::with_capacity(n_offsets);
        for (&p, &n) in ptrs.iter().zip(lens) {
            // SAFETY: each pointer holds its length's values.
            levels.push(unsafe { input(p, n)? });
        }
        let arr = RaggedRef::new(ty, d, c, &levels).map_err(status)?;
        let (mut text, mut ends) = (String::new(), Vec::new());
        with_encoder(|e| e.encode_ragged_into(&arr, &o, &mut text, &mut ends)).map_err(|e| {
            // SAFETY: NULL or writable.
            unsafe { put_opt(error_index, e.index) };
            status(e.error)
        })?;
        let s = give_strings(text, ends)?;
        // SAFETY: checked in batch_start().
        unsafe { out.write(s) };
        Ok(())
    })
}

/// Encodes many lines, like geotini_encode_line() for each: coords holds
/// every line's doubles one after the other in polyline order (lat, lng,
/// then z and m), and line i is positions offsets[i] to offsets[i + 1].
/// offsets has offsets_len values: one more than the number of lines,
/// starting at 0 or more, never decreasing, at most coords_len / dim.
///
/// On success *out holds the strings; free it with geotini_free_strings().
/// On failure *out is zeroed and *error_index (if error_index isn't NULL)
/// is the line that failed, or GEOTINI_NO_INDEX.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_lines(
    coords: *const f64,
    coords_len: usize,
    dim: i32,
    offsets: *const i64,
    offsets_len: usize,
    options: *const geotini_options,
    out: *mut geotini_strings,
    error_index: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { batch_start(out, empty_strings(), error_index)? };
        let d = dim_of(dim)?;
        // SAFETY: pointer rules of the header.
        let (c, offs, o) = unsafe {
            (
                input(coords, coords_len)?,
                input(offsets, offsets_len)?,
                read_options(options)?,
            )
        };
        if c.len() % d.size() != 0 {
            return Err(GEOTINI_DIMENSION_MISMATCH);
        }
        let (mut text, mut ends) = (String::new(), Vec::new());
        with_encoder(|e| e.encode_lines_into(c, d, offs, &o, &mut text, &mut ends)).map_err(|e| {
            // The crate reports bad offsets as item 0; they're no item's.
            let index = if e.error == Error::InvalidOffsets {
                GEOTINI_NO_INDEX
            } else {
                e.index
            };
            // SAFETY: NULL or writable.
            unsafe { put_opt(error_index, index) };
            status(e.error)
        })?;
        let s = give_strings(text, ends)?;
        // SAFETY: checked in batch_start().
        unsafe { out.write(s) };
        Ok(())
    })
}

/// Frees the strings from a batch encoder and zeroes *strings. Does nothing
/// for NULL or a zeroed struct.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_strings(strings: *mut geotini_strings) {
    let _ = catch_unwind(|| {
        if strings.is_null() || !strings.is_aligned() {
            return;
        }
        // SAFETY: a geotini_strings from a batch encoder, unchanged.
        unsafe {
            let s = strings.read();
            if !s.text.is_null() {
                drop(CString::from_raw(s.text));
            }
            take(s.ends, s.count);
            strings.write(empty_strings());
        }
    });
}

fn empty_ragged() -> geotini_ragged {
    geotini_ragged {
        geometry_type: 0,
        dim: 0,
        coords: ptr::null_mut(),
        coords_len: 0,
        offsets: [ptr::null_mut(); 3],
        offsets_len: [0; 3],
        n_offsets: 0,
    }
}

/// The multi type of a type: MultiPoint for Point and so on.
fn multi(t: GeometryType) -> GeometryType {
    match t {
        GeometryType::Point => GeometryType::MultiPoint,
        GeometryType::LineString => GeometryType::MultiLineString,
        GeometryType::Polygon => GeometryType::MultiPolygon,
        t => t,
    }
}

/// The array type and dimension for these strings, from their headers when
/// not given: their common type (a mix of X and MultiX gives MultiX), and
/// their largest dimension (an empty geometry's header says 2D whatever its
/// column). An error comes with the index of its string.
fn infer(
    strings: &[&[u8]],
    ty: Option<GeometryType>,
    dim: Option<Dim>,
    o: &DecodeOptions,
    values: bool,
) -> Result<(GeometryType, Dim), (usize, geotini_status)> {
    if let (Some(t), Some(d)) = (ty, dim) {
        return Ok((t, d));
    }
    let (mut t, mut d) = (ty, dim);
    with_decoder(o, |dec| {
        for (i, s) in strings.iter().enumerate() {
            let info: Info = if values {
                dec.peek_bytes(s).map_err(status)
            } else {
                geotini_text(s, o).and_then(|s| dec.peek(s).map_err(status))
            }
            .map_err(|c| (i, c))?;
            if ty.is_none() {
                let it = info.geometry_type;
                t = match t {
                    _ if it == GeometryType::GeometryCollection => return Err((i, GEOTINI_WRONG_TYPE)),
                    None => Some(it),
                    Some(cur) if cur == it => Some(cur),
                    Some(cur) if multi(cur) == multi(it) => Some(multi(it)),
                    Some(_) => return Err((i, GEOTINI_WRONG_TYPE)),
                };
            }
            if dim.is_none() && d.map_or(true, |x| x.size() < info.dim.size()) {
                d = Some(info.dim);
            }
        }
        Ok((t.unwrap_or(GeometryType::Point), d.unwrap_or(Dim::Xy)))
    })
}

/// Decodes many strings into one array of flat buffers (see geotini_ragged
/// for the layout).
///
/// - strings: count pointers to the strings. lens gives their lengths; if
///   lens is NULL, every string is NUL-terminated (a length of
///   GEOTINI_NUL_TERMINATED does the same for one string). Both may be NULL
///   when count is 0.
/// - geometry_type: the array's type, or GEOTINI_AUTO for the strings'
///   common type: their own type if they all have one, MultiX for a mix of
///   X and MultiX. With no strings that's Point. A Point goes into a
///   MultiPoint array, a LineString into a MultiLineString one and a
///   Polygon into a MultiPolygon one. A GeometryCollection fits no array
///   (GEOTINI_WRONG_TYPE), nor does a type that doesn't match.
/// - dim: 2, 3 or 4, or 0 for the largest dimension among the strings. A
///   string with no positions (an empty geometry) fits any dimension, since
///   its header says 2D whatever column it came from; any other string of
///   another dimension is GEOTINI_DIMENSION_MISMATCH.
///
/// On success *out holds the array; free it with geotini_free_ragged(). On
/// failure *out is zeroed, and *error_index (if error_index isn't NULL) is
/// the string that failed, or GEOTINI_NO_INDEX when the error is about the
/// arguments. It decodes with the default decoder options;
/// geotini_decode_ragged_with() takes others.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_ragged(
    strings: *const *const c_char,
    lens: *const usize,
    count: usize,
    geometry_type: i32,
    dim: i32,
    out: *mut geotini_ragged,
    error_index: *mut usize,
) -> geotini_status {
    // SAFETY: the same arguments, and NULL options.
    unsafe { geotini_decode_ragged_with(strings, lens, count, geometry_type, dim, ptr::null(), out, error_index) }
}

/// Like geotini_decode_ragged(), with decoder options (NULL for the
/// defaults), which hold for each string on its own: max_positions limits
/// what one string holds, not the array.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_ragged_with(
    strings: *const *const c_char,
    lens: *const usize,
    count: usize,
    geometry_type: i32,
    dim: i32,
    options: *const geotini_decode_options,
    out: *mut geotini_ragged,
    error_index: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { batch_start(out, empty_ragged(), error_index)? };
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        let ty = match geometry_type {
            GEOTINI_AUTO => None,
            t => Some(ragged_type(t)?),
        };
        let d = match dim {
            0 => None,
            d => Some(dim_of(d)?),
        };
        // SAFETY: pointer rules of the header.
        let ptrs = unsafe { input(strings, count)? };
        let lens = if lens.is_null() {
            None
        } else {
            // SAFETY: as above.
            Some(unsafe { input(lens, count)? })
        };
        let mut texts: Vec<&[u8]> = Vec::with_capacity(count);
        for (i, &p) in ptrs.iter().enumerate() {
            let n = lens.map_or(GEOTINI_NUL_TERMINATED, |l| l[i]);
            // SAFETY: each pointer holds its string.
            let t = unsafe { input_str(p, n) }.inspect_err(|_| {
                // SAFETY: NULL or writable.
                unsafe { put_opt(error_index, i) }
            })?;
            texts.push(t);
        }
        let fail = |i: usize, code: geotini_status| {
            // SAFETY: NULL or writable.
            unsafe { put_opt(error_index, i) };
            code
        };
        let (t, d) = infer(&texts, ty, d, &o, false).map_err(|(i, c)| fail(i, c))?;
        let mut arr = RaggedArray::new(t, d).map_err(status)?;
        with_decoder(&o, |dec| {
            for (i, s) in texts.iter().enumerate() {
                let s = geotini_text(s, &o).map_err(|c| fail(i, c))?;
                dec.decode_ragged_push(s, &mut arr).map_err(|e| fail(i, status(e)))?;
            }
            Ok(())
        })?;
        // SAFETY: checked in batch_start().
        unsafe { out.write(give_ragged(arr)) };
        Ok(())
    })
}

/// Moves an array to the C side.
fn give_ragged(arr: RaggedArray) -> geotini_ragged {
    let mut r = empty_ragged();
    r.geometry_type = type_code(arr.geometry_type);
    r.dim = arr.dim.size() as i32;
    r.n_offsets = arr.offsets.len();
    (r.coords, r.coords_len) = give(arr.coords);
    for (k, o) in arr.offsets.into_iter().enumerate() {
        (r.offsets[k], r.offsets_len[k]) = give(o);
    }
    r
}

/// Frees an array from geotini_decode_ragged() and zeroes *ragged. Does
/// nothing for NULL or a zeroed struct.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_ragged(ragged: *mut geotini_ragged) {
    let _ = catch_unwind(|| {
        if ragged.is_null() || !ragged.is_aligned() {
            return;
        }
        // SAFETY: a geotini_ragged from geotini_decode_ragged(), unchanged.
        unsafe {
            let r = ragged.read();
            take(r.coords, r.coords_len);
            for k in 0..3 {
                take(r.offsets[k], r.offsets_len[k]);
            }
            ragged.write(empty_ragged());
        }
    });
}

// ---------------------------------------------------------------- the binary form

// SPEC.md section 23. A binary value holds the bits of a string 8 to a byte,
// in about three quarters of the room, for a BLOB or bytea column, a cache
// or a binary message. Each function here is a function above for values:
// it takes a value as const uint8_t * and a length, and gives one as a
// uint8_t * buffer and its length, which geotini_free_bytes() frees. A value
// has no terminator and can hold any byte, so every length is explicit and
// GEOTINI_NUL_TERMINATED isn't one. A value is refused with the codes a
// string is, except that max_length counts bytes and no value is
// GEOTINI_BAD_CHARACTER.

/// Checks a byte output and its length, and resets them.
unsafe fn bytes_start(out: *mut *mut u8, out_len: *mut usize) -> R<()> {
    out_ptr(out)?;
    out_ptr(out_len)?;
    // SAFETY: checked above.
    unsafe {
        out.write(ptr::null_mut());
        out_len.write(0);
    }
    Ok(())
}

/// Moves bytes to the C side. A value is never empty, so this never gives
/// NULL for one.
unsafe fn put_bytes(out: *mut *mut u8, out_len: *mut usize, b: Vec<u8>) {
    let (p, n) = give(b);
    // SAFETY: checked by bytes_start().
    unsafe {
        out.write(p);
        out_len.write(n);
    }
}

/// Checks a string output and its optional length, and resets them.
unsafe fn string_start(out: *mut *mut c_char, out_len: *mut usize) -> R<()> {
    out_ptr(out)?;
    // SAFETY: checked above; out_len is NULL or writable.
    unsafe {
        out.write(ptr::null_mut());
        put_opt(out_len, 0);
    }
    Ok(())
}

/// Moves a string to the C side, NUL-terminated.
unsafe fn put_string(out: *mut *mut c_char, out_len: *mut usize, s: String) -> R<()> {
    let (p, n) = give_string(s)?;
    // SAFETY: checked by string_start().
    unsafe {
        out.write(p);
        put_opt(out_len, n);
    }
    Ok(())
}

/// Encodes a GeoJSON geometry object as a binary value (SPEC.md section
/// 23): the bits geotini_encode_geojson() writes as a string, 8 to a byte,
/// then the value's own check when options asks for one (4 bytes for
/// GEOTINI_CHECKSUM_FULL, 2 for GEOTINI_CHECKSUM_SHORT).
///
/// json is json_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED.
/// options may be NULL for the defaults.
///
/// On success, *out is the value and *out_len its length; free it with
/// geotini_free_bytes(*out, *out_len). On failure *out is NULL and *out_len
/// 0.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_geojson_bytes(
    json: *const c_char,
    json_len: usize,
    options: *const geotini_options,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { bytes_start(out, out_len)? };
        // SAFETY: pointer rules of the header.
        let (text, o) = unsafe { (input_str(json, json_len)?, read_options(options)?) };
        let g = geojson::parse(text)?;
        let b = with_encoder(|e| e.encode_bytes(&g, &o)).map_err(status)?;
        // SAFETY: checked by bytes_start().
        unsafe { put_bytes(out, out_len, b) };
        Ok(())
    })
}

/// Decodes a binary value to a GeoJSON geometry object, as
/// geotini_decode_geojson_with() decodes a string: UTF-8 JSON text in
/// GeoJSON order, each number the shortest text that reads back as the
/// decoded double.
///
/// value is value_len bytes, read with the decoder options (NULL for the
/// defaults); max_length counts bytes. On success, *out is the JSON,
/// NUL-terminated, and *out_len its length (out_len may be NULL). Free *out
/// with geotini_free_string(). On failure *out is NULL and the result is
/// the value's refusal code.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_geojson_bytes(
    value: *const u8,
    value_len: usize,
    options: *const geotini_decode_options,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { string_start(out, out_len)? };
        // SAFETY: pointer rules of the header.
        let (v, o) = unsafe { (input(value, value_len)?, read_decode_options(options)?) };
        let g = with_decoder(&o, |d| d.decode_bytes(v)).map_err(status)?;
        let json = serde_json::to_string(&g).map_err(|_| GEOTINI_INTERNAL_ERROR)?;
        // SAFETY: checked by string_start().
        unsafe { put_string(out, out_len, json) }
    })
}

/// The canonical value for what a binary value decodes to: what the
/// canonical encoder (GEOTINI_FAVOR_SIZE) writes for it, as
/// geotini_canonical() gives for a string. With to NULL it's at the value's
/// own precisions and kind of check, so a value is canonical when this
/// gives it back; with to, at to's settings, judged before the value is
/// read.
///
/// value is value_len bytes, read with the decoder options (NULL for the
/// defaults). On success, *out is the canonical value and *out_len its
/// length; free it with geotini_free_bytes(). On failure *out is NULL and
/// *out_len 0.
#[no_mangle]
pub unsafe extern "C" fn geotini_canonical_bytes(
    value: *const u8,
    value_len: usize,
    options: *const geotini_decode_options,
    to: *const geotini_options,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { bytes_start(out, out_len)? };
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        let target = if to.is_null() {
            None
        } else {
            // SAFETY: pointer rules of the header.
            Some(unsafe { read_options(to)? })
        };
        // SAFETY: pointer rules of the header.
        let v = unsafe { input(value, value_len)? };
        let c = with_decoder(&o, |d| d.canonical_bytes(v, target.as_ref())).map_err(status)?;
        // SAFETY: checked by bytes_start().
        unsafe { put_bytes(out, out_len, c) };
        Ok(())
    })
}

/// Encodes one line, as geotini_encode_line() does, as a binary value: the
/// same value as geotini_encode_geojson_bytes() of the LineString with the
/// same positions. Free *out with geotini_free_bytes(*out, *out_len).
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_line_bytes(
    coords: *const f64,
    coords_len: usize,
    dim: i32,
    options: *const geotini_options,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { bytes_start(out, out_len)? };
        let d = dim_of(dim)?;
        // SAFETY: pointer rules of the header.
        let (c, o) = unsafe { (input(coords, coords_len)?, read_options(options)?) };
        let mut b = Vec::new();
        with_encoder(|e| e.encode_line_bytes_into(c, d, &o, &mut b)).map_err(status)?;
        // SAFETY: checked by bytes_start().
        unsafe { put_bytes(out, out_len, b) };
        Ok(())
    })
}

/// Decodes a binary value that holds a LineString, as
/// geotini_decode_line_with() decodes a string. value is value_len bytes,
/// read with the decoder options (NULL for the defaults). On success *out
/// holds the line; free it with geotini_free_line(). On failure *out is
/// zeroed.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_line_bytes(
    value: *const u8,
    value_len: usize,
    options: *const geotini_decode_options,
    out: *mut geotini_line,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        let empty = geotini_line {
            coords: ptr::null_mut(),
            len: 0,
            dim: 0,
        };
        // SAFETY: checked above.
        unsafe { out.write(empty) };
        // SAFETY: pointer rules of the header.
        let (v, o) = unsafe { (input(value, value_len)?, read_decode_options(options)?) };
        let mut flat = Vec::new();
        let (_, dim) = with_decoder(&o, |d| d.decode_line_bytes_into(v, &mut flat)).map_err(status)?;
        let (coords, len) = give(flat);
        let line = geotini_line {
            coords,
            len,
            dim: dim.size() as i32,
        };
        // SAFETY: as above.
        unsafe { out.write(line) };
        Ok(())
    })
}

/// Encodes WKB straight to a binary value, as geotini_encode_wkb() does to
/// a string, with the same flags. Free *out with geotini_free_bytes(*out,
/// *out_len).
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_wkb_bytes(
    wkb: *const u8,
    wkb_len: usize,
    options: *const geotini_options,
    flags: i32,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { bytes_start(out, out_len)? };
        if flags & !GEOTINI_WKB_DROP_M != 0 {
            return Err(GEOTINI_INVALID_ARGUMENT);
        }
        // SAFETY: pointer rules of the header.
        let (b, o) = unsafe { (input(wkb, wkb_len)?, read_options(options)?) };
        let read = ReadOptions::new().with_drop_m(flags & GEOTINI_WKB_DROP_M != 0);
        let mut v = Vec::new();
        with_encoder(|e| e.encode_wkb_bytes_into(b, &read, &o, &mut v)).map_err(wkb_status)?;
        // SAFETY: checked by bytes_start().
        unsafe { put_bytes(out, out_len, v) };
        Ok(())
    })
}

/// Decodes a binary value straight to WKB, as geotini_decode_wkb() decodes
/// a string, with the same flags and srid. value is value_len bytes, read
/// with the decoder options (NULL for the defaults). Free *out with
/// geotini_free_bytes(*out, *out_len) (or geotini_free_wkb()).
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_wkb_bytes(
    value: *const u8,
    value_len: usize,
    options: *const geotini_decode_options,
    flags: i32,
    srid: i32,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { bytes_start(out, out_len)? };
        let w = wkb_write_options(flags, srid)?;
        // SAFETY: pointer rules of the header.
        let (v, o) = unsafe { (input(value, value_len)?, read_decode_options(options)?) };
        let mut b = Vec::new();
        with_decoder(&o, |d| d.decode_wkb_bytes_into(v, &w, &mut b)).map_err(status)?;
        // SAFETY: checked by bytes_start().
        unsafe { put_bytes(out, out_len, b) };
        Ok(())
    })
}

/// Reads a binary value's header, as geotini_peek_with() reads a string's:
/// its type, dimension, precisions and check, with the check verified.
/// value is value_len bytes, read with the decoder options (NULL for the
/// defaults). On failure *out is zeroed.
#[no_mangle]
pub unsafe extern "C" fn geotini_peek_bytes(
    value: *const u8,
    value_len: usize,
    options: *const geotini_decode_options,
    out: *mut geotini_info,
) -> geotini_status {
    guard(|| {
        out_ptr(out)?;
        // SAFETY: checked above.
        unsafe { out.write(geotini_info::default()) };
        // SAFETY: pointer rules of the header.
        let (v, o) = unsafe { (input(value, value_len)?, read_decode_options(options)?) };
        let info = with_decoder(&o, |d| d.peek_bytes(v)).map_err(status)?;
        // SAFETY: as above.
        unsafe { out.write(info_of(&info)) };
        Ok(())
    })
}

fn info_of(info: &Info) -> geotini_info {
    let p = |x: Option<u8>| x.map_or(GEOTINI_SAME_PRECISION, i32::from);
    geotini_info {
        geometry_type: type_code(info.geometry_type),
        dim: info.dim.size() as i32,
        precision: i32::from(info.precision),
        z_precision: p(info.z_precision),
        m_precision: p(info.m_precision),
        checksum: checksum_code(info.checksum),
    }
}

/// The binary value of a string (SPEC.md section 23.6): its bits 8 to a
/// byte, and the value's own check if the string has one. A conversion is
/// a decode: the string is read with the decoder options (NULL for the
/// defaults; max_length counts its characters), and one that's refused is
/// refused here with the same code.
///
/// s is s_len bytes, or NUL-terminated with GEOTINI_NUL_TERMINATED. On
/// success, *out is the value and *out_len its length; free it with
/// geotini_free_bytes(). On failure *out is NULL and *out_len 0.
#[no_mangle]
pub unsafe extern "C" fn geotini_to_bytes(
    s: *const c_char,
    s_len: usize,
    options: *const geotini_decode_options,
    out: *mut *mut u8,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { bytes_start(out, out_len)? };
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        // SAFETY: pointer rules of the header.
        let text = geotini_text(unsafe { input_str(s, s_len)? }, &o)?;
        let mut b = Vec::new();
        with_decoder(&o, |d| d.to_bytes_into(text, &mut b)).map_err(status)?;
        // SAFETY: checked by bytes_start().
        unsafe { put_bytes(out, out_len, b) };
        Ok(())
    })
}

/// The string of a binary value (SPEC.md section 23.6): its bits 6 to a
/// character, and the string's own check if the value has one. The value
/// is read with the decoder options (NULL for the defaults; max_length
/// counts its bytes), and one that's refused is refused here with the same
/// code.
///
/// value is value_len bytes. On success, *out is the string,
/// NUL-terminated, and *out_len its length (out_len may be NULL). Free *out
/// with geotini_free_string(). On failure *out is NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_from_bytes(
    value: *const u8,
    value_len: usize,
    options: *const geotini_decode_options,
    out: *mut *mut c_char,
    out_len: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { string_start(out, out_len)? };
        // SAFETY: pointer rules of the header.
        let (v, o) = unsafe { (input(value, value_len)?, read_decode_options(options)?) };
        let mut s = String::new();
        with_decoder(&o, |d| d.from_bytes_into(v, &mut s)).map_err(status)?;
        // SAFETY: checked by string_start().
        unsafe { put_string(out, out_len, s) }
    })
}

/// Frees bytes from a function of the binary form (or WKB from
/// geotini_decode_wkb()), with the length it gave. Does nothing for NULL.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_bytes(bytes: *mut u8, len: usize) {
    let _ = catch_unwind(|| {
        // SAFETY: bytes this library returned, with their length, unchanged.
        unsafe { take(bytes, len) };
    });
}

fn empty_values() -> geotini_values {
    geotini_values {
        data: ptr::null_mut(),
        data_len: 0,
        ends: ptr::null_mut(),
        count: 0,
    }
}

fn give_values(data: Vec<u8>, ends: Vec<usize>) -> geotini_values {
    let (data, data_len) = give(data);
    let (ends, count) = give(ends);
    geotini_values {
        data,
        data_len,
        ends,
        count,
    }
}

/// Encodes many geometries of one type from flat buffers as binary values,
/// as geotini_encode_ragged() does as strings, with the same arguments. On
/// success *out holds the values; free it with geotini_free_values(). On
/// failure *out is zeroed, and *error_index (if error_index isn't NULL) is
/// the geometry that failed, or GEOTINI_NO_INDEX.
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_ragged_bytes(
    geometry_type: i32,
    dim: i32,
    coords: *const f64,
    coords_len: usize,
    offsets: *const *const i64,
    offsets_lens: *const usize,
    n_offsets: usize,
    options: *const geotini_options,
    out: *mut geotini_values,
    error_index: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { batch_start(out, empty_values(), error_index)? };
        let ty = ragged_type(geometry_type)?;
        let d = dim_of(dim)?;
        // SAFETY: pointer rules of the header.
        let (c, o) = unsafe { (input(coords, coords_len)?, read_options(options)?) };
        if n_offsets > 3 {
            return Err(GEOTINI_INVALID_OFFSETS);
        }
        // SAFETY: pointer rules of the header.
        let (ptrs, lens) = unsafe { (input(offsets, n_offsets)?, input(offsets_lens, n_offsets)?) };
        let mut levels: Vec<&[i64]> = Vec::with_capacity(n_offsets);
        for (&p, &n) in ptrs.iter().zip(lens) {
            // SAFETY: each pointer holds its length's values.
            levels.push(unsafe { input(p, n)? });
        }
        let arr = RaggedRef::new(ty, d, c, &levels).map_err(status)?;
        let (mut data, mut ends) = (Vec::new(), Vec::new());
        with_encoder(|e| e.encode_ragged_bytes_into(&arr, &o, &mut data, &mut ends)).map_err(|e| {
            // SAFETY: NULL or writable.
            unsafe { put_opt(error_index, e.index) };
            status(e.error)
        })?;
        // SAFETY: checked in batch_start().
        unsafe { out.write(give_values(data, ends)) };
        Ok(())
    })
}

/// Encodes many lines as binary values, as geotini_encode_lines() does as
/// strings, with the same arguments. On success *out holds the values; free
/// it with geotini_free_values().
#[no_mangle]
pub unsafe extern "C" fn geotini_encode_lines_bytes(
    coords: *const f64,
    coords_len: usize,
    dim: i32,
    offsets: *const i64,
    offsets_len: usize,
    options: *const geotini_options,
    out: *mut geotini_values,
    error_index: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { batch_start(out, empty_values(), error_index)? };
        let d = dim_of(dim)?;
        // SAFETY: pointer rules of the header.
        let (c, offs, o) = unsafe {
            (
                input(coords, coords_len)?,
                input(offsets, offsets_len)?,
                read_options(options)?,
            )
        };
        if c.len() % d.size() != 0 {
            return Err(GEOTINI_DIMENSION_MISMATCH);
        }
        let (mut data, mut ends) = (Vec::new(), Vec::new());
        with_encoder(|e| e.encode_lines_bytes_into(c, d, offs, &o, &mut data, &mut ends)).map_err(|e| {
            let index = if e.error == Error::InvalidOffsets {
                GEOTINI_NO_INDEX
            } else {
                e.index
            };
            // SAFETY: NULL or writable.
            unsafe { put_opt(error_index, index) };
            status(e.error)
        })?;
        // SAFETY: checked in batch_start().
        unsafe { out.write(give_values(data, ends)) };
        Ok(())
    })
}

/// Frees the values from a batch encoder and zeroes *values. Does nothing
/// for NULL or a zeroed struct.
#[no_mangle]
pub unsafe extern "C" fn geotini_free_values(values: *mut geotini_values) {
    let _ = catch_unwind(|| {
        if values.is_null() || !values.is_aligned() {
            return;
        }
        // SAFETY: a geotini_values from a batch encoder, unchanged.
        unsafe {
            let v = values.read();
            take(v.data, v.data_len);
            take(v.ends, v.count);
            values.write(empty_values());
        }
    });
}

/// Decodes many binary values into one array of flat buffers, as
/// geotini_decode_ragged_with() decodes strings, with the same rules for
/// geometry_type, dim and options.
///
/// - values: count pointers to the values, and lens their lengths. Both
///   may be NULL when count is 0; lens can't be NULL otherwise, since a
///   value has no terminator.
///
/// On success *out holds the array; free it with geotini_free_ragged(). On
/// failure *out is zeroed, and *error_index (if error_index isn't NULL) is
/// the value that failed, or GEOTINI_NO_INDEX.
#[no_mangle]
pub unsafe extern "C" fn geotini_decode_ragged_bytes(
    values: *const *const u8,
    lens: *const usize,
    count: usize,
    geometry_type: i32,
    dim: i32,
    options: *const geotini_decode_options,
    out: *mut geotini_ragged,
    error_index: *mut usize,
) -> geotini_status {
    guard(|| {
        // SAFETY: pointer rules of the header.
        unsafe { batch_start(out, empty_ragged(), error_index)? };
        // SAFETY: pointer rules of the header.
        let o = unsafe { read_decode_options(options)? };
        let ty = match geometry_type {
            GEOTINI_AUTO => None,
            t => Some(ragged_type(t)?),
        };
        let d = match dim {
            0 => None,
            d => Some(dim_of(d)?),
        };
        // SAFETY: pointer rules of the header.
        let (ptrs, lens) = unsafe { (input(values, count)?, input(lens, count)?) };
        let fail = |i: usize, code: geotini_status| {
            // SAFETY: NULL or writable.
            unsafe { put_opt(error_index, i) };
            code
        };
        let mut vals: Vec<&[u8]> = Vec::with_capacity(count);
        for (i, (&p, &n)) in ptrs.iter().zip(lens).enumerate() {
            // SAFETY: each pointer holds its value's bytes.
            vals.push(unsafe { input(p, n) }.map_err(|c| fail(i, c))?);
        }
        let (t, d) = infer(&vals, ty, d, &o, true).map_err(|(i, c)| fail(i, c))?;
        let mut arr = RaggedArray::new(t, d).map_err(status)?;
        with_decoder(&o, |dec| {
            for (i, v) in vals.iter().enumerate() {
                dec.decode_ragged_bytes_push(v, &mut arr)
                    .map_err(|e| fail(i, status(e)))?;
            }
            Ok(())
        })?;
        // SAFETY: checked in batch_start().
        unsafe { out.write(give_ragged(arr)) };
        Ok(())
    })
}

#[cfg(test)]
mod tests;
