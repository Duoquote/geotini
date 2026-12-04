package geotini

// The binary form (SPEC.md section 23): the bits of a string, 8 to a byte
// where a string has 6 to a character, so a value takes about three
// quarters of the room. Where bytes are stored as they are, a []byte column
// or a key in a key-value store, it's the smaller of the two. A value isn't
// marked as one: whatever stores it has to know which form it holds.
//
// Every function here reads or writes values the way its string
// counterpart reads or writes strings, with the same options, and refuses
// with the same codes. No function keeps the caller's slice, and a value
// returned is the caller's to keep.

// encodeValue runs an encoder that writes a binary value, and appends the
// value to dst.
func encodeValue(dst []byte, run func(e *encoder) (string, error)) ([]byte, error) {
	e := getEncoder()
	e.bin = true
	_, err := run(e)
	if err == nil {
		dst = append(dst, e.text...)
	}
	e.bin = false
	putEncoder(e)
	return dst, err
}

// EncodeValue writes a geometry as a binary value: the bits Encode writes
// for its string, 8 to a byte, the last byte filled with zero bits, then
// the value's check when opts.Checksum asks for one (2 bytes for
// ChecksumShort, 4 for ChecksumFull). With FavorSize the value is the
// canonical one, the same in every implementation. It refuses what Encode
// refuses, with the same errors.
func EncodeValue(g Geometry, opts Options) ([]byte, error) {
	b, err := AppendValue(nil, g, opts)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// AppendValue is EncodeValue appending the value to dst, and returns the
// extended slice. On an error dst is returned as it was.
func AppendValue(dst []byte, g Geometry, opts Options) ([]byte, error) {
	return encodeValue(dst, func(e *encoder) (string, error) { return e.encode(g, opts) })
}

// EncodeLineValue is EncodeLine as a binary value: the value EncodeValue
// writes for the LineString of those positions.
func EncodeLineValue(points [][2]float64, opts Options) ([]byte, error) {
	b, err := AppendLineValue(nil, points, opts)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// AppendLineValue is EncodeLineValue appending the value to dst.
func AppendLineValue(dst []byte, points [][2]float64, opts Options) ([]byte, error) {
	return encodeValue(dst, func(e *encoder) (string, error) { return e.encodeLine(points, opts) })
}

// EncodeLinePositionsValue is EncodeLinePositions as a binary value.
func EncodeLinePositionsValue(points []Position, opts Options) ([]byte, error) {
	b, err := encodeValue(nil, func(e *encoder) (string, error) { return e.encodeLinePositions(points, opts) })
	if err != nil {
		return nil, err
	}
	return b, nil
}

// DecodeValue decodes a binary value into a geometry: the geometry Decode
// gives for the value's string, double for double. Every byte from 0 to
// 255 can occur, so a value is never refused with BAD_CHARACTER; no bytes
// at all is TRUNCATED. It takes the default limits, with the length
// counted in bytes; DecodeOptions sets others.
func DecodeValue(b []byte) (Geometry, error) {
	return decodeGeometry("", b, true, defaultLimits)
}

// DecodeValue is the package's DecodeValue with these options. MaxLength
// counts bytes.
func (o DecodeOptions) DecodeValue(b []byte) (Geometry, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeGeometry("", b, true, l)
}

// DecodeLineValue is DecodeLine for a binary value: [lat, lng] points of a
// LineString, and WRONG_TYPE for any other type.
func DecodeLineValue(b []byte) ([][2]float64, error) {
	return decodeLine("", b, true, defaultLimits)
}

// DecodeLineValue is the package's DecodeLineValue with these options.
func (o DecodeOptions) DecodeLineValue(b []byte) ([][2]float64, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeLine("", b, true, l)
}

// DecodeLinePositionsValue is DecodeLinePositions for a binary value.
func DecodeLinePositionsValue(b []byte) ([]Position, error) {
	return decodeLinePositions("", b, true, defaultLimits)
}

// DecodeLinePositionsValue is the package's DecodeLinePositionsValue with
// these options.
func (o DecodeOptions) DecodeLinePositionsValue(b []byte) ([]Position, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeLinePositions("", b, true, l)
}

// CanonicalValue is Canonical for a binary value: the canonical value for
// what b decodes to, at its own precisions and with its own kind of check.
// It's the value of the canonical string of b's string.
func CanonicalValue(b []byte) ([]byte, error) {
	return canonicalValue(b, defaultLimits, nil)
}

// CanonicalValueTo is CanonicalTo for a binary value: the canonical value
// at the settings to.
func CanonicalValueTo(b []byte, to Options) ([]byte, error) {
	return canonicalValue(b, defaultLimits, &to)
}

// CanonicalValue is the package's CanonicalValue, reading b with these
// options.
func (o DecodeOptions) CanonicalValue(b []byte) ([]byte, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return canonicalValue(b, l, nil)
}

// CanonicalValueTo is the package's CanonicalValueTo, reading b with these
// options.
func (o DecodeOptions) CanonicalValueTo(b []byte, to Options) ([]byte, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return canonicalValue(b, l, &to)
}

func canonicalValue(b []byte, l limits, to *Options) ([]byte, error) {
	out, err := encodeValue(nil, func(e *encoder) (string, error) { return e.canonicalOf("", b, true, l, to) })
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ToValue turns a string into its binary value (SPEC.md section 23.6). How
// many bytes the value has depends on where the string's geometry ends,
// and only decoding finds that, so the string is decoded first: a string
// Decode refuses is refused with the same code. The value has the string's
// kind of check, computed again over its bytes. ToValue and FromValue are
// exact inverses on valid input.
func ToValue(s string) ([]byte, error) {
	return toValue(s, defaultLimits)
}

// ToValue is the package's ToValue, decoding s with these options.
// MaxLength counts the string's UTF-8 bytes.
func (o DecodeOptions) ToValue(s string) ([]byte, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return toValue(s, l)
}

// toValue decodes s and copies its payload, the bits up to the end of the
// geometry. The bits after it in the decoder's buffer are zero: the
// padding was checked, and the check cleared.
func toValue(s string, l limits) ([]byte, error) {
	d := getDecoder()
	defer putDecoder(d)
	if _, c := d.decode(s, nil, false, l); c != 0 {
		return nil, c.err()
	}
	n := (d.r.pos + 7) >> 3
	out := make([]byte, n, n+2*d.check)
	copy(out, d.r.buf[:n])
	if d.check != 0 {
		out = appendCheckBytes(out, 0, Checksum(d.check))
	}
	return out, nil
}

// FromValue turns a binary value into its string (SPEC.md section 23.6),
// decoding it first: a value DecodeValue refuses is refused with the same
// code. The string has the value's kind of check, computed again over its
// characters.
func FromValue(b []byte) (string, error) {
	return fromValue(b, defaultLimits)
}

// FromValue is the package's FromValue, decoding b with these options.
// MaxLength counts the value's bytes; nothing limits the string that
// comes out, which can be longer.
func (o DecodeOptions) FromValue(b []byte) (string, error) {
	l, err := o.limits()
	if err != nil {
		return "", err
	}
	return fromValue(b, l)
}

func fromValue(b []byte, l limits) (string, error) {
	d := getDecoder()
	defer putDecoder(d)
	if _, c := d.decode("", b, true, l); c != 0 {
		return "", c.err()
	}
	chars := (d.r.pos + 5) / 6
	tail := 0
	if d.check != 0 {
		tail = 6
	}
	// The buffer has 16 zero bytes after the value, so the last group of 3
	// bytes can always be read whole.
	text := make([]byte, 0, chars+3+tail)
	buf := d.r.buf
	for i := 0; i < chars; i += 4 {
		j := i / 4 * 3
		v := uint32(buf[j])<<16 | uint32(buf[j+1])<<8 | uint32(buf[j+2])
		text = append(text, alphabet[v>>18], alphabet[v>>12&63], alphabet[v>>6&63], alphabet[v&63])
	}
	text = text[:chars]
	if d.check != 0 {
		text = appendChecksum(text, Checksum(d.check))
	}
	return string(text), nil
}
