# geotini for Go

This module encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. It's the Go port of the JavaScript package in this repository: the same format ([SPEC.md](../../SPEC.md)), the same strings for the same input, and the same error codes. It needs Go 1.22 or newer and nothing outside the standard library.

```sh
go get github.com/duoquote/geotini/src/go
```

The module lives in `src/go/` of the repository, so its release tags are `src/go/v0.1.0` and so on. That's how Go finds versions of a module in a subfolder; the other languages use tags like `js-v0.1.0`.

## Usage

The import path ends in `go`, so give the import a name:

```go
import geotini "github.com/duoquote/geotini/src/go"

s, err := geotini.Encode(geotini.Point{Coordinates: geotini.Position{13.40495, 52.52001}}, geotini.Options{Precision: 5})
// "DZqSC6hPP"

g, err := geotini.Decode("TKxjLqBqz8AWAhCAYVzz5RyEHA")
// geotini.Polygon{Coordinates: [][]geotini.Position{
//   {{0, 0}, {0.001, 0}, {0.001, 0.001}, {0, 0.001}, {0, 0}},
//   {{0.0002, 0.0002}, {0.0004, 0.0002}, {0.0004, 0.0004}, {0.0002, 0.0002}}}}
```

The geometry types are `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon`, `MultiPolygon` and `GeometryCollection`. A `Position` is a `[]float64` in GeoJSON order: longitude, latitude, then Z and M if you have them. `Encode` takes each type as a value or a pointer, and `Decode` returns values, so a type switch on `geotini.Polygon` works.

They marshal to GeoJSON with `encoding/json`, and each concrete type unmarshals from it. For JSON of unknown type there's `UnmarshalGeometry`, which also takes a Feature and gives its geometry:

```go
g, err := geotini.UnmarshalGeometry(data)
s, err := geotini.Encode(g, geotini.Options{Precision: 6, ZPrecision: geotini.Prec(1), Checksum: true})
```

For a single line in polyline order, latitude first, there are `EncodeLine` and `DecodeLine` on `[][2]float64`:

```go
s, err := geotini.EncodeLine([][2]float64{{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}, geotini.Options{Precision: 5})
// "JXO9tgHjZgAJOtsCSe-KJgFAo4"
pts, err := geotini.DecodeLine(s)
```

`DecodeLine` leaves out Z and M if the string has them. `EncodeLinePositions` and `DecodeLinePositions` keep them, as `[lat, lng, z, m]`.

## Options

- `Precision` is the number of decimals kept, 0 to 15. The zero value is 0, whole degrees, which is rarely what you want: 5 is about a metre, like Google's polyline format, 6 about 10 cm and 7 about a centimetre. Rounding is half away from zero.
- `ZPrecision` and `MPrecision` are the decimals for Z and M. Nil means the same as `Precision`; `geotini.Prec(1)` makes the pointer. A Unix time in seconds needs `MPrecision: geotini.Prec(0)`, because values past 2^50 after rounding are refused.
- `Checksum` adds a CRC-32C in 6 more characters, so a damaged copy of a string is refused instead of decoding to some other geometry.
- `Favor` picks the encoder: `FavorSize` for strings about 1% smaller and a slower encode, `FavorSpeed` for a faster encode and strings 3 to 4% larger. All three decode the same way.

## Errors

Decoding is strict. A string that breaks a rule of the format gets an `Error` with a `Code`, the same codes as SPEC.md section 14 and every other implementation:

```go
_, err := geotini.Decode("DZqSC6hP") // cut short
errors.Is(err, geotini.ErrTruncated) // true

var gerr geotini.Error
if errors.As(err, &gerr) {
	fmt.Println(gerr.Code) // TRUNCATED
}
```

The decoder never panics on any input, and it never produces more than 24 points per character, because every count is checked against the bits left before anything is allocated. A forged count of 134 million points in a 21-character string is refused without allocating anything.

`Encode` refuses input the format can't hold with an error wrapping `ErrInvalidGeometry`: a coordinate that isn't finite or is past 2^50 after rounding, a position without 2 to 4 values, positions of different sizes in one geometry, or collections nested more than 32 deep. Bad options wrap `ErrInvalidOptions`.

## The same string everywhere

Decoding gives exactly the same float64 values as the JavaScript decoder: the integer in the string divided by 10^precision, one correctly rounded division. Encoding writes the same string as the JavaScript encoder, byte for byte, for each `Favor`. The tests check all of `vectors/`: 1,721 encoder strings, 1,653 decoded values and 1,665 refused strings with their codes. I also compared it with the JavaScript implementation on 435,679 more encodes, 303,553 of them real-world geometries and lines, and on 150,394 mutated and random strings, with no difference.

That meant porting the JavaScript encoder's choices one for one, double arithmetic included. Two of them differ from SPEC.md, and the Go encoder does what JavaScript does:

- `EncodeLinePositions` writes Z and M at `Precision` and ignores `ZPrecision` and `MPrecision`, like JavaScript's `encodeLine`. Use `Encode` with a `LineString` to choose them.
- At precision 0, a ring whose first latitude is between about 7.55e8 and 1.51e9 "degrees" gets JavaScript's wrapped ortho scale, so its string decodes to different points. You won't meet this with real coordinates.

## Speed

Against Google's polyline format as [`github.com/twpayne/go-polyline`](https://github.com/twpayne/go-polyline) writes it, on synthetic GPS tracks at precision 5, in nanoseconds per point:

| Lines | Characters per point | `DecodeLine` | go-polyline `DecodeCoords` | `DecodeFlatCoords` | `EncodeLine` | `FavorSpeed` | go-polyline `EncodeCoords` |
|---|--:|--:|--:|--:|--:|--:|--:|
| 200 lines of 3 to 17 points | 2.2 / 3.1 | 26.7 | 51.7 | 14.6 | 52.9 | 27.1 | 15.7 |
| 1,000 points | 1.1 / 2.1 | 13.8 | 30.2 | 11.5 | 20.1 | 16.5 | 8.3 |
| 100,000 points | 1.6 / 3.2 | 14.7 | 72.1 | 14.2 | 19.0 | 17.3 | 11.6 |

So the strings are about half the size, decoding takes about the time of go-polyline's flat decoder, and encoding takes about twice as long, because the encoder picks a predictor and a Rice parameter per block of 16 points. `DecodeLine` and `EncodeLine` allocate once per call, the result; go-polyline's `DecodeCoords` allocates once per point. `FavorSize` costs 100 to 190 ns per point.

Whole geometries, with `Decode` and `Encode` at precision 6:

| Geometries | `Decode` | allocations | `Encode` | `FavorSpeed` | `FavorSize` |
|---|--:|--:|--:|--:|--:|
| 200 building footprints, one call each | 75 | 4 per call | 54 | 41 | 294 |
| a MultiPolygon of 50 buildings | 43 | 54 | 36 | 28 | 250 |
| a MultiLineString of 40 streets | 23 | 4 | 31 | 23 | 221 |
| a 1,000-point LineString | 18 | 3 | 28 | 18 | 205 |

A decoded `Position` is a slice of its own, so each point costs a slice header on top of its numbers, and a geometry needs a few allocations: the values and the positions of its paths come from shared blocks. These are medians of 5 runs in fresh processes, pinned to one core of a Ryzen 7 5800X on Windows with `GOMAXPROCS=1`, Go 1.27.2; line runs were within ±5% of the median, geometry runs within ±13%. `cd src/go && go test -bench .` and `cd src/go/bench && go test -bench .` run them.

## orb

`github.com/duoquote/geotini/src/go/orb` converts to and from [`github.com/paulmach/orb`](https://github.com/paulmach/orb). It's a module of its own, so the geotini module doesn't pull in orb:

```go
import geotiniorb "github.com/duoquote/geotini/src/go/orb"

s, err := geotiniorb.Encode(orb.LineString{{13.4, 52.5}, {13.41, 52.51}}, geotini.Options{Precision: 6})
g, err := geotiniorb.Decode(s) // orb.LineString
```

orb is 2D, so Z and M are left out, and the empty Point, which orb can't hold, is refused with `geotiniorb.ErrEmptyPoint`. An `orb.Ring` or `orb.Bound` encodes as a Polygon.

## Tests

```sh
cd src/go
go test ./...
go test -run '^$' -fuzz '^FuzzDecode$' -fuzztime 10m
```

The tests read the vectors from `../../vectors/`. Besides those, they cover round trips of every type with and without Z and M, the JSON mapping, forged counts and deep nesting, and three fuzz targets seeded from the vectors: `FuzzDecode` re-encodes what it decodes and checks it comes back the same, `FuzzEncode` and `FuzzEncodeLine` check that whatever they encode decodes to the rounded input. `bench/` is a separate module with the comparison against go-polyline.

## License

MIT, see [LICENSE](../../LICENSE).
