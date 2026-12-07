<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# geotini for Go

This module encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. It's the Go port of the JavaScript package in this repository: the same format ([SPEC.md](../../SPEC.md)), the same numbers out of every string, the same error codes, and byte for byte the same canonical strings. It needs Go 1.22 or newer and nothing outside the standard library.

```sh
go get github.com/duoquote/geotini/src/go
```

The API docs are on [pkg.go.dev](https://pkg.go.dev/github.com/duoquote/geotini/src/go). The module lives in `src/go/` of the repository, so its release tags are `src/go/v0.1.0` and so on. That's how Go finds versions of a module in a subfolder; the other languages use tags like `js-v0.1.0`.

## Usage

The import path ends in `go`, so give the import a name:

```go
import geotini "github.com/duoquote/geotini/src/go"

s, err := geotini.Encode(geotini.Point{Coordinates: geotini.Position{13.40495, 52.52001}}, geotini.Options{Precision: 5})
// "DZqSC6hPP"

g, err := geotini.Decode("TKxjLqBqz8ABYgECRc8-ULQIUA")
// geotini.Polygon{Coordinates: [][]geotini.Position{
//   {{0, 0}, {0.001, 0}, {0.001, 0.001}, {0, 0.001}, {0, 0}},
//   {{0.0002, 0.0002}, {0.0004, 0.0002}, {0.0004, 0.0004}, {0.0002, 0.0002}}}}
```

The geometry types are `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon`, `MultiPolygon` and `GeometryCollection`. A `Position` is a `[]float64` in GeoJSON order: longitude, latitude, then Z and M if you have them. `Encode` takes each type as a value or a pointer, and `Decode` returns values, so a type switch on `geotini.Polygon` works.

They marshal to GeoJSON with `encoding/json`, and each concrete type unmarshals from it. For JSON of unknown type there's `UnmarshalGeometry`, which also takes a Feature and gives its geometry:

```go
g, err := geotini.UnmarshalGeometry(data)
s, err := geotini.Encode(g, geotini.Options{Precision: 6, ZPrecision: geotini.Prec(1), Checksum: geotini.ChecksumFull})
```

For a single line in polyline order, latitude first, there are `EncodeLine` and `DecodeLine` on `[][2]float64`:

```go
s, err := geotini.EncodeLine([][2]float64{{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}, geotini.Options{Precision: 5})
// "JXO9tgHjZgAJOtsCSe-KJgFAo4"
pts, err := geotini.DecodeLine(s)
```

`DecodeLine` leaves out Z and M if the string has them. `EncodeLinePositions` and `DecodeLinePositions` keep them, as `[lat, lng, z, m]`. A line and the LineString with the same positions are the same string, whichever function wrote it.

## Options

- `Precision` is the number of decimals kept, 0 to 15. The zero value is 0, whole degrees, which is rarely what you want: 5 is about a metre, like Google's polyline format, 6 about 10 cm and 7 about a centimetre. Rounding is half away from zero. (In JavaScript a precision that's left out means 5, but a Go `int` can't be left out.)
- `ZPrecision` and `MPrecision` are the decimals for Z and M. Nil means the same as `Precision`; `geotini.Prec(1)` makes the pointer. An integer past 2^50 after rounding is refused, so a Unix time in seconds as M takes `MPrecision` 5 or less.
- `Checksum` is the check the string ends in: `ChecksumNone`, `ChecksumShort` (12 bits of a CRC-32C in 2 more characters) or `ChecksumFull` (all 32 bits in 6). With one, a damaged copy of a string is refused instead of decoding to some other geometry.
- `Favor` picks the encoder. `FavorSize` is the canonical encoder the format defines: for a geometry and its settings, one string, the same in every implementation. The default encoder picks its predictor from samples and is 3 to 9 times faster, for strings about 1% longer (on the research datasets the JavaScript package measured). `FavorSpeed` is faster again. All three decode the same way, and the other two write what the JavaScript ones do today, but that may change between releases.

A value that isn't one of these is an error wrapping `ErrInvalidOptions`, never read as a default.

## Strings from outside

The decoder takes limits, and by default a string of more than 2^24 bytes, or one that holds more than 2^20 positions, is refused with `LIMIT_EXCEEDED`. A valid string of a million characters can hold 24 million positions, so a service that decodes strings from strangers should set both to what it expects. `DecodeOptions` does that, and its methods decode with it:

```go
o := geotini.DecodeOptions{RequireChecksum: true, MaxLength: geotini.Limit(4096), MaxPositions: geotini.Limit(10000)}
g, err := o.Decode(s)
```

`MaxPositions` counts what SPEC.md section 14 says: the positions, the first one of a closed path again, and one for each path, polygon and geometry, because empty ones take memory too. A string is refused at the count that says it holds too much, before the positions are read. `MaxLength` counts a string's UTF-8 bytes, so a string with characters outside the alphabet is judged by its bytes before it's refused for them. `geotini.Limit(geotini.NoLimit)` turns a limit off.

`RequireChecksum` refuses a string without a check. A check can't protect the bits that say it's there: swap the first two characters of a checked string and you can get a valid string without one. So a program that writes its strings with a check should read them this way.

## Canonical strings

`Canonical(s)` gives the canonical string for what `s` decodes to: what `FavorSize` writes for it at the string's own precisions and kind of check. A string is canonical when `Canonical` returns it unchanged.

Those settings are the sender's, though. One Point has a canonical string at each of the 16 precisions and with each of the 3 kinds of check. Where a string stands for its geometry, like a cache key or an allow-list, fix the settings yourself with `CanonicalTo`:

```go
key, err := geotini.CanonicalTo(s, geotini.Options{Precision: 6})
```

Two strings get the same key exactly when their geometries are equal at precision 6, whatever settings and coding choices they came with. The `DecodeOptions` methods of the same names read `s` with the limits first.

## Binary values

Where bytes are stored as they are, like a `bytea` or `BLOB` column, a key in Redis or a field of a protobuf message, the same bits fit in about three quarters of the room at 8 to a byte. That's the binary form of SPEC.md section 23, and each function has a `Value` counterpart:

```go
b, err := geotini.EncodeValue(geotini.Point{Coordinates: geotini.Position{13.40495, 52.52001}}, geotini.Options{Precision: 5})
// 0d 9a 92 0b a8 4f 3c: 7 bytes, where the string DZqSC6hPP has 9 characters
g, err := geotini.DecodeValue(b)
```

- `EncodeValue`, `EncodeLineValue` and `EncodeLinePositionsValue` write a value. `AppendValue` and `AppendLineValue` append it to a slice you pass, so a loop can reuse one buffer. With `FavorSize` the value is the canonical one, the same in every implementation, and every encoder writes for a value exactly the bits it writes for the string.
- `DecodeValue`, `DecodeLineValue` and `DecodeLinePositionsValue` read one. Every byte from 0 to 255 can occur, so a value is never refused with `BAD_CHARACTER`, and no bytes at all is `TRUNCATED`. The other codes are the string's.
- `CanonicalValue` and `CanonicalValueTo` are `Canonical` and `CanonicalTo` for a value.
- `ToValue(s)` and `FromValue(b)` convert between the two forms. Nothing in a value says where its padding starts, only where its geometry ends does, so each of them decodes what it reads and refuses what the decoder refuses, with the same code. On valid input they're exact inverses.
- `DecodeOptions` has the same methods. For a value `MaxLength` counts bytes, with the same default of 2^24. `ToValue` counts the bytes of the string it reads, and nothing limits what comes out.

A check works as it does for a string, but over the bytes: `ChecksumShort` adds 2 bytes with 16 bits of the CRC, where a string keeps 12, and `ChecksumFull` adds 4. A value isn't marked as one, so whatever stores it has to know which form it holds. Where a value must not be taken for anything else, write it with a check and read it with `RequireChecksum`.

No function keeps the slice you pass, and a slice it returns is yours. Under gzip or brotli a column of values comes out about as large as a column of strings, so for JSON, URLs and compressed transfers the strings are just as good.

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

The decoder never panics on any input, and it never produces more than 24 positions per character, because every count is checked against the bits left before anything is allocated. A forged count of 134 million points in a 21-character string is refused without allocating anything, and so is every string refused in its header.

`Encode` refuses input the format can't hold with an error wrapping `ErrInvalidGeometry`: a coordinate that isn't finite or is past 2^50 after rounding, a position without 2 to 4 values, positions of different sizes in one geometry, or collections nested more than 32 deep.

## The same string everywhere

Decoding gives exactly the same float64 values as the JavaScript decoder: the integer in the string divided by 10^precision, one correctly rounded division. `FavorSize` writes the same string as every other implementation, because SPEC.md section 16.4 defines it completely in integers. Its costs are 64-bit here: on a geometry of tens of millions of points a mode's cost passes 2^32 bits, and a Go `int` is 32 bits on some platforms.

The tests check all of `vectors/`: 1,703 canonical strings, 4,416 decoded values with the integers behind them and their canonical strings, and 3,290 refused strings with their codes, 148 cases of the two with decoder options. I also compared it with both JavaScript codecs, the fast one and the reference, through Node: 100,000 random geometries and lines encoded with every encoder and setting (61,022 of them fit their settings, and both sides refused the rest), 599,898 strings decoded through `Decode` and `DecodeLine`, valid, damaged and random, with random decoder options, and 649,108 calls to `Canonical` and `CanonicalTo`. Not one string, number or error code differed, and the default and speed encoders wrote the same strings as JavaScript's every time.

Binary values are held to the same. The tests decode the value of each of the 4,416 strings of `decode.json` and convert it both ways, write the 1,703 values of `encode.json` byte for byte, and refuse the 5,980 values of `binary-invalid.json` with their codes, the geometries among them through `FromValue` and `CanonicalValue` too, and the strings of `invalid.json` through `ToValue`. The 46 values of `binary-decode.json` decode, convert and give their canonical values under their options, 6 of them at a target. Against JavaScript, one run of 20,000 random geometries (seed 4) wrote 20,000 values with every encoder, decoded 116,284 values, valid, damaged and random, made 130,408 calls to `CanonicalValue` and `CanonicalValueTo`, and converted 65,251 strings and 65,204 values. Nothing differed there either.

Rounding never uses a fused multiply-add. Go fuses `x*f + h` on arm64, ppc64le, s390x and riscv64 unless the product is converted explicitly, and 48.05 at precision 1 then rounds to 480 instead of 481. `TestNoFusedMultiplyAdd` cross-compiles the package for those targets and fails on any fused instruction.

## Speed

Against Google's polyline format as [`github.com/twpayne/go-polyline`](https://github.com/twpayne/go-polyline) writes it, on synthetic GPS tracks at precision 5, in nanoseconds per point:

| Lines | Characters per point | `DecodeLine` | go-polyline `DecodeCoords` | `DecodeFlatCoords` | `EncodeLine` | `FavorSpeed` | `FavorSize` | go-polyline `EncodeCoords` |
|---|--:|--:|--:|--:|--:|--:|--:|--:|
| 200 lines of 3 to 17 points | 2.2 / 3.1 | 25.0 | 54.9 | 18.7 | 68.1 | 34.8 | 231 | 20.7 |
| 1,000 points | 1.1 / 2.1 | 19.0 | 44.2 | 15.1 | 27.2 | 22.3 | 154 | 10.0 |
| 100,000 points | 1.6 / 3.2 | 16.7 | 88.3 | 16.0 | 25.0 | 22.0 | 224 | 13.8 |

So the strings are about half the size, decoding takes about the time of go-polyline's flat decoder, and the default encoder takes about twice as long as go-polyline's, because it picks a predictor and a Rice parameter per block of 16 points. The canonical encoder costs every predictor and every parameter exactly, and takes 150 to 230 ns a point. `DecodeLine` and `EncodeLine` allocate once per call, the result; go-polyline's `DecodeCoords` allocates once per point.

Whole geometries, with `Decode` and `Encode` at precision 6:

| Geometries | `Decode` | allocations | `Encode` | `FavorSpeed` | `FavorSize` |
|---|--:|--:|--:|--:|--:|
| 200 building footprints, one call each | 81 | 4 per call | 54 | 45 | 279 |
| a MultiPolygon of 50 buildings | 38 | 54 | 33 | 28 | 160 |
| a MultiLineString of 40 streets | 24 | 4 | 33 | 31 | 242 |
| a 1,000-point LineString | 18 | 3 | 30 | 22 | 203 |

A decoded `Position` is a slice of its own, so each point costs a slice header on top of its numbers, and a geometry needs a few allocations: the values and the positions of its paths come from shared blocks.

These are medians of 3 to 6 runs in fresh processes, pinned to one core of a Ryzen 7 5800X on Windows with `GOMAXPROCS=1`, Go 1.27.2. The machine was busy with other work while they ran, and two runs of the same binary differed by up to 5% at the median and 10 to 15% in single runs, so take the last digit loosely. Decoding takes the time it took before the format changes: 0.99 of it on lines (8 paired rounds) and 1.03 on whole geometries (6 rounds), both within that noise. `cd src/go && go test -bench .` and `cd src/go/bench && go test -bench .` run them.

Binary values decode through the same code as strings without the base64url step, so they're a little faster. Medians of 6 rounds in fresh processes on a Ryzen 5 3600 under Linux, Go 1.22.2, pinned to one core, in nanoseconds per point:

| Geometries | `Decode` | `DecodeValue` | Ratio (range) |
|---|--:|--:|--:|
| 200 Points, one call each | 213 | 194 | 0.91 (0.85 to 1.00) |
| 200 building footprints | 111 | 108 | 0.96 (0.85 to 1.05) |
| a MultiPolygon of 50 buildings | 68 | 62 | 0.95 (0.85 to 0.99) |
| a MultiLineString of 40 streets | 35 | 34 | 0.95 (0.91 to 1.09) |
| 200 lines of 3 to 17 points, `DecodeLine` | 42 | 39 | 0.94 (0.91 to 1.02) |
| a 100,000-point line, `DecodeLine` | 20.5 | 19.3 | 0.95 (0.83 to 0.99) |

Adding values cost strings nothing measurable. In the same rounds, the binary of the commit before ran twice against the new one, and every new/old median, from 0.94 to 1.03, was inside what the old binary measured against itself (0.97 to 1.08). `FavorSize` writes a value in the time it writes a string, 320 to 500 ns a point on these sets. `ToValue` and `FromValue` cost a decode and a copy: 39 ns a point on the 1,000-point line, 172 to 178 on the buildings.

## orb

`github.com/duoquote/geotini/src/go/orb` converts to and from [`github.com/paulmach/orb`](https://github.com/paulmach/orb). It's a module of its own, so the geotini module doesn't pull in orb:

```go
import geotiniorb "github.com/duoquote/geotini/src/go/orb"

s, err := geotiniorb.Encode(orb.LineString{{13.4, 52.5}, {13.41, 52.51}}, geotini.Options{Precision: 6})
g, err := geotiniorb.Decode(s) // orb.LineString
```

orb is 2D, so Z and M are left out, and the empty Point, which orb can't hold, is refused with `geotiniorb.ErrEmptyPoint`. An `orb.Ring` or `orb.Bound` encodes as a Polygon. `Decode` takes the default limits; for others, decode with `DecodeOptions` and convert the result with `geotiniorb.ToOrb`.

## Tests

```sh
cd src/go
go test ./...
GEOTINI_JS=1 go test -run TestJavaScript   # needs Node.js
go test -run '^$' -fuzz '^FuzzDecode$' -fuzztime 10m
go test -run '^$' -fuzz '^FuzzDecodeValue$' -fuzztime 10m
```

The tests read the vectors from `../../vectors/`. Besides those, they cover round trips of every type with and without Z and M, canonical strings, one string per line, the JSON mapping, the limits, forged counts and deep nesting, with and without the default limits, for strings and for binary values. `TestJavaScript` runs both JavaScript codecs from `../js/src` through Node and compares every string, value, number and code. There are five fuzz targets seeded from the vectors: `FuzzDecode` checks canonical strings, re-encodes what it decodes with every encoder and converts it to a value and back, `FuzzDecodeOptions` checks that a limit refuses exactly what it should, `FuzzDecodeValue` does all of that for any bytes read as a value, and `FuzzEncode` and `FuzzEncodeLine` check that whatever they encode decodes to the rounded input. `bench/` is a separate module with the comparison against go-polyline.

## License

MIT, see [LICENSE](../../LICENSE).
