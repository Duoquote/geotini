//! `decode_line_into` appends to a buffer that may already hold lines of
//! another dimension. Z and M must land at the new line's own offset, not at
//! a position index computed from the buffer's length.

use geotini::Decoder;

const STRINGS: [&str; 3] = [
    "JXZpTg6hHgAHKcQHEFAANS8",               // 2D, 3 positions
    "4sQNOQF9-ApY7QCpYAMwAAABABjo0Al__xQ",   // with Z, 20 positions
    "4qYUKUs0pwdQjwG3cIMqn4gABgBAIwAY3_z_4", // with Z and M, 12 positions
];

fn alone(s: &str) -> Vec<f64> {
    let mut out = Vec::new();
    Decoder::new().decode_line_into(s, &mut out).unwrap();
    out
}

#[test]
fn mixed_dimensions_in_one_buffer() {
    // Every order, and an odd number of values in front.
    for order in [[0, 1, 2], [1, 0, 2], [2, 1, 0], [0, 2, 1], [1, 2, 0], [2, 0, 1]] {
        for prefix in [0usize, 1, 3] {
            let mut d = Decoder::new();
            let mut out = vec![7.0; prefix];
            for &i in &order {
                let start = out.len();
                d.decode_line_into(STRINGS[i], &mut out).unwrap();
                assert_eq!(
                    out[start..],
                    alone(STRINGS[i])[..],
                    "string {i} after {order:?}, prefix {prefix}"
                );
            }
            assert!(out[..prefix].iter().all(|&x| x == 7.0));
        }
    }
}
