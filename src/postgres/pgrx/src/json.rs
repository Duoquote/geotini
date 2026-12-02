//! GeoJSON in and out. The checks and their codes match the PL/pgSQL
//! implementation (../plpgsql/geotini.sql), so both refuse the same input
//! with the same code.

use codec::{Coords, Dim, Geometry, Position};
use serde_json::Value;
use std::fmt::Write;

pub const INVALID_GEOJSON: &str = "INVALID_GEOJSON";
const DIMENSION_MISMATCH: &str = "DIMENSION_MISMATCH";
const TOO_DEEP: &str = "TOO_DEEP";

/// A GeoJSON geometry object to a [`Geometry`]. Every position of the
/// geometry, collections included, must have the same number of values.
pub fn to_geometry(v: &Value) -> Result<Geometry, &'static str> {
    let mut dim = 0;
    walk(v, 0, &mut dim)
}

fn walk(v: &Value, depth: usize, dim: &mut usize) -> Result<Geometry, &'static str> {
    let o = v.as_object().ok_or(INVALID_GEOJSON)?;
    let t = o
        .get("type")
        .and_then(Value::as_str)
        .ok_or(INVALID_GEOJSON)?;
    if t == "GeometryCollection" {
        if depth >= 32 {
            return Err(TOO_DEEP);
        }
        let list = o
            .get("geometries")
            .and_then(Value::as_array)
            .ok_or(INVALID_GEOJSON)?;
        let members = list
            .iter()
            .map(|m| walk(m, depth + 1, dim))
            .collect::<Result<_, _>>()?;
        return Ok(Geometry::GeometryCollection(members));
    }
    let c = o
        .get("coordinates")
        .and_then(Value::as_array)
        .ok_or(INVALID_GEOJSON)?;
    Ok(match t {
        "Point" => {
            if c.is_empty() {
                Geometry::Point(None)
            } else {
                let mut v = Vec::with_capacity(4);
                position(c, dim, &mut v)?;
                Geometry::Point(Position::from_slice(&v))
            }
        }
        "MultiPoint" => Geometry::MultiPoint(coords(c, dim)?),
        "LineString" => Geometry::LineString(coords(c, dim)?),
        "MultiLineString" => Geometry::MultiLineString(rings(c, dim)?),
        "Polygon" => Geometry::Polygon(rings(c, dim)?),
        "MultiPolygon" => Geometry::MultiPolygon(
            c.iter()
                .map(|p| rings(p.as_array().ok_or(INVALID_GEOJSON)?, dim))
                .collect::<Result<_, _>>()?,
        ),
        _ => return Err(INVALID_GEOJSON),
    })
}

fn position(p: &[Value], dim: &mut usize, out: &mut Vec<f64>) -> Result<(), &'static str> {
    if p.len() < 2 || p.len() > 4 {
        return Err(INVALID_GEOJSON);
    }
    if *dim != 0 && *dim != p.len() {
        return Err(DIMENSION_MISMATCH);
    }
    *dim = p.len();
    for x in p {
        out.push(x.as_f64().ok_or(INVALID_GEOJSON)?);
    }
    Ok(())
}

fn coords(c: &[Value], dim: &mut usize) -> Result<Coords, &'static str> {
    let mut flat = Vec::with_capacity(c.len() * 2);
    for p in c {
        position(p.as_array().ok_or(INVALID_GEOJSON)?, dim, &mut flat)?;
    }
    let d = if c.is_empty() {
        Dim::Xy
    } else {
        Dim::from_size(*dim).unwrap_or(Dim::Xy)
    };
    Coords::from_flat(d, flat).map_err(|_| DIMENSION_MISMATCH)
}

fn rings(c: &[Value], dim: &mut usize) -> Result<Vec<Coords>, &'static str> {
    c.iter()
        .map(|r| coords(r.as_array().ok_or(INVALID_GEOJSON)?, dim))
        .collect()
}

/// A [`Geometry`] as GeoJSON text. Numbers are the shortest decimal that
/// reads back as the same double, as JavaScript and PostgreSQL print them,
/// so jsonb holds the same value in both implementations.
pub fn write_geometry(g: &Geometry, out: &mut String) {
    out.push_str("{\"type\":\"");
    out.push_str(g.geometry_type().name());
    match g {
        Geometry::GeometryCollection(v) => {
            out.push_str("\",\"geometries\":[");
            for (i, m) in v.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_geometry(m, out);
            }
            out.push_str("]}");
            return;
        }
        _ => out.push_str("\",\"coordinates\":"),
    }
    match g {
        Geometry::Point(None) => out.push_str("[]"),
        Geometry::Point(Some(p)) => write_position(p.as_slice(), out),
        Geometry::MultiPoint(c) | Geometry::LineString(c) => write_coords(c, out),
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => write_rings(v, out),
        Geometry::MultiPolygon(v) => {
            out.push('[');
            for (i, p) in v.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_rings(p, out);
            }
            out.push(']');
        }
        Geometry::GeometryCollection(_) => unreachable!(),
    }
    out.push('}');
}

fn write_position(p: &[f64], out: &mut String) {
    out.push('[');
    for (i, x) in p.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_number(*x, out);
    }
    out.push(']');
}

fn write_coords(c: &Coords, out: &mut String) {
    out.push('[');
    for (i, p) in c.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_position(p, out);
    }
    out.push(']');
}

fn write_rings(v: &[Coords], out: &mut String) {
    out.push('[');
    for (i, c) in v.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_coords(c, out);
    }
    out.push(']');
}

/// Rust prints the shortest round-trip digits and never an exponent, and
/// jsonb stores the exact decimal, so `1e-07` from PostgreSQL's float8out
/// and `0.0000001` from here become the same jsonb number.
pub fn write_number(x: f64, out: &mut String) {
    let _ = write!(out, "{x}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(s: &str) -> Result<Geometry, &'static str> {
        to_geometry(&serde_json::from_str(s).unwrap())
    }

    #[test]
    fn codes() {
        assert_eq!(parse("1"), Err(INVALID_GEOJSON));
        assert_eq!(
            parse(r#"{"type":"Nope","coordinates":[]}"#),
            Err(INVALID_GEOJSON)
        );
        assert_eq!(
            parse(r#"{"type":"Point","coordinates":[1]}"#),
            Err(INVALID_GEOJSON)
        );
        assert_eq!(
            parse(r#"{"type":"Point","coordinates":[1,"2"]}"#),
            Err(INVALID_GEOJSON)
        );
        assert_eq!(
            parse(r#"{"type":"LineString","coordinates":[[1,2],[1,2,3]]}"#),
            Err(DIMENSION_MISMATCH)
        );
        assert_eq!(
            parse(
                r#"{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]},{"type":"Point","coordinates":[1,2,3]}]}"#
            ),
            Err(DIMENSION_MISMATCH)
        );
    }

    #[test]
    fn numbers() {
        let mut s = String::new();
        for x in [13.0, 0.1, 1e-7, 1e21, -120.95, 5e-324] {
            s.clear();
            write_number(x, &mut s);
            assert_eq!(s.parse::<f64>().unwrap(), x);
        }
        s.clear();
        write_number(13.0, &mut s);
        assert_eq!(s, "13");
    }
}
