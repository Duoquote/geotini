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
        Ok(if self.le {
            u32::from_le_bytes(b)
        } else {
            u32::from_be_bytes(b)
        })
    }
    fn f64(&mut self) -> Result<f64, &'static str> {
        let b = self.take::<8>()?;
        Ok(if self.le {
            f64::from_le_bytes(b)
        } else {
            f64::from_be_bytes(b)
        })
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
    let mut r = Reader {
        b,
        p: 0,
        le: false,
        dim: 0,
    };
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
