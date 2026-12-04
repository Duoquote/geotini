package geotini

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"testing"
)

// The binary form (SPEC.md section 23) against the vectors: the binary
// fields of decode.json and encode.json, binary-decode.json and
// binary-invalid.json, and invalid.json through ToBytes.

func unhex(t testing.TB, s *string) []byte {
	t.Helper()
	if s == nil {
		t.Fatal("case has no binary value")
	}
	b, err := hex.DecodeString(*s)
	if err != nil {
		t.Fatalf("binary %q: %v", *s, err)
	}
	return b
}

func codeOf(err error) string {
	var gerr Error
	if errors.As(err, &gerr) {
		return gerr.Code.String()
	}
	return fmt.Sprint(err)
}

// canonicalValue is the canonical value of a case: its own when canonical
// is true.
func (c decodeCase) canonicalValue(t testing.TB) []byte {
	if string(c.Canonical) == "true" {
		if c.CanonicalBinary != nil {
			t.Fatalf("%s: canonicalBinary on a canonical case", *c.Binary)
		}
		return unhex(t, c.Binary)
	}
	return unhex(t, c.CanonicalBinary)
}

// checkValueDecodes decodes the value of a decode case with the case's
// options and compares it with the case's numbers.
func checkValueDecodes(t *testing.T, i int, c decodeCase, b []byte) {
	t.Helper()
	o := c.Options.decodeOptions(t)
	if c.Kind == "line" {
		want := make([]Position, len(c.Line))
		for j, p := range c.Line {
			want[j] = p
		}
		got, err := o.DecodeLinePositionsBytes(b)
		if err != nil || !samePath(got, want) {
			t.Errorf("case %d line %x: got %v (%v), want %v", i, b, got, err, want)
			return
		}
		two, err := o.DecodeLineBytes(b)
		if err != nil || len(two) != len(want) {
			t.Errorf("case %d DecodeLineBytes %x: %v", i, b, err)
			return
		}
		for j := range two {
			if !sameFloats(two[j][:], want[j][:2]) {
				t.Errorf("case %d DecodeLineBytes %x: point %d is %v, want %v", i, b, j, two[j], want[j])
				return
			}
		}
		return
	}
	want, err := UnmarshalGeometry(c.Geometry)
	if err != nil {
		t.Fatalf("case %d: geometry %s: %v", i, c.Geometry, err)
	}
	got, err := o.DecodeBytes(b)
	if err != nil || !sameGeometry(got, want) {
		gj, _ := json.Marshal(got)
		t.Errorf("case %d %x: got %s (%v), want %s", i, b, gj, err, c.Geometry)
	}
}

func TestVectorsDecodeBytes(t *testing.T) {
	cases := loadVectors[decodeCase](t, "decode.json")
	for i, c := range cases {
		b := unhex(t, c.Binary)
		o := c.Options.decodeOptions(t)
		checkValueDecodes(t, i, c, b)
		// The two forms turn into each other (SPEC.md section 23.6).
		if got, err := o.ToBytes(c.String); err != nil || !bytes.Equal(got, b) {
			t.Errorf("case %d: ToBytes(%q) gives %x (%v), want %x", i, c.String, got, err, b)
		}
		if got, err := o.FromBytes(b); err != nil || got != c.String {
			t.Errorf("case %d: FromBytes(%x) gives %q (%v), want %q", i, b, got, err, c.String)
		}
		// The canonical value is the value of the canonical string.
		want := c.canonicalValue(t)
		if got, err := o.CanonicalBytes(b); err != nil || !bytes.Equal(got, want) {
			t.Errorf("case %d: CanonicalBytes(%x) gives %x (%v), want %x", i, b, got, err, want)
		}
		if got, err := ToBytes(c.canonical(t)); err != nil || !bytes.Equal(got, want) {
			t.Errorf("case %d: canonicalBinary %x isn't the value of %q: %x (%v)", i, want, c.canonical(t), got, err)
		}
	}
	t.Logf("%d values of decode.json", len(cases))
}

func TestVectorsBinaryDecode(t *testing.T) {
	cases := loadVectorsMin[decodeCase](t, "binary-decode.json", 30)
	withOptions, withTarget := 0, 0
	for i, c := range cases {
		b := unhex(t, c.Binary)
		o := c.Options.decodeOptions(t)
		if c.Options != nil {
			withOptions++
		}
		checkValueDecodes(t, i, c, b)
		// The options are the value's: it converts to its string under
		// them, and the string turns back into the value without them.
		if got, err := o.FromBytes(b); err != nil || got != c.String {
			t.Errorf("case %d: FromBytes(%x) gives %q (%v), want %q", i, b, got, err, c.String)
		}
		if got, err := ToBytes(c.String); err != nil || !bytes.Equal(got, b) {
			t.Errorf("case %d: ToBytes(%q) gives %x (%v), want %x", i, c.String, got, err, b)
		}
		want := c.canonicalValue(t)
		if got, err := o.CanonicalBytes(b); err != nil || !bytes.Equal(got, want) {
			t.Errorf("case %d: CanonicalBytes(%x) gives %x (%v), want %x", i, b, got, err, want)
		}
		// At a target, nothing but the geometry comes from the value.
		if c.To != nil {
			withTarget++
			to := c.To.options(t)
			if got, err := CanonicalTo(c.String, to); err != nil || c.CanonicalTo == nil || got != *c.CanonicalTo {
				t.Errorf("case %d: CanonicalTo(%q) gives %q (%v), want %v", i, c.String, got, err, c.CanonicalTo)
			}
			wantTo := unhex(t, c.CanonicalBinaryTo)
			if got, err := o.CanonicalBytesTo(b, to); err != nil || !bytes.Equal(got, wantTo) {
				t.Errorf("case %d: CanonicalBytesTo(%x) gives %x (%v), want %x", i, b, got, err, wantTo)
			}
			if got, err := ToBytes(*c.CanonicalTo); err != nil || !bytes.Equal(got, wantTo) {
				t.Errorf("case %d: canonicalBinaryTo %x isn't the value of %q: %x (%v)", i, wantTo, *c.CanonicalTo, got, err)
			}
		}
	}
	if withTarget == 0 {
		t.Error("no case of binary-decode.json has a target")
	}
	t.Logf("%d cases of binary-decode.json, %d with options, %d with a target", len(cases), withOptions, withTarget)
}

func TestVectorsBinaryInvalid(t *testing.T) {
	cases := loadVectors[invalidCase](t, "binary-invalid.json")
	withOptions, allocChecked := 0, 0
	for i, c := range cases {
		b := unhex(t, c.Binary)
		o := c.Options.decodeOptions(t)
		if c.Options != nil {
			withOptions++
		}
		decode := func() error { _, err := o.DecodeBytes(b); return err }
		if c.Kind == "line" {
			decode = func() error { _, err := o.DecodeLineBytes(b); return err }
			_, err2 := o.DecodeLinePositionsBytes(b)
			if codeOf(decode()) != codeOf(err2) {
				t.Errorf("case %d: DecodeLineBytes and DecodeLinePositionsBytes disagree: %v, %v", i, decode(), err2)
			}
		} else {
			// The conversion and the canonical value refuse what the
			// decoder refuses, with its code.
			if _, err := o.FromBytes(b); codeOf(err) != c.Code {
				t.Errorf("case %d %x (%s): FromBytes gives %v, want %s", i, b, c.Why, err, c.Code)
			}
			if _, err := o.CanonicalBytes(b); codeOf(err) != c.Code {
				t.Errorf("case %d %x (%s): CanonicalBytes gives %v, want %s", i, b, c.Why, err, c.Code)
			}
		}
		if err := decode(); codeOf(err) != c.Code {
			t.Errorf("case %d %s %x (%s) %+v: got %v, want %s", i, c.Kind, b, c.Why, c.Options, err, c.Code)
		}
		if !raceEnabled && (headerCodes[c.Code] || c.Options != nil && c.Options.MaxLength != nil && c.Code == "LIMIT_EXCEEDED") {
			allocChecked++
			if n := testing.AllocsPerRun(2, func() { _ = decode() }); n != 0 {
				t.Errorf("case %d %x (%s): the refusal allocates %v times", i, b, c.Code, n)
			}
		}
	}
	t.Logf("%d cases of binary-invalid.json, %d with options, %d checked for allocations", len(cases), withOptions, allocChecked)
}

// TestVectorsInvalidToBytes: a string that's refused has no value, and
// ToBytes refuses it with the decoder's code.
func TestVectorsInvalidToBytes(t *testing.T) {
	n := 0
	for i, c := range loadVectors[invalidCase](t, "invalid.json") {
		if c.Kind != "geometry" {
			continue
		}
		n++
		if _, err := c.Options.decodeOptions(t).ToBytes(c.String); codeOf(err) != c.Code {
			t.Errorf("case %d %q (%s): ToBytes gives %v, want %s", i, c.String, c.Why, err, c.Code)
		}
	}
	t.Logf("%d strings of invalid.json through ToBytes", n)
}

func encodeVectorBytes(t testing.TB, c encodeCase, opts Options) ([]byte, error) {
	g, pts := c.input(t)
	if pts != nil {
		return EncodeLinePositionsBytes(pts, opts)
	}
	return EncodeBytes(g, opts)
}

func TestVectorsEncodeBytes(t *testing.T) {
	cases := loadVectors[encodeCase](t, "encode.json")
	prefix := []byte("geotini")
	for i, c := range cases {
		want := unhex(t, c.Binary)
		opts := c.Options.options(t)
		got, err := encodeVectorBytes(t, c, opts)
		if err != nil || !bytes.Equal(got, want) {
			t.Errorf("case %d %s %+v: got %x (%v), want %x", i, c.Kind, c.Options, got, err, want)
			continue
		}
		g, pts := c.input(t)
		// AppendBytes appends to what's there and leaves it alone.
		dst := append(make([]byte, 0, 64), prefix...)
		out, err := AppendBytes(dst, g, opts)
		if err != nil || !bytes.Equal(out[:len(prefix)], prefix) || !bytes.Equal(out[len(prefix):], want) {
			t.Errorf("case %d: AppendBytes gives %x (%v)", i, out, err)
		}
		if pts != nil {
			// A line and the LineString with the same positions are one value.
			if b, err := EncodeBytes(g, opts); err != nil || !bytes.Equal(b, want) {
				t.Errorf("case %d: EncodeBytes of the line's LineString gives %x (%v), want %x", i, b, err, want)
			}
			two := true
			pairs := make([][2]float64, len(pts))
			for j, p := range pts {
				if len(p) != 2 {
					two = false
					break
				}
				pairs[j] = [2]float64{p[0], p[1]}
			}
			if two {
				if b, err := EncodeLineBytes(pairs, opts); err != nil || !bytes.Equal(b, want) {
					t.Errorf("case %d: EncodeLineBytes gives %x (%v), want %x", i, b, err, want)
				}
				if b, err := AppendLineBytes(prefix[:len(prefix):len(prefix)], pairs, opts); err != nil || !bytes.Equal(b[len(prefix):], want) {
					t.Errorf("case %d: AppendLineBytes gives %x (%v), want %x", i, b, err, want)
				}
			}
		}
	}
	t.Logf("%d values of encode.json", len(cases))
}

// TestVectorsOtherEncodersBytes: the default and the speed encoder aren't
// normative, but each writes for a value the bits it writes for the string.
func TestVectorsOtherEncodersBytes(t *testing.T) {
	for _, file := range []string{"encode.json", "encode-informative.json"} {
		for i, c := range loadVectors[encodeCase](t, file) {
			for _, f := range []Favor{FavorDefault, FavorSpeed} {
				opts := c.Options.options(t)
				opts.Favor = f
				s, err := encodeVector(t, c, opts)
				if err != nil {
					t.Fatalf("%s case %d: %v", file, i, err)
				}
				want, err := ToBytes(s)
				if err != nil {
					t.Fatalf("%s case %d: ToBytes(%q): %v", file, i, err, s)
				}
				if got, err := encodeVectorBytes(t, c, opts); err != nil || !bytes.Equal(got, want) {
					t.Errorf("%s case %d favor %d: value %x (%v), string %q is %x", file, i, f, got, err, s, want)
				}
			}
		}
	}
}

// TestBytesSpec checks the values printed in SPEC.md section 23.9.
func TestBytesSpec(t *testing.T) {
	values := map[string]string{
		"A": "00", "Cxl1A1Z-A": "0b197503567e00", "D2QXD4XuAA": "0f64170f85ee00", "wvwfrf5qsDv8": "c2fc1fadfe6ab03bfc",
		"DZqSC6hPP": "0d9a920ba84f3c", "HAZGCClk6a": "1c0646082964e9a0", "4EBt5mwg": "e0406de66c20",
		"4LBbvrwgDd9eEA": "e0b05bbebc200ddf5e1000", "4MQLAZGCClk6aKrI": "e0c40b0191820a593a68aac8",
		"4MFgMjBBSydNAh6svhg": "e0c1603230414b274d00803f65f9",
		"4MDgMjBBSydNArK":     "e0c0e03230414b274d004000", "IQ": "2100", "ISzHfA1yYg": "212cc77c0d726200",
		"IyzHfA1yYg": "232cc77c0d726200", "IUxl1A1Z-Aeg": "214c65d40d59f807a0",
		"4lAse_qGNkbvrwmTAACAAKJHC": "e2502c7bfa863646efaf099300008000a24708", "QQ": "4100",
		"TcscPQarw4FggA4": "4dcb1c3d06abc38160800e00", "5Khq2MuoGrPwABFoAAIagMNQA": "e4a86ad8cba81ab3f00011680002 1a80c35000",
		"kUljLqBqz8AmHg": "9149632ea06acfc0261e", "pA": "a400", "pQsx3wNcmICKAElhqAhqA": "a50b31df035c98808a004961a8086a00",
	}
	for s, h := range values {
		h = stripSpaces(h)
		want, _ := hex.DecodeString(h)
		if got, err := ToBytes(s); err != nil || !bytes.Equal(got, want) {
			t.Errorf("ToBytes(%q) = %x (%v), want %s", s, got, err, h)
		}
		if got, err := FromBytes(want); err != nil || got != s {
			t.Errorf("FromBytes(%s) = %q (%v), want %q", h, got, err, s)
		}
	}
	refused := map[string]string{
		"": "TRUNCATED", "01": "TRAILING_DATA", "0000": "TRAILING_DATA", "0d9a920ba84f3c00": "TRAILING_DATA",
		"0d9a920ba84f3d": "TRAILING_DATA", "0d9a920ba84f": "TRUNCATED", "e000": "TRUNCATED", "e00080": "TRUNCATED",
		"e0c1603230414b274d00803f65f8": "CHECKSUM", "e0c0e03230414b274d0040": "CHECKSUM",
		"445a71534336685050": "TRUNCATED",
		"0101000000" + "000000000000f03f" + "0000000000000040": "TRAILING_DATA",
	}
	for h, code := range refused {
		b, _ := hex.DecodeString(h)
		if _, err := DecodeBytes(b); codeOf(err) != code {
			t.Errorf("DecodeBytes(%s): %v, want %s", h, err, code)
		}
	}
	if _, err := (DecodeOptions{RequireChecksum: true}).DecodeBytes([]byte{0}); codeOf(err) != "CHECKSUM" {
		t.Errorf("00 with a check required: %v", err)
	}
}

func stripSpaces(s string) string {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] != ' ' {
			out = append(out, s[i])
		}
	}
	return string(out)
}
