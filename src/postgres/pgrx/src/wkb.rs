//! WKB in and out, without PostGIS. Reads ISO WKB and PostGIS EWKB in
//! either byte order; writes big-endian (XDR) EWKB, the same bytes the
//! PL/pgSQL implementation writes.

use codec::{Coords, Dim, Geometry, Position};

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
        Coords::from_flat(
            if n == 0 {
                Dim::Xy
            } else {
                Dim::from_size(d).unwrap()
            },
            v,
        )
        .map_err(|_| INVALID_WKB)
    }
    fn rings(&mut self, d: usize) -> Result<Vec<Coords>, &'static str> {
        let n = self.count(4)?;
        (0..n).map(|_| self.seq(d)).collect()
    }
    /// A Point's values, or `None` for PostGIS's empty point, all NaN.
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
                let dim = if n == 0 {
                    Dim::Xy
                } else {
                    Dim::from_size(pd).unwrap()
                };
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

/// WKB or EWKB to a [`Geometry`]. The SRID, if any, is skipped.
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

/// A [`Geometry`] as big-endian EWKB with `dim` values per position, and
/// the SRID when it's above 0. An empty Point is all NaN, as in PostGIS.
pub fn write(g: &Geometry, dim: Dim, srid: i32, out: &mut Vec<u8>) {
    let d = dim.size();
    let flags = match dim {
        Dim::Xy => 0,
        Dim::Xyz => EWKB_Z,
        Dim::Xyzm => EWKB_Z | EWKB_M,
    };
    write_geom(g, d, flags, srid, out);
}

fn put_u32(v: usize, out: &mut Vec<u8>) {
    out.extend_from_slice(&(v as u32).to_be_bytes());
}

fn header(t: u32, flags: u32, srid: i32, out: &mut Vec<u8>) {
    out.push(0);
    if srid > 0 {
        out.extend_from_slice(&(t | flags | EWKB_SRID).to_be_bytes());
        out.extend_from_slice(&srid.to_be_bytes());
    } else {
        out.extend_from_slice(&(t | flags).to_be_bytes());
    }
}

fn values(v: &[f64], out: &mut Vec<u8>) {
    for x in v {
        out.extend_from_slice(&x.to_be_bytes());
    }
}

fn seq(c: &Coords, out: &mut Vec<u8>) {
    put_u32(c.len(), out);
    values(c.as_flat(), out);
}

fn rings(v: &[Coords], out: &mut Vec<u8>) {
    put_u32(v.len(), out);
    for c in v {
        seq(c, out);
    }
}

fn write_geom(g: &Geometry, d: usize, flags: u32, srid: i32, out: &mut Vec<u8>) {
    match g {
        Geometry::Point(p) => {
            header(1, flags, srid, out);
            match p {
                Some(p) => values(p.as_slice(), out),
                None => values(&[f64::NAN; 4][..d], out),
            }
        }
        Geometry::LineString(c) => {
            header(2, flags, srid, out);
            seq(c, out);
        }
        Geometry::Polygon(v) => {
            header(3, flags, srid, out);
            rings(v, out);
        }
        Geometry::MultiPoint(c) => {
            header(4, flags, srid, out);
            put_u32(c.len(), out);
            for p in c.iter() {
                header(1, flags, 0, out);
                values(p, out);
            }
        }
        Geometry::MultiLineString(v) => {
            header(5, flags, srid, out);
            put_u32(v.len(), out);
            for c in v {
                header(2, flags, 0, out);
                seq(c, out);
            }
        }
        Geometry::MultiPolygon(v) => {
            header(6, flags, srid, out);
            put_u32(v.len(), out);
            for p in v {
                header(3, flags, 0, out);
                rings(p, out);
            }
        }
        Geometry::GeometryCollection(v) => {
            header(7, flags, srid, out);
            put_u32(v.len(), out);
            for m in v {
                write_geom(m, d, flags, 0, out);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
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
        write(&g, Dim::Xyz, 4326, &mut b);
        assert_eq!(read(&b).unwrap(), g);
    }

    #[test]
    fn little_endian_iso() {
        // POINT Z (1 2 3) as little-endian ISO WKB.
        let mut b = vec![1u8];
        b.extend_from_slice(&1001u32.to_le_bytes());
        for x in [1.0f64, 2.0, 3.0] {
            b.extend_from_slice(&x.to_le_bytes());
        }
        assert_eq!(
            read(&b).unwrap(),
            Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0)))
        );
        b.push(0);
        assert_eq!(read(&b), Err(INVALID_WKB));
    }

    #[test]
    fn refused() {
        // CIRCULARSTRING
        let mut b = vec![0u8];
        b.extend_from_slice(&8u32.to_be_bytes());
        assert_eq!(read(&b), Err(UNSUPPORTED_GEOMETRY));
        // a LineString claiming more points than there are bytes
        let mut b = vec![0u8];
        b.extend_from_slice(&2u32.to_be_bytes());
        b.extend_from_slice(&u32::MAX.to_be_bytes());
        assert_eq!(read(&b), Err(INVALID_WKB));
    }
}
