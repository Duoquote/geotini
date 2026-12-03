#![allow(dead_code)]
//! Random geometries shaped to reach every branch of the encoder: GPS-like
//! walks, straight lines (slope modes), right-angle buildings (ortho),
//! repeated points (sparse and all-zero blocks), long jumps, values near
//! the 32-bit and 2^50 limits, first points off the globe (wide strings),
//! and Z and M.

use geotini::{Checksum, Coords, Dim, Favor, Geometry, Options, Position};
use serde_json::{json, Value};

pub struct Rng(pub u64);

impl Rng {
    pub fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    pub fn below(&mut self, n: u64) -> u64 {
        if n == 0 {
            0
        } else {
            self.next() % n
        }
    }
    pub fn unit(&mut self) -> f64 {
        (self.next() >> 11) as f64 / (1u64 << 53) as f64
    }
    pub fn chance(&mut self, p: f64) -> bool {
        self.unit() < p
    }
    pub fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.unit()
    }
    pub fn pick<T: Copy>(&mut self, v: &[T]) -> T {
        v[self.below(v.len() as u64) as usize]
    }
}

pub fn options(r: &mut Rng) -> Options {
    let precision = if r.chance(0.7) {
        r.pick(&[5u8, 6, 7])
    } else {
        r.below(16) as u8
    };
    Options {
        precision,
        z_precision: r.chance(0.5).then(|| r.below(16) as u8),
        m_precision: r.chance(0.5).then(|| r.below(8) as u8),
        checksum: r.pick(&[
            Checksum::None,
            Checksum::None,
            Checksum::None,
            Checksum::Short,
            Checksum::Full,
        ]),
        favor: r.pick(&[Favor::Default, Favor::Default, Favor::Size, Favor::Speed]),
    }
}

/// Quantizes to a grid sometimes, so values hit exact steps and ties.
fn snap(r: &mut Rng, v: f64, prec: u8) -> f64 {
    if r.chance(0.3) {
        let f = 10f64.powi(prec.min(9) as i32);
        let half = if r.chance(0.2) { 0.5 } else { 0.0 };
        ((v * f).round() + half) / f
    } else {
        v
    }
}

/// `n` positions `[lng, lat]` (plus Z and M for `dim`) in some style.
pub fn path(r: &mut Rng, n: usize, prec: u8, dim: usize, closed: bool) -> Vec<Vec<f64>> {
    let style = r.below(12);
    let scale = 10f64.powi(-(prec.min(12) as i32));
    let (mut x, mut y) = match r.below(10) {
        0 => (r.range(-180.0, 180.0), r.range(-90.0, 90.0)),
        1 => (r.pick(&[-180.0, 180.0, 0.0]), r.pick(&[-90.0, 90.0, 0.0])),
        _ => (r.range(-10.0, 30.0), r.range(35.0, 60.0)),
    };
    let step = scale * 10f64.powf(r.range(0.0, 5.0));
    let (mut dx, mut dy) = (r.range(-1.0, 1.0) * step, r.range(-1.0, 1.0) * step);
    let angle = r.range(0.0, std::f64::consts::TAU);
    let (mut z, mut m) = (r.range(-100.0, 3000.0), r.range(0.0, 1e6));
    let zstep = r.range(0.0, 10.0);
    let mut out = Vec::with_capacity(n + 1);
    let body = if closed && n > 1 { n - 1 } else { n };
    for i in 0..body {
        let mut p = vec![snap(r, x, prec), snap(r, y, prec)];
        if dim > 2 {
            p.push(snap(r, z, prec));
        }
        if dim > 3 {
            p.push(m);
        }
        out.push(p);
        match style {
            // GPS-like walk.
            0 | 1 => {
                dx += r.range(-0.3, 0.3) * step;
                dy += r.range(-0.3, 0.3) * step;
                x += dx;
                y += dy;
            }
            // Straight line with a little noise: slope modes.
            2 | 3 => {
                x += angle.cos() * step + r.range(-0.05, 0.05) * scale;
                y += angle.sin() * step + r.range(-0.05, 0.05) * scale;
            }
            // Right angles, rotated: ortho.
            4 | 5 => {
                let len = step * r.range(0.5, 3.0);
                let a = angle + (i as f64) * std::f64::consts::FRAC_PI_2 * if r.chance(0.8) { 1.0 } else { -1.0 };
                x += a.cos() * len;
                y += a.sin()
                    * len
                    * if r.chance(0.5) {
                        (y.to_radians().cos()).max(0.1).recip()
                    } else {
                        1.0
                    };
            }
            // Repeated points: sparse and all-zero blocks.
            6 => {
                if r.chance(0.2) {
                    x += r.range(-1.0, 1.0) * step;
                    y += r.range(-1.0, 1.0) * step;
                }
            }
            // Long jumps.
            7 => {
                x += r.range(-1.0, 1.0) * 10f64.powf(r.range(-6.0, 2.5));
                y += r.range(-1.0, 1.0) * 10f64.powf(r.range(-6.0, 2.0));
            }
            // A circle.
            8 => {
                let t = angle + i as f64 * 0.3;
                x += t.cos() * step;
                y += t.sin() * step;
            }
            // Big values: near the 32-bit limit and past it.
            9 => {
                let lim = 2147483647.0 * scale;
                x = r.range(-1.0, 1.0) * lim * r.pick(&[0.5, 0.99, 0.9999, 1.0, 1.01, 2.0]);
                y = r.range(-1.0, 1.0) * lim * r.pick(&[0.5, 0.99, 1.0, 1.5]);
            }
            // Tiny steps, one axis at a time.
            10 => {
                if r.chance(0.5) {
                    x += r.range(-3.0, 3.0).round() * scale;
                } else {
                    y += r.range(-3.0, 3.0).round() * scale;
                }
            }
            _ => {
                x += r.range(-1.0, 1.0) * step * 30.0;
                y += r.range(-1.0, 1.0) * step * 30.0;
            }
        }
        z += zstep * r.range(-1.0, 1.0);
        m += if r.chance(0.9) { 1.0 } else { r.range(0.0, 1000.0) };
    }
    if closed && n > 1 {
        let first = out[0].clone();
        out.push(first);
    }
    out
}

fn len(r: &mut Rng) -> usize {
    match r.below(10) {
        0 => 0,
        1 => 1,
        2..=5 => 2 + r.below(17) as usize,
        6 | 7 => 18 + r.below(60) as usize,
        8 => 60 + r.below(200) as usize,
        _ => 1 + r.below(40) as usize,
    }
}

pub fn coords(v: &[Vec<f64>], dim: usize) -> Coords {
    let mut c = Coords::new(Dim::from_size(dim).unwrap());
    for p in v {
        c.push(p).unwrap();
    }
    c
}

fn ring(r: &mut Rng, prec: u8, dim: usize) -> Coords {
    let n = match r.below(4) {
        0 => 5,
        1 => 4,
        _ => len(r).max(4),
    };
    let closed = !r.chance(0.05);
    coords(&path(r, n, prec, dim, closed), dim)
}

pub fn geometry(r: &mut Rng, prec: u8, dim: usize, depth: u32) -> Geometry {
    let t = if depth > 2 { r.below(6) } else { r.below(7) };
    match t {
        0 => {
            if r.chance(0.1) {
                Geometry::Point(None)
            } else {
                Geometry::Point(Position::from_slice(&path(r, 1, prec, dim, false)[0]))
            }
        }
        1 => {
            let n = len(r);
            let closed = r.chance(0.2);
            Geometry::LineString(coords(&path(r, n, prec, dim, closed), dim))
        }
        2 => Geometry::Polygon((0..r.pick(&[0, 1, 1, 1, 2, 3])).map(|_| ring(r, prec, dim)).collect()),
        3 => {
            let n = len(r);
            Geometry::MultiPoint(coords(&path(r, n, prec, dim, false), dim))
        }
        4 => Geometry::MultiLineString(
            (0..r.below(5))
                .map(|_| {
                    let n = len(r);
                    let closed = r.chance(0.2);
                    coords(&path(r, n, prec, dim, closed), dim)
                })
                .collect(),
        ),
        5 => Geometry::MultiPolygon(
            (0..r.below(4))
                .map(|_| (0..r.pick(&[0, 1, 1, 2])).map(|_| ring(r, prec, dim)).collect())
                .collect(),
        ),
        _ => Geometry::GeometryCollection((0..r.below(4)).map(|_| geometry(r, prec, dim, depth + 1)).collect()),
    }
}

pub fn dim(r: &mut Rng) -> usize {
    match r.below(10) {
        0 => 3,
        1 => 4,
        _ => 2,
    }
}

// ---------------------------------------------------------------- to JSON

fn c_json(c: &Coords) -> Value {
    Value::Array(c.iter().map(|p| json!(p)).collect())
}

pub fn to_json(g: &Geometry) -> Value {
    match g {
        Geometry::Point(p) => json!({"type": "Point", "coordinates": p.map_or(vec![], |p| p.as_slice().to_vec())}),
        Geometry::MultiPoint(c) => json!({"type": "MultiPoint", "coordinates": c_json(c)}),
        Geometry::LineString(c) => json!({"type": "LineString", "coordinates": c_json(c)}),
        Geometry::MultiLineString(v) => {
            json!({"type": "MultiLineString", "coordinates": v.iter().map(c_json).collect::<Vec<_>>()})
        }
        Geometry::Polygon(v) => json!({"type": "Polygon", "coordinates": v.iter().map(c_json).collect::<Vec<_>>()}),
        Geometry::MultiPolygon(v) => json!({"type": "MultiPolygon", "coordinates":
            v.iter().map(|p| p.iter().map(c_json).collect::<Vec<_>>()).collect::<Vec<_>>()}),
        Geometry::GeometryCollection(v) => {
            json!({"type": "GeometryCollection", "geometries": v.iter().map(to_json).collect::<Vec<_>>()})
        }
    }
}

pub fn options_json(o: &Options) -> Value {
    let mut v = json!({"precision": o.precision});
    if let Some(z) = o.z_precision {
        v["zPrecision"] = json!(z);
    }
    if let Some(m) = o.m_precision {
        v["mPrecision"] = json!(m);
    }
    match o.checksum {
        Checksum::Full => v["checksum"] = json!(true),
        Checksum::Short => v["checksum"] = json!("short"),
        Checksum::None => {}
    }
    match o.favor {
        Favor::Size => v["favor"] = json!("size"),
        Favor::Speed => v["favor"] = json!("speed"),
        Favor::Default => {}
    }
    v
}
