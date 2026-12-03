//! base64url without padding, and CRC-32C.

use crate::tables::ALPHABET;
use crate::Error;

const BAD: u8 = 0xff;

/// Character to its 6-bit value, `BAD` for anything else.
pub(crate) const DECODE: [u8; 256] = {
    let mut t = [BAD; 256];
    let mut i = 0;
    while i < 64 {
        t[ALPHABET[i] as usize] = i as u8;
        i += 1;
    }
    t
};

/// Bytes past the data that the bit reader may load without a bounds miss.
pub(crate) const SLACK: usize = 16;

/// Decodes `s` into `out` as big-endian bits, 6 per character, followed by
/// `SLACK` zero bytes. Refuses any character outside the alphabet.
pub(crate) fn decode_bits(s: &[u8], out: &mut Vec<u8>) -> Result<(), Error> {
    // Whole groups of 4 characters become 3 bytes; the rest, padded with
    // zero bits, another 3; then the slack. Sized once and filled in place.
    let groups = s.len().div_ceil(4);
    out.clear();
    out.resize(groups * 3 + SLACK, 0);
    let mut bad = 0u8;
    let full = s.chunks_exact(4);
    let rest = full.remainder();
    let mut outs = out.chunks_exact_mut(3);
    for (c, o) in full.zip(&mut outs) {
        let (a, b, d, e) = (
            DECODE[c[0] as usize],
            DECODE[c[1] as usize],
            DECODE[c[2] as usize],
            DECODE[c[3] as usize],
        );
        bad |= a | b | d | e;
        let v = (a as u32) << 18 | (b as u32) << 12 | (d as u32) << 6 | e as u32;
        o.copy_from_slice(&[(v >> 16) as u8, (v >> 8) as u8, v as u8]);
    }
    if let Some(o) = outs.next().filter(|_| !rest.is_empty()) {
        let mut v = 0u32;
        for (i, &ch) in rest.iter().enumerate() {
            let x = DECODE[ch as usize];
            bad |= x;
            v |= (x as u32) << (18 - 6 * i);
        }
        o.copy_from_slice(&[(v >> 16) as u8, (v >> 8) as u8, v as u8]);
    }
    // A bad character has all bits set, so any of them sets bit 7, which no
    // valid value has.
    if bad & 0x80 != 0 {
        return Err(Error::BadCharacter);
    }
    Ok(())
}

const CRC_TABLE: [u32; 256] = {
    let mut t = [0u32; 256];
    let mut i = 0;
    while i < 256 {
        let mut c = i as u32;
        let mut b = 0;
        while b < 8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0x82f6_3b78 } else { c >> 1 };
            b += 1;
        }
        t[i] = c;
        i += 1;
    }
    t
};

/// CRC-32C (Castagnoli) of `bytes`.
pub(crate) fn crc32c(bytes: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &b in bytes {
        crc = CRC_TABLE[((crc ^ b as u32) & 0xff) as usize] ^ (crc >> 8);
    }
    !crc
}

/// Appends the check of everything in `out` from `start` (SPEC.md section
/// 12): for `check` 1 the 12 high bits of the CRC-32C in 2 characters, for
/// 2 all 32 bits and 4 zero bits in 6. Nothing for 0.
pub(crate) fn push_check(out: &mut String, start: usize, check: u32) {
    if check == 0 {
        return;
    }
    let c = crc32c(&out.as_bytes()[start..]);
    let chars = [c >> 26, c >> 20, c >> 14, c >> 8, c >> 2, c << 4];
    let n = if check == 1 { 2 } else { 6 };
    for v in &chars[..n] {
        out.push(ALPHABET[(v & 63) as usize] as char);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_check_value() {
        assert_eq!(crc32c(b"123456789"), 0xE306_9283);
    }

    #[test]
    fn decodes_partial_groups() {
        let mut out = Vec::new();
        decode_bits(b"QUJD", &mut out).unwrap();
        assert_eq!(&out[..3], b"ABC");
        decode_bits(b"QUJDRA", &mut out).unwrap();
        assert_eq!(&out[..4], b"ABCD");
        assert_eq!(decode_bits(b"QU+D", &mut out), Err(Error::BadCharacter));
        assert_eq!(decode_bits(b"QUJD=", &mut out), Err(Error::BadCharacter));
        assert_eq!(decode_bits("QUJDő".as_bytes(), &mut out), Err(Error::BadCharacter));
    }
}
