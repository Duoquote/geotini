package geotini

import (
	"errors"
	"runtime"
	"strings"
	"testing"
	"time"
)

// Decompression bombs (SPEC.md section 15): forged counts are refused before
// anything is allocated, and the largest real expansion is 24 points per
// character.

// forge builds a string from bit fields: pairs of (bit count, value).
func forge(fields ...uint64) string {
	var w bitWriter
	for i := 0; i < len(fields); i += 2 {
		w.putBig(int(fields[i]), fields[i+1])
	}
	return string(w.text(nil))
}

// allocBytes is how many bytes f allocates, from the runtime's counters.
func allocBytes(f func()) uint64 {
	var a, b runtime.MemStats
	runtime.GC()
	runtime.ReadMemStats(&a)
	f()
	runtime.ReadMemStats(&b)
	return b.TotalAlloc - a.TotalAlloc
}

func TestBombCounts(t *testing.T) {
	maxCountBits := func(n uint64) (int, uint64) { // Exp-Golomb of order 3
		v := n + 8
		z := 0
		for v>>(z+4) != 0 {
			z++
		}
		return 2*z + 4, v
	}
	cb, cv := maxCountBits(maxCount)
	cases := []struct {
		name string
		s    string
		code Code
	}{
		// LineString p5, delta, open, 134,217,719 points, then a few bytes.
		{"line count", forge(4, 2, 2, 0, 1, 0, uint64(cb), cv, 64, 0), CodeCountTooLarge},
		// The same count as a MultiLineString's number of lines.
		{"container count", forge(5, 18, 2, 0, uint64(cb), cv, 64, 0), CodeCountTooLarge},
		// MultiPolygon with 134 million polygons.
		{"polygons", forge(4, 6, 2, 0, uint64(cb), cv, 64, 0), CodeCountTooLarge},
		// A Polygon whose ring count is huge.
		{"rings", forge(4, 4, 2, 0, 1, 0, uint64(cb), cv, 64, 0), CodeCountTooLarge},
		// A GeometryCollection of 134 million members.
		{"members", forge(5, 20, uint64(cb), cv, 64, 0), CodeCountTooLarge},
		// 24 leading zeros in a count.
		{"count zeros", forge(4, 2, 2, 0, 1, 0, 30, 0, 30, 1), CodeCountTooLarge},
		// 8 + 4 * bitsLeft points: one past the bounds rule.
		{"just past the bound", forge(4, 2, 2, 0, 1, 0, 10, 8+4*12+8, 12, 0), CodeCountTooLarge},
		// A split mode allows one point per bit left.
		{"split mode bound", forge(4, 2, 2, 2, 1, 0, 8, 8+30+8, 30, 0), CodeCountTooLarge},
	}
	for _, c := range cases {
		var err error
		n := allocBytes(func() { _, err = Decode(c.s) })
		var gerr Error
		if !errors.As(err, &gerr) || gerr.Code != c.code {
			t.Errorf("%s %q: %v, want %s", c.name, c.s, err, c.code)
		}
		if n > 64<<10 {
			t.Errorf("%s: allocated %d bytes", c.name, n)
		}
		if _, err := DecodeLine(c.s); err == nil {
			t.Errorf("%s: DecodeLine accepted it", c.name)
		}
	}
}

func TestBombDepth(t *testing.T) {
	// 33 nested collections, each with one member: refused at depth 32.
	var fields []uint64
	fields = append(fields, 5, 20) // GeometryCollection p5
	for i := 0; i < 33; i++ {
		fields = append(fields, 4, 9, 3, 6) // count 1, member type 6
	}
	fields = append(fields, 64, 0)
	if _, err := Decode(forge(fields...)); !errors.Is(err, ErrTooDeep) {
		t.Errorf("33 deep: %v", err)
	}
	// Thousands of levels can't recurse further than 32.
	deep := strings.Repeat("pRo", 5000)
	start := time.Now()
	if _, err := Decode(deep); err == nil {
		t.Error("deep string accepted")
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("deep string took %v", d)
	}
}

func TestBombExpansion(t *testing.T) {
	// The densest real strings: a closed line of one repeated point is all
	// zero blocks, 16 points in 4 bits.
	for _, n := range []int{1000, 100000, 1000000} {
		pts := make([][2]float64, n)
		for i := range pts {
			pts[i] = [2]float64{52.5, 13.4}
		}
		s, err := EncodeLine(pts, Options{Precision: 5})
		if err != nil {
			t.Fatal(err)
		}
		var got [][2]float64
		bytes := allocBytes(func() { got, err = DecodeLine(s) })
		if err != nil || len(got) != n {
			t.Fatalf("%d points: %d (%v)", n, len(got), err)
		}
		ratio := float64(n) / float64(len(s))
		if ratio > 24 {
			t.Errorf("%d points in %d characters: %.1f per character", n, len(s), ratio)
		}
		// 16 bytes a point, plus the decoder's buffers.
		if limit := uint64(40*len(s)*24) + 1<<20; bytes > limit {
			t.Errorf("%d points: %d bytes allocated, limit %d", n, bytes, limit)
		}
		t.Logf("%d points: %d characters, %.1f points per character, %d bytes allocated", n, len(s), ratio, bytes)

		g, err := Decode(s)
		if err != nil || len(g.(LineString).Coordinates) != n {
			t.Fatalf("Decode: %v", err)
		}
	}
}

func TestBombLongStrings(t *testing.T) {
	// Long strings of one character, and long random-looking strings, are
	// refused or decoded in linear time.
	for _, c := range []string{"A", "_", "Q", "I", "4", "g", "w", "0"} {
		s := strings.Repeat(c, 1<<20)
		start := time.Now()
		_, err1 := Decode(s)
		_, err2 := DecodeLine(s)
		if d := time.Since(start); d > 2*time.Second {
			t.Errorf("%q x 1M: %v", c, d)
		}
		t.Logf("%q x 1M: %v, %v", c, err1, err2)
	}
}
