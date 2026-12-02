//! GeoJSON geometry objects from JSON text, with this library's codes for
//! what's wrong with them. The crate's serde support would read them too,
//! but it reports every problem as one serde error; walking a
//! `serde_json::Value` lets a mixed dimension be `GEOTINI_DIMENSION_MISMATCH`
//! like it is everywhere else.

use codec::{Coords, Dim, Geometry, Position};
use serde_json::Value;

use crate::geotini_status::{self, *};

type R<T> = Result<T, geotini_status>;

/// Parses a GeoJSON geometry object. Members other than `type`,
/// `coordinates` and `geometries` (such as `bbox`) are ignored.
pub(crate) fn parse(text: &[u8]) -> R<Geometry> {
    let v: Value = serde_json::from_slice(text).map_err(|_| GEOTINI_INVALID_JSON)?;
    geometry(&v)
}

fn geometry(v: &Value) -> R<Geometry> {
    let o = v.as_object().ok_or(GEOTINI_INVALID_GEOJSON)?;
    let ty = o.get("type").and_then(Value::as_str).ok_or(GEOTINI_INVALID_GEOJSON)?;
    if ty == "GeometryCollection" {
        let members = o
            .get("geometries")
            .and_then(Value::as_array)
            .ok_or(GEOTINI_INVALID_GEOJSON)?;
        // serde_json stops at 128 levels of JSON nesting, so this recursion
        // is bounded; the encoder refuses more than 32 collections itself.
        return Ok(Geometry::GeometryCollection(
            members.iter().map(geometry).collect::<R<_>>()?,
        ));
    }
    let c = o.get("coordinates").ok_or(GEOTINI_INVALID_GEOJSON)?;
    Ok(match ty {
        "Point" => {
            let mut v = Vec::with_capacity(4);
            position(c, &mut v)?;
            if v.is_empty() {
                Geometry::Point(None)
            } else {
                Geometry::Point(Some(Position::from_slice(&v).ok_or(GEOTINI_INVALID_GEOJSON)?))
            }
        }
        "MultiPoint" => Geometry::MultiPoint(coords(c)?),
        "LineString" => Geometry::LineString(coords(c)?),
        "MultiLineString" => Geometry::MultiLineString(lists(c)?),
        "Polygon" => Geometry::Polygon(lists(c)?),
        "MultiPolygon" => Geometry::MultiPolygon(array(c)?.iter().map(lists).collect::<R<_>>()?),
        _ => return Err(GEOTINI_INVALID_GEOJSON),
    })
}

fn array(v: &Value) -> R<&[Value]> {
    v.as_array().map(Vec::as_slice).ok_or(GEOTINI_INVALID_GEOJSON)
}

/// Appends a position's numbers to `out`.
fn position(v: &Value, out: &mut Vec<f64>) -> R<usize> {
    let a = array(v)?;
    for x in a {
        out.push(x.as_f64().ok_or(GEOTINI_INVALID_GEOJSON)?);
    }
    Ok(a.len())
}

/// A list of positions, which must all have 2, 3 or 4 values, the same
/// number each.
fn coords(v: &Value) -> R<Coords> {
    let a = array(v)?;
    let mut flat = Vec::new();
    let mut dim = None;
    for p in a {
        let n = position(p, &mut flat)?;
        let d = Dim::from_size(n).ok_or(GEOTINI_INVALID_GEOJSON)?;
        if dim.is_some_and(|x| x != d) {
            return Err(GEOTINI_DIMENSION_MISMATCH);
        }
        dim = Some(d);
    }
    Coords::from_flat(dim.unwrap_or(Dim::Xy), flat).map_err(|_| GEOTINI_DIMENSION_MISMATCH)
}

fn lists(v: &Value) -> R<Vec<Coords>> {
    array(v)?.iter().map(coords).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn code(s: &str) -> geotini_status {
        parse(s.as_bytes()).err().unwrap_or(GEOTINI_OK)
    }

    #[test]
    fn reads_every_type() {
        for s in [
            r#"{"type":"Point","coordinates":[]}"#,
            r#"{"type":"Point","coordinates":[1,2,3,4]}"#,
            r#"{"type":"MultiPoint","coordinates":[[1,2],[3,4]]}"#,
            r#"{"type":"LineString","coordinates":[]}"#,
            r#"{"type":"MultiLineString","coordinates":[[],[[1,2]]]}"#,
            r#"{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,0]]],"bbox":[0,0,1,1]}"#,
            r#"{"type":"MultiPolygon","coordinates":[[]]}"#,
            r#"{"geometries":[{"type":"Point","coordinates":[1,2]}],"type":"GeometryCollection"}"#,
        ] {
            assert_eq!(code(s), GEOTINI_OK, "{s}");
        }
    }

    #[test]
    fn codes_for_bad_input() {
        assert_eq!(code(""), GEOTINI_INVALID_JSON);
        assert_eq!(code("{"), GEOTINI_INVALID_JSON);
        assert_eq!(code(r#"{"type":"Point","coordinates":[1,2]} x"#), GEOTINI_INVALID_JSON);
        assert_eq!(code("[1,2]"), GEOTINI_INVALID_GEOJSON);
        assert_eq!(code(r#"{"type":"Feature","geometry":null}"#), GEOTINI_INVALID_GEOJSON);
        assert_eq!(code(r#"{"type":"Point"}"#), GEOTINI_INVALID_GEOJSON);
        assert_eq!(code(r#"{"type":"Point","coordinates":[1]}"#), GEOTINI_INVALID_GEOJSON);
        assert_eq!(
            code(r#"{"type":"Point","coordinates":[1,2,3,4,5]}"#),
            GEOTINI_INVALID_GEOJSON
        );
        assert_eq!(
            code(r#"{"type":"Point","coordinates":["1",2]}"#),
            GEOTINI_INVALID_GEOJSON
        );
        assert_eq!(
            code(r#"{"type":"LineString","coordinates":[1,2]}"#),
            GEOTINI_INVALID_GEOJSON
        );
        assert_eq!(code(r#"{"type":"GeometryCollection"}"#), GEOTINI_INVALID_GEOJSON);
        assert_eq!(
            code(r#"{"type":"LineString","coordinates":[[1,2],[3,4,5]]}"#),
            GEOTINI_DIMENSION_MISMATCH
        );
    }

    #[test]
    fn numbers_are_the_nearest_double() {
        // serde_json's float_roundtrip feature: every number parses to the
        // nearest double, as the vectors require.
        let g = parse(br#"{"type":"Point","coordinates":[0.30000000000000004,48.05]}"#).unwrap();
        let Geometry::Point(Some(p)) = g else { panic!() };
        assert_eq!(p.x().to_bits(), 0.30000000000000004f64.to_bits());
        assert_eq!(p.y().to_bits(), 48.05f64.to_bits());
    }
}
