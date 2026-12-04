//! geotini for PostgreSQL, as a native extension over the geotini crate.
//!
//! The SQL API is the same as the PL/pgSQL implementation's
//! (../plpgsql/geotini.sql): same names, arguments, results and error codes,
//! so a database can switch from one to the other. src/postgres/README.md
//! describes it.

use codec::wkb::{ByteOrder, WkbErrorKind, WriteOptions};
use codec::{Checksum, DecodeOptions, Dim, Error, Favor, Geometry, Options};
use pgrx::callconv::{Arg, ArgAbi, BoxRet, FcInfo};
use pgrx::datum::Datum;
use pgrx::nullable::Nullable;
use pgrx::pg_sys::panic::ErrorReport;
use pgrx::prelude::*;
use std::ffi::CString;
use std::ptr::NonNull;

mod json;

::pgrx::pg_module_magic!(name, version);

// ---------------------------------------------------------------- errors

/// What each code means, for the HINT. The decode codes are SPEC.md section
/// 14's; the rest are the encoder's and this extension's own.
fn describe(code: &str) -> &'static str {
    match code {
        "TRUNCATED" => "the string or value ends too early",
        "BAD_CHARACTER" => "a character outside base64url",
        "UNSUPPORTED_VERSION" => "a later version of the format",
        "BAD_HEADER" => "an invalid header",
        "NON_CANONICAL" => "a second spelling of something that has one",
        "CHECKSUM" => "the check doesn't match, or a required check is missing",
        "COUNT_TOO_LARGE" => "a count larger than the format can hold",
        "OUT_OF_RANGE" => "a value out of range",
        "EMPTY_CLOSED_PATH" => "a closed path with no points",
        "TOO_DEEP" => "collections nested more than 32 deep",
        "TRAILING_DATA" => "data after the geometry",
        "WRONG_TYPE" => "not a LineString",
        "LIMIT_EXCEEDED" => "longer, or holding more, than max_length or max_positions allow",
        "INVALID_PRECISION" => "precision must be 0 to 15, or -1 for the main precision",
        "INVALID_COORDINATE" => "a coordinate that isn't a finite number",
        "COORDINATE_TOO_LARGE" => "a coordinate past 2^50 after rounding",
        "DIMENSION_MISMATCH" => "positions with different numbers of values",
        "INVALID_OPTION" => "checksum must be 'none', 'short' or 'full', favor 'default', 'size' or 'speed', and a limit -1 or more",
        "INVALID_GEOJSON" => "not a GeoJSON geometry object",
        "INVALID_WKB" => "not valid WKB",
        "UNSUPPORTED_GEOMETRY" => "a geometry GeoJSON can't hold: curves, surfaces, XYM, or an empty point in a MultiPoint",
        "INVALID_ARRAY" => "points must be a two-dimensional float8 array of [lat, lng], 2 to 4 values each, without NULLs",
        "NOT_A_BLOB" => "a binary value must be bytea, or text in bytea's hex form: other text is a geotini string, for the functions without _bytes",
        _ => "",
    }
}

/// Raises `geotini: CODE`, with the code alone in DETAIL. Refused strings
/// get SQLSTATE 22P02 (invalid_text_representation); input an encoder can't
/// take, and options that aren't one of their values, get 22023
/// (invalid_parameter_value).
fn raise(code: &str) -> ! {
    let state = match code {
        "INVALID_PRECISION"
        | "INVALID_COORDINATE"
        | "COORDINATE_TOO_LARGE"
        | "DIMENSION_MISMATCH"
        | "INVALID_OPTION"
        | "INVALID_GEOJSON"
        | "INVALID_WKB"
        | "UNSUPPORTED_GEOMETRY"
        | "INVALID_ARRAY"
        | "NOT_A_BLOB" => PgSqlErrorCode::ERRCODE_INVALID_PARAMETER_VALUE,
        // TOO_DEEP and COUNT_TOO_LARGE come from both sides; when encoding
        // they're raised through `encode_error`.
        _ => PgSqlErrorCode::ERRCODE_INVALID_TEXT_REPRESENTATION,
    };
    raise_with(state, code)
}

fn raise_with(state: PgSqlErrorCode, code: &str) -> ! {
    ErrorReport::new(state, format!("geotini: {code}"), "geotini")
        .set_detail(code)
        .set_hint(describe(code))
        .report(PgLogLevel::ERROR);
    unreachable!("ERROR does not return")
}

fn encode_error(e: Error) -> ! {
    raise_with(PgSqlErrorCode::ERRCODE_INVALID_PARAMETER_VALUE, e.code())
}

fn decode_error(e: Error) -> ! {
    raise_with(
        PgSqlErrorCode::ERRCODE_INVALID_TEXT_REPRESENTATION,
        e.code(),
    )
}

// ---------------------------------------------------------------- options

/// The encoder options, checked in the PL/pgSQL version's order: precision,
/// favor, the Z and M precisions, then the check. `checksum` is 'none',
/// 'short' or 'full', and 'false' and 'true' are JavaScript's spellings of
/// 'none' and 'full'.
fn options(
    precision: i32,
    z_precision: i32,
    m_precision: i32,
    checksum: &str,
    favor: &str,
) -> Options {
    let p = |v: i32| -> Option<u8> {
        match v {
            -1 => None,
            0..=15 => Some(v as u8),
            _ => raise("INVALID_PRECISION"),
        }
    };
    if !(0..=15).contains(&precision) {
        raise("INVALID_PRECISION");
    }
    let favor = match favor {
        "default" => Favor::Default,
        "size" => Favor::Size,
        "speed" => Favor::Speed,
        _ => raise("INVALID_OPTION"),
    };
    let (z_precision, m_precision) = (p(z_precision), p(m_precision));
    let checksum = match checksum {
        "none" | "false" => Checksum::None,
        "short" => Checksum::Short,
        "full" | "true" => Checksum::Full,
        _ => raise("INVALID_OPTION"),
    };
    Options {
        precision: precision as u8,
        z_precision,
        m_precision,
        checksum,
        favor,
    }
}

/// The decoder options (SPEC.md section 14): a required check, and the two
/// limits, where -1 is no limit and anything below it INVALID_OPTION.
fn decode_options(checksum: bool, max_length: i64, max_positions: i64) -> DecodeOptions {
    let limit = |v: i64| -> Option<u64> {
        match v {
            -1 => None,
            0.. => Some(v as u64),
            _ => raise("INVALID_OPTION"),
        }
    };
    let (length, positions) = (limit(max_length), limit(max_positions));
    DecodeOptions::new()
        .with_required_checksum(checksum)
        .with_max_length(length.map(|v| usize::try_from(v).unwrap_or(usize::MAX)))
        .with_max_positions(positions)
}

/// What to reserve for the WKB of an input of `len` characters or bytes,
/// `per` bytes of WKB for each: nothing for one over `max_length`, which
/// the decoder refuses before it reads anything, so that a refused input
/// costs no more than its own size.
fn reserve(len: usize, o: &DecodeOptions, per: usize) -> usize {
    if o.max_length.is_some_and(|m| len > m) {
        0
    } else {
        len.saturating_mul(per).saturating_add(16)
    }
}

fn encode_geometry(g: &Geometry, o: &Options) -> String {
    codec::encode(g, o).unwrap_or_else(|e| encode_error(e))
}

// ---------------------------------------------------------------- jsonb and float8[] results

/// GeoJSON text returned as jsonb, parsed by jsonb_in like a cast would.
pub struct JsonbText(String);

impl_sql_translatable!(JsonbText, "jsonb");

unsafe impl BoxRet for JsonbText {
    unsafe fn box_into<'fcx>(self, fcinfo: &mut FcInfo<'fcx>) -> Datum<'fcx> {
        let c = CString::new(self.0).expect("GeoJSON has no NUL");
        unsafe {
            let d =
                pgrx::direct_function_call_as_datum(pg_sys::jsonb_in, &[Some(c.as_ptr().into())]);
            fcinfo.return_optional_datum(d)
        }
    }
}

/// Points as a two-dimensional float8[]: one row per point.
pub struct Float8Rows {
    data: Vec<f64>,
    cols: usize,
}

impl_sql_translatable!(Float8Rows, "double precision[]");

unsafe impl BoxRet for Float8Rows {
    unsafe fn box_into<'fcx>(self, fcinfo: &mut FcInfo<'fcx>) -> Datum<'fcx> {
        unsafe {
            if self.data.is_empty() {
                let a = pg_sys::construct_empty_array(pg_sys::FLOAT8OID);
                return fcinfo.return_raw_datum(pg_sys::Datum::from(a));
            }
            let mut elems: Vec<pg_sys::Datum> = self
                .data
                .iter()
                .map(|x| pg_sys::Datum::from(x.to_bits()))
                .collect();
            let mut dims = [(self.data.len() / self.cols) as i32, self.cols as i32];
            let mut lbs = [1i32, 1];
            let a = pg_sys::construct_md_array(
                elems.as_mut_ptr(),
                std::ptr::null_mut(),
                2,
                dims.as_mut_ptr(),
                lbs.as_mut_ptr(),
                pg_sys::FLOAT8OID,
                8,
                true,
                pg_sys::TYPALIGN_DOUBLE as _,
            );
            fcinfo.return_raw_datum(pg_sys::Datum::from(a))
        }
    }
}

/// A float8[] argument with its shape: `rows` points of `cols` values.
pub struct Float8Arg {
    data: Vec<f64>,
    rows: usize,
    cols: usize,
}

impl_sql_translatable!(Float8Arg, "double precision[]");

impl FromDatum for Float8Arg {
    unsafe fn from_polymorphic_datum(
        datum: pg_sys::Datum,
        is_null: bool,
        _: pg_sys::Oid,
    ) -> Option<Self> {
        if is_null {
            return None;
        }
        unsafe {
            let ptr = pg_sys::pg_detoast_datum(datum.cast_mut_ptr()) as *mut pg_sys::ArrayType;
            let raw = pgrx::array::RawArray::from_ptr(NonNull::new(ptr)?);
            let dims = raw.dims().to_vec();
            let (mut elems, mut nulls, mut n) = (std::ptr::null_mut(), std::ptr::null_mut(), 0);
            pg_sys::deconstruct_array(
                ptr,
                pg_sys::FLOAT8OID,
                8,
                true,
                pg_sys::TYPALIGN_DOUBLE as _,
                &mut elems,
                &mut nulls,
                &mut n,
            );
            let n = n as usize;
            let mut data = Vec::with_capacity(n);
            for i in 0..n {
                if *nulls.add(i) {
                    raise("INVALID_ARRAY");
                }
                data.push(f64::from_bits((*elems.add(i)).value() as u64));
            }
            let (rows, cols) = match dims.as_slice() {
                [] => (0, 2),
                [r, c] => (*r as usize, *c as usize),
                _ => raise("INVALID_ARRAY"),
            };
            Some(Float8Arg { data, rows, cols })
        }
    }
}

unsafe impl<'fcx> ArgAbi<'fcx> for Float8Arg {
    unsafe fn unbox_arg_unchecked(arg: Arg<'_, 'fcx>) -> Self {
        unsafe { arg.unbox_arg_using_from_datum().expect("strict function") }
    }
    unsafe fn unbox_nullable_arg(arg: Arg<'_, 'fcx>) -> Nullable<Self> {
        unsafe { arg.unbox_arg_using_from_datum().into() }
    }
}

// ---------------------------------------------------------------- the SQL API

/// The version, and which implementation this is: native or plpgsql.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_version() -> &'static str {
    concat!(env!("CARGO_PKG_VERSION"), " native")
}

/// Encodes a GeoJSON geometry. `z_precision` and `m_precision` of -1 mean
/// the main precision.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_encode")]
fn geotini_encode_jsonb(
    geojson: pgrx::JsonB,
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> String {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    let g = json::to_geometry(&geojson.0).unwrap_or_else(|c| raise(c));
    encode_geometry(&g, &o)
}

/// Encodes GeoJSON given as text.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_encode")]
fn geotini_encode_text(
    geojson: &str,
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> String {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    let v: serde_json::Value =
        serde_json::from_str(geojson).unwrap_or_else(|_| raise(json::INVALID_GEOJSON));
    let g = json::to_geometry(&v).unwrap_or_else(|c| raise(c));
    encode_geometry(&g, &o)
}

/// Encodes WKB or EWKB, in either byte order. The SRID is dropped.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_encode_wkb(
    wkb: &[u8],
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> String {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    // Straight from the bytes, with the crate's reader (codec::wkb). What
    // isn't WKB, or can't be held, is raised like any input; what the
    // encoder refuses, as the encoder's error.
    codec::encode_wkb(wkb, &o).unwrap_or_else(|e| match e.kind() {
        WkbErrorKind::Encode(e) => encode_error(e),
        _ => raise(e.code()),
    })
}

/// Encodes `[lat, lng(, z(, m))]` rows as a LineString, in polyline order.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_encode_line(
    points: Float8Arg,
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> String {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    let dim = if points.rows == 0 {
        Dim::Xy
    } else {
        Dim::from_size(points.cols).unwrap_or_else(|| raise("INVALID_ARRAY"))
    };
    let mut s = String::new();
    codec::Encoder::new()
        .encode_line_into(&points.data, dim, &o, &mut s)
        .unwrap_or_else(|e| encode_error(e));
    s
}

fn decode_json(s: &str, o: &DecodeOptions) -> Result<String, Error> {
    let g = codec::decode_with(s, o)?;
    let mut out = String::with_capacity(s.len() * 4);
    json::write_geometry(&g, &mut out);
    Ok(out)
}

/// Decodes a string to GeoJSON. `checksum` refuses a string without a
/// check; `max_length` and `max_positions` are the limits, -1 for none.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_decode(
    s: &str,
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> JsonbText {
    let o = decode_options(checksum, max_length, max_positions);
    JsonbText(decode_json(s, &o).unwrap_or_else(|e| decode_error(e)))
}

/// Like geotini_decode, but NULL for a string it refuses. Options that
/// aren't one of their values still raise.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_try_decode(
    s: &str,
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Option<JsonbText> {
    let o = decode_options(checksum, max_length, max_positions);
    decode_json(s, &o).ok().map(JsonbText)
}

/// Decodes a LineString to `[lat, lng(, z(, m))]` rows.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_decode_line(
    s: &str,
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Float8Rows {
    let o = decode_options(checksum, max_length, max_positions);
    let mut data = Vec::new();
    let (_, dim) = codec::Decoder::with_options(o)
        .decode_line_into(s, &mut data)
        .unwrap_or_else(|e| decode_error(e));
    Float8Rows {
        data,
        cols: dim.size(),
    }
}

/// Decodes a string to big-endian EWKB, with the SRID when it's above 0.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_decode_wkb(
    s: &str,
    srid: default!(i32, 0),
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Vec<u8> {
    let o = decode_options(checksum, max_length, max_positions);
    // The same bytes the PL/pgSQL implementation writes.
    let w = WriteOptions::ewkb((srid > 0).then_some(srid)).with_byte_order(ByteOrder::Big);
    let mut out = Vec::with_capacity(reserve(s.len(), &o, 6));
    codec::Decoder::with_options(o)
        .decode_wkb_into(s, &w, &mut out)
        .unwrap_or_else(|e| decode_error(e));
    out
}

/// The canonical string, refusals as a decoder's: what the target can't
/// hold (COORDINATE_TOO_LARGE) is the encoder's input error, 22023.
fn canonical_of(s: &str, o: &DecodeOptions, to: Option<&Options>) -> String {
    codec::canonical_with(s, o, to).unwrap_or_else(|e| match e {
        Error::CoordinateTooLarge => encode_error(e),
        _ => decode_error(e),
    })
}

/// The canonical string (SPEC.md section 16.5) for what `s` decodes to, at
/// its own precisions and kind of check: `s` is canonical when this gives
/// `s` back.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_canonical")]
fn geotini_canonical_own(
    s: &str,
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> String {
    let o = decode_options(checksum, max_length, max_positions);
    canonical_of(s, &o, None)
}

/// The canonical string for what `s` decodes to at a target: what
/// geotini_encode writes with these options and favor 'size'. Nothing but
/// the geometry comes from `s`. The decoder's options are checked first,
/// then the target's, then `s` is read.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_canonical")]
#[allow(clippy::too_many_arguments)]
fn geotini_canonical_to(
    s: &str,
    to_precision: i32,
    to_z_precision: default!(i32, -1),
    to_m_precision: default!(i32, -1),
    to_checksum: default!(&str, "'none'"),
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> String {
    let o = decode_options(checksum, max_length, max_positions);
    let to = options(
        to_precision,
        to_z_precision,
        to_m_precision,
        to_checksum,
        "size",
    );
    canonical_of(s, &o, Some(&to))
}

// ---------------------------------------------------------------- binary values (SPEC.md section 23)

// Each function above has a twin ending in _bytes that writes or reads a
// binary value as bytea, with the same options, over the crate's byte API.
// max_length counts bytes for a value, and its check is a CRC-32C of its
// bytes.

/// Encodes a GeoJSON geometry as a binary value.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_encode_bytes")]
fn geotini_encode_bytes_jsonb(
    geojson: pgrx::JsonB,
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> Vec<u8> {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    let g = json::to_geometry(&geojson.0).unwrap_or_else(|c| raise(c));
    codec::encode_bytes(&g, &o).unwrap_or_else(|e| encode_error(e))
}

/// Encodes GeoJSON given as text as a binary value.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_encode_bytes")]
fn geotini_encode_bytes_text(
    geojson: &str,
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> Vec<u8> {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    let v: serde_json::Value =
        serde_json::from_str(geojson).unwrap_or_else(|_| raise(json::INVALID_GEOJSON));
    let g = json::to_geometry(&v).unwrap_or_else(|c| raise(c));
    codec::encode_bytes(&g, &o).unwrap_or_else(|e| encode_error(e))
}

/// Encodes WKB or EWKB, in either byte order, as a binary value. The SRID
/// is dropped.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_encode_wkb_bytes(
    wkb: &[u8],
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> Vec<u8> {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    codec::encode_wkb_bytes(wkb, &o).unwrap_or_else(|e| match e.kind() {
        WkbErrorKind::Encode(e) => encode_error(e),
        _ => raise(e.code()),
    })
}

/// Encodes `[lat, lng(, z(, m))]` rows as the binary value of a LineString.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_encode_line_bytes(
    points: Float8Arg,
    precision: default!(i32, 5),
    z_precision: default!(i32, -1),
    m_precision: default!(i32, -1),
    checksum: default!(&str, "'none'"),
    favor: default!(&str, "'default'"),
) -> Vec<u8> {
    let o = options(precision, z_precision, m_precision, checksum, favor);
    let dim = if points.rows == 0 {
        Dim::Xy
    } else {
        Dim::from_size(points.cols).unwrap_or_else(|| raise("INVALID_ARRAY"))
    };
    let mut b = Vec::new();
    codec::Encoder::new()
        .encode_line_bytes_into(&points.data, dim, &o, &mut b)
        .unwrap_or_else(|e| encode_error(e));
    b
}

fn decode_json_bytes(b: &[u8], o: &DecodeOptions) -> Result<String, Error> {
    let g = codec::decode_bytes_with(b, o)?;
    let mut out = String::with_capacity(b.len() * 6);
    json::write_geometry(&g, &mut out);
    Ok(out)
}

/// Decodes a binary value to GeoJSON. `max_length` counts bytes.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_decode_bytes(
    value: &[u8],
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> JsonbText {
    let o = decode_options(checksum, max_length, max_positions);
    JsonbText(decode_json_bytes(value, &o).unwrap_or_else(|e| decode_error(e)))
}

/// Like geotini_decode_bytes, but NULL for a value it refuses.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_try_decode_bytes(
    value: &[u8],
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Option<JsonbText> {
    let o = decode_options(checksum, max_length, max_positions);
    decode_json_bytes(value, &o).ok().map(JsonbText)
}

/// Decodes the binary value of a LineString to `[lat, lng(, z(, m))]` rows.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_decode_line_bytes(
    value: &[u8],
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Float8Rows {
    let o = decode_options(checksum, max_length, max_positions);
    let mut data = Vec::new();
    let (_, dim) = codec::Decoder::with_options(o)
        .decode_line_bytes_into(value, &mut data)
        .unwrap_or_else(|e| decode_error(e));
    Float8Rows {
        data,
        cols: dim.size(),
    }
}

/// Decodes a binary value to big-endian EWKB, with the SRID when it's
/// above 0.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_decode_wkb_bytes(
    value: &[u8],
    srid: default!(i32, 0),
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Vec<u8> {
    let o = decode_options(checksum, max_length, max_positions);
    let w = WriteOptions::ewkb((srid > 0).then_some(srid)).with_byte_order(ByteOrder::Big);
    let mut out = Vec::with_capacity(reserve(value.len(), &o, 8));
    codec::Decoder::with_options(o)
        .decode_wkb_bytes_into(value, &w, &mut out)
        .unwrap_or_else(|e| decode_error(e));
    out
}

/// The canonical value, refused like geotini_canonical refuses.
fn canonical_bytes_of(b: &[u8], o: &DecodeOptions, to: Option<&Options>) -> Vec<u8> {
    codec::canonical_bytes_with(b, o, to).unwrap_or_else(|e| match e {
        Error::CoordinateTooLarge => encode_error(e),
        _ => decode_error(e),
    })
}

/// The canonical value for what a binary value decodes to, at its own
/// precisions and kind of check.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_canonical_bytes")]
fn geotini_canonical_bytes_own(
    value: &[u8],
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Vec<u8> {
    let o = decode_options(checksum, max_length, max_positions);
    canonical_bytes_of(value, &o, None)
}

/// The canonical value for what a binary value decodes to, at a target.
/// The options are checked first, as geotini_canonical checks them.
#[pg_extern(immutable, strict, parallel_safe, name = "geotini_canonical_bytes")]
#[allow(clippy::too_many_arguments)]
fn geotini_canonical_bytes_to(
    value: &[u8],
    to_precision: i32,
    to_z_precision: default!(i32, -1),
    to_m_precision: default!(i32, -1),
    to_checksum: default!(&str, "'none'"),
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Vec<u8> {
    let o = decode_options(checksum, max_length, max_positions);
    let to = options(
        to_precision,
        to_z_precision,
        to_m_precision,
        to_checksum,
        "size",
    );
    canonical_bytes_of(value, &o, Some(&to))
}

/// The binary value of a string (SPEC.md section 23.6). The string is
/// decoded first, and one that's refused is refused with its code.
/// `max_length` counts its characters.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_to_bytes(
    s: &str,
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> Vec<u8> {
    let o = decode_options(checksum, max_length, max_positions);
    codec::to_bytes(s, &o).unwrap_or_else(|e| decode_error(e))
}

/// The string of a binary value, the same the other way. `max_length`
/// counts its bytes.
#[pg_extern(immutable, strict, parallel_safe)]
fn geotini_from_bytes(
    value: &[u8],
    checksum: default!(bool, false),
    max_length: default!(i64, 16777216),
    max_positions: default!(i64, 1048576),
) -> String {
    let o = decode_options(checksum, max_length, max_positions);
    codec::from_bytes(value, &o).unwrap_or_else(|e| decode_error(e))
}

// ---------------------------------------------------------------- text where a value goes

// A quoted literal or an untyped parameter has no type until a function
// takes it. With bytea alone it went to bytea, whose escape format reads
// any text as its characters' bytes, so the characters of a geotini string
// decoded as a value now and then (SPEC.md section 23.7). Each function
// that reads a value has a text twin, which PostgreSQL picks for such
// input: it takes bytea's hex form and refuses other text with NOT_A_BLOB.
// The SQL is the PL/pgSQL version's, character for character, so that both
// forms behave the same; test/limits.sql checks them.
extension_sql!(
    r#"
CREATE OR REPLACE FUNCTION geotini._value(v text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
  -- E'\\x' is a backslash and an x whatever standard_conforming_strings is.
  IF left(v, 2) = E'\\x' THEN RETURN v::bytea; END IF;
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'geotini: NOT_A_BLOB', DETAIL = 'NOT_A_BLOB',
    HINT = 'a binary value must be bytea, or text in bytea''s hex form: other text is a geotini string, for the functions without _bytes';
END $$;

CREATE OR REPLACE FUNCTION geotini.geotini_decode_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_decode_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_try_decode_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_try_decode_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_decode_line_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS float8[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_decode_line_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_decode_wkb_bytes(value text, srid integer DEFAULT 0, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_decode_wkb_bytes(geotini._value($1), $2, $3, $4, $5) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_canonical_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_canonical_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_canonical_bytes(value text, to_precision integer, to_z_precision integer DEFAULT -1,
  to_m_precision integer DEFAULT -1, to_checksum text DEFAULT 'none', checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_canonical_bytes(geotini._value($1), $2, $3, $4, $5, $6, $7, $8) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_from_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_from_bytes(geotini._value($1), $2, $3, $4) $$;
COMMENT ON FUNCTION geotini.geotini_decode_bytes(text, boolean, bigint, bigint) IS
  'A binary value given as text, in bytea''s hex form; other text is NOT_A_BLOB. Untyped literals and parameters come here.';
"#,
    name = "text_values",
    finalize,
);

// ---------------------------------------------------------------- tests

#[cfg(any(test, feature = "pg_test"))]
#[pg_schema]
mod tests {
    use pgrx::prelude::*;

    fn one<T: IntoDatum + FromDatum>(q: &str) -> Option<T> {
        Spi::get_one::<T>(q).unwrap()
    }

    #[pg_test]
    fn encodes_the_spec_examples() {
        let s: String = one("SELECT geotini.geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}'::jsonb)").unwrap();
        assert_eq!(s, "DZqSC6hPP");
        let s: String = one("SELECT geotini.geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}', 6)").unwrap();
        assert_eq!(s, "HAZGCClk6a");
        let s: String = one(
            "SELECT geotini.geotini_encode_line('{{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}'::float8[])",
        )
        .unwrap();
        assert_eq!(s, "JXO9tgHjZgAJOtsCSe-KJgFAo4");
        let s: String = one(
            "SELECT geotini.geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}', 6, checksum => 'full')",
        )
        .unwrap();
        assert_eq!(s, "4MFgMjBBSydNAh6svhg");
        let s: String = one(
            "SELECT geotini.geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}', 6, checksum => 'short')",
        )
        .unwrap();
        assert_eq!(s, "4MDgMjBBSydNArK");
        // SPEC.md section 20.3: the default encoder's string, and the
        // canonical one.
        let poly = "{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}";
        let s: String = one(&format!("SELECT geotini.geotini_encode('{poly}'::jsonb)")).unwrap();
        assert_eq!(s, "TKxjLqBqz8AWAhCAYVzz5RyEHA");
        let s: String = one(&format!(
            "SELECT geotini.geotini_encode('{poly}'::jsonb, favor => 'size')"
        ))
        .unwrap();
        assert_eq!(s, "TKxjLqBqz8ABYgECRc8-ULQIUA");
    }

    #[pg_test]
    fn canonical_strings() {
        let s: String =
            one("SELECT geotini.geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA')").unwrap();
        assert_eq!(s, "TKxjLqBqz8ABYgECRc8-ULQIUA");
        let s: String = one("SELECT geotini.geotini_canonical('4MDgMjBBSydNArK')").unwrap();
        assert_eq!(s, "4MDgMjBBSydNArK");
        let s: String = one("SELECT geotini.geotini_canonical('4MDgMjBBSydNArK', 6)").unwrap();
        assert_eq!(s, "HAZGCClk6a");
        let s: String =
            one("SELECT geotini.geotini_canonical('4MDgMjBBSydNArK', 6, to_checksum => 'full')")
                .unwrap();
        assert_eq!(s, "4MFgMjBBSydNAh6svhg");
        let s: String = one("SELECT geotini.geotini_canonical('HAZGCClk6a', 5)").unwrap();
        assert_eq!(s, "DZqSC6hPP");
    }

    #[pg_test]
    fn decoder_options() {
        let ok: bool =
            one("SELECT geotini.geotini_decode('IQ', max_positions => 2) IS NOT NULL").unwrap();
        assert!(ok);
        let ok: bool =
            one("SELECT geotini.geotini_try_decode('IQ', max_positions => 1) IS NULL").unwrap();
        assert!(ok);
        let ok: bool = one(
            "SELECT geotini.geotini_decode('IQ', max_length => -1, max_positions => -1) IS NOT NULL",
        )
        .unwrap();
        assert!(ok);
        let ok: bool =
            one("SELECT geotini.geotini_decode('4MDgMjBBSydNArK', true) IS NOT NULL").unwrap();
        assert!(ok);
    }

    #[pg_test]
    fn decodes() {
        let ok: bool = one("SELECT geotini.geotini_decode('DZqSC6hPP') = '{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}'::jsonb").unwrap();
        assert!(ok);
        let ok: bool = one("SELECT geotini.geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4') = '{{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}'::float8[]").unwrap();
        assert!(ok);
        let ok: bool = one("SELECT geotini.geotini_try_decode('DZqSC6hP') IS NULL").unwrap();
        assert!(ok);
        let ok: bool = one("SELECT geotini.geotini_decode_line('IQ') = '{}'::float8[]").unwrap();
        assert!(ok);
    }

    #[pg_test]
    fn errors_carry_the_code() {
        let detail: String =
            one("SELECT public.geotini_test_detail('SELECT geotini.geotini_decode(''DZqSC6hP'')')")
                .unwrap();
        assert_eq!(detail, "22P02 geotini: TRUNCATED TRUNCATED");
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_encode(''{}''::jsonb, 16)')",
        )
        .unwrap();
        assert_eq!(detail, "22023 geotini: INVALID_PRECISION INVALID_PRECISION");
        let detail: String =
            one("SELECT public.geotini_test_detail('SELECT geotini.geotini_decode_line(''DZqSC6hPP'')')").unwrap();
        assert_eq!(detail, "22P02 geotini: WRONG_TYPE WRONG_TYPE");
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_decode(''IQ'', max_positions => 1)')",
        )
        .unwrap();
        assert_eq!(detail, "22P02 geotini: LIMIT_EXCEEDED LIMIT_EXCEEDED");
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_decode(''DZqSC6hPP'', true)')",
        )
        .unwrap();
        assert_eq!(detail, "22P02 geotini: CHECKSUM CHECKSUM");
        // Options are judged before the string.
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_try_decode(''*'', max_length => -2)')",
        )
        .unwrap();
        assert_eq!(detail, "22023 geotini: INVALID_OPTION INVALID_OPTION");
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_encode(''{}''::jsonb, checksum => ''yes'')')",
        )
        .unwrap();
        assert_eq!(detail, "22023 geotini: INVALID_OPTION INVALID_OPTION");
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_canonical(''D2QXD4XuAA'', 15)')",
        )
        .unwrap();
        assert_eq!(
            detail,
            "22023 geotini: COORDINATE_TOO_LARGE COORDINATE_TOO_LARGE"
        );
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_canonical(''*'', 16, max_length => -2)')",
        )
        .unwrap();
        assert_eq!(detail, "22023 geotini: INVALID_OPTION INVALID_OPTION");
    }

    #[pg_test]
    fn wkb_round_trip_keeps_z_and_m() {
        let ok: bool = one(
            "SELECT geotini.geotini_encode_wkb(geotini.geotini_decode_wkb(s), 5, 2, 3) = s \
             FROM (SELECT geotini.geotini_encode('{\"type\":\"LineString\",\"coordinates\":[[1,2,3.25,4.125],[5,6,7.5,8.25]]}', 5, 2, 3) AS s) t",
        )
        .unwrap();
        assert!(ok);
        let hex: String =
            one("SELECT encode(geotini.geotini_decode_wkb('DZqSC6hPP', 4326), 'hex')").unwrap();
        assert!(hex.starts_with("0020000001000010e6"), "{hex}");
    }

    #[pg_test]
    fn binary_values() {
        // SPEC.md section 23.9.
        let hex: String = one("SELECT encode(geotini.geotini_encode_bytes('{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}'::jsonb), 'hex')").unwrap();
        assert_eq!(hex, "0d9a920ba84f3c");
        let hex: String = one("SELECT encode(geotini.geotini_encode_line_bytes('{{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}'::float8[]), 'hex')").unwrap();
        assert_eq!(hex, "2573bdb601e36600093adb0249ef8a260140a380");
        let hex: String = one(
            "SELECT encode(geotini.geotini_encode_bytes('{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}', 6, checksum => 'full'), 'hex')",
        )
        .unwrap();
        assert_eq!(hex, "e0c1603230414b274d00803f65f9");
        let hex: String =
            one("SELECT encode(geotini.geotini_to_bytes('4MDgMjBBSydNArK'), 'hex')").unwrap();
        assert_eq!(hex, "e0c0e03230414b274d004000");
        let s: String =
            one("SELECT geotini.geotini_from_bytes('\\xe0c1603230414b274d00803f65f9')").unwrap();
        assert_eq!(s, "4MFgMjBBSydNAh6svhg");
        let ok: bool = one("SELECT geotini.geotini_decode_bytes('\\x0d9a920ba84f3c') = '{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}'::jsonb").unwrap();
        assert!(ok);
        let ok: bool = one("SELECT geotini.geotini_decode_line_bytes('\\x2573bdb601e36600093adb0249ef8a260140a380') = '{{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}'::float8[]").unwrap();
        assert!(ok);
        let ok: bool = one("SELECT geotini.geotini_decode_wkb_bytes('\\x0d9a920ba84f3c', 4326) = geotini.geotini_decode_wkb('DZqSC6hPP', 4326)").unwrap();
        assert!(ok);
        let hex: String = one("SELECT encode(geotini.geotini_canonical_bytes(geotini.geotini_to_bytes('TKxjLqBqz8AWAhCAYVzz5RyEHA')), 'hex')").unwrap();
        assert_eq!(hex, "4cac632ea06acfc00162010245cf3e50b40850");
        let hex: String =
            one("SELECT encode(geotini.geotini_canonical_bytes('\\x1c0646082964e9a0', 5), 'hex')")
                .unwrap();
        assert_eq!(hex, "0d9a920ba84f3c");
        let ok: bool =
            one("SELECT geotini.geotini_try_decode_bytes('\\x0d9a920ba84f3c00') IS NULL").unwrap();
        assert!(ok);
        // max_length counts bytes.
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_decode_bytes(''\\x0d9a920ba84f3c'', max_length => 6)')",
        )
        .unwrap();
        assert_eq!(detail, "22P02 geotini: LIMIT_EXCEEDED LIMIT_EXCEEDED");
        let detail: String = one(
            "SELECT public.geotini_test_detail('SELECT geotini.geotini_from_bytes(''\\x0d9a920ba84f3c00'')')",
        )
        .unwrap();
        assert_eq!(detail, "22P02 geotini: TRAILING_DATA TRAILING_DATA");
    }

    #[pg_test]
    fn functions_are_immutable_strict_and_parallel_safe() {
        let bad: i64 = one(
            "SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace \
             WHERE n.nspname = 'geotini' AND (p.provolatile <> 'i' OR NOT p.proisstrict OR p.proparallel <> 's')",
        )
        .unwrap();
        assert_eq!(bad, 0);
    }

    #[pg_test]
    fn strict_and_defaults() {
        let n: bool = one("SELECT geotini.geotini_encode(NULL::jsonb) IS NULL").unwrap();
        assert!(n);
        let s: String = one(
            "SELECT geotini.geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008,34.5]}', \"precision\" => 6, z_precision => 1)",
        )
        .unwrap();
        assert_eq!(s, "4MQLAZGCClk6aKrI");
    }
}

/// Required by `cargo pgrx test`.
#[cfg(test)]
pub mod pg_test {
    pub fn setup(_options: Vec<&str>) {}

    #[must_use]
    pub fn postgresql_conf_options() -> Vec<&'static str> {
        vec![]
    }
}

#[cfg(any(test, feature = "pg_test"))]
extension_sql!(
    r#"
-- Test helper: runs a statement and returns its SQLSTATE, message and detail.
CREATE FUNCTION public.geotini_test_detail(q text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE s text; m text; d text;
BEGIN
  EXECUTE q;
  RETURN 'no error';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS s = RETURNED_SQLSTATE, m = MESSAGE_TEXT, d = PG_EXCEPTION_DETAIL;
  RETURN s || ' ' || m || ' ' || d;
END $f$;
"#,
    name = "test_helpers",
);
