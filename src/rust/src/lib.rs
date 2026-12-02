//! Geotini: a compact, URL-safe text encoding for GeoJSON geometries.
//!
//! Points, lines, polygons with holes, the multi-geometries and collections,
//! with optional Z and M, become short base64url strings and decode back to
//! exactly the same doubles. The format is in
//! [SPEC.md](https://github.com/duoquote/geotini/blob/main/SPEC.md); this
//! crate writes the same strings as the JavaScript package, byte for byte,
//! and refuses the same invalid strings with the same error codes.
//!
//! ```
//! use geotini::{decode, encode, Geometry, Options, Position};
//!
//! let point = Geometry::Point(Some(Position::xy(13.40495, 52.52001)));
//! let s = encode(&point, &Options::default()).unwrap();
//! assert_eq!(s, "DZqSC6hPP");
//! assert_eq!(decode(&s).unwrap(), point);
//! ```
//!
//! Positions are in GeoJSON order, `[lng, lat]`. For a single line in
//! polyline order, `[lat, lng]`, there are [`encode_line`] and
//! [`decode_line`].
//!
//! For many geometries at once there's a columnar API over flat buffers
//! ([`RaggedRef`], [`RaggedArray`]), the layout of GeoArrow and of Shapely's
//! `to_ragged_array`, and [`Encoder`] and [`Decoder`] keep their buffers
//! between calls.
#![forbid(unsafe_code)]
#![warn(missing_docs)]
// The encoder mirrors the JavaScript one function for function, so it keeps
// its argument lists and index loops; that makes the two easy to compare.
#![allow(clippy::too_many_arguments, clippy::needless_range_loop)]

mod decode;
mod encode;
mod error;
mod geometry;
mod ragged;
mod slow;
mod source;
mod tables;
mod text;

// The README's examples run as doctests.
#[cfg(doctest)]
#[doc = include_str!("../README.md")]
struct ReadmeDoctests;

#[cfg(feature = "geo-types")]
mod geo_types_impl;
#[cfg(feature = "geojson")]
mod geojson_impl;
#[cfg(feature = "serde")]
mod serde_impl;

use std::cell::RefCell;

pub use error::{BatchError, Error};
pub use geometry::{Coords, Dim, Geometry, GeometryType, Position};
pub use ragged::{offset_levels, RaggedArray, RaggedRef};

use source::{Item, Seq};

/// The encoder's trade-off. All three write normative strings: every
/// implementation of the format writes the same one for the same input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Favor {
    /// The default encoder.
    #[default]
    Default,
    /// Strings about 1% smaller, a slower encode.
    Size,
    /// A faster encode, strings 3 to 4% larger.
    Speed,
}

/// Encoding options.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Options {
    /// Decimals kept, 0 to 15. The default is 5, about a metre.
    pub precision: u8,
    /// Decimals for Z, 0 to 15. `None` means `precision`.
    pub z_precision: Option<u8>,
    /// Decimals for M, 0 to 15. `None` means `precision`.
    pub m_precision: Option<u8>,
    /// Appends a CRC-32C in 6 characters.
    pub checksum: bool,
    /// Which normative encoder to use.
    pub favor: Favor,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            precision: 5,
            z_precision: None,
            m_precision: None,
            checksum: false,
            favor: Favor::Default,
        }
    }
}

impl Options {
    /// The defaults with another precision.
    pub const fn precision(precision: u8) -> Self {
        Options {
            precision,
            z_precision: None,
            m_precision: None,
            checksum: false,
            favor: Favor::Default,
        }
    }
    /// With a checksum, or without.
    pub const fn with_checksum(mut self, checksum: bool) -> Self {
        self.checksum = checksum;
        self
    }
    /// With another encoder.
    pub const fn with_favor(mut self, favor: Favor) -> Self {
        self.favor = favor;
        self
    }
    /// With decimals for Z.
    pub const fn with_z_precision(mut self, p: u8) -> Self {
        self.z_precision = Some(p);
        self
    }
    /// With decimals for M.
    pub const fn with_m_precision(mut self, p: u8) -> Self {
        self.m_precision = Some(p);
        self
    }
}

/// What a string's header says, from [`Decoder::peek`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Info {
    /// The geometry type.
    pub geometry_type: GeometryType,
    /// How many values each position has.
    pub dim: Dim,
    /// Decimals of longitude and latitude.
    pub precision: u8,
    /// Decimals of Z, if the positions have Z.
    pub z_precision: Option<u8>,
    /// Decimals of M, if the positions have M.
    pub m_precision: Option<u8>,
    /// Whether the string ends with a CRC-32C.
    pub checksum: bool,
}

impl Info {
    /// Options that encode with the same precisions and checksum.
    pub fn options(&self) -> Options {
        Options {
            precision: self.precision,
            z_precision: self.z_precision,
            m_precision: self.m_precision,
            checksum: self.checksum,
            favor: Favor::Default,
        }
    }
}

static NO_GEOMETRY: Geometry = Geometry::Point(None);

/// An encoder that keeps its buffers between calls. The free functions use
/// one per thread; hold your own to control where the memory lives.
#[derive(Default)]
pub struct Encoder {
    e: encode::Enc,
}

impl Encoder {
    /// A new encoder.
    pub fn new() -> Self {
        Self::default()
    }

    /// Encodes a geometry, appending the string to `out`. On error, `out`
    /// is left as it was.
    pub fn encode_into(&mut self, geometry: &Geometry, options: &Options, out: &mut String) -> Result<(), Error> {
        let o = encode::Opts::from(options)?;
        let start = out.len();
        let r = self.e.encode(geometry, &o, out);
        if r.is_err() {
            out.truncate(start);
        }
        r
    }

    /// Encodes a geometry.
    pub fn encode(&mut self, geometry: &Geometry, options: &Options) -> Result<String, Error> {
        let mut s = String::new();
        self.encode_into(geometry, options, &mut s)?;
        Ok(s)
    }

    /// Encodes a line given as flat `[lat, lng(, z(, m))]` values, appending
    /// the string to `out`. Z and M use `options.precision` (as JavaScript's
    /// `encodeLine` does).
    pub fn encode_line_into(
        &mut self,
        coords: &[f64],
        dim: Dim,
        options: &Options,
        out: &mut String,
    ) -> Result<(), Error> {
        let o = encode::Opts::from(options)?;
        if coords.len() % dim.size() != 0 {
            return Err(Error::DimensionMismatch);
        }
        let start = out.len();
        let r = self.e.encode_line(
            &NO_GEOMETRY,
            Seq {
                data: coords,
                dim: dim.size(),
            },
            &o,
            out,
        );
        if r.is_err() {
            out.truncate(start);
        }
        r
    }

    /// Encodes every geometry of `array`, appending the strings to `text`
    /// one after the other and the end of each to `ends` (a byte offset into
    /// `text`). On error, both are left as they were.
    pub fn encode_ragged_into(
        &mut self,
        array: &RaggedRef<'_>,
        options: &Options,
        text: &mut String,
        ends: &mut Vec<usize>,
    ) -> Result<(), BatchError> {
        let o = encode::Opts::from(options).map_err(|error| BatchError { index: 0, error })?;
        let (t0, e0) = (text.len(), ends.len());
        ends.reserve(array.len());
        for index in 0..array.len() {
            if let Err(error) = self.e.encode(Item { arr: array, index }, &o, text) {
                text.truncate(t0);
                ends.truncate(e0);
                return Err(BatchError { index, error });
            }
            ends.push(text.len());
        }
        Ok(())
    }

    /// Encodes many lines in `[lat, lng]` order: `coords` holds every line's
    /// values one after the other, and line `i` is positions
    /// `offsets[i]..offsets[i + 1]`. Appends like
    /// [`Encoder::encode_ragged_into`].
    pub fn encode_lines_into(
        &mut self,
        coords: &[f64],
        dim: Dim,
        offsets: &[i64],
        options: &Options,
        text: &mut String,
        ends: &mut Vec<usize>,
    ) -> Result<(), BatchError> {
        let fail = |index, error| BatchError { index, error };
        let o = encode::Opts::from(options).map_err(|e| fail(0, e))?;
        let d = dim.size();
        if coords.len() % d != 0 {
            return Err(fail(0, Error::DimensionMismatch));
        }
        let n = (coords.len() / d) as i64;
        let bad_first = offsets.first().map_or(true, |&f| f < 0);
        if bad_first || offsets.windows(2).any(|w| w[1] < w[0]) || offsets.last().is_some_and(|&l| l > n) {
            return Err(fail(0, Error::InvalidOffsets));
        }
        let (t0, e0) = (text.len(), ends.len());
        for (index, w) in offsets.windows(2).enumerate() {
            let s = Seq {
                data: &coords[w[0] as usize * d..w[1] as usize * d],
                dim: d,
            };
            if let Err(error) = self.e.encode_line(&NO_GEOMETRY, s, &o, text) {
                text.truncate(t0);
                ends.truncate(e0);
                return Err(fail(index, error));
            }
            ends.push(text.len());
        }
        Ok(())
    }
}

/// A decoder that keeps its buffer between calls. The free functions use
/// one per thread.
#[derive(Default)]
pub struct Decoder {
    buf: Vec<u8>,
}

impl Decoder {
    /// A new decoder.
    pub fn new() -> Self {
        Self::default()
    }

    /// Decodes a geometry.
    pub fn decode(&mut self, s: &str) -> Result<Geometry, Error> {
        decode::decode_geometry(s.as_bytes(), &mut self.buf)
    }

    /// Decodes a LineString, appending its positions to `out` as flat
    /// `[lat, lng(, z(, m))]` values. Returns the number of positions and
    /// their dimension. Any other type is refused with
    /// [`Error::WrongType`]. On error, `out` is left as it was.
    pub fn decode_line_into(&mut self, s: &str, out: &mut Vec<f64>) -> Result<(usize, Dim), Error> {
        let start = out.len();
        let r = decode::decode_line(s.as_bytes(), &mut self.buf, out);
        if r.is_err() {
            out.truncate(start);
        }
        r
    }

    /// What a string holds, from its header alone: type, dimension and
    /// precisions. The header and the checksum are checked, the rest of the
    /// string isn't.
    pub fn peek(&mut self, s: &str) -> Result<Info, Error> {
        decode::peek_header(s.as_bytes(), &mut self.buf)
    }

    /// Decodes a geometry and appends it to `out`, whose type and dimension
    /// it must have. A Point goes into a MultiPoint array, a LineString into
    /// a MultiLineString one and a Polygon into a MultiPolygon one. A
    /// geometry with no positions goes into an array of any dimension: its
    /// header says 2D whatever column it was encoded from. Other mismatches
    /// are refused with [`Error::WrongType`] or [`Error::DimensionMismatch`].
    /// On error, `out` is left as it was.
    pub fn decode_ragged_push(&mut self, s: &str, out: &mut RaggedArray) -> Result<(), Error> {
        let mut lens = [0usize; 3];
        for (l, o) in lens.iter_mut().zip(&out.offsets) {
            *l = o.len();
        }
        let coords = out.coords.len();
        let r = self.ragged_push(s, out);
        if r.is_err() {
            out.coords.truncate(coords);
            for (o, &l) in out.offsets.iter_mut().zip(&lens) {
                o.truncate(l);
            }
        }
        r
    }

    fn ragged_push(&mut self, s: &str, out: &mut RaggedArray) -> Result<(), Error> {
        use GeometryType as T;
        let levels = ragged::offset_levels(out.geometry_type).ok_or(Error::InvalidOffsets)?;
        if out.offsets.len() != levels || out.offsets.iter().any(Vec::is_empty) {
            return Err(Error::InvalidOffsets);
        }
        let (mut d, h) = decode::start(s.as_bytes(), &mut self.buf, false)?;
        let ty = GeometryType::from_code(h.ty).ok_or(Error::UnsupportedVersion)?;
        let ok = matches!(
            (out.geometry_type, ty),
            (T::Point, T::Point)
                | (T::LineString, T::LineString)
                | (T::Polygon, T::Polygon)
                | (T::MultiPoint, T::MultiPoint | T::Point)
                | (T::MultiLineString, T::MultiLineString | T::LineString)
                | (T::MultiPolygon, T::MultiPolygon | T::Polygon)
        );
        if !ok {
            return Err(Error::WrongType);
        }
        // An empty geometry's header says 2D whatever column it was encoded
        // from, so a string of another dimension still fits if it holds no
        // positions. Anything else, a position or a refusal, is a dimension
        // mismatch, as it was when the header alone decided. A decoded value
        // is never NaN, so only an empty Point's filler can be.
        if d.dim() != out.dim {
            let before = out.coords.len();
            let r = Self::ragged_body(&mut d, ty, out);
            return match r {
                Ok(()) if out.coords[before..].iter().all(|v| v.is_nan()) => Ok(()),
                _ => Err(Error::DimensionMismatch),
            };
        }
        Self::ragged_body(&mut d, ty, out)
    }

    /// The body of a string of type `ty` into `out`, then the end check.
    fn ragged_body(d: &mut decode::Dec<'_>, ty: GeometryType, out: &mut RaggedArray) -> Result<(), Error> {
        use GeometryType as T;
        let dims = out.dim.size();
        let RaggedArray { coords, offsets, .. } = out;
        let pos = |c: &Vec<f64>| (c.len() / dims) as i64;
        let push_len = |o: &mut Vec<Vec<i64>>, level: usize| {
            let v = o[level - 1].len() as i64 - 1;
            o[level].push(v);
        };
        match (out.geometry_type, ty) {
            (T::Point, _) => d.ragged_point(coords, dims)?,
            (T::MultiPoint, T::Point) => {
                d.ragged_point(coords, 0)?;
                offsets[0].push(pos(coords));
            }
            (T::LineString, _) | (T::MultiPoint, _) => {
                let mode = d.mode()?;
                let kind = if ty == T::LineString {
                    decode::Kind::Line
                } else {
                    decode::Kind::Points
                };
                d.path(mode, kind, coords)?;
                offsets[0].push(pos(coords));
            }
            (T::MultiLineString, T::LineString) => {
                let mode = d.mode()?;
                d.path(mode, decode::Kind::Line, coords)?;
                offsets[0].push(pos(coords));
                push_len(offsets, 1);
            }
            (T::MultiLineString, _) => {
                let mode = d.mode()?;
                let n = d.container_count()?;
                for _ in 0..n {
                    d.path(mode, decode::Kind::Line, coords)?;
                    offsets[0].push(pos(coords));
                }
                push_len(offsets, 1);
            }
            (T::Polygon, _) | (T::MultiPolygon, T::Polygon) => {
                let mode = d.mode()?;
                d.ragged_rings(mode, dims, coords, &mut offsets[0])?;
                push_len(offsets, 1);
                if out.geometry_type == T::MultiPolygon {
                    push_len(offsets, 2);
                }
            }
            (T::MultiPolygon, _) => {
                let mode = d.mode()?;
                let n = d.container_count()?;
                for _ in 0..n {
                    d.ragged_rings(mode, dims, coords, &mut offsets[0])?;
                    push_len(offsets, 1);
                }
                push_len(offsets, 2);
            }
            (T::GeometryCollection, _) => return Err(Error::InvalidOffsets),
        }
        d.finish()
    }
}

thread_local! {
    static ENCODER: RefCell<Encoder> = RefCell::new(Encoder::new());
    static DECODER: RefCell<Decoder> = RefCell::new(Decoder::new());
}

fn with_encoder<R>(f: impl FnOnce(&mut Encoder) -> R) -> R {
    ENCODER.with(|e| match e.try_borrow_mut() {
        Ok(mut e) => f(&mut e),
        Err(_) => f(&mut Encoder::new()),
    })
}

fn with_decoder<R>(f: impl FnOnce(&mut Decoder) -> R) -> R {
    DECODER.with(|d| match d.try_borrow_mut() {
        Ok(mut d) => f(&mut d),
        Err(_) => f(&mut Decoder::new()),
    })
}

/// Encodes a geometry with the given options.
///
/// Fails for input the format can't hold: a coordinate that isn't finite or
/// is past 2^50 after rounding, positions with different numbers of values,
/// collections nested more than 32 deep, a precision above 15.
pub fn encode(geometry: &Geometry, options: &Options) -> Result<String, Error> {
    with_encoder(|e| e.encode(geometry, options))
}

/// Like [`encode`], appending to `out`.
pub fn encode_into(geometry: &Geometry, options: &Options, out: &mut String) -> Result<(), Error> {
    with_encoder(|e| e.encode_into(geometry, options, out))
}

/// Decodes a geometry. Strict: a string that isn't valid is refused with
/// the [`Error`] of SPEC.md section 14 that every implementation gives.
pub fn decode(s: &str) -> Result<Geometry, Error> {
    with_decoder(|d| d.decode(s))
}

/// Encodes `[lat, lng]` points (polyline order) as a LineString.
pub fn encode_line(points: &[[f64; 2]], options: &Options) -> Result<String, Error> {
    let mut s = String::new();
    with_encoder(|e| e.encode_line_into(points.as_flattened(), Dim::Xy, options, &mut s))?;
    Ok(s)
}

/// Decodes a LineString to `[lat, lng]` points. Any other type is refused
/// with [`Error::WrongType`], and a line with Z or M with
/// [`Error::DimensionMismatch`]; [`Decoder::decode_line_into`] takes those.
pub fn decode_line(s: &str) -> Result<Vec<[f64; 2]>, Error> {
    let mut flat = Vec::new();
    let (_, dim) = with_decoder(|d| d.decode_line_into(s, &mut flat))?;
    if dim != Dim::Xy {
        return Err(Error::DimensionMismatch);
    }
    Ok(flat.chunks_exact(2).map(|p| [p[0], p[1]]).collect())
}

/// Encodes every geometry of a ragged array. Returns the strings
/// concatenated and the end of each, as byte offsets.
pub fn encode_ragged(array: &RaggedRef<'_>, options: &Options) -> Result<(String, Vec<usize>), BatchError> {
    let (mut text, mut ends) = (String::new(), Vec::new());
    with_encoder(|e| e.encode_ragged_into(array, options, &mut text, &mut ends))?;
    Ok((text, ends))
}

/// Decodes many strings into one ragged array of `geometry_type` and `dim`.
/// [`Decoder::peek`] tells the type and dimension of a string without
/// decoding it.
pub fn decode_ragged<S: AsRef<str>>(
    strings: &[S],
    geometry_type: GeometryType,
    dim: Dim,
) -> Result<RaggedArray, BatchError> {
    let mut out = RaggedArray::new(geometry_type, dim).map_err(|error| BatchError { index: 0, error })?;
    with_decoder(|d| {
        for (index, s) in strings.iter().enumerate() {
            d.decode_ragged_push(s.as_ref(), &mut out)
                .map_err(|error| BatchError { index, error })?;
        }
        Ok(out)
    })
}
