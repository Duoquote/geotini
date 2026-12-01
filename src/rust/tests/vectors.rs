//! The conformance suite in ../../vectors: every encode case byte for byte,
//! every decode case double for double, every invalid case with its code.

mod common;

use common::*;
use geotini::{Decoder, Dim, Encoder};
use serde_json::Value;

#[test]
fn encode_json() {
    let cases = vectors("encode.json");
    assert!(cases.len() > 1000);
    let mut enc = Encoder::new();
    let (mut dec, mut failures, mut skipped) = (Decoder::new(), Vec::new(), Vec::new());
    for (i, c) in cases.iter().enumerate() {
        let o = options(&c["options"]);
        let want = c["string"].as_str().unwrap();
        // The JavaScript encodeLine ignored zPrecision and mPrecision, and a
        // vector written that way has the wrong precisions in its header.
        // This crate follows the spec; the vectors are being regenerated.
        if c["kind"] == "line" && (o.z_precision.is_some() || o.m_precision.is_some()) {
            let info = dec.peek(want).unwrap();
            let wrong_z = info.z_precision.is_some() && o.z_precision.is_some() && info.z_precision != o.z_precision;
            let wrong_m = info.m_precision.is_some() && o.m_precision.is_some() && info.m_precision != o.m_precision;
            if wrong_z || wrong_m {
                skipped.push(want);
                continue;
            }
        }
        let got = if c["kind"] == "line" {
            let pts = c["input"].as_array().unwrap();
            let dim = pts.first().map_or(2, |p| p.as_array().unwrap().len());
            let flat: Vec<f64> = pts
                .iter()
                .flat_map(|p| p.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()))
                .collect();
            let mut s = String::new();
            enc.encode_line_into(&flat, Dim::from_size(dim).unwrap(), &o, &mut s)
                .map(|_| s)
        } else {
            enc.encode(&geometry(&c["input"]), &o)
        };
        match got {
            Ok(s) if s == want => {}
            other => failures.push(format!(
                "case {i} {} {:?}: got {other:?}, want {want}",
                c["kind"], c["options"]
            )),
        }
    }
    if !skipped.is_empty() {
        eprintln!(
            "skipped {} line vectors written without their Z/M precision: {skipped:?}",
            skipped.len()
        );
    }
    assert!(skipped.len() <= 1, "more skipped vectors than expected: {skipped:?}");
    assert!(
        failures.is_empty(),
        "{} of {} encode cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures[..failures.len().min(30)].join("\n")
    );
}

#[test]
fn decode_json() {
    let cases = vectors("decode.json");
    assert!(cases.len() > 1000);
    let mut dec = Decoder::new();
    let mut failures = Vec::new();
    for (i, c) in cases.iter().enumerate() {
        let s = c["string"].as_str().unwrap();
        let r = if c["kind"] == "line" {
            let mut flat = Vec::new();
            match dec.decode_line_into(s, &mut flat) {
                Ok((n, dim)) => {
                    let want = c["line"].as_array().unwrap();
                    let d = dim.size();
                    if n != want.len() || flat.len() != n * d {
                        Err(format!("{n} positions, expected {}", want.len()))
                    } else {
                        flat.chunks(d)
                            .zip(want)
                            .enumerate()
                            .try_for_each(|(j, (g, w))| same_pos(g, w, &format!("[{j}]")))
                    }
                }
                Err(e) => Err(format!("refused with {}", e.code())),
            }
        } else {
            match dec.decode(s) {
                Ok(g) => same_geometry(&g, &c["geometry"], ""),
                Err(e) => Err(format!("refused with {}", e.code())),
            }
        };
        if let Err(e) = r {
            failures.push(format!("case {i} {s}: {e}"));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} decode cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures[..failures.len().min(30)].join("\n")
    );
}

#[test]
fn invalid_json() {
    let cases = vectors("invalid.json");
    assert!(cases.len() > 1000);
    let mut dec = Decoder::new();
    let mut failures = Vec::new();
    for (i, c) in cases.iter().enumerate() {
        let s = c["string"].as_str().unwrap();
        let want = c["code"].as_str().unwrap();
        let got = if c["kind"] == "line" {
            dec.decode_line_into(s, &mut Vec::new()).map(|_| ()).err()
        } else {
            dec.decode(s).map(|_| ()).err()
        };
        let got = got.map_or("accepted", |e| e.code());
        if got != want {
            let why = c.get("why").and_then(Value::as_str).unwrap_or("");
            failures.push(format!("case {i} {} {s:?} ({why}): {got}, expected {want}", c["kind"]));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} invalid cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures[..failures.len().min(30)].join("\n")
    );
}
