//! Any bytes: the decoder refuses or decodes, never panics, and what it
//! decodes encodes again, at the string's precisions, to the same numbers.
//! The canonical string decodes to the same geometry and is its own
//! canonical string.
#![no_main]

use geotini::{Decoder, Encoder, Error, RaggedArray};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let Ok(s) = std::str::from_utf8(data) else {
        // Not UTF-8: the replacement characters are outside the alphabet.
        let s = String::from_utf8_lossy(data);
        assert_eq!(Decoder::new().decode(&s).err(), Some(Error::BadCharacter));
        return;
    };
    let mut dec = Decoder::new();
    let mut flat = Vec::new();
    let line = dec.decode_line_into(s, &mut flat);
    let info = dec.peek(s);
    match dec.decode(s) {
        Ok(g) => {
            let info = info.expect("a string that decodes has a header");
            if let Ok((n, dim)) = line {
                assert_eq!(flat.len(), n * dim.size());
            }
            let s2 = Encoder::new().encode(&g, &info.options()).expect("decoded values encode");
            let g2 = dec.decode(&s2).expect("an encoded string decodes");
            assert!(g == g2, "{s} -> {s2}");
            let c = dec.canonical(s, None).expect("a valid string has a canonical string");
            assert_eq!(dec.decode(&c).as_ref(), Ok(&g), "{s} -> {c}");
            assert_eq!(dec.canonical(&c, None).as_deref(), Ok(c.as_str()), "{s} -> {c}");
            if let Ok(mut arr) = RaggedArray::new(info.geometry_type, info.dim) {
                dec.decode_ragged_push(s, &mut arr).expect("same type and dimension");
                assert_eq!(arr.len(), 1);
            }
        }
        Err(e) => {
            assert!(e.is_decode_error());
            assert!(line.is_err() || e == Error::WrongType);
        }
    }
});
