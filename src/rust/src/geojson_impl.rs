//! Conversions to and from the `geojson` crate (the `geojson` feature). The
//! crate docs and [`decode_geojson`] say what round-trips.

use crate::{BatchError, Coords, DecodeOptions, Dim, Error, Geometry, Options, Position};
use ::geojson::{Geometry as GjGeometry, GeometryValue, Position as GjPosition};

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

/// Decodes a string to a `geojson::Geometry`, with your decoder options
/// (the `geojson` feature).
///
/// ```
/// use geotini::{decode_geojson, encode_geojson, DecodeOptions, Options};
///
/// let g: geojson::Geometry = r#"{"type":"LineString","coordinates":[[13.4,52.5,34.0],[13.5,52.6,36.5]]}"#.parse().unwrap();
/// let s = encode_geojson(&g, &Options::precision(6)).unwrap();
/// let strict = DecodeOptions::new().with_max_length(Some(4096));
/// assert_eq!(decode_geojson(&s, &strict).unwrap(), g);
/// ```
///
/// GeoJSON holds everything a geotini string does, so every geometry
/// round-trips exactly: Z and M, empty geometries, empty parts and nested
/// collections. Every refusal of the decoder keeps its code. The `From`
/// impls to `geojson::Geometry` and `geojson::GeometryValue` do the same
/// conversion.
///
/// geojson writes two shapes that its own parser refuses: an empty Point
/// (`"coordinates": []`) and a MultiPolygon whose first polygon is empty.
/// A string can hold either, and they come out here as `geojson` values.
pub fn decode_geojson(s: &str, options: &DecodeOptions) -> Result<GjGeometry, Error> {
    Ok(GjGeometry::new(GeometryValue::from(&crate::decode_with(s, options)?)))
}

/// Encodes a `geojson::Geometry`. Its `bbox` and foreign members aren't
/// written. A position with fewer than 2 or more than 4 values, or a
/// sequence that mixes them, is [`Error::DimensionMismatch`].
///
/// The numbers are taken as they are. When you parse GeoJSON text, turn on
/// serde_json's `float_roundtrip` feature, or the parser may be off in the
/// last bit on some inputs.
pub fn encode_geojson(geometry: &GjGeometry, options: &Options) -> Result<String, Error> {
    crate::encode(&Geometry::try_from(geometry)?, options)
}

/// [`decode_geojson`] for many strings with one decoder. The error says which string
/// failed.
pub fn decode_geojson_all<S: AsRef<str>>(
    strings: &[S],
    options: &DecodeOptions,
) -> Result<Vec<GjGeometry>, BatchError> {
    let mut d = crate::Decoder::with_options(*options);
    strings
        .iter()
        .enumerate()
        .map(|(index, s)| {
            d.decode(s.as_ref())
                .map(|g| GjGeometry::new(GeometryValue::from(&g)))
                .map_err(|error| BatchError { index, error })
        })
        .collect()
}

/// [`encode_geojson`] for many geometries with one encoder. The error says which geometry
/// failed.
pub fn encode_geojson_all(geometries: &[GjGeometry], options: &Options) -> Result<Vec<String>, BatchError> {
    let mut e = crate::Encoder::new();
    geometries
        .iter()
        .enumerate()
        .map(|(index, g)| {
            Geometry::try_from(g)
                .and_then(|g| e.encode(&g, options))
                .map_err(|error| BatchError { index, error })
        })
        .collect()
}
