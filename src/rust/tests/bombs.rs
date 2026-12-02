//! Decompression bombs (SPEC.md section 15): forged counts are refused
//! before anything is allocated, and a valid string never gives more than
//! 24 points per character, so time and memory stay linear in the input.

mod common;

use geotini::*;
use std::time::{Duration, Instant};

#[test]
fn forged_counts_are_refused_quickly() {
    let cases = common::vectors("invalid.json");
    let bombs: Vec<_> = cases
        .iter()
        .filter(|c| c["why"].as_str().is_some_and(|w| w.starts_with("bomb")))
        .collect();
    assert!(bombs.len() >= 10);
    let mut dec = Decoder::new();
    for c in bombs {
        let s = c["string"].as_str().unwrap();
        let t = Instant::now();
        let r = if c["kind"] == "line" {
            dec.decode_line_into(s, &mut Vec::new()).map(|_| ())
        } else {
            dec.decode(s).map(|_| ())
        };
        assert_eq!(r.unwrap_err().code(), c["code"].as_str().unwrap(), "{s}");
        assert!(t.elapsed() < Duration::from_millis(50), "{s} took {:?}", t.elapsed());
    }
}

/// The largest legitimate expansion: one point repeated, written as
/// all-zero blocks of 16 points in 4 bits each.
#[test]
fn repeated_points_stay_under_24_per_character() {
    for n in [100usize, 10_000, 1_000_000] {
        let pts = vec![[52.5, 13.4]; n];
        let s = encode_line(&pts, &Options::default()).unwrap();
        let ratio = n as f64 / s.len() as f64;
        assert!(ratio <= 24.0, "{n} points in {} characters", s.len());
        let back = decode_line(&s).unwrap();
        assert_eq!(back.len(), n);
    }
}

/// Forged counts in every position a count can take, at the limit of the
/// bounds rule: refused, and fast.
#[test]
fn counts_past_the_bounds_rule() {
    // A count with z leading zeros and all-ones remainder, in bits.
    fn count_bits(z: usize) -> String {
        "0".repeat(z) + "1" + &"1".repeat(z + 3)
    }
    fn to_text(bits: &str) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        let mut b = bits.to_string();
        while b.len() % 6 != 0 {
            b.push('0');
        }
        b.as_bytes()
            .chunks(6)
            .map(|c| A[usize::from_str_radix(std::str::from_utf8(c).unwrap(), 2).unwrap()] as char)
            .collect()
    }
    let mut dec = Decoder::new();
    for z in [5usize, 10, 15, 20, 23] {
        let c = count_bits(z);
        let padding = "0".repeat(120);
        let strings = [
            // LineString p5, mode 0, open, count
            format!("0010000{c}{padding}"),
            // MultiLineString p5, mode 0, count of lines
            format!("1001000{c}{padding}"),
            // MultiPolygon p5, mode 0, count of polygons
            format!("011000{c}{padding}"),
            // Polygon p5, mode 0, ring count
            format!("0100000{c}{padding}"),
            // GeometryCollection p5, count of members
            format!("10100{c}{padding}"),
        ];
        for bits in strings {
            let s = to_text(&bits);
            let t = Instant::now();
            let r = dec.decode(&s);
            assert_eq!(r.err(), Some(Error::CountTooLarge), "{bits}");
            assert!(t.elapsed() < Duration::from_millis(20));
        }
    }
    // 24 leading zeros: refused as soon as the 24th is read.
    assert_eq!(
        dec.decode(&to_text(&("0010000".to_string() + &"0".repeat(30)))).err(),
        Some(Error::CountTooLarge)
    );
}
