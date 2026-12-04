package geotini

import (
	"math"
	"math/rand/v2"
	"testing"
)

// Benchmarks on deterministic synthetic data shaped like the JavaScript
// test corpus: GPS tracks with noise and stops, short routes, building
// footprints with right angles. Each reports ns per point (ns/pt).

const metre = 1 / 111320.0 // degrees of latitude per metre

// benchTrack is a GPS track of n points, [lat, lng].
func benchTrack(r *rand.Rand, n int) [][2]float64 {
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

// benchBuilding is a closed rotated rectangle, GeoJSON order.
func benchBuilding(r *rand.Rand) []Position {
	lat, lng := -60+r.Float64()*130, -180+r.Float64()*360
	a, w := r.Float64()*math.Pi, 10+r.Float64()*50
	h := w * (0.4 + r.Float64())
	k := metre / math.Cos(lat*math.Pi/180)
	ring := make([]Position, 0, 5)
	for _, c := range [][2]float64{{0, 0}, {1, 0}, {1, 1}, {0, 1}, {0, 0}} {
		ex := c[0]*w*math.Cos(a) - c[1]*h*math.Sin(a)
		ny := c[0]*w*math.Sin(a) + c[1]*h*math.Cos(a)
		ring = append(ring, Position{lng + ex*k, lat + ny*metre})
	}
	return ring
}

func toGeo(pts [][2]float64) []Position {
	ps := make([]Position, len(pts))
	for i, p := range pts {
		ps[i] = Position{p[1], p[0]}
	}
	return ps
}

type lineSet struct {
	name  string
	lines [][][2]float64
}

func benchLines() []lineSet {
	r := rand.New(rand.NewPCG(7, 11))
	short := make([][][2]float64, 200)
	for i := range short {
		short[i] = benchTrack(r, 3+r.IntN(15))
	}
	return []lineSet{
		{"short3-17", short},
		{"track1k", [][][2]float64{benchTrack(r, 1000)}},
		{"track100k", [][][2]float64{benchTrack(r, 100000)}},
	}
}

type geoSet struct {
	name   string
	geoms  []Geometry
	points int
}

func countPoints(g Geometry) int {
	n := 0
	walkPositions(g, func(Position) { n++ })
	return n
}

func benchGeometries() []geoSet {
	r := rand.New(rand.NewPCG(13, 17))
	buildings := make([]Geometry, 200)
	for i := range buildings {
		buildings[i] = Polygon{Coordinates: [][]Position{benchBuilding(r)}}
	}
	block := make([][][]Position, 50)
	for i := range block {
		block[i] = [][]Position{benchBuilding(r)}
	}
	streets := make([][]Position, 40)
	for i := range streets {
		streets[i] = toGeo(benchTrack(r, 2+r.IntN(30)))
	}
	// Points from a source of their own, so the other sets stay as they were.
	rp := rand.New(rand.NewPCG(19, 23))
	points := make([]Geometry, 200)
	for i := range points {
		points[i] = Point{Coordinates: Position{-180 + rp.Float64()*360, -60 + rp.Float64()*130}}
	}
	sets := []geoSet{
		{name: "points", geoms: points},
		{name: "buildings", geoms: buildings},
		{name: "multipolygon50", geoms: []Geometry{MultiPolygon{Coordinates: block}}},
		{name: "streets", geoms: []Geometry{MultiLineString{Coordinates: streets}}},
		{name: "track1k", geoms: []Geometry{LineString{Coordinates: toGeo(benchTrack(r, 1000))}}},
	}
	for i := range sets {
		for _, g := range sets[i].geoms {
			sets[i].points += countPoints(g)
		}
	}
	return sets
}

func reportPerPoint(b *testing.B, points int) {
	b.ReportMetric(float64(b.Elapsed().Nanoseconds())/float64(b.N)/float64(points), "ns/pt")
}

func BenchmarkDecodeLine(b *testing.B) {
	for _, set := range benchLines() {
		strs := make([]string, len(set.lines))
		points := 0
		for i, l := range set.lines {
			strs[i], _ = EncodeLine(l, Options{Precision: 5})
			points += len(l)
		}
		b.Run(set.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, s := range strs {
					if _, err := DecodeLine(s); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, points)
		})
	}
}

func BenchmarkEncodeLine(b *testing.B) {
	for _, set := range benchLines() {
		points := 0
		for _, l := range set.lines {
			points += len(l)
		}
		for _, f := range []struct {
			name  string
			favor Favor
		}{{"default", FavorDefault}, {"size", FavorSize}, {"speed", FavorSpeed}} {
			opts := Options{Precision: 5, Favor: f.favor}
			b.Run(set.name+"/"+f.name, func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					for _, l := range set.lines {
						if _, err := EncodeLine(l, opts); err != nil {
							b.Fatal(err)
						}
					}
				}
				reportPerPoint(b, points)
			})
		}
	}
}

func BenchmarkDecode(b *testing.B) {
	for _, set := range benchGeometries() {
		strs := make([]string, len(set.geoms))
		for i, g := range set.geoms {
			strs[i], _ = Encode(g, Options{Precision: 6})
		}
		b.Run(set.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, s := range strs {
					if _, err := Decode(s); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
	}
}

func BenchmarkEncode(b *testing.B) {
	for _, set := range benchGeometries() {
		for _, f := range []struct {
			name  string
			favor Favor
		}{{"default", FavorDefault}, {"size", FavorSize}, {"speed", FavorSpeed}} {
			opts := Options{Precision: 6, Favor: f.favor}
			b.Run(set.name+"/"+f.name, func(b *testing.B) {
				b.ReportAllocs()
				for i := 0; i < b.N; i++ {
					for _, g := range set.geoms {
						if _, err := Encode(g, opts); err != nil {
							b.Fatal(err)
						}
					}
				}
				reportPerPoint(b, set.points)
			})
		}
	}
}
