//! Batch functions over flat buffers, for the array adapters (Shapely,
//! GeoPandas, Polars, GeoArrow) to build on. They're in `geotini._native`
//! only, not in the public `geotini` namespace: the pure package has no
//! twin for them, and their shape may still change with the adapters.
//!
//! The layout is Shapely's `to_ragged_array` (and GeoArrow's, interleaved):
//! all coordinates in one float buffer, plus offset arrays, innermost first.
//! Any object with the buffer protocol works (numpy arrays, `array.array`,
//! `memoryview`), and numpy isn't needed. The buffers are copied in through
//! `memoryview.tobytes()`, because the stable ABI before Python 3.11 has no
//! direct buffer access; the copy is a memcpy, small next to the encoder.

use geotini::{BatchError, Dim, Error, Geometry, GeometryType, RaggedArray, RaggedRef};
use pyo3::exceptions::{PyTypeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyByteArray, PyBytes, PyList, PyMemoryView, PyString, PyTuple};

use crate::{geotini_error, options, text_of, with_decoder, with_encoder};

fn parse_type(name: &str) -> PyResult<GeometryType> {
    Ok(match name {
        "Point" => GeometryType::Point,
        "LineString" => GeometryType::LineString,
        "Polygon" => GeometryType::Polygon,
        "MultiPoint" => GeometryType::MultiPoint,
        "MultiLineString" => GeometryType::MultiLineString,
        "MultiPolygon" => GeometryType::MultiPolygon,
        _ => {
            return Err(PyValueError::new_err(format!(
                "geometry_type must be 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString' or 'MultiPolygon', got {name:?}"
            )))
        }
    })
}

fn dim_of(n: usize) -> PyResult<Dim> {
    Dim::from_size(n)
        .ok_or_else(|| PyValueError::new_err(format!("dim must be 2, 3 or 4, got {n}")))
}

/// A buffer's values, its format character and item size, and its shape.
struct Buffer {
    bytes: Vec<u8>,
    code: char,
    size: usize,
    shape: Vec<usize>,
}

fn buffer(obj: &Bound<'_, PyAny>, what: &str) -> PyResult<Buffer> {
    let mv = PyMemoryView::from(obj).map_err(|_| {
        PyTypeError::new_err(format!(
            "{what} must be a buffer, such as a numpy array or array.array"
        ))
    })?;
    let format: String = mv.getattr("format")?.extract()?;
    let size: usize = mv.getattr("itemsize")?.extract()?;
    let shape: Vec<usize> = mv.getattr("shape")?.extract()?;
    // Native byte order only: '@' and '=' are native, and '<' or '>' when
    // it matches this machine.
    let native = if cfg!(target_endian = "little") {
        '<'
    } else {
        '>'
    };
    let mut chars = format.chars();
    let mut code = chars.next().unwrap_or(' ');
    if code == '@' || code == '=' || code == native {
        code = chars.next().unwrap_or(' ');
    }
    if chars.next().is_some() {
        code = ' ';
    }
    let bytes = mv.call_method0("tobytes")?;
    let bytes = bytes.cast::<PyBytes>()?.as_bytes().to_vec();
    Ok(Buffer {
        bytes,
        code,
        size,
        shape,
    })
}

/// A buffer of float64 (or float32) values.
fn floats(obj: &Bound<'_, PyAny>, what: &str) -> PyResult<(Vec<f64>, Vec<usize>)> {
    let b = buffer(obj, what)?;
    let v = match (b.code, b.size) {
        ('d', 8) => b
            .bytes
            .chunks_exact(8)
            .map(|c| f64::from_ne_bytes(c.try_into().unwrap()))
            .collect(),
        ('f', 4) => b
            .bytes
            .chunks_exact(4)
            .map(|c| f32::from_ne_bytes(c.try_into().unwrap()) as f64)
            .collect(),
        _ => {
            return Err(PyTypeError::new_err(format!(
                "{what} must hold float64 values"
            )))
        }
    };
    Ok((v, b.shape))
}

/// A one-dimensional buffer of integers, any width, signed or not.
fn integers(obj: &Bound<'_, PyAny>, what: &str) -> PyResult<Vec<i64>> {
    let b = buffer(obj, what)?;
    if b.shape.len() != 1 {
        return Err(PyValueError::new_err(format!(
            "{what} must be one-dimensional"
        )));
    }
    let signed = "bhilqn".contains(b.code);
    if !(signed || "BHILQN".contains(b.code)) || !matches!(b.size, 1 | 2 | 4 | 8) {
        return Err(PyTypeError::new_err(format!("{what} must hold integers")));
    }
    let mut out = Vec::with_capacity(b.bytes.len() / b.size);
    for c in b.bytes.chunks_exact(b.size) {
        let mut w = [0u8; 8];
        let v = if cfg!(target_endian = "little") {
            w[..b.size].copy_from_slice(c);
            if signed && c[b.size - 1] & 0x80 != 0 {
                w[b.size..].fill(0xff);
            }
            i64::from_le_bytes(w)
        } else {
            w[8 - b.size..].copy_from_slice(c);
            if signed && c[0] & 0x80 != 0 {
                w[..8 - b.size].fill(0xff);
            }
            i64::from_be_bytes(w)
        };
        if !signed && b.size == 8 && v < 0 {
            return Err(PyValueError::new_err(format!(
                "{what} holds a value past 2^63"
            )));
        }
        out.push(v);
    }
    Ok(out)
}

/// A BatchError as a Python exception with an `index` attribute: a
/// GeotiniError for the codes of SPEC.md section 14, a ValueError for the
/// rest (bad offsets, a dimension that doesn't match, a coordinate that
/// can't be encoded).
fn batch_error(py: Python<'_>, e: BatchError) -> PyErr {
    let err = if e.error.is_decode_error() {
        geotini_error(py, e.error.code())
    } else {
        PyValueError::new_err(format!("item {}: {}", e.index, e.error))
    };
    let _ = err.value(py).setattr("index", e.index);
    err
}

#[pyfunction]
#[pyo3(signature = (geometry_type, coords, offsets=None, *, dim=None, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None))]
/// encode_ragged(geometry_type, coords, offsets=(), *, dim=None, precision=5,
///               z_precision=None, m_precision=None, checksum=False, favor=None)
///
/// Encode many geometries of one type, given in Shapely's to_ragged_array
/// layout, and return a list of strings.
///
/// geometry_type is 'Point', 'LineString', 'Polygon', 'MultiPoint',
/// 'MultiLineString' or 'MultiPolygon'. coords is a float64 buffer of
/// [x, y(, z(, m))] positions in GeoJSON order, either 2-dimensional with
/// shape (n, dim) or flat and interleaved (then dim says how many values per
/// position, 2 by default). offsets is a sequence of integer buffers,
/// innermost first, as to_ragged_array returns them: none for Point (a NaN
/// row is the empty point), one for LineString and MultiPoint, two for
/// Polygon and MultiLineString, three for MultiPolygon.
///
/// Raises ValueError for bad offsets or a coordinate that can't be encoded;
/// its index attribute is the geometry that failed.
pub(crate) fn encode_ragged<'py>(
    py: Python<'py>,
    geometry_type: &str,
    coords: &Bound<'py, PyAny>,
    offsets: Option<&Bound<'py, PyAny>>,
    dim: Option<usize>,
    precision: Option<Bound<'py, PyAny>>,
    z_precision: Option<Bound<'py, PyAny>>,
    m_precision: Option<Bound<'py, PyAny>>,
    checksum: Option<Bound<'py, PyAny>>,
    favor: Option<Bound<'py, PyAny>>,
) -> PyResult<Bound<'py, PyList>> {
    let o = options(
        precision.as_ref(),
        z_precision.as_ref(),
        m_precision.as_ref(),
        checksum.as_ref(),
        favor.as_ref(),
    )?;
    let ty = parse_type(geometry_type)?;
    let (values, shape) = floats(coords, "coords")?;
    let d = match (shape.len(), dim) {
        (2, None) => shape[1],
        (2, Some(d)) if d == shape[1] => d,
        (2, Some(d)) => {
            return Err(PyValueError::new_err(format!(
                "coords has {} values per position, dim says {d}",
                shape[1]
            )))
        }
        (1, d) => d.unwrap_or(2),
        _ => {
            return Err(PyValueError::new_err(
                "coords must be one- or two-dimensional",
            ))
        }
    };
    let d = dim_of(d)?;
    let mut levels = Vec::new();
    if let Some(offsets) = offsets.filter(|o| !o.is_none()) {
        for (i, o) in offsets.try_iter()?.enumerate() {
            levels.push(integers(&o?, &format!("offsets[{i}]"))?);
        }
    }
    let slices: Vec<&[i64]> = levels.iter().map(Vec::as_slice).collect();
    let array = RaggedRef::new(ty, d, &values, &slices)
        .map_err(|e| PyValueError::new_err(e.to_string()))?;
    let (text, ends) = py
        .detach(|| {
            with_encoder(|e| {
                let (mut text, mut ends) = (String::new(), Vec::new());
                e.encode_ragged_into(&array, &o, &mut text, &mut ends)
                    .map(|_| (text, ends))
            })
        })
        .map_err(|e| batch_error(py, e))?;
    let mut start = 0;
    PyList::new(
        py,
        ends.iter().map(|&end| {
            let s = PyString::new(py, &text[start..end]);
            start = end;
            s
        }),
    )
}

fn multi(t: GeometryType) -> GeometryType {
    match t {
        GeometryType::Point => GeometryType::MultiPoint,
        GeometryType::LineString => GeometryType::MultiLineString,
        GeometryType::Polygon => GeometryType::MultiPolygon,
        t => t,
    }
}

/// What a batch decode can fail with besides a string's own error.
enum DecodeFail {
    Batch(BatchError),
    Collection(usize),
}

/// The array type for these strings: their own type when they all have
/// one, the Multi type when they mix X and MultiX. And the largest
/// dimension among them: an empty geometry has a 2D header whatever its
/// column, so a smaller one is only checked when it's decoded.
fn infer(
    strings: &[&str],
    want_type: Option<GeometryType>,
    want_dim: Option<Dim>,
) -> Result<(GeometryType, Dim), DecodeFail> {
    if let (Some(t), Some(d)) = (want_type, want_dim) {
        return Ok((t, d));
    }
    let (mut ty, mut dim) = (want_type, want_dim);
    let fail = |index, error| DecodeFail::Batch(BatchError { index, error });
    with_decoder(|dec| {
        for (i, s) in strings.iter().enumerate() {
            let info = dec.peek(s).map_err(|e| fail(i, e))?;
            if want_type.is_none() {
                let t = info.geometry_type;
                if t == GeometryType::GeometryCollection {
                    return Err(DecodeFail::Collection(i));
                }
                ty = match ty {
                    None => Some(t),
                    Some(cur) if cur == t => Some(cur),
                    Some(cur) if multi(cur) == multi(t) => Some(multi(t)),
                    Some(_) => return Err(fail(i, Error::WrongType)),
                };
            }
            if want_dim.is_none() && dim.is_none_or(|d| d.size() < info.dim.size()) {
                dim = Some(info.dim);
            }
        }
        Ok((ty.unwrap_or(GeometryType::Point), dim.unwrap_or(Dim::Xy)))
    })
}

fn decode_all(
    strings: &[&str],
    ty: Option<GeometryType>,
    dim: Option<Dim>,
) -> Result<RaggedArray, DecodeFail> {
    let (ty, dim) = infer(strings, ty, dim)?;
    let mut out = RaggedArray::new(ty, dim)
        .map_err(|error| DecodeFail::Batch(BatchError { index: 0, error }))?;
    with_decoder(|dec| {
        for (index, s) in strings.iter().enumerate() {
            match dec.decode_ragged_push(s, &mut out) {
                Ok(()) => {}
                Err(Error::DimensionMismatch)
                    if dec
                        .decode(s)
                        .is_ok_and(|g| g.dim().is_none() && push_empty(&mut out, &g)) => {}
                Err(error) => return Err(DecodeFail::Batch(BatchError { index, error })),
            }
        }
        Ok(out)
    })
}

/// Appends an empty geometry (no positions) to `out`, whatever its
/// dimension. `Decoder::decode_ragged_push` refuses one when the array has
/// Z or M, because an empty geometry's header says 2D; but a Z column with
/// an empty geometry in it is ordinary, and `encode_ragged` writes exactly
/// such strings. False if `g` doesn't fit the array's type.
fn push_empty(out: &mut RaggedArray, g: &Geometry) -> bool {
    use GeometryType as T;
    let dims = out.dim.size();
    let at = (out.coords.len() / dims) as i64;
    let ty = out.geometry_type;
    let RaggedArray {
        coords, offsets, ..
    } = out;
    let close = |o: &mut Vec<Vec<i64>>, level: usize| {
        let v = o[level - 1].len() as i64 - 1;
        o[level].push(v);
    };
    let parts = |o: &mut Vec<Vec<i64>>, n: usize| {
        for _ in 0..n {
            o[0].push(at);
        }
        close(o, 1);
    };
    match (ty, g) {
        (T::Point, Geometry::Point(None)) => coords.extend(std::iter::repeat_n(f64::NAN, dims)),
        (T::MultiPoint, Geometry::Point(None) | Geometry::MultiPoint(_))
        | (T::LineString, Geometry::LineString(_)) => offsets[0].push(at),
        (T::MultiLineString, Geometry::LineString(_)) => parts(offsets, 1),
        (T::MultiLineString, Geometry::MultiLineString(v)) | (T::Polygon, Geometry::Polygon(v)) => {
            parts(offsets, v.len())
        }
        (T::MultiPolygon, Geometry::Polygon(v)) => {
            parts(offsets, v.len());
            close(offsets, 2);
        }
        (T::MultiPolygon, Geometry::MultiPolygon(v)) => {
            for p in v {
                parts(offsets, p.len());
            }
            close(offsets, 2);
        }
        _ => return false,
    }
    true
}

/// A one-dimensional memoryview of `values` with format `code`, over a new
/// bytearray, so numpy.asarray() takes it without a copy and it's writable.
/// Coords stay flat rather than (n, dim): a memoryview can't have a zero in
/// its shape, so an array with no positions couldn't be returned.
fn view<'py, T: Copy, const N: usize>(
    py: Python<'py>,
    values: &[T],
    bytes: impl Fn(T) -> [u8; N],
    code: &str,
) -> PyResult<Bound<'py, PyAny>> {
    let ba = PyByteArray::new_with(py, values.len() * N, |buf| {
        for (c, &v) in buf.chunks_exact_mut(N).zip(values) {
            c.copy_from_slice(&bytes(v));
        }
        Ok(())
    })?;
    PyMemoryView::from(&ba)?.call_method1("cast", (code,))
}

/// Decoded arrays: type name, dimension, coords and offsets.
type Decoded<'py> = (
    Bound<'py, PyString>,
    usize,
    Bound<'py, PyAny>,
    Bound<'py, PyTuple>,
);

#[pyfunction]
#[pyo3(signature = (strings, geometry_type=None, dim=None))]
/// decode_ragged(strings, geometry_type=None, dim=None)
///     -> (geometry_type, dim, coords, offsets)
///
/// Decode many strings into one array in Shapely's to_ragged_array layout.
///
/// strings is any iterable of str. geometry_type and dim pick the array;
/// left out, they come from the strings' headers: their common type (a mix
/// of X and MultiX gives MultiX) and their largest dimension. With no
/// strings that's ('Point', 2). An empty geometry fits an array of any
/// dimension.
///
/// Returns the type name, the dimension, coords as a flat float64
/// memoryview of interleaved positions (numpy.asarray(coords).reshape(-1,
/// dim) gives to_ragged_array's shape), and a tuple of int64 memoryviews,
/// innermost first. numpy.asarray() takes each without a copy. Raises
/// GeotiniError for a string that's refused or doesn't fit the type
/// (WRONG_TYPE), and ValueError for a dimension that doesn't match or a
/// GeometryCollection, which has no ragged layout; the exception's index
/// attribute is the string that failed.
pub(crate) fn decode_ragged<'py>(
    py: Python<'py>,
    strings: &Bound<'py, PyAny>,
    geometry_type: Option<&str>,
    dim: Option<usize>,
) -> PyResult<Decoded<'py>> {
    let ty = geometry_type.map(parse_type).transpose()?;
    let d = dim.map(dim_of).transpose()?;
    let mut held = Vec::new();
    for s in strings.try_iter()? {
        held.push(text_of(&s?)?);
    }
    let texts: Vec<&str> = held.iter().map(|t| t.as_str()).collect();
    let out = py
        .detach(|| decode_all(&texts, ty, d))
        .map_err(|e| match e {
            DecodeFail::Batch(e) => batch_error(py, e),
            DecodeFail::Collection(index) => {
                let err = PyValueError::new_err(format!(
                    "item {index}: a GeometryCollection has no ragged layout"
                ));
                let _ = err.value(py).setattr("index", index);
                err
            }
        })?;
    let coords = view(py, &out.coords, f64::to_ne_bytes, "d")?;
    let mut offs = Vec::with_capacity(out.offsets.len());
    for o in &out.offsets {
        offs.push(view(py, o, i64::to_ne_bytes, "q")?);
    }
    Ok((
        PyString::new(py, out.geometry_type.name()),
        out.dim.size(),
        coords,
        PyTuple::new(py, offs)?,
    ))
}
