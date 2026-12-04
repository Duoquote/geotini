//! geotini for SQLite: a loadable extension over the geotini crate.
//!
//! The SQL API follows the PostgreSQL extension (src/postgres): the same
//! function names, the same options in the same order, and the same error
//! codes. README.md describes it.
//!
//! SQLite hands a loadable extension a table of its own functions, and the
//! extension calls SQLite only through it. This one keeps the table in
//! `API` and uses only entries that SQLite 3.8.3 already had, so it loads
//! into any SQLite from 3.8.3 on, statically linked ones included.

use codec::wkb::{WkbError, WriteOptions};
use codec::{Checksum, DecodeOptions, Decoder, Dim, Encoder, Favor, Geometry, Options};
use libsqlite3_sys as ffi;
use std::borrow::Cow;
use std::cell::RefCell;
use std::ffi::{c_char, c_int, c_void, CStr};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicPtr, Ordering};

mod geo;
mod gpkg;
mod spatialite;

// ---------------------------------------------------------------- the SQLite side

/// The routines table of the SQLite that loaded the extension. Every
/// SQLite in a process hands over its own table; a process with two
/// different SQLite libraries that both load this extension would be
/// unusual, and the last one wins.
static API: AtomicPtr<ffi::sqlite3_api_routines> = AtomicPtr::new(std::ptr::null_mut());

/// The oldest SQLite this extension asks for anything of.
const MIN_VERSION: c_int = 3_008_003;

macro_rules! sqlite {
    ($f:ident($($a:expr),* $(,)?)) => {
        // SAFETY: API is set before any function is registered, and every
        // entry used here exists from MIN_VERSION on, which init checks.
        {
            #[allow(unused_unsafe)]
            let r = unsafe { ((*API.load(Ordering::Relaxed)).$f.expect(stringify!($f)))($($a),*) };
            r
        }
    };
}

/// SQLite's SQLITE_TRANSIENT: copy the result before returning.
fn transient() -> ffi::sqlite3_destructor_type {
    ffi::SQLITE_TRANSIENT()
}

type Imp = fn(&Args) -> Result<Out, Fail>;

/// What a function returns.
enum Out {
    Text(String),
    Static(&'static str),
    Blob(Vec<u8>),
    Null,
}

/// A refusal: the code, which every implementation spells the same way.
#[derive(Debug, Clone, Copy, PartialEq)]
struct Fail(&'static str);

impl From<codec::Error> for Fail {
    fn from(e: codec::Error) -> Self {
        Fail(e.code())
    }
}

impl From<WkbError> for Fail {
    fn from(e: WkbError) -> Self {
        Fail(e.code())
    }
}

/// What each code means, after it in the message. The decode codes are
/// SPEC.md section 14's; the rest are the encoder's and this extension's.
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
        "INVALID_OPTION" => {
            "checksum must be 'none', 'short' or 'full', favor 'default', 'size' or 'speed', and a limit -1 or more"
        }
        "INVALID_GEOJSON" => "not a GeoJSON geometry object",
        "INVALID_WKB" => "not valid WKB",
        "INVALID_GPKG" => "not a GeoPackage geometry blob",
        "INVALID_SPATIALITE" => "not a SpatiaLite geometry blob",
        "UNSUPPORTED_GEOMETRY" => {
            "a geometry the target can't hold: curves, surfaces, XYM, empties where they can't be"
        }
        "NOT_A_BLOB" => "a binary value must be a BLOB: TEXT is a geotini string, for the functions without _value",
        "NOT_TEXT" => "a geotini string must not be a BLOB: a BLOB is a binary value, for the functions with _value",
        "INVALID_ARRAY" => {
            "points must be a JSON array of [lat, lng] arrays, 2 to 4 numbers each, the same in every point"
        }
        _ => "an internal error, which is a bug in geotini",
    }
}

/// The arguments of one call.
struct Args<'a> {
    v: &'a [*mut ffi::sqlite3_value],
}

impl Args<'_> {
    fn ty(&self, i: usize) -> c_int {
        match self.v.get(i) {
            Some(&v) => sqlite!(value_type(v)),
            None => ffi::SQLITE_NULL,
        }
    }
    fn is_null(&self, i: usize) -> bool {
        self.ty(i) == ffi::SQLITE_NULL
    }
    /// The bytes of argument `i`, as a blob.
    fn blob(&self, i: usize) -> &[u8] {
        let v = self.v[i];
        let p = sqlite!(value_blob(v)) as *const u8;
        let n = sqlite!(value_bytes(v)).max(0) as usize;
        if p.is_null() || n == 0 {
            return &[];
        }
        // SAFETY: SQLite keeps the bytes until the argument changes, which
        // nothing does during the call.
        unsafe { std::slice::from_raw_parts(p, n) }
    }
    /// Argument `i` as a binary value (SPEC.md section 23), which must be a
    /// BLOB. Nothing in a value says it's one, so a string given here would
    /// be read as bytes and could even decode, to a geometry nobody wrote
    /// (section 23.7). SQLite lets any column hold any type, so the type is
    /// checked: TEXT, or a number, is NOT_A_BLOB.
    fn value(&self, i: usize) -> Result<&[u8], Fail> {
        if self.ty(i) != ffi::SQLITE_BLOB {
            return Err(Fail("NOT_A_BLOB"));
        }
        Ok(self.blob(i))
    }
    /// Argument `i` as a geotini string, which must not be a BLOB. A BLOB
    /// is most likely a binary value given to a function of strings, and the
    /// bytes of a value read as characters can decode, to a geometry nobody
    /// wrote, or be packed again by geotini_to_value. So a BLOB is NOT_TEXT,
    /// the other side of NOT_A_BLOB. A number is read as its text, as
    /// before: a column without TEXT affinity stores a string of digits as
    /// one. Bytes that aren't UTF-8 count one each against max_length, which
    /// counts a string's UTF-8 bytes, and become '!', which is outside
    /// base64url, so they're BAD_CHARACTER like any other wrong byte.
    fn string(&self, i: usize) -> Result<Cow<'_, str>, Fail> {
        if self.ty(i) == ffi::SQLITE_BLOB {
            return Err(Fail("NOT_TEXT"));
        }
        let v = self.v[i];
        let p = sqlite!(value_text(v));
        let n = sqlite!(value_bytes(v)).max(0) as usize;
        if p.is_null() || n == 0 {
            return Ok(Cow::Borrowed(""));
        }
        // SAFETY: as in `blob`.
        let b = unsafe { std::slice::from_raw_parts(p, n) };
        Ok(match std::str::from_utf8(b) {
            Ok(s) => Cow::Borrowed(s),
            Err(_) => Cow::Owned(b.iter().map(|&c| if c < 128 { c as char } else { '!' }).collect()),
        })
    }
    /// Argument `i` as text. Bytes that aren't UTF-8 become U+FFFD.
    fn text(&self, i: usize) -> Cow<'_, str> {
        let v = self.v[i];
        let p = sqlite!(value_text(v));
        let n = sqlite!(value_bytes(v)).max(0) as usize;
        if p.is_null() || n == 0 {
            return Cow::Borrowed("");
        }
        // SAFETY: as in `blob`.
        let b = unsafe { std::slice::from_raw_parts(p, n) };
        String::from_utf8_lossy(b)
    }
    /// An integer option: NULL is `None`, and an integral REAL is taken as
    /// its integer. Anything else is `code`.
    fn int(&self, i: usize, code: &'static str) -> Result<Option<i64>, Fail> {
        match self.ty(i) {
            ffi::SQLITE_NULL => Ok(None),
            ffi::SQLITE_INTEGER => Ok(Some(sqlite!(value_int64(self.v[i])))),
            ffi::SQLITE_FLOAT => {
                let x = sqlite!(value_double(self.v[i]));
                if x.fract() == 0.0 && x.abs() < 9e15 {
                    Ok(Some(x as i64))
                } else {
                    Err(Fail(code))
                }
            }
            _ => Err(Fail(code)),
        }
    }
    /// A text option, NULL as `None`. The integers 0 and 1, which is what
    /// SQL's FALSE and TRUE are in SQLite, read as 'false' and 'true'.
    fn word(&self, i: usize) -> Result<Option<Cow<'_, str>>, Fail> {
        match self.ty(i) {
            ffi::SQLITE_NULL => Ok(None),
            ffi::SQLITE_TEXT => Ok(Some(self.text(i))),
            ffi::SQLITE_INTEGER => match sqlite!(value_int64(self.v[i])) {
                0 => Ok(Some(Cow::Borrowed("false"))),
                1 => Ok(Some(Cow::Borrowed("true"))),
                _ => Err(Fail("INVALID_OPTION")),
            },
            _ => Err(Fail("INVALID_OPTION")),
        }
    }
    /// A boolean option: NULL, 0 and 'false' are false; 1 and 'true' true.
    fn boolean(&self, i: usize) -> Result<bool, Fail> {
        match self.word(i)?.as_deref() {
            None | Some("false") => Ok(false),
            Some("true") => Ok(true),
            _ => Err(Fail("INVALID_OPTION")),
        }
    }
}

/// The one function SQLite calls for every geotini function; the Rust
/// function to run is its user data.
unsafe extern "C" fn call(ctx: *mut ffi::sqlite3_context, argc: c_int, argv: *mut *mut ffi::sqlite3_value) {
    let r = catch_unwind(AssertUnwindSafe(|| {
        // SAFETY: registered with an `Imp` as user data, in init.
        let imp: Imp = unsafe { std::mem::transmute::<*mut c_void, Imp>(sqlite!(user_data(ctx))) };
        let v = if argc <= 0 || argv.is_null() {
            &[][..]
        } else {
            // SAFETY: SQLite passes argc values.
            unsafe { std::slice::from_raw_parts(argv, argc as usize) }
        };
        imp(&Args { v })
    }))
    .unwrap_or(Err(Fail("INTERNAL_ERROR")));
    let _ = catch_unwind(AssertUnwindSafe(|| finish(ctx, r)));
}

fn finish(ctx: *mut ffi::sqlite3_context, r: Result<Out, Fail>) {
    let text = |s: &str| match c_int::try_from(s.len()) {
        Ok(n) => sqlite!(result_text(ctx, s.as_ptr() as *const c_char, n, transient())),
        Err(_) => sqlite!(result_error_toobig(ctx)),
    };
    match r {
        Ok(Out::Text(s)) => text(&s),
        Ok(Out::Static(s)) => text(s),
        Ok(Out::Blob(b)) => match c_int::try_from(b.len()) {
            Ok(n) => sqlite!(result_blob(ctx, b.as_ptr() as *const c_void, n, transient())),
            Err(_) => sqlite!(result_error_toobig(ctx)),
        },
        Ok(Out::Null) => sqlite!(result_null(ctx)),
        Err(Fail(code)) => {
            let msg = format!("geotini: {code}: {}", describe(code));
            sqlite!(result_error(ctx, msg.as_ptr() as *const c_char, msg.len() as c_int));
        }
    }
}

/// Every function: its name, the fewest and most arguments, and the Rust
/// function behind it.
const FUNCTIONS: &[(&CStr, c_int, c_int, Imp)] = &[
    (c"geotini_version", 0, 0, version),
    (c"geotini_encode", 1, 6, encode),
    (c"geotini_encode_wkb", 1, 6, encode_wkb),
    (c"geotini_encode_gpkg", 1, 6, encode_gpkg),
    (c"geotini_encode_spatialite", 1, 6, encode_spatialite),
    (c"geotini_encode_line", 1, 6, encode_line),
    (c"geotini_decode", 1, 4, decode),
    (c"geotini_try_decode", 1, 4, try_decode),
    (c"geotini_error", 1, 4, error),
    (c"geotini_decode_line", 1, 4, decode_line),
    (c"geotini_decode_wkb", 1, 4, decode_wkb),
    (c"geotini_decode_gpkg", 1, 5, decode_gpkg),
    (c"geotini_decode_spatialite", 1, 5, decode_spatialite),
    (c"geotini_canonical", 1, 8, canonical),
    // The binary form (SPEC.md section 23): the same functions for values,
    // and the conversions between the forms.
    (c"geotini_encode_value", 1, 6, encode_value),
    (c"geotini_encode_wkb_value", 1, 6, encode_wkb_value),
    (c"geotini_encode_gpkg_value", 1, 6, encode_gpkg_value),
    (c"geotini_encode_spatialite_value", 1, 6, encode_spatialite_value),
    (c"geotini_encode_line_value", 1, 6, encode_line_value),
    (c"geotini_decode_value", 1, 4, decode_value),
    (c"geotini_try_decode_value", 1, 4, try_decode_value),
    (c"geotini_error_value", 1, 4, error_value),
    (c"geotini_decode_line_value", 1, 4, decode_line_value),
    (c"geotini_decode_wkb_value", 1, 4, decode_wkb_value),
    (c"geotini_decode_gpkg_value", 1, 5, decode_gpkg_value),
    (c"geotini_decode_spatialite_value", 1, 5, decode_spatialite_value),
    (c"geotini_canonical_value", 1, 8, canonical_value),
    (c"geotini_to_value", 1, 4, to_value),
    (c"geotini_from_value", 1, 4, from_value),
];

unsafe fn init(db: *mut ffi::sqlite3, err: *mut *mut c_char, api: *mut ffi::sqlite3_api_routines) -> c_int {
    if api.is_null() {
        return ffi::SQLITE_ERROR;
    }
    API.store(api, Ordering::Relaxed);
    let version = match unsafe { (*api).libversion_number } {
        Some(f) => unsafe { f() },
        None => 0,
    };
    if version < MIN_VERSION {
        if !err.is_null() {
            let msg = c"geotini needs SQLite 3.8.3 or newer";
            unsafe { *err = sqlite!(mprintf(c"%s".as_ptr(), msg.as_ptr())) };
        }
        return ffi::SQLITE_ERROR;
    }
    // Every function gives the same result for the same arguments and has
    // no side effects. SQLITE_INNOCUOUS is new in 3.31; older versions
    // drop flags they don't know, but say it only to those that do.
    let mut flags = ffi::SQLITE_UTF8 | ffi::SQLITE_DETERMINISTIC;
    if version >= 3_031_000 {
        flags |= ffi::SQLITE_INNOCUOUS;
    }
    for &(name, lo, hi, imp) in FUNCTIONS {
        for n in lo..=hi {
            let rc = sqlite!(create_function_v2(
                db,
                name.as_ptr(),
                n,
                flags,
                imp as *mut c_void,
                Some(call),
                None,
                None,
                None,
            ));
            if rc != ffi::SQLITE_OK {
                return rc;
            }
        }
    }
    ffi::SQLITE_OK
}

/// The entry point SQLite looks for in `geotini.so`, `geotini.dylib` or
/// `geotini.dll`, and the one to pass to `sqlite3_auto_extension` when the
/// static library is linked into a program.
///
/// # Safety
/// Called by SQLite with a connection and its routines table.
#[no_mangle]
pub unsafe extern "C" fn sqlite3_geotini_init(
    db: *mut ffi::sqlite3,
    err: *mut *mut c_char,
    api: *mut ffi::sqlite3_api_routines,
) -> c_int {
    catch_unwind(|| unsafe { init(db, err, api) }).unwrap_or(ffi::SQLITE_ERROR)
}

/// The entry point SQLite looks for in the library under the name cargo
/// gives it, `libgeotini_sqlite.so` and the like.
///
/// # Safety
/// As [`sqlite3_geotini_init`].
#[no_mangle]
pub unsafe extern "C" fn sqlite3_geotinisqlite_init(
    db: *mut ffi::sqlite3,
    err: *mut *mut c_char,
    api: *mut ffi::sqlite3_api_routines,
) -> c_int {
    unsafe { sqlite3_geotini_init(db, err, api) }
}

// ---------------------------------------------------------------- options

/// The encoder options at the argument positions `at`: precision,
/// z_precision, m_precision, checksum and favor, each NULL or missing for
/// its default. Checked in the PostgreSQL extension's order: precision,
/// favor, the Z and M precisions, then the check.
fn options(a: &Args, at: [usize; 5]) -> Result<Options, Fail> {
    const BAD: &str = "INVALID_PRECISION";
    let precision = match a.int(at[0], BAD)? {
        None => 5,
        Some(p @ 0..=15) => p as u8,
        Some(_) => return Err(Fail(BAD)),
    };
    let favor = match a.word(at[4])?.as_deref() {
        None | Some("default") => Favor::Default,
        Some("size") => Favor::Size,
        Some("speed") => Favor::Speed,
        Some(_) => return Err(Fail("INVALID_OPTION")),
    };
    let other = |i: usize| -> Result<Option<u8>, Fail> {
        match a.int(i, BAD)? {
            None | Some(-1) => Ok(None),
            Some(p @ 0..=15) => Ok(Some(p as u8)),
            Some(_) => Err(Fail(BAD)),
        }
    };
    let (z_precision, m_precision) = (other(at[1])?, other(at[2])?);
    let checksum = match a.word(at[3])?.as_deref() {
        None | Some("none") | Some("false") => Checksum::None,
        Some("short") => Checksum::Short,
        Some("full") | Some("true") => Checksum::Full,
        Some(_) => return Err(Fail("INVALID_OPTION")),
    };
    Ok(Options {
        precision,
        z_precision,
        m_precision,
        checksum,
        favor,
    })
}

/// The encoder options from argument 1 on.
fn encoder_options(a: &Args) -> Result<Options, Fail> {
    options(a, [1, 2, 3, 4, 5])
}

/// The decoder options from argument `at` on: checksum, max_length and
/// max_positions. A limit of -1 is none; NULL is the default.
fn decoder_options(a: &Args, at: usize) -> Result<DecodeOptions, Fail> {
    let checksum = a.boolean(at)?;
    let limit = |i: usize| -> Result<Option<Option<u64>>, Fail> {
        match a.int(i, "INVALID_OPTION")? {
            None => Ok(None),
            Some(-1) => Ok(Some(None)),
            Some(v) if v >= 0 => Ok(Some(Some(v as u64))),
            Some(_) => Err(Fail("INVALID_OPTION")),
        }
    };
    let mut o = DecodeOptions::new().with_required_checksum(checksum);
    if let Some(l) = limit(at + 1)? {
        o = o.with_max_length(l.map(|v| usize::try_from(v).unwrap_or(usize::MAX)));
    }
    if let Some(p) = limit(at + 2)? {
        o = o.with_max_positions(p);
    }
    Ok(o)
}

/// An SRID or SRS id argument, `default` when NULL or missing.
fn srid(a: &Args, i: usize, default: i32) -> Result<i32, Fail> {
    match a.int(i, "INVALID_OPTION")? {
        None => Ok(default),
        Some(v) => i32::try_from(v).map_err(|_| Fail("INVALID_OPTION")),
    }
}

// ---------------------------------------------------------------- the SQL functions

thread_local! {
    static DECODER: RefCell<Decoder> = RefCell::new(Decoder::new());
    static ENCODER: RefCell<Encoder> = RefCell::new(Encoder::new());
}

/// Encodes WKB straight to a string, with the thread's encoder.
fn encode_from_wkb(wkb: &[u8], o: &Options) -> Result<Out, Fail> {
    let mut s = String::new();
    ENCODER.with(|e| e.borrow_mut().encode_wkb_into(wkb, &Default::default(), o, &mut s))?;
    Ok(Out::Text(s))
}

/// Encodes WKB straight to a binary value.
fn value_from_wkb(wkb: &[u8], o: &Options) -> Result<Out, Fail> {
    let mut b = Vec::new();
    ENCODER.with(|e| {
        e.borrow_mut()
            .encode_wkb_value_into(wkb, &Default::default(), o, &mut b)
    })?;
    Ok(Out::Blob(b))
}

/// Decodes `s` with `o`, and gives the geometry and the dimension its
/// header says, which WKB needs for empty geometries.
fn decode_with_dim(s: &str, o: &DecodeOptions) -> Result<(Geometry, Dim), Fail> {
    DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(*o);
        let g = d.decode(s)?;
        let dim = d.peek(s)?.dim;
        Ok((g, dim))
    })
}

fn encode_geometry(g: &Geometry, o: &Options) -> Result<Out, Fail> {
    Ok(Out::Text(codec::encode(g, o)?))
}

fn version(_: &Args) -> Result<Out, Fail> {
    Ok(Out::Static(env!("CARGO_PKG_VERSION")))
}

fn encode(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    let g = geo::parse_geojson(&a.text(0)).map_err(Fail)?;
    encode_geometry(&g, &o)
}

fn encode_wkb(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    encode_from_wkb(a.blob(0), &o)
}

fn encode_gpkg(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    encode_from_wkb(gpkg::body(a.blob(0)).map_err(Fail)?, &o)
}

fn encode_spatialite(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    let g = spatialite::read(a.blob(0)).map_err(Fail)?;
    encode_geometry(&g, &o)
}

fn encode_line(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    let (flat, dim) = geo::parse_points(&a.text(0)).map_err(Fail)?;
    let mut s = String::new();
    codec::Encoder::new().encode_line_into(&flat, dim, &o, &mut s)?;
    Ok(Out::Text(s))
}

fn geojson(s: &str, o: &DecodeOptions) -> Result<String, Fail> {
    let g = codec::decode_with(s, o)?;
    let mut out = String::with_capacity(s.len() * 4 + 32);
    geo::write_geojson(&g, &mut out);
    Ok(out)
}

fn decode(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 1)?;
    Ok(Out::Text(geojson(&s, &o)?))
}

/// Like decode, but NULL for a string it refuses. Options that aren't one
/// of their values still raise.
fn try_decode(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 1)?;
    Ok(geojson(&s, &o).map_or(Out::Null, Out::Text))
}

/// The code `geotini_decode` would refuse the string with, or NULL when
/// it decodes. SQLite's SQL can't catch an error, so this is how a query
/// finds and sorts out bad strings.
fn error(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 1)?;
    Ok(match codec::decode_with(&s, &o) {
        Ok(_) => Out::Null,
        Err(e) => Out::Static(e.code()),
    })
}

fn decode_line(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 1)?;
    let mut flat = Vec::new();
    let dim = DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(o);
        d.decode_line_into(&s, &mut flat).map(|(_, dim)| dim)
    })?;
    let mut out = String::with_capacity(flat.len() * 12 + 2);
    geo::write_coords(&flat, dim.size(), &mut out);
    Ok(Out::Text(out))
}

fn decode_wkb(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 1)?;
    let mut out = Vec::new();
    DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(o);
        d.decode_wkb_into(&s, &WriteOptions::iso(), &mut out)
    })?;
    Ok(Out::Blob(out))
}

fn decode_gpkg(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let srs_id = srid(a, 1, 4326)?;
    let o = decoder_options(a, 2)?;
    let (g, dim) = decode_with_dim(&s, &o)?;
    let mut out = Vec::new();
    gpkg::write(&g, dim, srs_id, &mut out);
    Ok(Out::Blob(out))
}

fn decode_spatialite(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let srid = srid(a, 1, 4326)?;
    let o = decoder_options(a, 2)?;
    let (g, dim) = decode_with_dim(&s, &o)?;
    let mut out = Vec::new();
    spatialite::write(&g, dim, srid, &mut out).map_err(Fail)?;
    Ok(Out::Blob(out))
}

/// geotini_canonical(s [, to_precision, to_z_precision, to_m_precision,
/// to_checksum, checksum, max_length, max_positions]). With to_precision
/// NULL or missing it's the canonical string at the string's own settings;
/// with it, at the target's. A BLOB is refused first, then the decoder's
/// options are checked, then the target's, then `s` is read.
fn canonical(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 5)?;
    let to = if a.is_null(1) {
        if (2..=4).any(|i| !a.is_null(i)) {
            return Err(Fail("INVALID_PRECISION"));
        }
        None
    } else {
        // Index 8 is past the last argument, so favor is its default, then
        // replaced: a canonical string always comes from favor 'size'.
        Some(options(a, [1, 2, 3, 4, 8])?.with_favor(Favor::Size))
    };
    Ok(Out::Text(codec::canonical_with(&s, &o, to.as_ref())?))
}

// ---------------------------------------------------------------- the binary form

// SPEC.md section 23: the bits of a string 8 to a byte, in a BLOB. Each
// function is the one above for values, with the same arguments, and the
// value is always a BLOB: TEXT where a value goes is NOT_A_BLOB, checked
// before anything else but NULL.

/// Decodes a value with `o`, and gives the geometry and the dimension its
/// header says.
fn geometry_and_dim_of_value(b: &[u8], o: &DecodeOptions) -> Result<(Geometry, Dim), Fail> {
    DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(*o);
        let g = d.decode_value(b)?;
        let dim = d.peek_value(b)?.dim;
        Ok((g, dim))
    })
}

fn geometry_of_value(b: &[u8], o: &DecodeOptions) -> Result<Geometry, codec::Error> {
    DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(*o);
        d.decode_value(b)
    })
}

fn geojson_of_value(b: &[u8], o: &DecodeOptions) -> Result<String, Fail> {
    let g = geometry_of_value(b, o)?;
    let mut out = String::with_capacity(b.len() * 6 + 32);
    geo::write_geojson(&g, &mut out);
    Ok(out)
}

fn value_of(g: &Geometry, o: &Options) -> Result<Out, Fail> {
    let mut b = Vec::new();
    ENCODER.with(|e| e.borrow_mut().encode_value_into(g, o, &mut b))?;
    Ok(Out::Blob(b))
}

fn encode_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    let g = geo::parse_geojson(&a.text(0)).map_err(Fail)?;
    value_of(&g, &o)
}

fn encode_wkb_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    value_from_wkb(a.blob(0), &o)
}

fn encode_gpkg_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    value_from_wkb(gpkg::body(a.blob(0)).map_err(Fail)?, &o)
}

fn encode_spatialite_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    let g = spatialite::read(a.blob(0)).map_err(Fail)?;
    value_of(&g, &o)
}

fn encode_line_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let o = encoder_options(a)?;
    let (flat, dim) = geo::parse_points(&a.text(0)).map_err(Fail)?;
    let mut b = Vec::new();
    ENCODER.with(|e| e.borrow_mut().encode_line_value_into(&flat, dim, &o, &mut b))?;
    Ok(Out::Blob(b))
}

fn decode_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 1)?;
    Ok(Out::Text(geojson_of_value(b, &o)?))
}

/// Like decode_value, but NULL for a value it refuses. TEXT and options
/// that aren't one of their values still raise.
fn try_decode_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 1)?;
    Ok(geojson_of_value(b, &o).map_or(Out::Null, Out::Text))
}

/// The code `geotini_decode_value` would refuse the value with, or NULL.
fn error_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 1)?;
    Ok(match geometry_of_value(b, &o) {
        Ok(_) => Out::Null,
        Err(e) => Out::Static(e.code()),
    })
}

fn decode_line_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 1)?;
    let mut flat = Vec::new();
    let dim = DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(o);
        d.decode_line_value_into(b, &mut flat).map(|(_, dim)| dim)
    })?;
    let mut out = String::with_capacity(flat.len() * 12 + 2);
    geo::write_coords(&flat, dim.size(), &mut out);
    Ok(Out::Text(out))
}

fn decode_wkb_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 1)?;
    let mut out = Vec::new();
    DECODER.with(|d| {
        let mut d = d.borrow_mut();
        d.set_options(o);
        d.decode_wkb_value_into(b, &WriteOptions::iso(), &mut out)
    })?;
    Ok(Out::Blob(out))
}

fn decode_gpkg_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let srs_id = srid(a, 1, 4326)?;
    let o = decoder_options(a, 2)?;
    let (g, dim) = geometry_and_dim_of_value(b, &o)?;
    let mut out = Vec::new();
    gpkg::write(&g, dim, srs_id, &mut out);
    Ok(Out::Blob(out))
}

fn decode_spatialite_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let srid = srid(a, 1, 4326)?;
    let o = decoder_options(a, 2)?;
    let (g, dim) = geometry_and_dim_of_value(b, &o)?;
    let mut out = Vec::new();
    spatialite::write(&g, dim, srid, &mut out).map_err(Fail)?;
    Ok(Out::Blob(out))
}

/// geotini_canonical_value(value [, to_precision, to_z_precision,
/// to_m_precision, to_checksum, checksum, max_length, max_positions]), as
/// geotini_canonical for strings: the canonical value.
fn canonical_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 5)?;
    let to = if a.is_null(1) {
        if (2..=4).any(|i| !a.is_null(i)) {
            return Err(Fail("INVALID_PRECISION"));
        }
        None
    } else {
        Some(options(a, [1, 2, 3, 4, 8])?.with_favor(Favor::Size))
    };
    Ok(Out::Blob(codec::canonical_value_with(b, &o, to.as_ref())?))
}

/// geotini_to_value(s [, checksum, max_length, max_positions]): the value
/// of a string. The string is decoded with those options first, and one
/// that's refused raises its code.
fn to_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let s = a.string(0)?;
    let o = decoder_options(a, 1)?;
    Ok(Out::Blob(codec::to_value(&s, &o)?))
}

/// geotini_from_value(value [, checksum, max_length, max_positions]): the
/// string of a value, which must be a BLOB.
fn from_value(a: &Args) -> Result<Out, Fail> {
    if a.is_null(0) {
        return Ok(Out::Null);
    }
    let b = a.value(0)?;
    let o = decoder_options(a, 1)?;
    Ok(Out::Text(codec::from_value(b, &o)?))
}
