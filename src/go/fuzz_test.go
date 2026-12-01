package geotini

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"math"
	"testing"
)

// Native fuzzing. Run one target at a time, for example:
//
//	go test -run '^$' -fuzz '^FuzzDecode$' -fuzztime 10m
//
// The seed corpus is every string in ../../vectors, so plain go test runs
// each target over the vectors too.

func addVectorStrings(f *testing.F) {
	for _, c := range loadVectors[decodeCase](f, "decode.json") {
		f.Add(c.String)
	}
	for _, c := range loadVectors[invalidCase](f, "invalid.json") {
		f.Add(c.String)
	}
	for _, c := range loadVectors[encodeCase](f, "encode.json") {
		f.Add(c.String)
	}
}

// decodeWithPrecisions is Decode plus the precisions the string carries.
func decodeWithPrecisions(s string) (Geometry, [3]int, Code) {
	d := getDecoder()
	defer putDecoder(d)
	g, c := d.decode(s)
	if c != 0 {
		return nil, [3]int{}, c
	}
	p := [3]int{d.prec, d.prec, d.prec}
	for x := 0; x < d.nx; x++ {
		for i, f := range pow10 {
			if f == d.xf[x] {
				p[1+x] = i
			}
		}
	}
	return g, p, 0
}

// walkPositions calls f for every position of g.
func walkPositions(g Geometry, f func(Position)) {
	switch g := deref(g).(type) {
	case Point:
		if len(g.Coordinates) > 0 {
			f(g.Coordinates)
		}
	case MultiPoint:
		for _, p := range g.Coordinates {
			f(p)
		}
	case LineString:
		for _, p := range g.Coordinates {
			f(p)
		}
	case MultiLineString:
		for _, l := range g.Coordinates {
			for _, p := range l {
				f(p)
			}
		}
	case Polygon:
		for _, l := range g.Coordinates {
			for _, p := range l {
				f(p)
			}
		}
	case MultiPolygon:
		for _, poly := range g.Coordinates {
			for _, l := range poly {
				for _, p := range l {
					f(p)
				}
			}
		}
	case GeometryCollection:
		for _, m := range g.Geometries {
			walkPositions(m, f)
		}
	}
}

// cos2Quirk reports whether g could hit the JavaScript encoder's cos2Int
// wrap at precision 0 (see TestJSQuirks), where an exact round trip isn't
// expected.
func cos2Quirk(g Geometry, prec int) bool {
	if prec != 0 {
		return false
	}
	found := false
	walkPositions(g, func(p Position) {
		if math.Abs(p[1]) >= 7e8 {
			found = true
		}
	})
	return found
}

func FuzzDecode(f *testing.F) {
	addVectorStrings(f)
	f.Fuzz(func(t *testing.T, s string) {
		g, precs, c := decodeWithPrecisions(s)
		_, err1 := DecodeLine(s)
		_, err2 := DecodeLinePositions(s)
		if !errors.Is(err1, err2) && !(err1 == nil && err2 == nil) {
			t.Fatalf("DecodeLine %v, DecodeLinePositions %v", err1, err2)
		}
		if c != 0 {
			return
		}
		n := 0
		walkPositions(g, func(Position) { n++ })
		if n > 25*len(s)+2 {
			t.Fatalf("%d points from %d characters", n, len(s))
		}
		// Encoding the decoded geometry at the string's precisions gives a
		// string that decodes to the same numbers.
		opts := Options{Precision: precs[0], ZPrecision: Prec(precs[1]), MPrecision: Prec(precs[2])}
		s2, err := Encode(g, opts)
		if err != nil {
			t.Fatalf("re-encoding %q: %v", s, err)
		}
		g2, err := Decode(s2)
		if err != nil {
			t.Fatalf("decoding re-encoded %q: %v", s2, err)
		}
		if !sameGeometry(g, g2) && !cos2Quirk(g, precs[0]) {
			a, _ := json.Marshal(g)
			b, _ := json.Marshal(g2)
			t.Fatalf("%q -> %s\nre-encoded %q -> %s", s, a, s2, b)
		}
	})
}

// byteSource turns fuzz input into numbers and choices.
type byteSource struct{ b []byte }

func (s *byteSource) u8() int {
	if len(s.b) == 0 {
		return 0
	}
	v := s.b[0]
	s.b = s.b[1:]
	return int(v)
}

func (s *byteSource) u64() uint64 {
	var buf [8]byte
	n := copy(buf[:], s.b)
	s.b = s.b[n:]
	return binary.LittleEndian.Uint64(buf[:])
}

// coord is a coordinate near the last one, or now and then any float64
// at all, NaN and infinities included.
func (s *byteSource) coord(last float64) float64 {
	switch s.u8() % 16 {
	case 0:
		return math.Float64frombits(s.u64())
	case 1:
		return float64(int32(s.u64())) / 1e3
	case 2:
		return last
	case 3:
		return -last
	default:
		scale := math.Pow(10, float64(s.u8()%12)-8)
		return last + float64(int8(s.u8()))*scale
	}
}

func (s *byteSource) pos(dims int, last *[4]float64) Position {
	p := make(Position, dims)
	for i := range p {
		p[i] = s.coord(last[i])
		last[i] = p[i]
	}
	return p
}

func (s *byteSource) path(dims int, last *[4]float64) []Position {
	n := s.u8()
	if n > 200 {
		n = n*4 - 600 // up to 420
	}
	ps := make([]Position, n)
	for i := range ps {
		ps[i] = s.pos(dims, last)
	}
	if n > 2 && s.u8()%3 == 0 {
		ps = append(ps, append(Position(nil), ps[0]...))
	}
	return ps
}

func (s *byteSource) geometry(dims, depth int, last *[4]float64) Geometry {
	k := s.u8() % 7
	if depth > 3 && k == 6 {
		k = 0
	}
	switch k {
	case 0:
		if s.u8()%8 == 0 {
			return Point{Coordinates: Position{}}
		}
		return Point{Coordinates: s.pos(dims, last)}
	case 1:
		return LineString{Coordinates: s.path(dims, last)}
	case 2:
		return MultiPoint{Coordinates: s.path(dims, last)}
	case 3:
		ls := make([][]Position, s.u8()%4)
		for i := range ls {
			ls[i] = s.path(dims, last)
		}
		return MultiLineString{Coordinates: ls}
	case 4:
		rs := make([][]Position, s.u8()%4)
		for i := range rs {
			rs[i] = s.path(dims, last)
		}
		return Polygon{Coordinates: rs}
	case 5:
		ps := make([][][]Position, s.u8()%3)
		for i := range ps {
			ps[i] = make([][]Position, s.u8()%3)
			for j := range ps[i] {
				ps[i][j] = s.path(dims, last)
			}
		}
		return MultiPolygon{Coordinates: ps}
	default:
		ms := make([]Geometry, s.u8()%4)
		for i := range ms {
			ms[i] = s.geometry(dims, depth+1, last)
		}
		return GeometryCollection{Geometries: ms}
	}
}

func FuzzEncode(f *testing.F) {
	f.Add([]byte{0, 5, 0, 1, 10, 4, 1, 2, 3, 4, 5, 6, 7, 8, 9})
	f.Add([]byte{3, 6, 1, 4, 3, 30, 4, 50, 60, 70, 4, 50, 60, 70, 4, 50, 60, 70})
	f.Add([]byte{1, 7, 2, 6, 2, 3, 1, 4, 3, 2, 3, 1, 5, 200, 4, 4, 4, 4, 4, 4, 4, 4})
	f.Add([]byte{0, 9, 0, 1, 255, 1, 0, 0, 0, 0, 0, 0, 240, 127})
	f.Fuzz(func(t *testing.T, data []byte) {
		s := &byteSource{b: data}
		dims := 2 + s.u8()%3
		prec := s.u8() % 16
		opts := Options{Precision: prec, Favor: Favor(s.u8() % 3), Checksum: s.u8()%4 == 0}
		zp, mp := prec, prec
		if s.u8()%2 == 0 {
			zp = s.u8() % 16
			opts.ZPrecision = Prec(zp)
		}
		if s.u8()%2 == 0 {
			mp = s.u8() % 16
			opts.MPrecision = Prec(mp)
		}
		start := [4]float64{float64(int8(s.u8())), float64(int8(s.u8())) / 2, 0, 0}
		g := s.geometry(dims, 0, &start)
		str, err := Encode(g, opts)
		if err != nil {
			if !errors.Is(err, ErrInvalidGeometry) {
				t.Fatalf("unexpected error %v", err)
			}
			return
		}
		got, err := Decode(str)
		if err != nil {
			t.Fatalf("decoding %q: %v", str, err)
		}
		want := quantizeGeometry(g, prec, zp, mp)
		if !sameGeometry(got, want) && !cos2Quirk(want, prec) {
			a, _ := json.Marshal(got)
			b, _ := json.Marshal(want)
			t.Fatalf("%+v %q:\n got %s\nwant %s", opts, str, a, b)
		}
	})
}

func FuzzEncodeLine(f *testing.F) {
	f.Add([]byte{5, 0, 20, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10})
	f.Add([]byte{6, 1, 200, 4, 50, 60, 70, 4, 50, 60, 70})
	f.Add([]byte{7, 2, 70, 9, 9, 9, 9, 9, 9, 9, 9, 9})
	f.Fuzz(func(t *testing.T, data []byte) {
		s := &byteSource{b: data}
		prec := s.u8() % 16
		opts := Options{Precision: prec, Favor: Favor(s.u8() % 3), Checksum: s.u8()%4 == 0}
		last := [4]float64{float64(int8(s.u8())) / 2, float64(int8(s.u8())), 0, 0}
		ps := s.path(2, &last)
		pts := make([][2]float64, len(ps))
		for i, p := range ps {
			pts[i] = [2]float64{p[0], p[1]}
		}
		str, err := EncodeLine(pts, opts)
		if err != nil {
			if !errors.Is(err, ErrInvalidGeometry) {
				t.Fatalf("unexpected error %v", err)
			}
			return
		}
		got, err := DecodeLine(str)
		if err != nil || len(got) != len(pts) {
			t.Fatalf("decoding %q: %d points, %v", str, len(got), err)
		}
		quirk := false
		for i, p := range pts {
			want := [2]float64{quantized(p[0], prec), quantized(p[1], prec)}
			if prec == 0 && math.Abs(want[0]) >= 7e8 {
				quirk = true
			}
			if got[i] != want && !quirk {
				t.Fatalf("%+v %q: point %d is %v, want %v", opts, str, i, got[i], want)
			}
		}
	})
}
