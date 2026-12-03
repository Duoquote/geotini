//! GeoPackage geometry blobs (OGC 12-128, section 2.1.3): a header with
//! the magic `GP`, a version, flags, the SRS id and an optional envelope,
//! then the geometry as WKB. The header is here; the WKB is the geotini
//! crate's (`codec::wkb`), the same reader and writer as geotini_encode_wkb
//! and geotini_decode_wkb.

use crate::geo;
use crate::spatialite::UNSUPPORTED_GEOMETRY;
use codec::wkb::{self, WriteOptions};
use codec::{Dim, Geometry};

pub const INVALID_GPKG: &str = "INVALID_GPKG";

/// The bytes of the envelope for each value of the flags' bits 1 to 3.
const ENVELOPE: [usize; 5] = [0, 32, 48, 48, 64];

/// The WKB of a GeoPackage geometry blob. The SRS id, the envelope and
/// the empty flag are skipped; the geometry comes from the WKB alone.
pub fn body(b: &[u8]) -> Result<&[u8], &'static str> {
    if b.len() < 8 || b[0] != b'G' || b[1] != b'P' || b[2] != 0 {
        return Err(INVALID_GPKG);
    }
    let flags = b[3];
    if flags & 0xc0 != 0 {
        return Err(INVALID_GPKG);
    }
    // ExtendedGeoPackageBinary: an extension's own geometry, not WKB.
    if flags & 0x20 != 0 {
        return Err(UNSUPPORTED_GEOMETRY);
    }
    let size = *ENVELOPE.get(((flags >> 1) & 7) as usize).ok_or(INVALID_GPKG)?;
    b.get(8 + size..).ok_or(INVALID_GPKG)
}

/// A [`Geometry`] as a GeoPackage geometry blob with little-endian header
/// values, then little-endian ISO WKB. Like GDAL, a Point gets no envelope,
/// a 2D geometry an XY one and a geometry with Z an XYZ one. An empty
/// geometry gets the empty flag and no envelope.
pub fn write(g: &Geometry, dim: Dim, srs_id: i32, out: &mut Vec<u8>) {
    let d = dim.size();
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    let mut any = false;
    geo::each_position(g, &mut |p| {
        any = true;
        for i in 0..d.min(3) {
            lo[i] = lo[i].min(p[i]);
            hi[i] = hi[i].max(p[i]);
        }
    });
    let envelope = if !any || matches!(g, Geometry::Point(_)) {
        0
    } else if d == 2 {
        1
    } else {
        2
    };
    let flags = 1 | (envelope << 1) | if any { 0 } else { 0x10 };
    out.extend_from_slice(&[b'G', b'P', 0, flags]);
    out.extend_from_slice(&srs_id.to_le_bytes());
    // minx, maxx, miny, maxy, then minz, maxz.
    for i in 0..[0, 2, 3][envelope as usize] {
        out.extend_from_slice(&lo[i].to_le_bytes());
        out.extend_from_slice(&hi[i].to_le_bytes());
    }
    // The decoder gives positions of the header's dimension, which WKB
    // holds whatever their number.
    let _ = wkb::write(g, dim, &WriteOptions::iso(), out);
}

#[cfg(test)]
mod tests {
    use super::*;
    use codec::{Coords, Position};

    #[test]
    fn round_trip() {
        for (g, dim, header) in [
            (Geometry::Point(Some(Position::xy(1.0, 2.0))), Dim::Xy, 8),
            (Geometry::Point(None), Dim::Xy, 8),
            (
                Geometry::LineString(Coords::from(vec![[1.0, 2.0], [3.0, -4.0]])),
                Dim::Xy,
                40,
            ),
            (
                Geometry::LineString(Coords::from(vec![[1.0, 2.0, 5.0, 9.0]])),
                Dim::Xyzm,
                56,
            ),
            (Geometry::GeometryCollection(vec![]), Dim::Xy, 8),
        ] {
            let mut b = Vec::new();
            write(&g, dim, 4326, &mut b);
            assert_eq!(&b[..2], b"GP");
            assert_eq!(wkb::read(body(&b).unwrap()).unwrap(), g);
            let mut w = Vec::new();
            wkb::write(&g, dim, &WriteOptions::iso(), &mut w).unwrap();
            assert_eq!(&b[header..], &w[..]);
        }
        let mut b = Vec::new();
        write(
            &Geometry::LineString(Coords::from(vec![[1.0, 2.0], [3.0, -4.0]])),
            Dim::Xy,
            4326,
            &mut b,
        );
        // flags: little-endian, XY envelope; then minx maxx miny maxy.
        assert_eq!(b[3], 0b0000_0011);
        assert_eq!(f64::from_le_bytes(b[8..16].try_into().unwrap()), 1.0);
        assert_eq!(f64::from_le_bytes(b[16..24].try_into().unwrap()), 3.0);
        assert_eq!(f64::from_le_bytes(b[24..32].try_into().unwrap()), -4.0);
        assert_eq!(f64::from_le_bytes(b[32..40].try_into().unwrap()), 2.0);
    }

    #[test]
    fn refused() {
        assert_eq!(body(b"GP"), Err(INVALID_GPKG));
        assert_eq!(body(b"XP\0\x01\0\0\0\0"), Err(INVALID_GPKG));
        assert_eq!(body(b"GP\0\x0b\0\0\0\0"), Err(INVALID_GPKG));
        assert_eq!(body(b"GP\0\x21\0\0\0\0"), Err(UNSUPPORTED_GEOMETRY));
        assert_eq!(body(b"GP\0\x03\0\0\0\0"), Err(INVALID_GPKG));
        // A header and nothing after it: the WKB reader's to refuse.
        assert_eq!(body(b"GP\0\x01\0\0\0\0"), Ok(&b""[..]));
        assert_eq!(wkb::read(b"").unwrap_err().code(), "INVALID_WKB");
    }
}
