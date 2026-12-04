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

use geotini::{
    BatchError, DecodeOptions, Decoder, Dim, Error, GeometryType, Info, RaggedArray, RaggedRef,
};
use pyo3::exceptions::{PyTypeError, PyValueError};
use pyo3::prelude::*;
use pyo3::types::{PyByteArray, PyBytes, PyList, PyMemoryView, PyString, PyTuple};

use crate::value::{value_error, value_of};
use crate::{decode_options, geotini_error, options, text_of, with_decoder, with_encoder};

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
fn batch_error(py: Python<'_>, e: BatchError, value: bool) -> PyErr {
    let err = if e.error.is_decode_error() && value {
        value_error(py, e.error.code())
    } else if e.error.is_decode_error() {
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
    let input = Ragged::read(geometry_type, coords, offsets, dim)?;
    let slices = input.slices();
    let array = RaggedRef::new(input.ty, input.dim, &input.values, &slices)
        .map_err(|e| PyValueError::new_err(e.to_string()))?;
    let (text, ends) = py
        .detach(|| {
            with_encoder(|e| {
                let (mut text, mut ends) = (String::new(), Vec::new());
                e.encode_ragged_into(&array, &o, &mut text, &mut ends)
                    .map(|_| (text, ends))
            })
        })
        .map_err(|e| batch_error(py, e, false))?;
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

#[pyfunction]
#[pyo3(signature = (geometry_type, coords, offsets=None, *, dim=None, precision=None, z_precision=None, m_precision=None, checksum=None, favor=None))]
/// encode_ragged_value(geometry_type, coords, offsets=(), *, dim=None,
///                     precision=5, z_precision=None, m_precision=None,
///                     checksum=False, favor=None)
///
/// encode_ragged(), as binary values (SPEC.md section 23): a list of bytes,
/// the value of each string encode_ragged() writes.
pub(crate) fn encode_ragged_value<'py>(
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
    let input = Ragged::read(geometry_type, coords, offsets, dim)?;
    let slices = input.slices();
    let array = RaggedRef::new(input.ty, input.dim, &input.values, &slices)
        .map_err(|e| PyValueError::new_err(e.to_string()))?;
    let (data, ends) = py
        .detach(|| {
            with_encoder(|e| {
                let (mut data, mut ends) = (Vec::new(), Vec::new());
                e.encode_ragged_value_into(&array, &o, &mut data, &mut ends)
                    .map(|_| (data, ends))
            })
        })
        .map_err(|e| batch_error(py, e, true))?;
    let mut start = 0;
    PyList::new(
        py,
        ends.iter().map(|&end| {
            let b = PyBytes::new(py, &data[start..end]);
            start = end;
            b
        }),
    )
}

/// The arguments of the batch encoders, read and checked in this order:
/// the type, the coordinates, the dimension, then the offsets.
struct Ragged {
    ty: GeometryType,
    dim: Dim,
    values: Vec<f64>,
    levels: Vec<Vec<i64>>,
}

impl Ragged {
    fn read(
        geometry_type: &str,
        coords: &Bound<'_, PyAny>,
        offsets: Option<&Bound<'_, PyAny>>,
        dim: Option<usize>,
    ) -> PyResult<Self> {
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
        let dim = dim_of(d)?;
        let mut levels = Vec::new();
        if let Some(offsets) = offsets.filter(|o| !o.is_none()) {
            for (i, o) in offsets.try_iter()?.enumerate() {
                levels.push(integers(&o?, &format!("offsets[{i}]"))?);
            }
        }
        Ok(Ragged {
            ty,
            dim,
            values,
            levels,
        })
    }

    fn slices(&self) -> Vec<&[i64]> {
        self.levels.iter().map(Vec::as_slice).collect()
    }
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

/// A string or a binary value, as the batch decoders read it.
trait Item: Sync {
    fn peek(&self, dec: &mut Decoder) -> Result<Info, Error>;
    fn push(&self, dec: &mut Decoder, out: &mut RaggedArray) -> Result<(), Error>;
}

impl Item for &str {
    fn peek(&self, dec: &mut Decoder) -> Result<Info, Error> {
        dec.peek(self)
    }
    fn push(&self, dec: &mut Decoder, out: &mut RaggedArray) -> Result<(), Error> {
        dec.decode_ragged_push(self, out)
    }
}

impl Item for &[u8] {
    fn peek(&self, dec: &mut Decoder) -> Result<Info, Error> {
        dec.peek_value(self)
    }
    fn push(&self, dec: &mut Decoder, out: &mut RaggedArray) -> Result<(), Error> {
        dec.decode_ragged_value_push(self, out)
    }
}

/// The array type for these strings: their own type when they all have
/// one, the Multi type when they mix X and MultiX. And the largest
/// dimension among them: an empty geometry has a 2D header whatever its
/// column, so a smaller one is only checked when it's decoded.
fn infer<S: Item>(
    strings: &[S],
    want_type: Option<GeometryType>,
    want_dim: Option<Dim>,
    o: &DecodeOptions,
) -> Result<(GeometryType, Dim), DecodeFail> {
    if let (Some(t), Some(d)) = (want_type, want_dim) {
        return Ok((t, d));
    }
    let (mut ty, mut dim) = (want_type, want_dim);
    let fail = |index, error| DecodeFail::Batch(BatchError { index, error });
    with_decoder(o, |dec| {
        for (i, s) in strings.iter().enumerate() {
            let info = s.peek(dec).map_err(|e| fail(i, e))?;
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

fn decode_all<S: Item>(
    strings: &[S],
    ty: Option<GeometryType>,
    dim: Option<Dim>,
    o: &DecodeOptions,
) -> Result<RaggedArray, DecodeFail> {
    let (ty, dim) = infer(strings, ty, dim, o)?;
    let mut out = RaggedArray::new(ty, dim)
        .map_err(|error| DecodeFail::Batch(BatchError { index: 0, error }))?;
    with_decoder(o, |dec| {
        // An empty geometry's header says 2D whatever its column, and
        // decode_ragged_push takes it into an array of any dimension.
        for (index, s) in strings.iter().enumerate() {
            s.push(dec, &mut out)
                .map_err(|error| DecodeFail::Batch(BatchError { index, error }))?;
        }
        Ok(out)
    })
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
#[pyo3(signature = (strings, geometry_type=None, dim=None, *, checksum=None, max_length=None, max_positions=None))]
/// decode_ragged(strings, geometry_type=None, dim=None, *, checksum=False,
///               max_length=None, max_positions=None)
///     -> (geometry_type, dim, coords, offsets)
///
/// Decode many strings into one array in Shapely's to_ragged_array layout.
///
/// strings is any iterable of str. geometry_type and dim pick the array;
/// left out, they come from the strings' headers: their common type (a mix
/// of X and MultiX gives MultiX) and their largest dimension. With no
/// strings that's ('Point', 2). An empty geometry fits an array of any
/// dimension. checksum, max_length and max_positions are those of decode(),
/// for each string on its own.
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
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Decoded<'py>> {
    let ty = geometry_type.map(parse_type).transpose()?;
    let d = dim.map(dim_of).transpose()?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let mut held = Vec::new();
    for s in strings.try_iter()? {
        held.push(text_of(&s?)?);
    }
    let texts: Vec<&str> = held.iter().map(|t| t.as_str()).collect();
    let out = py.detach(|| decode_all(&texts, ty, d, &o));
    decoded(py, out, false)
}

#[pyfunction]
#[pyo3(signature = (values, geometry_type=None, dim=None, *, checksum=None, max_length=None, max_positions=None))]
/// decode_ragged_value(values, geometry_type=None, dim=None, *,
///                     checksum=False, max_length=None, max_positions=None)
///     -> (geometry_type, dim, coords, offsets)
///
/// decode_ragged() for binary values (SPEC.md section 23): values is any
/// iterable of bytes, bytearray or memoryview, read as decode_value() reads
/// one, and max_length counts each one's bytes. Returns what
/// decode_ragged() returns for their strings.
pub(crate) fn decode_ragged_value<'py>(
    py: Python<'py>,
    values: &Bound<'py, PyAny>,
    geometry_type: Option<&str>,
    dim: Option<usize>,
    checksum: Option<&Bound<'py, PyAny>>,
    max_length: Option<&Bound<'py, PyAny>>,
    max_positions: Option<&Bound<'py, PyAny>>,
) -> PyResult<Decoded<'py>> {
    let ty = geometry_type.map(parse_type).transpose()?;
    let d = dim.map(dim_of).transpose()?;
    let o = decode_options(checksum, max_length, max_positions)?;
    let mut held = Vec::new();
    for b in values.try_iter()? {
        held.push(value_of(&b?)?);
    }
    let bytes: Vec<&[u8]> = held.iter().map(|b| b.as_bytes()).collect();
    let out = py.detach(|| decode_all(&bytes, ty, d, &o));
    decoded(py, out, true)
}

/// A batch decode's array as Python objects, or its error.
fn decoded<'py>(
    py: Python<'py>,
    out: Result<RaggedArray, DecodeFail>,
    value: bool,
) -> PyResult<Decoded<'py>> {
    let out = out.map_err(|e| match e {
        DecodeFail::Batch(e) => batch_error(py, e, value),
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
