package geotini

import "math/bits"

const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

const (
	blockSize  = 16
	maxDepth   = 32
	maxCount   = 134217719
	limit50    = int64(1) << 50
	kMaxNarrow = 24
	kMaxWide   = 52
)

// pow10 holds 10^p for p = 0 to 15. Every one is exact in a float64.
var pow10 = [16]float64{1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15}

var pow10i = [16]int64{1, 10, 100, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15}

// ki is the starting Rice parameter for each precision (SPEC.md section 4).
var ki = [16]int{0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36}

// cos2tab is 4096 * cos^2 at 5.625 degree steps (SPEC.md section 9.4).
var cos2tab = [17]int32{4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048, 1658, 1270, 913, 601, 345, 156, 39, 16}

// invTab is the reciprocal table of divSlope (SPEC.md section 9.2).
var invTab [512]int32

// b64val maps a character to its 6-bit value, or -1.
var b64val [256]int8

// anchor holds the rotated truncated binary parameters of one axis at one
// precision (SPEC.md section 7).
type anchor struct {
	n, t, off, max int64
	b              int
}

// anchors[p][0] is latitude, anchors[p][1] longitude, for precisions 0 to 7.
var anchors [8][2]anchor

var crcTab [256]uint32

func init() {
	for i := range b64val {
		b64val[i] = -1
	}
	for i := 0; i < 64; i++ {
		b64val[alphabet[i]] = int8(i)
	}
	for d := 1; d < 512; d++ {
		invTab[d] = int32((16777216 + d/2) / d)
	}
	for p := 0; p < 8; p++ {
		f := pow10i[p]
		offA, offB := 90*f, 180*f
		switch p {
		case 5:
			offA, offB = 65*f, 140*f
		case 6:
			offA, offB = 15*f, 30*f
		}
		for axis, max := range [2]int64{90 * f, 180 * f} {
			n := 2*max + 1
			b := bits.Len64(uint64(n)) - 1
			off := offA
			if axis == 1 {
				off = offB
			}
			anchors[p][axis] = anchor{n: n, t: int64(1)<<(b+1) - n, off: off, max: max, b: b}
		}
	}
	for i := range crcTab {
		c := uint32(i)
		for b := 0; b < 8; b++ {
			if c&1 != 0 {
				c = c>>1 ^ 0x82f63b78
			} else {
				c >>= 1
			}
		}
		crcTab[i] = c
	}
}

// crc32c is CRC-32C (Castagnoli) of the bytes of s. hash/crc32 would need a
// []byte, and converting the string would allocate.
func crc32c(s string) uint32 {
	crc := ^uint32(0)
	for i := 0; i < len(s); i++ {
		crc = crcTab[byte(crc)^s[i]] ^ crc>>8
	}
	return ^crc
}

// ---------------------------------------------------------------- 32-bit helpers

func zig32(v int32) uint32   { return uint32(v<<1) ^ uint32(v>>31) }
func unzig32(z uint32) int32 { return int32(z>>1) ^ -int32(z&1) }
func unzig64(z uint64) int64 { return int64(z>>1) ^ -int64(z&1) }

func zig64(v int64) uint64 {
	if v < 0 {
		return uint64(-2*v - 1)
	}
	return uint64(2 * v)
}

func abs64(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

func abs32(v int32) int64 { return abs64(int64(v)) }

// div32 divides with truncation toward zero, and div32(a, 0) = 0. Go's
// int32 division already gives math.MinInt32 for MinInt32 / -1.
func div32(a, b int32) int32 {
	if b == 0 {
		return 0
	}
	return a / b
}

// divSlope is SPEC.md section 9.2.
func divSlope(a, b int32) int32 {
	if b == 0 {
		return 0
	}
	ad := abs32(b)
	if ad < 512 {
		q := (a * invTab[ad]) >> 12
		if b < 0 {
			return -q
		}
		return q
	}
	return div32(a<<12, b)
}

// cos2Spec is the ortho scale of SPEC.md section 9.4, in exact integers.
// The decoder uses it.
func cos2Spec(lat0 int32, prec int) int32 {
	u := abs32(lat0) * 256 / (90 * pow10i[prec])
	if u > 256 {
		u = 256
	}
	i := u >> 4
	if i >= 16 {
		return 16
	}
	rem := int32(u & 15)
	return (cos2tab[i]*(16-rem) + cos2tab[i+1]*rem + 8) >> 4
}
