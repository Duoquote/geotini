//! The WKB module against the codecs it replaced, kept here as `old`: the
//! reader and the two writers the PostgreSQL, SQLite and DuckDB extensions
//! each had. On every vector and on random and damaged WKB, the new code
//! gives the same bytes, the same geometries, the same strings and the
//! same error codes. And `decode_wkb`, which writes WKB as it reads the
//! string, refuses every invalid vector with the decoder's code.
//! `wkb_bombs.rs` counts what hostile WKB makes the reader allocate.

mod common;

use common::gen::{self, Rng};
use common::*;
use geotini::wkb::{self, ByteOrder, ReadOptions, WkbErrorKind, WriteOptions};
use geotini::*;

/// The extensions' codec before this module, unchanged but for names.
mod old {
    use geotini::{Coords, Dim, Geometry, Position};

    pub const INVALID_WKB: &str = "INVALID_WKB";
    pub const UNSUPPORTED_GEOMETRY: &str = "UNSUPPORTED_GEOMETRY";
    const DIMENSION_MISMATCH: &str = "DIMENSION_MISMATCH";
    const TOO_DEEP: &str = "TOO_DEEP";
    const EWKB_Z: u32 = 0x8000_0000;
    const EWKB_M: u32 = 0x4000_0000;
    const EWKB_SRID: u32 = 0x2000_0000;

    struct Reader<'a> {
        b: &'a [u8],
        p: usize,
        le: bool,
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
        fn count(&mut self, each: usize) -> Result<usize, &'static str> {
            let n = self.u32()? as usize;
            if n.saturating_mul(each) > self.left() {
                return Err(INVALID_WKB);
            }
            Ok(n)
        }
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
            match base / 1000 {
                0 => {}
                1 => z = true,
                2 => m = true,
                3 => (z, m) = (true, true),
                _ => return Err(UNSUPPORTED_GEOMETRY),
            }
            base %= 1000;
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
                _ => return Err(UNSUPPORTED_GEOMETRY),
            })
        }
    }

    pub fn read(b: &[u8]) -> Result<Geometry, &'static str> {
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

    /// The writer of src/sqlite and src/duckdb, and of src/postgres with
    /// `be` and an SRID: little-endian ISO WKB, or big-endian EWKB.
    pub fn write(g: &Geometry, dim: Dim, ewkb_be: Option<i32>, out: &mut Vec<u8>) {
        let d = dim.size();
        let add = match (ewkb_be.is_some(), dim) {
            (_, Dim::Xy) => 0,
            (false, Dim::Xyz) => 1000,
            (false, Dim::Xyzm) => 3000,
            (true, Dim::Xyz) => EWKB_Z,
            (true, Dim::Xyzm) => EWKB_Z | EWKB_M,
        };
        put(g, d, add, ewkb_be, true, out);
    }

    fn u32_out(v: u32, be: bool, out: &mut Vec<u8>) {
        out.extend_from_slice(&if be { v.to_be_bytes() } else { v.to_le_bytes() });
    }

    fn head(t: u32, add: u32, ewkb_be: Option<i32>, top: bool, out: &mut Vec<u8>) {
        match ewkb_be {
            None => {
                out.push(1);
                u32_out(t + add, false, out);
            }
            Some(srid) => {
                out.push(0);
                if srid > 0 && top {
                    u32_out(t | add | EWKB_SRID, true, out);
                    out.extend_from_slice(&srid.to_be_bytes());
                } else {
                    u32_out(t | add, true, out);
                }
            }
        }
    }

    fn values(v: &[f64], be: bool, out: &mut Vec<u8>) {
        for x in v {
            out.extend_from_slice(&if be { x.to_be_bytes() } else { x.to_le_bytes() });
        }
    }

    fn seq(c: &Coords, be: bool, out: &mut Vec<u8>) {
        u32_out(c.len() as u32, be, out);
        values(c.as_flat(), be, out);
    }

    fn put(g: &Geometry, d: usize, add: u32, e: Option<i32>, top: bool, out: &mut Vec<u8>) {
        let be = e.is_some();
        let rings = |v: &[Coords], out: &mut Vec<u8>| {
            u32_out(v.len() as u32, be, out);
            for c in v {
                seq(c, be, out);
            }
        };
        match g {
            Geometry::Point(p) => {
                head(1, add, e, top, out);
                match p {
                    Some(p) => values(p.as_slice(), be, out),
                    None => values(&[f64::NAN; 4][..d], be, out),
                }
            }
            Geometry::LineString(c) => {
                head(2, add, e, top, out);
                seq(c, be, out);
            }
            Geometry::Polygon(v) => {
                head(3, add, e, top, out);
                rings(v, out);
            }
            Geometry::MultiPoint(c) => {
                head(4, add, e, top, out);
                u32_out(c.len() as u32, be, out);
                for p in c.iter() {
                    head(1, add, e, false, out);
                    values(p, be, out);
                }
            }
            Geometry::MultiLineString(v) => {
                head(5, add, e, top, out);
                u32_out(v.len() as u32, be, out);
                for c in v {
                    head(2, add, e, false, out);
                    seq(c, be, out);
                }
            }
            Geometry::MultiPolygon(v) => {
                head(6, add, e, top, out);
                u32_out(v.len() as u32, be, out);
                for p in v {
                    head(3, add, e, false, out);
                    rings(p, out);
                }
            }
            Geometry::GeometryCollection(v) => {
                head(7, add, e, top, out);
                u32_out(v.len() as u32, be, out);
                for m in v {
                    put(m, d, add, e, false, out);
                }
            }
        }
    }
}

/// A geometry's types, counts, dimensions and value bits, which tell NaN
/// and -0 apart where `==` can't. An empty sequence has no dimension.
fn shape(g: &Geometry, out: &mut Vec<u64>) {
    let seq = |c: &Coords, out: &mut Vec<u64>| {
        out.push(c.len() as u64);
        if !c.is_empty() {
            out.push(c.dim().size() as u64);
        }
        out.extend(c.as_flat().iter().map(|x| x.to_bits()));
    };
    out.push(g.geometry_type() as u64);
    match g {
        Geometry::Point(None) => out.push(u64::MAX),
        Geometry::Point(Some(p)) => out.extend(p.as_slice().iter().map(|x| x.to_bits())),
        Geometry::LineString(c) | Geometry::MultiPoint(c) => seq(c, out),
        Geometry::Polygon(v) | Geometry::MultiLineString(v) => {
            out.push(v.len() as u64);
            v.iter().for_each(|c| seq(c, out));
        }
        Geometry::MultiPolygon(v) => {
            out.push(v.len() as u64);
            for p in v {
                out.push(p.len() as u64);
                p.iter().for_each(|c| seq(c, out));
            }
        }
        Geometry::GeometryCollection(v) => {
            out.push(v.len() as u64);
            v.iter().for_each(|m| shape(m, out));
        }
    }
}

fn same(a: &Geometry, b: &Geometry) -> bool {
    let (mut x, mut y) = (Vec::new(), Vec::new());
    shape(a, &mut x);
    shape(b, &mut y);
    x == y
}

/// The new reader gives what the old one gave: the geometry, or the code.
fn agree(b: &[u8]) {
    let new = wkb::read(b);
    match (old::read(b), &new) {
        (Ok(o), Ok(n)) => assert!(same(&o, n), "{b:02x?}"),
        (Err(o), Err(n)) => assert_eq!(o, n.code(), "{b:02x?}: {n}"),
        (o, n) => panic!("{b:02x?}: old {o:?}, new {n:?}"),
    }
}

/// What `encode` writes for what the old reader read, and the code it
/// would have raised.
fn old_encode(b: &[u8], o: &Options) -> Result<String, String> {
    let g = old::read(b).map_err(String::from)?;
    encode(&g, o).map_err(|e| e.code().to_string())
}

#[test]
fn decode_wkb_writes_what_the_old_writers_wrote() {
    let mut dec = Decoder::new();
    let mut n = 0;
    for c in vectors("decode.json") {
        let s = c["string"].as_str().unwrap();
        dec.set_options(decode_options(&c));
        let g = dec.decode(s).unwrap();
        let dim = dec.peek(s).unwrap().dim;
        let mut out = Vec::new();
        for (w, e) in [
            (WriteOptions::iso(), None),
            (
                WriteOptions::ewkb(Some(4326)).with_byte_order(ByteOrder::Big),
                Some(4326),
            ),
            (WriteOptions::ewkb(None).with_byte_order(ByteOrder::Big), Some(0)),
        ] {
            let mut want = Vec::new();
            old::write(&g, dim, e, &mut want);
            out.clear();
            dec.decode_wkb_into(s, &w, &mut out).unwrap();
            assert_eq!(out, want, "{s} {w:?}");
            let mut via = Vec::new();
            wkb::write(&g, dim, &w, &mut via).unwrap();
            assert_eq!(via, want, "{s} {w:?}");
            agree(&out);
            assert!(same(&wkb::read(&out).unwrap(), &g), "{s}");
        }
        // Little-endian EWKB and big-endian ISO read back too.
        for w in [
            WriteOptions::ewkb(Some(3857)),
            WriteOptions::iso().with_byte_order(ByteOrder::Big),
        ] {
            out.clear();
            dec.decode_wkb_into(s, &w, &mut out).unwrap();
            assert!(same(&wkb::read(&out).unwrap(), &g), "{s} {w:?}");
        }
        n += 1;
    }
    assert!(n > 4000);
}

#[test]
fn decode_wkb_refuses_what_decode_refuses() {
    let mut dec = Decoder::new();
    let mut out = vec![7u8];
    for c in vectors("invalid.json") {
        if c["kind"] == "line" {
            continue;
        }
        let s = c["string"].as_str().unwrap();
        dec.set_options(decode_options(&c));
        let want = dec.decode(s).unwrap_err();
        assert_eq!(want.code(), c["code"].as_str().unwrap());
        let got = dec.decode_wkb_into(s, &WriteOptions::iso(), &mut out).unwrap_err();
        assert_eq!(got, want, "{s}");
        assert_eq!(out, [7], "{s}: out is left as it was");
    }
}

#[test]
fn encode_wkb_writes_what_encode_writes() {
    let mut r = Rng(0x5eed_0f3b);
    let mut enc = Encoder::new();
    for i in 0..6000 {
        let dim = gen::dim(&mut r);
        let o = gen::options(&mut r);
        let g = gen::geometry(&mut r, o.precision, dim, 0);
        let d = g.dim().unwrap_or(Dim::Xy);
        let mut b = Vec::new();
        let be = i % 3 == 0;
        old::write(&g, d, be.then_some(i % 2), &mut b);
        agree(&b);
        for favor in [Favor::Default, Favor::Speed, Favor::Size] {
            let o = o.with_favor(favor);
            let want = old_encode(&b, &o);
            let got = enc.encode_wkb(&b, &o).map_err(|e| e.code().to_string());
            assert_eq!(got, want, "{g:?} {o:?}");
        }
    }
}

#[test]
fn every_vector_geometry_through_wkb() {
    let mut enc = Encoder::new();
    for c in vectors("encode.json") {
        if c["kind"] == "line" {
            continue;
        }
        let g = geometry(&c["input"]);
        let o = options(&c["options"]);
        let mut b = Vec::new();
        if wkb::write(&g, g.dim().unwrap_or(Dim::Xy), &WriteOptions::iso(), &mut b).is_err() {
            // Positions of more than one dimension: the vector is refused.
            continue;
        }
        match (enc.encode(&g, &o), enc.encode_wkb(&b, &o)) {
            (Ok(a), Ok(w)) => assert_eq!(a, w, "{}", c["input"]),
            (a, w) => assert_eq!(a.map_err(|e| e.code()), w.map_err(|e| e.code())),
        }
    }
}

/// Damaged WKB: cut, bytes changed, inserted or removed, type numbers and
/// counts swapped for others. The old reader and the new one agree on
/// every one, and so does encoding.
#[test]
fn damaged_wkb_gets_the_old_codes() {
    let mut r = Rng(0xdead_beef);
    let types: [u32; 14] = [
        0,
        1,
        7,
        8,
        17,
        1001,
        2001,
        3001,
        4001,
        0x8000_0002,
        0x4000_0003,
        0x2000_0004,
        0xe000_0007,
        999,
    ];
    let o = Options::default();
    let mut enc = Encoder::new();
    for i in 0..30_000 {
        let dim = gen::dim(&mut r);
        let g = gen::geometry(&mut r, 5, dim, 0);
        let mut b = Vec::new();
        old::write(&g, g.dim().unwrap_or(Dim::Xy), (i % 4 == 0).then_some(4326), &mut b);
        for _ in 0..=r.below(3) {
            if b.is_empty() {
                break;
            }
            let at = r.below(b.len() as u64) as usize;
            match r.below(7) {
                0 => b.truncate(at),
                1 => b[at] = r.next() as u8,
                2 => b.insert(at, r.next() as u8),
                3 => {
                    b.remove(at);
                }
                4 if at + 4 <= b.len() => {
                    let t = r.pick(&types);
                    let bytes = if r.chance(0.5) {
                        t.to_le_bytes()
                    } else {
                        t.to_be_bytes()
                    };
                    b[at..at + 4].copy_from_slice(&bytes);
                }
                5 if at + 4 <= b.len() => {
                    let n = r.pick(&[0u32, 1, 2, 3, 1000, u32::MAX, 0x0100_0000]);
                    b[at..at + 4].copy_from_slice(&n.to_le_bytes());
                }
                _ => b.push(r.next() as u8),
            }
        }
        agree(&b);
        let got = enc.encode_wkb(&b, &o).map_err(|e| e.code().to_string());
        assert_eq!(got, old_encode(&b, &o), "{b:02x?}");
    }
}

#[test]
fn drop_m() {
    let drop = ReadOptions::new().with_drop_m(true);
    // LINESTRING M (1 2 3, 4 5 6) and LINESTRING ZM (1 2 3 4, 5 6 7 8).
    let mut b = vec![1u8];
    b.extend_from_slice(&2002u32.to_le_bytes());
    b.extend_from_slice(&2u32.to_le_bytes());
    for x in [1.0f64, 2.0, 3.0, 4.0, 5.0, 6.0] {
        b.extend_from_slice(&x.to_le_bytes());
    }
    assert_eq!(
        encode_wkb(&b, &Options::default()).unwrap_err().kind(),
        WkbErrorKind::Xym
    );
    let line = Geometry::LineString(Coords::from(vec![[1.0, 2.0], [4.0, 5.0]]));
    let s = encode_wkb_with(&b, &drop, &Options::default()).unwrap();
    assert_eq!(s, encode(&line, &Options::default()).unwrap());
    let zm = Geometry::LineString(Coords::from(vec![[1.0, 2.0, 3.0, 4.0], [5.0, 6.0, 7.0, 8.0]]));
    let mut b = Vec::new();
    wkb::write(&zm, Dim::Xyzm, &WriteOptions::ewkb(Some(4326)), &mut b).unwrap();
    let z = Geometry::LineString(Coords::from(vec![[1.0, 2.0, 3.0], [5.0, 6.0, 7.0]]));
    assert_eq!(wkb::read_with(&b, &drop).unwrap(), z);
    assert_eq!(wkb::read(&b).unwrap(), zm);
    // XYZ and XYZM in one geometry are still different dimensions.
    let mut b = vec![1u8, 7, 0, 0, 0, 2, 0, 0, 0];
    wkb::write(&zm, Dim::Xyzm, &WriteOptions::iso(), &mut b).unwrap();
    b.extend_from_slice(&[1, 0xe9, 3, 0, 0]);
    for x in [1.0f64, 2.0, 3.0] {
        b.extend_from_slice(&x.to_le_bytes());
    }
    assert_eq!(
        wkb::read_with(&b, &drop).unwrap_err().kind(),
        WkbErrorKind::DimensionMismatch
    );
}

#[test]
fn encoder_errors_and_options() {
    // A NaN in a point that isn't all NaN is the encoder's to refuse.
    let mut b = vec![1u8, 1, 0, 0, 0];
    b.extend_from_slice(&1.0f64.to_le_bytes());
    b.extend_from_slice(&f64::NAN.to_le_bytes());
    let e = encode_wkb(&b, &Options::default()).unwrap_err();
    assert_eq!(e.kind(), WkbErrorKind::Encode(Error::InvalidCoordinate));
    assert_eq!(e.code(), "INVALID_COORDINATE");
    // Options are judged before the bytes.
    assert_eq!(
        encode_wkb(&[9], &Options::precision(16)).unwrap_err().kind(),
        WkbErrorKind::Encode(Error::InvalidPrecision)
    );
    // On error the string is left as it was.
    let mut s = String::from("x");
    let e = Encoder::new().encode_wkb_into(&b, &ReadOptions::new(), &Options::default(), &mut s);
    assert!(e.is_err());
    assert_eq!(s, "x");
    // The canonical encoder through WKB.
    let wkb = decode_wkb("TKxjLqBqz8AWAhCAYVzz5RyEHA", &DecodeOptions::new()).unwrap();
    let o = Options::default().with_favor(Favor::Size);
    assert_eq!(encode_wkb(&wkb, &o).unwrap(), "TKxjLqBqz8ABYgECRc8-ULQIUA");
    // decode_wkb takes the decoder's options.
    let strict = DecodeOptions::new().with_required_checksum(true);
    assert_eq!(decode_wkb("DZqSC6hPP", &strict), Err(Error::Checksum));
    let e = decode_wkb_with("DZqSC6hPP", &DecodeOptions::new(), &WriteOptions::ewkb(Some(4326))).unwrap();
    assert_eq!(&e[..9], &[1, 1, 0, 0, 0x20, 0xe6, 0x10, 0, 0]);
}
