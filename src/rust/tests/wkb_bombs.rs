//! Hostile WKB: forged counts and deep nesting are refused at once, and
//! reading any WKB allocates at most a few times its size. Alone in its
//! file, so the counting allocator sees only this test.

use geotini::{Encoder, Options};
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Counts the bytes allocated, for the bombs below.
struct Counting;
static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, l: Layout) -> *mut u8 {
        let n = LIVE.fetch_add(l.size(), Ordering::Relaxed) + l.size();
        PEAK.fetch_max(n, Ordering::Relaxed);
        System.alloc(l)
    }
    unsafe fn dealloc(&self, p: *mut u8, l: Layout) {
        LIVE.fetch_sub(l.size(), Ordering::Relaxed);
        System.dealloc(p, l)
    }
}

#[global_allocator]
static A: Counting = Counting;

/// Forged counts and deep nesting: refused at once, and reading any WKB
/// allocates at most a few times its size.
#[test]
fn bombs() {
    let mut cases: Vec<Vec<u8>> = Vec::new();
    // A MultiPolygon of 2^32 - 1 polygons, in 9 bytes.
    let mut b = vec![1u8, 6, 0, 0, 0];
    b.extend_from_slice(&u32::MAX.to_le_bytes());
    cases.push(b);
    // 32 nested collections of 1 member each, then a count the bytes can't
    // hold, padded to 1 MB.
    let mut b = Vec::new();
    for _ in 0..32 {
        b.extend_from_slice(&[1, 7, 0, 0, 0, 1, 0, 0, 0]);
    }
    b.extend_from_slice(&[1, 4, 0, 0, 0]);
    b.extend_from_slice(&u32::MAX.to_le_bytes());
    b.resize(1 << 20, 0);
    cases.push(b);
    // A collection of 116,508 empty collections, 1 MB, which is valid.
    let n = ((1 << 20) - 9) / 9;
    let mut b = vec![1u8, 7, 0, 0, 0];
    b.extend_from_slice(&(n as u32).to_le_bytes());
    for _ in 0..n {
        b.extend_from_slice(&[1, 7, 0, 0, 0, 0, 0, 0, 0]);
    }
    cases.push(b);
    // A MultiPoint of 49,932 2D points, 1 MB.
    let n = ((1 << 20) - 9) / 21;
    let mut b = vec![1u8, 4, 0, 0, 0];
    b.extend_from_slice(&(n as u32).to_le_bytes());
    for i in 0..n {
        b.extend_from_slice(&[1, 1, 0, 0, 0]);
        b.extend_from_slice(&(i as f64).to_le_bytes());
        b.extend_from_slice(&1.0f64.to_le_bytes());
    }
    cases.push(b);
    let mut enc = Encoder::new();
    let o = Options::default();
    for b in &cases {
        let _ = enc.encode_wkb(b, &o);
    }
    for b in &cases {
        let t = std::time::Instant::now();
        let base = LIVE.load(Ordering::Relaxed);
        PEAK.store(base, Ordering::Relaxed);
        let r = enc.encode_wkb(b, &o);
        let peak = PEAK.load(Ordering::Relaxed) - base;
        let mut fresh = Encoder::new();
        PEAK.store(LIVE.load(Ordering::Relaxed), Ordering::Relaxed);
        let base = LIVE.load(Ordering::Relaxed);
        let _ = fresh.encode_wkb(b, &o);
        let first = PEAK.load(Ordering::Relaxed) - base;
        assert!(t.elapsed().as_millis() < 500, "{:?}", r);
        assert!(
            first < 8 * b.len() + (1 << 16),
            "{} bytes for {} bytes of WKB: {r:?}",
            first,
            b.len()
        );
        assert!(peak <= first);
    }
}
