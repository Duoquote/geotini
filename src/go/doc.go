// Package geotini encodes GeoJSON geometries as short, URL-safe strings and
// decodes them back exactly.
//
// A geotini string holds a whole geometry: a Point, MultiPoint, LineString,
// MultiLineString, Polygon with holes, MultiPolygon or GeometryCollection,
// each with optional Z and M values. It uses only the 64 characters of
// unpadded base64url, so it fits in a URL without escaping. The format is
// described in SPEC.md at https://github.com/duoquote/geotini, and this
// package passes every conformance vector there.
//
// # Encoding and decoding
//
// Encode takes a Geometry and Options; Decode gives the Geometry back:
//
//	s, err := geotini.Encode(geotini.Point{Coordinates: geotini.Position{13.40495, 52.52001}}, geotini.Options{Precision: 5})
//	// s == "DZqSC6hPP"
//	g, err := geotini.Decode(s)
//	// g == geotini.Point{Coordinates: geotini.Position{13.40495, 52.52001}}
//
// Positions are in GeoJSON order: longitude, latitude, then Z and M. The
// geometry types marshal to and from GeoJSON with encoding/json, and
// UnmarshalGeometry reads a GeoJSON object of any type.
//
// For a single line in polyline order, latitude first, there are EncodeLine
// and DecodeLine, on [][2]float64. EncodeLinePositions and
// DecodeLinePositions do the same with Z and M.
//
// # Precision and exactness
//
// Options.Precision is the number of decimals kept, 0 to 15: 5 is about a
// metre, like Google's polyline format, 6 about 10 cm and 7 about a
// centimetre. Rounding is half away from zero. A decoded number is the
// integer in the string divided by 10^precision, one correctly rounded
// float64 division, so the values are bit for bit what the JavaScript
// implementation returns, and what Google's polyline algorithm gives at the
// same precision.
//
// Encoding is deterministic: for the same input and Options, Encode writes
// the same string as the JavaScript implementation, byte for byte, for each
// of the three encoders that Options.Favor picks.
//
// # Errors
//
// Decoding is strict. A string that breaks a rule of the format is refused
// with an Error whose Code is one of the stable codes of the specification,
// such as CodeTruncated or CodeChecksum; errors.Is works with ErrTruncated
// and the other Err variables. A decoder never panics, and never produces
// more than 24 points per character of input, so a forged string can't make
// it allocate much. Options.Checksum adds a CRC-32C, so a damaged copy of a
// string is refused instead of decoding to some other geometry.
//
// Encoding refuses input the format can't hold, such as a coordinate that
// isn't finite or is past 2^50 after rounding, with an error wrapping
// ErrInvalidGeometry.
package geotini
