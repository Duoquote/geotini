//! Conversions to and from the `geojson` crate (the `geojson` feature).

use crate::{Coords, Dim, Error, Geometry, Position};
use geojson::{Geometry as GjGeometry, GeometryValue, Position as GjPosition};

fn coords_from(v: &[GjPosition]) -> Result<Coords, Error> {
    let dim = match v.first() {
        None => return Ok(Coords::new(Dim::Xy)),
        Some(p) => Dim::from_size(p.len()).ok_or(Error::DimensionMismatch)?,
    };
    let mut c = Coords::with_capacity(dim, v.len());
    for p in v {
        c.push(p.as_slice())?;
    }
    Ok(c)
}

fn rings_from(v: &[Vec<GjPosition>]) -> Result<Vec<Coords>, Error> {
    v.iter().map(|r| coords_from(r)).collect()
}

impl TryFrom<&GeometryValue> for Geometry {
    type Error = Error;

    /// Fails with [`Error::DimensionMismatch`] for a position with fewer
    /// than 2 or more than 4 values, or a sequence that mixes them.
    fn try_from(v: &GeometryValue) -> Result<Self, Error> {
        Ok(match v {
            GeometryValue::Point { coordinates } => {
                if coordinates.is_empty() {
                    Geometry::Point(None)
                } else {
                    Geometry::Point(Some(
                        Position::from_slice(coordinates.as_slice()).ok_or(Error::DimensionMismatch)?,
                    ))
                }
            }
            GeometryValue::MultiPoint { coordinates } => Geometry::MultiPoint(coords_from(coordinates)?),
            GeometryValue::LineString { coordinates } => Geometry::LineString(coords_from(coordinates)?),
            GeometryValue::MultiLineString { coordinates } => Geometry::MultiLineString(rings_from(coordinates)?),
            GeometryValue::Polygon { coordinates } => Geometry::Polygon(rings_from(coordinates)?),
            GeometryValue::MultiPolygon { coordinates } => {
                Geometry::MultiPolygon(coordinates.iter().map(|p| rings_from(p)).collect::<Result<_, _>>()?)
            }
            GeometryValue::GeometryCollection { geometries } => {
                Geometry::GeometryCollection(geometries.iter().map(Geometry::try_from).collect::<Result<_, _>>()?)
            }
        })
    }
}

impl TryFrom<&GjGeometry> for Geometry {
    type Error = Error;
    fn try_from(g: &GjGeometry) -> Result<Self, Error> {
        Geometry::try_from(&g.value)
    }
}

impl TryFrom<GjGeometry> for Geometry {
    type Error = Error;
    fn try_from(g: GjGeometry) -> Result<Self, Error> {
        Geometry::try_from(&g.value)
    }
}

fn positions(c: &Coords) -> Vec<GjPosition> {
    c.iter().map(|p| GjPosition::from(p.to_vec())).collect()
}

impl From<&Geometry> for GeometryValue {
    fn from(g: &Geometry) -> Self {
        match g {
            Geometry::Point(p) => GeometryValue::Point {
                coordinates: GjPosition::from(p.map_or(Vec::new(), |p| p.as_slice().to_vec())),
            },
            Geometry::MultiPoint(c) => GeometryValue::MultiPoint {
                coordinates: positions(c),
            },
            Geometry::LineString(c) => GeometryValue::LineString {
                coordinates: positions(c),
            },
            Geometry::MultiLineString(v) => GeometryValue::MultiLineString {
                coordinates: v.iter().map(positions).collect(),
            },
            Geometry::Polygon(v) => GeometryValue::Polygon {
                coordinates: v.iter().map(positions).collect(),
            },
            Geometry::MultiPolygon(v) => GeometryValue::MultiPolygon {
                coordinates: v.iter().map(|p| p.iter().map(positions).collect()).collect(),
            },
            Geometry::GeometryCollection(v) => GeometryValue::GeometryCollection {
                geometries: v.iter().map(|g| GjGeometry::new(GeometryValue::from(g))).collect(),
            },
        }
    }
}

// geojson's `impl<V: Into<GeometryValue>> From<V> for geojson::Geometry`
// turns these into conversions to `geojson::Geometry` too.
impl From<Geometry> for GeometryValue {
    fn from(g: Geometry) -> Self {
        GeometryValue::from(&g)
    }
}
