//! Well-known binary (WKB) in and out.
//!
//! The reader takes ISO WKB and PostGIS EWKB in either byte order, with or
//! without an SRID, and Z and M in each of their spellings: ISO's type
//! number plus 1000, 2000 or 3000, and EWKB's high bits. It skips the SRID.
//! The writer writes ISO WKB or EWKB, little- or big-endian.
//!
//! The reader refuses what a geotini string can't hold, with codes the
//! database extensions share ([`WkbError::code`]): curves, surfaces,
//! triangles and TINs, M without Z, an empty point inside a MultiPoint,
//! positions with different dimensions in one geometry, and collections
//! nested more than 32 deep. It never panics and never allocates from a
//! count before checking that the bytes left can hold that many items.
//!
//! [`encode_wkb`](crate::encode_wkb) and [`decode_wkb`](crate::decode_wkb)
//! go between WKB and geotini strings without a [`Geometry`] in between:
//! the reader fills flat buffers the encoder reads from, and the decoder
//! writes WKB as it reads the string.

use crate::geometry::{Coords, Dim, Geometry, GeometryType, Position};
use crate::source::{Seq, Source};
use crate::Error;
use core::fmt;

const EWKB_Z: u32 = 0x8000_0000;
const EWKB_M: u32 = 0x4000_0000;
const EWKB_SRID: u32 = 0x2000_0000;

/// How deep collections nest, as in the format (SPEC.md section 15).
const MAX_DEPTH: usize = 32;

/// A node with no positions: the empty point.
const NONE: usize = usize::MAX;

// ---------------------------------------------------------------- options

/// The byte order the writer uses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum ByteOrder {
    /// Little-endian (NDR), what GDAL, GEOS, GeoPackage and DuckDB write.
    #[default]
    Little,
    /// Big-endian (XDR), what PostGIS's `ST_AsEWKB(g, 'XDR')` writes.
    Big,
}

/// Which WKB the writer writes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Flavor {
    /// ISO WKB: Z adds 1000 to the type number, Z and M 3000. It has no
    /// SRID.
    #[default]
    Iso,
    /// PostGIS EWKB: Z and M are the type number's high bits, and the
    /// outermost geometry carries the SRID when there is one.
    Ewkb {
        /// The SRID to write, `None` for none.
        srid: Option<i32>,
    },
}

/// How the writer writes WKB. The default is little-endian ISO WKB.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct WriteOptions {
    /// Little- or big-endian.
    pub byte_order: ByteOrder,
    /// ISO WKB or EWKB.
    pub flavor: Flavor,
}

impl WriteOptions {
    /// Little-endian ISO WKB, the default.
    pub const fn iso() -> Self {
        WriteOptions {
            byte_order: ByteOrder::Little,
            flavor: Flavor::Iso,
        }
    }
    /// Little-endian EWKB with this SRID, or none.
    pub const fn ewkb(srid: Option<i32>) -> Self {
        WriteOptions {
            byte_order: ByteOrder::Little,
            flavor: Flavor::Ewkb { srid },
        }
    }
    /// With another byte order.
    pub const fn with_byte_order(mut self, byte_order: ByteOrder) -> Self {
        self.byte_order = byte_order;
        self
    }
}

/// How the reader reads WKB. The default keeps M where a geotini string
/// can hold it, with Z, and refuses M without Z.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct ReadOptions {
    /// Drop every M value: XYZM becomes XYZ and XYM becomes XY, which
    /// a geotini string can hold.
    pub drop_m: bool,
}

impl ReadOptions {
    /// The defaults: M kept with Z, M without Z refused.
    pub const fn new() -> Self {
        ReadOptions { drop_m: false }
    }
    /// With M dropped, or kept.
    pub const fn with_drop_m(mut self, drop_m: bool) -> Self {
        self.drop_m = drop_m;
        self
    }
}

// ---------------------------------------------------------------- errors

/// What was wrong with some WKB, from [`WkbError::kind`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[non_exhaustive]
pub enum WkbErrorKind {
    /// The bytes end before the geometry does, or a count is larger than
    /// the bytes left can hold.
    Truncated,
    /// A byte order mark other than 0 or 1.
    ByteOrder(u8),
    /// Bytes left after the geometry.
    TrailingBytes,
    /// A part of a multi-geometry that isn't of its type, such as a
    /// LineString in a MultiPoint: the WKB type numbers wanted and found.
    PartType {
        /// The type number the multi-geometry's parts must have.
        expected: u32,
        /// The type number the part has, without Z and M.
        found: u32,
    },
    /// A type with no GeoJSON form: a curve, a surface, a triangle, a TIN,
    /// or a number that isn't a type. The type number as read, without
    /// EWKB's flags.
    UnsupportedType(u32),
    /// M without Z, which a geotini string can't hold. Read with
    /// [`ReadOptions::drop_m`] to drop the M values instead.
    Xym,
    /// An empty point inside a MultiPoint, which GeoJSON can't write.
    EmptyPointInMultiPoint,
    /// Positions with different dimensions in one geometry, or, when
    /// writing, positions that don't have the dimension asked for.
    DimensionMismatch,
    /// Collections nested more than 32 deep.
    TooDeep,
    /// A count above 2^32 - 1, which WKB can't write.
    TooLarge,
    /// The geotini encoder refused what the WKB holds, such as a coordinate
    /// that isn't finite.
    Encode(Error),
}

/// Why some WKB wasn't read or written: what was wrong, and the byte where
/// the reader found it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct WkbError {
    kind: WkbErrorKind,
    offset: usize,
}

impl WkbError {
    pub(crate) const fn new(kind: WkbErrorKind, offset: usize) -> Self {
        WkbError { kind, offset }
    }

    /// What was wrong.
    pub const fn kind(&self) -> WkbErrorKind {
        self.kind
    }

    /// Where in the bytes: the start of the geometry or count that was
    /// wrong, or of what was missing. 0 for errors that aren't about a
    /// place in the input.
    pub const fn offset(&self) -> usize {
        self.offset
    }

    /// The code the database extensions raise: `"INVALID_WKB"` for bytes
    /// that aren't WKB, `"UNSUPPORTED_GEOMETRY"` for WKB a geotini string
    /// can't hold, `"DIMENSION_MISMATCH"`, `"TOO_DEEP"`, and the encoder's
    /// own code ([`Error::code`]) for [`WkbErrorKind::Encode`].
    pub const fn code(&self) -> &'static str {
        match self.kind {
            WkbErrorKind::Truncated
            | WkbErrorKind::ByteOrder(_)
            | WkbErrorKind::TrailingBytes
            | WkbErrorKind::PartType { .. } => "INVALID_WKB",
            WkbErrorKind::UnsupportedType(_) | WkbErrorKind::Xym | WkbErrorKind::EmptyPointInMultiPoint => {
                "UNSUPPORTED_GEOMETRY"
            }
            WkbErrorKind::DimensionMismatch => "DIMENSION_MISMATCH",
            WkbErrorKind::TooDeep => "TOO_DEEP",
            WkbErrorKind::TooLarge => "COUNT_TOO_LARGE",
            WkbErrorKind::Encode(e) => e.code(),
        }
    }
}

impl From<Error> for WkbError {
    fn from(e: Error) -> Self {
        WkbError::new(WkbErrorKind::Encode(e), 0)
    }
}

/// The WKB name of a type number, for messages.
fn type_name(t: u32) -> &'static str {
    match t % 1000 {
        1 => "Point",
        2 => "LineString",
        3 => "Polygon",
        4 => "MultiPoint",
        5 => "MultiLineString",
        6 => "MultiPolygon",
        7 => "GeometryCollection",
        8 => "CircularString",
        9 => "CompoundCurve",
        10 => "CurvePolygon",
        11 => "MultiCurve",
        12 => "MultiSurface",
        13 => "Curve",
        14 => "Surface",
        15 => "PolyhedralSurface",
        16 => "TIN",
        17 => "Triangle",
        _ => "unknown type",
    }
}

impl fmt::Display for WkbError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let at = self.offset;
        match self.kind {
            WkbErrorKind::Truncated => write!(f, "the WKB ends too early, at byte {at}")?,
            WkbErrorKind::ByteOrder(b) => write!(f, "byte order mark {b} at byte {at}, not 0 or 1")?,
            WkbErrorKind::TrailingBytes => write!(f, "bytes left after the geometry, from byte {at}")?,
            WkbErrorKind::PartType { expected, found } => write!(
                f,
                "a {} in a Multi{} at byte {at}",
                type_name(found),
                type_name(expected)
            )?,
            WkbErrorKind::UnsupportedType(t) => {
                write!(f, "type {t} ({}) at byte {at} has no GeoJSON form", type_name(t))?
            }
            WkbErrorKind::Xym => write!(f, "M without Z at byte {at}, which a geotini string can't hold")?,
            WkbErrorKind::EmptyPointInMultiPoint => write!(f, "an empty point in a MultiPoint at byte {at}")?,
            WkbErrorKind::DimensionMismatch => write!(f, "positions with different dimensions, at byte {at}")?,
            WkbErrorKind::TooDeep => write!(f, "collections nested more than 32 deep, at byte {at}")?,
            WkbErrorKind::TooLarge => write!(f, "a count above 2^32 - 1")?,
            WkbErrorKind::Encode(e) => return write!(f, "{e}"),
        }
        write!(f, " ({})", self.code())
    }
}

impl std::error::Error for WkbError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match &self.kind {
            WkbErrorKind::Encode(e) => Some(e),
            _ => None,
        }
    }
}

// ---------------------------------------------------------------- reading

/// One geometry of a [`Flat`].
#[derive(Debug, Clone, Copy)]
struct Node {
    ty: GeometryType,
    /// Point, LineString, MultiPoint: the sequence (`NONE` for the empty
    /// point). Polygon, MultiLineString: the sequences `a..b`.
    /// MultiPolygon: the polygons `a..b`. GeometryCollection: the members
    /// `a..b` in `kids`.
    a: usize,
    b: usize,
}

/// A geometry read from WKB into flat buffers that keep their memory
/// between geometries: every value in one vector, and ranges into it. The
/// encoder reads it through [`Source`].
#[derive(Debug, Default)]
pub(crate) struct Flat {
    values: Vec<f64>,
    /// Values per position of every sequence with positions.
    dim: usize,
    /// Value ranges.
    seqs: Vec<[usize; 2]>,
    /// Sequence ranges: the rings of each polygon of a MultiPolygon.
    polys: Vec<[usize; 2]>,
    /// The members of collections, as nodes.
    kids: Vec<usize>,
    nodes: Vec<Node>,
    root: usize,
}

/// A geometry's header.
#[derive(Clone, Copy)]
struct Head {
    /// The type number without Z and M: 1 to 7 for the GeoJSON types.
    ty: u32,
    /// The type number as written, without EWKB's flags, for errors.
    raw: u32,
    /// Where the header starts.
    at: usize,
    /// Values per position in the WKB.
    d: usize,
    /// Values per position kept: `d`, or without M when it's dropped.
    keep: usize,
    /// The dimension, as Z | M << 1.
    kind: u8,
}

struct Reader<'a, 'f> {
    b: &'a [u8],
    p: usize,
    le: bool,
    drop_m: bool,
    /// The dimension of the positions read so far, as Z | M << 1.
    kind: Option<u8>,
    f: &'f mut Flat,
}

impl<'a> Reader<'a, '_> {
    #[cold]
    fn err(&self, kind: WkbErrorKind, at: usize) -> WkbError {
        WkbError::new(kind, at)
    }

    #[inline]
    fn bytes(&mut self, n: usize) -> Result<&'a [u8], WkbError> {
        let b = self.b;
        match self.p.checked_add(n).and_then(|end| b.get(self.p..end)) {
            Some(s) => {
                self.p += n;
                Ok(s)
            }
            None => Err(self.err(WkbErrorKind::Truncated, self.p)),
        }
    }

    #[inline]
    fn u32(&mut self) -> Result<u32, WkbError> {
        let le = self.le;
        let s = self.bytes(4)?;
        let a = [s[0], s[1], s[2], s[3]];
        Ok(if le {
            u32::from_le_bytes(a)
        } else {
            u32::from_be_bytes(a)
        })
    }

    /// A count of items of at least `each` bytes, checked against what's
    /// left before anything is allocated for it.
    #[inline]
    fn count(&mut self, each: usize) -> Result<usize, WkbError> {
        let at = self.p;
        let n = self.u32()? as usize;
        if n.saturating_mul(each) > self.b.len() - self.p {
            return Err(self.err(WkbErrorKind::Truncated, at));
        }
        Ok(n)
    }

    /// Byte order, type and dimension of the next geometry; an SRID is
    /// skipped.
    fn header(&mut self) -> Result<Head, WkbError> {
        let at = self.p;
        self.le = match self.bytes(1)?[0] {
            0 => false,
            1 => true,
            b => return Err(self.err(WkbErrorKind::ByteOrder(b), at)),
        };
        let t = self.u32()?;
        let (mut z, mut m) = (t & EWKB_Z != 0, t & EWKB_M != 0);
        let raw = t & 0x0fff_ffff;
        if t & EWKB_SRID != 0 {
            self.bytes(4)?;
        }
        // ISO WKB: 1001 is a Point Z, 2001 a Point M, 3001 a Point ZM.
        match raw / 1000 {
            0 => {}
            1 => z = true,
            2 => m = true,
            3 => (z, m) = (true, true),
            _ => return Err(self.err(WkbErrorKind::UnsupportedType(raw), at)),
        }
        // The format has no M without Z.
        if m && !z && !self.drop_m {
            return Err(self.err(WkbErrorKind::Xym, at));
        }
        let d = 2 + z as usize + m as usize;
        Ok(Head {
            ty: raw % 1000,
            raw,
            at,
            d,
            keep: if self.drop_m { 2 + z as usize } else { d },
            kind: z as u8 | (m as u8) << 1,
        })
    }

    /// A member of a multi-geometry, which must be of type `want`.
    fn member(&mut self, want: u32) -> Result<Head, WkbError> {
        let h = self.header()?;
        if h.ty != want {
            return Err(self.err(
                WkbErrorKind::PartType {
                    expected: want,
                    found: h.ty,
                },
                h.at,
            ));
        }
        Ok(h)
    }

    /// Positions of dimension `h.kind` follow: the same as every other
    /// position of the geometry.
    #[inline]
    fn same_dim(&mut self, h: &Head) -> Result<(), WkbError> {
        match self.kind {
            Some(k) if k != h.kind => Err(self.err(WkbErrorKind::DimensionMismatch, h.at)),
            Some(_) => Ok(()),
            None => {
                self.kind = Some(h.kind);
                self.f.dim = h.keep;
                Ok(())
            }
        }
    }

    /// `n` positions of `h.d` values, the first `h.keep` of each appended.
    fn values(&mut self, n: usize, h: &Head) -> Result<(), WkbError> {
        let s = self.bytes(n.saturating_mul(8 * h.d))?;
        let v = &mut self.f.values;
        v.reserve(n * h.keep);
        let le = self.le;
        let get = |c: &[u8]| {
            let a = [c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]];
            if le {
                f64::from_le_bytes(a)
            } else {
                f64::from_be_bytes(a)
            }
        };
        if h.keep == h.d {
            v.extend(s.chunks_exact(8).map(get));
        } else {
            for p in s.chunks_exact(8 * h.d) {
                v.extend(p[..8 * h.keep].chunks_exact(8).map(get));
            }
        }
        Ok(())
    }

    fn push_seq(&mut self, start: usize) -> usize {
        let end = self.f.values.len();
        self.f.seqs.push([start, end]);
        self.f.seqs.len() - 1
    }

    /// A count of positions and the positions: a new sequence.
    fn seq(&mut self, h: &Head) -> Result<usize, WkbError> {
        let n = self.count(8 * h.d)?;
        if n > 0 {
            self.same_dim(h)?;
        }
        let start = self.f.values.len();
        self.values(n, h)?;
        Ok(self.push_seq(start))
    }

    /// A count of rings and the rings: sequences `a..b`.
    fn rings(&mut self, h: &Head) -> Result<[usize; 2], WkbError> {
        let n = self.count(4)?;
        let a = self.f.seqs.len();
        for _ in 0..n {
            self.seq(h)?;
        }
        Ok([a, self.f.seqs.len()])
    }

    /// A Point's values: false for the empty point, all NaN, which leaves
    /// nothing behind.
    fn point(&mut self, h: &Head) -> Result<bool, WkbError> {
        let start = self.f.values.len();
        let s = self.bytes(8 * h.d)?;
        let le = self.le;
        let nan = s.chunks_exact(8).all(|c| {
            let a = [c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]];
            let x = if le {
                f64::from_le_bytes(a)
            } else {
                f64::from_be_bytes(a)
            };
            x.is_nan()
        });
        if nan {
            return Ok(false);
        }
        self.same_dim(h)?;
        self.p -= 8 * h.d;
        self.values(1, h)?;
        debug_assert_eq!(self.f.values.len(), start + h.keep);
        Ok(true)
    }

    fn node(&mut self, ty: GeometryType, a: usize, b: usize) -> usize {
        self.f.nodes.push(Node { ty, a, b });
        self.f.nodes.len() - 1
    }

    fn geometry(&mut self, depth: usize) -> Result<usize, WkbError> {
        let h = self.header()?;
        Ok(match h.ty {
            1 => {
                let start = self.f.values.len();
                let a = if self.point(&h)? { self.push_seq(start) } else { NONE };
                self.node(GeometryType::Point, a, 0)
            }
            2 => {
                let a = self.seq(&h)?;
                self.node(GeometryType::LineString, a, 0)
            }
            3 => {
                let [a, b] = self.rings(&h)?;
                self.node(GeometryType::Polygon, a, b)
            }
            4 => {
                let n = self.count(5 + 16)?;
                let start = self.f.values.len();
                let mut kind = None;
                for _ in 0..n {
                    let m = self.member(1)?;
                    if kind.is_some_and(|k| k != m.kind) {
                        return Err(self.err(WkbErrorKind::DimensionMismatch, m.at));
                    }
                    kind = Some(m.kind);
                    // MULTIPOINT(EMPTY, ...) has no GeoJSON form.
                    if !self.point(&m)? {
                        return Err(self.err(WkbErrorKind::EmptyPointInMultiPoint, m.at));
                    }
                }
                let a = self.push_seq(start);
                self.node(GeometryType::MultiPoint, a, 0)
            }
            5 => {
                let n = self.count(9)?;
                let a = self.f.seqs.len();
                for _ in 0..n {
                    let m = self.member(2)?;
                    self.seq(&m)?;
                }
                let b = self.f.seqs.len();
                self.node(GeometryType::MultiLineString, a, b)
            }
            6 => {
                let n = self.count(9)?;
                let a = self.f.polys.len();
                for _ in 0..n {
                    let m = self.member(3)?;
                    let r = self.rings(&m)?;
                    self.f.polys.push(r);
                }
                let b = self.f.polys.len();
                self.node(GeometryType::MultiPolygon, a, b)
            }
            7 => {
                if depth >= MAX_DEPTH {
                    return Err(self.err(WkbErrorKind::TooDeep, h.at));
                }
                let n = self.count(9)?;
                let me = self.node(GeometryType::GeometryCollection, 0, 0);
                // The members' own members come between them, so they're
                // gathered here and placed together after.
                let mut kids = Vec::new();
                for _ in 0..n {
                    kids.push(self.geometry(depth + 1)?);
                }
                let a = self.f.kids.len();
                self.f.kids.extend_from_slice(&kids);
                self.f.nodes[me].a = a;
                self.f.nodes[me].b = self.f.kids.len();
                me
            }
            // Curves, surfaces, TINs and triangles have no GeoJSON form.
            _ => return Err(self.err(WkbErrorKind::UnsupportedType(h.raw), h.at)),
        })
    }
}

impl Flat {
    /// Reads `b` into this, replacing what it held. Every byte must be
    /// used.
    pub(crate) fn read(&mut self, b: &[u8], o: &ReadOptions) -> Result<(), WkbError> {
        self.values.clear();
        self.seqs.clear();
        self.polys.clear();
        self.kids.clear();
        self.nodes.clear();
        self.dim = 2;
        let mut r = Reader {
            b,
            p: 0,
            le: false,
            drop_m: o.drop_m,
            kind: None,
            f: self,
        };
        let root = r.geometry(0)?;
        if r.p != b.len() {
            return Err(WkbError::new(WkbErrorKind::TrailingBytes, r.p));
        }
        self.root = root;
        Ok(())
    }

    /// The geometry read last.
    pub(crate) fn root(&self) -> FlatRef<'_> {
        FlatRef { f: self, i: self.root }
    }

    fn seq(&self, i: usize) -> Seq<'_> {
        match self.seqs.get(i) {
            Some(&[a, b]) if b > a => Seq {
                data: self.values.get(a..b).unwrap_or(&[]),
                dim: self.dim,
            },
            _ => Seq::EMPTY,
        }
    }

    fn coords(&self, i: usize) -> Coords {
        let s = self.seq(i);
        let dim = Dim::from_size(s.dim).unwrap_or(Dim::Xy);
        Coords::from_parts_unchecked(if s.data.is_empty() { Dim::Xy } else { dim }, s.data.to_vec())
    }

    fn geometry(&self, i: usize) -> Geometry {
        let Some(&Node { ty, a, b }) = self.nodes.get(i) else {
            return Geometry::Point(None);
        };
        let range = |a: usize, b: usize| a..b.max(a);
        match ty {
            GeometryType::Point if a == NONE => Geometry::Point(None),
            GeometryType::Point => Geometry::Point(Position::from_slice(self.seq(a).data)),
            GeometryType::LineString => Geometry::LineString(self.coords(a)),
            GeometryType::MultiPoint => Geometry::MultiPoint(self.coords(a)),
            GeometryType::Polygon => Geometry::Polygon(range(a, b).map(|s| self.coords(s)).collect()),
            GeometryType::MultiLineString => Geometry::MultiLineString(range(a, b).map(|s| self.coords(s)).collect()),
            GeometryType::MultiPolygon => Geometry::MultiPolygon(
                self.polys
                    .get(range(a, b))
                    .unwrap_or(&[])
                    .iter()
                    .map(|&[r0, r1]| range(r0, r1).map(|s| self.coords(s)).collect())
                    .collect(),
            ),
            GeometryType::GeometryCollection => Geometry::GeometryCollection(
                self.kids
                    .get(range(a, b))
                    .unwrap_or(&[])
                    .iter()
                    .map(|&k| self.geometry(k))
                    .collect(),
            ),
        }
    }
}

/// One geometry of a [`Flat`], for the encoder.
#[derive(Clone, Copy)]
pub(crate) struct FlatRef<'a> {
    f: &'a Flat,
    i: usize,
}

impl FlatRef<'_> {
    fn node(&self) -> Node {
        self.f.nodes.get(self.i).copied().unwrap_or(Node {
            ty: GeometryType::Point,
            a: NONE,
            b: 0,
        })
    }
}

impl<'a> Source<'a> for FlatRef<'a> {
    fn ty(self) -> GeometryType {
        self.node().ty
    }
    fn point(self) -> Option<Seq<'a>> {
        let n = self.node();
        (n.ty == GeometryType::Point && n.a != NONE).then(|| self.f.seq(n.a))
    }
    fn seq(self) -> Seq<'a> {
        let n = self.node();
        match n.ty {
            GeometryType::LineString | GeometryType::MultiPoint => self.f.seq(n.a),
            _ => Seq::EMPTY,
        }
    }
    fn len(self) -> usize {
        let n = self.node();
        match n.ty {
            GeometryType::Polygon
            | GeometryType::MultiLineString
            | GeometryType::MultiPolygon
            | GeometryType::GeometryCollection => n.b.saturating_sub(n.a),
            _ => 0,
        }
    }
    fn part(self, i: usize) -> Seq<'a> {
        let n = self.node();
        match n.ty {
            GeometryType::Polygon | GeometryType::MultiLineString if i < n.b.saturating_sub(n.a) => self.f.seq(n.a + i),
            _ => Seq::EMPTY,
        }
    }
    fn rings(self, i: usize) -> usize {
        let n = self.node();
        match (n.ty, self.f.polys.get(n.a.wrapping_add(i))) {
            (GeometryType::MultiPolygon, Some(&[a, b])) if i < n.b.saturating_sub(n.a) => b.saturating_sub(a),
            _ => 0,
        }
    }
    fn ring(self, i: usize, r: usize) -> Seq<'a> {
        if r >= self.rings(i) {
            return Seq::EMPTY;
        }
        let n = self.node();
        match self.f.polys.get(n.a.wrapping_add(i)) {
            Some(&[a, _]) => self.f.seq(a + r),
            None => Seq::EMPTY,
        }
    }
    fn member(self, i: usize) -> Self {
        let n = self.node();
        match self.f.kids.get(n.a.wrapping_add(i)) {
            Some(&k) if n.ty == GeometryType::GeometryCollection && i < n.b.saturating_sub(n.a) => {
                FlatRef { f: self.f, i: k }
            }
            _ => self,
        }
    }
}

/// Reads ISO WKB or EWKB, in either byte order, to a [`Geometry`]. An SRID
/// is skipped. Every byte must be used.
///
/// ```
/// use geotini::{wkb, Geometry, Position};
///
/// // POINT Z (1 2 3), little-endian ISO WKB.
/// let mut b = vec![1, 0xe9, 3, 0, 0];
/// for x in [1.0f64, 2.0, 3.0] {
///     b.extend_from_slice(&x.to_le_bytes());
/// }
/// assert_eq!(wkb::read(&b).unwrap(), Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))));
/// ```
pub fn read(b: &[u8]) -> Result<Geometry, WkbError> {
    read_with(b, &ReadOptions::new())
}

/// Like [`read`], with these options.
pub fn read_with(b: &[u8], options: &ReadOptions) -> Result<Geometry, WkbError> {
    let mut f = Flat::default();
    f.read(b, options)?;
    Ok(f.geometry(f.root))
}

// ---------------------------------------------------------------- writing

/// Writes WKB headers, counts and values into a buffer.
pub(crate) struct Out<'o> {
    pub buf: &'o mut Vec<u8>,
    be: bool,
    srid: Option<i32>,
    ewkb: bool,
    /// What's added to each type number: ISO's 1000s, or EWKB's flags.
    add: u32,
    /// Values per position.
    d: usize,
}

impl<'o> Out<'o> {
    pub(crate) fn new(buf: &'o mut Vec<u8>, o: &WriteOptions) -> Self {
        let (ewkb, srid) = match o.flavor {
            Flavor::Iso => (false, None),
            Flavor::Ewkb { srid } => (true, srid),
        };
        Out {
            buf,
            be: o.byte_order == ByteOrder::Big,
            srid,
            ewkb,
            add: 0,
            d: 2,
        }
    }

    /// The dimension of every position from here on.
    pub(crate) fn set_dim(&mut self, dim: Dim) {
        self.d = dim.size();
        self.add = match (self.ewkb, dim) {
            (_, Dim::Xy) => 0,
            (false, Dim::Xyz) => 1000,
            (false, Dim::Xyzm) => 3000,
            (true, Dim::Xyz) => EWKB_Z,
            (true, Dim::Xyzm) => EWKB_Z | EWKB_M,
        };
    }

    #[inline]
    fn u32(&mut self, v: u32) {
        self.buf
            .extend_from_slice(&if self.be { v.to_be_bytes() } else { v.to_le_bytes() });
    }

    /// The header of a geometry of WKB type `ty`, 1 to 7; the outermost
    /// one carries EWKB's SRID.
    #[inline]
    pub(crate) fn head(&mut self, ty: u32, top: bool) {
        self.buf.push(if self.be { 0 } else { 1 });
        if !self.ewkb {
            self.u32(ty + self.add);
            return;
        }
        match self.srid {
            Some(srid) if top => {
                self.u32(ty | self.add | EWKB_SRID);
                self.u32(srid as u32);
            }
            _ => self.u32(ty | self.add),
        }
    }

    /// A count; false if WKB can't hold it.
    #[inline]
    pub(crate) fn count(&mut self, n: usize) -> bool {
        match u32::try_from(n) {
            Ok(n) => {
                self.u32(n);
                true
            }
            Err(_) => false,
        }
    }

    #[inline]
    pub(crate) fn values(&mut self, v: &[f64]) {
        self.buf.reserve(v.len() * 8);
        if self.be {
            for x in v {
                self.buf.extend_from_slice(&x.to_be_bytes());
            }
        } else {
            for x in v {
                self.buf.extend_from_slice(&x.to_le_bytes());
            }
        }
    }

    /// The empty point, all NaN, as GEOS, GDAL and PostGIS write it.
    pub(crate) fn empty_point(&mut self) {
        let d = self.d;
        self.values(&[f64::NAN; 4][..d]);
    }

    /// Values per position.
    pub(crate) fn dim(&self) -> usize {
        self.d
    }
}

fn put_seq(c: &Coords, w: &mut Out<'_>) -> Result<(), WkbErrorKind> {
    if !c.is_empty() && c.dim().size() != w.d {
        return Err(WkbErrorKind::DimensionMismatch);
    }
    if !w.count(c.len()) {
        return Err(WkbErrorKind::TooLarge);
    }
    w.values(c.as_flat());
    Ok(())
}

fn put_rings(v: &[Coords], w: &mut Out<'_>) -> Result<(), WkbErrorKind> {
    if !w.count(v.len()) {
        return Err(WkbErrorKind::TooLarge);
    }
    v.iter().try_for_each(|c| put_seq(c, w))
}

fn put(g: &Geometry, top: bool, depth: usize, w: &mut Out<'_>) -> Result<(), WkbErrorKind> {
    let count = |w: &mut Out<'_>, n: usize| {
        if w.count(n) {
            Ok(())
        } else {
            Err(WkbErrorKind::TooLarge)
        }
    };
    match g {
        Geometry::Point(p) => {
            w.head(1, top);
            match p {
                Some(p) if p.dim().size() != w.d => return Err(WkbErrorKind::DimensionMismatch),
                Some(p) => w.values(p.as_slice()),
                None => w.empty_point(),
            }
        }
        Geometry::LineString(c) => {
            w.head(2, top);
            put_seq(c, w)?;
        }
        Geometry::Polygon(v) => {
            w.head(3, top);
            put_rings(v, w)?;
        }
        Geometry::MultiPoint(c) => {
            w.head(4, top);
            if !c.is_empty() && c.dim().size() != w.d {
                return Err(WkbErrorKind::DimensionMismatch);
            }
            count(w, c.len())?;
            for p in c.iter() {
                w.head(1, false);
                w.values(p);
            }
        }
        Geometry::MultiLineString(v) => {
            w.head(5, top);
            count(w, v.len())?;
            for c in v {
                w.head(2, false);
                put_seq(c, w)?;
            }
        }
        Geometry::MultiPolygon(v) => {
            w.head(6, top);
            count(w, v.len())?;
            for p in v {
                w.head(3, false);
                put_rings(p, w)?;
            }
        }
        Geometry::GeometryCollection(v) => {
            if depth >= MAX_DEPTH {
                return Err(WkbErrorKind::TooDeep);
            }
            w.head(7, top);
            count(w, v.len())?;
            for m in v {
                put(m, false, depth + 1, w)?;
            }
        }
    }
    Ok(())
}

/// Writes a [`Geometry`] as WKB with `dim` values per position, appended
/// to `out`. An empty point is all NaN, as GEOS, GDAL and PostGIS write
/// it. A geometry with no positions can be written at any dimension;
/// positions of another dimension are refused with
/// [`WkbErrorKind::DimensionMismatch`]. On error, `out` is left as it was.
///
/// ```
/// use geotini::{wkb, Coords, Dim, Geometry};
///
/// let line = Geometry::LineString(Coords::from(vec![[1.0, 2.0], [3.0, 4.0]]));
/// let mut b = Vec::new();
/// wkb::write(&line, Dim::Xy, &wkb::WriteOptions::iso(), &mut b).unwrap();
/// assert_eq!(b.len(), 1 + 4 + 4 + 32);
/// assert_eq!(wkb::read(&b).unwrap(), line);
/// ```
pub fn write(g: &Geometry, dim: Dim, options: &WriteOptions, out: &mut Vec<u8>) -> Result<(), WkbError> {
    let start = out.len();
    let mut w = Out::new(out, options);
    w.set_dim(dim);
    put(g, true, 0, &mut w).map_err(|kind| {
        out.truncate(start);
        WkbError::new(kind, 0)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn le_point(t: u32, v: &[f64]) -> Vec<u8> {
        let mut b = vec![1u8];
        b.extend_from_slice(&t.to_le_bytes());
        for x in v {
            b.extend_from_slice(&x.to_le_bytes());
        }
        b
    }

    #[test]
    fn round_trip_iso_and_ewkb() {
        let g = Geometry::GeometryCollection(vec![
            Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))),
            Geometry::Point(None),
            Geometry::Polygon(vec![Coords::from(vec![
                [0.0, 0.0, 1.0],
                [1.0, 0.0, 1.0],
                [0.0, 1.0, 1.0],
                [0.0, 0.0, 1.0],
            ])]),
            Geometry::MultiPoint(Coords::from(vec![[5.0, 6.0, 7.0]])),
            Geometry::MultiPolygon(vec![vec![], vec![Coords::new(Dim::Xy)]]),
            Geometry::MultiLineString(vec![Coords::from(vec![[5.0, 6.0, 7.0], [8.0, 9.0, 10.0]])]),
        ]);
        for o in [
            WriteOptions::iso(),
            WriteOptions::iso().with_byte_order(ByteOrder::Big),
            WriteOptions::ewkb(Some(4326)),
            WriteOptions::ewkb(None).with_byte_order(ByteOrder::Big),
        ] {
            let mut b = Vec::new();
            write(&g, Dim::Xyz, &o, &mut b).unwrap();
            assert_eq!(read(&b).unwrap(), g, "{o:?}");
            b.push(0);
            assert_eq!(read(&b).unwrap_err().kind(), WkbErrorKind::TrailingBytes);
        }
    }

    #[test]
    fn ewkb_bytes() {
        // SELECT encode(ST_AsEWKB('SRID=4326;POINT(1 2)'::geometry, 'XDR'), 'hex')
        let mut b = Vec::new();
        let p = Geometry::Point(Some(Position::xy(1.0, 2.0)));
        write(
            &p,
            Dim::Xy,
            &WriteOptions::ewkb(Some(4326)).with_byte_order(ByteOrder::Big),
            &mut b,
        )
        .unwrap();
        let hex = "0020000001000010e63ff00000000000004000000000000000";
        let want: Vec<u8> = (0..hex.len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).unwrap())
            .collect();
        assert_eq!(b, want);
        // The SRID goes on the outermost geometry only.
        let mut b = Vec::new();
        let mp = Geometry::MultiPoint(Coords::from(vec![[1.0, 2.0, 3.0, 4.0]]));
        write(&mp, Dim::Xyzm, &WriteOptions::ewkb(Some(3857)), &mut b).unwrap();
        assert_eq!(&b[..5], &[1, 4, 0, 0, 0xe0]);
        assert_eq!(&b[13..18], &[1, 1, 0, 0, 0xc0]);
        assert_eq!(read(&b).unwrap(), mp);
    }

    #[test]
    fn dimension_spellings() {
        let xyz = Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0)));
        let xyzm = Geometry::Point(Some(Position::xyzm(1.0, 2.0, 3.0, 4.0)));
        assert_eq!(read(&le_point(1001, &[1.0, 2.0, 3.0])).unwrap(), xyz);
        assert_eq!(read(&le_point(0x8000_0001, &[1.0, 2.0, 3.0])).unwrap(), xyz);
        assert_eq!(read(&le_point(3001, &[1.0, 2.0, 3.0, 4.0])).unwrap(), xyzm);
        assert_eq!(read(&le_point(0xc000_0001, &[1.0, 2.0, 3.0, 4.0])).unwrap(), xyzm);
        // M without Z: refused, or read without M.
        let xym = le_point(2001, &[1.0, 2.0, 4.0]);
        assert_eq!(read(&xym).unwrap_err().code(), "UNSUPPORTED_GEOMETRY");
        assert_eq!(
            read(&le_point(0x4000_0001, &[1.0, 2.0, 4.0])).unwrap_err().kind(),
            WkbErrorKind::Xym
        );
        let drop = ReadOptions::new().with_drop_m(true);
        assert_eq!(
            read_with(&xym, &drop).unwrap(),
            Geometry::Point(Some(Position::xy(1.0, 2.0)))
        );
        let b = le_point(3001, &[1.0, 2.0, 3.0, 4.0]);
        assert_eq!(read_with(&b, &drop).unwrap(), xyz);
    }

    #[test]
    fn srid_is_skipped_anywhere() {
        let mut b = vec![0u8];
        b.extend_from_slice(&(0x2000_0001u32).to_be_bytes());
        b.extend_from_slice(&4326u32.to_be_bytes());
        b.extend_from_slice(&1.5f64.to_be_bytes());
        b.extend_from_slice(&(-2.5f64).to_be_bytes());
        assert_eq!(read(&b).unwrap(), Geometry::Point(Some(Position::xy(1.5, -2.5))));
        b.truncate(7);
        assert_eq!(read(&b).unwrap_err(), WkbError::new(WkbErrorKind::Truncated, 5));
    }

    #[test]
    fn refused() {
        let code = |b: &[u8]| read(b).unwrap_err().code();
        // CircularString, a TIN, and a number that isn't a type.
        assert_eq!(code(&le_point(8, &[])), "UNSUPPORTED_GEOMETRY");
        assert_eq!(
            read(&le_point(1016, &[])).unwrap_err().kind(),
            WkbErrorKind::UnsupportedType(1016)
        );
        assert_eq!(code(&le_point(5001, &[])), "UNSUPPORTED_GEOMETRY");
        assert_eq!(code(&le_point(0, &[])), "UNSUPPORTED_GEOMETRY");
        // A bad byte order, and nothing at all.
        assert_eq!(read(&[2, 1, 0, 0, 0]).unwrap_err().kind(), WkbErrorKind::ByteOrder(2));
        assert_eq!(code(&[]), "INVALID_WKB");
        // A LineString claiming more points than there are bytes.
        let mut b = vec![0u8];
        b.extend_from_slice(&2u32.to_be_bytes());
        b.extend_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(read(&b).unwrap_err(), WkbError::new(WkbErrorKind::Truncated, 5));
        // A LineString in a MultiPoint.
        let mut b = le_point(4, &[]);
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&le_point(2, &[]));
        b.extend_from_slice(&[0; 20]);
        assert_eq!(
            read(&b).unwrap_err(),
            WkbError::new(WkbErrorKind::PartType { expected: 1, found: 2 }, 9)
        );
        // MULTIPOINT(EMPTY).
        let mut b = le_point(4, &[]);
        b.extend_from_slice(&1u32.to_le_bytes());
        b.extend_from_slice(&le_point(1, &[f64::NAN, f64::NAN]));
        assert_eq!(read(&b).unwrap_err().kind(), WkbErrorKind::EmptyPointInMultiPoint);
        // MULTIPOINT(1 2, 1 2 3).
        let mut b = le_point(4, &[]);
        b.extend_from_slice(&2u32.to_le_bytes());
        b.extend_from_slice(&le_point(1, &[1.0, 2.0]));
        b.extend_from_slice(&le_point(1001, &[1.0, 2.0, 3.0]));
        assert_eq!(read(&b).unwrap_err().code(), "DIMENSION_MISMATCH");
        // GEOMETRYCOLLECTION(POINT(1 2), POINT Z (1 2 3)).
        let mut b = le_point(7, &[]);
        b.extend_from_slice(&2u32.to_le_bytes());
        b.extend_from_slice(&le_point(1, &[1.0, 2.0]));
        b.extend_from_slice(&le_point(1001, &[1.0, 2.0, 3.0]));
        assert_eq!(
            read(&b).unwrap_err(),
            WkbError::new(WkbErrorKind::DimensionMismatch, 30)
        );
        // An empty part of another dimension is fine.
        let mut b = le_point(7, &[]);
        b.extend_from_slice(&2u32.to_le_bytes());
        b.extend_from_slice(&le_point(1001, &[f64::NAN; 3]));
        b.extend_from_slice(&le_point(1, &[1.0, 2.0]));
        assert!(read(&b).is_ok());
    }

    #[test]
    fn nesting() {
        // 32 collections nested in each other are fine, 33 aren't.
        for (depth, ok) in [(32, true), (33, false)] {
            let mut b = Vec::new();
            for i in 0..depth {
                b.extend_from_slice(&le_point(7, &[]));
                b.extend_from_slice(&u32::from(i + 1 < depth).to_le_bytes());
            }
            assert_eq!(read(&b).is_ok(), ok, "{depth}");
            if !ok {
                assert_eq!(read(&b).unwrap_err(), WkbError::new(WkbErrorKind::TooDeep, 9 * 32));
            }
        }
    }

    #[test]
    fn write_refuses_other_dimensions() {
        let mut b = vec![9];
        let g = Geometry::LineString(Coords::from(vec![[1.0, 2.0]]));
        let e = write(&g, Dim::Xyz, &WriteOptions::iso(), &mut b).unwrap_err();
        assert_eq!(e.kind(), WkbErrorKind::DimensionMismatch);
        assert_eq!(b, [9]);
        let g = Geometry::LineString(Coords::new(Dim::Xy));
        write(&g, Dim::Xyzm, &WriteOptions::iso(), &mut b).unwrap();
        assert_eq!(&b[1..6], &[1, 0xba, 0x0b, 0, 0]);
    }
}
