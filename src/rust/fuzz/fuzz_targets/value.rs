//! Any bytes as a binary value (SPEC.md section 23): the decoder refuses or
//! decodes, never panics and never answers BAD_CHARACTER. A value that
//! decodes turns into a string that decodes to the same geometry and turns
//! back into the same bytes; its canonical value is the value of its
//! string's canonical string; and the encoders write for it the bytes of
//! the string they write. A value that's refused is refused with the same
//! code by from_value, canonical_value and decode_wkb_value.
#![no_main]

use geotini::wkb::WriteOptions;
use geotini::{Decoder, Encoder, Error, RaggedArray};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let mut dec = Decoder::new();
    let mut flat = Vec::new();
    let line = dec.decode_line_value_into(data, &mut flat);
    let info = dec.peek_value(data);
    let mut s = String::new();
    let from = dec.from_value_into(data, &mut s);
    let canon = dec.canonical_value(data, None);
    let wkb = dec.decode_wkb_value_into(data, &WriteOptions::iso(), &mut Vec::new());
    match dec.decode_value(data) {
        Ok(g) => {
            let info = info.expect("a value that decodes has a header");
            if let Ok((n, dim)) = line {
                assert_eq!(flat.len(), n * dim.size());
            }
            from.expect("a value that decodes has a string");
            wkb.expect("a value that decodes has WKB");
            assert_eq!(dec.decode(&s).as_ref(), Ok(&g), "{s}");
            let mut back = Vec::new();
            dec.to_value_into(&s, &mut back).expect("the string of a value has a value");
            assert_eq!(back, data, "{s}");
            // The canonical value is the value of the canonical string.
            let c = canon.expect("a valid value has a canonical value");
            let cs = dec.canonical(&s, None).expect("a valid string has a canonical string");
            let mut cb = Vec::new();
            dec.to_value_into(&cs, &mut cb).unwrap();
            assert_eq!(c, cb, "{s} -> {cs}");
            assert_eq!(dec.canonical_value(&c, None).as_ref(), Ok(&c));
            // Every encoder writes the bits it writes for the string.
            let mut enc = Encoder::new();
            for favor in [geotini::Favor::Default, geotini::Favor::Size, geotini::Favor::Speed] {
                let o = info.options().with_favor(favor);
                let b = enc.encode_value(&g, &o).expect("decoded values encode");
                let t = enc.encode(&g, &o).unwrap();
                let mut tb = Vec::new();
                dec.to_value_into(&t, &mut tb).unwrap();
                assert_eq!(b, tb, "{t}");
                assert!(dec.decode_value(&b).as_ref() == Ok(&g), "{t}");
            }
            if let Ok(mut arr) = RaggedArray::new(info.geometry_type, info.dim) {
                dec.decode_ragged_value_push(data, &mut arr).expect("same type and dimension");
                assert_eq!(arr.len(), 1);
            }
        }
        Err(e) => {
            assert!(e.is_decode_error() && e != Error::BadCharacter, "{e:?}");
            assert!(line.is_err() || e == Error::WrongType);
            assert_eq!(from.err(), Some(e));
            assert_eq!(canon.err(), Some(e));
            assert_eq!(wkb.err(), Some(e));
        }
    }
});
