//! GeoJSON text and WKB, in and out of the codec's `Geometry`.
//!
//! This file is the same in src/sqlite and src/duckdb; CI fails when the
//! two copies differ. The checks and their codes match the PostgreSQL
//! extension (src/postgres/pgrx/src/json.rs and wkb.rs), so the same input
//! is refused with the same code in every database.

use codec::{Coords, Dim, Geometry, Position};
use serde_json::Value;

pub const INVALID_GEOJSON: &str = "INVALID_GEOJSON";
pub const INVALID_WKB: &str = "INVALID_WKB";
pub const UNSUPPORTED_GEOMETRY: &str = "UNSUPPORTED_GEOMETRY";
pub const DIMENSION_MISMATCH: &str = "DIMENSION_MISMATCH";
pub const TOO_DEEP: &str = "TOO_DEEP";

// ---------------------------------------------------------------- GeoJSON in

/// GeoJSON text to a [`Geometry`]: one geometry object, positions of 2, 3
/// or 4 numbers, the same number in every position of the geometry.
/// Members other than `type`, `coordinates` and `geometries` are ignored.
pub fn parse_geojson(text: &str) -> Result<Geometry, &'static str> {
    let v: Value = serde_json::from_str(text).map_err(|_| INVALID_GEOJSON)?;
    let mut dim = 0;
    walk(&v, 0, &mut dim)
}

fn walk(v: &Value, depth: usize, dim: &mut usize) -> Result<Geometry, &'static str> {
    let o = v.as_object().ok_or(INVALID_GEOJSON)?;
    let t = o.get("type").and_then(Value::as_str).ok_or(INVALID_GEOJSON)?;
    if t == "GeometryCollection" {
        if depth >= 32 {
            return Err(TOO_DEEP);
        }
        let list = o.get("geometries").and_then(Value::as_array).ok_or(INVALID_GEOJSON)?;
        let members = list.iter().map(|m| walk(m, depth + 1, dim)).collect::<Result<_, _>>()?;
        return Ok(Geometry::GeometryCollection(members));
    }
    let c = o.get("coordinates").and_then(Value::as_array).ok_or(INVALID_GEOJSON)?;
    Ok(match t {
        "Point" => {
            if c.is_empty() {
                Geometry::Point(None)
            } else {
                let mut v = Vec::with_capacity(4);
                position(c, dim, &mut v)?;
                Geometry::Point(Position::from_slice(&v))
            }
        }
        "MultiPoint" => Geometry::MultiPoint(coords(c, dim)?),
        "LineString" => Geometry::LineString(coords(c, dim)?),
        "MultiLineString" => Geometry::MultiLineString(rings(c, dim)?),
        "Polygon" => Geometry::Polygon(rings(c, dim)?),
        "MultiPolygon" => Geometry::MultiPolygon(
            c.iter()
                .map(|p| rings(p.as_array().ok_or(INVALID_GEOJSON)?, dim))
                .collect::<Result<_, _>>()?,
        ),
        _ => return Err(INVALID_GEOJSON),
    })
}

fn position(p: &[Value], dim: &mut usize, out: &mut Vec<f64>) -> Result<(), &'static str> {
    if p.len() < 2 || p.len() > 4 {
        return Err(INVALID_GEOJSON);
    }
    if *dim != 0 && *dim != p.len() {
        return Err(DIMENSION_MISMATCH);
    }
    *dim = p.len();
    for x in p {
        out.push(x.as_f64().ok_or(INVALID_GEOJSON)?);
    }
    Ok(())
}

fn coords(c: &[Value], dim: &mut usize) -> Result<Coords, &'static str> {
    let mut flat = Vec::with_capacity(c.len() * 2);
    for p in c {
        position(p.as_array().ok_or(INVALID_GEOJSON)?, dim, &mut flat)?;
    }
    let d = if c.is_empty() { Dim::Xy } else { Dim::from_size(*dim).unwrap_or(Dim::Xy) };
    Coords::from_flat(d, flat).map_err(|_| DIMENSION_MISMATCH)
}

fn rings(c: &[Value], dim: &mut usize) -> Result<Vec<Coords>, &'static str> {
    c.iter().map(|r| coords(r.as_array().ok_or(INVALID_GEOJSON)?, dim)).collect()
}

/// A JSON array of `[lat, lng(, z(, m))]` points, polyline order, as flat
/// values and their dimension. `INVALID_ARRAY` for anything else.
pub fn parse_points(text: &str) -> Result<(Vec<f64>, Dim), &'static str> {
    const BAD: &str = "INVALID_ARRAY";
    let v: Value = serde_json::from_str(text).map_err(|_| BAD)?;
    let rows = v.as_array().ok_or(BAD)?;
    let mut flat = Vec::with_capacity(rows.len() * 2);
    let mut n = 0;
    for r in rows {
        let r = r.as_array().ok_or(BAD)?;
        if r.len() < 2 || r.len() > 4 || (n != 0 && r.len() != n) {
            return Err(BAD);
        }
        n = r.len();
        for x in r {
            flat.push(x.as_f64().ok_or(BAD)?);
        }
    }
    Ok((flat, if n == 0 { Dim::Xy } else { Dim::from_size(n).unwrap() }))
}

// ---------------------------------------------------------------- GeoJSON out

/// A [`Geometry`] as GeoJSON text, without spaces. Numbers are written as
/// JavaScript's `JSON.stringify` writes them, so the text is the same as
/// the JavaScript package gives, and every number reads back as the same
/// double.
pub fn write_geojson(g: &Geometry, out: &mut String) {
    out.push_str("{\"type\":\"");
    out.push_str(g.geometry_type().name());
    match g {
        Geometry::GeometryCollection(v) => {
            out.push_str("\",\"geometries\":[");
            for (i, m) in v.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_geojson(m, out);
            }
            out.push_str("]}");
            return;
        }
        _ => out.push_str("\",\"coordinates\":"),
    }
    match g {
        Geometry::Point(None) => out.push_str("[]"),
        Geometry::Point(Some(p)) => write_position(p.as_slice(), out),
        Geometry::MultiPoint(c) | Geometry::LineString(c) => write_coords(c.as_flat(), c.dim().size(), out),
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => write_rings(v, out),
        Geometry::MultiPolygon(v) => {
            out.push('[');
            for (i, p) in v.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                write_rings(p, out);
            }
            out.push(']');
        }
        Geometry::GeometryCollection(_) => unreachable!(),
    }
    out.push('}');
}

fn write_position(p: &[f64], out: &mut String) {
    out.push('[');
    for (i, x) in p.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_number(*x, out);
    }
    out.push(']');
}

/// Flat values, `dim` to a position, as a JSON array of positions.
pub fn write_coords(flat: &[f64], dim: usize, out: &mut String) {
    out.push('[');
    for (i, p) in flat.chunks_exact(dim).enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_position(p, out);
    }
    out.push(']');
}

fn write_rings(v: &[Coords], out: &mut String) {
    out.push('[');
    for (i, c) in v.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        write_coords(c.as_flat(), c.dim().size(), out);
    }
    out.push(']');
}

/// A double the way JavaScript's `Number.prototype.toString` writes it: the
/// shortest digits that read back as the same double (Rust's `{:e}` gives
/// those), with an exponent only below 1e-6 and from 1e21 on.
pub fn write_number(x: f64, out: &mut String) {
    use std::fmt::Write;
    if x == 0.0 {
        // -0 too, as in JavaScript. Decoding never gives -0 anyway.
        out.push('0');
        return;
    }
    if !x.is_finite() {
        out.push_str("null");
        return;
    }
    let mut buf = Small::default();
    let _ = write!(buf, "{:e}", x.abs());
    let s = buf.as_str();
    let (mant, exp) = s.split_once('e').unwrap_or((s, "0"));
    let exp: i32 = exp.parse().unwrap_or(0);
    let (first, rest) = mant.split_once('.').unwrap_or((mant, ""));
    let k = 1 + rest.len() as i32;
    let n = exp + 1;
    if x < 0.0 {
        out.push('-');
    }
    let digit = |i: i32| -> char {
        if i == 0 {
            first.as_bytes()[0] as char
        } else {
            rest.as_bytes()[(i - 1) as usize] as char
        }
    };
    if k <= n && n <= 21 {
        for i in 0..k {
            out.push(digit(i));
        }
        for _ in 0..n - k {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        for i in 0..n {
            out.push(digit(i));
        }
        out.push('.');
        for i in n..k {
            out.push(digit(i));
        }
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..-n {
            out.push('0');
        }
        for i in 0..k {
            out.push(digit(i));
        }
    } else {
        out.push(digit(0));
        if k > 1 {
            out.push('.');
            out.push_str(rest);
        }
        out.push('e');
        out.push(if n - 1 < 0 { '-' } else { '+' });
        let _ = write!(out, "{}", (n - 1).abs());
    }
}

/// A stack buffer for one formatted double, which needs at most 23 bytes.
#[derive(Default)]
struct Small {
    b: [u8; 32],
    n: usize,
}

impl Small {
    fn as_str(&self) -> &str {
        std::str::from_utf8(&self.b[..self.n]).unwrap_or("0")
    }
}

impl std::fmt::Write for Small {
    fn write_str(&mut self, s: &str) -> std::fmt::Result {
        let end = self.n + s.len();
        if end > self.b.len() {
            return Err(std::fmt::Error);
        }
        self.b[self.n..end].copy_from_slice(s.as_bytes());
        self.n = end;
        Ok(())
    }
}

// ---------------------------------------------------------------- WKB in

const EWKB_Z: u32 = 0x8000_0000;
const EWKB_M: u32 = 0x4000_0000;
const EWKB_SRID: u32 = 0x2000_0000;

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
    le: bool,
    /// The number of values per position, once a position has been read.
    dim: usize,
}

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], &'static str> {
        let s = self.b.get(self.p..self.p + N).ok_or(INVALID_WKB)?;
        self.p += N;
        Ok(s.try_into().unwrap())
    }
    fn u32(&mut self) -> Result<u32, &'static str> {
        let b = self.take::<4>()?;
        Ok(if self.le { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) })
    }
    fn f64(&mut self) -> Result<f64, &'static str> {
        let b = self.take::<8>()?;
        Ok(if self.le { f64::from_le_bytes(b) } else { f64::from_be_bytes(b) })
    }
    fn left(&self) -> usize {
        self.b.len() - self.p
    }
    /// A count of items that take at least `each` bytes, checked against
    /// what's left before anything is allocated.
    fn count(&mut self, each: usize) -> Result<usize, &'static str> {
        let n = self.u32()? as usize;
        if n.saturating_mul(each) > self.left() {
            return Err(INVALID_WKB);
        }
        Ok(n)
    }
    /// Byte order, type and dimension of the next geometry.
    fn header(&mut self) -> Result<(u32, usize), &'static str> {
        self.le = match self.take::<1>()?[0] {
            0 => false,
            1 => true,
            _ => return Err(INVALID_WKB),
        };
        let t = self.u32()?;
        let (mut z, mut m) = (t & EWKB_Z != 0, t & EWKB_M != 0);
        let mut base = t & 0x0fff_ffff;
        if t & EWKB_SRID != 0 {
            self.take::<4>()?;
        }
        // ISO WKB: 1001 is a Point Z, 2001 a Point M, 3001 a Point ZM.
        match base / 1000 {
            0 => {}
            1 => z = true,
            2 => m = true,
            3 => (z, m) = (true, true),
            _ => return Err(UNSUPPORTED_GEOMETRY),
        }
        base %= 1000;
        // The format has no M without Z.
        if m && !z {
            return Err(UNSUPPORTED_GEOMETRY);
        }
        Ok((base, 2 + z as usize + m as usize))
    }
    fn positions(&mut self, n: usize, d: usize, out: &mut Vec<f64>) -> Result<(), &'static str> {
        if n > 0 {
            if self.dim != 0 && self.dim != d {
                return Err(DIMENSION_MISMATCH);
            }
            self.dim = d;
        }
        out.reserve(n * d);
        for _ in 0..n * d {
            out.push(self.f64()?);
        }
        Ok(())
    }
    fn seq(&mut self, d: usize) -> Result<Coords, &'static str> {
        let n = self.count(8 * d)?;
        let mut v = Vec::new();
        self.positions(n, d, &mut v)?;
        Coords::from_flat(if n == 0 { Dim::Xy } else { Dim::from_size(d).unwrap() }, v).map_err(|_| INVALID_WKB)
    }
    fn rings(&mut self, d: usize) -> Result<Vec<Coords>, &'static str> {
        let n = self.count(4)?;
        (0..n).map(|_| self.seq(d)).collect()
    }
    /// A Point's values, or `None` for the empty point, all NaN.
    fn point(&mut self, d: usize) -> Result<Option<Position>, &'static str> {
        let mut v = [0.0; 4];
        for x in v.iter_mut().take(d) {
            *x = self.f64()?;
        }
        if v[..d].iter().all(|x| x.is_nan()) {
            return Ok(None);
        }
        if self.dim != 0 && self.dim != d {
            return Err(DIMENSION_MISMATCH);
        }
        self.dim = d;
        Ok(Position::from_slice(&v[..d]))
    }
    /// A member of a multi-geometry, which must be of type `want`.
    fn member(&mut self, want: u32) -> Result<usize, &'static str> {
        let (t, d) = self.header()?;
        if t != want {
            return Err(INVALID_WKB);
        }
        Ok(d)
    }
    fn geometry(&mut self, depth: usize) -> Result<Geometry, &'static str> {
        let (t, d) = self.header()?;
        Ok(match t {
            1 => Geometry::Point(self.point(d)?),
            2 => Geometry::LineString(self.seq(d)?),
            3 => Geometry::Polygon(self.rings(d)?),
            4 => {
                let n = self.count(5 + 16)?;
                let mut v = Vec::new();
                let mut pd = 0;
                for _ in 0..n {
                    let md = self.member(1)?;
                    if pd != 0 && md != pd {
                        return Err(DIMENSION_MISMATCH);
                    }
                    pd = md;
                    match self.point(md)? {
                        Some(p) => v.extend_from_slice(p.as_slice()),
                        // MULTIPOINT(EMPTY, ...) has no GeoJSON form.
                        None => return Err(UNSUPPORTED_GEOMETRY),
                    }
                }
                let dim = if n == 0 { Dim::Xy } else { Dim::from_size(pd).unwrap() };
                Geometry::MultiPoint(Coords::from_flat(dim, v).map_err(|_| INVALID_WKB)?)
            }
            5 => {
                let n = self.count(9)?;
                let mut v = Vec::with_capacity(n);
                for _ in 0..n {
                    let md = self.member(2)?;
                    v.push(self.seq(md)?);
                }
                Geometry::MultiLineString(v)
            }
            6 => {
                let n = self.count(9)?;
                let mut v = Vec::with_capacity(n);
                for _ in 0..n {
                    let md = self.member(3)?;
                    v.push(self.rings(md)?);
                }
                Geometry::MultiPolygon(v)
            }
            7 => {
                if depth >= 32 {
                    return Err(TOO_DEEP);
                }
                let n = self.count(9)?;
                let mut v = Vec::with_capacity(n);
                for _ in 0..n {
                    v.push(self.geometry(depth + 1)?);
                }
                Geometry::GeometryCollection(v)
            }
            // Curves, surfaces, TINs and triangles have no GeoJSON form.
            _ => return Err(UNSUPPORTED_GEOMETRY),
        })
    }
}

/// ISO WKB or PostGIS EWKB, in either byte order, to a [`Geometry`]. An
/// SRID is skipped. Every byte must be used.
pub fn read_wkb(b: &[u8]) -> Result<Geometry, &'static str> {
    let mut r = Reader { b, p: 0, le: false, dim: 0 };
    let g = r.geometry(0)?;
    if r.p != b.len() {
        return Err(INVALID_WKB);
    }
    Ok(g)
}

// ---------------------------------------------------------------- WKB out

/// A [`Geometry`] as little-endian ISO WKB with `dim` values per position,
/// the form GeoPackage, GDAL, Shapely and DuckDB's GEOMETRY use. An empty
/// Point is all NaN.
pub fn write_wkb(g: &Geometry, dim: Dim, out: &mut Vec<u8>) {
    let add = match dim {
        Dim::Xy => 0,
        Dim::Xyz => 1000,
        Dim::Xyzm => 3000,
    };
    put(g, dim.size(), add, out);
}

fn head(t: u32, add: u32, out: &mut Vec<u8>) {
    out.push(1);
    out.extend_from_slice(&(t + add).to_le_bytes());
}

fn count(n: usize, out: &mut Vec<u8>) {
    out.extend_from_slice(&(n as u32).to_le_bytes());
}

fn values(v: &[f64], out: &mut Vec<u8>) {
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
}

fn seq(c: &Coords, out: &mut Vec<u8>) {
    count(c.len(), out);
    values(c.as_flat(), out);
}

fn rings_out(v: &[Coords], out: &mut Vec<u8>) {
    count(v.len(), out);
    for c in v {
        seq(c, out);
    }
}

fn put(g: &Geometry, d: usize, add: u32, out: &mut Vec<u8>) {
    match g {
        Geometry::Point(p) => {
            head(1, add, out);
            match p {
                Some(p) => values(p.as_slice(), out),
                None => values(&[f64::NAN; 4][..d], out),
            }
        }
        Geometry::LineString(c) => {
            head(2, add, out);
            seq(c, out);
        }
        Geometry::Polygon(v) => {
            head(3, add, out);
            rings_out(v, out);
        }
        Geometry::MultiPoint(c) => {
            head(4, add, out);
            count(c.len(), out);
            for p in c.iter() {
                head(1, add, out);
                values(p, out);
            }
        }
        Geometry::MultiLineString(v) => {
            head(5, add, out);
            count(v.len(), out);
            for c in v {
                head(2, add, out);
                seq(c, out);
            }
        }
        Geometry::MultiPolygon(v) => {
            head(6, add, out);
            count(v.len(), out);
            for p in v {
                head(3, add, out);
                rings_out(p, out);
            }
        }
        Geometry::GeometryCollection(v) => {
            head(7, add, out);
            count(v.len(), out);
            for m in v {
                put(m, d, add, out);
            }
        }
    }
}

/// Calls `f` with every position of `g`, as flat values.
pub fn each_position(g: &Geometry, f: &mut impl FnMut(&[f64])) {
    match g {
        Geometry::Point(Some(p)) => f(p.as_slice()),
        Geometry::Point(None) => {}
        Geometry::MultiPoint(c) | Geometry::LineString(c) => c.iter().for_each(|p| f(p)),
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => v.iter().for_each(|c| c.iter().for_each(|p| f(p))),
        Geometry::MultiPolygon(v) => v.iter().flatten().for_each(|c| c.iter().for_each(|p| f(p))),
        Geometry::GeometryCollection(v) => v.iter().for_each(|m| each_position(m, f)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn num(x: f64) -> String {
        let mut s = String::new();
        write_number(x, &mut s);
        s
    }

    #[test]
    fn numbers_as_javascript_writes_them() {
        let cases: &[(f64, &str)] = &[
            (13.0, "13"),
            (0.1, "0.1"),
            (-120.95, "-120.95"),
            (1e-7, "1e-7"),
            (1.5e-7, "1.5e-7"),
            (0.000001, "0.000001"),
            (0.0000012, "0.0000012"),
            (1e21, "1e+21"),
            (1.25e21, "1.25e+21"),
            (1e20, "100000000000000000000"),
            (123456789012345680000.0, "123456789012345680000"),
            (5e-324, "5e-324"),
            (-0.0, "0"),
            (0.30000000000000004, "0.30000000000000004"),
            (1125899906842624.0, "1125899906842624"),
            (-1.7976931348623157e308, "-1.7976931348623157e+308"),
            (12.5, "12.5"),
            (100.0, "100"),
        ];
        for (x, want) in cases {
            assert_eq!(num(*x), *want, "{x:e}");
            assert_eq!(num(*x).parse::<f64>().unwrap(), *x);
        }
    }

    #[test]
    fn geojson_codes() {
        assert_eq!(parse_geojson("1"), Err(INVALID_GEOJSON));
        assert_eq!(parse_geojson("{"), Err(INVALID_GEOJSON));
        assert_eq!(parse_geojson(r#"{"type":"Nope","coordinates":[]}"#), Err(INVALID_GEOJSON));
        assert_eq!(parse_geojson(r#"{"type":"Point","coordinates":[1]}"#), Err(INVALID_GEOJSON));
        assert_eq!(parse_geojson(r#"{"type":"Point","coordinates":[1,"2"]}"#), Err(INVALID_GEOJSON));
        assert_eq!(
            parse_geojson(r#"{"type":"LineString","coordinates":[[1,2],[1,2,3]]}"#),
            Err(DIMENSION_MISMATCH)
        );
        let mut deep = String::new();
        for _ in 0..33 {
            deep.push_str(r#"{"type":"GeometryCollection","geometries":["#);
        }
        deep.push_str(&"]}".repeat(33));
        assert_eq!(parse_geojson(&deep), Err(TOO_DEEP));
    }

    #[test]
    fn wkb_round_trip() {
        let g = Geometry::GeometryCollection(vec![
            Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))),
            Geometry::Point(None),
            Geometry::Polygon(vec![Coords::from(vec![
                [0.0, 0.0, 1.0],
                [1.0, 0.0, 1.0],
                [0.0, 1.0, 1.0],
                [0.0, 0.0, 1.0],
            ])]),
            Geometry::MultiPoint(Coords::from(vec![[5.0, 6.0, 7.0]])),
        ]);
        let mut b = Vec::new();
        write_wkb(&g, Dim::Xyz, &mut b);
        assert_eq!(read_wkb(&b).unwrap(), g);
        b.push(0);
        assert_eq!(read_wkb(&b), Err(INVALID_WKB));
    }

    #[test]
    fn wkb_refused() {
        let mut b = vec![1u8];
        b.extend_from_slice(&8u32.to_le_bytes());
        assert_eq!(read_wkb(&b), Err(UNSUPPORTED_GEOMETRY));
        let mut b = vec![1u8];
        b.extend_from_slice(&2001u32.to_le_bytes());
        b.extend_from_slice(&[0; 24]);
        assert_eq!(read_wkb(&b), Err(UNSUPPORTED_GEOMETRY));
        let mut b = vec![0u8];
        b.extend_from_slice(&2u32.to_be_bytes());
        b.extend_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(read_wkb(&b), Err(INVALID_WKB));
    }

    #[test]
    fn points() {
        assert_eq!(parse_points("[]").unwrap(), (vec![], Dim::Xy));
        assert_eq!(parse_points("[[1,2,3]]").unwrap(), (vec![1.0, 2.0, 3.0], Dim::Xyz));
        assert!(parse_points("[[1,2],[1,2,3]]").is_err());
        assert!(parse_points("[[1]]").is_err());
        assert!(parse_points("{}").is_err());
    }
}
