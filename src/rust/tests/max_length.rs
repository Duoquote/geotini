//! max_length counts the UTF-8 bytes of a string (SPEC.md section 14), and
//! comes first of all: a string over it is LIMIT_EXCEEDED whatever it holds,
//! and only then is a character outside base64url BAD_CHARACTER. A valid
//! string is ASCII, one byte a character, so the unit only shows on strings
//! that are refused anyway.

use geotini::*;

#[test]
fn non_ascii_counts_its_utf8_bytes() {
    let cases: [(&str, usize, Error); 6] = [
        ("é", 1, Error::LimitExceeded),
        ("é", 2, Error::BadCharacter),
        ("\u{1F600}", 3, Error::LimitExceeded),
        ("\u{1F600}", 4, Error::BadCharacter),
        ("DZqSC6hPPé", 10, Error::LimitExceeded),
        ("DZqSC6hPPé", 11, Error::BadCharacter),
    ];
    for (s, max, want) in cases {
        let o = DecodeOptions::new().with_max_length(Some(max));
        let mut d = Decoder::with_options(o);
        let got = [
            ("decode", d.decode(s).err()),
            ("decode_line_into", d.decode_line_into(s, &mut Vec::new()).err()),
            ("canonical", d.canonical(s, None).err()),
            (
                "canonical at a target",
                d.canonical(s, Some(&Options::precision(6))).err(),
            ),
            ("to_bytes_into", d.to_bytes_into(s, &mut Vec::new()).err()),
            ("peek", d.peek(s).err()),
            (
                "decode_wkb_into",
                d.decode_wkb_into(s, &wkb::WriteOptions::iso(), &mut Vec::new()).err(),
            ),
            ("to_bytes", to_bytes(s, &o).err()),
            ("decode_wkb", decode_wkb(s, &o).err()),
        ];
        for (name, e) in got {
            assert_eq!(e, Some(want), "{name} of {s:?} at max_length {max}");
        }
    }
}
