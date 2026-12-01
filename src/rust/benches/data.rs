//! Benchmark data, the same on every run: GPS-like tracks, short routes,
//! rotated building footprints, parcels with holes and multipolygons.
#![allow(dead_code)]

use geotini::{Coords, Geometry};

pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(seed)
    }
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.unit()
    }
}

/// A track in `[lat, lng]`: a walk with smooth turns and 5 to 20 m steps.
pub fn track(r: &mut Rng, n: usize) -> Vec<[f64; 2]> {
    let (mut lat, mut lng) = (r.range(40.0, 55.0), r.range(-5.0, 25.0));
    let mut heading = r.range(0.0, std::f64::consts::TAU);
    let mut v = Vec::with_capacity(n);
    for _ in 0..n {
        v.push([lat, lng]);
        heading += r.range(-0.3, 0.3);
        let step = r.range(0.00005, 0.0002);
        lat += heading.cos() * step;
        lng += heading.sin() * step / lat.to_radians().cos();
    }
    v
}

fn swap(v: &[[f64; 2]]) -> Coords {
    v.iter().map(|p| [p[1], p[0]]).collect()
}

/// A closed, rotated rectangle around `(lng, lat)`, GeoJSON order.
pub fn building(r: &mut Rng, lng: f64, lat: f64) -> Coords {
    let (w, h) = (r.range(0.0001, 0.0004), r.range(0.0001, 0.0003));
    let a = r.range(0.0, std::f64::consts::FRAC_PI_2);
    let k = 1.0 / lat.to_radians().cos();
    let (c, s) = (a.cos(), a.sin());
    let corners = [(0.0, 0.0), (w, 0.0), (w, h), (0.0, h), (0.0, 0.0)];
    corners
        .iter()
        .map(|&(x, y)| [lng + (x * c - y * s) * k, lat + x * s + y * c])
        .collect()
}

/// A ring of `n` points on a wobbly circle, closed.
pub fn ring(r: &mut Rng, lng: f64, lat: f64, radius: f64, n: usize) -> Coords {
    let mut v: Vec<[f64; 2]> = (0..n)
        .map(|i| {
            let t = i as f64 / n as f64 * std::f64::consts::TAU;
            let rr = radius * r.range(0.9, 1.1);
            [lng + t.cos() * rr * 1.5, lat + t.sin() * rr]
        })
        .collect();
    v.push(v[0]);
    v.into_iter().collect()
}

pub struct Set {
    pub name: &'static str,
    pub geometries: Vec<Geometry>,
    pub points: usize,
}

fn count(g: &Geometry) -> usize {
    match g {
        Geometry::Point(p) => p.is_some() as usize,
        Geometry::LineString(c) | Geometry::MultiPoint(c) => c.len(),
        Geometry::Polygon(v) | Geometry::MultiLineString(v) => v.iter().map(Coords::len).sum(),
        Geometry::MultiPolygon(v) => v.iter().flatten().map(Coords::len).sum(),
        Geometry::GeometryCollection(v) => v.iter().map(count).sum(),
    }
}

fn set(name: &'static str, geometries: Vec<Geometry>) -> Set {
    let points = geometries.iter().map(count).sum();
    Set {
        name,
        geometries,
        points,
    }
}

/// Lines in `[lat, lng]` order, for encode_line and the polyline crate.
pub fn lines(n: usize, len: usize) -> Vec<Vec<[f64; 2]>> {
    let mut r = Rng::new(len as u64);
    (0..n).map(|_| track(&mut r, len)).collect()
}

pub fn geometry_sets() -> Vec<Set> {
    let mut r = Rng::new(7);
    let buildings = (0..2000)
        .map(|_| {
            let (lng, lat) = (r.range(13.3, 13.5), r.range(52.45, 52.55));
            Geometry::Polygon(vec![building(&mut r, lng, lat)])
        })
        .collect();
    let parcels = (0..200)
        .map(|_| {
            let (lng, lat) = (r.range(2.2, 2.4), r.range(48.8, 48.9));
            let mut rings = vec![ring(&mut r, lng, lat, 0.002, 60)];
            rings.push(ring(&mut r, lng, lat, 0.0005, 20));
            rings.push(building(&mut r, lng + 0.001, lat));
            Geometry::Polygon(rings)
        })
        .collect();
    let multis = (0..50)
        .map(|_| {
            let (lng, lat) = (r.range(-5.0, 10.0), r.range(42.0, 50.0));
            Geometry::MultiPolygon(
                (0..20)
                    .map(|i| vec![ring(&mut r, lng + i as f64 * 0.01, lat, 0.003, 30)])
                    .collect(),
            )
        })
        .collect();
    let tracks = (0..50)
        .map(|_| Geometry::LineString(swap(&track(&mut r, 1000))))
        .collect();
    let tracks_z = (0..50)
        .map(|_| {
            let t = track(&mut r, 1000);
            let mut z = 300.0;
            let c: Coords = t
                .iter()
                .map(|p| {
                    z += r.range(-1.5, 1.5);
                    [p[1], p[0], (z * 10.0f64).round() / 10.0]
                })
                .collect();
            Geometry::LineString(c)
        })
        .collect();
    vec![
        set("buildings (Polygon, 5 points)", buildings),
        set("parcels (Polygon with 2 holes)", parcels),
        set("MultiPolygon (20 x 31 points)", multis),
        set("tracks (LineString, 1000 points)", tracks),
        set("tracks with Z (1000 points)", tracks_z),
    ]
}
