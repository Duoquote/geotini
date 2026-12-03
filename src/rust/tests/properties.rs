//! Property tests with proptest: round trips, the batch APIs against the
//! single ones, and a decoder that refuses but never panics on any string.

mod common;

use geotini::*;
use proptest::prelude::*;

fn q(x: f64, p: u8) -> f64 {
    let f = 10f64.powi(p as i32);
    let v = x * f;
    let a = v.abs();
    let fl = a.floor();
    let r = if a - fl >= 0.5 { fl + 1.0 } else { fl };
    ((if v < 0.0 { -r } else { r }) + 0.0) / f
}

fn favor() -> impl Strategy<Value = Favor> {
    prop_oneof![Just(Favor::Default), Just(Favor::Size), Just(Favor::Speed)]
}

fn options() -> impl Strategy<Value = Options> {
    (0u8..=12, favor(), 0u8..3).prop_map(|(precision, favor, c)| Options {
        precision,
        favor,
        checksum: [Checksum::None, Checksum::Short, Checksum::Full][c as usize],
        ..Options::default()
    })
}

/// A walk that starts on the globe; steps from tiny to large.
fn walk(max: usize) -> impl Strategy<Value = Vec<[f64; 2]>> {
    (
        -179.0f64..179.0,
        -89.0f64..89.0,
        prop::collection::vec((-1.0f64..1.0, -1.0f64..1.0, 0u32..8), 0..max),
    )
        .prop_map(|(x0, y0, steps)| {
            let (mut x, mut y) = (x0, y0);
            let mut v = vec![[x, y]];
            for (dx, dy, s) in steps {
                let scale = 10f64.powi(-(s as i32));
                x += dx * scale * 10.0;
                y += dy * scale * 10.0;
                v.push([x, y]);
            }
            v
        })
}

fn closed(mut v: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    if v.len() > 1 {
        v.push(v[0]);
    }
    v
}

fn geometry() -> impl Strategy<Value = Geometry> {
    let line = walk(40).prop_map(|v| Geometry::LineString(v.into()));
    let mpoint = walk(20).prop_map(|v| Geometry::MultiPoint(v.into()));
    let poly = prop::collection::vec(walk(12).prop_map(closed), 0..3)
        .prop_map(|r| Geometry::Polygon(r.into_iter().map(Coords::from).collect()));
    let mline = prop::collection::vec(walk(12), 0..4)
        .prop_map(|r| Geometry::MultiLineString(r.into_iter().map(Coords::from).collect()));
    let mpoly = prop::collection::vec(prop::collection::vec(walk(8).prop_map(closed), 0..3), 0..3).prop_map(|p| {
        Geometry::MultiPolygon(
            p.into_iter()
                .map(|r| r.into_iter().map(Coords::from).collect())
                .collect(),
        )
    });
    let point = (-180.0f64..180.0, -90.0f64..90.0).prop_map(|(x, y)| Geometry::Point(Some(Position::xy(x, y))));
    let leaf = prop_oneof![point, line, mpoint, poly, mline, mpoly];
    leaf.prop_recursive(3, 16, 4, |inner| {
        prop::collection::vec(inner, 0..4).prop_map(Geometry::GeometryCollection)
    })
}

fn quantized(g: &Geometry, p: u8) -> Geometry {
    let c = |c: &Coords| Coords::from_flat(c.dim(), c.as_flat().iter().map(|&x| q(x, p)).collect()).unwrap();
    match g {
        Geometry::Point(pt) => Geometry::Point(pt.map(|pt| Position::xy(q(pt.x(), p), q(pt.y(), p)))),
        Geometry::MultiPoint(v) => Geometry::MultiPoint(c(v)),
        Geometry::LineString(v) => Geometry::LineString(c(v)),
        Geometry::MultiLineString(v) => Geometry::MultiLineString(v.iter().map(c).collect()),
        Geometry::Polygon(v) => Geometry::Polygon(v.iter().map(c).collect()),
        Geometry::MultiPolygon(v) => Geometry::MultiPolygon(v.iter().map(|r| r.iter().map(c).collect()).collect()),
        Geometry::GeometryCollection(v) => Geometry::GeometryCollection(v.iter().map(|g| quantized(g, p)).collect()),
    }
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 3000, ..ProptestConfig::default() })]

    #[test]
    fn geometries_round_trip(g in geometry(), o in options()) {
        let s = encode(&g, &o).unwrap();
        prop_assert!(s.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_'));
        prop_assert_eq!(decode(&s).unwrap(), quantized(&g, o.precision));
    }

    #[test]
    fn encoding_is_deterministic_across_encoders(g in geometry(), o in options()) {
        // A fresh encoder and a reused one write the same string.
        let a = Encoder::new().encode(&g, &o).unwrap();
        let b = encode(&g, &o).unwrap();
        let c = encode(&g, &o).unwrap();
        prop_assert_eq!(&a, &b);
        prop_assert_eq!(&b, &c);
    }

    #[test]
    fn lines_round_trip(v in walk(200), o in options()) {
        let latlng: Vec<[f64; 2]> = v.iter().map(|p| [p[1], p[0]]).collect();
        let s = encode_line(&latlng, &o).unwrap();
        let back = decode_line(&s).unwrap();
        prop_assert_eq!(back.len(), latlng.len());
        for (a, b) in back.iter().zip(&latlng) {
            prop_assert_eq!(a[0].to_bits(), q(b[0], o.precision).to_bits());
            prop_assert_eq!(a[1].to_bits(), q(b[1], o.precision).to_bits());
        }
    }

    #[test]
    fn decode_never_panics(s in "[A-Za-z0-9_-]{0,80}") {
        let _ = decode(&s);
        let _ = decode_line(&s);
    }

    #[test]
    fn decode_never_panics_on_any_text(s in ".{0,40}") {
        let _ = decode(&s);
        let _ = decode_line(&s);
    }

    #[test]
    fn ragged_batch_matches_single_calls(lines in prop::collection::vec(walk(30), 0..12), o in options()) {
        // Lines as a ragged LineString array.
        let mut coords = Vec::new();
        let mut offsets = vec![0i64];
        for l in &lines {
            coords.extend(l.iter().flatten());
            offsets.push((coords.len() / 2) as i64);
        }
        let offs = [offsets.as_slice()];
        let arr = RaggedRef::new(GeometryType::LineString, Dim::Xy, &coords, &offs).unwrap();
        let (text, ends) = encode_ragged(&arr, &o).unwrap();
        prop_assert_eq!(ends.len(), lines.len());
        let mut start = 0;
        let mut strings = Vec::new();
        for (l, &end) in lines.iter().zip(&ends) {
            let one = encode(&Geometry::LineString(Coords::from(l.as_slice())), &o).unwrap();
            prop_assert_eq!(&text[start..end], one.as_str());
            strings.push(one);
            start = end;
        }
        // And back, into one array.
        let back = decode_ragged(&strings, GeometryType::LineString, Dim::Xy).unwrap();
        prop_assert_eq!(&back.offsets[0], &offsets);
        let want: Vec<f64> = coords.iter().map(|&x| q(x, o.precision)).collect();
        prop_assert_eq!(back.coords, want);
    }
}
