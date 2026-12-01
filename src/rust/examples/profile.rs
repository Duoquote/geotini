//! Where decoding and encoding time goes, for tuning: a few variants of the
//! same work on the speed harness's data.
//!
//!     cargo run --release --example profile

#[path = "../benches/data.rs"]
mod data;

use geotini::*;
use std::hint::black_box;
use std::time::Instant;

fn time(label: &str, points: usize, mut f: impl FnMut()) {
    f();
    let mut v: Vec<f64> = (0..15)
        .map(|_| {
            let t = Instant::now();
            for _ in 0..20 {
                f();
            }
            t.elapsed().as_secs_f64() * 1e9 / (20 * points) as f64
        })
        .collect();
    v.sort_by(f64::total_cmp);
    println!("{label:40} {:7.1} ns/point", v[7]);
}

fn main() {
    let sets = data::geometry_sets();
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let o = Options::default();
    for s in &sets {
        println!("{}", s.name);
        let strings: Vec<String> = s.geometries.iter().map(|g| enc.encode(g, &o).unwrap()).collect();
        time("  peek (base64 + header)", s.points, || {
            for st in &strings {
                black_box(dec.peek(st).unwrap());
            }
        });
        time("  decode", s.points, || {
            for st in &strings {
                black_box(dec.decode(st).unwrap());
            }
        });
        let mut out = RaggedArray::new(s.geometries[0].geometry_type(), s.geometries[0].dim().unwrap()).unwrap();
        time("  decode_ragged_push", s.points, || {
            out.clear();
            for st in &strings {
                dec.decode_ragged_push(st, &mut out).unwrap();
            }
        });
        let decoded: Vec<Geometry> = strings.iter().map(|s| dec.decode(s).unwrap()).collect();
        time("  clone a decoded geometry (allocation)", s.points, || {
            for g in &decoded {
                black_box(g.clone());
            }
        });
        let mut text = String::new();
        time("  encode_into", s.points, || {
            for g in &s.geometries {
                text.clear();
                enc.encode_into(g, &o, &mut text).unwrap();
            }
        });
        let os = Options {
            favor: Favor::Size,
            ..o
        };
        time("  encode_into, favor size", s.points, || {
            for g in &s.geometries {
                text.clear();
                enc.encode_into(g, &os, &mut text).unwrap();
            }
        });
    }
}
