//! The binary form (SPEC.md section 23): `encode_value`, `encode_line_value`,
//! `decode_value`, `decode_line_value`, `canonical_value`, `to_value` and
//! `from_value`, the seven functions `geotini/__init__.py` takes from here
//! when this module has all of them. They behave like the ones in
//! `geotini/_pure.py`: the same checks in the same order, the same
//! exceptions and messages, and a refused value is a GeotiniError whose
//! message says "value".

#![allow(clippy::too_many_arguments)]

use geotini::{DecodeOptions, Error, Options};
use pyo3::exceptions::{PyTypeError, PyValueError};
use pyo3::prelude::*;
use pyo3::sync::PyOnceLock;
use pyo3::types::{PyByteArray, PyBytes, PyFloat, PyMemoryView, PyString, PyType};

use crate::{
    decode_options, encode_error, geotini_error, input, options, output, repr, target, text_of,
    too_large, with_decoder, with_encoder, DETACH_CHARS, DETACH_POSITIONS,
};

/// Values this size or larger are read with the GIL released: the bits of
/// `DETACH_CHARS` characters.
pub(crate) const DETACH_BYTES: usize = DETACH_CHARS * 3 / 4;

static GEOTINI_ERROR: PyOnceLock<Py<PyType>> = PyOnceLock::new();

/// `GeotiniError(code, 'Invalid geotini value: ' + code)`, what `as_value`
/// of `_dec.py` makes of a refusal.
pub(crate) fn value_error(py: Python<'_>, code: &str) -> PyErr {
    match GEOTINI_ERROR
        .import(py, "geotini._error", "GeotiniError")
        .and_then(|cls| cls.call1((code, format!("Invalid geotini value: {code}"))))
    {
        Ok(e) => PyErr::from_value(e),
        Err(e) => e,
    }
}

/// `value_bytes` of `_dec.py`: the value as bytes of its own. bytes is
/// read as it is; a bytearray or a subclass of either is `bytes(b)`, a
/// copy; a memoryview must be C-contiguous and is read as its raw bytes,
/// `b.tobytes()`. Anything else is a TypeError, a str and objects with the
/// buffer protocol (array.array, mmap) included.
pub(crate) fn value_of<'py>(b: &Bound<'py, PyAny>) -> PyResult<Bound<'py, PyBytes>> {
    if b.is_exact_instance_of::<PyBytes>() {
        return Ok(b.clone().cast_into::<PyBytes>()?);
    }
    let py = b.py();
    if b.is_instance_of::<PyBytes>() || b.is_instance_of::<PyByteArray>() {
        return Ok(py
            .get_type::<PyBytes>()
            .call1((b,))?
            .cast_into::<PyBytes>()?);
    }
    if b.is_instance_of::<PyMemoryView>() {
        if !b.getattr("c_contiguous")?.is_truthy()? {
            return Err(PyTypeError::new_err("Expected a C-contiguous memoryview"));
        }
        return Ok(b.call_method0("tobytes")?.cast_into::<PyBytes>()?);
    }
    let name = b
        .get_type()
        .name()
        .map(|n| n.to_string())
        .unwrap_or_default();
    Err(PyTypeError::new_err(format!(
        "Expected bytes, bytearray or memoryview, got {name}"
    )))
}

/// `f`, with the GIL released when `detach` says the input is big enough.
fn maybe_detach<T: Send>(py: Python<'_>, detach: bool, f: impl FnOnce() -> T + Send) -> T {
    if detach {
        py.detach(f)
    } else {
        f()
    }
}

#[pyfunction]
#[pyo3(
    signature = (geometry, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None),
    text_signature = "(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)"
)]
/// encode() as a binary value (SPEC.md section 23): the bits of its string,
/// 8 to a byte, then the value's check. Same as geotini._pure.encode_value.
pub(crate) fn encode_value<'py>(
    py: Python<'py>,
    geometry: Bound<'py, PyAny>,
    precision: Option<Bound<'py, PyAny>>,
    z_precision: Option<Bound<'py, PyAny>>,
    m_precision: Option<Bound<'py, PyAny>>,
    checksum: Option<Bound<'py, PyAny>>,
    favor: Option<Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyBytes>> {
    let o = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let (g, positions) = input::geometry(py, geometry, &o)?;
    let r = maybe_detach(py, positions >= DETACH_POSITIONS, || {
        with_encoder(|e| e.encode_value(&g, &o))
    });
    Ok(PyBytes::new(py, &r.map_err(encode_error)?))
}

#[pyfunction]
#[pyo3(
    signature = (points, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None),
    text_signature = "(points, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)"
)]
/// encode_line() as a binary value. Same as geotini._pure.encode_line_value.
pub(crate) fn encode_line_value<'py>(
    py: Python<'py>,
    points: Bound<'py, PyAny>,
    precision: Option<Bound<'py, PyAny>>,
    z_precision: Option<Bound<'py, PyAny>>,
    m_precision: Option<Bound<'py, PyAny>>,
    checksum: Option<Bound<'py, PyAny>>,
    favor: Option<Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyBytes>> {
    let o = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let (flat, dim) = input::line(py, points, &o)?;
    let r = maybe_detach(py, flat.len() >= 2 * DETACH_POSITIONS, || {
        with_encoder(|e| {
            let mut v = Vec::new();
            e.encode_line_value_into(&flat, dim, &o, &mut v).map(|_| v)
        })
    });
    Ok(PyBytes::new(py, &r.map_err(encode_error)?))
}

#[pyfunction]
#[pyo3(
    signature = (b, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(b, *, checksum=False, max_length=None, max_positions=None)"
)]
/// Decode a binary value (bytes, bytearray or memoryview) to a GeoJSON
/// geometry dict. Raises GeotiniError. Same as geotini._pure.decode_value.
pub(crate) fn decode_value<'py>(
    py: Python<'py>,
    b: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyAny>> {
    let held = value_of(b)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let v = held.as_bytes();
    match maybe_detach(py, v.len() >= DETACH_BYTES, || {
        with_decoder(&o, |d| d.decode_value(v))
    }) {
        Ok(g) => output::geometry(py, &g),
        Err(e) => Err(value_error(py, e.code())),
    }
}

#[pyfunction]
#[pyo3(
    signature = (b, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(b, *, checksum=False, max_length=None, max_positions=None)"
)]
/// Decode a binary LineString value to [[lat, lng], ...]. Raises
/// GeotiniError, with code WRONG_TYPE for any other type. Same as
/// geotini._pure.decode_line_value.
pub(crate) fn decode_line_value<'py>(
    py: Python<'py>,
    b: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyAny>> {
    let held = value_of(b)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let v = held.as_bytes();
    let r = maybe_detach(py, v.len() >= DETACH_BYTES, || {
        with_decoder(&o, |d| {
            let mut flat = Vec::new();
            d.decode_line_value_into(v, &mut flat)
                .map(|(_, dim)| (flat, dim))
        })
    });
    match r {
        Ok((flat, dim)) => output::rows(py, &flat, dim.size()),
        Err(e) => Err(value_error(py, e.code())),
    }
}

#[pyfunction]
#[pyo3(
    signature = (b, *, to=None, checksum=None, max_length=None, max_positions=None),
    text_signature = "(b, *, to=None, checksum=False, max_length=None, max_positions=None)"
)]
/// canonical() for a binary value: the canonical value for the geometry b
/// decodes to, at its own settings or at to's. Returns bytes. Same as
/// geotini._pure.canonical_value.
pub(crate) fn canonical_value<'py>(
    py: Python<'py>,
    b: &Bound<'py, PyAny>,
    to: Option<&Bound<'py, PyAny>>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyBytes>> {
    let held = value_of(b)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let to = to.filter(|t| !t.is_none()).map(target).transpose()?;
    let v = held.as_bytes();
    let r = maybe_detach(py, v.len() >= DETACH_BYTES, || {
        with_decoder(&o, |d| d.canonical_value(v, to.as_ref()))
    });
    match r {
        Ok(out) => Ok(PyBytes::new(py, &out)),
        Err(e) if e.is_decode_error() => Err(value_error(py, e.code())),
        Err(e) => Err(past_target(py, e, to.as_ref(), &o, v)),
    }
}

/// A geometry the target can't hold: the encoder's ValueError, which names
/// the first value past 2^50, as canonical() raises it for a string.
fn past_target(
    py: Python<'_>,
    e: Error,
    to: Option<&Options>,
    o: &DecodeOptions,
    v: &[u8],
) -> PyErr {
    let first = match (e, to) {
        (Error::CoordinateTooLarge, Some(t)) => with_decoder(o, |d| d.decode_value(v))
            .ok()
            .and_then(|g| too_large(&g, t)),
        _ => None,
    };
    match first {
        Some(x) => PyValueError::new_err(format!(
            "Coordinate too large: {}",
            repr(&PyFloat::new(py, x))
        )),
        None => encode_error(e),
    }
}

#[pyfunction]
#[pyo3(
    signature = (s, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(s, *, checksum=False, max_length=None, max_positions=None)"
)]
/// The binary value of a string (SPEC.md section 23.6), as bytes. Refuses
/// what decode() refuses, with the same GeotiniError. Same as
/// geotini._pure.to_value.
pub(crate) fn to_value<'py>(
    py: Python<'py>,
    s: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyBytes>> {
    let held = text_of(s)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let text = held.as_str();
    let r = maybe_detach(py, text.len() >= DETACH_CHARS, || {
        with_decoder(&o, |d| {
            let mut v = Vec::new();
            d.to_value_into(text, &mut v).map(|_| v)
        })
    });
    match r {
        Ok(v) => Ok(PyBytes::new(py, &v)),
        Err(e) => Err(geotini_error(py, e.code())),
    }
}

#[pyfunction]
#[pyo3(
    signature = (b, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(b, *, checksum=False, max_length=None, max_positions=None)"
)]
/// The string of a binary value (SPEC.md section 23.6). Refuses what
/// decode_value() refuses, with the same GeotiniError. Same as
/// geotini._pure.from_value.
pub(crate) fn from_value<'py>(
    py: Python<'py>,
    b: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyString>> {
    let held = value_of(b)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let v = held.as_bytes();
    let r = maybe_detach(py, v.len() >= DETACH_BYTES, || {
        with_decoder(&o, |d| {
            let mut s = String::new();
            d.from_value_into(v, &mut s).map(|_| s)
        })
    });
    match r {
        Ok(s) => Ok(PyString::new(py, &s)),
        Err(e) => Err(value_error(py, e.code())),
    }
}
