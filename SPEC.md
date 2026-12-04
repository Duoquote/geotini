# Geotini format, version 1

**Status: release candidate.** This is the text version 1 is meant to be frozen at, and no further change is planned. Nothing is published yet, and the freeze becomes a promise when the JavaScript package reaches 1.0. From then on, any string a version 1 decoder accepts keeps its meaning, every decoder refuses the same strings with the same codes, and the canonical encoder keeps writing the same strings. The same goes for the values of the binary form (section 23). Section 19 lists the hooks reserved for later versions.

Geotini is a compact, URL-safe text encoding for whole GeoJSON geometries: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` (with holes), `MultiPolygon` and `GeometryCollection`, each with an optional third (`Z`) and fourth (`M`) coordinate. A geotini string uses only the 64 characters of unpadded base64url (`A` to `Z`, `a` to `z`, `0` to `9`, `-`, `_`), with no marker, padding or escaping. It keeps every coordinate as a whole number of `10^-p` units, at a decimal precision `p` from 0 to 15 that the writer picks, and decodes to exactly the IEEE-754 doubles that Google's encoded polyline algorithm gives at the same precision. The integers must stay within `[-2^50, 2^50]`, which covers the globe up to precision 12 (section 17).

What this document fixes:

- **Decoding** (sections 2 to 15): which strings are valid, what each one decodes to, and the code each other string is refused with.
- **One encoder**, the canonical encoder (section 16): for a geometry and its options, exactly one string. It's specified here in full, in integers, so every implementation writes the same string.
- **Canonical form**: a valid string holds its geometry, its header options and its coding choices, and nothing else. The canonical encoder fixes the coding choices too, so two canonical strings are equal exactly when their geometries are (section 16.5).
- **The binary form** (section 23): which sequences of bytes are valid values, the one string each of them corresponds to, and the code each other sequence is refused with.

Other encoders are free to make other coding choices (section 16.6). Any valid string is accepted by every decoder.

The same bits can also be kept 8 to a byte where bytes are stored as they are, in three quarters of the room. That's the **binary form** of section 23, an optional part of version 1. It adds nothing to a string and takes nothing from one: sections 1 to 22 are about strings, and they read the same with or without it.

This document is complete enough to write a decoder and the canonical encoder in any language without reading any code. `src/js/src/reference.js` follows it bit for bit, and `reimpl/decode.py` is a Python decoder written from this text alone. `reimpl/decode_bin.py` adds the binary form to it, written the same way from section 23. The conformance vectors in `vectors/` are the test every implementation must pass; `vectors/README.md` describes them.

Geotini started as a companion to [polytini](https://github.com/Duoquote/polytini), which encodes single lines in Google's polyline format; geotini covers whole geometries in its own format.

## Contents

1. Conventions and integer arithmetic
2. Characters and bits
3. The header
4. Geometries and carried state
5. Counts
6. Paths
7. Positions
8. Blocks, Rice parameters and Rice-T6 values
9. Predictor modes
10. Wide strings
11. Third and fourth coordinates (`Z` and `M`)
12. The check (CRC-32C, short or full)
13. End of string
14. Refusal rules and error codes
15. The bounds rule and allocation
16. Encoders and canonical form
17. Quantization and dequantization
18. Axis order and the geometry model
19. Versioning and extensibility
20. Worked examples
21. Conformance strings
22. Security considerations
23. The binary form

---

## 1. Conventions and integer arithmetic

- **Refuse**: stop decoding and report an error with one of the codes of section 14. Never return a geometry for a string that must be refused.
- **Read**: consume the next bits of the string, most significant bit first. Reading a bit past the end of the string (or, with a check, past the start of the check) refuses with `TRUNCATED`.
- **Bit length** `bitlen(x)` of an integer `x >= 0`: the number of binary digits without leading zeros. `bitlen(0) = 0`, `bitlen(1) = 1`, `bitlen(5) = 3`.
- **Zigzag** maps a signed integer `v` to `zig(v) = 2v` for `v >= 0` and `-2v - 1` for `v < 0`, so `0, -1, 1, -2, 2` become `0, 1, 2, 3, 4`. The inverse is `unzig(z) = z / 2` for even `z` and `-(z + 1) / 2` for odd `z`.
- **Unary**: an integer `c >= 0` written as `c` zero bits and then one `1` bit.
- **Precision** `p` is an integer from 0 to 15, and the scale factor is `f = 10^p`.
- **Ordinary and wide strings**:
  - An ordinary string (`wide = 0`) keeps every latitude and longitude integer in 32-bit two's complement, like C's `int32_t`, and adds steps to positions with wrapping.
  - A wide string (`wide = 1`, section 10) keeps them as exact integers within `[-2^50, 2^50]`.
- **32-bit operations**. Only the operations in this list wrap or truncate to 32 bits:
  - `i32(x)` wraps an integer `x` modulo `2^32` into `[-2^31, 2^31 - 1]`.
  - `mul32(a, b) = i32(a * b)`.
  - `x >> n` is an arithmetic right shift of an `int32` `x`: `floor(x / 2^n)`. It's used with `0 <= n <= 31`.
  - `x >>> n` is a logical right shift of the 32-bit pattern of `x`.
  - `x << n` keeps the low 32 bits, as a signed `int32`. It's used with `n = 1` and `n = 12`.
  - `zig32(v) = ((v << 1) ^ (v >> 31)) >>> 0`, unsigned; `unzig32(z) = i32((z >>> 1) ^ -(z & 1))`, signed.
  - `div32(a, b)` divides signed 32-bit `a` by signed 32-bit `b`, truncating toward zero, then applies `i32`. This document only calls it with `|b| >= 512` (section 9.2) or with `b = c2`, which is 16 to 4096 (section 9.4). So a divisor of 0 and the quotient `2^31` of `div32(-2^31, -1)` never come up, and what a decoder does with them isn't part of the format. Where integer division traps on them, an implementation can guard with `div32(a, 0) = 0` and `div32(-2^31, -1) = -2^31`.
- **Everything else is exact.** A `+`, `-`, `*`, comparison or `|x|` written without one of the operations above is plain integer arithmetic on the mathematical values. In particular:
  - `|x|` is the mathematical absolute value: `|-2^31| = 2^31`, never wrapped. In C, Go, Rust and Java, `abs` of the smallest `int32` wraps, so widen first.
  - `|da| + |db|` (section 9.4) can be `2^32`; it isn't a 32-bit sum.
  - The closing corner of section 9.4 needs products below `2^49`, and the costs of the canonical encoder (section 16.4) are sums that pass `2^32`. 64-bit integers hold everything in this document, and so do IEEE-754 doubles, which are exact for integers up to `2^53`.

---

## 2. Characters and bits

The alphabet is RFC 4648 base64url. Character values 0 to 63 are, in order:

```
ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_
```

Each character gives 6 bits, most significant first, and fields of more than one bit are written most significant bit first. There's no leading marker, no `=` padding and no whitespace. Before reading anything, a decoder checks every character: any other character, including `+`, `/`, `=`, whitespace and anything outside ASCII, refuses the string with `BAD_CHARACTER`. The empty string refuses with `TRUNCATED`.

---

## 3. The header

A string starts with a header of variable length. The common cases (no options, precision 5, 6 or 7) take 4 to 6 bits; anything else takes the 17-bit extended header.

| Prefix bits | Total bits | Geometry type | Precision | Options | First character |
|---|--:|---|--:|---|---|
| `0` + `t2` (2 bits) + `p6` (1 bit) | 4 | `t2`: 0 Point, 1 LineString, 2 Polygon, 3 MultiPolygon | `5 + p6` | none | `A` to `D` Point p5, `E` to `H` Point p6, `I` to `L` LineString p5, `M` to `P` LineString p6, `Q` to `T` Polygon p5, `U` to `X` Polygon p6, `Y` to `b` MultiPolygon p5, `c` to `f` MultiPolygon p6 |
| `10` + `s2` (2 bits) + `p6` (1 bit) | 5 | `s2 = 0` MultiPoint, `1` MultiLineString, `2` GeometryCollection; `s2 = 3`: LineString if `p6 = 0`, Polygon if `p6 = 1` | `5 + p6` for `s2 < 3`, `7` for `s2 = 3` | none | `g`, `h` MultiPoint p5, `i`, `j` MultiPoint p6, `k`, `l` MultiLineString p5, `m`, `n` MultiLineString p6, `o`, `p` GeometryCollection p5, `q`, `r` GeometryCollection p6, `s`, `t` LineString p7, `u`, `v` Polygon p7 |
| `110` + `s3` (3 bits) | 6 | `s3`: 0 Point, 1 MultiPoint, 2 MultiLineString, 3 MultiPolygon, 4 GeometryCollection; 5 to 7 refuse with `UNSUPPORTED_VERSION` | 7 | none | `w` Point, `x` MultiPoint, `y` MultiLineString, `z` MultiPolygon, `0` GeometryCollection; `1`, `2`, `3` reserved |
| `1110` + 13 bits | 17 | extended header, below | 0 to 15 | 4 option bits and the check | `4` to `7` |
| `1111` | 4 | refuse with `UNSUPPORTED_VERSION` (reserved for version 2) | | | `8`, `9`, `-`, `_` |

### Extended header (after `1110`)

| Bits | Field |
|--:|---|
| 3 | `type`: 0 Point, 1 LineString, 2 Polygon, 3 MultiPoint, 4 MultiLineString, 5 MultiPolygon, 6 GeometryCollection, 7 reserved. |
| 4 | `precision`, 0 to 15. |
| 4 | Four option bits, read first to last: `wide` (section 10), `openRings` (polygon rings each carry a closed bit, section 6), `hasZ` and `hasM` (section 11). |
| 2 | `check` (section 12): `00` none, `01` the short check (2 characters), `10` the full check (6 characters), `11` reserved. |

A decoder reads all 13 bits before it judges any of them, so a string whose first 4 bits are `1110` and that has fewer than 3 characters is `TRUNCATED`. It then checks, in this order:

1. `check = 11`: refuse with `UNSUPPORTED_VERSION`.
2. `check = 00` and the caller required a check (section 12): refuse with `CHECKSUM`. `check = 01` or `10`: verify the check and remove its characters now (section 12), which refuses with `TRUNCATED` or `CHECKSUM`.
3. `type = 7`: refuse with `UNSUPPORTED_VERSION`.
4. `hasM = 1` and `hasZ = 0`: refuse with `UNSUPPORTED_VERSION`. This combination is reserved for positions with `M` and no `Z`.
5. The precision is above 7 and `wide = 0`: refuse with `BAD_HEADER`.
6. `wide`, `openRings`, `hasZ`, `hasM` and both `check` bits are 0, and the precision is 5, 6 or 7: refuse with `NON_CANONICAL` (the short header must be used).
7. `openRings = 1` and the type is Point, LineString, MultiPoint or MultiLineString: refuse with `NON_CANONICAL`. These types can't hold a ring. For the other types the bit is judged at the end of the string (section 13).

So in a string with a check, the only bits judged before the check are the 4 prefix bits and the 2 `check` bits. Damage anywhere else in the header, like damage anywhere else in the string, is `CHECKSUM`.

Then, for any header:

- If the caller required a check (section 12) and the header is a short one, which never has a check, refuse with `CHECKSUM`. A reserved short header (`1111`, or `110101` to `110111`) is refused with `UNSUPPORTED_VERSION` before this. For an extended header this was step 2 above.
- If the caller asked for a line (section 18) and the type isn't LineString, refuse with `WRONG_TYPE`.
- If `hasZ = 1`, read `zPrecision` (4 bits, 0 to 15) and `zPred` (1 bit: 0 delta, 1 second difference).
- If `hasM = 1`, read `mPrecision` (4 bits) and `mPred` (1 bit) the same way.

The geometry body follows.

---

## 4. Geometries and carried state

The body for the header's type:

- **Point (0)**: 1 bit. `0` is the empty Point (`"coordinates": []`); `1` is followed by one position (section 7).
- **LineString (1)**: a mode (section 9), then one path of kind `line` (section 6).
- **Polygon (2)**: a mode, then `rings` (below).
- **MultiPoint (3)**: a mode, then one path of kind `points`.
- **MultiLineString (4)**: a mode, a container count `n` (section 15), then `n` paths of kind `line`.
- **MultiPolygon (5)**: a mode, a container count `n`, then `n` times `rings`.
- **GeometryCollection (6)**: refuse with `TOO_DEEP` if this collection is at depth 32 (the outermost geometry is at depth 0, so at most 32 collections nest). This comes before its count is read. Then a container count `n`, then `n` members. Each member is a 3-bit type (7 refuses with `UNSUPPORTED_VERSION`) followed by that type's body, one level deeper. Members share the header's precision and options; they have no header of their own.

**Rings** of a polygon: 1 bit. `1` means one ring. `0` means a container count `n` follows; then refuse with `NON_CANONICAL` if `n = 1`. `n = 0` is an empty polygon. Then `n` paths of kind `ring`. Rings keep their winding order exactly as written.

The mode is read once per geometry and applies to all of its paths. A GeometryCollection has no mode; each member reads its own.

**A mode needs a step.** A step is a coded point of a path after its first, so a path of `m` coded points has `m - 1` steps, and a closing copy (section 6) is never one. At the end of a geometry that has a mode, once everything it holds has been read, refuse with `NON_CANONICAL` if the mode isn't 0 and no path of the geometry has a step. A geometry with no path at all counts: an empty Polygon or an empty MultiLineString has no step either. The mode of such a geometry changes nothing, so it must be `00`.

### State carried through the whole string

This state is never reset between parts, rings, polygons or collection members:

- `started`, initially false, and `(lastLat, lastLng)`, the last position decoded. After a path, it's the last coded point `P[m - 1]` (the closing copy of section 6 isn't a coded point). A Point's position updates it too.
- `k1`, initially `KI[precision]`, and `k2`, initially 0, where `KI = [0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36]` for precisions 0 to 15. Paired modes (0, 1, 4) read and update `k1` only. Split modes (2, 3, 5) read and update both, as section 8.3 says.
- For each extra coordinate `d` (`Z`, then `M`): `lastExtra[d] = 0`, the last decoded integer (again the last coded point, not a closing copy), and `ke[d] = 0`.

The predictor state of section 9 (`va`, `vb`, the slope and ortho state, and the extra-coordinate velocities `ve[d]`) starts fresh at every path.

A decoder also keeps what section 13 asks about at the end: whether any position was read, whether any path had a step, whether any ring was open, and whether the string needed to be wide.

---

## 5. Counts

A count is an Exp-Golomb code of order 3:

- Read zero bits until a `1` bit. Refuse with `COUNT_TOO_LARGE` when the 24th zero is read (more than 23 zeros). Let `z` be the number of zeros.
- Read `z + 3` more bits as `rem`. The count is `2^(z+3) + rem - 8`.

So counts 0 to 7 take 4 bits (`1000` to `1111`), 8 to 23 take 6 bits, 24 to 55 take 8 bits, and so on, up to 134,217,719 with `z = 23`. Every count is checked against the bounds rule (section 15) as soon as it's read.

---

## 6. Paths

A path (kind `line`, `ring` or `points`) is:

1. **Closed bit**:
   - `line`: read 1 bit, `1` for closed.
   - `ring`: if `openRings = 1`, read 1 bit; otherwise the ring is closed and no bit is read.
   - `points` (MultiPoint): never closed, no bit read.
2. **Coded point count** `m` (section 5). If the path is closed and `m = 0`, refuse with `EMPTY_CLOSED_PATH`. If `m > 0`, apply the bounds rule for paths (section 15). If `m = 0`, the path is empty: `[]`.
3. **First point** `P[0]`: a position (section 7).
4. **The other** `m - 1` **points** in blocks of 16 (section 8).
5. **An open path can't end where it started.** If the path's closed bit was read as `0`, `m >= 2`, and the last coded point `P[m - 1]` equals `P[0]` in latitude, longitude and every extra coordinate, refuse with `NON_CANONICAL` once the path's last block, extra coordinates included, has been read. Such a path is written closed, with one point fewer. A `points` path has no closed bit, so this doesn't apply to it, and neither does it to a ring when `openRings = 0`.
6. **Closing point**: if the path is closed, append a copy of `P[0]`, extra coordinates included. A closed path decodes to `m + 1` points, an open one to `m`.

A ring read with a closed bit of `0` is an open ring (section 13 asks whether there was one).

---

## 7. Positions

### The first position of the string (`started` is false)

Set `started` to true. In an ordinary string, the latitude integer `lat` in `[-90f, 90f]` (`NA = 180f + 1` values) and the longitude integer `lng` in `[-180f, 180f]` (`NB = 360f + 1` values) are each written with rotated truncated binary coding:

- For `N` values, `b = bitlen(N) - 1` and `T = 2^(b+1) - N`. Codes `0` to `T - 1` take `b` bits, the others `b + 1`.
- An offset rotates the range so that the short codes start where most first positions are. The short codes of latitude start at `-offA` units and those of longitude at `-offB`, and both wrap around the range: at precision 5 the latitude codes run past 90° and take in the last half degree before the south pole.

| `p` | `bA` | `TA` | `offA` | short latitude codes | `bB` | `TB` | `offB` | short longitude codes |
|--:|--:|--:|--:|---|--:|--:|--:|---|
| 0 | 7 | 75 | 10 | -10° to 64° | 8 | 151 | 10 | -10° to 140° |
| 1 | 10 | 247 | -290 | 29° to 53.6° | 11 | 495 | 50 | -5° to 44.4° |
| 2 | 14 | 14767 | 6500 | -65° to 82.66° | 15 | 29535 | 12500 | -125° to 170.34° |
| 3 | 17 | 82143 | 15000 | -15° to 67.142° | 18 | 164287 | 10000 | -10° to 154.286° |
| 4 | 20 | 297151 | -230000 | 23° to 52.715° | 21 | 594303 | 100000 | -10° to 49.4302° |
| 5 | 24 | 15554431 | 6500000 | -65° to 90°, and -90° to -89.45571° | 25 | 31108863 | 14000000 | -140° to 171.08862° |
| 6 | 27 | 88435455 | 15000000 | -15° to 73.435454° | 28 | 176870911 | 30000000 | -30° to 146.87091° |
| 7 | 30 | 347483647 | -190000000 | 19° to 53.7483646° | 31 | 694967295 | 100000000 | -10° to 59.4967294° |

The offsets are whole degrees: `offA = -startLat * f` and `offB = -startLng * f`, with `(startLat, startLng)` = `(-10, -10)`, `(29, -5)`, `(-65, -125)`, `(-15, -10)`, `(23, -10)`, `(-65, -140)`, `(-15, -30)`, `(19, -10)` for precisions 0 to 7. They're part of the format. They were chosen from city populations and real geometries. Where the short codes span most of the range they take in nearly every populated place. Where they span little of it (precisions 1, 4 and 7) they take in the band from North Africa and the Middle East to central Europe.

- **Encode** `val`, with `max = 90f` or `180f`: `u = val + off`; if `u < 0`, `u += N`. If `u < T`, write `u` in `b` bits; otherwise write `u + T` in `b + 1` bits.
- **Decode**: read `v` in `b` bits. If `v < T`, `u = v`. Otherwise read one more bit `bit` and set `u = 2v + bit - T`. Then `val = u - off`; if `val > max`, `val -= N`.
- Latitude comes first, then longitude. Every integer position on the globe has exactly one code.
- Three guards never fire, and an implementation can have them or leave them out; none is a rule of the format, because no value and no string reaches one. A writer's `u = val + off` is never `N` or more, and a decoder's `val = u - off` is never below `-max`: every offset in the table is at most `max`. A decoder's `u` is always below `N`: truncated binary maps the codes one to one onto `0` to `N - 1`. The guards would be `u -= N` for the writer, and for the decoder `val += N` and refusing `u >= N` with `OUT_OF_RANGE`.

In a wide string, the first position is two sized numbers (section 10): `zig(lat)`, then `zig(lng)`.

### Every later position (`started` is true)

Read 1 bit:

- `0`: the position is `(lastLat, lastLng)` again, at no cost. This is how a path that starts where the previous one ended is written.
- `1`: a jump. Read `L - 1` in 5 bits (6 bits in a wide string), then unsigned `a` and `b` in `L` bits each. In a wide string, refuse with `OUT_OF_RANGE` right after reading `L` if `L > 53`. After reading `b`, refuse with `NON_CANONICAL` if neither `a` nor `b` has its top bit (`2^(L-1)`) set. Then `lastLat += unzig(a)` and `lastLng += unzig(b)`, with 32-bit wrapping in an ordinary string (`lastLat = i32(lastLat + unzig32(a))`) and exactly in a wide one.

### Extra coordinates of a position

After the latitude and longitude, whether or not there was a jump, read one sized number `z` per extra coordinate (`Z`, then `M`): `lastExtra[d] += unzig(z)`, and refuse with `OUT_OF_RANGE` if `|lastExtra[d]| > 2^50`. In a wide string, the position's latitude and longitude are then checked against `[-2^50, 2^50]` (section 10).

---

## 8. Blocks, Rice parameters and Rice-T6 values

The `n = m - 1` points after `P[0]` come in blocks of up to 16: the block starting at step `i = 0, 16, 32, ...` has `cnt = min(16, n - i)` points. Each block is a parameter header, the `cnt` points, and then the extra coordinates of those points (section 11).

### 8.1 Rice parameters: `param(prev, width, kMax, minTarget)`

Read bits until a `1` bit, but at most 8 bits:

- **Short form**, a `1` after `zeros < 8` zero bits: `target = prev + unzig(zeros)`. Refuse with `OUT_OF_RANGE` if `target < minTarget` or `target > kMax`.
- **Long form**, 8 zero bits: read `t` as an unsigned number in `width` bits.
  1. Refuse with `OUT_OF_RANGE` if `t > kMax + 2`.
  2. `target = t` if `t <= kMax`. The two codes above `kMax` are the negative parameters: `t = kMax + 1` is `target = -1` and `t = kMax + 2` is `target = -2`.
  3. Refuse with `NON_CANONICAL` if `zig(target - prev) < 8`, because the short form could have written it.
  4. Refuse with `OUT_OF_RANGE` if `target < minTarget`.

`prev` is the carried parameter, which is never negative. For latitude and longitude in a paired mode, `width = 5` and `kMax = 24` in an ordinary string, and `width = 6` and `kMax = 52` in a wide one. Split modes always use `width = 5` and `kMax = 24`. Extra coordinates always use `width = 6` and `kMax = 52`. So the long-form codes of -1 and -2 are 25 and 26, or 53 and 54.

### 8.2 Paired modes: 0 (delta), 1 (d2) and 4 (ema)

Each block starts with `k = param(k1, width, kMax, -2)`, and the carried `k1` becomes `max(0, k)`.

- `k >= 0`: read `cnt` pairs `(z1, z2)` as Rice-T6 pairs with parameters `(k, k)`.
- `k = -1`, a sparse block: read a `cnt`-bit mask; its first bit is the block's first point. Refuse with `NON_CANONICAL` if the mask is 0 (that's what `k = -2` is for). For each point in order: if its bit is 0, `(z1, z2) = (0, 0)`. If it's 1, read a Rice-T6 pair with `(0, 0)`; then if `z1 = 0`, refuse with `OUT_OF_RANGE` if `z2 = 2^maxBits - 1`, and otherwise add 1 to `z2` (a marked point can't be `(0, 0)`, so its codes shift down by one).
- `k = -2`, an all-zero block: nothing is read, and every point in the block has `(z1, z2) = (0, 0)`.

### 8.3 Split modes: 2 (slope-fold), 3 (ortho) and 5 (slope-lin)

Split modes are the same in ordinary and wide strings: `width = 5`, `kMax = 24`, and 32-bit values (`maxBits = 32`). In a path of `n = m - 1` steps, numbered `idx = 0` to `n - 1`:

| Step | Which | Coded as | When its block has `k2 = -1` |
|---|---|---|---|
| step 1 | `idx = 0` | a pair with `(k1, k1)` | the same |
| closing corner | `idx = n - 1`, only in mode 3 on a closed path with `m >= 4` | a pair with `(k2, k2)` | nothing is read: `(0, 0)` |
| any other step | | a pair with `(k1, k2)` | `z1` alone with `k1`, and `z2 = 0` |

Which parameters a block reads:

- Read `k1 = param(k1, 5, 24, 0)` and carry it, if and only if the block has at least one value coded with `k1`. The only block without one is the last block of a closed ortho path with `m >= 18` and `(m - 1) mod 16 = 1`, which holds just the closing corner.
- Then read `k2 = param(k2, 5, 24, -1)` and carry `max(0, k2)`, if and only if the block has at least one value coded with `k2`. The only block without one is the single block of a path with `m = 2`, which holds just step 1.
- `k2 = -1` makes every `k2`-coded value in the block 0 without reading any bits for it.

The carried `k1` can be above 24 when a split block starts: it's 26 to 36 at the start of a string at precisions 12 to 15, and a paired block of a wide string can leave up to 52. Nothing special happens then. `param` is applied as written, so a short form whose target is above 24 is `OUT_OF_RANGE`: from a carried 26, 27 or 28 the short form still reaches 24, and from above 28 only the long form gives a parameter. The carried `k2` is never above 24.

### 8.4 Rice-T6 values

A value `z` with `0 <= z < 2^maxBits` and parameter `k >= 0` is split into a quotient `q = floor(z / 2^k)` and a field of `k` bits, `z mod 2^k`. `maxBits` is 32 for latitude and longitude in an ordinary string and in every split mode, and 53 in the paired modes of a wide string and for every extra coordinate.

- Writing: if `q < 6`, the class is `c = q`. If `q >= 6`, let `v = q - 2` (at least 4) and `n = bitlen(v) - 1` (at least 2); the class is `c = n + 4` and the extra part is `v - 2^n`, in `n` bits.
- Reading the class `c` in unary: refuse with `OUT_OF_RANGE` as soon as the run reaches `maxBits + 4 - k` zeros, before reading on. Such a class could only stand for a value of `2^maxBits` or more.
- Reading the quotient: if `c < 6`, `q = c`. Otherwise `n = c - 4`, read `n` bits as `extra`, and `q = 2^n + extra + 2`. Then refuse with `OUT_OF_RANGE` if `q >= 2^(maxBits - k)`, so that `z = q * 2^k + field` is below `2^maxBits`. A class below 6 has no extra part, and its check is made at the same place, where the extra part would be.

The order of the bits:

- A pair `(z1, z2)` with `(k1, k2)`: the class of `z1` in unary, the class of `z2` in unary, the field of `z1` (`k1` bits), the field of `z2` (`k2` bits), the extra part of `z1` if its class is 6 or more, then the extra part of `z2` if its class is 6 or more. The quotient check for `z1` comes right after its extra part (or, for a class below 6, right after the two fields), before `z2`'s extra part is read.
- A single value `z` with `k`: its class in unary, its field, then its extra part if its class is 6 or more, then its quotient check.

So with `k = 52` and `maxBits = 53` the only classes are 0 and 1: a fifth zero is refused when it's read, and classes 2, 3 and 4 after the fields.

---

## 9. Predictor modes

The mode of a geometry is a prefix code:

| Bits | Mode | Name | Kind |
|---|--:|---|---|
| `00` | 0 | `delta` | paired |
| `01` | 1 | `d2` | paired |
| `10` | 2 | `slope-fold` | split |
| `110` | 3 | `ortho` | split |
| `1110` | 4 | `ema` | paired |
| `1111` | 5 | `slope-lin` | split |

Every mode turns the values of a step into the step itself, `(da, db)`: the change of latitude and of longitude from the previous point. The step is then added to the position: `lat = i32(lat + da)` and `lng = i32(lng + db)` in an ordinary string, and exactly in a wide one.

All six modes are valid in ordinary and in wide strings. The paired modes of a wide string work on exact integers (section 9.1). The split modes are 32-bit in every string: their steps are `int32` values and all their arithmetic is what sections 9.2 to 9.4 say, whether the string is wide or not. A wide string only adds the step to the position exactly.

### 9.1 Paired modes 0, 1 and 4

At the start of each path, `va = vb = 0`. For each step `idx = 0` to `n - 1`, in an ordinary string, with `ra = unzig32(z1)` and `rb = unzig32(z2)`:

- Mode 0 (`delta`): `da = ra`, `db = rb`.
- Mode 1 (`d2`): `da = i32(va + ra)`, `db = i32(vb + rb)`; then `va = da`, `vb = db`.
- Mode 4 (`ema`): `da = i32(va + ra)`, `db = i32(vb + rb)`; then if `idx = 0`, `va = da` and `vb = db`; otherwise `va = i32(va + da) >> 1` and `vb = i32(vb + db) >> 1`.

In a wide string, `ra = unzig(z1)`, `rb = unzig(z2)`, nothing wraps, and mode 4 updates with `va = floor((va + da) / 2)` and `vb = floor((vb + db) / 2)`. That's a floor, also for negative sums: `floor(-3 / 2) = -2`.

### 9.2 Division without division: `divSlope(a, b)`, for modes 2, 3 and 5

A 512-entry reciprocal table, for `d = 1` to `511`:

```
INV[d] = floor((16777216 + floor(d / 2)) / d)
```

For signed 32-bit `a` and `b`:

- If `b = 0`, return 0.
- Let `ad = |b|`. If `ad < 512`: `q = mul32(a, INV[ad]) >> 12`, and return `i32(-q)` if `b < 0`, else `q`.
- Otherwise return `div32(i32(a << 12), b)`.

`|b|` is exact (section 1): for `b = -2^31` it's `2^31`, which isn't below 512.

### 9.3 Modes 2 (slope-fold) and 5 (slope-lin)

At the start of each path: `sw = -1`, `s = 0`, `g = 0`, `pM = 0`.

- Step 1 (`idx = 0`), coded with `(k1, k1)`:
  - `da = unzig32(z1)`, `db = unzig32(z2)`.
  - `sw = -1` if `|db| >= |da|` (longitude is the major axis), else `0` (latitude is).
  - `dM = sw ? db : da`, `dm = sw ? da : db`.
  - `s = divSlope(dm, dM)` if `dM != 0`, else 0.
  - `pM = dM`; `g = dM >> 31` if `dM != 0` (−1 for negative), else 0.
- Each later step, coded with `(k1, k2)` (or `z1` alone and `z2 = 0` when `k2 = -1`):
  - The major step `dM`:
    - Mode 2: `u = unfold7(z1)`, where `unfold7(z) = i32(~(z >>> 3))` if `z & 7 = 7`, else `i32(z - (z >>> 3))`. Then `dM = i32((u ^ g) - g)`.
    - Mode 5: `dM = i32(pM + unzig32(z1))`.
  - The minor step: `err = unzig32(z2)` and `dm = i32((i32(mul32(dM, s) + 2048) >> 12) + err)`.
  - `da = sw ? dm : dM`, `db = sw ? dM : dm`.
  - Update: `pM = dM`. If `|dm| > |dM|`: `sw = ~sw`, `s = divSlope(dM, dm)`, `pM = dm`. Otherwise, if `err != 0` and `dM != 0`: `ds = divSlope(err, dM)`; if `|dM| < 4`, `ds = ds >> 1` (an arithmetic shift: -2731 becomes -1366); `s = i32(s + ds)`. Finally, if `pM != 0`, `g = pM >> 31`.

**The fold**, for a writer: with `u = i32((dM ^ g) - g)`, the major step made positive when it keeps its direction,

- `fold7(u) = u + floor(u / 7)` for `u >= 0`;
- `fold7(u) = (-u - 1) * 8 + 7` for `-2^29 <= u < 0`;
- `fold7(u) = fold7(u + 2^32)` for `u < -2^29`, that is `u' + floor(u' / 7)` with `u' = u + 2^32`.

Every `int32` has exactly one fold, every fold is below `2^32`, and `unfold7` of it is `u` again: a step back of more than `2^29` units is written as the large positive step that wraps to it.

### 9.4 Mode 3 (ortho): right-angle buildings in integers

A 17-entry table. Its values are the ones printed here; they're close to `4096 * cos²(θ)` at 16 equal steps from 0° to 90° but aren't that formula rounded, so copy them:

```
COS2_17 = [4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048,
           1658, 1270, 913, 601, 345, 156, 39, 16]
```

At the start of each path, with `(lat0, lng0) = P[0]`, the scale `c2` between a unit of longitude and a unit of latitude, squared, times 4096:

- If `|lat0| > 90 * 10^p`, the path doesn't start on the globe and its coordinates are taken as planar: `c2 = 4096`.
- Otherwise `u = floor(|lat0| * 256 / (90 * 10^p))`, from 0 to 256, `i = u >> 4`, `rem = u & 15`, and `c2 = 16` if `i = 16`, else `(COS2_17[i] * (16 - rem) + COS2_17[i + 1] * rem + 8) >> 4`.
- `u` is an exact integer quotient. `|lat0| * 256` passes 32 bits (and in a wide string reaches `2^58`), so use 64-bit integers. In doubles, `floor(|lat0| / (90 * 10^p / 256))` is exact: the divisor is exact, and the quotient is never within a rounding error of the next integer.
- `c2s = c2 >> 4`.
- `swU = 0`, `sU = 0`, `swV = 0`, `sV = 0`, `maxL1 = 0`, `nextV = 1`, `da1 = 0`, `db1 = 0`.

`lat0` is the first point of the path, not of the string, and in a wide string it's the exact integer.

`setFrame(ua, ub)`, for signed 32-bit `ua` and `ub`:

1. While `|ua| >= 262144` or `|ub| >= 262144`: `ua = ua >> 1`, `ub = ub >> 1`.
2. The perpendicular `V`: `va = i32(-(i32(mul32(c2, ub) + 2048) >> 12))`, `vb = ua`.
3. If `|ub| >= |ua|`: `swU = 1`, `sU = divSlope(ua, ub)`; else `swU = 0`, `sU = divSlope(ub, ua)`.
4. If `|vb| >= |va|`: `swV = 1`, `sV = divSlope(va, vb)`; else `swV = 0`, `sV = divSlope(vb, va)`.

For each step `idx = 0` to `n - 1`:

- **Step 1** (`idx = 0`), coded with `(k1, k1)`: `da = unzig32(z1)`, `db = unzig32(z2)`, then `da1 = da`, `db1 = db`, `setFrame(da, db)`, `maxL1 = |da| + |db|` (exact, up to `2^32`), `nextV = 1`.
- **Closing corner** (closed path, `m >= 4`, `idx = n - 1`), coded with `(k2, k2)` or `(0, 0)` when `k2 = -1`: `ea = unzig32(z1)`, `eb = unzig32(z2)`, and the prediction `(pda, pdb)`:
  - If `m = 4`, the corner closes a parallelogram: `pda = i32(-da1)`, `pdb = i32(-db1)`.
  - If `m >= 5`, project what's left to close onto the predicted axis:
    - `sw = nextV ? swV : swU`, `s = nextV ? sV : sU`.
    - `pA = sw ? (s >> 4) : 256`, `pB = sw ? 256 : (s >> 4)`.
    - `wB = (c2s * pB + 128) >> 8`, `denom = pA * pA + wB * pB` (at least 256). These are small: `|s|` is at most 4097, so `|c2s * pB|` is below `2^17` and nothing wraps.
    - `remA = i32(lat0 - lat)`, `remB = i32(lng0 - lng)`, from the current position: the exact differences, wrapped to 32 bits. In an ordinary string they can pass 32 bits before the wrap, and in a wide string too.
    - With exact integers (`|num * pA|` and `|num * pB|` are at most `2^31 * 513 * 257`, which is below `2^49`): `num = remA * pA + remB * wB`, `pda = i32(trunc(num * pA / denom))`, `pdb = i32(trunc(num * pB / denom))`. `trunc` rounds toward zero.
  - `da = i32(pda + ea)`, `db = i32(pdb + eb)`.
- **Every other step**, coded with `(k1, k2)` (or `z1` alone and `z2 = 0` when `k2 = -1`):
  - `sw = nextV ? swV : swU`, `s = nextV ? sV : sU`.
  - `dM = unzig32(z1)`, `err = unzig32(z2)`, `dm = i32((i32(mul32(dM, s) + 2048) >> 12) + err)`.
  - `da = sw ? dm : dM`, `db = sw ? dM : dm`.
  - Which axis that was: with `(osw, os) = nextV ? (swU, sU) : (swV, sV)`, the other axis's error is `oerr = i32(om - (i32(mul32(oM, os) + 2048) >> 12))`, where `oM = osw ? db : da` and `om = osw ? da : db`. Then `stayed = |err| <= |oerr|`, `wasU = nextV ? !stayed : stayed`, and `nextV = wasU ? 1 : 0`.
  - The longest wall sets the frame: if `|da| < 262144`, `|db| < 262144` and `|da| + |db| > maxL1`, then `maxL1 = |da| + |db|`, and `setFrame(da, db)` if `wasU`, else `setFrame(db, i32(-div32(i32(da << 12), c2)))`.

Everything in mode 3 is integer arithmetic. There's no floating point and no trigonometry.

---

## 10. Wide strings

A string is wide exactly when it has to be. A writer sets `wide = 1` if and only if at least one of these holds:

- the precision is above 7;
- some latitude or longitude integer is outside `[-2^31, 2^31 - 1]`;
- the first position of the string is off the globe, outside `[-90f, 90f] × [-180f, 180f]`, so it has no code in section 7.

A decoder refuses a wide string that none of these holds for (section 13). `-2^31` is an ordinary integer and `2^31` isn't.

In a wide string:

- Latitudes and longitudes are exact integers. After each point's latitude and longitude are known, refuse with `OUT_OF_RANGE` if either is outside `[-2^50, 2^50]`. For a block point that's right after its values are read; for a position (section 7), after its extra coordinates.
- The first position is two sized numbers. A **sized number** is a 6-bit length `len`, then `len` bits as an unsigned `z`. Refuse with `OUT_OF_RANGE` if `len > 53`, right after reading `len`, and with `NON_CANONICAL` if `len > 0` and `z < 2^(len - 1)`.
- Jumps use a 6-bit width (section 7).
- Paired modes use `width = 6`, `kMax = 52` and `maxBits = 53`, with exact arithmetic (section 9.1).
- Split modes are unchanged (sections 8.3 and 9): `width = 5`, `kMax = 24`, `maxBits = 32`, 32-bit steps. Only the sum is different: `lat = lat + da`, `lng = lng + db`, exact.

What a writer can use follows from that. A split mode can write a path only if every one of its steps fits 32 bits. Mode 1 or 4 can write a path only if every value it gives is below `2^53`. Mode 0 always can: a step between two coordinates within `[-2^50, 2^50]` has a zigzag value of at most `2^52`.

---

## 11. Third and fourth coordinates (Z and M)

With `hasZ = 1`, and optionally `hasM = 1`, every position has 3 or 4 values. Each extra coordinate `d` has its own precision `p_d` and predictor bit `pred_d` (0 delta, 1 second difference) from the header, and is an exact integer within `[-2^50, 2^50]`, whatever `wide` is.

- **In a position** (section 7): one sized number per extra coordinate.
- **In a block**, after the block's `cnt` points (for every block of every mode, including all-zero blocks), for each extra coordinate in order, `Z` then `M`:
  - `ke = param(ke[d], 6, 52, -1)`, and the carried `ke[d]` becomes `max(0, ke)`.
  - For each of the `cnt` points: `z = 0` if `ke = -1` (nothing read), else a single Rice-T6 value with `ke` and `maxBits = 53`.
  - `rv = unzig(z)`; `dv = pred_d ? ve[d] + rv : rv`; `ve[d] = dv`; `lastExtra[d] += dv`, refusing with `OUT_OF_RANGE` if `|lastExtra[d]| > 2^50`.
- `ve[d]` starts at 0 in each path. `lastExtra[d]` and `ke[d]` are carried through the whole string (section 4).
- The decoded value is `lastExtra[d] / 10^p_d` (section 17).

`hasZ` and `hasM` say how many values every position of the string has. A string without a position can't have them, and a predictor bit must be 0 when the string has no step to predict (section 13).

---

## 12. The check (CRC-32C, short or full)

A string can end in a check of its own characters. Both kinds use CRC-32C (Castagnoli: reflected polynomial `0x82F63B78`, initial value `0xFFFFFFFF`, final XOR `0xFFFFFFFF`; `"123456789"` gives `0xE3069283`) of the ASCII bytes of every character before the check.

- **Full** (`check = 10`): the last 6 characters hold the 32 CRC bits, most significant first, then 4 zero bits.
- **Short** (`check = 01`): the last 2 characters hold the 12 most significant bits of the CRC.

When the header says a check follows (section 3, step 2):

1. Refuse with `TRUNCATED` if the string has fewer than 9 characters for the full check, or fewer than 5 for the short one (3 for the header, the rest for the check).
2. Refuse with `CHECKSUM` if the bits don't match the CRC, or, for the full check, if any of the 4 trailing bits is 1.
3. Decode the rest as a string that ends before the check. Reading into the check characters is reading past the end (`TRUNCATED`), and section 13 applies to the bits before them.

**What they catch.** A change to one character changes 8 bits of what the CRC covers, and the full check sees every change of up to 32 bits in a row there. So whenever it's verified it catches every single wrong character, and every run of up to 4 wrong characters before the check. Beyond that it misses about 1 change in `2^32`.

The short check keeps 12 of the 32 bits, and its guarantee is smaller. One replaced character changes the CRC by an amount that depends only on the two characters and on how many characters follow before the check, and the 12 bits always change when fewer than 22 follow. So a short check that's verified catches every single replaced character in a string of up to 24 characters, the check included. Further from the check, and for every other kind of damage, a damaged string gets past when the 12 bits happen to match and what's left is still a valid string. The first is about 1 chance in 4,096 and the second depends on the damage, so the rate differs by kind. The table below has it.

**Requiring a check.** A check protects only when the decoder requires it. The bits that say a check follows are in the header, and the check can't protect them from turning into a header without one: swap the first two characters of a checked string and the result starts with a short header. A decoder should let its caller say that a string must carry a check (in JavaScript, `decode(str, { checksum: true })`), and then refuse a string that has none with `CHECKSUM`, at the points section 3 gives. Either kind of check satisfies the requirement. A program that writes its strings with a check should read them this way, always.

**Measured.** `src/js/scripts/damage.js` takes the 665 strings of the JavaScript test corpus that have fewer than 400 characters and writes each one without a check, with the short check and with the full one. It then damages each in every way there is of five kinds: every character replaced by each of the 63 others, every character dropped, each of the 64 characters added at every place, every two different neighbours swapped, and every cut. That's about 7 million damaged strings for each kind of check. How many of them still decode:

| Damage | No check | Short check | Short check, required | Full check | Full check, required |
|---|--:|--:|--:|--:|--:|
| One character replaced | 68.5% | 1 in 17,638 | 1 in 26,186 | 1 in 25,512 | none |
| One character dropped | 22.5% | 2 of 54,034 | 2 of 54,034 | none | none |
| One character added | 18.4% | 1 in 11,708 | 1 in 24,481 | 1 in 10,169 | none |
| Two neighbours swapped | 60.5% | 6 of 51,875 | 2 of 51,875 | 30 of 54,503 | none |
| Cut short | none | none | none | none | none |

- Without a check, a typo usually gives another valid string, and it decodes to another geometry. Only a cut is always refused (section 14).
- All 531 damaged strings that got past the full check had their damage in the first three characters, where it turned the header into one without a check. With the check required, none of 7.4 million got past.
- With the short check required, 277 of 7.1 million got past, 1 in 25,502, each by a match of the 12 bits. Without the requirement another 223 got past by losing the check.
- The nearest replaced character that the short check missed had 22 characters between it and the check, the bound given above.

The first column depends on the strings. On 967 strings of real geometries, none longer than 90 characters, it was 69%, 19%, 12% and 56% from the top down, and on 500 cases of `vectors/encode.json` with random edits 45%, 3%, 3% and 35%.

The check is for accidents: a truncated paste, a mangled URL. It isn't a signature (section 22).

A binary value has a check of its own, the same CRC over its bytes with 16 or 32 of its bits kept (section 23.2). It isn't this one, and neither can stand in for the other.

---

## 13. End of string

After the geometry, a decoder makes these checks, in this order. Each one refuses a string that spells its structure in a second way:

1. `wide = 1` and the string didn't need it (section 10): the precision is 7 or less, the first position (if any) is on the globe, and every latitude and longitude integer is within `[-2^31, 2^31 - 1]`. Refuse with `NON_CANONICAL`.
2. `openRings = 1` and no ring of the string was open (section 6). Refuse with `NON_CANONICAL`.
3. `hasZ = 1` and the string has no position. Refuse with `NON_CANONICAL`.
4. A predictor bit, `zPred` or `mPred`, is 1 and no path of the string has a step. Refuse with `NON_CANONICAL`.

Then fewer than 6 bits may remain before the end of the string (or before the check), and all of them must be 0. Refuse with `TRAILING_DATA` if 6 or more bits remain or any remaining bit is 1.

A string that ends before its geometry does is `TRUNCATED`, and never reaches these checks.

---

## 14. Refusal rules and error codes

A conforming decoder refuses a string with the code of the first rule it breaks, reading the string from the start, one field at a time, in the order this document gives. Reading past the end is a rule too (`TRUNCATED`), so a string that breaks a rule after it should have ended is `TRUNCATED`, and one that breaks a rule before its end gets that rule's code even if it's also too short. The codes are stable: implementations in every language use these exact names.

| Code | Refused when |
|---|---|
| `TRUNCATED` | The string is empty, a read goes past the end (or into the check), an extended header has fewer than 3 characters, a string with a check is too short to hold it, or a count is larger than the rest of the string can hold (the bounds rule, section 15). |
| `BAD_CHARACTER` | Any character is outside the base64url alphabet. Checked before any bit is read. Only a decoder's limit on length comes before it (below). |
| `UNSUPPORTED_VERSION` | Something reserved for a later version: the headers `1111` and `110101` to `110111`, extended type 7, collection member type 7, the `check` field `11`, or `hasM` without `hasZ`. |
| `BAD_HEADER` | A precision above 7 without `wide`. |
| `NON_CANONICAL` | A second spelling of something that has one. A longer form where the format requires the shortest: the extended header for a short one, a ring count of 1 written as a count, a Rice parameter in the long form when the short one reaches it, a jump where neither value has its top bit set, a sized number with a leading zero bit, a sparse block with an empty mask. Or an option the string doesn't use: `openRings` without an open ring, `wide` without a coordinate that needs it, `hasZ` without a position, a predictor bit or a mode without a step. Or an open path that ends on its first point. |
| `CHECKSUM` | The check doesn't match, the full check's 4 padding bits aren't 0, or the caller required a check and the string has none. |
| `COUNT_TOO_LARGE` | A count with more than 23 leading zeros: more than the format can count. |
| `OUT_OF_RANGE` | A Rice parameter outside its range, a long-form parameter code above `kMax + 2`, a Rice-T6 class or value too large for `maxBits`, a sparse value that overflows, a wide jump width or sized-number length above 53, a wide coordinate or any extra coordinate outside `[-2^50, 2^50]`, or (as a guard) a first position outside the globe. |
| `EMPTY_CLOSED_PATH` | A closed path with no points. |
| `TOO_DEEP` | A collection at depth 32, that is, more than 32 nested collections. |
| `TRAILING_DATA` | 6 or more bits left after the geometry, or a 1 bit in the padding. |
| `WRONG_TYPE` | A line was asked for (section 18) and the header's type isn't LineString. Checked after the header's own checks and after the check is verified. |
| `LIMIT_EXCEEDED` | The string is valid or not, but it's longer, or holds more, than this decoder was told to take. See below. |

Where this document lists two checks at the same point, the first one listed comes first. The code depends only on the string and on what the caller asked for (a required check, a line, limits): a decoder that keeps state between calls must give the same code whatever it decoded before.

Every cut of a valid string without a check is `TRUNCATED`: a count that the cut left too large for what remains is the same accident as a field that runs off the end, and gets the same code.

**A decoder's own limits.** A decoder may refuse a string longer than it's willing to read, and may stop when a string holds more than it's willing to build. It reports `LIMIT_EXCEEDED`, the one code that isn't a property of the string: with other limits the same string may decode. The decoders in this repository take two limits from their caller, and they must agree on them like on everything else, so the limits are defined here:

- **`maxLength`**, the most characters a string may have, counted as the bytes of the string in UTF-8. It's checked first of all, before the characters are looked at, so a string over it is `LIMIT_EXCEEDED` whatever it holds. The empty string is `TRUNCATED` at any limit.

  A valid string is ASCII, one byte a character, so for it the count is its number of characters. The unit only matters for a string with a character outside ASCII, which is `BAD_CHARACTER` at any length a decoder takes: counted in UTF-8 bytes, it's `LIMIT_EXCEEDED` when those are more than the limit. `é` is 2 bytes and U+1F600 is 4, so at `maxLength` 1 the string `é` is `LIMIT_EXCEEDED`, and at 2 it's `BAD_CHARACTER`. A language whose strings count something else, UTF-16 units in JavaScript and Java or code points in Python, counts the UTF-8 bytes itself, and an unpaired surrogate counts 3, the bytes of the U+FFFD that stands for it in UTF-8. Bytes are the unit because Rust, C, Go and SQL keep a string as its UTF-8 bytes and know how many there are without reading them. The others need to count them only for a string with a character outside ASCII, which the decoder refuses anyway, so it can do that when it finds the character, and a string it reads costs nothing more. Before this was written down, the JavaScript decoders counted UTF-16 units, the Python ones and PL/pgSQL code points, and the rest bytes, so `é` at `maxLength` 1 got a different code in different languages.
- **`maxPositions`**, the most a string may hold. A decoder keeps a count that starts at 0 and refuses with `LIMIT_EXCEEDED` as soon as the count is above the limit. The count grows:
  - by 1 where each geometry begins: the string's own geometry before the first bit of its body is read, and each member of a collection right after its 3-bit type has been read and found not to be 7. A collection counts before its depth is judged, so the 33rd nested collection is `TOO_DEEP` only if the limit allows 33;
  - by 1 where each polygon begins, before the bit that says whether a ring count follows;
  - by 1 for the position of a Point that has one, after the bit that says so;
  - for each path, by `1 + m`, plus 1 more if the path is closed: 1 for the path itself and 1 for each of its positions. This happens once, when the path's count `m` has been read and has passed the rules about it (`COUNT_TOO_LARGE`, `EMPTY_CLOSED_PATH` and the bounds rule of section 15), and before its first position is read. A path of no points counts 1.

  A string that decodes has counted its positions as they are in the result, the repeated first position of a closed path included, plus its paths, polygons and geometries, which take memory even when they're empty. A LineString of `n` positions counts `n + 2`, and the same line read as a line (section 18) counts the same. A Polygon counts 2 before its first ring, 1 as a geometry and 1 as a polygon, so an empty Polygon holds 2.

Because a path counts before its positions are read, a string that holds too much is refused at the count that says so, without the work. The bounds rule still comes first there: a count that the rest of the string can't hold is `TRUNCATED` at any limit. Nothing else changes order. The header, the check and `WRONG_TYPE` come before any count, and each rule of the body keeps its place between the counts around it.

The defaults are `2^24` characters (16,777,216) and `2^20` positions (1,048,576), and the JavaScript decoders take no string of more than `2^28` characters whatever the caller asks, because they keep bit positions in 32-bit integers. Section 22 has what the defaults bound and when to change them. `vectors/` has cases with these limits set; a decoder without them skips those cases.

**Encoders** don't use these codes. What an encoder refuses is in section 16.2.

**Binary values** (section 23) are refused with the same codes by the same rule. Five rows of the table count characters and read differently for bytes: `TRUNCATED`, `CHECKSUM`, `TRAILING_DATA` and `LIMIT_EXCEEDED` as section 23.4 has them, and `BAD_CHARACTER` never, because a byte can be anything. A conversion between the forms refuses what the decoder of the form it reads refuses, with the same code (section 23.6). No new code was added for the binary form.

`vectors/invalid.json` holds refused strings with their codes, and both JavaScript decoders and the Python one in `reimpl/` give the same code on every one. `src/js/test/fuzz.test.js` with `GEOTINI_FUZZ=1000000` decodes 1,000,000 random, mutated and cut strings in random order through `decode` and `decodeLine`, with valid long and short strings decoded in between, and builds 40,000 more field by field (a header, a first position, a Rice parameter anywhere in its range, then runs of zeros around each class limit), each cut at every length. The two JavaScript decoders give the same geometry or the same code on every one, with the default limits and with a `maxPositions` drawn for each string. In strings whose header doesn't say a check follows, refusals other than `TRUNCATED` and `TRAILING_DATA` keep their code with characters appended. A check is the last characters of a string, so appending to a string with one changes what's verified: `7qEXQME3Q` is `UNSUPPORTED_VERSION` and `7qEXQME3QA` is `CHECKSUM`.

---

## 15. The bounds rule and allocation

Every count is checked against `bitsLeft`, the number of bits left after the count itself, up to the end of the string or the start of the check, padding included:

- **Point count** `m > 0` of a path:
  - In split modes (2, 3, 5), refuse with `TRUNCATED` if `m - 1 > bitsLeft`. Every step takes at least one bit, the class of its `z1`. The one exception is a closing corner under `k2 = -1`, which takes none, and the block it's in spends at least two bits on its parameters. So no valid path has more steps than bits.
  - In paired modes (0, 1, 4), refuse with `TRUNCATED` if `m - 1 > 4 * bitsLeft`. The cheapest block is an all-zero one (`k = -2`), and its parameter takes at least 4 bits for up to 16 points.
- **Container counts** (lines of a MultiLineString, polygons of a MultiPolygon, rings of a Polygon, members of a GeometryCollection): refuse with `TRUNCATED` if `n * 4 > bitsLeft`, since every part takes at least 4 bits. For a ring count, this comes before the `NON_CANONICAL` check for `n = 1`.

A count that passes is read on, even if what follows is too short for it; the string is then refused by whatever rule it breaks first. So the rule is checked where the count is, with these exact comparisons, and not left to the reads that follow.

Geotini has no run-length codes, no back-references and no dictionary, so a decoder's output and its running time are both linear in the length of the string: at most 24 points per character in any mode.

**Allocation.** The bounds rule limits what a valid string can hold, not what a decoder may reserve before it reads the elements. A string can pass the rule at every level at once and be refused right after its counts: up to 32 collections, a MultiPolygon, a polygon's rings and a path can all hold counts near their limits before any member is read. A decoder must not reserve memory for all of them up front. From a count it may reserve at most:

- `min(n, 1,024)` parts for a collection or a polygon's rings;
- `min(n, 1,024)` parts, or all `n` if `n * 32 <= bitsLeft`, for a MultiLineString or MultiPolygon;
- `min(m + 1, 65,536)` positions for a path, or all of them if `v * m <= bitsLeft`, where `v` is the number of values in a position of this string: 2, 3 with `Z`, 4 with `Z` and `M`.

It then grows the output as elements are decoded. A decoder may be stricter, and one with a limit on positions (section 14) counts a path against the limit before it reserves anything for it.

The path rule is one value per bit left. A decoder that keeps a path as doubles in one array reserves at most 8 bytes per bit that way, 48 MB for a megabyte of characters, whatever a position holds. Before, the rule was `2m <= bitsLeft` for every string, and the same megabyte made such a decoder reserve 97 MB when its positions had `Z` and `M`. This keeps what a refused string can cost below a fixed amount plus a multiple of its length, at any depth.

The exception for a path whose values fit the bits left is there for speed on valid strings: real paths take more than a bit per value, so they're sized once and never grown. With every path capped at 65,536 positions instead, the JavaScript decoder took 27 to 30% longer on lines of 200,000 positions, and 3 to 4% longer on lines of 100,000 with `Z`. A path of up to 65,536 positions never uses the exception.

---

## 16. Encoders and canonical form

### 16.1 What every encoder must do

These aren't choices. A decoder refuses a string that does otherwise.

- Round with Google's rule, half away from zero (section 17).
- Give every position of the string the same number of values, 2, 3 or 4, and set `hasZ` and `hasM` from that number. A string without a position has neither.
- Mark a path closed if and only if it isn't a MultiPoint's, it has more than one position, and its first and last positions are equal in every coordinate after rounding. The last position is then left out of the coded points.
- Set `openRings = 1` if and only if at least one ring in the string isn't closed. An empty ring isn't closed.
- Set `wide = 1` if and only if section 10 requires it.
- Use the short header whenever there are no options and the precision is 5, 6 or 7, and every other shortest form that section 14 lists under `NON_CANONICAL`. For positions that means: a position after the first is the single bit `0` when it equals the last one, and otherwise a jump of the smallest width, `L = max(bitlen(a), bitlen(b))`; a sized number has `len = bitlen(z)`. In an ordinary string the jump values are `a = zig32(i32(lat - lastLat))` and `b = zig32(i32(lng - lastLng))`, and in a wide string the zigzag of the exact differences.
- Write mode 0 for a geometry none of whose paths has a step, and predictor bit 0 for `Z` and `M` in a string none of whose paths has a step.
- Write a line the same way whichever function it came through: the points of a line and the LineString with those positions are the same geometry and get the same string.

### 16.2 What every encoder must refuse

- A coordinate that isn't a finite number, or whose rounded integer is outside `[-2^50, 2^50]`. This holds for latitude, longitude, `Z` and `M`, at any precision.
- A position with fewer than 2 or more than 4 values, and a string whose positions don't all have the same number of values.
- A precision, `zPrecision` or `mPrecision` that isn't an integer from 0 to 15.
- More than 32 nested collections.
- A path with more than 134,217,719 coded points, or a container with more parts than that.
- Anything that isn't one of the seven geometry types. Whether an encoder unwraps a GeoJSON Feature to its geometry is up to its API; the JavaScript one does.

These are errors of the caller's input, reported the way the language reports them. They have no codes in this format.

### 16.3 Coding choices

Three things about a string are left to its encoder, and every choice gives a valid string that decodes to the same geometry:

- the mode of each geometry that has a step (section 9);
- the Rice parameters of each block (section 8), among those the block's values allow;
- the predictor bit of each extra coordinate, in a string that has a step.

Nothing else is. A valid string is its geometry, its header options (the precisions and the kind of check) and these choices: written again from the three, bit for bit the same string comes out. `vectors/decode.json` and the property tests of the JavaScript package check that on every valid string they have. `src/js/test/canonical.test.js` with `GEOTINI_FUZZ=4000000` damages valid strings 4,000,000 times: about a quarter of the results still decode, about half of those aren't canonical, and every one comes out the same when written again.

### 16.4 The canonical encoder

The canonical encoder makes the coding choices with the rules below. It's normative: for the same geometry, precisions and kind of check, every implementation of it writes the same string, and `vectors/encode.json` holds strings it must reproduce exactly. It uses integers only. In the JavaScript package it's `favor: "size"`. Where an implementation lets its caller leave out `zPrecision` or `mPrecision`, the one left out is `precision`, as it is in `vectors/encode.json`.

It's a greedy encoder: it takes the cheapest mode for each geometry in turn and the cheapest parameter for each block in turn, without looking ahead. Its string isn't always the shortest there is. A string that pays more for one block's parameter to pay less in the blocks after it can be shorter.

**Costs**, in bits:

- A parameter `k` after the carried `prev`: `pbits(k, prev, far) = zig(k - prev) + 1` if `zig(k - prev) < 8`, else `far`, where `far = 8 + width` (13, or 14 for the paired modes of a wide string and for extra coordinates).
- A Rice-T6 value `z` with parameter `k`: with `q = floor(z / 2^k)`, `rbits(z, k) = q + 1 + k` if `q < 6`, else `2 * (bitlen(q - 2) - 1) + 5 + k`.
- A mode: 2, 2, 2, 3, 4 and 4 bits for modes 0 to 5.

The cost of a mode is a sum over every block of a geometry. For a geometry of tens of millions of points it passes `2^32`: in a mode that doesn't suit the data, one value can cost 67 bits in an ordinary string and 109 in a wide one. Keep the sums in 64-bit integers or in doubles. A sum that wrapped would pick another mode, and the string would be another string.

**The parameter of a block** is the candidate with the lowest cost, and the smallest candidate among those with the lowest cost. The candidates and their costs depend on what the parameter codes:

- A paired block (modes 0, 1 and 4), whose values are the `z1` and `z2` of its `cnt` points, with `prev = k1`:
  - if every value is 0: `k = -2`, which costs `pbits(-2, prev, far)`;
  - otherwise `k = -1`, the sparse block, which costs `pbits(-1, prev, far) + cnt`, plus, for each point that isn't `(0, 0)`, `rbits(z1, 0) + rbits(z2', 0)` with `z2' = z2 - 1` if `z1 = 0` and `z2` otherwise;
  - and in both cases every `k` from 0 to `kMax`, which costs `pbits(k, prev, far)` plus `rbits(z, k)` for each of the `2 * cnt` values.
- `k1` of a split block, whose values are the `z1` and `z2` of step 1 (if the block has it) and the `z1` of every other step that isn't a closing corner, with `prev = k1`: every `k` from 0 to 24, which costs `pbits(k, prev, 13)` plus `rbits(z, k)` for each value.
- `k2` of a split block, whose values are the `z2` of every step that's neither step 1 nor a closing corner, and both values of the closing corner, with `prev = k2`: `k = -1` if every value is 0, which costs `pbits(-1, prev, 13)`; and every `k` from 0 to 24, as for `k1`.
- `ke` of an extra coordinate's block, whose values are its `cnt` values, with `prev = ke[d]`: `k = -1` if every value is 0, which costs `pbits(-1, prev, 14)`; and every `k` from 0 to 52, which costs `pbits(k, prev, 14)` plus `rbits(z, k)` for each value.

A parameter a block doesn't read (section 8.3) isn't chosen and costs nothing. After each block the carried parameters change as in decoding: `k1` and `k2` become `max(0, k)` of what was written.

**The predictor bit of an extra coordinate** `d` is chosen once, before anything is written, over every path of the string in order. For each path, with `pv = 0` at its start, and for each of its steps, with `dv` the change of the coordinate's integer from the previous coded point:

```
c0 += bitlen(zig(dv))
z   = zig(dv - pv)
c1 += bitlen(z)
pv  = dv
```

`pred_d = 1` if `c1 < c0` and every `z` was below `2^53`; otherwise 0. A string without a step gets 0.

**The mode of a geometry** is chosen when the geometry is reached, with the `k1` and `k2` carried from what was written before it:

- If none of its paths has a step, the mode is 0.
- Otherwise, for each mode from 0 to 5 that can write every path of the geometry (section 10: in a wide string, a split mode needs every step within 32 bits, and modes 1 and 4 need every value below `2^53`), compute its cost: the bits of the mode, plus the cost of every block of every path, in order. The cost of a block is the lowest cost found above for its parameter; for a split block it's the lowest for `k1` plus the lowest for `k2`, each only when the block reads it. The parameters are carried from block to block and from path to path as they would be if this mode were written, starting for every mode from the `k1` and `k2` carried into the geometry. Closed bits, counts, positions and extra coordinates aren't counted; they cost the same in every mode.
- The mode is the one with the lowest cost, and the lowest-numbered among those.

The values a mode writes for a path are the ones its decoding rule (section 9) turns back into the path's steps: for each step, run the predictor exactly as a decoder would, and write the difference it leaves. In an ordinary string a step is the difference wrapped to 32 bits, `da = i32(lat[i] - lat[i-1])` and `db = i32(lng[i] - lng[i-1])`, and every value is wrapped the same way, `zig32(i32(da - va))` in mode 1 for example, so that a decoder's wrapping sums arrive at the same integers. In a wide string the steps are the exact differences. A step has exactly one set of values in each mode that can write it, so nothing here is a choice.

Then the string is written: the header, the body with these choices, and the check if one was asked for.

### 16.5 Canonical form

A string is **canonical** when it's what the canonical encoder writes for the geometry it decodes to, at the string's own `precision`, `zPrecision` and `mPrecision` and with its own kind of check. To test a string or to make it canonical: decode it, encode the result with the canonical encoder at those settings, and compare. In JavaScript that's `canonical(str)`, and a string is canonical when `canonical(str) === str`.

- Every valid string has exactly one canonical string, and the canonical string of a canonical string is itself.
- Two canonical strings with the same precisions and kind of check are equal if and only if they decode to the same geometry: the same types, the same structure and the same integers.
- A valid string that isn't canonical is still valid. Decoders accept it and must not refuse it for that.

**One string per geometry needs fixed settings.** The precisions and the kind of check are part of a string, and its canonical string keeps them. So a geometry has a canonical string at every setting that can hold it. An empty Point has 48, one for each of the 16 precisions and 3 kinds of check, and so has `Point [0, 0]`. `Point [0, 0, 0]` has 768 and `Point [0, 0, 0, 0]` has 12,288, and each of them decodes to the same GeoJSON as the others. Whoever writes a string picks its settings.

Wherever a string stands for its geometry (a cache key, an allow-list, a set that removes duplicates, a signature over the text), fix the settings yourself: decode the string, then encode the result with the canonical encoder at the precisions and the kind of check your application uses. In JavaScript that's `canonical(str, { to: settings })`. Two such strings are equal if and only if their geometries are equal at those precisions, whatever settings and coding choices they arrived with. `canonical(str)` without a target is enough only where every string was written at the same settings.

### 16.6 Other encoders

An encoder that makes other coding choices is conforming as long as its strings are valid and follow 16.1 and 16.2. The JavaScript package has two: its default, which picks modes from samples and parameters from estimates and is 5 to 17 times faster than the canonical encoder, for strings about 1% longer, and `favor: "speed"`. What they write can change between releases. `vectors/encode-informative.json` records what they write today, for implementations that want to match them; it isn't normative.

For wide strings and strings with `Z` or `M`, the JavaScript encoders all use the canonical encoder.

---

## 17. Quantization and dequantization

- **Encode**: for a coordinate `x` (an IEEE-754 double) and precision `p`, compute the double product `v = x * 10^p` (one correctly rounded multiplication; `10^p` is exact for these `p`), then round `v` to the nearest integer, half away from zero: `q = sign(v) * floor(|v| + 1/2)`, taken exactly. A zero is written as 0, never as a negative zero.
- **Rounding exactly.** `floor(|v| + 0.5)` computed in doubles is wrong: `0.49999999999999994 + 0.5` rounds to 1. Use a rounding function that's exact on doubles (JavaScript `Math.round` on `|v|`, C `round`, Rust `f64::round`), or add the largest double below one half instead: `floor(|v| + 0.49999999999999994)` gives the right integer for every `|v| < 2^52`, and from `2^52` on `v` is an integer already. Half to even is a different rule: Python's `round`, C#'s default, and PostgreSQL's `round(double precision)` on most platforms, which gives 2 for 2.5 where its `round(numeric)` gives 3. So is half up for negative numbers (Java's `Math.round`).
- **No fused multiply-add**: the product `v` must be rounded to a double before anything is added to it. A compiler that contracts `x * 10^p + 0.49999999999999994` into one fused multiply-add skips that rounding and gets a different integer for products within an ulp of .5 (48.05 at precision 1 becomes 480 instead of 481). Go may fuse on arm64, ppc64le, s390x and riscv64 unless the product is converted explicitly (`float64(x * f) + h`). C and C++ need `-ffp-contract=off` or the equivalent. JavaScript, Python and Rust never fuse on their own. The same applies to every other multiply followed by an add or subtract in this spec.
- **No extended precision**: the product and the division below are IEEE-754 double operations, each rounded to a double before it's used. On 32-bit x86 the x87 unit keeps intermediate results with a 64-bit mantissa (C's `FLT_EVAL_METHOD` is 2 there). The product then isn't rounded before the half is added, and of the coordinates that have one decimal more than the precision and end in 5, 43 to 49% round the other way (48.05 at precision 1 becomes 480 again). The quotient of a decode, rounded twice, is a neighbouring double for about 1 integer in 4,000 at precisions 6 and 7. Compile for SSE2 (`-msse2 -mfpmath=sse`; x86-64 does by default), or store every result in a `double` variable and build with `-ffloat-store`. These numbers come from an emulation of the x87 arithmetic, not from such hardware.
- **Decode**: divide, `q / 10^p`, as one correctly rounded IEEE-754 division. Never multiply by a reciprocal. A zero integer gives `+0`: a decoder never returns `-0`. The doubles are then exactly what `@duoquote/polytini` gives for `decode(encode(points, p), p)`, compared with `Object.is`.

**What's lossless.** The integers are what a string holds. Decoding a string and encoding the result at the same precisions gives back the same integers, for every integer within `[-2^50, 2^50]`: the division and the multiplication together err by at most a quarter of a unit there. A coordinate with at most `p` decimals survives encoding and decoding exactly as long as its integer is within that range, which limits the coordinates a precision can hold:

| Precision | Largest coordinate | |
|--:|--:|---|
| 0 to 12 | at least 1,125 | the whole globe, and projected coordinates up to `2^50 / 10^p` |
| 13 | 112.58 | every latitude, longitudes within ±112.58° |
| 14 | 11.25 | |
| 15 | 1.12 | |

---

## 18. Axis order and the geometry model

Inside the bitstream, latitude always comes before longitude. The APIs:

- `encode(geometry, options)` and `decode(string)` use GeoJSON order, `[lng, lat]`, then `z` and `m`.
- `encodeLine(points, options)` and `decodeLine(string)` use polyline order, `[lat, lng]`, then `z` and `m`, for a single LineString. `decodeLine` refuses any other type with `WRONG_TYPE` (section 3). `encodeLine(points)` and `encode` of the LineString with the same positions write the same string (section 16.1).

The format doesn't care what the two axes mean. "Latitude" is the second GeoJSON value and "longitude" the first; projected coordinates in metres work the same, usually as a wide string (section 10).

**Against GeoJSON (RFC 7946).** Geotini holds geometries, and what it accepts is wider than the RFC in some places and narrower in others:

- It has no Feature, FeatureCollection, properties, `bbox` or `crs`. A geometry is all a string holds.
- A position has 2, 3 or 4 values, the same number everywhere in a string. The fourth is `M`. The RFC allows a third and discourages more.
- A Point can be empty (`"coordinates": []`), a LineString can have 0 or 1 positions, and a ring can have any number of positions and needn't be closed. The RFC asks for 2 or more positions in a line and for closed rings of 4 or more.
- Rings keep the winding order they came with. Nothing is rewound, and geometries that cross the antimeridian aren't cut.
- Coordinates aren't checked against the globe. A string can hold a latitude of 500.
- Coordinates are rounded to the precision. Two positions that round to the same integers become equal, so a ring whose last position rounds onto its first becomes closed.

**Against WKB and PostGIS.** The seven types are the ones WKB and GeoJSON share, and most geometries pass between them unchanged. Where they don't:

- A position with `M` and no `Z` (XYM) has no form in version 1: `hasM` without `hasZ` is reserved (section 19). A writer refuses it, or writes a `Z` it made up and says so in its documentation. The PostgreSQL extension in this repository refuses it.
- An empty geometry doesn't keep its dimensions. `POINT Z EMPTY` and `LINESTRING ZM EMPTY` come back as `POINT EMPTY` and `LINESTRING EMPTY`, because a string without a position has neither `hasZ` nor `hasM` (section 16.1).
- The SRID isn't stored. Keep it next to the string.
- A MultiPoint can't hold an empty point: its points are the positions of one path (section 4), and a position always has values. A writer refuses such a MultiPoint.
- A string can hold parts with nothing in them: a ring of no positions (`Polygon [[]]` as GeoJSON) and a polygon of no rings in a MultiPolygon (`MultiPolygon [[]]`). Other formats and the libraries that read them differ on these, and some refuse them. Check for empty parts before passing a geometry on.
- Curves, surfaces, triangles and the other WKB types aren't among the seven and can't be written.

---

## 19. Versioning and extensibility

This is format version 1. Its common headers spend no bits on a version number. Five hooks are reserved, and a version 1 decoder refuses each with `UNSUPPORTED_VERSION`:

1. Leading bits `1111` (first characters `8`, `9`, `-`, `_`), for a later header or layout.
2. The short precision-7 codes `110101` to `110111` (first characters `1`, `2`, `3`).
3. Type 7, in the extended header or as a collection member.
4. The `check` field `11`, for another kind of check or a second group of options.
5. `hasM = 1` with `hasZ = 0`, for positions with `M` and no `Z`.

Hook 4 is the `check` field itself and is judged first. Hook 5, and hook 3 when it's the header's type, are judged after the check has passed (section 3).

What a later version takes on with each of them:

- Hooks 1, 2 and 4 are judged from the first three characters alone. A version 1 decoder answers `UNSUPPORTED_VERSION` whatever base64url characters follow, so the layout behind them is free.
- Hook 5, and hook 3 as the header's type, are in an extended header whose `check` field a version 1 decoder acts on first. A later string that uses one of them with `check = 01` or `10` must end in the version 1 check, the same CRC over the same characters in the same place. Otherwise a version 1 decoder calls it `CHECKSUM`, which reads as damage and not as a newer string. With `check = 00` such a string is `UNSUPPORTED_VERSION`, except for a caller that requires a check, who gets `CHECKSUM`.
- Hook 3 as the type of a collection member is reached only after everything before it has decoded as version 1, in a string whose check, if it has one, has passed.
- The mode code has no spare value. `00`, `01`, `10`, `110`, `1110` and `1111` are modes 0 to 5, so a seventh mode needs hook 1 or hook 4.
- No version 1 string starts with `-` or `_`, which is handy on a command line. Both characters belong to hook 1, and a later layout that uses them gives that up.
- Only these five hooks are reserved. Whatever else a version 1 decoder refuses, it refuses with another code, and to it such a string is damaged or written wrongly. A later version shouldn't give those strings a meaning.

**The binary form** (section 23) has the same header, so the five hooks are the same bits there and a version 1 decoder of values refuses each with `UNSUPPORTED_VERSION`. Section 23.4 says what a later version takes on with them in a value. The form itself is part of version 1 and uses none of the hooks: a decoder that doesn't have it is still a complete version 1 decoder, and no string says whether a value of it exists. A later version that changes what a string is has to say what becomes of its value, since each valid string has exactly one (section 23.5).

Package versions are separate from the format version: each implementation has its own (see RELEASING.md).

---

## 20. Worked examples

Each string below is the canonical one (section 16.4), and the bits below it are that string, field by field. `src/js/test/spec.test.js` checks both against the code, and `node src/js/scripts/example.js` prints them.

### 20.1 A Point

`{"type":"Point","coordinates":[13.40495,52.52001]}` at precision 5 is `DZqSC6hPP`: 9 characters, 54 bits, no padding.

```
0000                        header: Point, p5 (4 bits)
1                           point present (1 bit)
101100110101001001000001    lat 5252001 + 6500000 = 11752001 < TA=15554431 -> 24 bits
0111010100001001111001111   lng 1340495 + 14000000 = 15340495 < TB=31108863 -> 25 bits

000011 011001 101010 010010 000010 111010 100001 001111 001111
D      Z      q      S      C      6      h      P      P
```

### 20.2 A LineString

Google's example line `[[-120.2,38.5],[-120.95,40.7],[-126.453,43.252]]` at precision 5 is `JXO9tgHjZgAJOtsCSe-KJgFAo4`: 26 characters, 153 bits.

```
0010                        header: LineString, p5
01                          mode 1 (d2)
0                           open (closed=0)
1011                        count m = 3 (3 + 8 = 11)
100111011110110110110000    P0 lat 3850000 + 6500000 = 10350000 (24 bits)
0000111100011011001100000   P0 lng -12020000 + 14000000 = 1980000 (25 bits)
00000000 10010              k: 3 -> 18 (long form: 8 zeros + 5-bit 18)
01                          step 1: z1 = zig(220000) = 440000 -> q1 = 1 (class 1)
1                           step 1: z2 = zig(-75000) = 149999 -> q2 = 0 (class 0)
101011011011000000          field1 = 440000 - 262144 = 177856 (18 bits)
100100100111101111          field2 = 149999 (18 bits)
1                           step 2: d2lat = 255200 - 220000 = 35200, z1 = 70400 -> q1 = 0
0001                        step 2: d2lng = -550300 - (-75000) = -475300, z2 = 950599 -> q2 = 3
010001001100000000          field1 = 70400 (18 bits)
101000000101000111          field2 = 950599 - 3*262144 = 164167 (18 bits)
(3 zero pad bits -> 156 bits = 26 chars)
```

The mode is 1 because it's the cheapest. Counting the mode's own bits and its one block, mode 1 costs 95 bits, modes 0 and 4 cost 97, and the split modes 108 to 112. The parameter is 18 because no other costs less for the block's four values: 13 bits for the long form, which every parameter from 7 up needs after 3, and 80 for the values, against 81 with 19 and 84 with 17.

### 20.3 A Polygon with a hole, mode 3 (ortho)

```json
{"type":"Polygon","coordinates":[
  [[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],
  [[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}
```

At precision 5 this is `TKxjLqBqz8ABYgECRc8-ULQIUA`: 26 characters, 151 bits.

```
0100                        header: Polygon, p5
110                         mode 3 (ortho)
0                           not a single ring
1010                        2 rings (2 + 8 = 10)
1100                        ring 1: m = 4 coded points (the closing point is left out)
011000110010111010100000    ring 1 P0 lat 0 + 6500000 = 6500000 (24 bits)
0110101011001111110000000   ring 1 P0 lng 0 + 14000000 = 14000000 (25 bits)
0000001                     k1: 3 -> 6 (dk = +3, zig = 6)
01                          k2: 0 -> -1 (every minor value of the block is 0)
1 0001                      step 1 (k1=6, k1=6): (da=0, db=100) -> z=(0, 200), q=(0, 3): classes 0 and 3
000000 001000               fields: 0 and 200 - 3*64 = 8 (6 bits each); sets U=(0,100), V=(-100,0)
0001 001000                 step 2 (k1=6, z2 left out): dM=+100, z1=200 (class 3, field 8), err=0
                            step 3 (closing corner, m=4): the parallelogram (0,-100), k2=-1 -> 0 bits
1011                        ring 2: m = 3 coded points (a triangle)
1 00111                     P0 jump: width L = 8 (7 + 1)
10011111                    dlat = 20 - 100 = -80 -> zig = 159 (8 bits)
00101000                    dlng = 20 - 0 = +20 -> zig = 40 (8 bits)
01                          k1: 6 -> 5 (dk = -1, zig = 1)
01                          k2: 0 -> -1
1 01                        step 1 (k1=5, k1=5): (0, 20) -> z=(0, 40), q=(0, 1)
00000 01000                 fields: 0 and 40 - 32 = 8 (5 bits each)
01 01000                    step 2 (k1=5, z2 left out): dM=+20, z1=40 (class 1, field 8), err=0
(5 zero pad bits -> 156 bits = 26 chars)
```

The second ring starts with a jump from where the first ring's last coded point was, `(100, 0)`, not from its closing point.

The JavaScript default encoder (section 16.6) picks other Rice parameters here, `k1 = 4` for both rings and `k2 = 0` in the second, and writes `TKxjLqBqz8AWAhCAYVzz5RyEHA`, 153 bits. That string is valid and decodes to the same polygon. It isn't canonical: `canonical()` of it is the string above.

### 20.4 A MultiPolygon

```json
{"type":"MultiPolygon","coordinates":[
  [[[2.3522,48.8566],[2.3532,48.8566],[2.3532,48.8572],[2.3522,48.8566]]],
  [[[2.3541,48.857],[2.3546,48.857],[2.3546,48.8575],[2.3541,48.8575],[2.3541,48.857]]]]}
```

At precision 5 this is `bVutuzxsmyoBYgEPHJye0tAkZA`: 26 characters, 152 bits.

```
0110                        header: MultiPolygon, p5
110                         mode 3 (ortho)
1010                        2 polygons
1                           polygon 1: a single ring
1011                        ring 1: m = 3 coded points
101011011011101100111100    P0 lat 4885660 + 6500000 (24 bits)
0110110010011011001010100   P0 lng 235220 + 14000000 (25 bits)
0000001                     k1: 3 -> 6 (dk = +3, zig = 6)
01                          k2: 0 -> -1
1 0001 000000 001000        step 1 (k1=6, k1=6): (0, +100) -> z=(0, 200), q=(0, 3), fields (0, 8)
01 111000                   step 2 (k1=6, z2 left out): dM=+60 -> z1=120 (q=1, field 56), err=0
1                           polygon 2: a single ring
1100                        ring 1: m = 4 coded points
1 00111 00100111 10110100   jump (-20, +90) -> zig=(39, 180) in 8 bits
1                           k1: 6 -> 6 (unchanged)
01                          k2: 0 -> -1
1 01 000000 100100          step 1 (k1=6, k1=6): (0, +50) -> z=(0, 100), q=(0, 1), fields (0, 36)
01 100100                   step 2 (k1=6, z2 left out): dM=+50 -> z1=100 (q=1, field 36)
                            step 3 (m=4, closing parallelogram): k2=-1 -> 0 bits
(4 zero pad bits -> 156 bits = 26 chars)
```

The mode is chosen once for both polygons: ortho costs the least over the two rings together.

---

## 21. Conformance strings

A few short canonical strings to start with, at precision 5 unless stated. `vectors/` has thousands more, with error codes for the invalid ones.

| String | Geometry |
|---|---|
| `A` | empty `Point` |
| `Cxl1A1Z-A` | `Point [0, 0]` |
| `D2QXD4XuAA` | `Point [-180, -90]` |
| `wvwfrf5qsDv8` | `Point [180, 90]` at precision 7 |
| `DZqSC6hPP` | `Point [13.40495, 52.52001]` |
| `HAZGCClk6a` | `Point [13.404954, 52.520008]` at precision 6 |
| `4EBt5mwg` | `Point [13.4, 52.5]` at precision 2 |
| `4LBbvrwgDd9eEA` | `Point [500, 500]`, wide |
| `4MQLAZGCClk6aKrI` | `Point [13.404954, 52.520008, 34.5]` at precision 6, `zPrecision` 1 |
| `4MFgMjBBSydNAh6svhg` | `Point [13.404954, 52.520008]` at precision 6 with the full check |
| `4MDgMjBBSydNArK` | the same `Point` with the short check |
| `IQ` | empty `LineString` |
| `ISzHfA1yYg` | `LineString [[1, 2]]` |
| `IyzHfA1yYg` | `LineString [[1, 2], [1, 2]]` (closed, `m = 1`) |
| `IUxl1A1Z-Aeg` | `LineString [[0, 0], [0.00001, 0.00001]]` |
| `4lAse_qGNkbvrwmTAACAAKJHC` | `LineString [[500000.25, 5340000.5], [500012.75, 5340007], [500025.25, 5340013.5], [500037.75, 5340020]]` at precision 2: projected metres, wide |
| `QQ` | empty `Polygon` |
| `TcscPQarw4FggA4` | `Polygon [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]]` (ortho) |
| `5Khq2MuoGrPwABFoAAIagMNQA` | `Polygon [[[0, 0], [1, 0], [1, 1]]]` (`openRings`) |
| `kUljLqBqz8AmHg` | `MultiLineString [[[0, 0]], [[0.00001, -0.00002]]]` |
| `pA` | empty `GeometryCollection` |
| `pQsx3wNcmICKAElhqAhqA` | `GeometryCollection [Point [1, 2], LineString [[1, 2], [3, 4]]]` |

Some strings that decoded in earlier drafts and are refused now, each a second spelling of a string above:

| String | Refused with | Why |
|---|---|---|
| `4KQI` | `NON_CANONICAL` | an empty `Point` with `hasZ` |
| `JSzHfA1yYg` | `NON_CANONICAL` | `LineString [[1, 2]]` with mode 1 |
| `IWxl1A1Z-ABJU` | `NON_CANONICAL` | an open `LineString` whose last point repeats its first |

---

## 22. Security considerations

A geotini string is input like any other. What a decoder of untrusted strings should know:

- **Size.** A string expands by at most 24 positions per character, so the output is bounded by the input. The bound is large, though. A valid string of a million characters can hold 24 million positions. Decoding one took 1.8 GB of arrays in JavaScript, 74 bytes a position, and between 0.5 and 3.7 GB in the other decoders it was measured on. With `Z`, one and a half million characters ran Node out of memory. So a decoder of untrusted strings needs limits, and section 14 defines two: `maxLength` on the characters of a string and `maxPositions` on what it holds. With their defaults (`2^24` and `2^20`) one call to a JavaScript decoder builds at most about 95 MB on V8 and 115 MB on JavaScriptCore. Set both lower where you know what to expect: the longest string your application writes, and its largest geometry.
- **Allocation.** A decoder must not reserve memory from a count before it has read what the count stands for, beyond the amounts of section 15. Before the JavaScript decoder followed that rule, a 1 MB string that it refused right after the counts made it reserve up to 600 MB first. With the rule and the limits lifted, the most such a string makes it reserve is 26 MB, and with the default `maxPositions` it is refused at a count with at most 1.5 MB reserved.
- **Time** is linear in the length of the string, and nesting stops at 32 collections, so recursion is bounded. Writing a string again costs more than reading it: the canonical encoder (section 16.4) took about half a microsecond a position in JavaScript, 0.4 to 0.6 seconds for the `2^20` positions the default limit allows. A service that makes canonical strings from untrusted ones should set `maxPositions` to what it expects.
- **The check isn't a signature.** CRC-32C catches accidents. Anyone can compute it, so it says nothing about who wrote a string or whether it was changed on purpose. To authenticate a string, sign it or MAC it outside the format.
- **The check can be dropped.** A string says in its own header whether it has a check. A reader that expects checked strings must require the check (section 12), or a damaged or altered string without one passes.
- **Equal strings, equal geometries.** Two different valid strings can decode to the same geometry, through their coding choices and through their settings: one Point has 48 canonical strings, at 16 precisions and with 3 kinds of check. Compare, deduplicate, cache or allow-list on the canonical string at settings you fix (section 16.5), never on whatever string arrived, and not on its canonical string at its own settings, which the sender chose. Canonical strings compare the geometry at a precision; two inputs that round to the same integers are the same string.
- **Coordinates aren't validated.** A valid string can hold positions off the globe, rings that aren't closed or that cross themselves, and empty parts (section 18). Check what your application needs after decoding.
- **Numbers** that come out are always finite doubles, never NaN or infinity, and at most `2^50 / 10^p` in size.
- **Binary values** (section 23) are input like strings, and everything above holds for them with bytes for characters. Three things differ. A value can make a decoder build 32 positions a byte where a string makes it build 24 a character, and `maxLength` counts bytes, so the same limit lets a third more bits in; `maxPositions` bounds what gets built either way. A value's short check keeps 16 bits where a string's keeps 12. And a value isn't marked: bytes that were never a value can decode as one, the characters of a string among them, and only a required check rules that out (section 23.7). Keep each form in a field of its own type.
- **Strings are plain ASCII** in the base64url alphabet, safe in URLs and JSON without escaping. As file names they need one caution: the alphabet has both cases, so on a file system that ignores case (the default on Windows and macOS) two different strings can be the same name. They can contain any sequence of those characters, including ones that read as words.

---

## 23. The binary form

A string spends a character on every 6 bits. Where bytes can be stored as they are (a `bytea` or `BLOB` column, a Redis value, a field of MessagePack, CBOR or Protocol Buffers, a cache in memory), the same bits take three quarters of the room at 8 to a byte. That's the binary form. It's part of format version 1, and it's optional: an implementation needn't have it, and one that has it follows this section. Nothing here changes a string.

A **binary value**, or just **value** in this section, is a sequence of bytes that holds the bits a string holds: the header of section 3 and the body of sections 4 to 11, bit for bit. Sections 1, 3 to 11 and 15 to 18 and the four checks of section 13 apply to a value as they're written, with "value" read for "string". Only the rules that count characters differ, and every one of them is restated here for bytes:

| | String | Value |
|---|---|---|
| Unit | a character, 6 bits | a byte, 8 bits |
| What a unit can be | 64 characters, any other is `BAD_CHARACTER` | every byte from 0 to 255, so no `BAD_CHARACTER` |
| An extended header needs | 3 characters | 3 bytes |
| Short check | 12 bits of the CRC in 2 characters | 16 bits of the CRC in 2 bytes |
| Full check | the 32 bits of the CRC and 4 zero bits in 6 characters | the 32 bits of the CRC in 4 bytes |
| The CRC covers | the characters before the check | the bytes before the check |
| Shortest with a check | 5 characters (short), 9 (full) | 5 bytes (short), 7 (full) |
| Padding after the geometry | fewer than 6 zero bits | fewer than 8 zero bits |
| `maxLength` counts | characters (the UTF-8 bytes of the string, section 14) | bytes |
| A decoder can be made to build | 24 positions a character | 32 positions a byte |

### 23.1 Bytes and bits

Each byte gives 8 bits, most significant first, and fields of more than one bit are written most significant bit first, as in a string. A value has no marker, no length and no terminator of its own: whatever stores it says where it ends. Every byte from 0 to 255 can occur, so there's nothing to check before reading, and a decoder of values never answers `BAD_CHARACTER`. The empty value, of no bytes, refuses with `TRUNCATED`.

Reading is the reading of section 1. A bit past the end of the value, or with a check past the start of the check, refuses with `TRUNCATED`.

The header is the header of section 3, and the first byte holds its first 8 bits:

| First byte, in hexadecimal | Header |
|---|---|
| `00` to `0f`, `10` to `1f` | Point at precision 5, at precision 6 |
| `20` to `2f`, `30` to `3f` | LineString p5, p6 |
| `40` to `4f`, `50` to `5f` | Polygon p5, p6 |
| `60` to `6f`, `70` to `7f` | MultiPolygon p5, p6 |
| `80` to `87`, `88` to `8f` | MultiPoint p5, p6 |
| `90` to `97`, `98` to `9f` | MultiLineString p5, p6 |
| `a0` to `a7`, `a8` to `af` | GeometryCollection p5, p6 |
| `b0` to `b7`, `b8` to `bf` | LineString p7, Polygon p7 |
| `c0` to `c3`, `c4` to `c7`, `c8` to `cb`, `cc` to `cf`, `d0` to `d3` | Point, MultiPoint, MultiLineString, MultiPolygon, GeometryCollection, each at p7 |
| `d4` to `df` | reserved: `UNSUPPORTED_VERSION` |
| `e0` to `ef` | the extended header |
| `f0` to `ff` | reserved: `UNSUPPORTED_VERSION` |

The 17 bits of the extended header end in the third byte. As in section 3, a decoder reads all 13 bits after `1110` before it judges any of them, so a value whose first 4 bits are `1110` and that has fewer than 3 bytes is `TRUNCATED`. The seven checks of section 3 follow in their order, with step 2 as section 23.2 has it. The rest of section 3 is unchanged.

### 23.2 The check

A value can end in a check of its own bytes. The `check` field of the header means what it means in a string: `00` none, `01` the short check, `10` the full check, `11` reserved. Both kinds use the CRC-32C of section 12, computed over every byte before the check.

- **Full** (`check = 10`): the last 4 bytes hold the 32 CRC bits, most significant byte first.
- **Short** (`check = 01`): the last 2 bytes hold the 16 most significant bits of the CRC, most significant byte first.

When the header says a check follows (section 3, step 2):

1. Refuse with `TRUNCATED` if the value has fewer than 7 bytes for the full check, or fewer than 5 for the short one (3 for the header, the rest for the check).
2. Refuse with `CHECKSUM` if the bytes don't match the CRC.
3. Decode the rest as a value that ends before the check. Reading into the check bytes is reading past the end (`TRUNCATED`), and section 23.3 applies to the bits before them.

A check of whole bytes has no padding bits. So `CHECKSUM` has two causes here where a string has three: the bytes don't match, or the caller required a check and the value has none. Requiring a check works as in section 12 and matters for the same reason. The bits that say a check follows are the 16th and 17th bits of the header, the last bit of the second byte and the first bit of the third, and the check can't protect them.

**It isn't the string's check.** A string's check covers its characters and a value's covers its bytes, and the short one keeps 16 bits where a string keeps 12. The check of a string can't be carried over into its value. How many characters a value's bits make depends on where its geometry ends (section 23.6), and a decoder learns that by reading the body. The check has to be verified before the body is read, so that damage is `CHECKSUM` and nothing else. So a value's check covers what a decoder has in hand, the bytes, and a conversion computes the check again.

**What they catch.** All of this is for a check that's verified, and that means a check the reader requires: damage to the first 3 bytes can turn the header into one without a check, and then nothing is verified (the table below has how often).

The full check sees every change that falls within 4 bytes in a row before the check. So it catches every single wrong byte, and every run of up to 4 wrong bytes. That's 4 bytes and not 32 bits in a row. The CRC takes the bits of each byte least significant first, and a value is read most significant first, so 32 bits in a row in the order of the value can touch 5 bytes: changing a value by `62 95 e3 fd 80`, 33 bits from the first changed one to the last, passes the full check. The guarantee also ends where the check begins. The check holds the CRC's bytes most significant first, so a run of wrong bytes that goes on into the check isn't a run of the CRC's own bits, and some such runs pass. For damage that looks random to the CRC, the full check misses about 1 change in `2^32`.

The short check keeps 16 of the 32 bits. One replaced byte changes the CRC by an amount that depends only on the two bytes and on how many bytes follow before the check, and the 16 bits always change when fewer than 1,137 follow. So a short check that's verified catches every single replaced byte in a value of up to 1,139 bytes, the check included, and every single flipped bit in a value of up to 8,410 bytes. Both numbers are exact. The first replaced byte that keeps the 16 bits has 1,137 bytes after it before the check, and changes by `25`. In a LineString of 1,145 bytes, the sixth byte changed that way gives a value that passes a required short check and decodes to another first point. Further from the check, and for every other kind of damage, a damaged value gets past when the 16 bits happen to match and what's left is still a valid value. How likely a match is depends on the damage. For damage that looks random to the CRC it's 1 chance in 65,536. For one byte replaced at a given distance from the check, it's how many of the 255 other bytes keep the 16 bits there: none with fewer than 1,137 bytes after it before the check, 1 of the 255 with 1,137 and 3 with 8,408.

**Measured.** `src/js/scripts/damage-bytes.js` does for values what `damage.js` does for strings in section 12. It takes the same 665 geometries, writes each as a value without a check, with the short check and with the full one, and damages each in every way there is of six kinds: every byte replaced by each of the 255 others, every bit flipped, every byte dropped, each of the 256 bytes added at every place, every two different neighbours swapped, and every cut. That's 20 to 22 million damaged values for each kind of check. How many of them still decode:

| Damage | No check | Short check | Short check, required | Full check | Full check, required |
|---|--:|--:|--:|--:|--:|
| One byte replaced | 63.7% | 1 in 31,543 | none | 1 in 23,333 | none |
| One bit flipped | 77.2% | 2 of 327,552 | none | 4 of 338,192 | none |
| One byte dropped | 16.1% | none | none | none | none |
| One byte added | 13.2% | 1 in 23,777 | 27 of 10,651,904 | 1 in 21,221 | none |
| Two neighbours swapped | 53.4% | none | none | none | none |
| Cut short | none | none | none | none | none |

- Without a check, most replaced bytes (63.7%), flipped bits (77.2%) and swapped neighbours (53.4%) give another valid value, as they do in a string. A flipped bit does so more often than a replaced byte, because it changes less. Added and dropped bytes do less often, so over all six kinds 38.7% of the damaged values decode: 7,851,311 of 20,296,953.
- All 984 damaged values that got past the full check had their damage in the first three bytes, where it turned the header into one without a check. With the check required, none of 22.2 million got past.
- Of the 781 that got past the short check, 754 did so the same way. With the check required 27 of 21.5 million got past, 1 in 797,827, each an added byte and a match of the 16 bits. A string's short check, with 12 bits, let 1 in 25,502 through.
- No replaced byte and no flipped bit got past a required short check. The longest of these values has 301 bytes with it, well inside the 1,139 above.

### 23.3 The end of a value

After the geometry, a decoder makes the four checks of section 13, in their order. Then fewer than 8 bits may remain before the end of the value (or before the check), and all of them must be 0. Refuse with `TRAILING_DATA` if 8 or more bits remain or any remaining bit is 1.

So the last byte before the check always holds at least one bit of the geometry, and no value ends in a byte of padding. `00` is the empty Point that the string `A` is, and `00 00` is `TRAILING_DATA`.

A value that ends before its geometry does is `TRUNCATED`, and never reaches these checks. Every cut of a valid value without a check is `TRUNCATED`: a cut takes at least 8 bits away, and fewer than 8 of them were padding.

### 23.4 Refusal codes, the bounds rule and the limits

A decoder of values refuses with the codes of section 14 and by its rule: the code of the first rule a value breaks, read from the start one field at a time. Five rows of its table count characters. For a value they read:

| Code | Refused when |
|---|---|
| `TRUNCATED` | The value has no bytes, a read goes past the end (or into the check), an extended header has fewer than 3 bytes, a value with a check has fewer than 5 bytes (short) or 7 (full), or a count is larger than the rest of the value can hold. |
| `BAD_CHARACTER` | Never. |
| `CHECKSUM` | The check doesn't match, or the caller required a check and the value has none. |
| `TRAILING_DATA` | 8 or more bits left after the geometry, or a 1 bit in the padding. |
| `LIMIT_EXCEEDED` | The value has more bytes than `maxLength`, or holds more than `maxPositions`. |

Every other code is given exactly where section 14 gives it.

Because the code is that of the first rule broken, a refusal other than `TRUNCATED` and `TRAILING_DATA` keeps its code when bytes are appended to a value whose header doesn't say a check follows, as long as the longer value is within `maxLength`. The same holds for a string and appended characters.

**The bounds rule** of section 15 is unchanged. `bitsLeft` is the number of bits left after a count, up to the end of the value or the start of its check, padding included, and the comparisons and the allocation rule are the same ones. A value expands by at most 32 positions per byte, which is the 4 per bit of a string.

**The limits.** `maxLength` is the most bytes a value may have. As for a string it's checked first of all, before a byte is looked at, and the empty value is `TRUNCATED` at any limit. `maxPositions` counts exactly as section 14 says. The defaults are the same numbers, `2^24` bytes and `2^20` positions. The JavaScript decoders take no value of more than 201,326,592 bytes (`3 * 2^26`) whatever the caller asks, and refuse a longer one with `LIMIT_EXCEEDED`. That's as many bits as their `2^28` characters.

**A line.** A caller can ask a decoder of values for a line, as section 18 has it for strings: `[lat, lng]` points from a LineString, and `WRONG_TYPE` for any other type, at the same place in section 3.

**Later versions.** Section 19 holds for values, with bytes for characters. The five hooks are bits of the header, so they're reserved in both forms alike. Hooks 1 and 2 are judged from the first byte and hook 4 from the first three, whatever bytes follow. A later value that uses hook 5, or hook 3 as the header's type, with `check = 01` or `10` must end in the version 1 check of section 23.2, over the same bytes in the same place, or a version 1 decoder calls it `CHECKSUM`.

### 23.5 One value for each string

Call the header and the body of a string or of a value its **payload**: the bits from the first one to the last bit of the geometry, `B` of them. After the payload come the padding and then the check.

- A valid string has `ceil(B / 6)` characters before its check, and a valid value has `ceil(B / 8)` bytes before its check. That's what fewer than 6 and fewer than 8 zero bits of padding mean.
- A payload is valid in a string exactly when it's valid in a value. The rules of sections 3 to 13 are about the bits of the payload. Three of them also look at how long the string or the value is, and none of the three decides for a complete payload:
  - The bounds rule compares a count with `bitsLeft`, which counts the padding, and the two forms pad differently. In a complete payload every count passes on the payload's own bits: each step of a split mode, each block of a paired mode and each part of a container takes at least the bits section 15 says it takes, and they're all there.
  - An extended header needs 3 characters or 3 bytes. A payload with one has its 17 bits and at least one bit of body, which is 3 of either.
  - A check needs 3 characters or bytes before it, for the same reason.

So every valid string has exactly one valid value, the one with its payload, and every valid value has exactly one valid string. The two **correspond**. They decode to the same geometry, integer for integer and double for double, and they have the same header options, the same kind of check and the same coding choices.

This is about valid strings and values. The bits of a string that's refused, written 8 to a byte, needn't be refused with the same code, or at all. The string `QS` is a Polygon whose ring count of 1 is written as a count, with 1 bit left: the bounds rule refuses it with `TRUNCATED`. The same bits in the bytes `41 20` leave 5, the count passes, and the value is `NON_CANONICAL`. The string `w` is the header of a Point at precision 7 and nothing more, `TRUNCATED`, and the byte `c0` is that header and two zero bits, a valid empty Point. `vectors/binary-invalid.json` has every such case of `invalid.json`.

What section 16 says about strings then holds for values:

- A valid value is its geometry, its header options and its coding choices (section 16.3), and nothing else: written again from those, the same bytes come out.
- An encoder writes a value directly: the bits it would write for the string, 8 to a byte, the last byte filled with zero bits, then the check of section 23.2. What it must do and must refuse for a string (sections 16.1 and 16.2) it does and refuses for a value.
- The canonical encoder (section 16.4) writes the value that corresponds to its string. A value is canonical when its string is, and the canonical value of a value corresponds to the canonical string of its string, at its own settings or at a target (section 16.5).
- A line and the LineString with its positions give the same value.

### 23.6 Converting between the forms

To turn a string into its value:

1. Decode the string by every rule of this document, with whatever the caller asked of the decoder (a required check, the limits). A string that's refused has no value: refuse the conversion with the same code.
2. Take `B`, the number of payload bits (section 23.5): the bits read from the first one to the last bit of the geometry. The four checks of section 13 read nothing, and the padding isn't part of it.
3. Write the first `B` bits of the string into `ceil(B / 8)` bytes, most significant bit first, and fill the last byte with zero bits.
4. If the header names a check, append the check of section 23.2 of that kind, computed over those bytes.

To turn a value into its string, do the same from the other side. Decode the value by the rules of this section, and refuse with its code a value that's refused. Write its first `B` bits into `ceil(B / 6)` characters and fill the last one with zero bits. If the header names a check, append the check of section 12 of that kind, computed over those characters.

The two are inverses: a valid string turned into a value and back is the same string, and a valid value turned into a string and back is the same value.

**Packing the bits again isn't enough,** in either direction, because nothing marks where the padding starts. A zero bit near the end can be padding or the last bit of a field:

- The values `00` and `c0` are both one byte whose last two bits are 0. The first is the string `A`, an empty Point at precision 5, 5 bits. The second is `wA`, an empty Point at precision 7, 7 bits.
- The strings `4CB28DI` and `4CBa1JU` both have 7 characters whose last two bits are 0. The first is the value `e0 20 76 f0 32`, the Point `[0, 0]` at precision 1 in 40 bits. The second is `e0 20 5a d4 95 00`, the Point `[-180, -90]` at precision 1 in 41 bits.

Only `B` tells them apart, and only reading the geometry gives `B`. So a conversion costs a decode. An implementation needn't build the geometry on the way, as long as it refuses exactly what a decoder refuses, with the same codes. A program that often needs both forms of the same geometries is better off keeping both.

A limit on length counts the form that's read: characters when a string is converted, bytes when a value is. Nothing limits what comes out. A value of 20 bytes converted at `maxLength` 20 gives a string of up to 28 characters, and a decoder of strings with the same limit refuses that string.

In JavaScript these are `toValue(str, options)` and `fromValue(value, options)`, and in the implementations with snake_case names `to_value` and `from_value`.

### 23.7 A value isn't marked

A value doesn't say that it's a geotini value, and nothing in it tells a value from the characters of a string. Whatever stores it has to know which it holds: a column of values is a `bytea` or a `BLOB`, a column of strings is text, and one field holds one form.

A marker was considered and left out. Short values gain the most from this form, and a Point at precision 5 is 7 bytes. One byte of marker is 14% of it, and 3 to 5% of a line of 20 to 30 bytes. A store that mixes kinds of bytes tags them itself, as it does for every other format in it.

The check this section ends on costs more than a marker would. It needs the extended header as well, so a Point at precision 5 with the short check is 11 bytes, 4 more than without it and 2 more than its string without a check, and with the full check it's 13. A check says something a marker can't, that the bytes arrived as they were written, and a reader that requires it refuses the characters of every string. But where all a store needs is to tell values from other things, a field of its own type or a tag of its own is cheaper.

What happens when forms or formats get mixed up, by rule where there is one and measured where there isn't. `src/js/scripts/foreign-bytes.js` prints the measurements. It takes 6,470 valid strings and their values (every string of `vectors/decode.json`, and the test corpus written by both encoders with each kind of check) and writes the 777 geometries of the corpus in other formats.

- **A string given as a value,** its characters as bytes. Every character of the alphabet is a byte below `80`, which starts a short header, so the bytes are read as a geometry without a check. Most are refused, 88% of them with `TRAILING_DATA` or `TRUNCATED`. Some decode, to a geometry nobody wrote, and how many depends on the kind of geometry:
  - Points most. A Point at precision 5 starts with `C` or `D`, and one at precision 6 with `G` or `H`. Those are the bytes `43`, `44`, `47` and `48`, and each starts a Polygon header. Of random Points on the whole globe, 5.3% to 6.2% decode as a value at precision 5, and 1.2% to 2.0% at precision 6, in samples of 100,000 and 200,000. By band of latitude it goes up to 25% at precision 5 (latitudes -60 to -40) and 10% at precision 6 (20 to 40), and down to none in others. Of real Points, airports, ports and points of interest, 0.7% to 5.8% decoded, by set and precision.
  - Lines and polygons rarely: 8 of 1,985 streets, 1 of 1,286 buildings, 2 of 767 lakes, none of 29 GPS tracks, 160 parcels or 242 countries.
  - Of the 6,470 strings above, 4 decode, and 24 of 9,110 more strings of real points, lines and buildings. Those sets are mostly lines, polygons and checked strings, which is why the rate is so much lower than for Points.

  The string `CYlrU1wjl` is a Point at `[0.92517, -32.7711]`, and its nine characters as bytes are a valid Polygon of three points near `[82.2271, 68.29298]`. A decoder that requires a check refuses every string's characters with `CHECKSUM`, because a value with a check starts with a byte from `e0` to `ef`.
- **A value given as a string,** each byte as a character. A byte outside the alphabet is `BAD_CHARACTER`, and 192 of the 256 bytes are outside it. All 6,470 values were refused that way. A value with an extended header always is, since its first byte is `e0` to `ef`. A short value can have all its bytes in the alphabet: `62 50` is a valid value and reads `bP`, which isn't a valid string. So this is very likely and not certain.
- **WKB and EWKB** are never a value. They start with the byte `00` or `01`. The first five bits of both are an empty Point at precision 5, and what's left of the byte is padding. So the only value that starts with `00` is the single byte `00`, since nothing may follow padding, and no value starts with `01`, which has a 1 in it. WKB of any geometry is refused, with `TRAILING_DATA` by a decoder of geometries that was asked for nothing else. Otherwise the code is what the caller's options find first: `LIMIT_EXCEEDED` over `maxLength`, `CHECKSUM` with a check required, and `WRONG_TYPE` from a decoder of lines.
- **WKB as hex text,** what PostGIS prints for a geometry, is another matter. Its characters are the bytes `30` to `39` and `41` to `46` (or `61` to `66`), and the first one, `30`, starts a LineString at precision 6. Of 9,822 real geometries, 11 decoded as upper-case hex WKB (0.11%), 14 as lower case (0.14%) and 13 as hex EWKB (0.13%), and another sample had 4 of 2,000 (0.20%). A required check refuses all of them.
- **GeoPackage** geometries start with `47 50` (`GP`), which reads as a Polygon at precision 5. None of 6,188 decoded: the 777 geometries with and without an envelope, at four SRS ids, and the 7 empty ones only without one, as GeoPackage has them. (The count was 6,216 before the empty ones were written as GeoPackage allows: with the empty flag and without an envelope.)
- **Other formats** decode rarely, but not never. None of the script's 702 TWKB Points and LineStrings decoded, none of its 258 encoded polylines given as bytes, and none of 777 GeoJSON texts given as bytes. On 9,822 real geometries, 3 decoded as TWKB (2 at precision 5, 1 at precision 7, none at the 8 other precisions tried), 6 of 9,692 lines as encoded polylines (3 at precision 5, 3 at precision 6), and none as GeoJSON, WKT, MessagePack, CBOR or base64 WKB.
- **Random bytes** decode now and then. A value without a check has almost no redundancy, which is what makes it small, and a string is the same. Of a million random values of each length, 11,650 of 1 byte decoded (3 of the 256 bytes are empty Points), 9,219 of 7 bytes (the length of a Point), 2,401 of 16 bytes and 377 of 48. With a check required, none of 13 million did.

So where a value must not be taken for anything else, it carries a check and its reader requires it (section 23.2).

### 23.8 What the form saves

A value has `ceil(B / 8)` bytes where its string has `ceil(B / 6)` characters, and its check is 2 or 4 bytes where a string's is 2 or 6 characters. So a value is never longer than its string, and close to three quarters of it. Measured on sets of real geometries (OpenStreetMap buildings and streets, Natural Earth places and countries, routes), written by the default JavaScript encoder without a check:

| Geometries | How many | Characters | Bytes | Bytes per character |
|---|--:|--:|--:|--:|
| Points, precision 5 | 1,967 | 17,758 | 13,769 | 0.775 |
| Lines of 3 to 17 points, precision 5 | 877 | 27,689 | 20,875 | 0.754 |
| Building outlines as lines, precision 6 | 2,000 | 59,982 | 45,246 | 0.754 |
| Buildings as Polygons, precision 6 | 1,674 | 90,735 | 68,289 | 0.753 |
| Mixed geometries and collections, precision 5 | 1,145 | 41,327 | 31,117 | 0.753 |
| Routes, precision 5 | 78 | 172,763 | 129,583 | 0.750 |
| Country outlines, precision 5 | 120 | 205,041 | 153,800 | 0.750 |

A Point at precision 5 is 7 bytes for 9 or 10 characters, which is why Points gain least. Its 54 to 56 bits leave up to 2 bits of a byte unused, and 54 of them fill 9 characters exactly. It takes 55 or 56, and 10 characters, when a coordinate is outside the short codes of the first position (section 7): `[-180, -90]` is `D2QXD4XuAA`. Of 200,000 random Points on the globe, 14% took 10 characters.

**Under compression there's nothing to gain.** A compressor finds the 6 bits in each character by itself. 27 sets of real geometries were each written as one column, the strings joined by newlines and the values each behind its length as an unsigned LEB128 varint, and compressed. The column of values came out between 0.7% smaller and 4.7% larger than the column of strings with gzip at level 9, between 0.7% smaller and 9.7% larger with brotli at quality 11, and between 0.4% smaller and 16% larger with zstd at level 19. The worst sets were the short ones: points of interest (gzip 4.7%, zstd 16%) and streets of a few points (brotli 9.7%). Long geometries, routes and countries, came out within 2.1% either way. So the binary form is for bytes that are stored or sent as they are: a database column, a key in a key-value store, a field of a binary message. Over HTTP with compression, or in a compressed file, strings are as small, and they go into JSON and URLs unchanged.

### 23.9 Conformance values

The Point of section 20.1, `DZqSC6hPP`, is the 7 bytes `0d 9a 92 0b a8 4f 3c`. Its 54 bits are the ones printed there, and 2 zero bits fill the last byte:

```
0000 1 101100110101001001000001 0111010100001001111001111        header, point present, lat, lng: 54 bits

00001101 10011010 10010010 00001011 10101000 01001111 00111100
0d       9a       92       0b       a8       4f       3c
```

The other three examples of section 20 are `25 73 bd b6 01 e3 66 00 09 3a db 02 49 ef 8a 26 01 40 a3 80` (20.2, 153 bits in 20 bytes), `4c ac 63 2e a0 6a cf c0 01 62 01 02 45 cf 3e 50 b4 08 50` (20.3, 151 bits in 19 bytes) and `6d 5b ad bb 3c 6c 9b 2a 01 62 01 0f 1c 9c 9e d2 d0 24 64` (20.4, 152 bits in 19 bytes).

The strings of section 21 and their values, with the number of payload bits `B`. Bytes are in hexadecimal. `vectors/` has the value of every string it has, and refused values with their codes.

| String | `B` | Value |
|---|--:|---|
| `A` | 5 | `00` |
| `Cxl1A1Z-A` | 54 | `0b 19 75 03 56 7e 00` |
| `D2QXD4XuAA` | 55 | `0f 64 17 0f 85 ee 00` |
| `wvwfrf5qsDv8` | 70 | `c2 fc 1f ad fe 6a b0 3b fc` |
| `DZqSC6hPP` | 54 | `0d 9a 92 0b a8 4f 3c` |
| `HAZGCClk6a` | 60 | `1c 06 46 08 29 64 e9 a0` |
| `4EBt5mwg` | 47 | `e0 40 6d e6 6c 20` |
| `4LBbvrwgDd9eEA` | 84 | `e0 b0 5b be bc 20 0d df 5e 10 00` |
| `4MQLAZGCClk6aKrI` | 94 | `e0 c4 0b 01 91 82 0a 59 3a 68 aa c8` |
| `4MFgMjBBSydNAh6svhg` | 73 | `e0 c1 60 32 30 41 4b 27 4d 00 80 3f 65 f9` (the full check is `80 3f 65 f9`) |
| `4MDgMjBBSydNArK` | 73 | `e0 c0 e0 32 30 41 4b 27 4d 00 40 00` (the short check is `40 00`) |
| `IQ` | 11 | `21 00` |
| `ISzHfA1yYg` | 60 | `21 2c c7 7c 0d 72 62 00` |
| `IyzHfA1yYg` | 60 | `23 2c c7 7c 0d 72 62 00` |
| `IUxl1A1Z-Aeg` | 68 | `21 4c 65 d4 0d 59 f8 07 a0` |
| `4lAse_qGNkbvrwmTAACAAKJHC` | 150 | `e2 50 2c 7b fa 86 36 46 ef af 09 93 00 00 80 00 a2 47 08` |
| `QQ` | 11 | `41 00` |
| `TcscPQarw4FggA4` | 89 | `4d cb 1c 3d 06 ab c3 81 60 80 0e 00` |
| `5Khq2MuoGrPwABFoAAIagMNQA` | 146 | `e4 a8 6a d8 cb a8 1a b3 f0 00 11 68 00 02 1a 80 c3 50 00` |
| `kUljLqBqz8AmHg` | 80 | `91 49 63 2e a0 6a cf c0 26 1e` |
| `pA` | 9 | `a4 00` |
| `pQsx3wNcmICKAElhqAhqA` | 126 | `a5 0b 31 df 03 5c 98 80 8a 00 49 61 a8 08 6a 00` |

Some values a decoder refuses:

| Value | Refused with | Why |
|---|---|---|
| no bytes | `TRUNCATED` | the empty value |
| `01` | `TRAILING_DATA` | an empty Point with a 1 bit in its padding |
| `00 00` | `TRAILING_DATA` | an empty Point and 11 more bits |
| `0d 9a 92 0b a8 4f 3c 00` | `TRAILING_DATA` | the Point above and a byte of padding: 10 bits left |
| `0d 9a 92 0b a8 4f 3d` | `TRAILING_DATA` | the Point above with a 1 bit in its padding |
| `0d 9a 92 0b a8 4f` | `TRUNCATED` | the Point above, cut |
| `e0 00` | `TRUNCATED` | an extended header in fewer than 3 bytes |
| `e0 00 80` | `TRUNCATED` | the header names the short check, and 3 bytes can't hold one |
| `e0 c1 60 32 30 41 4b 27 4d 00 80 3f 65 f8` | `CHECKSUM` | the Point with the full check above, its last bit changed |
| `e0 c0 e0 32 30 41 4b 27 4d 00 40` | `CHECKSUM` | the Point with the short check above, cut by a byte |
| `00` with a check required | `CHECKSUM` | a short header has no check |
| `44 5a 71 53 43 36 68 50 50` | `TRUNCATED` | the 9 characters of `DZqSC6hPP` taken as bytes: a string isn't its value |
| `01 01 00 00 00` and 16 more bytes | `TRAILING_DATA` | a WKB Point |
