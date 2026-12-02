//! What the encoder reads from: a [`Geometry`], one item of a ragged array,
//! or a single line. The encoder walks a source twice (once to collect the
//! positions, once to write them), so a source is a cheap `Copy` view.

use crate::geometry::{Geometry, GeometryType};
use crate::ragged::RaggedRef;

/// Positions, `dim` values each, interleaved.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Seq<'a> {
    pub data: &'a [f64],
    pub dim: usize,
}

impl<'a> Seq<'a> {
    pub const EMPTY: Seq<'static> = Seq { data: &[], dim: 2 };

    #[inline]
    pub fn len(&self) -> usize {
        self.data.len() / self.dim
    }
    #[inline]
    pub fn at(&self, i: usize) -> &'a [f64] {
        let d = self.dim;
        self.data.get(i * d..i * d + d).unwrap_or(&[0.0, 0.0])
    }
}

pub(crate) trait Source<'a>: Copy {
    fn ty(self) -> GeometryType;
    /// A Point's position, `None` for the empty point.
    fn point(self) -> Option<Seq<'a>>;
    /// The positions of a LineString or MultiPoint.
    fn seq(self) -> Seq<'a>;
    /// Lines of a MultiLineString, rings of a Polygon, polygons of a
    /// MultiPolygon, members of a GeometryCollection.
    fn len(self) -> usize;
    /// Line `i` of a MultiLineString, ring `i` of a Polygon.
    fn part(self, i: usize) -> Seq<'a>;
    /// Number of rings of polygon `i` of a MultiPolygon.
    fn rings(self, i: usize) -> usize;
    /// Ring `r` of polygon `i` of a MultiPolygon.
    fn ring(self, i: usize, r: usize) -> Seq<'a>;
    /// Member `i` of a GeometryCollection.
    fn member(self, i: usize) -> Self;
}

fn seq_of(c: &crate::Coords) -> Seq<'_> {
    Seq {
        data: c.as_flat(),
        dim: c.dim().size(),
    }
}

impl<'a> Source<'a> for &'a Geometry {
    fn ty(self) -> GeometryType {
        self.geometry_type()
    }
    fn point(self) -> Option<Seq<'a>> {
        match self {
            Geometry::Point(Some(p)) => Some(Seq {
                data: p.as_slice(),
                dim: p.dim().size(),
            }),
            _ => None,
        }
    }
    fn seq(self) -> Seq<'a> {
        match self {
            Geometry::LineString(c) | Geometry::MultiPoint(c) => seq_of(c),
            _ => Seq::EMPTY,
        }
    }
    fn len(self) -> usize {
        match self {
            Geometry::MultiLineString(v) | Geometry::Polygon(v) => v.len(),
            Geometry::MultiPolygon(v) => v.len(),
            Geometry::GeometryCollection(v) => v.len(),
            _ => 0,
        }
    }
    fn part(self, i: usize) -> Seq<'a> {
        match self {
            Geometry::MultiLineString(v) | Geometry::Polygon(v) => v.get(i).map_or(Seq::EMPTY, seq_of),
            _ => Seq::EMPTY,
        }
    }
    fn rings(self, i: usize) -> usize {
        match self {
            Geometry::MultiPolygon(v) => v.get(i).map_or(0, Vec::len),
            _ => 0,
        }
    }
    fn ring(self, i: usize, r: usize) -> Seq<'a> {
        match self {
            Geometry::MultiPolygon(v) => v.get(i).and_then(|p| p.get(r)).map_or(Seq::EMPTY, seq_of),
            _ => Seq::EMPTY,
        }
    }
    fn member(self, i: usize) -> Self {
        match self {
            Geometry::GeometryCollection(v) => v.get(i).unwrap_or(self),
            _ => self,
        }
    }
}

/// One geometry of a validated [`RaggedRef`].
#[derive(Clone, Copy)]
pub(crate) struct Item<'r, 'a> {
    pub arr: &'r RaggedRef<'a>,
    pub index: usize,
}

impl<'r, 'a> Item<'r, 'a> {
    #[inline]
    fn range(&self, level: usize, i: usize) -> (usize, usize) {
        let o = self.arr.offsets.get(level).copied().unwrap_or(&[]);
        let a = o.get(i).copied().unwrap_or(0) as usize;
        let b = o.get(i + 1).copied().unwrap_or(0) as usize;
        (a, b.max(a))
    }
    #[inline]
    fn coords(&self, a: usize, b: usize) -> Seq<'a> {
        let d = self.arr.dim.size();
        Seq {
            data: self.arr.coords.get(a * d..b * d).unwrap_or(&[]),
            dim: d,
        }
    }
}

impl<'r, 'a> Source<'a> for Item<'r, 'a> {
    fn ty(self) -> GeometryType {
        self.arr.geometry_type
    }
    fn point(self) -> Option<Seq<'a>> {
        let s = self.coords(self.index, self.index + 1);
        if s.data.iter().any(|v| v.is_nan()) {
            None
        } else {
            Some(s)
        }
    }
    fn seq(self) -> Seq<'a> {
        let (a, b) = self.range(0, self.index);
        self.coords(a, b)
    }
    fn len(self) -> usize {
        // The outermost offsets select this geometry's parts.
        let top = self.arr.offsets.len().saturating_sub(1);
        let (a, b) = self.range(top, self.index);
        b - a
    }
    fn part(self, i: usize) -> Seq<'a> {
        let (a, _) = self.range(1, self.index);
        let (x, y) = self.range(0, a + i);
        self.coords(x, y)
    }
    fn rings(self, i: usize) -> usize {
        let (p, _) = self.range(2, self.index);
        let (a, b) = self.range(1, p + i);
        b - a
    }
    fn ring(self, i: usize, r: usize) -> Seq<'a> {
        let (p, _) = self.range(2, self.index);
        let (a, _) = self.range(1, p + i);
        let (x, y) = self.range(0, a + r);
        self.coords(x, y)
    }
    fn member(self, _: usize) -> Self {
        self
    }
}
