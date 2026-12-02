//! Arbitrary flat buffers and offsets: the batch API checks them, and never
//! reads out of bounds or panics, whatever they are.
#![no_main]

use arbitrary::{Arbitrary, Unstructured};
use geotini::{decode, encode_ragged, Dim, GeometryType, Options, RaggedRef};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let mut u = Unstructured::new(data);
    let types = [
        GeometryType::Point,
        GeometryType::LineString,
        GeometryType::Polygon,
        GeometryType::MultiPoint,
        GeometryType::MultiLineString,
        GeometryType::MultiPolygon,
        GeometryType::GeometryCollection,
    ];
    let (Ok(&ty), Ok(&dim)) = (u.choose(&types), u.choose(&[Dim::Xy, Dim::Xyz, Dim::Xyzm])) else { return };
    let n = u.int_in_range(0..=200).unwrap_or(0);
    let coords: Vec<f64> = (0..n).map(|_| (i16::arbitrary(&mut u).unwrap_or(0) as f64) * 0.01).collect();
    let levels = u.int_in_range(0..=3).unwrap_or(0);
    let offsets: Vec<Vec<i64>> = (0..levels)
        .map(|_| {
            let k = u.int_in_range(0..=20).unwrap_or(0);
            let mut v: Vec<i64> = (0..k).map(|_| u.int_in_range(-2..=30).unwrap_or(0)).collect();
            if bool::arbitrary(&mut u).unwrap_or(false) {
                v.sort_unstable();
            }
            v
        })
        .collect();
    let slices: Vec<&[i64]> = offsets.iter().map(Vec::as_slice).collect();
    let Ok(arr) = RaggedRef::new(ty, dim, &coords, &slices) else { return };
    if let Ok((text, ends)) = encode_ragged(&arr, &Options::default()) {
        assert_eq!(ends.len(), arr.len());
        let mut start = 0;
        for &end in &ends {
            decode(&text[start..end]).expect("each string decodes");
            start = end;
        }
    }
});
