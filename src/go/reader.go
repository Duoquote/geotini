package geotini

import (
	"encoding/binary"
	"math/bits"
)

// reader reads the bits of a decoded string, most significant first.
//
// Every read checks the end first, so pos never passes end, and a read that
// would go past it refuses with TRUNCATED. That gives the error order of
// SPEC.md section 14 without reading one bit at a time: a decoder that did
// would run out of input at the same place. buf holds at least 16 zero
// bytes past end, and every bit at or after end is zero, so peek can always
// read 8 bytes and a run of zeros never finds a one bit past the end.
type reader struct {
	buf []byte
	pos int
	end int
}

// peek returns the 64 bits at pos. The top 57 are always real bits of buf.
func (r *reader) peek() uint64 {
	return binary.BigEndian.Uint64(r.buf[r.pos>>3:]) << uint(r.pos&7)
}

// read returns the next n bits, n from 0 to 56.
func (r *reader) read(n int) (uint64, Code) {
	if r.pos+n > r.end {
		return 0, CodeTruncated
	}
	v := r.peek() >> uint(64-n)
	r.pos += n
	return v, 0
}

func (r *reader) bit() (uint64, Code) {
	if r.pos >= r.end {
		return 0, CodeTruncated
	}
	v := r.peek() >> 63
	r.pos++
	return v, 0
}

// unary reads zero bits up to a one bit and returns how many zeros there
// were. Reaching limit zeros (at most 57) refuses with OUT_OF_RANGE.
func (r *reader) unary(limit int) (int, Code) {
	z := bits.LeadingZeros64(r.peek())
	if z >= limit {
		if r.pos+limit > r.end {
			return 0, CodeTruncated
		}
		return 0, CodeOutOfRange
	}
	if r.pos+z+1 > r.end {
		return 0, CodeTruncated
	}
	r.pos += z + 1
	return z, 0
}

// count reads an Exp-Golomb count of order 3 (SPEC.md section 5).
func (r *reader) count() (int, Code) {
	w := r.peek()
	z := bits.LeadingZeros64(w)
	if z >= 24 {
		if r.pos+24 > r.end {
			return 0, CodeTruncated
		}
		return 0, CodeCountTooLarge
	}
	n := 2*z + 4
	if r.pos+n > r.end {
		return 0, CodeTruncated
	}
	r.pos += n
	return int(w>>uint(64-n)) - 8, 0
}

// bounded reads a container count and applies the bounds rule (SPEC.md
// section 15): every part takes at least 4 bits, so a count the bits left
// can't hold is a string cut short.
func (r *reader) bounded() (int, Code) {
	n, c := r.count()
	if c != 0 {
		return 0, c
	}
	if int64(n)*4 > int64(r.end-r.pos) {
		return 0, CodeTruncated
	}
	return n, 0
}

// param reads a Rice parameter (SPEC.md section 8.1). The long form's codes
// kMax+1 and kMax+2 are the parameters -1 and -2.
func (r *reader) param(prev, width, kMax, minT int) (int, Code) {
	w := r.peek()
	z := bits.LeadingZeros64(w)
	if z < 8 {
		if r.pos+z+1 > r.end {
			return 0, CodeTruncated
		}
		r.pos += z + 1
		k := prev + (z>>1 ^ -(z & 1))
		if k < minT || k > kMax {
			return 0, CodeOutOfRange
		}
		return k, 0
	}
	if r.pos+8+width > r.end {
		return 0, CodeTruncated
	}
	r.pos += 8 + width
	k := int(w << 8 >> uint(64-width))
	if k > kMax+2 {
		return 0, CodeOutOfRange
	}
	if k > kMax {
		k = kMax - k
	}
	if d := k - prev; d < 0 && -2*d-1 < 8 || d >= 0 && 2*d < 8 {
		return 0, CodeNonCanonical
	}
	if k < minT {
		return 0, CodeOutOfRange
	}
	return k, 0
}

// mode reads a predictor mode (SPEC.md section 9).
func (r *reader) mode() (int, Code) {
	w := r.peek()
	var m, n int
	switch {
	case w>>63 == 0:
		m, n = int(w>>62&1), 2
	case w>>62&1 == 0:
		m, n = 2, 2
	case w>>61&1 == 0:
		m, n = 3, 3
	default:
		m, n = 4+int(w>>60&1), 4
	}
	if r.pos+n > r.end {
		return 0, CodeTruncated
	}
	r.pos += n
	return m, 0
}

// sized reads a 6-bit length and that many bits (SPEC.md section 10).
func (r *reader) sized() (uint64, Code) {
	n, c := r.read(6)
	if c != 0 {
		return 0, c
	}
	if n > 53 {
		return 0, CodeOutOfRange
	}
	z, c := r.read(int(n))
	if c != 0 {
		return 0, c
	}
	if n > 0 && z < 1<<(n-1) {
		return 0, CodeNonCanonical
	}
	return z, 0
}

// quotient finishes a Rice-T6 value of class c (SPEC.md section 8.4).
func (r *reader) quotient(c, k, maxBits int) (uint64, Code) {
	q := uint64(c)
	if c >= 6 {
		n := c - 4
		if n+k >= maxBits {
			return 0, CodeOutOfRange
		}
		e, code := r.read(n)
		if code != 0 {
			return 0, code
		}
		q = 1<<uint(n) + e + 2
	}
	if q >= 1<<uint(maxBits-k) {
		return 0, CodeOutOfRange
	}
	return q, 0
}

// pair reads a Rice-T6 pair with parameters k1 and k2. The common case,
// both classes below 6 and everything within the next 57 bits, takes one
// peek.
func (r *reader) pair(k1, k2, maxBits int) (uint64, uint64, Code) {
	if k1 <= maxBits-3 && k2 <= maxBits-3 {
		w := r.peek()
		c1 := bits.LeadingZeros64(w)
		if c1 < 6 {
			w <<= uint(c1+1) & 63
			c2 := bits.LeadingZeros64(w)
			if c2 < 6 {
				n := c1 + c2 + 2 + k1 + k2
				if n <= 57 && r.pos+n <= r.end {
					w <<= uint(c2+1) & 63
					z1 := uint64(c1)<<(uint(k1)&63) | (w>>1)>>(uint(63-k1)&63)
					w <<= uint(k1) & 63
					z2 := uint64(c2)<<(uint(k2)&63) | (w>>1)>>(uint(63-k2)&63)
					r.pos += n
					return z1, z2, 0
				}
			}
		}
	}
	return r.pairSlow(k1, k2, maxBits)
}

// pairSlow reads a pair one field at a time, in the order of SPEC.md
// section 8.4, so a refusal comes from the first field that breaks a rule.
func (r *reader) pairSlow(k1, k2, maxBits int) (uint64, uint64, Code) {
	c1, c := r.unary(maxBits + 4 - k1)
	if c != 0 {
		return 0, 0, c
	}
	c2, c := r.unary(maxBits + 4 - k2)
	if c != 0 {
		return 0, 0, c
	}
	f1, c := r.read(k1)
	if c != 0 {
		return 0, 0, c
	}
	f2, c := r.read(k2)
	if c != 0 {
		return 0, 0, c
	}
	q1, c := r.quotient(c1, k1, maxBits)
	if c != 0 {
		return 0, 0, c
	}
	q2, c := r.quotient(c2, k2, maxBits)
	if c != 0 {
		return 0, 0, c
	}
	return q1<<uint(k1) | f1, q2<<uint(k2) | f2, 0
}

// single reads one Rice-T6 value with parameter k.
func (r *reader) single(k, maxBits int) (uint64, Code) {
	c1, c := r.unary(maxBits + 4 - k)
	if c != 0 {
		return 0, c
	}
	f, c := r.read(k)
	if c != 0 {
		return 0, c
	}
	q, c := r.quotient(c1, k, maxBits)
	if c != 0 {
		return 0, c
	}
	return q<<uint(k) | f, 0
}

// finish checks the end of the string (SPEC.md section 13), or of a binary
// value (section 23.3): at most pad bits left, 5 or 7, all of them zero.
func (r *reader) finish(pad int) Code {
	left := r.end - r.pos
	if left > pad {
		return CodeTrailingData
	}
	if left > 0 && r.peek()>>uint(64-left) != 0 {
		return CodeTrailingData
	}
	return 0
}
