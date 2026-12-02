# Geotini format, version 1

**Status: draft.** The format can still change until the JavaScript package reaches 1.0. From then on, version 1 is frozen: any string a version 1 decoder accepts keeps its meaning, and the encoders keep writing the same strings. Section 19 lists the hooks reserved for later versions.

Geotini is a compact, URL-safe text encoding for whole GeoJSON geometries: `Point`, `MultiPoint`, `LineString`, `MultiLineString`, `Polygon` (with holes), `MultiPolygon` and `GeometryCollection`, each with an optional third (`Z`) and fourth (`M`) coordinate. A geotini string uses only the 64 characters of unpadded base64url (`A`–`Z`, `a`–`z`, `0`–`9`, `-`, `_`), with no marker, padding or escaping. It's lossless at a decimal precision from 0 to 15 that the writer picks, and decodes to exactly the IEEE-754 doubles that Google's encoded polyline algorithm gives at the same precision.

This document is complete enough to write a decoder in any language without reading any code. `src/js/src/reference.js` follows it bit for bit, and `reimpl/decode.py` is a Python decoder written from an earlier copy of this text alone. The conformance vectors in `vectors/` are the test every implementation must pass; `vectors/README.md` describes them.

Geotini started as a companion to [polytini](https://github.com/Duoquote/polytini), which encodes single lines in Google's polyline format; geotini covers whole geometries in its own format.

## Contents

1. Conventions and integer arithmetic
2. Characters and bits
3. The header
4. Geometries and carried state
5. Counts
6. Paths
7. Positions and rotated truncated binary anchors
8. Blocks, Rice parameters and Rice-T6 values
9. Predictor modes
10. Wide strings
11. Third and fourth coordinates (`Z` and `M`)
12. Optional checksum (CRC-32C)
13. End of string
14. Refusal rules and error codes
15. The bounds rule
16. Encoders
17. Quantization and dequantization
18. Axis order
19. Versioning and extensibility
20. Worked examples
21. Conformance strings

---

## 1. Conventions and integer arithmetic

- **Refuse**: stop decoding and report an error with one of the codes of section 14. Never return a geometry for a string that must be refused.
- **Read**: consume the next bits of the string, most significant bit first. Reading a bit past the end of the string (or, with a checksum, past the start of the checksum) refuses with `TRUNCATED`.
- **Bit length** `bitlen(x)` of an integer `x >= 0`: the number of binary digits without leading zeros. `bitlen(0) = 0`, `bitlen(1) = 1`, `bitlen(5) = 3`.
- **Zigzag** maps a signed integer `v` to `zig(v) = 2v` for `v >= 0` and `-2v - 1` for `v < 0`, so `0, -1, 1, -2, 2` become `0, 1, 2, 3, 4`. The inverse is `unzig(z) = z / 2` for even `z` and `-(z + 1) / 2` for odd `z`.
- **Unary**: an integer `c >= 0` written as `c` zero bits and then one `1` bit.
- **Ordinary and wide strings**:
  - An ordinary string (`wide = 0`) does all coordinate arithmetic (deltas, predictors, additions) in 32-bit two's complement, like C's `int32_t`.
  - A wide string (`wide = 1`, section 10) uses exact integers, and every latitude and longitude integer must stay within `[-2^50, 2^50]`.
- **32-bit notation**, for ordinary strings:
  - `i32(x)` wraps an integer `x` modulo `2^32` into `[-2^31, 2^31 - 1]`.
  - `mul32(a, b) = i32(a * b)`.
  - `x >> n` is an arithmetic right shift: `floor(x / 2^n)` for an `int32` `x`.
  - `x >>> n` is a logical right shift of the 32-bit pattern of `x`.
  - `x << n` keeps the low 32 bits, as a signed `int32`.
  - `zig32(v) = ((v << 1) ^ (v >> 31)) >>> 0`, unsigned; `unzig32(z) = i32((z >>> 1) ^ -(z & 1))`, signed.
  - `|x|` is the mathematical absolute value: `|-2^31| = 2^31`, never wrapped.
  - `div32(a, b)` divides signed 32-bit `a` by signed 32-bit `b`, truncating toward zero, then applies `i32`. `div32(a, 0) = 0`.
- **Precision** `p` is an integer from 0 to 15, and the scale factor is `f = 10^p`.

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
| `0` + `t2` (2 bits) + `p6` (1 bit) | 4 | `t2`: 0 Point, 1 LineString, 2 Polygon, 3 MultiPolygon | `5 + p6` | none | `A`–`D` Point p5, `E`–`H` Point p6, `I`–`L` LineString p5, `M`–`P` LineString p6, `Q`–`T` Polygon p5, `U`–`X` Polygon p6, `Y`–`b` MultiPolygon p5, `c`–`f` MultiPolygon p6 |
| `10` + `s2` (2 bits) + `p6` (1 bit) | 5 | `s2 = 0` MultiPoint, `1` MultiLineString, `2` GeometryCollection; `s2 = 3`: LineString if `p6 = 0`, Polygon if `p6 = 1` | `5 + p6` for `s2 < 3`, `7` for `s2 = 3` | none | `g`–`h` MultiPoint p5, `i`–`j` MultiPoint p6, `k`–`l` MultiLineString p5, `m`–`n` MultiLineString p6, `o`–`p` GeometryCollection p5, `q`–`r` GeometryCollection p6, `s`–`t` LineString p7, `u`–`v` Polygon p7 |
| `110` + `s3` (3 bits) | 6 | `s3`: 0 Point, 1 MultiPoint, 2 MultiLineString, 3 MultiPolygon, 4 GeometryCollection; 5 to 7 refuse with `UNSUPPORTED_VERSION` | 7 | none | `w` Point, `x` MultiPoint, `y` MultiLineString, `z` MultiPolygon, `0` GeometryCollection; `1`–`3` reserved |
| `1110` + 13 bits | 17 | extended header, below | 0 to 15 | 6 option bits | `4`–`7` |
| `1111` | 4 | refuse with `UNSUPPORTED_VERSION` (reserved for version 2) | | | `8`, `9`, `-`, `_` |

### Extended header (after `1110`)

| Bits | Field |
|--:|---|
| 3 | `type`: 0 Point, 1 LineString, 2 Polygon, 3 MultiPoint, 4 MultiLineString, 5 MultiPolygon, 6 GeometryCollection. 7 refuses with `UNSUPPORTED_VERSION` as soon as it's read. |
| 4 | `precision`, 0 to 15. |
| 6 | `options`, read first to last: `wide` (section 10), `openRings` (polygon rings each carry a closed bit, section 6), `hasZ` (section 11), `hasM` (section 11), `checksum` (section 12), and a reserved bit. |

After reading all 6 option bits, a decoder checks, in this order:

1. The reserved bit is 1: refuse with `UNSUPPORTED_VERSION`.
2. All six option bits are 0 and the precision is 5, 6 or 7: refuse with `NON_CANONICAL` (the short header must be used).
3. `hasM = 1` and `hasZ = 0`: refuse with `BAD_HEADER`.
4. The precision is above 7 and `wide = 0`: refuse with `BAD_HEADER`.

Then, for any header:

- If the caller asked for a line (section 18) and the type isn't LineString, refuse with `WRONG_TYPE`.
- If `checksum = 1`, check and remove the last 6 characters now (section 12), before reading anything else.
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
- **GeometryCollection (6)**: refuse with `TOO_DEEP` if this collection is at depth 32 (the outermost geometry is at depth 0, so at most 32 collections nest). Then a container count `n`, then `n` members. Each member is a 3-bit type (7 refuses with `UNSUPPORTED_VERSION`) followed by that type's body, one level deeper. Members share the header's precision and options; they have no header of their own.

**Rings** of a polygon: 1 bit. `1` means one ring. `0` means a container count `n` follows; then refuse with `NON_CANONICAL` if `n = 1`. `n = 0` is an empty polygon. Then `n` paths of kind `ring`. Rings keep their winding order exactly as written.

The mode is read once per geometry and applies to all of its paths. A GeometryCollection has no mode; each member reads its own.

### State carried through the whole string

This state is never reset between parts, rings, polygons or collection members:

- `started`, initially false, and `(lastLat, lastLng)`, the last position decoded. After a path, it's the last coded point `P[m - 1]` (the closing copy of section 6 isn't a coded point). A Point's position updates it too.
- `k1`, initially `KI[precision]`, and `k2`, initially 0, where `KI = [0, 0, 0, 0, 0, 3, 6, 9, 13, 16, 19, 23, 26, 29, 33, 36]` for precisions 0 to 15. Paired modes (0, 1, 4) read and update `k1` only. Split modes (2, 3, 5) read and update both, as section 8.3 says.
- For each extra coordinate `d` (`Z`, then `M`): `lastExtra[d] = 0`, the last decoded integer (again the last coded point, not a closing copy), and `ke[d] = 0`.

The predictor state of section 9 (`va`, `vb`, the slope and ortho state, and the extra-coordinate velocities `ve[d]`) starts fresh at every path.

---

## 5. Counts

A count is an Exp-Golomb code of order 3:

- Read zero bits until a `1` bit. Refuse with `COUNT_TOO_LARGE` when the 24th zero is read (more than 23 zeros). Let `z` be the number of zeros.
- Read `z + 3` more bits as `rem`. The count is `2^(z+3) + rem - 8`.

So counts 0 to 7 take 4 bits (`1000` to `1111`), 8 to 23 take 6 bits, 24 to 55 take 8 bits, and so on, up to 134,217,719 with `z = 23`. Every count is checked against the bounds rule (section 15) as soon as it's read, before anything is allocated.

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
5. **Closing point**: if the path is closed, append a copy of `P[0]`, extra coordinates included. A closed path decodes to `m + 1` points, an open one to `m`.

---

## 7. Positions and rotated truncated binary anchors

### The first position of the string (`started` is false)

Set `started` to true. In an ordinary string, the latitude integer `lat` in `[-90f, 90f]` (`NA = 180f + 1` values) and the longitude integer `lng` in `[-180f, 180f]` (`NB = 360f + 1` values) are each written with rotated truncated binary coding:

- For `N` values, `b = bitlen(N) - 1` and `T = 2^(b+1) - N`.
- The offsets rotate the range so that most populated places land in the short `b`-bit codes `[0, T - 1]`:
  - precision 5: `offA = 65f`, `offB = 140f` (`[-65°, 90°]` in 24 bits, `[-140°, 171°]` in 25 bits);
  - precision 6: `offA = 15f`, `offB = 30f` (`[-15°, 73.4°]` in 27 bits, `[-30°, 146.8°]` in 28 bits);
  - precisions 0 to 4 and 7: `offA = 90f`, `offB = 180f`.

| `p` | `bA` | `TA` | `offA` | `bB` | `TB` | `offB` |
|--:|--:|--:|--:|--:|--:|--:|
| 0 | 7 | 75 | 90 | 8 | 151 | 180 |
| 1 | 10 | 247 | 900 | 11 | 495 | 1800 |
| 2 | 14 | 14767 | 9000 | 15 | 29535 | 18000 |
| 3 | 17 | 82143 | 90000 | 18 | 164287 | 180000 |
| 4 | 20 | 297151 | 900000 | 21 | 594303 | 1800000 |
| 5 | 24 | 15554431 | 6500000 | 25 | 31108863 | 14000000 |
| 6 | 27 | 88435455 | 15000000 | 28 | 176870911 | 30000000 |
| 7 | 30 | 347483647 | 900000000 | 31 | 694967295 | 1800000000 |

- **Encode** `val`, with `max = 90f` or `180f`: `u = val + off`; if `u < 0`, `u += N`; if `u >= N`, `u -= N`. If `u < T`, write `u` in `b` bits; otherwise write `u + T` in `b + 1` bits.
- **Decode**: read `v` in `b` bits. If `v < T`, `u = v`. Otherwise read one more bit `bit` and set `u = 2v + bit - T`; this is always below `N`, because truncated binary maps the codes one to one onto `0` to `N - 1`, but a decoder may still refuse `u >= N` with `OUT_OF_RANGE` as a guard. Then `val = u - off`; if `val > max`, `val -= N`; if `val < -max`, `val += N`.
- Latitude comes first, then longitude. Every integer position on the globe has a code.

In a wide string, the first position is two sized numbers (section 10): `zig(lat)`, then `zig(lng)`.

### Every later position (`started` is true)

Read 1 bit:

- `0`: the position is `(lastLat, lastLng)` again, at no cost. This is how a path that starts where the previous one ended is written.
- `1`: a jump. Read `L - 1` in 5 bits (6 bits in a wide string), then unsigned `a` and `b` in `L` bits each. In a wide string, refuse with `OUT_OF_RANGE` right after reading `L` if `L > 53`. After reading `b`, refuse with `NON_CANONICAL` if neither `a` nor `b` has its top bit (`2^(L-1)`) set. Then `lastLat += unzig(a)` and `lastLng += unzig(b)`, with 32-bit wrapping in an ordinary string and exactly in a wide one.

### Extra coordinates of a position

After the latitude and longitude, whether or not there was a jump, read one sized number `z` per extra coordinate (`Z`, then `M`): `lastExtra[d] += unzig(z)`, and refuse with `OUT_OF_RANGE` if `|lastExtra[d]| > 2^50`. In a wide string, the position's latitude and longitude are then checked against `[-2^50, 2^50]` (section 10).

---

## 8. Blocks, Rice parameters and Rice-T6 values

The `n = m - 1` points after `P[0]` come in blocks of up to 16: the block starting at step `i = 0, 16, 32, ...` has `cnt = min(16, n - i)` points. Each block is a parameter header, the `cnt` points, and then the extra coordinates of those points (section 11).

### 8.1 Rice parameters: `param(prev, width, kMax, minTarget)`

Read bits until a `1` bit, but at most 8 bits:

- If a `1` came after `zeros < 8` zero bits: `target = prev + unzig(zeros)`.
- If 8 zero bits came: read `target` as an unsigned number in `width` bits. Refuse with `NON_CANONICAL` if `zig(target - prev) < 8`, because the short form could have written it.

Then refuse with `OUT_OF_RANGE` if `target < minTarget` or `target > kMax`. For latitude and longitude, `width = 5` and `kMax = 24` in an ordinary string, and `width = 6` and `kMax = 52` in a wide one. Extra coordinates always use `width = 6` and `kMax = 52`.

### 8.2 Paired modes: 0 (delta), 1 (d2) and 4 (ema)

Each block starts with `k = param(k1, width, kMax, -2)`, and the carried `k1` becomes `max(0, k)`.

- `k >= 0`: read `cnt` pairs `(z1, z2)` as Rice-T6 pairs with parameters `(k, k)`.
- `k = -1`, a sparse block: read a `cnt`-bit mask; its first bit is the block's first point. Refuse with `NON_CANONICAL` if the mask is 0 (that's what `k = -2` is for). For each point in order: if its bit is 0, `(z1, z2) = (0, 0)`. If it's 1, read a Rice-T6 pair with `(0, 0)`; then if `z1 = 0`, refuse with `OUT_OF_RANGE` if `z2 = 2^maxBits - 1`, and otherwise add 1 to `z2` (a marked point can't be `(0, 0)`, so its codes shift down by one).
- `k = -2`, an all-zero block: nothing is read, and every point in the block has `(z1, z2) = (0, 0)`.

### 8.3 Split modes: 2 (slope-fold), 3 (ortho) and 5 (slope-lin)

Split modes only exist in ordinary strings, so here `width = 5` and `kMax = 24`. In a path of `n = m - 1` steps, numbered `idx = 0` to `n - 1`:

- Step 1 (`idx = 0`) is a pair with parameters `(k1, k1)`.
- The closing corner exists only in mode 3, on a closed path with `m >= 4`, at `idx = n - 1`. It's a pair with `(k2, k2)`, or nothing at all, meaning `(0, 0)`, when this block's `k2 = -1`.
- Every other step is a pair with `(k1, k2)`, or, when this block's `k2 = -1`, a single value `z1` with `k1` and `z2 = 0`.

Which parameters a block reads:

- Read `k1 = param(k1, 5, 24, 0)` and carry it, if and only if the block has at least one value coded with `k1`. The only block without one is the last block of a closed ortho path with `m >= 18` and `(m - 1) mod 16 = 1`, which holds just the closing corner.
- Then read `k2 = param(k2, 5, 24, -1)` and carry `max(0, k2)`, if and only if the block has at least one value coded with `k2`. The only block without one is the single block of a path with `m = 2`, which holds just step 1.
- `k2 = -1` makes every `k2`-coded value in the block 0 without reading any bits for it.

### 8.4 Rice-T6 values

A value `z` with `0 <= z < 2^maxBits` and parameter `k >= 0` is split into a quotient `q = floor(z / 2^k)` and a field of `k` bits, `z mod 2^k`. `maxBits` is 32 for latitude and longitude in an ordinary string, and 53 in a wide string and for every extra coordinate.

- Writing: if `q < 6`, the class is `c = q`. If `q >= 6`, let `v = q - 2` (at least 4) and `n = bitlen(v) - 1` (at least 2); the class is `c = n + 4` and the extra part is `v - 2^n`, in `n` bits.
- Reading the class `c` in unary: refuse with `OUT_OF_RANGE` as soon as the run reaches `maxBits + 4 - k` zeros, before reading on. Such a class could only stand for a value of `2^maxBits` or more.
- Reading the quotient: if `c < 6`, `q = c`. Otherwise `n = c - 4`, read `n` bits as `extra`, and `q = 2^n + extra + 2`. Refuse with `OUT_OF_RANGE` if `q >= 2^(maxBits - k)`, so that `z = q * 2^k + field` is below `2^maxBits`.

The order of the bits:

- A pair `(z1, z2)` with `(k1, k2)`: the class of `z1` in unary, the class of `z2` in unary, the field of `z1` (`k1` bits), the field of `z2` (`k2` bits), the extra part of `z1` if its class is 6 or more, then the extra part of `z2` if its class is 6 or more. The quotient check for `z1` happens right after its extra part is read, before `z2`'s.
- A single value `z` with `k`: its class in unary, its field, then its extra part if its class is 6 or more.

---

## 9. Predictor modes

The mode of a geometry is a prefix code:

| Bits | Mode | Name | Kind | In a wide string |
|---|--:|---|---|---|
| `00` | 0 | `delta` | paired | yes |
| `01` | 1 | `d2` | paired | yes |
| `10` | 2 | `slope-fold` | split | no |
| `110` | 3 | `ortho` | split | no |
| `1110` | 4 | `ema` | paired | yes |
| `1111` | 5 | `slope-lin` | split | no |

In a wide string, modes 2, 3 and 5 refuse with `BAD_MODE` as soon as the mode is read. In an ordinary string, all arithmetic of the modes is 32-bit (section 1). After computing a step `(da, db)`, `lat = i32(lat + da)` and `lng = i32(lng + db)`; a wide string adds exactly.

### 9.1 Paired modes 0, 1 and 4

At the start of each path, `va = vb = 0`. For each step `idx = 0` to `n - 1`, with `ra = unzig32(z1)` and `rb = unzig32(z2)` (`unzig` in a wide string):

- Mode 0 (`delta`): `da = ra`, `db = rb`.
- Mode 1 (`d2`): `da = i32(va + ra)`, `db = i32(vb + rb)`; then `va = da`, `vb = db`.
- Mode 4 (`ema`): `da = i32(va + ra)`, `db = i32(vb + rb)`; then if `idx = 0`, `va = da` and `vb = db`; otherwise `va = i32(va + da) >> 1` and `vb = i32(vb + db) >> 1`. A wide string uses `floor((va + da) / 2)`.

### 9.2 Division without division: `divSlope(a, b)`, for modes 2, 3 and 5

A 512-entry reciprocal table, for `d = 1` to `511`:

```
INV[d] = floor((16777216 + floor(d / 2)) / d)
```

For signed 32-bit `a` and `b`:

- If `b = 0`, return 0.
- Let `ad = |b|`. If `ad < 512`: `q = mul32(a, INV[ad]) >> 12`, and return `i32(-q)` if `b < 0`, else `q`.
- Otherwise return `div32(i32(a << 12), b)`.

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
    - Mode 2: `u = unfold7(z1)`, where `unfold7(z) = i32(~(z >>> 3))` if `z & 7 = 7`, else `i32(z - (z >>> 3))`. Then `dM = i32((u ^ g) - g)`. The writer's `fold7(u)` is `u + floor(u / 7)` for `u >= 0` and `(-u - 1) * 8 + 7` for `u < 0`; it can't fold `u < -2^29`, so a writer that meets one uses another mode.
    - Mode 5: `dM = i32(pM + unzig32(z1))`.
  - The minor step: `err = unzig32(z2)` and `dm = i32((i32(mul32(dM, s) + 2048) >> 12) + err)`.
  - `da = sw ? dm : dM`, `db = sw ? dM : dm`.
  - Update: `pM = dM`. If `|dm| > |dM|`: `sw = ~sw`, `s = divSlope(dM, dm)`, `pM = dm`. Otherwise, if `err != 0` and `dM != 0`: `ds = divSlope(err, dM)`; if `|dM| < 4`, `ds = ds >> 1`; `s = i32(s + ds)`. Finally, if `pM != 0`, `g = pM >> 31`.

### 9.4 Mode 3 (ortho): right-angle buildings in integers

A 17-entry table of `4096 * cos²(θ)` for `θ = 0°, 5.625°, ..., 90°`:

```
COS2_17 = [4096, 4057, 3940, 3751, 3495, 3183, 2826, 2438, 2048,
           1658, 1270, 913, 601, 345, 156, 39, 16]
```

At the start of each path, with `(lat0, lng0) = P[0]`:

- `u = min(256, floor(|lat0| * 256 / (90 * 10^p)))`, `i = u >> 4`, `rem = u & 15`.
  Compute `u` without 32-bit truncation. At precision 0, `|lat0| * 256 / 90` reaches 2^31 when `|lat0| >= 754,974,720`, which the first point of a later path can reach in an ordinary string; there `u` is 256.
- `c2 = 16` if `i >= 16`, else `(COS2_17[i] * (16 - rem) + COS2_17[i + 1] * rem + 8) >> 4`; and `c2s = c2 >> 4`.
- `swU = 0`, `sU = 0`, `swV = 0`, `sV = 0`, `maxL1 = 0`, `nextV = 1`, `da1 = 0`, `db1 = 0`.

`setFrame(ua, ub)`, for signed 32-bit `ua` and `ub`:

1. While `|ua| >= 262144` or `|ub| >= 262144`: `ua = ua >> 1`, `ub = ub >> 1`.
2. The perpendicular `V`: `va = i32(-(i32(mul32(c2, ub) + 2048) >> 12))`, `vb = ua`.
3. If `|ub| >= |ua|`: `swU = 1`, `sU = divSlope(ua, ub)`; else `swU = 0`, `sU = divSlope(ub, ua)`.
4. If `|vb| >= |va|`: `swV = 1`, `sV = divSlope(va, vb)`; else `swV = 0`, `sV = divSlope(vb, va)`.

For each step `idx = 0` to `n - 1`:

- **Step 1** (`idx = 0`), coded with `(k1, k1)`: `da = unzig32(z1)`, `db = unzig32(z2)`, then `da1 = da`, `db1 = db`, `setFrame(da, db)`, `maxL1 = |da| + |db|`, `nextV = 1`.
- **Closing corner** (closed path, `m >= 4`, `idx = n - 1`), coded with `(k2, k2)` or `(0, 0)` when `k2 = -1`: `ea = unzig32(z1)`, `eb = unzig32(z2)`, and the prediction `(pda, pdb)`:
  - If `m = 4`, the corner closes a parallelogram: `pda = i32(-da1)`, `pdb = i32(-db1)`.
  - If `m >= 5`, project what's left to close onto the predicted axis:
    - `sw = nextV ? swV : swU`, `s = nextV ? sV : sU`.
    - `pA = sw ? (s >> 4) : 256`, `pB = sw ? 256 : (s >> 4)`.
    - `wB = (c2s * pB + 128) >> 8`, `denom = pA * pA + wB * pB` (at least 256).
    - `remA = i32(lat0 - lat)`, `remB = i32(lng0 - lng)`, from the current position.
    - With exact integers (`|num * pA|` is at most 2^48, so 53-bit floating point is exact too): `num = remA * pA + remB * wB`, `pda = i32(trunc(num * pA / denom))`, `pdb = i32(trunc(num * pB / denom))`.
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

A writer sets `wide = 1` when the precision is above 7, when any latitude or longitude integer is outside the 32-bit range, or when the first position is outside `[-90f, 90f] × [-180f, 180f]`. In a wide string:

- Coordinates are exact integers. After each point's latitude and longitude are known, refuse with `OUT_OF_RANGE` if either is outside `[-2^50, 2^50]`. For a block point that's right after its pair; for a position (section 7), after its extra coordinates.
- Only modes 0, 1 and 4 are allowed (section 9).
- The first position is two sized numbers. A **sized number** is a 6-bit length `len`, then `len` bits as an unsigned `z`. Refuse with `OUT_OF_RANGE` if `len > 53`, right after reading `len`, and with `NON_CANONICAL` if `len > 0` and `z < 2^(len - 1)`.
- Jumps use a 6-bit width (section 7).
- Rice parameters use `width = 6` and `kMax = 52`, and Rice-T6 values `maxBits = 53`.

---

## 11. Third and fourth coordinates (Z and M)

With `hasZ = 1`, and optionally `hasM = 1`, every position has 3 or 4 values. Each extra coordinate `d` has its own precision `p_d` and predictor bit `pred_d` (0 delta, 1 second difference) from the header, and is an exact integer within `[-2^50, 2^50]`, whatever `wide` is.

- **In a position** (section 7): one sized number per extra coordinate.
- **In a block**, after the block's `cnt` points (for every block of every mode, including all-zero blocks), for each extra coordinate in order, `Z` then `M`:
  - `ke = param(ke[d], 6, 52, -1)`, and the carried `ke[d]` becomes `max(0, ke)`.
  - For each of the `cnt` points: `z = 0` if `ke = -1` (nothing read), else a single Rice-T6 value with `ke` and `maxBits = 53`.
  - `rv = unzig(z)`; `dv = pred_d ? ve[d] + rv : rv`; `ve[d] = dv`; `lastExtra[d] += dv`, refusing with `OUT_OF_RANGE` if `|lastExtra[d]| > 2^50`. `ve[d]` starts at 0 in each path.
- The decoded value is `lastExtra[d] / 10^p_d` (section 17).

---

## 12. Optional checksum (CRC-32C)

With `checksum = 1`, the last 6 characters hold CRC-32C (Castagnoli: reflected polynomial `0x82F63B78`, initial value `0xFFFFFFFF`, final XOR `0xFFFFFFFF`; `"123456789"` gives `0xE3069283`) of the ASCII bytes of every character before them. They're the 32 CRC bits, most significant first, then 4 zero bits.

Right after the header (section 3):

1. Refuse with `TRUNCATED` if the string has fewer than 9 characters (at least 3 for the header and body, and 6 for the checksum).
2. Refuse with `CHECKSUM` if the CRC doesn't match or any of the 4 trailing bits is 1.
3. Decode the rest as a string that ends before the checksum. Reading into the checksum characters is reading past the end (`TRUNCATED`), and section 13 applies to the bits before them.

---

## 13. End of string

After the geometry, fewer than 6 bits may remain before the end of the string (or before the checksum), and all of them must be 0. Refuse with `TRAILING_DATA` if 6 or more bits remain or any remaining bit is 1.

---

## 14. Refusal rules and error codes

A conforming decoder refuses a string with the code of the first rule it breaks, reading the string from the start, one field at a time, in the order this document gives. Reading past the end is a rule too (`TRUNCATED`), so a string that breaks a rule after it should have ended is `TRUNCATED`, and one that breaks a rule before its end gets that rule's code even if it's also too short. The codes are stable: implementations in every language use these exact names.

| Code | Refused when |
|---|---|
| `TRUNCATED` | The string is empty, a read goes past the end (or into the checksum), or a checksummed string has fewer than 9 characters. |
| `BAD_CHARACTER` | Any character is outside the base64url alphabet. Checked before anything else. |
| `UNSUPPORTED_VERSION` | A header reserved for a later version: `1111`, `110101` to `110111`, extended type 7, collection member type 7, or the reserved option bit. |
| `BAD_HEADER` | `hasM` without `hasZ`, or a precision above 7 without `wide`. |
| `NON_CANONICAL` | A longer form where the format requires the shortest: the extended header for a short one, a ring count of 1 written as a count, a Rice parameter in the long form when the short one fits, a jump where neither value has its top bit set, a sized number with a leading zero bit, or a sparse block with an empty mask. |
| `CHECKSUM` | The CRC-32C doesn't match, or its 4 padding bits aren't 0. |
| `BAD_MODE` | Mode 2, 3 or 5 in a wide string. |
| `COUNT_TOO_LARGE` | A count with more than 23 leading zeros, or one that breaks the bounds rule (section 15). |
| `OUT_OF_RANGE` | A Rice parameter outside its range, a Rice-T6 class or value too large for `maxBits`, a sparse value that overflows, a wide jump width or sized-number length above 53, a wide coordinate or any extra coordinate outside `[-2^50, 2^50]`, or (as a guard) a first position outside the globe. |
| `EMPTY_CLOSED_PATH` | A closed path with no points. |
| `TOO_DEEP` | A collection at depth 32, that is, more than 32 nested collections. |
| `TRAILING_DATA` | 6 or more bits left after the geometry, or a 1 bit in the padding. |
| `WRONG_TYPE` | A line was asked for (section 18) and the header's type isn't LineString. Checked right after the header, before the checksum. |

Where this document lists two checks at the same point, the first one listed comes first. The code depends only on the string: a decoder that keeps state between calls must give the same code whatever it decoded before.

`vectors/invalid.json` has 1,775 refused strings with their codes, and both JavaScript decoders and the Python one in `reimpl/` give the same code on every one. `src/js/test/fuzz.test.js` with `GEOTINI_FUZZ=1000000` decodes 1,000,000 random, mutated and cut strings in random order through `decode` and `decodeLine`, with valid long and short strings decoded in between; some are valid strings cut where a Rice-T6 value starts and then ended inside a class that's too large. It also builds 40,000 strings field by field (a header, a first position, a Rice parameter anywhere in its range, then runs of zeros around each class limit) and cuts each one at every length, 1,032,847 strings in all. The two JavaScript decoders gave the same geometry or the same code on every one of them, and on 4,991,630 more strings of the same kinds from a separate generator, and their refusals other than `TRUNCATED`, `TRAILING_DATA` and `COUNT_TOO_LARGE` kept the same code with characters appended.

Earlier versions of these checks had no strings where a class is too large inside the string and the string ends soon after. On those, the fast JavaScript decoder said `TRUNCATED` where this section gives `OUT_OF_RANGE` (58,294 of the 4,991,630 strings), and so did `reimpl/` (1,319 of 171,771 strings built field by field). A Java port's differential test and two audits of this document found them.

---

## 15. The bounds rule

Every count is checked against `bitsLeft`, the number of bits left after the count itself, up to the end of the string or the start of the checksum, before anything is allocated:

- **Point count** `m > 0` of a path: in split modes (2, 3, 5), refuse with `COUNT_TOO_LARGE` if `m - 1 > bitsLeft`, since every point after the first takes at least one bit. In paired modes (0, 1, 4), refuse if `m - 1 > 4 * bitsLeft`, since an all-zero block (`k = -2`) holds 16 points in no fewer than 4 bits.
- **Container counts** (lines of a MultiLineString, polygons of a MultiPolygon, rings of a Polygon, members of a GeometryCollection): refuse with `COUNT_TOO_LARGE` if `n * 4 > bitsLeft`, since every part takes at least 4 bits. For a ring count, this comes before the `NON_CANONICAL` check for `n = 1`.

Geotini has no run-length codes, no back-references and no dictionary, so a decoder's output and its running time are both linear in the length of the string: at most 24 points per character in any mode.

---

## 16. Encoders

### What every encoder must do

- Round with Google's rule, half away from zero (section 17).
- Mark a path closed if and only if it isn't a MultiPoint, it has more than one position, and its first and last positions are equal in every coordinate after rounding. The last position is then left out of the coded points.
- Set `openRings = 1` if and only if at least one ring in the string isn't closed.
- Set `wide = 1` if and only if section 10 requires it.
- Use the short header whenever there are no options and the precision is 5, 6 or 7, and every other shortest form that section 14 requires.
- Give every position of a geometry the same number of values, 2, 3 or 4, and refuse input that mixes them.

### Which strings are normative

Any string that follows sections 2 to 15 decodes the same everywhere. But an encoder also has choices: the mode, each block's Rice parameters, and each extra coordinate's predictor. Geotini makes those choices normative too, so the same input and options give the same string in every implementation. That matters for a format that ends up in URLs, share links and cache keys.

There are three normative encoders, chosen with the `favor` option: the default, `favor: "size"` and `favor: "speed"`. Each has two entry points with slightly different choices for the same line: a GeoJSON geometry (`encode`), and a list of `[lat, lng]` points written as a LineString (`encodeLine`). For example, `encodeLine` uses its short-line path for up to 18 points and `encode` for up to 17, so on 32 of 102,954 real lines the two give different, equally valid strings.

The algorithm is defined by the default codec of the JavaScript implementation, `src/js/src/geotini.js`, and `vectors/encode.json` holds 1,753 strings that every implementation must reproduce exactly. The outline below is a map of that code, not a replacement for it. Where they differ, the code wins and the outline has a bug.

The reference encoder in `src/js/src/reference.js` isn't normative. It tries every mode and Rice parameter, so it sometimes writes a shorter string than the default encoder.

### Outline of the normative encoders

All arithmetic is IEEE-754 double or 32-bit integer arithmetic, as in JavaScript. A few estimates use doubles (the `orthoHope` angle test, average-based Rice parameter guesses, the sampling positions and the 0.94 and `1 - threshold` comparisons), and a port must reproduce them with doubles, not exact or higher-precision arithmetic.

1. **Entry.** Precisions 8 to 15, wide coordinates, Z and M, and inputs the fast paths can't take go to the general exact encoder (step 6). Otherwise:
   - A Point at precision 5 to 7 is its header, the presence bit and the anchor; there's no choice to make.
   - Without a checksum and with `favor` other than `"size"`, at precision 5 to 7: a LineString or a Polygon with one closed ring, of at most 17 coded points, takes the short path (step 3). `encode` only tries it for a LineString of at most 17 positions, `encodeLine` for at most 18, so a closed line of 18 positions takes it only through `encodeLine`.
   - `encodeLine` with more than 64 positions under the same conditions takes the streaming path (step 4).
   - Everything else takes the geometry path (step 5).
2. **Parameters.** Every block chooses its Rice parameters by estimated cost. The default and `"speed"` estimate the bits for the parameter from the block's average bit length and the next one up (`"speed"` stops there; the default also tries a parameter from the mean value when values are large, and the sparse escape when the block is mostly zero). `"size"` counts the exact cost of every parameter from 0 to 24. Ties keep the smaller parameter.
3. **Short path.** It computes the delta and second-difference costs in one pass, and picks ortho for closed rings that look rectangular, or a slope mode when its estimate beats the paired mode by at least 8% (ortho: 5%).
4. **Streaming path.** It samples 4 to 10 windows of 16 steps spread over the line, picks a mode from their estimated costs (ema must win by 1.5%, the slope modes by 8%), and writes the whole line in one pass.
5. **Geometry path.** It picks one mode per geometry from a sample of up to 160 steps (all of them with `"size"`), trying ortho only when the geometry has a closed ring that `orthoHope` accepts, and the slope modes only when a cheap estimate (`slopeHope`) suggests they can win. `"speed"` tries only delta and d2. If slope-fold meets a value it can't fold, the whole geometry is written again with `"speed"`.
6. **General exact encoder.** For wide strings and Z/M, it tries modes 0, 1 and 4 with exact costs for every Rice parameter, and keeps the cheapest (the first on a tie). Each extra coordinate uses the second-difference predictor if that makes the sum of its residuals' bit lengths smaller.

---

## 17. Quantization and dequantization

- **Encode**: for a coordinate `x` (an IEEE-754 double) and precision `p`, compute the double product `v = x * 10^p` (one correctly rounded multiplication; `10^p` is exact for these `p`), then `q = sign(v) * floor(|v| + 0.5)`, rounding half away from zero, with `-0` written as 0. In JavaScript, `x < 0 ? -Math.round(-x * 10^p) : Math.round(x * 10^p)`. For `|v| < 2^31`, `(v < 0 ? v - 0.49999999999999994 : v + 0.49999999999999994) | 0` gives the same integer. An encoder refuses a coordinate that isn't a finite number, or whose `q` is outside `[-2^50, 2^50]`.
- **No fused multiply-add**: the product `v` must be rounded to a double before anything is added to it. A compiler that contracts `x * 10^p + 0.49999999999999994` into one fused multiply-add skips that rounding and gets a different integer for products within an ulp of .5 (48.05 at precision 1 becomes 480 instead of 481). Go may fuse on arm64, ppc64le, s390x and riscv64 unless the product is converted explicitly (`float64(x * f) + h`). C and C++ need `-ffp-contract=off` or the equivalent. JavaScript, Python and Rust never fuse on their own. The same applies to every other multiply followed by an add or subtract in this spec.
- **Decode**: divide, `q / 10^p`, as one correctly rounded IEEE-754 division. Never multiply by a reciprocal. The doubles are then exactly what `@duoquote/polytini` gives for `decode(encode(points, p), p)`, compared with `Object.is`.

---

## 18. Axis order

Inside the bitstream, latitude always comes before longitude. The APIs:

- `encode(geometry, options)` and `decode(string)` use GeoJSON order, `[lng, lat]`, then `z` and `m`.
- `encodeLine(points, options)` and `decodeLine(string)` use polyline order, `[lat, lng]`, then `z` and `m`, for a single LineString. `decodeLine` refuses any other type with `WRONG_TYPE` (section 3).

---

## 19. Versioning and extensibility

This is format version 1. Its common headers spend no bits on a version number. Four hooks are reserved, and a version 1 decoder refuses each with `UNSUPPORTED_VERSION`:

1. Leading bits `1111` (first characters `8`, `9`, `-`, `_`), for a later header or layout.
2. The short precision-7 codes `110101` to `110111` (first characters `1`, `2`, `3`).
3. Type 7, in the extended header or as a collection member.
4. The sixth option bit, to chain a second group of options.

Package versions are separate from the format version: each implementation has its own (see RELEASING.md).

---

## 20. Worked examples

Each string below is the one the normative default encoder writes (section 16), and the bits below it are that string, field by field. `src/js/test/spec.test.js` checks both against the code. The reference encoder writes the same strings for 20.1 and 20.2, and `node src/js/scripts/example.js` prints its bits; for 20.3 and 20.4 it picks other Rice parameters, as noted there.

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

### 20.3 A Polygon with a hole, mode 3 (ortho)

```json
{"type":"Polygon","coordinates":[
  [[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],
  [[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}
```

At precision 5 this is `TKxjLqBqz8AWAhCAYVzz5RyEHA`: 26 characters, 153 bits.

```
0100                        header: Polygon, p5
110                         mode 3 (ortho)
0                           not a single ring
1010                        2 rings (2 + 8 = 10)
1100                        ring 1: m = 4 coded points (the closing point is left out)
011000110010111010100000    ring 1 P0 lat 0 + 6500000 = 6500000 (24 bits)
0110101011001111110000000   ring 1 P0 lng 0 + 14000000 = 14000000 (25 bits)
001                         k1: 3 -> 4 (dk = +1, zig = 2)
01                          k2: 0 -> -1 (all-zero minor block, dk = -1, zig = 1)
1 00000001                  step 1 (k1=4, k1=4): (da=0, db=100) -> z=(0, 200), q=(0, 12), classes 0 and 7
0000 1000                   fields: 0, 8 (4 bits each)
010                         z2 extra part: 12 = 2^3 + 2 + 2, so 2 in 3 bits; sets U=(0,100), V=(-100,0)
00000001 1000 010           step 2 (k1=4, z2 left out): dM=+100, z1=200 (class 7, f=8, extra 2), err=0
                            step 3 (closing corner, m=4): exact parallelogram (-0,-100), k2=-1 -> 0 bits
1011                        ring 2: m = 3 coded points (a triangle)
1 00111                     P0 jump: width L = 8 (7 + 1)
10011111                    dlat = 20 - 100 = -80 -> zig = 159 (8 bits)
00101000                    dlng = 20 - 0 = +20 -> zig = 40 (8 bits)
1                           k1: 4 -> 4 (unchanged)
1                           k2: 0 -> 0 (unchanged)
1 001 0000 1000             step 1 (k1=4, k1=4): (0, 20) -> z=(0, 40), q=(0, 2), f=(0, 8)
001 1 1000                  step 2 (k1=4, k2=0): dM=+20, z1=40 (q=2, f=8), err=0 -> z2=0 (class 0, no field bits)
(3 zero pad bits -> 156 bits = 26 chars)
```

The second ring starts with a jump from where the first ring's last coded point was, `(100, 0)`, not from its closing point.

The reference encoder (section 16) picks other Rice parameters here, `k1 = 6` for the first ring and `k1 = 5, k2 = -1` for the second, and writes `TKxjLqBqz8ABYgECRc8-ULQIUA`, 151 bits. That string is valid and decodes to the same polygon, but it isn't the normative one.

### 20.4 A MultiPolygon

```json
{"type":"MultiPolygon","coordinates":[
  [[[2.3522,48.8566],[2.3532,48.8566],[2.3532,48.8572],[2.3522,48.8566]]],
  [[[2.3541,48.857],[2.3546,48.857],[2.3546,48.8575],[2.3541,48.8575],[2.3541,48.857]]]]}
```

At precision 5 this is `bVutuzxsmyoHAgQDxycntLEBBI`: 26 characters, 155 bits.

```
0110                        header: MultiPolygon, p5
110                         mode 3 (ortho)
1010                        2 polygons
1                           polygon 1: a single ring
1011                        ring 1: m = 3 coded points
101011011011101100111100    P0 lat 4885660 + 6500000 (24 bits)
0110110010011011001010100   P0 lng 235220 + 14000000 (25 bits)
00001                       k1: 3 -> 5 (dk = +2, zig = 4)
1                           k2: 0 -> 0 (unchanged)
1 0000001 00000 01000 00    step 1 (k1=5, k1=5): (0, +100) -> z=(0, 200), q=(0, 6): class 6, f=(0, 8), extra 0 in 2 bits
0001 1 11000                step 2 (k1=5, k2=0): dM=+60 -> z1=120 (q=3, f=24), err=0 -> z2=0
1                           polygon 2: a single ring
1100                        ring 1: m = 4 coded points
1 00111 00100111 10110100   jump (-20, +90) -> zig=(39, 180) in 8 bits
1                           k1: 5 -> 5 (unchanged)
01                          k2: 0 -> -1 (all-zero minor block)
1 0001 00000 00100          step 1 (k1=5, k1=5): (0, +50) -> z=(0, 100), q=(0, 3), f=(0, 4)
0001 00100                  step 2 (k1=5, z2 left out): dM=+50 -> z1=100 (q=3, f=4)
                            step 3 (m=4, closing parallelogram): k2=-1 -> 0 bits
(1 zero pad bit -> 156 bits = 26 chars)
```

The reference encoder picks `k1 = 6` and `k2 = -1` for the first polygon and writes `bVutuzxsmyoBYgEPHJye0tAkZA`, 152 bits, which decodes the same.

---

## 21. Conformance strings

A few short strings to start with, at precision 5 unless stated. `vectors/` has thousands more, with error codes for the invalid ones.

| String | Geometry |
|---|---|
| `A` | empty `Point` |
| `Cxl1A1Z-A` | `Point [0, 0]` |
| `D2QXD4XuAA` | `Point [-180, -90]` |
| `w__________8` | `Point [180, 90]` at precision 7 |
| `DZqSC6hPP` | `Point [13.40495, 52.52001]` |
| `HAZGCClk6a` | `Point [13.404954, 52.520008]` at precision 6 |
| `4EB3qpcY` | `Point [13.4, 52.5]` at precision 2 |
| `4LBbvrwgDd9eEA` | `Point [500, 500]`, wide |
| `4MQLAZGCClk6aKrI` | `Point [13.404954, 52.520008, 34.5]` at precision 6, `zPrecision` 1 |
| `4MFgMjBBSydNAh6svhg` | `Point [13.404954, 52.520008]` at precision 6 with CRC-32C |
| `IQ` | empty `LineString` |
| `ISzHfA1yYg` | `LineString [[1, 2]]` |
| `IyzHfA1yYg` | `LineString [[1, 2], [1, 2]]` (closed, `m = 1`) |
| `IUxl1A1Z-Aeg` | `LineString [[0, 0], [0.00001, 0.00001]]` |
| `QQ` | empty `Polygon` |
| `TcscPQarw4FggA4` | `Polygon [[[-0.1, 51.5], [-0.0996, 51.5], [-0.0996, 51.5003], [-0.1, 51.5003], [-0.1, 51.5]]]` (ortho) |
| `5KgVsZdQNWfgACEQAADUAYagAAA` | `Polygon [[[0, 0], [1, 0], [1, 1]]]` (`openRings`) |
| `kUljLqBqz8AmHg` | `MultiLineString [[[0, 0]], [[0.00001, -0.00002]]]` |
| `pA` | empty `GeometryCollection` |
| `pQsx3wNcmICKAElhqAhqA` | `GeometryCollection [Point [1, 2], LineString [[1, 2], [3, 4]]]` |
