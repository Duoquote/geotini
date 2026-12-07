//! Geotini: a compact, URL-safe text encoding for GeoJSON geometries.
//!
//! Points, lines, polygons with holes, the multi-geometries and collections,
//! with optional Z and M, become short base64url strings and decode back to
//! exactly the same doubles. The format is in
//! [SPEC.md](https://github.com/duoquote/geotini/blob/main/SPEC.md); this
//! crate decodes every string the way the JavaScript package does, refuses
//! the same invalid strings with the same error codes, and its canonical
//! encoder ([`Favor::Size`]) writes the same strings, byte for byte.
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
//! Decoding takes [`DecodeOptions`]: a required check, and limits on the
//! length of a string and on what it holds, with defaults ([`decode_with`]).
//! [`canonical`] and [`canonical_with`] give the one string the canonical
//! encoder writes for what a string decodes to.
//!
//! For many geometries at once there's a columnar API over flat buffers
//! ([`RaggedRef`], [`RaggedArray`]), the layout of GeoArrow and of Shapely's
//! `to_ragged_array`, and [`Encoder`] and [`Decoder`] keep their buffers
//! between calls.
//!
//! With the `geo-types` and `geojson` features, [`decode_geo_types`] and
//! [`decode_geojson`] decode straight to those crates' geometries with your
//! [`DecodeOptions`], and [`encode_geo_types`] and [`encode_geojson`] go
//! the other way. `serde` makes [`Geometry`] a GeoJSON geometry object.
//!
//! [`encode_wkb`] and [`decode_wkb`] go between WKB and geotini strings
//! without a [`Geometry`] in between, and the [`wkb`] module reads and
//! writes WKB and EWKB on its own.
#![doc(
    html_logo_url = "https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png",
    html_favicon_url = "https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-64.png"
)]
#![forbid(unsafe_code)]
#![warn(missing_docs)]
// The encoder mirrors the JavaScript one function for function, so it keeps
// its argument lists and index loops; that makes the two easy to compare.
#![allow(clippy::too_many_arguments, clippy::needless_range_loop)]

mod canon;
mod decode;
mod encode;
mod error;
mod geometry;
mod ragged;
mod source;
mod tables;
mod text;
pub mod wkb;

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

// Functions, not modules named after the crates: a `geo_types` module here
// would make `geo_types::...` ambiguous in code that has `use geotini::*`.
#[cfg(feature = "geo-types")]
pub use geo_types_impl::{
    decode_geo_types, decode_geo_types_all, decode_geo_types_xy, encode_geo_types, encode_geo_types_all,
};
#[cfg(feature = "geojson")]
pub use geojson_impl::{decode_geojson, decode_geojson_all, encode_geojson, encode_geojson_all};

use source::{Item, Seq};

/// Which encoder writes the string. Every one writes a valid string that
/// decodes to the same numbers; only [`Favor::Size`] is normative.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Favor {
    /// The default encoder: it picks the predictor from samples and the Rice
    /// parameters from estimates. What it writes can change between
    /// releases.
    #[default]
    Default,
    /// The canonical encoder of SPEC.md section 16.4: for a geometry and its
    /// settings, the one string every implementation writes. Strings about
    /// 1% smaller than the default's, and a slower encode.
    Size,
    /// A faster encode, strings 3 to 4% larger. Not normative either.
    Speed,
}

/// The check at the end of a string (SPEC.md section 12).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Checksum {
    /// No check.
    #[default]
    None,
    /// The 12 high bits of a CRC-32C, in 2 characters.
    Short,
    /// A whole CRC-32C, in 6 characters.
    Full,
}

impl From<bool> for Checksum {
    /// `true` is the full check, `false` none.
    fn from(full: bool) -> Self {
        if full {
            Checksum::Full
        } else {
            Checksum::None
        }
    }
}

impl Checksum {
    /// 0, 1 or 2: the value of the header's two bits.
    pub(crate) const fn bits(self) -> u32 {
        match self {
            Checksum::None => 0,
            Checksum::Short => 1,
            Checksum::Full => 2,
        }
    }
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
    /// The check to append, none by default.
    pub checksum: Checksum,
    /// Which encoder writes the string.
    pub favor: Favor,
}

impl Default for Options {
    fn default() -> Self {
        Options::precision(5)
    }
}

impl Options {
    /// The defaults with another precision.
    pub const fn precision(precision: u8) -> Self {
        Options {
            precision,
            z_precision: None,
            m_precision: None,
            checksum: Checksum::None,
            favor: Favor::Default,
        }
    }
    /// With a check, or without.
    pub const fn with_checksum(mut self, checksum: Checksum) -> Self {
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

/// What a decoder takes from its caller (SPEC.md sections 12 and 14).
///
/// The default requires no check and has both limits at their defaults:
/// 2^24 characters and 2^20 positions. `None` for a limit means none. A
/// string over a limit is refused with [`Error::LimitExceeded`], which says
/// nothing about the string: with other limits it may decode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct DecodeOptions {
    /// Refuse a string without a check with [`Error::Checksum`]. Either kind
    /// of check satisfies it. A program that writes its strings with a check
    /// should read them this way: the header says whether a check follows,
    /// and the check can't protect those bits.
    pub require_checksum: bool,
    /// The most characters a string may have. Judged first of all, before
    /// the characters are looked at.
    pub max_length: Option<usize>,
    /// The most a string may hold, counted as SPEC.md section 14 says: each
    /// geometry, polygon and path counts one, and each position one more, the
    /// repeated first position of a closed path included. A string that
    /// holds too much is refused at the count that says so, before anything
    /// is built for it.
    pub max_positions: Option<u64>,
}

impl Default for DecodeOptions {
    fn default() -> Self {
        DecodeOptions::new()
    }
}

impl DecodeOptions {
    /// The default `max_length`, 2^24 characters.
    pub const DEFAULT_MAX_LENGTH: usize = 1 << 24;
    /// The default `max_positions`, 2^20.
    pub const DEFAULT_MAX_POSITIONS: u64 = 1 << 20;

    /// The defaults: no check required, 2^24 characters, 2^20 positions.
    pub const fn new() -> Self {
        DecodeOptions {
            require_checksum: false,
            max_length: Some(Self::DEFAULT_MAX_LENGTH),
            max_positions: Some(Self::DEFAULT_MAX_POSITIONS),
        }
    }
    /// No limits, and no check required. Only for strings you trust: a
    /// string expands to up to 24 positions a character.
    pub const fn unlimited() -> Self {
        DecodeOptions {
            require_checksum: false,
            max_length: None,
            max_positions: None,
        }
    }
    /// With a check required, or not.
    pub const fn with_required_checksum(mut self, required: bool) -> Self {
        self.require_checksum = required;
        self
    }
    /// With another limit on the length, `None` for none.
    pub const fn with_max_length(mut self, max: Option<usize>) -> Self {
        self.max_length = max;
        self
    }
    /// With another limit on what a string holds, `None` for none.
    pub const fn with_max_positions(mut self, max: Option<u64>) -> Self {
        self.max_positions = max;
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
    /// The check the string ends with.
    pub checksum: Checksum,
}

impl Info {
    /// Options that encode with the same precisions and check.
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
    flat: wkb::Flat,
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

    /// Encodes a geometry as a binary value (SPEC.md section 23), appending
    /// it to `out`: the bits [`Encoder::encode_into`] writes as a string, 8
    /// to a byte, then the value's own check when `options` asks for one.
    /// On error, `out` is left as it was.
    pub fn encode_value_into(
        &mut self,
        geometry: &Geometry,
        options: &Options,
        out: &mut Vec<u8>,
    ) -> Result<(), Error> {
        let o = encode::Opts::from(options)?;
        let start = out.len();
        let r = self.e.encode(geometry, &o, out);
        if r.is_err() {
            out.truncate(start);
        }
        r
    }

    /// Encodes a geometry as a binary value.
    pub fn encode_value(&mut self, geometry: &Geometry, options: &Options) -> Result<Vec<u8>, Error> {
        let mut b = Vec::new();
        self.encode_value_into(geometry, options, &mut b)?;
        Ok(b)
    }

    /// Encodes a line given as flat `[lat, lng(, z(, m))]` values, appending
    /// the string to `out`. It's the same string as [`Encoder::encode`] of
    /// the LineString with those positions, at every setting.
    pub fn encode_line_into(
        &mut self,
        coords: &[f64],
        dim: Dim,
        options: &Options,
        out: &mut String,
    ) -> Result<(), Error> {
        self.line_into(coords, dim, options, out)
    }

    /// Like [`Encoder::encode_line_into`], as a binary value appended to
    /// `out`. It's the same value as [`Encoder::encode_value_into`] of the
    /// LineString with those positions.
    pub fn encode_line_value_into(
        &mut self,
        coords: &[f64],
        dim: Dim,
        options: &Options,
        out: &mut Vec<u8>,
    ) -> Result<(), Error> {
        self.line_into(coords, dim, options, out)
    }

    fn line_into<O: encode::Sink>(
        &mut self,
        coords: &[f64],
        dim: Dim,
        options: &Options,
        out: &mut O,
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

    /// Encodes WKB or EWKB, in either byte order, appending the string to
    /// `out`. The WKB is read into buffers this encoder keeps, and encoded
    /// from there without a [`Geometry`]; the string is the one
    /// [`Encoder::encode`] writes for what [`wkb::read_with`] gives. The
    /// options are judged first, then the WKB is read, then encoded. On
    /// error, `out` is left as it was.
    pub fn encode_wkb_into(
        &mut self,
        wkb: &[u8],
        read: &wkb::ReadOptions,
        options: &Options,
        out: &mut String,
    ) -> Result<(), wkb::WkbError> {
        self.wkb_into(wkb, read, options, out)
    }

    /// Like [`Encoder::encode_wkb_into`], as a binary value appended to
    /// `out`.
    pub fn encode_wkb_value_into(
        &mut self,
        wkb: &[u8],
        read: &wkb::ReadOptions,
        options: &Options,
        out: &mut Vec<u8>,
    ) -> Result<(), wkb::WkbError> {
        self.wkb_into(wkb, read, options, out)
    }

    fn wkb_into<O: encode::Sink>(
        &mut self,
        wkb: &[u8],
        read: &wkb::ReadOptions,
        options: &Options,
        out: &mut O,
    ) -> Result<(), wkb::WkbError> {
        let o = encode::Opts::from(options)?;
        self.flat.read(wkb, read)?;
        let start = out.len();
        let r = self.e.encode(self.flat.root(), &o, out);
        if r.is_err() {
            out.truncate(start);
        }
        Ok(r?)
    }

    /// Encodes WKB or EWKB with the default [`wkb::ReadOptions`].
    pub fn encode_wkb(&mut self, wkb: &[u8], options: &Options) -> Result<String, wkb::WkbError> {
        let mut s = String::new();
        self.encode_wkb_into(wkb, &wkb::ReadOptions::new(), options, &mut s)?;
        Ok(s)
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
        self.ragged_into(array, options, text, ends)
    }

    /// Like [`Encoder::encode_ragged_into`], as binary values: appended to
    /// `data` one after the other, with the end of each in `ends`.
    pub fn encode_ragged_value_into(
        &mut self,
        array: &RaggedRef<'_>,
        options: &Options,
        data: &mut Vec<u8>,
        ends: &mut Vec<usize>,
    ) -> Result<(), BatchError> {
        self.ragged_into(array, options, data, ends)
    }

    fn ragged_into<O: encode::Sink>(
        &mut self,
        array: &RaggedRef<'_>,
        options: &Options,
        text: &mut O,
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
        self.lines_into(coords, dim, offsets, options, text, ends)
    }

    /// Like [`Encoder::encode_lines_into`], as binary values.
    pub fn encode_lines_value_into(
        &mut self,
        coords: &[f64],
        dim: Dim,
        offsets: &[i64],
        options: &Options,
        data: &mut Vec<u8>,
        ends: &mut Vec<usize>,
    ) -> Result<(), BatchError> {
        self.lines_into(coords, dim, offsets, options, data, ends)
    }

    fn lines_into<O: encode::Sink>(
        &mut self,
        coords: &[f64],
        dim: Dim,
        offsets: &[i64],
        options: &Options,
        text: &mut O,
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

/// The most bytes a [`Decoder`] keeps in each of its buffers between calls.
const KEEP: usize = 4 << 20;

/// A decoder that keeps its buffer between calls, and the [`DecodeOptions`]
/// it decodes with. The free functions use one per thread.
#[derive(Default)]
pub struct Decoder {
    buf: Vec<u8>,
    options: DecodeOptions,
    /// One path's values at a time, for WKB out.
    tmp: Vec<f64>,
    /// What a conversion between the forms decodes to, and drops.
    scratch: Vec<u8>,
}

impl Decoder {
    /// A new decoder with the default options.
    pub fn new() -> Self {
        Self::default()
    }

    /// A new decoder with these options.
    pub fn with_options(options: DecodeOptions) -> Self {
        Decoder {
            buf: Vec::new(),
            options,
            tmp: Vec::new(),
            scratch: Vec::new(),
        }
    }

    /// The options this decoder decodes with.
    pub fn options(&self) -> &DecodeOptions {
        &self.options
    }

    /// Decodes with other options from now on.
    pub fn set_options(&mut self, options: DecodeOptions) {
        self.options = options;
    }

    /// Decodes a geometry.
    pub fn decode(&mut self, s: &str) -> Result<Geometry, Error> {
        self.then_let_go(s.len(), |d| {
            decode::decode_geometry::<false>(s.as_bytes(), &mut d.buf, &d.options)
        })
    }

    /// Decodes a LineString, appending its positions to `out` as flat
    /// `[lat, lng(, z(, m))]` values. Returns the number of positions and
    /// their dimension. Any other type is refused with
    /// [`Error::WrongType`]. On error, `out` is left as it was.
    pub fn decode_line_into(&mut self, s: &str, out: &mut Vec<f64>) -> Result<(usize, Dim), Error> {
        self.then_let_go(s.len(), |d| {
            let start = out.len();
            let r = decode::decode_line::<false>(s.as_bytes(), &mut d.buf, out, &d.options);
            if r.is_err() {
                out.truncate(start);
            }
            r
        })
    }

    /// Decodes a geometry as WKB, appended to `out`, at the dimension the
    /// string's header says: an empty geometry is 2D, and an empty point is
    /// all NaN. The bytes are what [`wkb::write`] writes for what
    /// [`Decoder::decode`] gives, written as the string is read. On error,
    /// `out` is left as it was.
    pub fn decode_wkb_into(&mut self, s: &str, options: &wkb::WriteOptions, out: &mut Vec<u8>) -> Result<(), Error> {
        self.then_let_go(s.len(), |d| {
            let start = out.len();
            let mut w = wkb::Out::new(out, options);
            let r = decode::decode_wkb::<false>(s.as_bytes(), &mut d.buf, &d.options, &mut w, &mut d.tmp);
            if r.is_err() {
                out.truncate(start);
            }
            r
        })
    }

    /// What a string holds, from its header alone: type, dimension,
    /// precisions and check. The header and the check are judged, with the
    /// limit on length and a required check; the rest of the string isn't.
    pub fn peek(&mut self, s: &str) -> Result<Info, Error> {
        self.then_let_go(s.len(), |d| {
            decode::peek_header::<false>(s.as_bytes(), &mut d.buf, &d.options)
        })
    }

    /// Decodes a binary value (SPEC.md section 23): the geometry
    /// [`Decoder::decode`] gives for the string it corresponds to. A value
    /// is refused with the codes a string is, by the same rules, except
    /// that `max_length` counts bytes and no value is
    /// [`Error::BadCharacter`].
    pub fn decode_value(&mut self, b: &[u8]) -> Result<Geometry, Error> {
        self.then_let_go(b.len(), |d| decode::decode_geometry::<true>(b, &mut d.buf, &d.options))
    }

    /// [`Decoder::decode_line_into`] for a binary value.
    pub fn decode_line_value_into(&mut self, b: &[u8], out: &mut Vec<f64>) -> Result<(usize, Dim), Error> {
        self.then_let_go(b.len(), |d| {
            let start = out.len();
            let r = decode::decode_line::<true>(b, &mut d.buf, out, &d.options);
            if r.is_err() {
                out.truncate(start);
            }
            r
        })
    }

    /// [`Decoder::decode_wkb_into`] for a binary value.
    pub fn decode_wkb_value_into(
        &mut self,
        b: &[u8],
        options: &wkb::WriteOptions,
        out: &mut Vec<u8>,
    ) -> Result<(), Error> {
        self.then_let_go(b.len(), |d| {
            let start = out.len();
            let mut w = wkb::Out::new(out, options);
            let r = decode::decode_wkb::<true>(b, &mut d.buf, &d.options, &mut w, &mut d.tmp);
            if r.is_err() {
                out.truncate(start);
            }
            r
        })
    }

    /// [`Decoder::peek`] for a binary value: what its header says, with its
    /// check verified.
    pub fn peek_value(&mut self, b: &[u8]) -> Result<Info, Error> {
        decode::peek_header::<true>(b, &mut self.buf, &self.options)
    }

    /// The binary value of a string (SPEC.md section 23.6), appended to
    /// `out`: the string's payload bits, 8 to a byte, then the value's own
    /// check if the string has one. The string is decoded first with this
    /// decoder's options (`max_length` counts its characters), and one that's
    /// refused is refused here with the same code. On error, `out` is left as
    /// it was.
    pub fn to_value_into(&mut self, s: &str, out: &mut Vec<u8>) -> Result<(), Error> {
        self.then_let_go(s.len(), |d| d.write_value(s, out))
    }

    fn write_value(&mut self, s: &str, out: &mut Vec<u8>) -> Result<(), Error> {
        let (nbits, check) = self.payload::<false>(s.as_bytes())?;
        out.reserve(nbits.div_ceil(8) + 4);
        let start = out.len();
        // The string's bits are in the buffer 8 to a byte already. After the
        // payload come padding, which is 0, and maybe the check's bits.
        out.extend_from_slice(&self.buf[..nbits.div_ceil(8)]);
        if nbits % 8 != 0 {
            if let Some(last) = out.last_mut() {
                *last &= 0xff << (8 - nbits % 8);
            }
        }
        text::push_check_bytes(out, start, check.bits());
        Ok(())
    }

    /// The string of a binary value (SPEC.md section 23.6), appended to
    /// `out`: the value's payload bits, 6 to a character, then the string's
    /// own check if the value has one. The value is decoded first with this
    /// decoder's options (`max_length` counts its bytes), and one that's
    /// refused is refused here with the same code. On error, `out` is left as
    /// it was.
    pub fn from_value_into(&mut self, b: &[u8], out: &mut String) -> Result<(), Error> {
        self.then_let_go(b.len(), |d| d.write_string(b, out))
    }

    fn write_string(&mut self, b: &[u8], out: &mut String) -> Result<(), Error> {
        let (nbits, check) = self.payload::<true>(b)?;
        out.reserve(nbits.div_ceil(6) + 6);
        let start = out.len();
        text::push_bits_as_text(&self.buf, nbits, out);
        text::push_check(out, start, check.bits());
        Ok(())
    }

    /// Decodes `s` by every rule and gives its number of payload bits and
    /// its kind of check; the bits are in `self.buf`.
    fn payload<const BIN: bool>(&mut self, s: &[u8]) -> Result<(usize, Checksum), Error> {
        decode::payload::<BIN>(s, &mut self.buf, &self.options, &mut self.scratch, &mut self.tmp)
    }

    /// `f`, and then a large input's memory let go: a buffer past [`KEEP`]
    /// isn't kept for the next call. The thread's decoder, which the free
    /// functions use, kept the copy of a 16 MB value, and the values of the
    /// longest path it had written as WKB, for the life of the thread.
    ///
    /// A buffer holds the input's bits, a path's values or a geometry's WKB:
    /// at most 1 KiB for a byte of input (32 positions of 4 doubles). So only
    /// an input of more than `KEEP / 1024` bytes can grow one past `KEEP`,
    /// and only one of those is checked. Checked after every call, Points
    /// took 1.1 times as long to decode.
    #[inline(always)]
    fn then_let_go<R>(&mut self, len: usize, f: impl FnOnce(&mut Self) -> R) -> R {
        if len > KEEP / 1024 {
            self.then_let_go_cold(f)
        } else {
            f(self)
        }
    }

    #[cold]
    #[inline(never)]
    fn then_let_go_cold<R>(&mut self, f: impl FnOnce(&mut Self) -> R) -> R {
        let r = f(self);
        if self.buf.capacity() > KEEP {
            self.buf = Vec::new();
        }
        if self.tmp.capacity() > KEEP / 8 {
            self.tmp = Vec::new();
        }
        if self.scratch.capacity() > KEEP {
            self.scratch = Vec::new();
        }
        r
    }

    /// The canonical string for what `s` decodes to: what the canonical
    /// encoder ([`Favor::Size`]) writes for it (SPEC.md section 16.5).
    ///
    /// With `to` it's exactly that encoder's string at those settings, and
    /// nothing but the geometry is taken from `s`: at a target your
    /// application fixes, one geometry has one string, whatever settings
    /// and coding choices it arrived with. The favor of `to` must be
    /// [`Favor::Default`] or [`Favor::Size`]; it's judged, with the
    /// precisions, before the string is read.
    ///
    /// Without `to` it's at the string's own precisions and with its own
    /// kind of check, so `s` is canonical when this gives `s` back. Those
    /// settings are the sender's, though: one Point has a canonical string at
    /// each of the 16 precisions and with each kind of check.
    pub fn canonical(&mut self, s: &str, to: Option<&Options>) -> Result<String, Error> {
        let (g, o) = self.canonical_of::<false>(s.as_bytes(), to)?;
        with_encoder(|e| e.encode(&g, &o))
    }

    /// The canonical value for what the binary value `b` decodes to (SPEC.md
    /// section 23.5): [`Decoder::canonical`] for values. Without `to` it's
    /// at the value's own precisions and with its own kind of check, so `b`
    /// is canonical when this gives `b` back.
    pub fn canonical_value(&mut self, b: &[u8], to: Option<&Options>) -> Result<Vec<u8>, Error> {
        let (g, o) = self.canonical_of::<true>(b, to)?;
        with_encoder(|e| e.encode_value(&g, &o))
    }

    /// What `s` decodes to and the options of the canonical encoder for it.
    fn canonical_of<const BIN: bool>(&mut self, s: &[u8], to: Option<&Options>) -> Result<(Geometry, Options), Error> {
        if let Some(t) = to {
            if t.favor == Favor::Speed {
                return Err(Error::InvalidOption);
            }
            encode::Opts::from(t)?;
        }
        let (g, h) = self.then_let_go(s.len(), |d| {
            decode::decode_with_header::<BIN>(s, &mut d.buf, &d.options)
        })?;
        let o = match to {
            Some(t) => Options {
                favor: Favor::Size,
                ..*t
            },
            None => Options {
                precision: h.prec,
                z_precision: h.zp,
                m_precision: h.mp,
                checksum: h.check,
                favor: Favor::Size,
            },
        };
        Ok((g, o))
    }

    /// Decodes a geometry and appends it to `out`, whose type and dimension
    /// it must have. A Point goes into a MultiPoint array, a LineString into
    /// a MultiLineString one and a Polygon into a MultiPolygon one. A
    /// geometry with no positions goes into an array of any dimension: its
    /// header says 2D whatever column it was encoded from. Other mismatches
    /// are refused with [`Error::WrongType`] or [`Error::DimensionMismatch`].
    /// On error, `out` is left as it was.
    pub fn decode_ragged_push(&mut self, s: &str, out: &mut RaggedArray) -> Result<(), Error> {
        self.ragged_push_or_undo::<false>(s.as_bytes(), out)
    }

    /// Like [`Decoder::decode_ragged_push`], for a binary value.
    pub fn decode_ragged_value_push(&mut self, b: &[u8], out: &mut RaggedArray) -> Result<(), Error> {
        self.ragged_push_or_undo::<true>(b, out)
    }

    fn ragged_push_or_undo<const BIN: bool>(&mut self, s: &[u8], out: &mut RaggedArray) -> Result<(), Error> {
        let mut lens = [0usize; 3];
        for (l, o) in lens.iter_mut().zip(&out.offsets) {
            *l = o.len();
        }
        let coords = out.coords.len();
        let r = self.then_let_go(s.len(), |d| d.ragged_push::<BIN>(s, out));
        if r.is_err() {
            out.coords.truncate(coords);
            for (o, &l) in out.offsets.iter_mut().zip(&lens) {
                o.truncate(l);
            }
        }
        r
    }

    fn ragged_push<const BIN: bool>(&mut self, s: &[u8], out: &mut RaggedArray) -> Result<(), Error> {
        use GeometryType as T;
        let levels = ragged::offset_levels(out.geometry_type).ok_or(Error::InvalidOffsets)?;
        if out.offsets.len() != levels || out.offsets.iter().any(Vec::is_empty) {
            return Err(Error::InvalidOffsets);
        }
        let (mut d, h) = decode::start::<BIN>(s, &mut self.buf, false, false, &self.options)?;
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
        d.begin()?;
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
                d.mode_used(mode, 0)?;
                offsets[0].push(pos(coords));
            }
            (T::MultiLineString, T::LineString) => {
                let mode = d.mode()?;
                d.path(mode, decode::Kind::Line, coords)?;
                d.mode_used(mode, 0)?;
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
                d.mode_used(mode, 0)?;
                push_len(offsets, 1);
            }
            (T::Polygon, _) | (T::MultiPolygon, T::Polygon) => {
                let mode = d.mode()?;
                d.ragged_rings(mode, dims, coords, &mut offsets[0])?;
                d.mode_used(mode, 0)?;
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
                d.mode_used(mode, 0)?;
                push_len(offsets, 2);
            }
            (T::GeometryCollection, _) => return Err(Error::InvalidOffsets),
        }
        d.finish()
    }
}

/// maxLength comes first of all (SPEC.md section 14). A function that
/// reserves room from its input's length judges the length before it, so
/// that an input over the limit costs nothing.
fn within_length(len: usize, options: &DecodeOptions) -> Result<(), Error> {
    if options.max_length.is_some_and(|m| len > m) {
        return Err(Error::LimitExceeded);
    }
    Ok(())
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

/// The thread's decoder, with `options` for this call only.
fn with_decoder<R>(options: &DecodeOptions, f: impl FnOnce(&mut Decoder) -> R) -> R {
    DECODER.with(|d| match d.try_borrow_mut() {
        Ok(mut d) => {
            d.options = *options;
            f(&mut d)
        }
        Err(_) => f(&mut Decoder::with_options(*options)),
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

/// Decodes a geometry with the default [`DecodeOptions`]. Strict: a string
/// that isn't valid is refused with the [`Error`] of SPEC.md section 14 that
/// every implementation gives.
pub fn decode(s: &str) -> Result<Geometry, Error> {
    decode_with(s, &DecodeOptions::new())
}

/// Decodes a geometry with these options.
pub fn decode_with(s: &str, options: &DecodeOptions) -> Result<Geometry, Error> {
    with_decoder(options, |d| d.decode(s))
}

/// Encodes WKB or EWKB, in either byte order, with or without an SRID:
/// the string [`encode`] writes for what [`wkb::read`] gives, without the
/// [`Geometry`] in between. What a string can't hold is refused, and the
/// encoder's refusals come as [`wkb::WkbErrorKind::Encode`].
///
/// ```
/// use geotini::{decode_wkb, encode_wkb, DecodeOptions, Options};
///
/// let wkb = decode_wkb("DZqSC6hPP", &DecodeOptions::new()).unwrap();
/// assert_eq!(wkb.len(), 21);
/// assert_eq!(encode_wkb(&wkb, &Options::default()).unwrap(), "DZqSC6hPP");
/// ```
pub fn encode_wkb(wkb: &[u8], options: &Options) -> Result<String, wkb::WkbError> {
    encode_wkb_with(wkb, &wkb::ReadOptions::new(), options)
}

/// Like [`encode_wkb`], with these read options: [`wkb::ReadOptions::drop_m`]
/// drops M values.
pub fn encode_wkb_with(wkb: &[u8], read: &wkb::ReadOptions, options: &Options) -> Result<String, wkb::WkbError> {
    let mut s = String::new();
    with_encoder(|e| e.encode_wkb_into(wkb, read, options, &mut s))?;
    Ok(s)
}

/// Decodes a string to little-endian ISO WKB, with these decoder options.
/// See [`Decoder::decode_wkb_into`].
pub fn decode_wkb(s: &str, options: &DecodeOptions) -> Result<Vec<u8>, Error> {
    decode_wkb_with(s, options, &wkb::WriteOptions::iso())
}

/// Like [`decode_wkb`], writing the WKB `write` asks for: big-endian, or
/// EWKB with an SRID.
pub fn decode_wkb_with(s: &str, options: &DecodeOptions, write: &wkb::WriteOptions) -> Result<Vec<u8>, Error> {
    within_length(s.len(), options)?;
    let mut out = Vec::with_capacity(s.len() * 6 + 16);
    with_decoder(options, |d| d.decode_wkb_into(s, write, &mut out))?;
    Ok(out)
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
    decode_line_with(s, &DecodeOptions::new())
}

/// Like [`decode_line`], with these options. A line counts against
/// `max_positions` like the LineString it is: its positions plus 2.
pub fn decode_line_with(s: &str, options: &DecodeOptions) -> Result<Vec<[f64; 2]>, Error> {
    let mut flat = Vec::new();
    let (_, dim) = with_decoder(options, |d| d.decode_line_into(s, &mut flat))?;
    if dim != Dim::Xy {
        return Err(Error::DimensionMismatch);
    }
    Ok(flat.chunks_exact(2).map(|p| [p[0], p[1]]).collect())
}

/// The canonical string for what `s` decodes to, at its own precisions and
/// with its own kind of check. See [`Decoder::canonical`].
pub fn canonical(s: &str) -> Result<String, Error> {
    canonical_with(s, &DecodeOptions::new(), None)
}

/// The canonical string for what `s` decodes with `options` to, at the
/// settings of `to` or, without it, at the string's own. See
/// [`Decoder::canonical`].
pub fn canonical_with(s: &str, options: &DecodeOptions, to: Option<&Options>) -> Result<String, Error> {
    with_decoder(options, |d| d.canonical(s, to))
}

// ---------------------------------------------------------------- the binary form

/// Encodes a geometry as a binary value (SPEC.md section 23): the bits
/// [`encode`] writes as a string, 8 to a byte, about three quarters of the
/// string's length. With a check, it's the value's own (4 bytes for
/// [`Checksum::Full`], 2 for [`Checksum::Short`]).
///
/// ```
/// use geotini::{decode_value, encode_value, from_value, DecodeOptions, Geometry, Options, Position};
///
/// let point = Geometry::Point(Some(Position::xy(13.40495, 52.52001)));
/// let b = encode_value(&point, &Options::default()).unwrap();
/// assert_eq!(b, [0x0d, 0x9a, 0x92, 0x0b, 0xa8, 0x4f, 0x3c]);
/// assert_eq!(decode_value(&b).unwrap(), point);
/// assert_eq!(from_value(&b, &DecodeOptions::new()).unwrap(), "DZqSC6hPP");
/// ```
pub fn encode_value(geometry: &Geometry, options: &Options) -> Result<Vec<u8>, Error> {
    with_encoder(|e| e.encode_value(geometry, options))
}

/// Like [`encode_value`], appending to `out`.
pub fn encode_value_into(geometry: &Geometry, options: &Options, out: &mut Vec<u8>) -> Result<(), Error> {
    with_encoder(|e| e.encode_value_into(geometry, options, out))
}

/// Encodes `[lat, lng]` points as a LineString, as a binary value.
pub fn encode_line_value(points: &[[f64; 2]], options: &Options) -> Result<Vec<u8>, Error> {
    let mut b = Vec::new();
    with_encoder(|e| e.encode_line_value_into(points.as_flattened(), Dim::Xy, options, &mut b))?;
    Ok(b)
}

/// Encodes WKB or EWKB as a binary value: [`encode_wkb`] for values.
pub fn encode_wkb_value(wkb: &[u8], options: &Options) -> Result<Vec<u8>, wkb::WkbError> {
    let mut b = Vec::new();
    with_encoder(|e| e.encode_wkb_value_into(wkb, &wkb::ReadOptions::new(), options, &mut b))?;
    Ok(b)
}

/// Decodes a binary value with the default [`DecodeOptions`]. See
/// [`Decoder::decode_value`].
pub fn decode_value(b: &[u8]) -> Result<Geometry, Error> {
    decode_value_with(b, &DecodeOptions::new())
}

/// Decodes a binary value with these options. `max_length` counts bytes.
pub fn decode_value_with(b: &[u8], options: &DecodeOptions) -> Result<Geometry, Error> {
    with_decoder(options, |d| d.decode_value(b))
}

/// Decodes a binary value that holds a LineString to `[lat, lng]` points,
/// like [`decode_line`].
pub fn decode_line_value(b: &[u8]) -> Result<Vec<[f64; 2]>, Error> {
    decode_line_value_with(b, &DecodeOptions::new())
}

/// Like [`decode_line_value`], with these options.
pub fn decode_line_value_with(b: &[u8], options: &DecodeOptions) -> Result<Vec<[f64; 2]>, Error> {
    let mut flat = Vec::new();
    let (_, dim) = with_decoder(options, |d| d.decode_line_value_into(b, &mut flat))?;
    if dim != Dim::Xy {
        return Err(Error::DimensionMismatch);
    }
    Ok(flat.chunks_exact(2).map(|p| [p[0], p[1]]).collect())
}

/// Decodes a binary value to little-endian ISO WKB: [`decode_wkb`] for
/// values.
pub fn decode_wkb_value(b: &[u8], options: &DecodeOptions) -> Result<Vec<u8>, Error> {
    within_length(b.len(), options)?;
    let mut out = Vec::with_capacity(b.len() * 8 + 16);
    with_decoder(options, |d| {
        d.decode_wkb_value_into(b, &wkb::WriteOptions::iso(), &mut out)
    })?;
    Ok(out)
}

/// The canonical value for what a binary value decodes to, at its own
/// precisions and with its own kind of check. See
/// [`Decoder::canonical_value`].
pub fn canonical_value(b: &[u8]) -> Result<Vec<u8>, Error> {
    canonical_value_with(b, &DecodeOptions::new(), None)
}

/// The canonical value for what `b` decodes to with `options`, at the
/// settings of `to` or, without it, at the value's own.
pub fn canonical_value_with(b: &[u8], options: &DecodeOptions, to: Option<&Options>) -> Result<Vec<u8>, Error> {
    with_decoder(options, |d| d.canonical_value(b, to))
}

/// The binary value of a string (SPEC.md section 23.6). The string is
/// decoded first, with `options`, and one that's refused is refused here
/// with the same code. See [`Decoder::to_value_into`].
///
/// ```
/// use geotini::{from_value, to_value, DecodeOptions};
///
/// let o = DecodeOptions::new();
/// let b = to_value("4MFgMjBBSydNAh6svhg", &o).unwrap();
/// assert_eq!(b.len(), 14); // 10 bytes and the full check in 4
/// assert_eq!(from_value(&b, &o).unwrap(), "4MFgMjBBSydNAh6svhg");
/// ```
pub fn to_value(s: &str, options: &DecodeOptions) -> Result<Vec<u8>, Error> {
    let mut b = Vec::new();
    with_decoder(options, |d| d.to_value_into(s, &mut b))?;
    Ok(b)
}

/// The string of a binary value (SPEC.md section 23.6). The value is
/// decoded first, with `options`, and one that's refused is refused here
/// with the same code. See [`Decoder::from_value_into`].
pub fn from_value(b: &[u8], options: &DecodeOptions) -> Result<String, Error> {
    let mut s = String::new();
    with_decoder(options, |d| d.from_value_into(b, &mut s))?;
    Ok(s)
}

/// Encodes every geometry of a ragged array as binary values. Returns the
/// values one after the other and the end of each, as byte offsets.
pub fn encode_ragged_value(array: &RaggedRef<'_>, options: &Options) -> Result<(Vec<u8>, Vec<usize>), BatchError> {
    let (mut data, mut ends) = (Vec::new(), Vec::new());
    with_encoder(|e| e.encode_ragged_value_into(array, options, &mut data, &mut ends))?;
    Ok((data, ends))
}

/// Decodes many binary values into one ragged array, like
/// [`decode_ragged_with`].
pub fn decode_ragged_value<B: AsRef<[u8]>>(
    values: &[B],
    geometry_type: GeometryType,
    dim: Dim,
    options: &DecodeOptions,
) -> Result<RaggedArray, BatchError> {
    let mut out = RaggedArray::new(geometry_type, dim).map_err(|error| BatchError { index: 0, error })?;
    with_decoder(options, |d| {
        for (index, b) in values.iter().enumerate() {
            d.decode_ragged_value_push(b.as_ref(), &mut out)
                .map_err(|error| BatchError { index, error })?;
        }
        Ok(out)
    })
}

/// Encodes every geometry of a ragged array. Returns the strings
/// concatenated and the end of each, as byte offsets.
pub fn encode_ragged(array: &RaggedRef<'_>, options: &Options) -> Result<(String, Vec<usize>), BatchError> {
    let (mut text, mut ends) = (String::new(), Vec::new());
    with_encoder(|e| e.encode_ragged_into(array, options, &mut text, &mut ends))?;
    Ok((text, ends))
}

/// Decodes many strings into one ragged array of `geometry_type` and `dim`,
/// with the default [`DecodeOptions`]. [`Decoder::peek`] tells the type and
/// dimension of a string without decoding it.
pub fn decode_ragged<S: AsRef<str>>(
    strings: &[S],
    geometry_type: GeometryType,
    dim: Dim,
) -> Result<RaggedArray, BatchError> {
    decode_ragged_with(strings, geometry_type, dim, &DecodeOptions::new())
}

/// Like [`decode_ragged`], with these options for each string.
pub fn decode_ragged_with<S: AsRef<str>>(
    strings: &[S],
    geometry_type: GeometryType,
    dim: Dim,
    options: &DecodeOptions,
) -> Result<RaggedArray, BatchError> {
    let mut out = RaggedArray::new(geometry_type, dim).map_err(|error| BatchError { index: 0, error })?;
    with_decoder(options, |d| {
        for (index, s) in strings.iter().enumerate() {
            d.decode_ragged_push(s.as_ref(), &mut out)
                .map_err(|error| BatchError { index, error })?;
        }
        Ok(out)
    })
}
