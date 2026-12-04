//! Agreement with the JavaScript package on random input, beyond the fixed
//! vectors: the canonical encoder writes the same strings, byte for byte,
//! the other encoders write valid strings with the same canonical string,
//! and the decoder gives the same numbers, the same error codes and the same
//! canonical strings as the reference decoder, under random decoder options.
//! Needs Node.js, so it's ignored by default:
//!
//!     cargo test --release --test js_identity -- --ignored
//!
//! GEOTINI_JS_CASES sets the number of cases (default 20,000) and
//! GEOTINI_JS_SEED the seed.

mod common;

use common::gen::{self, Rng};
use common::{same_geometry, same_pos};
use geotini::{Checksum, Coords, DecodeOptions, Decoder, Dim, Encoder, Favor, Geometry, Options, Position};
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
            .flat_map(move |f| {
                [Checksum::None, Checksum::Short, Checksum::Full]
                    .map(move |c| Options::precision(p).with_favor(f).with_checksum(c))
            })
    };
    // A straight line with one reversal of more than 2^29 units: slope-fold
    // folds it as the step that wraps to it (SPEC.md section 9.3).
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
    // Rings far off the globe at precision 0, on both sides of 754,974,720,
    // where cos2Int's quotient passes 2^31, next to a first point on the globe.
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
fn encoders_write_the_canonical_strings() {
    let n = env("GEOTINI_JS_CASES", 20_000) as usize;
    let seed = env("GEOTINI_JS_SEED", 1);
    let mut cases = edge_cases();
    cases.extend(random_cases(&mut Rng(seed), n));
    let json_cases = Value::Array(cases.iter().map(|(c, o)| c.json(o)).collect());
    let want = node("encode.mjs", &json_cases, &format!("enc{seed}"));
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let (mut failures, mut refused) = (Vec::new(), 0);
    for (i, ((case, o), w)) in cases.iter().zip(&want).enumerate() {
        if let Some(e) = w.get("error").and_then(Value::as_str) {
            assert!(!e.contains("differ"), "case {i}: {e}");
        }
        // The canonical encoder writes JavaScript's string, byte for byte.
        let size = Options {
            favor: Favor::Size,
            ..*o
        };
        let r = match (case.encode(&mut enc, &size), w) {
            (Ok(s), Value::String(w)) if s == *w => Ok(()),
            (Err(_), Value::Object(_)) => {
                refused += 1;
                Ok(())
            }
            (got, w) => Err(format!("size: rust {got:?}, js {w}")),
        };
        // The other encoders write their own strings: valid ones, whose
        // canonical string is that one.
        let r = r.and_then(|_| match (case.encode(&mut enc, o), w) {
            (Ok(s), Value::String(w)) => match dec.canonical(&s, None) {
                Ok(c) if c == *w => Ok(()),
                got => Err(format!("{:?}: rust {s}, canonical {got:?}, js {w}", o.favor)),
            },
            (Err(_), Value::Object(_)) => Ok(()),
            (got, w) => Err(format!("{:?}: rust {got:?}, js {w}", o.favor)),
        });
        if let Err(e) = r {
            failures.push(format!("case {i}: {e}\n  {}", json_cases[i]));
        }
    }
    eprintln!("{} cases, {refused} refused by both", cases.len());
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

/// Decoder options for a string of `len` characters: the defaults most of
/// the time, otherwise a required check and limits near what it holds.
fn decode_options(r: &mut Rng, len: usize) -> (DecodeOptions, Value) {
    let mut o = DecodeOptions::new();
    let mut v = json!({});
    if r.chance(0.5) {
        return (o, v);
    }
    if r.chance(0.3) {
        o.require_checksum = true;
        v["checksum"] = json!(if r.chance(0.5) { json!(true) } else { json!("short") });
    }
    if r.chance(0.2) {
        let m = r.below(len as u64 + 3) as usize;
        o.max_length = Some(m);
        v["maxLength"] = json!(m);
    }
    if r.chance(0.7) {
        let m = r.below(4 * len as u64 + 8);
        o.max_positions = Some(m);
        v["maxPositions"] = json!(m);
    }
    (o, v)
}

/// A target for canonical(), or none.
fn target(r: &mut Rng) -> Option<Options> {
    if r.chance(0.6) {
        return None;
    }
    let mut o = gen::options(r);
    if o.favor == Favor::Speed {
        o.favor = Favor::Size;
    }
    Some(o)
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
    let extra: Vec<_> = strings
        .iter()
        .map(|(_, s)| (decode_options(&mut r, s.len()), target(&mut r)))
        .collect();
    let cases = Value::Array(
        strings
            .iter()
            .zip(&extra)
            .map(|((k, s), ((_, o), to))| {
                let mut c = json!({"kind": k, "string": s, "options": o});
                if let Some(t) = to {
                    let mut t = gen::options_json(t);
                    t.as_object_mut().unwrap().remove("favor");
                    c["to"] = t;
                }
                c
            })
            .collect(),
    );
    let want = node("decode.mjs", &cases, &format!("dec{seed}"));
    let mut dec = Decoder::new();
    let (mut failures, mut js_split, mut refused, mut limited) = (Vec::new(), Vec::new(), 0, 0);
    for (((kind, s), ((o, ov), to)), w) in strings.iter().zip(&extra).zip(&want) {
        let (reference, fast) = (&w["ref"], &w["fast"]);
        if reference != fast {
            js_split.push(format!("{kind} {s} {ov}: reference {reference}, fast {fast}"));
        }
        dec.set_options(*o);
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
        // canonical(), with the same decoder options and the target.
        let jc = &w["canon"];
        let r = r.and_then(|_| match (dec.canonical(s, to.as_ref()), jc) {
            (Ok(c), Value::String(j)) if c == *j => Ok(()),
            (Err(e), Value::Object(j)) => {
                let code = j["code"].as_str().unwrap_or("");
                if e.code() == code
                    || (!e.is_decode_error() && !code.chars().all(|c| c.is_ascii_uppercase() || c == '_'))
                {
                    Ok(())
                } else {
                    Err(format!("canonical {e:?}, reference {j:?}"))
                }
            }
            (got, j) => Err(format!("canonical {got:?}, reference {j}")),
        });
        if want_code.is_some() {
            refused += 1;
        }
        if want_code == Some("LIMIT_EXCEEDED") {
            limited += 1;
        }
        if let Err(e) = r {
            failures.push(format!(
                "{kind} {s} {ov} to {to:?}: rust {e}, reference {}",
                reference.to_string().chars().take(300).collect::<String>()
            ));
        }
    }
    eprintln!(
        "{} strings, {refused} refused ({limited} LIMIT_EXCEEDED); the two JavaScript decoders differ on {}",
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

// ---------------------------------------------------------------- the binary form

fn hex(b: &[u8]) -> String {
    use std::fmt::Write;
    b.iter().fold(String::new(), |mut s, x| {
        let _ = write!(s, "{x:02x}");
        s
    })
}

impl Case {
    fn encode_value(&self, enc: &mut Encoder, o: &Options) -> Result<Vec<u8>, geotini::Error> {
        let mut b = Vec::new();
        match self {
            Case::Geometry(g) => enc.encode_value_into(g, o, &mut b)?,
            Case::Line(flat, dim) => enc.encode_line_value_into(flat, *dim, o, &mut b)?,
        }
        Ok(b)
    }
}

/// The canonical encoder writes JavaScript's value byte for byte, and the
/// other encoders write the value of their own string, whose canonical
/// value is that one.
#[test]
#[ignore = "needs Node.js; run with --ignored"]
fn encoders_write_the_canonical_values() {
    let n = env("GEOTINI_JS_CASES", 20_000) as usize;
    let seed = env("GEOTINI_JS_SEED", 1);
    let mut cases = edge_cases();
    cases.extend(random_cases(&mut Rng(seed ^ 0xb1), n));
    let json_cases = Value::Array(cases.iter().map(|(c, o)| c.json(o)).collect());
    let want = node(
        "bytes.mjs",
        &json!({"mode": "encode", "cases": json_cases}),
        &format!("encb{seed}"),
    );
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let (mut failures, mut refused) = (Vec::new(), 0);
    for (i, ((case, o), w)) in cases.iter().zip(&want).enumerate() {
        if let Some(e) = w.get("error").and_then(Value::as_str) {
            assert!(!e.contains("differ"), "case {i}: {e}");
        }
        let size = Options {
            favor: Favor::Size,
            ..*o
        };
        let r = match (case.encode_value(&mut enc, &size), w) {
            (Ok(b), Value::String(w)) if hex(&b) == *w => Ok(()),
            (Err(_), Value::Object(_)) => {
                refused += 1;
                Ok(())
            }
            (got, w) => Err(format!("size: rust {:?}, js {w}", got.map(|b| hex(&b)))),
        };
        // The other encoders: the value of their own string, and its
        // canonical value is JavaScript's.
        let r = r.and_then(
            |_| match (case.encode_value(&mut enc, o), case.encode(&mut enc, o), w) {
                (Ok(b), Ok(s), Value::String(w)) => {
                    let mut tb = Vec::new();
                    let t = dec.to_value_into(&s, &mut tb);
                    match (t, dec.canonical_value(&b, None)) {
                        (Ok(()), Ok(c)) if tb == b && hex(&c) == *w => Ok(()),
                        (t, c) => Err(format!(
                            "{:?}: rust {}, string {s} {t:?}, canonical {:?}, js {w}",
                            o.favor,
                            hex(&b),
                            c.map(|c| hex(&c))
                        )),
                    }
                }
                (Err(_), Err(_), Value::Object(_)) => Ok(()),
                (b, s, w) => Err(format!("{:?}: rust {b:?} {s:?}, js {w}", o.favor)),
            },
        );
        if let Err(e) = r {
            failures.push(format!("case {i}: {e}\n  {}", json_cases[i]));
        }
    }
    eprintln!("{} cases, {refused} refused by both", cases.len());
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

/// Damages a value: a byte replaced, dropped, added, swapped with its
/// neighbour or a bit flipped, the value cut, or now and then random bytes.
fn mutate_bytes(r: &mut Rng, v: &[u8]) -> Vec<u8> {
    if r.chance(0.03) {
        let n = r.below(24);
        return (0..n).map(|_| r.below(256) as u8).collect();
    }
    let mut b = v.to_vec();
    for _ in 0..1 + r.below(3) {
        let i = r.below(b.len().max(1) as u64) as usize;
        match r.below(6) {
            0 if !b.is_empty() => b[i] = r.below(256) as u8,
            1 if !b.is_empty() => {
                b.remove(i);
            }
            2 => b.insert(i.min(b.len()), r.below(256) as u8),
            3 if b.len() > 1 => {
                let j = (i + 1) % b.len();
                b.swap(i, j);
            }
            4 => b.truncate(i),
            _ if !b.is_empty() => b[i] ^= 1 << r.below(8),
            _ => {}
        }
    }
    b
}

/// Values, valid and damaged, through decode_value, decode_line_value,
/// from_value and canonical_value, under random decoder options and
/// targets; and strings, valid and damaged, through to_value. Each gives
/// what the JavaScript reference gives, number for number and code for code.
#[test]
#[ignore = "needs Node.js; run with --ignored"]
fn binary_form_agrees_with_the_reference() {
    let n = env("GEOTINI_JS_CASES", 20_000) as usize;
    let seed = env("GEOTINI_JS_SEED", 1);
    let mut r = Rng(seed ^ 0xb17e);
    let mut enc = Encoder::new();
    // (kind, a value or a string's bytes, whether it's a value)
    let mut items: Vec<(&str, Vec<u8>, bool)> = Vec::new();
    for (case, o) in random_cases(&mut r, n / 2) {
        let kind = if matches!(case, Case::Line(..)) {
            "line"
        } else {
            "geometry"
        };
        if let Ok(b) = case.encode_value(&mut enc, &o) {
            for _ in 0..3 {
                items.push((kind, mutate_bytes(&mut r, &b), true));
            }
            items.push((kind, b, true));
        }
        if r.chance(0.3) {
            if let Ok(s) = case.encode(&mut enc, &o) {
                items.push(("geometry", mutate(&mut r, &s).into_bytes(), false));
                items.push(("geometry", s.into_bytes(), false));
            }
        }
    }
    let extra: Vec<_> = items
        .iter()
        .map(|(_, b, _)| (decode_options(&mut r, b.len()), target(&mut r)))
        .collect();
    let cases = Value::Array(
        items
            .iter()
            .zip(&extra)
            .map(|((k, b, value), ((_, o), to))| {
                if !value {
                    return json!({"kind": k, "string": String::from_utf8_lossy(b), "options": o});
                }
                let mut c = json!({"kind": k, "value": hex(b), "options": o});
                if let Some(t) = to {
                    let mut t = gen::options_json(t);
                    t.as_object_mut().unwrap().remove("favor");
                    c["to"] = t;
                }
                c
            })
            .collect(),
    );
    let want = node(
        "bytes.mjs",
        &json!({"mode": "decode", "cases": cases}),
        &format!("decb{seed}"),
    );
    let mut dec = Decoder::new();
    let (mut failures, mut js_split, mut refused, mut values) = (Vec::new(), 0, 0, 0);
    let code_of = |v: &Value| v.get("code").and_then(Value::as_str).map(str::to_string);
    for (((kind, b, value), ((o, ov), to)), w) in items.iter().zip(&extra).zip(&want) {
        dec.set_options(*o);
        if !value {
            let s = std::str::from_utf8(b).unwrap();
            let mut got = Vec::new();
            let r = match (dec.to_value_into(s, &mut got), &w["to"]) {
                (Ok(()), Value::String(j)) if hex(&got) == *j => Ok(()),
                (Err(e), j) if code_of(j).as_deref() == Some(e.code()) => Ok(()),
                (g, j) => Err(format!("to_value {g:?} {}, js {j}", hex(&got))),
            };
            if let Err(e) = r {
                failures.push(format!("string {s} {ov}: {e}"));
            }
            continue;
        }
        values += 1;
        let (reference, fast) = (&w["ref"], &w["fast"]);
        if reference != fast {
            js_split += 1;
        }
        let want_code = code_of(reference);
        let r = if *kind == "line" {
            let mut flat = Vec::new();
            match (dec.decode_line_value_into(b, &mut flat), want_code.as_deref()) {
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
            match (dec.decode_value(b), want_code.as_deref()) {
                (Err(e), Some(c)) if e.code() == c => Ok(()),
                (Ok(g), None) => same_geometry(&g, reference, ""),
                (got, _) => Err(format!("{:?}", got.map(|_| ()))),
            }
        };
        let r = r.and_then(|_| {
            let mut s = String::new();
            match (dec.from_value_into(b, &mut s), &w["from"]) {
                (Ok(()), Value::String(j)) if s == *j => Ok(()),
                (Err(e), j) if code_of(j).as_deref() == Some(e.code()) => Ok(()),
                (g, j) => Err(format!("from_value {g:?} {s}, js {j}")),
            }
        });
        let r = r.and_then(|_| match (dec.canonical_value(b, to.as_ref()), &w["canon"]) {
            (Ok(c), Value::String(j)) if hex(&c) == *j => Ok(()),
            (Err(e), j) if j.is_object() => {
                let code = code_of(j).unwrap_or_default();
                if e.code() == code
                    || (!e.is_decode_error() && !code.chars().all(|c| c.is_ascii_uppercase() || c == '_'))
                {
                    Ok(())
                } else {
                    Err(format!("canonical_value {e:?}, js {j}"))
                }
            }
            (g, j) => Err(format!("canonical_value {:?}, js {j}", g.map(|c| hex(&c)))),
        });
        refused += want_code.is_some() as usize;
        if let Err(e) = r {
            failures.push(format!(
                "{kind} {} {ov} to {to:?}: rust {e}, reference {}",
                hex(b),
                reference.to_string().chars().take(300).collect::<String>()
            ));
        }
    }
    eprintln!(
        "{values} values ({refused} refused), {} strings; the two JavaScript decoders differ on {js_split} values",
        items.len() - values
    );
    assert!(
        failures.is_empty(),
        "{} of {} differ:\n{}",
        failures.len(),
        items.len(),
        failures[..failures.len().min(10)].join("\n")
    );
}
