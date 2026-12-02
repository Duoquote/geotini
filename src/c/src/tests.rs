//! Unit tests through the exported functions, called the way C calls them.
//! tests/*.c run the same kind of checks from C against the built
//! libraries.

use super::*;
use serde_json::Value;
use std::ffi::CStr;
use std::path::PathBuf;

const NUL: usize = GEOTINI_NUL_TERMINATED;

fn vectors(name: &str) -> Vec<Value> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../vectors")
        .join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let v: Value = serde_json::from_str(&text).unwrap();
    v["cases"].as_array().unwrap().clone()
}

fn opts(v: &Value) -> geotini_options {
    let mut o = geotini_options {
        precision: 0,
        z_precision: 0,
        m_precision: 0,
        checksum: 0,
        favor: 0,
    };
    unsafe { geotini_options_init(&mut o) };
    let p = |k: &str, d: i32| v.get(k).and_then(Value::as_i64).map_or(d, |x| x as i32);
    o.precision = p("precision", 5);
    o.z_precision = p("zPrecision", GEOTINI_SAME_PRECISION);
    o.m_precision = p("mPrecision", GEOTINI_SAME_PRECISION);
    o.checksum = i32::from(v.get("checksum").and_then(Value::as_bool).unwrap_or(false));
    o.favor = match v.get("favor").and_then(Value::as_str) {
        Some("size") => 1,
        Some("speed") => 2,
        _ => 0,
    };
    o
}

fn name(code: geotini_status) -> &'static str {
    unsafe { CStr::from_ptr(geotini_error_name(code as i32)) }
        .to_str()
        .unwrap()
}

/// Encodes JSON text through the C API: the string, or the code's name.
fn encode_json(json: &str, o: &geotini_options) -> Result<String, &'static str> {
    let mut out = ptr::null_mut();
    let mut len = 0usize;
    let r = unsafe { geotini_encode_geojson(json.as_ptr().cast(), json.len(), o, &mut out, &mut len) };
    if r != GEOTINI_OK {
        assert!(out.is_null());
        return Err(name(r));
    }
    let s = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_owned();
    assert_eq!(s.len(), len);
    unsafe { geotini_free_string(out) };
    Ok(s)
}

fn decode_json(s: &str) -> Result<Value, &'static str> {
    let mut out = ptr::null_mut();
    let mut len = 0usize;
    let r = unsafe { geotini_decode_geojson(s.as_ptr().cast(), s.len(), &mut out, &mut len) };
    if r != GEOTINI_OK {
        assert!(out.is_null());
        return Err(name(r));
    }
    let text = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_owned();
    assert_eq!(text.len(), len);
    unsafe { geotini_free_string(out) };
    Ok(serde_json::from_str(&text).unwrap())
}

fn decode_line(s: &str) -> Result<(Vec<f64>, i32), &'static str> {
    let mut line = geotini_line {
        coords: ptr::null_mut(),
        len: 0,
        dim: 0,
    };
    let r = unsafe { geotini_decode_line(s.as_ptr().cast(), s.len(), &mut line) };
    if r != GEOTINI_OK {
        assert!(line.coords.is_null() && line.len == 0);
        return Err(name(r));
    }
    let v = if line.len == 0 {
        Vec::new()
    } else {
        unsafe { std::slice::from_raw_parts(line.coords, line.len) }.to_vec()
    };
    let dim = line.dim;
    unsafe { geotini_free_line(&mut line) };
    assert!(line.coords.is_null());
    Ok((v, dim))
}

/// Exact equality of numbers in two JSON values, bit for bit.
fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64().unwrap().to_bits() == y.as_f64().unwrap().to_bits(),
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(p, q)| same(p, q)),
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

#[test]
fn versions_match_the_manifest() {
    let v = unsafe { CStr::from_ptr(geotini_version()) }.to_str().unwrap();
    assert_eq!(v, env!("CARGO_PKG_VERSION"));
    let parts = [GEOTINI_VERSION_MAJOR, GEOTINI_VERSION_MINOR, GEOTINI_VERSION_PATCH].map(|x| x.to_string());
    assert_eq!(parts.join("."), v);
    assert_eq!(geotini_format_version(), 1);
}

#[test]
fn every_code_has_a_name_and_the_decode_codes_match_the_crate() {
    // The table lists every status once.
    for (i, c) in CODES.iter().enumerate() {
        assert!(CODES[..i].iter().all(|d| d.0 != c.0 && d.1 != c.1), "{:?}", c.0);
        assert_eq!(name(c.0), c.1.to_str().unwrap());
    }
    assert_eq!(name(GEOTINI_OK), "OK");
    for bad in [-1, 14, 99, 105, 204, 300, i32::MIN, i32::MAX] {
        assert_eq!(
            unsafe { CStr::from_ptr(geotini_error_name(bad)) }.to_bytes(),
            b"UNKNOWN"
        );
        assert_eq!(
            unsafe { CStr::from_ptr(geotini_error_message(bad)) }.to_bytes(),
            b"unknown error code"
        );
    }
    // Every crate error maps to a status with the crate's spelling.
    use codec::Error as E;
    for e in [
        E::Truncated,
        E::BadCharacter,
        E::UnsupportedVersion,
        E::BadHeader,
        E::NonCanonical,
        E::Checksum,
        E::BadMode,
        E::CountTooLarge,
        E::OutOfRange,
        E::EmptyClosedPath,
        E::TooDeep,
        E::TrailingData,
        E::WrongType,
        E::InvalidPrecision,
        E::InvalidCoordinate,
        E::CoordinateTooLarge,
        E::DimensionMismatch,
        E::InvalidOffsets,
    ] {
        let s = status(e);
        assert_eq!(name(s), e.code());
        assert_eq!((s as i32) < 100, e.is_decode_error(), "{e:?}");
    }
    // The ABI values, spelled out: these never change.
    let fixed = [
        (GEOTINI_OK, 0),
        (GEOTINI_TRUNCATED, 1),
        (GEOTINI_BAD_CHARACTER, 2),
        (GEOTINI_UNSUPPORTED_VERSION, 3),
        (GEOTINI_BAD_HEADER, 4),
        (GEOTINI_NON_CANONICAL, 5),
        (GEOTINI_CHECKSUM, 6),
        (GEOTINI_BAD_MODE, 7),
        (GEOTINI_COUNT_TOO_LARGE, 8),
        (GEOTINI_OUT_OF_RANGE, 9),
        (GEOTINI_EMPTY_CLOSED_PATH, 10),
        (GEOTINI_TOO_DEEP, 11),
        (GEOTINI_TRAILING_DATA, 12),
        (GEOTINI_WRONG_TYPE, 13),
        (GEOTINI_INVALID_PRECISION, 100),
        (GEOTINI_INVALID_COORDINATE, 101),
        (GEOTINI_COORDINATE_TOO_LARGE, 102),
        (GEOTINI_DIMENSION_MISMATCH, 103),
        (GEOTINI_INVALID_OFFSETS, 104),
        (GEOTINI_NULL_POINTER, 200),
        (GEOTINI_INVALID_ARGUMENT, 201),
        (GEOTINI_INVALID_JSON, 202),
        (GEOTINI_INVALID_GEOJSON, 203),
        (GEOTINI_INTERNAL_ERROR, 299),
    ];
    assert_eq!(fixed.len(), CODES.len());
    for (s, v) in fixed {
        assert_eq!(s as i32, v);
    }
}

#[test]
fn a_panic_becomes_an_internal_error() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(|_| {}));
    let r = guard(|| panic!("boom"));
    std::panic::set_hook(prev);
    assert_eq!(r, GEOTINI_INTERNAL_ERROR);
    assert_eq!(guard(|| Ok(())), GEOTINI_OK);
    assert_eq!(guard(|| Err(GEOTINI_CHECKSUM)), GEOTINI_CHECKSUM);
}

#[test]
fn options_defaults_and_ranges() {
    let mut o = geotini_options {
        precision: 9,
        z_precision: 9,
        m_precision: 9,
        checksum: 9,
        favor: 9,
    };
    unsafe { geotini_options_init(&mut o) };
    assert_eq!(
        (o.precision, o.z_precision, o.m_precision, o.checksum, o.favor),
        (5, -1, -1, 0, 0)
    );
    unsafe { geotini_options_init(ptr::null_mut()) };
    let point = r#"{"type":"Point","coordinates":[13.40495,52.52001]}"#;
    assert_eq!(encode_json(point, &o).unwrap(), "DZqSC6hPP");
    for (field, value, want) in [
        (0, -1, "INVALID_PRECISION"),
        (0, 16, "INVALID_PRECISION"),
        (1, -2, "INVALID_PRECISION"),
        (1, 16, "INVALID_PRECISION"),
        (2, 99, "INVALID_PRECISION"),
        (4, 3, "INVALID_ARGUMENT"),
        (4, -1, "INVALID_ARGUMENT"),
    ] {
        let mut b = o;
        *[
            &mut b.precision,
            &mut b.z_precision,
            &mut b.m_precision,
            &mut b.checksum,
            &mut b.favor,
        ][field] = value;
        assert_eq!(encode_json(point, &b), Err(want), "field {field} = {value}");
    }
    // Any nonzero checksum is on; NULL options are the defaults.
    let mut c = o;
    c.checksum = 7;
    // The extended header (17 bits) and 6 checksum characters.
    assert_eq!(encode_json(point, &c).unwrap().len(), 18);
    let mut out = ptr::null_mut();
    let r = unsafe {
        geotini_encode_geojson(
            point.as_ptr().cast(),
            point.len(),
            ptr::null(),
            &mut out,
            ptr::null_mut(),
        )
    };
    assert_eq!(r, GEOTINI_OK);
    assert_eq!(unsafe { CStr::from_ptr(out) }.to_bytes(), b"DZqSC6hPP");
    unsafe { geotini_free_string(out) };
}

#[test]
fn encode_vectors_through_the_c_api() {
    let cases = vectors("encode.json");
    assert!(cases.len() > 1000);
    for (i, c) in cases.iter().enumerate() {
        let o = opts(&c["options"]);
        let want = c["string"].as_str().unwrap();
        let got = if c["kind"] == "line" {
            let pts = c["input"].as_array().unwrap();
            let dim = pts.first().map_or(2, |p| p.as_array().unwrap().len());
            let flat: Vec<f64> = pts
                .iter()
                .flat_map(|p| p.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()))
                .collect();
            let mut out = ptr::null_mut();
            let r =
                unsafe { geotini_encode_line(flat.as_ptr(), flat.len(), dim as i32, &o, &mut out, ptr::null_mut()) };
            assert_eq!(r, GEOTINI_OK, "case {i}");
            let s = unsafe { CStr::from_ptr(out) }.to_str().unwrap().to_owned();
            unsafe { geotini_free_string(out) };
            s
        } else {
            encode_json(&c["input"].to_string(), &o).unwrap_or_else(|e| panic!("case {i}: {e}"))
        };
        assert_eq!(got, want, "case {i}");
    }
}

#[test]
fn decode_vectors_through_the_c_api() {
    let cases = vectors("decode.json");
    assert!(cases.len() > 1000);
    for (i, c) in cases.iter().enumerate() {
        let s = c["string"].as_str().unwrap();
        if c["kind"] == "line" {
            let (flat, dim) = decode_line(s).unwrap_or_else(|e| panic!("case {i}: {e}"));
            let want: Vec<f64> = c["line"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|p| p.as_array().unwrap().iter().map(|v| v.as_f64().unwrap()))
                .collect();
            assert_eq!(flat.len(), want.len(), "case {i}");
            assert!(
                flat.iter().zip(&want).all(|(a, b)| a.to_bits() == b.to_bits()),
                "case {i}"
            );
            if !flat.is_empty() {
                assert_eq!(c["line"][0].as_array().unwrap().len(), dim as usize, "case {i}");
            }
        } else {
            let g = decode_json(s).unwrap_or_else(|e| panic!("case {i}: {e}"));
            assert!(same(&g, &c["geometry"]), "case {i}: {g} vs {}", c["geometry"]);
        }
    }
}

#[test]
fn invalid_vectors_through_the_c_api() {
    let cases = vectors("invalid.json");
    assert!(cases.len() > 1000);
    for (i, c) in cases.iter().enumerate() {
        let s = c["string"].as_str().unwrap();
        let want = c["code"].as_str().unwrap();
        let got = if c["kind"] == "line" {
            decode_line(s).err()
        } else {
            decode_json(s).err()
        };
        assert_eq!(got, Some(want), "case {i} {s:?}");
    }
}

#[test]
fn strings_by_length_or_nul() {
    let s = c"DZqSC6hPP";
    let g = |p: *const c_char, n: usize| {
        let mut out = ptr::null_mut();
        let r = unsafe { geotini_decode_geojson(p, n, &mut out, ptr::null_mut()) };
        unsafe { geotini_free_string(out) };
        r
    };
    assert_eq!(g(s.as_ptr(), NUL), GEOTINI_OK);
    assert_eq!(g(s.as_ptr(), 9), GEOTINI_OK);
    assert_eq!(g(s.as_ptr(), 8), GEOTINI_TRUNCATED);
    // Bytes past the length are never read: an embedded NUL counts.
    assert_eq!(g(s.as_ptr(), 10), GEOTINI_BAD_CHARACTER);
    assert_eq!(g(ptr::null(), 0), GEOTINI_TRUNCATED);
    assert_eq!(g(ptr::null(), 3), GEOTINI_NULL_POINTER);
    assert_eq!(g(ptr::null(), NUL), GEOTINI_NULL_POINTER);
    // Not UTF-8, not ASCII: BAD_CHARACTER, like any other byte outside base64url.
    let bad = [0x44u8, 0xff, 0x41];
    assert_eq!(g(bad.as_ptr().cast(), 3), GEOTINI_BAD_CHARACTER);
    let mut out = ptr::null_mut();
    assert_eq!(
        unsafe { geotini_decode_geojson(s.as_ptr(), NUL, ptr::null_mut(), ptr::null_mut()) },
        GEOTINI_NULL_POINTER
    );
    assert_eq!(
        unsafe { geotini_encode_geojson(bad.as_ptr().cast(), 3, ptr::null(), &mut out, ptr::null_mut()) },
        GEOTINI_INVALID_JSON
    );
    assert!(out.is_null());
}

#[test]
fn lines() {
    let pts = [38.5, -120.2, 40.7, -120.95, 43.252, -126.453];
    let mut out = ptr::null_mut();
    let mut n = 0;
    assert_eq!(
        unsafe { geotini_encode_line(pts.as_ptr(), 6, 2, ptr::null(), &mut out, &mut n) },
        GEOTINI_OK
    );
    assert_eq!(unsafe { CStr::from_ptr(out) }.to_bytes(), b"JXO9tgHjZgAJOtsCSe-KJgFAo4");
    assert_eq!(n, 26);
    unsafe { geotini_free_string(out) };
    assert_eq!(decode_line("JXO9tgHjZgAJOtsCSe-KJgFAo4").unwrap(), (pts.to_vec(), 2));
    assert_eq!(decode_line("DZqSC6hPP"), Err("WRONG_TYPE"));
    assert_eq!(decode_line("IQ").unwrap(), (vec![], 2));
    let e = |c: *const f64, len: usize, dim: i32| {
        let mut out = ptr::null_mut();
        let r = unsafe { geotini_encode_line(c, len, dim, ptr::null(), &mut out, ptr::null_mut()) };
        unsafe { geotini_free_string(out) };
        r
    };
    assert_eq!(e(pts.as_ptr(), 5, 2), GEOTINI_DIMENSION_MISMATCH);
    assert_eq!(e(pts.as_ptr(), 6, 3), GEOTINI_OK);
    assert_eq!(e(pts.as_ptr(), 6, 5), GEOTINI_INVALID_ARGUMENT);
    assert_eq!(e(pts.as_ptr(), 6, 1), GEOTINI_INVALID_ARGUMENT);
    assert_eq!(e(ptr::null(), 0, 2), GEOTINI_OK);
    assert_eq!(e(ptr::null(), 2, 2), GEOTINI_NULL_POINTER);
    assert_eq!(e([f64::NAN, 0.0].as_ptr(), 2, 2), GEOTINI_INVALID_COORDINATE);
    assert_eq!(e([1e300, 0.0].as_ptr(), 2, 2), GEOTINI_COORDINATE_TOO_LARGE);
    // A misaligned array.
    let bytes = [0u8; 40];
    let odd = unsafe { bytes.as_ptr().add(1) }.cast::<f64>();
    assert_eq!(e(odd, 2, 2), GEOTINI_INVALID_ARGUMENT);
    // A length no memory can hold.
    assert_eq!(e(pts.as_ptr(), usize::MAX / 4, 2), GEOTINI_INVALID_ARGUMENT);
    assert_eq!(
        unsafe { geotini_decode_line(c"IQ".as_ptr(), NUL, ptr::null_mut()) },
        GEOTINI_NULL_POINTER
    );
}

#[test]
fn peek() {
    let mut i = geotini_info::default();
    assert_eq!(
        unsafe { geotini_peek(c"4MQLAZGCClk6aKrI".as_ptr(), NUL, &mut i) },
        GEOTINI_OK
    );
    assert_eq!(
        (
            i.geometry_type,
            i.dim,
            i.precision,
            i.z_precision,
            i.m_precision,
            i.checksum
        ),
        (0, 3, 6, 1, -1, 0)
    );
    assert_eq!(
        unsafe { geotini_peek(c"4MFgMjBBSydNAh6svhg".as_ptr(), NUL, &mut i) },
        GEOTINI_OK
    );
    assert_eq!((i.dim, i.precision, i.z_precision, i.checksum), (2, 6, -1, 1));
    assert_eq!(unsafe { geotini_peek(c"pA".as_ptr(), NUL, &mut i) }, GEOTINI_OK);
    assert_eq!(
        i.geometry_type,
        geotini_geometry_type::GEOTINI_GEOMETRYCOLLECTION as i32
    );
    assert_eq!(
        unsafe { geotini_peek(c"8".as_ptr(), NUL, &mut i) },
        GEOTINI_UNSUPPORTED_VERSION
    );
    assert_eq!(i.dim, 0);
}

/// Encodes a ragged array through the C API.
fn encode_ragged(
    ty: i32,
    dim: i32,
    coords: &[f64],
    offsets: &[&[i64]],
) -> Result<Vec<String>, (geotini_status, usize)> {
    let ptrs: Vec<*const i64> = offsets.iter().map(|o| o.as_ptr()).collect();
    let lens: Vec<usize> = offsets.iter().map(|o| o.len()).collect();
    let mut out = empty_strings();
    let mut at = 0usize;
    let r = unsafe {
        geotini_encode_ragged(
            ty,
            dim,
            coords.as_ptr(),
            coords.len(),
            ptrs.as_ptr(),
            lens.as_ptr(),
            offsets.len(),
            ptr::null(),
            &mut out,
            &mut at,
        )
    };
    if r != GEOTINI_OK {
        assert!(out.text.is_null() && out.ends.is_null() && out.count == 0);
        return Err((r, at));
    }
    assert_eq!(at, GEOTINI_NO_INDEX);
    let v = strings_of(&out);
    unsafe { geotini_free_strings(&mut out) };
    unsafe { geotini_free_strings(&mut out) };
    Ok(v)
}

fn strings_of(out: &geotini_strings) -> Vec<String> {
    let text = unsafe { std::slice::from_raw_parts(out.text.cast::<u8>(), out.text_len + 1) };
    assert_eq!(text[out.text_len], 0);
    let ends = if out.count == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(out.ends, out.count) }
    };
    let mut start = 0;
    ends.iter()
        .map(|&e| {
            let s = std::str::from_utf8(&text[start..e]).unwrap().to_owned();
            start = e;
            s
        })
        .collect()
}

struct Decoded {
    ty: i32,
    dim: i32,
    coords: Vec<f64>,
    offsets: Vec<Vec<i64>>,
}

fn decode_ragged(strings: &[&str], ty: i32, dim: i32) -> Result<Decoded, (geotini_status, usize)> {
    let ptrs: Vec<*const c_char> = strings.iter().map(|s| s.as_ptr().cast()).collect();
    let lens: Vec<usize> = strings.iter().map(|s| s.len()).collect();
    let mut out = empty_ragged();
    let mut at = 0usize;
    let r = unsafe { geotini_decode_ragged(ptrs.as_ptr(), lens.as_ptr(), strings.len(), ty, dim, &mut out, &mut at) };
    if r != GEOTINI_OK {
        assert!(out.coords.is_null() && out.n_offsets == 0);
        return Err((r, at));
    }
    let v = |p: *mut f64, n: usize| {
        if n == 0 {
            vec![]
        } else {
            unsafe { std::slice::from_raw_parts(p, n) }.to_vec()
        }
    };
    let d = Decoded {
        ty: out.geometry_type,
        dim: out.dim,
        coords: v(out.coords, out.coords_len),
        offsets: (0..out.n_offsets)
            .map(|k| unsafe { std::slice::from_raw_parts(out.offsets[k], out.offsets_len[k]) }.to_vec())
            .collect(),
    };
    unsafe { geotini_free_ragged(&mut out) };
    assert!(out.coords.is_null() && out.offsets[0].is_null());
    Ok(d)
}

#[test]
fn ragged_round_trip_with_empties_in_z() {
    // Polygons with Z: a triangle, an empty polygon, another triangle.
    let coords = [
        0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 0.0, 0.0, 1.0, 5.0, 5.0, 2.0, 6.0, 5.0, 2.0, 6.0, 6.0, 2.0, 5.0,
        5.0, 2.0,
    ];
    let rings: &[i64] = &[0, 4, 8];
    let geoms: &[i64] = &[0, 1, 1, 2];
    let strings = encode_ragged(2, 3, &coords, &[rings, geoms]).unwrap();
    assert_eq!(strings.len(), 3);
    let refs: Vec<&str> = strings.iter().map(String::as_str).collect();
    for (t, d) in [(2, 3), (GEOTINI_AUTO, 0), (2, 0), (GEOTINI_AUTO, 3)] {
        let back = decode_ragged(&refs, t, d).unwrap();
        assert_eq!((back.ty, back.dim), (2, 3));
        assert_eq!(back.coords, coords);
        assert_eq!(back.offsets, vec![rings.to_vec(), geoms.to_vec()]);
    }
    // Into a MultiPolygon array.
    let back = decode_ragged(&refs, 5, 3).unwrap();
    assert_eq!(back.offsets, vec![rings.to_vec(), vec![0, 1, 1, 2], vec![0, 1, 2, 3]]);
    // In 2D the triangles don't fit, the empty polygon does.
    assert_eq!(decode_ragged(&refs, 2, 2).err(), Some((GEOTINI_DIMENSION_MISMATCH, 0)));
    assert_eq!(
        decode_ragged(&refs[1..2], 2, 2).unwrap().offsets,
        vec![vec![0], vec![0, 0]]
    );
}

#[test]
fn ragged_points_and_lines() {
    let coords = [1.0, 2.0, f64::NAN, f64::NAN, 3.0, 4.0];
    let s = encode_ragged(0, 2, &coords, &[]).unwrap();
    assert_eq!(s[1], "A");
    let refs: Vec<&str> = s.iter().map(String::as_str).collect();
    let back = decode_ragged(&refs, GEOTINI_AUTO, 0).unwrap();
    assert_eq!((back.ty, back.dim, back.offsets.len()), (0, 2, 0));
    assert!(back.coords[2].is_nan() && back.coords[3].is_nan());
    // No strings: an empty Point array.
    let back = decode_ragged(&[], GEOTINI_AUTO, 0).unwrap();
    assert_eq!((back.ty, back.dim, back.coords.len()), (0, 2, 0));
    // A Point and a MultiPoint: a MultiPoint array.
    let mp = encode_json(
        r#"{"type":"MultiPoint","coordinates":[[1,2],[3,4]]}"#,
        &opts(&Value::Null),
    )
    .unwrap();
    let back = decode_ragged(&[refs[0], &mp], GEOTINI_AUTO, 0).unwrap();
    assert_eq!((back.ty, back.dim), (3, 2));
    assert_eq!(back.coords, [1.0, 2.0, 1.0, 2.0, 3.0, 4.0]);
    assert_eq!(back.offsets, vec![vec![0, 1, 3]]);
    // Types that don't mix, and a collection.
    assert_eq!(
        decode_ragged(&[refs[0], "IQ"], GEOTINI_AUTO, 0).err(),
        Some((GEOTINI_WRONG_TYPE, 1))
    );
    assert_eq!(
        decode_ragged(&["IQ", "pA"], GEOTINI_AUTO, 0).err(),
        Some((GEOTINI_WRONG_TYPE, 1))
    );
    assert_eq!(
        decode_ragged(&["IQ", "IQ", "DZqSC6h"], 1, 2).err(),
        Some((GEOTINI_WRONG_TYPE, 2))
    );
    assert_eq!(
        decode_ragged(&["IQ", "IQ", "IQx"], 1, 2).err(),
        Some((GEOTINI_TRAILING_DATA, 2))
    );
    assert_eq!(
        decode_ragged(&["IQ", "I*"], GEOTINI_AUTO, 0).err(),
        Some((GEOTINI_BAD_CHARACTER, 1))
    );
    assert_eq!(
        decode_ragged(&["IQ"], 6, 2).err(),
        Some((GEOTINI_INVALID_ARGUMENT, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        decode_ragged(&["IQ"], 1, 5).err(),
        Some((GEOTINI_INVALID_ARGUMENT, GEOTINI_NO_INDEX))
    );

    // Lines in polyline order.
    let pts = [38.5, -120.2, 40.7, -120.95, 43.252, -126.453, 2.0, 1.0];
    let offs: [i64; 3] = [0, 3, 4];
    let mut out = empty_strings();
    let mut at = 0;
    let r = unsafe { geotini_encode_lines(pts.as_ptr(), 8, 2, offs.as_ptr(), 3, ptr::null(), &mut out, &mut at) };
    assert_eq!(r, GEOTINI_OK);
    assert_eq!(
        strings_of(&out),
        vec!["JXO9tgHjZgAJOtsCSe-KJgFAo4".to_owned(), "ISzHfA1yYg".to_owned()]
    );
    unsafe { geotini_free_strings(&mut out) };
    let bad: [i64; 3] = [0, 3, 5];
    let r = unsafe { geotini_encode_lines(pts.as_ptr(), 8, 2, bad.as_ptr(), 3, ptr::null(), &mut out, &mut at) };
    assert_eq!((r, at), (GEOTINI_INVALID_OFFSETS, GEOTINI_NO_INDEX));
    let nan = [1.0, 2.0, f64::NAN, 0.0];
    let r = unsafe {
        geotini_encode_lines(
            nan.as_ptr(),
            4,
            2,
            [0i64, 1, 2].as_ptr(),
            3,
            ptr::null(),
            &mut out,
            &mut at,
        )
    };
    assert_eq!((r, at), (GEOTINI_INVALID_COORDINATE, 1));
}

#[test]
fn ragged_argument_checks() {
    let c = [0.0, 0.0, 1.0, 1.0];
    let o: &[i64] = &[0, 2];
    assert_eq!(encode_ragged(1, 2, &c, &[o]).unwrap().len(), 1);
    assert_eq!(
        encode_ragged(6, 2, &c, &[o]),
        Err((GEOTINI_INVALID_ARGUMENT, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(-1, 2, &c, &[o]),
        Err((GEOTINI_INVALID_ARGUMENT, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(1, 7, &c, &[o]),
        Err((GEOTINI_INVALID_ARGUMENT, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(1, 3, &c, &[o]),
        Err((GEOTINI_DIMENSION_MISMATCH, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(1, 2, &c, &[]),
        Err((GEOTINI_INVALID_OFFSETS, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(1, 2, &c, &[&[0, 3]]),
        Err((GEOTINI_INVALID_OFFSETS, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(1, 2, &c, &[o, o, o, o]),
        Err((GEOTINI_INVALID_OFFSETS, GEOTINI_NO_INDEX))
    );
    assert_eq!(
        encode_ragged(1, 2, &[0.0, 0.0, f64::INFINITY, 1.0], &[&[0, 1, 2]]),
        Err((GEOTINI_INVALID_COORDINATE, 1))
    );
    // NULL arrays with a length.
    let mut out = empty_strings();
    let mut at = 0;
    let r = unsafe {
        geotini_encode_ragged(
            1,
            2,
            ptr::null(),
            4,
            ptr::null(),
            ptr::null(),
            0,
            ptr::null(),
            &mut out,
            &mut at,
        )
    };
    assert_eq!((r, at), (GEOTINI_NULL_POINTER, GEOTINI_NO_INDEX));
    let r = unsafe {
        geotini_encode_ragged(
            1,
            2,
            c.as_ptr(),
            4,
            ptr::null(),
            ptr::null(),
            1,
            ptr::null(),
            &mut out,
            &mut at,
        )
    };
    assert_eq!(r, GEOTINI_NULL_POINTER);
    let nulls = [ptr::null::<i64>()];
    let r = unsafe {
        geotini_encode_ragged(
            1,
            2,
            c.as_ptr(),
            4,
            nulls.as_ptr(),
            [2usize].as_ptr(),
            1,
            ptr::null(),
            &mut out,
            &mut at,
        )
    };
    assert_eq!(r, GEOTINI_NULL_POINTER);
    let r = unsafe {
        geotini_encode_ragged(
            1,
            2,
            c.as_ptr(),
            4,
            ptr::null(),
            ptr::null(),
            0,
            ptr::null(),
            ptr::null_mut(),
            &mut at,
        )
    };
    assert_eq!(r, GEOTINI_NULL_POINTER);
    // Zero geometries.
    assert_eq!(encode_ragged(1, 2, &[], &[&[0]]).unwrap().len(), 0);
    let r = unsafe { geotini_decode_ragged(ptr::null(), ptr::null(), 1, 1, 2, &mut empty_ragged(), ptr::null_mut()) };
    assert_eq!(r, GEOTINI_NULL_POINTER);
    // NUL-terminated strings, through a NULL lens array, and one NULL string.
    let strs = [c"IQ".as_ptr(), c"ISzHfA1yYg".as_ptr()];
    let mut out = empty_ragged();
    let r = unsafe { geotini_decode_ragged(strs.as_ptr(), ptr::null(), 2, GEOTINI_AUTO, 0, &mut out, &mut at) };
    assert_eq!((r, out.coords_len, out.offsets_len[0]), (GEOTINI_OK, 2, 3));
    unsafe { geotini_free_ragged(&mut out) };
    let strs = [c"IQ".as_ptr(), ptr::null()];
    let r = unsafe { geotini_decode_ragged(strs.as_ptr(), ptr::null(), 2, GEOTINI_AUTO, 0, &mut out, &mut at) };
    assert_eq!((r, at), (GEOTINI_NULL_POINTER, 1));
    // Freeing NULL or a zeroed struct is a no-op.
    unsafe {
        geotini_free_ragged(ptr::null_mut());
        geotini_free_ragged(&mut out);
        geotini_free_strings(ptr::null_mut());
        geotini_free_line(ptr::null_mut());
        geotini_free_string(ptr::null_mut());
    }
}

#[test]
fn threads_share_nothing() {
    let cases = vectors("decode.json");
    let handles: Vec<_> = (0..8)
        .map(|t| {
            let cases = cases.clone();
            std::thread::spawn(move || {
                for c in cases.iter().skip(t).step_by(3) {
                    let s = c["string"].as_str().unwrap();
                    if c["kind"] == "geometry" {
                        let g = decode_json(s).unwrap();
                        assert!(same(&g, &c["geometry"]));
                    }
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
}

/// Counts the bytes each thread has allocated and not freed, and the most
/// at once, for `peak_bytes`.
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

fn peak_bytes<T>(f: impl FnOnce() -> T) -> (T, usize) {
    let base = LIVE.with(|l| l.get());
    PEAK.with(|p| p.set(base));
    let r = f();
    (r, (PEAK.with(|p| p.get()) - base) as usize)
}

/// A string of `chars` characters from bit fields, with the largest
/// container count ("n"), paired-mode point count ("m") or split-mode
/// point count ("s") the bounds rule lets through in place of those
/// letters, and 1 bits after the last field.
fn forge(chars: usize, steps: &[&str]) -> String {
    let total = 6 * chars;
    let mut bits = String::new();
    let eg3 = |n: usize| {
        let b = format!("{:b}", n + 8);
        "0".repeat(b.len() - 4) + &b
    };
    for s in steps {
        let most = |bits: &str, c: &str| {
            let left = total - bits.len() - c.len();
            match *s {
                "n" => left / 4,
                "m" => 4 * left + 1,
                _ => left + 1,
            }
        };
        if matches!(*s, "n" | "m" | "s") {
            let mut n = 4 * total;
            while n > most(&bits, &eg3(n)) {
                n = most(&bits, &eg3(n));
            }
            bits += &eg3(n);
        } else {
            bits.extend(s.chars().filter(|&c| c != ' '));
        }
    }
    let mut b = bits.into_bytes();
    b.resize(total, b'1');
    const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    b.chunks(6)
        .map(|c| A[c.iter().fold(0, |v, &x| v << 1 | (x - b'0') as usize)] as char)
        .collect()
}

/// Counts that pass the bounds rule at every level at once, with data
/// refused right after them: 32 nested collections of 1.5 million members
/// each fit in a megabyte. The crate used to reserve each count up front,
/// 1.9 GB for that megabyte; through the C interface too.
#[test]
fn counts_with_nothing_behind_them_allocate_little() {
    // A p5 first position, then a block parameter in the long form.
    let fail = "0000000000000000000000000000000000000000000000000 00000000 00011";
    let mut gcs = vec!["10100", "n"];
    for _ in 0..31 {
        gcs.extend(["110", "n"]);
    }
    let cases: Vec<(&str, Vec<&str>, &str, i32)> = vec![
        (
            "path",
            vec!["0010 00 0", "m", fail],
            "NON_CANONICAL",
            geotini_geometry_type::GEOTINI_LINESTRING as i32,
        ),
        (
            "split path",
            vec!["0010 10 0", "s", fail],
            "NON_CANONICAL",
            geotini_geometry_type::GEOTINI_LINESTRING as i32,
        ),
        (
            "MultiPolygon",
            vec!["0110 00", "n", "0", "n", "m", fail],
            "NON_CANONICAL",
            geotini_geometry_type::GEOTINI_MULTIPOLYGON as i32,
        ),
        (
            "32 collections",
            [&gcs[..], &["111"]].concat(),
            "UNSUPPORTED_VERSION",
            0,
        ),
        (
            "32 collections, MultiPolygon",
            [&gcs[..], &["101 00", "n", "0", "n", "m", fail]].concat(),
            "NON_CANONICAL",
            0,
        ),
    ];
    for chars in [100_000, 1_000_000] {
        let limit = chars + (4 << 20);
        for (what, steps, code, ty) in &cases {
            let s = forge(chars, steps);
            let (r, bytes) = peak_bytes(|| decode_json(&s).map(|_| ()));
            assert_eq!(r, Err(*code), "{what} ({chars})");
            assert!(bytes <= limit, "{what} ({chars}): {bytes} bytes");
            if *ty != 0 {
                let (r, bytes) = peak_bytes(|| decode_ragged(&[s.as_str(); 4], *ty, 2).map(|_| ()));
                assert_eq!(
                    r.map_err(|(c, at)| (name(c), at)).err(),
                    Some((*code, 0)),
                    "{what} ({chars})"
                );
                assert!(bytes <= limit, "{what} ({chars}), ragged: {bytes} bytes");
            }
            if what.contains("path") {
                let (r, bytes) = peak_bytes(|| decode_line(&s).map(|_| ()));
                assert_eq!(r, Err(*code), "{what} ({chars}), line");
                assert!(bytes <= limit, "{what} ({chars}), line: {bytes} bytes");
            }
        }
    }
}
