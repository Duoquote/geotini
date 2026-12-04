package geotini

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math/rand/v2"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// TestJavaScript compares this package with both JavaScript codecs, the
// fast one and the reference, on random input beyond the fixed vectors:
// the canonical encoder writes the same strings byte for byte, Canonical
// and CanonicalTo agree, and decoding gives the same numbers and the same
// error codes, with and without decoder options, on valid, damaged and
// random strings, through Decode and DecodeLine. The binary form is
// compared the same way: EncodeValue, DecodeValue and DecodeLineValue,
// CanonicalValue and CanonicalValueTo, ToValue on every string and
// FromValue on every value, with values that are valid, damaged and
// random. It needs Node.js, and runs only when asked:
//
//	GEOTINI_JS=1 go test -run TestJavaScript
//
// GEOTINI_JS_CASES sets the number of geometries (default 3,000; each gives
// about 15 jobs) and GEOTINI_JS_SEED the seed.
func TestJavaScript(t *testing.T) {
	if os.Getenv("GEOTINI_JS") == "" {
		t.Skip("set GEOTINI_JS=1 to compare with the JavaScript package through Node.js")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Fatal("GEOTINI_JS is set and there's no node command")
	}
	cases := envInt("GEOTINI_JS_CASES", 3000)
	seed := uint64(envInt("GEOTINI_JS_SEED", 1))
	r := rand.New(rand.NewPCG(seed, 99))

	type job struct {
		Op      string         `json:"op"`
		Kind    string         `json:"kind,omitempty"`
		Input   any            `json:"input,omitempty"`
		String  *string        `json:"string,omitempty"`
		Hex     *string        `json:"hex,omitempty"` // a binary value
		Options map[string]any `json:"options,omitempty"`
		check   func(t *testing.T, fast, ref json.RawMessage)
	}
	var jobs []job
	str := func(s string) *string { return &s }

	jsOpts := func(o Options) map[string]any {
		m := map[string]any{"precision": o.Precision}
		if o.ZPrecision != nil {
			m["zPrecision"] = *o.ZPrecision
		}
		if o.MPrecision != nil {
			m["mPrecision"] = *o.MPrecision
		}
		switch o.Checksum {
		case ChecksumFull:
			m["checksum"] = true
		case ChecksumShort:
			m["checksum"] = "short"
		}
		switch o.Favor {
		case FavorSize:
			m["favor"] = "size"
		case FavorSpeed:
			m["favor"] = "speed"
		}
		return m
	}
	// Decoder options: nothing, a required check, or limits around what
	// a string of size characters, or a value of size bytes, holds. -1 is
	// Infinity for run.mjs.
	randomDecodeOptions := func(size int) (DecodeOptions, map[string]any) {
		switch r.IntN(6) {
		case 0:
			return DecodeOptions{RequireChecksum: true}, map[string]any{"checksum": true}
		case 1:
			n := r.IntN(2*size + 2)
			return DecodeOptions{MaxPositions: Limit(n)}, map[string]any{"maxPositions": n}
		case 2:
			n := r.IntN(size + 2)
			return DecodeOptions{MaxLength: Limit(n)}, map[string]any{"maxLength": n}
		case 3:
			return DecodeOptions{MaxLength: Limit(NoLimit), MaxPositions: Limit(NoLimit)}, map[string]any{"maxLength": -1, "maxPositions": -1}
		}
		return DecodeOptions{}, nil
	}

	addDecode := func(kind, s string) {
		o, jo := randomDecodeOptions(len(s))
		jobs = append(jobs, job{Op: "decode", Kind: kind, String: str(s), Options: jo, check: func(t *testing.T, fast, ref json.RawMessage) {
			var got any
			var gerr error
			if kind == "line" {
				ps, err := o.DecodeLinePositions(s)
				got, gerr = ps, err
				two, err2 := o.DecodeLine(s)
				if !errors.Is(err, err2) && (err != nil || err2 != nil) || err == nil && len(two) != len(ps) {
					report(t, "%q: DecodeLine %v, DecodeLinePositions %v", s, err2, err)
				}
			} else {
				got, gerr = o.Decode(s)
			}
			for _, js := range []json.RawMessage{fast, ref} {
				if !sameAsJS(got, gerr, kind, js) {
					report(t, "decode %s %q %v: Go %v (%v), JavaScript %s", kind, s, jo, got, gerr, js)
					return
				}
			}
		}})
		if kind == "geometry" {
			// The string's value, or the decoder's refusal.
			ot, jot := randomDecodeOptions(len(s))
			jobs = append(jobs, job{Op: "toValue", String: str(s), Options: jot, check: func(t *testing.T, fast, ref json.RawMessage) {
				b, err := ot.ToValue(s)
				for _, js := range []json.RawMessage{fast, ref} {
					if !sameValueAsJS(b, err, js) {
						report(t, "toValue %q %v: Go %x (%v), JavaScript %s", s, jot, b, err, js)
						return
					}
				}
			}})
			o, jo := randomDecodeOptions(len(s))
			jobs = append(jobs, job{Op: "canonical", String: str(s), Options: jo, check: func(t *testing.T, fast, ref json.RawMessage) {
				c, err := o.Canonical(s)
				for _, js := range []json.RawMessage{fast, ref} {
					if !sameStringAsJS(c, err, js) {
						report(t, "canonical %q %v: Go %q (%v), JavaScript %s", s, jo, c, err, js)
						return
					}
				}
			}})
			to := Options{Precision: r.IntN(16), Checksum: Checksum(r.IntN(3))}
			if r.IntN(3) == 0 {
				to.ZPrecision = Prec(r.IntN(16))
			}
			jto := jsOpts(to)
			jobs = append(jobs, job{Op: "canonical", String: str(s), Options: map[string]any{"to": jto}, check: func(t *testing.T, fast, ref json.RawMessage) {
				c, err := CanonicalTo(s, to)
				for _, js := range []json.RawMessage{fast, ref} {
					if !sameStringAsJS(c, err, js) {
						report(t, "canonical %q to %v: Go %q (%v), JavaScript %s", s, jto, c, err, js)
						return
					}
				}
			}})
		}
	}
	// A binary value through DecodeValue or DecodeLineValue, and as a
	// geometry through FromValue, CanonicalValue and CanonicalValueTo.
	addDecodeValue := func(kind string, b []byte) {
		h := hex.EncodeToString(b)
		o, jo := randomDecodeOptions(len(b))
		jobs = append(jobs, job{Op: "decodeValue", Kind: kind, Hex: str(h), Options: jo, check: func(t *testing.T, fast, ref json.RawMessage) {
			var got any
			var gerr error
			if kind == "line" {
				ps, err := o.DecodeLinePositionsValue(b)
				got, gerr = ps, err
				two, err2 := o.DecodeLineValue(b)
				if !errors.Is(err, err2) && (err != nil || err2 != nil) || err == nil && len(two) != len(ps) {
					report(t, "%x: DecodeLineValue %v, DecodeLinePositionsValue %v", b, err2, err)
				}
			} else {
				got, gerr = o.DecodeValue(b)
			}
			for _, js := range []json.RawMessage{fast, ref} {
				if !sameAsJS(got, gerr, kind, js) {
					report(t, "decodeValue %s %s %v: Go %v (%v), JavaScript %s", kind, h, jo, got, gerr, js)
					return
				}
			}
		}})
		if kind != "geometry" {
			return
		}
		of, jof := randomDecodeOptions(len(b))
		jobs = append(jobs, job{Op: "fromValue", Hex: str(h), Options: jof, check: func(t *testing.T, fast, ref json.RawMessage) {
			s, err := of.FromValue(b)
			for _, js := range []json.RawMessage{fast, ref} {
				if !sameStringAsJS(s, err, js) {
					report(t, "fromValue %s %v: Go %q (%v), JavaScript %s", h, jof, s, err, js)
					return
				}
			}
		}})
		oc, joc := randomDecodeOptions(len(b))
		jobs = append(jobs, job{Op: "canonicalValue", Hex: str(h), Options: joc, check: func(t *testing.T, fast, ref json.RawMessage) {
			c, err := oc.CanonicalValue(b)
			for _, js := range []json.RawMessage{fast, ref} {
				if !sameValueAsJS(c, err, js) {
					report(t, "canonicalValue %s %v: Go %x (%v), JavaScript %s", h, joc, c, err, js)
					return
				}
			}
		}})
		to := Options{Precision: r.IntN(16), Checksum: Checksum(r.IntN(3))}
		if r.IntN(3) == 0 {
			to.ZPrecision = Prec(r.IntN(16))
		}
		jto := jsOpts(to)
		jobs = append(jobs, job{Op: "canonicalValue", Hex: str(h), Options: map[string]any{"to": jto}, check: func(t *testing.T, fast, ref json.RawMessage) {
			c, err := CanonicalValueTo(b, to)
			for _, js := range []json.RawMessage{fast, ref} {
				if !sameValueAsJS(c, err, js) {
					report(t, "canonicalValue %s to %v: Go %x (%v), JavaScript %s", h, jto, c, err, js)
					return
				}
			}
		}})
	}
	// damageBytes damages a value the six ways damage does a string, with
	// any byte where damage takes a character of the alphabet, and flips a
	// bit.
	damageBytes := func(v []byte) []byte {
		b := append([]byte(nil), v...)
		switch r.IntN(7) {
		case 0:
			if len(b) > 0 {
				b[r.IntN(len(b))] = byte(r.IntN(256))
			}
		case 1:
			if len(b) > 0 {
				i := r.IntN(len(b))
				b = append(b[:i], b[i+1:]...)
			}
		case 2:
			i := r.IntN(len(b) + 1)
			b = append(b[:i], append([]byte{byte(r.IntN(256))}, b[i:]...)...)
		case 3:
			if len(b) > 1 {
				i := r.IntN(len(b) - 1)
				b[i], b[i+1] = b[i+1], b[i]
			}
		case 4:
			b = b[:r.IntN(len(b)+1)]
		case 5:
			if len(b) > 0 {
				b[r.IntN(len(b))] ^= 1 << r.IntN(8)
			}
		default:
			b = append(b, byte(r.IntN(256)))
		}
		return b
	}
	damage := func(s string) string {
		b := []byte(s)
		switch r.IntN(6) {
		case 0:
			if len(b) > 0 {
				b[r.IntN(len(b))] = alphabet[r.IntN(64)]
			}
		case 1:
			if len(b) > 0 {
				i := r.IntN(len(b))
				b = append(b[:i], b[i+1:]...)
			}
		case 2:
			i := r.IntN(len(b) + 1)
			b = append(b[:i], append([]byte{alphabet[r.IntN(64)]}, b[i:]...)...)
		case 3:
			if len(b) > 1 {
				i := r.IntN(len(b) - 1)
				b[i], b[i+1] = b[i+1], b[i]
			}
		case 4:
			b = b[:r.IntN(len(b)+1)]
		default:
			b = append(b, alphabet[r.IntN(64)])
		}
		return string(b)
	}

	for i := 0; i < cases; i++ {
		g := &gen{r: r, dims: []int{2, 2, 2, 3, 4}[r.IntN(5)]}
		prec := []int{5, 6, 7, r.IntN(13), r.IntN(16)}[r.IntN(5)]
		opts := Options{Precision: prec, Checksum: Checksum(r.IntN(3)), Favor: Favor(r.IntN(3))}
		if g.dims > 2 && r.IntN(2) == 0 {
			opts.ZPrecision = Prec(r.IntN(13))
		}
		if g.dims > 3 && r.IntN(4) != 0 {
			opts.MPrecision = Prec(r.IntN(6)) // M is a time near 1.7e9
		}
		kind := "geometry"
		var geom Geometry
		var input any
		var line []Position
		if r.IntN(4) == 0 {
			kind = "line"
			geo := g.path([]int{0, 1, 2, 3, 5, 17, 18, 19, 64, 65, 300}[r.IntN(11)], r.IntN(4) == 0)
			line = make([]Position, len(geo))
			for j, p := range geo {
				q := append(Position(nil), p...)
				q[0], q[1] = p[1], p[0]
				line[j] = q
			}
			input = line
		} else if r.IntN(8) == 0 {
			geom = edgeGeometry(r, prec, g.dims)
			input = geom
		} else {
			geom = g.geometry(0)
			input = geom
		}
		encode := func() (string, error) {
			if kind == "line" {
				return EncodeLinePositions(line, opts)
			}
			return Encode(geom, opts)
		}
		s, gerr := encode()
		jobs = append(jobs, job{Op: "encode", Kind: kind, Input: input, Options: jsOpts(opts), check: func(t *testing.T, fast, ref json.RawMessage) {
			// The canonical encoder is normative, the others are compared
			// with the fast codec, which has them.
			if opts.Favor == FavorSize && !sameStringAsJS(s, gerr, ref) {
				report(t, "encode %s %+v: Go %q (%v), reference %s", kind, opts, s, gerr, ref)
			}
			if !sameStringAsJS(s, gerr, fast) {
				if opts.Favor == FavorSize {
					report(t, "encode %s %+v: Go %q (%v), JavaScript %s", kind, opts, s, gerr, fast)
				} else {
					jsOther++
				}
			}
		}})
		// The same encoder as a value. Whatever it writes, it writes the
		// value of the string it writes.
		var v []byte
		var verr error
		if kind == "line" {
			v, verr = EncodeLinePositionsValue(line, opts)
		} else {
			v, verr = EncodeValue(geom, opts)
		}
		jobs = append(jobs, job{Op: "encodeValue", Kind: kind, Input: input, Options: jsOpts(opts), check: func(t *testing.T, fast, ref json.RawMessage) {
			if (verr == nil) != (gerr == nil) {
				report(t, "encodeValue %s %+v: %v, and Encode %v", kind, opts, verr, gerr)
			} else if gerr == nil {
				if want, err := ToValue(s); err != nil || !bytes.Equal(v, want) {
					report(t, "encodeValue %s %+v: %x, the value of %q is %x (%v)", kind, opts, v, s, want, err)
				}
			}
			if opts.Favor == FavorSize && !sameValueAsJS(v, verr, ref) {
				report(t, "encodeValue %s %+v: Go %x (%v), reference %s", kind, opts, v, verr, ref)
			}
			if !sameValueAsJS(v, verr, fast) {
				if opts.Favor == FavorSize {
					report(t, "encodeValue %s %+v: Go %x (%v), JavaScript %s", kind, opts, v, verr, fast)
				} else {
					jsOther++
				}
			}
		}})
		if gerr != nil {
			continue
		}
		addDecode(kind, s)
		if kind == "line" {
			addDecode("geometry", s)
		} else if _, ok := geom.(LineString); ok || r.IntN(8) == 0 {
			addDecode("line", s)
		}
		for k := 0; k < 4; k++ {
			d := damage(s)
			for r.IntN(3) == 0 {
				d = damage(d)
			}
			addDecode([]string{"geometry", "line"}[r.IntN(2)], d)
		}
		if verr != nil {
			continue
		}
		addDecodeValue(kind, v)
		if kind == "line" {
			addDecodeValue("geometry", v)
		}
		for k := 0; k < 4; k++ {
			d := damageBytes(v)
			for r.IntN(3) == 0 {
				d = damageBytes(d)
			}
			addDecodeValue([]string{"geometry", "line"}[r.IntN(2)], d)
		}
	}
	for i := 0; i < cases; i++ {
		b := make([]byte, 1+r.IntN(40))
		for j := range b {
			b[j] = alphabet[r.IntN(64)]
		}
		if r.IntN(50) == 0 {
			b[r.IntN(len(b))] = "+/= .\x00\xff"[r.IntN(7)]
		}
		// JSON carries a stray 0xff to Node as U+FFFD, 3 bytes in UTF-8, so Go
		// is given that same string; maxLength counts UTF-8 bytes (SPEC.md 14).
		addDecode([]string{"geometry", "line"}[r.IntN(2)], strings.ToValidUTF8(string(b), "�"))
		// Random bytes, and the characters of a string as bytes (SPEC.md
		// section 23.7).
		v := make([]byte, r.IntN(41))
		for j := range v {
			v[j] = byte(r.IntN(256))
		}
		if r.IntN(4) == 0 {
			v = b
		}
		addDecodeValue([]string{"geometry", "line"}[r.IntN(2)], v)
	}

	dir := t.TempDir()
	in, out := filepath.Join(dir, "jobs.json"), filepath.Join(dir, "out.json")
	data, err := json.Marshal(jobs)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(in, data, 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, filepath.Join("testdata", "js", "run.mjs"), in, out)
	if msg, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("node: %v\n%s", err, msg)
	}
	data, err = os.ReadFile(out)
	if err != nil {
		t.Fatal(err)
	}
	var results []struct{ Fast, Ref json.RawMessage }
	if err := json.Unmarshal(data, &results); err != nil {
		t.Fatal(err)
	}
	if len(results) != len(jobs) {
		t.Fatalf("%d results for %d jobs", len(results), len(jobs))
	}
	counts := map[string]int{}
	jsOther, jsErrors = 0, 0
	for i, j := range jobs {
		name := j.Op + " " + j.Kind
		counts[name]++
		if _, refused := parseJS(results[i].Ref); refused {
			counts[name+" refused"]++
		}
		j.check(t, results[i].Fast, results[i].Ref)
	}
	if jsErrors > 0 {
		t.Errorf("%d differences", jsErrors)
	}
	t.Logf("seed %d: %v jobs; %d strings of the default and speed encoders differ from JavaScript's", seed, counts, jsOther)
}

var jsOther, jsErrors int

// report is t.Errorf for the first 30 differences.
func report(t *testing.T, format string, args ...any) {
	t.Helper()
	if jsErrors++; jsErrors <= 30 {
		t.Errorf(format, args...)
	}
}

// edgeGeometry is a path of coordinates at the edges of the format: 32 bits,
// 2^50, the globe, and steps that wrap.
func edgeGeometry(r *rand.Rand, prec, dims int) Geometry {
	f := pow10[prec]
	ints := []float64{0, 1, -1, 1<<31 - 1, -1 << 31, 1 << 31, -(1<<31 + 1), 1 << 50, -(1 << 50), 1<<50 - 1,
		90 * f, -90 * f, 90*f + 1, 180 * f, -180 * f, 180*f + 1, 1 << 30, -(1 << 29), 1<<32 + 5, 262144, -262145}
	n := 1 + r.IntN(12)
	ps := make([]Position, n)
	for i := range ps {
		p := make(Position, dims)
		for j := range p {
			v := ints[r.IntN(len(ints))]
			if r.IntN(3) == 0 && i > 0 {
				v = ps[i-1][j]*f + float64(r.IntN(2001)-1000)
			}
			p[j] = v / f
		}
		ps[i] = p
	}
	if r.IntN(3) == 0 {
		ps = append(ps, append(Position(nil), ps[0]...))
	}
	switch r.IntN(4) {
	case 0:
		return MultiPoint{Coordinates: ps}
	case 1:
		return Polygon{Coordinates: [][]Position{ps}}
	}
	return LineString{Coordinates: ps}
}

func envInt(name string, def int) int {
	if v, err := strconv.Atoi(os.Getenv(name)); err == nil {
		return v
	}
	return def
}

// jsResult is one result of run.mjs: a value, or {code} or {error}.
type jsResult struct {
	Code  string `json:"code"`
	Error string `json:"error"`
}

func parseJS(js json.RawMessage) (jsResult, bool) {
	var r jsResult
	if len(js) > 0 && js[0] == '{' && json.Unmarshal(js, &r) == nil && (r.Code != "" || r.Error != "") {
		return r, true
	}
	return r, false
}

// sameStringAsJS compares an encoder's or Canonical's result: the same
// string, the same refusal code, or both an error of the caller's input.
func sameStringAsJS(s string, err error, js json.RawMessage) bool {
	if r, isErr := parseJS(js); isErr {
		if err == nil {
			return false
		}
		var gerr Error
		if errors.As(err, &gerr) {
			return gerr.Code.String() == r.Code
		}
		return r.Code == "" && (errors.Is(err, ErrInvalidGeometry) || errors.Is(err, ErrInvalidOptions))
	}
	var want string
	return err == nil && json.Unmarshal(js, &want) == nil && want == s
}

// sameValueAsJS compares a binary value with run.mjs's {hex}, or a refusal
// with its {code}.
func sameValueAsJS(b []byte, err error, js json.RawMessage) bool {
	if r, isErr := parseJS(js); isErr {
		if err == nil {
			return false
		}
		var gerr Error
		if errors.As(err, &gerr) {
			return gerr.Code.String() == r.Code
		}
		return r.Code == "" && (errors.Is(err, ErrInvalidGeometry) || errors.Is(err, ErrInvalidOptions))
	}
	var want struct{ Hex *string }
	return err == nil && json.Unmarshal(js, &want) == nil && want.Hex != nil && *want.Hex == hex.EncodeToString(b)
}

// sameAsJS compares a decoder's result: the same code, or the same numbers
// bit for bit.
func sameAsJS(got any, err error, kind string, js json.RawMessage) bool {
	if r, isErr := parseJS(js); isErr {
		var gerr Error
		return errors.As(err, &gerr) && gerr.Code.String() == r.Code
	}
	if err != nil {
		return false
	}
	if kind == "line" {
		var want []Position
		if json.Unmarshal(js, &want) != nil {
			return false
		}
		return samePath(got.([]Position), want)
	}
	want, e := UnmarshalGeometry(js)
	return e == nil && sameGeometry(got.(Geometry), want)
}
