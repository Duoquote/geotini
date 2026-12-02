// Package geotiniorb converts between geotini and the geometry types of
// github.com/paulmach/orb. It's a module of its own, so the geotini module
// keeps no dependencies.
//
//	import geotiniorb "github.com/duoquote/geotini/src/go/orb"
//
//	s, err := geotiniorb.Encode(orb.LineString{{13.4, 52.5}, {13.41, 52.51}}, geotini.Options{Precision: 6})
//	g, err := geotiniorb.Decode(s) // orb.LineString
//
// orb is two-dimensional: ToOrb and Decode leave out Z and M, and refuse the
// empty Point, which orb can't hold. orb.Ring and orb.Bound become Polygons.
package geotiniorb

import (
	"errors"
	"fmt"

	geotini "github.com/duoquote/geotini/src/go"
	"github.com/paulmach/orb"
)

// ErrEmptyPoint is what ToOrb and Decode return for an empty Point, which
// has no orb equivalent.
var ErrEmptyPoint = errors.New("geotiniorb: orb has no empty Point")

func pos(p orb.Point) geotini.Position { return geotini.Position{p[0], p[1]} }

func path(ps []orb.Point) []geotini.Position {
	out := make([]geotini.Position, len(ps))
	flat := make([]float64, 2*len(ps))
	for i, p := range ps {
		flat[2*i], flat[2*i+1] = p[0], p[1]
		out[i] = flat[2*i : 2*i+2 : 2*i+2]
	}
	return out
}

func rings(p orb.Polygon) [][]geotini.Position {
	out := make([][]geotini.Position, len(p))
	for i, r := range p {
		out[i] = path(r)
	}
	return out
}

// FromOrb converts an orb geometry to a geotini one.
func FromOrb(g orb.Geometry) (geotini.Geometry, error) {
	switch g := g.(type) {
	case orb.Point:
		return geotini.Point{Coordinates: pos(g)}, nil
	case orb.MultiPoint:
		return geotini.MultiPoint{Coordinates: path(g)}, nil
	case orb.LineString:
		return geotini.LineString{Coordinates: path(g)}, nil
	case orb.MultiLineString:
		out := make([][]geotini.Position, len(g))
		for i, l := range g {
			out[i] = path(l)
		}
		return geotini.MultiLineString{Coordinates: out}, nil
	case orb.Ring:
		return geotini.Polygon{Coordinates: [][]geotini.Position{path(g)}}, nil
	case orb.Polygon:
		return geotini.Polygon{Coordinates: rings(g)}, nil
	case orb.MultiPolygon:
		out := make([][][]geotini.Position, len(g))
		for i, p := range g {
			out[i] = rings(p)
		}
		return geotini.MultiPolygon{Coordinates: out}, nil
	case orb.Bound:
		return geotini.Polygon{Coordinates: rings(g.ToPolygon())}, nil
	case orb.Collection:
		out := make([]geotini.Geometry, len(g))
		for i, m := range g {
			c, err := FromOrb(m)
			if err != nil {
				return nil, err
			}
			out[i] = c
		}
		return geotini.GeometryCollection{Geometries: out}, nil
	case nil:
		return nil, fmt.Errorf("%w: nil orb geometry", geotini.ErrInvalidGeometry)
	}
	return nil, fmt.Errorf("%w: unsupported orb type %T", geotini.ErrInvalidGeometry, g)
}

func toPoint(p geotini.Position) (orb.Point, error) {
	if len(p) < 2 {
		return orb.Point{}, fmt.Errorf("%w: a position needs at least 2 values", geotini.ErrInvalidGeometry)
	}
	return orb.Point{p[0], p[1]}, nil
}

func toPoints(ps []geotini.Position) ([]orb.Point, error) {
	out := make([]orb.Point, len(ps))
	for i, p := range ps {
		q, err := toPoint(p)
		if err != nil {
			return nil, err
		}
		out[i] = q
	}
	return out, nil
}

func toPolygon(rs [][]geotini.Position) (orb.Polygon, error) {
	out := make(orb.Polygon, len(rs))
	for i, r := range rs {
		ps, err := toPoints(r)
		if err != nil {
			return nil, err
		}
		out[i] = orb.Ring(ps)
	}
	return out, nil
}

// ToOrb converts a geotini geometry to an orb one, leaving out Z and M.
func ToOrb(g geotini.Geometry) (orb.Geometry, error) {
	switch g := g.(type) {
	case geotini.Point:
		if len(g.Coordinates) == 0 {
			return nil, ErrEmptyPoint
		}
		return toPoint(g.Coordinates)
	case geotini.MultiPoint:
		ps, err := toPoints(g.Coordinates)
		return orb.MultiPoint(ps), err
	case geotini.LineString:
		ps, err := toPoints(g.Coordinates)
		return orb.LineString(ps), err
	case geotini.MultiLineString:
		out := make(orb.MultiLineString, len(g.Coordinates))
		for i, l := range g.Coordinates {
			ps, err := toPoints(l)
			if err != nil {
				return nil, err
			}
			out[i] = ps
		}
		return out, nil
	case geotini.Polygon:
		return toPolygon(g.Coordinates)
	case geotini.MultiPolygon:
		out := make(orb.MultiPolygon, len(g.Coordinates))
		for i, p := range g.Coordinates {
			poly, err := toPolygon(p)
			if err != nil {
				return nil, err
			}
			out[i] = poly
		}
		return out, nil
	case geotini.GeometryCollection:
		out := make(orb.Collection, len(g.Geometries))
		for i, m := range g.Geometries {
			c, err := ToOrb(m)
			if err != nil {
				return nil, err
			}
			out[i] = c
		}
		return out, nil
	case *geotini.Point, *geotini.MultiPoint, *geotini.LineString, *geotini.MultiLineString,
		*geotini.Polygon, *geotini.MultiPolygon, *geotini.GeometryCollection:
		return ToOrb(deref(g))
	case nil:
		return nil, fmt.Errorf("%w: nil geometry", geotini.ErrInvalidGeometry)
	}
	return nil, fmt.Errorf("%w: unsupported type %T", geotini.ErrInvalidGeometry, g)
}

func deref(g geotini.Geometry) geotini.Geometry {
	switch g := g.(type) {
	case *geotini.Point:
		if g != nil {
			return *g
		}
	case *geotini.MultiPoint:
		if g != nil {
			return *g
		}
	case *geotini.LineString:
		if g != nil {
			return *g
		}
	case *geotini.MultiLineString:
		if g != nil {
			return *g
		}
	case *geotini.Polygon:
		if g != nil {
			return *g
		}
	case *geotini.MultiPolygon:
		if g != nil {
			return *g
		}
	case *geotini.GeometryCollection:
		if g != nil {
			return *g
		}
	}
	return nil
}

// Encode writes an orb geometry as a geotini string, the same string
// geotini.Encode writes for the equivalent geometry.
func Encode(g orb.Geometry, opts geotini.Options) (string, error) {
	gg, err := FromOrb(g)
	if err != nil {
		return "", err
	}
	return geotini.Encode(gg, opts)
}

// Decode reads a geotini string into an orb geometry, leaving out Z and M.
func Decode(s string) (orb.Geometry, error) {
	g, err := geotini.Decode(s)
	if err != nil {
		return nil, err
	}
	return ToOrb(g)
}

// EncodeLineString writes an orb.LineString with geotini.EncodeLine, which
// takes latitude first, so the string is what geotini.EncodeLine writes for
// the same points.
func EncodeLineString(ls orb.LineString, opts geotini.Options) (string, error) {
	pts := make([][2]float64, len(ls))
	for i, p := range ls {
		pts[i] = [2]float64{p[1], p[0]}
	}
	return geotini.EncodeLine(pts, opts)
}

// DecodeLineString reads a LineString string into an orb.LineString. Other
// geometry types are refused with geotini.ErrWrongType.
func DecodeLineString(s string) (orb.LineString, error) {
	pts, err := geotini.DecodeLine(s)
	if err != nil {
		return nil, err
	}
	ls := make(orb.LineString, len(pts))
	for i, p := range pts {
		ls[i] = orb.Point{p[1], p[0]}
	}
	return ls, nil
}
