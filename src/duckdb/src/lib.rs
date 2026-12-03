//! geotini for DuckDB: a native extension over the geotini crate.
//!
//! The SQL API follows the PostgreSQL extension (src/postgres): the same
//! function names, the same options with the same names and defaults, and
//! the same error codes. Every function is a vectorized scalar function:
//! DuckDB hands it a chunk of rows (2,048 at most) and it fills the result
//! vector in one call. README.md describes the API.

use codec::wkb::{ReadOptions, WriteOptions};
use codec::{Checksum, DecodeOptions, Decoder, Dim, Encoder, Favor, Options};
use duckdb_neo::{
    connection::Context,
    data_chunk::VectorCollection,
    duckdb_entrypoint_c_api_v2,
    error::Error,
    extension::Extension,
    logical_type::{LogicalType, LogicalTypeID},
    macro_function::{MacroBody, MacroFunctionBuilder},
    scalar::{ScalarCallbacks, ScalarFunctionBuilder},
    signature::{FunctionDocumentationBuilder, FunctionParameter, SignatureBuilder},
    types::{BlobValue, List},
    vector::{DuckDBBytes, NativeElement, ReadableNativeElement, RowReader, Unknown, Vector, VectorReader},
    DuckDBType, Result,
};
use std::cell::RefCell;

// GeoJSON text, the same file as the SQLite extension's. Its GeoPackage and
// SpatiaLite code uses the rest.
#[allow(dead_code)]
#[path = "../../sqlite/src/geo.rs"]
mod geo;

#[duckdb_entrypoint_c_api_v2(extension_name = "geotini", api_version = "v2.0.1")]
pub fn entrypoint(extension: &Extension) -> Result<()> {
    register(extension)
}

// ---------------------------------------------------------------- errors

/// What each code means, after it in the message. The decode codes are
/// SPEC.md section 14's; the rest are the encoder's and this extension's.
fn describe(code: &str) -> &'static str {
    match code {
        "TRUNCATED" => "the string ends too early",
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
        "UNSUPPORTED_GEOMETRY" => {
            "a geometry GeoJSON can't hold: curves, surfaces, XYM, or an empty point in a MultiPoint"
        }
        "INVALID_ARRAY" => {
            "points must be a list of [lat, lng] lists, 2 to 4 values each, the same in every point, without NULLs"
        }
        _ => "an internal error, which is a bug in geotini",
    }
}

/// A refusal, as DuckDB's Invalid Input Error: `geotini: CODE: what it means`.
fn fail(code: &str) -> Error {
    Error::invalid_input(format!("geotini: {code}: {}", describe(code)))
}

fn codec_error(e: codec::Error) -> Error {
    fail(e.code())
}

// ---------------------------------------------------------------- GEOMETRY

/// DuckDB's GEOMETRY, read as the bytes it holds: little-endian ISO WKB,
/// the same bytes `geom::BLOB` gives.
struct Geom;

// SAFETY: GEOMETRY is stored like BLOB, as DuckDB's string slots.
unsafe impl NativeElement for Geom {
    const TYPE_ID: LogicalTypeID = LogicalTypeID::Geometry;
    type Native<'a> = DuckDBBytes<'a>;
}

// SAFETY: reads the validated physical slot, as duckdb-neo does for BLOB.
unsafe impl ReadableNativeElement for Geom {
    type Ref<'a> = &'a [u8];

    #[inline]
    unsafe fn get<'a, U: NativeElement>(reader: &VectorReader<'a, U>, physical: usize, _logical: usize) -> &'a [u8]
    where
        Self: 'a,
    {
        let data = reader.as_ptr() as *const DuckDBBytes<'a>;
        unsafe { &*data.add(physical) }.get_data()
    }
}

// ---------------------------------------------------------------- options

/// The encoder options, checked in the PostgreSQL extension's order:
/// precision, favor, the Z and M precisions, then the check.
fn options(precision: i32, z: i32, m: i32, checksum: &str, favor: &str) -> Result<Options> {
    const BAD: &str = "INVALID_PRECISION";
    if !(0..=15).contains(&precision) {
        return Err(fail(BAD));
    }
    let favor = match favor {
        "default" => Favor::Default,
        "size" => Favor::Size,
        "speed" => Favor::Speed,
        _ => return Err(fail("INVALID_OPTION")),
    };
    let other = |v: i32| -> Result<Option<u8>> {
        match v {
            -1 => Ok(None),
            0..=15 => Ok(Some(v as u8)),
            _ => Err(fail(BAD)),
        }
    };
    let (z_precision, m_precision) = (other(z)?, other(m)?);
    let checksum = match checksum {
        "none" | "false" => Checksum::None,
        "short" => Checksum::Short,
        "full" | "true" => Checksum::Full,
        _ => return Err(fail("INVALID_OPTION")),
    };
    Ok(Options {
        precision: precision as u8,
        z_precision,
        m_precision,
        checksum,
        favor,
    })
}

/// The decoder options: a required check, and the limits, -1 for none.
fn decode_options(checksum: bool, max_length: i64, max_positions: i64) -> Result<DecodeOptions> {
    let limit = |v: i64| -> Result<Option<u64>> {
        match v {
            -1 => Ok(None),
            0.. => Ok(Some(v as u64)),
            _ => Err(fail("INVALID_OPTION")),
        }
    };
    let (length, positions) = (limit(max_length)?, limit(max_positions)?);
    Ok(DecodeOptions::new()
        .with_required_checksum(checksum)
        .with_max_length(length.map(|v| usize::try_from(v).unwrap_or(usize::MAX)))
        .with_max_positions(positions))
}

/// The readers of the five encoder options, arguments `at` to `at + 4`.
struct EncoderArgs<'a> {
    precision: VectorReader<'a, i32>,
    z: VectorReader<'a, i32>,
    m: VectorReader<'a, i32>,
    checksum: VectorReader<'a, String>,
    favor: VectorReader<'a, String>,
    /// The last row's options, reused while they're the same, which is
    /// every row when they're constants.
    last: Option<((i32, i32, i32), Options)>,
}

impl<'a> EncoderArgs<'a> {
    fn new(v: &'a VectorCollection, at: usize) -> Result<Self> {
        Ok(EncoderArgs {
            precision: v.get_vector_at::<i32>(at)?.reader()?,
            z: v.get_vector_at::<i32>(at + 1)?.reader()?,
            m: v.get_vector_at::<i32>(at + 2)?.reader()?,
            checksum: v.get_vector_at::<String>(at + 3)?.reader()?,
            favor: v.get_vector_at::<String>(at + 4)?.reader()?,
            last: None,
        })
    }
    /// The options of `row`, `None` when one of them is NULL.
    fn get(&mut self, row: usize) -> Result<Option<Options>> {
        let (Some(p), Some(z), Some(m), Some(c), Some(f)) = (
            self.precision.get(row)?,
            self.z.get(row)?,
            self.m.get(row)?,
            self.checksum.get(row)?,
            self.favor.get(row)?,
        ) else {
            return Ok(None);
        };
        let key = (*p, *z, *m);
        if let Some((k, o)) = &self.last {
            if *k == key && checksum_word(o.checksum).contains(&c) && favor_word(o.favor) == f {
                return Ok(Some(*o));
            }
        }
        let o = options(*p, *z, *m, c, f)?;
        self.last = Some((key, o));
        Ok(Some(o))
    }
}

/// The spellings of each check, for comparing a row's option with the
/// last row's without parsing it again.
fn checksum_word(c: Checksum) -> &'static [&'static str] {
    match c {
        Checksum::None => &["none", "false"],
        Checksum::Short => &["short"],
        Checksum::Full => &["full", "true"],
    }
}

fn favor_word(f: Favor) -> &'static str {
    match f {
        Favor::Default => "default",
        Favor::Size => "size",
        Favor::Speed => "speed",
    }
}

/// The readers of the three decoder options, arguments `at` to `at + 2`.
struct DecoderArgs<'a> {
    checksum: VectorReader<'a, bool>,
    max_length: VectorReader<'a, i64>,
    max_positions: VectorReader<'a, i64>,
    last: Option<((bool, i64, i64), DecodeOptions)>,
}

impl<'a> DecoderArgs<'a> {
    fn new(v: &'a VectorCollection, at: usize) -> Result<Self> {
        Ok(DecoderArgs {
            checksum: v.get_vector_at::<bool>(at)?.reader()?,
            max_length: v.get_vector_at::<i64>(at + 1)?.reader()?,
            max_positions: v.get_vector_at::<i64>(at + 2)?.reader()?,
            last: None,
        })
    }
    fn get(&mut self, row: usize) -> Result<Option<DecodeOptions>> {
        let (Some(c), Some(l), Some(p)) = (
            self.checksum.get(row)?,
            self.max_length.get(row)?,
            self.max_positions.get(row)?,
        ) else {
            return Ok(None);
        };
        let key = (*c, *l, *p);
        if let Some((k, o)) = &self.last {
            if *k == key {
                return Ok(Some(*o));
            }
        }
        let o = decode_options(*c, *l, *p)?;
        self.last = Some((key, o));
        Ok(Some(o))
    }
}

// ---------------------------------------------------------------- the functions

#[derive(Clone, Copy, Debug)]
enum Input {
    GeoJson,
    Wkb,
    Geometry,
}

#[derive(Clone, Copy, Debug)]
enum Kind {
    Version,
    Encode(Input),
    EncodeLine,
    Decode,
    TryDecode,
    ErrorCode,
    DecodeLine,
    DecodeWkb,
    Canonical,
}

struct Function(Kind);

thread_local! {
    static DECODER: RefCell<Decoder> = RefCell::new(Decoder::new());
}

impl ScalarCallbacks for Function {
    type BindData = ();
    type InitData = ();

    fn exec(
        &self,
        _context: &Context,
        _bind: Option<&()>,
        _init: Option<&mut ()>,
        vectors: &mut VectorCollection,
        output: Vector<'_, Unknown>,
    ) -> Result<()> {
        let n = vectors.row_count()?;
        match self.0 {
            Kind::Version => {
                let mut out = output.cast::<String>()?;
                out.set_size(n)?;
                let mut w = out.writer()?;
                for row in 0..n {
                    w.set(row, env!("CARGO_PKG_VERSION"))?;
                }
                Ok(())
            }
            Kind::Encode(input) => encode(input, vectors, output, n),
            Kind::EncodeLine => encode_line(vectors, output, n),
            Kind::Decode | Kind::TryDecode | Kind::ErrorCode => decode_text(self.0, vectors, output, n),
            Kind::DecodeLine => decode_line(vectors, output, n),
            Kind::DecodeWkb => decode_wkb(vectors, output, n),
            Kind::Canonical => canonical(vectors, output, n),
        }
    }
}

fn encode(input: Input, v: &VectorCollection, output: Vector<'_, Unknown>, n: usize) -> Result<()> {
    let mut out = output.cast::<String>()?;
    out.set_size(n)?;
    let mut w = out.writer()?;
    let mut opts = EncoderArgs::new(v, 1)?;
    let mut s = String::new();
    let mut encoder = Encoder::new();
    let read = ReadOptions::new();
    // Each input type has its own reader; the rows go through one loop.
    enum In<'a> {
        Text(VectorReader<'a, String>),
        Blob(VectorReader<'a, BlobValue>),
        Geom(VectorReader<'a, Geom>),
    }
    let r = match input {
        Input::GeoJson => In::Text(v.get_vector_at::<String>(0)?.reader()?),
        Input::Wkb => In::Blob(v.get_vector_at::<BlobValue>(0)?.reader()?),
        Input::Geometry => In::Geom(v.get_vector_at::<Geom>(0)?.reader()?),
    };
    for row in 0..n {
        // GeoJSON is parsed to a geometry; WKB is encoded from its bytes.
        enum Row<'a> {
            Json(std::result::Result<codec::Geometry, &'static str>),
            Wkb(&'a [u8]),
        }
        let input = match &r {
            In::Text(r) => r.get(row)?.map(|t| Row::Json(geo::parse_geojson(t))),
            In::Blob(r) => r.get(row)?.map(Row::Wkb),
            In::Geom(r) => r.get(row)?.map(Row::Wkb),
        };
        // NULL in gives NULL out before the options are looked at, as a
        // STRICT function does in PostgreSQL.
        let Some(input) = input else {
            w.set_null(row)?;
            continue;
        };
        let Some(o) = opts.get(row)? else {
            w.set_null(row)?;
            continue;
        };
        s.clear();
        match input {
            Row::Json(g) => codec::encode_into(&g.map_err(fail)?, &o, &mut s).map_err(codec_error)?,
            Row::Wkb(b) => encoder
                .encode_wkb_into(b, &read, &o, &mut s)
                .map_err(|e| fail(e.code()))?,
        }
        w.set(row, &s)?;
    }
    Ok(())
}

fn encode_line(v: &VectorCollection, output: Vector<'_, Unknown>, n: usize) -> Result<()> {
    let mut out = output.cast::<String>()?;
    out.set_size(n)?;
    let mut w = out.writer()?;
    let mut opts = EncoderArgs::new(v, 1)?;
    let points = v.get_vector_at::<List<List<f64>>>(0)?;
    let rows = points.list_reader()?;
    let mut flat = Vec::new();
    let mut encoder = codec::Encoder::new();
    let mut s = String::new();
    for row in 0..n {
        // NULL in gives NULL out before the options are looked at, as a
        // STRICT function does in PostgreSQL.
        let Some(line) = rows.get(row)? else {
            w.set_null(row)?;
            continue;
        };
        let Some(o) = opts.get(row)? else {
            w.set_null(row)?;
            continue;
        };
        flat.clear();
        let mut size = 0;
        for p in line.iter() {
            let p = p.ok_or_else(|| fail("INVALID_ARRAY"))?;
            let before = flat.len();
            for x in p.iter() {
                flat.push(*x.ok_or_else(|| fail("INVALID_ARRAY"))?);
            }
            let k = flat.len() - before;
            if !(2..=4).contains(&k) || (size != 0 && k != size) {
                return Err(fail("INVALID_ARRAY"));
            }
            size = k;
        }
        let dim = if size == 0 {
            Dim::Xy
        } else {
            Dim::from_size(size).unwrap()
        };
        s.clear();
        encoder.encode_line_into(&flat, dim, &o, &mut s).map_err(codec_error)?;
        w.set(row, &s)?;
    }
    Ok(())
}

/// geotini_decode, geotini_try_decode and geotini_error: text out.
fn decode_text(kind: Kind, v: &VectorCollection, output: Vector<'_, Unknown>, n: usize) -> Result<()> {
    let mut out = output.cast::<String>()?;
    out.set_size(n)?;
    let mut w = out.writer()?;
    let strings = v.get_vector_at::<String>(0)?.reader()?;
    let mut opts = DecoderArgs::new(v, 1)?;
    let mut text = String::new();
    for row in 0..n {
        // NULL in gives NULL out before the options are looked at, as a
        // STRICT function does in PostgreSQL.
        let Some(s) = strings.get(row)? else {
            w.set_null(row)?;
            continue;
        };
        let Some(o) = opts.get(row)? else {
            w.set_null(row)?;
            continue;
        };
        match (kind, codec::decode_with(s, &o)) {
            (Kind::ErrorCode, Ok(_)) => w.set_null(row)?,
            (Kind::ErrorCode, Err(e)) => w.set(row, e.code())?,
            (Kind::TryDecode, Err(_)) => w.set_null(row)?,
            (_, Err(e)) => return Err(codec_error(e)),
            (_, Ok(g)) => {
                text.clear();
                geo::write_geojson(&g, &mut text);
                w.set(row, &text)?;
            }
        }
    }
    Ok(())
}

fn decode_wkb(v: &VectorCollection, output: Vector<'_, Unknown>, n: usize) -> Result<()> {
    let mut out = output.cast::<BlobValue>()?;
    out.set_size(n)?;
    let mut w = out.writer()?;
    let strings = v.get_vector_at::<String>(0)?.reader()?;
    let mut opts = DecoderArgs::new(v, 1)?;
    let mut bytes = Vec::new();
    DECODER.with(|d| {
        let mut d = d.borrow_mut();
        for row in 0..n {
            // NULL in gives NULL out before the options are looked at, as a
            // STRICT function does in PostgreSQL.
            let Some(s) = strings.get(row)? else {
                w.set_null(row)?;
                continue;
            };
            let Some(o) = opts.get(row)? else {
                w.set_null(row)?;
                continue;
            };
            d.set_options(o);
            bytes.clear();
            d.decode_wkb_into(s, &WriteOptions::iso(), &mut bytes)
                .map_err(codec_error)?;
            w.set(row, &bytes)?;
        }
        Ok(())
    })
}

fn decode_line(v: &VectorCollection, output: Vector<'_, Unknown>, n: usize) -> Result<()> {
    let strings = v.get_vector_at::<String>(0)?.reader()?;
    let mut opts = DecoderArgs::new(v, 1)?;
    // Every row first: the list's children are sized before they're written.
    let mut rows: Vec<Option<(usize, usize)>> = Vec::with_capacity(n);
    let mut flat = Vec::new();
    let mut one = Vec::new();
    let (mut points, mut values) = (0, 0);
    DECODER.with(|d| -> Result<()> {
        let mut d = d.borrow_mut();
        for row in 0..n {
            // NULL in gives NULL out before the options are looked at, as a
            // STRICT function does in PostgreSQL.
            let Some(s) = strings.get(row)? else {
                rows.push(None);
                continue;
            };
            let Some(o) = opts.get(row)? else {
                rows.push(None);
                continue;
            };
            d.set_options(o);
            // Each line into an empty buffer, then onto the rest: the
            // crate's decode_line_into puts Z and M in the wrong slots when
            // the buffer it appends to doesn't hold whole positions of the
            // line's own dimension (geotini 0.1.0).
            one.clear();
            let (count, dim) = d.decode_line_into(s, &mut one).map_err(codec_error)?;
            flat.extend_from_slice(&one);
            rows.push(Some((count, dim.size())));
            points += count;
            values += one.len();
        }
        Ok(())
    })?;
    let mut out = output.cast::<List<List<f64>>>()?;
    out.set_size(n)?;
    out.set_child_size(points)?;
    out.children_mut()
        .ok_or_else(|| fail("INTERNAL_ERROR"))?
        .get_vector_at_mut::<List<f64>>(0)?
        .set_child_size(values)?;
    let mut w = out.list_writer()?;
    let mut at = 0;
    for (row, r) in rows.into_iter().enumerate() {
        match r {
            None => w.set_null(row)?,
            Some((count, size)) => {
                let line = &flat[at..at + count * size];
                at += count * size;
                let points: Vec<List<f64>> = line
                    .chunks_exact(size)
                    .map(|p| List(p.iter().map(|x| Some(*x)).collect()))
                    .collect();
                w.set_elements(row, points.iter().map(Some))?;
            }
        }
    }
    Ok(())
}

/// geotini_canonical(s, to_precision := NULL, to_z_precision := -1,
/// to_m_precision := -1, to_checksum := 'none', checksum := false,
/// max_length, max_positions). NULL arguments reach this function, since
/// a NULL to_precision means the string's own settings; any other NULL
/// gives NULL. The decoder's options are checked first, then the target's,
/// then `s` is read.
fn canonical(v: &VectorCollection, output: Vector<'_, Unknown>, n: usize) -> Result<()> {
    let mut out = output.cast::<String>()?;
    out.set_size(n)?;
    let mut w = out.writer()?;
    let strings = v.get_vector_at::<String>(0)?.reader()?;
    let to_p = v.get_vector_at::<i32>(1)?.reader()?;
    let to_z = v.get_vector_at::<i32>(2)?.reader()?;
    let to_m = v.get_vector_at::<i32>(3)?.reader()?;
    let to_c = v.get_vector_at::<String>(4)?.reader()?;
    let mut opts = DecoderArgs::new(v, 5)?;
    for row in 0..n {
        let Some(s) = strings.get(row)? else {
            w.set_null(row)?;
            continue;
        };
        let (Some(o), Some(z), Some(m), Some(c)) = (opts.get(row)?, to_z.get(row)?, to_m.get(row)?, to_c.get(row)?)
        else {
            w.set_null(row)?;
            continue;
        };
        let to = match to_p.get(row)? {
            None => {
                if *z != -1 || *m != -1 || c != "none" {
                    return Err(fail("INVALID_PRECISION"));
                }
                None
            }
            Some(p) => Some(options(*p, *z, *m, c, "size")?),
        };
        let c = codec::canonical_with(s, &o, to.as_ref()).map_err(codec_error)?;
        w.set(row, &c)?;
    }
    Ok(())
}

// ---------------------------------------------------------------- registration

const CATEGORY: &str = "geotini";

fn docs(description: &str, example: &str) -> FunctionDocumentationBuilder {
    FunctionDocumentationBuilder::new()
        .description(description)
        .add_example("", example)
        .add_category(CATEGORY)
}

fn encoder_params(sig: SignatureBuilder) -> SignatureBuilder {
    sig.param(FunctionParameter::with_default("precision", 5i32))
        .param(FunctionParameter::with_default("z_precision", -1i32))
        .param(FunctionParameter::with_default("m_precision", -1i32))
        .param(FunctionParameter::with_default("checksum", "none".to_string()))
        .param(FunctionParameter::with_default("favor", "default".to_string()))
}

fn decoder_params(sig: SignatureBuilder) -> SignatureBuilder {
    sig.param(FunctionParameter::with_default("checksum", false))
        .param(FunctionParameter::with_default("max_length", 16_777_216i64))
        .param(FunctionParameter::with_default("max_positions", 1_048_576i64))
}

fn scalar(ext: &Extension, name: &str, sig: SignatureBuilder, kind: Kind) -> Result<()> {
    ScalarFunctionBuilder::new(name, sig, Function(kind)).register(ext)
}

fn register(ext: &Extension) -> Result<()> {
    let text = || String::logical_type(ext);
    let blob = || BlobValue::logical_type(ext);
    let geometry = || LogicalType::from_text(ext, "GEOMETRY");
    let rows = || List::<List<f64>>::logical_type(ext);

    scalar(
        ext,
        "geotini_version",
        SignatureBuilder::new()
            .return_type(text()?)
            .documentation(docs("The version of the geotini extension.", "geotini_version()")),
        Kind::Version,
    )?;

    let pt = r#"'{"type":"Point","coordinates":[13.40495,52.52001]}'"#;
    for (input, param, ty, description, example) in [
        (
            Input::GeoJson,
            "geojson",
            text()?,
            "Encodes a GeoJSON geometry, given as text, to a geotini string.",
            format!("geotini_encode({pt}, precision := 6)"),
        ),
        (
            Input::Geometry,
            "geom",
            geometry()?,
            "Encodes a GEOMETRY to a geotini string. Z and M are kept; XYM, curves and surfaces are refused.",
            "geotini_encode('POINT (13.40495 52.52001)'::GEOMETRY)".to_string(),
        ),
    ] {
        scalar(
            ext,
            "geotini_encode",
            encoder_params(SignatureBuilder::new().param(FunctionParameter::with_type(param, ty)))
                .return_type(text()?)
                .documentation(docs(description, &example)),
            Kind::Encode(input),
        )?;
    }
    scalar(
        ext,
        "geotini_encode_wkb",
        encoder_params(SignatureBuilder::new().param(FunctionParameter::with_type("wkb", blob()?)))
            .return_type(text()?)
            .documentation(docs(
                "Encodes WKB or EWKB, in either byte order, to a geotini string. An SRID is dropped.",
                "geotini_encode_wkb(ST_AsWKB(geom), precision := 6)",
            )),
        Kind::Encode(Input::Wkb),
    )?;
    scalar(
        ext,
        "geotini_encode_line",
        encoder_params(SignatureBuilder::new().param(FunctionParameter::with_type("points", rows()?)))
            .return_type(text()?)
            .documentation(docs(
                "Encodes [lat, lng(, z(, m))] points, polyline order, as a LineString.",
                "geotini_encode_line([[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]])",
            )),
        Kind::EncodeLine,
    )?;

    let s = || FunctionParameter::new::<String>("s");
    for (name, kind, ty, description) in [
        (
            "geotini_decode",
            Kind::Decode,
            text()?,
            "Decodes a geotini string to GeoJSON text.",
        ),
        (
            "geotini_try_decode",
            Kind::TryDecode,
            text()?,
            "Decodes a geotini string to GeoJSON text, or NULL when the string is refused.",
        ),
        (
            "geotini_error",
            Kind::ErrorCode,
            text()?,
            "The code geotini_decode would refuse the string with, or NULL when it decodes.",
        ),
        (
            "geotini_decode_line",
            Kind::DecodeLine,
            rows()?,
            "Decodes a LineString to [lat, lng(, z(, m))] points, polyline order.",
        ),
        (
            "geotini_decode_wkb",
            Kind::DecodeWkb,
            blob()?,
            "Decodes a geotini string to little-endian ISO WKB.",
        ),
    ] {
        scalar(
            ext,
            name,
            decoder_params(SignatureBuilder::new().param(s()))
                .return_type(ty)
                .documentation(docs(description, &format!("{name}('DZqSC6hPP')"))),
            kind,
        )?;
    }

    ScalarFunctionBuilder::new(
        "geotini_canonical",
        decoder_params(
            SignatureBuilder::new()
                .param(s())
                .param(FunctionParameter::with_default("to_precision", None::<i32>))
                .param(FunctionParameter::with_default("to_z_precision", -1i32))
                .param(FunctionParameter::with_default("to_m_precision", -1i32))
                .param(FunctionParameter::with_default("to_checksum", "none".to_string())),
        )
        .return_type(text()?)
        .documentation(docs(
            "The canonical string for what the string decodes to: at its own precisions and kind of check, \
             or at the target's when to_precision is given. Use it as a key.",
            "geotini_canonical(s, to_precision := 6)",
        )),
        Function(Kind::Canonical),
    )
    .set_property(duckdb_neo::enums::FunctionProperty::HasSpecialNullHandling(true))
    .register(ext)?;

    // GEOMETRY out goes through DuckDB's own cast, which checks the WKB.
    MacroFunctionBuilder::new(
        "geotini_decode_geometry",
        SignatureBuilder::new()
            .param(FunctionParameter::new::<String>("s"))
            .param(FunctionParameter::with_default("checksum", false))
            .param(FunctionParameter::with_default("max_length", 16_777_216i64))
            .param(FunctionParameter::with_default("max_positions", 1_048_576i64))
            .documentation(docs(
                "Decodes a geotini string to a GEOMETRY.",
                "geotini_decode_geometry('DZqSC6hPP')",
            )),
        MacroBody::Scalar(
            "geotini_decode_wkb(s, checksum := checksum, max_length := max_length, \
             max_positions := max_positions)::GEOMETRY"
                .to_string(),
        ),
    )
    .register(ext)?;

    // One geotini string a line, from any file read_csv reads: local,
    // compressed, globbed or remote.
    MacroFunctionBuilder::new(
        "read_geotini",
        SignatureBuilder::new()
            .param(FunctionParameter::new::<String>("path"))
            .documentation(docs(
                "Reads a file of geotini strings, one a line, as a column s.",
                "SELECT geotini_decode_geometry(s) FROM read_geotini('shapes.txt')",
            )),
        MacroBody::Table(
            "SELECT s FROM read_csv(path, columns = {'s': 'VARCHAR'}, header = false, delim = '\\t', \
             quote = '', escape = '', auto_detect = false)"
                .to_string(),
        ),
    )
    .register(ext)?;
    Ok(())
}
