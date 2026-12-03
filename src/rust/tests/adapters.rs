//! The `geo-types`, `geojson` and `serde` features against every case of
//! ../../vectors: each geometry the target can hold round-trips both ways,
//! to the same doubles and back to the vector's canonical string; the rest
//! is refused with the code the module documents. The decoder options reach
//! the decoder, and every refusal keeps its code.
#![cfg(any(feature = "geo-types", feature = "geojson", feature = "serde"))]

mod common;

use common::*;
use geotini::{decode_with, Coords, DecodeOptions, Decoder, Dim, Error, Favor, Geometry, Options};
use serde_json::Value;

struct Case {
    string: String,
    options: DecodeOptions,
    geometry: Geometry,
    /// The settings of the string, for the canonical encoder.
    canonical_options: Options,
    canonical: String,
    json: Option<Value>,
}

fn cases() -> Vec<Case> {
    let mut dec = Decoder::new();
    let all: Vec<Case> = vectors("decode.json")
        .iter()
        .map(|c| {
            let s = c["string"].as_str().unwrap().to_string();
            let options = decode_options(c);
            dec.set_options(options);
            let geometry = dec.decode(&s).unwrap();
            let canonical_options = dec.peek(&s).unwrap().options().with_favor(Favor::Size);
            let canonical = match &c["canonical"] {
                Value::Bool(true) => s.clone(),
                Value::String(t) => t.clone(),
                v => panic!("canonical {v}"),
            };
            Case {
                string: s,
                options,
                geometry,
                canonical_options,
                canonical,
                json: c.get("geometry").cloned(),
            }
        })
        .collect();
    assert!(all.len() > 4000);
    all
}

// Bit for bit: Debug prints the shortest decimal that reads back as the same
// double, -0.0 included, and decoded numbers are never NaN. An empty
// sequence has no dimension of its own (the decoder gives it the string's,
// a parser 2D), so it's written without one.
fn key(g: &Geometry) -> String {
    let c = |c: &Coords| {
        if c.is_empty() {
            "[]".to_string()
        } else {
            format!("{c:?}")
        }
    };
    let rings = |v: &Vec<Coords>| v.iter().map(c).collect::<Vec<_>>().join(",");
    match g {
        Geometry::MultiPoint(v) => format!("MultiPoint({})", c(v)),
        Geometry::LineString(v) => format!("LineString({})", c(v)),
        Geometry::MultiLineString(v) => format!("MultiLineString({})", rings(v)),
        Geometry::Polygon(v) => format!("Polygon({})", rings(v)),
        Geometry::MultiPolygon(v) => format!(
            "MultiPolygon({})",
            v.iter()
                .map(|p| format!("[{}]", rings(p)))
                .collect::<Vec<_>>()
                .join(",")
        ),
        Geometry::GeometryCollection(v) => format!(
            "GeometryCollection({})",
            v.iter().map(key).collect::<Vec<_>>().join(",")
        ),
        p => format!("{p:?}"),
    }
}

fn same(a: &Geometry, b: &Geometry) -> bool {
    key(a) == key(b)
}

fn has_zm(g: &Geometry) -> bool {
    match g {
        Geometry::GeometryCollection(v) => v.iter().any(has_zm),
        g => g.dim().is_some_and(|d| d != Dim::Xy),
    }
}

fn has_empty_point(g: &Geometry) -> bool {
    match g {
        Geometry::Point(None) => true,
        Geometry::GeometryCollection(v) => v.iter().any(has_empty_point),
        _ => false,
    }
}

/// Positions with only x and y.
fn xy(g: &Geometry) -> Geometry {
    let c = |c: &Coords| c.iter().map(|p| [p[0], p[1]]).collect::<Coords>();
    match g {
        Geometry::Point(p) => Geometry::Point(p.map(|p| geotini::Position::xy(p.x(), p.y()))),
        Geometry::MultiPoint(v) => Geometry::MultiPoint(c(v)),
        Geometry::LineString(v) => Geometry::LineString(c(v)),
        Geometry::MultiLineString(v) => Geometry::MultiLineString(v.iter().map(c).collect()),
        Geometry::Polygon(v) => Geometry::Polygon(v.iter().map(c).collect()),
        Geometry::MultiPolygon(v) => Geometry::MultiPolygon(v.iter().map(|p| p.iter().map(c).collect()).collect()),
        Geometry::GeometryCollection(v) => Geometry::GeometryCollection(v.iter().map(xy).collect()),
    }
}

/// What geo-types makes of a geometry: rings closed by repeating their first
/// position, and a polygon whose only ring is empty as the empty polygon.
#[cfg(feature = "geo-types")]
fn as_geo_types_keeps(g: &Geometry) -> Geometry {
    let ring = |r: &Coords| {
        let mut r = r.clone();
        let open = match (r.get(0), r.len().checked_sub(1).and_then(|i| r.get(i))) {
            (Some(a), Some(b)) if a != b => Some(a.to_vec()),
            _ => None,
        };
        if let Some(first) = open {
            r.push(&first).unwrap();
        }
        r
    };
    let polygon = |p: &Vec<Coords>| {
        if p.len() == 1 && p[0].is_empty() {
            Vec::new()
        } else {
            p.iter().map(ring).collect()
        }
    };
    match g {
        Geometry::Polygon(p) => Geometry::Polygon(polygon(p)),
        Geometry::MultiPolygon(v) => Geometry::MultiPolygon(v.iter().map(polygon).collect()),
        Geometry::GeometryCollection(v) => Geometry::GeometryCollection(v.iter().map(as_geo_types_keeps).collect()),
        g => g.clone(),
    }
}

#[cfg(feature = "geo-types")]
#[test]
fn geo_types_every_vector() {
    use geotini::{decode_geo_types as decode, decode_geo_types_xy as decode_xy, encode_geo_types as encode};
    let (mut exact, mut changed, mut zm, mut empty) = (0, 0, 0, 0);
    let mut failures = Vec::new();
    for c in cases() {
        let g = &c.geometry;
        let r = decode(&c.string, &c.options);
        // The TryFrom impl says the same as the module.
        assert_eq!(r.as_ref().err(), geo_types::Geometry::<f64>::try_from(g).err().as_ref());
        match r {
            Err(Error::DimensionMismatch) if has_zm(g) => zm += 1,
            Err(Error::WrongType) if has_empty_point(g) => empty += 1,
            Err(e) => failures.push(format!("{} refused with {}", c.string, e.code())),
            Ok(_) if has_zm(g) || has_empty_point(g) => failures.push(format!("{} accepted", c.string)),
            Ok(gt) => {
                let back = Geometry::from(&gt);
                let want = as_geo_types_keeps(g);
                if !same(&back, &want) {
                    failures.push(format!("{}: {back:?}, expected {want:?}", c.string));
                    continue;
                }
                let s = encode(&gt, &c.canonical_options).unwrap();
                if same(&want, g) {
                    exact += 1;
                    if s != c.canonical {
                        failures.push(format!("{}: canonical {s}, expected {}", c.string, c.canonical));
                    }
                } else {
                    changed += 1;
                    assert!(same(&decode_with(&s, &DecodeOptions::unlimited()).unwrap(), &want));
                }
            }
        }
        // decode_xy drops Z and M and keeps the rest.
        if !has_empty_point(g) {
            let got = Geometry::from(&decode_xy(&c.string, &c.options).unwrap());
            let want = as_geo_types_keeps(&xy(g));
            if !same(&got, &want) {
                failures.push(format!("{} decode_xy: {got:?}, expected {want:?}", c.string));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures[..failures.len().min(20)].join("\n")
    );
    println!("geo-types: {exact} exact, {changed} with rings closed or emptied, {zm} with Z or M, {empty} with an empty point");
    assert!(exact > 2000 && changed > 0 && zm > 100 && empty > 10);
}

#[cfg(feature = "geo-types")]
#[test]
fn geo_types_other_types() {
    use geo_types::{coord, Line, Rect, Triangle};
    let line: geo_types::Geometry = Line::new(coord! { x: 1., y: 2. }, coord! { x: 3., y: 4. }).into();
    let rect: geo_types::Geometry = Rect::new(coord! { x: 0., y: 0. }, coord! { x: 1., y: 2. }).into();
    let tri: geo_types::Geometry = Triangle::new(
        coord! { x: 0., y: 0. },
        coord! { x: 1., y: 0. },
        coord! { x: 0., y: 1. },
    )
    .into();
    let o = DecodeOptions::new();
    let p = Options::default();
    for (g, ty) in [(line, "LineString"), (rect, "Polygon"), (tri, "Polygon")] {
        let back = geotini::decode_geo_types(&geotini::encode_geo_types(&g, &p).unwrap(), &o).unwrap();
        let back = Geometry::from(&back);
        assert_eq!(format!("{:?}", back.geometry_type()), ty);
        assert!(same(&back, &Geometry::from(&g)));
    }
}

#[cfg(feature = "geojson")]
#[test]
fn geojson_every_vector() {
    use geotini::{decode_geojson as decode, encode_geojson as encode};
    let mut failures = Vec::new();
    let (mut parsed, mut unparsed) = (0, 0);
    for c in cases() {
        let gj = decode(&c.string, &c.options).unwrap();
        let back = Geometry::try_from(&gj).unwrap();
        if !same(&back, &c.geometry) {
            failures.push(format!("{}: {back:?}", c.string));
        }
        let s = encode(&gj, &c.canonical_options).unwrap();
        if s != c.canonical {
            failures.push(format!("{}: canonical {s}, expected {}", c.string, c.canonical));
        }
        // The vector's GeoJSON through geojson's own parser. It refuses two
        // shapes it writes itself: an empty Point ("coordinates": []) and a
        // MultiPolygon whose first polygon is empty.
        if let Some(j) = &c.json {
            let r = serde_json::from_value::<geojson::Geometry>(j.clone());
            if geojson_refuses(&c.geometry) {
                assert!(r.is_err(), "geojson parses this now: {}", c.string);
                unparsed += 1;
                continue;
            }
            let gj = r.unwrap_or_else(|e| panic!("{}: {e} {j}", c.string));
            if encode(&gj, &c.canonical_options).as_deref() != Ok(c.canonical.as_str()) {
                failures.push(format!("{}: parsed by geojson, encodes differently", c.string));
            }
            parsed += 1;
        }
    }
    assert!(
        failures.is_empty(),
        "{} failures:\n{}",
        failures.len(),
        failures[..failures.len().min(20)].join("\n")
    );
    println!("geojson: {parsed} parsed by geojson, {unparsed} it refuses");
    assert!(parsed > 3200 && unparsed > 10);
}

#[cfg(feature = "geojson")]
fn geojson_refuses(g: &Geometry) -> bool {
    match g {
        Geometry::Point(None) => true,
        Geometry::MultiPolygon(v) => v.first().is_some_and(Vec::is_empty),
        Geometry::GeometryCollection(v) => v.iter().any(geojson_refuses),
        _ => false,
    }
}

#[cfg(feature = "geojson")]
#[test]
fn geojson_refuses_bad_positions() {
    let one: geojson::Geometry = serde_json::from_str(r#"{"type":"LineString","coordinates":[[1]]}"#).unwrap();
    let five: geojson::Geometry = serde_json::from_str(r#"{"type":"Point","coordinates":[1,2,3,4,5]}"#).unwrap();
    let mixed: geojson::Geometry =
        serde_json::from_str(r#"{"type":"LineString","coordinates":[[1,2],[1,2,3]]}"#).unwrap();
    for g in [one, five, mixed] {
        assert_eq!(
            geotini::encode_geojson(&g, &Options::default()),
            Err(Error::DimensionMismatch)
        );
    }
}

#[cfg(feature = "serde")]
#[test]
fn serde_every_vector() {
    let mut n = 0;
    for c in cases() {
        let Some(j) = &c.json else { continue };
        let g: Geometry = serde_json::from_value(j.clone()).unwrap();
        assert!(same(&g, &c.geometry), "{}: {g:?}", c.string);
        let text = serde_json::to_string(&c.geometry).unwrap();
        let back: Geometry = serde_json::from_str(&text).unwrap();
        assert!(same(&back, &c.geometry), "{}: {text}", c.string);
        n += 1;
    }
    assert!(n > 3400);
}

/// Every refusal of the vectors comes out of the adapters with the code the
/// decoder gives, with the case's decoder options.
#[cfg(any(feature = "geo-types", feature = "geojson"))]
#[test]
fn refusals_keep_their_codes() {
    let mut n = 0;
    for c in vectors("invalid.json") {
        let s = c["string"].as_str().unwrap();
        let o = decode_options(&c);
        let Err(want) = decode_with(s, &o) else { continue };
        #[cfg(feature = "geo-types")]
        {
            assert_eq!(geotini::decode_geo_types(s, &o), Err(want), "{s}");
            assert_eq!(geotini::decode_geo_types_xy(s, &o), Err(want), "{s}");
        }
        #[cfg(feature = "geojson")]
        assert_eq!(geotini::decode_geojson(s, &o), Err(want), "{s}");
        n += 1;
    }
    assert!(n > 3000);
}

#[cfg(any(feature = "geo-types", feature = "geojson"))]
#[test]
fn decoder_options_reach_the_decoder() {
    let plain = "U6-EgwypdYOSOLEubRTJXU";
    let poly = decode_with(plain, &DecodeOptions::new()).unwrap();
    let checked = geotini::encode(&poly, &Options::default().with_checksum(true.into())).unwrap();
    let require = DecodeOptions::new().with_required_checksum(true);
    let short = DecodeOptions::new().with_max_length(Some(plain.len() - 1));
    let few = DecodeOptions::new().with_max_positions(Some(2));
    #[cfg(feature = "geo-types")]
    {
        use geotini::{decode_geo_types as decode, decode_geo_types_xy as decode_xy};
        assert!(decode(&checked, &require).is_ok());
        assert_eq!(decode(plain, &require), Err(Error::Checksum));
        assert_eq!(decode(plain, &short), Err(Error::LimitExceeded));
        assert_eq!(decode(plain, &few), Err(Error::LimitExceeded));
        assert_eq!(decode_xy(plain, &few), Err(Error::LimitExceeded));
        assert!(decode(plain, &DecodeOptions::new().with_max_length(Some(plain.len()))).is_ok());
    }
    #[cfg(feature = "geojson")]
    {
        use geotini::decode_geojson as decode;
        assert!(decode(&checked, &require).is_ok());
        assert_eq!(decode(plain, &require), Err(Error::Checksum));
        assert_eq!(decode(plain, &short), Err(Error::LimitExceeded));
        assert_eq!(decode(plain, &few), Err(Error::LimitExceeded));
    }
}

/// The batch functions give what a loop over the scalar ones gives, and the
/// index of the item that failed.
#[cfg(any(feature = "geo-types", feature = "geojson"))]
#[test]
fn batches_match_the_scalar_calls() {
    let all = cases();
    let strings: Vec<&str> = all
        .iter()
        .filter(|c| !has_zm(&c.geometry) && !has_empty_point(&c.geometry) && c.options == DecodeOptions::new())
        .map(|c| c.string.as_str())
        .collect();
    assert!(strings.len() > 1000);
    let o = DecodeOptions::new();
    let p = Options::precision(7).with_favor(Favor::Size);
    #[cfg(feature = "geo-types")]
    {
        use geotini::{
            decode_geo_types as decode, decode_geo_types_all as decode_all, encode_geo_types as encode,
            encode_geo_types_all as encode_all,
        };
        let many = decode_all(&strings, &o).unwrap();
        let one: Vec<_> = strings.iter().map(|s| decode(s, &o).unwrap()).collect();
        assert_eq!(many, one);
        let fits: Vec<_> = many.into_iter().filter(|g| encode(g, &p).is_ok()).collect();
        let enc: Vec<_> = fits.iter().map(|g| encode(g, &p).unwrap()).collect();
        assert_eq!(encode_all(&fits, &p).unwrap(), enc);
        let mut bad = strings.clone();
        bad[7] = "DZqSC6hP+";
        assert_eq!(decode_all(&bad, &o).unwrap_err().index, 7);
        assert_eq!(decode_all(&bad, &o).unwrap_err().error, Error::BadCharacter);
    }
    #[cfg(feature = "geojson")]
    {
        use geotini::{
            decode_geojson as decode, decode_geojson_all as decode_all, encode_geojson as encode,
            encode_geojson_all as encode_all,
        };
        let many = decode_all(&strings, &o).unwrap();
        let one: Vec<_> = strings.iter().map(|s| decode(s, &o).unwrap()).collect();
        assert_eq!(many, one);
        let fits: Vec<_> = many.into_iter().filter(|g| encode(g, &p).is_ok()).collect();
        let enc: Vec<_> = fits.iter().map(|g| encode(g, &p).unwrap()).collect();
        assert_eq!(encode_all(&fits, &p).unwrap(), enc);
        let mut bad = strings.clone();
        bad[3] = "";
        assert_eq!(decode_all(&bad, &o).unwrap_err().index, 3);
    }
}
