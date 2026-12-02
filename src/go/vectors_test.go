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

type vectorOptions struct {
	Precision  int    `json:"precision"`
	ZPrecision *int   `json:"zPrecision"`
	MPrecision *int   `json:"mPrecision"`
	Checksum   bool   `json:"checksum"`
	Favor      string `json:"favor"`
}

func (o vectorOptions) options(t testing.TB) Options {
	opts := Options{Precision: o.Precision, ZPrecision: o.ZPrecision, MPrecision: o.MPrecision, Checksum: o.Checksum}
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

type encodeCase struct {
	Kind    string          `json:"kind"`
	Input   json.RawMessage `json:"input"`
	Options vectorOptions   `json:"options"`
	String  string          `json:"string"`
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
}

type invalidCase struct {
	Kind   string `json:"kind"`
	String string `json:"string"`
	Code   string `json:"code"`
	Why    string `json:"why"`
}

func loadVectors[T any](t testing.TB, name string) []T {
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
	if len(file.Cases) < 1000 {
		t.Fatalf("%s: only %d cases", name, len(file.Cases))
	}
	return file.Cases
}

func encodeVector(t testing.TB, c encodeCase) (string, error) {
	opts := c.Options.options(t)
	if c.Kind == "line" {
		var pts []Position
		if err := json.Unmarshal(c.Input, &pts); err != nil {
			t.Fatalf("line input: %v", err)
		}
		return EncodeLinePositions(pts, opts)
	}
	g, err := UnmarshalGeometry(c.Input)
	if err != nil {
		t.Fatalf("geometry input %s: %v", c.Input, err)
	}
	return Encode(g, opts)
}

func TestVectorsEncode(t *testing.T) {
	cases := loadVectors[encodeCase](t, "encode.json")
	fails := 0
	for i, c := range cases {
		got, err := encodeVector(t, c)
		if err != nil || got != c.String {
			fails++
			if fails <= 20 {
				t.Errorf("case %d %s %+v: got %q (%v), want %q", i, c.Kind, c.Options, got, err, c.String)
			}
		}
	}
	if fails > 0 {
		t.Errorf("%d of %d encode cases failed", fails, len(cases))
	}
	t.Logf("%d encode cases", len(cases))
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
	for i, c := range cases {
		if c.Kind == "line" {
			got, err := DecodeLinePositions(c.String)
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
			two, err := DecodeLine(c.String)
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
		got, err := Decode(c.String)
		if err != nil || !sameGeometry(got, want) {
			gj, _ := json.Marshal(got)
			t.Errorf("case %d %q: got %s (%v), want %s", i, c.String, gj, err, c.Geometry)
		}
	}
	t.Logf("%d decode cases", len(cases))
}

func TestVectorsInvalid(t *testing.T) {
	cases := loadVectors[invalidCase](t, "invalid.json")
	for i, c := range cases {
		var err error
		if c.Kind == "line" {
			_, err = DecodeLine(c.String)
			_, err2 := DecodeLinePositions(c.String)
			if fmt.Sprint(err) != fmt.Sprint(err2) {
				t.Errorf("case %d: DecodeLine and DecodeLinePositions disagree: %v, %v", i, err, err2)
			}
		} else {
			_, err = Decode(c.String)
		}
		var gerr Error
		if !errors.As(err, &gerr) || gerr.Code.String() != c.Code {
			t.Errorf("case %d %s %q (%s): got %v, want %s", i, c.Kind, c.String, c.Why, err, c.Code)
		}
	}
	t.Logf("%d invalid cases", len(cases))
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
