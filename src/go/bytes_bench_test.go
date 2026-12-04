package geotini

import "testing"

// The binary form on the data of bench_test.go, to set beside the string
// benchmarks there: BenchmarkDecodeValue beside BenchmarkDecode, and so on.

func BenchmarkDecodeLineValue(b *testing.B) {
	for _, set := range benchLines() {
		vals := make([][]byte, len(set.lines))
		points := 0
		for i, l := range set.lines {
			vals[i], _ = EncodeLineValue(l, Options{Precision: 5})
			points += len(l)
		}
		b.Run(set.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, v := range vals {
					if _, err := DecodeLineValue(v); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, points)
		})
	}
}

func BenchmarkDecodeValue(b *testing.B) {
	for _, set := range benchGeometries() {
		vals := make([][]byte, len(set.geoms))
		for i, g := range set.geoms {
			vals[i], _ = EncodeValue(g, Options{Precision: 6})
		}
		b.Run(set.name, func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, v := range vals {
					if _, err := DecodeValue(v); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
	}
}

func BenchmarkEncodeValue(b *testing.B) {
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
						if dst, err = AppendValue(dst[:0], g, opts); err != nil {
							b.Fatal(err)
						}
					}
				}
				reportPerPoint(b, set.points)
			})
		}
	}
}

// BenchmarkConvert is ToValue and FromValue: each decodes what it reads.
func BenchmarkConvert(b *testing.B) {
	for _, set := range benchGeometries() {
		strs := make([]string, len(set.geoms))
		vals := make([][]byte, len(set.geoms))
		for i, g := range set.geoms {
			strs[i], _ = Encode(g, Options{Precision: 6})
			vals[i], _ = EncodeValue(g, Options{Precision: 6})
		}
		b.Run(set.name+"/ToValue", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, s := range strs {
					if _, err := ToValue(s); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
		b.Run(set.name+"/FromValue", func(b *testing.B) {
			b.ReportAllocs()
			for i := 0; i < b.N; i++ {
				for _, v := range vals {
					if _, err := FromValue(v); err != nil {
						b.Fatal(err)
					}
				}
			}
			reportPerPoint(b, set.points)
		})
	}
}
