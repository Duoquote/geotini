package geotini_test

import (
	"encoding/json"
	"errors"
	"fmt"

	geotini "github.com/duoquote/geotini/src/go"
)

func ExampleEncode() {
	p := geotini.Point{Coordinates: geotini.Position{13.40495, 52.52001}}
	s, err := geotini.Encode(p, geotini.Options{Precision: 5})
	if err != nil {
		panic(err)
	}
	fmt.Println(s)
	// Output: DZqSC6hPP
}

func ExampleEncode_zAndChecksum() {
	// [lng, lat, elevation], elevation kept to 0.1 m, with a CRC-32C.
	track := geotini.LineString{Coordinates: []geotini.Position{
		{13.4049, 52.5200, 34.5},
		{13.4051, 52.5203, 35.1},
		{13.4056, 52.5207, 35.8},
	}}
	s, err := geotini.Encode(track, geotini.Options{Precision: 6, ZPrecision: geotini.Prec(1), Checksum: geotini.ChecksumFull})
	if err != nil {
		panic(err)
	}
	g, err := geotini.Decode(s)
	if err != nil {
		panic(err)
	}
	fmt.Println(g.(geotini.LineString).Coordinates)
	// Output: [[13.4049 52.52 34.5] [13.4051 52.5203 35.1] [13.4056 52.5207 35.8]]
}

func ExampleDecode() {
	g, err := geotini.Decode("TKxjLqBqz8ABYgECRc8-ULQIUA")
	if err != nil {
		panic(err)
	}
	j, _ := json.Marshal(g)
	fmt.Println(string(j))
	// Output: {"type":"Polygon","coordinates":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}
}

func ExampleDecode_error() {
	_, err := geotini.Decode("DZqSC6hP") // the Point above, cut short
	var gerr geotini.Error
	if errors.As(err, &gerr) {
		fmt.Println(gerr.Code)
	}
	fmt.Println(errors.Is(err, geotini.ErrTruncated))
	// Output:
	// TRUNCATED
	// true
}

func ExampleEncodeLine() {
	line := [][2]float64{{38.5, -120.2}, {40.7, -120.95}, {43.252, -126.453}}
	s, err := geotini.EncodeLine(line, geotini.Options{Precision: 5})
	if err != nil {
		panic(err)
	}
	fmt.Println(s)
	// Output: JXO9tgHjZgAJOtsCSe-KJgFAo4
}

func ExampleDecodeLine() {
	line, err := geotini.DecodeLine("JXO9tgHjZgAJOtsCSe-KJgFAo4")
	if err != nil {
		panic(err)
	}
	fmt.Println(line)
	// Output: [[38.5 -120.2] [40.7 -120.95] [43.252 -126.453]]
}

func ExampleUnmarshalGeometry() {
	g, err := geotini.UnmarshalGeometry([]byte(`{"type":"MultiPoint","coordinates":[[1,2],[3,4]]}`))
	if err != nil {
		panic(err)
	}
	s, _ := geotini.Encode(g, geotini.Options{Precision: 5})
	fmt.Printf("%s %s\n", g.GeoJSONType(), s)
	// Output: MultiPoint gUzHfA1yYgAJLDUBDUA
}

func ExampleDecodeOptions() {
	// A program that writes its strings with a check reads them requiring
	// one, and bounds what a string from outside may hold.
	o := geotini.DecodeOptions{RequireChecksum: true, MaxPositions: geotini.Limit(10000)}
	_, err := o.Decode("HAZGCClk6a") // the Point below without its check
	fmt.Println(err)
	g, err := o.Decode("4MDgMjBBSydNArK")
	fmt.Println(g, err)
	// Output:
	// geotini: CHECKSUM: the check does not match, or a required check is missing
	// {[13.404954 52.520008]} <nil>
}

func ExampleCanonical() {
	// The default encoder's string for SPEC.md's polygon with a hole, and
	// the canonical one.
	s, err := geotini.Canonical("TKxjLqBqz8AWAhCAYVzz5RyEHA")
	if err != nil {
		panic(err)
	}
	fmt.Println(s)
	// Output: TKxjLqBqz8ABYgECRc8-ULQIUA
}

func ExampleCanonicalTo() {
	// One Point, written by two programs at different settings.
	p := geotini.Point{Coordinates: geotini.Position{13.4, 52.5}}
	a, _ := geotini.Encode(p, geotini.Options{Precision: 5})
	b, _ := geotini.Encode(p, geotini.Options{Precision: 7, Checksum: geotini.ChecksumShort})
	fmt.Println(a, b)
	// A key at the settings this program fixes is the same for both.
	key := geotini.Options{Precision: 6}
	ka, _ := geotini.CanonicalTo(a, key)
	kb, _ := geotini.CanonicalTo(b, key)
	fmt.Println(ka, kb)
	// Output:
	// DZpTg6hHg 4ODT97HAG-UdAAkN
	// HAX34CljtA HAX34CljtA
}
