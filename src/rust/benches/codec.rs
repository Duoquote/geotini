//! Criterion benchmarks, with throughput in points: `cargo bench`.
//! examples/speed.rs prints the same kind of numbers as one table. Each
//! decode of a string has the decode of the same geometry's binary value
//! (SPEC.md section 23) next to it.

mod data;

use criterion::{criterion_group, criterion_main, BenchmarkId, Criterion, Throughput};
use geotini::*;
use std::hint::black_box;

fn geometries(c: &mut Criterion) {
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    for s in data::geometry_sets() {
        let mut g = c.benchmark_group(s.name);
        g.throughput(Throughput::Elements(s.points as u64));
        let strings: Vec<String> = s
            .geometries
            .iter()
            .map(|x| enc.encode(x, &Options::default()).unwrap())
            .collect();
        for favor in [Favor::Default, Favor::Speed, Favor::Size] {
            let o = Options::default().with_favor(favor);
            let mut out = String::new();
            g.bench_function(BenchmarkId::new("encode", format!("{favor:?}")), |b| {
                b.iter(|| {
                    for x in &s.geometries {
                        out.clear();
                        enc.encode_into(x, &o, &mut out).unwrap();
                    }
                })
            });
        }
        g.bench_function("decode", |b| {
            b.iter(|| {
                for st in &strings {
                    black_box(dec.decode(st).unwrap());
                }
            })
        });
        let values: Vec<Vec<u8>> = s
            .geometries
            .iter()
            .map(|x| enc.encode_value(x, &Options::default()).unwrap())
            .collect();
        g.bench_function("decode_value", |b| {
            b.iter(|| {
                for v in &values {
                    black_box(dec.decode_value(v).unwrap());
                }
            })
        });
        g.finish();
    }
}

fn lines(c: &mut Criterion) {
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    for (n, len) in [(1000usize, 10usize), (10, 1000)] {
        let lines = data::lines(n, len);
        let strings: Vec<String> = lines
            .iter()
            .map(|l| encode_line(l, &Options::default()).unwrap())
            .collect();
        let polys: Vec<String> = lines
            .iter()
            .map(|l| polyline::encode_coordinates(l.iter().map(|p| geo_types::coord! { x: p[1], y: p[0] }), 5).unwrap())
            .collect();
        let mut g = c.benchmark_group(format!("lines of {len} points"));
        g.throughput(Throughput::Elements((n * len) as u64));
        let mut out = String::new();
        g.bench_function("geotini encode_line", |b| {
            b.iter(|| {
                for l in &lines {
                    out.clear();
                    enc.encode_line_into(l.as_flattened(), Dim::Xy, &Options::default(), &mut out)
                        .unwrap();
                }
            })
        });
        g.bench_function("polyline encode", |b| {
            b.iter(|| {
                for l in &lines {
                    black_box(
                        polyline::encode_coordinates(l.iter().map(|p| geo_types::coord! { x: p[1], y: p[0] }), 5)
                            .unwrap(),
                    );
                }
            })
        });
        let mut flat = Vec::new();
        g.bench_function("geotini decode_line_into", |b| {
            b.iter(|| {
                for s in &strings {
                    flat.clear();
                    dec.decode_line_into(s, &mut flat).unwrap();
                }
            })
        });
        let values: Vec<Vec<u8>> = lines
            .iter()
            .map(|l| encode_line_value(l, &Options::default()).unwrap())
            .collect();
        g.bench_function("geotini decode_line_value_into", |b| {
            b.iter(|| {
                for v in &values {
                    flat.clear();
                    dec.decode_line_value_into(v, &mut flat).unwrap();
                }
            })
        });
        g.bench_function("polyline decode", |b| {
            b.iter(|| {
                for s in &polys {
                    black_box(polyline::decode_polyline(s, 5).unwrap());
                }
            })
        });
        g.finish();
    }
}

criterion_group!(benches, geometries, lines);
criterion_main!(benches);
