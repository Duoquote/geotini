//! Flat, columnar geometry arrays: coordinates in one buffer and nested
//! offsets, the layout of GeoArrow and of Shapely's `to_ragged_array`.

use crate::geometry::{Dim, GeometryType};
use crate::Error;

/// How many offset arrays a geometry type has in the ragged layout.
pub const fn offset_levels(ty: GeometryType) -> Option<usize> {
    match ty {
        GeometryType::Point => Some(0),
        GeometryType::LineString | GeometryType::MultiPoint => Some(1),
        GeometryType::Polygon | GeometryType::MultiLineString => Some(2),
        GeometryType::MultiPolygon => Some(3),
        GeometryType::GeometryCollection => None,
    }
}

/// Many geometries of one type, borrowed from flat buffers.
///
/// The layout is Shapely's `to_ragged_array` (and GeoArrow's, with 64-bit
/// offsets and interleaved coordinates):
///
/// | Type | `offsets`, innermost first |
/// |---|---|
/// | Point | none: one row of `coords` per geometry, NaN for an empty point |
/// | LineString, MultiPoint | `[geometry]`: positions per geometry |
/// | Polygon | `[ring, geometry]` |
/// | MultiLineString | `[line, geometry]` |
/// | MultiPolygon | `[ring, polygon, geometry]` |
///
/// Each offset array holds `n + 1` increasing indices into the level below
/// it: positions for the innermost one.
#[derive(Debug, Clone, Copy)]
pub struct RaggedRef<'a> {
    pub(crate) geometry_type: GeometryType,
    pub(crate) dim: Dim,
    pub(crate) coords: &'a [f64],
    pub(crate) offsets: &'a [&'a [i64]],
    len: usize,
}

impl<'a> RaggedRef<'a> {
    /// Checks the buffers and wraps them. Fails with
    /// [`Error::InvalidOffsets`] for a GeometryCollection, the wrong number
    /// of offset arrays, or offsets that decrease or point past their data,
    /// and with [`Error::DimensionMismatch`] if `coords` isn't a whole number
    /// of positions.
    pub fn new(
        geometry_type: GeometryType,
        dim: Dim,
        coords: &'a [f64],
        offsets: &'a [&'a [i64]],
    ) -> Result<Self, Error> {
        let levels = offset_levels(geometry_type).ok_or(Error::InvalidOffsets)?;
        if offsets.len() != levels {
            return Err(Error::InvalidOffsets);
        }
        if coords.len() % dim.size() != 0 {
            return Err(Error::DimensionMismatch);
        }
        let mut below = (coords.len() / dim.size()) as i64;
        for o in offsets {
            let Some(&first) = o.first() else {
                return Err(Error::InvalidOffsets);
            };
            if first < 0 || o.windows(2).any(|w| w[1] < w[0]) || o.last().is_some_and(|&l| l > below) {
                return Err(Error::InvalidOffsets);
            }
            below = o.len() as i64 - 1;
        }
        let len = if levels == 0 {
            coords.len() / dim.size()
        } else {
            below as usize
        };
        Ok(RaggedRef {
            geometry_type,
            dim,
            coords,
            offsets,
            len,
        })
    }

    /// The number of geometries.
    pub fn len(&self) -> usize {
        self.len
    }
    /// True if there are no geometries.
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
    /// The type of every geometry.
    pub fn geometry_type(&self) -> GeometryType {
        self.geometry_type
    }
    /// The dimension of every position.
    pub fn dim(&self) -> Dim {
        self.dim
    }
}

/// Many geometries of one type in owned flat buffers; the output of batch
/// decoding. See [`RaggedRef`] for the layout.
#[derive(Debug, Clone, PartialEq)]
pub struct RaggedArray {
    /// The type of every geometry.
    pub geometry_type: GeometryType,
    /// The dimension of every position.
    pub dim: Dim,
    /// Every position, interleaved.
    pub coords: Vec<f64>,
    /// Innermost first, each starting at 0.
    pub offsets: Vec<Vec<i64>>,
}

impl RaggedArray {
    /// An empty array. Fails with [`Error::InvalidOffsets`] for
    /// GeometryCollection, which has no ragged layout.
    pub fn new(geometry_type: GeometryType, dim: Dim) -> Result<Self, Error> {
        let levels = offset_levels(geometry_type).ok_or(Error::InvalidOffsets)?;
        Ok(RaggedArray {
            geometry_type,
            dim,
            coords: Vec::new(),
            offsets: vec![vec![0]; levels],
        })
    }

    /// Empties the buffers, keeping their memory.
    pub fn clear(&mut self) {
        self.coords.clear();
        for o in &mut self.offsets {
            o.clear();
            o.push(0);
        }
    }

    /// The number of geometries.
    pub fn len(&self) -> usize {
        match self.offsets.last() {
            Some(o) => o.len().saturating_sub(1),
            None => self.coords.len() / self.dim.size(),
        }
    }

    /// True if there are no geometries.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// The offsets as slices, for [`RaggedArray::as_ref_with`].
    pub fn offset_slices(&self) -> Vec<&[i64]> {
        self.offsets.iter().map(Vec::as_slice).collect()
    }

    /// A borrowed view, given the slices from [`RaggedArray::offset_slices`].
    pub fn as_ref_with<'a>(&'a self, slices: &'a [&'a [i64]]) -> Result<RaggedRef<'a>, Error> {
        RaggedRef::new(self.geometry_type, self.dim, &self.coords, slices)
    }
}
