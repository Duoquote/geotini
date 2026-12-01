//! Agreement with the JavaScript package on random input, beyond the fixed
//! vectors: the encoders write the same strings, byte for byte, and the
//! decoder gives the same numbers and the same error codes as the reference
//! decoder. Needs Node.js, so it's ignored by default:
//!
//!     cargo test --release --test js_identity -- --ignored
//!
//! GEOTINI_JS_CASES sets the number of cases (default 20,000) and
//! GEOTINI_JS_SEED the seed.

mod common;

use common::gen::{self, Rng};
use common::{same_geometry, same_pos};
use geotini::{Coords, Decoder, Dim, Encoder, Favor, Geometry, Options, Position};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Command;

fn env(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

fn node(script: &str, cases: &Value, tag: &str) -> Vec<Value> {
    let dir = PathBuf::from(env!("CARGO_TARGET_TMPDIR"));
    let (input, output) = (dir.join(format!("{tag}_in.json")), dir.join(format!("{tag}_out.json")));
    std::fs::write(&input, serde_json::to_string(cases).unwrap()).unwrap();
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/js").join(script);
    let status = Command::new("node")
        .arg(&script)
        .arg(&input)
        .arg(&output)
        .status()
        .expect("node");
    assert!(status.success(), "node {} failed", script.display());
    serde_json::from_str(&std::fs::read_to_string(&output).unwrap()).unwrap()
}

#[derive(Clone)]
enum Case {
    Geometry(Geometry),
    /// Flat `[lat, lng, ...]` values.
    Line(Vec<f64>, Dim),
}

impl Case {
    fn json(&self, o: &Options) -> Value {
        match self {
            Case::Geometry(g) => json!({"kind": "geometry", "input": gen::to_json(g), "options": gen::options_json(o)}),
            Case::Line(flat, dim) => {
                let pts: Vec<&[f64]> = flat.chunks(dim.size()).collect();
                json!({"kind": "line", "input": pts, "options": gen::options_json(o)})
            }
        }
    }
    fn encode(&self, enc: &mut Encoder, o: &Options) -> Result<String, geotini::Error> {
        match self {
            Case::Geometry(g) => enc.encode(g, o),
            Case::Line(flat, dim) => {
                let mut s = String::new();
                enc.encode_line_into(flat, *dim, o, &mut s).map(|_| s)
            }
        }
    }
}

fn max_abs_lat(g: &Geometry) -> f64 {
    let c = |c: &Coords| c.iter().map(|p| p[1].abs()).fold(0.0, f64::max);
    let cs = |v: &[Coords]| v.iter().map(c).fold(0.0, f64::max);
    match g {
        Geometry::Point(p) => p.as_ref().map_or(0.0, |p| p.y().abs()),
        Geometry::MultiPoint(x) | Geometry::LineString(x) => c(x),
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => cs(v),
        Geometry::MultiPolygon(v) => v.iter().map(|p| cs(p)).fold(0.0, f64::max),
        Geometry::GeometryCollection(v) => v.iter().map(max_abs_lat).fold(0.0, f64::max),
    }
}

/// Where the JavaScript encoder on this branch departs from SPEC.md, and
/// this crate follows the spec. Fixes for both are on their way to main;
/// once they land, these cases should match too, and this can go.
fn known_js_difference(case: &Case, o: &Options) -> Option<&'static str> {
    match case {
        // encodeLine ignored zPrecision and mPrecision.
        Case::Line(_, dim) if *dim != Dim::Xy && (o.z_precision.is_some() || o.m_precision.is_some()) => {
            Some("encodeLine ignores zPrecision and mPrecision")
        }
        // cos2Int wrapped through int32 for |lat0| from about 7.55e8 units.
        Case::Geometry(g) if o.precision == 0 && max_abs_lat(g) >= 7.5e8 => Some("cos2Int wraps at precision 0"),
        _ => None,
    }
}

/// `[lat, lng, ...]` values as a LineString of `[lng, lat, ...]`.
fn flat_line_as_linestring(flat: &[f64], dim: Dim) -> Geometry {
    let mut c = Coords::new(dim);
    for p in flat.chunks(dim.size()) {
        let mut q = p.to_vec();
        q.swap(0, 1);
        c.push(&q).unwrap();
    }
    Geometry::LineString(c)
}

fn line_case(pts: &[Vec<f64>], dim: usize) -> Case {
    // [lng, lat, ...] to [lat, lng, ...]
    let flat = pts
        .iter()
        .flat_map(|p| {
            let mut q = vec![p[1], p[0]];
            q.extend_from_slice(&p[2..]);
            q
        })
        .collect();
    Case::Line(flat, Dim::from_size(dim).unwrap())
}

fn random_cases(r: &mut Rng, n: usize) -> Vec<(Case, Options)> {
    let mut out = Vec::with_capacity(n);
    for _ in 0..n {
        let o = gen::options(r);
        let dim = gen::dim(r);
        if r.chance(0.45) {
            let len = match r.below(7) {
                0 => r.below(19) as usize,
                1 => 65 + r.below(2000) as usize,
                2 => 19 + r.below(50) as usize,
                3 => r.pick(&[16, 17, 18, 19, 33, 64, 65, 66, 161, 162]),
                _ => r.below(200) as usize,
            };
            let closed = r.chance(0.15);
            let pts = gen::path(r, len, o.precision, dim, closed);
            out.push((line_case(&pts, dim), o));
        } else {
            out.push((Case::Geometry(gen::geometry(r, o.precision, dim, 0)), o));
        }
    }
    out
}

/// Inputs aimed at rare branches.
fn edge_cases() -> Vec<(Case, Options)> {
    let mut out = Vec::new();
    let all = |p: u8| {
        [Favor::Default, Favor::Size, Favor::Speed]
            .into_iter()
            .flat_map(move |f| [false, true].map(move |c| Options::precision(p).with_favor(f).with_checksum(c)))
    };
    // A straight line with one reversal of more than 2^29 units: slope-fold
    // can't fold it, and the geometry is written again with favor "speed".
    for len in [40usize, 120, 200, 400] {
        for at in [5usize, 30, len / 2, len - 3] {
            let mut pts = Vec::new();
            let (mut x, mut y) = (10.0, 50.0);
            for i in 0..len {
                pts.push(vec![x, y]);
                if i == at {
                    y -= 100.0;
                } else {
                    x += 0.0000371;
                    y += 0.0000100;
                }
            }
            for o in all(7) {
                out.push((Case::Geometry(Geometry::LineString(gen::coords(&pts, 2))), o));
                out.push((line_case(&pts, 2), o));
                out.push((Case::Geometry(Geometry::MultiLineString(vec![gen::coords(&pts, 2)])), o));
            }
        }
    }
    // Rings far off the globe at precision 0, where JavaScript's cos2Int
    // wraps, next to a first point on the globe.
    for lat in [7.0e8, 7.6e8, 1.0e9, 1.9e9, 2.1e9] {
        let ring = |x0: f64, y0: f64, w: f64, h: f64| {
            gen::coords(
                &[
                    vec![x0, y0],
                    vec![x0 + w, y0],
                    vec![x0 + w, y0 + h],
                    vec![x0, y0 + h],
                    vec![x0, y0],
                ],
                2,
            )
        };
        let ring6 = |x0: f64, y0: f64| {
            gen::coords(
                &[
                    vec![x0, y0],
                    vec![x0 + 50.0, y0],
                    vec![x0 + 50.0, y0 + 20.0],
                    vec![x0 + 30.0, y0 + 20.0],
                    vec![x0 + 30.0, y0 + 40.0],
                    vec![x0, y0 + 40.0],
                    vec![x0, y0],
                ],
                2,
            )
        };
        let g = Geometry::MultiPolygon(vec![
            vec![ring(0.0, 0.0, 10.0, 10.0)],
            vec![ring(5.0, lat, 300.0, 200.0)],
            vec![ring6(-40.0, -lat)],
        ]);
        for o in all(0) {
            out.push((Case::Geometry(g.clone()), o));
        }
    }
    // Lengths around the short-path and streaming limits, closed and open.
    let mut r = Rng(99);
    for len in [1usize, 2, 3, 4, 5, 16, 17, 18, 19, 20, 63, 64, 65, 66, 67] {
        for closed in [false, true] {
            for p in [5u8, 6, 7] {
                let pts = gen::path(&mut r, len, p, 2, closed);
                for o in all(p) {
                    out.push((line_case(&pts, 2), o));
                    out.push((Case::Geometry(Geometry::LineString(gen::coords(&pts, 2))), o));
                    if closed {
                        out.push((Case::Geometry(Geometry::Polygon(vec![gen::coords(&pts, 2)])), o));
                    }
                }
            }
        }
    }
    // Points on the edges of the globe and of 32 bits.
    for (x, y) in [
        (180.0, 90.0),
        (-180.0, -90.0),
        (180.00001, 0.0),
        (0.0, 90.000001),
        (214.7483647, 0.0),
        (1e3, 1e3),
    ] {
        for p in 0..16u8 {
            out.push((
                Case::Geometry(Geometry::Point(Some(Position::xy(x, y)))),
                Options::precision(p),
            ));
        }
    }
    let _ = Coords::new(Dim::Xy);
    out
}

#[test]
#[ignore = "needs Node.js; run with --ignored"]
fn encoders_write_the_same_strings() {
    let n = env("GEOTINI_JS_CASES", 20_000) as usize;
    let seed = env("GEOTINI_JS_SEED", 1);
    let mut cases = edge_cases();
    cases.extend(random_cases(&mut Rng(seed), n));
    let json_cases = Value::Array(cases.iter().map(|(c, o)| c.json(o)).collect());
    let want = node("encode.mjs", &json_cases, &format!("enc{seed}"));
    let mut enc = Encoder::new();
    let (mut failures, mut refused) = (Vec::new(), 0);
    let mut known = std::collections::BTreeMap::new();
    let mut z_lines = Vec::new();
    for (i, ((case, o), w)) in cases.iter().zip(&want).enumerate() {
        match (case.encode(&mut enc, o), w) {
            (Ok(s), Value::String(w)) if s == *w => {}
            (Err(_), Value::Object(_)) => refused += 1,
            (got, w) => match known_js_difference(case, o) {
                Some(why) => {
                    *known.entry(why).or_insert(0) += 1;
                    if let Case::Line(flat, dim) = case {
                        z_lines.push((flat_line_as_linestring(flat, *dim), *o, got.ok()));
                    }
                }
                None => failures.push(format!("case {i}: rust {got:?}, js {w}\n  {}", json_cases[i])),
            },
        }
    }
    // JavaScript's encode() honours zPrecision and mPrecision, so a Z or M
    // line that encodeLine gets wrong must match encode() of the same points
    // as a LineString, refusals included (a Z past 2^50 at its own precision).
    if !z_lines.is_empty() {
        let json_lines = Value::Array(
            z_lines
                .iter()
                .map(|(g, o, _)| Case::Geometry(g.clone()).json(o))
                .collect(),
        );
        let want = node("encode.mjs", &json_lines, &format!("encz{seed}"));
        for (i, ((_, _, s), w)) in z_lines.iter().zip(&want).enumerate() {
            if w.as_str() != s.as_deref() {
                failures.push(format!("z line {i}: rust {s:?}, js encode {w}\n  {}", json_lines[i]));
            }
        }
        eprintln!(
            "  {} of those lines match JavaScript's encode() as LineStrings",
            z_lines.len()
        );
    }
    eprintln!("{} cases, {refused} refused by both", cases.len());
    for (why, n) in &known {
        eprintln!("  {n:5} differ where JavaScript departs from the spec: {why}");
    }
    let shown: Vec<String> = failures
        .iter()
        .take(5)
        .map(|s| s.chars().take(3000).collect())
        .collect();
    assert!(
        failures.is_empty(),
        "{} of {} differ:\n{}",
        failures.len(),
        cases.len(),
        shown.join("\n")
    );
}

/// Damages a string: a character changed, dropped, added or swapped, or the
/// string cut.
fn mutate(r: &mut Rng, s: &str) -> String {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut b = s.as_bytes().to_vec();
    for _ in 0..1 + r.below(3) {
        let i = r.below(b.len().max(1) as u64) as usize;
        match r.below(6) {
            0 if !b.is_empty() => b[i] = A[r.below(64) as usize],
            1 if !b.is_empty() => {
                b.remove(i);
            }
            2 => b.insert(i.min(b.len()), A[r.below(64) as usize]),
            3 if b.len() > 1 => {
                let j = (i + 1) % b.len();
                b.swap(i, j);
            }
            4 => b.truncate(i),
            _ if !b.is_empty() => b[i] ^= 1 << r.below(6) & 0x1f,
            _ => {}
        }
    }
    b.iter()
        .map(|&c| if A.contains(&c) { c as char } else { 'A' })
        .collect()
}

#[test]
#[ignore = "needs Node.js; run with --ignored"]
fn decoder_agrees_with_the_reference_decoder() {
    let n = env("GEOTINI_JS_CASES", 20_000) as usize;
    let seed = env("GEOTINI_JS_SEED", 1);
    let mut r = Rng(seed ^ 0x5eed);
    let mut enc = Encoder::new();
    let mut strings = Vec::new();
    for (case, o) in random_cases(&mut r, n / 2) {
        let Ok(s) = case.encode(&mut enc, &o) else { continue };
        let kind = if matches!(case, Case::Line(..)) {
            "line"
        } else {
            "geometry"
        };
        strings.push((kind, s.clone()));
        for _ in 0..3 {
            strings.push((kind, mutate(&mut r, &s)));
        }
    }
    let cases = Value::Array(strings.iter().map(|(k, s)| json!({"kind": k, "string": s})).collect());
    let want = node("decode.mjs", &cases, &format!("dec{seed}"));
    let mut dec = Decoder::new();
    let (mut failures, mut js_split, mut refused) = (Vec::new(), Vec::new(), 0);
    for ((kind, s), w) in strings.iter().zip(&want) {
        let (reference, fast) = (&w["ref"], &w["fast"]);
        if reference != fast {
            js_split.push(format!("{kind} {s}: reference {reference}, fast {fast}"));
        }
        let want_code = reference.get("code").and_then(Value::as_str);
        let r = if *kind == "line" {
            let mut flat = Vec::new();
            match (dec.decode_line_into(s, &mut flat), want_code) {
                (Err(e), Some(c)) if e.code() == c => Ok(()),
                (Ok((_, dim)), None) => {
                    let pts = reference.as_array().unwrap();
                    if pts.len() * dim.size() != flat.len() {
                        Err("length".to_string())
                    } else {
                        flat.chunks(dim.size())
                            .zip(pts)
                            .enumerate()
                            .try_for_each(|(j, (g, w))| same_pos(g, w, &format!("[{j}]")))
                    }
                }
                (got, _) => Err(format!("{:?}", got.map(|_| ()))),
            }
        } else {
            match (dec.decode(s), want_code) {
                (Err(e), Some(c)) if e.code() == c => Ok(()),
                (Ok(g), None) => same_geometry(&g, reference, ""),
                (got, _) => Err(format!("{:?}", got.map(|_| ()))),
            }
        };
        if want_code.is_some() {
            refused += 1;
        }
        if let Err(e) = r {
            failures.push(format!(
                "{kind} {s}: rust {e}, reference {}",
                reference.to_string().chars().take(300).collect::<String>()
            ));
        }
    }
    eprintln!(
        "{} strings, {refused} refused; the two JavaScript decoders differ on {}",
        strings.len(),
        js_split.len()
    );
    let mut kinds = std::collections::BTreeMap::new();
    for d in &js_split {
        let kind = d.split(' ').next().unwrap_or("");
        let r = d.split("reference ").nth(1).unwrap_or("");
        let key = format!("{kind}: reference {}", r.replace("{\"code\":", "").replace('}', ""));
        *kinds.entry(key).or_insert(0) += 1;
    }
    for (k, n) in &kinds {
        eprintln!("  {n:5}  {k}");
    }
    if let Some(d) = js_split.iter().min_by_key(|d| d.len()) {
        eprintln!("  shortest: {d}");
    }
    assert!(
        failures.is_empty(),
        "{} of {} differ:\n{}",
        failures.len(),
        strings.len(),
        failures[..failures.len().min(10)].join("\n")
    );
}
