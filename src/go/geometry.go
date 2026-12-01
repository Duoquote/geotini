package geotini

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strconv"
)

// Position is one GeoJSON position: longitude, latitude, then optionally Z
// and M, so 2 to 4 numbers. The line functions (EncodeLinePositions,
// DecodeLinePositions) use latitude first instead.
type Position []float64

// Geometry is one of the seven GeoJSON geometry types: Point, MultiPoint,
// LineString, MultiLineString, Polygon, MultiPolygon or GeometryCollection.
// Encode accepts each as a value or a pointer; Decode returns values.
type Geometry interface {
	// GeoJSONType returns the GeoJSON "type" member, such as "Polygon".
	GeoJSONType() string
	geometry()
}

// Point is a GeoJSON Point. An empty Coordinates is the empty Point,
// written "coordinates": [].
type Point struct {
	Coordinates Position
}

// MultiPoint is a GeoJSON MultiPoint.
type MultiPoint struct {
	Coordinates []Position
}

// LineString is a GeoJSON LineString.
type LineString struct {
	Coordinates []Position
}

// MultiLineString is a GeoJSON MultiLineString.
type MultiLineString struct {
	Coordinates [][]Position
}

// Polygon is a GeoJSON Polygon: an outer ring, then any holes. Geotini keeps
// each ring's winding order as it is.
type Polygon struct {
	Coordinates [][]Position
}

// MultiPolygon is a GeoJSON MultiPolygon.
type MultiPolygon struct {
	Coordinates [][][]Position
}

// GeometryCollection is a GeoJSON GeometryCollection. Collections can nest
// up to 32 deep.
type GeometryCollection struct {
	Geometries []Geometry
}

// GeoJSONType returns "Point".
func (Point) GeoJSONType() string { return "Point" }

// GeoJSONType returns "MultiPoint".
func (MultiPoint) GeoJSONType() string { return "MultiPoint" }

// GeoJSONType returns "LineString".
func (LineString) GeoJSONType() string { return "LineString" }

// GeoJSONType returns "MultiLineString".
func (MultiLineString) GeoJSONType() string { return "MultiLineString" }

// GeoJSONType returns "Polygon".
func (Polygon) GeoJSONType() string { return "Polygon" }

// GeoJSONType returns "MultiPolygon".
func (MultiPolygon) GeoJSONType() string { return "MultiPolygon" }

// GeoJSONType returns "GeometryCollection".
func (GeometryCollection) GeoJSONType() string { return "GeometryCollection" }

func (Point) geometry()              {}
func (MultiPoint) geometry()         {}
func (LineString) geometry()         {}
func (MultiLineString) geometry()    {}
func (Polygon) geometry()            {}
func (MultiPolygon) geometry()       {}
func (GeometryCollection) geometry() {}

// ---------------------------------------------------------------- JSON output

// appendFloat writes f the way encoding/json does.
func appendFloat(b []byte, f float64) ([]byte, error) {
	if math.IsInf(f, 0) || math.IsNaN(f) {
		return b, fmt.Errorf("geotini: unsupported value %v in GeoJSON", f)
	}
	abs := math.Abs(f)
	format := byte('f')
	if abs != 0 && (abs < 1e-6 || abs >= 1e21) {
		format = 'e'
	}
	b = strconv.AppendFloat(b, f, format, -1, 64)
	if format == 'e' {
		// Clean up e-09 to e-9, as encoding/json does.
		n := len(b)
		if n >= 4 && b[n-4] == 'e' && b[n-3] == '-' && b[n-2] == '0' {
			b[n-2] = b[n-1]
			b = b[:n-1]
		}
	}
	return b, nil
}

func appendPosition(b []byte, p Position) ([]byte, error) {
	b = append(b, '[')
	var err error
	for i, v := range p {
		if i > 0 {
			b = append(b, ',')
		}
		if b, err = appendFloat(b, v); err != nil {
			return b, err
		}
	}
	return append(b, ']'), nil
}

func appendPath(b []byte, ps []Position) ([]byte, error) {
	b = append(b, '[')
	var err error
	for i, p := range ps {
		if i > 0 {
			b = append(b, ',')
		}
		if b, err = appendPosition(b, p); err != nil {
			return b, err
		}
	}
	return append(b, ']'), nil
}

func appendPaths(b []byte, pss [][]Position) ([]byte, error) {
	b = append(b, '[')
	var err error
	for i, ps := range pss {
		if i > 0 {
			b = append(b, ',')
		}
		if b, err = appendPath(b, ps); err != nil {
			return b, err
		}
	}
	return append(b, ']'), nil
}

func appendGeoJSON(b []byte, g Geometry) ([]byte, error) {
	var err error
	switch g := g.(type) {
	case Point:
		b = append(b, `{"type":"Point","coordinates":`...)
		b, err = appendPosition(b, g.Coordinates)
	case *Point:
		return appendGeoJSON(b, *g)
	case MultiPoint:
		b = append(b, `{"type":"MultiPoint","coordinates":`...)
		b, err = appendPath(b, g.Coordinates)
	case *MultiPoint:
		return appendGeoJSON(b, *g)
	case LineString:
		b = append(b, `{"type":"LineString","coordinates":`...)
		b, err = appendPath(b, g.Coordinates)
	case *LineString:
		return appendGeoJSON(b, *g)
	case MultiLineString:
		b = append(b, `{"type":"MultiLineString","coordinates":`...)
		b, err = appendPaths(b, g.Coordinates)
	case *MultiLineString:
		return appendGeoJSON(b, *g)
	case Polygon:
		b = append(b, `{"type":"Polygon","coordinates":`...)
		b, err = appendPaths(b, g.Coordinates)
	case *Polygon:
		return appendGeoJSON(b, *g)
	case MultiPolygon:
		b = append(b, `{"type":"MultiPolygon","coordinates":[`...)
		for i, poly := range g.Coordinates {
			if i > 0 {
				b = append(b, ',')
			}
			if b, err = appendPaths(b, poly); err != nil {
				return b, err
			}
		}
		b = append(b, ']')
	case *MultiPolygon:
		return appendGeoJSON(b, *g)
	case GeometryCollection:
		b = append(b, `{"type":"GeometryCollection","geometries":[`...)
		for i, m := range g.Geometries {
			if i > 0 {
				b = append(b, ',')
			}
			if b, err = appendGeoJSON(b, m); err != nil {
				return b, err
			}
		}
		b = append(b, ']')
	case *GeometryCollection:
		return appendGeoJSON(b, *g)
	default:
		return b, fmt.Errorf("geotini: cannot write %T as GeoJSON", g)
	}
	if err != nil {
		return b, err
	}
	return append(b, '}'), nil
}

// MarshalJSON writes the Point as a GeoJSON geometry object.
func (g Point) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// MarshalJSON writes the MultiPoint as a GeoJSON geometry object.
func (g MultiPoint) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// MarshalJSON writes the LineString as a GeoJSON geometry object.
func (g LineString) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// MarshalJSON writes the MultiLineString as a GeoJSON geometry object.
func (g MultiLineString) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// MarshalJSON writes the Polygon as a GeoJSON geometry object.
func (g Polygon) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// MarshalJSON writes the MultiPolygon as a GeoJSON geometry object.
func (g MultiPolygon) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// MarshalJSON writes the GeometryCollection as a GeoJSON geometry object.
func (g GeometryCollection) MarshalJSON() ([]byte, error) { return appendGeoJSON(nil, g) }

// ---------------------------------------------------------------- JSON input

type rawGeometry struct {
	Type        string            `json:"type"`
	Coordinates json.RawMessage   `json:"coordinates"`
	Geometries  []json.RawMessage `json:"geometries"`
	Geometry    json.RawMessage   `json:"geometry"`
}

// UnmarshalGeometry parses a GeoJSON geometry object into the matching
// Geometry type. A GeoJSON Feature gives its geometry, like the JavaScript
// encoder does with one.
func UnmarshalGeometry(data []byte) (Geometry, error) {
	return unmarshalGeometry(data, 0)
}

func unmarshalGeometry(data []byte, depth int) (Geometry, error) {
	var raw rawGeometry
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, err
	}
	return raw.geometry(depth)
}

// errJSONDepth stops runaway recursion on hostile JSON input. The format
// itself allows 32 levels; this is far past that.
var errJSONDepth = errors.New("geotini: GeoJSON nested too deep")

func (raw *rawGeometry) geometry(depth int) (Geometry, error) {
	if depth > 1000 {
		return nil, errJSONDepth
	}
	coords := func(v any) error {
		if len(raw.Coordinates) == 0 || bytes.Equal(raw.Coordinates, []byte("null")) {
			return fmt.Errorf("geotini: %s without coordinates", raw.Type)
		}
		return json.Unmarshal(raw.Coordinates, v)
	}
	switch raw.Type {
	case "Point":
		var g Point
		err := coords(&g.Coordinates)
		if g.Coordinates == nil {
			g.Coordinates = Position{}
		}
		return g, err
	case "MultiPoint":
		var g MultiPoint
		err := coords(&g.Coordinates)
		if g.Coordinates == nil {
			g.Coordinates = []Position{}
		}
		return g, err
	case "LineString":
		var g LineString
		err := coords(&g.Coordinates)
		if g.Coordinates == nil {
			g.Coordinates = []Position{}
		}
		return g, err
	case "MultiLineString":
		var g MultiLineString
		err := coords(&g.Coordinates)
		if g.Coordinates == nil {
			g.Coordinates = [][]Position{}
		}
		return g, err
	case "Polygon":
		var g Polygon
		err := coords(&g.Coordinates)
		if g.Coordinates == nil {
			g.Coordinates = [][]Position{}
		}
		return g, err
	case "MultiPolygon":
		var g MultiPolygon
		err := coords(&g.Coordinates)
		if g.Coordinates == nil {
			g.Coordinates = [][][]Position{}
		}
		return g, err
	case "GeometryCollection":
		g := GeometryCollection{Geometries: make([]Geometry, 0, len(raw.Geometries))}
		for _, m := range raw.Geometries {
			member, err := unmarshalGeometry(m, depth+1)
			if err != nil {
				return nil, err
			}
			g.Geometries = append(g.Geometries, member)
		}
		return g, nil
	case "Feature":
		if len(raw.Geometry) == 0 || bytes.Equal(raw.Geometry, []byte("null")) {
			return nil, errors.New("geotini: Feature without a geometry")
		}
		return unmarshalGeometry(raw.Geometry, depth+1)
	}
	return nil, fmt.Errorf("geotini: unknown GeoJSON type %q", raw.Type)
}

func unmarshalInto[T Geometry](data []byte, dst *T) error {
	g, err := UnmarshalGeometry(data)
	if err != nil {
		return err
	}
	v, ok := g.(T)
	if !ok {
		var zero T
		return fmt.Errorf("geotini: GeoJSON type %s, expected %s", g.GeoJSONType(), zero.GeoJSONType())
	}
	*dst = v
	return nil
}

// UnmarshalJSON reads a GeoJSON Point.
func (g *Point) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }

// UnmarshalJSON reads a GeoJSON MultiPoint.
func (g *MultiPoint) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }

// UnmarshalJSON reads a GeoJSON LineString.
func (g *LineString) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }

// UnmarshalJSON reads a GeoJSON MultiLineString.
func (g *MultiLineString) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }

// UnmarshalJSON reads a GeoJSON Polygon.
func (g *Polygon) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }

// UnmarshalJSON reads a GeoJSON MultiPolygon.
func (g *MultiPolygon) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }

// UnmarshalJSON reads a GeoJSON GeometryCollection.
func (g *GeometryCollection) UnmarshalJSON(data []byte) error { return unmarshalInto(data, g) }
