//! Any bytes as WKB: the reader refuses or reads, never panics, and
//! encoding straight from the bytes gives what encoding the geometry it
//! reads gives. What it reads, written again, reads back the same, and the
//! string decodes to WKB that reads back to what the string decodes to.
#![no_main]

use geotini::wkb::{self, ByteOrder, ReadOptions, WriteOptions};
use geotini::{DecodeOptions, Decoder, Dim, Encoder, Options};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let mut enc = Encoder::new();
    let o = Options::default();
    for read in [ReadOptions::new(), ReadOptions::new().with_drop_m(true)] {
        let g = wkb::read_with(data, &read);
        let mut s = String::new();
        let direct = enc.encode_wkb_into(data, &read, &o, &mut s);
        let g = match g {
            Ok(g) => g,
            Err(e) => {
                assert_eq!(direct, Err(e));
                continue;
            }
        };
        match enc.encode(&g, &o) {
            Ok(want) => {
                assert_eq!(direct, Ok(()));
                assert_eq!(s, want);
            }
            Err(e) => {
                assert_eq!(direct.map_err(|e| e.code()), Err(e.code()));
                continue;
            }
        }
        let dim = g.dim().unwrap_or(Dim::Xy);
        for w in [
            WriteOptions::iso(),
            WriteOptions::ewkb(Some(4326)).with_byte_order(ByteOrder::Big),
        ] {
            let mut b = Vec::new();
            wkb::write(&g, dim, &w, &mut b).expect("what was read can be written");
            assert_eq!(wkb::read(&b).map(|x| x == g), Ok(true));
        }
        let mut dec = Decoder::with_options(DecodeOptions::unlimited());
        let back = dec.decode(&s).expect("an encoded string decodes");
        let mut b = Vec::new();
        dec.decode_wkb_into(&s, &WriteOptions::iso(), &mut b)
            .expect("a string that decodes decodes to WKB");
        assert_eq!(wkb::read(&b).map(|x| x == back), Ok(true));
    }
});
