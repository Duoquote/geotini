package geotini

import (
	"fmt"
	"math"
	"math/bits"
)

// The general exact encoder of the JavaScript implementation (slowEncode),
// for wide strings, Z and M, and anything the fast paths refuse. Every
// integer here is exact in a float64, so int64 gives the same results as
// JavaScript's numbers.

type slowPath struct {
	kind   int
	pts    [][4]int64 // latitude, longitude, Z, M
	closed int
	m      int
}

type slowNode struct {
	typ      int
	point    *[4]int64
	paths    []*slowPath
	polygons [][]*slowPath
	members  []*slowNode
}

type slowEnc struct {
	e        *encoder
	prec     int
	f        float64
	xf       [2]float64
	dims     int
	big      int64
	first    *[4]int64
	open     int
	nx       int
	wide     bool
	kMax     int
	width    int
	far      int
	xpred    [2]bool
	started  bool
	lat, lng int64
	k1       int
	xv       [2]int64
	xk       [2]int
}

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: "+format, append([]any{ErrInvalidGeometry}, args...)...)
}

func (s *slowEnc) quant(x, sc float64) (int64, error) {
	v := float64(x * sc) // rounded, never fused (see quantize)
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0, invalid("coordinate %v is not a finite number", x)
	}
	r := math.Round(v)
	if r < -float64(limit50) || r > float64(limit50) {
		return 0, invalid("coordinate %v is past 2^50 after rounding", x)
	}
	return int64(r), nil
}

func (s *slowEnc) pos(c Position) ([4]int64, error) {
	var q [4]int64
	if len(c) < 2 || len(c) > 4 {
		return q, invalid("a position has %d values, not 2 to 4", len(c))
	}
	if s.dims != 0 && s.dims != len(c) {
		return q, invalid("positions with %d and %d values in one geometry", s.dims, len(c))
	}
	s.dims = len(c)
	var err error
	if q[0], err = s.quant(c[1], s.f); err != nil {
		return q, err
	}
	if q[1], err = s.quant(c[0], s.f); err != nil {
		return q, err
	}
	for x := 2; x < s.dims; x++ {
		if q[x], err = s.quant(c[x], s.xf[x-2]); err != nil {
			return q, err
		}
	}
	s.big = max(s.big, abs64(q[0]), abs64(q[1]))
	if s.first == nil {
		f := q
		s.first = &f
	}
	return q, nil
}

func (s *slowEnc) path(coords []Position, kind int) (*slowPath, error) {
	n := len(coords)
	pts := make([][4]int64, n)
	for i, c := range coords {
		q, err := s.pos(c)
		if err != nil {
			return nil, err
		}
		pts[i] = q
	}
	closed := 0
	if kind != kindPoints && n > 1 && pts[0] == pts[n-1] {
		closed = 1
	}
	if kind == kindRing && closed == 0 {
		s.open = 1
	}
	return &slowPath{kind: kind, pts: pts, closed: closed, m: n - closed}, nil
}

func (s *slowEnc) rings(rs [][]Position) ([]*slowPath, error) {
	out := make([]*slowPath, len(rs))
	for i, r := range rs {
		p, err := s.path(r, kindRing)
		if err != nil {
			return nil, err
		}
		out[i] = p
	}
	return out, nil
}

func (s *slowEnc) prep(g Geometry, depth int) (*slowNode, error) {
	switch g := deref(g).(type) {
	case Point:
		node := &slowNode{typ: 0}
		if len(g.Coordinates) > 0 {
			q, err := s.pos(g.Coordinates)
			if err != nil {
				return nil, err
			}
			node.point = &q
		}
		return node, nil
	case LineString:
		p, err := s.path(g.Coordinates, kindLine)
		return &slowNode{typ: 1, paths: []*slowPath{p}}, err
	case MultiPoint:
		p, err := s.path(g.Coordinates, kindPoints)
		return &slowNode{typ: 3, paths: []*slowPath{p}}, err
	case MultiLineString:
		node := &slowNode{typ: 4, paths: make([]*slowPath, len(g.Coordinates))}
		for i, l := range g.Coordinates {
			p, err := s.path(l, kindLine)
			if err != nil {
				return nil, err
			}
			node.paths[i] = p
		}
		return node, nil
	case Polygon:
		r, err := s.rings(g.Coordinates)
		return &slowNode{typ: 2, polygons: [][]*slowPath{r}}, err
	case MultiPolygon:
		node := &slowNode{typ: 5, polygons: make([][]*slowPath, len(g.Coordinates))}
		for i, poly := range g.Coordinates {
			r, err := s.rings(poly)
			if err != nil {
				return nil, err
			}
			node.polygons[i] = r
		}
		return node, nil
	case GeometryCollection:
		if depth >= maxDepth {
			return nil, invalid("geometry collections nested more than %d deep", maxDepth)
		}
		node := &slowNode{typ: 6, members: make([]*slowNode, len(g.Geometries))}
		for i, m := range g.Geometries {
			c, err := s.prep(m, depth+1)
			if err != nil {
				return nil, err
			}
			node.members[i] = c
		}
		return node, nil
	case nil:
		return nil, invalid("nil geometry")
	}
	return nil, invalid("unknown geometry type %T", g)
}

func (s *slowEnc) allPaths(n *slowNode, out []*slowPath) []*slowPath {
	switch {
	case n.paths != nil:
		out = append(out, n.paths...)
	case n.polygons != nil:
		for _, r := range n.polygons {
			out = append(out, r...)
		}
	case n.members != nil:
		for _, m := range n.members {
			out = s.allPaths(m, out)
		}
	}
	return out
}

func bitLen(x uint64) int { return bits.Len64(x) }

func costBig(z uint64, k int) int {
	q := z >> uint(k)
	if q < 6 {
		return int(q) + 1 + k
	}
	return 2*(bitLen(q-2)-1) + 5 + k
}

// bestKBig is the exact Rice parameter search of the general encoder. It
// returns the parameter and its cost.
func bestKBig(vals []uint64, pk, kMax, far int, isPaired, allowZeroMinor bool) (int, int) {
	n := len(vals)
	allZero := true
	for _, v := range vals {
		if v != 0 {
			allZero = false
			break
		}
	}
	best, bk := math.MaxInt, 0
	if allZero {
		if allowZeroMinor && pk <= 3 {
			best, bk = 2*(pk+1), -1
		}
		if isPaired && pk <= 2 {
			if c := 2 * (pk + 2); c < best {
				best, bk = c, -2
			}
		}
	}
	if isPaired && !allZero && pk <= 2 {
		cnt := n >> 1
		c := 2*(pk+1) + cnt
		for i := 0; i < cnt; i++ {
			a, b := vals[i], vals[cnt+i]
			if a != 0 || b != 0 {
				if a == 0 {
					b--
				}
				c += costBig(a, 0) + costBig(b, 0)
			}
		}
		if c < best {
			best, bk = c, -1
		}
	}
	for k := 0; k <= kMax; k++ {
		dz := 2 * (k - pk)
		if k < pk {
			dz = 2*(pk-k) - 1
		}
		c := far
		if dz < 8 {
			c = dz + 1
		}
		for i := 0; i < n && c < best; i++ {
			c += costBig(vals[i], k)
		}
		if c < best {
			best, bk = c, k
		}
	}
	return bk, best
}

func (s *slowEnc) putPos(q [4]int64) {
	w := &s.e.w
	if !s.started {
		s.started = true
		if s.wide {
			w.putSized(zig64(q[0]))
			w.putSized(zig64(q[1]))
		} else {
			w.putAnchor(q[0], q[1], s.prec)
		}
	} else {
		var a, b uint64
		if s.wide {
			a, b = zig64(q[0]-s.lat), zig64(q[1]-s.lng)
		} else {
			a, b = uint64(zig32(int32(q[0]-s.lat))), uint64(zig32(int32(q[1]-s.lng)))
		}
		if L := max(bitLen(a), bitLen(b)); L == 0 {
			w.put(1, 0)
		} else {
			w.put(1, 1)
			w.put(s.width, uint64(L-1))
			w.putBig(L, a)
			w.putBig(L, b)
		}
	}
	s.lat, s.lng = q[0], q[1]
	for x := 0; x < s.nx; x++ {
		w.putSized(zig64(q[2+x] - s.xv[x]))
		s.xv[x] = q[2+x]
	}
}

// blocks prices the blocks of a path in a paired mode, starting from
// parameter pk, and writes them when emit is set. ok is false when a value
// doesn't fit 53 bits in a wide string.
func (s *slowEnc) blocks(p *slowPath, mode, pk int, emit bool) (cost, k int, ok bool) {
	w := &s.e.w
	pts := p.pts
	var va, vb int64
	var ve [2]int64
	var vals [2 * blockSize]uint64
	var ex [blockSize]uint64
	for i := 1; i < p.m; i += blockSize {
		cnt := min(blockSize, p.m-i)
		for j := 0; j < cnt; j++ {
			idx := i + j
			da, db := pts[idx][0]-pts[idx-1][0], pts[idx][1]-pts[idx-1][1]
			if !s.wide {
				da, db = int64(int32(da)), int64(int32(db))
			}
			ra, rb := da, db
			if mode != 0 {
				ra, rb = da-va, db-vb
				if !s.wide {
					ra, rb = int64(int32(ra)), int64(int32(rb))
				}
			}
			switch mode {
			case 1:
				va, vb = da, db
			case 4:
				switch {
				case idx == 1:
					va, vb = da, db
				case s.wide:
					va, vb = (va+da)>>1, (vb+db)>>1
				default:
					va, vb = int64(int32(va+da)>>1), int64(int32(vb+db)>>1)
				}
			}
			var za, zb uint64
			if s.wide {
				za, zb = zig64(ra), zig64(rb)
				if za >= 1<<53 || zb >= 1<<53 {
					return 0, 0, false
				}
			} else {
				za, zb = uint64(zig32(int32(ra))), uint64(zig32(int32(rb)))
			}
			vals[j], vals[cnt+j] = za, zb
		}
		bk, bits := bestKBig(vals[:2*cnt], pk, s.kMax, s.far, true, false)
		cost += bits
		if emit {
			w.putParam(bk, pk, s.width)
			switch {
			case bk == -1:
				var mask uint64
				for j := 0; j < cnt; j++ {
					mask <<= 1
					if vals[j]|vals[cnt+j] != 0 {
						mask |= 1
					}
				}
				w.put(cnt, mask)
				for j := 0; j < cnt; j++ {
					a, b := vals[j], vals[cnt+j]
					if a|b != 0 {
						if a == 0 {
							b--
						}
						w.putPair(a, b, 0, 0)
					}
				}
			case bk >= 0:
				for j := 0; j < cnt; j++ {
					w.putPair(vals[j], vals[cnt+j], bk, bk)
				}
			}
			for x := 0; x < s.nx; x++ {
				for j := 0; j < cnt; j++ {
					idx := i + j
					dv := pts[idx][2+x] - pts[idx-1][2+x]
					rv := dv
					if s.xpred[x] {
						rv = dv - ve[x]
					}
					ve[x] = dv
					ex[j] = zig64(rv)
					s.xv[x] = pts[idx][2+x]
				}
				ek, _ := bestKBig(ex[:cnt], s.xk[x], kMaxWide, 14, false, true)
				w.putParam(ek, s.xk[x], 6)
				s.xk[x] = max(ek, 0)
				if ek >= 0 {
					for j := 0; j < cnt; j++ {
						w.putSingle(ex[j], ek)
					}
				}
			}
		}
		pk = max(bk, 0)
	}
	return cost, pk, true
}

func (s *slowEnc) pickMode(paths []*slowPath) int {
	best, bestM := math.MaxInt, 0
	for _, m := range [3]int{0, 1, 4} {
		c, pk, ok := modeLen[m], s.k1, true
		for _, p := range paths {
			bits, k, good := s.blocks(p, m, pk, false)
			if !good {
				ok = false
				break
			}
			c += bits
			pk = k
		}
		if ok && c < best {
			best, bestM = c, m
		}
	}
	return bestM
}

func (s *slowEnc) emitPath(p *slowPath, mode int) error {
	w := &s.e.w
	if p.kind == kindLine || p.kind == kindRing && s.open == 1 {
		w.put(1, uint64(p.closed))
	}
	if !w.putCount(p.m) {
		return errTooManyPoints
	}
	if p.m == 0 {
		return nil
	}
	s.putPos(p.pts[0])
	_, k, ok := s.blocks(p, mode, s.k1, true)
	if !ok {
		return invalid("a value too large for the format")
	}
	s.k1 = k
	s.lat, s.lng = p.pts[p.m-1][0], p.pts[p.m-1][1]
	return nil
}

func (s *slowEnc) emitBody(n *slowNode) error {
	w := &s.e.w
	switch n.typ {
	case 0:
		if n.point == nil {
			w.put(1, 0)
			return nil
		}
		w.put(1, 1)
		s.putPos(*n.point)
	case 6:
		if !w.putCount(len(n.members)) {
			return errTooManyPoints
		}
		for _, m := range n.members {
			w.put(3, uint64(m.typ))
			if err := s.emitBody(m); err != nil {
				return err
			}
		}
	case 1, 3, 4:
		md := s.pickMode(n.paths)
		w.putMode(md)
		if n.typ == 4 && !w.putCount(len(n.paths)) {
			return errTooManyPoints
		}
		for _, p := range n.paths {
			if err := s.emitPath(p, md); err != nil {
				return err
			}
		}
	default:
		var all []*slowPath
		for _, r := range n.polygons {
			all = append(all, r...)
		}
		md := s.pickMode(all)
		w.putMode(md)
		if n.typ == 5 && !w.putCount(len(n.polygons)) {
			return errTooManyPoints
		}
		for _, rings := range n.polygons {
			if len(rings) == 1 {
				w.put(1, 1)
			} else {
				w.put(1, 0)
				if !w.putCount(len(rings)) {
					return errTooManyPoints
				}
			}
			for _, r := range rings {
				if err := s.emitPath(r, md); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// slowEncode is the general exact encoder (SPEC.md section 16, step 6).
func (e *encoder) slowEncode(g Geometry, prec, zp, mp int, checksum bool) (string, error) {
	s := &slowEnc{e: e, prec: prec, f: pow10[prec], xf: [2]float64{pow10[zp], pow10[mp]}}
	tree, err := s.prep(g, 0)
	if err != nil {
		return "", err
	}
	if s.dims > 2 {
		s.nx = s.dims - 2
	}
	f := pow10i[prec]
	s.wide = prec > 7 || s.big > 2147483647 || s.first != nil && (abs64(s.first[0]) > 90*f || abs64(s.first[1]) > 180*f)
	s.kMax, s.width = kMaxNarrow, 5
	if s.wide {
		s.kMax, s.width = kMaxWide, 6
	}
	s.far = 8 + s.width
	all := s.allPaths(tree, nil)
	for d := 0; d < s.nx; d++ {
		c0, c1, safe := 0, 0, true
		for _, p := range all {
			var pv int64
			for i := 1; i < p.m; i++ {
				dv := p.pts[i][2+d] - p.pts[i-1][2+d]
				d2 := dv - pv
				pv = dv
				c0 += bitLen(zig64(dv))
				if zig64(d2) >= 1<<53 {
					safe = false
				}
				c1 += bitLen(zig64(d2))
			}
		}
		s.xpred[d] = safe && c1 < c0
	}
	var o uint64
	if s.wide {
		o |= 32
	}
	if s.open == 1 {
		o |= 16
	}
	if s.nx > 0 {
		o |= 8
	}
	if s.nx > 1 {
		o |= 4
	}
	if checksum {
		o |= 2
	}
	e.w.putHeader(tree.typ, prec, o, zp, s.xpred[0], mp, s.xpred[1])
	s.k1 = ki[prec]
	if err := s.emitBody(tree); err != nil {
		return "", err
	}
	return e.finish(checksum), nil
}
