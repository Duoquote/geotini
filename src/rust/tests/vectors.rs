//! The conformance suite in ../../vectors: every encode case byte for byte,
//! every decode case double for double (with its decoder options, and its
//! canonical string), every invalid case with its code.

mod common;

use common::*;
use geotini::{Decoder, Dim, Encoder, Favor};
use serde_json::Value;

fn encode_case(enc: &mut Encoder, c: &Value) -> Result<String, geotini::Error> {
    let o = options(&c["options"]);
    if c["kind"] == "line" {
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
    }
}

fn check(failures: Vec<String>, total: usize, what: &str) {
    assert!(
        failures.is_empty(),
        "{} of {} {what} cases failed:\n{}",
        failures.len(),
        total,
        failures[..failures.len().min(30)].join("\n")
    );
}

#[test]
fn encode_json() {
    let cases = vectors("encode.json");
    assert!(cases.len() > 1000);
    let mut enc = Encoder::new();
    let mut failures = Vec::new();
    for (i, c) in cases.iter().enumerate() {
        assert_eq!(c["options"]["favor"], "size");
        let want = c["string"].as_str().unwrap();
        match encode_case(&mut enc, c) {
            Ok(s) if s == want => {}
            other => failures.push(format!(
                "case {i} {} {:?}: got {other:?}, want {want}",
                c["kind"], c["options"]
            )),
        }
    }
    check(failures, cases.len(), "encode");
}

/// What the JavaScript default and speed encoders write today. Not
/// normative: the encoders here are a port of those, and this checks that
/// they still make the same choices. A change on either side may change
/// these strings and nothing else.
#[test]
fn encode_informative_json() {
    let cases = vectors("encode-informative.json");
    let mut enc = Encoder::new();
    let mut failures = Vec::new();
    for (i, c) in cases.iter().enumerate() {
        assert_ne!(options(&c["options"]).favor, Favor::Size);
        let want = c["string"].as_str().unwrap();
        match encode_case(&mut enc, c) {
            Ok(s) if s == want => {}
            other => failures.push(format!(
                "case {i} {} {:?}: got {other:?}, want {want}",
                c["kind"], c["options"]
            )),
        }
    }
    check(failures, cases.len(), "encode-informative");
}

#[test]
fn decode_json() {
    let cases = vectors("decode.json");
    assert!(cases.len() > 1000);
    let mut dec = Decoder::new();
    let mut failures = Vec::new();
    let mut with_options = 0;
    for (i, c) in cases.iter().enumerate() {
        let s = c["string"].as_str().unwrap();
        let o = decode_options(c);
        with_options += c.get("options").is_some() as usize;
        dec.set_options(o);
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
        // The canonical string, from the same string read with the same
        // options.
        let canon = match &c["canonical"] {
            Value::Bool(true) => s,
            Value::String(t) => t.as_str(),
            v => panic!("canonical {v}"),
        };
        let r = r.and_then(|_| match dec.canonical(s, None) {
            Ok(t) if t == canon => Ok(()),
            Ok(t) => Err(format!("canonical {t}, expected {canon}")),
            Err(e) => Err(format!("canonical refused with {}", e.code())),
        });
        if let Err(e) = r {
            failures.push(format!("case {i} {s} {:?}: {e}", c.get("options")));
        }
    }
    assert!(with_options > 0);
    check(failures, cases.len(), "decode");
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
        dec.set_options(decode_options(c));
        let got = if c["kind"] == "line" {
            dec.decode_line_into(s, &mut Vec::new()).map(|_| ()).err()
        } else {
            dec.decode(s).map(|_| ()).err()
        };
        let got = got.map_or("accepted", |e| e.code());
        // canonical() reads the string the same way, and refuses it the
        // same way, for a geometry.
        let canon = if c["kind"] == "line" {
            got
        } else {
            dec.canonical(s, None).err().map_or("accepted", |e| e.code())
        };
        if got != want || canon != want {
            let why = c.get("why").and_then(Value::as_str).unwrap_or("");
            failures.push(format!(
                "case {i} {} {s:?} ({why}) {:?}: {got} (canonical {canon}), expected {want}",
                c["kind"],
                c.get("options")
            ));
        }
    }
    check(failures, cases.len(), "invalid");
}
