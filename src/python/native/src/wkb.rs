//! WKB straight to and from geotini strings, over the crate's `wkb` module:
//! no GeoJSON dict in between. For the adapters that trade geometries as
//! WKB (GDAL/OGR, DuckDB, Polars, GeoArrow); like the batch functions,
//! they're in `geotini._native` only, and the adapters fall back to the
//! pure-Python reader and writer in `geotini/_wkb.py` without them.
//!
//! `encode_wkb` reads ISO WKB and EWKB in either byte order, as
//! `_wkb.loads` does, with `m` as in the adapters: 'keep' refuses M
//! without Z, 'drop' drops every M value. `decode_wkb` writes the
//! little-endian ISO WKB `_wkb.dumps` writes. The `_many` versions take
//! and give lists, with None passing through, and raise the first error
//! with an `index` attribute.

use geotini::wkb::{ReadOptions, WkbError, WkbErrorKind, WriteOptions};
use geotini::{DecodeOptions, Options};
use pyo3::exceptions::{PyTypeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyByteArray, PyBytes, PyList, PyMemoryView};

use crate::{
    decode_options, encode_error, geotini_error, options, repr, text_of, with_decoder,
    with_encoder, DETACH_CHARS, DETACH_POSITIONS,
};

/// `m` of the adapters: 'keep' (or None) or 'drop'.
fn read_options(m: Option<&Bound<'_, PyAny>>) -> PyResult<ReadOptions> {
    let Some(m) = m.filter(|m| !m.is_none()) else {
        return Ok(ReadOptions::new());
    };
    match m.extract::<String>().ok().as_deref() {
        Some("keep") => Ok(ReadOptions::new()),
        Some("drop") => Ok(ReadOptions::new().with_drop_m(true)),
        _ => Err(PyValueError::new_err(format!(
            "m must be 'keep' or 'drop', got {}",
            repr(m)
        ))),
    }
}

/// The error for WKB that wasn't encoded: ValueError, as `_wkb.loads` and
/// the encoder raise, with the code as an attribute.
fn wkb_error(py: Python<'_>, e: WkbError) -> PyErr {
    let err = match e.kind() {
        WkbErrorKind::Encode(e) => encode_error(e),
        WkbErrorKind::Xym => PyValueError::new_err(
            "the geometry has M without Z, which a geotini string can't hold; \
             pass m='drop' to encode it without its M values",
        ),
        _ => PyValueError::new_err(e.to_string()),
    };
    let _ = err.value(py).setattr("code", e.code());
    err
}

fn with_index(py: Python<'_>, err: PyErr, index: usize) -> PyErr {
    let _ = err.value(py).setattr("index", index);
    err
}

/// The bytes of a bytes, bytearray or memoryview, borrowed when they're
/// bytes.
enum Wkb<'py> {
    Bytes(Bound<'py, PyBytes>),
    Owned(Vec<u8>),
}

impl Wkb<'_> {
    fn as_bytes(&self) -> &[u8] {
        match self {
            Wkb::Bytes(b) => b.as_bytes(),
            Wkb::Owned(v) => v,
        }
    }
}

fn wkb_of<'py>(obj: &Bound<'py, PyAny>) -> PyResult<Wkb<'py>> {
    if let Ok(b) = obj.cast::<PyBytes>() {
        return Ok(Wkb::Bytes(b.clone()));
    }
    if let Ok(b) = obj.cast::<PyByteArray>() {
        return Ok(Wkb::Owned(b.to_vec()));
    }
    if obj.is_instance_of::<PyMemoryView>() {
        let b = obj.call_method0("tobytes")?;
        return Ok(Wkb::Owned(b.cast::<PyBytes>()?.as_bytes().to_vec()));
    }
    let name = obj
        .get_type()
        .name()
        .map(|n| n.to_string())
        .unwrap_or_default();
    Err(PyTypeError::new_err(format!(
        "WKB must be bytes, got {name}"
    )))
}

#[pyfunction]
#[pyo3(
    signature = (wkb, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, *, m=None),
    text_signature = "(wkb, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None, *, m='keep')"
)]
/// Encode WKB or EWKB (either byte order, an SRID dropped) as a geotini
/// string, without a GeoJSON dict in between. Raises ValueError for bytes
/// that aren't WKB or that a string can't hold.
pub(crate) fn encode_wkb(
    py: Python<'_>,
    wkb: &Bound<'_, PyAny>,
    precision: Option<Bound<'_, PyAny>>,
    z_precision: Option<Bound<'_, PyAny>>,
    m_precision: Option<Bound<'_, PyAny>>,
    checksum: Option<Bound<'_, PyAny>>,
    favor: Option<Bound<'_, PyAny>>,
    m: Option<Bound<'_, PyAny>>,
) -> PyResult<String> {
    let o = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let read = read_options(m.as_ref())?;
    let held = wkb_of(wkb)?;
    let b = held.as_bytes();
    let run = || {
        with_encoder(|e| {
            let mut s = String::new();
            e.encode_wkb_into(b, &read, &o, &mut s).map(|_| s)
        })
    };
    // About 16 bytes a position.
    let r = if b.len() >= 16 * DETACH_POSITIONS {
        py.detach(run)
    } else {
        run()
    };
    r.map_err(|e| wkb_error(py, e))
}

#[pyfunction]
#[pyo3(
    signature = (wkbs, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None, *, m=None),
    text_signature = "(wkbs, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None, *, m='keep')"
)]
/// encode_wkb over a list of WKB, None giving None. The first error raised
/// has an `index` attribute.
pub(crate) fn encode_wkb_many<'py>(
    py: Python<'py>,
    wkbs: &Bound<'py, PyList>,
    precision: Option<Bound<'py, PyAny>>,
    z_precision: Option<Bound<'py, PyAny>>,
    m_precision: Option<Bound<'py, PyAny>>,
    checksum: Option<Bound<'py, PyAny>>,
    favor: Option<Bound<'py, PyAny>>,
    m: Option<Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyList>> {
    let o: Options = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let read = read_options(m.as_ref())?;
    let mut held = Vec::with_capacity(wkbs.len());
    for (i, w) in wkbs.iter().enumerate() {
        held.push(if w.is_none() {
            None
        } else {
            Some(wkb_of(&w).map_err(|e| with_index(py, e, i))?)
        });
    }
    // The bytes as plain slices, so the encoding runs detached.
    let slices: Vec<Option<&[u8]>> = held.iter().map(|w| w.as_ref().map(Wkb::as_bytes)).collect();
    let total: usize = slices.iter().flatten().map(|b| b.len()).sum();
    let run = || {
        with_encoder(|e| {
            let mut text = String::new();
            let mut ends = Vec::with_capacity(slices.len());
            for (i, b) in slices.iter().enumerate() {
                if let Some(b) = b {
                    e.encode_wkb_into(b, &read, &o, &mut text)
                        .map_err(|err| (i, err))?;
                }
                ends.push(text.len());
            }
            Ok::<_, (usize, WkbError)>((text, ends))
        })
    };
    let r = if total >= 16 * DETACH_POSITIONS {
        py.detach(run)
    } else {
        run()
    };
    let (text, ends) = r.map_err(|(i, e)| with_index(py, wkb_error(py, e), i))?;
    let out = PyList::empty(py);
    let mut start = 0;
    for (b, &end) in slices.iter().zip(&ends) {
        if b.is_some() {
            out.append(&text[start..end])?;
        } else {
            out.append(py.None())?;
        }
        start = end;
    }
    Ok(out)
}

#[pyfunction]
#[pyo3(
    signature = (s, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(s, *, checksum=False, max_length=None, max_positions=None)"
)]
/// Decode a geotini string to little-endian ISO WKB, without a GeoJSON
/// dict in between: the bytes geotini._wkb.dumps writes for what decode
/// gives. Raises GeotiniError.
pub(crate) fn decode_wkb<'py>(
    py: Python<'py>,
    s: &Bound<'py, PyAny>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyBytes>> {
    let held = text_of(s)?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let text = held.as_str();
    let run = || {
        with_decoder(&o, |d| {
            let mut out = Vec::new();
            d.decode_wkb_into(text, &WriteOptions::iso(), &mut out)
                .map(|_| out)
        })
    };
    let r = if text.len() >= DETACH_CHARS {
        py.detach(run)
    } else {
        run()
    };
    match r {
        Ok(b) => Ok(PyBytes::new(py, &b)),
        Err(e) => Err(geotini_error(py, e.code())),
    }
}

#[pyfunction]
#[pyo3(
    signature = (strings, *, checksum=None, max_length=None, max_positions=None),
    text_signature = "(strings, *, checksum=False, max_length=None, max_positions=None)"
)]
/// decode_wkb over a list of str, None giving None. The first error raised
/// has an `index` attribute.
pub(crate) fn decode_wkb_many<'py>(
    py: Python<'py>,
    strings: &Bound<'py, PyList>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyList>> {
    let o: DecodeOptions = decode_options(checksum, max_length, max_positions)?;
    let mut held = Vec::with_capacity(strings.len());
    for (i, s) in strings.iter().enumerate() {
        held.push(if s.is_none() {
            None
        } else {
            Some(text_of(&s).map_err(|e| with_index(py, e, i))?)
        });
    }
    let texts: Vec<Option<&str>> = held
        .iter()
        .map(|t| t.as_ref().map(|t| t.as_str()))
        .collect();
    let total: usize = texts.iter().flatten().map(|t| t.len()).sum();
    let run = || {
        with_decoder(&o, |d| {
            let mut bytes = Vec::new();
            let mut ends = Vec::with_capacity(texts.len());
            for (i, t) in texts.iter().enumerate() {
                if let Some(t) = t {
                    d.decode_wkb_into(t, &WriteOptions::iso(), &mut bytes)
                        .map_err(|e| (i, e))?;
                }
                ends.push(bytes.len());
            }
            Ok::<_, (usize, geotini::Error)>((bytes, ends))
        })
    };
    let r = if total >= DETACH_CHARS {
        py.detach(run)
    } else {
        run()
    };
    let (bytes, ends) = r.map_err(|(i, e)| with_index(py, geotini_error(py, e.code()), i))?;
    let out = PyList::empty(py);
    let mut start = 0;
    for (t, &end) in texts.iter().zip(&ends) {
        if t.is_some() {
            out.append(PyBytes::new(py, &bytes[start..end]))?;
        } else {
            out.append(py.None())?;
        }
        start = end;
    }
    Ok(out)
}
