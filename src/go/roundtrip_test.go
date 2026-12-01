package geotini

import (
	"encoding/json"
	"errors"
	"math"
	"math/rand/v2"
	"testing"
)

// quantized is what decoding gives back for x at precision p.
func quantized(x float64, p int) float64 {
	q := math.Round(x * pow10[p])
	if q == 0 {
		q = 0 // no -0
	}
	return q / pow10[p]
}

func quantizePos(p Position, prec, zp, mp int) Position {
	out := make(Position, len(p))
	for i, v := range p {
		switch i {
		case 0, 1:
			out[i] = quantized(v, prec)
		case 2:
			out[i] = quantized(v, zp)
		default:
			out[i] = quantized(v, mp)
		}
	}
	return out
}

func quantizePath(ps []Position, prec, zp, mp int) []Position {
	out := make([]Position, len(ps))
	for i, p := range ps {
		out[i] = quantizePos(p, prec, zp, mp)
	}
	return out
}

// quantizeGeometry is the geometry a decoder returns after encoding g.
func quantizeGeometry(g Geometry, prec, zp, mp int) Geometry {
	switch g := deref(g).(type) {
	case Point:
		return Point{Coordinates: quantizePos(g.Coordinates, prec, zp, mp)}
	case MultiPoint:
		return MultiPoint{Coordinates: quantizePath(g.Coordinates, prec, zp, mp)}
	case LineString:
		return LineString{Coordinates: quantizePath(g.Coordinates, prec, zp, mp)}
	case MultiLineString:
		out := make([][]Position, len(g.Coordinates))
		for i, l := range g.Coordinates {
			out[i] = quantizePath(l, prec, zp, mp)
		}
		return MultiLineString{Coordinates: out}
	case Polygon:
		out := make([][]Position, len(g.Coordinates))
		for i, l := range g.Coordinates {
			out[i] = quantizePath(l, prec, zp, mp)
		}
		return Polygon{Coordinates: out}
	case MultiPolygon:
		out := make([][][]Position, len(g.Coordinates))
		for i, poly := range g.Coordinates {
			out[i] = make([][]Position, len(poly))
			for j, l := range poly {
				out[i][j] = quantizePath(l, prec, zp, mp)
			}
		}
		return MultiPolygon{Coordinates: out}
	case GeometryCollection:
		out := make([]Geometry, len(g.Geometries))
		for i, m := range g.Geometries {
			out[i] = quantizeGeometry(m, prec, zp, mp)
		}
		return GeometryCollection{Geometries: out}
	}
	return nil
}

type gen struct {
	r    *rand.Rand
	dims int
}

func (g *gen) pos(lng, lat float64) Position {
	p := Position{lng, lat}
	if g.dims >= 3 {
		p = append(p, math.Round(g.r.Float64()*20000-1000)/10)
	}
	if g.dims == 4 {
		p = append(p, 1.7e9+float64(g.r.IntN(1e6)))
	}
	return p
}

func (g *gen) path(n int, closed bool) []Position {
	lng, lat := g.r.Float64()*360-180, g.r.Float64()*170-85
	if g.r.IntN(20) == 0 {
		lng, lat = g.r.Float64()*4000-2000, g.r.Float64()*4000-2000 // wide
	}
	step := []float64{1e-6, 1e-5, 1e-4, 1e-3, 0.1, 10}[g.r.IntN(6)]
	ps := make([]Position, 0, n+1)
	style := g.r.IntN(3)
	for i := 0; i < n; i++ {
		ps = append(ps, g.pos(lng, lat))
		switch style {
		case 0: // noisy walk
			lng += (g.r.Float64() - 0.5) * step
			lat += (g.r.Float64() - 0.5) * step
		case 1: // right angles
			if i%2 == 0 {
				lng += (g.r.Float64() - 0.5) * step
			} else {
				lat += (g.r.Float64() - 0.5) * step
			}
		default: // straight with drift
			lng += step * 0.7
			lat += step*0.2 + (g.r.Float64()-0.5)*step*0.01
		}
	}
	if closed && n > 0 {
		ps = append(ps, append(Position(nil), ps[0]...))
	}
	return ps
}

func (g *gen) geometry(depth int) Geometry {
	n := []int{0, 1, 2, 3, 4, 5, 16, 17, 18, 40, 70, 300}[g.r.IntN(12)]
	kinds := 7
	if depth >= 3 {
		kinds = 6
	}
	switch g.r.IntN(kinds) {
	case 0:
		if g.r.IntN(8) == 0 {
			return Point{Coordinates: Position{}}
		}
		return Point{Coordinates: g.path(1, false)[0]}
	case 1:
		return LineString{Coordinates: g.path(n, g.r.IntN(4) == 0)}
	case 2:
		return MultiPoint{Coordinates: g.path(n, false)}
	case 3:
		ls := make([][]Position, g.r.IntN(4))
		for i := range ls {
			ls[i] = g.path(g.r.IntN(30), false)
		}
		return MultiLineString{Coordinates: ls}
	case 4:
		return Polygon{Coordinates: g.rings()}
	case 5:
		ps := make([][][]Position, g.r.IntN(4))
		for i := range ps {
			ps[i] = g.rings()
		}
		return MultiPolygon{Coordinates: ps}
	default:
		ms := make([]Geometry, g.r.IntN(4))
		for i := range ms {
			ms[i] = g.geometry(depth + 1)
		}
		return GeometryCollection{Geometries: ms}
	}
}

func (g *gen) rings() [][]Position {
	rs := make([][]Position, g.r.IntN(4))
	for i := range rs {
		rs[i] = g.path(3+g.r.IntN(30), g.r.IntN(8) != 0)
	}
	return rs
}

func TestRoundTripAllTypes(t *testing.T) {
	r := rand.New(rand.NewPCG(1, 2))
	for i := 0; i < 3000; i++ {
		g := &gen{r: r, dims: []int{2, 2, 2, 3, 4}[r.IntN(5)]}
		geom := g.geometry(0)
		prec := []int{5, 6, 7, r.IntN(12)}[r.IntN(4)]
		opts := Options{Precision: prec, Checksum: r.IntN(3) == 0, Favor: Favor(r.IntN(3))}
		zp, mp := prec, prec
		if g.dims > 2 && r.IntN(2) == 0 {
			zp = r.IntN(8)
			opts.ZPrecision = Prec(zp)
		}
		if g.dims > 3 {
			mp = r.IntN(3)
			opts.MPrecision = Prec(mp)
		}
		s, err := Encode(geom, opts)
		if err != nil {
			t.Fatalf("encode %d: %v", i, err)
		}
		got, err := Decode(s)
		if err != nil {
			t.Fatalf("decode %d %q: %v", i, s, err)
		}
		want := quantizeGeometry(geom, prec, zp, mp)
		if !sameGeometry(got, want) {
			gj, _ := json.Marshal(got)
			wj, _ := json.Marshal(want)
			t.Fatalf("round trip %d (%+v) %q:\n got %s\nwant %s", i, opts, s, gj, wj)
		}
		// Pointers encode the same as values.
		if s2, err := Encode(pointerTo(geom), opts); err != nil || s2 != s {
			t.Fatalf("pointer %d: %q (%v), want %q", i, s2, err, s)
		}
	}
}

func pointerTo(g Geometry) Geometry {
	switch g := g.(type) {
	case Point:
		return &g
	case MultiPoint:
		return &g
	case LineString:
		return &g
	case MultiLineString:
		return &g
	case Polygon:
		return &g
	case MultiPolygon:
		return &g
	case GeometryCollection:
		return &g
	}
	return g
}

func TestRoundTripLines(t *testing.T) {
	r := rand.New(rand.NewPCG(3, 4))
	for i := 0; i < 2000; i++ {
		g := &gen{r: r, dims: 2}
		n := []int{0, 1, 2, 3, 17, 18, 19, 64, 65, 66, 200, 1000}[r.IntN(12)]
		ps := g.path(n, r.IntN(5) == 0)
		pts := make([][2]float64, len(ps))
		for j, p := range ps {
			pts[j] = [2]float64{p[1], p[0]}
		}
		prec := []int{5, 6, 7, r.IntN(12)}[r.IntN(4)]
		opts := Options{Precision: prec, Checksum: r.IntN(3) == 0, Favor: Favor(r.IntN(3))}
		s, err := EncodeLine(pts, opts)
		if err != nil {
			t.Fatalf("encode %d: %v", i, err)
		}
		got, err := DecodeLine(s)
		if err != nil {
			t.Fatalf("decode %d %q: %v", i, s, err)
		}
		if len(got) != len(pts) {
			t.Fatalf("line %d: %d points, want %d", i, len(got), len(pts))
		}
		for j := range pts {
			if got[j] != [2]float64{quantized(pts[j][0], prec), quantized(pts[j][1], prec)} {
				t.Fatalf("line %d point %d: %v, want %v at precision %d", i, j, got[j], pts[j], prec)
			}
		}
		// The same points through EncodeLinePositions give the same string.
		pos := make([]Position, len(pts))
		for j, p := range pts {
			pos[j] = Position{p[0], p[1]}
		}
		if s2, err := EncodeLinePositions(pos, opts); err != nil || s2 != s {
			t.Fatalf("EncodeLinePositions %d: %q (%v), want %q", i, s2, err, s)
		}
	}
}

func TestLineWithZ(t *testing.T) {
	pts := []Position{{52.5, 13.4, 34.5}, {52.51, 13.41, 35}, {52.52, 13.43, 36.25}}
	s, err := EncodeLinePositions(pts, Options{Precision: 6})
	if err != nil {
		t.Fatal(err)
	}
	got, err := DecodeLinePositions(s)
	if err != nil || !samePath(got, pts) {
		t.Fatalf("got %v (%v), want %v", got, err, pts)
	}
	two, err := DecodeLine(s)
	if err != nil || len(two) != 3 || two[2] != [2]float64{52.52, 13.43} {
		t.Fatalf("DecodeLine dropping Z: %v (%v)", two, err)
	}
	if _, err := Decode(s); err != nil {
		t.Fatalf("Decode of a line string: %v", err)
	}
}

func TestDecodeExamples(t *testing.T) {
	// SPEC.md section 21.
	cases := map[string]string{
		"A":                          `{"type":"Point","coordinates":[]}`,
		"Cxl1A1Z-A":                  `{"type":"Point","coordinates":[0,0]}`,
		"D2QXD4XuAA":                 `{"type":"Point","coordinates":[-180,-90]}`,
		"w__________8":               `{"type":"Point","coordinates":[180,90]}`,
		"DZqSC6hPP":                  `{"type":"Point","coordinates":[13.40495,52.52001]}`,
		"HAZGCClk6a":                 `{"type":"Point","coordinates":[13.404954,52.520008]}`,
		"4EB3qpcY":                   `{"type":"Point","coordinates":[13.4,52.5]}`,
		"4LBbvrwgDd9eEA":             `{"type":"Point","coordinates":[500,500]}`,
		"4MQLAZGCClk6aKrI":           `{"type":"Point","coordinates":[13.404954,52.520008,34.5]}`,
		"4MFgMjBBSydNAh6svhg":        `{"type":"Point","coordinates":[13.404954,52.520008]}`,
		"IQ":                         `{"type":"LineString","coordinates":[]}`,
		"ISzHfA1yYg":                 `{"type":"LineString","coordinates":[[1,2]]}`,
		"IyzHfA1yYg":                 `{"type":"LineString","coordinates":[[1,2],[1,2]]}`,
		"IUxl1A1Z-Aeg":               `{"type":"LineString","coordinates":[[0,0],[0.00001,0.00001]]}`,
		"QQ":                         `{"type":"Polygon","coordinates":[]}`,
		"TcscPQarw4FggA4":            `{"type":"Polygon","coordinates":[[[-0.1,51.5],[-0.0996,51.5],[-0.0996,51.5003],[-0.1,51.5003],[-0.1,51.5]]]}`,
		"5Khq2MuoGrPwABFoAAIagMNQA":  `{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1]]]}`,
		"kUljLqBqz8AmHg":             `{"type":"MultiLineString","coordinates":[[[0,0]],[[0.00001,-0.00002]]]}`,
		"pA":                         `{"type":"GeometryCollection","geometries":[]}`,
		"pQsx3wNcmICKAElhqAhqA":      `{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]},{"type":"LineString","coordinates":[[1,2],[3,4]]}]}`,
		"JXO9tgHjZgAJOtsCSe-KJgFAo4": `{"type":"LineString","coordinates":[[-120.2,38.5],[-120.95,40.7],[-126.453,43.252]]}`,
		"TKxjLqBqz8ABYgECRc8-ULQIUA": `{"type":"Polygon","coordinates":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}`,
		"bVutuzxsmyoBYgEPHJye0tAkZA": `{"type":"MultiPolygon","coordinates":[[[[2.3522,48.8566],[2.3532,48.8566],[2.3532,48.8572],[2.3522,48.8566]]],[[[2.3541,48.857],[2.3546,48.857],[2.3546,48.8575],[2.3541,48.8575],[2.3541,48.857]]]]}`,
	}
	for s, want := range cases {
		got, err := Decode(s)
		if err != nil {
			t.Errorf("%s: %v", s, err)
			continue
		}
		j, _ := json.Marshal(got)
		if string(j) != want {
			t.Errorf("%s: %s, want %s", s, j, want)
		}
	}
}

func TestEncodeExamples(t *testing.T) {
	enc := func(g Geometry, prec int) string {
		s, err := Encode(g, Options{Precision: prec})
		if err != nil {
			t.Fatal(err)
		}
		return s
	}
	if s := enc(Point{Coordinates: Position{13.40495, 52.52001}}, 5); s != "DZqSC6hPP" {
		t.Errorf("point: %s", s)
	}
	line := [][2]float64{{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}
	if s, _ := EncodeLine(line, Options{Precision: 5}); s != "JXO9tgHjZgAJOtsCSe-KJgFAo4" {
		t.Errorf("line: %s", s)
	}
	poly := Polygon{Coordinates: [][]Position{
		{{0, 0}, {0.001, 0}, {0.001, 0.001}, {0, 0.001}, {0, 0}},
		{{0.0002, 0.0002}, {0.0004, 0.0002}, {0.0004, 0.0004}, {0.0002, 0.0002}},
	}}
	if s := enc(poly, 5); s != "TKxjLqBqz8AWAhCAYVzz5RyEHA" { // SPEC.md 20.3 shows the reference encoder's string
		t.Errorf("polygon: %s", s)
	}
}

func TestJSON(t *testing.T) {
	in := `{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[]},{"type":"Point","coordinates":[1e-7,1e+21]},{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,1],[0,0]]],[]]},{"type":"MultiLineString","coordinates":[]},{"type":"LineString","coordinates":[[1,2,3,4]]},{"type":"MultiPoint","coordinates":[[1.5,-2.25]]}]}`
	g, err := UnmarshalGeometry([]byte(in))
	if err != nil {
		t.Fatal(err)
	}
	out, err := json.Marshal(g)
	if err != nil {
		t.Fatal(err)
	}
	if string(out) != in {
		t.Errorf("round trip:\n got %s\nwant %s", out, in)
	}
	// Concrete types unmarshal with encoding/json directly.
	var p Polygon
	if err := json.Unmarshal([]byte(`{"type":"Polygon","coordinates":[[[0,0],[1,0],[0,1],[0,0]]]}`), &p); err != nil || len(p.Coordinates[0]) != 4 {
		t.Errorf("Polygon: %v %v", p, err)
	}
	if err := json.Unmarshal([]byte(`{"type":"Point","coordinates":[0,0]}`), &p); err == nil {
		t.Error("a Point into a Polygon should fail")
	}
	// A Feature gives its geometry.
	f, err := UnmarshalGeometry([]byte(`{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[1,2]}}`))
	if err != nil || !sameGeometry(f, Point{Coordinates: Position{1, 2}}) {
		t.Errorf("Feature: %v %v", f, err)
	}
	for _, bad := range []string{`{"type":"Circle"}`, `{"type":"Point"}`, `[1,2]`, `{"type":"Feature","geometry":null}`} {
		if _, err := UnmarshalGeometry([]byte(bad)); err == nil {
			t.Errorf("%s: no error", bad)
		}
	}
	if _, err := json.Marshal(Point{Coordinates: Position{math.NaN(), 0}}); err == nil {
		t.Error("NaN should not marshal")
	}
}

func TestErrors(t *testing.T) {
	_, err := Decode("DZqSC6hP")
	if !errors.Is(err, ErrTruncated) {
		t.Errorf("errors.Is: %v", err)
	}
	var gerr Error
	if !errors.As(err, &gerr) || gerr.Code != CodeTruncated || gerr.Code.String() != "TRUNCATED" {
		t.Errorf("errors.As: %v", err)
	}
	if errors.Is(err, ErrChecksum) {
		t.Error("TRUNCATED is not CHECKSUM")
	}
	if err.Error() != "geotini: TRUNCATED: the string ends too soon" {
		t.Errorf("message: %q", err.Error())
	}
	if _, err := DecodeLine("DZqSC6hPP"); !errors.Is(err, ErrWrongType) {
		t.Errorf("DecodeLine of a Point: %v", err)
	}
	for c := CodeTruncated; c <= CodeWrongType; c++ {
		if c.String() == "UNKNOWN" || codeErrs[c].(Error).Code != c {
			t.Errorf("code %d", c)
		}
	}
	if Code(200).String() != "UNKNOWN" {
		t.Error("unknown code")
	}
	// Decoding a refused string doesn't allocate.
	if n := testing.AllocsPerRun(100, func() { _, _ = Decode("DZqSC6hP") }); n != 0 {
		t.Errorf("a refusal allocates %v times", n)
	}

	bad := []struct {
		g    Geometry
		opts Options
		want error
	}{
		{nil, Options{Precision: 5}, ErrInvalidGeometry},
		{(*Point)(nil), Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{1}}, Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{1, 2, 3, 4, 5}}, Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{math.NaN(), 0}}, Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{math.Inf(1), 0}}, Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{1e300, 0}}, Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{2e10, 0}}, Options{Precision: 5}, ErrInvalidGeometry},
		{LineString{Coordinates: []Position{{1, 2}, {1, 2, 3}}}, Options{Precision: 5}, ErrInvalidGeometry},
		{Point{Coordinates: Position{1, 2}}, Options{Precision: 16}, ErrInvalidOptions},
		{Point{Coordinates: Position{1, 2}}, Options{Precision: -1}, ErrInvalidOptions},
		{Point{Coordinates: Position{1, 2}}, Options{Precision: 5, ZPrecision: Prec(16)}, ErrInvalidOptions},
		{Point{Coordinates: Position{1, 2}}, Options{Precision: 5, Favor: 9}, ErrInvalidOptions},
	}
	for i, b := range bad {
		if _, err := Encode(b.g, b.opts); !errors.Is(err, b.want) {
			t.Errorf("case %d: %v, want %v", i, err, b.want)
		}
	}
	// 33 nested collections are too deep; 32 are fine.
	var g Geometry = Point{Coordinates: Position{1, 2}}
	for i := 0; i < 32; i++ {
		g = GeometryCollection{Geometries: []Geometry{g}}
	}
	s, err := Encode(g, Options{Precision: 5})
	if err != nil {
		t.Fatalf("32 deep: %v", err)
	}
	if _, err := Decode(s); err != nil {
		t.Fatalf("32 deep: %v", err)
	}
	if _, err := Encode(GeometryCollection{Geometries: []Geometry{g}}, Options{Precision: 5}); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("33 deep: %v", err)
	}
	if _, err := EncodeLinePositions([]Position{{1}}, Options{Precision: 5}); !errors.Is(err, ErrInvalidGeometry) {
		t.Errorf("short line position: %v", err)
	}
}

// TestJSQuirks pins two places where the JavaScript implementation and
// SPEC.md part ways, so a change to either side shows up here.
func TestJSQuirks(t *testing.T) {
	// 1. encodeLine writes Z and M at the line's precision, whatever
	//    zPrecision says. vectors/encode.json pins it.
	s, err := EncodeLinePositions([]Position{{1, 2, 3}, {4, 5, 6}, {1, 2, 3}}, Options{Precision: 5, ZPrecision: Prec(2)})
	if err != nil || s != "4qQo0yWqA2KzAUknwACRKT4CT4AAkUnwA" {
		t.Errorf("encodeLine with zPrecision: %q (%v)", s, err)
	}

	// 2. At precision 0, the JavaScript encoder's cos2Int truncates with |0,
	//    which wraps for |lat0| from about 7.55e8 to 1.51e9 and gives 0
	//    where SPEC.md section 9.4 gives 16. Its ortho strings for such
	//    rings decode (by the spec and the reference decoder) to other
	//    points. Go writes the same strings as JavaScript and decodes them
	//    by the spec. These are the JavaScript encoder's outputs and the
	//    reference decoder's values.
	rect := func(w, h float64) MultiPolygon {
		return MultiPolygon{Coordinates: [][][]Position{
			{{{0, 0}, {10, 0}, {10, 10}, {0, 10}, {0, 0}}},
			{{{1000, 8e8}, {1000 + w, 8e8}, {1003 + w, 8e8 + h}, {1003, 8e8 + h}, {1000, 8e8}}},
		}}
	}
	quirks := []struct {
		w, h   float64
		s      string
		second []Position
	}{
		{1000, 400, "6gBq5S0sCyIZz6-vB_YAAAfQIYAQDuACxGw", []Position{{1000, 8e8}, {2000, 8e8}, {2400, 800000003}, {1400, 800000003}, {1000, 8e8}}},
		{7000, 3000, "6gBq5S0sCyIZz6-vB_YAAAfQCBgAQQs4ACYOzA", []Position{{1000, 8e8}, {8000, 8e8}, {11000, 800000003}, {4000, 800000003}, {1000, 8e8}}},
		{123, 4567, "6gBq5S0sCyIZz6-vB_YAAAfQgBIBGyAA7hxgA", []Position{{1000, 8e8}, {1123, 8e8}, {1126, 800004567}, {1003, 800004567}, {1000, 8e8}}},
	}
	for _, q := range quirks {
		s, err := Encode(rect(q.w, q.h), Options{Precision: 0})
		if err != nil || s != q.s {
			t.Errorf("encode %v x %v: %q (%v), want %q", q.w, q.h, s, err, q.s)
		}
		g, err := Decode(q.s)
		if err != nil {
			t.Fatal(err)
		}
		if got := g.(MultiPolygon).Coordinates[1][0]; !samePath(got, q.second) {
			t.Errorf("decode %q: %v, want %v", q.s, got, q.second)
		}
	}
}
