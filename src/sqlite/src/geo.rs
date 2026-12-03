//! GeoJSON text in and out of the codec's `Geometry`.
//!
//! The DuckDB extension compiles this same file (src/duckdb/src/lib.rs
//! points at it), so there's one copy. The checks and their codes match
//! the PostgreSQL extension (src/postgres/pgrx/src/json.rs), so the same
//! input is refused with the same code in every database. WKB is the
//! geotini crate's (`codec::wkb`).

use codec::{Coords, Dim, Geometry, Position};
use serde_json::Value;

pub const INVALID_GEOJSON: &str = "INVALID_GEOJSON";
pub const DIMENSION_MISMATCH: &str = "DIMENSION_MISMATCH";
pub const TOO_DEEP: &str = "TOO_DEEP";

// ---------------------------------------------------------------- GeoJSON in

/// GeoJSON text to a [`Geometry`]: one geometry object, positions of 2, 3
/// or 4 numbers, the same number in every position of the geometry.
/// Members other than `type`, `coordinates` and `geometries` are ignored.
///
/// Most input goes through [`fast`], a reader for plain geometry objects
/// that builds the geometry without a JSON tree. Anything it isn't sure
/// of, such as an escape in a string, another member, or anything wrong,
/// goes through serde_json and `walk`, which decide what's valid and with
/// which code. On a Ryzen 7 5800X the fast reader takes 153 ns for a
/// Point and 55 ns a position on 200-position lines; serde_json alone,
/// before `walk`, takes 382 ns and 129 ns.
pub fn parse_geojson(text: &str) -> Result<Geometry, &'static str> {
    if let Some(g) = fast::parse(text.as_bytes()) {
        return Ok(g);
    }
    let v: Value = serde_json::from_str(text).map_err(|_| INVALID_GEOJSON)?;
    let mut dim = 0;
    walk(&v, 0, &mut dim)
}

/// The fast GeoJSON reader. It returns `None` for anything it doesn't
/// handle, never an error, so `walk` stays the one judge of what's wrong.
/// On what it accepts it gives what `walk` gives: the same numbers (Rust's
/// `f64::from_str` and serde_json's float_roundtrip both round correctly,
/// and integers go through `i64`/`u64` and `as f64` as in serde_json), the
/// same structure, and the same empties.
pub(crate) mod fast {
    use super::{each_position, Coords, Dim, Geometry, Position};

    struct P<'a> {
        b: &'a [u8],
        i: usize,
    }

    enum Tok {
        Open,
        Close,
        Num(f64),
    }

    impl<'a> P<'a> {
        fn ws(&mut self) {
            while let Some(b' ' | b'\t' | b'\n' | b'\r') = self.b.get(self.i) {
                self.i += 1;
            }
        }
        fn eat(&mut self, c: u8) -> Option<()> {
            self.ws();
            if self.b.get(self.i) == Some(&c) {
                self.i += 1;
                Some(())
            } else {
                None
            }
        }
        /// A string without escapes or control characters.
        fn string(&mut self) -> Option<&'a [u8]> {
            self.eat(b'"')?;
            let start = self.i;
            loop {
                match *self.b.get(self.i)? {
                    b'"' => break,
                    b'\\' | 0..=0x1f => return None,
                    _ => self.i += 1,
                }
            }
            self.i += 1;
            let b: &'a [u8] = self.b;
            Some(&b[start..self.i - 1])
        }
        /// A JSON number, read as serde_json reads it.
        fn number(&mut self) -> Option<f64> {
            let b = self.b;
            let start = self.i;
            let mut i = start;
            if b.get(i) == Some(&b'-') {
                i += 1;
            }
            match b.get(i) {
                Some(b'0') => i += 1,
                Some(b'1'..=b'9') => {
                    while let Some(b'0'..=b'9') = b.get(i) {
                        i += 1;
                    }
                }
                _ => return None,
            }
            let mut int = true;
            if b.get(i) == Some(&b'.') {
                int = false;
                i += 1;
                let d = i;
                while let Some(b'0'..=b'9') = b.get(i) {
                    i += 1;
                }
                if i == d {
                    return None;
                }
            }
            if let Some(b'e' | b'E') = b.get(i) {
                int = false;
                i += 1;
                if let Some(b'+' | b'-') = b.get(i) {
                    i += 1;
                }
                let d = i;
                while let Some(b'0'..=b'9') = b.get(i) {
                    i += 1;
                }
                if i == d {
                    return None;
                }
            }
            self.i = i;
            // ASCII digits and signs only, so this is valid UTF-8.
            let s = std::str::from_utf8(&b[start..i]).ok()?;
            if int {
                // serde_json reads these as integers, and -0 as the double
                // -0.
                if s == "-0" {
                    return Some(-0.0);
                }
                if let Ok(v) = s.parse::<u64>() {
                    return Some(v as f64);
                }
                if let Ok(v) = s.parse::<i64>() {
                    return Some(v as f64);
                }
            }
            let v: f64 = s.parse().ok()?;
            v.is_finite().then_some(v)
        }
        /// Nested arrays of numbers, as tokens.
        fn coordinates(&mut self, out: &mut Vec<Tok>) -> Option<()> {
            self.eat(b'[')?;
            out.push(Tok::Open);
            let mut open = 1usize;
            let mut first = true;
            while open > 0 {
                self.ws();
                match *self.b.get(self.i)? {
                    b']' => {
                        self.i += 1;
                        out.push(Tok::Close);
                        open -= 1;
                        first = false;
                        continue;
                    }
                    _ if !first => {
                        self.eat(b',')?;
                        self.ws();
                    }
                    _ => {}
                }
                if self.b.get(self.i) == Some(&b'[') {
                    self.i += 1;
                    out.push(Tok::Open);
                    open += 1;
                    first = true;
                    if open > 4 {
                        return None;
                    }
                } else {
                    out.push(Tok::Num(self.number()?));
                    first = false;
                }
            }
            Some(())
        }
        fn object(&mut self, depth: usize, toks: &mut Vec<Tok>) -> Option<Geometry> {
            self.eat(b'{')?;
            let mut ty: Option<&[u8]> = None;
            // The coordinates member, as a range of `toks`.
            let mut coords: Option<(usize, usize)> = None;
            let mut members: Option<Vec<Geometry>> = None;
            let mut first = true;
            loop {
                if self.eat(b'}').is_some() {
                    break;
                }
                if !first {
                    self.eat(b',')?;
                }
                first = false;
                let key = self.string()?;
                self.eat(b':')?;
                match key {
                    b"type" if ty.is_none() => ty = Some(self.string()?),
                    b"coordinates" if coords.is_none() => {
                        let start = toks.len();
                        self.coordinates(toks)?;
                        coords = Some((start, toks.len()));
                    }
                    b"geometries" if members.is_none() => {
                        if depth >= 32 {
                            return None;
                        }
                        let mut v = Vec::new();
                        self.eat(b'[')?;
                        if self.eat(b']').is_none() {
                            loop {
                                v.push(self.object(depth + 1, toks)?);
                                if self.eat(b']').is_some() {
                                    break;
                                }
                                self.eat(b',')?;
                            }
                        }
                        members = Some(v);
                    }
                    _ => return None,
                }
            }
            let ty = ty?;
            if ty == b"GeometryCollection" {
                return if coords.is_none() {
                    members.map(Geometry::GeometryCollection)
                } else {
                    None
                };
            }
            if members.is_some() {
                return None;
            }
            let (start, end) = coords?;
            let mut r = Read {
                t: &toks[start..end],
                i: 0,
            };
            let g = match ty {
                b"Point" => Geometry::Point(r.point()?),
                b"MultiPoint" => Geometry::MultiPoint(r.coords()?),
                b"LineString" => Geometry::LineString(r.coords()?),
                b"MultiLineString" => Geometry::MultiLineString(r.rings()?),
                b"Polygon" => Geometry::Polygon(r.rings()?),
                b"MultiPolygon" => {
                    r.open()?;
                    let mut v = Vec::new();
                    while !r.close() {
                        v.push(r.rings()?);
                    }
                    Geometry::MultiPolygon(v)
                }
                _ => return None,
            };
            (r.i == r.t.len()).then_some(g)
        }
    }

    /// Reads the tokens of one coordinates member.
    struct Read<'a> {
        t: &'a [Tok],
        i: usize,
    }

    impl Read<'_> {
        fn open(&mut self) -> Option<()> {
            match self.t.get(self.i)? {
                Tok::Open => {
                    self.i += 1;
                    Some(())
                }
                _ => None,
            }
        }
        fn close(&mut self) -> bool {
            if let Some(Tok::Close) = self.t.get(self.i) {
                self.i += 1;
                true
            } else {
                false
            }
        }
        /// A Point's coordinates: 2 to 4 numbers, or none for the empty
        /// Point.
        fn point(&mut self) -> Option<Option<Position>> {
            self.open()?;
            let mut v = [0.0; 4];
            let mut n = 0;
            while let Some(Tok::Num(x)) = self.t.get(self.i) {
                *v.get_mut(n)? = *x;
                n += 1;
                self.i += 1;
            }
            if !self.close() {
                return None;
            }
            match n {
                0 => Some(None),
                2..=4 => Some(Some(Position::from_slice(&v[..n])?)),
                _ => None,
            }
        }
        /// One position, 2 to 4 numbers.
        fn position(&mut self, out: &mut Vec<f64>) -> Option<usize> {
            self.open()?;
            let before = out.len();
            while let Some(Tok::Num(x)) = self.t.get(self.i) {
                out.push(*x);
                self.i += 1;
            }
            if !self.close() {
                return None;
            }
            let n = out.len() - before;
            (2..=4).contains(&n).then_some(n)
        }
        fn coords(&mut self) -> Option<Coords> {
            self.open()?;
            let mut flat = Vec::new();
            let mut dim = 0;
            while !self.close() {
                let n = self.position(&mut flat)?;
                if dim != 0 && n != dim {
                    return None;
                }
                dim = n;
            }
            Coords::from_flat(if dim == 0 { Dim::Xy } else { Dim::from_size(dim)? }, flat).ok()
        }
        fn rings(&mut self) -> Option<Vec<Coords>> {
            self.open()?;
            let mut v = Vec::new();
            while !self.close() {
                v.push(self.coords()?);
            }
            Some(v)
        }
    }

    thread_local! {
        // Kept from call to call: an allocation costs a Point a fifth of
        // its time here on Windows.
        static TOKS: std::cell::RefCell<Vec<Tok>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    pub fn parse(b: &[u8]) -> Option<Geometry> {
        let mut p = P { b, i: 0 };
        let g = TOKS.with(|t| {
            let mut toks = t.try_borrow_mut().ok()?;
            toks.clear();
            p.object(0, &mut toks)
        })?;
        p.ws();
        if p.i != b.len() {
            return None;
        }
        // One dimension in the whole geometry, as `walk` requires.
        let mut dim = 0;
        let mut same = true;
        each_position(&g, &mut |q| {
            if dim != 0 && q.len() != dim {
                same = false;
            }
            dim = q.len();
        });
        same.then_some(g)
    }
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
    let d = if c.is_empty() {
        Dim::Xy
    } else {
        Dim::from_size(*dim).unwrap_or(Dim::Xy)
    };
    Coords::from_flat(d, flat).map_err(|_| DIMENSION_MISMATCH)
}

fn rings(c: &[Value], dim: &mut usize) -> Result<Vec<Coords>, &'static str> {
    c.iter()
        .map(|r| coords(r.as_array().ok_or(INVALID_GEOJSON)?, dim))
        .collect()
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
/// shortest digits that read back as the same double, with an exponent only
/// below 1e-6 and from 1e21 on. ryu finds the digits (it's serde_json's own
/// number writer, so no new dependency); they're laid out again here,
/// since ryu switches to an exponent at other places than JavaScript. It's
/// about twice as fast as Rust's `{:e}`, which gives the same digits.
pub fn write_number(x: f64, out: &mut String) {
    if x == 0.0 {
        // -0 too, as in JavaScript. Decoding never gives -0 anyway.
        out.push('0');
        return;
    }
    if !x.is_finite() {
        out.push_str("null");
        return;
    }
    let mut buf = ryu::Buffer::new();
    let s = buf.format_finite(x.abs()).as_bytes();
    let (mant, exp) = match s.iter().position(|&c| c == b'e') {
        Some(i) => (
            &s[..i],
            std::str::from_utf8(&s[i + 1..])
                .ok()
                .and_then(|e| e.parse().ok())
                .unwrap_or(0),
        ),
        None => (s, 0i32),
    };
    // The digits without the point, and n: the value is 0.digits * 10^n.
    let mut d = [0u8; 40];
    let mut k = 0usize;
    let mut n = exp;
    let mut point = false;
    for &c in mant {
        if c == b'.' {
            point = true;
        } else if k == 0 && c == b'0' {
            if point {
                n -= 1;
            }
        } else {
            d[k] = c;
            k += 1;
            if !point {
                n += 1;
            }
        }
    }
    while k > 1 && d[k - 1] == b'0' {
        k -= 1;
    }
    let digits = std::str::from_utf8(&d[..k]).unwrap_or("0");
    let (k, n) = (k as i32, n);
    if x < 0.0 {
        out.push('-');
    }
    if k <= n && n <= 21 {
        out.push_str(digits);
        for _ in 0..n - k {
            out.push('0');
        }
    } else if 0 < n && n <= 21 {
        out.push_str(&digits[..n as usize]);
        out.push('.');
        out.push_str(&digits[n as usize..]);
    } else if -6 < n && n <= 0 {
        out.push_str("0.");
        for _ in 0..-n {
            out.push('0');
        }
        out.push_str(digits);
    } else {
        out.push_str(&digits[..1]);
        if k > 1 {
            out.push('.');
            out.push_str(&digits[1..]);
        }
        out.push('e');
        out.push(if n - 1 < 0 { '-' } else { '+' });
        use std::fmt::Write;
        let _ = write!(out, "{}", (n - 1).unsigned_abs());
    }
}

/// Calls `f` with every position of `g`, as flat values.
pub fn each_position(g: &Geometry, f: &mut impl FnMut(&[f64])) {
    match g {
        Geometry::Point(Some(p)) => f(p.as_slice()),
        Geometry::Point(None) => {}
        Geometry::MultiPoint(c) | Geometry::LineString(c) => c.iter().for_each(&mut *f),
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => v.iter().for_each(|c| c.iter().for_each(&mut *f)),
        Geometry::MultiPolygon(v) => v.iter().flatten().for_each(|c| c.iter().for_each(&mut *f)),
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
        // Every power of ten and its neighbours, against Rust's {:e}, which
        // gives the same shortest digits.
        for e in -325..309 {
            for x in [10f64.powi(e), 10f64.powi(e) * 1.5, 10f64.powi(e) * 9.87654321] {
                if x != 0.0 && x.is_finite() {
                    assert_eq!(num(x).parse::<f64>().unwrap(), x, "{x:e}");
                    let digits = |s: &str| s.split('e').next().unwrap().replace(['.', '-'], "");
                    let (a, b) = (digits(&num(x)), digits(&format!("{x:e}")));
                    assert_eq!(a.trim_matches('0'), b.trim_matches('0'), "{x:e}");
                }
            }
        }
    }

    /// The slow reader alone.
    fn slow(text: &str) -> Result<Geometry, &'static str> {
        let v: Value = serde_json::from_str(text).map_err(|_| INVALID_GEOJSON)?;
        walk(&v, 0, &mut 0)
    }

    /// What the fast reader takes, it reads as the slow one does; what it
    /// doesn't, it leaves to the slow one.
    fn agree(text: &str) -> bool {
        match fast::parse(text.as_bytes()) {
            Some(g) => {
                assert_eq!(Ok(g.clone()), slow(text), "{text}");
                // Bit for bit, since PartialEq on f64 doesn't see -0.
                let (mut a, mut b) = (Vec::new(), Vec::new());
                each_position(&g, &mut |p| a.extend(p.iter().map(|x| x.to_bits())));
                each_position(&slow(text).unwrap(), &mut |p| b.extend(p.iter().map(|x| x.to_bits())));
                assert_eq!(a, b, "{text}");
                true
            }
            None => false,
        }
    }

    #[test]
    fn fast_reader_agrees() {
        for t in [
            r#"{"type":"Point","coordinates":[1,2]}"#,
            r#" { "coordinates" : [ -0 , 2.5e3 , 1E-2 ] , "type" : "Point" } "#,
            r#"{"type":"Point","coordinates":[]}"#,
            r#"{"type":"Point","coordinates":[9007199254740993,18446744073709551616]}"#,
            r#"{"type":"Point","coordinates":[-9223372036854775809,0.1]}"#,
            r#"{"type":"LineString","coordinates":[]}"#,
            r#"{"type":"Polygon","coordinates":[[]]}"#,
            r#"{"type":"MultiPolygon","coordinates":[[],[[[1,2],[3,4]]]]}"#,
            r#"{"type":"GeometryCollection","geometries":[]}"#,
            r#"{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2,3]},{"type":"LineString","coordinates":[[1,2,3]]}]}"#,
        ] {
            assert!(agree(t), "{t}");
        }
        // Left to the slow reader, which takes or refuses them.
        for t in [
            r#"{"type":"Point","coordinates":[1,2],"bbox":[1,2,1,2]}"#,
            r#"{"type":"Po\u0069nt","coordinates":[1,2]}"#,
            r#"{"type":"Point","coordinates":[1,2],"type":"Point"}"#,
            r#"{"type":"Point","coordinates":[1,2,]}"#,
            r#"{"type":"Point","coordinates":[01,2]}"#,
            r#"{"type":"Point","coordinates":[1.,2]}"#,
            r#"{"type":"Point","coordinates":[+1,2]}"#,
            r#"{"type":"Point","coordinates":[1e400,2]}"#,
            r#"{"type":"Point","coordinates":[1]}"#,
            r#"{"type":"Point","coordinates":[[1,2]]}"#,
            r#"{"type":"LineString","coordinates":[[1,2],[1,2,3]]}"#,
            r#"{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]},{"type":"Point","coordinates":[1,2,3]}]}"#,
            r#"{"type":"GeometryCollection","geometries":[],"coordinates":[]}"#,
            r#"{"type":"Point","coordinates":[1,2],"geometries":[]}"#,
            r#"{"type":"Point","coordinates":[1,2]} x"#,
            r#"{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2]}}"#,
            r#"{"type":"MultiPolygon","coordinates":[[[[[1,2]]]]]}"#,
        ] {
            assert!(!agree(t), "left to the slow reader: [{t}]");
        }
        // Every geometry of the vectors, as JSON.stringify and with spaces.
        for file in ["encode.json", "decode.json"] {
            let path = format!("{}/../../vectors/{file}", env!("CARGO_MANIFEST_DIR"));
            let v: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
            for c in v["cases"].as_array().unwrap() {
                for g in [&c["input"], &c["geometry"]] {
                    if g.is_object() {
                        let compact = serde_json::to_string(g).unwrap();
                        assert!(agree(&compact), "{compact}");
                        assert!(agree(&serde_json::to_string_pretty(g).unwrap()));
                    }
                }
            }
        }
    }

    #[test]
    fn geojson_codes() {
        assert_eq!(parse_geojson("1"), Err(INVALID_GEOJSON));
        assert_eq!(parse_geojson("{"), Err(INVALID_GEOJSON));
        assert_eq!(
            parse_geojson(r#"{"type":"Nope","coordinates":[]}"#),
            Err(INVALID_GEOJSON)
        );
        assert_eq!(
            parse_geojson(r#"{"type":"Point","coordinates":[1]}"#),
            Err(INVALID_GEOJSON)
        );
        assert_eq!(
            parse_geojson(r#"{"type":"Point","coordinates":[1,"2"]}"#),
            Err(INVALID_GEOJSON)
        );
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
    fn points() {
        assert_eq!(parse_points("[]").unwrap(), (vec![], Dim::Xy));
        assert_eq!(parse_points("[[1,2,3]]").unwrap(), (vec![1.0, 2.0, 3.0], Dim::Xyz));
        assert!(parse_points("[[1,2],[1,2,3]]").is_err());
        assert!(parse_points("[[1]]").is_err());
        assert!(parse_points("{}").is_err());
    }
}
