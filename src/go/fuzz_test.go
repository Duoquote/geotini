package geotini

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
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

// decodeWithSettings is Decode plus the settings the string carries: its
// precisions and its kind of check.
func decodeWithSettings(s string, o DecodeOptions) (Geometry, Options, Code) {
	l, err := o.limits()
	if err != nil {
		panic(err)
	}
	d := getDecoder()
	defer putDecoder(d)
	g, c := d.decode(s, nil, false, l)
	if c != 0 {
		return nil, Options{}, c
	}
	return g, d.settings(), 0
}

// decodeValueWithSettings is decodeWithSettings for a binary value.
func decodeValueWithSettings(b []byte, o DecodeOptions) (Geometry, Options, Code) {
	l, err := o.limits()
	if err != nil {
		panic(err)
	}
	d := getDecoder()
	defer putDecoder(d)
	g, c := d.decode("", b, true, l)
	if c != 0 {
		return nil, Options{}, c
	}
	return g, d.settings(), 0
}

// settings are the settings of what d decoded.
func (d *decoder) settings() Options {
	opts := Options{Precision: d.prec, ZPrecision: Prec(d.prec), MPrecision: Prec(d.prec), Checksum: Checksum(d.check)}
	if d.nx > 0 {
		opts.ZPrecision = Prec(d.xp[0])
	}
	if d.nx > 1 {
		opts.MPrecision = Prec(d.xp[1])
	}
	return opts
}

// held is what a decoded geometry counts against maxPositions (SPEC.md
// section 14): its positions, the closing copies included, and each path,
// polygon and geometry.
func held(g Geometry) int {
	switch g := deref(g).(type) {
	case Point:
		return 1 + len(g.Coordinates)/max(len(g.Coordinates), 1)
	case MultiPoint:
		return 2 + len(g.Coordinates)
	case LineString:
		return 2 + len(g.Coordinates)
	case MultiLineString:
		n := 1
		for _, l := range g.Coordinates {
			n += 1 + len(l)
		}
		return n
	case Polygon:
		n := 2
		for _, r := range g.Coordinates {
			n += 1 + len(r)
		}
		return n
	case MultiPolygon:
		n := 1
		for _, p := range g.Coordinates {
			n++
			for _, r := range p {
				n += 1 + len(r)
			}
		}
		return n
	case GeometryCollection:
		n := 1
		for _, m := range g.Geometries {
			n += held(m)
		}
		return n
	}
	return 0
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

func FuzzDecode(f *testing.F) {
	addVectorStrings(f)
	f.Fuzz(func(t *testing.T, s string) {
		g, opts, c := decodeWithSettings(s, DecodeOptions{})
		_, err1 := DecodeLine(s)
		_, err2 := DecodeLinePositions(s)
		if !errors.Is(err1, err2) && !(err1 == nil && err2 == nil) {
			t.Fatalf("DecodeLine %v, DecodeLinePositions %v", err1, err2)
		}
		canon, err := Canonical(s)
		b, errB := ToValue(s)
		if c != 0 {
			if !errors.Is(err, c.err()) {
				t.Fatalf("Decode %v, Canonical %v", c.err(), err)
			}
			if !errors.Is(errB, c.err()) {
				t.Fatalf("Decode %v, ToValue %v", c.err(), errB)
			}
			return
		}
		n := 0
		walkPositions(g, func(Position) { n++ })
		if n > 25*len(s)+2 {
			t.Fatalf("%d points from %d characters", n, len(s))
		}
		// The string's value decodes to the same numbers and turns back
		// into the string (SPEC.md section 23.6).
		if errB != nil {
			t.Fatalf("ToValue(%q): %v", s, errB)
		}
		if gb, err := DecodeValue(b); err != nil || !sameGeometry(g, gb) {
			t.Fatalf("%q: its value %x decodes differently (%v)", s, b, err)
		}
		if s2, err := FromValue(b); err != nil || s2 != s {
			t.Fatalf("%q: ToValue %x, FromValue %q (%v)", s, b, s2, err)
		}
		// The canonical string is what FavorSize writes at the string's
		// settings, it's its own canonical string, and it decodes to the
		// same numbers. So does what the other encoders write.
		if err != nil {
			t.Fatalf("Canonical(%q): %v", s, err)
		}
		if c2, err := Canonical(canon); err != nil || c2 != canon {
			t.Fatalf("Canonical(%q) = %q, and of that %q (%v)", s, canon, c2, err)
		}
		for _, f := range []Favor{FavorSize, FavorDefault, FavorSpeed} {
			opts.Favor = f
			s2, err := Encode(g, opts)
			if err != nil {
				t.Fatalf("re-encoding %q: %v", s, err)
			}
			if f == FavorSize && s2 != canon {
				t.Fatalf("%q: Canonical %q, FavorSize %q", s, canon, s2)
			}
			g2, err := Decode(s2)
			if err != nil {
				t.Fatalf("decoding re-encoded %q: %v", s2, err)
			}
			if !sameGeometry(g, g2) {
				a, _ := json.Marshal(g)
				b, _ := json.Marshal(g2)
				t.Fatalf("%q -> %s\nre-encoded %q -> %s", s, a, s2, b)
			}
		}
	})
}

// FuzzDecodeOptions checks the decoder options against the string decoded
// without them: a limit refuses exactly the strings that hold more, or are
// longer, than it allows, and changes nothing else, and a required check
// refuses exactly the strings without one.
func FuzzDecodeOptions(f *testing.F) {
	for i, c := range loadVectors[decodeCase](f, "decode.json") {
		f.Add(c.String, uint32(i%40), uint32(len(c.String)-i%3), i%5 == 0)
	}
	for i, c := range loadVectors[invalidCase](f, "invalid.json") {
		f.Add(c.String, uint32(i%40), uint32(len(c.String)+1-i%3), i%5 == 0)
	}
	f.Fuzz(func(t *testing.T, s string, maxPos, maxLen uint32, require bool) {
		maxPos, maxLen = maxPos>>1, maxLen>>1 // within an int on 32-bit platforms
		none := DecodeOptions{MaxLength: Limit(NoLimit), MaxPositions: Limit(NoLimit)}
		g, opts, c := decodeWithSettings(s, none)
		o := DecodeOptions{RequireChecksum: require, MaxPositions: Limit(int(maxPos)), MaxLength: Limit(int(maxLen))}
		_, _, c2 := decodeWithSettings(s, o)
		switch {
		case len(s) > int(maxLen):
			if c2 != CodeLimitExceeded {
				t.Fatalf("%q at maxLength %d: %v", s, maxLen, c2)
			}
		case require && c == 0 && opts.Checksum == ChecksumNone:
			if c2 != CodeChecksum {
				t.Fatalf("%q without a check, one required: %v", s, c2)
			}
		case require && c != 0:
			// Refused either way; a required check can come first.
			if c2 == 0 {
				t.Fatalf("%q: %v without options, accepted with %+v", s, c, o)
			}
		case c == 0:
			if h := held(g); h > int(maxPos) {
				if c2 != CodeLimitExceeded {
					t.Fatalf("%q holds %d, at maxPositions %d: %v", s, h, maxPos, c2)
				}
			} else if c2 != 0 {
				t.Fatalf("%q holds %d, at maxPositions %d: %v", s, h, maxPos, c2)
			}
		default:
			if c2 != c && c2 != CodeLimitExceeded {
				t.Fatalf("%q: %v without options, %v with %+v", s, c, c2, o)
			}
		}
		// Through DecodeLine, a LineString counts the same.
		if _, err := (DecodeOptions{MaxPositions: Limit(int(maxPos))}).DecodeLine(s); c == 0 && err == nil {
			if l, ok := g.(LineString); ok && len(l.Coordinates)+2 > int(maxPos) {
				t.Fatalf("%q: a line of %d positions passes maxPositions %d", s, len(l.Coordinates), maxPos)
			}
		}
	})
}

// FuzzDecodeValue decodes any bytes as a binary value (SPEC.md section 23).
// The decoder and the conversion refuse the same values with the same
// code. A value that decodes turns into a string that decodes to the same
// numbers and turns back into the value, its canonical value is the value
// of its canonical string, every encoder writes for it the value of what
// it writes as a string, and the options refuse exactly what they should.
//
//	go test -run '^$' -fuzz '^FuzzDecodeValue$' -fuzztime 10m
func FuzzDecodeValue(f *testing.F) {
	i := 0
	add := func(h *string, n int) {
		if h == nil {
			return
		}
		b, err := hex.DecodeString(*h)
		if err != nil {
			f.Fatal(err)
		}
		f.Add(b, uint32(i%40), uint32(len(b)+n-i%3), i%5 == 0)
		i++
	}
	for _, c := range loadVectors[decodeCase](f, "decode.json") {
		add(c.Binary, 0)
	}
	for _, c := range loadVectorsMin[decodeCase](f, "binary-decode.json", 30) {
		add(c.Binary, 0)
	}
	for _, c := range loadVectors[invalidCase](f, "binary-invalid.json") {
		add(c.Binary, 1)
	}
	for _, c := range loadVectors[encodeCase](f, "encode.json") {
		add(c.Binary, 0)
	}
	f.Fuzz(func(t *testing.T, b []byte, maxPos, maxLen uint32, require bool) {
		maxPos, maxLen = maxPos>>1, maxLen>>1 // within an int on 32-bit platforms
		keep := append([]byte(nil), b...)
		g, opts, c := decodeValueWithSettings(b, DecodeOptions{})
		_, err1 := DecodeLineValue(b)
		_, err2 := DecodeLinePositionsValue(b)
		if !errors.Is(err1, err2) && !(err1 == nil && err2 == nil) {
			t.Fatalf("DecodeLineValue %v, DecodeLinePositionsValue %v", err1, err2)
		}
		if c == CodeBadCharacter {
			t.Fatalf("%x: BAD_CHARACTER from a value", b)
		}
		canon, errC := CanonicalValue(b)
		s, errS := FromValue(b)
		if !bytes.Equal(b, keep) {
			t.Fatalf("the decoders changed the caller's bytes: %x, was %x", b, keep)
		}

		// The options, against the value decoded without them.
		none := DecodeOptions{MaxLength: Limit(NoLimit), MaxPositions: Limit(NoLimit)}
		if _, _, c0 := decodeValueWithSettings(b, none); c0 != c && c != CodeLimitExceeded {
			t.Fatalf("%x: %v with the default limits, %v without", b, c, c0)
		}
		o := DecodeOptions{RequireChecksum: require, MaxPositions: Limit(int(maxPos)), MaxLength: Limit(int(maxLen))}
		_, _, c2 := decodeValueWithSettings(b, o)
		switch {
		case len(b) > int(maxLen):
			if c2 != CodeLimitExceeded {
				t.Fatalf("%x at maxLength %d: %v", b, maxLen, c2)
			}
		case require && c == 0 && opts.Checksum == ChecksumNone:
			if c2 != CodeChecksum {
				t.Fatalf("%x without a check, one required: %v", b, c2)
			}
		case require && c != 0:
			if c2 == 0 {
				t.Fatalf("%x: %v without options, accepted with %+v", b, c, o)
			}
		case c == 0:
			if h := held(g); h > int(maxPos) {
				if c2 != CodeLimitExceeded {
					t.Fatalf("%x holds %d, at maxPositions %d: %v", b, h, maxPos, c2)
				}
			} else if c2 != 0 {
				t.Fatalf("%x holds %d, at maxPositions %d: %v", b, h, maxPos, c2)
			}
		default:
			if c2 != c && c2 != CodeLimitExceeded {
				t.Fatalf("%x: %v without options, %v with %+v", b, c, c2, o)
			}
		}

		if c != 0 {
			if !errors.Is(errC, c.err()) || !errors.Is(errS, c.err()) {
				t.Fatalf("%x: DecodeValue %v, CanonicalValue %v, FromValue %v", b, c.err(), errC, errS)
			}
			return
		}
		n := 0
		walkPositions(g, func(Position) { n++ })
		if n > 33*len(b)+2 {
			t.Fatalf("%d points from %d bytes", n, len(b))
		}
		if errC != nil || errS != nil {
			t.Fatalf("%x decodes, but CanonicalValue %v, FromValue %v", b, errC, errS)
		}
		if len(b) > len(s) {
			t.Fatalf("%x is longer than its string %q", b, s)
		}
		gs, err := Decode(s)
		if err != nil || !sameGeometry(g, gs) {
			t.Fatalf("%x: its string %q decodes differently (%v)", b, s, err)
		}
		if b2, err := ToValue(s); err != nil || !bytes.Equal(b2, b) {
			t.Fatalf("%x: FromValue %q, ToValue %x (%v)", b, s, b2, err)
		}
		cs, err := Canonical(s)
		if err != nil {
			t.Fatalf("Canonical(%q): %v", s, err)
		}
		if want, err := ToValue(cs); err != nil || !bytes.Equal(canon, want) {
			t.Fatalf("%x: CanonicalValue %x, the value of Canonical %q is %x (%v)", b, canon, cs, want, err)
		}
		for _, f := range []Favor{FavorSize, FavorDefault, FavorSpeed} {
			opts.Favor = f
			s2, err := Encode(g, opts)
			if err != nil {
				t.Fatalf("re-encoding %x: %v", b, err)
			}
			want, err := ToValue(s2)
			if err != nil {
				t.Fatalf("ToValue(%q): %v", s2, err)
			}
			if got, err := EncodeValue(g, opts); err != nil || !bytes.Equal(got, want) {
				t.Fatalf("%x favor %d: EncodeValue %x (%v), the value of Encode %q is %x", b, f, got, err, s2, want)
			}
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
		opts := Options{Precision: prec, Favor: Favor(s.u8() % 3), Checksum: Checksum(s.u8() % 3)}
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
		if !sameGeometry(got, want) {
			a, _ := json.Marshal(got)
			b, _ := json.Marshal(want)
			t.Fatalf("%+v %q:\n got %s\nwant %s", opts, str, a, b)
		}
		// Whatever the encoder, the canonical string is FavorSize's.
		size := opts
		size.Favor = FavorSize
		canon, err := Encode(g, size)
		if err != nil {
			t.Fatalf("FavorSize: %v", err)
		}
		if c, err := Canonical(str); err != nil || c != canon {
			t.Fatalf("%+v: Canonical(%q) = %q (%v), FavorSize %q", opts, str, c, err, canon)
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
		opts := Options{Precision: prec, Favor: Favor(s.u8() % 3), Checksum: Checksum(s.u8() % 3)}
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
		for i, p := range pts {
			want := [2]float64{quantized(p[0], prec), quantized(p[1], prec)}
			if got[i] != want {
				t.Fatalf("%+v %q: point %d is %v, want %v", opts, str, i, got[i], want)
			}
		}
	})
}
