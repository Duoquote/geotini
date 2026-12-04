//! Nanoseconds per point for encoding and decoding, printed as a Markdown
//! table: geometries, single lines against the `polyline` crate (Google's
//! encoded polyline), and the batch API.
//!
//!     cargo run --release --example speed
//!     cargo run --release --example speed -- --js-data target/speed-data.json
//!
//! With --js-data it also writes the same inputs as JSON, for
//! benches/js_speed.mjs to time the JavaScript package on.

#[path = "../benches/data.rs"]
mod data;

use geotini::*;
use std::hint::black_box;
use std::time::Instant;

const ROUNDS: usize = 21;

/// Median and spread (10th to 90th percentile) of ns per point.
fn time(points: usize, mut f: impl FnMut()) -> (f64, f64, f64) {
    // Repeat until a round takes about 20 ms.
    let t = Instant::now();
    f();
    let once = t.elapsed().as_secs_f64().max(1e-7);
    let reps = ((0.02 / once).ceil() as usize).clamp(1, 1_000_000);
    for _ in 0..reps.min(50) {
        f();
    }
    let mut v: Vec<f64> = (0..ROUNDS)
        .map(|_| {
            let t = Instant::now();
            for _ in 0..reps {
                f();
            }
            t.elapsed().as_secs_f64() * 1e9 / (reps * points) as f64
        })
        .collect();
    v.sort_by(f64::total_cmp);
    (v[ROUNDS / 2], v[ROUNDS / 10], v[ROUNDS * 9 / 10])
}

fn cell((m, lo, hi): (f64, f64, f64)) -> String {
    format!("{m:.1} ({lo:.1}-{hi:.1})")
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let js_data = args
        .iter()
        .position(|a| a == "--js-data")
        .and_then(|i| args.get(i + 1))
        .cloned();
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let o = Options::default();

    println!("Nanoseconds per point, median of {ROUNDS} rounds (10th to 90th percentile).\n");
    println!("| Geometries | points | encode | encode speed | encode size | decode | chars/point |");
    println!("|---|--:|--:|--:|--:|--:|--:|");
    let sets = data::geometry_sets();
    let mut js = Vec::new();
    for s in &sets {
        let strings: Vec<String> = s.geometries.iter().map(|g| enc.encode(g, &o).unwrap()).collect();
        let chars: usize = strings.iter().map(String::len).sum();
        let mut out = String::new();
        let mut e = |favor: Favor| {
            let o = Options { favor, ..o };
            time(s.points, || {
                for g in &s.geometries {
                    out.clear();
                    enc.encode_into(g, &o, &mut out).unwrap();
                    black_box(&out);
                }
            })
        };
        let (ed, es, ez) = (e(Favor::Default), e(Favor::Speed), e(Favor::Size));
        let d = time(s.points, || {
            for st in &strings {
                black_box(dec.decode(st).unwrap());
            }
        });
        println!(
            "| {} | {} | {} | {} | {} | {} | {:.2} |",
            s.name,
            s.points,
            cell(ed),
            cell(es),
            cell(ez),
            cell(d),
            chars as f64 / s.points as f64
        );
        if js_data.is_some() {
            js.push(format!(
                "{{\"name\":{:?},\"points\":{},\"geometries\":[{}],\"strings\":{:?}}}",
                s.name,
                s.points,
                s.geometries.iter().map(geojson_text).collect::<Vec<_>>().join(","),
                strings
            ));
        }
    }

    println!("\n| Lines, [lat, lng] | encode_line | polyline encode | decode_line | decode_line_into | polyline decode | chars/point (polyline) |");
    println!("|---|--:|--:|--:|--:|--:|--:|");
    let mut js_lines = Vec::new();
    for (n, len) in [(2000usize, 10usize), (200, 100), (20, 1000), (4, 10_000)] {
        let lines = data::lines(n, len);
        let points = n * len;
        let strings: Vec<String> = lines.iter().map(|l| encode_line(l, &o).unwrap()).collect();
        let polys: Vec<String> = lines
            .iter()
            .map(|l| polyline::encode_coordinates(l.iter().map(|p| geo_types::coord! { x: p[1], y: p[0] }), 5).unwrap())
            .collect();
        let mut out = String::new();
        let ge = time(points, || {
            for l in &lines {
                out.clear();
                enc.encode_line_into(l.as_flattened(), Dim::Xy, &o, &mut out).unwrap();
                black_box(&out);
            }
        });
        let pe = time(points, || {
            for l in &lines {
                black_box(
                    polyline::encode_coordinates(l.iter().map(|p| geo_types::coord! { x: p[1], y: p[0] }), 5).unwrap(),
                );
            }
        });
        let gd = time(points, || {
            for s in &strings {
                black_box(decode_line(s).unwrap());
            }
        });
        let mut flat = Vec::new();
        let gdi = time(points, || {
            for s in &strings {
                flat.clear();
                dec.decode_line_into(s, &mut flat).unwrap();
                black_box(&flat);
            }
        });
        let pd = time(points, || {
            for s in &polys {
                black_box(polyline::decode_polyline(s, 5).unwrap());
            }
        });
        let gc: usize = strings.iter().map(String::len).sum();
        let pc: usize = polys.iter().map(String::len).sum();
        println!(
            "| {n} x {len} points | {} | {} | {} | {} | {} | {:.2} ({:.2}) |",
            cell(ge),
            cell(pe),
            cell(gd),
            cell(gdi),
            cell(pd),
            gc as f64 / points as f64,
            pc as f64 / points as f64
        );
        if js_data.is_some() {
            js_lines.push(format!(
                "{{\"name\":\"{n} x {len} points\",\"points\":{points},\"lines\":{},\"strings\":{:?}}}",
                serde_lines(&lines),
                strings
            ));
        }
    }

    println!("\n| Batch, flat buffers | encode_ragged | decode_ragged | per-geometry encode | per-geometry decode |");
    println!("|---|--:|--:|--:|--:|");
    let buildings = &sets[0];
    let mut coords = Vec::new();
    let mut rings = vec![0i64];
    let mut geoms = vec![0i64];
    for g in &buildings.geometries {
        if let Geometry::Polygon(r) = g {
            for ring in r {
                coords.extend_from_slice(ring.as_flat());
                rings.push((coords.len() / 2) as i64);
            }
            geoms.push(rings.len() as i64 - 1);
        }
    }
    let offs = [rings.as_slice(), geoms.as_slice()];
    let arr = RaggedRef::new(GeometryType::Polygon, Dim::Xy, &coords, &offs).unwrap();
    let (mut text, mut ends) = (String::new(), Vec::new());
    let re = time(buildings.points, || {
        text.clear();
        ends.clear();
        enc.encode_ragged_into(&arr, &o, &mut text, &mut ends).unwrap();
        black_box(&text);
    });
    let strings: Vec<&str> = {
        let mut start = 0;
        ends.iter()
            .map(|&e| {
                let s = &text[start..e];
                start = e;
                s
            })
            .collect()
    };
    let mut out = RaggedArray::new(GeometryType::Polygon, Dim::Xy).unwrap();
    let rd = time(buildings.points, || {
        out.clear();
        for s in &strings {
            dec.decode_ragged_push(s, &mut out).unwrap();
        }
        black_box(&out);
    });
    let mut one = String::new();
    let pe = time(buildings.points, || {
        for g in &buildings.geometries {
            one.clear();
            enc.encode_into(g, &o, &mut one).unwrap();
            black_box(&one);
        }
    });
    let pd = time(buildings.points, || {
        for s in &strings {
            black_box(dec.decode(s).unwrap());
        }
    });
    println!(
        "| {} | {} | {} | {} | {} |",
        buildings.name,
        cell(re),
        cell(rd),
        cell(pe),
        cell(pd)
    );

    // The binary form (SPEC.md section 23): the same geometries as values.
    println!("\n| Binary values | decode | decode_bytes | bytes per character |");
    println!("|---|--:|--:|--:|");
    for s in &sets {
        let strings: Vec<String> = s.geometries.iter().map(|g| enc.encode(g, &o).unwrap()).collect();
        let values: Vec<Vec<u8>> = s.geometries.iter().map(|g| enc.encode_bytes(g, &o).unwrap()).collect();
        let t = time(s.points, || {
            for st in &strings {
                black_box(dec.decode(st).unwrap());
            }
        });
        let b = time(s.points, || {
            for v in &values {
                black_box(dec.decode_bytes(v).unwrap());
            }
        });
        let bytes: usize = values.iter().map(Vec::len).sum();
        let chars: usize = strings.iter().map(String::len).sum();
        println!(
            "| {} | {} | {} | {:.3} |",
            s.name,
            cell(t),
            cell(b),
            bytes as f64 / chars as f64
        );
    }
    for (n, len) in [(2000usize, 10usize), (20, 1000)] {
        let lines = data::lines(n, len);
        let points = n * len;
        let strings: Vec<String> = lines.iter().map(|l| encode_line(l, &o).unwrap()).collect();
        let values: Vec<Vec<u8>> = lines.iter().map(|l| encode_line_bytes(l, &o).unwrap()).collect();
        let mut flat = Vec::new();
        let t = time(points, || {
            for s in &strings {
                flat.clear();
                dec.decode_line_into(s, &mut flat).unwrap();
            }
        });
        let b = time(points, || {
            for v in &values {
                flat.clear();
                dec.decode_line_bytes_into(v, &mut flat).unwrap();
            }
        });
        let bytes: usize = values.iter().map(Vec::len).sum();
        let chars: usize = strings.iter().map(String::len).sum();
        println!(
            "| lines, {n} x {len} points (decode_line_into) | {} | {} | {:.3} |",
            cell(t),
            cell(b),
            bytes as f64 / chars as f64
        );
    }

    if let Some(path) = js_data {
        let json = format!("{{\"sets\":[{}],\"lines\":[{}]}}", js.join(","), js_lines.join(","));
        std::fs::write(&path, json).unwrap();
        eprintln!("wrote {path}");
    }
}

fn coords_text(c: &Coords) -> String {
    let pts: Vec<String> = c
        .iter()
        .map(|p| format!("[{}]", p.iter().map(|v| format!("{v:?}")).collect::<Vec<_>>().join(",")))
        .collect();
    format!("[{}]", pts.join(","))
}

fn geojson_text(g: &Geometry) -> String {
    let list = |v: &[Coords]| format!("[{}]", v.iter().map(coords_text).collect::<Vec<_>>().join(","));
    match g {
        Geometry::LineString(c) => format!("{{\"type\":\"LineString\",\"coordinates\":{}}}", coords_text(c)),
        Geometry::Polygon(v) => format!("{{\"type\":\"Polygon\",\"coordinates\":{}}}", list(v)),
        Geometry::MultiPolygon(v) => format!(
            "{{\"type\":\"MultiPolygon\",\"coordinates\":[{}]}}",
            v.iter().map(|p| list(p)).collect::<Vec<_>>().join(",")
        ),
        _ => unreachable!("not in the benchmark data"),
    }
}

fn serde_lines(lines: &[Vec<[f64; 2]>]) -> String {
    let l: Vec<String> = lines
        .iter()
        .map(|l| {
            format!(
                "[{}]",
                l.iter()
                    .map(|p| format!("[{:?},{:?}]", p[0], p[1]))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        })
        .collect();
    format!("[{}]", l.join(","))
}
