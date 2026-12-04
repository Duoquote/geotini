package geotini

import (
	"encoding/binary"
	"fmt"
	"math"
	"math/bits"
	"sync"
)

// Path kinds (SPEC.md section 6).
const (
	kindLine   = 0
	kindRing   = 1
	kindPoints = 2
)

// keepBytes is the largest buffer a pooled decoder or encoder keeps between
// calls; a bigger one is left to the garbage collector.
const keepBytes = 1 << 20

// How much a count sizes up front (SPEC.md section 15). The bounds rule lets
// a refused string pass a count at every level at once: 32 nested
// collections of 1.5 million members each fit in a megabyte, and so does a
// path of 24 million points, before any of them is read. So a collection or
// a polygon sizes at most reserveParts parts, a MultiLineString or
// MultiPolygon at most reserveParts or one per 32 bits left, and a path at
// most reservePoints positions or one value per bit left (2, 3 or 4 values
// a position); the slices grow with the elements that are really there.
// Real strings take more bits than that per part and per value, so they
// keep their exact size: growing cost 6% on lines of 200,000 points.
const (
	reserveParts  = 1 << 10
	reservePoints = 1 << 16
)

type decoder struct {
	r        reader
	prec     int
	f        float64
	wide     bool
	open     bool
	check    int  // 0 none, 1 short, 2 full (SPEC.md section 12)
	bin      bool // reading a binary value (SPEC.md section 23), not a string
	pad      int  // the most padding bits after the geometry: 5 in a string, 7 in a value
	nx       int
	xp       [2]int
	xf       [2]float64
	xpred    [2]bool
	started  bool
	lat      int64
	lng      int64
	k1, k2   int
	xv       [2]int64
	xk       [2]int
	stride   int
	size     int // values in the path being decoded, the closing copy included
	latIdx   int
	lngIdx   int
	steps    int  // block-coded points of every path so far (SPEC.md section 4)
	needWide bool // whether the string needed wide (SPEC.md section 13)
	openRing bool // whether a ring was open
	// The caller's options. counting is false for a string too short to
	// pass maxPositions, which isn't counted at all; budget is what the
	// string may still hold.
	needCheck bool
	counting  bool
	budget    int
	store     []byte
	flat      []float64
	slab      []float64  // backing values for the geometry being decoded
	pslab     []Position // backing positions for it
}

var decoderPool = sync.Pool{New: func() any { return new(decoder) }}

func getDecoder() *decoder { return decoderPool.Get().(*decoder) }

func putDecoder(d *decoder) {
	if cap(d.store) > keepBytes {
		d.store = nil
	}
	if cap(d.flat) > keepBytes/8 {
		d.flat = nil
	}
	d.r.buf, d.slab, d.pslab = nil, nil, nil
	decoderPool.Put(d)
}

// begin applies the caller's limits to an input of n bytes, a string's UTF-8
// bytes or a binary value's, before anything of it is read (SPEC.md
// sections 14 and 23.4): its length first of all, and whether it has to be
// counted against maxPositions. Nothing holds more than 4 positions per
// bit, so a string of at most maxPositions/24 characters, or a value of at
// most maxPositions/32 bytes, can't pass the limit, and isn't counted.
func (d *decoder) begin(n int, bin bool, l limits) Code {
	most, per, pad := maxChars, int64(24), 5
	if bin {
		most, per, pad = maxBytes, 32, 7
	}
	if n > l.maxLen || n > most {
		return CodeLimitExceeded
	}
	d.bin, d.pad = bin, pad
	d.needCheck = l.needCheck
	d.counting = int64(n)*per > int64(l.maxPos)
	d.budget = l.maxPos
	return 0
}

// take counts n against maxPositions.
func (d *decoder) take(n int) Code {
	d.budget -= n
	if d.budget < 0 {
		return CodeLimitExceeded
	}
	return 0
}

// load checks every character of s and decodes it into d.store, with 16
// zero bytes after the data.
func (d *decoder) load(s string) Code {
	n := len(s)
	if n == 0 {
		return CodeTruncated
	}
	need := (n*6+7)>>3 + 16
	if cap(d.store) < need {
		d.store = make([]byte, need+need>>2)
	}
	buf := d.store[:need]
	var bad int32
	i, o := 0, 0
	for ; i+8 <= n; i, o = i+8, o+6 {
		a := int64(b64val[s[i]])<<42 | int64(b64val[s[i+1]])<<36 | int64(b64val[s[i+2]])<<30 | int64(b64val[s[i+3]])<<24 |
			int64(b64val[s[i+4]])<<18 | int64(b64val[s[i+5]])<<12 | int64(b64val[s[i+6]])<<6 | int64(b64val[s[i+7]])
		bad |= int32(a >> 32)
		_ = buf[o+5]
		buf[o] = byte(a >> 40)
		buf[o+1] = byte(a >> 32)
		buf[o+2] = byte(a >> 24)
		buf[o+3] = byte(a >> 16)
		buf[o+4] = byte(a >> 8)
		buf[o+5] = byte(a)
	}
	if i+4 <= n {
		v := int32(b64val[s[i]])<<18 | int32(b64val[s[i+1]])<<12 | int32(b64val[s[i+2]])<<6 | int32(b64val[s[i+3]])
		bad |= v
		buf[o], buf[o+1], buf[o+2] = byte(v>>16), byte(v>>8), byte(v)
		i, o = i+4, o+3
	}
	var v int32
	for sh := 18; i < n; i, sh = i+1, sh-6 {
		x := int32(b64val[s[i]])
		bad |= x
		v |= x << uint(sh)
	}
	buf[o], buf[o+1], buf[o+2] = byte(v>>16), byte(v>>8), byte(v)
	clear(buf[o+3:])
	if bad < 0 {
		return CodeBadCharacter
	}
	d.r = reader{buf: buf, pos: 0, end: n * 6}
	return 0
}

// loadBytes copies the binary value b into d.store, with 16 zero bytes
// after it as there are after a string's bits. Every byte can occur, so
// there's nothing to check (SPEC.md section 23.1), and the caller's slice
// isn't kept.
func (d *decoder) loadBytes(b []byte) Code {
	n := len(b)
	if n == 0 {
		return CodeTruncated
	}
	need := n + 16
	if cap(d.store) < need {
		d.store = make([]byte, need+need>>2)
	}
	buf := d.store[:need]
	copy(buf, b)
	clear(buf[n:])
	d.r = reader{buf: buf, pos: 0, end: n * 8}
	return 0
}

// clearFrom sets every bit of the buffer from bit p on to zero.
func (r *reader) clearFrom(p int) {
	i := p >> 3
	r.buf[i] &= ^byte(0xff >> uint(p&7))
	clear(r.buf[i+1:])
}

// header reads the header and verifies the check (SPEC.md sections 3 and
// 12), in the order section 3 gives, and sets up the carried state. line is
// true for DecodeLine. It reads the string s, or the binary value val when
// begin was told so (SPEC.md section 23): the bits are the same, and only
// loading them and the check differ.
func (d *decoder) header(s string, val []byte, line bool) (int, Code) {
	var c Code
	if d.bin {
		c = d.loadBytes(val)
	} else {
		c = d.load(s)
	}
	if c != 0 {
		return 0, c
	}
	r := &d.r
	d.wide, d.open, d.check, d.nx, d.started = false, false, 0, 0, false
	d.lat, d.lng = 0, 0
	d.xv, d.xk, d.xpred = [2]int64{}, [2]int{}, [2]bool{}
	d.steps, d.openRing = 0, false
	var typ, prec int
	var hasZ, hasM bool
	b, c := r.bit()
	if c != 0 {
		return 0, c
	}
	if b == 0 {
		v, c := r.read(3)
		if c != 0 {
			return 0, c
		}
		typ = [4]int{0, 1, 2, 5}[v>>1]
		prec = 5 + int(v&1)
	} else if b, c = r.bit(); c != 0 {
		return 0, c
	} else if b == 0 {
		v, c := r.read(3)
		if c != 0 {
			return 0, c
		}
		s2, p6 := v>>1, int(v&1)
		if s2 < 3 {
			typ = [3]int{3, 4, 6}[s2]
			prec = 5 + p6
		} else {
			typ = 1 + p6
			prec = 7
		}
	} else if b, c = r.bit(); c != 0 {
		return 0, c
	} else if b == 0 {
		s3, c := r.read(3)
		if c != 0 {
			return 0, c
		}
		if s3 >= 5 {
			return 0, CodeUnsupportedVersion
		}
		typ = [5]int{0, 3, 4, 5, 6}[s3]
		prec = 7
	} else {
		if b, c = r.bit(); c != 0 {
			return 0, c
		} else if b == 1 {
			return 0, CodeUnsupportedVersion
		}
		// The extended header: all 13 bits are read before any is judged,
		// and a check is verified before anything else in them is.
		h, c := r.read(13)
		if c != 0 {
			return 0, c
		}
		typ, prec = int(h>>10), int(h>>6&15)
		d.wide, d.open, hasZ, hasM = h&32 != 0, h&16 != 0, h&8 != 0, h&4 != 0
		d.check = int(h & 3)
		if d.check == 3 {
			return 0, CodeUnsupportedVersion
		}
		if d.check == 0 && d.needCheck {
			return 0, CodeChecksum
		}
		if d.check != 0 {
			if d.bin {
				c = d.verifyBytes(val)
			} else {
				c = d.verify(s)
			}
			if c != 0 {
				return 0, c
			}
		}
		if typ == 7 || hasM && !hasZ {
			return 0, CodeUnsupportedVersion
		}
		if prec > 7 && !d.wide {
			return 0, CodeBadHeader
		}
		if h&63 == 0 && prec >= 5 && prec <= 7 {
			return 0, CodeNonCanonical
		}
		if d.open && (typ == 0 || typ == 1 || typ == 3 || typ == 4) {
			return 0, CodeNonCanonical
		}
	}
	if d.check == 0 && d.needCheck {
		return 0, CodeChecksum
	}
	if line && typ != 1 {
		return 0, CodeWrongType
	}
	if hasZ {
		v, c := r.read(5)
		if c != 0 {
			return 0, c
		}
		d.xp[0], d.xf[0], d.xpred[0], d.nx = int(v>>1), pow10[v>>1], v&1 != 0, 1
	}
	if hasM {
		v, c := r.read(5)
		if c != 0 {
			return 0, c
		}
		d.xp[1], d.xf[1], d.xpred[1], d.nx = int(v>>1), pow10[v>>1], v&1 != 0, 2
	}
	d.prec, d.f = prec, pow10[prec]
	d.k1, d.k2 = ki[prec], 0
	d.needWide = prec > 7
	return typ, 0
}

// verify checks the check at the end of s, 2 characters for the short one
// and 6 for the full one, and makes the string end where it starts.
func (d *decoder) verify(s string) Code {
	r := &d.r
	tail := 6
	if d.check == 1 {
		tail = 2
	}
	if len(s) < 3+tail {
		return CodeTruncated
	}
	body := len(s) - tail
	at := body * 6
	save := r.pos
	r.pos = at
	crc := crc32c(s[:body])
	if d.check == 1 {
		if sum, _ := r.read(12); uint32(sum) != crc>>20 {
			return CodeChecksum
		}
	} else if sum, _ := r.read(36); uint32(sum>>4) != crc || sum&15 != 0 {
		return CodeChecksum
	}
	r.pos = save
	r.end = at
	r.clearFrom(at)
	return 0
}

// verifyBytes checks the check at the end of the binary value b (SPEC.md
// section 23.2): the 16 high bits of the CRC-32C of the bytes before it in
// 2 bytes, or all 32 in 4, most significant byte first. Then the value ends
// where the check starts, and the check is cleared from the buffer.
func (d *decoder) verifyBytes(b []byte) Code {
	tail := 2 * d.check
	if len(b) < 3+tail {
		return CodeTruncated
	}
	body := len(b) - tail
	crc := crc32cBytes(b[:body])
	if d.check == 1 {
		if uint32(b[body])<<8|uint32(b[body+1]) != crc>>16 {
			return CodeChecksum
		}
	} else if binary.BigEndian.Uint32(b[body:]) != crc {
		return CodeChecksum
	}
	d.r.end = body * 8
	d.r.clearFrom(body * 8)
	return 0
}

// end makes the checks of SPEC.md section 13 after the geometry: options
// the string didn't need, then the padding, fewer than 6 bits in a string
// and fewer than 8 in a value (section 23.3).
func (d *decoder) end() Code {
	switch {
	case d.wide && !d.needWide,
		d.open && !d.openRing,
		d.nx > 0 && !d.started,
		d.steps == 0 && (d.xpred[0] || d.xpred[1]):
		return CodeNonCanonical
	}
	return d.r.finish(d.pad)
}

// position reads a position (SPEC.md section 7) into the carried state.
func (d *decoder) position() Code {
	r := &d.r
	if !d.started {
		d.started = true
		if d.wide {
			a, c := r.sized()
			if c != 0 {
				return c
			}
			b, c := r.sized()
			if c != 0 {
				return c
			}
			d.lat, d.lng = unzig64(a), unzig64(b)
			if abs64(d.lat) > 90*pow10i[d.prec] || abs64(d.lng) > 180*pow10i[d.prec] {
				d.needWide = true // off the globe: no code in an ordinary string
			}
		} else {
			lat, c := r.anchor(&anchors[d.prec][0])
			if c != 0 {
				return c
			}
			lng, c := r.anchor(&anchors[d.prec][1])
			if c != 0 {
				return c
			}
			d.lat, d.lng = lat, lng
		}
	} else {
		jump, c := r.bit()
		if c != 0 {
			return c
		}
		if jump == 1 {
			width := 5
			if d.wide {
				width = 6
			}
			l, c := r.read(width)
			if c != 0 {
				return c
			}
			L := int(l) + 1
			if L > 53 {
				return CodeOutOfRange
			}
			a, c := r.read(L)
			if c != 0 {
				return c
			}
			b, c := r.read(L)
			if c != 0 {
				return c
			}
			if (a|b)>>uint(L-1) == 0 {
				return CodeNonCanonical
			}
			if d.wide {
				d.lat += unzig64(a)
				d.lng += unzig64(b)
			} else {
				d.lat = int64(int32(d.lat) + unzig32(uint32(a)))
				d.lng = int64(int32(d.lng) + unzig32(uint32(b)))
			}
		}
	}
	for x := 0; x < d.nx; x++ {
		z, c := r.sized()
		if c != 0 {
			return c
		}
		d.xv[x] += unzig64(z)
		if abs64(d.xv[x]) > limit50 {
			return CodeOutOfRange
		}
	}
	if d.wide {
		if abs64(d.lat) > limit50 || abs64(d.lng) > limit50 {
			return CodeOutOfRange
		}
		if !fits32(d.lat) || !fits32(d.lng) {
			d.needWide = true
		}
	}
	return 0
}

// anchor reads one rotated truncated binary coordinate.
func (r *reader) anchor(a *anchor) (int64, Code) {
	v, c := r.read(a.b)
	if c != 0 {
		return 0, c
	}
	u := int64(v)
	if u >= a.t {
		bit, c := r.bit()
		if c != 0 {
			return 0, c
		}
		u = 2*u + int64(bit) - a.t
		if u >= a.n {
			return 0, CodeOutOfRange
		}
	}
	val := u - a.off
	if val > a.max {
		val -= a.n
	}
	if val < -a.max {
		val += a.n
	}
	return val, 0
}

// putPoint writes the carried position as point o of flat.
func (d *decoder) putPoint(flat []float64, o int) {
	at := o * d.stride
	flat[at+d.latIdx] = float64(d.lat) / d.f
	flat[at+d.lngIdx] = float64(d.lng) / d.f
	for x := 0; x < d.nx; x++ {
		flat[at+2+x] = float64(d.xv[x]) / d.xf[x]
	}
}

// path decodes one path (SPEC.md section 6). It returns the points, flat at
// d.stride per point, in dst when dst is big enough and in a new slice
// otherwise, and how many points there are, the closing copy included.
func (d *decoder) path(mode, kind int, dst []float64) ([]float64, int, Code) {
	r := &d.r
	closed, hasBit := false, false
	if kind == kindLine || kind == kindRing && d.open {
		b, c := r.bit()
		if c != 0 {
			return nil, 0, c
		}
		closed, hasBit = b == 1, true
		if kind == kindRing && !closed {
			d.openRing = true
		}
	} else if kind == kindRing {
		closed = true
	}
	m, c := r.count()
	if c != 0 {
		return nil, 0, c
	}
	if m == 0 {
		if closed {
			return nil, 0, CodeEmptyClosedPath
		}
		if d.counting {
			if c := d.take(1); c != 0 {
				return nil, 0, c
			}
		}
		return dst[:0], 0, 0
	}
	// The bounds rule (SPEC.md section 15): a split step takes at least a
	// bit, and a paired block of up to 16 points at least 4.
	split := mode == 2 || mode == 3 || mode == 5
	left := r.end - r.pos
	if split && m-1 > left || !split && int64(m-1) > 4*int64(left) {
		return nil, 0, CodeTruncated
	}
	total := m
	if closed {
		total++
	}
	// The path counts before anything is reserved for it: itself, and its
	// positions with the closing copy.
	if d.counting {
		if c := d.take(1 + total); c != 0 {
			return nil, 0, c
		}
	}
	d.steps += m - 1
	size := total * d.stride
	d.size = size
	first := size
	if total > reservePoints && int64(d.stride)*int64(m) > int64(left) {
		first = reservePoints * d.stride
	}
	var flat []float64
	switch {
	case dst == nil:
		flat = d.carveFloats(first)
	case cap(dst) >= first:
		flat = dst[:first]
	default:
		flat = make([]float64, first)
	}
	if c := d.position(); c != 0 {
		return nil, 0, c
	}
	lat0, lng0, xv0 := d.lat, d.lng, d.xv
	d.putPoint(flat, 0)
	if m > 1 {
		switch {
		case split:
			flat, c = d.split(mode, flat, m, closed)
		case d.wide:
			flat, c = d.pairedWide(mode, flat, m)
		default:
			flat, c = d.paired(mode, flat, m)
		}
		if c != 0 {
			return nil, 0, c
		}
		// An open path that ends where it started is written closed.
		if hasBit && !closed && d.lat == lat0 && d.lng == lng0 && d.xv == xv0 {
			return nil, 0, CodeNonCanonical
		}
	}
	if len(flat) < size {
		flat = d.grow(flat, size)
	}
	if closed {
		copy(flat[m*d.stride:], flat[:d.stride])
	}
	return flat, total, 0
}

// grow makes room for need values in the path being decoded: four times as
// many as there are, but never more than the path's d.size. The blocks call
// it only when a path has more points than path() reserved. Four times, not
// two: make zeroes what it allocates, and a line of a million points then
// takes two allocations past the first instead of five.
func (d *decoder) grow(flat []float64, need int) []float64 {
	n := min(max(need, 4*len(flat)), d.size)
	if cap(flat) >= n {
		return flat[:n]
	}
	g := make([]float64, n)
	copy(g, flat)
	return g
}

// extras reads the Z and M values of a block (SPEC.md section 11), for the
// cnt points from o on.
func (d *decoder) extras(flat []float64, o, cnt int, ve *[2]int64) Code {
	r := &d.r
	for x := 0; x < d.nx; x++ {
		ke, c := r.param(d.xk[x], 6, kMaxWide, -1)
		if c != 0 {
			return c
		}
		d.xk[x] = max(ke, 0)
		for j := 0; j < cnt; j++ {
			var z uint64
			if ke >= 0 {
				if z, c = r.single(ke, 53); c != 0 {
					return c
				}
			}
			dv := unzig64(z)
			if d.xpred[x] {
				dv += ve[x]
			}
			ve[x] = dv
			d.xv[x] += dv
			if abs64(d.xv[x]) > limit50 {
				return CodeOutOfRange
			}
			flat[(o+j)*d.stride+2+x] = float64(d.xv[x]) / d.xf[x]
		}
	}
	return 0
}

// paired decodes the m-1 points after the first in modes 0, 1 and 4 of an
// ordinary string (SPEC.md sections 8.2 and 9.1). It's the hot loop: the
// common pair is read inline from one 64-bit peek.
func (d *decoder) paired(mode int, flat []float64, m int) ([]float64, Code) {
	r := &d.r
	buf, end := r.buf, r.end
	s, li, gi, f := d.stride, d.latIdx, d.lngIdx, d.f
	lat, lng := int32(d.lat), int32(d.lng)
	var va, vb int32
	var ve [2]int64
	n := m - 1
	for i := 0; i < n; i += blockSize {
		cnt := min(blockSize, n-i)
		if need := (i + 1 + cnt) * s; need > len(flat) {
			flat = d.grow(flat, need)
		}
		k, c := r.param(d.k1, 5, kMaxNarrow, -2)
		if c != 0 {
			return nil, c
		}
		d.k1 = max(k, 0)
		var mask uint64
		if k == -1 {
			if mask, c = r.read(cnt); c != 0 {
				return nil, c
			}
			if mask == 0 {
				return nil, CodeNonCanonical
			}
		}
		at := (i + 1) * s
		for j := 0; j < cnt; j++ {
			var z1, z2 uint32
			if k >= 0 {
				// Shift counts are masked so Go needs no check for counts
				// of 64 or more; (w>>1)>>(63-k) is w>>(64-k), and 0 for k = 0.
				p := r.pos
				w := binary.BigEndian.Uint64(buf[p>>3:]) << (uint(p) & 7)
				c1 := bits.LeadingZeros64(w)
				fast := false
				if c1 < 6 {
					w <<= uint(c1+1) & 63
					c2 := bits.LeadingZeros64(w)
					if c2 < 6 {
						nb := c1 + c2 + 2 + 2*k
						if nb <= 57 && p+nb <= end {
							w <<= uint(c2+1) & 63
							kk, sh := uint(k)&31, uint(63-k)&63
							z1 = uint32(c1)<<kk | uint32((w>>1)>>sh)
							w <<= kk
							z2 = uint32(c2)<<kk | uint32((w>>1)>>sh)
							r.pos = p + nb
							fast = true
						}
					}
				}
				if !fast {
					a, b, c := r.pairSlow(k, k, 32)
					if c != 0 {
						return nil, c
					}
					z1, z2 = uint32(a), uint32(b)
				}
			} else if k == -1 && mask>>uint(cnt-1-j)&1 != 0 {
				a, b, c := r.pair(0, 0, 32)
				if c != 0 {
					return nil, c
				}
				if a == 0 {
					if b >= 1<<32-1 {
						return nil, CodeOutOfRange
					}
					b++
				}
				z1, z2 = uint32(a), uint32(b)
			}
			da, db := unzig32(z1), unzig32(z2)
			switch mode {
			case 1:
				da += va
				db += vb
				va, vb = da, db
			case 4:
				da += va
				db += vb
				if i+j == 0 {
					va, vb = da, db
				} else {
					va, vb = (va+da)>>1, (vb+db)>>1
				}
			}
			lat += da
			lng += db
			flat[at+li] = float64(lat) / f
			flat[at+gi] = float64(lng) / f
			at += s
		}
		if d.nx > 0 {
			if c := d.extras(flat, i+1, cnt, &ve); c != 0 {
				return nil, c
			}
		}
	}
	d.lat, d.lng = int64(lat), int64(lng)
	return flat, 0
}

// pairedWide is paired for wide strings: exact integers, 53-bit values and
// a coordinate check after every point.
func (d *decoder) pairedWide(mode int, flat []float64, m int) ([]float64, Code) {
	r := &d.r
	var va, vb int64
	var ve [2]int64
	n := m - 1
	for i := 0; i < n; i += blockSize {
		cnt := min(blockSize, n-i)
		if need := (i + 1 + cnt) * d.stride; need > len(flat) {
			flat = d.grow(flat, need)
		}
		k, c := r.param(d.k1, 6, kMaxWide, -2)
		if c != 0 {
			return nil, c
		}
		d.k1 = max(k, 0)
		var mask uint64
		if k == -1 {
			if mask, c = r.read(cnt); c != 0 {
				return nil, c
			}
			if mask == 0 {
				return nil, CodeNonCanonical
			}
		}
		for j := 0; j < cnt; j++ {
			var z1, z2 uint64
			if k >= 0 {
				if z1, z2, c = r.pair(k, k, 53); c != 0 {
					return nil, c
				}
			} else if k == -1 && mask>>uint(cnt-1-j)&1 != 0 {
				if z1, z2, c = r.pair(0, 0, 53); c != 0 {
					return nil, c
				}
				if z1 == 0 {
					if z2 >= 1<<53-1 {
						return nil, CodeOutOfRange
					}
					z2++
				}
			}
			da, db := unzig64(z1), unzig64(z2)
			switch mode {
			case 1:
				da += va
				db += vb
				va, vb = da, db
			case 4:
				da += va
				db += vb
				if i+j == 0 {
					va, vb = da, db
				} else {
					va, vb = (va+da)>>1, (vb+db)>>1
				}
			}
			d.lat += da
			d.lng += db
			if abs64(d.lat) > limit50 || abs64(d.lng) > limit50 {
				return nil, CodeOutOfRange
			}
			if !fits32(d.lat) || !fits32(d.lng) {
				d.needWide = true
			}
			d.putPoint(flat, i+j+1)
		}
		if d.nx > 0 {
			if c := d.extras(flat, i+1, cnt, &ve); c != 0 {
				return nil, c
			}
		}
	}
	return flat, 0
}

// orthoFrame is the U and V frame of mode 3 (SPEC.md section 9.4).
type orthoFrame struct {
	c2       int32
	swU, swV bool
	sU, sV   int32
}

func (o *orthoFrame) set(ua, ub int32) {
	for abs32(ua) >= 262144 || abs32(ub) >= 262144 {
		ua >>= 1
		ub >>= 1
	}
	va := -((o.c2*ub + 2048) >> 12)
	vb := ua
	if abs32(ub) >= abs32(ua) {
		o.swU, o.sU = true, divSlope(ua, ub)
	} else {
		o.swU, o.sU = false, divSlope(ub, ua)
	}
	if abs32(vb) >= abs32(va) {
		o.swV, o.sV = true, divSlope(va, vb)
	} else {
		o.swV, o.sV = false, divSlope(vb, va)
	}
}

// split decodes the m-1 points after the first in modes 2, 3 and 5
// (SPEC.md sections 8.3, 9.3 and 9.4). The steps are 32-bit in every
// string; a wide one adds them to the position exactly (section 10).
func (d *decoder) split(mode int, flat []float64, m int, closed bool) ([]float64, Code) {
	r := &d.r
	n := m - 1
	wide := d.wide
	lat, lng := d.lat, d.lng
	lat0, lng0 := lat, lng
	closingK2 := mode == 3 && closed && m >= 4
	// slope state
	sw, s, g, pM := true, int32(0), int32(0), int32(0)
	// ortho state
	var fr orthoFrame
	var c2s int32
	if mode == 3 {
		fr.c2 = cos2Spec(lat0, d.prec)
		c2s = fr.c2 >> 4
	}
	var maxL1 int64
	nextV := true
	var da1, db1 int32
	var ve [2]int64
	for i := 0; i < n; i += blockSize {
		cnt := min(blockSize, n-i)
		if need := (i + 1 + cnt) * d.stride; need > len(flat) {
			flat = d.grow(flat, need)
		}
		k1, k2 := d.k1, d.k2
		if !(closingK2 && i == n-1) {
			var c Code
			if k1, c = r.param(d.k1, 5, kMaxNarrow, 0); c != 0 {
				return nil, c
			}
			d.k1 = k1
		}
		if !(i == 0 && n == 1) {
			var c Code
			if k2, c = r.param(d.k2, 5, kMaxNarrow, -1); c != 0 {
				return nil, c
			}
			d.k2 = max(k2, 0)
		}
		for j := 0; j < cnt; j++ {
			idx := i + j
			var da, db int32
			switch {
			case idx == 0:
				z1, z2, c := r.pair(k1, k1, 32)
				if c != 0 {
					return nil, c
				}
				da, db = unzig32(uint32(z1)), unzig32(uint32(z2))
				if mode == 3 {
					da1, db1 = da, db
					fr.set(da, db)
					maxL1 = abs32(da) + abs32(db)
					nextV = true
				} else {
					sw = abs32(db) >= abs32(da)
					dM, dm := da, db
					if sw {
						dM, dm = db, da
					}
					s, pM, g = 0, dM, 0
					if dM != 0 {
						s, g = divSlope(dm, dM), dM>>31
					}
				}
			case closingK2 && idx == n-1:
				var ea, eb int32
				if k2 >= 0 {
					z1, z2, c := r.pair(k2, k2, 32)
					if c != 0 {
						return nil, c
					}
					ea, eb = unzig32(uint32(z1)), unzig32(uint32(z2))
				}
				var pda, pdb int32
				if m == 4 {
					pda, pdb = -da1, -db1
				} else {
					fsw, fs := fr.swU, fr.sU
					if nextV {
						fsw, fs = fr.swV, fr.sV
					}
					pA, pB := int64(256), int64(fs>>4)
					if fsw {
						pA, pB = int64(fs>>4), 256
					}
					wB := (int64(c2s)*pB + 128) >> 8
					denom := pA*pA + wB*pB
					if denom > 0 {
						// What's left to close, wrapped to 32 bits: in a
						// wide string the exact difference can pass them.
						num := int64(int32(lat0-lat))*pA + int64(int32(lng0-lng))*wB
						pda, pdb = int32(num*pA/denom), int32(num*pB/denom)
					}
				}
				da, db = pda+ea, pdb+eb
			default:
				var z1, z2 uint64
				var c Code
				if k2 < 0 {
					z1, c = r.single(k1, 32)
				} else {
					z1, z2, c = r.pair(k1, k2, 32)
				}
				if c != 0 {
					return nil, c
				}
				ev := unzig32(uint32(z2))
				if mode == 3 {
					fsw, fs := fr.swU, fr.sU
					osw, os := fr.swV, fr.sV
					if nextV {
						fsw, fs, osw, os = fr.swV, fr.sV, fr.swU, fr.sU
					}
					dM := unzig32(uint32(z1))
					dm := ((dM*fs + 2048) >> 12) + ev
					da, db = dM, dm
					if fsw {
						da, db = dm, dM
					}
					oM, om := da, db
					if osw {
						oM, om = db, da
					}
					oerr := om - ((oM*os + 2048) >> 12)
					stayed := abs32(ev) <= abs32(oerr)
					wasU := stayed
					if nextV {
						wasU = !stayed
					}
					nextV = wasU
					ada, adb := abs32(da), abs32(db)
					if ada < 262144 && adb < 262144 && ada+adb > maxL1 {
						maxL1 = ada + adb
						if wasU {
							fr.set(da, db)
						} else {
							fr.set(db, -div32(da<<12, fr.c2))
						}
					}
				} else {
					var dM int32
					if mode == 5 {
						dM = pM + unzig32(uint32(z1))
					} else {
						u := uint32(z1)
						var uf int32
						if u&7 == 7 {
							uf = int32(^(u >> 3))
						} else {
							uf = int32(u - u>>3)
						}
						dM = (uf ^ g) - g
					}
					dm := ((dM*s + 2048) >> 12) + ev
					da, db = dM, dm
					if sw {
						da, db = dm, dM
					}
					pM = dM
					if abs32(dm) > abs32(dM) {
						sw = !sw
						s = divSlope(dM, dm)
						pM = dm
					} else if ev != 0 && dM != 0 {
						ds := divSlope(ev, dM)
						if abs32(dM) < 4 {
							ds >>= 1
						}
						s += ds
					}
					if pM != 0 {
						g = pM >> 31
					}
				}
			}
			if wide {
				lat += int64(da)
				lng += int64(db)
				if abs64(lat) > limit50 || abs64(lng) > limit50 {
					return nil, CodeOutOfRange
				}
				if !fits32(lat) || !fits32(lng) {
					d.needWide = true
				}
			} else {
				lat = int64(int32(lat) + da)
				lng = int64(int32(lng) + db)
			}
			at := (idx + 1) * d.stride
			flat[at+d.latIdx] = float64(lat) / d.f
			flat[at+d.lngIdx] = float64(lng) / d.f
		}
		if d.nx > 0 {
			if c := d.extras(flat, i+1, cnt, &ve); c != 0 {
				return nil, c
			}
		}
	}
	d.lat, d.lng = lat, lng
	return flat, 0
}

// ---------------------------------------------------------------- structure

func positions(flat []float64, total, s int) []Position {
	ps := make([]Position, total)
	fill(ps, flat, s)
	return ps
}

func fill(ps []Position, flat []float64, s int) {
	for i := range ps {
		ps[i] = Position(flat[i*s : i*s+s : i*s+s])
	}
}

// slabSize is how much to allocate when a geometry needs n more values:
// n, or a guess at the rest of the string at one point per 12 bits, so a
// geometry of many small paths takes a few allocations instead of two per
// path. The slabs belong to the returned geometry, never to the pool.
func (d *decoder) slabSize(n, per int) int {
	return max(n, min((d.r.end-d.r.pos)/12*per, 1<<16))
}

func (d *decoder) carveFloats(n int) []float64 {
	if len(d.slab) < n {
		d.slab = make([]float64, d.slabSize(n, d.stride))
	}
	f := d.slab[:n:n]
	d.slab = d.slab[n:]
	return f
}

func (d *decoder) carvePositions(n int) []Position {
	if len(d.pslab) < n {
		d.pslab = make([]Position, d.slabSize(n, 1))
	}
	p := d.pslab[:n:n]
	d.pslab = d.pslab[n:]
	return p
}

func (d *decoder) geoPath(mode, kind int) ([]Position, Code) {
	flat, total, c := d.path(mode, kind, nil)
	if c != 0 {
		return nil, c
	}
	ps := d.carvePositions(total)
	fill(ps, flat, d.stride)
	return ps, 0
}

func (d *decoder) polygon(mode int) ([][]Position, Code) {
	r := &d.r
	if d.counting {
		if c := d.take(1); c != 0 {
			return nil, c
		}
	}
	n := 1
	b, c := r.bit()
	if c != 0 {
		return nil, c
	}
	if b == 0 {
		if n, c = r.bounded(); c != 0 {
			return nil, c
		}
		if n == 1 {
			return nil, CodeNonCanonical
		}
	}
	rings := make([][]Position, 0, min(n, reserveParts))
	for i := 0; i < n; i++ {
		ring, c := d.geoPath(mode, kindRing)
		if c != 0 {
			return nil, c
		}
		rings = append(rings, ring)
	}
	return rings, 0
}

// parts is how many parts of a MultiLineString or MultiPolygon to size up
// front, with left bits left: all n when there's room for 32 bits each.
func parts(n, left int) int {
	if n > reserveParts && int64(n)*32 > int64(left) {
		return reserveParts
	}
	return n
}

func (d *decoder) body(t, depth int) (Geometry, Code) {
	r := &d.r
	// Every geometry counts where it begins, a collection before its depth
	// is judged.
	if d.counting {
		if c := d.take(1); c != 0 {
			return nil, c
		}
	}
	switch t {
	case 0:
		b, c := r.bit()
		if c != 0 {
			return nil, c
		}
		if b == 0 {
			return Point{Coordinates: Position{}}, 0
		}
		if d.counting {
			if c := d.take(1); c != 0 {
				return nil, c
			}
		}
		if c := d.position(); c != 0 {
			return nil, c
		}
		p := Position(d.carveFloats(d.stride))
		d.putPoint(p, 0)
		return Point{Coordinates: p}, 0
	case 6:
		if depth >= maxDepth {
			return nil, CodeTooDeep
		}
		n, c := r.bounded()
		if c != 0 {
			return nil, c
		}
		members := make([]Geometry, 0, min(n, reserveParts))
		for i := 0; i < n; i++ {
			mt, c := r.read(3)
			if c != 0 {
				return nil, c
			}
			if mt == 7 {
				return nil, CodeUnsupportedVersion
			}
			g, c := d.body(int(mt), depth+1)
			if c != 0 {
				return nil, c
			}
			members = append(members, g)
		}
		return GeometryCollection{Geometries: members}, 0
	}
	mode, c := r.mode()
	if c != 0 {
		return nil, c
	}
	before := d.steps
	var g Geometry
	switch t {
	case 1:
		ps, c := d.geoPath(mode, kindLine)
		if c != 0 {
			return nil, c
		}
		g = LineString{Coordinates: ps}
	case 2:
		rings, c := d.polygon(mode)
		if c != 0 {
			return nil, c
		}
		g = Polygon{Coordinates: rings}
	case 3:
		ps, c := d.geoPath(mode, kindPoints)
		if c != 0 {
			return nil, c
		}
		g = MultiPoint{Coordinates: ps}
	case 4:
		n, c := r.bounded()
		if c != 0 {
			return nil, c
		}
		lines := make([][]Position, 0, parts(n, r.end-r.pos))
		for i := 0; i < n; i++ {
			line, c := d.geoPath(mode, kindLine)
			if c != 0 {
				return nil, c
			}
			lines = append(lines, line)
		}
		g = MultiLineString{Coordinates: lines}
	default:
		n, c := r.bounded()
		if c != 0 {
			return nil, c
		}
		polys := make([][][]Position, 0, parts(n, r.end-r.pos))
		for i := 0; i < n; i++ {
			poly, c := d.polygon(mode)
			if c != 0 {
				return nil, c
			}
			polys = append(polys, poly)
		}
		g = MultiPolygon{Coordinates: polys}
	}
	// A mode predicts steps; one with none to predict must be 0 (SPEC.md
	// section 4).
	if mode != 0 && d.steps == before {
		return nil, CodeNonCanonical
	}
	return g, 0
}

// decode decodes the string s, or the binary value b when bin is true.
func (d *decoder) decode(s string, b []byte, bin bool, l limits) (Geometry, Code) {
	d.slab, d.pslab = nil, nil
	n := len(s)
	if bin {
		n = len(b)
	}
	if c := d.begin(n, bin, l); c != 0 {
		return nil, c
	}
	t, c := d.header(s, b, false)
	if c != 0 {
		return nil, c
	}
	d.stride, d.latIdx, d.lngIdx = 2+d.nx, 1, 0
	g, c := d.body(t, 0)
	if c != 0 {
		return nil, c
	}
	if c := d.end(); c != 0 {
		return nil, c
	}
	return g, 0
}

// line decodes a LineString string, or binary value when bin is true, into
// d.flat, latitude first, and returns the number of points. It counts and
// refuses exactly as decode does.
func (d *decoder) line(s string, b []byte, bin bool, l limits) (int, Code) {
	n := len(s)
	if bin {
		n = len(b)
	}
	if c := d.begin(n, bin, l); c != 0 {
		return 0, c
	}
	if _, c := d.header(s, b, true); c != 0 {
		return 0, c
	}
	d.stride, d.latIdx, d.lngIdx = 2+d.nx, 0, 1
	if d.counting {
		if c := d.take(1); c != 0 {
			return 0, c
		}
	}
	mode, c := d.r.mode()
	if c != 0 {
		return 0, c
	}
	if d.flat == nil {
		d.flat = make([]float64, 0, 64)
	}
	flat, total, c := d.path(mode, kindLine, d.flat[:0])
	if c != 0 {
		return 0, c
	}
	d.flat = flat
	if mode != 0 && d.steps == 0 {
		return 0, CodeNonCanonical
	}
	if c := d.end(); c != 0 {
		return 0, c
	}
	return total, 0
}

// ---------------------------------------------------------------- API

// The decoder's limits by default (SPEC.md section 14), and the value of
// a limit that takes anything.
const (
	DefaultMaxLength    = 1 << 24 // 16,777,216 bytes of a string or a value
	DefaultMaxPositions = 1 << 20 // 1,048,576 positions
	NoLimit             = math.MaxInt
)

// maxChars is the most characters this decoder reads whatever the caller
// asks: past it, bit positions and the bounds rule's products wouldn't fit
// an int on a 32-bit platform. It's 2^26 there and 2^58 on 64-bit ones.
const maxChars = math.MaxInt >> 5

// maxBytes is the most bytes of a binary value this decoder reads: as many
// bits as maxChars characters.
const maxBytes = maxChars / 4 * 3

// DecodeOptions are what a caller asks of a decoder (SPEC.md sections 12 and
// 14). The zero value is the defaults: no check required, at most
// DefaultMaxLength bytes and DefaultMaxPositions positions. Its
// methods decode with these options; Decode and the other functions of the
// package are the same with the zero value.
type DecodeOptions struct {
	// RequireChecksum refuses a string that has no check, short or full,
	// with CHECKSUM. A program that writes its strings with a check should
	// read them this way: damage to the first characters can turn a string
	// with a check into one without.
	RequireChecksum bool
	// MaxLength is the most UTF-8 bytes a string may have, which for a
	// string of the base64url alphabet is its characters, and MaxPositions
	// the most it may hold: its positions, the first one of a closed path
	// again, and one for each path, polygon and geometry, counted as
	// SPEC.md section 14 says. A string over either is refused with
	// LIMIT_EXCEEDED. Nil is the default, Limit(n) a limit of n from 0 up,
	// and Limit(NoLimit) none. A negative limit is an error. For a binary
	// value MaxLength counts bytes (SPEC.md section 23.4), and the same
	// default applies.
	MaxLength    *int
	MaxPositions *int
}

// Limit returns a pointer to n, for DecodeOptions.MaxLength and
// MaxPositions.
func Limit(n int) *int { return &n }

type limits struct {
	needCheck      bool
	maxLen, maxPos int
}

var defaultLimits = limits{maxLen: DefaultMaxLength, maxPos: DefaultMaxPositions}

func (o *DecodeOptions) limits() (limits, error) {
	l := defaultLimits
	l.needCheck = o.RequireChecksum
	if o.MaxLength != nil {
		l.maxLen = *o.MaxLength
	}
	if o.MaxPositions != nil {
		l.maxPos = *o.MaxPositions
	}
	if l.maxLen < 0 || l.maxPos < 0 {
		return l, fmt.Errorf("%w: MaxLength and MaxPositions must be 0 or more", ErrInvalidOptions)
	}
	return l, nil
}

// Decode turns a geotini string back into a geometry, with positions in
// GeoJSON order: longitude, latitude, then Z and M when the string has them.
// The precision travels in the string. Each number is the integer in the
// string divided by 10^precision, one correctly rounded float64 division, so
// the values are exactly what the JavaScript decoder returns.
//
// A string that breaks a rule of the format is refused with an Error whose
// Code says which rule (SPEC.md section 14). Decode never panics, and its
// output is at most 24 points per character of input. It takes the default
// limits; DecodeOptions sets others.
func Decode(s string) (Geometry, error) {
	return decodeGeometry(s, nil, false, defaultLimits)
}

// Decode is the package's Decode with these options.
func (o DecodeOptions) Decode(s string) (Geometry, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeGeometry(s, nil, false, l)
}

func decodeGeometry(s string, val []byte, bin bool, l limits) (Geometry, error) {
	d := getDecoder()
	g, c := d.decode(s, val, bin, l)
	putDecoder(d)
	if c != 0 {
		return nil, c.err()
	}
	return g, nil
}

// DecodeLine decodes a LineString string into [lat, lng] points, the
// polyline order. Any other geometry type is refused with WRONG_TYPE. Z and
// M values, if the string has them, are left out; DecodeLinePositions keeps
// them.
func DecodeLine(s string) ([][2]float64, error) {
	return decodeLine(s, nil, false, defaultLimits)
}

// DecodeLine is the package's DecodeLine with these options.
func (o DecodeOptions) DecodeLine(s string) ([][2]float64, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeLine(s, nil, false, l)
}

func decodeLine(s string, val []byte, bin bool, l limits) ([][2]float64, error) {
	d := getDecoder()
	total, c := d.line(s, val, bin, l)
	if c != 0 {
		putDecoder(d)
		return nil, c.err()
	}
	out := make([][2]float64, total)
	flat, st := d.flat, d.stride
	if st == 2 {
		for i := range out {
			out[i] = [2]float64{flat[2*i], flat[2*i+1]}
		}
	} else {
		for i := range out {
			out[i] = [2]float64{flat[i*st], flat[i*st+1]}
		}
	}
	putDecoder(d)
	return out, nil
}

// DecodeLinePositions is DecodeLine with Z and M kept: each position is
// latitude, longitude, then Z and M when the string has them.
func DecodeLinePositions(s string) ([]Position, error) {
	return decodeLinePositions(s, nil, false, defaultLimits)
}

// DecodeLinePositions is the package's DecodeLinePositions with these
// options.
func (o DecodeOptions) DecodeLinePositions(s string) ([]Position, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeLinePositions(s, nil, false, l)
}

func decodeLinePositions(s string, val []byte, bin bool, l limits) ([]Position, error) {
	d := getDecoder()
	total, c := d.line(s, val, bin, l)
	if c != 0 {
		putDecoder(d)
		return nil, c.err()
	}
	flat := make([]float64, total*d.stride)
	copy(flat, d.flat)
	ps := positions(flat, total, d.stride)
	putDecoder(d)
	return ps, nil
}
