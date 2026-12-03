package geotini

import (
	"errors"
	"math/rand/v2"
	"strings"
	"testing"
)

// TestQuirksFixed covers places where an encoder once differed from SPEC.md.
// Each string is the canonical encoder's, from the JavaScript package, and
// decodes back to its input.
func TestQuirksFixed(t *testing.T) {
	// 1. Lines take ZPrecision and MPrecision like any geometry.
	line := []Position{{1, 2, 3}, {4, 5, 6}, {1, 2, 3}}
	for _, f := range []Favor{FavorDefault, FavorSize, FavorSpeed} {
		s, err := EncodeLinePositions(line, Options{Precision: 5, ZPrecision: Prec(2), Favor: f})
		if err != nil || s != "4qQQ0yWqA2KzAKlgAkSk-Ak-BAASs" {
			t.Errorf("EncodeLinePositions with ZPrecision, favor %d: %q (%v)", f, s, err)
		}
		if got, err := DecodeLinePositions(s); err != nil || !samePath(got, line) {
			t.Errorf("decode %q: %v (%v)", s, got, err)
		}
	}
	// 2. At precision 0 a ring whose first latitude is 8e8 isn't on the
	//    globe, and its ortho scale is 4096, planar (SPEC.md section 9.4).
	rect := func(w, h float64) MultiPolygon {
		return MultiPolygon{Coordinates: [][][]Position{
			{{{0, 0}, {10, 0}, {10, 10}, {0, 10}, {0, 0}}},
			{{{1000, 8e8}, {1000 + w, 8e8}, {1003 + w, 8e8 + h}, {1003, 8e8 + h}, {1000, 8e8}}},
		}}
	}
	for _, q := range []struct {
		w, h float64
		s    string
	}{
		{1000, 400, "6gBq4KCgLIhnPr68H9gAAB9DgAgeAAgREY"},
		{7000, 3000, "6gBq4KCgLIhnPr68H9gAAB9AAZiAA1ggXcD"},
		{123, 4567, "6gBq4KCgLIhnPr68H9gAAB9DgEbAACBw5m"},
	} {
		g := rect(q.w, q.h)
		s, err := Encode(g, Options{Precision: 0, Favor: FavorSize})
		if err != nil || s != q.s {
			t.Errorf("encode %v x %v: %q (%v), want %q", q.w, q.h, s, err, q.s)
		}
		back, err := Decode(q.s)
		if err != nil || !sameGeometry(back, g) {
			t.Errorf("decode %q: %v (%v)", q.s, back, err)
		}
	}
	for _, c := range []struct {
		lat  int64
		prec int
		c2   int32
	}{
		{0, 0, 4096}, {90, 0, 16}, {-90, 0, 16}, {91, 0, 4096}, {-91, 0, 4096},
		{9e8, 7, 16}, {9e8 + 1, 7, 4096}, {754974720, 0, 4096}, {-2147483648, 0, 4096},
		{1 << 50, 15, 4089}, {1 << 50, 14, 3940}, {1 << 50, 0, 4096}, {45e5, 5, 2048},
	} {
		if got := cos2Spec(c.lat, c.prec); got != c.c2 {
			t.Errorf("cos2Spec(%d, %d) = %d, want %d", c.lat, c.prec, got, c.c2)
		}
	}
}

// TestOneStringPerLine: EncodeLine(points) and Encode of the LineString with
// the same positions write the same string, at every setting (SPEC.md
// section 16.1).
func TestOneStringPerLine(t *testing.T) {
	r := rand.New(rand.NewPCG(5, 6))
	for i := 0; i < 3000; i++ {
		g := &gen{r: r, dims: []int{2, 2, 3, 4}[r.IntN(4)]}
		n := []int{0, 1, 2, 3, 4, 5, 17, 18, 19, 64, 65, 66, 200}[r.IntN(13)]
		geo := g.path(n, r.IntN(4) == 0)
		prec := r.IntN(16)
		opts := Options{Precision: prec, Checksum: Checksum(r.IntN(3)), Favor: Favor(r.IntN(3))}
		if g.dims > 2 && r.IntN(2) == 0 {
			opts.ZPrecision = Prec(r.IntN(16))
		}
		if g.dims > 3 && r.IntN(2) == 0 {
			opts.MPrecision = Prec(r.IntN(4))
		}
		lat := make([]Position, len(geo))
		pairs := make([][2]float64, len(geo))
		for j, p := range geo {
			q := append(Position(nil), p...)
			q[0], q[1] = p[1], p[0]
			lat[j] = q
			pairs[j] = [2]float64{p[1], p[0]}
		}
		want, err1 := Encode(LineString{Coordinates: geo}, opts)
		got, err2 := EncodeLinePositions(lat, opts)
		if (err1 == nil) != (err2 == nil) || got != want {
			t.Fatalf("case %d %+v: Encode %q (%v), EncodeLinePositions %q (%v)", i, opts, want, err1, got, err2)
		}
		if g.dims == 2 {
			if got, err := EncodeLine(pairs, opts); got != want || (err == nil) != (err1 == nil) {
				t.Fatalf("case %d %+v: Encode %q (%v), EncodeLine %q (%v)", i, opts, want, err1, got, err)
			}
		}
	}
}

// TestCanonicalForms: every string the encoders write is valid, Canonical
// gives FavorSize's string for it, and that string is its own canonical
// string. CanonicalTo is the canonical string at the target.
func TestCanonicalForms(t *testing.T) {
	r := rand.New(rand.NewPCG(8, 9))
	for i := 0; i < 2000; i++ {
		g := &gen{r: r, dims: []int{2, 2, 2, 3, 4}[r.IntN(5)]}
		geom := g.geometry(0)
		prec := []int{5, 6, 7, r.IntN(16)}[r.IntN(4)]
		opts := Options{Precision: prec, Checksum: Checksum(r.IntN(3)), Favor: Favor(r.IntN(3))}
		s, err := Encode(geom, opts)
		if err != nil {
			continue // past 2^50 at a high precision
		}
		size := opts
		size.Favor = FavorSize
		want, err := Encode(geom, size)
		if err != nil {
			t.Fatal(err)
		}
		if c, err := Canonical(s); err != nil || c != want {
			t.Fatalf("case %d: Canonical(%q) = %q (%v), want %q", i, s, c, err, want)
		}
		if c, err := Canonical(want); err != nil || c != want {
			t.Fatalf("case %d: Canonical(%q) = %q (%v)", i, want, c, err)
		}
		to := Options{Precision: r.IntN(8), Checksum: Checksum(r.IntN(3))}
		dec, _ := Decode(s)
		w2, err2 := Encode(dec, Options{Precision: to.Precision, Checksum: to.Checksum, Favor: FavorSize})
		c2, err := CanonicalTo(s, to)
		if c2 != w2 || (err == nil) != (err2 == nil) {
			t.Fatalf("case %d: CanonicalTo(%q, %+v) = %q (%v), want %q (%v)", i, s, to, c2, err, w2, err2)
		}
	}
}

func TestDecodeOptions(t *testing.T) {
	// "IQ", the empty LineString, holds 2: the geometry and the path.
	for _, c := range []struct {
		o    DecodeOptions
		s    string
		want error
	}{
		{DecodeOptions{MaxPositions: Limit(2)}, "IQ", nil},
		{DecodeOptions{MaxPositions: Limit(1)}, "IQ", ErrLimitExceeded},
		{DecodeOptions{MaxPositions: Limit(0)}, "A", ErrLimitExceeded},
		{DecodeOptions{MaxLength: Limit(1)}, "IQ", ErrLimitExceeded},
		{DecodeOptions{MaxLength: Limit(2)}, "IQ", nil},
		{DecodeOptions{MaxLength: Limit(0)}, "", ErrTruncated},
		{DecodeOptions{MaxLength: Limit(NoLimit), MaxPositions: Limit(NoLimit)}, "IQ", nil},
		{DecodeOptions{RequireChecksum: true}, "IQ", ErrChecksum},
		{DecodeOptions{RequireChecksum: true}, "4MDgMjBBSydNArK", nil},
		{DecodeOptions{RequireChecksum: true}, "4MFgMjBBSydNAh6svhg", nil},
		{DecodeOptions{RequireChecksum: true}, "8", ErrUnsupportedVersion},
	} {
		_, err := c.o.Decode(c.s)
		if !errors.Is(err, c.want) || (c.want == nil) != (err == nil) {
			t.Errorf("%+v %q: %v, want %v", c.o, c.s, err, c.want)
		}
	}
	// An option that isn't one of its values is the caller's error, before
	// the string is looked at, the empty string included.
	for _, o := range []DecodeOptions{{MaxLength: Limit(-1)}, {MaxPositions: Limit(-5)}} {
		if _, err := o.Decode(""); !errors.Is(err, ErrInvalidOptions) {
			t.Errorf("%+v: %v", o, err)
		}
		if _, err := o.DecodeLine("IQ"); !errors.Is(err, ErrInvalidOptions) {
			t.Errorf("%+v: %v", o, err)
		}
		if _, err := o.DecodeLinePositions("IQ"); !errors.Is(err, ErrInvalidOptions) {
			t.Errorf("%+v: %v", o, err)
		}
		if _, err := o.Canonical("IQ"); !errors.Is(err, ErrInvalidOptions) {
			t.Errorf("%+v: %v", o, err)
		}
	}
	for _, to := range []Options{{Precision: 16}, {Precision: 5, Favor: FavorSpeed}, {Precision: 5, Checksum: 7}} {
		if _, err := CanonicalTo("", to); !errors.Is(err, ErrInvalidOptions) {
			t.Errorf("CanonicalTo %+v: %v", to, err)
		}
	}
	if _, err := CanonicalTo("Cxl1A1Z-A", Options{Precision: 15}); err != nil {
		t.Errorf("Point [0, 0] at precision 15: %v", err)
	}
	if _, err := CanonicalTo("4LBbvrwgDd9eEA", Options{Precision: 15}); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("Point [500, 500] at precision 15: %v", err)
	}
	// A refusal for a limit doesn't allocate either.
	o := DecodeOptions{MaxLength: Limit(4)}
	if n := testing.AllocsPerRun(100, func() { _, _ = o.Decode("DZqSC6hPP") }); n != 0 {
		t.Errorf("a refusal for MaxLength allocates %v times", n)
	}
	// The default maxPositions: a line of 2^20 - 2 points holds 2^20.
	pts := make([][2]float64, DefaultMaxPositions-2)
	s, err := EncodeLine(pts, Options{Precision: 5})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decode(s); err != nil {
		t.Errorf("2^20 positions: %v", err)
	}
	pts = append(pts, [2]float64{})
	if s, err = EncodeLine(pts, Options{Precision: 5}); err != nil {
		t.Fatal(err)
	}
	for _, f := range []func(string) error{
		func(s string) error { _, err := Decode(s); return err },
		func(s string) error { _, err := DecodeLine(s); return err },
		func(s string) error { _, err := DecodeLinePositions(s); return err },
		func(s string) error { _, err := Canonical(s); return err },
	} {
		if err := f(s); !errors.Is(err, ErrLimitExceeded) {
			t.Errorf("2^20 + 1 positions: %v", err)
		}
	}
	if _, err := (DecodeOptions{MaxPositions: Limit(NoLimit)}).Decode(s); err != nil {
		t.Errorf("2^20 + 1 positions without a limit: %v", err)
	}
	// The default maxLength.
	long := "4" + strings.Repeat("A", DefaultMaxLength)
	if _, err := Decode(long); !errors.Is(err, ErrLimitExceeded) {
		t.Errorf("2^24 + 1 characters: %v", err)
	}
	if _, err := (DecodeOptions{MaxLength: Limit(NoLimit)}).Decode(long); !errors.Is(err, ErrTrailingData) {
		t.Errorf("2^24 + 1 characters without a limit: %v", err)
	}
}
