package geotini

import (
	"encoding/binary"
	"math"
	"math/bits"
)

// bitWriter collects bits, most significant first.
type bitWriter struct {
	buf []byte
	acc uint64
	n   uint // bits waiting in acc, fewer than 32
}

func (w *bitWriter) reset() {
	w.buf = w.buf[:0]
	w.acc, w.n = 0, 0
}

// put writes the low n bits of v, n from 0 to 32.
func (w *bitWriter) put(n int, v uint64) {
	m := uint(n) & 63
	w.acc = w.acc<<m | v&(1<<m-1)
	w.n += m
	if w.n >= 32 {
		w.n -= 32
		w.buf = binary.BigEndian.AppendUint32(w.buf, uint32(w.acc>>(w.n&63)))
	}
}

// putBig writes the low n bits of v, n from 0 to 64.
func (w *bitWriter) putBig(n int, v uint64) {
	if n > 32 {
		w.put(n-32, v>>32)
		n = 32
	}
	w.put(n, v)
}

// putUnary writes c zero bits and a one bit.
func (w *bitWriter) putUnary(c int) {
	for ; c >= 32; c -= 32 {
		w.put(32, 0)
	}
	w.put(c+1, 1)
}

// putCount writes an Exp-Golomb count of order 3 (SPEC.md section 5).
func (w *bitWriter) putCount(n int) bool {
	if n > maxCount || n < 0 {
		return false
	}
	v := uint64(n + 8)
	z := bits.Len64(v) - 4
	w.putBig(2*z+4, v)
	return true
}

// putParam writes a Rice parameter k after prev (SPEC.md section 8.1). In
// the long form, -1 and -2 are the codes just above kMax: 25 and 26 in 5
// bits, 53 and 54 in 6.
func (w *bitWriter) putParam(k, prev, width int) {
	dz := 2 * (k - prev)
	if k < prev {
		dz = 2*(prev-k) - 1
	}
	switch {
	case dz < 8:
		w.put(dz+1, 1)
	case k >= 0:
		w.put(8+width, uint64(k))
	case width == 6:
		w.put(8+width, uint64(kMaxWide-k))
	default:
		w.put(8+width, uint64(kMaxNarrow-k))
	}
}

var modeLen = [6]int{2, 2, 2, 3, 4, 4}
var modeVal = [6]uint64{0, 1, 2, 6, 14, 15}

func (w *bitWriter) putMode(m int) { w.put(modeLen[m], modeVal[m]) }

// putHeader writes the shortest header for a type, precision and options
// (SPEC.md section 3).
func (w *bitWriter) putHeader(typ, prec int, o uint64, zp int, zpred bool, mp int, mpred bool) {
	w.reset()
	switch {
	case o == 0 && (prec == 5 || prec == 6):
		p6 := uint64(prec - 5)
		switch typ {
		case 0, 1, 2:
			w.put(4, uint64(typ)<<1|p6)
		case 5:
			w.put(4, 6|p6)
		case 3:
			w.put(5, 16|p6)
		case 4:
			w.put(5, 18|p6)
		default:
			w.put(5, 20|p6)
		}
	case o == 0 && prec == 7:
		switch typ {
		case 1, 2:
			w.put(5, uint64(21+typ))
		case 0:
			w.put(6, 48)
		case 3:
			w.put(6, 49)
		case 4:
			w.put(6, 50)
		case 5:
			w.put(6, 51)
		default:
			w.put(6, 52)
		}
	default:
		w.put(17, 14<<13|uint64(typ)<<10|uint64(prec)<<6|o)
		if o&8 != 0 {
			w.put(5, uint64(zp)<<1|b2u(zpred))
		}
		if o&4 != 0 {
			w.put(5, uint64(mp)<<1|b2u(mpred))
		}
	}
}

func b2u(b bool) uint64 {
	if b {
		return 1
	}
	return 0
}

// putAnchor writes the first position of an ordinary string (SPEC.md
// section 7).
func (w *bitWriter) putAnchor(lat, lng int64, prec int) {
	for axis, v := range [2]int64{lat, lng} {
		a := &anchors[prec][axis]
		u := v + a.off
		if u < 0 {
			u += a.n
		}
		if u >= a.n {
			u -= a.n
		}
		if u < a.t {
			w.put(a.b, uint64(u))
		} else {
			w.put(a.b+1, uint64(u+a.t))
		}
	}
}

// putSized writes a 6-bit length and the value (SPEC.md section 10).
func (w *bitWriter) putSized(z uint64) {
	n := bits.Len64(z)
	w.put(6, uint64(n))
	w.putBig(n, z)
}

// t6 splits a Rice-T6 quotient into its class, and the size and value of
// its extra part (SPEC.md section 8.4).
func t6(q uint64) (c, n int, e uint64) {
	if q < 6 {
		return int(q), 0, 0
	}
	v := q - 2
	n = bits.Len64(v) - 1
	return n + 4, n, v - 1<<uint(n)
}

// putPair writes a Rice-T6 pair.
func (w *bitWriter) putPair(z1, z2 uint64, k1, k2 int) {
	q1, q2 := z1>>uint(k1), z2>>uint(k2)
	if q1 < 6 && q2 < 6 {
		n := int(q1+q2) + 2 + k1 + k2
		if n <= 56 {
			v := (uint64(1)<<(q2+1)|1)<<uint(k1+k2) | (z1&(1<<uint(k1)-1))<<uint(k2) | z2&(1<<uint(k2)-1)
			w.putBig(n, v)
			return
		}
	}
	c1, n1, e1 := t6(q1)
	c2, n2, e2 := t6(q2)
	w.putUnary(c1)
	w.putUnary(c2)
	w.putBig(k1, z1)
	w.putBig(k2, z2)
	w.putBig(n1, e1)
	w.putBig(n2, e2)
}

// putSingle writes one Rice-T6 value.
func (w *bitWriter) putSingle(z uint64, k int) {
	c, n, e := t6(z >> uint(k))
	w.putUnary(c)
	w.putBig(k, z)
	w.putBig(n, e)
}

// text turns the bits into base64url characters, zero-padded, appended to
// dst.
func (w *bitWriter) text(dst []byte) []byte {
	total := len(w.buf)*8 + int(w.n)
	chars := (total + 5) / 6
	if w.n > 0 {
		x := uint32(w.acc << ((32 - w.n) & 63))
		for i := uint(0); i < w.n; i += 8 {
			w.buf = append(w.buf, byte(x>>24))
			x <<= 8
		}
	}
	w.buf = append(w.buf, 0, 0, 0)
	b := w.buf
	start := len(dst)
	for i := 0; i < chars; i += 4 {
		j := i / 4 * 3
		v := uint32(b[j])<<16 | uint32(b[j+1])<<8 | uint32(b[j+2])
		dst = append(dst, alphabet[v>>18], alphabet[v>>12&63], alphabet[v>>6&63], alphabet[v&63])
	}
	return dst[:start+chars]
}

// appendChecksum adds the check of text (SPEC.md section 12): the 12 most
// significant bits of its CRC-32C in 2 characters for ChecksumShort, all 32
// in 6 for ChecksumFull.
func appendChecksum(text []byte, kind Checksum) []byte {
	crc := ^uint32(0)
	for _, c := range text {
		crc = crcTab[byte(crc)^c] ^ crc>>8
	}
	c := ^crc
	text = append(text, alphabet[c>>26], alphabet[c>>20&63])
	if kind == ChecksumShort {
		return text
	}
	return append(text, alphabet[c>>14&63], alphabet[c>>8&63], alphabet[c>>2&63], alphabet[c<<4&63])
}

// bytes appends the bits to dst as a binary value (SPEC.md section 23.5): 8
// to a byte, the last byte filled with zero bits.
func (w *bitWriter) bytes(dst []byte) []byte {
	dst = append(dst, w.buf...)
	x := uint32(w.acc << ((32 - w.n) & 63))
	for i := uint(0); i < w.n; i += 8 {
		dst = append(dst, byte(x>>24))
		x <<= 8
	}
	return dst
}

// appendCheckBytes adds the check of the binary value b[from:] (SPEC.md
// section 23.2): the 16 most significant bits of its CRC-32C in 2 bytes for
// ChecksumShort, all 32 in 4 for ChecksumFull, most significant byte first.
func appendCheckBytes(b []byte, from int, kind Checksum) []byte {
	c := crc32cBytes(b[from:])
	if kind == ChecksumShort {
		return append(b, byte(c>>24), byte(c>>16))
	}
	return binary.BigEndian.AppendUint32(b, c)
}

// jsToInt32 is JavaScript's ToInt32: truncate, then wrap modulo 2^32. NaN
// and infinities give 0.
func jsToInt32(f float64) int32 {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0
	}
	t := math.Trunc(f)
	if math.Abs(t) < 1<<62 {
		return int32(int64(t))
	}
	return int32(int64(math.Mod(t, 1<<32)))
}

func jsToUint32(f float64) uint32 { return uint32(jsToInt32(f)) }
