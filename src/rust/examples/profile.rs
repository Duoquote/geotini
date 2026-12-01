//! Where decoding and encoding time goes, for tuning: a few variants of the
//! same work on the speed harness's data, in CPU cycles of this thread per
//! point on Windows (less disturbed by other processes than wall time), and
//! in nanoseconds elsewhere.
//!
//!     cargo run --release --example profile [filter]

#[path = "../benches/data.rs"]
mod data;

use geotini::*;
use std::hint::black_box;
use std::time::Instant;

#[cfg(windows)]
fn cycles() -> u64 {
    extern "system" {
        fn GetCurrentThread() -> isize;
        fn QueryThreadCycleTime(thread: isize, cycles: *mut u64) -> i32;
    }
    let mut c = 0u64;
    // SAFETY: a pseudo-handle for this thread and a pointer to a local.
    unsafe { QueryThreadCycleTime(GetCurrentThread(), &mut c) };
    c
}

#[cfg(not(windows))]
fn cycles() -> u64 {
    Instant::now().elapsed().as_nanos() as u64
}

fn time(label: &str, points: usize, mut f: impl FnMut()) {
    f();
    let mut v: Vec<(f64, f64)> = (0..15)
        .map(|_| {
            let (t, c) = (Instant::now(), cycles());
            for _ in 0..20 {
                f();
            }
            let n = (20 * points) as f64;
            ((cycles() - c) as f64 / n, t.elapsed().as_secs_f64() * 1e9 / n)
        })
        .collect();
    v.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (c, ns) = v[7];
    println!("{label:40} {c:7.1} cycles/point {ns:7.1} ns/point");
}

fn main() {
    let filter = std::env::args().nth(1).unwrap_or_default();
    let sets = data::geometry_sets();
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let o = Options::default();
    for s in sets.iter().filter(|s| s.name.contains(&filter)) {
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
        for favor in [Favor::Speed, Favor::Size] {
            let o = Options { favor, ..o };
            time(&format!("  encode_into, {favor:?}"), s.points, || {
                for g in &s.geometries {
                    text.clear();
                    enc.encode_into(g, &o, &mut text).unwrap();
                }
            });
        }
    }
}
