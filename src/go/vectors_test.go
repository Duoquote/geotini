package geotini

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// The conformance suite in ../../vectors, the same files every
// implementation must pass.

// vectorOptions are the options of a case: an encoder's, or a decoder's
// (checksum required, maxLength, maxPositions).
type vectorOptions struct {
	Precision    int             `json:"precision"`
	ZPrecision   *int            `json:"zPrecision"`
	MPrecision   *int            `json:"mPrecision"`
	Checksum     json.RawMessage `json:"checksum"`
	Favor        string          `json:"favor"`
	MaxLength    *int            `json:"maxLength"`
	MaxPositions *int            `json:"maxPositions"`
}

// check reads checksum: true is the full check, "short" the short one,
// false or nothing none.
func (o vectorOptions) check(t testing.TB) Checksum {
	switch string(o.Checksum) {
	case "", "false", "null":
		return ChecksumNone
	case "true":
		return ChecksumFull
	case `"short"`:
		return ChecksumShort
	}
	t.Fatalf("unknown checksum %s", o.Checksum)
	return 0
}

func (o vectorOptions) options(t testing.TB) Options {
	opts := Options{Precision: o.Precision, ZPrecision: o.ZPrecision, MPrecision: o.MPrecision, Checksum: o.check(t)}
	switch o.Favor {
	case "":
	case "size":
		opts.Favor = FavorSize
	case "speed":
		opts.Favor = FavorSpeed
	default:
		t.Fatalf("unknown favor %q", o.Favor)
	}
	return opts
}

func (o *vectorOptions) decodeOptions(t testing.TB) DecodeOptions {
	if o == nil {
		return DecodeOptions{}
	}
	return DecodeOptions{RequireChecksum: o.check(t) != ChecksumNone, MaxLength: o.MaxLength, MaxPositions: o.MaxPositions}
}

type encodeCase struct {
	Kind    string          `json:"kind"`
	Input   json.RawMessage `json:"input"`
	Options vectorOptions   `json:"options"`
	String  string          `json:"string"`
	Binary  *string         `json:"binary"` // the value of String, in hexadecimal (SPEC.md section 23)
}

type decodeCase struct {
	Kind       string          `json:"kind"`
	String     string          `json:"string"`
	Precision  int             `json:"precision"`
	ZPrecision *int            `json:"zPrecision"`
	MPrecision *int            `json:"mPrecision"`
	Geometry   json.RawMessage `json:"geometry"`
	Line       [][]float64     `json:"line"`
	Integers   json.RawMessage `json:"integers"`
	Canonical  json.RawMessage `json:"canonical"`
	Options    *vectorOptions  `json:"options"`
	Why        string          `json:"why"`
	// The binary form: the value of String, and of the canonical string
	// when Canonical isn't true.
	Binary          *string `json:"binary"`
	CanonicalBinary *string `json:"canonicalBinary"`
	// In binary-decode.json, a target (encoder options), the canonical
	// string at it and that string's value.
	To                *vectorOptions `json:"to"`
	CanonicalTo       *string        `json:"canonicalTo"`
	CanonicalBinaryTo *string        `json:"canonicalBinaryTo"`
}

// canonical is the canonical string of the case: its own when canonical is
// true.
func (c decodeCase) canonical(t testing.TB) string {
	if string(c.Canonical) == "true" {
		return c.String
	}
	var s string
	if err := json.Unmarshal(c.Canonical, &s); err != nil || s == "" {
		t.Fatalf("%q: canonical %s", c.String, c.Canonical)
	}
	return s
}

type invalidCase struct {
	Kind    string         `json:"kind"`
	String  string         `json:"string"`
	Code    string         `json:"code"`
	Why     string         `json:"why"`
	Options *vectorOptions `json:"options"`
	Binary  *string        `json:"binary"` // in binary-invalid.json, the value refused
}

func loadVectors[T any](t testing.TB, name string) []T {
	t.Helper()
	return loadVectorsMin[T](t, name, 1000)
}

// loadVectorsMin reads a vector file that has at least the given number of cases.
func loadVectorsMin[T any](t testing.TB, name string, least int) []T {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "vectors", name))
	if err != nil {
		t.Fatalf("reading %s: %v", name, err)
	}
	var file struct {
		Cases []T `json:"cases"`
	}
	if err := json.Unmarshal(data, &file); err != nil {
		t.Fatalf("parsing %s: %v", name, err)
	}
	if len(file.Cases) < least {
		t.Fatalf("%s: only %d cases", name, len(file.Cases))
	}
	return file.Cases
}

// input is the geometry of an encode case: a line as a LineString, with
// its [lat, lng] points turned into GeoJSON order.
func (c encodeCase) input(t testing.TB) (Geometry, []Position) {
	if c.Kind == "line" {
		var pts []Position
		if err := json.Unmarshal(c.Input, &pts); err != nil {
			t.Fatalf("line input: %v", err)
		}
		geo := make([]Position, len(pts))
		for i, p := range pts {
			q := append(Position(nil), p...)
			q[0], q[1] = p[1], p[0]
			geo[i] = q
		}
		return LineString{Coordinates: geo}, pts
	}
	g, err := UnmarshalGeometry(c.Input)
	if err != nil {
		t.Fatalf("geometry input %s: %v", c.Input, err)
	}
	return g, nil
}

func encodeVector(t testing.TB, c encodeCase, opts Options) (string, error) {
	g, pts := c.input(t)
	if pts != nil {
		return EncodeLinePositions(pts, opts)
	}
	return Encode(g, opts)
}

func TestVectorsEncode(t *testing.T) {
	cases := loadVectors[encodeCase](t, "encode.json")
	fails := 0
	for i, c := range cases {
		if c.Options.Favor != "size" {
			t.Fatalf("case %d: favor %q in encode.json", i, c.Options.Favor)
		}
		got, err := encodeVector(t, c, c.Options.options(t))
		if err != nil || got != c.String {
			fails++
			if fails <= 20 {
				t.Errorf("case %d %s %+v: got %q (%v), want %q", i, c.Kind, c.Options, got, err, c.String)
			}
			continue
		}
		// A line and the LineString with the same positions are one string.
		if g, pts := c.input(t); pts != nil {
			if s, err := Encode(g, c.Options.options(t)); err != nil || s != c.String {
				t.Errorf("case %d: Encode of the line's LineString gives %q (%v), want %q", i, s, err, c.String)
			}
		}
	}
	if fails > 0 {
		t.Errorf("%d of %d encode cases failed", fails, len(cases))
	}
	t.Logf("%d encode cases", len(cases))
}

// TestVectorsOtherEncoders writes every input of encode.json with the
// default and the speed encoder too. They aren't normative: what they must
// do is write a valid string that decodes to the canonical string's numbers,
// and the same string for a line through EncodeLine and Encode.
func TestVectorsOtherEncoders(t *testing.T) {
	for i, c := range loadVectors[encodeCase](t, "encode.json") {
		want, err := Decode(c.String)
		if err != nil {
			t.Fatalf("case %d: %v", i, err)
		}
		for _, f := range []Favor{FavorDefault, FavorSpeed} {
			opts := c.Options.options(t)
			opts.Favor = f
			s, err := encodeVector(t, c, opts)
			if err != nil {
				t.Errorf("case %d favor %d: %v", i, f, err)
				continue
			}
			got, err := Decode(s)
			if err != nil || !sameGeometry(got, want) {
				t.Errorf("case %d favor %d: %q decodes to %v (%v), not as %q", i, f, s, got, err, c.String)
			}
			if g, pts := c.input(t); pts != nil {
				if s2, err := Encode(g, opts); err != nil || s2 != s {
					t.Errorf("case %d favor %d: EncodeLine %q, Encode %q (%v)", i, f, s, s2, err)
				}
			}
		}
	}
}

// TestVectorsInformative compares the default and speed encoders with what
// the JavaScript ones write today. That isn't a requirement (SPEC.md
// section 16.6), so a difference is only reported; every string must still
// decode to the same numbers as the JavaScript one.
func TestVectorsInformative(t *testing.T) {
	cases := loadVectors[encodeCase](t, "encode-informative.json")
	same := 0
	for i, c := range cases {
		got, err := encodeVector(t, c, c.Options.options(t))
		if err != nil {
			t.Errorf("case %d: %v", i, err)
			continue
		}
		if got == c.String {
			same++
			continue
		}
		a, err1 := Decode(got)
		b, err2 := Decode(c.String)
		if err1 != nil || err2 != nil || !sameGeometry(a, b) {
			t.Errorf("case %d %+v: %q (%v) and JavaScript's %q (%v) differ", i, c.Options, got, err1, c.String, err2)
		}
	}
	t.Logf("%d of %d strings the same as the JavaScript encoders'", same, len(cases))
}

// sameFloats compares two numbers bit for bit, so -0 and 0 differ.
func sameFloats(a, b []float64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if math.Float64bits(a[i]) != math.Float64bits(b[i]) {
			return false
		}
	}
	return true
}

func samePath(a, b []Position) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !sameFloats(a[i], b[i]) {
			return false
		}
	}
	return true
}

func samePaths(a, b [][]Position) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !samePath(a[i], b[i]) {
			return false
		}
	}
	return true
}

// sameGeometry compares two geometries exactly, every float bit for bit.
func sameGeometry(a, b Geometry) bool {
	a, b = deref(a), deref(b)
	switch a := a.(type) {
	case Point:
		b, ok := b.(Point)
		return ok && sameFloats(a.Coordinates, b.Coordinates)
	case MultiPoint:
		b, ok := b.(MultiPoint)
		return ok && samePath(a.Coordinates, b.Coordinates)
	case LineString:
		b, ok := b.(LineString)
		return ok && samePath(a.Coordinates, b.Coordinates)
	case MultiLineString:
		b, ok := b.(MultiLineString)
		return ok && samePaths(a.Coordinates, b.Coordinates)
	case Polygon:
		b, ok := b.(Polygon)
		return ok && samePaths(a.Coordinates, b.Coordinates)
	case MultiPolygon:
		b, ok := b.(MultiPolygon)
		if !ok || len(a.Coordinates) != len(b.Coordinates) {
			return false
		}
		for i := range a.Coordinates {
			if !samePaths(a.Coordinates[i], b.Coordinates[i]) {
				return false
			}
		}
		return true
	case GeometryCollection:
		b, ok := b.(GeometryCollection)
		if !ok || len(a.Geometries) != len(b.Geometries) {
			return false
		}
		for i := range a.Geometries {
			if !sameGeometry(a.Geometries[i], b.Geometries[i]) {
				return false
			}
		}
		return true
	}
	return false
}

func TestVectorsDecode(t *testing.T) {
	cases := loadVectors[decodeCase](t, "decode.json")
	withOptions := 0
	for i, c := range cases {
		o := c.Options.decodeOptions(t)
		if c.Options != nil {
			withOptions++
		}
		// The canonical string, read with the case's options.
		if s, err := o.Canonical(c.String); err != nil || s != c.canonical(t) {
			t.Errorf("case %d %q: Canonical gives %q (%v), want %q", i, c.String, s, err, c.canonical(t))
		}
		if c.Kind == "line" {
			got, err := o.DecodeLinePositions(c.String)
			want := make([]Position, len(c.Line))
			for j, p := range c.Line {
				want[j] = p
			}
			var ints []Position
			if err := json.Unmarshal(c.Integers, &ints); err != nil {
				t.Fatalf("case %d: integers: %v", i, err)
			}
			if div := c.dividePath(ints); !samePath(div, want) {
				t.Errorf("case %d %q: integers %s divide to %v, not %v", i, c.String, c.Integers, div, want)
			}
			if err != nil || !samePath(got, want) {
				t.Errorf("case %d line %q: got %v (%v), want %v", i, c.String, got, err, want)
				continue
			}
			// DecodeLine gives the same latitude and longitude.
			two, err := o.DecodeLine(c.String)
			if err != nil || len(two) != len(want) {
				t.Errorf("case %d DecodeLine %q: %v", i, c.String, err)
				continue
			}
			for j := range two {
				if !sameFloats(two[j][:], want[j][:2]) {
					t.Errorf("case %d DecodeLine %q: point %d is %v, want %v", i, c.String, j, two[j], want[j])
					break
				}
			}
			continue
		}
		want, err := UnmarshalGeometry(c.Geometry)
		if err != nil {
			t.Fatalf("case %d: geometry %s: %v", i, c.Geometry, err)
		}
		ints, err := UnmarshalGeometry(c.Integers)
		if err != nil {
			t.Fatalf("case %d: integers %s: %v", i, c.Integers, err)
		}
		if div := c.divideIntegers(ints); !sameGeometry(div, want) {
			t.Errorf("case %d %q: integers %s divide differently from %s", i, c.String, c.Integers, c.Geometry)
		}
		got, err := o.Decode(c.String)
		if err != nil || !sameGeometry(got, want) {
			gj, _ := json.Marshal(got)
			t.Errorf("case %d %q: got %s (%v), want %s", i, c.String, gj, err, c.Geometry)
		}
	}
	t.Logf("%d decode cases, %d with options", len(cases), withOptions)
}

// headerCodes are refused before anything is decoded, so without
// allocating.
var headerCodes = map[string]bool{"BAD_CHARACTER": true, "BAD_HEADER": true, "CHECKSUM": true, "WRONG_TYPE": true}

func TestVectorsInvalid(t *testing.T) {
	cases := loadVectors[invalidCase](t, "invalid.json")
	withOptions, limited := 0, 0
	for i, c := range cases {
		o := c.Options.decodeOptions(t)
		if c.Options != nil {
			withOptions++
		}
		if c.Code == "LIMIT_EXCEEDED" {
			limited++
		}
		decode := func() error { _, err := o.Decode(c.String); return err }
		if c.Kind == "line" {
			decode = func() error { _, err := o.DecodeLine(c.String); return err }
			_, err1 := o.DecodeLine(c.String)
			_, err2 := o.DecodeLinePositions(c.String)
			if fmt.Sprint(err1) != fmt.Sprint(err2) {
				t.Errorf("case %d: DecodeLine and DecodeLinePositions disagree: %v, %v", i, err1, err2)
			}
		} else if _, err := o.Canonical(c.String); err == nil || err.Error() != decode().Error() {
			t.Errorf("case %d %q: Canonical %v, Decode %v", i, c.String, err, decode())
		}
		err := decode()
		var gerr Error
		if !errors.As(err, &gerr) || gerr.Code.String() != c.Code {
			t.Errorf("case %d %s %q (%s) %+v: got %v, want %s", i, c.Kind, c.String, c.Why, c.Options, err, c.Code)
		}
		if !raceEnabled && (headerCodes[c.Code] || c.Options != nil && c.Options.MaxLength != nil && c.Code == "LIMIT_EXCEEDED") {
			if n := testing.AllocsPerRun(2, func() { _ = decode() }); n != 0 {
				t.Errorf("case %d %q (%s): the refusal allocates %v times", i, c.String, c.Code, n)
			}
		}
	}
	t.Logf("%d invalid cases, %d with options, %d LIMIT_EXCEEDED", len(cases), withOptions, limited)
}

// dividePath divides each integer by 10^precision of its axis, as a decoder
// does.
func (c decodeCase) dividePath(ps []Position) []Position {
	p := [4]int{c.Precision, c.Precision, c.Precision, c.Precision}
	if c.ZPrecision != nil {
		p[2] = *c.ZPrecision
	}
	if c.MPrecision != nil {
		p[3] = *c.MPrecision
	}
	out := make([]Position, len(ps))
	for i, pos := range ps {
		out[i] = make(Position, len(pos))
		for j, v := range pos {
			out[i][j] = v / pow10[p[j]]
		}
	}
	return out
}

func (c decodeCase) divideIntegers(g Geometry) Geometry {
	switch g := g.(type) {
	case Point:
		if len(g.Coordinates) == 0 {
			return g
		}
		return Point{Coordinates: c.dividePath([]Position{g.Coordinates})[0]}
	case MultiPoint:
		return MultiPoint{Coordinates: c.dividePath(g.Coordinates)}
	case LineString:
		return LineString{Coordinates: c.dividePath(g.Coordinates)}
	case MultiLineString:
		out := make([][]Position, len(g.Coordinates))
		for i, l := range g.Coordinates {
			out[i] = c.dividePath(l)
		}
		return MultiLineString{Coordinates: out}
	case Polygon:
		out := make([][]Position, len(g.Coordinates))
		for i, l := range g.Coordinates {
			out[i] = c.dividePath(l)
		}
		return Polygon{Coordinates: out}
	case MultiPolygon:
		out := make([][][]Position, len(g.Coordinates))
		for i, poly := range g.Coordinates {
			out[i] = make([][]Position, len(poly))
			for j, l := range poly {
				out[i][j] = c.dividePath(l)
			}
		}
		return MultiPolygon{Coordinates: out}
	case GeometryCollection:
		out := make([]Geometry, len(g.Geometries))
		for i, m := range g.Geometries {
			out[i] = c.divideIntegers(m)
		}
		return GeometryCollection{Geometries: out}
	}
	return g
}
