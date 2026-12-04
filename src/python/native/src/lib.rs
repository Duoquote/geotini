//! `geotini._native`: the Rust crate in `src/rust`, bound to Python with
//! PyO3.
//!
//! `geotini/__init__.py` takes `encode`, `decode`, `encode_line`,
//! `decode_line` and `canonical` from here when this module imports. They
//! must behave like the ones in `geotini/_pure.py` in every observable way:
//! the same dicts and lists of floats back, the same canonical strings,
//! `geotini._error.GeotiniError` with the same codes, and `TypeError` or
//! `ValueError` for the same bad input or option, in the same order.
//! `tests/test_native.py` checks that against the pure module. The default
//! and 'speed' encoders aren't normative: their strings must decode to what
//! the pure module's decode to, not be the same strings.
//!
//! `value.rs` has the binary form of SPEC.md section 23, the seven
//! functions `__init__.py` takes from here when all seven are here.
//!
//! The batch functions in `batch.rs` work on flat buffers and have no
//! pure-Python twin; they're for the array adapters.

// The #[pyfunction] signatures mirror the Python ones, keyword arguments
// and all.
#![allow(clippy::too_many_arguments)]

use std::cell::RefCell;

use geotini::{Checksum, Coords, DecodeOptions, Decoder, Encoder, Error, Favor, Geometry, Options};
use pyo3::exceptions::{PyTypeError, PyValueError};
use pyo3::ffi;
use pyo3::prelude::*;
use pyo3::sync::PyOnceLock;
use pyo3::types::{PyBool, PyBytes, PyDict, PyFloat, PyInt, PyString, PyType};

mod batch;
mod input;
mod output;
mod value;
mod wkb;

static GEOTINI_ERROR: PyOnceLock<Py<PyType>> = PyOnceLock::new();

thread_local! {
    static ENCODER: RefCell<Encoder> = RefCell::new(Encoder::new());
    static DECODER: RefCell<Decoder> = RefCell::new(Decoder::new());
}

/// The calling thread's encoder. The free-threaded build runs many threads
/// at once, and each keeps its own buffers.
pub(crate) fn with_encoder<R>(f: impl FnOnce(&mut Encoder) -> R) -> R {
    ENCODER.with(|e| match e.try_borrow_mut() {
        Ok(mut e) => f(&mut e),
        Err(_) => f(&mut Encoder::new()),
    })
}

/// The calling thread's decoder, set to these options.
pub(crate) fn with_decoder<R>(o: &DecodeOptions, f: impl FnOnce(&mut Decoder) -> R) -> R {
    DECODER.with(|d| match d.try_borrow_mut() {
        Ok(mut d) => {
            d.set_options(*o);
            f(&mut d)
        }
        Err(_) => f(&mut Decoder::with_options(*o)),
    })
}

/// Work this size or larger runs with the GIL released (detached from the
/// interpreter, on the free-threaded build). Detaching and attaching again
/// cost 50 to 130 ns per call when measured, 5 to 15% of encoding or
/// decoding a 5-point polygon, so small calls keep the GIL. The unit is
/// characters for decoding and positions for encoding.
pub(crate) const DETACH_CHARS: usize = 2048;
pub(crate) const DETACH_POSITIONS: usize = 512;

/// `geotini._error.GeotiniError(code)`, the class the pure module raises.
pub(crate) fn geotini_error(py: Python<'_>, code: &str) -> PyErr {
    match GEOTINI_ERROR
        .import(py, "geotini._error", "GeotiniError")
        .and_then(|cls| cls.call1((code,)))
    {
        Ok(e) => PyErr::from_value(e),
        Err(e) => e,
    }
}

pub(crate) fn repr(x: &Bound<'_, PyAny>) -> String {
    x.repr()
        .map(|r| r.to_string())
        .unwrap_or_else(|_| "<object>".into())
}

/// `_precision` of `_enc.py`: an int (not a bool) from 0 to 15, or None for
/// the default. Anything else is a ValueError, as in the pure module.
fn precision(v: Option<&Bound<'_, PyAny>>, name: &str, default: u8) -> PyResult<u8> {
    let Some(v) = v.filter(|v| !v.is_none()) else {
        return Ok(default);
    };
    if !v.is_instance_of::<PyBool>() && v.is_instance_of::<PyInt>() {
        if let Ok(p @ 0..=15) = v.extract::<i64>() {
            return Ok(p as u8);
        }
    }
    Err(PyValueError::new_err(format!(
        "{name} must be an integer from 0 to 15, got {}",
        repr(v)
    )))
}

/// `isinstance(v, str) and v == name`.
fn is_str(v: &Bound<'_, PyAny>, name: &str) -> bool {
    v.cast::<PyString>()
        .is_ok_and(|s| s.as_any().eq(name).unwrap_or(false))
}

/// `v is True` or `v is False`: None for anything else, 0 and 1 included.
fn as_bool(v: &Bound<'_, PyAny>) -> Option<bool> {
    v.cast::<PyBool>().ok().map(|b| b.is_true())
}

/// `_check` of `_enc.py`: None or False for no check, True for the full
/// one, 'short' for the short one. Anything else is a ValueError.
fn checksum(v: Option<&Bound<'_, PyAny>>) -> PyResult<Checksum> {
    let Some(v) = v.filter(|v| !v.is_none()) else {
        return Ok(Checksum::None);
    };
    match as_bool(v) {
        Some(false) => Ok(Checksum::None),
        Some(true) => Ok(Checksum::Full),
        None if is_str(v, "short") => Ok(Checksum::Short),
        None => Err(PyValueError::new_err(format!(
            "checksum must be False, True or 'short', got {}",
            repr(v)
        ))),
    }
}

/// The encoding options, checked in the order `_options` checks them: the
/// precisions, the check, then favor.
pub(crate) fn options(
    precision_: Option<&Bound<'_, PyAny>>,
    z_precision: Option<&Bound<'_, PyAny>>,
    m_precision: Option<&Bound<'_, PyAny>>,
    checksum_: Option<&Bound<'_, PyAny>>,
    favor: Option<&Bound<'_, PyAny>>,
) -> PyResult<Options> {
    let p = precision(precision_, "precision", 5)?;
    let zp = precision(z_precision, "z_precision", p)?;
    let mp = precision(m_precision, "m_precision", p)?;
    let checksum = checksum(checksum_)?;
    let favor = match favor.filter(|f| !f.is_none()) {
        None => Favor::Default,
        Some(f) if is_str(f, "size") => Favor::Size,
        Some(f) if is_str(f, "speed") => Favor::Speed,
        Some(f) => {
            return Err(PyValueError::new_err(format!(
                "favor must be None, 'size' or 'speed', got {}",
                repr(f)
            )))
        }
    };
    Ok(Options {
        precision: p,
        z_precision: Some(zp),
        m_precision: Some(mp),
        checksum,
        favor,
    })
}

/// `_limit` of `_dec.py`: None for the default, float('inf') for no limit,
/// or an int (not a bool) from 0 up. Anything else is a ValueError.
fn limit(v: Option<&Bound<'_, PyAny>>, name: &str, default: u64) -> PyResult<Option<u64>> {
    let Some(v) = v.filter(|v| !v.is_none()) else {
        return Ok(Some(default));
    };
    if v.is_exact_instance_of::<PyFloat>() && v.extract::<f64>()? == f64::INFINITY {
        return Ok(None);
    }
    if v.is_instance_of::<PyInt>() && !v.is_instance_of::<PyBool>() && !v.lt(0)? {
        // An int past 2^64 limits nothing a string can hold either.
        return Ok(Some(v.extract::<u64>().unwrap_or(u64::MAX)));
    }
    Err(PyValueError::new_err(format!(
        "{name} must be an integer from 0 up, float('inf') for no limit, or None for the default, got {}",
        repr(v)
    )))
}

/// `decode_options` of `_dec.py`: the decoder's options, checked in this
/// order. checksum None or False requires no check, True or 'short' a
/// check of either kind.
pub(crate) fn decode_options(
    checksum: Option<&Bound<'_, PyAny>>,
    max_length: Option<&Bound<'_, PyAny>>,
    max_positions: Option<&Bound<'_, PyAny>>,
) -> PyResult<DecodeOptions> {
    if checksum.is_none() && max_length.is_none() && max_positions.is_none() {
        return Ok(DecodeOptions::new());
    }
    let require = match checksum.filter(|c| !c.is_none()) {
        None => false,
        Some(c) => match as_bool(c) {
            Some(b) => b,
            None if is_str(c, "short") => true,
            None => {
                return Err(PyValueError::new_err(format!(
                    "checksum must be False, True or 'short', got {}",
                    repr(c)
                )))
            }
        },
    };
    let max_length = limit(
        max_length,
        "max_length",
        DecodeOptions::DEFAULT_MAX_LENGTH as u64,
    )?;
    let max_positions = limit(
        max_positions,
        "max_positions",
        DecodeOptions::DEFAULT_MAX_POSITIONS,
    )?;
    Ok(DecodeOptions::new()
        .with_required_checksum(require)
        .with_max_length(max_length.map(|n| usize::try_from(n).unwrap_or(usize::MAX)))
        .with_max_positions(max_positions))
}

/// `target` of `_enc.py`: what canonical() takes as `to`. A precision from
/// 0 to 15 (and no check), or a mapping with only the keys of encode()'s
/// options, whose favor may only be None or 'size'; missing keys take
/// encode()'s defaults. Anything else is a ValueError.
pub(crate) fn target(to: &Bound<'_, PyAny>) -> PyResult<Options> {
    let py = to.py();
    if input::is_mapping(to)? {
        const KEYS: [&str; 5] = [
            "precision",
            "z_precision",
            "m_precision",
            "checksum",
            "favor",
        ];
        for k in to.try_iter()? {
            let k = k?;
            let mut known = false;
            for name in KEYS {
                // `k in KEYS` compares each name with k.
                if PyString::new(py, name).as_any().eq(&k)? {
                    known = true;
                    break;
                }
            }
            if !known {
                return Err(PyValueError::new_err(format!(
                    "to takes precision, z_precision, m_precision and checksum, not {}",
                    repr(&k)
                )));
            }
        }
        let get = |key: &str| -> PyResult<Bound<'_, PyAny>> {
            if to.is_exact_instance_of::<PyDict>() {
                let d = to.cast::<PyDict>()?;
                return Ok(d.get_item(key)?.unwrap_or_else(|| py.None().into_bound(py)));
            }
            to.call_method1("get", (key,))
        };
        let favor = get("favor")?;
        if !favor.is_none() && !is_str(&favor, "size") {
            return Err(PyValueError::new_err(format!(
                "canonical writes with favor 'size', got {}",
                repr(&favor)
            )));
        }
        let o = options(
            Some(&get("precision")?),
            Some(&get("z_precision")?),
            Some(&get("m_precision")?),
            Some(&get("checksum")?),
            None,
        )?;
        return Ok(o.with_favor(Favor::Size));
    }
    if !to.is_instance_of::<PyBool>() && to.is_instance_of::<PyInt>() {
        if let Ok(p @ 0..=15) = to.extract::<i64>() {
            let p = p as u8;
            return Ok(Options::precision(p)
                .with_z_precision(p)
                .with_m_precision(p)
                .with_favor(Favor::Size));
        }
    }
    Err(PyValueError::new_err(format!(
        "to must be a precision from 0 to 15 or a dict of the options of encode, got {}",
        repr(to)
    )))
}

/// An encoder error after the input was checked: only a path past
/// 134,217,719 points gets here. The pure module raises ValueError too.
pub(crate) fn encode_error(e: Error) -> PyErr {
    PyValueError::new_err(e.to_string())
}

/// The text of a str argument, as ASCII bytes the Rust decoder reads.
///
/// A string with a character outside ASCII is refused with BAD_CHARACTER,
/// or with LIMIT_EXCEEDED when its UTF-8 bytes are more than max_length
/// (SPEC.md section 14, where a lone surrogate counts 3, the bytes of
/// U+FFFD). So such a string becomes its UTF-8 bytes, with `?` for each
/// byte outside ASCII: the Rust decoder counts the bytes and refuses the
/// `?`, with the codes the pure decoder gives. Only these strings are
/// encoded twice; an ASCII one takes the first branch as before.
///
/// The bytes object is kept and borrowed rather than copied into a String:
/// under the stable ABI for 3.9 there's no way to borrow a str's text, and
/// `PyString::to_cow` makes two copies.
pub(crate) fn text_of<'py>(s: &Bound<'py, PyAny>) -> PyResult<Text<'py>> {
    let Ok(st) = s.cast::<PyString>() else {
        let name = s
            .get_type()
            .name()
            .map(|n| n.to_string())
            .unwrap_or_default();
        return Err(PyTypeError::new_err(format!("Expected a str, got {name}")));
    };
    let py = s.py();
    // SAFETY: PyUnicode_AsASCIIString returns a new reference, or null with
    // an exception set (UnicodeEncodeError for any other character), which
    // from_owned_ptr_or_err takes.
    let ascii =
        unsafe { Bound::from_owned_ptr_or_err(py, ffi::PyUnicode_AsASCIIString(st.as_ptr())) };
    let b = match ascii {
        Ok(b) => b.cast_into::<PyBytes>()?,
        Err(_) => {
            let utf8 = st.call_method1("encode", ("utf-8", "surrogatepass"))?;
            let utf8 = utf8.cast::<PyBytes>()?.as_bytes();
            PyBytes::new_with(py, utf8.len(), |out| {
                for (o, &c) in out.iter_mut().zip(utf8) {
                    *o = if c < 0x80 { c } else { b'?' };
                }
                Ok(())
            })?
        }
    };
    Ok(Text(b))
}

/// ASCII text held in a bytes object.
pub(crate) struct Text<'py>(Bound<'py, PyBytes>);

impl Text<'_> {
    pub(crate) fn as_str(&self) -> &str {
        // Only ASCII gets here, so this never falls back.
        std::str::from_utf8(self.0.as_bytes()).unwrap_or("")
    }
}

#[pyfunction]
#[pyo3(
    signature = (geometry, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None),
    text_signature = "(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)"
)]
/// Encode a GeoJSON geometry (a dict, a Feature or anything with
/// __geo_interface__) as a geotini string. Same as geotini._pure.encode.
fn encode(
    py: Python<'_>,
    geometry: Bound<'_, PyAny>,
    precision: Option<Bound<'_, PyAny>>,
    z_precision: Option<Bound<'_, PyAny>>,
    m_precision: Option<Bound<'_, PyAny>>,
    checksum: Option<Bound<'_, PyAny>>,
    favor: Option<Bound<'_, PyAny>>,
) -> PyResult<String> {
    let o = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let (g, positions) = input::geometry(py, geometry, &o)?;
    let run = || with_encoder(|e| e.encode(&g, &o));
    let r = if positions >= DETACH_POSITIONS {
        py.detach(run)
    } else {
        run()
    };
    r.map_err(encode_error)
}

#[pyfunction]
#[pyo3(
    signature = (points, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None),
    text_signature = "(points, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)"
)]
/// Encode [[lat, lng], ...] points as a geotini LineString. Same as
/// geotini._pure.encode_line.
fn encode_line(
    py: Python<'_>,
    points: Bound<'_, PyAny>,
    precision: Option<Bound<'_, PyAny>>,
    z_precision: Option<Bound<'_, PyAny>>,
    m_precision: Option<Bound<'_, PyAny>>,
    checksum: Option<Bound<'_, PyAny>>,
    favor: Option<Bound<'_, PyAny>>,
) -> PyResult<String> {
    let o = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let (flat, dim) = input::line(py, points, &o)?;
    let run = || {
        with_encoder(|e| {
            let mut s = String::new();
            e.encode_line_into(&flat, dim, &o, &mut s).map(|_| s)
        })
    };
    let r = if flat.len() >= 2 * DETACH_POSITIONS {
        py.detach(run)
    } else {
        run()
    };
    r.map_err(encode_error)
}

#[pyfunction]
#[pyo3(
    signature = (s, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(s, *, checksum=False, max_length=None, max_positions=None)"
)]
/// Decode a geotini string to a GeoJSON geometry dict. Raises GeotiniError.
/// Same as geotini._pure.decode.
fn decode<'py>(
    py: Python<'py>,
    s: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyAny>> {
    let held = text_of(s)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let text = held.as_str();
    let run = || with_decoder(&o, |d| d.decode(text));
    let r = if text.len() >= DETACH_CHARS {
        py.detach(run)
    } else {
        run()
    };
    match r {
        Ok(g) => output::geometry(py, &g),
        Err(e) => Err(geotini_error(py, e.code())),
    }
}

#[pyfunction]
#[pyo3(
    signature = (s, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(s, *, checksum=False, max_length=None, max_positions=None)"
)]
/// Decode a geotini LineString to [[lat, lng], ...]. Raises GeotiniError,
/// with code WRONG_TYPE for any other type. Same as geotini._pure.decode_line.
fn decode_line<'py>(
    py: Python<'py>,
    s: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyAny>> {
    let held = text_of(s)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let text = held.as_str();
    let run = || {
        with_decoder(&o, |d| {
            let mut flat = Vec::new();
            d.decode_line_into(text, &mut flat)
                .map(|(_, dim)| (flat, dim))
        })
    };
    let r = if text.len() >= DETACH_CHARS {
        py.detach(run)
    } else {
        run()
    };
    match r {
        Ok((flat, dim)) => output::rows(py, &flat, dim.size()),
        Err(e) => Err(geotini_error(py, e.code())),
    }
}

#[pyfunction]
#[pyo3(
    signature = (s, *, to=None, checksum=None, max_length=None, max_positions=None),
    text_signature = "(s, *, to=None, checksum=False, max_length=None, max_positions=None)"
)]
/// The canonical string for the geometry s decodes to (SPEC.md section
/// 16.5): at the string's own precisions and kind of check, or at the
/// settings of to (a precision, or a dict of encode()'s options). Same as
/// geotini._pure.canonical.
fn canonical<'py>(
    py: Python<'py>,
    s: &Bound<'py, PyAny>,
    to: Option<&Bound<'py, PyAny>>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<String> {
    let held = text_of(s)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let to = to.filter(|t| !t.is_none()).map(target).transpose()?;
    let text = held.as_str();
    let run = || with_decoder(&o, |d| d.canonical(text, to.as_ref()));
    let r = if text.len() >= DETACH_CHARS {
        py.detach(run)
    } else {
        run()
    };
    // A string's refusal is a GeotiniError; a geometry the target can't
    // hold (a coordinate past 2^50 at a higher precision) is the encoder's
    // ValueError, as in the pure module, with its message.
    r.map_err(|e| {
        if e.is_decode_error() {
            return geotini_error(py, e.code());
        }
        let first = match (e, to) {
            (Error::CoordinateTooLarge, Some(t)) => with_decoder(&o, |d| d.decode(text))
                .ok()
                .and_then(|g| too_large(&g, &t)),
            _ => None,
        };
        match first {
            Some(v) => PyValueError::new_err(format!(
                "Coordinate too large: {}",
                repr(&PyFloat::new(py, v))
            )),
            None => encode_error(e),
        }
    })
}

/// The first value of a decoded geometry that rounds past 2^50 at the
/// target's precisions, in the order the pure encoder checks them: depth
/// first, and in each position latitude, longitude, Z, then M. Only for
/// the message of canonical()'s ValueError.
pub(crate) fn too_large(g: &Geometry, o: &Options) -> Option<f64> {
    const POW: [f64; 16] = [
        1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15,
    ];
    let p = o.precision;
    let sc = [
        POW[p as usize],
        POW[p as usize],
        POW[o.z_precision.unwrap_or(p) as usize],
        POW[o.m_precision.unwrap_or(p) as usize],
    ];
    let limit = (1u64 << 50) as f64;
    let check = |pos: &[f64]| -> Option<f64> {
        [1, 0, 2, 3]
            .into_iter()
            .filter(|&i| i < pos.len())
            .find(|&i| {
                let a = (pos[i] * sc[i]).abs();
                let fl = a.floor();
                (if a - fl >= 0.5 { fl + 1.0 } else { fl }) > limit
            })
            .map(|i| pos[i])
    };
    let coords = |c: &Coords| c.iter().find_map(check);
    let parts = |v: &[Coords]| v.iter().find_map(coords);
    match g {
        Geometry::Point(p) => p.as_ref().and_then(|p| check(p.as_slice())),
        Geometry::LineString(c) | Geometry::MultiPoint(c) => coords(c),
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => parts(v),
        Geometry::MultiPolygon(v) => v.iter().find_map(|p| parts(p)),
        Geometry::GeometryCollection(v) => v.iter().find_map(|m| too_large(m, o)),
    }
}

/// The module. It holds no Python state of its own besides cached imports,
/// and every buffer is per thread, so it declares support for the
/// free-threaded build (PyO3's default since 0.28).
#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(encode, m)?)?;
    m.add_function(wrap_pyfunction!(decode, m)?)?;
    m.add_function(wrap_pyfunction!(encode_line, m)?)?;
    m.add_function(wrap_pyfunction!(decode_line, m)?)?;
    m.add_function(wrap_pyfunction!(canonical, m)?)?;
    m.add_function(wrap_pyfunction!(value::encode_value, m)?)?;
    m.add_function(wrap_pyfunction!(value::encode_line_value, m)?)?;
    m.add_function(wrap_pyfunction!(value::decode_value, m)?)?;
    m.add_function(wrap_pyfunction!(value::decode_line_value, m)?)?;
    m.add_function(wrap_pyfunction!(value::canonical_value, m)?)?;
    m.add_function(wrap_pyfunction!(value::to_value, m)?)?;
    m.add_function(wrap_pyfunction!(value::from_value, m)?)?;
    m.add_function(wrap_pyfunction!(batch::encode_ragged, m)?)?;
    m.add_function(wrap_pyfunction!(batch::decode_ragged, m)?)?;
    m.add_function(wrap_pyfunction!(batch::encode_ragged_value, m)?)?;
    m.add_function(wrap_pyfunction!(batch::decode_ragged_value, m)?)?;
    m.add_function(wrap_pyfunction!(wkb::encode_wkb, m)?)?;
    m.add_function(wrap_pyfunction!(wkb::encode_wkb_many, m)?)?;
    m.add_function(wrap_pyfunction!(wkb::decode_wkb, m)?)?;
    m.add_function(wrap_pyfunction!(wkb::decode_wkb_many, m)?)?;
    m.add("__version__", env!("CARGO_PKG_VERSION"))?;
    Ok(())
}
