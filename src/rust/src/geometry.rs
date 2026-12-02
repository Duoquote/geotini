use crate::Error;

/// How many values each position has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Dim {
    /// `[x, y]`: longitude and latitude in GeoJSON order.
    #[default]
    Xy,
    /// `[x, y, z]`.
    Xyz,
    /// `[x, y, z, m]`. The format has no M without Z.
    Xyzm,
}

impl Dim {
    /// The number of values per position: 2, 3 or 4.
    pub const fn size(self) -> usize {
        match self {
            Dim::Xy => 2,
            Dim::Xyz => 3,
            Dim::Xyzm => 4,
        }
    }

    /// The `Dim` for 2, 3 or 4 values per position.
    pub const fn from_size(n: usize) -> Option<Dim> {
        match n {
            2 => Some(Dim::Xy),
            3 => Some(Dim::Xyz),
            4 => Some(Dim::Xyzm),
            _ => None,
        }
    }
}

/// The seven GeoJSON geometry types, numbered as in the format.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum GeometryType {
    /// A single position, or the empty point.
    Point = 0,
    /// A line of positions.
    LineString = 1,
    /// Rings: an outer one, then holes.
    Polygon = 2,
    /// Positions.
    MultiPoint = 3,
    /// Lines.
    MultiLineString = 4,
    /// Polygons.
    MultiPolygon = 5,
    /// Geometries of any type, nested up to 32 deep.
    GeometryCollection = 6,
}

impl GeometryType {
    /// The GeoJSON name, such as `"MultiPolygon"`.
    pub const fn name(self) -> &'static str {
        match self {
            GeometryType::Point => "Point",
            GeometryType::LineString => "LineString",
            GeometryType::Polygon => "Polygon",
            GeometryType::MultiPoint => "MultiPoint",
            GeometryType::MultiLineString => "MultiLineString",
            GeometryType::MultiPolygon => "MultiPolygon",
            GeometryType::GeometryCollection => "GeometryCollection",
        }
    }

    pub(crate) const fn from_code(t: u32) -> Option<GeometryType> {
        Some(match t {
            0 => GeometryType::Point,
            1 => GeometryType::LineString,
            2 => GeometryType::Polygon,
            3 => GeometryType::MultiPoint,
            4 => GeometryType::MultiLineString,
            5 => GeometryType::MultiPolygon,
            6 => GeometryType::GeometryCollection,
            _ => return None,
        })
    }
}

/// One position: `[x, y]`, `[x, y, z]` or `[x, y, z, m]`, in GeoJSON order
/// (x is the longitude, y the latitude).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Position {
    values: [f64; 4],
    dim: Dim,
}

impl Position {
    /// `[x, y]`.
    pub const fn xy(x: f64, y: f64) -> Self {
        Position {
            values: [x, y, 0.0, 0.0],
            dim: Dim::Xy,
        }
    }
    /// `[x, y, z]`.
    pub const fn xyz(x: f64, y: f64, z: f64) -> Self {
        Position {
            values: [x, y, z, 0.0],
            dim: Dim::Xyz,
        }
    }
    /// `[x, y, z, m]`.
    pub const fn xyzm(x: f64, y: f64, z: f64, m: f64) -> Self {
        Position {
            values: [x, y, z, m],
            dim: Dim::Xyzm,
        }
    }
    /// From 2, 3 or 4 values; `None` for any other length.
    pub fn from_slice(v: &[f64]) -> Option<Self> {
        let dim = Dim::from_size(v.len())?;
        let mut values = [0.0; 4];
        values[..v.len()].copy_from_slice(v);
        Some(Position { values, dim })
    }
    /// The first value: longitude in GeoJSON order.
    pub const fn x(&self) -> f64 {
        self.values[0]
    }
    /// The second value: latitude in GeoJSON order.
    pub const fn y(&self) -> f64 {
        self.values[1]
    }
    /// The third value, if there is one.
    pub const fn z(&self) -> Option<f64> {
        match self.dim {
            Dim::Xy => None,
            _ => Some(self.values[2]),
        }
    }
    /// The fourth value, if there is one.
    pub const fn m(&self) -> Option<f64> {
        match self.dim {
            Dim::Xyzm => Some(self.values[3]),
            _ => None,
        }
    }
    /// How many values each position has.
    pub const fn dim(&self) -> Dim {
        self.dim
    }
    /// The 2, 3 or 4 values.
    pub fn as_slice(&self) -> &[f64] {
        &self.values[..self.dim.size()]
    }
}

/// A sequence of positions with the same [`Dim`], stored flat and
/// interleaved: `[x0, y0, x1, y1, ...]` for [`Dim::Xy`].
///
/// This is the GeoArrow "interleaved" layout, so a buffer of coordinates
/// moves in and out without a copy per position.
#[derive(Debug, Clone, Default)]
pub struct Coords {
    dim: Dim,
    data: Vec<f64>,
}

/// Equal when they hold the same values, compared as `f64`. Two empty
/// sequences are equal whatever their dimension.
impl PartialEq for Coords {
    fn eq(&self, other: &Self) -> bool {
        self.data == other.data && (self.data.is_empty() || self.dim == other.dim)
    }
}

impl Coords {
    /// An empty sequence.
    pub const fn new(dim: Dim) -> Self {
        Coords { dim, data: Vec::new() }
    }
    /// An empty sequence with room for `n` positions.
    pub fn with_capacity(dim: Dim, n: usize) -> Self {
        Coords {
            dim,
            data: Vec::with_capacity(n.saturating_mul(dim.size())),
        }
    }
    /// Wraps a flat buffer. Fails with [`Error::DimensionMismatch`] if its
    /// length isn't a multiple of the dimension.
    pub fn from_flat(dim: Dim, data: Vec<f64>) -> Result<Self, Error> {
        if data.len() % dim.size() != 0 {
            return Err(Error::DimensionMismatch);
        }
        Ok(Coords { dim, data })
    }
    /// Appends a position. Fails with [`Error::DimensionMismatch`] if it
    /// doesn't have `dim().size()` values.
    pub fn push(&mut self, position: &[f64]) -> Result<(), Error> {
        if position.len() != self.dim.size() {
            return Err(Error::DimensionMismatch);
        }
        self.data.extend_from_slice(position);
        Ok(())
    }
    /// How many values each position has.
    pub const fn dim(&self) -> Dim {
        self.dim
    }
    /// The number of positions.
    pub fn len(&self) -> usize {
        self.data.len() / self.dim.size()
    }
    /// True if there are no positions.
    pub fn is_empty(&self) -> bool {
        self.data.is_empty()
    }
    /// The flat, interleaved values.
    pub fn as_flat(&self) -> &[f64] {
        &self.data
    }
    /// The flat, interleaved values, moved out.
    pub fn into_flat(self) -> Vec<f64> {
        self.data
    }
    /// Position `i`, as 2 to 4 values.
    pub fn get(&self, i: usize) -> Option<&[f64]> {
        let d = self.dim.size();
        self.data.get(i.checked_mul(d)?..i.checked_add(1)?.checked_mul(d)?)
    }
    /// The positions, each as a slice of 2 to 4 values.
    pub fn iter(&self) -> core::slice::ChunksExact<'_, f64> {
        self.data.chunks_exact(self.dim.size())
    }
    pub(crate) fn from_parts_unchecked(dim: Dim, data: Vec<f64>) -> Self {
        debug_assert!(data.len() % dim.size() == 0);
        Coords { dim, data }
    }
}

macro_rules! coords_from_arrays {
    ($n:literal, $dim:expr) => {
        impl From<Vec<[f64; $n]>> for Coords {
            fn from(v: Vec<[f64; $n]>) -> Self {
                Coords {
                    dim: $dim,
                    data: v.into_iter().flatten().collect(),
                }
            }
        }
        impl From<&[[f64; $n]]> for Coords {
            fn from(v: &[[f64; $n]]) -> Self {
                Coords {
                    dim: $dim,
                    data: v.iter().flatten().copied().collect(),
                }
            }
        }
        impl<const K: usize> From<[[f64; $n]; K]> for Coords {
            fn from(v: [[f64; $n]; K]) -> Self {
                Coords {
                    dim: $dim,
                    data: v.iter().flatten().copied().collect(),
                }
            }
        }
        impl FromIterator<[f64; $n]> for Coords {
            fn from_iter<I: IntoIterator<Item = [f64; $n]>>(it: I) -> Self {
                Coords {
                    dim: $dim,
                    data: it.into_iter().flatten().collect(),
                }
            }
        }
    };
}
coords_from_arrays!(2, Dim::Xy);
coords_from_arrays!(3, Dim::Xyz);
coords_from_arrays!(4, Dim::Xyzm);

/// A GeoJSON geometry. Positions are in GeoJSON order, `[x, y]` with x the
/// longitude, then Z and M when present.
#[derive(Debug, Clone, PartialEq)]
pub enum Geometry {
    /// A point, or the empty point (`"coordinates": []`) as `None`.
    Point(Option<Position>),
    /// Positions.
    MultiPoint(Coords),
    /// A line.
    LineString(Coords),
    /// Lines.
    MultiLineString(Vec<Coords>),
    /// Rings: the outer one first, then the holes, each closed as given.
    Polygon(Vec<Coords>),
    /// Polygons, each a list of rings.
    MultiPolygon(Vec<Vec<Coords>>),
    /// Geometries of any type.
    GeometryCollection(Vec<Geometry>),
}

impl Geometry {
    /// Which of the seven types this is.
    pub fn geometry_type(&self) -> GeometryType {
        match self {
            Geometry::Point(_) => GeometryType::Point,
            Geometry::MultiPoint(_) => GeometryType::MultiPoint,
            Geometry::LineString(_) => GeometryType::LineString,
            Geometry::MultiLineString(_) => GeometryType::MultiLineString,
            Geometry::Polygon(_) => GeometryType::Polygon,
            Geometry::MultiPolygon(_) => GeometryType::MultiPolygon,
            Geometry::GeometryCollection(_) => GeometryType::GeometryCollection,
        }
    }

    /// The dimension of the first position, or `None` for a geometry with no
    /// positions at all.
    pub fn dim(&self) -> Option<Dim> {
        fn seq(c: &Coords) -> Option<Dim> {
            (!c.is_empty()).then_some(c.dim())
        }
        match self {
            Geometry::Point(p) => p.map(|p| p.dim()),
            Geometry::MultiPoint(c) | Geometry::LineString(c) => seq(c),
            Geometry::MultiLineString(v) | Geometry::Polygon(v) => v.iter().find_map(seq),
            Geometry::MultiPolygon(v) => v.iter().flatten().find_map(seq),
            Geometry::GeometryCollection(v) => v.iter().find_map(Geometry::dim),
        }
    }
}

impl From<Position> for Geometry {
    fn from(p: Position) -> Self {
        Geometry::Point(Some(p))
    }
}
