//! Conversions to and from `geo-types` (the `geo-types` feature).
//!
//! geo-types is two-dimensional and has no empty point, so converting a
//! geometry with Z or M, or an empty point, fails rather than lose data.

use crate::{Coords, Dim, Error, Geometry, Position};
use geo_types as gt;

fn coords_from(ls: &gt::LineString<f64>) -> Coords {
    ls.0.iter().map(|c| [c.x, c.y]).collect()
}

fn polygon_from(p: &gt::Polygon<f64>) -> Vec<Coords> {
    let mut rings = Vec::with_capacity(1 + p.interiors().len());
    if !(p.exterior().0.is_empty() && p.interiors().is_empty()) {
        rings.push(coords_from(p.exterior()));
        rings.extend(p.interiors().iter().map(coords_from));
    }
    rings
}

impl From<&gt::Geometry<f64>> for Geometry {
    /// Line becomes a LineString, and Rect and Triangle become Polygons.
    fn from(g: &gt::Geometry<f64>) -> Self {
        match g {
            gt::Geometry::Point(p) => Geometry::Point(Some(Position::xy(p.x(), p.y()))),
            gt::Geometry::Line(l) => {
                Geometry::LineString(Coords::from(vec![[l.start.x, l.start.y], [l.end.x, l.end.y]]))
            }
            gt::Geometry::LineString(ls) => Geometry::LineString(coords_from(ls)),
            gt::Geometry::Polygon(p) => Geometry::Polygon(polygon_from(p)),
            gt::Geometry::MultiPoint(mp) => Geometry::MultiPoint(mp.0.iter().map(|p| [p.x(), p.y()]).collect()),
            gt::Geometry::MultiLineString(m) => Geometry::MultiLineString(m.0.iter().map(coords_from).collect()),
            gt::Geometry::MultiPolygon(m) => Geometry::MultiPolygon(m.0.iter().map(polygon_from).collect()),
            gt::Geometry::GeometryCollection(c) => {
                Geometry::GeometryCollection(c.0.iter().map(Geometry::from).collect())
            }
            gt::Geometry::Rect(r) => Geometry::Polygon(polygon_from(&r.to_polygon())),
            gt::Geometry::Triangle(t) => Geometry::Polygon(polygon_from(&t.to_polygon())),
        }
    }
}

impl From<gt::Geometry<f64>> for Geometry {
    fn from(g: gt::Geometry<f64>) -> Self {
        Geometry::from(&g)
    }
}

fn line_to(c: &Coords) -> Result<gt::LineString<f64>, Error> {
    if !c.is_empty() && c.dim() != Dim::Xy {
        return Err(Error::DimensionMismatch);
    }
    Ok(gt::LineString(
        c.iter().map(|p| gt::coord! { x: p[0], y: p[1] }).collect(),
    ))
}

fn polygon_to(rings: &[Coords]) -> Result<gt::Polygon<f64>, Error> {
    let mut it = rings.iter();
    let exterior = it.next().map_or(Ok(gt::LineString(Vec::new())), line_to)?;
    let interiors = it.map(line_to).collect::<Result<Vec<_>, _>>()?;
    Ok(gt::Polygon::new(exterior, interiors))
}

impl TryFrom<&Geometry> for gt::Geometry<f64> {
    type Error = Error;

    /// Fails with [`Error::DimensionMismatch`] for Z or M, and with
    /// [`Error::WrongType`] for an empty point, which geo-types can't hold.
    fn try_from(g: &Geometry) -> Result<Self, Error> {
        Ok(match g {
            Geometry::Point(None) => return Err(Error::WrongType),
            Geometry::Point(Some(p)) => {
                if p.dim() != Dim::Xy {
                    return Err(Error::DimensionMismatch);
                }
                gt::Geometry::Point(gt::Point::new(p.x(), p.y()))
            }
            Geometry::LineString(c) => gt::Geometry::LineString(line_to(c)?),
            Geometry::MultiPoint(c) => {
                gt::Geometry::MultiPoint(gt::MultiPoint(line_to(c)?.0.into_iter().map(gt::Point::from).collect()))
            }
            Geometry::MultiLineString(v) => {
                gt::Geometry::MultiLineString(gt::MultiLineString(v.iter().map(line_to).collect::<Result<_, _>>()?))
            }
            Geometry::Polygon(r) => gt::Geometry::Polygon(polygon_to(r)?),
            Geometry::MultiPolygon(v) => gt::Geometry::MultiPolygon(gt::MultiPolygon(
                v.iter().map(|r| polygon_to(r)).collect::<Result<_, _>>()?,
            )),
            Geometry::GeometryCollection(v) => gt::Geometry::GeometryCollection(gt::GeometryCollection(
                v.iter().map(gt::Geometry::try_from).collect::<Result<_, _>>()?,
            )),
        })
    }
}

impl TryFrom<Geometry> for gt::Geometry<f64> {
    type Error = Error;
    fn try_from(g: Geometry) -> Result<Self, Error> {
        gt::Geometry::try_from(&g)
    }
}
