//! The binary form (SPEC.md section 23) against ../../vectors: the `binary`
//! field of every encode and decode case, binary-decode.json and
//! binary-invalid.json, and invalid.json through to_value.

mod common;

use common::*;
use geotini::{DecodeOptions, Decoder, Dim, Encoder, Error, Favor};
use serde_json::Value;

fn hex(b: &[u8]) -> String {
    use std::fmt::Write;
    b.iter().fold(String::new(), |mut s, x| {
        let _ = write!(s, "{x:02x}");
        s
    })
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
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

fn line_input(c: &Value) -> (Vec<f64>, Dim) {
    let pts = c["input"].as_array().unwrap();
    let dim = pts.first().map_or(2, |p| p.as_array().unwrap().len());
    let flat = pts
        .iter()
        .flat_map(|p| p.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()))
        .collect();
    (flat, Dim::from_size(dim).unwrap())
}

fn encode_case(enc: &mut Encoder, c: &Value) -> Result<Vec<u8>, Error> {
    let o = options(&c["options"]);
    let mut b = Vec::new();
    if c["kind"] == "line" {
        let (flat, dim) = line_input(c);
        enc.encode_line_value_into(&flat, dim, &o, &mut b)?;
    } else {
        enc.encode_value_into(&geometry(&c["input"]), &o, &mut b)?;
    }
    Ok(b)
}

/// Each encoder writes the value of the case's string, and the value and
/// the string turn into each other. In encode.json the value is its own
/// canonical form.
fn encode_file(name: &str, normative: bool) {
    let cases = vectors(name);
    let mut enc = Encoder::new();
    let mut dec = Decoder::new();
    let mut failures = Vec::new();
    for (i, c) in cases.iter().enumerate() {
        let want = c["binary"].as_str().unwrap();
        let s = c["string"].as_str().unwrap();
        let o = options(&c["options"]);
        assert_eq!(o.favor == Favor::Size, normative);
        let r = match encode_case(&mut enc, c) {
            Ok(b) if hex(&b) == want => Ok(b),
            Ok(b) => Err(format!("wrote {}", hex(&b))),
            Err(e) => Err(format!("refused with {}", e.code())),
        };
        let r = r.and_then(|b| {
            // One value per line.
            if c["kind"] == "geometry" && c["input"]["type"] == "LineString" {
                let mut flat = Vec::new();
                let mut dim = 2;
                for p in c["input"]["coordinates"].as_array().unwrap() {
                    let p: Vec<f64> = p.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()).collect();
                    dim = p.len();
                    flat.extend_from_slice(&[p[1], p[0]]);
                    flat.extend_from_slice(&p[2..]);
                }
                let mut l = Vec::new();
                enc.encode_line_value_into(&flat, Dim::from_size(dim).unwrap(), &o, &mut l)
                    .map_err(|e| e.code().to_string())?;
                if l != b {
                    return Err(format!("encode_line_value wrote {}", hex(&l)));
                }
            }
            let mut t = Vec::new();
            dec.to_value_into(s, &mut t).map_err(|e| e.code().to_string())?;
            if t != b {
                return Err(format!("to_value gave {}", hex(&t)));
            }
            let mut f = String::new();
            dec.from_value_into(&b, &mut f).map_err(|e| e.code().to_string())?;
            if f != s {
                return Err(format!("from_value gave {f}"));
            }
            if normative {
                let canon = dec.canonical_value(&b, None).map_err(|e| e.code().to_string())?;
                if canon != b {
                    return Err(format!("canonical_value gave {}", hex(&canon)));
                }
            }
            Ok(())
        });
        if let Err(e) = r {
            failures.push(format!("case {i} {s} {:?}: {e}, want {want}", c["options"]));
        }
    }
    check(failures, cases.len(), name);
}

#[test]
fn encode_json() {
    encode_file("encode.json", true);
}

/// The default and speed encoders aren't normative, but they're ports of the
/// JavaScript ones, and they write the bits they write for the string.
#[test]
fn encode_informative_json() {
    encode_file("encode-informative.json", false);
}

/// What a case says of its string it says of its value under the same
/// options. In binary-decode.json the options are for the value alone, and
/// the string is converted without them.
fn decode_file(name: &str) -> (usize, usize) {
    let cases = vectors(name);
    let own_options = name == "decode.json";
    let mut dec = Decoder::new();
    let mut plain = Decoder::new();
    let mut failures = Vec::new();
    let (mut optioned, mut other, mut targets) = (0, 0, 0);
    for (i, c) in cases.iter().enumerate() {
        let b = unhex(c["binary"].as_str().unwrap());
        let s = c["string"].as_str().unwrap();
        let o = decode_options(c);
        optioned += c.get("options").is_some() as usize;
        dec.set_options(o);
        plain.set_options(if own_options { o } else { DecodeOptions::new() });
        let mut r = if c["kind"] == "line" {
            let mut flat = Vec::new();
            match dec.decode_line_value_into(&b, &mut flat) {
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
            match dec.decode_value(&b) {
                Ok(g) => same_geometry(&g, &c["geometry"], ""),
                Err(e) => Err(format!("refused with {}", e.code())),
            }
        };
        if b.len() > s.len() {
            r = Err(format!("{} bytes, longer than its string", b.len()));
        }
        let r = r.and_then(|_| {
            let mut f = String::new();
            dec.from_value_into(&b, &mut f)
                .map_err(|e| format!("from_value {}", e.code()))?;
            if f != s {
                return Err(format!("from_value gave {f}"));
            }
            let mut t = Vec::new();
            plain
                .to_value_into(s, &mut t)
                .map_err(|e| format!("to_value {}", e.code()))?;
            if t != b {
                return Err(format!("to_value gave {}", hex(&t)));
            }
            let want = match &c["canonical"] {
                Value::Bool(true) => b.clone(),
                Value::String(cs) => {
                    other += 1;
                    let cb = unhex(c["canonicalBinary"].as_str().unwrap());
                    let mut t = Vec::new();
                    Decoder::new()
                        .to_value_into(cs, &mut t)
                        .map_err(|e| e.code().to_string())?;
                    if t != cb {
                        return Err(format!("canonicalBinary isn't the value of {cs}"));
                    }
                    cb
                }
                v => panic!("canonical {v}"),
            };
            let got = dec
                .canonical_value(&b, None)
                .map_err(|e| format!("canonical_value {}", e.code()))?;
            if got != want {
                return Err(format!("canonical_value gave {}, want {}", hex(&got), hex(&want)));
            }
            // A target: the canonical string and value at its settings
            // (SPEC.md section 16.5). Nothing but the geometry is taken from
            // the case.
            if let Some(to) = c.get("to") {
                let t = options(to);
                let cs = plain
                    .canonical(s, Some(&t))
                    .map_err(|e| format!("canonical at a target {}", e.code()))?;
                if cs != c["canonicalTo"].as_str().unwrap() {
                    return Err(format!("canonical at a target gave {cs}"));
                }
                let cb = dec
                    .canonical_value(&b, Some(&t))
                    .map_err(|e| format!("canonical_value at a target {}", e.code()))?;
                if hex(&cb) != c["canonicalBinaryTo"].as_str().unwrap() {
                    return Err(format!("canonical_value at a target gave {}", hex(&cb)));
                }
                targets += 1;
            }
            let h = dec.peek_value(&b).map_err(|e| format!("peek_value {}", e.code()))?;
            let p = |k: &str| c.get(k).and_then(Value::as_u64).map(|x| x as u8);
            if Some(h.precision) != p("precision")
                || h.z_precision != p("zPrecision")
                || h.m_precision != p("mPrecision")
            {
                return Err(format!("peek_value gave {h:?}"));
            }
            Ok(())
        });
        if let Err(e) = r {
            failures.push(format!("case {i} {} {:?}: {e}", c["binary"], c.get("options")));
        }
    }
    check(failures, cases.len(), name);
    if name == "binary-decode.json" {
        assert!(targets >= 6, "{targets} cases with a target");
    }
    (optioned, other)
}

#[test]
fn decode_json() {
    let (optioned, other) = decode_file("decode.json");
    assert!(optioned >= 30 && other > 2000);
}

#[test]
fn binary_decode_json() {
    let (optioned, _) = decode_file("binary-decode.json");
    assert!(optioned > 0);
}

/// Every value refused with its code, whatever the decoder decoded before,
/// and by from_value, canonical_value and peek_value where they read that
/// far.
#[test]
fn binary_invalid_json() {
    let cases = vectors("binary-invalid.json");
    assert!(cases.len() > 3000);
    let mut dec = Decoder::new();
    let long: Vec<u8> = {
        let pts: Vec<[f64; 2]> = (0..3000).map(|i| [i as f64 * 0.002, i as f64 * 0.001]).collect();
        geotini::encode_line_value(&pts, &Default::default()).unwrap()
    };
    let mut failures = Vec::new();
    let mut codes = std::collections::BTreeSet::new();
    for (i, c) in cases.iter().enumerate() {
        let b = unhex(c["binary"].as_str().unwrap());
        let want = c["code"].as_str().unwrap();
        codes.insert(want.to_string());
        for prior in 0..3 {
            dec.set_options(DecodeOptions::new());
            match prior {
                0 => drop(dec.decode_value(&long)),
                1 => drop(dec.decode_value(&[0])),
                _ => {}
            }
            dec.set_options(decode_options(c));
            let got = if c["kind"] == "line" {
                dec.decode_line_value_into(&b, &mut Vec::new()).map(|_| ()).err()
            } else {
                dec.decode_value(&b).map(|_| ()).err()
            };
            let got = got.map_or("accepted", |e| e.code());
            if got != want {
                failures.push(format!(
                    "case {i} {} {} {:?}: {got}, expected {want}",
                    c["kind"],
                    c["binary"],
                    c.get("options")
                ));
            }
        }
        if c["kind"] == "geometry" {
            let from = dec
                .from_value_into(&b, &mut String::new())
                .err()
                .map_or("accepted", |e| e.code());
            let canon = dec.canonical_value(&b, None).err().map_or("accepted", |e| e.code());
            let wkb = dec
                .decode_wkb_value_into(&b, &geotini::wkb::WriteOptions::iso(), &mut Vec::new())
                .err()
                .map_or("accepted", |e| e.code());
            if from != want || canon != want || wkb != want {
                failures.push(format!(
                    "case {i} {}: from_value {from}, canonical_value {canon}, decode_wkb_value {wkb}, expected {want}",
                    c["binary"]
                ));
            }
        }
    }
    check(failures, cases.len(), "binary-invalid");
    assert_eq!(codes.len(), 12);
    assert!(!codes.contains("BAD_CHARACTER"));
}

/// A string that's refused has no value: to_value refuses it with the code
/// decode gives it.
#[test]
fn invalid_json_to_value() {
    let cases = vectors("invalid.json");
    let mut dec = Decoder::new();
    let mut failures = Vec::new();
    for (i, c) in cases.iter().enumerate() {
        if c["kind"] != "geometry" {
            continue;
        }
        let s = c["string"].as_str().unwrap();
        let want = c["code"].as_str().unwrap();
        dec.set_options(decode_options(c));
        let got = dec
            .to_value_into(s, &mut Vec::new())
            .err()
            .map_or("accepted", |e| e.code());
        if got != want {
            failures.push(format!("case {i} {s:?}: {got}, expected {want}"));
        }
    }
    check(failures, cases.len(), "invalid (to_value)");
}

/// The examples of SPEC.md section 23.9.
#[test]
fn spec_examples() {
    let o = DecodeOptions::new();
    for (s, v) in [
        ("A", "00"),
        ("Cxl1A1Z-A", "0b197503567e00"),
        ("DZqSC6hPP", "0d9a920ba84f3c"),
        ("4MFgMjBBSydNAh6svhg", "e0c160323041 4b274d00 803f65f9"),
        ("4MDgMjBBSydNArK", "e0c0e0323041 4b274d00 4000"),
        ("IUxl1A1Z-Aeg", "214c65d40d59f807a0"),
        ("pA", "a400"),
    ] {
        let v = v.replace(' ', "");
        assert_eq!(hex(&geotini::to_value(s, &o).unwrap()), v, "{s}");
        assert_eq!(geotini::from_value(&unhex(&v), &o).unwrap(), s);
    }
    for (v, code) in [
        ("", Error::Truncated),
        ("01", Error::TrailingData),
        ("0000", Error::TrailingData),
        ("0d9a920ba84f3c00", Error::TrailingData),
        ("0d9a920ba84f3d", Error::TrailingData),
        ("0d9a920ba84f", Error::Truncated),
        ("e000", Error::Truncated),
        ("e00080", Error::Truncated),
        ("e0c16032304 14b274d00803f65f8", Error::Checksum),
        ("e0c0e03230414b274d0040", Error::Checksum),
        ("445a71534336685050", Error::Truncated),
    ] {
        let v = v.replace(' ', "");
        assert_eq!(geotini::decode_value(&unhex(&v)).err(), Some(code), "{v}");
    }
    let need = DecodeOptions::new().with_required_checksum(true);
    assert_eq!(geotini::decode_value_with(&[0], &need).err(), Some(Error::Checksum));
}
