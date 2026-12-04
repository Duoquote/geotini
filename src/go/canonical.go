package geotini

import (
	"fmt"
	"math"
	"math/bits"
)

// The canonical encoder of SPEC.md section 16.4, which FavorSize picks. It
// also writes every string the fast encoders don't: wide ones, ones with Z
// or M, and ones whose integers don't fit 32 bits. For each geometry it
// costs every mode exactly, block by block with the carried parameters, and
// for each block every parameter; a tie goes to the lowest. Integers only,
// so every implementation writes the same string. Costs are int64: a mode
// that doesn't suit a geometry of tens of millions of points costs more
// than 2^32 bits.

type canonPath struct {
	kind, at, closed, m int
}

// canonNode is a geometry: a Point's position (at, -1 for the empty
// Point), a collection's members, or the paths from..to-1 of any other
// type, with the number of rings of each polygon in polys.
type canonNode struct {
	typ      int
	at       int
	from, to int
	polys    []int
	members  []canonNode
}

type canon struct {
	w          *bitWriter
	prec       int
	f          float64
	xf         [2]float64
	ca, cb     []int64 // latitude and longitude of every position, in the order they're written
	ce         [2][]int64
	paths      []canonPath
	dims       int
	big        bool // an integer outside 32 bits
	open       bool // a ring that isn't closed
	wide       bool
	nx         int
	kMax       int
	width, far int
	xpred      [2]bool
	r1, r2     []uint64 // the values of one path under one mode
	bv, bw     [2 * blockSize]uint64
	bk1, bk2   int // the parameters of the last block costed, -9 for none
	started    bool
	lat, lng   int64
	k1, k2     int
	xv         [2]int64
	xk         [2]int
	bad        bool // a count past the format's limit
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalidGeometry}, args...)...)
}

// quant rounds x * sc half away from zero (SPEC.md section 17). The product
// is converted explicitly so that no compiler fuses it with anything.
func quant(x, sc float64) (int64, error) {
	v := float64(x * sc)
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, invalid("coordinate %v is not a finite number", x)
	}
	r := math.Round(v)
	if r < -float64(limit50) || r > float64(limit50) {
		return 0, invalid("coordinate %v is past 2^50 after rounding", x)
	}
	return int64(r), nil
}

func (c *canon) reset(w *bitWriter, prec, zp, mp int) {
	c.w, c.prec, c.f, c.xf = w, prec, pow10[prec], [2]float64{pow10[zp], pow10[mp]}
	c.ca, c.cb, c.ce[0], c.ce[1] = c.ca[:0], c.cb[:0], c.ce[0][:0], c.ce[1][:0]
	c.paths = c.paths[:0]
	c.dims, c.big, c.open, c.bad = 0, false, false, false
}

// pos adds a position, lat and lng being the indices of its latitude and
// longitude, and returns its index.
func (c *canon) pos(p Position, lat, lng int) (int, error) {
	if len(p) < 2 || len(p) > 4 {
		return 0, invalid("a position has %d values, not 2 to 4", len(p))
	}
	if c.dims != 0 && c.dims != len(p) {
		return 0, invalid("positions with %d and %d values in one geometry", c.dims, len(p))
	}
	c.dims = len(p)
	a, err := quant(p[lat], c.f)
	if err != nil {
		return 0, err
	}
	b, err := quant(p[lng], c.f)
	if err != nil {
		return 0, err
	}
	if !fits32(a) || !fits32(b) {
		c.big = true
	}
	for x := 0; 2+x < len(p); x++ {
		v, err := quant(p[2+x], c.xf[x])
		if err != nil {
			return 0, err
		}
		c.ce[x] = append(c.ce[x], v)
	}
	c.ca = append(c.ca, a)
	c.cb = append(c.cb, b)
	return len(c.ca) - 1, nil
}

// same reports whether positions i and j are equal in every coordinate.
// ce[0] and ce[1] hold Z and M only for positions that have them.
func (c *canon) same(i, j int) bool {
	return c.ca[i] == c.ca[j] && c.cb[i] == c.cb[j] &&
		(c.dims < 3 || c.ce[0][i] == c.ce[0][j]) && (c.dims < 4 || c.ce[1][i] == c.ce[1][j])
}

// addPath adds the positions of a path. A line or ring whose last position
// repeats its first is closed, and the repeat isn't written.
func (c *canon) addPath(n int, kind int) {
	at := len(c.ca) - n
	closed := 0
	if kind != kindPoints && n > 1 && c.same(at, at+n-1) {
		closed = 1
	}
	if kind == kindRing && closed == 0 {
		c.open = true
	}
	c.paths = append(c.paths, canonPath{kind: kind, at: at, closed: closed, m: n - closed})
}

func (c *canon) path(ps []Position, kind, lat, lng int) error {
	for _, p := range ps {
		if _, err := c.pos(p, lat, lng); err != nil {
			return err
		}
	}
	c.addPath(len(ps), kind)
	return nil
}

func (c *canon) prep(g Geometry, depth int) (canonNode, error) {
	switch g := deref(g).(type) {
	case Point:
		node := canonNode{typ: 0, at: -1}
		if len(g.Coordinates) > 0 {
			at, err := c.pos(g.Coordinates, 1, 0)
			if err != nil {
				return node, err
			}
			node.at = at
		}
		return node, nil
	case LineString:
		from := len(c.paths)
		err := c.path(g.Coordinates, kindLine, 1, 0)
		return canonNode{typ: 1, from: from, to: len(c.paths)}, err
	case MultiPoint:
		from := len(c.paths)
		err := c.path(g.Coordinates, kindPoints, 1, 0)
		return canonNode{typ: 3, from: from, to: len(c.paths)}, err
	case MultiLineString:
		node := canonNode{typ: 4, from: len(c.paths)}
		for _, l := range g.Coordinates {
			if err := c.path(l, kindLine, 1, 0); err != nil {
				return node, err
			}
		}
		node.to = len(c.paths)
		return node, nil
	case Polygon:
		node := canonNode{typ: 2, from: len(c.paths), polys: []int{len(g.Coordinates)}}
		for _, r := range g.Coordinates {
			if err := c.path(r, kindRing, 1, 0); err != nil {
				return node, err
			}
		}
		node.to = len(c.paths)
		return node, nil
	case MultiPolygon:
		node := canonNode{typ: 5, from: len(c.paths), polys: make([]int, len(g.Coordinates))}
		for i, poly := range g.Coordinates {
			node.polys[i] = len(poly)
			for _, r := range poly {
				if err := c.path(r, kindRing, 1, 0); err != nil {
					return node, err
				}
			}
		}
		node.to = len(c.paths)
		return node, nil
	case GeometryCollection:
		if depth >= maxDepth {
			return canonNode{}, invalid("geometry collections nested more than %d deep", maxDepth)
		}
		node := canonNode{typ: 6, members: make([]canonNode, len(g.Geometries))}
		for i, m := range g.Geometries {
			var err error
			if node.members[i], err = c.prep(m, depth+1); err != nil {
				return node, err
			}
		}
		return node, nil
	case nil:
		return canonNode{}, invalid("nil geometry")
	}
	return canonNode{}, invalid("unknown geometry type %T", g)
}

// costBig is the bits of the Rice-T6 value z with parameter k (SPEC.md
// section 16.4, rbits).
func costBig(z uint64, k int) int64 {
	q := z >> uint(k)
	if q < 6 {
		return int64(q) + 1 + int64(k)
	}
	return int64(2*(bits.Len64(q-2)-1) + 5 + k)
}

// paramBits is pbits of SPEC.md section 16.4: a parameter k after prev.
func paramBits(k, prev, far int) int64 {
	dz := 2 * (k - prev)
	if k < prev {
		dz = 2*(prev-k) - 1
	}
	if dz < 8 {
		return int64(dz + 1)
	}
	return int64(far)
}

// Kinds of parameter for bestK.
const (
	kindPaired   = 0 // every z1, then every z2; can be -2 (all zero) or -1 (sparse)
	kindK1       = 1
	kindZeroable = 2 // a k2 or an extra coordinate's; can be -1 (all zero)
)

// bestK is the parameter of a block of values after pk: the cheapest of
// every parameter, and the lowest of those that cost the same. It returns
// it and its bits with the values it codes.
//
// Not every parameter is costed. A value of bit length L takes at least
// k + 1 bits at k, and at least 2L - k - 1, so with s the sum of the bit
// lengths a block of n values takes more than n(k + 1) and more than
// 2s - n(k + 1). Once one parameter near s / n is costed, those two bounds
// rule out most of the others, with the same choice as costing them all
// (the JavaScript package's bestKBig).
func bestK(v []uint64, pk, kMax, far, kind int) (int, int64) {
	n := len(v)
	best, bk := int64(math.MaxInt64), 0
	var s int64
	for _, x := range v {
		s += int64(bits.Len64(x))
	}
	switch {
	case s == 0:
		if kind != kindK1 {
			bk = -1
			if kind == kindPaired {
				bk = -2
			}
			best = paramBits(bk, pk, far)
		}
	case kind == kindPaired:
		cnt := n >> 1
		c := paramBits(-1, pk, far) + int64(cnt)
		for i := 0; i < cnt; i++ {
			a, b := v[i], v[cnt+i]
			if a|b != 0 {
				if a == 0 {
					b--
				}
				c += costBig(a, 0) + costBig(b, 0)
			}
		}
		best, bk = c, -1
	}
	kg := min(int(s/int64(n)), kMax)
	cg := paramBits(kg, pk, far)
	for _, x := range v {
		cg += costBig(x, kg)
	}
	// kg, or a parameter below it that costs as little, takes this over:
	// nothing from here on is accepted unless it costs less than best.
	if cg < best {
		best = cg + 1
	}
	for k := 0; k <= kMax; k++ {
		low := int64(n) * int64(k+1)
		if low+1 >= best {
			break
		}
		if 2*s-low+1 >= best {
			continue
		}
		var c int64
		if k == kg {
			c = cg
		} else {
			c = paramBits(k, pk, far)
			for i := 0; i < n && c < best; i++ {
				c += costBig(v[i], k)
			}
		}
		if c < best {
			best, bk = c, k
		}
	}
	return bk, best
}

// fold7Exact is fold7 in integers (SPEC.md section 9.3).
func fold7Exact(u int32) uint64 {
	switch {
	case u < -536870912:
		w := uint64(uint32(u))
		return w + w/7
	case u < 0:
		return uint64(-int64(u)-1)*8 + 7
	}
	return uint64(u) + uint64(u)/7
}

// resid puts the values mode writes for the steps of path p into r1 and
// r2. It returns false when mode can't write them: a value of 2^53 or more
// in a wide string, or, for a split mode in a wide string, a step outside
// 32 bits (SPEC.md section 10).
func (c *canon) resid(p canonPath, mode int) bool {
	at, m := p.at, p.m
	a, b := c.ca[at:at+m], c.cb[at:at+m]
	r1, r2 := c.r1[:m-1], c.r2[:m-1]
	switch mode {
	case 0, 1, 4:
		if c.wide {
			var va, vb int64
			for i := 1; i < m; i++ {
				da, db := a[i]-a[i-1], b[i]-b[i-1]
				ra, rb := da, db
				if mode != 0 {
					ra, rb = da-va, db-vb
				}
				switch {
				case mode == 1 || mode == 4 && i == 1:
					va, vb = da, db
				case mode == 4:
					va, vb = (va+da)>>1, (vb+db)>>1 // floor, also below 0
				}
				za, zb := zig64(ra), zig64(rb)
				if za >= 1<<53 || zb >= 1<<53 {
					return false
				}
				r1[i-1], r2[i-1] = za, zb
			}
			return true
		}
		var va, vb int32
		for i := 1; i < m; i++ {
			da, db := int32(a[i]-a[i-1]), int32(b[i]-b[i-1])
			ra, rb := da, db
			if mode != 0 {
				ra, rb = da-va, db-vb
			}
			switch {
			case mode == 1 || mode == 4 && i == 1:
				va, vb = da, db
			case mode == 4:
				va, vb = (va+da)>>1, (vb+db)>>1
			}
			r1[i-1], r2[i-1] = uint64(zig32(ra)), uint64(zig32(rb))
		}
		return true
	}
	if c.wide {
		for i := 1; i < m; i++ {
			if !fits32(a[i]-a[i-1]) || !fits32(b[i]-b[i-1]) {
				return false
			}
		}
	}
	if mode != 3 {
		var sw bool
		var s, sg, pM int32
		for i := 1; i < m; i++ {
			da, db := int32(a[i]-a[i-1]), int32(b[i]-b[i-1])
			if i == 1 {
				r1[0], r2[0] = uint64(zig32(da)), uint64(zig32(db))
				sw = abs32(db) >= abs32(da)
				dM, dm := da, db
				if sw {
					dM, dm = db, da
				}
				s, pM, sg = divSlope(dm, dM), dM, 0
				if dM != 0 {
					sg = dM >> 31
				}
				continue
			}
			dM, dm := da, db
			if sw {
				dM, dm = db, da
			}
			ev := dm - ((dM*s + 2048) >> 12)
			if mode == 5 {
				r1[i-1] = uint64(zig32(dM - pM))
			} else {
				r1[i-1] = fold7Exact((dM ^ sg) - sg)
			}
			r2[i-1] = uint64(zig32(ev))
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
				sg = pM >> 31
			}
		}
		return true
	}
	// Mode 3, ortho (SPEC.md section 9.4).
	lat0, lng0 := a[0], b[0]
	var fr orthoFrame
	fr.c2 = cos2Spec(lat0, c.prec)
	c2s := int64(fr.c2 >> 4)
	closing := p.closed == 1 && m >= 4
	var maxL1 int64
	nextV := true
	var da1, db1 int32
	for i := 1; i < m; i++ {
		da, db := int32(a[i]-a[i-1]), int32(b[i]-b[i-1])
		switch {
		case i == 1:
			r1[0], r2[0] = uint64(zig32(da)), uint64(zig32(db))
			da1, db1 = da, db
			fr.set(da, db)
			maxL1 = abs32(da) + abs32(db)
		case closing && i == m-1:
			// The closing corner: what's left to the first point, along
			// the next edge's direction.
			pa, pb := -da1, -db1
			if m != 4 {
				cw, cs := fr.swU, fr.sU
				if nextV {
					cw, cs = fr.swV, fr.sV
				}
				pA, pB := int64(256), int64(cs>>4)
				if cw {
					pA, pB = int64(cs>>4), 256
				}
				wB := (c2s*pB + 128) >> 8
				denom := pA*pA + wB*pB
				num := int64(int32(lat0-a[i-1]))*pA + int64(int32(lng0-b[i-1]))*wB
				pa, pb = int32(num*pA/denom), int32(num*pB/denom)
			}
			r1[i-1], r2[i-1] = uint64(zig32(da-pa)), uint64(zig32(db-pb))
		default:
			cw, cs, ow, os := fr.swU, fr.sU, fr.swV, fr.sV
			if nextV {
				cw, cs, ow, os = fr.swV, fr.sV, fr.swU, fr.sU
			}
			dM, dm := da, db
			if cw {
				dM, dm = db, da
			}
			ev := dm - ((dM*cs + 2048) >> 12)
			r1[i-1], r2[i-1] = uint64(zig32(dM)), uint64(zig32(ev))
			oM, om := da, db
			if ow {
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
		}
	}
	return true
}

// block finds the parameters of the block of cnt steps from step i of a
// path of n steps, after ck1 and ck2, into bk1 and bk2 (-9 for one the
// block doesn't read), and returns their bits with the values they code.
func (c *canon) block(split, closing bool, n, i, cnt, ck1, ck2 int) int64 {
	if !split {
		v := c.bv[:2*cnt]
		copy(v, c.r1[i:i+cnt])
		copy(v[cnt:], c.r2[i:i+cnt])
		k, bits := bestK(v, ck1, c.kMax, c.far, kindPaired)
		c.bk1, c.bk2 = k, k
		return bits
	}
	n1, n2 := 0, 0
	for j := i; j < i+cnt; j++ {
		switch {
		case j == 0:
			c.bv[n1], c.bv[n1+1] = c.r1[0], c.r2[0]
			n1 += 2
		case closing && j == n-1:
			c.bw[n2], c.bw[n2+1] = c.r1[j], c.r2[j]
			n2 += 2
		default:
			c.bv[n1], c.bw[n2] = c.r1[j], c.r2[j]
			n1++
			n2++
		}
	}
	c.bk1, c.bk2 = -9, -9
	var total int64
	if n1 > 0 {
		k, bits := bestK(c.bv[:n1], ck1, kMaxNarrow, 13, kindK1)
		c.bk1, total = k, bits
	}
	if n2 > 0 {
		k, bits := bestK(c.bw[:n2], ck2, kMaxNarrow, 13, kindZeroable)
		c.bk2, total = k, total+bits
	}
	return total
}

func isSplit(mode int) bool { return mode == 2 || mode == 3 || mode == 5 }

// pickMode is the mode of the geometry whose paths are from..to-1: the
// cheapest, and the lowest of those. 0 when it has no step to predict.
func (c *canon) pickMode(from, to int) int {
	steps := false
	for t := from; t < to; t++ {
		if c.paths[t].m > 1 {
			steps = true
		}
	}
	if !steps {
		return 0
	}
	best, bm := int64(math.MaxInt64), 0
	for md := 0; md < 6; md++ {
		split := isSplit(md)
		cost, ck1, ck2, ok := int64(modeLen[md]), c.k1, c.k2, true
		for t := from; t < to && ok; t++ {
			p := c.paths[t]
			n := p.m - 1
			if n < 1 {
				continue
			}
			if !c.resid(p, md) {
				ok = false
				break
			}
			closing := md == 3 && p.closed == 1 && p.m >= 4
			for i := 0; i < n; i += blockSize {
				cost += c.block(split, closing, n, i, min(blockSize, n-i), ck1, ck2)
				if c.bk1 != -9 {
					ck1 = max(c.bk1, 0)
				}
				if split && c.bk2 != -9 {
					ck2 = max(c.bk2, 0)
				}
			}
		}
		if ok && cost < best {
			best, bm = cost, md
		}
	}
	return bm
}

func (c *canon) putPos(i int) {
	w := c.w
	a, b := c.ca[i], c.cb[i]
	if !c.started {
		c.started = true
		if c.wide {
			w.putSized(zig64(a))
			w.putSized(zig64(b))
		} else {
			w.putAnchor(a, b, c.prec)
		}
	} else {
		var za, zb uint64
		if c.wide {
			za, zb = zig64(a-c.lat), zig64(b-c.lng)
		} else {
			za, zb = uint64(zig32(int32(a-c.lat))), uint64(zig32(int32(b-c.lng)))
		}
		if L := max(bits.Len64(za), bits.Len64(zb)); L == 0 {
			w.put(1, 0)
		} else {
			w.put(1, 1)
			w.put(c.width, uint64(L-1))
			w.putBig(L, za)
			w.putBig(L, zb)
		}
	}
	c.lat, c.lng = a, b
	for x := 0; x < c.nx; x++ {
		w.putSized(zig64(c.ce[x][i] - c.xv[x]))
		c.xv[x] = c.ce[x][i]
	}
}

func (c *canon) putCount(n int) {
	if !c.w.putCount(n) {
		c.bad = true
	}
}

func (c *canon) putPath(p canonPath, mode int) {
	w := c.w
	if p.kind == kindLine || p.kind == kindRing && c.open {
		w.put(1, uint64(p.closed))
	}
	c.putCount(p.m)
	if p.m == 0 {
		return
	}
	c.putPos(p.at)
	n := p.m - 1
	split := isSplit(mode)
	closing := mode == 3 && p.closed == 1 && p.m >= 4
	if n > 0 {
		c.resid(p, mode)
	}
	var ve [2]int64
	for i := 0; i < n; i += blockSize {
		cnt := min(blockSize, n-i)
		c.block(split, closing, n, i, cnt, c.k1, c.k2)
		a, b := c.bk1, c.bk2
		r1, r2 := c.r1, c.r2
		if !split {
			w.putParam(a, c.k1, c.width)
			c.k1 = max(a, 0)
			switch {
			case a == -1:
				var mask uint64
				for j := i; j < i+cnt; j++ {
					mask <<= 1
					if r1[j]|r2[j] != 0 {
						mask |= 1
					}
				}
				w.put(cnt, mask)
				for j := i; j < i+cnt; j++ {
					if u, v := r1[j], r2[j]; u|v != 0 {
						if u == 0 {
							v--
						}
						w.putPair(u, v, 0, 0)
					}
				}
			case a >= 0:
				for j := i; j < i+cnt; j++ {
					w.putPair(r1[j], r2[j], a, a)
				}
			}
		} else {
			if a != -9 {
				w.putParam(a, c.k1, 5)
				c.k1 = a
			}
			if b != -9 {
				w.putParam(b, c.k2, 5)
				c.k2 = max(b, 0)
			}
			for j := i; j < i+cnt; j++ {
				switch {
				case j == 0:
					w.putPair(r1[0], r2[0], a, a)
				case closing && j == n-1:
					if b >= 0 {
						w.putPair(r1[j], r2[j], b, b)
					}
				case b < 0:
					w.putSingle(r1[j], a)
				default:
					w.putPair(r1[j], r2[j], a, b)
				}
			}
		}
		for x := 0; x < c.nx; x++ {
			e := c.ce[x]
			v := c.bv[:cnt]
			for j := 0; j < cnt; j++ {
				at := p.at + 1 + i + j
				dv := e[at] - e[at-1]
				if c.xpred[x] {
					v[j] = zig64(dv - ve[x])
				} else {
					v[j] = zig64(dv)
				}
				ve[x] = dv
			}
			ek, _ := bestK(v, c.xk[x], kMaxWide, 14, kindZeroable)
			w.putParam(ek, c.xk[x], 6)
			c.xk[x] = max(ek, 0)
			if ek >= 0 {
				for j := 0; j < cnt; j++ {
					w.putSingle(v[j], ek)
				}
			}
		}
	}
	last := p.at + n
	c.lat, c.lng = c.ca[last], c.cb[last]
	for x := 0; x < c.nx; x++ {
		c.xv[x] = c.ce[x][last]
	}
}

func (c *canon) putNode(node *canonNode) {
	w := c.w
	switch node.typ {
	case 0:
		if node.at < 0 {
			w.put(1, 0)
			return
		}
		w.put(1, 1)
		c.putPos(node.at)
		return
	case 6:
		c.putCount(len(node.members))
		for i := range node.members {
			w.put(3, uint64(node.members[i].typ))
			c.putNode(&node.members[i])
		}
		return
	}
	md := c.pickMode(node.from, node.to)
	w.putMode(md)
	t := node.from
	if node.polys == nil {
		if node.typ == 4 {
			c.putCount(node.to - t)
		}
		for ; t < node.to; t++ {
			c.putPath(c.paths[t], md)
		}
		return
	}
	if node.typ == 5 {
		c.putCount(len(node.polys))
	}
	for _, rings := range node.polys {
		if rings == 1 {
			w.put(1, 1)
		} else {
			w.put(1, 0)
			c.putCount(rings)
		}
		for r := 0; r < rings; r++ {
			c.putPath(c.paths[t], md)
			t++
		}
	}
}

// write writes the string for tree, whose positions and paths c holds.
func (c *canon) write(tree *canonNode, zp, mp int, check Checksum) error {
	c.nx = max(c.dims-2, 0)
	f := pow10i[c.prec]
	c.wide = c.prec > 7 || c.big || len(c.ca) > 0 && (abs64(c.ca[0]) > 90*f || abs64(c.cb[0]) > 180*f)
	c.kMax, c.width = kMaxNarrow, 5
	if c.wide {
		c.kMax, c.width = kMaxWide, 6
	}
	c.far = 8 + c.width
	longest := 0
	for _, p := range c.paths {
		longest = max(longest, p.m)
	}
	if cap(c.r1) < longest {
		c.r1, c.r2 = make([]uint64, longest+longest>>1), make([]uint64, longest+longest>>1)
	}
	c.r1, c.r2 = c.r1[:cap(c.r1)], c.r2[:cap(c.r2)]
	// An extra coordinate takes second differences when their bit lengths
	// add up to less.
	c.xpred = [2]bool{}
	for x := 0; x < c.nx; x++ {
		e := c.ce[x]
		var c0, c1 int64
		fits := true
		for _, p := range c.paths {
			var pv int64
			for i := p.at + 1; i < p.at+p.m; i++ {
				dv := e[i] - e[i-1]
				z := zig64(dv - pv)
				c0 += int64(bits.Len64(zig64(dv)))
				c1 += int64(bits.Len64(z))
				if z >= 1<<53 {
					fits = false
				}
				pv = dv
			}
		}
		c.xpred[x] = fits && c1 < c0
	}
	o := uint64(check)
	if c.wide {
		o |= 32
	}
	if c.open {
		o |= 16
	}
	if c.nx > 0 {
		o |= 8
	}
	if c.nx > 1 {
		o |= 4
	}
	c.w.putHeader(tree.typ, c.prec, o, zp, c.xpred[0], mp, c.xpred[1])
	c.started, c.lat, c.lng = false, 0, 0
	c.k1, c.k2 = ki[c.prec], 0
	c.xv, c.xk = [2]int64{}, [2]int{}
	c.putNode(tree)
	if c.bad {
		return errTooManyPoints
	}
	return nil
}

// canonical writes g with the canonical encoder.
func (e *encoder) canonical(g Geometry, prec, zp, mp int, check Checksum) (string, error) {
	c := &e.canon
	c.reset(&e.w, prec, zp, mp)
	tree, err := c.prep(g, 0)
	if err != nil {
		return "", err
	}
	if err := c.write(&tree, zp, mp, check); err != nil {
		return "", err
	}
	return e.finish(check), nil
}

// canonicalLine writes a line of [lat, lng, z, m] positions with the
// canonical encoder: the same string as the LineString of those positions.
func (e *encoder) canonicalLine(points []Position, pairs [][2]float64, prec, zp, mp int, check Checksum) (string, error) {
	c := &e.canon
	c.reset(&e.w, prec, zp, mp)
	if pairs != nil {
		for _, p := range pairs {
			if _, err := c.pos(p[:], 0, 1); err != nil {
				return "", err
			}
		}
		c.addPath(len(pairs), kindLine)
	} else if err := c.path(points, kindLine, 0, 1); err != nil {
		return "", err
	}
	tree := canonNode{typ: 1, from: 0, to: 1}
	if err := c.write(&tree, zp, mp, check); err != nil {
		return "", err
	}
	return e.finish(check), nil
}

// Canonical returns the canonical string for what s decodes to (SPEC.md
// section 16.5): what FavorSize writes for that geometry at the string's own
// precisions and with its own kind of check. A string is canonical when
// Canonical returns it unchanged, and two canonical strings with the same
// precisions and the same kind of check are equal exactly when their
// geometries are.
//
// The precisions and the check are the sender's, though: one Point has a
// canonical string at each of the 16 precisions and with each kind of
// check. Where a string stands for its geometry, a cache key or an
// allow-list, use CanonicalTo with the settings the application fixes.
//
// A string Decode refuses is refused the same way.
func Canonical(s string) (string, error) {
	return canonicalOf(s, defaultLimits, nil)
}

// CanonicalTo returns what FavorSize writes at the settings to for the
// geometry s decodes to: precisions and check come from to, nothing but the
// geometry from s. So two strings give the same result exactly when their
// geometries are equal at to's precisions, whatever settings and coding
// choices they came with. to.Favor must be FavorDefault or FavorSize, and
// to is judged before s: a bad one is an error wrapping ErrInvalidOptions
// whatever s is. A geometry that doesn't fit the target, past 2^50 at its
// precision, fails like Encode.
func CanonicalTo(s string, to Options) (string, error) {
	return canonicalOf(s, defaultLimits, &to)
}

// Canonical is the package's Canonical, reading s with these options.
func (o DecodeOptions) Canonical(s string) (string, error) {
	l, err := o.limits()
	if err != nil {
		return "", err
	}
	return canonicalOf(s, l, nil)
}

// CanonicalTo is the package's CanonicalTo, reading s with these options.
func (o DecodeOptions) CanonicalTo(s string, to Options) (string, error) {
	l, err := o.limits()
	if err != nil {
		return "", err
	}
	return canonicalOf(s, l, &to)
}

func canonicalOf(s string, l limits, to *Options) (string, error) {
	e := getEncoder()
	defer putEncoder(e)
	return e.canonicalOf(s, nil, false, l, to)
}

// canonicalOf decodes the string s, or the binary value val when bin is
// true, and writes it again with the canonical encoder. For a value, e.bin
// is set and the result is in e.text.
func (e *encoder) canonicalOf(s string, val []byte, bin bool, l limits, to *Options) (string, error) {
	var prec, zp, mp int
	var check Checksum
	if to != nil {
		var err error
		if prec, zp, mp, err = to.resolve(); err != nil {
			return "", err
		}
		if to.Favor == FavorSpeed {
			return "", fmt.Errorf("%w: CanonicalTo and CanonicalBytesTo write with FavorSize", ErrInvalidOptions)
		}
		check = to.Checksum
	}
	d := getDecoder()
	g, c := d.decode(s, val, bin, l)
	if c != 0 {
		putDecoder(d)
		return "", c.err()
	}
	if to == nil {
		prec, zp, mp, check = d.prec, d.prec, d.prec, Checksum(d.check)
		if d.nx > 0 {
			zp = d.xp[0]
		}
		if d.nx > 1 {
			mp = d.xp[1]
		}
	}
	putDecoder(d)
	return e.canonical(g, prec, zp, mp, check)
}
