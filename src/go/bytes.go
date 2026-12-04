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

// encodeBytes runs an encoder that writes a binary value, and appends the
// value to dst.
func encodeBytes(dst []byte, run func(e *encoder) (string, error)) ([]byte, error) {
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

// EncodeBytes writes a geometry as a binary value: the bits Encode writes
// for its string, 8 to a byte, the last byte filled with zero bits, then
// the value's check when opts.Checksum asks for one (2 bytes for
// ChecksumShort, 4 for ChecksumFull). With FavorSize the value is the
// canonical one, the same in every implementation. It refuses what Encode
// refuses, with the same errors.
func EncodeBytes(g Geometry, opts Options) ([]byte, error) {
	b, err := AppendBytes(nil, g, opts)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// AppendBytes is EncodeBytes appending the value to dst, and returns the
// extended slice. On an error dst is returned as it was.
func AppendBytes(dst []byte, g Geometry, opts Options) ([]byte, error) {
	return encodeBytes(dst, func(e *encoder) (string, error) { return e.encode(g, opts) })
}

// EncodeLineBytes is EncodeLine as a binary value: the value EncodeBytes
// writes for the LineString of those positions.
func EncodeLineBytes(points [][2]float64, opts Options) ([]byte, error) {
	b, err := AppendLineBytes(nil, points, opts)
	if err != nil {
		return nil, err
	}
	return b, nil
}

// AppendLineBytes is EncodeLineBytes appending the value to dst.
func AppendLineBytes(dst []byte, points [][2]float64, opts Options) ([]byte, error) {
	return encodeBytes(dst, func(e *encoder) (string, error) { return e.encodeLine(points, opts) })
}

// EncodeLinePositionsBytes is EncodeLinePositions as a binary value.
func EncodeLinePositionsBytes(points []Position, opts Options) ([]byte, error) {
	b, err := encodeBytes(nil, func(e *encoder) (string, error) { return e.encodeLinePositions(points, opts) })
	if err != nil {
		return nil, err
	}
	return b, nil
}

// DecodeBytes decodes a binary value into a geometry: the geometry Decode
// gives for the value's string, double for double. Every byte from 0 to
// 255 can occur, so a value is never refused with BAD_CHARACTER; no bytes
// at all is TRUNCATED. It takes the default limits, with the length
// counted in bytes; DecodeOptions sets others.
func DecodeBytes(b []byte) (Geometry, error) {
	return decodeGeometry("", b, true, defaultLimits)
}

// DecodeBytes is the package's DecodeBytes with these options. MaxLength
// counts bytes.
func (o DecodeOptions) DecodeBytes(b []byte) (Geometry, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeGeometry("", b, true, l)
}

// DecodeLineBytes is DecodeLine for a binary value: [lat, lng] points of a
// LineString, and WRONG_TYPE for any other type.
func DecodeLineBytes(b []byte) ([][2]float64, error) {
	return decodeLine("", b, true, defaultLimits)
}

// DecodeLineBytes is the package's DecodeLineBytes with these options.
func (o DecodeOptions) DecodeLineBytes(b []byte) ([][2]float64, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeLine("", b, true, l)
}

// DecodeLinePositionsBytes is DecodeLinePositions for a binary value.
func DecodeLinePositionsBytes(b []byte) ([]Position, error) {
	return decodeLinePositions("", b, true, defaultLimits)
}

// DecodeLinePositionsBytes is the package's DecodeLinePositionsBytes with
// these options.
func (o DecodeOptions) DecodeLinePositionsBytes(b []byte) ([]Position, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return decodeLinePositions("", b, true, l)
}

// CanonicalBytes is Canonical for a binary value: the canonical value for
// what b decodes to, at its own precisions and with its own kind of check.
// It's the value of the canonical string of b's string.
func CanonicalBytes(b []byte) ([]byte, error) {
	return canonicalBytes(b, defaultLimits, nil)
}

// CanonicalBytesTo is CanonicalTo for a binary value: the canonical value
// at the settings to.
func CanonicalBytesTo(b []byte, to Options) ([]byte, error) {
	return canonicalBytes(b, defaultLimits, &to)
}

// CanonicalBytes is the package's CanonicalBytes, reading b with these
// options.
func (o DecodeOptions) CanonicalBytes(b []byte) ([]byte, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return canonicalBytes(b, l, nil)
}

// CanonicalBytesTo is the package's CanonicalBytesTo, reading b with these
// options.
func (o DecodeOptions) CanonicalBytesTo(b []byte, to Options) ([]byte, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return canonicalBytes(b, l, &to)
}

func canonicalBytes(b []byte, l limits, to *Options) ([]byte, error) {
	out, err := encodeBytes(nil, func(e *encoder) (string, error) { return e.canonicalOf("", b, true, l, to) })
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ToBytes turns a string into its binary value (SPEC.md section 23.6). How
// many bytes the value has depends on where the string's geometry ends,
// and only decoding finds that, so the string is decoded first: a string
// Decode refuses is refused with the same code. The value has the string's
// kind of check, computed again over its bytes. ToBytes and FromBytes are
// exact inverses on valid input.
func ToBytes(s string) ([]byte, error) {
	return toBytes(s, defaultLimits)
}

// ToBytes is the package's ToBytes, decoding s with these options.
// MaxLength counts the string's UTF-8 bytes.
func (o DecodeOptions) ToBytes(s string) ([]byte, error) {
	l, err := o.limits()
	if err != nil {
		return nil, err
	}
	return toBytes(s, l)
}

// toBytes decodes s and copies its payload, the bits up to the end of the
// geometry. The bits after it in the decoder's buffer are zero: the
// padding was checked, and the check cleared.
func toBytes(s string, l limits) ([]byte, error) {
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

// FromBytes turns a binary value into its string (SPEC.md section 23.6),
// decoding it first: a value DecodeBytes refuses is refused with the same
// code. The string has the value's kind of check, computed again over its
// characters.
func FromBytes(b []byte) (string, error) {
	return fromBytes(b, defaultLimits)
}

// FromBytes is the package's FromBytes, decoding b with these options.
// MaxLength counts the value's bytes; nothing limits the string that
// comes out, which can be longer.
func (o DecodeOptions) FromBytes(b []byte) (string, error) {
	l, err := o.limits()
	if err != nil {
		return "", err
	}
	return fromBytes(b, l)
}

func fromBytes(b []byte, l limits) (string, error) {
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
