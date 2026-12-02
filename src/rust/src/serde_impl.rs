//! `Serialize` and `Deserialize` for [`Geometry`] as a GeoJSON geometry
//! object (the `serde` feature): `{"type": "Point", "coordinates": [1, 2]}`.

use crate::{Coords, Dim, Geometry, Position};
use core::fmt;
use serde::de::{self, Deserialize, Deserializer, MapAccess, SeqAccess, Visitor};
use serde::ser::{Serialize, SerializeMap, SerializeSeq, Serializer};

struct Pos<'a>(&'a [f64]);
struct Seq<'a>(&'a Coords);
struct Rings<'a>(&'a [Coords]);
struct Polys<'a>(&'a [Vec<Coords>]);

impl Serialize for Pos<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut q = s.serialize_seq(Some(self.0.len()))?;
        for v in self.0 {
            q.serialize_element(v)?;
        }
        q.end()
    }
}

impl Serialize for Seq<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut q = s.serialize_seq(Some(self.0.len()))?;
        for p in self.0.iter() {
            q.serialize_element(&Pos(p))?;
        }
        q.end()
    }
}

impl Serialize for Rings<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut q = s.serialize_seq(Some(self.0.len()))?;
        for r in self.0 {
            q.serialize_element(&Seq(r))?;
        }
        q.end()
    }
}

impl Serialize for Polys<'_> {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut q = s.serialize_seq(Some(self.0.len()))?;
        for p in self.0 {
            q.serialize_element(&Rings(p))?;
        }
        q.end()
    }
}

impl Serialize for Coords {
    /// As a GeoJSON list of positions.
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        Seq(self).serialize(s)
    }
}

impl Serialize for Geometry {
    /// As a GeoJSON geometry object.
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(Some(2))?;
        m.serialize_entry("type", self.geometry_type().name())?;
        match self {
            Geometry::Point(p) => m.serialize_entry("coordinates", &Pos(p.as_ref().map_or(&[], Position::as_slice)))?,
            Geometry::MultiPoint(c) | Geometry::LineString(c) => m.serialize_entry("coordinates", &Seq(c))?,
            Geometry::MultiLineString(v) | Geometry::Polygon(v) => m.serialize_entry("coordinates", &Rings(v))?,
            Geometry::MultiPolygon(v) => m.serialize_entry("coordinates", &Polys(v))?,
            Geometry::GeometryCollection(v) => m.serialize_entry("geometries", v)?,
        }
        m.end()
    }
}

/// Coordinates nested to any depth, before the type says what they are.
enum Nested {
    Num(f64),
    List(Vec<Nested>),
}

impl<'de> Deserialize<'de> for Nested {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Nested;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a number or an array of coordinates")
            }
            fn visit_f64<E: de::Error>(self, v: f64) -> Result<Nested, E> {
                Ok(Nested::Num(v))
            }
            fn visit_i64<E: de::Error>(self, v: i64) -> Result<Nested, E> {
                Ok(Nested::Num(v as f64))
            }
            fn visit_u64<E: de::Error>(self, v: u64) -> Result<Nested, E> {
                Ok(Nested::Num(v as f64))
            }
            fn visit_seq<A: SeqAccess<'de>>(self, mut a: A) -> Result<Nested, A::Error> {
                let mut v = Vec::with_capacity(a.size_hint().unwrap_or(0).min(4096));
                while let Some(x) = a.next_element()? {
                    v.push(x);
                }
                Ok(Nested::List(v))
            }
        }
        d.deserialize_any(V)
    }
}

fn list<E: de::Error>(n: &Nested) -> Result<&[Nested], E> {
    match n {
        Nested::List(v) => Ok(v),
        Nested::Num(_) => Err(E::custom("expected an array")),
    }
}

fn position<E: de::Error>(n: &Nested, out: &mut Vec<f64>) -> Result<usize, E> {
    let v = list(n)?;
    for x in v {
        match x {
            Nested::Num(x) => out.push(*x),
            Nested::List(_) => return Err(E::custom("expected a number")),
        }
    }
    Ok(v.len())
}

fn coords<E: de::Error>(n: &Nested) -> Result<Coords, E> {
    let v = list(n)?;
    let mut flat = Vec::new();
    let mut dim = 0;
    for p in v {
        let len = position(p, &mut flat)?;
        if dim != 0 && len != dim {
            return Err(E::custom("positions with different numbers of values"));
        }
        dim = len;
    }
    let dim = if v.is_empty() {
        Dim::Xy
    } else {
        Dim::from_size(dim).ok_or_else(|| E::custom("a position needs 2 to 4 values"))?
    };
    Coords::from_flat(dim, flat).map_err(E::custom)
}

fn rings<E: de::Error>(n: &Nested) -> Result<Vec<Coords>, E> {
    list(n)?.iter().map(coords).collect()
}

impl<'de> Deserialize<'de> for Geometry {
    /// From a GeoJSON geometry object. Other members, such as `bbox`, are
    /// ignored.
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> Visitor<'de> for V {
            type Value = Geometry;
            fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                f.write_str("a GeoJSON geometry")
            }
            fn visit_map<A: MapAccess<'de>>(self, mut a: A) -> Result<Geometry, A::Error> {
                let (mut ty, mut coordinates, mut geometries) = (None::<String>, None::<Nested>, None::<Vec<Geometry>>);
                while let Some(k) = a.next_key::<String>()? {
                    match k.as_str() {
                        "type" => ty = Some(a.next_value()?),
                        "coordinates" => coordinates = Some(a.next_value()?),
                        "geometries" => geometries = Some(a.next_value()?),
                        _ => {
                            a.next_value::<de::IgnoredAny>()?;
                        }
                    }
                }
                let ty = ty.ok_or_else(|| de::Error::missing_field("type"))?;
                if ty == "GeometryCollection" {
                    return Ok(Geometry::GeometryCollection(
                        geometries.ok_or_else(|| de::Error::missing_field("geometries"))?,
                    ));
                }
                let c = coordinates.ok_or_else(|| de::Error::missing_field("coordinates"))?;
                Ok(match ty.as_str() {
                    "Point" => {
                        let mut v = Vec::new();
                        let n = position(&c, &mut v)?;
                        if n == 0 {
                            Geometry::Point(None)
                        } else {
                            Geometry::Point(Some(
                                Position::from_slice(&v)
                                    .ok_or_else(|| de::Error::custom("a position needs 2 to 4 values"))?,
                            ))
                        }
                    }
                    "MultiPoint" => Geometry::MultiPoint(coords(&c)?),
                    "LineString" => Geometry::LineString(coords(&c)?),
                    "MultiLineString" => Geometry::MultiLineString(rings(&c)?),
                    "Polygon" => Geometry::Polygon(rings(&c)?),
                    "MultiPolygon" => Geometry::MultiPolygon(list(&c)?.iter().map(rings).collect::<Result<_, _>>()?),
                    t => return Err(de::Error::unknown_variant(t, &TYPES)),
                })
            }
        }
        d.deserialize_map(V)
    }
}

const TYPES: [&str; 7] = [
    "Point",
    "MultiPoint",
    "LineString",
    "MultiLineString",
    "Polygon",
    "MultiPolygon",
    "GeometryCollection",
];
