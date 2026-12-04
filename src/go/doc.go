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
// DecodeLinePositions do the same with Z and M. A line and the LineString
// with the same positions are the same string.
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
// # Canonical strings
//
// FavorSize is the canonical encoder the format defines: for a geometry and
// its settings (precisions and kind of check) it writes one string, the same
// in every implementation. Canonical gives that string for any valid string,
// at the string's own settings, and CanonicalTo at settings the caller
// fixes, which is what a cache key or an allow-list needs. The default
// encoder and FavorSpeed write valid strings faster, and what they write may
// change between releases.
//
// # Binary values
//
// Where bytes are stored as they are, a []byte column or a key in a
// key-value store, the same bits take about three quarters of the room at
// 8 to a byte. That's the binary form of SPEC.md section 23, and each
// function has a counterpart for it: EncodeBytes and AppendBytes,
// DecodeBytes, EncodeLineBytes and DecodeLineBytes, CanonicalBytes and
// CanonicalBytesTo. ToBytes and FromBytes convert between the two forms.
// A value isn't marked as one, so whatever stores it has to know which
// form it holds; where a value must not be taken for anything else, write
// it with a check and require one when reading it.
//
// # Errors and limits
//
// Decoding is strict. A string that breaks a rule of the format is refused
// with an Error whose Code is one of the stable codes of the specification,
// such as CodeTruncated or CodeChecksum; errors.Is works with ErrTruncated
// and the other Err variables. A decoder never panics, and never produces
// more than 24 positions per character of input.
//
// A decoder also takes limits: by default a string of more than 2^24
// characters, or one that holds more than 2^20 positions, is refused with
// LIMIT_EXCEEDED. DecodeOptions sets other limits, and can require a check:
// Options.Checksum writes a CRC-32C, so that a damaged copy of a string is
// refused instead of decoding to some other geometry, and a reader that
// expects one should set DecodeOptions.RequireChecksum.
//
// Encoding refuses input the format can't hold, such as a coordinate that
// isn't finite or is past 2^50 after rounding, with an error wrapping
// ErrInvalidGeometry, and an option that isn't one of its values with
// ErrInvalidOptions.
package geotini
