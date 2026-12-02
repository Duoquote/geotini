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

/// Counts every byte this thread has allocated and not freed, and the most
/// at once, for `allocated_at_most`.
struct Counting;

thread_local! {
    static LIVE: std::cell::Cell<isize> = const { std::cell::Cell::new(0) };
    static PEAK: std::cell::Cell<isize> = const { std::cell::Cell::new(0) };
}

fn count(d: isize) {
    let _ = LIVE.try_with(|live| {
        let v = live.get() + d;
        live.set(v);
        let _ = PEAK.try_with(|p| p.set(p.get().max(v)));
    });
}

// SAFETY: forwards to the system allocator; the counting touches only
// thread-locals that don't allocate.
unsafe impl std::alloc::GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: std::alloc::Layout) -> *mut u8 {
        count(l.size() as isize);
        // SAFETY: as the caller promised.
        unsafe { std::alloc::System.alloc(l) }
    }
    unsafe fn dealloc(&self, p: *mut u8, l: std::alloc::Layout) {
        count(-(l.size() as isize));
        // SAFETY: as the caller promised.
        unsafe { std::alloc::System.dealloc(p, l) }
    }
    unsafe fn realloc(&self, p: *mut u8, l: std::alloc::Layout, new: usize) -> *mut u8 {
        count(new as isize - l.size() as isize);
        // SAFETY: as the caller promised.
        unsafe { std::alloc::System.realloc(p, l, new) }
    }
}

#[global_allocator]
static COUNTING: Counting = Counting;

/// The most bytes `f` had allocated at once, on this thread.
fn peak_bytes<T>(f: impl FnOnce() -> T) -> (T, usize) {
    let base = LIVE.with(|l| l.get());
    PEAK.with(|p| p.set(base));
    let r = f();
    (r, (PEAK.with(|p| p.get()) - base) as usize)
}

/// Strings of `chars` characters whose every count is the largest the
/// bounds rule lets through at that point, with data refused right after
/// the counts. The rule can pass at every level at once: 32 nested
/// collections of 1.5 million members each fit in a megabyte, and so does a
/// path of 24 million points.
fn adversarial(chars: usize) -> Vec<(&'static str, String, Error)> {
    struct B {
        total: usize,
        bits: String,
    }
    fn eg3(n: usize) -> String {
        let b = format!("{:b}", n + 8);
        "0".repeat(b.len() - 4) + &b
    }
    impl B {
        fn put(&mut self, s: &str) {
            self.bits.extend(s.chars().filter(|&c| c != ' '));
        }
        fn left(&self, c: &str) -> usize {
            self.total - self.bits.len() - c.len()
        }
        fn container(&mut self) {
            let mut n = self.total / 4;
            while n > self.left(&eg3(n)) / 4 {
                n = self.left(&eg3(n)) / 4;
            }
            self.put(&eg3(n));
        }
        fn path(&mut self, split: bool) {
            let lim = |b: &B, n| {
                let l = b.left(&eg3(n));
                if split {
                    l + 1
                } else {
                    4 * l + 1
                }
            };
            let mut n = 4 * self.total;
            while n > lim(self, n) {
                n = lim(self, n);
            }
            self.put(&eg3(n));
        }
        fn collections(&mut self) {
            self.put("10100");
            self.container();
            for _ in 0..31 {
                self.put("110");
                self.container();
            }
        }
    }
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // After a path's count: a p5 first position of zero bits, then a block
    // parameter in the long form the short one could write.
    let fail = "0".repeat(49) + "00000000 00011";
    let build = |f: &dyn Fn(&mut B)| {
        let mut b = B {
            total: 6 * chars,
            bits: String::new(),
        };
        f(&mut b);
        let mut bits = b.bits.into_bytes();
        bits.resize(6 * chars, b'1');
        bits.chunks(6)
            .map(|c| A[c.iter().fold(0, |v, &x| v << 1 | (x - b'0') as usize)] as char)
            .collect::<String>()
    };
    vec![
        (
            "path",
            build(&|b| {
                b.put("0010 00 0");
                b.path(false);
                b.put(&fail)
            }),
            Error::NonCanonical,
        ),
        (
            "split path",
            build(&|b| {
                b.put("0010 10 0");
                b.path(true);
                b.put(&fail)
            }),
            Error::NonCanonical,
        ),
        (
            "wide path with Z",
            build(&|b| {
                b.put("1110 001 0101 101000 0101 0 00 0");
                b.path(false);
                b.put(&("0".repeat(18) + "00000000 000011"));
            }),
            Error::NonCanonical,
        ),
        (
            "MultiLineString",
            build(&|b| {
                b.put("10010 00");
                b.container();
                b.put("0");
                b.path(false);
                b.put(&fail);
            }),
            Error::NonCanonical,
        ),
        (
            "MultiPolygon",
            build(&|b| {
                b.put("0110 00");
                b.container();
                b.put("0");
                b.container();
                b.path(false);
                b.put(&fail);
            }),
            Error::NonCanonical,
        ),
        (
            "32 collections",
            build(&|b| {
                b.collections();
                b.put("111")
            }),
            Error::UnsupportedVersion,
        ),
        (
            "32 collections, MultiPolygon",
            build(&|b| {
                b.collections();
                b.put("101 00");
                b.container();
                b.put("0");
                b.container();
                b.path(false);
                b.put(&fail);
            }),
            Error::NonCanonical,
        ),
    ]
}

/// Before the vectors grew with the data, a megabyte of 32 collections
/// reserved 1.9 GB, and 190 MB at 100,000 characters.
#[test]
fn counts_with_nothing_behind_them_allocate_little() {
    let mut dec = Decoder::new();
    for chars in [10_000, 100_000, 1_000_000] {
        // The decoder's copy of the string (6 bits a character), the first
        // part of a path (1 MB of 2D doubles), and of each count.
        let limit = chars + (4 << 20);
        for (name, s, code) in adversarial(chars) {
            assert_eq!(s.len(), chars);
            let t = Instant::now();
            let (r, bytes) = peak_bytes(|| dec.decode(&s).map(|_| ()));
            assert_eq!(r, Err(code), "{name} ({chars})");
            assert!(bytes <= limit, "{name} ({chars}): {bytes} bytes");
            assert!(
                t.elapsed() < Duration::from_millis(250),
                "{name} ({chars}): {:?}",
                t.elapsed()
            );
            if name.contains("path") {
                let (r, bytes) = peak_bytes(|| dec.decode_line_into(&s, &mut Vec::new()).map(|_| ()));
                assert_eq!(r, Err(code), "{name} ({chars}), decode_line_into");
                assert!(bytes <= limit, "{name} ({chars}), decode_line_into: {bytes} bytes");
            }
            let ty = match name {
                "MultiLineString" => GeometryType::MultiLineString,
                "MultiPolygon" => GeometryType::MultiPolygon,
                _ if name.contains("path") && !name.contains("Z") => GeometryType::LineString,
                _ => continue,
            };
            let batch = vec![s.as_str(); 10];
            let (r, bytes) = peak_bytes(|| decode_ragged(&batch, ty, Dim::Xy).map(|_| ()));
            assert_eq!(
                r.map_err(|e| (e.index, e.error)),
                Err((0, code)),
                "{name} ({chars}), decode_ragged"
            );
            assert!(bytes <= limit, "{name} ({chars}), decode_ragged: {bytes} bytes");
        }
    }
}
