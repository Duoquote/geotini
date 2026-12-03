//! Round trips: decoding an encoded geometry gives back exactly its
//! coordinates rounded to the precision, for every type, dimension, option
//! and encoder, through every API.

mod common;

use common::gen::{self, Rng};
use geotini::*;

/// Rounds half away from zero to `p` decimals, the way the format does.
fn q(x: f64, p: u8) -> f64 {
    let f = 10f64.powi(p as i32);
    let v = x * f;
    let a = v.abs();
    let fl = a.floor();
    let r = if a - fl >= 0.5 { fl + 1.0 } else { fl };
    let r = if v < 0.0 { -r } else { r };
    (r + 0.0) / f
}

fn quantize_coords(c: &Coords, o: &Options) -> Coords {
    let ps = [
        o.precision,
        o.precision,
        o.z_precision.unwrap_or(o.precision),
        o.m_precision.unwrap_or(o.precision),
    ];
    let mut out = Coords::new(c.dim());
    for p in c.iter() {
        let v: Vec<f64> = p.iter().enumerate().map(|(i, &x)| q(x, ps[i])).collect();
        out.push(&v).unwrap();
    }
    out
}

fn quantize(g: &Geometry, o: &Options) -> Geometry {
    let c = |c: &Coords| quantize_coords(c, o);
    match g {
        Geometry::Point(p) => Geometry::Point(p.map(|p| {
            Position::from_slice(
                quantize_coords(&Coords::from_flat(p.dim(), p.as_slice().to_vec()).unwrap(), o).as_flat(),
            )
            .unwrap()
        })),
        Geometry::MultiPoint(v) => Geometry::MultiPoint(c(v)),
        Geometry::LineString(v) => Geometry::LineString(c(v)),
        Geometry::MultiLineString(v) => Geometry::MultiLineString(v.iter().map(c).collect()),
        Geometry::Polygon(v) => Geometry::Polygon(v.iter().map(c).collect()),
        Geometry::MultiPolygon(v) => Geometry::MultiPolygon(v.iter().map(|p| p.iter().map(c).collect()).collect()),
        Geometry::GeometryCollection(v) => Geometry::GeometryCollection(v.iter().map(|g| quantize(g, o)).collect()),
    }
}

/// Exact equality of every double, with empty sequences of any dimension
/// equal.
fn same(a: &Geometry, b: &Geometry) -> bool {
    let sc = |x: &Coords, y: &Coords| {
        (x.is_empty() && y.is_empty())
            || (x.dim() == y.dim()
                && x.as_flat().len() == y.as_flat().len()
                && x.as_flat()
                    .iter()
                    .zip(y.as_flat())
                    .all(|(p, q)| p.to_bits() == q.to_bits()))
    };
    let sv = |x: &[Coords], y: &[Coords]| x.len() == y.len() && x.iter().zip(y).all(|(p, q)| sc(p, q));
    match (a, b) {
        (Geometry::Point(x), Geometry::Point(y)) => match (x, y) {
            (None, None) => true,
            (Some(x), Some(y)) => {
                x.as_slice()
                    .iter()
                    .zip(y.as_slice())
                    .all(|(p, q)| p.to_bits() == q.to_bits())
                    && x.dim() == y.dim()
            }
            _ => false,
        },
        (Geometry::MultiPoint(x), Geometry::MultiPoint(y)) | (Geometry::LineString(x), Geometry::LineString(y)) => {
            sc(x, y)
        }
        (Geometry::MultiLineString(x), Geometry::MultiLineString(y)) | (Geometry::Polygon(x), Geometry::Polygon(y)) => {
            sv(x, y)
        }
        (Geometry::MultiPolygon(x), Geometry::MultiPolygon(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| sv(p, q))
        }
        (Geometry::GeometryCollection(x), Geometry::GeometryCollection(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q))
        }
        _ => false,
    }
}

/// True for the inputs whose rings start at |lat| >= 7.5e8 units at
/// precision 0, where the JavaScript encoder's cos2Int wraps (see the
/// `precision_0_far_rings` test). Mirrored on purpose; kept out of the
/// general round trip.
fn far_ring_at_p0(g: &Geometry, p: u8) -> bool {
    if p != 0 {
        return false;
    }
    let big = |c: &Coords| c.iter().any(|v| v[1].abs() * 256.0 >= 2f64.powi(31) * 90.0);
    match g {
        Geometry::Polygon(v) | Geometry::MultiLineString(v) => v.iter().any(big),
        Geometry::MultiPolygon(v) => v.iter().flatten().any(big),
        Geometry::LineString(c) | Geometry::MultiPoint(c) => big(c),
        Geometry::GeometryCollection(v) => v.iter().any(|g| far_ring_at_p0(g, p)),
        Geometry::Point(_) => false,
    }
}

#[test]
fn random_geometries_round_trip() {
    let mut r = Rng(42);
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let (mut ok, mut refused) = (0, 0);
    for i in 0..30_000 {
        let o = gen::options(&mut r);
        let dim = gen::dim(&mut r);
        let g = gen::geometry(&mut r, o.precision, dim, 0);
        if far_ring_at_p0(&g, o.precision) {
            continue;
        }
        let s = match enc.encode(&g, &o) {
            Ok(s) => s,
            Err(Error::CoordinateTooLarge) => {
                refused += 1;
                continue;
            }
            Err(e) => panic!("case {i}: {e}"),
        };
        let back = dec
            .decode(&s)
            .unwrap_or_else(|e| panic!("case {i}: {s} refused with {e}"));
        let want = quantize(&g, &o);
        assert!(same(&back, &want), "case {i} {o:?}\n{s}\n got {back:?}\nwant {want:?}");
        ok += 1;
    }
    assert!(ok > 25_000, "{ok} round trips, {refused} refused");
}

#[test]
fn lines_round_trip_and_match_linestrings() {
    let mut r = Rng(7);
    for i in 0..10_000 {
        let o = gen::options(&mut r);
        let n = r.pick(&[0usize, 1, 2, 5, 17, 18, 19, 64, 65, 300]);
        let closed = r.chance(0.2);
        let pts = gen::path(&mut r, n, o.precision, 2, closed);
        let latlng: Vec<[f64; 2]> = pts.iter().map(|p| [p[1], p[0]]).collect();
        let s = match encode_line(&latlng, &o) {
            Ok(s) => s,
            Err(Error::CoordinateTooLarge) => continue,
            Err(e) => panic!("case {i}: {e}"),
        };
        if o.checksum == Checksum::None {
            let back = decode_line(&s).unwrap_or_else(|e| panic!("case {i}: {s}: {e}"));
            assert_eq!(back.len(), latlng.len());
            for (a, b) in back.iter().zip(&latlng) {
                assert_eq!(a[0].to_bits(), q(b[0], o.precision).to_bits(), "case {i}");
                assert_eq!(a[1].to_bits(), q(b[1], o.precision).to_bits(), "case {i}");
            }
        }
        // The same points decode the same through decode() too.
        let g = decode(&s).unwrap();
        let Geometry::LineString(c) = g else {
            panic!("not a LineString")
        };
        assert_eq!(c.len(), latlng.len());
    }
}

#[test]
fn every_type_empty_and_minimal() {
    let o = Options::default();
    let p = |x: f64, y: f64| [x, y];
    let cases = vec![
        Geometry::Point(None),
        Geometry::Point(Some(Position::xy(13.40495, 52.52001))),
        Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))),
        Geometry::Point(Some(Position::xyzm(1.0, 2.0, 3.0, 4.0))),
        Geometry::LineString(Coords::new(Dim::Xy)),
        Geometry::LineString(Coords::from(vec![p(1.0, 2.0)])),
        Geometry::LineString(Coords::from(vec![p(1.0, 2.0), p(1.0, 2.0)])),
        Geometry::MultiPoint(Coords::new(Dim::Xy)),
        Geometry::MultiPoint(Coords::from(vec![p(1.0, 2.0), p(1.0, 2.0)])),
        Geometry::Polygon(vec![]),
        Geometry::Polygon(vec![Coords::from(vec![p(0.0, 0.0), p(1.0, 0.0), p(1.0, 1.0)])]),
        Geometry::MultiLineString(vec![]),
        Geometry::MultiLineString(vec![Coords::new(Dim::Xy), Coords::from(vec![p(5.0, 5.0)])]),
        Geometry::MultiPolygon(vec![]),
        Geometry::MultiPolygon(vec![vec![]]),
        Geometry::GeometryCollection(vec![]),
        Geometry::GeometryCollection(vec![Geometry::GeometryCollection(vec![Geometry::Point(None)])]),
    ];
    for g in &cases {
        for prec in [0u8, 5, 7, 8, 13] {
            for favor in [Favor::Default, Favor::Size, Favor::Speed] {
                for checksum in [Checksum::None, Checksum::Short, Checksum::Full] {
                    let o = Options {
                        precision: prec,
                        favor,
                        checksum,
                        ..o
                    };
                    let s = encode(g, &o).unwrap();
                    let back = decode(&s).unwrap();
                    assert!(same(&back, &quantize(g, &o)), "{g:?} {o:?}: {s} -> {back:?}");
                }
            }
        }
    }
}

#[test]
fn collections_nest_32_deep_and_no_deeper() {
    let mut g = Geometry::Point(Some(Position::xy(1.0, 2.0)));
    for _ in 0..32 {
        g = Geometry::GeometryCollection(vec![g]);
    }
    let s = encode(&g, &Options::default()).unwrap();
    assert!(same(&decode(&s).unwrap(), &g));
    let g = Geometry::GeometryCollection(vec![g]);
    assert_eq!(encode(&g, &Options::default()), Err(Error::TooDeep));
}

#[test]
fn invalid_input_is_refused() {
    let o = Options::default();
    let line = |v: f64| Geometry::LineString(Coords::from(vec![[0.0, 0.0], [v, 1.0]]));
    assert_eq!(encode(&line(f64::NAN), &o), Err(Error::InvalidCoordinate));
    assert_eq!(encode(&line(f64::INFINITY), &o), Err(Error::InvalidCoordinate));
    assert_eq!(encode(&line(1e300), &o), Err(Error::CoordinateTooLarge));
    assert_eq!(encode(&line(1e308), &o), Err(Error::InvalidCoordinate));
    assert_eq!(encode(&line(2e10), &o), Err(Error::CoordinateTooLarge));
    assert_eq!(
        encode(&line(1.0), &Options::precision(16)),
        Err(Error::InvalidPrecision)
    );
    let mixed = Geometry::MultiLineString(vec![
        Coords::from(vec![[0.0, 0.0]]),
        Coords::from(vec![[0.0, 0.0, 1.0]]),
    ]);
    assert_eq!(encode(&mixed, &o), Err(Error::DimensionMismatch));
    let mut out = String::from("keep");
    assert!(encode_into(&line(f64::NAN), &o, &mut out).is_err());
    assert_eq!(out, "keep");
}

#[test]
fn encode_into_appends() {
    let g = Geometry::Point(Some(Position::xy(13.40495, 52.52001)));
    let mut out = String::from("x=");
    encode_into(&g, &Options::default(), &mut out).unwrap();
    assert_eq!(out, "x=DZqSC6hPP");
}

/// cos2Int follows SPEC.md section 9.4 exactly: a ring that starts off the
/// globe is planar (4096), with no 32-bit wrap, so ortho rings starting
/// hundreds of millions of units from the equator round trip at precision 0.
#[test]
fn precision_0_far_rings() {
    // Rotated rectangles with sides of thousands of units, so the frame's
    // perpendicular depends on cos2Int.
    let rect = |x0: f64, y0: f64| {
        let (a, b) = ([3000.0, 1300.0], [-1300.0, 3000.0]);
        Coords::from(vec![
            [x0, y0],
            [x0 + a[0], y0 + a[1]],
            [x0 + a[0] + b[0], y0 + a[1] + b[1]],
            [x0 + b[0], y0 + b[1]],
            [x0, y0],
        ])
    };
    let mode = |s: &str| {
        let v: u32 = s.bytes().take(4).fold(0, |acc, c| {
            let x = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
                .iter()
                .position(|&a| a == c)
                .unwrap();
            acc << 6 | x as u32
        });
        (v >> (24 - 17 - 3)) & 7 // the 3 bits after the 17-bit header
    };
    for y0 in [1.0e8, 7.0e8, 7.6e8, 1.0e9, 1.4e9, 1.6e9, 2.0e9] {
        let mut polys = vec![vec![rect(0.0, 0.0)]];
        polys.extend((0..20).map(|i| vec![rect(i as f64 * 9000.0, y0)]));
        let g = Geometry::MultiPolygon(polys);
        let s = encode(&g, &Options::precision(0)).unwrap();
        assert_eq!(mode(&s) >> 1, 0b11, "{y0}: expected ortho");
        let back = decode(&s).unwrap();
        assert!(
            same(&back, &quantize(&g, &Options::precision(0))),
            "{y0}: no round trip"
        );
    }
}

/// A binding can move encoders and decoders to other threads and share
/// borrowed arrays, for example while Python's GIL is released.
#[test]
fn types_are_send_and_sync() {
    fn send<T: Send>() {}
    fn sync<T: Sync>() {}
    send::<Encoder>();
    send::<Decoder>();
    send::<Geometry>();
    send::<RaggedArray>();
    sync::<Geometry>();
    sync::<RaggedRef<'static>>();
    sync::<Error>();
}

/// An empty LineString whose header declares Z was a second spelling of the
/// empty LineString, and is refused now (SPEC.md section 13). An empty
/// sequence of any dimension encodes without Z, compares equal to the 2D
/// one, and round trips.
#[test]
fn empty_sequences_compare_equal_whatever_their_dimension() {
    assert_eq!(decode("43xoQ"), Err(Error::NonCanonical));
    for dim in [Dim::Xy, Dim::Xyz, Dim::Xyzm] {
        let g = Geometry::LineString(Coords::new(dim));
        let s = encode(&g, &Options::default().with_z_precision(3)).unwrap();
        assert_eq!(s, "IQ");
        assert_eq!(decode(&s).unwrap(), g);
        assert_eq!(Decoder::new().peek(&s).unwrap().dim, Dim::Xy);
    }
}

/// A line with Z and M keeps their own precisions, as encode does: the
/// header says so and the values round to them.
#[test]
fn lines_keep_z_and_m_precision() {
    let mut r = Rng(11);
    let (mut enc, mut dec) = (Encoder::new(), Decoder::new());
    for i in 0..3000 {
        let mut o = gen::options(&mut r);
        o.z_precision = Some(r.below(8) as u8);
        o.m_precision = r.chance(0.5).then(|| r.below(8) as u8);
        let dim = r.pick(&[3usize, 4]);
        let n = r.pick(&[1usize, 2, 5, 17, 18, 19, 64, 65, 300]);
        let pts = gen::path(&mut r, n, o.precision, dim, false);
        let flat: Vec<f64> = pts.iter().flatten().copied().collect();
        let mut s = String::new();
        match enc.encode_line_into(&flat, Dim::from_size(dim).unwrap(), &o, &mut s) {
            Ok(()) => {}
            Err(Error::CoordinateTooLarge) => continue,
            Err(e) => panic!("case {i}: {e}"),
        }
        let info = dec.peek(&s).unwrap();
        assert_eq!(info.z_precision, o.z_precision, "case {i}: {s}");
        if dim == 4 {
            assert_eq!(
                info.m_precision,
                Some(o.m_precision.unwrap_or(o.precision)),
                "case {i}: {s}"
            );
        }
        let mut back = Vec::new();
        dec.decode_line_into(&s, &mut back)
            .unwrap_or_else(|e| panic!("case {i}: {s}: {e}"));
        assert_eq!(back.len(), flat.len(), "case {i}");
        let ps = [
            o.precision,
            o.precision,
            o.z_precision.unwrap(),
            o.m_precision.unwrap_or(o.precision),
        ];
        for (j, (a, b)) in back.iter().zip(&flat).enumerate() {
            assert_eq!(a.to_bits(), q(*b, ps[j % dim]).to_bits(), "case {i}: {s} value {j}");
        }
    }
}
