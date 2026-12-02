//! `geotini._native`: the Rust crate in `src/rust`, bound to Python with
//! PyO3.
//!
//! `geotini/__init__.py` takes `encode`, `decode`, `encode_line` and
//! `decode_line` from here when this module imports. They must behave like
//! the ones in `geotini/_pure.py` in every observable way: the same strings,
//! the same dicts and lists of floats back, `geotini._error.GeotiniError`
//! with the same codes, and `TypeError` or `ValueError` for the same bad
//! input. `tests/test_native.py` checks that against the pure module.
//!
//! The batch functions in `batch.rs` work on flat buffers and have no
//! pure-Python twin; they're for the array adapters.

// The #[pyfunction] signatures mirror the Python ones, keyword arguments
// and all.
#![allow(clippy::too_many_arguments)]

use std::cell::RefCell;

use geotini::{Decoder, Encoder, Error, Favor, Options};
use pyo3::exceptions::{PyTypeError, PyValueError};
use pyo3::ffi;
use pyo3::prelude::*;
use pyo3::sync::PyOnceLock;
use pyo3::types::{PyBool, PyBytes, PyInt, PyString, PyType};

mod batch;
mod input;
mod output;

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

pub(crate) fn with_decoder<R>(f: impl FnOnce(&mut Decoder) -> R) -> R {
    DECODER.with(|d| match d.try_borrow_mut() {
        Ok(mut d) => f(&mut d),
        Err(_) => f(&mut Decoder::new()),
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

/// The encoding options, checked in the order `_options` checks them, then
/// `bool(checksum)`.
pub(crate) fn options(
    precision_: Option<&Bound<'_, PyAny>>,
    z_precision: Option<&Bound<'_, PyAny>>,
    m_precision: Option<&Bound<'_, PyAny>>,
    checksum: Option<&Bound<'_, PyAny>>,
    favor: Option<&Bound<'_, PyAny>>,
) -> PyResult<Options> {
    let p = precision(precision_, "precision", 5)?;
    let zp = precision(z_precision, "z_precision", p)?;
    let mp = precision(m_precision, "m_precision", p)?;
    let favor = match favor.filter(|f| !f.is_none()) {
        None => Favor::Default,
        Some(f) if f.eq("size")? => Favor::Size,
        Some(f) if f.eq("speed")? => Favor::Speed,
        Some(f) => {
            return Err(PyValueError::new_err(format!(
                "favor must be None, 'size' or 'speed', got {}",
                repr(f)
            )))
        }
    };
    let checksum = match checksum {
        Some(c) => c.is_truthy()?,
        None => false,
    };
    Ok(Options {
        precision: p,
        z_precision: Some(zp),
        m_precision: Some(mp),
        checksum,
        favor,
    })
}

/// An encoder error after the input was checked: only a path past
/// 134,217,719 points gets here. The pure module raises ValueError too.
pub(crate) fn encode_error(e: Error) -> PyErr {
    PyValueError::new_err(e.to_string())
}

/// The text of a str argument, as ASCII bytes the Rust decoder reads. Any
/// other character becomes `?`, one byte per character, so a string with
/// non-ASCII characters (or lone surrogates) is refused with the code and at
/// the position the pure decoder gives: both see a character outside the
/// alphabet at the same index.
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
        Ok(b) => b,
        Err(_) => st.call_method1("encode", ("ascii", "replace"))?,
    };
    Ok(Text(b.cast_into::<PyBytes>()?))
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
/// Decode a geotini string to a GeoJSON geometry dict. Raises GeotiniError.
/// Same as geotini._pure.decode.
fn decode<'py>(py: Python<'py>, s: &Bound<'py, PyAny>) -> PyResult<Bound<'py, PyAny>> {
    let held = text_of(s)?;
    let text = held.as_str();
    let run = || with_decoder(|d| d.decode(text));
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
/// Decode a geotini LineString to [[lat, lng], ...]. Raises GeotiniError,
/// with code WRONG_TYPE for any other type. Same as geotini._pure.decode_line.
fn decode_line<'py>(py: Python<'py>, s: &Bound<'py, PyAny>) -> PyResult<Bound<'py, PyAny>> {
    let held = text_of(s)?;
    let text = held.as_str();
    let run = || {
        with_decoder(|d| {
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

/// The module. It holds no Python state of its own besides cached imports,
/// and every buffer is per thread, so it declares support for the
/// free-threaded build (PyO3's default since 0.28).
#[pymodule]
fn _native(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(encode, m)?)?;
    m.add_function(wrap_pyfunction!(decode, m)?)?;
    m.add_function(wrap_pyfunction!(encode_line, m)?)?;
    m.add_function(wrap_pyfunction!(decode_line, m)?)?;
    m.add_function(wrap_pyfunction!(batch::encode_ragged, m)?)?;
    m.add_function(wrap_pyfunction!(batch::decode_ragged, m)?)?;
    m.add("__version__", env!("CARGO_PKG_VERSION"))?;
    Ok(())
}
