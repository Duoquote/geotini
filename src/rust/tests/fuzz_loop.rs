//! A long randomized decode loop, in addition to the cargo-fuzz targets in
//! fuzz/: random strings, damaged valid strings and strings with a valid
//! header and random bits. The decoder must refuse or decode, never panic,
//! and whatever it decodes must survive encoding and decoding again with
//! the same numbers.
//!
//! GEOTINI_FUZZ_ITERS sets the number of strings (default 200,000).

mod common;

use common::gen::{self, Rng};
use geotini::*;

const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

fn random_string(r: &mut Rng) -> String {
    let n = match r.below(4) {
        0 => r.below(8),
        1 => r.below(40),
        2 => r.below(300),
        _ => r.below(3000),
    } as usize;
    // Bias toward zero bits sometimes, so long runs and counts happen.
    let zero_bias = r.chance(0.5);
    (0..n)
        .map(|_| {
            let v = if zero_bias && r.chance(0.6) {
                r.below(4)
            } else {
                r.below(64)
            };
            A[v as usize] as char
        })
        .collect()
}

fn damage(r: &mut Rng, s: &str) -> String {
    let mut b = s.as_bytes().to_vec();
    for _ in 0..1 + r.below(4) {
        if b.is_empty() {
            break;
        }
        let i = r.below(b.len() as u64) as usize;
        match r.below(5) {
            0 => b[i] = A[r.below(64) as usize],
            1 => {
                b.remove(i);
            }
            2 => b.insert(i, A[r.below(64) as usize]),
            3 => b.truncate(i),
            _ => {
                let p = A.iter().position(|&c| c == b[i]).unwrap_or(0);
                b[i] = A[p ^ (1 << r.below(6))];
            }
        }
    }
    String::from_utf8(b).unwrap()
}

fn same_values(a: &Geometry, b: &Geometry) -> bool {
    a == b || format!("{a:?}") == format!("{b:?}")
}

#[test]
fn random_and_damaged_strings() {
    let iters = std::env::var("GEOTINI_FUZZ_ITERS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(200_000u64);
    let mut r = Rng(0xF022);
    let mut dec = Decoder::new();
    let mut enc = Encoder::new();
    let mut valid = Vec::new();
    let (mut accepted, mut refused, mut far) = (0u64, 0u64, 0u64);
    let mut codes = std::collections::BTreeMap::new();
    for i in 0..iters {
        let s = match r.below(3) {
            0 => random_string(&mut r),
            1 if !valid.is_empty() => {
                let base: &String = &valid[r.below(valid.len() as u64) as usize];
                damage(&mut r, base)
            }
            _ => {
                let o = gen::options(&mut r);
                let dim = gen::dim(&mut r);
                let g = gen::geometry(&mut r, o.precision, dim, 0);
                match enc.encode(&g, &o) {
                    Ok(s) => {
                        if valid.len() < 2000 {
                            valid.push(s.clone());
                        }
                        damage(&mut r, &s)
                    }
                    Err(_) => continue,
                }
            }
        };
        match dec.decode(&s) {
            Ok(g) => {
                accepted += 1;
                // Decoded values, encoded again at the string's precisions,
                // decode to exactly the same numbers. The exception is the
                // cos2Int case of roundtrip.rs: ortho at precision 0.
                let info = dec.peek(&s).unwrap();
                let s2 = enc
                    .encode(&g, &info.options())
                    .unwrap_or_else(|e| panic!("iteration {i}: {s}: {e}"));
                let g2 = dec
                    .decode(&s2)
                    .unwrap_or_else(|e| panic!("iteration {i}: {s2} refused: {e}"));
                if !same_values(&g, &g2) {
                    assert_eq!(info.precision, 0, "iteration {i}: {s} -> {s2}");
                    far += 1;
                }
            }
            Err(e) => {
                refused += 1;
                *codes.entry(e.code()).or_insert(0u64) += 1;
            }
        }
        let mut flat = Vec::new();
        let _ = dec.decode_line_into(&s, &mut flat);
        let _ = dec.peek(&s);
    }
    eprintln!("{iters} strings: {accepted} decoded ({far} far precision-0 rings), {refused} refused {codes:?}");
    assert!(accepted > 0 && refused > 0);
}

/// Damages a binary value: a byte replaced, dropped or added, a bit
/// flipped, or the value cut.
fn damage_bytes(r: &mut Rng, v: &[u8]) -> Vec<u8> {
    let mut b = v.to_vec();
    for _ in 0..1 + r.below(4) {
        if b.is_empty() {
            break;
        }
        let i = r.below(b.len() as u64) as usize;
        match r.below(5) {
            0 => b[i] = r.below(256) as u8,
            1 => {
                b.remove(i);
            }
            2 => b.insert(i, r.below(256) as u8),
            3 => b.truncate(i),
            _ => b[i] ^= 1 << r.below(8),
        }
    }
    b
}

/// The same for binary values (SPEC.md section 23): random bytes, damaged
/// values and the values of random geometries. The decoder refuses or
/// decodes, never panics and never answers BAD_CHARACTER; a value that
/// decodes and its string turn into each other; a value that's refused is
/// refused with the same code by from_bytes and canonical_bytes.
#[test]
fn random_and_damaged_values() {
    let iters = std::env::var("GEOTINI_FUZZ_ITERS")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(200_000u64);
    let mut r = Rng(0xB17E5);
    let mut dec = Decoder::new();
    let mut enc = Encoder::new();
    let mut valid: Vec<Vec<u8>> = Vec::new();
    let (mut accepted, mut refused) = (0u64, 0u64);
    let mut codes = std::collections::BTreeMap::new();
    for i in 0..iters {
        let v = match r.below(3) {
            0 => {
                let n = [r.below(4), r.below(12), r.below(64), r.below(600)][r.below(4) as usize];
                let zero_bias = r.chance(0.5);
                (0..n)
                    .map(|_| {
                        if zero_bias && r.chance(0.6) {
                            0
                        } else {
                            r.below(256) as u8
                        }
                    })
                    .collect()
            }
            1 if !valid.is_empty() => {
                let base = valid[r.below(valid.len() as u64) as usize].clone();
                damage_bytes(&mut r, &base)
            }
            _ => {
                let o = gen::options(&mut r);
                let dim = gen::dim(&mut r);
                let g = gen::geometry(&mut r, o.precision, dim, 0);
                match enc.encode_bytes(&g, &o) {
                    Ok(v) => {
                        if valid.len() < 2000 {
                            valid.push(v.clone());
                        }
                        if r.chance(0.5) {
                            v
                        } else {
                            damage_bytes(&mut r, &v)
                        }
                    }
                    Err(_) => continue,
                }
            }
        };
        let mut s = String::new();
        let from = dec.from_bytes_into(&v, &mut s);
        match dec.decode_bytes(&v) {
            Ok(g) => {
                accepted += 1;
                assert!(from.is_ok(), "iteration {i}: {v:02x?}");
                let g2 = dec
                    .decode(&s)
                    .unwrap_or_else(|e| panic!("iteration {i}: {s} refused: {e}"));
                assert!(same_values(&g, &g2), "iteration {i}: {v:02x?} -> {s}");
                let mut back = Vec::new();
                dec.to_bytes_into(&s, &mut back).unwrap();
                assert_eq!(back, v, "iteration {i}: {s}");
                let info = dec.peek_bytes(&v).unwrap();
                let v2 = enc
                    .encode_bytes(&g, &info.options())
                    .unwrap_or_else(|e| panic!("iteration {i}: {v:02x?}: {e}"));
                let mut t = Vec::new();
                dec.to_bytes_into(&enc.encode(&g, &info.options()).unwrap(), &mut t)
                    .unwrap();
                assert_eq!(v2, t, "iteration {i}: {v:02x?}");
            }
            Err(e) => {
                refused += 1;
                assert_ne!(e, Error::BadCharacter);
                assert_eq!(from.err(), Some(e), "iteration {i}: {v:02x?}");
                assert_eq!(dec.canonical_bytes(&v, None).err(), Some(e), "iteration {i}: {v:02x?}");
                *codes.entry(e.code()).or_insert(0u64) += 1;
            }
        }
        let _ = dec.decode_line_bytes_into(&v, &mut Vec::new());
    }
    eprintln!("{iters} values: {accepted} decoded, {refused} refused {codes:?}");
    assert!(accepted > 0 && refused > 0);
}
