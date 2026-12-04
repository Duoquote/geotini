package geotini

import (
	"encoding/binary"
	"fmt"
	"math"
	"math/bits"
	"sync"
)

// Favor picks an encoder. Every one writes a valid string that decodes to
// the same numbers; they differ in the coding choices they make (SPEC.md
// section 16.3), so in length and in speed.
type Favor uint8

const (
	// FavorDefault is the default encoder, the JavaScript package's: it
	// picks a predictor mode from samples and Rice parameters from
	// estimates. Its strings are about 1% longer than FavorSize's, and
	// what it writes may change between releases.
	FavorDefault Favor = iota
	// FavorSize is the canonical encoder of SPEC.md section 16.4: for a
	// geometry and its options, one string, the same in every
	// implementation of the format. It's slower. Wide strings and strings
	// with Z or M always come from it.
	FavorSize
	// FavorSpeed encodes faster, with strings 3 to 4% longer than the
	// default's. What it writes may change between releases.
	FavorSpeed
)

// Checksum is the check a string ends in (SPEC.md section 12): a CRC-32C
// of its characters, so a damaged copy is refused instead of decoding to
// some other geometry. A reader that expects a check should require it,
// with DecodeOptions.RequireChecksum.
type Checksum uint8

const (
	// ChecksumNone writes no check.
	ChecksumNone Checksum = iota
	// ChecksumShort writes the 12 most significant bits of the CRC in 2
	// more characters.
	ChecksumShort
	// ChecksumFull writes all 32 bits of the CRC in 6 more characters.
	ChecksumFull
)

// Options are the encoding options. The zero value is precision 0, whole
// degrees, which is rarely what you want: Precision 5 keeps about a metre,
// like Google's polyline format, 6 about 10 cm and 7 about a centimetre.
// (In JavaScript, a precision that's left out is 5; a Go int can't be left
// out.)
type Options struct {
	// Precision is the number of decimals kept for longitude and latitude,
	// 0 to 15. Rounding is half away from zero.
	Precision int
	// ZPrecision and MPrecision are the decimals kept for Z and M, 0 to 15.
	// Nil means the same as Precision. Prec makes the pointer.
	ZPrecision *int
	MPrecision *int
	// Checksum is the check the string ends in: ChecksumNone (the zero
	// value), ChecksumShort or ChecksumFull.
	Checksum Checksum
	// Favor picks the encoder.
	Favor Favor
}

// Prec returns a pointer to p, for Options.ZPrecision and MPrecision.
func Prec(p int) *int { return &p }

// resolve checks the options: a value that's given must be one of its
// values, and is never read as a default.
func (o *Options) resolve() (prec, zp, mp int, err error) {
	prec, zp, mp = o.Precision, o.Precision, o.Precision
	if o.ZPrecision != nil {
		zp = *o.ZPrecision
	}
	if o.MPrecision != nil {
		mp = *o.MPrecision
	}
	if prec < 0 || prec > 15 || zp < 0 || zp > 15 || mp < 0 || mp > 15 {
		return 0, 0, 0, fmt.Errorf("%w: precision must be 0 to 15", ErrInvalidOptions)
	}
	if o.Favor > FavorSpeed {
		return 0, 0, 0, fmt.Errorf("%w: unknown Favor %d", ErrInvalidOptions, o.Favor)
	}
	if o.Checksum > ChecksumFull {
		return 0, 0, 0, fmt.Errorf("%w: unknown Checksum %d", ErrInvalidOptions, o.Checksum)
	}
	return prec, zp, mp, nil
}

// Tuning constants of the JavaScript encoder. They're variables on purpose:
// expressions like 1 - emaMin must be computed in float64 at run time, as
// JavaScript does, not exactly by the Go compiler.
var (
	slopeMin = 0.08
	orthoMin = 0.05
	emaMin   = 0.015
	hope0    = 0.06
	hope1    = 0.08
	clearMin = 0.02
	seventh  = 1.0 / 7
	roundH   = 0.49999999999999994
)

// i32h: a coordinate whose |x * 10^p| is below it rounds into 32 bits,
// which the fast encoders need. A constant keeps quantize small enough to
// inline into the loops that collect positions.
const i32h = 2147483647.5

const (
	sampleMin = 64
	sampleMax = 160
	slopeFrom = 4
)

// invN[n] is ceil(65536 / n).
var invN = func() (t [40]int) {
	for n := 1; n < len(t); n++ {
		t[n] = (65536 + n - 1) / n
	}
	return
}()

// encoder holds the state of the JavaScript encoder's module-level
// variables, so encoders can run in parallel.
type encoder struct {
	w    bitWriter
	text []byte
	bin  bool // finish writes a binary value into text, not a string

	qa, qb     []int32 // rounded latitude and longitude of every collected position
	ps, pm, pc []int   // per path: first index in qa, coded points, closed (0 or 1)
	win        []int

	z  [192]uint32 // residuals, at the offsets of the JavaScript Z array
	st [8]int32    // predictor state carried between blocks
	ls [6]int      // bit lengths of the last block, per mode (3 is the slope minor axis)

	eopen      int
	estart     bool
	elat, elng int32
	ek1, ek2   int
	pi         int
	kbits      int
	qbK        int
	rk1, rk2   int
	orN1, orN2 int
	orK1, orK2 int
	orSteps    int
	hm, hl, hr int
	bad        bool // a count past the format's limit

	canon canon // the canonical encoder's state
}

var encoderPool = sync.Pool{New: func() any {
	return &encoder{qa: make([]int32, 0, 1024), qb: make([]int32, 0, 1024)}
}}

func getEncoder() *encoder { return encoderPool.Get().(*encoder) }

func putEncoder(e *encoder) {
	if cap(e.qa) > keepBytes/4 {
		e.qa, e.qb = make([]int32, 0, 1024), make([]int32, 0, 1024)
	}
	if cap(e.w.buf) > keepBytes {
		e.w.buf = nil
	}
	if cap(e.text) > keepBytes {
		e.text = nil
	}
	if cap(e.ps) > keepBytes/8 {
		e.ps, e.pm, e.pc = nil, nil, nil
	}
	if c := &e.canon; cap(c.ca) > keepBytes/8 || cap(c.r1) > keepBytes/8 || cap(c.paths) > keepBytes/32 {
		e.canon = canon{}
	}
	encoderPool.Put(e)
}

func clz(x uint32) int { return bits.LeadingZeros32(x) }

// cls is the cost of a Rice-T6 quotient's class and extra part, in bits.
func cls(q uint32) int {
	if q < 6 {
		return int(q)
	}
	return 2*(31-clz(q-2)) + 4
}

// paramCost is the size of a Rice parameter k after pk, with width 5.
func paramCost(k, pk int) int {
	q := 2 * (k - pk)
	if k < pk {
		q = 2*(pk-k) - 1
	}
	if q < 8 {
		return q + 1
	}
	return 13
}

// quantize rounds a scaled pair the way the JavaScript fast paths do. It
// fails for anything the fast paths leave to the canonical encoder: NaN,
// infinities and integers outside 32 bits.
//
// The products are converted explicitly: the Go spec lets a compiler fuse
// x*f + roundH into one multiply-add without rounding the product, and on
// arm64, ppc64le, s390x and riscv64 it does, which turned 48.05 at
// precision 1 into 480 instead of JavaScript's 481. A conversion forces
// the rounding. TestNoFusedMultiplyAdd checks the compiled code.
func quantize(x, y, f float64) (int32, int32, bool) {
	x = float64(x * f)
	y = float64(y * f)
	if !(x < i32h && x > -i32h && y < i32h && y > -i32h) {
		return 0, 0, false
	}
	return roundJS(x), roundJS(y), true
}

func roundJS(x float64) int32 {
	if x < 0 {
		return int32(x - roundH)
	}
	return int32(x + roundH)
}

// ---------------------------------------------------------------- collecting

func (e *encoder) resetCollect() {
	e.qa, e.qb = e.qa[:0], e.qb[:0]
	e.ps, e.pm, e.pc = e.ps[:0], e.pm[:0], e.pc[:0]
	e.eopen = 0
	e.bad = false
}

func (e *encoder) addEntry(at, n, kind int) {
	closed := 0
	if kind != kindPoints && n > 1 && e.qa[at] == e.qa[at+n-1] && e.qb[at] == e.qb[at+n-1] {
		closed = 1
	}
	if kind == kindRing && closed == 0 {
		e.eopen = 1
	}
	e.ps = append(e.ps, at)
	e.pm = append(e.pm, n-closed)
	e.pc = append(e.pc, closed)
}

func (e *encoder) addPath(points []Position, kind int, f float64) bool {
	at := len(e.qa)
	for _, pt := range points {
		if len(pt) != 2 {
			return false
		}
		lat, lng, ok := quantize(pt[1], pt[0], f)
		if !ok {
			return false
		}
		e.qa = append(e.qa, lat)
		e.qb = append(e.qb, lng)
	}
	e.addEntry(at, len(points), kind)
	return true
}

func (e *encoder) addLine(points [][2]float64, f float64) bool {
	for _, pt := range points {
		lat, lng, ok := quantize(pt[0], pt[1], f)
		if !ok {
			return false
		}
		e.qa = append(e.qa, lat)
		e.qb = append(e.qb, lng)
	}
	e.addEntry(0, len(points), kindLine)
	return true
}

// deref turns a pointer geometry into its value.
func deref(g Geometry) Geometry {
	switch g := g.(type) {
	case *Point:
		if g != nil {
			return *g
		}
	case *MultiPoint:
		if g != nil {
			return *g
		}
	case *LineString:
		if g != nil {
			return *g
		}
	case *MultiLineString:
		if g != nil {
			return *g
		}
	case *Polygon:
		if g != nil {
			return *g
		}
	case *MultiPolygon:
		if g != nil {
			return *g
		}
	case *GeometryCollection:
		if g != nil {
			return *g
		}
	default:
		return g
	}
	return nil
}

func typeIndex(g Geometry) int {
	switch g.(type) {
	case Point:
		return 0
	case LineString:
		return 1
	case Polygon:
		return 2
	case MultiPoint:
		return 3
	case MultiLineString:
		return 4
	case MultiPolygon:
		return 5
	case GeometryCollection:
		return 6
	}
	return -1
}

// collect is collectGeo: it rounds every position into qa and qb, and fails
// for anything the fast encoder can't take.
func (e *encoder) collect(g Geometry, depth int, f float64) bool {
	switch g := deref(g).(type) {
	case Point:
		if len(g.Coordinates) == 0 {
			return true
		}
		if len(g.Coordinates) != 2 {
			return false
		}
		lat, lng, ok := quantize(g.Coordinates[1], g.Coordinates[0], f)
		if !ok {
			return false
		}
		e.qa = append(e.qa, lat)
		e.qb = append(e.qb, lng)
		e.addEntry(len(e.qa)-1, 1, kindPoints)
		return true
	case LineString:
		return e.addPath(g.Coordinates, kindLine, f)
	case MultiPoint:
		return e.addPath(g.Coordinates, kindPoints, f)
	case MultiLineString:
		for _, l := range g.Coordinates {
			if !e.addPath(l, kindLine, f) {
				return false
			}
		}
		return true
	case Polygon:
		for _, r := range g.Coordinates {
			if !e.addPath(r, kindRing, f) {
				return false
			}
		}
		return true
	case MultiPolygon:
		for _, p := range g.Coordinates {
			for _, r := range p {
				if !e.addPath(r, kindRing, f) {
					return false
				}
			}
		}
		return true
	case GeometryCollection:
		if depth >= maxDepth {
			return false
		}
		for _, m := range g.Geometries {
			if !e.collect(m, depth+1, f) {
				return false
			}
		}
		return true
	}
	return false
}

// ---------------------------------------------------------------- residuals

// pairedValues computes the delta, d2 and ema residuals of cnt steps from
// qa[i] on, for the mode picker.
func (e *encoder) pairedValues(i, cnt int, isFirst, withEma bool) {
	qa, qb, z := e.qa, e.qb, &e.z
	va, vb, ea, eb := e.st[0], e.st[1], e.st[2], e.st[3]
	pa, pb := qa[i-1], qb[i-1]
	l0, l1, l4 := 0, 0, 0
	for j := 0; j < cnt; j, i = j+1, i+1 {
		a, b := qa[i], qb[i]
		da, db := a-pa, b-pb
		pa, pb = a, b
		x, y := zig32(da), zig32(db)
		z[j], z[cnt+j] = x, y
		l0 += 64 - clz(x) - clz(y)
		x, y = zig32(da-va), zig32(db-vb)
		va, vb = da, db
		z[32+j], z[32+cnt+j] = x, y
		l1 += 64 - clz(x) - clz(y)
		if withEma {
			x, y = zig32(da-ea), zig32(db-eb)
			if isFirst && j == 0 {
				ea, eb = da, db
			} else {
				ea, eb = (ea+da)>>1, (eb+db)>>1
			}
			z[64+j], z[64+cnt+j] = x, y
			l4 += 64 - clz(x) - clz(y)
		}
	}
	e.st[0], e.st[1], e.st[2], e.st[3] = va, vb, ea, eb
	e.ls[0], e.ls[1], e.ls[4] = l0, l1, l4
}

// pairedOne computes the residuals of one paired mode at offset o.
func (e *encoder) pairedOne(o, mode, i, cnt int, isFirst bool) {
	qa, qb, z := e.qa, e.qb, &e.z
	o2 := o + cnt
	va, vb := e.st[0], e.st[1]
	pa, pb := qa[i-1], qb[i-1]
	l := 0
	for j := 0; j < cnt; j, i = j+1, i+1 {
		a, b := qa[i], qb[i]
		da, db := a-pa, b-pb
		pa, pb = a, b
		var x, y int32
		switch mode {
		case 4:
			x, y = da-va, db-vb
			if isFirst && j == 0 {
				va, vb = da, db
			} else {
				va, vb = (va+da)>>1, (vb+db)>>1
			}
		case 1:
			x, y = da-va, db-vb
			va, vb = da, db
		default:
			x, y = da, db
			va, vb = da, db
		}
		zx, zy := zig32(x), zig32(y)
		z[o+j], z[o2+j] = zx, zy
		l += 64 - clz(zx) - clz(zy)
	}
	e.st[0], e.st[1] = va, vb
	e.ls[mode] = l
}

// slopeValues computes the slope-fold (96), slope-lin (112) and minor-axis
// (128) residuals of cnt steps from qa[i] on.
func (e *encoder) slopeValues(i, cnt int, isFirst bool) {
	qa, qb, z := e.qa, e.qb, &e.z
	sw, s, g, pM := e.st[4], e.st[5], e.st[6], e.st[7]
	pa, pb := qa[i-1], qb[i-1]
	l2, l5, lm := 0, 0, 0
	for j := 0; j < cnt; j, i = j+1, i+1 {
		a, b := qa[i], qb[i]
		da, db := a-pa, b-pb
		pa, pb = a, b
		if isFirst && j == 0 {
			x, y := zig32(da), zig32(db)
			z[96], z[112], z[128] = x, x, y
			sw = 0
			if abs32(db) >= abs32(da) {
				sw = -1
			}
			dM, dm := da, db
			if sw != 0 {
				dM, dm = db, da
			}
			s, pM, g = divSlope(dm, dM), dM, 0
			if dM != 0 {
				g = dM >> 31
			}
			continue
		}
		dM, dm := da, db
		if sw != 0 {
			dM, dm = db, da
		}
		ev := dm - ((dM*s + 2048) >> 12)
		ez := zig32(ev)
		z[128+j] = ez
		lm += 32 - clz(ez)
		fz := fold7(dM, g)
		z[96+j] = fz
		l2 += 32 - clz(fz)
		lz := zig32(dM - pM)
		z[112+j] = lz
		l5 += 32 - clz(lz)
		pM = dM
		adm, adM := abs32(dm), abs32(dM)
		if adm > adM {
			sw = ^sw
			s = divSlope(dM, dm)
			pM = dm
		} else if ev != 0 && dM != 0 {
			ds := divSlope(ev, dM)
			if adM < 4 {
				ds >>= 1
			}
			s += ds
		}
		if pM != 0 {
			g = pM >> 31
		}
	}
	e.st[4], e.st[5], e.st[6], e.st[7] = sw, s, g, pM
	e.ls[2], e.ls[5], e.ls[3] = l2, l5, lm
}

// fold7 is the fold of SPEC.md section 9.3, of the major step dM made
// positive when it keeps its direction g. Below -2^29 it's the fold of
// u + 2^32, which the decoder wraps back. The default encoder divides by 7
// with a double, like JavaScript's.
func fold7(dM, g int32) uint32 {
	u := (dM ^ g) - g
	switch {
	case u < -536870912:
		w := uint32(u)
		return w + w/7
	case u < 0:
		return uint32((^u)*8 + 7)
	}
	return uint32(u) + uint32(int32(float64(u)*seventh))
}

// ---------------------------------------------------------------- Rice parameters

// quickBits estimates a block's cost from its average bit length and the
// parameter one up, and leaves the parameter in qbK.
func (e *encoder) quickBits(off, n, length int, isPaired, allowZero bool) int {
	if length == 0 {
		switch {
		case isPaired:
			e.qbK = -2
			return 4
		case allowZero:
			e.qbK = -1
			return 2
		}
		e.qbK = 0
		return n + 1
	}
	k := ((length+n>>1)*invN[n])>>16 - 1
	k = min(max(k, 0), kMaxNarrow-1)
	ca, cb := 0, 0
	for i := off; i < off+n; i++ {
		q := e.z[i] >> uint(k)
		ca += cls(q)
		cb += cls(q >> 1)
	}
	if cb+n < ca {
		e.qbK = k + 1
		return n*(k+2) + cb
	}
	e.qbK = k
	return n*(k+1) + ca
}

// chooseK picks a block's Rice parameter: by estimate (mf 0, the default)
// or by a cheaper estimate (mf 1, speed). The cost goes to kbits.
func (e *encoder) chooseK(off, n, pk, length int, isPaired, allowZeroMinor bool, mf int) int {
	z := &e.z
	end := off + n
	if length == 0 {
		cK0 := 13
		if pk == 0 {
			cK0 = 1
		} else if pk <= 4 {
			cK0 = 2 * pk
		}
		cK0 += n
		c2, c1 := 13, 13 // -2 and -1 in the long form past what the short one reaches
		if pk <= 2 {
			c2 = 2 * (pk + 2)
		}
		if pk <= 3 {
			c1 = 2 * (pk + 1)
		}
		if isPaired && c2 < cK0 {
			e.kbits = c2
			return -2
		}
		if allowZeroMinor && c1 < cK0 {
			e.kbits = c1
			return -1
		}
		e.kbits = cK0
		return 0
	}
	best, bk := 1_000_000_000, 0
	k0 := ((length+n>>1)*invN[n])>>16 - 1
	k0 = min(max(k0, 0), kMaxNarrow-1)
	switch mf {
	case 1:
		ca, cb := 0, 0
		for i := off; i < end; i++ {
			q := z[i] >> uint(k0)
			ca += cls(q)
			cb += cls(q >> 1)
		}
		ca += n*(k0+1) + paramCost(k0, pk)
		cb += n*(k0+2) + paramCost(k0+1, pk)
		if cb < ca {
			e.kbits = cb
			return k0 + 1
		}
		e.kbits = ca
		return k0
	default:
		var all uint32
		var total int32
		ca, cb := 0, 0
		for i := off; i < end; i++ {
			v := z[i]
			all |= v
			total += int32(v)
			q := v >> uint(k0)
			ca += cls(q)
			cb += cls(q >> 1)
		}
		ca += n*(k0+1) + paramCost(k0, pk)
		cb += n*(k0+2) + paramCost(k0+1, pk)
		if cb < ca {
			best, bk = cb, k0+1
		} else {
			best, bk = ca, k0
		}
		if all>>uint(k0+4) != 0 {
			mean := float64(total) / float64(n)
			if all>>26 != 0 {
				mean = 0
				for i := off; i < end; i++ {
					mean += float64(z[i])
				}
				mean /= float64(n)
			}
			kv := 0
			if mean >= 1 {
				kv = 31 - clz(jsToUint32(mean))
			}
			kv = min(kv, kMaxNarrow)
			if kv > k0+1 {
				c := n*(kv+1) + paramCost(kv, pk)
				for i := off; i < end && c < best; i++ {
					c += cls(z[i] >> uint(kv))
				}
				if c < best {
					best, bk = c, kv
				}
			}
		}
	}
	if isPaired && pk <= 2 && length <= n>>1>>1 {
		cnt := n >> 1
		cSp := 2*(pk+1) + cnt
		for i := 0; i < cnt && cSp < best; i++ {
			a, b := z[off+i], z[off+cnt+i]
			if a|b == 0 {
				continue
			}
			if a == 0 {
				b--
			}
			cSp += 2 + cls(a) + cls(b)
		}
		if cSp+3 < best {
			best, bk = cSp, -1
		}
	}
	e.kbits = best
	return bk
}

// putBlock writes cnt residuals from z[o1] and z[o2] with parameters k1 and
// k2: a sparse block for k1 = -1, nothing for -2, single values for k2 < 0.
func (e *encoder) putBlock(o1, o2, cnt, k1, k2 int) {
	z, w := &e.z, &e.w
	switch {
	case k1 == -2:
		return
	case k1 == -1:
		var mask uint64
		for j := 0; j < cnt; j++ {
			mask <<= 1
			if z[o1+j]|z[o2+j] != 0 {
				mask |= 1
			}
		}
		w.put(cnt, mask)
		for j := 0; j < cnt; j++ {
			a, b := z[o1+j], z[o2+j]
			if a|b != 0 {
				if a == 0 {
					b--
				}
				w.putPair(uint64(a), uint64(b), 0, 0)
			}
		}
	case k2 < 0:
		for j := 0; j < cnt; j++ {
			w.putSingle(uint64(z[o1+j]), k1)
		}
	default:
		// The common pair, both classes below 6 and at most 32 bits, goes
		// straight into a local copy of the writer's state.
		acc, n, buf := w.acc, w.n, w.buf
		uk1, uk2 := uint(k1)&31, uint(k2)&31
		m1, m2 := uint32(1)<<uk1-1, uint32(1)<<uk2-1
		for j := 0; j < cnt; j++ {
			z1, z2 := z[o1+j], z[o2+j]
			q1, q2 := z1>>uk1, z2>>uk2
			if q1 < 6 && q2 < 6 {
				if nb := uint(q1+q2+2) + uk1 + uk2; nb <= 32 {
					v := uint64(1<<(q2+1)|1)<<(uk1+uk2) | uint64(z1&m1)<<uk2 | uint64(z2&m2)
					acc = acc<<(nb&63) | v
					n += nb
					if n >= 32 {
						n -= 32
						buf = binary.BigEndian.AppendUint32(buf, uint32(acc>>(n&63)))
					}
					continue
				}
			}
			w.acc, w.n, w.buf = acc, n, buf
			w.putPair(uint64(z1), uint64(z2), k1, k2)
			acc, n, buf = w.acc, w.n, w.buf
		}
		w.acc, w.n, w.buf = acc, n, buf
	}
}

// ---------------------------------------------------------------- mode 3 (ortho)

func (e *encoder) emitOrthoBlock(cnt, i, n int, closingK2 bool, rk1, rk2 int) {
	z, w := &e.z, &e.w
	p1, p2 := 0, 0
	for j := 0; j < cnt; j++ {
		idx := i + j
		switch {
		case idx == 0:
			w.putPair(uint64(z[144+p1]), uint64(z[145+p1]), rk1, rk1)
			p1 += 2
		case closingK2 && idx == n-1:
			if rk2 >= 0 {
				w.putPair(uint64(z[162+p2]), uint64(z[163+p2]), rk2, rk2)
			}
			p2 += 2
		case rk2 < 0:
			w.putSingle(uint64(z[144+p1]), rk1)
			p1++
			p2++
		default:
			w.putPair(uint64(z[144+p1]), uint64(z[162+p2]), rk1, rk2)
			p1++
			p2++
		}
	}
}

// orthoHope is the cheap right-angle test that decides whether ortho is
// worth trying. It's double arithmetic in JavaScript, so it is here too.
func (e *encoder) orthoHope(at, m, prec int) bool {
	qa, qb := e.qa, e.qb
	c2 := float64(cos2Spec(int64(qa[at]), prec)) * (1.0 / 4096)
	d := func(t int, q []int32) int64 { return int64(q[t+1]) - int64(q[t]) }
	da1, db1 := d(at, qa), d(at, qb)
	da2, db2 := d(at+1, qa), d(at+1, qb)
	if int32(da1)|int32(db1) == 0 || right(da1, db1, da2, db2, c2) {
		return true
	}
	if m >= 5 {
		da3, db3 := d(at+2, qa), d(at+2, qb)
		if right(da2, db2, da3, db3, c2) {
			return true
		}
	}
	return false
}

// right is |a1*a2 + b1*b2*c2| <= |a1*b2 - b1*a2| * 0.7, rounded at every
// step like JavaScript (the conversions stop Go from fusing a multiply and
// an add).
func right(a1, b1, a2, b2 int64, c2 float64) bool {
	x1, y1, x2, y2 := float64(a1), float64(b1), float64(a2), float64(b2)
	dot := math.Abs(float64(x1*x2) + float64(float64(y1*y2)*c2))
	cross := float64(math.Abs(float64(x1*y2)-float64(y1*x2)) * 0.7)
	return dot <= cross
}

// orthoPath prices, and with emit writes, the blocks of a path in mode 3.
func (e *encoder) orthoPath(at, m, closed, prec, ck1, ck2, mf int, emit, quickOnly bool, maxSteps int) int {
	qa, qb, z := e.qa, e.qb, &e.z
	n := m - 1
	lat0, lng0 := qa[at], qb[at]
	var fr orthoFrame
	fr.c2 = cos2Spec(int64(lat0), prec)
	c2s := fr.c2 >> 4
	if m == 4 && closed == 1 {
		e.orSteps = 3
		da1, db1 := qa[at+1]-lat0, qb[at+1]-lng0
		da2, db2 := qa[at+2]-qa[at+1], qb[at+2]-qb[at+1]
		da3, db3 := qa[at+3]-qa[at+2], qb[at+3]-qb[at+2]
		ua, ub := da1, db1
		for abs32(ua) >= 262144 || abs32(ub) >= 262144 {
			ua >>= 1
			ub >>= 1
		}
		fva := -((fr.c2*ub + 2048) >> 12)
		fvb := ua
		swV := abs32(fvb) >= abs32(fva)
		var sV int32
		if swV {
			sV = divSlope(fva, fvb)
		} else {
			sV = divSlope(fvb, fva)
		}
		dM, dm := da2, db2
		if swV {
			dM, dm = db2, da2
		}
		ev := dm - ((dM*sV + 2048) >> 12)
		ea, eb := da3+da1, db3+db1
		z0a, z0b, z1a := zig32(da1), zig32(db1), zig32(dM)
		z1b, z2a, z2b := zig32(ev), zig32(ea), zig32(eb)
		z[144], z[145], z[146], z[162], z[163], z[164] = z0a, z0b, z1a, z1b, z2a, z2b
		l1 := 96 - clz(z0a) - clz(z0b) - clz(z1a)
		l2 := 96 - clz(z1b) - clz(z2a) - clz(z2b)
		if quickOnly {
			return e.quickBits(144, 3, l1, false, false) + e.quickBits(162, 3, l2, false, true) + 2
		}
		rk1 := e.chooseK(144, 3, ck1, l1, false, false, mf)
		cost := e.kbits
		rk2 := e.chooseK(162, 3, ck2, l2, false, true, mf)
		cost += e.kbits
		e.orN1, e.orN2, e.orK1, e.orK2 = 3, 3, rk1, rk2
		e.rk1, e.rk2 = rk1, max(rk2, 0)
		if emit {
			e.w.putParam(rk1, ck1, 5)
			e.w.putParam(rk2, ck2, 5)
			e.emitOrthoBlock(3, 0, 3, true, rk1, rk2)
		}
		return cost
	}
	closingK2 := closed == 1 && m >= 4
	lim := min(maxSteps, n)
	var maxL1 int64
	nextV := true
	cost, k1, k2 := 0, ck1, ck2
	e.orSteps = 0
	for i := 0; i < lim; i += blockSize {
		cnt := min(blockSize, n-i)
		e.orSteps += cnt
		n1, n2, l1, l2 := 0, 0, 0, 0
		for j := 0; j < cnt; j++ {
			idx := i + j
			pi := at + 1 + idx
			da, db := qa[pi]-qa[pi-1], qb[pi]-qb[pi-1]
			switch {
			case idx == 0:
				za, zb := zig32(da), zig32(db)
				z[144+n1], z[145+n1] = za, zb
				n1 += 2
				l1 += 64 - clz(za) - clz(zb)
				fr.set(da, db)
				maxL1 = abs32(da) + abs32(db)
				nextV = true
			case closingK2 && idx == n-1:
				fsw, fs := fr.swU, fr.sU
				if nextV {
					fsw, fs = fr.swV, fr.sV
				}
				pA, pB := int32(256), fs>>4
				if fsw {
					pA, pB = fs>>4, 256
				}
				wB := (c2s*pB + 128) >> 8
				denom := float64(pA*pA + wB*pB)
				num := int64(lat0-qa[pi-1])*int64(pA) + int64(lng0-qb[pi-1])*int64(wB)
				ea := da - jsToInt32(math.Trunc(float64(num*int64(pA))/denom))
				eb := db - jsToInt32(math.Trunc(float64(num*int64(pB))/denom))
				za, zb := zig32(ea), zig32(eb)
				z[162+n2], z[163+n2] = za, zb
				n2 += 2
				l2 += 64 - clz(za) - clz(zb)
			default:
				fsw, fs := fr.swU, fr.sU
				if nextV {
					fsw, fs = fr.swV, fr.sV
				}
				dM, dm := da, db
				if fsw {
					dM, dm = db, da
				}
				ev := dm - ((dM*fs + 2048) >> 12)
				za, zb := zig32(dM), zig32(ev)
				z[144+n1] = za
				z[162+n2] = zb
				n1++
				n2++
				l1 += 32 - clz(za)
				l2 += 32 - clz(zb)
				wasU := !nextV
				if ev != 0 {
					osw, os := fr.swV, fr.sV
					if nextV {
						osw, os = fr.swU, fr.sU
					}
					oM, om := da, db
					if osw {
						oM, om = db, da
					}
					oerr := om - ((oM*os + 2048) >> 12)
					stayed := abs32(ev) <= abs32(oerr)
					wasU = stayed
					if nextV {
						wasU = !stayed
					}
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
			}
		}
		if quickOnly {
			if n1 > 0 {
				cost += e.quickBits(144, n1, l1, false, false) + 1
			}
			if n2 > 0 {
				cost += e.quickBits(162, n2, l2, false, true) + 1
			}
			continue
		}
		rk1, rk2 := k1, k2
		if n1 > 0 {
			rk1 = e.chooseK(144, n1, k1, l1, false, false, mf)
			cost += e.kbits
		}
		if n2 > 0 {
			rk2 = e.chooseK(162, n2, k2, l2, false, true, mf)
			cost += e.kbits
		}
		e.orN1, e.orN2, e.orK1, e.orK2 = n1, n2, rk1, rk2
		if emit {
			if n1 > 0 {
				e.w.putParam(rk1, k1, 5)
			}
			if n2 > 0 {
				e.w.putParam(rk2, k2, 5)
			}
			e.emitOrthoBlock(cnt, i, n, closingK2, rk1, rk2)
		}
		if n1 > 0 {
			k1 = rk1
		}
		if n2 > 0 {
			k2 = max(rk2, 0)
		}
	}
	e.rk1, e.rk2 = k1, k2
	return cost
}

// ---------------------------------------------------------------- mode picker

// hopeStep adds one step to the slopeHope estimate: (da, db) is the step and
// (sa, sb) the one before. Doubles, as in JavaScript.
func hopeStep(da, db, sa, sb float64, hm, hl, hr *int) {
	r := math.Abs(sb)
	if math.Abs(sa) > r {
		r = math.Abs(sa)
	}
	x, y := math.Abs(da), math.Abs(db)
	if y > x {
		x, y = y, x
	}
	if x > 0 {
		*hm += 33 - clz(jsToUint32(x))
	}
	if x != r {
		*hl += 33 - clz(jsToUint32(math.Abs(x-r)))
	}
	if r > 0 {
		c := math.Abs(float64(da*sb) - float64(db*sa))
		if c > 0 {
			var t int
			if c < 4294967296 {
				t = 33 - clz(jsToUint32(c))
			} else {
				t = 65 - clz(jsToUint32(c/4294967296))
			}
			t -= 32 - clz(jsToUint32(r))
			*hr += max(t, 1)
		}
	} else if y > 0 {
		*hr += 33 - clz(jsToUint32(y))
	}
}

// slopeHope estimates whether a slope mode could win on steps i to end-1.
func (e *encoder) slopeHope(i, end int, warm bool) {
	qa, qb := e.qa, e.qb
	pa, pb := float64(qa[i-1]), float64(qb[i-1])
	var sa, sb float64
	if warm {
		sa, sb = pa-float64(qa[i-2]), pb-float64(qb[i-2])
	}
	for ; i < end; i++ {
		da, db := float64(qa[i])-pa, float64(qb[i])-pb
		pa += da
		pb += db
		hopeStep(da, db, sa, sb, &e.hm, &e.hl, &e.hr)
		sa, sb = da, db
	}
}

// pickModeGeo picks one predictor mode for the paths first to last-1, from
// samples, for the default and speed encoders.
func (e *encoder) pickModeGeo(first, last, prec int, favor Favor) int {
	speed := favor == FavorSpeed
	mf := 0
	if speed {
		mf = 1
	}
	ps, pm, pc := e.ps, e.pm, e.pc
	total, hasClosed4, pts := 0, false, 0
	for t := first; t < last; t++ {
		if pm[t] > 1 {
			total += pm[t] - 1
		}
		if pc[t] == 1 && pm[t] >= 4 && pm[t] <= 64 && e.orthoHope(ps[t], pm[t], prec) {
			hasClosed4 = true
		}
	}
	if total == 0 {
		return 0
	}
	sample := max(sampleMin, min(sampleMax, total>>2))
	win := e.win[:0]
	if sample >= total {
		for t := first; t < last; t++ {
			if pm[t] > 1 {
				win = append(win, ps[t]+1, ps[t]+pm[t], 0)
			}
		}
		pts = total
	} else {
		windows := sample >> 4
		t, before := first, 0
		for w := 0; w < windows; w++ {
			g := (total - blockSize) * w / (windows - 1)
			for t < last-1 && (pm[t] < 2 || g >= before+pm[t]-1) {
				if pm[t] > 1 {
					before += pm[t] - 1
				}
				t++
			}
			from := ps[t] + 1
			at := from + g - before
			end := ps[t] + pm[t]
			stop := min(at+blockSize, end)
			inside := 0
			if at > from {
				inside = 1
			}
			win = append(win, at, stop, inside)
			pts += stop - at
		}
	}
	e.win = win

	one := last-first == 1 && pm[first]-1 <= blockSize
	withEma := !speed && total >= 48
	c0, c1, c4, l0, l1 := 2, 2, 4, 0, 0
	for w := 0; w < len(win); w += 3 {
		start, end, inside := win[w], win[w+1], win[w+2] == 1
		e.st[0], e.st[1], e.st[2], e.st[3] = 0, 0, 0, 0
		if inside {
			e.pairedValues(start-1, 1, false, withEma)
		}
		for i := start; i < end; i += blockSize {
			cnt := min(blockSize, end-i)
			e.pairedValues(i, cnt, !inside && i == start, withEma)
			if one {
				l0, l1 = e.ls[0], e.ls[1]
				continue
			}
			c0 += e.quickBits(0, cnt<<1, e.ls[0], true, false) + 1
			c1 += e.quickBits(32, cnt<<1, e.ls[1], true, false) + 1
			if withEma {
				c4 += e.quickBits(64, cnt<<1, e.ls[4], true, false) + 1
			}
		}
	}
	coord, best := 0, 0
	if one {
		lc, lo := l0, l1
		if l1 < l0 {
			coord, lc, lo = 1, l1, l0
		}
		if float64(lo-lc) > clearMin*float64(lc+3*pts) {
			if speed || !hasClosed4 && pts+1 < slopeFrom {
				return coord
			}
			best = 2 + e.quickBits(coord<<5, pts<<1, lc, true, false) + 1
		} else {
			c0 = 2 + e.quickBits(0, pts<<1, l0, true, false) + 1
			c1 = 2 + e.quickBits(32, pts<<1, l1, true, false) + 1
			coord, best = 0, c0
			if c1 < c0 {
				coord, best = 1, c1
			}
		}
	} else {
		best, coord = c0, 0
		if c1 < best {
			best, coord = c1, 1
		}
		if withEma && float64(c4) < float64(best)*(1-emaMin) {
			best, coord = c4, 4
		}
	}
	if speed {
		return coord
	}

	bestSplit, splitMode := 1e9, -1
	if hasClosed4 {
		const budget = 32
		co, ok1, ok2, checked := 0, e.ek1, e.ek2, 0
		for t := first; t < last && checked < budget; t++ {
			if pm[t] <= 1 {
				continue
			}
			co += e.orthoPath(ps[t], pm[t], pc[t], prec, ok1, ok2, mf, false, true, budget-checked)
			ok1, ok2 = e.rk1, e.rk2
			checked += e.orSteps
			if checked >= 16 && int64(co)*int64(pts) > int64(best)*int64(checked) {
				break
			}
		}
		if checked > 0 {
			sc := 3 + float64(float64(co)*(float64(pts)/float64(checked)))
			if sc < bestSplit {
				bestSplit, splitMode = sc, 3
			}
		}
	}

	if pts+1 >= slopeFrom {
		e.hm, e.hl, e.hr = 0, 0, 0
		for w := 0; w < len(win); w += 3 {
			e.slopeHope(win[w], win[w+1], win[w+2] == 1)
		}
		h := 1 - hope0
		if one {
			h = 1 - hope1
		}
		if float64(min(e.hl, e.hm)+e.hr+3*pts) < float64(best)*h {
			z := &e.z
			c2, c5 := 2, 4
			for w := 0; w < len(win); w += 3 {
				start, end, inside := win[w], win[w+1], win[w+2] == 1
				e.st[4], e.st[5], e.st[6], e.st[7] = -1, 0, 0, 0
				if inside {
					e.slopeValues(start-1, 1, false)
				}
				for i := start; i < end; i += blockSize {
					cnt := min(blockSize, end-i)
					firstBlk := !inside && i == start
					e.slopeValues(i, cnt, firstBlk)
					if firstBlk {
						z0a, z0b := z[96], z[128]
						l0ab := 64 - clz(z0a) - clz(z0b)
						z[144], z[145] = z0a, z0b
						for j := 1; j < cnt; j++ {
							z[145+j] = z[96+j]
						}
						c2 += e.quickBits(144, cnt+1, e.ls[2]+l0ab, false, false) + 1
						for j := 1; j < cnt; j++ {
							z[145+j] = z[112+j]
						}
						c5 += e.quickBits(144, cnt+1, e.ls[5]+l0ab, false, false) + 1
						if cnt > 1 {
							cm := e.quickBits(129, cnt-1, e.ls[3], false, true) + 1
							c2 += cm
							c5 += cm
						}
					} else {
						cm := e.quickBits(128, cnt, e.ls[3], false, true) + 2
						c2 += e.quickBits(96, cnt, e.ls[2], false, false) + cm
						c5 += e.quickBits(112, cnt, e.ls[5], false, false) + cm
					}
				}
			}
			if float64(c2) < bestSplit {
				bestSplit, splitMode = float64(c2), 2
			}
			if float64(c5) < bestSplit {
				bestSplit, splitMode = float64(c5), 5
			}
		}
	}
	thresh := slopeMin
	if splitMode == 3 {
		thresh = orthoMin
	}
	if splitMode >= 0 && bestSplit < float64(best)*(1-thresh) {
		return splitMode
	}
	return coord
}

// ---------------------------------------------------------------- emission

func (e *encoder) putPathBlocks(at, m, closed, mode, prec, mf int) {
	end := at + m
	z, w := &e.z, &e.w
	switch mode {
	case 3:
		e.orthoPath(at, m, closed, prec, e.ek1, e.ek2, mf, true, false, 1_000_000_000)
		e.ek1, e.ek2 = e.rk1, e.rk2
		return
	case 0, 1, 4:
		o1 := 0
		if mode == 1 {
			o1 = 32
		} else if mode == 4 {
			o1 = 64
		}
		k1 := e.ek1
		e.st[0], e.st[1] = 0, 0
		for i := at + 1; i < end; i += blockSize {
			cnt := min(blockSize, end-i)
			e.pairedOne(o1, mode, i, cnt, i == at+1)
			k := e.chooseK(o1, cnt<<1, k1, e.ls[mode], true, false, mf)
			w.putParam(k, k1, 5)
			k1 = max(k, 0)
			e.putBlock(o1, o1+cnt, cnt, k, k)
		}
		e.ek1 = k1
		return
	}
	isLin := mode == 5
	z1Off, stIdx := 96, 2
	if isLin {
		z1Off, stIdx = 112, 5
	}
	e.st[4], e.st[5], e.st[6], e.st[7] = -1, 0, 0, 0
	k1, k2 := e.ek1, e.ek2
	for i := at + 1; i < end; i += blockSize {
		cnt := min(blockSize, end-i)
		firstBlk := i == at+1
		e.slopeValues(i, cnt, firstBlk)
		if firstBlk {
			z0a, z0b := z[96], z[128]
			l0ab := 64 - clz(z0a) - clz(z0b)
			z[144], z[145] = z0a, z0b
			for j := 1; j < cnt; j++ {
				z[145+j] = z[z1Off+j]
			}
			rk1 := e.chooseK(144, cnt+1, k1, e.ls[stIdx]+l0ab, false, false, mf)
			w.putParam(rk1, k1, 5)
			k1 = rk1
			rk2 := k2
			if cnt > 1 {
				rk2 = e.chooseK(129, cnt-1, k2, e.ls[3], false, true, mf)
				w.putParam(rk2, k2, 5)
				k2 = max(rk2, 0)
			}
			w.putPair(uint64(z0a), uint64(z0b), rk1, rk1)
			if cnt > 1 {
				e.putBlock(z1Off+1, 129, cnt-1, rk1, rk2)
			}
		} else {
			rk1 := e.chooseK(z1Off, cnt, k1, e.ls[stIdx], false, false, mf)
			rk2 := e.chooseK(128, cnt, k2, e.ls[3], false, true, mf)
			w.putParam(rk1, k1, 5)
			w.putParam(rk2, k2, 5)
			k1, k2 = rk1, max(rk2, 0)
			e.putBlock(z1Off, 128, cnt, rk1, rk2)
		}
	}
	e.ek1, e.ek2 = k1, k2
}

func (e *encoder) putPosition(lat, lng int32, prec int) {
	w := &e.w
	if !e.estart {
		e.estart = true
		w.putAnchor(int64(lat), int64(lng), prec)
		return
	}
	a, b := zig32(lat-e.elat), zig32(lng-e.elng)
	L := 32 - clz(a|b)
	if L == 0 {
		w.put(1, 0)
		return
	}
	w.put(6, uint64(31+L))
	w.put(L, uint64(a))
	w.put(L, uint64(b))
}

func (e *encoder) putPathGeo(t, kind, mode, prec, mf int) {
	m, at := e.pm[t], e.ps[t]
	if kind == kindLine || kind == kindRing && e.eopen == 1 {
		e.w.put(1, uint64(e.pc[t]))
	}
	if !e.w.putCount(m) {
		e.bad = true
	}
	if m == 0 {
		return
	}
	e.putPosition(e.qa[at], e.qb[at], prec)
	if m > 1 {
		e.putPathBlocks(at, m, e.pc[t], mode, prec, mf)
	}
	e.elat, e.elng = e.qa[at+m-1], e.qb[at+m-1]
}

func (e *encoder) putRingsGeo(n, mode, prec, mf int) {
	if n == 1 {
		e.w.put(1, 1)
	} else {
		e.w.put(1, 0)
		if !e.w.putCount(n) {
			e.bad = true
		}
	}
	for i := 0; i < n; i++ {
		e.putPathGeo(e.pi, kindRing, mode, prec, mf)
		e.pi++
	}
}

func (e *encoder) emitGeo(g Geometry, prec int, favor Favor) {
	mf := 0
	if favor == FavorSpeed {
		mf = 1
	}
	w := &e.w
	switch g := deref(g).(type) {
	case Point:
		if len(g.Coordinates) == 0 {
			w.put(1, 0)
			return
		}
		at := e.ps[e.pi]
		e.pi++
		w.put(1, 1)
		e.putPosition(e.qa[at], e.qb[at], prec)
		e.elat, e.elng = e.qa[at], e.qb[at]
	case GeometryCollection:
		if !w.putCount(len(g.Geometries)) {
			e.bad = true
		}
		for _, m := range g.Geometries {
			m = deref(m)
			w.put(3, uint64(typeIndex(m)))
			e.emitGeo(m, prec, favor)
		}
	case LineString, MultiPoint:
		md := 0
		if e.pm[e.pi] > 1 {
			md = e.pickModeGeo(e.pi, e.pi+1, prec, favor)
		}
		w.putMode(md)
		kind := kindLine
		if _, ok := g.(MultiPoint); ok {
			kind = kindPoints
		}
		e.putPathGeo(e.pi, kind, md, prec, mf)
		e.pi++
	case MultiLineString:
		md := e.pickModeGeo(e.pi, e.pi+len(g.Coordinates), prec, favor)
		w.putMode(md)
		if !w.putCount(len(g.Coordinates)) {
			e.bad = true
		}
		for range g.Coordinates {
			e.putPathGeo(e.pi, kindLine, md, prec, mf)
			e.pi++
		}
	case Polygon:
		md := e.pickModeGeo(e.pi, e.pi+len(g.Coordinates), prec, favor)
		w.putMode(md)
		e.putRingsGeo(len(g.Coordinates), md, prec, mf)
	case MultiPolygon:
		rings := 0
		for _, p := range g.Coordinates {
			rings += len(p)
		}
		md := e.pickModeGeo(e.pi, e.pi+rings, prec, favor)
		w.putMode(md)
		if !w.putCount(len(g.Coordinates)) {
			e.bad = true
		}
		for _, p := range g.Coordinates {
			e.putRingsGeo(len(p), md, prec, mf)
		}
	}
}

// onGlobe reports whether a rounded first position is inside
// [-90, 90] x [-180, 180] at precision prec.
func onGlobe(lat, lng int32, prec int) bool {
	f := pow10i[prec]
	return int64(lat) >= -90*f && int64(lat) <= 90*f && int64(lng) >= -180*f && int64(lng) <= 180*f
}

// shortEncode is the short path for a LineString or a single closed ring of
// at most 17 coded points, from the n positions in qa and qb.
func (e *encoder) shortEncode(ring bool, n, prec int, favor Favor) bool {
	speed := favor == FavorSpeed
	mf := 0
	if speed {
		mf = 1
	}
	qa, qb, z := e.qa, e.qb, &e.z
	lat, lng := qa[0], qb[0]
	if !onGlobe(lat, lng, prec) {
		return false
	}
	m := n
	if n > 1 && qa[n-1] == lat && qb[n-1] == lng {
		m = n - 1
	}
	if ring && m == n || m > 17 {
		return false
	}
	cnt := m - 1
	slope := !speed && !ring && m >= slopeFrom && !(m <= 5 && m < n)
	pa, pb := lat, lng
	var va, vb int32
	l0, l1, hm, hl, hr := 0, 0, 0, 0, 0
	for i, j := 1, 0; i < m; i, j = i+1, j+1 {
		a, b := qa[i], qb[i]
		da, db := a-pa, b-pb
		pa, pb = a, b
		x, y := zig32(da), zig32(db)
		z[j], z[cnt+j] = x, y
		l0 += 64 - clz(x) - clz(y)
		x, y = zig32(da-va), zig32(db-vb)
		z[32+j], z[32+cnt+j] = x, y
		l1 += 64 - clz(x) - clz(y)
		if slope {
			hopeStep(float64(da), float64(db), float64(va), float64(vb), &hm, &hl, &hr)
		}
		va, vb = da, db
	}

	closed := n - m
	k1, k2 := ki[prec], 0
	best, orthoReady, knownK := 0, false, -9
	sk2, sk5, skm := 0, 0, 0
	mode := 0
	if cnt > 1 {
		if l1 < l0 {
			mode = 1
		}
		needOrtho := !speed && closed == 1 && m >= 4 && (m == 4 || e.orthoHope(0, m, prec))
		lc, lo := l0, l1
		if mode == 1 {
			lc, lo = l1, l0
		}
		if float64(lo-lc) > clearMin*float64(lc+3*cnt) {
			if slope || needOrtho {
				best = 2 + e.quickBits(mode<<5, cnt<<1, lc, true, false) + 1
				knownK = e.qbK
			}
		} else {
			c0 := 2 + e.quickBits(0, cnt<<1, l0, true, false) + 1
			k0q := e.qbK
			c1 := 2 + e.quickBits(32, cnt<<1, l1, true, false) + 1
			k1q := e.qbK
			if c1 < c0 {
				mode, best, knownK = 1, c1, k1q
			} else {
				mode, best, knownK = 0, c0, k0q
			}
		}
		bestSplit, sm := 1e9, -1
		if needOrtho {
			co := 3 + e.orthoPath(0, m, 1, prec, k1, 0, 1, false, false, 1_000_000_000)
			if float64(co) < bestSplit {
				bestSplit, sm, orthoReady = float64(co), 3, true
			}
		}
		if slope && !(sm == 3 && bestSplit < float64(best)*0.94) && float64(min(hl, hm)+hr+3*cnt) < float64(best)*(1-hope1) {
			e.st[4], e.st[5], e.st[6], e.st[7] = -1, 0, 0, 0
			e.slopeValues(1, cnt, true)
			z0a, z0b := z[96], z[128]
			l0ab := 64 - clz(z0a) - clz(z0b)
			z[144], z[145] = z0a, z0b
			for j := 1; j < cnt; j++ {
				z[145+j] = z[96+j]
			}
			cm := e.quickBits(129, cnt-1, e.ls[3], false, true) + 1
			skm = e.qbK
			c2 := float64(2 + e.quickBits(144, cnt+1, e.ls[2]+l0ab, false, false) + 1 + cm)
			sk2 = e.qbK
			for j := 1; j < cnt; j++ {
				z[145+j] = z[112+j]
			}
			c5 := float64(4 + e.quickBits(144, cnt+1, e.ls[5]+l0ab, false, false) + 1 + cm)
			sk5 = e.qbK
			orthoReady = false
			if c2 < bestSplit {
				bestSplit, sm = c2, 2
			}
			if c5 < bestSplit {
				bestSplit, sm = c5, 5
			}
		}
		if sm >= 0 {
			th := slopeMin
			if sm == 3 {
				th = orthoMin
			}
			if bestSplit < float64(best)*(1-th) {
				mode = sm
			}
		}
	}

	w := &e.w
	typ, closedBit := 1, closed
	if ring {
		typ, closedBit = 2, 1
	}
	w.putHeader(typ, prec, 0, 0, false, 0, false)
	w.putMode(mode)
	w.put(1, uint64(closedBit))
	w.putCount(m)
	w.putAnchor(int64(lat), int64(lng), prec)
	if cnt > 0 {
		switch mode {
		case 0, 1:
			o1, ml := mode<<5, l0
			if mode == 1 {
				ml = l1
			}
			k := knownK
			if !(knownK >= 0 && ml > 0) {
				k = e.chooseK(o1, cnt<<1, k1, ml, true, false, mf)
			}
			w.putParam(k, k1, 5)
			e.putBlock(o1, o1+cnt, cnt, k, k)
		case 3:
			if orthoReady {
				if e.orN1 > 0 {
					w.putParam(e.orK1, k1, 5)
				}
				if e.orN2 > 0 {
					w.putParam(e.orK2, 0, 5)
				}
				e.emitOrthoBlock(cnt, 0, cnt, true, e.orK1, e.orK2)
			} else {
				e.orthoPath(0, m, 1, prec, k1, 0, 1, true, false, 1_000_000_000)
			}
		default:
			z1Off, rk1 := 96, sk2
			if mode == 5 {
				z1Off, rk1 = 112, sk5
			}
			rk2 := skm
			if e.ls[3] == 0 {
				rk2 = -1
			}
			w.putParam(rk1, k1, 5)
			w.putParam(rk2, k2, 5)
			w.putPair(uint64(z[96]), uint64(z[128]), rk1, rk1)
			e.putBlock(z1Off+1, 129, cnt-1, rk1, rk2)
		}
	}
	return true
}

// streamLine is the path for lines of more than 64 points: it picks a mode
// from 4 to 10 sampled windows and writes the line in one pass.
func (e *encoder) streamLine(n, prec int, favor Favor) bool {
	speed := favor == FavorSpeed
	mf := 0
	if speed {
		mf = 1
	}
	qa, qb, z := e.qa, e.qb, &e.z
	lat0, lng0 := qa[0], qb[0]
	if !onGlobe(lat0, lng0, prec) {
		return false
	}
	m := n
	if qa[n-1] == lat0 && qb[n-1] == lng0 {
		m = n - 1
	}
	if m <= 64 {
		return false
	}
	total := m - 1
	windows := max(4, min(10, total>>6))
	c0, c1, c4, pts := 2, 2, 4, 0
	win := e.win[:0]
	for w := 0; w < windows; w++ {
		g := (total - blockSize) * w / (windows - 1)
		at := 1 + g
		inside := at > 1
		win = append(win, at, at+blockSize, int(b2u(inside)))
		pts += blockSize
		e.st[0], e.st[1], e.st[2], e.st[3] = 0, 0, 0, 0
		if inside {
			e.pairedValues(at-1, 1, false, !speed)
		}
		e.pairedValues(at, blockSize, !inside, !speed)
		c0 += e.quickBits(0, 32, e.ls[0], true, false) + 1
		c1 += e.quickBits(32, 32, e.ls[1], true, false) + 1
		if !speed {
			c4 += e.quickBits(64, 32, e.ls[4], true, false) + 1
		}
	}
	e.win = win

	mode, best := 0, c0
	if c1 < best {
		best, mode = c1, 1
	}
	if !speed && float64(c4) < float64(best)*(1-emaMin) {
		best, mode = c4, 4
	}
	if !speed {
		e.hm, e.hl, e.hr = 0, 0, 0
		for w := 0; w < len(win); w += 3 {
			e.slopeHope(win[w], win[w+1], win[w+2] == 1)
		}
		if float64(min(e.hl, e.hm)+e.hr+3*pts) < float64(best)*(1-hope0) {
			c2, c5 := 2, 4
			for w := 0; w < len(win); w += 3 {
				start, inside := win[w], win[w+2] == 1
				e.st[4], e.st[5], e.st[6], e.st[7] = -1, 0, 0, 0
				if inside {
					e.slopeValues(start-1, 1, false)
				}
				e.slopeValues(start, blockSize, !inside)
				if !inside {
					z0a, z0b := z[96], z[128]
					l0ab := 64 - clz(z0a) - clz(z0b)
					z[144], z[145] = z0a, z0b
					for j := 1; j < blockSize; j++ {
						z[145+j] = z[96+j]
					}
					cm := e.quickBits(129, 15, e.ls[3], false, true) + 1
					c2 += e.quickBits(144, 17, e.ls[2]+l0ab, false, false) + 1 + cm
					for j := 1; j < blockSize; j++ {
						z[145+j] = z[112+j]
					}
					c5 += e.quickBits(144, 17, e.ls[5]+l0ab, false, false) + 1 + cm
				} else {
					cm := e.quickBits(128, blockSize, e.ls[3], false, true) + 2
					c2 += e.quickBits(96, blockSize, e.ls[2], false, false) + cm
					c5 += e.quickBits(112, blockSize, e.ls[5], false, false) + cm
				}
			}
			sm, sb := 2, c2
			if c5 < c2 {
				sm, sb = 5, c5
			}
			if float64(sb) < float64(best)*(1-slopeMin) {
				mode = sm
			}
		}
	}

	w := &e.w
	w.putHeader(1, prec, 0, 0, false, 0, false)
	w.putMode(mode)
	w.put(1, uint64(n-m))
	w.putCount(m)
	w.putAnchor(int64(lat0), int64(lng0), prec)
	pa, pb := lat0, lng0
	var va, vb int32
	k1, k2 := ki[prec], 0
	if mode == 0 || mode == 1 || mode == 4 {
		for i := 1; i < m; i += blockSize {
			cnt := min(blockSize, m-i)
			length := 0
			for j, idx := 0, i; j < cnt; j, idx = j+1, idx+1 {
				a, b := qa[idx], qb[idx]
				da, db := a-pa, b-pb
				pa, pb = a, b
				var ra, rb int32
				switch mode {
				case 4:
					ra, rb = da-va, db-vb
					if idx == 1 {
						va, vb = da, db
					} else {
						va, vb = (va+da)>>1, (vb+db)>>1
					}
				case 1:
					ra, rb = da-va, db-vb
					va, vb = da, db
				default:
					ra, rb = da, db
				}
				x, y := zig32(ra), zig32(rb)
				z[j], z[cnt+j] = x, y
				length += 64 - clz(x) - clz(y)
			}
			rk := e.chooseK(0, cnt<<1, k1, length, true, false, mf)
			w.putParam(rk, k1, 5)
			k1 = max(rk, 0)
			e.putBlock(0, cnt, cnt, rk, rk)
		}
		return true
	}
	isLin := mode == 5
	var sw, s, g, pM int32 = -1, 0, 0, 0
	for i := 1; i < m; i += blockSize {
		cnt := min(blockSize, m-i)
		firstBlk := i == 1
		l1, l2 := 0, 0
		var z0a, z0b uint32
		for j, idx := 0, i; j < cnt; j, idx = j+1, idx+1 {
			a, b := qa[idx], qb[idx]
			da, db := a-pa, b-pb
			pa, pb = a, b
			if idx == 1 {
				z0a, z0b = zig32(da), zig32(db)
				z[144], z[145] = z0a, z0b
				l1 += 64 - clz(z0a) - clz(z0b)
				sw = 0
				if abs32(db) >= abs32(da) {
					sw = -1
				}
				dM, dm := da, db
				if sw != 0 {
					dM, dm = db, da
				}
				s, pM, g = divSlope(dm, dM), dM, 0
				if dM != 0 {
					g = dM >> 31
				}
				continue
			}
			dM, dm := da, db
			if sw != 0 {
				dM, dm = db, da
			}
			ev := dm - ((dM*s + 2048) >> 12)
			ez := zig32(ev)
			z[128+j] = ez
			l2 += 32 - clz(ez)
			var mz uint32
			if isLin {
				mz = zig32(dM - pM)
			} else {
				// Like JavaScript's streaming encoder, which leaves such a
				// line to the geometry path.
				if (dM^g)-g < -536870912 {
					return false
				}
				mz = fold7(dM, g)
			}
			if firstBlk {
				z[145+j] = mz
			} else {
				z[96+j] = mz
			}
			l1 += 32 - clz(mz)
			pM = dM
			adm, adM := abs32(dm), abs32(dM)
			if adm > adM {
				sw = ^sw
				s = divSlope(dM, dm)
				pM = dm
			} else {
				ds := divSlope(ev, dM)
				if adM < 4 {
					ds >>= 1
				}
				s += ds
			}
			if pM != 0 {
				g = pM >> 31
			}
		}
		if firstBlk {
			rk1 := e.chooseK(144, cnt+1, k1, l1, false, false, mf)
			rk2 := e.chooseK(129, cnt-1, k2, l2, false, true, mf)
			w.putParam(rk1, k1, 5)
			w.putParam(rk2, k2, 5)
			k1, k2 = rk1, max(rk2, 0)
			w.putPair(uint64(z0a), uint64(z0b), rk1, rk1)
			e.putBlock(146, 129, cnt-1, rk1, rk2)
		} else {
			rk1 := e.chooseK(96, cnt, k1, l1, false, false, mf)
			rk2 := e.chooseK(128, cnt, k2, l2, false, true, mf)
			w.putParam(rk1, k1, 5)
			w.putParam(rk2, k2, 5)
			k1, k2 = rk1, max(rk2, 0)
			e.putBlock(96, 128, cnt, rk1, rk2)
		}
	}
	return true
}

// fastGeo is fastEncodeGeo: the geometry path for everything collected in
// qa and qb. It returns false when the first position is off the globe,
// for the canonical encoder to write the string wide.
func (e *encoder) fastGeo(g Geometry, prec int, check Checksum, favor Favor, isLine bool) bool {
	mf := 0
	if favor == FavorSpeed {
		mf = 1
	}
	if len(e.qa) > 0 && !onGlobe(e.qa[0], e.qb[0], prec) {
		return false
	}
	e.pi, e.estart, e.bad = 0, false, false
	typ := 1
	if !isLine {
		typ = typeIndex(g)
	}
	o := uint64(check)
	if e.eopen == 1 {
		o |= 16
	}
	e.w.putHeader(typ, prec, o, 0, false, 0, false)
	e.ek1, e.ek2 = ki[prec], 0
	if isLine {
		md := 0
		if e.pm[0] > 1 {
			md = e.pickModeGeo(0, 1, prec, favor)
		}
		e.w.putMode(md)
		e.putPathGeo(0, kindLine, md, prec, mf)
	} else {
		e.emitGeo(g, prec, favor)
	}
	return true
}

// lineFast is JavaScript's lineFast: the fast encoders for the one path
// collected in qa and qb, whichever function the line came through, so
// that EncodeLine(points) and Encode of the LineString write the same
// string. It returns false when the line needs the canonical encoder.
func (e *encoder) lineFast(n, prec int, check Checksum, favor Favor) (string, bool) {
	if prec >= 5 && check == ChecksumNone {
		if n > 0 && n <= 18 {
			if e.shortEncode(false, n, prec, favor) {
				return e.finish(ChecksumNone), true
			}
		} else if n > 64 {
			if e.streamLine(n, prec, favor) {
				return e.finish(ChecksumNone), true
			}
		}
	}
	if !e.fastGeo(nil, prec, check, favor, true) {
		return "", false
	}
	if e.bad {
		return "", false
	}
	return e.finish(check), true
}

// finish turns the written bits into the string, with its check. When
// e.bin is set it writes the binary value into e.text instead (SPEC.md
// section 23.5), the same bits 8 to a byte with the value's check, and
// returns "": every encoder writes a value through here, so each writes
// for a value the bits it writes for the string.
func (e *encoder) finish(check Checksum) string {
	if e.bin {
		e.text = e.w.bytes(e.text[:0])
		if check != ChecksumNone {
			e.text = appendCheckBytes(e.text, 0, check)
		}
		return ""
	}
	e.text = e.w.text(e.text[:0])
	if check != ChecksumNone {
		e.text = appendChecksum(e.text, check)
	}
	return string(e.text)
}

var errTooManyPoints = fmt.Errorf("%w: more than %d points in a path, or parts in a geometry", ErrInvalidGeometry, maxCount)

// Encode writes a geometry as a geotini string. Positions are GeoJSON
// order: longitude, latitude, then Z and M. With FavorSize the string is
// the canonical one of SPEC.md section 16.4, byte for byte what every
// implementation writes for the same input and options; the other two
// encoders write what the JavaScript package's do today.
//
// It refuses input the format can't hold with an error wrapping
// ErrInvalidGeometry, and bad options with ErrInvalidOptions.
func Encode(g Geometry, opts Options) (string, error) {
	e := getEncoder()
	defer putEncoder(e)
	return e.encode(g, opts)
}

func (e *encoder) encode(g Geometry, opts Options) (string, error) {
	prec, zp, mp, err := opts.resolve()
	if err != nil {
		return "", err
	}
	g = deref(g)
	if g == nil {
		return "", fmt.Errorf("%w: nil geometry", ErrInvalidGeometry)
	}
	if prec < 8 && opts.Favor != FavorSize {
		e.resetCollect()
		if e.collect(g, 0, pow10[prec]) {
			check := opts.Checksum
			switch g := g.(type) {
			case LineString:
				if s, ok := e.lineFast(len(g.Coordinates), prec, check, opts.Favor); ok {
					return s, nil
				}
				return e.canonical(g, prec, zp, mp, check)
			case Polygon:
				if prec >= 5 && check == ChecksumNone && len(g.Coordinates) == 1 {
					if n := len(g.Coordinates[0]); n > 1 && n <= 18 && e.shortEncode(true, n, prec, opts.Favor) {
						return e.finish(ChecksumNone), nil
					}
				}
			}
			if e.fastGeo(g, prec, check, opts.Favor, false) {
				if e.bad {
					return "", errTooManyPoints
				}
				return e.finish(check), nil
			}
		}
	}
	return e.canonical(g, prec, zp, mp, opts.Checksum)
}

// EncodeLine writes [lat, lng] points, the polyline order, as a LineString
// string: the same string Encode writes for the LineString of those
// positions, at every setting.
func EncodeLine(points [][2]float64, opts Options) (string, error) {
	e := getEncoder()
	defer putEncoder(e)
	return e.encodeLine(points, opts)
}

func (e *encoder) encodeLine(points [][2]float64, opts Options) (string, error) {
	prec, zp, mp, err := opts.resolve()
	if err != nil {
		return "", err
	}
	if prec < 8 && opts.Favor != FavorSize {
		e.resetCollect()
		if e.addLine(points, pow10[prec]) {
			if s, ok := e.lineFast(len(points), prec, opts.Checksum, opts.Favor); ok {
				return s, nil
			}
		}
	}
	if points == nil {
		points = [][2]float64{}
	}
	return e.canonicalLine(nil, points, prec, zp, mp, opts.Checksum)
}

// EncodeLinePositions is EncodeLine for positions in [lat, lng, z, m]
// order, so a line can carry Z and M, at ZPrecision and MPrecision.
func EncodeLinePositions(points []Position, opts Options) (string, error) {
	e := getEncoder()
	defer putEncoder(e)
	return e.encodeLinePositions(points, opts)
}

func (e *encoder) encodeLinePositions(points []Position, opts Options) (string, error) {
	prec, zp, mp, err := opts.resolve()
	if err != nil {
		return "", err
	}
	two := true
	for _, p := range points {
		if len(p) != 2 {
			two = false
			break
		}
	}
	if two {
		pts := make([][2]float64, len(points))
		for i, p := range points {
			pts[i] = [2]float64{p[0], p[1]}
		}
		return e.encodeLine(pts, opts)
	}
	return e.canonicalLine(points, nil, prec, zp, mp, opts.Checksum)
}
