//! The batch API: `encode_ragged` then `decode_ragged` gives back the same
//! buffers, for every ragged type and dimension, with empty geometries mixed
//! in. An empty geometry has a 2D header whatever its column, so a Z or M
//! array must still take it.

use geotini::*;

/// One ragged column: coordinates and offsets, innermost first.
struct Column {
    ty: GeometryType,
    dim: Dim,
    coords: Vec<f64>,
    offsets: Vec<Vec<i64>>,
}

/// A position of `dim` values from a seed. Each value is one correctly
/// rounded division of an integer, so it's exactly what decoding gives at
/// precision 5 and up (and 1 for Z, 0 for M).
fn pos(dim: Dim, i: usize) -> Vec<f64> {
    let k = i as f64;
    let mut v = vec![(13000.0 + k) / 1000.0, (52000.0 + 2.0 * k) / 1000.0];
    if dim.size() > 2 {
        v.push((100.0 + k) / 10.0);
    }
    if dim.size() > 3 {
        v.push(k);
    }
    v
}

/// A closed ring of 4 corners plus the closing copy.
fn ring(dim: Dim, seed: usize, coords: &mut Vec<f64>) {
    let first = pos(dim, seed);
    coords.extend(&first);
    for j in 1..4 {
        coords.extend(pos(dim, seed + j * 7));
    }
    coords.extend(&first);
}

/// Ends the current item of offset level `level` at the end of the level below.
fn close(offsets: &mut [Vec<i64>], level: usize) {
    let end = offsets[level - 1].len() as i64 - 1;
    offsets[level].push(end);
}

fn positions(c: &[f64], dim: Dim) -> i64 {
    (c.len() / dim.size()) as i64
}

/// Geometries of `ty`, with an empty one first, last and in between, and
/// geometries whose parts are all empty.
fn column(ty: GeometryType, dim: Dim) -> Column {
    use GeometryType as T;
    let mut coords = Vec::new();
    let levels = offset_levels(ty).unwrap();
    let mut offsets = vec![vec![0i64]; levels];
    let mut seed = 0;
    // Shapes: 0 is empty, 1 has positions, 2 has only empty parts (where
    // the type has parts), 3 has positions and an empty part.
    let shapes = [0, 1, 0, 0, 1, 2, 1, 3, 0];
    for &shape in &shapes {
        seed += 1;
        match ty {
            T::Point => {
                if shape == 0 {
                    coords.extend(std::iter::repeat(f64::NAN).take(dim.size()));
                } else {
                    coords.extend(pos(dim, seed));
                }
            }
            T::LineString | T::MultiPoint => {
                if shape != 0 {
                    for j in 0..3 + seed % 4 {
                        coords.extend(pos(dim, seed * 10 + j));
                    }
                }
                offsets[0].push(positions(&coords, dim));
            }
            T::MultiLineString => {
                if shape != 0 {
                    if shape != 2 {
                        for j in 0..2 + seed % 3 {
                            coords.extend(pos(dim, seed * 10 + j));
                        }
                    }
                    offsets[0].push(positions(&coords, dim));
                    if shape == 3 {
                        offsets[0].push(positions(&coords, dim));
                    }
                }
                close(&mut offsets, 1);
            }
            T::Polygon => {
                if shape != 0 {
                    if shape != 2 {
                        ring(dim, seed * 10, &mut coords);
                    }
                    offsets[0].push(positions(&coords, dim));
                    if shape == 3 {
                        offsets[0].push(positions(&coords, dim));
                    }
                }
                close(&mut offsets, 1);
            }
            T::MultiPolygon => {
                if shape != 0 {
                    // One polygon with a ring, or with an empty ring.
                    if shape != 2 {
                        ring(dim, seed * 10, &mut coords);
                    }
                    offsets[0].push(positions(&coords, dim));
                    close(&mut offsets, 1);
                    if shape == 3 {
                        // And a polygon with no rings.
                        close(&mut offsets, 1);
                    }
                }
                close(&mut offsets, 2);
            }
            T::GeometryCollection => unreachable!(),
        }
    }
    Column {
        ty,
        dim,
        coords,
        offsets,
    }
}

fn same_coords(a: &[f64], b: &[f64]) -> bool {
    a.len() == b.len()
        && a.iter()
            .zip(b)
            .all(|(x, y)| x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan()))
}

const TYPES: [GeometryType; 6] = [
    GeometryType::Point,
    GeometryType::LineString,
    GeometryType::MultiPoint,
    GeometryType::Polygon,
    GeometryType::MultiLineString,
    GeometryType::MultiPolygon,
];
const DIMS: [Dim; 3] = [Dim::Xy, Dim::Xyz, Dim::Xyzm];

#[test]
fn round_trips_with_empty_geometries_in_every_dimension() {
    for ty in TYPES {
        for dim in DIMS {
            let col = column(ty, dim);
            let slices: Vec<&[i64]> = col.offsets.iter().map(Vec::as_slice).collect();
            let arr = RaggedRef::new(col.ty, col.dim, &col.coords, &slices).unwrap();
            for o in [
                Options::default(),
                Options::precision(6).with_z_precision(1).with_checksum(Checksum::Full),
            ] {
                let (text, ends) = encode_ragged(&arr, &o).unwrap();
                let mut strings = Vec::new();
                let mut start = 0;
                for &e in &ends {
                    strings.push(&text[start..e]);
                    start = e;
                }
                let back = decode_ragged(&strings, ty, dim)
                    .unwrap_or_else(|e| panic!("{} {:?}: {e} on {:?}", ty.name(), dim, strings[e.index]));
                assert!(
                    same_coords(&back.coords, &col.coords),
                    "{} {:?}: coords differ",
                    ty.name(),
                    dim
                );
                assert_eq!(back.offsets, col.offsets, "{} {:?}", ty.name(), dim);

                // The same through a reused decoder and array.
                let mut out = RaggedArray::new(ty, dim).unwrap();
                let mut d = Decoder::new();
                for _ in 0..2 {
                    out.clear();
                    for s in &strings {
                        d.decode_ragged_push(s, &mut out).unwrap();
                    }
                    assert!(same_coords(&out.coords, &col.coords));
                    assert_eq!(out.offsets, col.offsets);
                }
            }
        }
    }
}

#[test]
fn empty_geometries_go_into_the_multi_arrays() {
    use GeometryType as T;
    for dim in DIMS {
        for (single, multi) in [
            (T::Point, T::MultiPoint),
            (T::LineString, T::MultiLineString),
            (T::Polygon, T::MultiPolygon),
        ] {
            let empty = encode(
                &match single {
                    T::Point => Geometry::Point(None),
                    T::LineString => Geometry::LineString(Coords::new(Dim::Xy)),
                    _ => Geometry::Polygon(Vec::new()),
                },
                &Options::default(),
            )
            .unwrap();
            let mut out = RaggedArray::new(multi, dim).unwrap();
            let mut d = Decoder::new();
            d.decode_ragged_push(&empty, &mut out).unwrap();
            assert_eq!(out.len(), 1, "{} into {} {:?}", single.name(), multi.name(), dim);
            assert!(out.coords.is_empty());
        }
    }
}

#[test]
fn a_string_with_positions_must_match_the_dimension() {
    let mut d = Decoder::new();
    let xy = encode(
        &Geometry::LineString(Coords::from(vec![[1.0, 2.0], [3.0, 4.0]])),
        &Options::default(),
    )
    .unwrap();
    let xyz = encode(
        &Geometry::LineString(Coords::from(vec![[1.0, 2.0, 5.0], [3.0, 4.0, 6.0]])),
        &Options::default(),
    )
    .unwrap();
    for (s, dim) in [(&xy, Dim::Xyz), (&xy, Dim::Xyzm), (&xyz, Dim::Xy), (&xyz, Dim::Xyzm)] {
        let mut out = RaggedArray::new(GeometryType::LineString, dim).unwrap();
        out.coords.extend(std::iter::repeat(0.5).take(dim.size()));
        out.offsets[0].push(1);
        let before = out.clone();
        assert_eq!(
            d.decode_ragged_push(s, &mut out),
            Err(Error::DimensionMismatch),
            "{s} into {dim:?}"
        );
        assert_eq!(out, before, "the array is left as it was");
    }
    // A broken 2D string in a Z array is a dimension mismatch, as it was
    // when the header alone was checked.
    let cut = &xy[..xy.len() - 2];
    let mut out = RaggedArray::new(GeometryType::LineString, Dim::Xyz).unwrap();
    assert_eq!(d.decode_ragged_push(cut, &mut out), Err(Error::DimensionMismatch));
    let mut out = RaggedArray::new(GeometryType::LineString, Dim::Xy).unwrap();
    assert_eq!(d.decode_ragged_push(cut, &mut out), Err(Error::Truncated));
}
