//! Arbitrary geometries and options: the encoder writes a string or refuses
//! the input with an encoding error, never panics, and the string decodes
//! to the input rounded to the precision.
#![no_main]

use arbitrary::{Arbitrary, Result, Unstructured};
use geotini::{canonical, decode, encode, Checksum, Coords, Dim, Error, Favor, Geometry, Options, Position};
use libfuzzer_sys::fuzz_target;

fn value(u: &mut Unstructured) -> Result<f64> {
    // Mostly plausible coordinates, sometimes any double at all.
    Ok(match u.int_in_range(0..=9)? {
        0 => f64::arbitrary(u)?,
        1 => i32::arbitrary(u)? as f64 * 1e-5,
        2 => (i16::arbitrary(u)? as f64) * 0.5,
        _ => (u.int_in_range(-18_000_000..=18_000_000)? as f64) * 1e-5 + (u8::arbitrary(u)? as f64) * 1e-9,
    })
}

fn coords(u: &mut Unstructured, dim: Dim, max: usize, closed: bool) -> Result<Coords> {
    let n = u.int_in_range(0..=max)?;
    let mut c = Coords::with_capacity(dim, n + 1);
    let mut first = None;
    for _ in 0..n {
        let p: Vec<f64> = (0..dim.size()).map(|_| value(u)).collect::<Result<_>>()?;
        first.get_or_insert_with(|| p.clone());
        c.push(&p).ok();
    }
    if closed {
        if let Some(p) = first {
            c.push(&p).ok();
        }
    }
    Ok(c)
}

fn geometry(u: &mut Unstructured, dim: Dim, depth: u32) -> Result<Geometry> {
    let max = if depth > 2 { 5 } else { 6 };
    Ok(match u.int_in_range(0..=max)? {
        0 => {
            let c = coords(u, dim, 1, false)?;
            Geometry::Point(c.get(0).and_then(Position::from_slice))
        }
        1 => {
            let closed = bool::arbitrary(u)?;
            Geometry::LineString(coords(u, dim, 80, closed)?)
        }
        2 => Geometry::MultiPoint(coords(u, dim, 40, false)?),
        3 => Geometry::Polygon((0..u.int_in_range(0..=3)?).map(|_| coords(u, dim, 20, true)).collect::<Result<_>>()?),
        4 => Geometry::MultiLineString((0..u.int_in_range(0..=4)?).map(|_| coords(u, dim, 20, false)).collect::<Result<_>>()?),
        5 => Geometry::MultiPolygon(
            (0..u.int_in_range(0..=3)?)
                .map(|_| (0..u.int_in_range(0..=2)?).map(|_| coords(u, dim, 12, true)).collect::<Result<Vec<_>>>())
                .collect::<Result<_>>()?,
        ),
        _ => Geometry::GeometryCollection(
            (0..u.int_in_range(0..=3)?).map(|_| geometry(u, dim, depth + 1)).collect::<Result<_>>()?,
        ),
    })
}

fn q(x: f64, p: u8) -> f64 {
    let f = 10f64.powi(p as i32);
    let v = x * f;
    let a = v.abs();
    let fl = a.floor();
    let r = if a - fl >= 0.5 { fl + 1.0 } else { fl };
    ((if v < 0.0 { -r } else { r }) + 0.0) / f
}

fn quantized(g: &Geometry, ps: [u8; 4]) -> Geometry {
    let c = |c: &Coords| {
        let d = c.dim().size();
        Coords::from_flat(c.dim(), c.as_flat().iter().enumerate().map(|(i, &x)| q(x, ps[i % d])).collect()).unwrap()
    };
    match g {
        Geometry::Point(p) => Geometry::Point(p.and_then(|p| {
            let v: Vec<f64> = p.as_slice().iter().enumerate().map(|(i, &x)| q(x, ps[i])).collect();
            Position::from_slice(&v)
        })),
        Geometry::MultiPoint(v) => Geometry::MultiPoint(c(v)),
        Geometry::LineString(v) => Geometry::LineString(c(v)),
        Geometry::MultiLineString(v) => Geometry::MultiLineString(v.iter().map(c).collect()),
        Geometry::Polygon(v) => Geometry::Polygon(v.iter().map(c).collect()),
        Geometry::MultiPolygon(v) => Geometry::MultiPolygon(v.iter().map(|r| r.iter().map(c).collect()).collect()),
        Geometry::GeometryCollection(v) => Geometry::GeometryCollection(v.iter().map(|g| quantized(g, ps)).collect()),
    }
}

/// Empty sequences of any dimension are the same.
fn same(a: &Geometry, b: &Geometry) -> bool {
    format!("{a:?}").replace("Xyzm", "Xy").replace("Xyz", "Xy") == format!("{b:?}").replace("Xyzm", "Xy").replace("Xyz", "Xy")
}

fuzz_target!(|data: &[u8]| {
    let mut u = Unstructured::new(data);
    let Ok(dim) = u.choose(&[Dim::Xy, Dim::Xy, Dim::Xyz, Dim::Xyzm]).copied() else { return };
    let Ok(g) = geometry(&mut u, dim, 0) else { return };
    let o = Options {
        precision: u.int_in_range(0..=15).unwrap_or(5),
        z_precision: u.int_in_range(0..=15).ok(),
        m_precision: u.int_in_range(0..=15).ok(),
        checksum: [Checksum::None, Checksum::Short, Checksum::Full][u8::arbitrary(&mut u).unwrap_or(0) as usize % 3],
        favor: *u.choose(&[Favor::Default, Favor::Size, Favor::Speed]).unwrap_or(&Favor::Default),
    };
    match encode(&g, &o) {
        Ok(s) => {
            let back = decode(&s).expect("the encoder's string decodes");
            let ps = [o.precision, o.precision, o.z_precision.unwrap_or(o.precision), o.m_precision.unwrap_or(o.precision)];
            assert!(same(&back, &quantized(&g, ps)), "{s}");
            // Every encoder's string has the canonical encoder's as its
            // canonical string.
            let size = Options { favor: Favor::Size, ..o };
            let c = encode(&g, &size).expect("the canonical encoder takes what the others take");
            assert_eq!(canonical(&s).as_ref(), Ok(&c), "{s}");
        }
        Err(e) => assert!(
            matches!(e, Error::InvalidCoordinate | Error::CoordinateTooLarge | Error::DimensionMismatch),
            "{e:?}"
        ),
    }
});
