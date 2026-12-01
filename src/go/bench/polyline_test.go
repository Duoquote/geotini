// Package bench compares geotini with Google's encoded polyline format, as
// written by github.com/twpayne/go-polyline. It's a separate module so the
// geotini module itself keeps no dependencies.
//
//	cd src/go/bench && go test -bench . -benchmem
package bench

import (
	"math"
	"math/rand/v2"
	"testing"

	geotini "github.com/duoquote/geotini/src/go"
	"github.com/twpayne/go-polyline"
)

const metre = 1 / 111320.0

// track is a GPS track of n points, [lat, lng], with noise and stops, like
// the JavaScript test corpus.
func track(r *rand.Rand, n int) [][2]float64 {
	lat, lng := -60+r.Float64()*130, -180+r.Float64()*360
	h, v := r.Float64()*2*math.Pi, 5+r.Float64()*20
	pts := make([][2]float64, 0, n)
	for len(pts) < n {
		if r.Float64() < 0.04 {
			for s := 0; s < 3 && len(pts) < n; s++ {
				pts = append(pts, [2]float64{lat, lng})
			}
		}
		h += (r.Float64() - 0.5) * 0.3
		v = math.Max(0, v+(r.Float64()-0.5)*2)
		lat += (math.Sin(h)*v + (r.Float64()-0.5)*3) * metre
		lng += (math.Cos(h)*v + (r.Float64()-0.5)*3) * metre / math.Cos(lat*math.Pi/180)
		pts = append(pts, [2]float64{lat, lng})
	}
	return pts[:n]
}

type set struct {
	name   string
	lines  [][][2]float64
	points int
}

func sets() []set {
	r := rand.New(rand.NewPCG(7, 11))
	short := make([][][2]float64, 200)
	for i := range short {
		short[i] = track(r, 3+r.IntN(15))
	}
	out := []set{
		{name: "short3-17", lines: short},
		{name: "track1k", lines: [][][2]float64{track(r, 1000)}},
		{name: "track100k", lines: [][][2]float64{track(r, 100000)}},
	}
	for i := range out {
		for _, l := range out[i].lines {
			out[i].points += len(l)
		}
	}
	return out
}

func coords(l [][2]float64) [][]float64 {
	cs := make([][]float64, len(l))
	for i, p := range l {
		cs[i] = []float64{p[0], p[1]}
	}
	return cs
}

func flat(l [][2]float64) []float64 {
	fs := make([]float64, 0, 2*len(l))
	for _, p := range l {
		fs = append(fs, p[0], p[1])
	}
	return fs
}

func perPoint(b *testing.B, points, chars int) {
	b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(b.N)/float64(points), "ns/pt")
	b.ReportMetric(float64(chars)/float64(points), "chars/pt")
}

func BenchmarkDecode(b *testing.B) {
	for _, s := range sets() {
		gs, ps := make([]string, len(s.lines)), make([][]byte, len(s.lines))
		gChars, pChars := 0, 0
		for i, l := range s.lines {
			gs[i], _ = geotini.EncodeLine(l, geotini.Options{Precision: 5})
			ps[i] = polyline.EncodeCoords(coords(l))
			gChars += len(gs[i])
			pChars += len(ps[i])
		}
		b.Run(s.name+"/geotini", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, str := range gs {
					if _, err := geotini.DecodeLine(str); err != nil {
						b.Fatal(err)
					}
				}
			}
			perPoint(b, s.points, gChars)
		})
		b.Run(s.name+"/polyline", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, p := range ps {
					if _, _, err := polyline.DecodeCoords(p); err != nil {
						b.Fatal(err)
					}
				}
			}
			perPoint(b, s.points, pChars)
		})
		codec := polyline.Codec{Dim: 2, Scale: 1e5}
		b.Run(s.name+"/polyline-flat", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for j, p := range ps {
					if _, _, err := codec.DecodeFlatCoords(make([]float64, 0, 2*len(s.lines[j])), p); err != nil {
						b.Fatal(err)
					}
				}
			}
			perPoint(b, s.points, pChars)
		})
	}
}

func BenchmarkEncode(b *testing.B) {
	for _, s := range sets() {
		cs, fs := make([][][]float64, len(s.lines)), make([][]float64, len(s.lines))
		gChars, pChars := 0, 0
		for i, l := range s.lines {
			cs[i], fs[i] = coords(l), flat(l)
			str, _ := geotini.EncodeLine(l, geotini.Options{Precision: 5})
			gChars += len(str)
			pChars += len(polyline.EncodeCoords(cs[i]))
		}
		for _, f := range []struct {
			name  string
			favor geotini.Favor
		}{{"geotini", geotini.FavorDefault}, {"geotini-speed", geotini.FavorSpeed}, {"geotini-size", geotini.FavorSize}} {
			opts := geotini.Options{Precision: 5, Favor: f.favor}
			b.Run(s.name+"/"+f.name, func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					for _, l := range s.lines {
						if _, err := geotini.EncodeLine(l, opts); err != nil {
							b.Fatal(err)
						}
					}
				}
				perPoint(b, s.points, gChars)
			})
		}
		b.Run(s.name+"/polyline", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, c := range cs {
					_ = string(polyline.EncodeCoords(c))
				}
			}
			perPoint(b, s.points, pChars)
		})
		codec := polyline.Codec{Dim: 2, Scale: 1e5}
		b.Run(s.name+"/polyline-flat", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, f := range fs {
					buf, err := codec.EncodeFlatCoords(nil, f)
					if err != nil {
						b.Fatal(err)
					}
					_ = string(buf)
				}
			}
			perPoint(b, s.points, pChars)
		})
	}
}

// TestSameNumbers checks that both formats give back the same doubles at
// precision 5, as SPEC.md section 17 promises.
func TestSameNumbers(t *testing.T) {
	for _, s := range sets() {
		for _, l := range s.lines {
			str, err := geotini.EncodeLine(l, geotini.Options{Precision: 5})
			if err != nil {
				t.Fatal(err)
			}
			got, err := geotini.DecodeLine(str)
			if err != nil {
				t.Fatal(err)
			}
			want, _, err := polyline.DecodeCoords(polyline.EncodeCoords(coords(l)))
			if err != nil {
				t.Fatal(err)
			}
			for i := range got {
				if got[i][0] != want[i][0] || got[i][1] != want[i][1] {
					// go-polyline adds decoded doubles instead of integers,
					// so it can drift from Google's algorithm on long lines;
					// compare against the integer result instead.
					lat := math.Round(l[i][0]*1e5) / 1e5
					lng := math.Round(l[i][1]*1e5) / 1e5
					if got[i][0] != lat || got[i][1] != lng {
						t.Fatalf("%s point %d: geotini %v, polyline %v, exact %v", s.name, i, got[i], want[i], [2]float64{lat, lng})
					}
				}
			}
		}
	}
}
