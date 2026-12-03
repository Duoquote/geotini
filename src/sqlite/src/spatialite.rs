//! SpatiaLite's own geometry blobs, the ones its geometry columns hold.
//!
//! A blob is 0x00, the byte order (0x01 little-endian, 0x00 big), the SRID,
//! the MBR as four doubles, 0x7C, the class (1 to 7, plus 1000 for Z, 2000
//! for M, 3000 for ZM), the body, and 0xFE. A body is WKB's without the
//! byte order and type in front of each part; the parts of a multi-geometry
//! or collection each start with 0x69 and their class instead. SpatiaLite
//! 4.3 added the TinyPoint, 0x00, 0x80 or 0x81, the SRID, a type byte (1 to
//! 4 for XY, XYZ, XYM, XYZM), the values and 0xFE.
//!
//! SpatiaLite has no empty geometries and no collections inside
//! collections, so those are UNSUPPORTED_GEOMETRY on the way out, like
//! XYM and the compressed classes (1000000 and up) on the way in.

use crate::geo;
use codec::{Coords, Dim, Geometry, Position};

pub const INVALID_SPATIALITE: &str = "INVALID_SPATIALITE";
/// What the target can't hold, the code the WKB reader also gives.
pub const UNSUPPORTED_GEOMETRY: &str = "UNSUPPORTED_GEOMETRY";

const ENTITY: u8 = 0x69;
const MBR_END: u8 = 0x7c;
const END: u8 = 0xfe;

struct Reader<'a> {
    b: &'a [u8],
    p: usize,
    le: bool,
}

impl Reader<'_> {
    fn take<const N: usize>(&mut self) -> Result<[u8; N], &'static str> {
        let s = self.b.get(self.p..self.p + N).ok_or(INVALID_SPATIALITE)?;
        self.p += N;
        Ok(s.try_into().unwrap())
    }
    fn byte(&mut self) -> Result<u8, &'static str> {
        Ok(self.take::<1>()?[0])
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
    /// A count of items of at least `each` bytes, checked against what's
    /// left before anything is allocated.
    fn count(&mut self, each: usize) -> Result<usize, &'static str> {
        let n = self.u32()? as usize;
        if n.saturating_mul(each) > self.b.len() - self.p {
            return Err(INVALID_SPATIALITE);
        }
        Ok(n)
    }
    fn values(&mut self, n: usize, d: usize) -> Result<Coords, &'static str> {
        let mut v = Vec::with_capacity(n * d);
        for _ in 0..n * d {
            v.push(self.f64()?);
        }
        Coords::from_flat(if n == 0 { Dim::Xy } else { Dim::from_size(d).unwrap() }, v).map_err(|_| INVALID_SPATIALITE)
    }
    fn seq(&mut self, d: usize) -> Result<Coords, &'static str> {
        let n = self.count(8 * d)?;
        self.values(n, d)
    }
    fn rings(&mut self, d: usize) -> Result<Vec<Coords>, &'static str> {
        let n = self.count(4)?;
        (0..n).map(|_| self.seq(d)).collect()
    }
    fn point(&mut self, d: usize) -> Result<Position, &'static str> {
        let c = self.values(1, d)?;
        Position::from_slice(c.as_flat()).ok_or(INVALID_SPATIALITE)
    }
    /// An elementary class (1, 2 or 3) and its values per position.
    fn entity(&mut self, want: Option<u32>, d: usize) -> Result<Geometry, &'static str> {
        if self.byte()? != ENTITY {
            return Err(INVALID_SPATIALITE);
        }
        let (t, ed) = class(self.u32()?)?;
        if ed != d || want.is_some_and(|w| w != t) {
            return Err(INVALID_SPATIALITE);
        }
        self.body(t, d, false)
    }
    fn body(&mut self, t: u32, d: usize, top: bool) -> Result<Geometry, &'static str> {
        Ok(match t {
            1 => Geometry::Point(Some(self.point(d)?)),
            2 => Geometry::LineString(self.seq(d)?),
            3 => Geometry::Polygon(self.rings(d)?),
            4..=7 if top => {
                let n = self.count(5)?;
                let want = if t == 7 { None } else { Some(t - 3) };
                let parts = (0..n).map(|_| self.entity(want, d)).collect::<Result<Vec<_>, _>>()?;
                match t {
                    4 => {
                        let mut flat = Vec::with_capacity(n * d);
                        for p in &parts {
                            if let Geometry::Point(Some(p)) = p {
                                flat.extend_from_slice(p.as_slice());
                            }
                        }
                        let dim = if n == 0 { Dim::Xy } else { Dim::from_size(d).unwrap() };
                        Geometry::MultiPoint(Coords::from_flat(dim, flat).map_err(|_| INVALID_SPATIALITE)?)
                    }
                    5 => Geometry::MultiLineString(
                        parts
                            .into_iter()
                            .map(|p| match p {
                                Geometry::LineString(c) => c,
                                _ => unreachable!(),
                            })
                            .collect(),
                    ),
                    6 => Geometry::MultiPolygon(
                        parts
                            .into_iter()
                            .map(|p| match p {
                                Geometry::Polygon(r) => r,
                                _ => unreachable!(),
                            })
                            .collect(),
                    ),
                    _ => Geometry::GeometryCollection(parts),
                }
            }
            _ => return Err(INVALID_SPATIALITE),
        })
    }
}

/// A class's base type (1 to 7) and its values per position.
fn class(c: u32) -> Result<(u32, usize), &'static str> {
    if c >= 1_000_000 {
        // Compressed lines and polygons: float deltas, not the doubles.
        return Err(UNSUPPORTED_GEOMETRY);
    }
    let t = c % 1000;
    if !(1..=7).contains(&t) {
        return Err(INVALID_SPATIALITE);
    }
    match c / 1000 {
        0 => Ok((t, 2)),
        1 => Ok((t, 3)),
        2 => Err(UNSUPPORTED_GEOMETRY),
        3 => Ok((t, 4)),
        _ => Err(INVALID_SPATIALITE),
    }
}

/// A SpatiaLite blob, or TinyPoint, to a [`Geometry`]. The SRID and MBR are
/// skipped.
pub fn read(b: &[u8]) -> Result<Geometry, &'static str> {
    if b.len() < 2 || b[0] != 0 || b.last() != Some(&END) {
        return Err(INVALID_SPATIALITE);
    }
    let mut r = Reader {
        b: &b[..b.len() - 1],
        p: 2,
        le: false,
    };
    let g = match b[1] {
        0 | 1 => {
            r.le = b[1] == 1;
            r.take::<36>()?;
            if r.byte()? != MBR_END {
                return Err(INVALID_SPATIALITE);
            }
            let (t, d) = class(r.u32()?)?;
            r.body(t, d, true)?
        }
        0x80 | 0x81 => {
            r.le = b[1] == 0x81;
            r.take::<4>()?;
            let d = match r.byte()? {
                1 => 2,
                2 => 3,
                3 => return Err(UNSUPPORTED_GEOMETRY),
                4 => 4,
                _ => return Err(INVALID_SPATIALITE),
            };
            Geometry::Point(Some(r.point(d)?))
        }
        _ => return Err(INVALID_SPATIALITE),
    };
    if r.p != r.b.len() {
        return Err(INVALID_SPATIALITE);
    }
    Ok(g)
}

/// A [`Geometry`] as a little-endian SpatiaLite blob with `srid`.
pub fn write(g: &Geometry, dim: Dim, srid: i32, out: &mut Vec<u8>) -> Result<(), &'static str> {
    let d = dim.size();
    let add = match dim {
        Dim::Xy => 0,
        Dim::Xyz => 1000,
        Dim::Xyzm => 3000,
    };
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    geo::each_position(g, &mut |p| {
        for i in 0..2 {
            lo[i] = lo[i].min(p[i]);
            hi[i] = hi[i].max(p[i]);
        }
    });
    if lo[0] > hi[0] {
        return Err(UNSUPPORTED_GEOMETRY);
    }
    out.extend_from_slice(&[0, 1]);
    out.extend_from_slice(&srid.to_le_bytes());
    for x in [lo[0], lo[1], hi[0], hi[1]] {
        out.extend_from_slice(&x.to_le_bytes());
    }
    out.push(MBR_END);
    let t = match g {
        Geometry::Point(_) => 1,
        Geometry::LineString(_) => 2,
        Geometry::Polygon(_) => 3,
        Geometry::MultiPoint(_) => 4,
        Geometry::MultiLineString(_) => 5,
        Geometry::MultiPolygon(_) => 6,
        Geometry::GeometryCollection(_) => 7,
    };
    u32_out(t + add, out);
    match g {
        Geometry::MultiPoint(c) => {
            u32_out(c.len() as u32, out);
            for p in c.iter() {
                out.push(ENTITY);
                u32_out(1 + add, out);
                values(p, out);
            }
        }
        Geometry::MultiLineString(v) => {
            u32_out(v.len() as u32, out);
            for c in v {
                if c.is_empty() {
                    return Err(UNSUPPORTED_GEOMETRY);
                }
                out.push(ENTITY);
                u32_out(2 + add, out);
                seq(c, out);
            }
        }
        Geometry::MultiPolygon(v) => {
            u32_out(v.len() as u32, out);
            for r in v {
                out.push(ENTITY);
                u32_out(3 + add, out);
                rings(r, d, out)?;
            }
        }
        Geometry::GeometryCollection(v) => {
            u32_out(v.len() as u32, out);
            for m in v {
                out.push(ENTITY);
                match m {
                    Geometry::Point(Some(p)) => {
                        u32_out(1 + add, out);
                        values(p.as_slice(), out);
                    }
                    Geometry::LineString(c) if !c.is_empty() => {
                        u32_out(2 + add, out);
                        seq(c, out);
                    }
                    Geometry::Polygon(r) => {
                        u32_out(3 + add, out);
                        rings(r, d, out)?;
                    }
                    _ => return Err(UNSUPPORTED_GEOMETRY),
                }
            }
        }
        _ => simple(g, d, out)?,
    }
    out.push(END);
    Ok(())
}

fn simple(g: &Geometry, d: usize, out: &mut Vec<u8>) -> Result<(), &'static str> {
    match g {
        Geometry::Point(Some(p)) => values(p.as_slice(), out),
        Geometry::LineString(c) => seq(c, out),
        Geometry::Polygon(r) => rings(r, d, out)?,
        _ => return Err(UNSUPPORTED_GEOMETRY),
    }
    Ok(())
}

fn u32_out(v: u32, out: &mut Vec<u8>) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn values(v: &[f64], out: &mut Vec<u8>) {
    for x in v {
        out.extend_from_slice(&x.to_le_bytes());
    }
}

fn seq(c: &Coords, out: &mut Vec<u8>) {
    u32_out(c.len() as u32, out);
    values(c.as_flat(), out);
}

/// A polygon's rings. A polygon without rings, or with an empty one, is an
/// empty geometry SpatiaLite can't hold.
fn rings(r: &[Coords], _d: usize, out: &mut Vec<u8>) -> Result<(), &'static str> {
    if r.is_empty() || r.iter().any(Coords::is_empty) {
        return Err(UNSUPPORTED_GEOMETRY);
    }
    u32_out(r.len() as u32, out);
    for c in r {
        seq(c, out);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let line = Coords::from(vec![[1.0, 2.0, 3.0], [4.0, -5.0, 6.0]]);
        let ring = Coords::from(vec![[0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [0.0, 1.0, 1.0], [0.0, 0.0, 1.0]]);
        for g in [
            Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))),
            Geometry::LineString(line.clone()),
            Geometry::Polygon(vec![ring.clone()]),
            Geometry::MultiPoint(line.clone()),
            Geometry::MultiLineString(vec![line.clone(), line.clone()]),
            Geometry::MultiPolygon(vec![vec![ring.clone()], vec![ring.clone(), ring.clone()]]),
            Geometry::GeometryCollection(vec![
                Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))),
                Geometry::LineString(line.clone()),
                Geometry::Polygon(vec![ring.clone()]),
            ]),
        ] {
            let mut b = Vec::new();
            write(&g, Dim::Xyz, 4326, &mut b).unwrap();
            assert_eq!(read(&b).unwrap(), g);
            assert_eq!(u32::from_le_bytes(b[2..6].try_into().unwrap()), 4326);
        }
    }

    #[test]
    fn refused() {
        let mut b = Vec::new();
        assert_eq!(
            write(&Geometry::Point(None), Dim::Xy, 0, &mut b),
            Err(UNSUPPORTED_GEOMETRY)
        );
        let nested = Geometry::GeometryCollection(vec![Geometry::GeometryCollection(vec![Geometry::Point(Some(
            Position::xy(1.0, 2.0),
        ))])]);
        assert_eq!(write(&nested, Dim::Xy, 0, &mut b), Err(UNSUPPORTED_GEOMETRY));
        assert_eq!(read(&[0, 1, 0xfe]), Err(INVALID_SPATIALITE));
        assert_eq!(read(b"GP"), Err(INVALID_SPATIALITE));
    }

    #[test]
    fn tiny_point() {
        let mut b = vec![0u8, 0x81];
        b.extend_from_slice(&4326i32.to_le_bytes());
        b.push(2);
        for x in [1.0f64, 2.0, 3.0] {
            b.extend_from_slice(&x.to_le_bytes());
        }
        b.push(0xfe);
        assert_eq!(read(&b).unwrap(), Geometry::Point(Some(Position::xyz(1.0, 2.0, 3.0))));
    }
}
