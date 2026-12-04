package geotini

import "testing"

// The binary form on the data of bench_test.go, to set beside the string
// benchmarks there: BenchmarkDecodeBytes beside BenchmarkDecode, and so on.

func BenchmarkDecodeLineBytes(b *testing.B) {
	for _, set := range benchLines() {
		vals := make([][]byte, len(set.lines))
		points := 0
		for i, l := range set.lines {
			vals[i], _ = EncodeLineBytes(l, Options{Precision: 5})
			points += len(l)
		}
		b.Run(set.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, v := range vals {
					if _, err := DecodeLineBytes(v); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, points)
		})
	}
}

func BenchmarkDecodeBytes(b *testing.B) {
	for _, set := range benchGeometries() {
		vals := make([][]byte, len(set.geoms))
		for i, g := range set.geoms {
			vals[i], _ = EncodeBytes(g, Options{Precision: 6})
		}
		b.Run(set.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, v := range vals {
					if _, err := DecodeBytes(v); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
	}
}

func BenchmarkEncodeBytes(b *testing.B) {
	for _, set := range benchGeometries() {
		for _, f := range []struct {
			name  string
			favor Favor
		}{{"default", FavorDefault}, {"size", FavorSize}} {
			opts := Options{Precision: 6, Favor: f.favor}
			b.Run(set.name+"/"+f.name, func(b *testing.B) {
				b.ReportAllocs()
				var dst []byte
				for i := 0; i < b.N; i++ {
					dst = dst[:0]
					for _, g := range set.geoms {
						var err error
						if dst, err = AppendBytes(dst[:0], g, opts); err != nil {
							b.Fatal(err)
						}
					}
				}
				reportPerPoint(b, set.points)
			})
		}
	}
}

// BenchmarkConvert is ToBytes and FromBytes: each decodes what it reads.
func BenchmarkConvert(b *testing.B) {
	for _, set := range benchGeometries() {
		strs := make([]string, len(set.geoms))
		vals := make([][]byte, len(set.geoms))
		for i, g := range set.geoms {
			strs[i], _ = Encode(g, Options{Precision: 6})
			vals[i], _ = EncodeBytes(g, Options{Precision: 6})
		}
		b.Run(set.name+"/ToBytes", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, s := range strs {
					if _, err := ToBytes(s); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
		b.Run(set.name+"/FromBytes", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, v := range vals {
					if _, err := FromBytes(v); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
	}
}
