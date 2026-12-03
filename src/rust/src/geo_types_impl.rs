//! Conversions to and from `geo-types` (the `geo-types` feature). The
//! crate docs and [`decode_geo_types`] say what round-trips.

use crate::{BatchError, Coords, DecodeOptions, Dim, Error, Geometry, Options, Position};
use ::geo_types as gt;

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

// geotini to geo-types. With `xy`, Z and M are dropped; without, a position
// with either is refused.
fn line_to(c: &Coords, xy: bool) -> Result<gt::LineString<f64>, Error> {
    if !xy && !c.is_empty() && c.dim() != Dim::Xy {
        return Err(Error::DimensionMismatch);
    }
    Ok(gt::LineString(
        c.iter().map(|p| gt::coord! { x: p[0], y: p[1] }).collect(),
    ))
}

fn polygon_to(rings: &[Coords], xy: bool) -> Result<gt::Polygon<f64>, Error> {
    let mut it = rings.iter();
    let exterior = it.next().map_or(Ok(gt::LineString(Vec::new())), |r| line_to(r, xy))?;
    let interiors = it.map(|r| line_to(r, xy)).collect::<Result<Vec<_>, _>>()?;
    Ok(gt::Polygon::new(exterior, interiors))
}

fn to_gt(g: &Geometry, xy: bool) -> Result<gt::Geometry<f64>, Error> {
    Ok(match g {
        Geometry::Point(None) => return Err(Error::WrongType),
        Geometry::Point(Some(p)) => {
            if !xy && p.dim() != Dim::Xy {
                return Err(Error::DimensionMismatch);
            }
            gt::Geometry::Point(gt::Point::new(p.x(), p.y()))
        }
        Geometry::LineString(c) => gt::Geometry::LineString(line_to(c, xy)?),
        Geometry::MultiPoint(c) => gt::Geometry::MultiPoint(gt::MultiPoint(
            line_to(c, xy)?.0.into_iter().map(gt::Point::from).collect(),
        )),
        Geometry::MultiLineString(v) => gt::Geometry::MultiLineString(gt::MultiLineString(
            v.iter().map(|c| line_to(c, xy)).collect::<Result<_, _>>()?,
        )),
        Geometry::Polygon(r) => gt::Geometry::Polygon(polygon_to(r, xy)?),
        Geometry::MultiPolygon(v) => gt::Geometry::MultiPolygon(gt::MultiPolygon(
            v.iter().map(|r| polygon_to(r, xy)).collect::<Result<_, _>>()?,
        )),
        Geometry::GeometryCollection(v) => gt::Geometry::GeometryCollection(gt::GeometryCollection(
            v.iter().map(|g| to_gt(g, xy)).collect::<Result<_, _>>()?,
        )),
    })
}

impl TryFrom<&Geometry> for gt::Geometry<f64> {
    type Error = Error;

    /// Fails with [`Error::DimensionMismatch`] for Z or M, and with
    /// [`Error::WrongType`] for an empty point, which geo-types can't hold.
    fn try_from(g: &Geometry) -> Result<Self, Error> {
        to_gt(g, false)
    }
}

impl TryFrom<Geometry> for gt::Geometry<f64> {
    type Error = Error;
    fn try_from(g: Geometry) -> Result<Self, Error> {
        to_gt(&g, false)
    }
}

/// Decodes a string to a geo-types geometry, with your decoder options
/// (the `geo-types` feature).
///
/// ```
/// use geotini::{decode_geo_types, encode_geo_types, DecodeOptions, Options};
///
/// let ring = geo_types::LineString::from(vec![(0., 0.), (1., 0.), (1., 1.), (0., 0.)]);
/// let polygon: geo_types::Geometry = geo_types::Polygon::new(ring, vec![]).into();
/// let s = encode_geo_types(&polygon, &Options::precision(6)).unwrap();
/// let limits = DecodeOptions::new().with_max_positions(Some(10_000));
/// assert_eq!(decode_geo_types(&s, &limits).unwrap(), polygon);
/// ```
///
/// geo-types is two-dimensional and has no empty point, so this refuses a
/// string with Z or M with [`Error::DimensionMismatch`], and one with an
/// empty point anywhere in it with [`Error::WrongType`], rather than lose
/// anything. [`decode_geo_types_xy`] drops Z and M instead. geo-types also
/// closes polygon rings: a ring that isn't closed comes back closed, one
/// position longer, and a polygon whose only ring is empty comes back with
/// no rings. Everything else round-trips exactly, empty geometries and
/// nested collections included. Every refusal of the decoder keeps its
/// code. The `TryFrom<&Geometry>` impl for `geo_types::Geometry<f64>` does
/// the same conversion.
pub fn decode_geo_types(s: &str, options: &DecodeOptions) -> Result<gt::Geometry<f64>, Error> {
    to_gt(&crate::decode_with(s, options)?, false)
}

/// Like [`decode_geo_types`], but drops Z and M: each position keeps x and
/// y. An empty point is still [`Error::WrongType`].
pub fn decode_geo_types_xy(s: &str, options: &DecodeOptions) -> Result<gt::Geometry<f64>, Error> {
    to_gt(&crate::decode_with(s, options)?, true)
}

/// Encodes a geo-types geometry. A `Line` is written as a LineString, a
/// `Rect` or `Triangle` as a Polygon. With [`Favor::Size`] at settings you
/// fix, the string is the canonical one, the key for caching or
/// deduplicating.
///
/// [`Favor::Size`]: crate::Favor::Size
pub fn encode_geo_types(geometry: &gt::Geometry<f64>, options: &Options) -> Result<String, Error> {
    crate::encode(&Geometry::from(geometry), options)
}

/// [`decode_geo_types`] for many strings with one decoder. The error says
/// which string failed.
pub fn decode_geo_types_all<S: AsRef<str>>(
    strings: &[S],
    options: &DecodeOptions,
) -> Result<Vec<gt::Geometry<f64>>, BatchError> {
    let mut d = crate::Decoder::with_options(*options);
    strings
        .iter()
        .enumerate()
        .map(|(index, s)| {
            d.decode(s.as_ref())
                .and_then(|g| to_gt(&g, false))
                .map_err(|error| BatchError { index, error })
        })
        .collect()
}

/// [`encode_geo_types`] for many geometries with one encoder. The error says
/// which geometry failed.
pub fn encode_geo_types_all(geometries: &[gt::Geometry<f64>], options: &Options) -> Result<Vec<String>, BatchError> {
    let mut e = crate::Encoder::new();
    geometries
        .iter()
        .enumerate()
        .map(|(index, g)| {
            e.encode(&Geometry::from(g), options)
                .map_err(|error| BatchError { index, error })
        })
        .collect()
}
