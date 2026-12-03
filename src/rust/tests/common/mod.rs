#![allow(dead_code)]
//! Helpers shared by the integration tests: GeoJSON values to and from the
//! crate's types, without the optional features.

pub mod gen;

use geotini::{Checksum, Coords, DecodeOptions, Dim, Favor, Geometry, Options, Position};
use serde_json::Value;
use std::path::PathBuf;

pub fn vectors(name: &str) -> Vec<Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../vectors")
        .join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let v: Value = serde_json::from_str(&text).unwrap();
    v["cases"].as_array().unwrap().clone()
}

pub fn options(v: &Value) -> Options {
    let p = |k: &str| v.get(k).and_then(Value::as_u64).map(|x| x as u8);
    Options {
        precision: p("precision").unwrap_or(5),
        z_precision: p("zPrecision"),
        m_precision: p("mPrecision"),
        checksum: checksum(v.get("checksum")),
        favor: match v.get("favor").and_then(Value::as_str) {
            Some("size") => Favor::Size,
            Some("speed") => Favor::Speed,
            None => Favor::Default,
            Some(f) => panic!("favor {f}"),
        },
    }
}

/// `checksum` of the vectors: absent or false, true for the full check,
/// "short" for the short one.
pub fn checksum(v: Option<&Value>) -> Checksum {
    match v {
        None | Some(Value::Bool(false)) => Checksum::None,
        Some(Value::Bool(true)) => Checksum::Full,
        Some(Value::String(s)) if s == "short" => Checksum::Short,
        Some(other) => panic!("checksum {other}"),
    }
}

/// The decoder options of a decode or invalid case: the defaults, and what
/// its `options` set.
pub fn decode_options(case: &Value) -> DecodeOptions {
    let mut o = DecodeOptions::new();
    if let Some(v) = case.get("options") {
        for (k, x) in v.as_object().unwrap() {
            match k.as_str() {
                "checksum" => o.require_checksum = checksum(Some(x)) != Checksum::None,
                "maxLength" => o.max_length = Some(x.as_u64().unwrap() as usize),
                "maxPositions" => o.max_positions = Some(x.as_u64().unwrap()),
                _ => panic!("decoder option {k}"),
            }
        }
    }
    o
}

fn num(v: &Value) -> f64 {
    v.as_f64().unwrap()
}

/// A list of positions; their common dimension (2 if empty).
pub fn coords(v: &Value) -> Coords {
    let a = v.as_array().unwrap();
    let dim = a.first().map_or(2, |p| p.as_array().unwrap().len());
    let mut c = Coords::new(Dim::from_size(dim).unwrap());
    for p in a {
        let p: Vec<f64> = p.as_array().unwrap().iter().map(num).collect();
        c.push(&p).unwrap();
    }
    c
}

pub fn geometry(v: &Value) -> Geometry {
    let c = &v["coordinates"];
    let list = |c: &Value| c.as_array().unwrap().iter().map(coords).collect::<Vec<_>>();
    match v["type"].as_str().unwrap() {
        "Point" => {
            let a = c.as_array().unwrap();
            Geometry::Point(if a.is_empty() {
                None
            } else {
                Position::from_slice(&a.iter().map(num).collect::<Vec<_>>())
            })
        }
        "MultiPoint" => Geometry::MultiPoint(coords(c)),
        "LineString" => Geometry::LineString(coords(c)),
        "MultiLineString" => Geometry::MultiLineString(list(c)),
        "Polygon" => Geometry::Polygon(list(c)),
        "MultiPolygon" => Geometry::MultiPolygon(c.as_array().unwrap().iter().map(list).collect()),
        "GeometryCollection" => {
            Geometry::GeometryCollection(v["geometries"].as_array().unwrap().iter().map(geometry).collect())
        }
        t => panic!("type {t}"),
    }
}

/// Compares doubles bit for bit (so -0 and 0 differ); returns a description
/// of the first difference.
pub fn same_coords(got: &Coords, want: &Value, path: &str) -> Result<(), String> {
    let want = want.as_array().unwrap();
    if got.len() != want.len() {
        return Err(format!("{path}: {} positions, expected {}", got.len(), want.len()));
    }
    for (i, (g, w)) in got.iter().zip(want).enumerate() {
        same_pos(g, w, &format!("{path}[{i}]"))?;
    }
    Ok(())
}

pub fn same_pos(got: &[f64], want: &Value, path: &str) -> Result<(), String> {
    let w = want.as_array().unwrap();
    if got.len() != w.len() {
        return Err(format!("{path}: {} values, expected {}", got.len(), w.len()));
    }
    for (a, b) in got.iter().zip(w) {
        let b = num(b);
        if a.to_bits() != b.to_bits() {
            return Err(format!("{path}: {a:?} != {b:?}"));
        }
    }
    Ok(())
}

pub fn same_geometry(got: &Geometry, want: &Value, path: &str) -> Result<(), String> {
    let ty = want["type"].as_str().unwrap();
    if got.geometry_type().name() != ty {
        return Err(format!("{path}: {} instead of {ty}", got.geometry_type().name()));
    }
    let c = &want["coordinates"];
    let lists = |g: &[Coords], w: &Value, p: &str| -> Result<(), String> {
        let w = w.as_array().unwrap();
        if g.len() != w.len() {
            return Err(format!("{p}: {} parts, expected {}", g.len(), w.len()));
        }
        g.iter()
            .zip(w)
            .enumerate()
            .try_for_each(|(i, (g, w))| same_coords(g, w, &format!("{p}[{i}]")))
    };
    match got {
        Geometry::Point(None) => {
            if c.as_array().unwrap().is_empty() {
                Ok(())
            } else {
                Err(format!("{path}: empty point"))
            }
        }
        Geometry::Point(Some(p)) => same_pos(p.as_slice(), c, path),
        Geometry::MultiPoint(g) | Geometry::LineString(g) => same_coords(g, c, path),
        Geometry::MultiLineString(g) | Geometry::Polygon(g) => lists(g, c, path),
        Geometry::MultiPolygon(g) => {
            let w = c.as_array().unwrap();
            if g.len() != w.len() {
                return Err(format!("{path}: {} polygons, expected {}", g.len(), w.len()));
            }
            g.iter()
                .zip(w)
                .enumerate()
                .try_for_each(|(i, (g, w))| lists(g, w, &format!("{path}[{i}]")))
        }
        Geometry::GeometryCollection(g) => {
            let w = want["geometries"].as_array().unwrap();
            if g.len() != w.len() {
                return Err(format!("{path}: {} members, expected {}", g.len(), w.len()));
            }
            g.iter()
                .zip(w)
                .enumerate()
                .try_for_each(|(i, (g, w))| same_geometry(g, w, &format!("{path}.{i}")))
        }
    }
}
