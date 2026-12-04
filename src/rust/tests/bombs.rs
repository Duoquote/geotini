//! Decompression bombs (SPEC.md section 15): forged counts are refused
//! before anything is allocated, and a valid string never gives more than
//! 24 points per character, so time and memory stay linear in the input.
//! With the default limits (SPEC.md section 14) a string that holds too much
//! is refused at the count that says so.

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
        assert!(c.get("options").is_none());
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
        // A line of n positions counts n + 2 against maxPositions.
        let o = DecodeOptions::new().with_max_positions(Some(n as u64 + 2));
        let back = decode_line_with(&s, &o).unwrap();
        assert_eq!(back.len(), n);
        let o = o.with_max_positions(Some(n as u64 + 1));
        assert_eq!(decode_line_with(&s, &o), Err(Error::LimitExceeded));
    }
}

/// Forged counts in every position a count can take, past the bounds rule:
/// refused as TRUNCATED, like any count the rest of the string can't hold,
/// and fast.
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
            assert_eq!(r.err(), Some(Error::Truncated), "{bits}");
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
            "wide path with Z and M",
            build(&|b| {
                b.put("1110 001 0101 101100 0101 0 0101 0 00 0");
                b.path(false);
                b.put(&("0".repeat(24) + "00000000 000011"));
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
/// reserved 1.9 GB, and 190 MB at 100,000 characters. With the limits lifted
/// the counts are read on and the strings refused right after them.
#[test]
fn counts_with_nothing_behind_them_allocate_little() {
    let mut dec = Decoder::with_options(DecodeOptions::unlimited());
    for chars in [10_000, 100_000, 1_000_000] {
        // The decoder's copy of the string (6 bits a character), the first
        // part of a path (2 MB of doubles with Z and M), and of each count.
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
            let o = DecodeOptions::unlimited();
            let (r, bytes) = peak_bytes(|| decode_ragged_with(&batch, ty, Dim::Xy, &o).map(|_| ()));
            assert_eq!(
                r.map_err(|e| (e.index, e.error)),
                Err((0, code)),
                "{name} ({chars}), decode_ragged"
            );
            assert!(bytes <= limit, "{name} ({chars}), decode_ragged: {bytes} bytes");
        }
    }
}

/// With the default limits the same strings are refused at the count that
/// says they hold too much, with nothing reserved for it: past 43,690
/// characters nearly every one of them can hold more than 2^20. The 32
/// collections hold 33 and keep their code.
#[test]
fn default_limits_refuse_at_the_count() {
    let mut dec = Decoder::new();
    for chars in [100_000, 1_000_000] {
        for (name, s, code) in adversarial(chars) {
            // A split path's count is at most the bits left, 600,000 at
            // 100,000 characters.
            let small = name == "32 collections" || (name == "split path" && chars < 200_000);
            let want = if small { code } else { Error::LimitExceeded };
            let (r, bytes) = peak_bytes(|| dec.decode(&s).map(|_| ()));
            assert_eq!(r, Err(want), "{name} ({chars})");
            // The decoder's copy of the string and the first part of each
            // container count above the path.
            let limit = chars + (2 << 20);
            assert!(bytes <= limit, "{name} ({chars}): {bytes} bytes");
            if name.contains("path") {
                let (r, bytes) = peak_bytes(|| dec.decode_line_into(&s, &mut Vec::new()).map(|_| ()));
                assert_eq!(r, Err(want), "{name} ({chars}), decode_line_into");
                // Refused at the path's count, nothing is reserved for it.
                let limit = if want == Error::LimitExceeded {
                    chars + (256 << 10)
                } else {
                    limit
                };
                assert!(bytes <= limit, "{name} ({chars}), decode_line_into: {bytes} bytes");
            }
        }
    }
    // A string longer than maxLength is refused before it's looked at.
    let s = "A".repeat((1 << 24) + 1);
    let (r, bytes) = peak_bytes(|| dec.decode(&s).map(|_| ()));
    assert_eq!(r, Err(Error::LimitExceeded));
    assert!(bytes < 1024, "{bytes} bytes");
    assert_eq!(dec.decode(&s[1..]).err(), Some(Error::TrailingData));
}

/// A path reserves at most min(m + 1, 65,536) positions of `v` values from
/// its count, whatever `v` is (SPEC.md section 15 allows all m positions
/// when v * m fits the bits left; this decoder never takes that exception).
/// Wide paths with Z, and with Z and M, of counts just under and just past
/// v * m = bitsLeft, refused right after the count.
#[test]
fn paths_with_z_and_m_reserve_within_the_rule() {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    fn eg3(n: usize) -> String {
        let b = format!("{:b}", n + 8);
        "0".repeat(b.len() - 4) + &b
    }
    let mut dec = Decoder::with_options(DecodeOptions::unlimited());
    for chars in [20_000usize, 200_000] {
        for (v, head) in [
            (3usize, "1110 001 0101 101000 0101 0 00 0"),
            (4, "1110 001 0101 101100 0101 0 0101 0 00 0"),
        ] {
            let head: String = head.chars().filter(|&c| c != ' ').collect();
            // A first position of zeros, then a long-form parameter the
            // short form reaches: NON_CANONICAL right after the count.
            let tail = "0".repeat(6 * v) + "00000000000011";
            for delta in [-2i64, -1, 0, 1, 2] {
                let total = 6 * chars;
                // bitsLeft after a count of about the right length.
                let guess = (total - head.len() - eg3(total / v).len()) / v;
                let m = (guess as i64 + delta) as usize;
                let mut bits = head.clone() + &eg3(m) + &tail;
                assert!(bits.len() <= total);
                bits.extend(std::iter::repeat('1').take(total - bits.len()));
                let s: String = bits
                    .as_bytes()
                    .chunks(6)
                    .map(|c| A[c.iter().fold(0, |x, &b| x << 1 | (b - b'0') as usize)] as char)
                    .collect();
                let (r, bytes) = peak_bytes(|| dec.decode(&s).map(|_| ()));
                assert_eq!(r, Err(Error::NonCanonical), "v {v} m {m}");
                let rule = 8 * v * (m + 1).min(65_536);
                assert!(bytes <= chars + rule + (64 << 10), "v {v} m {m}: {bytes} bytes");
            }
        }
    }
}

/// The bits of 32 nested collections whose every count is the largest the
/// bounds rule allows, then zeros up to `total` bits. The innermost
/// collection's members use up what's left, and every member left in the 31
/// around it lies past the end.
fn nested_past_the_end(total: usize) -> String {
    fn eg3(n: usize) -> String {
        let b = format!("{:b}", n + 8);
        "0".repeat(b.len() - 4) + &b
    }
    let mut bits = String::from("10100");
    for level in 0..32 {
        if level > 0 {
            bits.push_str("110");
        }
        let left = |b: &str, c: &str| total - b.len() - c.len();
        let mut n = total / 4;
        while n > left(&bits, &eg3(n)) / 4 {
            n = left(&bits, &eg3(n)) / 4;
        }
        bits.push_str(&eg3(n));
    }
    bits.extend(std::iter::repeat('0').take(total - bits.len()));
    bits
}

/// A decoder that reads zero bits past the end of a refused input builds an
/// empty Point from every 4 of them (type 000, no position) before it finds
/// the end: 84 MB and 66 ms for a value of 32,767 bytes, which the default
/// maxPositions doesn't count, and gigabytes with the limits lifted. Every
/// entry point stops at the first member past the end, TRUNCATED.
#[test]
fn members_past_the_end_are_not_built() {
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let pack = |bits: &str, unit: usize| -> Vec<u8> {
        bits.as_bytes()
            .chunks(unit)
            .map(|c| c.iter().fold(0u8, |v, &x| v << 1 | (x - b'0')))
            .collect()
    };
    // Just under what the default maxPositions counts: 2^20 / 32 bytes and
    // 2^20 / 24 characters.
    let value = pack(&nested_past_the_end(8 * 32_767), 8);
    let string: String = pack(&nested_past_the_end(6 * 43_690), 6)
        .iter()
        .map(|&v| A[v as usize] as char)
        .collect();
    let wo = wkb::WriteOptions::iso();
    type Run<'a> = Box<dyn Fn(&mut Decoder) -> Result<(), Error> + 'a>;
    let runs: Vec<(&str, Run<'_>)> = vec![
        ("decode_value", Box::new(|d| d.decode_value(&value).map(|_| ()))),
        ("decode", Box::new(|d| d.decode(&string).map(|_| ()))),
        (
            "decode_wkb_value_into",
            Box::new(|d| d.decode_wkb_value_into(&value, &wo, &mut Vec::new())),
        ),
        (
            "decode_wkb_into",
            Box::new(|d| d.decode_wkb_into(&string, &wo, &mut Vec::new())),
        ),
        (
            "from_value_into",
            Box::new(|d| d.from_value_into(&value, &mut String::new())),
        ),
        ("to_value_into", Box::new(|d| d.to_value_into(&string, &mut Vec::new()))),
        (
            "canonical_value",
            Box::new(|d| d.canonical_value(&value, None).map(|_| ())),
        ),
        ("canonical", Box::new(|d| d.canonical(&string, None).map(|_| ()))),
    ];
    for o in [DecodeOptions::new(), DecodeOptions::unlimited()] {
        let mut dec = Decoder::with_options(o);
        for (name, f) in &runs {
            let t = Instant::now();
            let (r, bytes) = peak_bytes(|| f(&mut dec));
            assert_eq!(r, Err(Error::Truncated), "{name}");
            // The members the input does hold: the innermost collection's
            // 65,000 empty Points, 4 bits each, which take about 4 MB as a
            // tree of geometries.
            assert!(bytes <= 8 << 20, "{name}: {bytes} bytes");
            assert!(t.elapsed() < Duration::from_millis(20), "{name}: {:?}", t.elapsed());
        }
    }
}

/// An input over max_length is refused before anything is reserved for it,
/// by every free function. to_value and from_value reserved the size of
/// their input and a third more, and decode_wkb six and eight times it,
/// before the decoder judged the length: 64 MB to refuse 50 MB at
/// max_length 10.
#[test]
fn over_max_length_reserves_nothing() {
    let string = "A".repeat(20 << 20);
    let value = vec![0u8; 20 << 20];
    let o = DecodeOptions::new().with_max_length(Some(10));
    type Run<'a> = Box<dyn Fn() -> Result<(), Error> + 'a>;
    let runs: Vec<(&str, Run<'_>)> = vec![
        ("to_value", Box::new(|| to_value(&string, &o).map(|_| ()))),
        ("from_value", Box::new(|| from_value(&value, &o).map(|_| ()))),
        ("decode_wkb", Box::new(|| decode_wkb(&string, &o).map(|_| ()))),
        (
            "decode_wkb_value",
            Box::new(|| decode_wkb_value(&value, &o).map(|_| ())),
        ),
        ("decode_with", Box::new(|| decode_with(&string, &o).map(|_| ()))),
        (
            "decode_value_with",
            Box::new(|| decode_value_with(&value, &o).map(|_| ())),
        ),
        (
            "canonical_with",
            Box::new(|| canonical_with(&string, &o, None).map(|_| ())),
        ),
        (
            "canonical_value_with",
            Box::new(|| canonical_value_with(&value, &o, None).map(|_| ())),
        ),
    ];
    for (name, f) in runs {
        let (r, bytes) = peak_bytes(f);
        assert_eq!(r, Err(Error::LimitExceeded), "{name}");
        assert!(bytes < 1024, "{name}: {bytes} bytes");
    }
}

/// A value refused by its header or its check isn't copied first: the
/// decoder copied every value whole before it looked at the first byte. And
/// the thread's decoder, which the free functions use, doesn't keep what a
/// large input made it allocate: it kept the copy of a 16 MB value and the
/// values of the longest path it had written as WKB, for the life of the
/// thread.
#[test]
fn values_are_judged_before_they_are_copied_and_nothing_large_is_kept() {
    let live = || LIVE.with(|l| l.get());
    let o = DecodeOptions::new();
    let mut reserved = vec![0u8; 1 << 24];
    reserved[0] = 0xf0;
    // The extended header of a Point with the full check, and a check that fails.
    let mut checked = vec![0u8; 1 << 24];
    checked[..3].copy_from_slice(&[0xe0, 0x01, 0x00]);
    // A valid line of a million points, 2.9 MB.
    let pts: Vec<[f64; 2]> = (0..1_000_000)
        .map(|i| [52.0 + (i % 977) as f64 * 1e-5, 13.0 + (i / 977) as f64 * 1e-5])
        .collect();
    let line = encode_line_value(&pts, &Options::default()).unwrap();
    drop(pts);
    let refused: [(&str, &[u8], Error); 2] = [
        ("a reserved first byte", &reserved, Error::UnsupportedVersion),
        ("a check that fails", &checked, Error::Checksum),
    ];
    for (name, v, code) in refused {
        let base = live();
        let (r, bytes) = peak_bytes(|| decode_value_with(v, &o).map(|_| ()));
        assert_eq!(r, Err(code), "{name}");
        assert!(bytes < 64 << 10, "{name}: {bytes} bytes");
        let (r, bytes) = peak_bytes(|| from_value(v, &o).map(|_| ()));
        assert_eq!(r, Err(code), "{name}, from_value");
        assert!(bytes < 64 << 10, "{name}, from_value: {bytes} bytes");
        assert!(live() - base < 64 << 10, "{name}: {} bytes kept", live() - base);
    }
    // Only the header is read: nothing like the value's size is copied.
    let (r, bytes) = peak_bytes(|| Decoder::new().peek_value(&line).map(|_| ()));
    assert_eq!(r, Ok(()));
    assert!(bytes < 64 << 10, "peek_value: {bytes} bytes");
    // A large value decoded and converted: what's kept between calls is at
    // most 4 MiB for each of the decoder's three buffers. It was 16.8 MB
    // here: the values of the line's path, 16 MB, and the copy of the value.
    let base = live();
    assert_eq!(decode_line_value(&line).map(|l| l.len()), Ok(1_000_000));
    assert!(from_value(&line, &o).is_ok());
    assert!(decode_wkb_value(&line, &o).is_ok());
    let kept = live() - base;
    assert!(kept <= 12 << 20, "{kept} bytes kept");
}
