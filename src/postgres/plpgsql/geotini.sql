-- geotini for PostgreSQL, in plain PL/pgSQL: no extension, no C, nothing to
-- install on the server. Runs on PostgreSQL 12 and later, including managed
-- services that don't allow custom extensions. 12 is the floor because the
-- GeoJSON reader uses jsonpath, and because 12 is the first version whose
-- float8 output is the shortest exact decimal, which geotini_decode relies
-- on for exact numbers.
--
--   psql -f geotini.sql        or paste the whole file into an SQL console
--
-- Everything goes into the schema "geotini". The public functions are
-- geotini.geotini_*; the ones starting with an underscore are internal.
-- Running the file again replaces the functions, which is how to upgrade.
-- geotini_uninstall.sql removes it all.
--
-- The format is SPEC.md in https://github.com/duoquote/geotini. The encoder
-- is a port of the normative JavaScript encoder (src/js/src/geotini.js),
-- byte for byte, and the decoder follows src/js/src/reference.js. Every
-- conformance vector in vectors/ passes; src/postgres/README.md says how
-- that's checked.
--
-- How this file is written, for speed:
-- * Small helpers like geotini._i32 are SQL functions with a single
--   expression. PostgreSQL inlines them into the PL/pgSQL expression that
--   calls them, so they cost nothing at run time. They are not STRICT, on
--   purpose: a STRICT SQL function can't always be inlined.
-- * The JavaScript encoder computes with 32-bit integers (`| 0`, `>>`,
--   Math.imul). Here everything is bigint, and geotini._i32 wraps to 32 bits
--   exactly where JavaScript does. PostgreSQL integers raise on overflow
--   instead of wrapping, so every wrap is explicit.
-- * Where JavaScript uses doubles (a few estimates in the encoder, and
--   quantization), this file uses float8 the same way, one operation at a
--   time, so the results are the same IEEE doubles.
-- * Arrays the encoder writes into start at index 0, like the JavaScript
--   typed arrays they mirror.

BEGIN;

-- Not over the native extension: the two use the same schema and names.
DO $guard$
BEGIN
  IF current_setting('server_version_num')::integer < 120000 THEN
    RAISE EXCEPTION 'geotini needs PostgreSQL 12 or later';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_depend WHERE deptype = 'e' AND classid = 'pg_proc'::regclass
             AND objid = to_regprocedure('geotini.geotini_version()')) THEN
    RAISE EXCEPTION 'the geotini extension is installed in this database; DROP EXTENSION geotini first to use the PL/pgSQL version';
  END IF;
END
$guard$;

CREATE SCHEMA IF NOT EXISTS geotini;
COMMENT ON SCHEMA geotini IS 'geotini: compact base64url text for GeoJSON geometries (PL/pgSQL)';

-- ---------------------------------------------------------------- constants and inline helpers

CREATE OR REPLACE FUNCTION geotini._version() RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT '0.1.0'::text $$;

CREATE OR REPLACE FUNCTION geotini._alpha() RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'::text $$;

-- Wraps x to a signed 32-bit integer, like `x | 0` in JavaScript.
CREATE OR REPLACE FUNCTION geotini._i32(x bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ((x + 2147483648) & 4294967295) - 2147483648 $$;

-- Zigzag of a signed value: 0, -1, 1, -2 to 0, 1, 2, 3. For a 32-bit value
-- this is JavaScript's ((v << 1) ^ (v >> 31)) >>> 0.
CREATE OR REPLACE FUNCTION geotini._zig(v bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT (v << 1) # (v >> 63) $$;

CREATE OR REPLACE FUNCTION geotini._unzig(z bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT (z >> 1) # (-(z & 1)) $$;

-- Bit length of x >= 0: 0 for 0, 1 for 1, 3 for 5. width_bucket does a
-- binary search over the powers of two in C, which is faster than any
-- PL/pgSQL loop or float logarithm, and exact.
CREATE OR REPLACE FUNCTION geotini._bl(x bigint) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT width_bucket(x, '{1,2,4,8,16,32,64,128,256,512,1024,2048,4096,8192,16384,32768,65536,131072,262144,524288,1048576,2097152,4194304,8388608,16777216,33554432,67108864,134217728,268435456,536870912,1073741824,2147483648,4294967296,8589934592,17179869184,34359738368,68719476736,137438953472,274877906944,549755813888,1099511627776,2199023255552,4398046511104,8796093022208,17592186044416,35184372088832,70368744177664,140737488355328,281474976710656,562949953421312,1125899906842624,2251799813685248,4503599627370496,9007199254740992,18014398509481984,36028797018963968,72057594037927936,144115188075855872,288230376151711744,576460752303423488,1152921504606846976,2305843009213693952,4611686018427387904}'::bigint[]) $$;

-- Bits of a Rice-T6 quotient q beyond the stop bit: the unary class, and
-- the extra part for classes of 6 and up (JavaScript's QC6).
CREATE OR REPLACE FUNCTION geotini._qc(q bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN q < 6 THEN q ELSE 2 * geotini._bl(q - 2) + 2 END $$;

-- Bits of a Rice parameter k written after the previous one, pk: the short
-- unary form, or 13 bits for the long form (8 zeros and 5 bits).
CREATE OR REPLACE FUNCTION geotini._pcost(k bigint, pk bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN geotini._zig(k - pk) < 8 THEN geotini._zig(k - pk) + 1 ELSE 13 END $$;

-- The reciprocal table of SPEC.md section 9.2, as a formula.
CREATE OR REPLACE FUNCTION geotini._inv(d bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT (16777216 + (d >> 1)) / d $$;

-- divSlope(a, b) of SPEC.md section 9.2, for 32-bit a and b.
CREATE OR REPLACE FUNCTION geotini._divslope(a bigint, b bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN b = 0 THEN 0::bigint
  WHEN b > 0 AND b < 512 THEN geotini._i32(a * geotini._inv(b)) >> 12
  WHEN b < 0 AND b > -512 THEN -(geotini._i32(a * geotini._inv(-b)) >> 12)
  ELSE geotini._i32(a << 12) / b END $$;

-- (mul32(m, s) + 2048) >> 12, the slope prediction of SPEC.md section 9.
CREATE OR REPLACE FUNCTION geotini._pred(m bigint, s bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT geotini._i32(geotini._i32(m * s) + 2048) >> 12 $$;

CREATE OR REPLACE FUNCTION geotini._ki(p integer) RETURNS integer
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:15]={0,0,0,0,0,3,6,9,13,16,19,23,26,29,33,36}'::integer[])[p] $$;

CREATE OR REPLACE FUNCTION geotini._cos2tab(i bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:16]={4096,4057,3940,3751,3495,3183,2826,2438,2048,1658,1270,913,601,345,156,39,16}'::bigint[])[i] $$;

-- 10^p as a bigint and as a double; both exact for p <= 15.
CREATE OR REPLACE FUNCTION geotini._pow(p integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:15]={1,10,100,1000,10000,100000,1000000,10000000,100000000,1000000000,10000000000,100000000000,1000000000000,10000000000000,100000000000000,1000000000000000}'::bigint[])[p] $$;

CREATE OR REPLACE FUNCTION geotini._powf(p integer) RETURNS float8
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:15]={1,10,100,1000,10000,100000,1000000,10000000,100000000,1000000000,10000000000,100000000000,1000000000000,10000000000000,100000000000000,1000000000000000}'::float8[])[p] $$;

-- cos2Int of SPEC.md section 9.4: u = min(256, floor(|lat0| * 256 / (90 * 10^p))),
-- computed exactly, then the interpolated 4096 * cos^2.
CREATE OR REPLACE FUNCTION geotini._cos2(lat0 bigint, p integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN abs(lat0) * 256 / (90 * geotini._pow(p)) >= 256 THEN 16::bigint
  ELSE (geotini._cos2tab((abs(lat0) * 256 / (90 * geotini._pow(p))) >> 4) * (16 - ((abs(lat0) * 256 / (90 * geotini._pow(p))) & 15))
      + geotini._cos2tab(((abs(lat0) * 256 / (90 * geotini._pow(p))) >> 4) + 1) * ((abs(lat0) * 256 / (90 * geotini._pow(p))) & 15) + 8) >> 4 END $$;

-- The low n bits of v as a bit string, n from 0 to 63.
CREATE OR REPLACE FUNCTION geotini._bits(v bigint, n integer) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT substring(v::bit(64) from 65 - n) $$;

-- Rounds a double half away from zero, exactly: 0.49999999999999994 gives
-- 0, and 2.5 gives 3. trunc() and the subtraction are exact for doubles, so
-- there's no rounding before the comparison.
CREATE OR REPLACE FUNCTION geotini._round(v float8) RETURNS float8
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN v < 0 THEN -(trunc(-v) + CASE WHEN -v - trunc(-v) >= 0.5 THEN 1 ELSE 0 END)
  ELSE trunc(v) + CASE WHEN v - trunc(v) >= 0.5 THEN 1 ELSE 0 END END $$;

-- ---------------------------------------------------------------- errors

CREATE OR REPLACE FUNCTION geotini._describe(code text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE code
  WHEN 'TRUNCATED' THEN 'the string ends too early'
  WHEN 'BAD_CHARACTER' THEN 'a character outside base64url'
  WHEN 'UNSUPPORTED_VERSION' THEN 'a later version of the format'
  WHEN 'BAD_HEADER' THEN 'an invalid header'
  WHEN 'NON_CANONICAL' THEN 'a field not in its shortest form'
  WHEN 'CHECKSUM' THEN 'the checksum doesn''t match'
  WHEN 'BAD_MODE' THEN 'a split predictor in a wide string'
  WHEN 'COUNT_TOO_LARGE' THEN 'a count larger than the string can hold'
  WHEN 'OUT_OF_RANGE' THEN 'a value buf of range'
  WHEN 'EMPTY_CLOSED_PATH' THEN 'a closed path with no points'
  WHEN 'TOO_DEEP' THEN 'collections nested more than 32 deep'
  WHEN 'TRAILING_DATA' THEN 'data after the geometry'
  WHEN 'WRONG_TYPE' THEN 'not a LineString'
  WHEN 'INVALID_PRECISION' THEN 'precision must be 0 to 15, or -1 for the main precision'
  WHEN 'INVALID_COORDINATE' THEN 'a coordinate that isn''t a finite number'
  WHEN 'COORDINATE_TOO_LARGE' THEN 'a coordinate past 2^50 after rounding'
  WHEN 'DIMENSION_MISMATCH' THEN 'positions with different numbers of values'
  WHEN 'INVALID_OPTION' THEN 'favor must be ''default'', ''size'' or ''speed'''
  WHEN 'INVALID_GEOJSON' THEN 'not a GeoJSON geometry object'
  WHEN 'INVALID_WKB' THEN 'not valid WKB'
  WHEN 'UNSUPPORTED_GEOMETRY' THEN 'a geometry GeoJSON can''t hold: curves, surfaces, XYM, or an empty point in a MultiPoint'
  WHEN 'INVALID_ARRAY' THEN 'points must be a two-dimensional float8 array of [lat, lng], 2 to 4 values each, without NULLs'
  ELSE '' END $$;

-- Raises 'geotini: CODE' with the code alone in DETAIL. Refused strings get
-- SQLSTATE 22P02 (invalid_text_representation); input an encoder can't take
-- gets 22023 (invalid_parameter_value).
CREATE OR REPLACE FUNCTION geotini._raise(code text, decoding boolean) RETURNS void
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  RAISE EXCEPTION USING ERRCODE = CASE WHEN decoding THEN '22P02' ELSE '22023' END,
    MESSAGE = 'geotini: ' || code, DETAIL = code, HINT = geotini._describe(code);
END $$;

-- ---------------------------------------------------------------- text, bits and CRC-32C

-- Bits to base64url characters: 6 bits a character, the last one padded
-- with zero bits.
CREATE OR REPLACE FUNCTION geotini._b64(b varbit) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  n integer := length(b);
  chars integer := (n + 5) / 6;
  a constant text := geotini._alpha();
  parts text[] := '{}';
  v integer;
  i integer := 1;
BEGIN
  IF n % 24 <> 0 THEN
    b := b || substring(B'00000000000000000000000' from 1 for 24 - n % 24);
  END IF;
  WHILE i <= n LOOP
    v := substring(b from i for 24)::bit(24)::integer;
    parts := parts || (substr(a, (v >> 18) + 1, 1) || substr(a, ((v >> 12) & 63) + 1, 1)
      || substr(a, ((v >> 6) & 63) + 1, 1) || substr(a, (v & 63) + 1, 1));
    i := i + 24;
  END LOOP;
  RETURN left(array_to_string(parts, ''), chars);
END $$;

CREATE OR REPLACE FUNCTION geotini._crctab(i integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT ('[0:255]={0,4067132163,3778769143,324072436,3348797215,904991772,648144872,3570033899,2329499855,2024987596,1809983544,2575936315,1296289744,3207089363,2893594407,1578318884,274646895,3795141740,4049975192,51262619,3619967088,632279923,922689671,3298075524,2592579488,1760304291,2075979607,2312596564,1562183871,2943781820,3156637768,1313733451,549293790,3537243613,3246849577,871202090,3878099393,357341890,102525238,4101499445,2858735121,1477399826,1264559846,3107202533,1845379342,2677391885,2361733625,2125378298,820201905,3263744690,3520608582,598981189,4151959214,85089709,373468761,3827903834,3124367742,1213305469,1526817161,2842354314,2107672161,2412447074,2627466902,1861252501,1098587580,3004210879,2688576843,1378610760,2262928035,1955203488,1742404180,2511436119,3416409459,969524848,714683780,3639785095,205050476,4266873199,3976438427,526918040,1361435347,2739821008,2954799652,1114974503,2529119692,1691668175,2005155131,2247081528,3690758684,697762079,986182379,3366744552,476452099,3993867776,4250756596,255256311,1640403810,2477592673,2164122517,1922457750,2791048317,1412925310,1197962378,3037525897,3944729517,427051182,170179418,4165941337,746937522,3740196785,3451792453,1070968646,1905808397,2213795598,2426610938,1657317369,3053634322,1147748369,1463399397,2773627110,4215344322,153784257,444234805,3893493558,1021025245,3467647198,3722505002,797665321,2197175160,1889384571,1674398607,2443626636,1164749927,3070701412,2757221520,1446797203,137323447,4198817972,3910406976,461344835,3484808360,1037989803,781091935,3705997148,2460548119,1623424788,1939049696,2180517859,1429367560,2807687179,3020495871,1180866812,410100952,3927582683,4182430767,186734380,3756733383,763408580,1053836080,3434856499,2722870694,1344288421,1131464017,2971354706,1708204729,2545590714,2229949006,1988219213,680717673,3673779818,3383336350,1002577565,4010310262,493091189,238226049,4233660802,2987750089,1082061258,1395524158,2705686845,1972364758,2279892693,2494862625,1725896226,952904198,3399985413,3656866545,731699698,4283874585,222117402,510512622,3959836397,3280807620,837199303,582374963,3504198960,68661723,4135334616,3844915500,390545967,1230274059,3141532936,2825850620,1510247935,2395924756,2091215383,1878366691,2644384480,3553878443,565732008,854102364,3229815391,340358836,3861050807,4117890627,119113024,1493875044,2875275879,3090270611,1247431312,2660249211,1828433272,2141937292,2378227087,3811616794,291187481,34330861,4032846830,615137029,3603020806,3314634738,939183345,1776939221,2609017814,2295496738,2058945313,2926798794,1545135305,1330124605,3173225534,4084100981,17165430,307568514,3762199681,888469610,3332340585,3587147933,665062302,2042050490,2346497209,2559330125,1793573966,3190661285,1279665062,1595330642,2910671697}'::bigint[])[i] $$;

-- CRC-32C (Castagnoli) of the ASCII bytes of s.
CREATE OR REPLACE FUNCTION geotini._crc32c(s text) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  b bytea := convert_to(s, 'SQL_ASCII');
  crc bigint := 4294967295;
  i integer;
BEGIN
  FOR i IN 0 .. length(b) - 1 LOOP
    crc := geotini._crctab(((crc # get_byte(b, i)) & 255)::integer) # (crc >> 8);
  END LOOP;
  RETURN crc # 4294967295;
END $$;

-- s with its 6-character checksum appended (SPEC.md section 12).
CREATE OR REPLACE FUNCTION geotini._addsum(s text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT s || geotini._b64(geotini._bits(geotini._crc32c(s), 32) || B'0000') $$;

-- ---------------------------------------------------------------- encoder: fields

-- A Rice parameter k after the previous one pk (SPEC.md section 8.1).
CREATE OR REPLACE FUNCTION geotini._param(k bigint, pk bigint, width integer) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN geotini._zig(k - pk) < 8 THEN geotini._bits(1, (geotini._zig(k - pk) + 1)::integer)
  ELSE geotini._bits(k, 8 + width) END $$;

-- A count (SPEC.md section 5): Exp-Golomb of order 3.
CREATE OR REPLACE FUNCTION geotini._count(n bigint) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT geotini._bits(n + 8, 2 * geotini._bl(n + 8) - 4) $$;

-- The mode's prefix code (SPEC.md section 9).
CREATE OR REPLACE FUNCTION geotini._mode(m integer) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:5]={00,01,10,110,1110,1111}'::varbit[])[m] $$;

-- The header (SPEC.md section 3). o holds the six option bits.
CREATE OR REPLACE FUNCTION geotini._header(t integer, p integer, o integer, zp integer, zpred integer, mp integer, mpred integer)
RETURNS varbit LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE
  WHEN o = 0 AND p IN (5, 6) THEN
    CASE WHEN t < 3 THEN geotini._bits((t << 1) | (p - 5), 4)
         WHEN t = 5 THEN geotini._bits(6 | (p - 5), 4)
         ELSE geotini._bits(CASE t WHEN 3 THEN 16 WHEN 4 THEN 18 ELSE 20 END | (p - 5), 5) END
  WHEN o = 0 AND p = 7 THEN
    CASE WHEN t IN (1, 2) THEN geotini._bits(21 + t, 5)
         ELSE geotini._bits(48 | CASE t WHEN 0 THEN 0 WHEN 3 THEN 1 WHEN 4 THEN 2 WHEN 5 THEN 3 ELSE 4 END, 6) END
  ELSE geotini._bits((14 << 13) | (t << 10) | (p << 6) | o, 17)
    || CASE WHEN o & 8 <> 0 THEN geotini._bits((zp << 1) | zpred, 5) ELSE B'' END
    || CASE WHEN o & 4 <> 0 THEN geotini._bits((mp << 1) | mpred, 5) ELSE B'' END
END $$;

-- The first position of an ordinary string: rotated truncated binary
-- (SPEC.md section 7), precisions 0 to 7.
CREATE OR REPLACE FUNCTION geotini._anchor(lat bigint, lng bigint, p integer) RETURNS varbit
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  f bigint := geotini._pow(p);
  buf varbit := B'';
  s integer; nn bigint; b integer; t bigint; u bigint;
BEGIN
  FOR s IN 0 .. 1 LOOP
    IF s = 0 THEN
      nn := 180 * f + 1;
      u := lat + CASE p WHEN 5 THEN 65 WHEN 6 THEN 15 ELSE 90 END * f;
    ELSE
      nn := 360 * f + 1;
      u := lng + CASE p WHEN 5 THEN 140 WHEN 6 THEN 30 ELSE 180 END * f;
    END IF;
    b := geotini._bl(nn) - 1;
    t := (1::bigint << (b + 1)) - nn;
    IF u < 0 THEN u := u + nn; END IF;
    IF u >= nn THEN u := u - nn; END IF;
    IF u < t THEN buf := buf || geotini._bits(u, b); ELSE buf := buf || geotini._bits(u + t, b + 1); END IF;
  END LOOP;
  RETURN buf;
END $$;

-- A Rice-T6 pair (SPEC.md section 8.4): both classes, both fields, then
-- the extra parts. Values up to 2^53.
CREATE OR REPLACE FUNCTION geotini._pair(z1 bigint, z2 bigint, k1 integer, k2 integer) RETURNS varbit
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  q1 bigint := z1 >> k1; q2 bigint := z2 >> k2;
  c1 integer; c2 integer; n1 integer := 0; n2 integer := 0; e1 bigint := 0; e2 bigint := 0;
  f1 bigint := z1 & ((1::bigint << k1) - 1); f2 bigint := z2 & ((1::bigint << k2) - 1);
  t integer;
BEGIN
  IF q1 < 6 THEN c1 := q1; ELSE n1 := geotini._bl(q1 - 2) - 1; c1 := n1 + 4; e1 := q1 - 2 - (1::bigint << n1); END IF;
  IF q2 < 6 THEN c2 := q2; ELSE n2 := geotini._bl(q2 - 2) - 1; c2 := n2 + 4; e2 := q2 - 2 - (1::bigint << n2); END IF;
  t := c1 + c2 + 2 + k1 + k2 + n1 + n2;
  IF t <= 62 THEN
    RETURN geotini._bits((((((((((1::bigint << (c2 + 1)) | 1) << k1) | f1) << k2) | f2) << n1) | e1) << n2) | e2, t);
  END IF;
  RETURN geotini._bits(1, c1 + 1) || geotini._bits(1, c2 + 1) || geotini._bits(f1, k1) || geotini._bits(f2, k2)
    || geotini._bits(e1, n1) || geotini._bits(e2, n2);
END $$;

-- A single Rice-T6 value.
CREATE OR REPLACE FUNCTION geotini._single(z bigint, k integer) RETURNS varbit
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  q bigint := z >> k; c integer; n integer := 0; e bigint := 0;
  f bigint := z & ((1::bigint << k) - 1);
BEGIN
  IF q < 6 THEN c := q; ELSE n := geotini._bl(q - 2) - 1; c := n + 4; e := q - 2 - (1::bigint << n); END IF;
  IF c + 1 + k + n <= 62 THEN
    RETURN geotini._bits((((1::bigint << k) | f) << n) | e, c + 1 + k + n);
  END IF;
  RETURN geotini._bits(1, c + 1) || geotini._bits(f, k) || geotini._bits(e, n);
END $$;

-- A block of values: putBlockFast. k1 = -2 writes nothing, k1 = -1 a
-- sparse mask and its marked pairs, k2 < 0 single values, otherwise pairs.
CREATE OR REPLACE FUNCTION geotini._block(z bigint[], o1 integer, o2 integer, cnt integer, k1 integer, k2 integer)
RETURNS varbit LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  buf varbit := B'';
  mask bigint := 0; j integer; a bigint; b bigint;
BEGIN
  IF k1 = -2 THEN RETURN buf; END IF;
  IF k1 = -1 THEN
    FOR j IN 0 .. cnt - 1 LOOP
      mask := (mask << 1) | CASE WHEN (z[o1 + j] | z[o2 + j]) <> 0 THEN 1 ELSE 0 END;
    END LOOP;
    buf := geotini._bits(mask, cnt);
    FOR j IN 0 .. cnt - 1 LOOP
      a := z[o1 + j]; b := z[o2 + j];
      IF (a | b) <> 0 THEN
        buf := buf || geotini._pair(a, CASE WHEN a = 0 THEN b - 1 ELSE b END, 0, 0);
      END IF;
    END LOOP;
    RETURN buf;
  END IF;
  IF k2 < 0 THEN
    FOR j IN 0 .. cnt - 1 LOOP buf := buf || geotini._single(z[o1 + j], k1); END LOOP;
    RETURN buf;
  END IF;
  FOR j IN 0 .. cnt - 1 LOOP buf := buf || geotini._pair(z[o1 + j], z[o2 + j], k1, k2); END LOOP;
  RETURN buf;
END $$;

-- ---------------------------------------------------------------- encoder: Rice parameter choice

-- chooseK: the Rice parameter for n values z[off .. off + n - 1] after the
-- previous parameter pk, len the sum of their bit lengths. mf is 0 for the
-- default encoder, 1 for favor 'speed', 2 for favor 'size'. Returns
-- bits * 64 + (k + 2).
CREATE OR REPLACE FUNCTION geotini._choose(z bigint[], off integer, n integer, pk integer, len bigint,
  paired boolean, zminor boolean, mf integer)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  e integer := off + n;
  best bigint := 1000000000; bk integer := 0; c bigint; ca bigint := 0; cb bigint := 0;
  allv bigint := 0; total bigint := 0; v bigint; q bigint;
  k integer; k0 integer; kv integer; i integer; cnt integer; a bigint; b bigint; ck0 bigint;
BEGIN
  IF len = 0 THEN
    ck0 := CASE WHEN pk = 0 THEN 1 WHEN pk <= 4 THEN 2 * pk ELSE 13 END + n;
    IF paired AND pk <= 2 AND 2 * (pk + 2) < ck0 THEN RETURN (2 * (pk + 2)) * 64; END IF;
    IF zminor AND pk <= 3 AND 2 * (pk + 1) < ck0 THEN RETURN (2 * (pk + 1)) * 64 + 1; END IF;
    RETURN ck0 * 64 + 2;
  END IF;
  k0 := (((len + (n >> 1)) * ((65536 + n - 1) / n)) >> 16) - 1;
  IF k0 < 0 THEN k0 := 0; ELSIF k0 > 23 THEN k0 := 23; END IF;
  IF mf = 2 THEN
    FOR k IN 0 .. 24 LOOP
      c := geotini._pcost(k, pk) + n * (k + 1);
      i := off;
      WHILE i < e AND c < best LOOP c := c + geotini._qc(z[i] >> k); i := i + 1; END LOOP;
      IF c < best THEN best := c; bk := k; END IF;
    END LOOP;
  ELSE
    FOR i IN off .. e - 1 LOOP
      v := z[i]; allv := allv | v; total := total + v;
      q := v >> k0;
      ca := ca + geotini._qc(q);
      cb := cb + geotini._qc(q >> 1);
    END LOOP;
    ca := ca + n * (k0 + 1) + geotini._pcost(k0, pk);
    cb := cb + n * (k0 + 2) + geotini._pcost(k0 + 1, pk);
    IF mf = 1 THEN
      IF cb < ca THEN RETURN cb * 64 + k0 + 3; END IF;
      RETURN ca * 64 + k0 + 2;
    END IF;
    IF cb < ca THEN best := cb; bk := k0 + 1; ELSE best := ca; bk := k0; END IF;
    IF (allv >> (k0 + 4)) <> 0 THEN
      -- JavaScript: 31 - Math.clz32(total / n), the mean's bit length - 1.
      kv := CASE WHEN total < n THEN 0 ELSE geotini._bl(floor(total::float8 / n)::bigint) - 1 END;
      IF kv > 24 THEN kv := 24; END IF;
      IF kv > k0 + 1 THEN
        c := n * (kv + 1) + geotini._pcost(kv, pk);
        i := off;
        WHILE i < e AND c < best LOOP c := c + geotini._qc(z[i] >> kv); i := i + 1; END LOOP;
        IF c < best THEN best := c; bk := kv; END IF;
      END IF;
    END IF;
  END IF;
  IF paired AND pk <= 2 AND (mf = 2 OR len <= (n >> 2)) THEN
    cnt := n >> 1;
    c := 2 * (pk + 1) + cnt;
    i := 0;
    WHILE i < cnt AND c < best LOOP
      a := z[off + i]; b := z[off + cnt + i];
      IF (a | b) <> 0 THEN
        c := c + 2 + geotini._qc(a) + geotini._qc(CASE WHEN a = 0 THEN b - 1 ELSE b END);
      END IF;
      i := i + 1;
    END LOOP;
    IF c + (CASE WHEN mf = 2 THEN 0 ELSE 3 END) < best THEN best := c; bk := -1; END IF;
  END IF;
  RETURN best * 64 + bk + 2;
END $$;

-- quickBits: an estimate of a block's bits from its average bit length.
-- Returns bits * 64 + (k + 2), k being JavaScript's QB_K.
CREATE OR REPLACE FUNCTION geotini._quick(z bigint[], off integer, n integer, len bigint, paired boolean, allowzero boolean)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  k integer; ca bigint := 0; cb bigint := 0; q bigint; i integer;
BEGIN
  IF len = 0 THEN
    IF paired THEN RETURN 4 * 64; END IF;
    IF allowzero THEN RETURN 2 * 64 + 1; END IF;
    RETURN (n + 1) * 64 + 2;
  END IF;
  k := (((len + (n >> 1)) * ((65536 + n - 1) / n)) >> 16) - 1;
  IF k < 0 THEN k := 0; ELSIF k > 23 THEN k := 23; END IF;
  FOR i IN off .. off + n - 1 LOOP
    q := z[i] >> k;
    ca := ca + geotini._qc(q);
    cb := cb + geotini._qc(q >> 1);
  END LOOP;
  IF cb + n < ca THEN RETURN (n * (k + 2) + cb) * 64 + k + 3; END IF;
  RETURN (n * (k + 1) + ca) * 64 + k + 2;
END $$;

-- ---------------------------------------------------------------- encoder: residuals

-- pairedValues: the residuals of one block of steps i .. i + cnt - 1 for
-- delta (at 0), d2 (at 32) and, with ema, ema (at 64), each as cnt values
-- for latitude then cnt for longitude. Index 96 .. 99 hold the predictor
-- state after the block (va, vb, ea, eb), 100 .. 102 the bit lengths.
CREATE OR REPLACE FUNCTION geotini._paired(qa bigint[], qb bigint[], i integer, cnt integer, isfirst boolean,
  withema boolean, va bigint, vb bigint, ea bigint, eb bigint)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  r bigint[] := array_fill(0::bigint, ARRAY[103], ARRAY[0]);
  pa bigint := qa[i - 1]; pb bigint := qb[i - 1];
  l0 bigint := 0; l1 bigint := 0; l4 bigint := 0;
  j integer; a bigint; b bigint; da bigint; db bigint; x bigint; y bigint;
BEGIN
  FOR j IN 0 .. cnt - 1 LOOP
    a := qa[i + j]; b := qb[i + j];
    da := geotini._i32(a - pa); db := geotini._i32(b - pb); pa := a; pb := b;
    x := geotini._zig(da); y := geotini._zig(db);
    r[j] := x; r[cnt + j] := y; l0 := l0 + geotini._bl(x) + geotini._bl(y);
    x := geotini._zig(geotini._i32(da - va)); y := geotini._zig(geotini._i32(db - vb)); va := da; vb := db;
    r[32 + j] := x; r[32 + cnt + j] := y; l1 := l1 + geotini._bl(x) + geotini._bl(y);
    IF withema THEN
      x := geotini._zig(geotini._i32(da - ea)); y := geotini._zig(geotini._i32(db - eb));
      IF isfirst AND j = 0 THEN ea := da; eb := db;
      ELSE ea := geotini._i32(ea + da) >> 1; eb := geotini._i32(eb + db) >> 1; END IF;
      r[64 + j] := x; r[64 + cnt + j] := y; l4 := l4 + geotini._bl(x) + geotini._bl(y);
    END IF;
  END LOOP;
  r[96] := va; r[97] := vb; r[98] := ea; r[99] := eb; r[100] := l0; r[101] := l1; r[102] := l4;
  RETURN r;
END $$;

-- pairedOne: the residuals of one mode (0, 1 or 4) at 0 .. 2 * cnt - 1;
-- 96, 97 the state after the block and 98 the bit lengths.
CREATE OR REPLACE FUNCTION geotini._paired1(qa bigint[], qb bigint[], mode integer, i integer, cnt integer,
  isfirst boolean, va bigint, vb bigint)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  r bigint[] := array_fill(0::bigint, ARRAY[99], ARRAY[0]);
  pa bigint := qa[i - 1]; pb bigint := qb[i - 1]; l bigint := 0;
  j integer; a bigint; b bigint; da bigint; db bigint; x bigint; y bigint;
BEGIN
  FOR j IN 0 .. cnt - 1 LOOP
    a := qa[i + j]; b := qb[i + j];
    da := geotini._i32(a - pa); db := geotini._i32(b - pb); pa := a; pb := b;
    IF mode = 4 THEN
      x := geotini._i32(da - va); y := geotini._i32(db - vb);
      IF isfirst AND j = 0 THEN va := da; vb := db;
      ELSE va := geotini._i32(va + da) >> 1; vb := geotini._i32(vb + db) >> 1; END IF;
    ELSIF mode = 1 THEN
      x := geotini._i32(da - va); y := geotini._i32(db - vb); va := da; vb := db;
    ELSE
      x := da; y := db; va := da; vb := db;
    END IF;
    x := geotini._zig(x); y := geotini._zig(y);
    r[j] := x; r[cnt + j] := y; l := l + geotini._bl(x) + geotini._bl(y);
  END LOOP;
  r[96] := va; r[97] := vb; r[98] := l;
  RETURN r;
END $$;

-- slopeValues: the residuals of modes 2 and 5 for one block. Index 96 +
-- j holds the folded major steps (mode 2), 112 + j the linear ones (mode
-- 5), 128 + j the minor errors; for the path's first step 96 and 112 hold
-- zig(da) and 128 zig(db). 144 .. 147 hold the state (sw, s, g, pM), 148
-- .. 150 the bit lengths (mode 2, mode 5, minor), and 151 is 1 when a step
-- couldn't be folded.
CREATE OR REPLACE FUNCTION geotini._slope(qa bigint[], qb bigint[], i integer, cnt integer, isfirst boolean,
  sw bigint, s bigint, g bigint, pm bigint)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  r bigint[] := array_fill(0::bigint, ARRAY[56], ARRAY[96]);
  pa bigint := qa[i - 1]; pb bigint := qb[i - 1];
  l2 bigint := 0; l5 bigint := 0; lm bigint := 0; over integer := 0;
  j integer; a bigint; b bigint; da bigint; db bigint; dmaj bigint; dmin bigint;
  ev bigint; ez bigint; u bigint; fz bigint; lz bigint; adm bigint; admaj bigint; ds bigint;
BEGIN
  FOR j IN 0 .. cnt - 1 LOOP
    a := qa[i + j]; b := qb[i + j];
    da := geotini._i32(a - pa); db := geotini._i32(b - pb); pa := a; pb := b;
    IF isfirst AND j = 0 THEN
      r[96] := geotini._zig(da); r[112] := r[96]; r[128] := geotini._zig(db);
      sw := CASE WHEN abs(db) >= abs(da) THEN -1 ELSE 0 END;
      IF sw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
      s := geotini._divslope(dmin, dmaj); pm := dmaj;
      g := CASE WHEN dmaj <> 0 THEN dmaj >> 31 ELSE 0 END;
      CONTINUE;
    END IF;
    IF sw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
    ev := geotini._i32(dmin - geotini._pred(dmaj, s));
    ez := geotini._zig(ev);
    r[128 + j] := ez; lm := lm + geotini._bl(ez);
    u := geotini._i32((dmaj # g) - g);
    IF u < -536870912 THEN over := 1; END IF;
    -- JavaScript: u + ((u * (1 / 7)) | 0), with the double 1/7; stored in
    -- an Int32Array and read unsigned.
    fz := CASE WHEN u < 0 THEN ((~u) * 8 + 7) & 4294967295
      ELSE u + trunc(u::float8 * (1::float8 / 7::float8))::bigint END;
    r[96 + j] := fz; l2 := l2 + geotini._bl(fz);
    lz := geotini._zig(geotini._i32(dmaj - pm));
    r[112 + j] := lz; l5 := l5 + geotini._bl(lz);
    pm := dmaj; adm := abs(dmin); admaj := abs(dmaj);
    IF adm > admaj THEN
      sw := ~sw;
      IF adm < 512 THEN
        s := (geotini._i32(dmaj * geotini._inv(adm)) >> 12) * CASE WHEN dmin < 0 THEN -1 ELSE 1 END;
      ELSE
        s := geotini._i32(dmaj << 12) / dmin;
      END IF;
      pm := dmin;
    ELSIF ev <> 0 AND dmaj <> 0 THEN
      IF admaj < 512 THEN
        ds := (geotini._i32(ev * geotini._inv(admaj)) >> 12) * CASE WHEN dmaj < 0 THEN -1 ELSE 1 END;
      ELSE
        ds := geotini._i32(ev << 12) / dmaj;
      END IF;
      IF admaj < 4 THEN ds := ds >> 1; END IF;
      s := geotini._i32(s + ds);
    END IF;
    IF pm <> 0 THEN g := pm >> 31; END IF;
  END LOOP;
  r[144] := sw; r[145] := s; r[146] := g; r[147] := pm;
  r[148] := l2; r[149] := l5; r[150] := lm; r[151] := over;
  RETURN r;
END $$;

-- slopeHope: a cheap estimate of the slope modes' cost over steps i ..
-- e - 1, in doubles as JavaScript computes it. Returns {hm, hl, hr}.
CREATE OR REPLACE FUNCTION geotini._slopehope(qa bigint[], qb bigint[], i integer, e integer, warm integer)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  pa bigint := qa[i - 1]; pb bigint := qb[i - 1];
  sa bigint := 0; sb bigint := 0; hm bigint := 0; hl bigint := 0; hr bigint := 0;
  da bigint; db bigint; x bigint; y bigint; r bigint; c float8; t bigint;
BEGIN
  IF warm <> 0 THEN sa := pa - qa[i - 2]; sb := pb - qb[i - 2]; END IF;
  WHILE i < e LOOP
    da := qa[i] - pa; db := qb[i] - pb; pa := qa[i]; pb := qb[i];
    r := greatest(abs(sa), abs(sb));
    x := greatest(abs(da), abs(db)); y := least(abs(da), abs(db));
    IF x > 0 THEN hm := hm + 1 + geotini._bl(x); END IF;
    IF x <> r THEN hl := hl + 1 + geotini._bl(abs(x - r)); END IF;
    IF r > 0 THEN
      c := abs(da::float8 * sb::float8 - db::float8 * sa::float8);
      IF c > 0 THEN
        t := CASE WHEN c < 4294967296 THEN 1 + geotini._bl(c::bigint)
          ELSE 33 + geotini._bl(floor(c / 4294967296)::bigint % 4294967296) END - geotini._bl(r);
        hr := hr + greatest(t, 1);
      END IF;
    ELSIF y > 0 THEN
      hr := hr + 1 + geotini._bl(y);
    END IF;
    sa := da; sb := db;
    i := i + 1;
  END LOOP;
  RETURN ARRAY[hm, hl, hr];
END $$;

-- orthoHope: does a closed ring starting at `at` look rectangular?
CREATE OR REPLACE FUNCTION geotini._orthohope(qa bigint[], qb bigint[], at integer, m integer, p integer)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  c2 float8 := geotini._cos2(qa[at], p)::float8 * (1::float8 / 4096::float8);
  da1 float8 := qa[at + 1] - qa[at]; db1 float8 := qb[at + 1] - qb[at];
  da2 float8 := qa[at + 2] - qa[at + 1]; db2 float8 := qb[at + 2] - qb[at + 1];
  da3 float8; db3 float8;
BEGIN
  IF (da1 = 0 AND db1 = 0) OR abs(da1 * da2 + db1 * db2 * c2) <= abs(da1 * db2 - db1 * da2) * 0.7::float8 THEN
    RETURN true;
  END IF;
  IF m >= 5 THEN
    da3 := qa[at + 3] - qa[at + 2]; db3 := qb[at + 3] - qb[at + 2];
    IF abs(da2 * da3 + db2 * db3 * c2) <= abs(da2 * db3 - db2 * da3) * 0.7::float8 THEN RETURN true; END IF;
  END IF;
  RETURN false;
END $$;

-- setOrthoFrame: the U and V axes of mode 3 from a wall (ua, ub).
-- Returns {swU, sU, swV, sV}.
CREATE OR REPLACE FUNCTION geotini._orthoframe(ua bigint, ub bigint, c2 bigint)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  va bigint; vb bigint; r bigint[] := '{0,0,0,0}';
BEGIN
  WHILE abs(ua) >= 262144 OR abs(ub) >= 262144 LOOP ua := ua >> 1; ub := ub >> 1; END LOOP;
  va := -((c2 * ub + 2048) >> 12); vb := ua;
  IF abs(ub) >= abs(ua) THEN r[1] := 1; r[2] := geotini._divslope(ua, ub);
  ELSE r[1] := 0; r[2] := geotini._divslope(ub, ua); END IF;
  IF abs(vb) >= abs(va) THEN r[3] := 1; r[4] := geotini._divslope(va, vb);
  ELSE r[3] := 0; r[4] := geotini._divslope(vb, va); END IF;
  RETURN r;
END $$;

-- emitOrthoBlock: one block of mode 3 values; z[144 ..] holds the values
-- coded with k1, z[162 ..] those coded with k2.
CREATE OR REPLACE FUNCTION geotini._orthoblock(z bigint[], cnt integer, i integer, n integer, closingk2 boolean,
  rk1 integer, rk2 integer)
RETURNS varbit LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  buf varbit := B''; p1 integer := 0; p2 integer := 0; j integer; idx integer;
BEGIN
  FOR j IN 0 .. cnt - 1 LOOP
    idx := i + j;
    IF idx = 0 THEN
      buf := buf || geotini._pair(z[144 + p1], z[145 + p1], rk1, rk1); p1 := p1 + 2;
    ELSIF closingk2 AND idx = n - 1 THEN
      IF rk2 >= 0 THEN buf := buf || geotini._pair(z[162 + p2], z[163 + p2], rk2, rk2); END IF;
      p2 := p2 + 2;
    ELSIF rk2 < 0 THEN
      buf := buf || geotini._single(z[144 + p1], rk1); p1 := p1 + 1; p2 := p2 + 1;
    ELSE
      buf := buf || geotini._pair(z[144 + p1], z[162 + p2], rk1, rk2); p1 := p1 + 1; p2 := p2 + 1;
    END IF;
  END LOOP;
  RETURN buf;
END $$;

-- orthoPath: prices (and with emit, writes) one path in mode 3. quick
-- prices with quickBits instead of chooseK, and stops after maxsteps
-- steps. Returns the bits, the Rice parameters to carry, the steps priced
-- and the bits written.
CREATE OR REPLACE FUNCTION geotini._ortho(qa bigint[], qb bigint[], at integer, m integer, closed integer, p integer,
  ck1 integer, ck2 integer, mf integer, emit boolean, quick boolean, maxsteps bigint,
  OUT bits bigint, OUT k1 integer, OUT k2 integer, OUT steps integer, OUT buf varbit)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  n integer := m - 1; lat0 bigint := qa[at]; lng0 bigint := qb[at];
  c2 bigint := geotini._cos2(qa[at], p); c2s bigint := geotini._cos2(qa[at], p) >> 4;
  z bigint[] := array_fill(0::bigint, ARRAY[48], ARRAY[144]);
  da1 bigint := 0; db1 bigint := 0; da2 bigint; db2 bigint; da3 bigint; db3 bigint;
  ua bigint; ub bigint; fva bigint; fvb bigint; swv bigint; sv bigint;
  dmaj bigint; dmin bigint; ev bigint; ea bigint; eb bigint; l1 bigint; l2 bigint;
  rk1 integer; rk2 integer; r bigint;
  closingk2 boolean := closed = 1 AND m >= 4; lim integer;
  swu bigint := 0; su bigint := 0; maxl1 bigint := 0; nextv integer := 1; fr bigint[];
  i integer := 0; j integer; cnt integer; n1 integer; n2 integer; idx integer; pi integer;
  da bigint; db bigint; za bigint; zb bigint; cw bigint; cs bigint; pa bigint; pb bigint; wb bigint; den bigint; num bigint;
  wasu boolean; ow bigint; os bigint; oerr bigint; st boolean; ada bigint; adb bigint;
BEGIN
  bits := 0; k1 := ck1; k2 := ck2; steps := 0; buf := B'';
  swv := 0; sv := 0;
  IF m = 4 AND closed = 1 THEN
    -- A rectangle's 5 points: the corner closes a parallelogram.
    steps := 3;
    da1 := geotini._i32(qa[at + 1] - lat0); db1 := geotini._i32(qb[at + 1] - lng0);
    da2 := geotini._i32(qa[at + 2] - qa[at + 1]); db2 := geotini._i32(qb[at + 2] - qb[at + 1]);
    da3 := geotini._i32(qa[at + 3] - qa[at + 2]); db3 := geotini._i32(qb[at + 3] - qb[at + 2]);
    ua := da1; ub := db1;
    WHILE abs(ua) >= 262144 OR abs(ub) >= 262144 LOOP ua := ua >> 1; ub := ub >> 1; END LOOP;
    fva := -((c2 * ub + 2048) >> 12); fvb := ua;
    IF abs(fvb) >= abs(fva) THEN swv := 1; sv := geotini._divslope(fva, fvb);
    ELSE swv := 0; sv := geotini._divslope(fvb, fva); END IF;
    IF swv = 1 THEN dmaj := db2; dmin := da2; ELSE dmaj := da2; dmin := db2; END IF;
    ev := geotini._i32(dmin - geotini._pred(dmaj, sv));
    ea := geotini._i32(da3 + da1); eb := geotini._i32(db3 + db1);
    z[144] := geotini._zig(da1); z[145] := geotini._zig(db1); z[146] := geotini._zig(dmaj);
    z[162] := geotini._zig(ev); z[163] := geotini._zig(ea); z[164] := geotini._zig(eb);
    l1 := geotini._bl(z[144]) + geotini._bl(z[145]) + geotini._bl(z[146]);
    l2 := geotini._bl(z[162]) + geotini._bl(z[163]) + geotini._bl(z[164]);
    IF quick THEN
      bits := (geotini._quick(z, 144, 3, l1, false, false) >> 6) + (geotini._quick(z, 162, 3, l2, false, true) >> 6) + 2;
      RETURN;
    END IF;
    r := geotini._choose(z, 144, 3, ck1, l1, false, false, mf); rk1 := (r & 63) - 2; bits := r >> 6;
    r := geotini._choose(z, 162, 3, ck2, l2, false, true, mf); rk2 := (r & 63) - 2; bits := bits + (r >> 6);
    k1 := rk1; k2 := greatest(rk2, 0);
    IF emit THEN
      buf := geotini._param(rk1, ck1, 5) || geotini._param(rk2, ck2, 5) || geotini._orthoblock(z, 3, 0, 3, true, rk1, rk2);
    END IF;
    RETURN;
  END IF;
  lim := least(maxsteps, n);
  WHILE i < lim LOOP
    cnt := least(16, n - i); steps := steps + cnt;
    n1 := 0; n2 := 0; l1 := 0; l2 := 0;
    FOR j IN 0 .. cnt - 1 LOOP
      idx := i + j; pi := at + 1 + idx;
      da := geotini._i32(qa[pi] - qa[pi - 1]); db := geotini._i32(qb[pi] - qb[pi - 1]);
      IF idx = 0 THEN
        za := geotini._zig(da); zb := geotini._zig(db);
        z[144 + n1] := za; z[145 + n1] := zb; n1 := n1 + 2; l1 := l1 + geotini._bl(za) + geotini._bl(zb);
        da1 := da; db1 := db;
        fr := geotini._orthoframe(da, db, c2); swu := fr[1]; su := fr[2]; swv := fr[3]; sv := fr[4];
        maxl1 := abs(da) + abs(db); nextv := 1;
      ELSIF closingk2 AND idx = n - 1 THEN
        IF nextv = 1 THEN cw := swv; cs := sv; ELSE cw := swu; cs := su; END IF;
        IF cw = 1 THEN pa := cs >> 4; pb := 256; ELSE pa := 256; pb := cs >> 4; END IF;
        wb := (c2s * pb + 128) >> 8; den := pa * pa + wb * pb;
        num := geotini._i32(lat0 - qa[pi - 1]) * pa + geotini._i32(lng0 - qb[pi - 1]) * wb;
        ea := geotini._i32(da - geotini._i32((num * pa) / den)); eb := geotini._i32(db - geotini._i32((num * pb) / den));
        za := geotini._zig(ea); zb := geotini._zig(eb);
        z[162 + n2] := za; z[163 + n2] := zb; n2 := n2 + 2; l2 := l2 + geotini._bl(za) + geotini._bl(zb);
      ELSE
        IF nextv = 1 THEN cw := swv; cs := sv; ELSE cw := swu; cs := su; END IF;
        IF cw = 1 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
        ev := geotini._i32(dmin - geotini._pred(dmaj, cs));
        za := geotini._zig(dmaj); zb := geotini._zig(ev);
        z[144 + n1] := za; n1 := n1 + 1; z[162 + n2] := zb; n2 := n2 + 1;
        l1 := l1 + geotini._bl(za); l2 := l2 + geotini._bl(zb);
        wasu := nextv = 0;
        IF ev <> 0 THEN
          IF nextv = 1 THEN ow := swu; os := su; ELSE ow := swv; os := sv; END IF;
          IF ow = 1 THEN oerr := geotini._i32(da - geotini._pred(db, os));
          ELSE oerr := geotini._i32(db - geotini._pred(da, os)); END IF;
          st := abs(ev) <= abs(oerr);
          wasu := CASE WHEN nextv = 1 THEN NOT st ELSE st END;
        END IF;
        nextv := CASE WHEN wasu THEN 1 ELSE 0 END;
        ada := abs(da); adb := abs(db);
        IF ada < 262144 AND adb < 262144 AND ada + adb > maxl1 THEN
          maxl1 := ada + adb;
          IF wasu THEN fr := geotini._orthoframe(da, db, c2);
          ELSE fr := geotini._orthoframe(db, geotini._i32(-(geotini._i32(da << 12) / c2)), c2); END IF;
          swu := fr[1]; su := fr[2]; swv := fr[3]; sv := fr[4];
        END IF;
      END IF;
    END LOOP;
    IF quick THEN
      IF n1 > 0 THEN bits := bits + (geotini._quick(z, 144, n1, l1, false, false) >> 6) + 1; END IF;
      IF n2 > 0 THEN bits := bits + (geotini._quick(z, 162, n2, l2, false, true) >> 6) + 1; END IF;
    ELSE
      rk1 := k1; rk2 := k2;
      IF n1 > 0 THEN r := geotini._choose(z, 144, n1, k1, l1, false, false, mf); rk1 := (r & 63) - 2; bits := bits + (r >> 6); END IF;
      IF n2 > 0 THEN r := geotini._choose(z, 162, n2, k2, l2, false, true, mf); rk2 := (r & 63) - 2; bits := bits + (r >> 6); END IF;
      IF emit THEN
        IF n1 > 0 THEN buf := buf || geotini._param(rk1, k1, 5); END IF;
        IF n2 > 0 THEN buf := buf || geotini._param(rk2, k2, 5); END IF;
        buf := buf || geotini._orthoblock(z, cnt, i, n, closingk2, rk1, rk2);
      END IF;
      IF n1 > 0 THEN k1 := rk1; END IF;
      IF n2 > 0 THEN k2 := greatest(rk2, 0); END IF;
    END IF;
    i := i + 16;
  END LOOP;
END $$;

-- ---------------------------------------------------------------- encoder: mode choice and path blocks

-- The first block of a slope path, as JavaScript prices it: z[144] and
-- z[145] are step 1's pair, z[146 ..] the major steps after it, taken
-- from z[src + 1 ..].
CREATE OR REPLACE FUNCTION geotini._slopefirst(r bigint[], src integer, cnt integer) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE w bigint[] := r; j integer;
BEGIN
  w[144] := r[96]; w[145] := r[128];
  FOR j IN 1 .. cnt - 1 LOOP w[145 + j] := r[src + j]; END LOOP;
  RETURN w;
END $$;

-- pickModeGeo: the mode of the geometry whose paths are first .. last - 1.
-- favor is 0 (default), 1 ('speed') or 2 ('size').
CREATE OR REPLACE FUNCTION geotini._pick(qa bigint[], qb bigint[], ps integer[], pm integer[], pc integer[],
  first integer, last integer, p integer, favor integer, ek1 integer, ek2 integer)
RETURNS integer LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  exact boolean := favor = 2; speed boolean := favor = 1; mf integer := favor;
  total integer := 0; closed4 boolean := false; nw integer := 0; pts integer := 0;
  ws integer[] := '{}'; we integer[] := '{}'; wi integer[] := '{}';
  t integer; w integer; g bigint; before integer; ffrom integer; wat integer; wend integer; stop integer;
  sample integer; windows integer; one boolean; withema boolean;
  c0 bigint := 2; c1 bigint := 2; c4 bigint := 4; l0 bigint := 0; l1 bigint := 0;
  k0 integer := ek1; kk1 integer := ek1; k4 integer := ek1;
  va bigint; vb bigint; ea bigint; eb bigint; r bigint[]; rr bigint; i integer; cnt integer; inside boolean;
  coord integer := 0; best bigint := 0; bestsplit float8 := 1e9; splitmode integer := -1;
  budget bigint; co bigint; ok1 integer; ok2 integer; checked bigint; o record; sc float8;
  hope boolean; h bigint[]; hm bigint; hl bigint; hr bigint;
  c2 float8; c5 float8; sk2 integer; sk5 integer; sm2 integer; sm5 integer; over boolean := false;
  sw bigint; s bigint; sg bigint; spm bigint; z0a bigint; z0b bigint; l0ab bigint; wz bigint[]; cm bigint;
  thresh float8;
BEGIN
  FOR t IN first .. last - 1 LOOP
    IF pm[t] > 1 THEN total := total + pm[t] - 1; END IF;
    IF NOT closed4 AND pc[t] = 1 AND pm[t] >= 4
       AND (exact OR (pm[t] <= 64 AND geotini._orthohope(qa, qb, ps[t], pm[t], p))) THEN
      closed4 := true;
    END IF;
  END LOOP;
  IF total = 0 THEN RETURN 0; END IF;

  -- The windows of steps to price: all of them, or up to 10 of 16 steps.
  sample := CASE WHEN exact THEN total ELSE greatest(64, least(160, total >> 2)) END;
  IF sample >= total THEN
    FOR t IN first .. last - 1 LOOP
      IF pm[t] > 1 THEN
        ws := ws || (ps[t] + 1); we := we || (ps[t] + pm[t]); wi := wi || 0; nw := nw + 1;
      END IF;
    END LOOP;
    pts := total;
  ELSE
    windows := sample >> 4;
    t := first; before := 0;
    FOR w IN 0 .. windows - 1 LOOP
      g := ((total - 16)::bigint * w) / (windows - 1);
      WHILE pm[t] < 2 OR g >= before + pm[t] - 1 LOOP
        IF pm[t] > 1 THEN before := before + pm[t] - 1; END IF;
        t := t + 1;
      END LOOP;
      ffrom := ps[t] + 1; wat := ffrom + g - before; wend := ps[t] + pm[t];
      stop := least(wat + 16, wend);
      ws := ws || wat; we := we || stop; wi := wi || CASE WHEN wat > ffrom THEN 1 ELSE 0 END; nw := nw + 1;
      pts := pts + stop - wat;
    END LOOP;
  END IF;

  -- The paired modes.
  one := last - first = 1 AND pm[first] - 1 <= 16;
  withema := NOT speed AND (exact OR total >= 48);
  FOR w IN 1 .. nw LOOP
    inside := wi[w] = 1;
    va := 0; vb := 0; ea := 0; eb := 0;
    IF inside THEN
      r := geotini._paired(qa, qb, ws[w] - 1, 1, false, withema, va, vb, ea, eb);
      va := r[96]; vb := r[97]; ea := r[98]; eb := r[99];
    END IF;
    i := ws[w];
    WHILE i < we[w] LOOP
      cnt := least(16, we[w] - i);
      r := geotini._paired(qa, qb, i, cnt, NOT inside AND i = ws[w], withema, va, vb, ea, eb);
      va := r[96]; vb := r[97]; ea := r[98]; eb := r[99];
      IF one AND NOT exact THEN
        l0 := r[100]; l1 := r[101];
      ELSIF exact THEN
        rr := geotini._choose(r, 0, cnt * 2, k0, r[100], true, false, 2); c0 := c0 + (rr >> 6); k0 := greatest((rr & 63) - 2, 0);
        rr := geotini._choose(r, 32, cnt * 2, kk1, r[101], true, false, 2); c1 := c1 + (rr >> 6); kk1 := greatest((rr & 63) - 2, 0);
        rr := geotini._choose(r, 64, cnt * 2, k4, r[102], true, false, 2); c4 := c4 + (rr >> 6); k4 := greatest((rr & 63) - 2, 0);
      ELSE
        c0 := c0 + (geotini._quick(r, 0, cnt * 2, r[100], true, false) >> 6) + 1;
        c1 := c1 + (geotini._quick(r, 32, cnt * 2, r[101], true, false) >> 6) + 1;
        IF withema THEN c4 := c4 + (geotini._quick(r, 64, cnt * 2, r[102], true, false) >> 6) + 1; END IF;
      END IF;
      i := i + 16;
    END LOOP;
  END LOOP;
  IF one AND NOT exact THEN
    coord := CASE WHEN l1 < l0 THEN 1 ELSE 0 END;
    IF (CASE WHEN coord = 1 THEN l0 - l1 ELSE l1 - l0 END)::float8
       > 0.02::float8 * (CASE WHEN coord = 1 THEN l1 ELSE l0 END + 3 * pts)::float8 THEN
      IF speed OR (NOT closed4 AND pts + 1 < 4) THEN RETURN coord; END IF;
      best := 2 + (geotini._quick(r, coord << 5, pts << 1, CASE WHEN coord = 1 THEN l1 ELSE l0 END, true, false) >> 6) + 1;
    ELSE
      c0 := 2 + (geotini._quick(r, 0, pts << 1, l0, true, false) >> 6) + 1;
      c1 := 2 + (geotini._quick(r, 32, pts << 1, l1, true, false) >> 6) + 1;
      coord := CASE WHEN c1 < c0 THEN 1 ELSE 0 END;
      best := CASE WHEN coord = 1 THEN c1 ELSE c0 END;
    END IF;
  ELSE
    best := c0; coord := 0;
    IF c1 < best THEN best := c1; coord := 1; END IF;
    IF withema AND c4::float8 < best::float8 * (CASE WHEN exact THEN 1::float8 ELSE 1::float8 - 0.015::float8 END) THEN
      best := c4; coord := 4;
    END IF;
  END IF;
  IF speed THEN RETURN coord; END IF;

  -- Ortho, when a closed ring looks rectangular.
  IF closed4 THEN
    budget := CASE WHEN exact THEN 1000000000 ELSE 32 END;
    co := 0; ok1 := ek1; ok2 := ek2; checked := 0;
    t := first;
    WHILE t < last AND checked < budget LOOP
      IF pm[t] > 1 THEN
        o := geotini._ortho(qa, qb, ps[t], pm[t], pc[t], p, ok1, ok2, mf, false, NOT exact, budget - checked);
        co := co + o.bits; ok1 := o.k1; ok2 := o.k2; checked := checked + o.steps;
        EXIT WHEN NOT exact AND checked >= 16 AND co * pts > best * checked;
      END IF;
      t := t + 1;
    END LOOP;
    IF checked > 0 THEN
      sc := 3::float8 + co::float8 * (pts::float8 / checked::float8);
      IF sc < bestsplit THEN bestsplit := sc; splitmode := 3; END IF;
    END IF;
  END IF;

  -- The slope modes, when a cheap estimate says they can win.
  IF exact OR pts + 1 >= 4 THEN
    hope := true;
    IF NOT exact THEN
      hm := 0; hl := 0; hr := 0;
      FOR w IN 1 .. nw LOOP
        h := geotini._slopehope(qa, qb, ws[w], we[w], wi[w]);
        hm := hm + h[1]; hl := hl + h[2]; hr := hr + h[3];
      END LOOP;
      hope := (least(hl, hm) + hr + 3 * pts)::float8
        < best::float8 * (1::float8 - CASE WHEN one THEN 0.08::float8 ELSE 0.06::float8 END);
    END IF;
    IF hope THEN
      c2 := 2; c5 := 4; sk2 := ek1; sk5 := ek1; sm2 := ek2; sm5 := ek2;
      FOR w IN 1 .. nw LOOP
        inside := wi[w] = 1;
        sw := -1; s := 0; sg := 0; spm := 0;
        IF inside THEN
          r := geotini._slope(qa, qb, ws[w] - 1, 1, false, sw, s, sg, spm);
          sw := r[144]; s := r[145]; sg := r[146]; spm := r[147]; over := over OR r[151] = 1;
        END IF;
        i := ws[w];
        WHILE i < we[w] LOOP
          cnt := least(16, we[w] - i);
          r := geotini._slope(qa, qb, i, cnt, NOT inside AND i = ws[w], sw, s, sg, spm);
          sw := r[144]; s := r[145]; sg := r[146]; spm := r[147]; over := over OR r[151] = 1;
          IF NOT inside AND i = ws[w] THEN
            z0a := r[96]; z0b := r[128]; l0ab := geotini._bl(z0a) + geotini._bl(z0b);
            wz := geotini._slopefirst(r, 96, cnt);
            IF exact THEN
              rr := geotini._choose(wz, 144, cnt + 1, sk2, r[148] + l0ab, false, false, 2); c2 := c2 + (rr >> 6); sk2 := (rr & 63) - 2;
            ELSE
              c2 := c2 + (geotini._quick(wz, 144, cnt + 1, r[148] + l0ab, false, false) >> 6) + 1;
            END IF;
            wz := geotini._slopefirst(r, 112, cnt);
            IF exact THEN
              rr := geotini._choose(wz, 144, cnt + 1, sk5, r[149] + l0ab, false, false, 2); c5 := c5 + (rr >> 6); sk5 := (rr & 63) - 2;
            ELSE
              c5 := c5 + (geotini._quick(wz, 144, cnt + 1, r[149] + l0ab, false, false) >> 6) + 1;
            END IF;
            IF cnt > 1 THEN
              IF exact THEN
                rr := geotini._choose(r, 129, cnt - 1, sm2, r[150], false, true, 2); c2 := c2 + (rr >> 6); sm2 := greatest((rr & 63) - 2, 0);
                rr := geotini._choose(r, 129, cnt - 1, sm5, r[150], false, true, 2); c5 := c5 + (rr >> 6); sm5 := greatest((rr & 63) - 2, 0);
              ELSE
                cm := (geotini._quick(r, 129, cnt - 1, r[150], false, true) >> 6) + 1;
                c2 := c2 + cm; c5 := c5 + cm;
              END IF;
            END IF;
          ELSIF exact THEN
            rr := geotini._choose(r, 96, cnt, sk2, r[148], false, false, 2); c2 := c2 + (rr >> 6); sk2 := (rr & 63) - 2;
            rr := geotini._choose(r, 112, cnt, sk5, r[149], false, false, 2); c5 := c5 + (rr >> 6); sk5 := (rr & 63) - 2;
            rr := geotini._choose(r, 128, cnt, sm2, r[150], false, true, 2); c2 := c2 + (rr >> 6); sm2 := greatest((rr & 63) - 2, 0);
            rr := geotini._choose(r, 128, cnt, sm5, r[150], false, true, 2); c5 := c5 + (rr >> 6); sm5 := greatest((rr & 63) - 2, 0);
          ELSE
            cm := (geotini._quick(r, 128, cnt, r[150], false, true) >> 6) + 2;
            c2 := c2 + (geotini._quick(r, 96, cnt, r[148], false, false) >> 6) + cm;
            c5 := c5 + (geotini._quick(r, 112, cnt, r[149], false, false) >> 6) + cm;
          END IF;
          i := i + 16;
        END LOOP;
      END LOOP;
      IF over THEN c2 := 'Infinity'; END IF;
      IF c2 < bestsplit THEN bestsplit := c2; splitmode := 2; END IF;
      IF c5 < bestsplit THEN bestsplit := c5; splitmode := 5; END IF;
    END IF;
  END IF;
  thresh := CASE WHEN exact THEN 0::float8 WHEN splitmode = 3 THEN 0.05::float8 ELSE 0.08::float8 END;
  IF splitmode >= 0 AND bestsplit < best::float8 * (1::float8 - thresh) THEN RETURN splitmode; END IF;
  RETURN coord;
END $$;

-- putPathBlocks: the blocks of one path after its first point, in mode
-- `mode`, starting from the carried Rice parameters ek1 and ek2. fail is
-- true when mode 2 met a step it can't fold.
CREATE OR REPLACE FUNCTION geotini._blocks(qa bigint[], qb bigint[], at integer, m integer, closed integer,
  mode integer, p integer, mf integer, ek1 integer, ek2 integer,
  OUT buf varbit, OUT k1 integer, OUT k2 integer, OUT fail boolean)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  e integer := at + m; i integer; cnt integer; r bigint[]; rr bigint; k integer;
  va bigint := 0; vb bigint := 0; o record; z1off integer; lin boolean; firstblk boolean;
  sw bigint := -1; s bigint := 0; g bigint := 0; spm bigint := 0; over boolean := false;
  rk1 integer; rk2 integer; z0a bigint; z0b bigint; wz bigint[]; ls bigint;
BEGIN
  buf := B''; k1 := ek1; k2 := ek2; fail := false;
  IF mode = 3 THEN
    o := geotini._ortho(qa, qb, at, m, closed, p, ek1, ek2, mf, true, false, 1000000000);
    buf := o.buf; k1 := o.k1; k2 := o.k2;
    RETURN;
  END IF;
  i := at + 1;
  IF mode IN (0, 1, 4) THEN
    WHILE i < e LOOP
      cnt := least(16, e - i);
      r := geotini._paired1(qa, qb, mode, i, cnt, i = at + 1, va, vb);
      va := r[96]; vb := r[97];
      rr := geotini._choose(r, 0, cnt * 2, k1, r[98], true, false, mf);
      k := (rr & 63) - 2;
      buf := buf || geotini._param(k, k1, 5) || geotini._block(r, 0, cnt, cnt, k, k);
      k1 := greatest(k, 0);
      i := i + 16;
    END LOOP;
    RETURN;
  END IF;
  lin := mode = 5; z1off := CASE WHEN lin THEN 112 ELSE 96 END;
  WHILE i < e LOOP
    cnt := least(16, e - i); firstblk := i = at + 1;
    r := geotini._slope(qa, qb, i, cnt, firstblk, sw, s, g, spm);
    sw := r[144]; s := r[145]; g := r[146]; spm := r[147]; over := over OR r[151] = 1;
    IF NOT lin AND over THEN fail := true; END IF;
    ls := CASE WHEN lin THEN r[149] ELSE r[148] END;
    IF firstblk THEN
      z0a := r[96]; z0b := r[128];
      wz := geotini._slopefirst(r, z1off, cnt);
      rr := geotini._choose(wz, 144, cnt + 1, k1, ls + geotini._bl(z0a) + geotini._bl(z0b), false, false, mf);
      rk1 := (rr & 63) - 2;
      buf := buf || geotini._param(rk1, k1, 5); k1 := rk1;
      rk2 := k2;
      IF cnt > 1 THEN
        rr := geotini._choose(r, 129, cnt - 1, k2, r[150], false, true, mf);
        rk2 := (rr & 63) - 2;
        buf := buf || geotini._param(rk2, k2, 5); k2 := greatest(rk2, 0);
      END IF;
      buf := buf || geotini._pair(z0a, z0b, rk1, rk1);
      IF cnt > 1 THEN buf := buf || geotini._block(r, z1off + 1, 129, cnt - 1, rk1, rk2); END IF;
    ELSE
      rr := geotini._choose(r, z1off, cnt, k1, ls, false, false, mf); rk1 := (rr & 63) - 2;
      rr := geotini._choose(r, 128, cnt, k2, r[150], false, true, mf); rk2 := (rr & 63) - 2;
      buf := buf || geotini._param(rk1, k1, 5) || geotini._param(rk2, k2, 5);
      k1 := rk1; k2 := greatest(rk2, 0);
      buf := buf || geotini._block(r, z1off, 128, cnt, rk1, rk2);
    END IF;
    i := i + 16;
  END LOOP;
END $$;

-- ---------------------------------------------------------------- encoder: the geometry path (fastEncodeGeo)

-- Encodes a geometry of precision 0 to 7 with two values per position, as
-- JavaScript's fastEncodeGeo, or returns NULL for input it doesn't take
-- (coordinates past 32 bits, a first position off the globe); the general
-- encoder handles those.
--
-- The geometry comes as a program g, in pre-order: Point 0, n (0 or 1);
-- LineString 1, n; Polygon 2, rings, n...; MultiPoint 3, n;
-- MultiLineString 4, lines, n...; MultiPolygon 5, polygons, (rings, n...)...;
-- GeometryCollection 6, members, then the members. xs and ys hold the
-- positions in order, x the longitude and y the latitude.
-- The paths of a geometry program (see geotini._fast), in order, as pairs:
-- the number of positions and the kind (0 a line, 1 a ring, 2 points).
CREATE OR REPLACE FUNCTION geotini._paths(g integer[]) RETURNS integer[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  r integer[] := '{}'; ri integer := 1;
  gi integer := 1; gl integer := coalesce(array_length(g, 1), 0); t integer; c integer; k integer; pp integer; nr integer;
BEGIN
  WHILE gi <= gl LOOP
    t := g[gi];
    IF t = 6 THEN
      gi := gi + 2;
    ELSIF t = 0 THEN
      IF g[gi + 1] = 1 THEN r[ri] := 1; r[ri + 1] := 2; ri := ri + 2; END IF;
      gi := gi + 2;
    ELSIF t IN (1, 3) THEN
      r[ri] := g[gi + 1]; r[ri + 1] := CASE WHEN t = 1 THEN 0 ELSE 2 END; ri := ri + 2;
      gi := gi + 2;
    ELSIF t IN (2, 4) THEN
      c := g[gi + 1];
      FOR k IN 1 .. c LOOP r[ri] := g[gi + 1 + k]; r[ri + 1] := CASE WHEN t = 2 THEN 1 ELSE 0 END; ri := ri + 2; END LOOP;
      gi := gi + 2 + c;
    ELSE
      c := g[gi + 1]; gi := gi + 2;
      FOR pp IN 1 .. c LOOP
        nr := g[gi]; gi := gi + 1;
        FOR k IN 1 .. nr LOOP r[ri] := g[gi]; r[ri + 1] := 1; ri := ri + 2; gi := gi + 1; END LOOP;
      END LOOP;
    END IF;
  END LOOP;
  RETURN r;
END $$;

-- Encodes a geometry of precision 0 to 7 with two values per position, as
-- JavaScript's fastEncodeGeo does, or returns NULL for input it doesn't
-- take (a coordinate past 32 bits, a first position off the globe), which
-- the general encoder (geotini._slow) handles.
--
-- The geometry comes as a program g, in pre-order: Point 0, n (0 or 1);
-- LineString 1, n; Polygon 2, rings, n...; MultiPoint 3, n;
-- MultiLineString 4, lines, n...; MultiPolygon 5, polygons, (rings, n...)...;
-- GeometryCollection 6, members, then the members. xs and ys hold the
-- positions in order: x the longitude, y the latitude.
CREATE OR REPLACE FUNCTION geotini._fast(g integer[], xs float8[], ys float8[], p integer, cs boolean, favor integer)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  f float8 := geotini._powf(p); fi bigint := geotini._pow(p);
  h constant float8 := 0.49999999999999994;
  np integer := coalesce(array_length(xs, 1), 0);
  gl integer := coalesce(array_length(g, 1), 0);
  qa bigint[] := array_fill(0::bigint, ARRAY[greatest(np, 1)], ARRAY[0]);
  qb bigint[] := array_fill(0::bigint, ARRAY[greatest(np, 1)], ARRAY[0]);
  paths integer[] := geotini._paths(g);
  npaths integer := coalesce(array_length(paths, 1), 0) / 2;
  ps integer[] := array_fill(0, ARRAY[greatest(npaths, 1)], ARRAY[0]);
  pmm integer[] := array_fill(0, ARRAY[greatest(npaths, 1)], ARRAY[0]);
  pc integer[] := array_fill(0, ARRAY[greatest(npaths, 1)], ARRAY[0]);
  eopen integer := 0; qn integer := 0;
  x float8; y float8; i integer; gi integer; t integer; n integer; j integer; c integer; kind integer;
  nr integer; npoly integer; polys integer; rings integer;
  buf varbit; txt text[]; ek1 integer; ek2 integer; estart boolean; elat bigint; elng bigint; pi integer;
  fail boolean; md integer; stack integer[]; sl integer; at integer; m integer; a bigint; b bigint; l integer;
  o record; res text;
BEGIN
  -- Quantize: latitude to qa, longitude to qb, as JavaScript's
  -- (x * f + 0.49999999999999994) | 0, which it only uses while
  -- (x * f)^2 + (y * f)^2 < 4.6e18.
  FOR i IN 0 .. np - 1 LOOP
    x := ys[i + 1]; y := xs[i + 1];
    IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
    x := x * f; y := y * f;
    IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
    qa[i] := trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint;
    qb[i] := trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint;
  END LOOP;
  IF np > 0 AND NOT (qa[0] >= -90 * fi AND qa[0] <= 90 * fi AND qb[0] >= -180 * fi AND qb[0] <= 180 * fi) THEN
    RETURN NULL;
  END IF;

  -- Each path's first position (ps), coded points (pmm) and closed bit
  -- (pc). A ring or line is closed when its last position repeats the
  -- first; the repeat isn't coded.
  FOR i IN 0 .. npaths - 1 LOOP
    n := paths[2 * i + 1]; kind := paths[2 * i + 2];
    ps[i] := qn;
    IF kind <> 2 AND n > 1 AND qa[qn] = qa[qn + n - 1] AND qb[qn] = qb[qn + n - 1] THEN
      pmm[i] := n - 1; pc[i] := 1;
    ELSE
      pmm[i] := n; pc[i] := 0;
      IF kind = 1 THEN eopen := 1; END IF;
    END IF;
    qn := qn + n;
  END LOOP;

  LOOP
    buf := geotini._header(g[1], p, (eopen << 4) | CASE WHEN cs THEN 2 ELSE 0 END, 0, 0, 0, 0);
    txt := '{}'; ek1 := geotini._ki(p); ek2 := 0; estart := false; elat := 0; elng := 0; pi := 0; fail := false;
    stack := '{}'; sl := 0;
    gi := 1;
    WHILE gi <= gl LOOP
      t := g[gi];
      -- A member of a collection starts with its type.
      IF sl > 0 THEN buf := buf || geotini._bits(t, 3); stack[sl] := stack[sl] - 1; END IF;
      IF t = 6 THEN
        n := g[gi + 1]; gi := gi + 2;
        buf := buf || geotini._count(n);
        IF n > 0 THEN sl := sl + 1; stack[sl] := n; CONTINUE; END IF;
      ELSIF t = 0 THEN
        IF g[gi + 1] = 0 THEN
          buf := buf || B'0';
        ELSE
          at := ps[pi]; pi := pi + 1;
          buf := buf || B'1';
          IF estart THEN
            a := geotini._zig(geotini._i32(qa[at] - elat)); b := geotini._zig(geotini._i32(qb[at] - elng)); l := geotini._bl(a | b);
            IF l = 0 THEN buf := buf || B'0';
            ELSE buf := buf || geotini._bits(31 + l, 6) || geotini._bits(a, l) || geotini._bits(b, l); END IF;
          ELSE
            estart := true; buf := buf || geotini._anchor(qa[at], qb[at], p);
          END IF;
          elat := qa[at]; elng := qb[at];
        END IF;
        gi := gi + 2;
      ELSE
        -- A geometry with paths: its mode, its counts, then the paths.
        polys := 0; nr := 0;
        IF t IN (1, 3) THEN
          c := 1;
          md := CASE WHEN pmm[pi] > 1 THEN geotini._pick(qa, qb, ps, pmm, pc, pi, pi + 1, p, favor, ek1, ek2) ELSE 0 END;
          buf := buf || geotini._mode(md);
          gi := gi + 1;
        ELSIF t = 4 THEN
          c := g[gi + 1];
          md := geotini._pick(qa, qb, ps, pmm, pc, pi, pi + c, p, favor, ek1, ek2);
          buf := buf || geotini._mode(md) || geotini._count(c);
          gi := gi + 2;
        ELSIF t = 2 THEN
          c := g[gi + 1];
          md := geotini._pick(qa, qb, ps, pmm, pc, pi, pi + c, p, favor, ek1, ek2);
          buf := buf || geotini._mode(md) || CASE WHEN c = 1 THEN B'1' ELSE B'0' || geotini._count(c) END;
          gi := gi + 2;
        ELSE
          npoly := g[gi + 1]; rings := 0; j := gi + 2;
          FOR i IN 1 .. npoly LOOP rings := rings + g[j]; j := j + 1 + g[j]; END LOOP;
          md := geotini._pick(qa, qb, ps, pmm, pc, pi, pi + rings, p, favor, ek1, ek2);
          buf := buf || geotini._mode(md) || geotini._count(npoly);
          gi := gi + 2; polys := npoly; c := rings;
        END IF;
        kind := CASE t WHEN 1 THEN 0 WHEN 3 THEN 2 WHEN 4 THEN 0 ELSE 1 END;
        i := 0;
        LOOP
          IF t = 5 THEN
            -- Each polygon of a MultiPolygon starts with its ring count.
            IF nr = 0 THEN
              EXIT WHEN polys = 0;
              polys := polys - 1; nr := g[gi]; gi := gi + 1;
              buf := buf || CASE WHEN nr = 1 THEN B'1' ELSE B'0' || geotini._count(nr) END;
              CONTINUE;
            END IF;
            nr := nr - 1;
          ELSE
            EXIT WHEN i >= c;
            i := i + 1;
          END IF;
          gi := gi + 1;
          m := pmm[pi]; at := ps[pi];
          IF kind = 0 OR (kind = 1 AND eopen = 1) THEN buf := buf || geotini._bits(pc[pi], 1); END IF;
          buf := buf || geotini._count(m);
          IF m > 0 THEN
            IF estart THEN
              a := geotini._zig(geotini._i32(qa[at] - elat)); b := geotini._zig(geotini._i32(qb[at] - elng)); l := geotini._bl(a | b);
              IF l = 0 THEN buf := buf || B'0';
              ELSE buf := buf || geotini._bits(31 + l, 6) || geotini._bits(a, l) || geotini._bits(b, l); END IF;
            ELSE
              estart := true; buf := buf || geotini._anchor(qa[at], qb[at], p);
            END IF;
            IF m > 1 THEN
              o := geotini._blocks(qa, qb, at, m, pc[pi], md, p, favor, ek1, ek2);
              buf := buf || o.buf; ek1 := o.k1; ek2 := o.k2; fail := fail OR o.fail;
            END IF;
            elat := qa[at + m - 1]; elng := qb[at + m - 1];
          END IF;
          pi := pi + 1;
          IF length(buf) > 6000 THEN
            n := (length(buf) / 24) * 24;
            txt := txt || geotini._b64(substring(buf for n)); buf := substring(buf from n + 1);
          END IF;
        END LOOP;
      END IF;
      WHILE sl > 0 AND stack[sl] = 0 LOOP sl := sl - 1; END LOOP;
    END LOOP;
    EXIT WHEN NOT fail;
    -- Mode 2 met a step it can't fold: write it all again with 'speed'.
    favor := 1;
  END LOOP;
  res := array_to_string(txt, '') || geotini._b64(buf);
  IF cs THEN res := geotini._addsum(res); END IF;
  RETURN res;
END $$;

-- ---------------------------------------------------------------- encoder: short lines and rings (shortEncode)

-- A LineString, or a Polygon of one closed ring, of at most 17 coded
-- points at precision 5 to 7, as JavaScript's shortEncode. Positions 1 .. n
-- of xs and ys; NULL when it doesn't apply.
CREATE OR REPLACE FUNCTION geotini._short(xs float8[], ys float8[], n integer, ring boolean, p integer, favor integer)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  f float8 := geotini._powf(p); fi bigint := geotini._pow(p);
  h constant float8 := 0.49999999999999994;
  speed boolean := favor = 1; mf integer := CASE WHEN favor = 1 THEN 1 ELSE 0 END;
  qa bigint[] := array_fill(0::bigint, ARRAY[18], ARRAY[0]);
  qb bigint[] := array_fill(0::bigint, ARRAY[18], ARRAY[0]);
  z bigint[] := array_fill(0::bigint, ARRAY[64], ARRAY[0]);
  x float8; y float8; lat bigint; lng bigint; m integer := n; cnt integer; slope boolean; closed integer;
  l0 bigint := 0; l1 bigint := 0; hm bigint := 0; hl bigint := 0; hr bigint := 0;
  pa bigint; pb bigint; va bigint := 0; vb bigint := 0; a bigint; b bigint; da bigint; db bigint; r bigint; tt bigint; c float8;
  i integer; j integer; mode integer := 0; k1 integer; k2 integer := 0; best bigint := 0; knownk integer := -9;
  sk2 integer := 0; sk5 integer := 0; skm integer := 0; needortho boolean; q bigint; c0 bigint; c1 bigint; k0q integer; k1q integer;
  bestsplit float8 := 1e9; sm integer := -1; co bigint; sv bigint[]; z0a bigint; z0b bigint; l0ab bigint; wz bigint[];
  cm bigint; c2 float8; c5 float8; ml integer; cl integer; buf varbit; k integer; rk1 integer; rk2 integer; z1off integer;
BEGIN
  -- The first and last positions.
  x := ys[1]; y := xs[1];
  IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
  x := x * f; y := y * f;
  IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
  lat := trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint;
  lng := trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint;
  IF NOT (lat >= -90 * fi AND lat <= 90 * fi AND lng >= -180 * fi AND lng <= 180 * fi) THEN RETURN NULL; END IF;
  IF n > 1 THEN
    x := ys[n]; y := xs[n];
    IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
    x := x * f; y := y * f;
    IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
    IF trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint = lat
       AND trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint = lng THEN
      m := n - 1;
    END IF;
  END IF;
  IF ring AND m = n THEN RETURN NULL; END IF;
  IF m > 17 THEN RETURN NULL; END IF;
  cnt := m - 1;
  slope := NOT speed AND NOT ring AND m >= 4 AND NOT (m <= 5 AND m < n);

  -- Residuals of delta (z[0 ..]) and d2 (z[32 ..]) in one pass, and the
  -- slopeHope estimate along the way.
  pa := lat; pb := lng; qa[0] := lat; qb[0] := lng;
  FOR i IN 1 .. m - 1 LOOP
    j := i - 1;
    x := ys[i + 1]; y := xs[i + 1];
    IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
    x := x * f; y := y * f;
    IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
    a := trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint;
    b := trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint;
    qa[i] := a; qb[i] := b;
    da := geotini._i32(a - pa); db := geotini._i32(b - pb); pa := a; pb := b;
    a := geotini._zig(da); b := geotini._zig(db);
    z[j] := a; z[cnt + j] := b; l0 := l0 + geotini._bl(a) + geotini._bl(b);
    a := geotini._zig(geotini._i32(da - va)); b := geotini._zig(geotini._i32(db - vb));
    z[32 + j] := a; z[32 + cnt + j] := b; l1 := l1 + geotini._bl(a) + geotini._bl(b);
    IF slope THEN
      a := greatest(abs(da), abs(db)); b := least(abs(da), abs(db));
      IF a > 0 THEN hm := hm + 1 + geotini._bl(a); END IF;
      r := greatest(abs(va), abs(vb));
      IF a <> r THEN hl := hl + 1 + geotini._bl(abs(a - r)); END IF;
      IF r > 0 THEN
        c := abs(da::float8 * vb::float8 - db::float8 * va::float8);
        IF c > 0 THEN
          tt := CASE WHEN c < 4294967296 THEN 1 + geotini._bl(c::bigint)
            ELSE 33 + geotini._bl(floor(c / 4294967296)::bigint % 4294967296) END - geotini._bl(r);
          hr := hr + greatest(tt, 1);
        END IF;
      ELSIF b > 0 THEN
        hr := hr + 1 + geotini._bl(b);
      END IF;
    END IF;
    va := da; vb := db;
  END LOOP;

  closed := n - m;
  k1 := geotini._ki(p);
  IF cnt > 1 THEN
    mode := CASE WHEN l1 < l0 THEN 1 ELSE 0 END;
    needortho := NOT speed AND closed = 1 AND m >= 4 AND (m = 4 OR geotini._orthohope(qa, qb, 0, m, p));
    IF (CASE WHEN mode = 1 THEN l0 - l1 ELSE l1 - l0 END)::float8
       > 0.02::float8 * (CASE WHEN mode = 1 THEN l1 ELSE l0 END + 3 * cnt)::float8 THEN
      IF slope OR needortho THEN
        q := geotini._quick(z, mode << 5, cnt << 1, CASE WHEN mode = 1 THEN l1 ELSE l0 END, true, false);
        best := 2 + (q >> 6) + 1; knownk := (q & 63) - 2;
      END IF;
    ELSE
      q := geotini._quick(z, 0, cnt << 1, l0, true, false); c0 := 2 + (q >> 6) + 1; k0q := (q & 63) - 2;
      q := geotini._quick(z, 32, cnt << 1, l1, true, false); c1 := 2 + (q >> 6) + 1; k1q := (q & 63) - 2;
      IF c1 < c0 THEN mode := 1; best := c1; knownk := k1q; ELSE mode := 0; best := c0; knownk := k0q; END IF;
    END IF;
    IF needortho THEN
      co := 3 + (geotini._ortho(qa, qb, 0, m, 1, p, k1, 0, 1, false, false, 1000000000)).bits;
      IF co < bestsplit THEN bestsplit := co; sm := 3; END IF;
    END IF;
    IF slope AND NOT (sm = 3 AND bestsplit < best::float8 * 0.94::float8)
       AND (least(hl, hm) + hr + 3 * cnt)::float8 < best::float8 * (1::float8 - 0.08::float8) THEN
      sv := geotini._slope(qa, qb, 1, cnt, true, -1, 0, 0, 0);
      z0a := sv[96]; z0b := sv[128]; l0ab := geotini._bl(z0a) + geotini._bl(z0b);
      q := geotini._quick(sv, 129, cnt - 1, sv[150], false, true); cm := (q >> 6) + 1; skm := (q & 63) - 2;
      wz := geotini._slopefirst(sv, 96, cnt);
      IF sv[151] = 1 THEN
        c2 := 'Infinity';
      ELSE
        q := geotini._quick(wz, 144, cnt + 1, sv[148] + l0ab, false, false);
        c2 := 2 + (q >> 6) + 1 + cm; sk2 := (q & 63) - 2;
      END IF;
      wz := geotini._slopefirst(sv, 112, cnt);
      q := geotini._quick(wz, 144, cnt + 1, sv[149] + l0ab, false, false);
      c5 := 4 + (q >> 6) + 1 + cm; sk5 := (q & 63) - 2;
      IF c2 < bestsplit THEN bestsplit := c2; sm := 2; END IF;
      IF c5 < bestsplit THEN bestsplit := c5; sm := 5; END IF;
    END IF;
    IF sm >= 0 AND bestsplit < best::float8 * (1::float8 - CASE WHEN sm = 3 THEN 0.05::float8 ELSE 0.08::float8 END) THEN
      mode := sm;
    END IF;
  END IF;

  IF p < 7 THEN
    ml := length(geotini._mode(mode)); cl := CASE WHEN m < 8 THEN 4 ELSE 6 END;
    buf := geotini._bits((CASE WHEN ring THEN 2 ELSE 1 END << 1) | (p - 5), 4) || geotini._mode(mode)
      || geotini._bits(CASE WHEN ring THEN 1 ELSE closed END, 1) || geotini._bits(m + 8, cl);
  ELSE
    buf := geotini._header(CASE WHEN ring THEN 2 ELSE 1 END, p, 0, 0, 0, 0, 0) || geotini._mode(mode)
      || geotini._bits(CASE WHEN ring THEN 1 ELSE closed END, 1) || geotini._count(m);
  END IF;
  buf := buf || geotini._anchor(lat, lng, p);
  IF cnt > 0 THEN
    IF mode < 2 THEN
      IF knownk >= 0 AND (CASE WHEN mode = 1 THEN l1 ELSE l0 END) > 0 THEN
        k := knownk;
      ELSE
        k := (geotini._choose(z, mode << 5, cnt << 1, k1, CASE WHEN mode = 1 THEN l1 ELSE l0 END, true, false, mf) & 63) - 2;
      END IF;
      buf := buf || geotini._param(k, k1, 5) || geotini._block(z, mode << 5, (mode << 5) + cnt, cnt, k, k);
    ELSIF mode = 3 THEN
      buf := buf || (geotini._ortho(qa, qb, 0, m, 1, p, k1, 0, 1, true, false, 1000000000)).buf;
    ELSE
      z1off := CASE WHEN mode = 5 THEN 112 ELSE 96 END;
      rk1 := CASE WHEN mode = 5 THEN sk5 ELSE sk2 END;
      rk2 := CASE WHEN sv[150] = 0 THEN -1 ELSE skm END;
      buf := buf || geotini._param(rk1, k1, 5) || geotini._param(rk2, k2, 5)
        || geotini._pair(sv[96], sv[128], rk1, rk1) || geotini._block(sv, z1off + 1, 129, cnt - 1, rk1, rk2);
    END IF;
  END IF;
  RETURN geotini._b64(buf);
END $$;

-- ---------------------------------------------------------------- encoder: long lines (streamEncodeLine)

-- geotini_encode_line of more than 64 positions at precision 5 to 7, as
-- JavaScript's streamEncodeLine: the mode from 4 to 10 sampled windows,
-- then one pass. NULL when it doesn't apply.
CREATE OR REPLACE FUNCTION geotini._stream(xs float8[], ys float8[], n integer, p integer, favor integer)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  f float8 := geotini._powf(p); fi bigint := geotini._pow(p);
  h constant float8 := 0.49999999999999994;
  speed boolean := favor = 1; mf integer := CASE WHEN favor = 1 THEN 1 ELSE 0 END;
  qa bigint[] := array_fill(0::bigint, ARRAY[200], ARRAY[0]);
  qb bigint[] := array_fill(0::bigint, ARRAY[200], ARRAY[0]);
  z bigint[] := array_fill(0::bigint, ARRAY[192], ARRAY[0]);
  ws integer[] := '{}'; wi integer[] := '{}';
  x float8; y float8; lat0 bigint; lng0 bigint; m integer := n; total integer; windows integer;
  c0 bigint := 2; c1 bigint := 2; c4 bigint := 4; nw integer := 0; pts integer := 0; q integer := 0;
  w integer; g bigint; wat integer; stop integer; inside boolean; ffrom integer; qstart integer; wstart integer;
  i integer; j integer; idx integer; r bigint[]; va bigint; vb bigint; ea bigint; eb bigint; rr bigint;
  mode integer := 0; best bigint; hm bigint := 0; hl bigint := 0; hr bigint := 0; hh bigint[];
  c2 float8; c5 float8; over boolean := false; sw bigint; s bigint; sg bigint; spm bigint; wz bigint[]; cm bigint; l0ab bigint;
  buf varbit; txt text[] := '{}'; pa bigint; pb bigint; k1 integer; k2 integer := 0; cnt integer; len bigint; a bigint; b bigint;
  da bigint; db bigint; ra bigint; rb bigint; isema boolean; lin boolean; rk integer; rk1 integer; rk2 integer;
  firstblk boolean; l1 bigint; l2 bigint; z0a bigint; z0b bigint; dmaj bigint; dmin bigint; ev bigint; ez bigint;
  mz bigint; u bigint; adm bigint; admaj bigint; qv bigint; ds bigint; gg bigint;
BEGIN
  x := ys[1]; y := xs[1];
  IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
  x := x * f; y := y * f;
  IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
  lat0 := trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint;
  lng0 := trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint;
  IF NOT (lat0 >= -90 * fi AND lat0 <= 90 * fi AND lng0 >= -180 * fi AND lng0 <= 180 * fi) THEN RETURN NULL; END IF;
  x := ys[n]; y := xs[n];
  IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
  x := x * f; y := y * f;
  IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
  IF trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint = lat0
     AND trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint = lng0 THEN
    m := n - 1;
  END IF;
  IF m <= 64 THEN RETURN NULL; END IF;

  -- Sample 4 to 10 windows of 16 steps.
  total := m - 1;
  windows := greatest(4, least(10, total >> 6));
  FOR w IN 0 .. windows - 1 LOOP
    g := ((total - 16)::bigint * w) / (windows - 1);
    wat := 1 + g; stop := wat + 16; inside := wat > 1;
    ffrom := CASE WHEN inside THEN wat - 2 ELSE 0 END;
    qstart := q;
    FOR i IN ffrom .. stop - 1 LOOP
      x := ys[i + 1]; y := xs[i + 1];
      IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
      x := x * f; y := y * f;
      IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
      qa[q] := trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint;
      qb[q] := trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint;
      q := q + 1;
    END LOOP;
    wstart := qstart + CASE WHEN inside THEN 2 ELSE 1 END;
    nw := nw + 1; ws[nw] := wstart; wi[nw] := CASE WHEN inside THEN 1 ELSE 0 END; pts := pts + 16;
    va := 0; vb := 0; ea := 0; eb := 0;
    IF inside THEN
      r := geotini._paired(qa, qb, wstart - 1, 1, false, NOT speed, va, vb, ea, eb);
      va := r[96]; vb := r[97]; ea := r[98]; eb := r[99];
    END IF;
    r := geotini._paired(qa, qb, wstart, 16, NOT inside, NOT speed, va, vb, ea, eb);
    c0 := c0 + (geotini._quick(r, 0, 32, r[100], true, false) >> 6) + 1;
    c1 := c1 + (geotini._quick(r, 32, 32, r[101], true, false) >> 6) + 1;
    IF NOT speed THEN c4 := c4 + (geotini._quick(r, 64, 32, r[102], true, false) >> 6) + 1; END IF;
  END LOOP;

  best := c0;
  IF c1 < best THEN best := c1; mode := 1; END IF;
  IF NOT speed AND c4::float8 < best::float8 * (1::float8 - 0.015::float8) THEN best := c4; mode := 4; END IF;
  IF NOT speed THEN
    FOR w IN 1 .. nw LOOP
      hh := geotini._slopehope(qa, qb, ws[w], ws[w] + 16, wi[w]);
      hm := hm + hh[1]; hl := hl + hh[2]; hr := hr + hh[3];
    END LOOP;
    IF (least(hl, hm) + hr + 3 * pts)::float8 < best::float8 * (1::float8 - 0.06::float8) THEN
      c2 := 2; c5 := 4;
      FOR w IN 1 .. nw LOOP
        inside := wi[w] = 1;
        sw := -1; s := 0; sg := 0; spm := 0;
        IF inside THEN
          r := geotini._slope(qa, qb, ws[w] - 1, 1, false, sw, s, sg, spm);
          sw := r[144]; s := r[145]; sg := r[146]; spm := r[147]; over := over OR r[151] = 1;
        END IF;
        r := geotini._slope(qa, qb, ws[w], 16, NOT inside, sw, s, sg, spm);
        over := over OR r[151] = 1;
        IF NOT inside THEN
          l0ab := geotini._bl(r[96]) + geotini._bl(r[128]);
          cm := (geotini._quick(r, 129, 15, r[150], false, true) >> 6) + 1;
          wz := geotini._slopefirst(r, 96, 16);
          c2 := c2 + (geotini._quick(wz, 144, 17, r[148] + l0ab, false, false) >> 6) + 1 + cm;
          wz := geotini._slopefirst(r, 112, 16);
          c5 := c5 + (geotini._quick(wz, 144, 17, r[149] + l0ab, false, false) >> 6) + 1 + cm;
        ELSE
          cm := (geotini._quick(r, 128, 16, r[150], false, true) >> 6) + 2;
          c2 := c2 + (geotini._quick(r, 96, 16, r[148], false, false) >> 6) + cm;
          c5 := c5 + (geotini._quick(r, 112, 16, r[149], false, false) >> 6) + cm;
        END IF;
      END LOOP;
      IF over THEN c2 := 'Infinity'; END IF;
      IF least(c2, c5) < best::float8 * (1::float8 - 0.08::float8) THEN
        mode := CASE WHEN c5 < c2 THEN 5 ELSE 2 END;
      END IF;
    END IF;
  END IF;

  -- One pass over every point.
  buf := geotini._header(1, p, 0, 0, 0, 0, 0) || geotini._mode(mode) || geotini._bits(n - m, 1)
    || geotini._count(m) || geotini._anchor(lat0, lng0, p);
  pa := lat0; pb := lng0; va := 0; vb := 0; k1 := geotini._ki(p);
  isema := mode = 4; lin := mode = 5;
  i := 1;
  WHILE i < m LOOP
    cnt := least(16, m - i); firstblk := i = 1; len := 0; l1 := 0; l2 := 0;
    FOR j IN 0 .. cnt - 1 LOOP
      idx := i + j;
      x := ys[idx + 1]; y := xs[idx + 1];
      IF NOT (abs(x) < 1e290 AND abs(y) < 1e290) THEN RETURN NULL; END IF;
      x := x * f; y := y * f;
      IF NOT (abs(x) < 2.2e9 AND abs(y) < 2.2e9) OR NOT (x * x + y * y < 4.6e18) THEN RETURN NULL; END IF;
      a := trunc(CASE WHEN x < 0 THEN x - h ELSE x + h END)::bigint;
      b := trunc(CASE WHEN y < 0 THEN y - h ELSE y + h END)::bigint;
      da := geotini._i32(a - pa); db := geotini._i32(b - pb); pa := a; pb := b;
      IF mode IN (0, 1, 4) THEN
        IF isema THEN
          ra := geotini._i32(da - va); rb := geotini._i32(db - vb);
          IF idx = 1 THEN va := da; vb := db;
          ELSE va := geotini._i32(va + da) >> 1; vb := geotini._i32(vb + db) >> 1; END IF;
        ELSIF mode = 1 THEN
          ra := geotini._i32(da - va); rb := geotini._i32(db - vb); va := da; vb := db;
        ELSE
          ra := da; rb := db; va := da; vb := db;
        END IF;
        ra := geotini._zig(ra); rb := geotini._zig(rb);
        z[j] := ra; z[cnt + j] := rb; len := len + geotini._bl(ra) + geotini._bl(rb);
      ELSE
        IF idx = 1 THEN
          z0a := geotini._zig(da); z0b := geotini._zig(db);
          z[144] := z0a; z[145] := z0b; l1 := l1 + geotini._bl(z0a) + geotini._bl(z0b);
          sw := CASE WHEN abs(db) >= abs(da) THEN -1 ELSE 0 END;
          IF sw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
          s := geotini._divslope(dmin, dmaj); spm := dmaj;
          gg := CASE WHEN dmaj <> 0 THEN dmaj >> 31 ELSE 0 END;
          CONTINUE;
        END IF;
        IF sw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
        ev := geotini._i32(dmin - geotini._pred(dmaj, s));
        ez := geotini._zig(ev);
        z[128 + j] := ez; l2 := l2 + geotini._bl(ez);
        IF lin THEN
          mz := geotini._zig(geotini._i32(dmaj - spm));
        ELSE
          u := geotini._i32((dmaj # gg) - gg);
          IF u < -536870912 THEN RETURN NULL; END IF;
          mz := CASE WHEN u < 0 THEN (~u) * 8 + 7 ELSE u + trunc(u::float8 * (1::float8 / 7::float8))::bigint END;
        END IF;
        IF firstblk THEN z[145 + j] := mz; ELSE z[96 + j] := mz; END IF;
        l1 := l1 + geotini._bl(mz);
        spm := dmaj; adm := abs(dmin); admaj := abs(dmaj);
        IF adm > admaj THEN
          sw := ~sw;
          IF adm < 512 THEN
            qv := geotini._i32(dmaj * geotini._inv(adm)) >> 12;
            s := CASE WHEN dmin < 0 THEN -qv ELSE qv END;
          ELSE
            s := geotini._i32(dmaj << 12) / dmin;
          END IF;
          spm := dmin;
        ELSE
          IF admaj = 0 THEN
            ds := 0;
          ELSIF admaj < 512 THEN
            qv := geotini._i32(ev * geotini._inv(admaj)) >> 12;
            ds := CASE WHEN dmaj < 0 THEN -qv ELSE qv END;
            IF admaj < 4 THEN ds := ds >> 1; END IF;
          ELSE
            ds := geotini._i32(ev << 12) / dmaj;
          END IF;
          s := geotini._i32(s + ds);
        END IF;
        IF spm <> 0 THEN gg := spm >> 31; END IF;
      END IF;
    END LOOP;
    IF mode IN (0, 1, 4) THEN
      rk := (geotini._choose(z, 0, cnt << 1, k1, len, true, false, mf) & 63) - 2;
      buf := buf || geotini._param(rk, k1, 5) || geotini._block(z, 0, cnt, cnt, rk, rk);
      k1 := greatest(rk, 0);
    ELSIF firstblk THEN
      rk1 := (geotini._choose(z, 144, cnt + 1, k1, l1, false, false, mf) & 63) - 2;
      rk2 := (geotini._choose(z, 129, cnt - 1, k2, l2, false, true, mf) & 63) - 2;
      buf := buf || geotini._param(rk1, k1, 5) || geotini._param(rk2, k2, 5)
        || geotini._pair(z0a, z0b, rk1, rk1) || geotini._block(z, 146, 129, cnt - 1, rk1, rk2);
      k1 := rk1; k2 := greatest(rk2, 0);
    ELSE
      rk1 := (geotini._choose(z, 96, cnt, k1, l1, false, false, mf) & 63) - 2;
      rk2 := (geotini._choose(z, 128, cnt, k2, l2, false, true, mf) & 63) - 2;
      buf := buf || geotini._param(rk1, k1, 5) || geotini._param(rk2, k2, 5) || geotini._block(z, 96, 128, cnt, rk1, rk2);
      k1 := rk1; k2 := greatest(rk2, 0);
    END IF;
    IF length(buf) > 6000 THEN
      j := (length(buf) / 24) * 24;
      txt := txt || geotini._b64(substring(buf for j)); buf := substring(buf from j + 1);
    END IF;
    i := i + 16;
  END LOOP;
  RETURN array_to_string(txt, '') || geotini._b64(buf);
END $$;

-- ---------------------------------------------------------------- encoder: the general encoder (slowEncode)

-- quant of SPEC.md section 17: x * 10^p as one double multiplication, then
-- half away from zero, refusing non-finite results and |q| > 2^50.
CREATE OR REPLACE FUNCTION geotini._quant(x float8, sc float8) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE r float8;
BEGIN
  IF x IS NULL OR x = 'NaN'::float8 OR x = 'Infinity'::float8 OR x = '-Infinity'::float8 THEN
    PERFORM geotini._raise('INVALID_COORDINATE', false);
  END IF;
  -- PostgreSQL raises on a product past the double range, where JavaScript
  -- gets Infinity; this tells the two apart first.
  IF abs(x) >= 1e290 THEN
    IF abs(x) > '1.7976931348623157e308'::float8 / sc THEN PERFORM geotini._raise('INVALID_COORDINATE', false); END IF;
    PERFORM geotini._raise('COORDINATE_TOO_LARGE', false);
  END IF;
  r := geotini._round(x * sc);
  IF abs(r) > 1125899906842624 THEN PERFORM geotini._raise('COORDINATE_TOO_LARGE', false); END IF;
  RETURN r::bigint;
END $$;

-- bestKBig: the cheapest Rice parameter by exact cost, for values up to
-- 2^53. vals[0 .. n - 1]; for a paired block the latitudes come first.
-- Returns bits * 64 + (k + 2).
CREATE OR REPLACE FUNCTION geotini._bestk(vals bigint[], n integer, pk integer, kmax integer, far integer,
  paired boolean, zminor boolean)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  allzero boolean := true; best bigint := 9223372036854775807; bk integer := 0;
  c bigint; i integer; k integer; cnt integer; a bigint; b bigint; dz bigint;
BEGIN
  FOR i IN 0 .. n - 1 LOOP IF vals[i] <> 0 THEN allzero := false; EXIT; END IF; END LOOP;
  IF allzero THEN
    IF zminor AND pk <= 3 THEN best := 2 * (pk + 1); bk := -1; END IF;
    IF paired AND pk <= 2 AND 2 * (pk + 2) < best THEN best := 2 * (pk + 2); bk := -2; END IF;
  END IF;
  IF paired AND NOT allzero AND pk <= 2 THEN
    cnt := n >> 1; c := 2 * (pk + 1) + cnt;
    FOR i IN 0 .. cnt - 1 LOOP
      a := vals[i]; b := vals[cnt + i];
      IF a <> 0 OR b <> 0 THEN
        c := c + geotini._qc(a) + 1 + geotini._qc(CASE WHEN a = 0 THEN b - 1 ELSE b END) + 1;
      END IF;
    END LOOP;
    IF c < best THEN best := c; bk := -1; END IF;
  END IF;
  FOR k IN 0 .. kmax LOOP
    dz := geotini._zig(k - pk);
    c := CASE WHEN dz < 8 THEN dz + 1 ELSE far END;
    i := 0;
    WHILE i < n AND c < best LOOP c := c + geotini._qc(vals[i] >> k) + 1 + k; i := i + 1; END LOOP;
    IF c < best THEN best := c; bk := k; END IF;
  END LOOP;
  RETURN best * 64 + bk + 2;
END $$;

-- The paired residuals of one block of the general encoder: z1 at 0 ..
-- cnt - 1, z2 at cnt .. 2 * cnt - 1, the predictor state at 32 and 33, and
-- 34 is 1 when a residual reaches 2^53 (the mode can't write this path).
CREATE OR REPLACE FUNCTION geotini._sres(qa bigint[], qb bigint[], at integer, i integer, cnt integer, mode integer,
  wide boolean, va bigint, vb bigint)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  r bigint[] := array_fill(0::bigint, ARRAY[35], ARRAY[0]);
  j integer; idx integer; da bigint; db bigint; ra bigint; rb bigint;
BEGIN
  FOR j IN 0 .. cnt - 1 LOOP
    idx := i + j;
    da := qa[at + idx] - qa[at + idx - 1]; db := qb[at + idx] - qb[at + idx - 1];
    IF NOT wide THEN da := geotini._i32(da); db := geotini._i32(db); END IF;
    IF mode = 0 THEN ra := da; rb := db;
    ELSIF wide THEN ra := da - va; rb := db - vb;
    ELSE ra := geotini._i32(da - va); rb := geotini._i32(db - vb); END IF;
    IF mode = 1 THEN va := da; vb := db;
    ELSIF mode = 4 THEN
      IF idx = 1 THEN va := da; vb := db;
      ELSIF wide THEN va := (va + da) >> 1; vb := (vb + db) >> 1;
      ELSE va := geotini._i32(va + da) >> 1; vb := geotini._i32(vb + db) >> 1; END IF;
    END IF;
    r[j] := geotini._zig(ra); r[cnt + j] := geotini._zig(rb);
    IF wide AND (r[j] >= 9007199254740992 OR r[cnt + j] >= 9007199254740992) THEN r[34] := 1; END IF;
  END LOOP;
  r[32] := va; r[33] := vb;
  RETURN r;
END $$;

-- plan: the Rice parameters of a path's blocks in a paired mode, starting
-- from pk. Returns {bits, last k, k of each block}, or NULL if the mode
-- can't write the path.
CREATE OR REPLACE FUNCTION geotini._splan(qa bigint[], qb bigint[], at integer, m integer, mode integer, pk integer,
  wide boolean, kmax integer, far integer)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  res bigint[] := ARRAY[0::bigint, 0::bigint]; i integer := 1; cnt integer; r bigint[]; rr bigint; k integer;
  va bigint := 0; vb bigint := 0;
BEGIN
  WHILE i < m LOOP
    cnt := least(16, m - i);
    r := geotini._sres(qa, qb, at, i, cnt, mode, wide, va, vb);
    IF r[34] = 1 THEN RETURN NULL; END IF;
    va := r[32]; vb := r[33];
    rr := geotini._bestk(r, cnt * 2, pk, kmax, far, true, false);
    k := (rr & 63) - 2;
    res[1] := res[1] + (rr >> 6);
    res := res || k::bigint;
    pk := greatest(k, 0);
    i := i + 16;
  END LOOP;
  res[2] := pk;
  RETURN res;
END $$;

-- The general encoder: precisions 8 to 15, coordinates past 32 bits, Z and
-- M, and every input the faster paths don't take. Positions as in
-- geotini._fast, with zs and ms holding Z and M when dims is 3 or 4.
CREATE OR REPLACE FUNCTION geotini._slow(g integer[], xs float8[], ys float8[], zs float8[], ms float8[], dims integer,
  p integer, zp integer, mp integer, cs boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  f float8 := geotini._powf(p); fz float8 := geotini._powf(zp); fm float8 := geotini._powf(mp); fi bigint := geotini._pow(p);
  np integer := coalesce(array_length(xs, 1), 0); nx integer := greatest(dims - 2, 0);
  gl integer := coalesce(array_length(g, 1), 0);
  qa bigint[] := array_fill(0::bigint, ARRAY[greatest(np, 1)], ARRAY[0]);
  qb bigint[] := array_fill(0::bigint, ARRAY[greatest(np, 1)], ARRAY[0]);
  qx bigint[] := array_fill(0::bigint, ARRAY[2, greatest(np, 1)], ARRAY[0, 0]);
  paths integer[] := geotini._paths(g);
  npaths integer := coalesce(array_length(paths, 1), 0) / 2;
  ps integer[] := array_fill(0, ARRAY[greatest(npaths, 1)], ARRAY[0]);
  pmm integer[] := array_fill(0, ARRAY[greatest(npaths, 1)], ARRAY[0]);
  pc integer[] := array_fill(0, ARRAY[greatest(npaths, 1)], ARRAY[0]);
  big bigint := 0; wide boolean; kmax integer; width integer; far integer; open integer := 0; qn integer := 0;
  xpred integer[] := '{0,0}'; xv bigint[] := '{0,0}'; xk integer[] := '{0,0}';
  i integer; j integer; d integer; n integer; kind integer; t integer; gi integer; c integer; npoly integer; polys integer; nr integer;
  c0 bigint; c1 bigint; pv bigint; dv bigint; safe boolean;
  buf varbit; txt text[] := '{}'; started boolean := false; lat bigint := 0; lng bigint := 0; k1 integer;
  stack integer[] := '{}'; sl integer := 0; md integer; bestc bigint; cand integer; pk integer; ok boolean; pl bigint[];
  first integer; at integer; m integer; a bigint; b bigint; l integer; blk integer; cnt integer; r bigint[]; k integer;
  va bigint; vb bigint; mask bigint; ex bigint[]; ve bigint[]; rv bigint; ek integer; rr bigint; res text;
BEGIN
  -- Quantize every position: latitude, longitude, then Z and M.
  FOR i IN 0 .. np - 1 LOOP
    qa[i] := geotini._quant(ys[i + 1], f);
    qb[i] := geotini._quant(xs[i + 1], f);
    IF nx > 0 THEN qx[0][i] := geotini._quant(zs[i + 1], fz); END IF;
    IF nx > 1 THEN qx[1][i] := geotini._quant(ms[i + 1], fm); END IF;
    big := greatest(big, abs(qa[i]), abs(qb[i]));
  END LOOP;
  wide := p > 7 OR big > 2147483647 OR (np > 0 AND (abs(qa[0]) > 90 * fi OR abs(qb[0]) > 180 * fi));
  kmax := CASE WHEN wide THEN 52 ELSE 24 END; width := CASE WHEN wide THEN 6 ELSE 5 END; far := 8 + width;

  -- Paths, closed when the last position repeats the first in every value.
  FOR i IN 0 .. npaths - 1 LOOP
    n := paths[2 * i + 1]; kind := paths[2 * i + 2];
    ps[i] := qn;
    IF kind <> 2 AND n > 1 AND qa[qn] = qa[qn + n - 1] AND qb[qn] = qb[qn + n - 1]
       AND (nx < 1 OR qx[0][qn] = qx[0][qn + n - 1]) AND (nx < 2 OR qx[1][qn] = qx[1][qn + n - 1]) THEN
      pmm[i] := n - 1; pc[i] := 1;
    ELSE
      pmm[i] := n; pc[i] := 0;
      IF kind = 1 THEN open := 1; END IF;
    END IF;
    qn := qn + n;
  END LOOP;

  -- Each extra coordinate takes the second-difference predictor if that
  -- makes its residuals' bit lengths smaller.
  FOR d IN 0 .. nx - 1 LOOP
    c0 := 0; c1 := 0; safe := true;
    FOR i IN 0 .. npaths - 1 LOOP
      pv := 0;
      FOR j IN 1 .. pmm[i] - 1 LOOP
        dv := qx[d][ps[i] + j] - qx[d][ps[i] + j - 1];
        c0 := c0 + geotini._bl(geotini._zig(dv));
        IF geotini._zig(dv - pv) >= 9007199254740992 THEN safe := false; END IF;
        c1 := c1 + geotini._bl(geotini._zig(dv - pv));
        pv := dv;
      END LOOP;
    END LOOP;
    xpred[d + 1] := CASE WHEN safe AND c1 < c0 THEN 1 ELSE 0 END;
  END LOOP;

  buf := geotini._header(g[1], p, CASE WHEN wide THEN 32 ELSE 0 END | (open << 4) | CASE WHEN nx > 0 THEN 8 ELSE 0 END
    | CASE WHEN nx > 1 THEN 4 ELSE 0 END | CASE WHEN cs THEN 2 ELSE 0 END, zp, xpred[1], mp, xpred[2]);
  k1 := geotini._ki(p);
  first := 0;
  gi := 1;
  WHILE gi <= gl LOOP
    t := g[gi];
    IF sl > 0 THEN buf := buf || geotini._bits(t, 3); stack[sl] := stack[sl] - 1; END IF;
    IF t = 6 THEN
      n := g[gi + 1]; gi := gi + 2;
      buf := buf || geotini._count(n);
      IF n > 0 THEN sl := sl + 1; stack[sl] := n; CONTINUE; END IF;
      WHILE sl > 0 AND stack[sl] = 0 LOOP sl := sl - 1; END LOOP;
      CONTINUE;
    END IF;
    -- The paths of this geometry: first .. first + c - 1.
    IF t = 0 THEN c := g[gi + 1];
    ELSIF t IN (1, 3) THEN c := 1;
    ELSIF t IN (2, 4) THEN c := g[gi + 1];
    ELSE
      npoly := g[gi + 1]; c := 0; j := gi + 2;
      FOR i IN 1 .. npoly LOOP c := c + g[j]; j := j + 1 + g[j]; END LOOP;
    END IF;
    IF t = 0 THEN
      buf := buf || geotini._bits(c, 1);
      gi := gi + 2;
    ELSE
      -- pickModeSlow: modes 0, 1 and 4 by exact cost, the first on a tie.
      md := 0; bestc := 9223372036854775807;
      FOREACH cand IN ARRAY ARRAY[0, 1, 4] LOOP
        rr := CASE WHEN cand = 4 THEN 4 ELSE 2 END; pk := k1; ok := true;
        FOR i IN first .. first + c - 1 LOOP
          IF pmm[i] > 1 THEN
            pl := geotini._splan(qa, qb, ps[i], pmm[i], cand, pk, wide, kmax, far);
            IF pl IS NULL THEN ok := false; EXIT; END IF;
            rr := rr + pl[1]; pk := pl[2];
          END IF;
        END LOOP;
        IF ok AND rr < bestc THEN bestc := rr; md := cand; END IF;
      END LOOP;
      buf := buf || geotini._mode(md);
      IF t = 4 THEN buf := buf || geotini._count(c); gi := gi + 2;
      ELSIF t = 2 THEN buf := buf || CASE WHEN c = 1 THEN B'1' ELSE B'0' || geotini._count(c) END; gi := gi + 2;
      ELSIF t = 5 THEN buf := buf || geotini._count(npoly); gi := gi + 2;
      ELSE gi := gi + 1; END IF;
    END IF;
    kind := CASE t WHEN 1 THEN 0 WHEN 4 THEN 0 WHEN 2 THEN 1 WHEN 5 THEN 1 ELSE 2 END;
    polys := CASE WHEN t = 5 THEN npoly ELSE 0 END; nr := 0;
    i := 0;
    LOOP
      IF t = 5 THEN
        IF nr = 0 THEN
          EXIT WHEN polys = 0;
          polys := polys - 1; nr := g[gi]; gi := gi + 1;
          buf := buf || CASE WHEN nr = 1 THEN B'1' ELSE B'0' || geotini._count(nr) END;
          CONTINUE;
        END IF;
        nr := nr - 1;
      ELSE
        EXIT WHEN i >= c;
        i := i + 1;
      END IF;
      IF t <> 0 THEN gi := gi + 1; END IF;
      m := pmm[first]; at := ps[first];
      IF t <> 0 THEN
        IF kind = 0 OR (kind = 1 AND open = 1) THEN buf := buf || geotini._bits(pc[first], 1); END IF;
        buf := buf || geotini._count(m);
      END IF;
      IF m > 0 THEN
        -- The first position.
        IF NOT started THEN
          started := true;
          IF wide THEN
            a := geotini._zig(qa[at]); b := geotini._zig(qb[at]);
            buf := buf || geotini._bits(geotini._bl(a), 6) || geotini._bits(a, geotini._bl(a))
              || geotini._bits(geotini._bl(b), 6) || geotini._bits(b, geotini._bl(b));
          ELSE
            buf := buf || geotini._anchor(qa[at], qb[at], p);
          END IF;
        ELSE
          IF wide THEN a := geotini._zig(qa[at] - lat); b := geotini._zig(qb[at] - lng);
          ELSE a := geotini._zig(geotini._i32(qa[at] - lat)); b := geotini._zig(geotini._i32(qb[at] - lng)); END IF;
          l := greatest(geotini._bl(a), geotini._bl(b));
          IF l = 0 THEN buf := buf || B'0';
          ELSE buf := buf || B'1' || geotini._bits(l - 1, width) || geotini._bits(a, l) || geotini._bits(b, l); END IF;
        END IF;
        lat := qa[at]; lng := qb[at];
        FOR d IN 0 .. nx - 1 LOOP
          a := geotini._zig(qx[d][at] - xv[d + 1]);
          buf := buf || geotini._bits(geotini._bl(a), 6) || geotini._bits(a, geotini._bl(a));
          xv[d + 1] := qx[d][at];
        END LOOP;
        -- The blocks.
        IF m > 1 THEN
          pl := geotini._splan(qa, qb, at, m, md, k1, wide, kmax, far);
          ve := '{0,0}'; va := 0; vb := 0;
          blk := 0; j := 1;
          WHILE j < m LOOP
            cnt := least(16, m - j);
            r := geotini._sres(qa, qb, at, j, cnt, md, wide, va, vb);
            va := r[32]; vb := r[33];
            k := pl[3 + blk];
            buf := buf || geotini._param(k, k1, width);
            k1 := greatest(k, 0);
            IF k = -1 THEN
              mask := 0;
              FOR i IN 0 .. cnt - 1 LOOP mask := (mask << 1) | CASE WHEN r[i] <> 0 OR r[cnt + i] <> 0 THEN 1 ELSE 0 END; END LOOP;
              buf := buf || geotini._bits(mask, cnt);
              FOR i IN 0 .. cnt - 1 LOOP
                IF r[i] <> 0 OR r[cnt + i] <> 0 THEN
                  buf := buf || geotini._pair(r[i], CASE WHEN r[i] = 0 THEN r[cnt + i] - 1 ELSE r[cnt + i] END, 0, 0);
                END IF;
              END LOOP;
            ELSIF k >= 0 THEN
              FOR i IN 0 .. cnt - 1 LOOP buf := buf || geotini._pair(r[i], r[cnt + i], k, k); END LOOP;
            END IF;
            FOR d IN 0 .. nx - 1 LOOP
              ex := array_fill(0::bigint, ARRAY[cnt], ARRAY[0]);
              FOR i IN 0 .. cnt - 1 LOOP
                dv := qx[d][at + j + i] - qx[d][at + j + i - 1];
                rv := CASE WHEN xpred[d + 1] = 1 THEN dv - ve[d + 1] ELSE dv END;
                ve[d + 1] := dv;
                ex[i] := geotini._zig(rv);
                xv[d + 1] := qx[d][at + j + i];
              END LOOP;
              rr := geotini._bestk(ex, cnt, xk[d + 1], 52, 14, false, true);
              ek := (rr & 63) - 2;
              buf := buf || geotini._param(ek, xk[d + 1], 6);
              xk[d + 1] := greatest(ek, 0);
              IF ek >= 0 THEN
                FOR i IN 0 .. cnt - 1 LOOP buf := buf || geotini._single(ex[i], ek); END LOOP;
              END IF;
            END LOOP;
            blk := blk + 1; j := j + 16;
          END LOOP;
        END IF;
        lat := qa[at + m - 1]; lng := qb[at + m - 1];
      END IF;
      first := first + 1;
      IF length(buf) > 6000 THEN
        n := (length(buf) / 24) * 24;
        txt := txt || geotini._b64(substring(buf for n)); buf := substring(buf from n + 1);
      END IF;
      EXIT WHEN t = 0;
    END LOOP;
    WHILE sl > 0 AND stack[sl] = 0 LOOP sl := sl - 1; END LOOP;
  END LOOP;
  res := array_to_string(txt, '') || geotini._b64(buf);
  IF cs THEN res := geotini._addsum(res); END IF;
  RETURN res;
END $$;

-- Routes an input to the encoder JavaScript would use for it. favor is 0
-- (default), 1 ('speed') or 2 ('size'); isline is geotini_encode_line.
CREATE OR REPLACE FUNCTION geotini._encode(g integer[], xs float8[], ys float8[], zs float8[], ms float8[], dims integer,
  p integer, zp integer, mp integer, cs boolean, favor integer, isline boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE r text;
BEGIN
  IF p < 8 AND dims <= 2 THEN
    IF p >= 5 AND NOT cs AND favor <> 2 THEN
      IF isline THEN
        IF g[2] BETWEEN 1 AND 18 THEN r := geotini._short(xs, ys, g[2], false, p, favor);
        ELSIF g[2] > 64 THEN r := geotini._stream(xs, ys, g[2], p, favor); END IF;
      ELSIF g[1] = 1 AND g[2] BETWEEN 1 AND 17 THEN
        r := geotini._short(xs, ys, g[2], false, p, favor);
      ELSIF g[1] = 2 AND g[2] = 1 AND g[3] BETWEEN 2 AND 18 THEN
        r := geotini._short(xs, ys, g[3], true, p, favor);
      END IF;
      IF r IS NOT NULL THEN RETURN r; END IF;
    END IF;
    r := geotini._fast(g, xs, ys, p, cs, favor);
    IF r IS NOT NULL THEN RETURN r; END IF;
  END IF;
  RETURN geotini._slow(g, xs, ys, zs, ms, dims, p, CASE WHEN zp < 0 THEN p ELSE zp END, CASE WHEN mp < 0 THEN p ELSE mp END, cs);
END $$;

-- ---------------------------------------------------------------- decoder: reading bits

-- The string's bits are held in 48-bit words, 8 characters each, with a
-- zero word after the last so a read near the end never needs a bounds
-- check of its own; the callers check against the string's length.

-- n bits at bit p, n from 0 to 48.
CREATE OR REPLACE FUNCTION geotini._rd(w bigint[], p bigint, n integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN (p % 48) + n <= 48
  THEN (w[(p / 48)::integer + 1] >> (48 - (p % 48) - n)::integer) & ((1::bigint << n) - 1)
  ELSE ((w[(p / 48)::integer + 1] & ((1::bigint << (48 - (p % 48))::integer) - 1)) << (n - 48 + (p % 48))::integer)
    | (w[(p / 48)::integer + 2] >> (96 - (p % 48) - n)::integer) END $$;

-- n bits at bit p, n from 0 to 62.
CREATE OR REPLACE FUNCTION geotini._rdl(w bigint[], p bigint, n integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN n <= 48 THEN geotini._rd(w, p, n)
  ELSE (geotini._rd(w, p, n - 24) << 24) | geotini._rd(w, p + n - 24, 24) END $$;

-- The error codes the readers return: 1 TRUNCATED, 2 OUT_OF_RANGE,
-- 3 NON_CANONICAL, 4 COUNT_TOO_LARGE.
CREATE OR REPLACE FUNCTION geotini._errname(e bigint) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[1:4]={TRUNCATED,OUT_OF_RANGE,NON_CANONICAL,COUNT_TOO_LARGE}'::text[])[e] $$;

-- A unary number (zeros, then a 1) at p, refusing more than maxc zeros with
-- OUT_OF_RANGE as soon as the run reaches maxc + 1 (SPEC.md section 8.4).
-- Returns {count, new p, error}.
CREATE OR REPLACE FUNCTION geotini._runary(w bigint[], p bigint, nbits bigint, maxc integer) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE c integer := 0; z integer; av bigint;
BEGIN
  LOOP
    IF p >= nbits THEN RETURN ARRAY[0, p, 1]; END IF;
    z := 32 - geotini._bl(geotini._rd(w, p, 32));
    av := nbits - p;
    IF least(z, av) + c > maxc THEN RETURN ARRAY[0, p, 2]; END IF;
    IF z >= av THEN RETURN ARRAY[0, p, 1]; END IF;
    IF z = 32 THEN c := c + 32; p := p + 32; CONTINUE; END IF;
    RETURN ARRAY[c + z, p + z + 1, 0];
  END LOOP;
END $$;

-- A Rice parameter (SPEC.md section 8.1). Returns {k, new p, error}.
CREATE OR REPLACE FUNCTION geotini._rparam(w bigint[], p bigint, nbits bigint, prev integer, width integer, kmax integer, mint integer)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE z integer; k bigint;
BEGIN
  z := 8 - geotini._bl(geotini._rd(w, p, 8));
  IF z < 8 THEN
    IF p + z >= nbits THEN RETURN ARRAY[0, p, 1]; END IF;
    k := prev + geotini._unzig(z);
    p := p + z + 1;
  ELSE
    IF p + 8 + width > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
    k := geotini._rd(w, p + 8, width);
    p := p + 8 + width;
    IF geotini._zig(k - prev) < 8 THEN RETURN ARRAY[0, p, 3]; END IF;
  END IF;
  IF k < mint OR k > kmax THEN RETURN ARRAY[0, p, 2]; END IF;
  RETURN ARRAY[k, p, 0];
END $$;

-- A Rice-T6 pair with parameters (k1, k2) below 2^maxbits (SPEC.md section
-- 8.4). Returns {z1, z2, new p, error}.
CREATE OR REPLACE FUNCTION geotini._rpair(w bigint[], p bigint, nbits bigint, k1 integer, k2 integer, maxbits integer)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  z integer; c1 bigint; c2 bigint; f1 bigint; f2 bigint; q1 bigint; q2 bigint; nn integer; u bigint[];
BEGIN
  -- The common case first: both classes in the next 32 bits.
  z := 32 - geotini._bl(geotini._rd(w, p, 32));
  IF z < 32 AND p + z < nbits AND z <= maxbits + 3 - k1 THEN
    c1 := z; p := p + z + 1;
  ELSE
    u := geotini._runary(w, p, nbits, maxbits + 3 - k1);
    IF u[3] <> 0 THEN RETURN ARRAY[0, 0, u[2], u[3]]; END IF;
    c1 := u[1]; p := u[2];
  END IF;
  z := 32 - geotini._bl(geotini._rd(w, p, 32));
  IF z < 32 AND p + z < nbits AND z <= maxbits + 3 - k2 THEN
    c2 := z; p := p + z + 1;
  ELSE
    u := geotini._runary(w, p, nbits, maxbits + 3 - k2);
    IF u[3] <> 0 THEN RETURN ARRAY[0, 0, u[2], u[3]]; END IF;
    c2 := u[1]; p := u[2];
  END IF;
  IF p + k1 + k2 > nbits THEN RETURN ARRAY[0, 0, p, 1]; END IF;
  f1 := geotini._rdl(w, p, k1); f2 := geotini._rdl(w, p + k1, k2);
  p := p + k1 + k2;
  IF c1 < 6 THEN q1 := c1;
  ELSE
    nn := c1 - 4;
    IF nn + k1 >= maxbits THEN RETURN ARRAY[0, 0, p, 2]; END IF;
    IF p + nn > nbits THEN RETURN ARRAY[0, 0, p, 1]; END IF;
    q1 := (1::bigint << nn) + geotini._rdl(w, p, nn) + 2; p := p + nn;
  END IF;
  IF q1 >= (1::bigint << (maxbits - k1)) THEN RETURN ARRAY[0, 0, p, 2]; END IF;
  IF c2 < 6 THEN q2 := c2;
  ELSE
    nn := c2 - 4;
    IF nn + k2 >= maxbits THEN RETURN ARRAY[0, 0, p, 2]; END IF;
    IF p + nn > nbits THEN RETURN ARRAY[0, 0, p, 1]; END IF;
    q2 := (1::bigint << nn) + geotini._rdl(w, p, nn) + 2; p := p + nn;
  END IF;
  IF q2 >= (1::bigint << (maxbits - k2)) THEN RETURN ARRAY[0, 0, p, 2]; END IF;
  RETURN ARRAY[(q1 << k1) | f1, (q2 << k2) | f2, p, 0];
END $$;

-- A single Rice-T6 value. Returns {z, new p, error}.
CREATE OR REPLACE FUNCTION geotini._rsingle(w bigint[], p bigint, nbits bigint, k integer, maxbits integer)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE c bigint; f bigint; q bigint; nn integer; u bigint[];
BEGIN
  u := geotini._runary(w, p, nbits, maxbits + 3 - k);
  IF u[3] <> 0 THEN RETURN ARRAY[0, u[2], u[3]]; END IF;
  c := u[1]; p := u[2];
  IF p + k > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
  f := geotini._rdl(w, p, k); p := p + k;
  IF c < 6 THEN q := c;
  ELSE
    nn := c - 4;
    IF nn + k >= maxbits THEN RETURN ARRAY[0, p, 2]; END IF;
    IF p + nn > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
    q := (1::bigint << nn) + geotini._rdl(w, p, nn) + 2; p := p + nn;
  END IF;
  IF q >= (1::bigint << (maxbits - k)) THEN RETURN ARRAY[0, p, 2]; END IF;
  RETURN ARRAY[(q << k) | f, p, 0];
END $$;

-- A count (SPEC.md section 5). Returns {count, new p, error}.
CREATE OR REPLACE FUNCTION geotini._rcount(w bigint[], p bigint, nbits bigint) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE u bigint[] := geotini._runary(w, p, nbits, 23);
BEGIN
  IF u[3] = 2 THEN RETURN ARRAY[0, u[2], 4]; END IF;
  IF u[3] <> 0 THEN RETURN u; END IF;
  p := u[2];
  IF p + u[1] + 3 > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
  RETURN ARRAY[(1::bigint << (u[1] + 3)::integer) + geotini._rdl(w, p, (u[1] + 3)::integer) - 8, p + u[1] + 3, 0];
END $$;

-- A sized number of a wide string or an extra coordinate (SPEC.md section
-- 10). Returns {z, new p, error}.
CREATE OR REPLACE FUNCTION geotini._rsized(w bigint[], p bigint, nbits bigint) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE n integer; z bigint;
BEGIN
  IF p + 6 > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
  n := geotini._rd(w, p, 6); p := p + 6;
  IF n > 53 THEN RETURN ARRAY[0, p, 2]; END IF;
  IF p + n > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
  z := geotini._rdl(w, p, n); p := p + n;
  IF n > 0 AND z < (1::bigint << (n - 1)) THEN RETURN ARRAY[0, p, 3]; END IF;
  RETURN ARRAY[z, p, 0];
END $$;

-- The base64url string as 48-bit words, or NULL if a character is outside
-- the alphabet.
CREATE OR REPLACE FUNCTION geotini._words(s text) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  len integer := length(s);
  b bytea; nw integer; i integer; o integer; w bigint[];
BEGIN
  IF translate(s, geotini._alpha(), '') <> '' THEN RETURN NULL; END IF;
  -- Zero characters up to a multiple of 8, and 8 more for the zero word.
  b := decode(translate(s, '-_', '+/') || repeat('A', (8 - len % 8) % 8 + 8), 'base64');
  nw := length(b) / 6;
  w := array_fill(0::bigint, ARRAY[nw]);
  FOR i IN 1 .. nw LOOP
    o := (i - 1) * 6;
    w[i] := (get_byte(b, o)::bigint << 40) | (get_byte(b, o + 1)::bigint << 32) | (get_byte(b, o + 2)::bigint << 24)
      | (get_byte(b, o + 3)::bigint << 16) | (get_byte(b, o + 4)::bigint << 8) | get_byte(b, o + 5)::bigint;
  END LOOP;
  RETURN w;
END $$;

-- ---------------------------------------------------------------- decoder: output

-- A decoded coordinate as JSON text: the shortest decimal that reads back
-- as the same double, as float8out prints it when extra_float_digits is 1
-- or more (the default). With extra_float_digits 0 or less, float8out would
-- round, so the exact decimal of q / 10^p is written instead; it reads back
-- as the same double too.
CREATE OR REPLACE FUNCTION geotini._exactdec(q bigint, p integer) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN p = 0 THEN q::text
  ELSE CASE WHEN q < 0 THEN '-' ELSE '' END
    || rtrim(rtrim(left(lpad(abs(q)::text, p + 1, '0'), -p) || '.' || right(lpad(abs(q)::text, p + 1, '0'), p), '0'), '.') END $$;

CREATE OR REPLACE FUNCTION geotini._jnum(q bigint, f float8, p integer, ef boolean) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN ef THEN (q::float8 / f)::text ELSE geotini._exactdec(q, p) END $$;

-- A decoded coordinate as 8 bytes of big-endian IEEE-754, in hex.
CREATE OR REPLACE FUNCTION geotini._xnum(q bigint, f float8) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT encode(float8send(q::float8 / f), 'hex') $$;

-- A WKB geometry header, big-endian: byte order 0, then the type with
-- PostGIS's Z, M and SRID flags.
CREATE OR REPLACE FUNCTION geotini._wkbhead(t integer, nx integer, srid integer) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT '00' || lpad(to_hex(t::bigint | CASE WHEN nx > 0 THEN 2147483648 ELSE 0 END | CASE WHEN nx > 1 THEN 1073741824 ELSE 0 END
  | CASE WHEN srid > 0 THEN 536870912 ELSE 0 END), 8, '0')
  || CASE WHEN srid > 0 THEN lpad(to_hex(srid), 8, '0') ELSE '' END $$;

CREATE OR REPLACE FUNCTION geotini._wkbcount(n bigint) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT lpad(to_hex(n), 8, '0') $$;

-- ---------------------------------------------------------------- decoder

-- Decodes s, following src/js/src/reference.js field by field so that a
-- refused string gets the code of the first rule it breaks (SPEC.md section
-- 14). It returns the code instead of raising it, so geotini_try_decode
-- needs no exception block (a subtransaction per call, and not allowed in
-- parallel workers on older PostgreSQL).
--
-- kind 0 writes GeoJSON text, kind 1 decodes a LineString to [lat, lng]
-- rows, kind 2 writes big-endian EWKB, as hex, with srid when it's above 0.
CREATE OR REPLACE FUNCTION geotini._decode(s text, kind integer, srid integer,
  OUT txt text, OUT line float8[], OUT code text)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  len integer := length(s);
  w bigint[]; nbits bigint; pos bigint := 0; r bigint[]; v bigint;
  typ integer; prec integer; wide boolean := false; open boolean := false; hz boolean := false; hm boolean := false;
  cs boolean := false; zpred integer := 0; mpred integer := 0; zp integer := 0; mp integer := 0; nx integer := 0;
  f float8; fz float8 := 1; fm float8 := 1; ef boolean;
  kmax integer; maxbits integer; maxval bigint; width integer;
  started boolean := false; lat bigint := 0; lng bigint := 0; k1 integer; k2 integer := 0;
  ex0 bigint := 0; ex1 bigint := 0; ke0 integer := 0; ke1 integer := 0;
  o text[] := '{}'; pts text[]; gstack integer[] := '{}'; sl integer := 0; first boolean;
  t integer; md integer; npaths integer; polys integer; nr integer; pkind integer; ring integer;
  closed integer; m bigint; n integer; i integer; j integer; cnt integer; idx integer; split boolean;
  b0 integer; s2 integer; s3 integer; opts integer; ln float8[]; row integer;
  -- a block's points, and the first point of the path
  bla bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]); blb bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]);
  be0 bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]); be1 bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]);
  p0a bigint; p0b bigint; p0e0 bigint; p0e1 bigint;
  -- predictors
  va bigint; vb bigint; ve0 bigint; ve1 bigint; da bigint; db bigint; ra bigint; rb bigint; z1 bigint; z2 bigint;
  k integer; mask bigint; kb1 integer; kb2 integer; hask1 boolean; hask2 boolean; closingk2 boolean;
  ssw bigint; ss bigint; sg bigint; spm bigint; dmaj bigint; dmin bigint; err bigint; ds bigint; u bigint;
  c2 bigint; c2s bigint; swu bigint; su bigint; swv bigint; sv bigint; maxl1 bigint; nextv integer;
  da1 bigint; db1 bigint; lat0 bigint; lng0 bigint; fr bigint[]; cw bigint; cs2 bigint; pa bigint; pb bigint; wb bigint;
  den bigint; num bigint; pda bigint; pdb bigint; ea bigint; eb bigint; ow bigint; os bigint; oerr bigint; wasu boolean;
  ll integer; aa bigint; bb bigint; nn bigint; tt bigint; off bigint; mx bigint; fi bigint; ke integer; rv bigint; dv bigint; pt text;
  grp integer; pidx integer; ngroups integer;
BEGIN
  IF len = 0 THEN code := 'TRUNCATED'; RETURN; END IF;
  w := geotini._words(s);
  IF w IS NULL THEN code := 'BAD_CHARACTER'; RETURN; END IF;
  nbits := len * 6;

  -- The header (SPEC.md section 3).
  IF nbits < 4 THEN code := 'TRUNCATED'; RETURN; END IF;
  b0 := geotini._rd(w, 0, 4);
  IF b0 < 8 THEN
    typ := ('[0:3]={0,1,2,5}'::integer[])[(b0 >> 1) & 3]; prec := 5 + (b0 & 1); pos := 4;
  ELSIF b0 < 12 THEN
    IF nbits < 5 THEN code := 'TRUNCATED'; RETURN; END IF;
    v := geotini._rd(w, 2, 3); s2 := v >> 1; pos := 5;
    IF s2 < 3 THEN typ := ('[0:2]={3,4,6}'::integer[])[s2]; prec := 5 + (v & 1)::integer;
    ELSE typ := CASE WHEN (v & 1) = 1 THEN 2 ELSE 1 END; prec := 7; END IF;
  ELSIF b0 < 14 THEN
    IF nbits < 6 THEN code := 'TRUNCATED'; RETURN; END IF;
    s3 := geotini._rd(w, 3, 3); pos := 6;
    IF s3 >= 5 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    typ := ('[0:4]={0,3,4,5,6}'::integer[])[s3]; prec := 7;
  ELSIF b0 = 15 THEN
    code := 'UNSUPPORTED_VERSION'; RETURN;
  ELSE
    IF nbits < 7 THEN code := 'TRUNCATED'; RETURN; END IF;
    typ := geotini._rd(w, 4, 3);
    IF typ = 7 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    IF nbits < 17 THEN code := 'TRUNCATED'; RETURN; END IF;
    prec := geotini._rd(w, 7, 4); opts := geotini._rd(w, 11, 6); pos := 17;
    wide := (opts & 32) <> 0; open := (opts & 16) <> 0; hz := (opts & 8) <> 0; hm := (opts & 4) <> 0; cs := (opts & 2) <> 0;
    IF (opts & 1) <> 0 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    IF opts = 0 AND prec BETWEEN 5 AND 7 THEN code := 'NON_CANONICAL'; RETURN; END IF;
    IF hm AND NOT hz THEN code := 'BAD_HEADER'; RETURN; END IF;
    IF prec > 7 AND NOT wide THEN code := 'BAD_HEADER'; RETURN; END IF;
  END IF;
  IF kind = 1 AND typ <> 1 THEN code := 'WRONG_TYPE'; RETURN; END IF;

  -- The checksum (SPEC.md section 12), then the string ends before it.
  IF cs THEN
    IF len < 9 THEN code := 'TRUNCATED'; RETURN; END IF;
    IF geotini._rdl(w, (len - 6) * 6, 32) <> geotini._crc32c(left(s, len - 6))
       OR geotini._rd(w, (len - 6) * 6 + 32, 4) <> 0 THEN
      code := 'CHECKSUM'; RETURN;
    END IF;
    nbits := (len - 6) * 6;
  END IF;
  IF hz THEN
    IF pos + 5 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
    zp := geotini._rd(w, pos, 4); zpred := geotini._rd(w, pos + 4, 1); pos := pos + 5; nx := 1;
  END IF;
  IF hm THEN
    IF pos + 5 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
    mp := geotini._rd(w, pos, 4); mpred := geotini._rd(w, pos + 4, 1); pos := pos + 5; nx := 2;
  END IF;

  f := geotini._powf(prec); fz := geotini._powf(zp); fm := geotini._powf(mp); fi := geotini._pow(prec);
  ef := current_setting('extra_float_digits')::integer >= 1;
  kmax := CASE WHEN wide THEN 52 ELSE 24 END; maxbits := CASE WHEN wide THEN 53 ELSE 32 END;
  maxval := (1::bigint << maxbits) - 1; width := CASE WHEN wide THEN 6 ELSE 5 END;
  k1 := geotini._ki(prec);
  t := typ;

  -- One geometry per pass; a collection pushes its member count.
  <<geometries>>
  LOOP
    IF t = 6 THEN
      IF sl >= 32 THEN code := 'TOO_DEEP'; RETURN; END IF;
      r := geotini._rcount(w, pos, nbits);
      IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
      n := r[1]; pos := r[2];
      IF n * 4 > nbits - pos THEN code := 'COUNT_TOO_LARGE'; RETURN; END IF;
      IF kind = 0 THEN o := o || '{"type":"GeometryCollection","geometries":['::text;
      ELSE o := o || (geotini._wkbhead(7, nx, CASE WHEN sl = 0 THEN srid ELSE 0 END) || geotini._wkbcount(n)); END IF;
      IF n > 0 THEN
        sl := sl + 1; gstack[sl] := n;
        IF pos + 3 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
        t := geotini._rd(w, pos, 3); pos := pos + 3;
        IF t = 7 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
        CONTINUE geometries;
      END IF;
      IF kind = 0 THEN o := o || ']}'::text; END IF;
    ELSIF t = 0 THEN
      -- A Point: a presence bit, then a position.
      IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
      v := geotini._rd(w, pos, 1); pos := pos + 1;
      npaths := v;
      md := 0; polys := 0; nr := 0; pkind := 2;
    ELSE
      -- The mode (SPEC.md section 9).
      IF pos + 2 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
      v := geotini._rd(w, pos, 2); pos := pos + 2;
      IF v < 2 THEN md := v;
      ELSIF v = 2 THEN md := 2;
      ELSE
        IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
        v := geotini._rd(w, pos, 1); pos := pos + 1;
        IF v = 0 THEN md := 3;
        ELSE
          IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
          md := 4 + geotini._rd(w, pos, 1)::integer; pos := pos + 1;
        END IF;
      END IF;
      IF wide AND md IN (2, 3, 5) THEN code := 'BAD_MODE'; RETURN; END IF;
      polys := 0; nr := 0;
      IF t IN (1, 3) THEN
        npaths := 1;
      ELSIF t IN (4, 5) THEN
        r := geotini._rcount(w, pos, nbits);
        IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
        npaths := r[1]; pos := r[2];
        IF npaths * 4 > nbits - pos THEN code := 'COUNT_TOO_LARGE'; RETURN; END IF;
        IF t = 5 THEN polys := npaths; npaths := 0; END IF;
      ELSE
        polys := 1; npaths := 0;
      END IF;
      pkind := CASE t WHEN 3 THEN 2 WHEN 2 THEN 1 WHEN 5 THEN 1 ELSE 0 END;
    END IF;
    IF t <> 6 THEN
      -- Open the geometry.
      IF kind = 0 THEN
        o := o || ('{"type":"' || ('[0:5]={Point,LineString,Polygon,MultiPoint,MultiLineString,MultiPolygon}'::text[])[t]
          || '","coordinates":' || CASE WHEN t IN (4, 5) THEN '[' WHEN t = 0 AND npaths = 0 THEN '[]' ELSE '' END);
      ELSIF kind = 2 THEN
        o := o || geotini._wkbhead(('[0:5]={1,2,3,4,5,6}'::integer[])[t], nx, CASE WHEN sl = 0 THEN srid ELSE 0 END);
        IF t = 0 AND npaths = 0 THEN o := o || repeat('7ff8000000000000', 2 + nx); END IF;
        IF t IN (4, 5) THEN o := o || geotini._wkbcount(CASE WHEN t = 5 THEN polys ELSE npaths END); END IF;
      END IF;
      ngroups := CASE WHEN t = 5 THEN polys ELSE 1 END;
      FOR grp IN 1 .. ngroups LOOP
        IF t IN (2, 5) THEN
          -- A polygon's rings: 1 bit for a single ring, else a count.
          IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
          v := geotini._rd(w, pos, 1); pos := pos + 1;
          IF v = 1 THEN nr := 1;
          ELSE
            r := geotini._rcount(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
            nr := r[1]; pos := r[2];
            IF nr * 4 > nbits - pos THEN code := 'COUNT_TOO_LARGE'; RETURN; END IF;
            IF nr = 1 THEN code := 'NON_CANONICAL'; RETURN; END IF;
          END IF;
          IF kind = 0 THEN o := o || (CASE WHEN grp > 1 THEN ',[' ELSE '[' END);
          ELSIF kind = 2 THEN
            IF t = 5 THEN o := o || geotini._wkbhead(3, nx, 0); END IF;
            o := o || geotini._wkbcount(nr);
          END IF;
        ELSE
          nr := npaths;
        END IF;

        FOR pidx IN 1 .. nr LOOP
          -- One path (SPEC.md section 6); a Point is a path of one position.
          IF t = 0 THEN
            closed := 0; m := 1;
          ELSE
            IF pkind = 0 OR (pkind = 1 AND open) THEN
              IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
              closed := geotini._rd(w, pos, 1); pos := pos + 1;
            ELSE
              closed := CASE WHEN pkind = 1 THEN 1 ELSE 0 END;
            END IF;
            r := geotini._rcount(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
            m := r[1]; pos := r[2];
            IF closed = 1 AND m = 0 THEN code := 'EMPTY_CLOSED_PATH'; RETURN; END IF;
            split := md IN (2, 3, 5);
            IF m > 0 AND ((split AND m - 1 > nbits - pos) OR (NOT split AND m - 1 > 4 * (nbits - pos))) THEN
              code := 'COUNT_TOO_LARGE'; RETURN;
            END IF;
            IF kind = 0 AND pidx > 1 THEN o := o || ','::text; END IF;
            IF kind = 1 THEN ln := array_fill(0::float8, ARRAY[(m + closed)::integer, 2 + nx]); row := 0; END IF;
            IF kind = 2 THEN
              IF t = 4 THEN o := o || geotini._wkbhead(2, nx, 0); END IF;
              o := o || geotini._wkbcount(m + closed);
            END IF;
            IF m = 0 THEN
              IF kind = 0 THEN o := o || '[]'::text; END IF;
              CONTINUE;
            END IF;
          END IF;
          pts := '{}';
          -- The first point: a position (SPEC.md section 7).
          IF NOT started THEN
            started := true;
            IF wide THEN
              r := geotini._rsized(w, pos, nbits);
              IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
              lat := geotini._unzig(r[1]); pos := r[2];
              r := geotini._rsized(w, pos, nbits);
              IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
              lng := geotini._unzig(r[1]); pos := r[2];
            ELSE
              FOR j IN 0 .. 1 LOOP
                nn := CASE WHEN j = 0 THEN 180 ELSE 360 END * fi + 1;
                mx := CASE WHEN j = 0 THEN 90 ELSE 180 END * fi;
                off := CASE WHEN j = 0 THEN CASE prec WHEN 5 THEN 65 WHEN 6 THEN 15 ELSE 90 END
                  ELSE CASE prec WHEN 5 THEN 140 WHEN 6 THEN 30 ELSE 180 END END * fi;
                ll := geotini._bl(nn) - 1; tt := (1::bigint << (ll + 1)) - nn;
                IF pos + ll > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
                v := geotini._rd(w, pos, ll); pos := pos + ll;
                IF v >= tt THEN
                  IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
                  v := v * 2 + geotini._rd(w, pos, 1) - tt; pos := pos + 1;
                  IF v >= nn THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                END IF;
                v := v - off;
                IF v > mx THEN v := v - nn; END IF;
                IF v < -mx THEN v := v + nn; END IF;
                IF j = 0 THEN lat := v; ELSE lng := v; END IF;
              END LOOP;
            END IF;
          ELSE
            IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
            v := geotini._rd(w, pos, 1); pos := pos + 1;
            IF v = 1 THEN
              IF pos + width > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
              ll := geotini._rd(w, pos, width) + 1; pos := pos + width;
              IF ll > maxbits THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
              IF pos + 2 * ll > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
              aa := geotini._rdl(w, pos, ll); bb := geotini._rdl(w, pos + ll, ll); pos := pos + 2 * ll;
              IF aa < (1::bigint << (ll - 1)) AND bb < (1::bigint << (ll - 1)) THEN code := 'NON_CANONICAL'; RETURN; END IF;
              IF wide THEN lat := lat + geotini._unzig(aa); lng := lng + geotini._unzig(bb);
              ELSE lat := geotini._i32(lat + geotini._unzig(aa)); lng := geotini._i32(lng + geotini._unzig(bb)); END IF;
            END IF;
          END IF;
          IF nx > 0 THEN
            r := geotini._rsized(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
            pos := r[2]; ex0 := ex0 + geotini._unzig(r[1]);
            IF abs(ex0) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
          END IF;
          IF nx > 1 THEN
            r := geotini._rsized(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
            pos := r[2]; ex1 := ex1 + geotini._unzig(r[1]);
            IF abs(ex1) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
          END IF;
          IF wide AND (abs(lat) > 1125899906842624 OR abs(lng) > 1125899906842624) THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
          p0a := lat; p0b := lng; p0e0 := ex0; p0e1 := ex1;
          IF kind = 0 THEN
            pt := '[' || geotini._jnum(lng, f, prec, ef) || ',' || geotini._jnum(lat, f, prec, ef)
              || CASE WHEN nx > 0 THEN ',' || geotini._jnum(ex0, fz, zp, ef) ELSE '' END
              || CASE WHEN nx > 1 THEN ',' || geotini._jnum(ex1, fm, mp, ef) ELSE '' END || ']';
            IF t = 0 THEN o := o || pt; ELSE pts := pts || pt; END IF;
          ELSIF kind = 1 THEN
            row := row + 1;
            ln[row][1] := lat::float8 / f; ln[row][2] := lng::float8 / f;
            IF nx > 0 THEN ln[row][3] := ex0::float8 / fz; END IF;
            IF nx > 1 THEN ln[row][4] := ex1::float8 / fm; END IF;
          ELSE
            o := o || (CASE WHEN t = 3 THEN geotini._wkbhead(1, nx, 0) ELSE '' END || geotini._xnum(lng, f) || geotini._xnum(lat, f)
              || CASE WHEN nx > 0 THEN geotini._xnum(ex0, fz) ELSE '' END || CASE WHEN nx > 1 THEN geotini._xnum(ex1, fm) ELSE '' END);
          END IF;
          CONTINUE WHEN t = 0;

          -- The other points, in blocks of 16 (SPEC.md sections 8 and 9).
          n := m - 1;
          va := 0; vb := 0; ve0 := 0; ve1 := 0;
          split := md IN (2, 3, 5);
          IF md = 3 THEN
            lat0 := lat; lng0 := lng; c2 := geotini._cos2(lat, prec); c2s := c2 >> 4;
            swu := 0; su := 0; swv := 0; sv := 0; maxl1 := 0; nextv := 1; da1 := 0; db1 := 0;
          ELSIF split THEN
            ssw := -1; ss := 0; sg := 0; spm := 0;
          END IF;
          closingk2 := md = 3 AND closed = 1 AND m >= 4;
          i := 0;
          WHILE i < n LOOP
            cnt := least(16, n - i);
            IF NOT split THEN
              r := geotini._rparam(w, pos, nbits, k1, width, kmax, -2);
              IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
              k := r[1]; pos := r[2]; k1 := greatest(k, 0);
              mask := 0;
              IF k = -1 THEN
                IF pos + cnt > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
                mask := geotini._rd(w, pos, cnt); pos := pos + cnt;
                IF mask = 0 THEN code := 'NON_CANONICAL'; RETURN; END IF;
              END IF;
              FOR j IN 0 .. cnt - 1 LOOP
                idx := i + j; z1 := 0; z2 := 0;
                IF k = -1 THEN
                  IF ((mask >> (cnt - 1 - j)) & 1) = 1 THEN
                    r := geotini._rpair(w, pos, nbits, 0, 0, maxbits);
                    IF r[4] <> 0 THEN code := geotini._errname(r[4]); RETURN; END IF;
                    z1 := r[1]; z2 := r[2]; pos := r[3];
                    IF z1 = 0 THEN
                      IF z2 >= maxval THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                      z2 := z2 + 1;
                    END IF;
                  END IF;
                ELSIF k >= 0 THEN
                  r := geotini._rpair(w, pos, nbits, k, k, maxbits);
                  IF r[4] <> 0 THEN code := geotini._errname(r[4]); RETURN; END IF;
                  z1 := r[1]; z2 := r[2]; pos := r[3];
                END IF;
                ra := geotini._unzig(z1); rb := geotini._unzig(z2);
                IF wide THEN
                  IF md = 0 THEN da := ra; db := rb; ELSE da := va + ra; db := vb + rb; END IF;
                  IF md = 1 THEN va := da; vb := db;
                  ELSIF md = 4 THEN
                    IF idx = 0 THEN va := da; vb := db; ELSE va := (va + da) >> 1; vb := (vb + db) >> 1; END IF;
                  END IF;
                  lat := lat + da; lng := lng + db;
                  IF abs(lat) > 1125899906842624 OR abs(lng) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                ELSE
                  IF md = 0 THEN da := ra; db := rb; ELSE da := geotini._i32(va + ra); db := geotini._i32(vb + rb); END IF;
                  IF md = 1 THEN va := da; vb := db;
                  ELSIF md = 4 THEN
                    IF idx = 0 THEN va := da; vb := db; ELSE va := geotini._i32(va + da) >> 1; vb := geotini._i32(vb + db) >> 1; END IF;
                  END IF;
                  lat := geotini._i32(lat + da); lng := geotini._i32(lng + db);
                END IF;
                bla[j] := lat; blb[j] := lng;
              END LOOP;
            ELSE
              -- Split modes: which Rice parameters this block reads (SPEC.md 8.3).
              hask1 := false; hask2 := false;
              FOR j IN 0 .. cnt - 1 LOOP
                idx := i + j;
                IF idx = 0 THEN hask1 := true;
                ELSIF closingk2 AND idx = n - 1 THEN hask2 := true;
                ELSE hask1 := true; hask2 := true; END IF;
              END LOOP;
              kb1 := k1; kb2 := k2;
              IF hask1 THEN
                r := geotini._rparam(w, pos, nbits, k1, 5, 24, 0);
                IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
                kb1 := r[1]; pos := r[2]; k1 := kb1;
              END IF;
              IF hask2 THEN
                r := geotini._rparam(w, pos, nbits, k2, 5, 24, -1);
                IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
                kb2 := r[1]; pos := r[2]; k2 := greatest(kb2, 0);
              END IF;
              FOR j IN 0 .. cnt - 1 LOOP
                idx := i + j;
                IF idx = 0 THEN
                  r := geotini._rpair(w, pos, nbits, kb1, kb1, 32);
                  IF r[4] <> 0 THEN code := geotini._errname(r[4]); RETURN; END IF;
                  pos := r[3]; da := geotini._unzig(r[1]); db := geotini._unzig(r[2]);
                  IF md = 3 THEN
                    da1 := da; db1 := db;
                    fr := geotini._orthoframe(da, db, c2); swu := fr[1]; su := fr[2]; swv := fr[3]; sv := fr[4];
                    maxl1 := abs(da) + abs(db); nextv := 1;
                  ELSE
                    ssw := CASE WHEN abs(db) >= abs(da) THEN -1 ELSE 0 END;
                    IF ssw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
                    ss := CASE WHEN dmaj <> 0 THEN geotini._divslope(dmin, dmaj) ELSE 0 END;
                    spm := dmaj; sg := CASE WHEN dmaj <> 0 THEN dmaj >> 31 ELSE 0 END;
                  END IF;
                ELSIF closingk2 AND idx = n - 1 THEN
                  ea := 0; eb := 0;
                  IF kb2 >= 0 THEN
                    r := geotini._rpair(w, pos, nbits, kb2, kb2, 32);
                    IF r[4] <> 0 THEN code := geotini._errname(r[4]); RETURN; END IF;
                    pos := r[3]; ea := geotini._unzig(r[1]); eb := geotini._unzig(r[2]);
                  END IF;
                  IF m = 4 THEN
                    pda := geotini._i32(-da1); pdb := geotini._i32(-db1);
                  ELSE
                    IF nextv = 1 THEN cw := swv; cs2 := sv; ELSE cw := swu; cs2 := su; END IF;
                    IF cw <> 0 THEN pa := cs2 >> 4; pb := 256; ELSE pa := 256; pb := cs2 >> 4; END IF;
                    wb := (c2s * pb + 128) >> 8; den := pa * pa + wb * pb;
                    IF den <= 0 THEN pda := 0; pdb := 0;
                    ELSE
                      num := geotini._i32(lat0 - lat) * pa + geotini._i32(lng0 - lng) * wb;
                      pda := geotini._i32((num * pa) / den); pdb := geotini._i32((num * pb) / den);
                    END IF;
                  END IF;
                  da := geotini._i32(pda + ea); db := geotini._i32(pdb + eb);
                ELSE
                  IF kb2 < 0 THEN
                    r := geotini._rsingle(w, pos, nbits, kb1, 32);
                    IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
                    z1 := r[1]; z2 := 0; pos := r[2];
                  ELSE
                    r := geotini._rpair(w, pos, nbits, kb1, kb2, 32);
                    IF r[4] <> 0 THEN code := geotini._errname(r[4]); RETURN; END IF;
                    z1 := r[1]; z2 := r[2]; pos := r[3];
                  END IF;
                  err := geotini._unzig(z2);
                  IF md = 3 THEN
                    IF nextv = 1 THEN cw := swv; cs2 := sv; ELSE cw := swu; cs2 := su; END IF;
                    dmaj := geotini._unzig(z1);
                    dmin := geotini._i32(geotini._pred(dmaj, cs2) + err);
                    IF cw <> 0 THEN da := dmin; db := dmaj; ELSE da := dmaj; db := dmin; END IF;
                    -- orthoUpdate: which axis was that, and the longest wall.
                    IF nextv = 1 THEN ow := swu; os := su; ELSE ow := swv; os := sv; END IF;
                    IF ow <> 0 THEN oerr := geotini._i32(da - geotini._pred(db, os));
                    ELSE oerr := geotini._i32(db - geotini._pred(da, os)); END IF;
                    wasu := CASE WHEN nextv = 1 THEN NOT (abs(err) <= abs(oerr)) ELSE abs(err) <= abs(oerr) END;
                    nextv := CASE WHEN wasu THEN 1 ELSE 0 END;
                    IF abs(da) < 262144 AND abs(db) < 262144 AND abs(da) + abs(db) > maxl1 THEN
                      maxl1 := abs(da) + abs(db);
                      IF wasu THEN fr := geotini._orthoframe(da, db, c2);
                      ELSE fr := geotini._orthoframe(db, geotini._i32(-(geotini._i32(da << 12) / c2)), c2); END IF;
                      swu := fr[1]; su := fr[2]; swv := fr[3]; sv := fr[4];
                    END IF;
                  ELSE
                    IF md = 5 THEN
                      dmaj := geotini._i32(spm + geotini._unzig(z1));
                    ELSE
                      u := CASE WHEN (z1 & 7) = 7 THEN ~(z1 >> 3) ELSE z1 - (z1 >> 3) END;
                      dmaj := geotini._i32((u # sg) - sg);
                    END IF;
                    dmin := geotini._i32(geotini._pred(dmaj, ss) + err);
                    IF ssw <> 0 THEN da := dmin; db := dmaj; ELSE da := dmaj; db := dmin; END IF;
                    -- slopeUpdate
                    spm := dmaj;
                    IF abs(dmin) > abs(dmaj) THEN
                      ssw := ~ssw; ss := geotini._divslope(dmaj, dmin); spm := dmin;
                    ELSIF err <> 0 AND dmaj <> 0 THEN
                      ds := geotini._divslope(err, dmaj);
                      IF abs(dmaj) < 4 THEN ds := ds >> 1; END IF;
                      ss := geotini._i32(ss + ds);
                    END IF;
                    IF spm <> 0 THEN sg := spm >> 31; END IF;
                  END IF;
                END IF;
                lat := geotini._i32(lat + da); lng := geotini._i32(lng + db);
                bla[j] := lat; blb[j] := lng;
              END LOOP;
            END IF;

            -- The block's extra coordinates (SPEC.md section 11).
            FOR j IN 0 .. nx - 1 LOOP
              r := geotini._rparam(w, pos, nbits, CASE WHEN j = 0 THEN ke0 ELSE ke1 END, 6, 52, -1);
              IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
              ke := r[1]; pos := r[2];
              IF j = 0 THEN ke0 := greatest(ke, 0); ELSE ke1 := greatest(ke, 0); END IF;
              FOR idx IN 0 .. cnt - 1 LOOP
                IF ke < 0 THEN z1 := 0;
                ELSE
                  r := geotini._rsingle(w, pos, nbits, ke, 53);
                  IF r[3] <> 0 THEN code := geotini._errname(r[3]); RETURN; END IF;
                  z1 := r[1]; pos := r[2];
                END IF;
                rv := geotini._unzig(z1);
                IF j = 0 THEN
                  dv := CASE WHEN zpred = 1 THEN ve0 + rv ELSE rv END; ve0 := dv; ex0 := ex0 + dv;
                  IF abs(ex0) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                  be0[idx] := ex0;
                ELSE
                  dv := CASE WHEN mpred = 1 THEN ve1 + rv ELSE rv END; ve1 := dv; ex1 := ex1 + dv;
                  IF abs(ex1) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                  be1[idx] := ex1;
                END IF;
              END LOOP;
            END LOOP;

            -- Write the block's points.
            FOR j IN 0 .. cnt - 1 LOOP
              IF kind = 0 THEN
                pts := pts || ('[' || geotini._jnum(blb[j], f, prec, ef) || ',' || geotini._jnum(bla[j], f, prec, ef)
                  || CASE WHEN nx > 0 THEN ',' || geotini._jnum(be0[j], fz, zp, ef) ELSE '' END
                  || CASE WHEN nx > 1 THEN ',' || geotini._jnum(be1[j], fm, mp, ef) ELSE '' END || ']');
              ELSIF kind = 1 THEN
                row := row + 1;
                ln[row][1] := bla[j]::float8 / f; ln[row][2] := blb[j]::float8 / f;
                IF nx > 0 THEN ln[row][3] := be0[j]::float8 / fz; END IF;
                IF nx > 1 THEN ln[row][4] := be1[j]::float8 / fm; END IF;
              ELSE
                o := o || (CASE WHEN t = 3 THEN geotini._wkbhead(1, nx, 0) ELSE '' END || geotini._xnum(blb[j], f) || geotini._xnum(bla[j], f)
                  || CASE WHEN nx > 0 THEN geotini._xnum(be0[j], fz) ELSE '' END || CASE WHEN nx > 1 THEN geotini._xnum(be1[j], fm) ELSE '' END);
              END IF;
            END LOOP;
            i := i + 16;
          END LOOP;

          -- A closed path repeats its first point.
          IF closed = 1 THEN
            IF kind = 0 THEN
              pts := pts || pts[1];
            ELSIF kind = 1 THEN
              row := row + 1;
              ln[row][1] := p0a::float8 / f; ln[row][2] := p0b::float8 / f;
              IF nx > 0 THEN ln[row][3] := p0e0::float8 / fz; END IF;
              IF nx > 1 THEN ln[row][4] := p0e1::float8 / fm; END IF;
            ELSE
              o := o || (geotini._xnum(p0b, f) || geotini._xnum(p0a, f)
                || CASE WHEN nx > 0 THEN geotini._xnum(p0e0, fz) ELSE '' END || CASE WHEN nx > 1 THEN geotini._xnum(p0e1, fm) ELSE '' END);
            END IF;
          END IF;
          IF kind = 0 THEN o := o || ('[' || array_to_string(pts, ',') || ']'); END IF;
        END LOOP;
        IF kind = 0 AND t IN (2, 5) THEN o := o || ']'::text; END IF;
      END LOOP;
      IF kind = 0 THEN o := o || CASE WHEN t IN (4, 5) THEN ']}' ELSE '}' END; END IF;
    END IF;
    EXIT geometries WHEN kind = 1;
    LOOP
      EXIT geometries WHEN sl = 0;
      gstack[sl] := gstack[sl] - 1;
      IF gstack[sl] > 0 THEN
        IF kind = 0 THEN o := o || ','::text; END IF;
        IF pos + 3 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
        t := geotini._rd(w, pos, 3); pos := pos + 3;
        IF t = 7 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
        EXIT;
      END IF;
      IF kind = 0 THEN o := o || ']}'::text; END IF;
      sl := sl - 1;
    END LOOP;
  END LOOP geometries;

  -- At most 5 bits of zero padding may follow (SPEC.md section 13).
  IF nbits - pos > 5 THEN code := 'TRAILING_DATA'; RETURN; END IF;
  IF nbits > pos AND geotini._rd(w, pos, (nbits - pos)::integer) <> 0 THEN code := 'TRAILING_DATA'; RETURN; END IF;
  IF kind = 1 THEN line := coalesce(ln, '{}'); ELSE txt := array_to_string(o, ''); END IF;
END $$;

-- ---------------------------------------------------------------- input: GeoJSON

-- Finds the first problem in a list of positions (depth 1), rings (2) or
-- polygons (3), in order, and raises its code: the slow path, only taken
-- once the fast checks in geotini._from_json have found something wrong.
-- Returns the dimension when it finds nothing.
CREATE OR REPLACE FUNCTION geotini._gjcheck(c jsonb, depth integer, dims integer) RETURNS integer
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE e jsonb; n integer; k integer;
BEGIN
  FOR e IN SELECT x FROM jsonb_array_elements(c) WITH ORDINALITY t(x, o) ORDER BY o LOOP
    IF jsonb_typeof(e) <> 'array' THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
    IF depth > 1 THEN
      dims := geotini._gjcheck(e, depth - 1, dims);
    ELSE
      n := jsonb_array_length(e);
      IF n < 2 OR n > 4 THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
      IF dims <> 0 AND dims <> n THEN PERFORM geotini._raise('DIMENSION_MISMATCH', false); END IF;
      dims := n;
      FOR k IN 0 .. n - 1 LOOP
        IF jsonb_typeof(e -> k) <> 'number' THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
      END LOOP;
    END IF;
  END LOOP;
  RETURN dims;
END $$;

-- A GeoJSON geometry object as the encoders' program and positions (see
-- geotini._fast). Every position of the geometry, collections included,
-- must have the same number of values.
CREATE OR REPLACE FUNCTION geotini._from_json(j jsonb,
  OUT g integer[], OUT xs float8[], OUT ys float8[], OUT zs float8[], OUT ms float8[], OUT dims integer)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  stk jsonb[] := ARRAY[j]; dep integer[] := ARRAY[0]; sl integer := 1;
  node jsonb; depth integer; t text; c jsonb; mem jsonb; n integer; k integer; i integer; jp jsonpath;
  pn integer; ok boolean; lmin integer; lmax integer; px float8[]; py float8[]; pz float8[]; pm float8[];
  rc integer[]; pc integer[];
BEGIN
  g := '{}'; xs := '{}'; ys := '{}'; zs := '{}'; ms := '{}'; dims := 0;
  WHILE sl > 0 LOOP
    node := stk[sl]; depth := dep[sl]; sl := sl - 1;
    IF jsonb_typeof(node) IS DISTINCT FROM 'object' OR jsonb_typeof(node -> 'type') IS DISTINCT FROM 'string' THEN
      PERFORM geotini._raise('INVALID_GEOJSON', false);
    END IF;
    t := node ->> 'type';
    IF t = 'GeometryCollection' THEN
      IF depth >= 32 THEN PERFORM geotini._raise('TOO_DEEP', false); END IF;
      mem := node -> 'geometries';
      IF jsonb_typeof(mem) IS DISTINCT FROM 'array' THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
      n := jsonb_array_length(mem);
      g := g || ARRAY[6, n];
      FOR k IN REVERSE n - 1 .. 0 LOOP sl := sl + 1; stk[sl] := mem -> k; dep[sl] := depth + 1; END LOOP;
      CONTINUE;
    END IF;
    c := node -> 'coordinates';
    IF jsonb_typeof(c) IS DISTINCT FROM 'array'
       OR t NOT IN ('Point', 'LineString', 'MultiPoint', 'Polygon', 'MultiLineString', 'MultiPolygon') THEN
      PERFORM geotini._raise('INVALID_GEOJSON', false);
    END IF;
    IF t = 'Point' THEN
      n := jsonb_array_length(c);
      IF n = 0 THEN g := g || ARRAY[0, 0]; CONTINUE; END IF;
      IF n < 2 OR n > 4 THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
      IF dims <> 0 AND dims <> n THEN PERFORM geotini._raise('DIMENSION_MISMATCH', false); END IF;
      dims := n;
      FOR k IN 0 .. n - 1 LOOP
        IF jsonb_typeof(c -> k) <> 'number' THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
      END LOOP;
      xs := xs || (c ->> 0)::float8; ys := ys || (c ->> 1)::float8;
      zs := zs || (c ->> 2)::float8; ms := ms || (c ->> 3)::float8;
      g := g || ARRAY[0, 1];
      CONTINUE;
    END IF;

    -- Ring and polygon sizes first: a NULL means one isn't an array.
    IF t IN ('LineString', 'MultiPoint') THEN
      jp := 'strict $[*]';
    ELSIF t IN ('Polygon', 'MultiLineString') THEN
      jp := 'strict $[*][*]';
      SELECT coalesce(array_agg(CASE WHEN jsonb_typeof(r) = 'array' THEN jsonb_array_length(r) END ORDER BY o), '{}')
        INTO rc FROM jsonb_array_elements(c) WITH ORDINALITY u(r, o);
      IF array_position(rc, NULL) IS NOT NULL THEN PERFORM geotini._gjcheck(c, 2, dims); END IF;
    ELSE
      jp := 'strict $[*][*][*]';
      SELECT coalesce(array_agg(CASE WHEN jsonb_typeof(r) = 'array' THEN jsonb_array_length(r) END ORDER BY o), '{}')
        INTO pc FROM jsonb_array_elements(c) WITH ORDINALITY u(r, o);
      IF array_position(pc, NULL) IS NOT NULL THEN PERFORM geotini._gjcheck(c, 3, dims); END IF;
      SELECT coalesce(array_agg(CASE WHEN jsonb_typeof(r) = 'array' THEN jsonb_array_length(r) END ORDER BY o), '{}')
        INTO rc FROM jsonb_path_query(c, 'strict $[*][*]', '{}', true) WITH ORDINALITY u(r, o);
      IF array_position(rc, NULL) IS NOT NULL THEN PERFORM geotini._gjcheck(c, 3, dims); END IF;
    END IF;

    -- Every position in one query.
    SELECT count(*)::integer,
      coalesce(bool_and(jsonb_typeof(p) = 'array' AND jsonb_typeof(p -> 0) = 'number' AND jsonb_typeof(p -> 1) = 'number'
        AND (p -> 2 IS NULL OR jsonb_typeof(p -> 2) = 'number') AND (p -> 3 IS NULL OR jsonb_typeof(p -> 3) = 'number')), true),
      min(CASE WHEN jsonb_typeof(p) = 'array' THEN jsonb_array_length(p) END)::integer,
      max(CASE WHEN jsonb_typeof(p) = 'array' THEN jsonb_array_length(p) END)::integer,
      array_agg(CASE WHEN jsonb_typeof(p -> 0) = 'number' THEN (p ->> 0)::float8 END ORDER BY o),
      array_agg(CASE WHEN jsonb_typeof(p -> 1) = 'number' THEN (p ->> 1)::float8 END ORDER BY o),
      array_agg(CASE WHEN jsonb_typeof(p -> 2) = 'number' THEN (p ->> 2)::float8 END ORDER BY o),
      array_agg(CASE WHEN jsonb_typeof(p -> 3) = 'number' THEN (p ->> 3)::float8 END ORDER BY o)
      INTO pn, ok, lmin, lmax, px, py, pz, pm
      FROM jsonb_path_query(c, jp, '{}', true) WITH ORDINALITY u(p, o);
    IF pn > 0 THEN
      IF NOT ok OR lmin < 2 OR lmax > 4 OR lmin <> lmax OR (dims <> 0 AND lmin <> dims) THEN
        PERFORM geotini._gjcheck(c, CASE WHEN jp = 'strict $[*]' THEN 1 WHEN jp = 'strict $[*][*]' THEN 2 ELSE 3 END, dims);
        PERFORM geotini._raise('INVALID_GEOJSON', false);
      END IF;
      dims := lmin;
      xs := xs || px; ys := ys || py; zs := zs || pz; ms := ms || pm;
    END IF;
    IF t IN ('LineString', 'MultiPoint') THEN
      g := g || ARRAY[CASE WHEN t = 'LineString' THEN 1 ELSE 3 END, pn];
    ELSIF t IN ('Polygon', 'MultiLineString') THEN
      g := g || ARRAY[CASE WHEN t = 'Polygon' THEN 2 ELSE 4 END, coalesce(array_length(rc, 1), 0)] || rc;
    ELSE
      g := g || ARRAY[5, coalesce(array_length(pc, 1), 0)];
      k := 1;
      FOR i IN 1 .. coalesce(array_length(pc, 1), 0) LOOP
        g := g || pc[i] || rc[k:k + pc[i] - 1];
        k := k + pc[i];
      END LOOP;
    END IF;
    IF coalesce(array_length(xs, 1), 0) > 134217719 THEN PERFORM geotini._raise('COUNT_TOO_LARGE', false); END IF;
  END LOOP;
END $$;

-- ---------------------------------------------------------------- input: WKB

-- 8 bytes at o as a double, big- or little-endian. PL/pgSQL can't
-- reinterpret bits, so this rebuilds the value from sign, exponent and
-- mantissa; every step is exact.
CREATE OR REPLACE FUNCTION geotini._f8bits(x bigint) RETURNS float8
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE
  WHEN ((x >> 52) & 2047) = 2047 THEN
    CASE WHEN (x & 4503599627370495) <> 0 THEN 'NaN'::float8 WHEN x < 0 THEN '-Infinity'::float8 ELSE 'Infinity'::float8 END
  WHEN ((x >> 52) & 2047) = 0 THEN
    CASE WHEN x < 0 THEN -1::float8 ELSE 1::float8 END
      * ((x & 4503599627370495)::float8 * power(2::float8, -74::float8)) * power(2::float8, -1000::float8)
  WHEN ((x >> 52) & 2047) - 1075 >= -1000 THEN
    CASE WHEN x < 0 THEN -1::float8 ELSE 1::float8 END
      * ((x & 4503599627370495) + 4503599627370496)::float8 * power(2::float8, (((x >> 52) & 2047) - 1075)::float8)
  ELSE
    CASE WHEN x < 0 THEN -1::float8 ELSE 1::float8 END
      * (((x & 4503599627370495) + 4503599627370496)::float8 * power(2::float8, (((x >> 52) & 2047) - 75)::float8))
      * power(2::float8, -1000::float8)
END $$;

-- The 8 bytes at o as a bigint, big- or little-endian.
CREATE OR REPLACE FUNCTION geotini._u64(b bytea, o integer, le boolean) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN le THEN
    (get_byte(b, o + 7)::bigint << 56) | (get_byte(b, o + 6)::bigint << 48) | (get_byte(b, o + 5)::bigint << 40)
    | (get_byte(b, o + 4)::bigint << 32) | (get_byte(b, o + 3)::bigint << 24) | (get_byte(b, o + 2)::bigint << 16)
    | (get_byte(b, o + 1)::bigint << 8) | get_byte(b, o)::bigint
  ELSE
    (get_byte(b, o)::bigint << 56) | (get_byte(b, o + 1)::bigint << 48) | (get_byte(b, o + 2)::bigint << 40)
    | (get_byte(b, o + 3)::bigint << 32) | (get_byte(b, o + 4)::bigint << 24) | (get_byte(b, o + 5)::bigint << 16)
    | (get_byte(b, o + 6)::bigint << 8) | get_byte(b, o + 7)::bigint
  END $$;

-- The double at o, for single points. PL/pgSQL on purpose: geotini._f8bits
-- uses its argument several times, so PostgreSQL inlines it only when that
-- argument is cheap, like a variable, and not geotini._u64's expression.
CREATE OR REPLACE FUNCTION geotini._f8(b bytea, o integer, le boolean) RETURNS float8
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE x bigint := geotini._u64(b, o, le);
BEGIN
  RETURN geotini._f8bits(x);
END $$;

CREATE OR REPLACE FUNCTION geotini._u32(b bytea, o integer, le boolean) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN le THEN
    (get_byte(b, o + 3)::bigint << 24) | (get_byte(b, o + 2)::bigint << 16) | (get_byte(b, o + 1)::bigint << 8) | get_byte(b, o)::bigint
  ELSE
    (get_byte(b, o)::bigint << 24) | (get_byte(b, o + 1)::bigint << 16) | (get_byte(b, o + 2)::bigint << 8) | get_byte(b, o + 3)::bigint
  END $$;

-- WKB or EWKB, either byte order, as the encoders' program and positions.
-- The SRID is skipped. Codes as the native extension's WKB reader.
CREATE OR REPLACE FUNCTION geotini._from_wkb(b bytea,
  OUT g integer[], OUT xs float8[], OUT ys float8[], OUT zs float8[], OUT ms float8[], OUT dims integer)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  len integer := length(b); pos integer := 0; stack integer[] := '{}'; sl integer := 0;
  le boolean; t bigint; base integer; hz boolean; hm boolean; d integer; n bigint; nr bigint; np bigint;
  i integer; k integer; r integer; pd integer; md integer; v float8[]; kind integer;
  px float8[]; py float8[]; pz float8[]; pm float8[];
BEGIN
  g := '{}'; xs := '{}'; ys := '{}'; zs := '{}'; ms := '{}'; dims := 0;
  LOOP
    -- kind: 0 a geometry, 1 to 3 a member that must be a Point,
    -- LineString or Polygon. The loop below reads members itself; this one
    -- reads a geometry, which may be a collection's member.
    IF pos + 5 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
    IF get_byte(b, pos) > 1 THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
    le := get_byte(b, pos) = 1;
    t := geotini._u32(b, pos + 1, le); pos := pos + 5;
    hz := (t & 2147483648) <> 0; hm := (t & 1073741824) <> 0;
    IF (t & 536870912) <> 0 THEN
      IF pos + 4 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
      pos := pos + 4;
    END IF;
    base := (t & 268435455)::integer;
    CASE base / 1000
      WHEN 0 THEN NULL;
      WHEN 1 THEN hz := true;
      WHEN 2 THEN hm := true;
      WHEN 3 THEN hz := true; hm := true;
      ELSE PERFORM geotini._raise('UNSUPPORTED_GEOMETRY', false);
    END CASE;
    base := base % 1000;
    IF hm AND NOT hz THEN PERFORM geotini._raise('UNSUPPORTED_GEOMETRY', false); END IF;
    d := 2 + hz::integer + hm::integer;
    IF sl > 0 THEN stack[sl] := stack[sl] - 1; END IF;
    IF base = 7 THEN
      IF sl >= 32 THEN PERFORM geotini._raise('TOO_DEEP', false); END IF;
      IF pos + 4 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
      n := geotini._u32(b, pos, le); pos := pos + 4;
      IF n * 9 > len - pos THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
      g := g || ARRAY[6, n::integer];
      IF n > 0 THEN sl := sl + 1; stack[sl] := n; CONTINUE; END IF;
    ELSIF base NOT BETWEEN 1 AND 6 THEN
      -- Curves, surfaces, TINs and triangles have no GeoJSON form.
      PERFORM geotini._raise('UNSUPPORTED_GEOMETRY', false);
    ELSIF base = 1 THEN
      IF pos + 8 * d > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
      v := ARRAY[geotini._f8(b, pos, le), geotini._f8(b, pos + 8, le),
        CASE WHEN d > 2 THEN geotini._f8(b, pos + 16, le) END, CASE WHEN d > 3 THEN geotini._f8(b, pos + 24, le) END];
      pos := pos + 8 * d;
      -- PostGIS writes POINT EMPTY with every value NaN.
      IF v[1] = 'NaN'::float8 AND v[2] = 'NaN'::float8 AND (d < 3 OR v[3] = 'NaN'::float8) AND (d < 4 OR v[4] = 'NaN'::float8) THEN
        g := g || ARRAY[0, 0];
      ELSE
        IF dims <> 0 AND dims <> d THEN PERFORM geotini._raise('DIMENSION_MISMATCH', false); END IF;
        dims := d;
        xs := xs || v[1]; ys := ys || v[2]; zs := zs || v[3]; ms := ms || v[4];
        g := g || ARRAY[0, 1];
      END IF;
    ELSE
      -- Lines, polygons and the multi-geometries. A multi-geometry's
      -- members each have a header of their own, of the right type.
      IF base IN (2, 3) THEN np := 1; ELSE
        IF pos + 4 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
        np := geotini._u32(b, pos, le); pos := pos + 4;
        IF np * (CASE WHEN base = 4 THEN 21 ELSE 9 END) > len - pos THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
      END IF;
      g := g || ARRAY[CASE base WHEN 2 THEN 1 WHEN 3 THEN 2 WHEN 4 THEN 3 WHEN 5 THEN 4 ELSE 5 END];
      IF base IN (4, 5, 6) THEN g := g || np::integer; END IF;
      pd := 0;
      FOR i IN 1 .. np LOOP
        md := d;
        IF base IN (4, 5, 6) THEN
          IF pos + 5 > len OR get_byte(b, pos) > 1 THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          le := get_byte(b, pos) = 1;
          t := geotini._u32(b, pos + 1, le); pos := pos + 5;
          hz := (t & 2147483648) <> 0; hm := (t & 1073741824) <> 0;
          IF (t & 536870912) <> 0 THEN
            IF pos + 4 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
            pos := pos + 4;
          END IF;
          kind := (t & 268435455)::integer;
          CASE kind / 1000
            WHEN 0 THEN NULL;
            WHEN 1 THEN hz := true;
            WHEN 2 THEN hm := true;
            WHEN 3 THEN hz := true; hm := true;
            ELSE PERFORM geotini._raise('UNSUPPORTED_GEOMETRY', false);
          END CASE;
          IF hm AND NOT hz THEN PERFORM geotini._raise('UNSUPPORTED_GEOMETRY', false); END IF;
          IF kind % 1000 <> base - 3 THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          md := 2 + hz::integer + hm::integer;
        END IF;
        IF base = 4 THEN
          IF pd <> 0 AND md <> pd THEN PERFORM geotini._raise('DIMENSION_MISMATCH', false); END IF;
          pd := md;
          IF pos + 8 * md > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          v := ARRAY[geotini._f8(b, pos, le), geotini._f8(b, pos + 8, le),
            CASE WHEN md > 2 THEN geotini._f8(b, pos + 16, le) END, CASE WHEN md > 3 THEN geotini._f8(b, pos + 24, le) END];
          pos := pos + 8 * md;
          IF v[1] = 'NaN'::float8 AND v[2] = 'NaN'::float8 AND (md < 3 OR v[3] = 'NaN'::float8) AND (md < 4 OR v[4] = 'NaN'::float8) THEN
            -- MULTIPOINT(EMPTY, ...) has no GeoJSON form.
            PERFORM geotini._raise('UNSUPPORTED_GEOMETRY', false);
          END IF;
          IF dims <> 0 AND dims <> md THEN PERFORM geotini._raise('DIMENSION_MISMATCH', false); END IF;
          dims := md;
          xs := xs || v[1]; ys := ys || v[2]; zs := zs || v[3]; ms := ms || v[4];
          CONTINUE;
        END IF;
        -- One LineString, or one Polygon's rings.
        IF base IN (3, 6) THEN
          IF pos + 4 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          nr := geotini._u32(b, pos, le); pos := pos + 4;
          IF nr * 4 > len - pos THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          g := g || nr::integer;
        ELSE
          nr := 1;
        END IF;
        FOR r IN 1 .. nr LOOP
          IF pos + 4 > len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          n := geotini._u32(b, pos, le); pos := pos + 4;
          IF n * 8 * md > len - pos THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
          IF n > 0 THEN
            IF dims <> 0 AND dims <> md THEN PERFORM geotini._raise('DIMENSION_MISMATCH', false); END IF;
            dims := md;
          END IF;
          -- One query per sequence. OFFSET 0 keeps the subquery's columns
          -- from being replaced by their expressions, so geotini._f8bits
          -- gets inlined (see geotini._f8).
          IF n > 0 THEN
            SELECT array_agg(geotini._f8bits(v.a) ORDER BY v.j), array_agg(geotini._f8bits(v.c) ORDER BY v.j),
                   array_agg(geotini._f8bits(v.e) ORDER BY v.j), array_agg(geotini._f8bits(v.f) ORDER BY v.j)
              INTO px, py, pz, pm
              FROM (SELECT q.j, geotini._u64(b, pos + q.j * 8 * md, le) AS a, geotini._u64(b, pos + q.j * 8 * md + 8, le) AS c,
                      CASE WHEN md > 2 THEN geotini._u64(b, pos + q.j * 8 * md + 16, le) END AS e,
                      CASE WHEN md > 3 THEN geotini._u64(b, pos + q.j * 8 * md + 24, le) END AS f
                    FROM generate_series(0, (n - 1)::integer) q(j) OFFSET 0) v;
            xs := xs || px; ys := ys || py; zs := zs || pz; ms := ms || pm;
            pos := pos + (8 * md * n)::integer;
          END IF;
          g := g || n::integer;
        END LOOP;
      END LOOP;
    END IF;
    WHILE sl > 0 AND stack[sl] = 0 LOOP sl := sl - 1; END LOOP;
    EXIT WHEN sl = 0;
  END LOOP;
  IF pos <> len THEN PERFORM geotini._raise('INVALID_WKB', false); END IF;
  IF coalesce(array_length(xs, 1), 0) > 134217719 THEN PERFORM geotini._raise('COUNT_TOO_LARGE', false); END IF;
END $$;

-- [lat, lng(, z(, m))] rows as the program of one LineString.
CREATE OR REPLACE FUNCTION geotini._from_rows(a float8[],
  OUT g integer[], OUT xs float8[], OUT ys float8[], OUT zs float8[], OUT ms float8[], OUT dims integer)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE n integer; d integer; i integer; r integer; c integer; k integer;
BEGIN
  xs := '{}'; ys := '{}'; zs := '{}'; ms := '{}'; dims := 0;
  IF array_ndims(a) IS NULL THEN g := ARRAY[1, 0]; RETURN; END IF;
  IF array_ndims(a) <> 2 THEN PERFORM geotini._raise('INVALID_ARRAY', false); END IF;
  n := array_length(a, 1); d := array_length(a, 2);
  IF d < 2 OR d > 4 THEN PERFORM geotini._raise('INVALID_ARRAY', false); END IF;
  r := array_lower(a, 1); c := array_lower(a, 2);
  FOR i IN 0 .. n - 1 LOOP
    FOR k IN 0 .. d - 1 LOOP
      IF a[r + i][c + k] IS NULL THEN PERFORM geotini._raise('INVALID_ARRAY', false); END IF;
    END LOOP;
    ys[i + 1] := a[r + i][c]; xs[i + 1] := a[r + i][c + 1];
    IF d > 2 THEN zs[i + 1] := a[r + i][c + 2]; END IF;
    IF d > 3 THEN ms[i + 1] := a[r + i][c + 3]; END IF;
  END LOOP;
  IF n > 134217719 THEN PERFORM geotini._raise('COUNT_TOO_LARGE', false); END IF;
  g := ARRAY[1, n]; dims := d;
END $$;

-- ---------------------------------------------------------------- the SQL API

-- The options of every encoder, checked in the same order as the native
-- extension: precision, favor, then the Z and M precisions. Returns favor
-- as 0 (default), 1 ('speed') or 2 ('size').
CREATE OR REPLACE FUNCTION geotini._options(p integer, zp integer, mp integer, favor text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE fv integer;
BEGIN
  IF p NOT BETWEEN 0 AND 15 THEN PERFORM geotini._raise('INVALID_PRECISION', false); END IF;
  fv := CASE favor WHEN 'default' THEN 0 WHEN 'speed' THEN 1 WHEN 'size' THEN 2 END;
  IF fv IS NULL THEN PERFORM geotini._raise('INVALID_OPTION', false); END IF;
  IF zp NOT BETWEEN -1 AND 15 OR mp NOT BETWEEN -1 AND 15 THEN PERFORM geotini._raise('INVALID_PRECISION', false); END IF;
  RETURN fv;
END $$;

CREATE OR REPLACE FUNCTION geotini.geotini_version() RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini._version() || ' plpgsql' $$;
COMMENT ON FUNCTION geotini.geotini_version() IS 'The geotini version and which implementation is installed: plpgsql or native.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode(geojson jsonb, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum boolean DEFAULT false, favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE fv integer := geotini._options($2, $3, $4, $6); r record;
BEGIN
  r := geotini._from_json($1);
  RETURN geotini._encode(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2, $3, $4, $5, fv, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode(jsonb, integer, integer, integer, boolean, text) IS
  'Encodes a GeoJSON geometry. z_precision and m_precision of -1 mean the main precision; favor is default, size or speed.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode(geojson text, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum boolean DEFAULT false, favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE fv integer := geotini._options($2, $3, $4, $6); r record;
BEGIN
  -- Text that isn't JSON: the code the native extension gives, where
  -- PostgreSQL can tell without an exception block (16 and later).
  IF current_setting('server_version_num')::integer >= 160000 THEN
    IF NOT pg_input_is_valid($1, 'jsonb') THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
  END IF;
  r := geotini._from_json($1::jsonb);
  RETURN geotini._encode(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2, $3, $4, $5, fv, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode(text, integer, integer, integer, boolean, text) IS
  'Encodes GeoJSON given as text.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_wkb(wkb bytea, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum boolean DEFAULT false, favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE fv integer := geotini._options($2, $3, $4, $6); r record;
BEGIN
  r := geotini._from_wkb($1);
  RETURN geotini._encode(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2, $3, $4, $5, fv, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_wkb(bytea, integer, integer, integer, boolean, text) IS
  'Encodes WKB or EWKB, in either byte order. The SRID is dropped.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_line(points float8[], "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum boolean DEFAULT false, favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE fv integer := geotini._options($2, $3, $4, $6); r record;
BEGIN
  r := geotini._from_rows($1);
  RETURN geotini._encode(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2, $3, $4, $5, fv, true);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_line(float8[], integer, integer, integer, boolean, text) IS
  'Encodes [lat, lng(, z(, m))] rows, in polyline order, as a LineString.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode(s text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode($1, 0, 0);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.txt::jsonb;
END $$;
COMMENT ON FUNCTION geotini.geotini_decode(text) IS 'Decodes a string to a GeoJSON geometry.';

CREATE OR REPLACE FUNCTION geotini.geotini_try_decode(s text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode($1, 0, 0);
BEGIN
  RETURN r.txt::jsonb;
END $$;
COMMENT ON FUNCTION geotini.geotini_try_decode(text) IS 'Like geotini_decode, but NULL for a string that isn''t valid.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_line(s text) RETURNS float8[]
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode($1, 1, 0);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.line;
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_line(text) IS 'Decodes a LineString to [lat, lng(, z(, m))] rows.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_wkb(s text, srid integer DEFAULT 0) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode($1, 2, $2);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN decode(r.txt, 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_wkb(text, integer) IS
  'Decodes a string to big-endian EWKB, with the SRID when it''s above 0.';

COMMIT;
