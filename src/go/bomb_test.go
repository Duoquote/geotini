package geotini

import (
	"errors"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Decompression bombs (SPEC.md section 15): forged counts are refused before
// anything is allocated, and the largest real expansion is 24 points per
// character. A count the rest of the string can't hold is TRUNCATED, the
// same accident as a field that runs off the end; COUNT_TOO_LARGE is only a
// count with more than 23 leading zeros.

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
		{"line count", forge(4, 2, 2, 0, 1, 0, uint64(cb), cv, 64, 0), CodeTruncated},
		// The same count as a MultiLineString's number of lines.
		{"container count", forge(5, 18, 2, 0, uint64(cb), cv, 64, 0), CodeTruncated},
		// MultiPolygon with 134 million polygons.
		{"polygons", forge(4, 6, 2, 0, uint64(cb), cv, 64, 0), CodeTruncated},
		// A Polygon whose ring count is huge.
		{"rings", forge(4, 4, 2, 0, 1, 0, uint64(cb), cv, 64, 0), CodeTruncated},
		// A GeometryCollection of 134 million members.
		{"members", forge(5, 20, uint64(cb), cv, 64, 0), CodeTruncated},
		// 24 leading zeros in a count.
		{"count zeros", forge(4, 2, 2, 0, 1, 0, 30, 0, 30, 1), CodeCountTooLarge},
		// 8 + 4 * bitsLeft points: one past the bounds rule.
		{"just past the bound", forge(4, 2, 2, 0, 1, 0, 10, 8+4*12+8, 12, 0), CodeTruncated},
		// A split mode allows one point per bit left.
		{"split mode bound", forge(4, 2, 2, 2, 1, 0, 8, 8+30+8, 30, 0), CodeTruncated},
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

type adversarialCase struct {
	name string
	s    string // a string, or the bytes of a value from adversarialBytes
	code Code
}

// adversarial returns strings of the given length whose every count is the
// largest the bounds rule lets through at that point, with data that is
// refused right after the counts. A string can pass the rule at every level
// at once: 32 nested collections of 1.5 million members each fit in a
// megabyte, and so does a path of 24 million points.
func adversarial(chars int) []adversarialCase { return adversarialIn(chars, 6) }

// adversarialBytes is adversarial for binary values of n bytes (SPEC.md
// section 23.4): the same counts for 8 bits a byte.
func adversarialBytes(n int) []adversarialCase { return adversarialIn(n, 8) }

func adversarialIn(chars, width int) []adversarialCase {
	// After a path's count: a p5 first position of zero bits, then a block
	// parameter in the long form the short one could write.
	fail := strings.Repeat("0", 49) + "00000000 00011"
	var total int
	var bits []byte
	eg3 := func(n int) string { // Exp-Golomb of order 3
		b := strconv.FormatInt(int64(n+8), 2)
		return strings.Repeat("0", len(b)-4) + b
	}
	put := func(s string) { bits = append(bits, strings.ReplaceAll(s, " ", "")...) }
	left := func(c string) int { return total - len(bits) - len(c) }
	// The largest container count with per bits left per part; 4 is the
	// bounds rule.
	part := func(per int) {
		n := total / 4
		for c := eg3(n); n > left(c)/per; c = eg3(n) {
			n = left(c) / per
		}
		put(eg3(n))
	}
	container := func() { part(4) }
	// The largest point count with pct points per 100 bits left: 400 is the
	// bounds rule in a paired mode, 100 in a split one.
	points := func(pct int) {
		n := 4 * total
		for c := eg3(n); int64(n) > int64(pct)*int64(left(c))/100+1; c = eg3(n) {
			n = int(int64(pct)*int64(left(c))/100 + 1)
		}
		put(eg3(n))
	}
	path := func(split bool) {
		if split {
			points(100)
		} else {
			points(400)
		}
	}
	build := func(f func()) string {
		total, bits = width*chars, nil
		f()
		for len(bits) < total {
			bits = append(bits, '1')
		}
		out := make([]byte, chars)
		for i := range out {
			v, _ := strconv.ParseUint(string(bits[width*i:width*i+width]), 2, 8)
			if width == 8 {
				out[i] = byte(v)
			} else {
				out[i] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"[v]
			}
		}
		return string(out)
	}
	collections := func() {
		put("10100")
		container()
		for i := 0; i < 31; i++ {
			put("110")
			container()
		}
	}
	cases := []adversarialCase{
		{"path", build(func() { put("0010 00 0"); path(false); put(fail) }), CodeNonCanonical},
		{"split path", build(func() { put("0010 10 0"); path(true); put(fail) }), CodeNonCanonical},
		{"wide path with Z", build(func() {
			put("1110 001 0101 101000 0101 0 00 0")
			path(false)
			put(strings.Repeat("0", 18) + "00000000 000011")
		}), CodeNonCanonical},
		{"wide path with Z and M", build(func() {
			put("1110 001 0101 101100 0101 0 0101 0 00 0")
			path(false)
			put(strings.Repeat("0", 24) + "00000000 000011")
		}), CodeNonCanonical},
		{"MultiLineString", build(func() { put("10010 00"); container(); put("0"); path(false); put(fail) }), CodeNonCanonical},
		{"MultiPolygon", build(func() {
			put("0110 00")
			container()
			put("0")
			container()
			path(false)
			put(fail)
		}), CodeNonCanonical},
		// Just under the most the decoder sizes exactly: one part per 32
		// bits left, one value per bit left, 2 values a point.
		{"MultiPolygon at the exact-size limits", build(func() {
			put("0110 00")
			part(33)
			put("0")
			container()
			points(49)
			put(fail)
		}), CodeNonCanonical},
		// The same for points of 3 and 4 values, and just past it.
		{"path with Z at the exact-size limit", build(func() {
			put("1110 001 0101 101000 0101 0 00 0")
			points(33)
			put(strings.Repeat("0", 18) + "00000000 000011")
		}), CodeNonCanonical},
		{"path with Z past the exact-size limit", build(func() {
			put("1110 001 0101 101000 0101 0 00 0")
			points(34)
			put(strings.Repeat("0", 18) + "00000000 000011")
		}), CodeNonCanonical},
		{"path with Z and M at the exact-size limit", build(func() {
			put("1110 001 0101 101100 0101 0 0101 0 00 0")
			points(24)
			put(strings.Repeat("0", 24) + "00000000 000011")
		}), CodeNonCanonical},
		{"path with Z and M past the exact-size limit", build(func() {
			put("1110 001 0101 101100 0101 0 0101 0 00 0")
			points(26)
			put(strings.Repeat("0", 24) + "00000000 000011")
		}), CodeNonCanonical},
		{"32 collections", build(func() { collections(); put("111") }), CodeUnsupportedVersion},
		{"32 collections, MultiPolygon", build(func() {
			collections()
			put("101 00")
			container()
			put("0")
			container()
			path(false)
			put(fail)
		}), CodeNonCanonical},
	}
	return cases
}

// TestBombValue is the bomb tests for binary values (SPEC.md section 23.4):
// a value expands by at most 32 positions a byte, forged counts are
// refused before anything is allocated for them, the counts the bounds
// rule lets through allocate what they would in a string of the same bits,
// and the default limits refuse what they should without work.
func TestBombValue(t *testing.T) {
	// Forged counts.
	maxCountBits := func(n uint64) (int, uint64) {
		v := n + 8
		z := 0
		for v>>(z+4) != 0 {
			z++
		}
		return 2*z + 4, v
	}
	cb, cv := maxCountBits(maxCount)
	for _, fields := range [][]uint64{
		{4, 2, 2, 0, 1, 0, uint64(cb), cv, 64, 0},
		{5, 18, 2, 0, uint64(cb), cv, 64, 0},
		{4, 6, 2, 0, uint64(cb), cv, 64, 0},
		{4, 4, 2, 0, 1, 0, uint64(cb), cv, 64, 0},
		{5, 20, uint64(cb), cv, 64, 0},
	} {
		var w bitWriter
		for i := 0; i < len(fields); i += 2 {
			w.putBig(int(fields[i]), fields[i+1])
		}
		b := w.bytes(nil)
		var err error
		n := allocBytes(func() { _, err = DecodeValue(b) })
		if !errors.Is(err, ErrTruncated) {
			t.Errorf("%x: %v, want TRUNCATED", b, err)
		}
		if n > 64<<10 {
			t.Errorf("%x: allocated %d bytes", b, n)
		}
	}

	// The densest real value: a closed line of one repeated point.
	for _, n := range []int{1000, 1000000} {
		pts := make([][2]float64, n)
		for i := range pts {
			pts[i] = [2]float64{52.5, 13.4}
		}
		b, err := EncodeLineValue(pts, Options{Precision: 5})
		if err != nil {
			t.Fatal(err)
		}
		var got [][2]float64
		alloc := allocBytes(func() { got, err = DecodeLineValue(b) })
		if err != nil || len(got) != n {
			t.Fatalf("%d points: %d (%v)", n, len(got), err)
		}
		if ratio := float64(n) / float64(len(b)); ratio > 32 {
			t.Errorf("%d points in %d bytes: %.1f per byte", n, len(b), ratio)
		}
		if limit := uint64(40*len(b)*32) + 1<<20; alloc > limit {
			t.Errorf("%d points: %d bytes allocated, limit %d", n, alloc, limit)
		}
	}

	// Every count as large as the bounds rule allows, without and with the
	// default limits.
	none := DecodeOptions{MaxPositions: Limit(NoLimit)}
	for _, size := range []int{10_000, 1_000_000} {
		eq := size * 4 / 3 // the characters of a string of as many bits
		for _, c := range adversarialBytes(size) {
			b := []byte(c.s)
			var err error
			var took time.Duration
			n := allocBytes(func() {
				start := time.Now()
				_, err = none.DecodeValue(b)
				took = time.Since(start)
			})
			if !errors.Is(err, c.code.err()) {
				t.Errorf("%s (%d bytes): %v, want %s", c.name, size, err, c.code)
			}
			limit := uint64(2*eq) + 4<<20
			if strings.Contains(c.name, " at the exact-size limit") {
				limit += uint64(52 * eq)
			}
			if n > limit {
				t.Errorf("%s (%d bytes): allocated %d bytes, limit %d", c.name, size, n, limit)
			}
			if took > 100*time.Millisecond {
				t.Errorf("%s (%d bytes): took %v", c.name, size, took)
			}
			if _, err := DecodeValue(b); size == 1_000_000 && strings.Contains(c.name, "path") && !errors.Is(err, ErrLimitExceeded) {
				t.Errorf("%s (%d bytes) at the default limits: %v, want LIMIT_EXCEEDED", c.name, size, err)
			}
		}
	}

	long := make([]byte, DefaultMaxLength+1)
	if _, err := DecodeValue(long); !errors.Is(err, ErrLimitExceeded) {
		t.Errorf("2^24 + 1 bytes: %v", err)
	}
	if n := testing.AllocsPerRun(10, func() { _, _ = DecodeValue(long) }); n != 0 {
		t.Errorf("2^24 + 1 bytes: %v allocations", n)
	}
	// A value the default maxPositions can't be passed by isn't counted:
	// 2^20 / 32 bytes.
	d := getDecoder()
	if d.begin(DefaultMaxPositions/32, true, defaultLimits); d.counting {
		t.Error("a value of 2^15 bytes is counted")
	}
	if d.begin(DefaultMaxPositions/32+1, true, defaultLimits); !d.counting {
		t.Error("a value of 2^15 + 1 bytes isn't counted")
	}
	putDecoder(d)
}

func TestBombCountsWithNothingBehind(t *testing.T) {
	// Before the slices grew with the data, a megabyte of 32 collections
	// allocated 769 MB, and one of a single path 385 MB. This is without a
	// limit on positions; the default one refuses these strings at a count.
	o := DecodeOptions{MaxPositions: Limit(NoLimit)}
	for _, chars := range []int{10_000, 100_000, 1_000_000} {
		for _, c := range adversarial(chars) {
			fns := []func(string) error{func(s string) error { _, err := o.Decode(s); return err }}
			if strings.Contains(c.name, "path") {
				fns = append(fns, func(s string) error { _, err := o.DecodeLine(s); return err })
			}
			for _, fn := range fns {
				var err error
				var took time.Duration
				n := allocBytes(func() {
					start := time.Now()
					err = fn(c.s)
					took = time.Since(start)
				})
				var gerr Error
				if !errors.As(err, &gerr) || gerr.Code != c.code {
					t.Errorf("%s (%d): %v, want %s", c.name, chars, err, c.code)
				}
				// The decoder's copy of the string, and the first part of
				// a path and of each count: a few megabytes at most. At the
				// exact-size limits, 8 bytes a value for a value a bit.
				limit := uint64(2*chars) + 4<<20
				if strings.Contains(c.name, " at the exact-size limit") {
					limit += uint64(52 * chars)
					// It did size the path exactly.
					if chars == 1_000_000 && n < uint64(40*chars) {
						t.Errorf("%s (%d): allocated only %d bytes", c.name, chars, n)
					}
				}
				if n > limit {
					t.Errorf("%s (%d): allocated %d bytes, limit %d", c.name, chars, n, limit)
				}
				if took > 100*time.Millisecond {
					t.Errorf("%s (%d): took %v", c.name, chars, took)
				}
			}
		}
	}
}

// TestBombDefaultLimits: with the default maxPositions, a string that holds
// more than 2^20 is refused at the count that says so, before the work and
// before anything is reserved for the path, and a string longer than 2^24
// characters before anything is read. The strings that hold less are
// refused as they are without a limit.
func TestBombDefaultLimits(t *testing.T) {
	for _, chars := range []int{100_000, 1_000_000} {
		for _, c := range adversarial(chars) {
			for _, fn := range []func(string) error{
				func(s string) error { _, err := Decode(s); return err },
				func(s string) error { _, err := Canonical(s); return err },
			} {
				var err error
				n := allocBytes(func() { err = fn(c.s) })
				var gerr Error
				if !errors.As(err, &gerr) || gerr.Code != CodeLimitExceeded && gerr.Code != c.code {
					t.Errorf("%s (%d): %v, want LIMIT_EXCEEDED or %s", c.name, chars, err, c.code)
				}
				if chars == 1_000_000 && strings.Contains(c.name, "path") && gerr.Code != CodeLimitExceeded {
					t.Errorf("%s (%d): %v, want LIMIT_EXCEEDED", c.name, chars, err)
				}
				// The parts of a MultiPolygon at one per 32 bits left are
				// reserved before any polygon counts.
				limit := uint64(2*chars) + 2<<20
				if strings.Contains(c.name, "MultiPolygon at") {
					limit += uint64(6 * chars)
				}
				if gerr.Code != CodeLimitExceeded && strings.Contains(c.name, " at the exact-size limit") {
					limit += uint64(52 * chars) // within the limit: sized exactly
				}
				if n > limit {
					t.Errorf("%s (%d): allocated %d bytes, limit %d", c.name, chars, n, limit)
				}
			}
		}
	}
	long := strings.Repeat("A", DefaultMaxLength+1)
	if _, err := Decode(long); !errors.Is(err, ErrLimitExceeded) {
		t.Errorf("2^24 + 1 characters: %v", err)
	}
	if n := testing.AllocsPerRun(10, func() { _, _ = Decode(long) }); n != 0 {
		t.Errorf("2^24 + 1 characters: %v allocations", n)
	}
}
