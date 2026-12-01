//! Prints what each string decodes to, its header, and the string the
//! default encoder writes for that geometry at the same precisions.
//!
//!     cargo run --example inspect -- 43xoQ DZqSC6hPP

fn main() {
    let mut dec = geotini::Decoder::new();
    for s in std::env::args().skip(1) {
        println!("{s}");
        match (dec.peek(&s), dec.decode(&s)) {
            (Ok(info), Ok(g)) => {
                println!("  {info:?}\n  {g:?}");
                println!("  encodes as {:?}", geotini::encode(&g, &info.options()));
            }
            (info, g) => println!("  {info:?}\n  {g:?}"),
        }
    }
}
