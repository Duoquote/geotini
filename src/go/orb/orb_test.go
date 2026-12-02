package geotiniorb

import (
	"errors"
	"reflect"
	"testing"

	geotini "github.com/duoquote/geotini/src/go"
	"github.com/paulmach/orb"
)

func TestRoundTrip(t *testing.T) {
	ring := orb.Ring{{0, 0}, {0.001, 0}, {0.001, 0.001}, {0, 0.001}, {0, 0}}
	hole := orb.Ring{{0.0002, 0.0002}, {0.0004, 0.0002}, {0.0004, 0.0004}, {0.0002, 0.0002}}
	cases := []orb.Geometry{
		orb.Point{13.40495, 52.52001},
		orb.MultiPoint{{1, 2}, {3, 4}},
		orb.LineString{{-120.2, 38.5}, {-120.95, 40.7}, {-126.453, 43.252}},
		orb.MultiLineString{{{0, 0}}, {{0.00001, -0.00002}}},
		orb.Polygon{ring, hole},
		orb.MultiPolygon{{ring}, {hole}},
		orb.Collection{orb.Point{1, 2}, orb.LineString{{1, 2}, {3, 4}}, orb.Collection{}},
		orb.LineString{},
		orb.Polygon{},
	}
	for _, g := range cases {
		s, err := Encode(g, geotini.Options{Precision: 5})
		if err != nil {
			t.Fatalf("%T: %v", g, err)
		}
		gg, _ := FromOrb(g)
		if want, _ := geotini.Encode(gg, geotini.Options{Precision: 5}); s != want {
			t.Errorf("%T: %q, geotini.Encode writes %q", g, s, want)
		}
		back, err := Decode(s)
		if err != nil {
			t.Fatalf("%T %q: %v", g, s, err)
		}
		if !reflect.DeepEqual(back, g) {
			t.Errorf("%T: got %v, want %v", g, back, g)
		}
	}
}

func TestRingAndBound(t *testing.T) {
	r := orb.Ring{{0, 0}, {1, 0}, {1, 1}, {0, 0}}
	g, err := FromOrb(r)
	if err != nil || len(g.(geotini.Polygon).Coordinates) != 1 {
		t.Fatalf("ring: %v %v", g, err)
	}
	b := orb.Bound{Min: orb.Point{0, 0}, Max: orb.Point{2, 1}}
	s, err := Encode(b, geotini.Options{Precision: 5})
	if err != nil {
		t.Fatal(err)
	}
	back, err := Decode(s)
	if err != nil || !reflect.DeepEqual(back, b.ToPolygon()) {
		t.Fatalf("bound: %v %v", back, err)
	}
}

func TestLines(t *testing.T) {
	ls := orb.LineString{{-120.2, 38.5}, {-120.95, 40.7}, {-126.453, 43.252}}
	s, err := EncodeLineString(ls, geotini.Options{Precision: 5})
	if err != nil || s != "JXO9tgHjZgAJOtsCSe-KJgFAo4" {
		t.Fatalf("%q %v", s, err)
	}
	back, err := DecodeLineString(s)
	if err != nil || !reflect.DeepEqual(back, ls) {
		t.Fatalf("%v %v", back, err)
	}
	if _, err := DecodeLineString("DZqSC6hPP"); !errors.Is(err, geotini.ErrWrongType) {
		t.Errorf("a Point: %v", err)
	}
}

func TestLimits(t *testing.T) {
	if _, err := Decode("A"); !errors.Is(err, ErrEmptyPoint) {
		t.Errorf("empty Point: %v", err)
	}
	// Z is dropped.
	s, _ := geotini.Encode(geotini.Point{Coordinates: geotini.Position{1, 2, 3}}, geotini.Options{Precision: 5})
	if g, err := Decode(s); err != nil || g != (orb.Point{1, 2}) {
		t.Errorf("Z: %v %v", g, err)
	}
	if _, err := FromOrb(nil); !errors.Is(err, geotini.ErrInvalidGeometry) {
		t.Errorf("nil: %v", err)
	}
	if _, err := ToOrb(&geotini.LineString{Coordinates: []geotini.Position{{1, 2}}}); err != nil {
		t.Errorf("pointer: %v", err)
	}
}
