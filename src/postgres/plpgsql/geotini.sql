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
-- The format is SPEC.md in https://github.com/duoquote/geotini. There is
-- one encoder here, the canonical encoder of SPEC.md section 16.4, so every
-- favor setting writes the canonical string: the same bytes as the
-- JavaScript package's favor 'size'. The decoder follows
-- src/js/src/reference.js. Every conformance vector in vectors/ passes;
-- src/postgres/README.md says how that's checked. The binary form of
-- SPEC.md section 23 goes through the same encoder and decoder: only the
-- unit, the check and the padding differ, and the functions for it end in
-- _bytes.
--
-- How this file is written, for speed:
-- * Small helpers like geotini._i32 are SQL functions with a single
--   expression. PostgreSQL inlines them into the PL/pgSQL expression that
--   calls them, so they cost nothing at run time. They are not STRICT, on
--   purpose: a STRICT SQL function can't always be inlined.
-- * Everything is bigint, and geotini._i32 wraps to 32 bits exactly where
--   SPEC.md section 1 says an operation wraps. PostgreSQL integers raise on
--   overflow instead of wrapping, so every wrap is explicit. Nothing in the
--   format needs more than 64 bits: wide values are below 2^53, and the
--   canonical encoder's costs are bigint sums.
-- * Quantization is a float8 multiplication and an exact rounding half
--   away from zero (geotini._round), never round(double precision), which
--   rounds half to even.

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

-- Before format 1 was frozen, the encoders took checksum as a boolean and
-- the decoders no options. CREATE OR REPLACE can't change a function's
-- arguments, so those versions are dropped here, PostGIS overloads
-- included, or a call would match both. The old internal functions go too.
-- The schema is found through geotini._version(), so that a copy of this
-- file with the schema renamed (test/differential.sh) leaves this one be.
DO $upgrade$
DECLARE f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
      WHERE p.pronamespace = (SELECT pronamespace FROM pg_proc WHERE oid = to_regprocedure('geotini._version()'))
      AND ((p.proname IN ('geotini_encode', 'geotini_encode_wkb', 'geotini_encode_line') AND p.pronargs = 6
            AND p.proargtypes[4] = 'boolean'::regtype)
        OR (p.proname IN ('geotini_decode', 'geotini_try_decode', 'geotini_decode_line') AND p.pronargs = 1)
        OR (p.proname IN ('geotini_decode_wkb', 'geotini_decode_geometry') AND p.pronargs = 2)
        -- before binary values
        OR (p.proname IN ('_canon', '_canon_q') AND p.pronargs = 10)
        OR p.proname IN ('_qc', '_pcost', '_choose', '_quick', '_paired', '_paired1', '_slope', '_slopehope',
          '_orthohope', '_ortho', '_orthoblock', '_slopefirst', '_pick', '_blocks', '_fast', '_short', '_stream',
          '_sres', '_splan', '_slow', '_block', '_bestk', '_errname', '_options', '_decode', '_encode', '_addsum', '_param'))
  LOOP
    EXECUTE 'DROP FUNCTION ' || f;
  END LOOP;
END
$upgrade$;

-- ---------------------------------------------------------------- constants and inline helpers

CREATE OR REPLACE FUNCTION geotini._version() RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT '0.1.0'::text $$;

CREATE OR REPLACE FUNCTION geotini._alpha() RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'::text $$;

-- Wraps x to a signed 32-bit integer: i32 of SPEC.md section 1.
CREATE OR REPLACE FUNCTION geotini._i32(x bigint) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ((x + 2147483648) & 4294967295) - 2147483648 $$;

-- Zigzag of a signed value: 0, -1, 1, -2 to 0, 1, 2, 3. For a 32-bit value
-- this is zig32 of SPEC.md section 1.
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

-- rbits of SPEC.md section 16.4: the bits of a Rice-T6 value z with
-- parameter k.
CREATE OR REPLACE FUNCTION geotini._rb(z bigint, k integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN (z >> k) < 6 THEN (z >> k) + 1 + k ELSE 2 * geotini._bl((z >> k) - 2) + 3 + k END $$;

-- pbits of SPEC.md section 16.4: the bits of a Rice parameter k written
-- after prev, the short form or `far` bits for the long one.
CREATE OR REPLACE FUNCTION geotini._pb(k integer, prev integer, far integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN geotini._zig(k - prev) < 8 THEN geotini._zig(k - prev) + 1 ELSE far END $$;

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

-- c2 of SPEC.md section 9.4: 4096 for a path that starts off the globe
-- (planar), else u = floor(|lat0| * 256 / (90 * 10^p)), computed exactly,
-- and the interpolated 4096 * cos^2.
CREATE OR REPLACE FUNCTION geotini._cos2(lat0 bigint, p integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN abs(lat0) > 90 * geotini._pow(p) THEN 4096::bigint
  WHEN abs(lat0) * 256 / (90 * geotini._pow(p)) >= 256 THEN 16::bigint
  ELSE (geotini._cos2tab((abs(lat0) * 256 / (90 * geotini._pow(p))) >> 4) * (16 - ((abs(lat0) * 256 / (90 * geotini._pow(p))) & 15))
      + geotini._cos2tab(((abs(lat0) * 256 / (90 * geotini._pow(p))) >> 4) + 1) * ((abs(lat0) * 256 / (90 * geotini._pow(p))) & 15) + 8) >> 4 END $$;

-- Where the short codes of the first position start (SPEC.md section 7):
-- offA and offB, whole degrees in units, for precisions 0 to 7.
CREATE OR REPLACE FUNCTION geotini._offa(p integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:7]={10,-29,65,15,-23,65,15,-19}'::bigint[])[p] * geotini._pow(p) $$;

CREATE OR REPLACE FUNCTION geotini._offb(p integer) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:7]={10,5,125,10,10,140,30,10}'::bigint[])[p] * geotini._pow(p) $$;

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

-- quant of SPEC.md section 17 when the result is a coordinate the format
-- takes, else NULL: x * 10^p as one double multiplication, rounded half
-- away from zero. -0 becomes 0 in the cast. The first test keeps the
-- product finite (PostgreSQL raises where it would overflow) and is false
-- for NaN, the infinities and NULL.
CREATE OR REPLACE FUNCTION geotini._q(x float8, sc float8) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT CASE WHEN NOT coalesce(abs(x) < 1e290, false) THEN NULL::bigint
  WHEN abs(geotini._round(x * sc)) <= 1125899906842624 THEN geotini._round(x * sc)::bigint END $$;

-- ---------------------------------------------------------------- errors

CREATE OR REPLACE FUNCTION geotini._describe(code text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT CASE code
  WHEN 'TRUNCATED' THEN 'the string or value ends too early'
  WHEN 'BAD_CHARACTER' THEN 'a character outside base64url'
  WHEN 'UNSUPPORTED_VERSION' THEN 'a later version of the format'
  WHEN 'BAD_HEADER' THEN 'an invalid header'
  WHEN 'NON_CANONICAL' THEN 'a second spelling of something that has one'
  WHEN 'CHECKSUM' THEN 'the check doesn''t match, or a required check is missing'
  WHEN 'COUNT_TOO_LARGE' THEN 'a count larger than the format can hold'
  WHEN 'OUT_OF_RANGE' THEN 'a value out of range'
  WHEN 'EMPTY_CLOSED_PATH' THEN 'a closed path with no points'
  WHEN 'TOO_DEEP' THEN 'collections nested more than 32 deep'
  WHEN 'TRAILING_DATA' THEN 'data after the geometry'
  WHEN 'WRONG_TYPE' THEN 'not a LineString'
  WHEN 'LIMIT_EXCEEDED' THEN 'longer, or holding more, than max_length or max_positions allow'
  WHEN 'INVALID_PRECISION' THEN 'precision must be 0 to 15, or -1 for the main precision'
  WHEN 'INVALID_COORDINATE' THEN 'a coordinate that isn''t a finite number'
  WHEN 'COORDINATE_TOO_LARGE' THEN 'a coordinate past 2^50 after rounding'
  WHEN 'DIMENSION_MISMATCH' THEN 'positions with different numbers of values'
  WHEN 'INVALID_OPTION' THEN 'checksum must be ''none'', ''short'' or ''full'', favor ''default'', ''size'' or ''speed'', and a limit -1 or more'
  WHEN 'INVALID_GEOJSON' THEN 'not a GeoJSON geometry object'
  WHEN 'INVALID_WKB' THEN 'not valid WKB'
  WHEN 'UNSUPPORTED_GEOMETRY' THEN 'a geometry GeoJSON can''t hold: curves, surfaces, XYM, or an empty point in a MultiPoint'
  WHEN 'INVALID_ARRAY' THEN 'points must be a two-dimensional float8 array of [lat, lng], 2 to 4 values each, without NULLs'
  WHEN 'NOT_A_BLOB' THEN 'a binary value must be bytea, or text in bytea''s hex form: other text is a geotini string, for the functions without _bytes'
  ELSE '' END $$;

-- Raises 'geotini: CODE' with the code alone in DETAIL. Refused strings get
-- SQLSTATE 22P02 (invalid_text_representation); input an encoder can't take
-- and options that aren't one of their values get 22023
-- (invalid_parameter_value).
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

-- CRC-32C (Castagnoli) of the first n bytes of b.
CREATE OR REPLACE FUNCTION geotini._crcb(b bytea, n integer) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  crc bigint := 4294967295;
  i integer;
BEGIN
  FOR i IN 0 .. n - 1 LOOP
    crc := geotini._crctab(((crc # get_byte(b, i)) & 255)::integer) # (crc >> 8);
  END LOOP;
  RETURN crc # 4294967295;
END $$;

-- CRC-32C of the ASCII bytes of s.
CREATE OR REPLACE FUNCTION geotini._crc32c(s text) RETURNS bigint
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT geotini._crcb(convert_to(s, 'SQL_ASCII'), length(s)) $$;

-- s with its check appended (SPEC.md section 12): kind 2 is the full
-- check, 6 characters of the CRC's 32 bits and 4 zero bits; kind 1 the
-- short one, 2 characters of its 12 most significant bits.
CREATE OR REPLACE FUNCTION geotini._addsum(s text, kind integer) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT s || CASE WHEN kind = 2 THEN geotini._b64(geotini._bits(geotini._crc32c(s), 32) || B'0000')
  ELSE geotini._b64(geotini._bits(geotini._crc32c(s) >> 20, 12)) END $$;

-- ---------------------------------------------------------------- binary values (SPEC.md section 23)

-- A binary value is built as hex text, two digits a byte, and turned into
-- bytea once, with decode(.., 'hex'), by the function that returns it.

-- Bits as hex: 8 bits a byte, the last one padded with zero bits.
CREATE OR REPLACE FUNCTION geotini._hex(b varbit) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  n integer := length(b);
  parts text[] := '{}';
  i integer := 1;
BEGIN
  IF n % 48 <> 0 THEN
    b := b || repeat('0', 48 - n % 48)::varbit;
  END IF;
  WHILE i <= n LOOP
    parts := parts || lpad(to_hex(substring(b from i for 48)::bit(48)::bigint), 12, '0');
    i := i + 48;
  END LOOP;
  RETURN left(array_to_string(parts, ''), (n + 7) / 8 * 2);
END $$;

-- A value's hex h with its check appended (SPEC.md section 23.2), the
-- CRC-32C of its bytes: kind 2 all 32 bits in 4 bytes, kind 1 the 16 most
-- significant in 2, most significant byte first.
CREATE OR REPLACE FUNCTION geotini._addsumb(h text, kind integer) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
SELECT h || CASE WHEN kind = 2 THEN lpad(to_hex(c), 8, '0') ELSE lpad(to_hex(c >> 16), 4, '0') END
FROM (SELECT geotini._crcb(decode(h, 'hex'), length(h) / 2) AS c) s $$;

-- ---------------------------------------------------------------- encoder: fields

-- A Rice parameter k after the previous one pk (SPEC.md section 8.1). The
-- long form writes -1 and -2 as kMax + 1 and kMax + 2; kMax is 24 for a
-- width of 5 and 52 for a width of 6.
CREATE OR REPLACE FUNCTION geotini._param(k integer, pk integer, width integer) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT CASE WHEN geotini._zig(k - pk) < 8 THEN geotini._bits(1, (geotini._zig(k - pk) + 1)::integer)
  ELSE geotini._bits(CASE WHEN k < 0 THEN CASE WHEN width = 6 THEN 52 ELSE 24 END - k ELSE k END, 8 + width) END $$;

-- A count (SPEC.md section 5): Exp-Golomb of order 3.
CREATE OR REPLACE FUNCTION geotini._count(n bigint) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT geotini._bits(n + 8, 2 * geotini._bl(n + 8) - 4) $$;

-- The mode's prefix code (SPEC.md section 9).
CREATE OR REPLACE FUNCTION geotini._mode(m integer) RETURNS varbit
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS
$$ SELECT ('[0:5]={00,01,10,110,1110,1111}'::varbit[])[m] $$;

-- The header (SPEC.md section 3). o holds the six option bits: wide 32,
-- openRings 16, hasZ 8, hasM 4, and the check, 1 short or 2 full.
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
      nn := 180 * f + 1; u := lat + geotini._offa(p);
    ELSE
      nn := 360 * f + 1; u := lng + geotini._offb(p);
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
-- the extra parts. Values below 2^53.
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

-- ---------------------------------------------------------------- encoder: the canonical encoder (SPEC.md 16.4)

-- The canonical parameter of a block of n values v[0 .. n - 1] after pk:
-- the cheapest, and the smallest of the cheapest. kind 0 is a paired block
-- (every z1, then every z2), which can be -2 (all zero) or -1 (sparse);
-- kind 1 is k1 of a split block; kind 2 is k2 or an extra coordinate, which
-- can be -1 (all zero). Returns bits * 64 + (k + 2).
--
-- As in src/js/src/geotini.js, not every k is costed. A value of bit
-- length L takes at least k + 1 bits at k, and at least 2L - k - 1, so with
-- s the sum of the bit lengths a block takes more than n(k + 1) and more
-- than 2s - n(k + 1). Once a parameter near s / n is costed, those bounds
-- rule out most of the others, and the result is the same as costing all.
CREATE OR REPLACE FUNCTION geotini._bestk(v bigint[], n integer, pk integer, kmax integer, far integer, kind integer)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  best bigint := 9223372036854775807; bk integer := 0; c bigint; s bigint := 0; i integer; k integer;
  cnt integer; a bigint; b bigint; kg integer; cg bigint; low bigint;
BEGIN
  FOR i IN 0 .. n - 1 LOOP s := s + geotini._bl(v[i]); END LOOP;
  IF s = 0 THEN
    IF kind <> 1 THEN
      bk := CASE WHEN kind = 0 THEN -2 ELSE -1 END; best := geotini._pb(bk, pk, far);
    END IF;
  ELSIF kind = 0 THEN
    -- Sparse: a mask bit per point, then the points that aren't (0, 0).
    cnt := n >> 1; c := geotini._pb(-1, pk, far) + cnt;
    FOR i IN 0 .. cnt - 1 LOOP
      a := v[i]; b := v[cnt + i];
      IF a <> 0 OR b <> 0 THEN
        c := c + geotini._rb(a, 0) + geotini._rb(CASE WHEN a = 0 THEN b - 1 ELSE b END, 0);
      END IF;
    END LOOP;
    best := c; bk := -1;
  END IF;
  kg := least(s / n, kmax);
  cg := geotini._pb(kg, pk, far);
  FOR i IN 0 .. n - 1 LOOP cg := cg + geotini._rb(v[i], kg); END LOOP;
  -- kg or a parameter below it takes this over: from here on nothing is
  -- accepted unless it costs less than best.
  IF cg < best THEN best := cg + 1; END IF;
  FOR k IN 0 .. kmax LOOP
    low := n * (k + 1);
    EXIT WHEN low + 1 >= best;
    CONTINUE WHEN 2 * s - low + 1 >= best;
    IF k = kg THEN
      c := cg;
    ELSE
      c := geotini._pb(k, pk, far);
      FOR i IN 0 .. n - 1 LOOP
        c := c + geotini._rb(v[i], k);
        EXIT WHEN c >= best;
      END LOOP;
    END IF;
    IF c < best THEN best := c; bk := k; END IF;
  END LOOP;
  RETURN best * 64 + bk + 2;
END $$;

-- setFrame of SPEC.md section 9.4: the U and V axes of mode 3 from a wall
-- (ua, ub). Returns {swU, sU, swV, sV}.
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

-- The values mode md writes for the m - 1 steps of the path whose points
-- are qa[at ..] and qb[at ..] (SPEC.md sections 9 and 16.4), z1 and z2 of
-- step 1, then of step 2 and so on, from index 0. NULL when the mode can't
-- write the path: a value of 2^53 or more in a paired mode of a wide
-- string, or a step outside 32 bits in a split mode of one.
CREATE OR REPLACE FUNCTION geotini._resid(qa bigint[], qb bigint[], at integer, m integer, closed integer, p integer,
  md integer, wide boolean)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  r bigint[] := array_fill(0::bigint, ARRAY[2 * (m - 1)], ARRAY[0]);
  i integer; o integer; da bigint; db bigint; ra bigint; rb bigint; va bigint := 0; vb bigint := 0;
  sw bigint := -1; s bigint := 0; sg bigint := 0; spm bigint := 0; dmaj bigint; dmin bigint; ev bigint; u bigint; ds bigint;
  lat0 bigint := qa[at]; lng0 bigint := qb[at]; c2 bigint; c2s bigint; closing boolean := false;
  swu bigint := 0; su bigint := 0; swv bigint := 0; sv bigint := 0; maxl1 bigint := 0; nextv integer := 1;
  da1 bigint := 0; db1 bigint := 0; fr bigint[]; cw bigint; cs bigint; xa bigint; xb bigint; wb bigint; den bigint;
  num bigint; pda bigint; pdb bigint; ow bigint; os bigint; oerr bigint; st boolean; wasu boolean;
BEGIN
  IF md IN (0, 1, 4) THEN
    FOR i IN 1 .. m - 1 LOOP
      da := qa[at + i] - qa[at + i - 1]; db := qb[at + i] - qb[at + i - 1];
      IF wide THEN
        IF md = 0 THEN ra := da; rb := db; ELSE ra := da - va; rb := db - vb; END IF;
        IF md = 1 THEN va := da; vb := db;
        ELSIF md = 4 THEN
          IF i = 1 THEN va := da; vb := db; ELSE va := (va + da) >> 1; vb := (vb + db) >> 1; END IF;
        END IF;
        ra := geotini._zig(ra); rb := geotini._zig(rb);
        IF ra >= 9007199254740992 OR rb >= 9007199254740992 THEN RETURN NULL; END IF;
      ELSE
        da := geotini._i32(da); db := geotini._i32(db);
        IF md = 0 THEN ra := da; rb := db; ELSE ra := geotini._i32(da - va); rb := geotini._i32(db - vb); END IF;
        IF md = 1 THEN va := da; vb := db;
        ELSIF md = 4 THEN
          IF i = 1 THEN va := da; vb := db; ELSE va := geotini._i32(va + da) >> 1; vb := geotini._i32(vb + db) >> 1; END IF;
        END IF;
        ra := geotini._zig(ra); rb := geotini._zig(rb);
      END IF;
      o := 2 * (i - 1); r[o] := ra; r[o + 1] := rb;
    END LOOP;
    RETURN r;
  END IF;
  IF md = 3 THEN c2 := geotini._cos2(lat0, p); c2s := c2 >> 4; closing := closed = 1 AND m >= 4; END IF;
  FOR i IN 1 .. m - 1 LOOP
    da := qa[at + i] - qa[at + i - 1]; db := qb[at + i] - qb[at + i - 1];
    IF wide AND (da < -2147483648 OR da > 2147483647 OR db < -2147483648 OR db > 2147483647) THEN RETURN NULL; END IF;
    da := geotini._i32(da); db := geotini._i32(db);
    o := 2 * (i - 1);
    IF i = 1 THEN
      r[0] := geotini._zig(da); r[1] := geotini._zig(db);
      IF md = 3 THEN
        da1 := da; db1 := db;
        fr := geotini._orthoframe(da, db, c2); swu := fr[1]; su := fr[2]; swv := fr[3]; sv := fr[4];
        maxl1 := abs(da) + abs(db); nextv := 1;
      ELSE
        sw := CASE WHEN abs(db) >= abs(da) THEN -1 ELSE 0 END;
        IF sw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
        s := geotini._divslope(dmin, dmaj); spm := dmaj;
        sg := CASE WHEN dmaj <> 0 THEN dmaj >> 31 ELSE 0 END;
      END IF;
    ELSIF md <> 3 THEN
      -- Modes 2 and 5 (SPEC.md section 9.3).
      IF sw <> 0 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
      ev := geotini._i32(dmin - geotini._pred(dmaj, s));
      IF md = 5 THEN
        r[o] := geotini._zig(geotini._i32(dmaj - spm));
      ELSE
        -- fold7: a step back of more than 2^29 is the large step forward
        -- that wraps to it.
        u := geotini._i32((dmaj # sg) - sg);
        IF u < -536870912 THEN u := u + 4294967296; END IF;
        r[o] := CASE WHEN u < 0 THEN (-u - 1) * 8 + 7 ELSE u + u / 7 END;
      END IF;
      r[o + 1] := geotini._zig(ev);
      spm := dmaj;
      IF abs(dmin) > abs(dmaj) THEN
        sw := ~sw; s := geotini._divslope(dmaj, dmin); spm := dmin;
      ELSIF ev <> 0 AND dmaj <> 0 THEN
        ds := geotini._divslope(ev, dmaj);
        IF abs(dmaj) < 4 THEN ds := ds >> 1; END IF;
        s := geotini._i32(s + ds);
      END IF;
      IF spm <> 0 THEN sg := spm >> 31; END IF;
    ELSIF closing AND i = m - 1 THEN
      -- The closing corner of mode 3: what's left to the first point.
      IF m = 4 THEN
        pda := geotini._i32(-da1); pdb := geotini._i32(-db1);
      ELSE
        IF nextv = 1 THEN cw := swv; cs := sv; ELSE cw := swu; cs := su; END IF;
        IF cw = 1 THEN xa := cs >> 4; xb := 256; ELSE xa := 256; xb := cs >> 4; END IF;
        wb := (c2s * xb + 128) >> 8; den := xa * xa + wb * xb;
        IF den <= 0 THEN
          pda := 0; pdb := 0;
        ELSE
          num := geotini._i32(lat0 - qa[at + i - 1]) * xa + geotini._i32(lng0 - qb[at + i - 1]) * wb;
          pda := geotini._i32((num * xa) / den); pdb := geotini._i32((num * xb) / den);
        END IF;
      END IF;
      r[o] := geotini._zig(geotini._i32(da - pda)); r[o + 1] := geotini._zig(geotini._i32(db - pdb));
    ELSE
      -- Mode 3, any other step (SPEC.md section 9.4).
      IF nextv = 1 THEN cw := swv; cs := sv; ELSE cw := swu; cs := su; END IF;
      IF cw = 1 THEN dmaj := db; dmin := da; ELSE dmaj := da; dmin := db; END IF;
      ev := geotini._i32(dmin - geotini._pred(dmaj, cs));
      r[o] := geotini._zig(dmaj); r[o + 1] := geotini._zig(ev);
      IF nextv = 1 THEN ow := swu; os := su; ELSE ow := swv; os := sv; END IF;
      IF ow = 1 THEN oerr := geotini._i32(da - geotini._pred(db, os));
      ELSE oerr := geotini._i32(db - geotini._pred(da, os)); END IF;
      st := abs(ev) <= abs(oerr);
      wasu := CASE WHEN nextv = 1 THEN NOT st ELSE st END;
      nextv := CASE WHEN wasu THEN 1 ELSE 0 END;
      IF abs(da) < 262144 AND abs(db) < 262144 AND abs(da) + abs(db) > maxl1 THEN
        maxl1 := abs(da) + abs(db);
        IF wasu THEN fr := geotini._orthoframe(da, db, c2);
        ELSE fr := geotini._orthoframe(db, geotini._i32(-(geotini._i32(da << 12) / c2)), c2); END IF;
        swu := fr[1]; su := fr[2]; swv := fr[3]; sv := fr[4];
      END IF;
    END IF;
  END LOOP;
  RETURN r;
END $$;

-- The mode of the geometry whose paths are first .. last - 1 (SPEC.md
-- section 16.4): the cheapest of the modes that can write every path, and
-- the lowest-numbered of those, starting from the carried ck1 and ck2. 0
-- when no path has a step. ks holds the Rice parameters the mode's blocks
-- take, in order, for the writer: one per block in a paired mode, two
-- (k1, k2, -9 when the block doesn't read it) in a split mode. A mode
-- stops being costed once it costs as much as the best before it, which
-- can't change the choice.
CREATE OR REPLACE FUNCTION geotini._pickmode(qa bigint[], qb bigint[], ps integer[], pm integer[], pc integer[],
  first integer, last integer, p integer, wide boolean, kmax integer, far integer, ck1 integer, ck2 integer,
  OUT md integer, OUT ks integer[])
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  best bigint := 9223372036854775807; cost bigint; c1 integer; c2 integer; t integer; r bigint[];
  n integer; i integer; j integer; cnt integer; split boolean; closing boolean; x bigint; k integer;
  kk1 integer; kk2 integer; n1 integer; n2 integer; nk integer; cur integer[]; mo integer; dead boolean; steps boolean := false;
  bv bigint[] := array_fill(0::bigint, ARRAY[34], ARRAY[0]); bw bigint[] := array_fill(0::bigint, ARRAY[34], ARRAY[0]);
BEGIN
  md := 0; ks := '{}';
  FOR t IN first .. last - 1 LOOP
    IF pm[t] > 1 THEN steps := true; EXIT; END IF;
  END LOOP;
  IF NOT steps THEN RETURN; END IF;
  FOR mo IN 0 .. 5 LOOP
    cost := ('[0:5]={2,2,2,3,4,4}'::integer[])[mo];
    c1 := ck1; c2 := ck2; cur := '{}'; nk := 1; dead := false; split := mo IN (2, 3, 5);
    <<paths>>
    FOR t IN first .. last - 1 LOOP
      CONTINUE WHEN pm[t] <= 1;
      r := geotini._resid(qa, qb, ps[t], pm[t], pc[t], p, mo, wide);
      IF r IS NULL THEN dead := true; EXIT; END IF;
      n := pm[t] - 1; closing := mo = 3 AND pc[t] = 1 AND pm[t] >= 4;
      i := 0;
      WHILE i < n LOOP
        cnt := least(16, n - i);
        IF NOT split THEN
          FOR j IN 0 .. cnt - 1 LOOP bv[j] := r[2 * (i + j)]; bv[cnt + j] := r[2 * (i + j) + 1]; END LOOP;
          x := geotini._bestk(bv, 2 * cnt, c1, kmax, far, 0);
          k := (x & 63) - 2; cost := cost + (x >> 6); c1 := greatest(k, 0);
          cur[nk] := k; nk := nk + 1;
        ELSE
          -- k1 codes step 1's pair and the z1 of the other steps; k2 the z2
          -- of the other steps and the closing corner's pair (SPEC.md 8.3).
          n1 := 0; n2 := 0;
          FOR j IN i .. i + cnt - 1 LOOP
            IF j = 0 THEN bv[n1] := r[0]; bv[n1 + 1] := r[1]; n1 := n1 + 2;
            ELSIF closing AND j = n - 1 THEN bw[n2] := r[2 * j]; bw[n2 + 1] := r[2 * j + 1]; n2 := n2 + 2;
            ELSE bv[n1] := r[2 * j]; n1 := n1 + 1; bw[n2] := r[2 * j + 1]; n2 := n2 + 1; END IF;
          END LOOP;
          kk1 := -9; kk2 := -9;
          IF n1 > 0 THEN
            x := geotini._bestk(bv, n1, c1, 24, 13, 1); kk1 := (x & 63) - 2; cost := cost + (x >> 6); c1 := kk1;
          END IF;
          IF n2 > 0 THEN
            x := geotini._bestk(bw, n2, c2, 24, 13, 2); kk2 := (x & 63) - 2; cost := cost + (x >> 6); c2 := greatest(kk2, 0);
          END IF;
          cur[nk] := kk1; cur[nk + 1] := kk2; nk := nk + 2;
        END IF;
        IF cost >= best THEN dead := true; EXIT paths; END IF;
        i := i + 16;
      END LOOP;
    END LOOP;
    IF NOT dead AND cost < best THEN best := cost; md := mo; ks := cur; END IF;
  END LOOP;
END $$;

-- One position (SPEC.md section 7): the first one of the string, or a
-- jump from (lat, lng), the last one written; then its extra coordinates
-- e1 and e2, as steps from the last ones, xv1 and xv2.
CREATE OR REPLACE FUNCTION geotini._putpos(started boolean, lat bigint, lng bigint, a bigint, b bigint, wide boolean,
  p integer, nx integer, xv1 bigint, xv2 bigint, e1 bigint, e2 bigint)
RETURNS varbit LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE buf varbit; za bigint; zb bigint; l integer;
BEGIN
  IF NOT started THEN
    IF wide THEN
      za := geotini._zig(a); zb := geotini._zig(b);
      buf := geotini._bits(geotini._bl(za), 6) || geotini._bits(za, geotini._bl(za))
        || geotini._bits(geotini._bl(zb), 6) || geotini._bits(zb, geotini._bl(zb));
    ELSE
      buf := geotini._anchor(a, b, p);
    END IF;
  ELSE
    IF wide THEN za := geotini._zig(a - lat); zb := geotini._zig(b - lng);
    ELSE za := geotini._zig(geotini._i32(a - lat)); zb := geotini._zig(geotini._i32(b - lng)); END IF;
    l := greatest(geotini._bl(za), geotini._bl(zb));
    IF l = 0 THEN buf := B'0';
    ELSE
      buf := B'1' || geotini._bits(l - 1, CASE WHEN wide THEN 6 ELSE 5 END) || geotini._bits(za, l) || geotini._bits(zb, l);
    END IF;
  END IF;
  IF nx > 0 THEN
    za := geotini._zig(e1 - xv1); buf := buf || geotini._bits(geotini._bl(za), 6) || geotini._bits(za, geotini._bl(za));
  END IF;
  IF nx > 1 THEN
    za := geotini._zig(e2 - xv2); buf := buf || geotini._bits(geotini._bl(za), 6) || geotini._bits(za, geotini._bl(za));
  END IF;
  RETURN buf;
END $$;

-- The values of one block of cnt steps from step i of a path of n steps,
-- whose values r are from geotini._resid, with the block's parameters a
-- and b (from geotini._pickmode's ks). Paired: a = b = k, where -2 writes
-- nothing and -1 a sparse mask and its marked points.
CREATE OR REPLACE FUNCTION geotini._wblock(r bigint[], i integer, cnt integer, n integer, split boolean, closing boolean,
  a integer, b integer)
RETURNS varbit LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE buf varbit := B''; j integer; mask bigint := 0; x bigint; y bigint;
BEGIN
  IF NOT split THEN
    IF a = -2 THEN RETURN buf; END IF;
    IF a = -1 THEN
      FOR j IN i .. i + cnt - 1 LOOP
        mask := (mask << 1) | CASE WHEN r[2 * j] <> 0 OR r[2 * j + 1] <> 0 THEN 1 ELSE 0 END;
      END LOOP;
      buf := geotini._bits(mask, cnt);
      FOR j IN i .. i + cnt - 1 LOOP
        x := r[2 * j]; y := r[2 * j + 1];
        IF x <> 0 OR y <> 0 THEN buf := buf || geotini._pair(x, CASE WHEN x = 0 THEN y - 1 ELSE y END, 0, 0); END IF;
      END LOOP;
      RETURN buf;
    END IF;
    FOR j IN i .. i + cnt - 1 LOOP buf := buf || geotini._pair(r[2 * j], r[2 * j + 1], a, a); END LOOP;
    RETURN buf;
  END IF;
  FOR j IN i .. i + cnt - 1 LOOP
    IF j = 0 THEN
      buf := buf || geotini._pair(r[0], r[1], a, a);
    ELSIF closing AND j = n - 1 THEN
      IF b >= 0 THEN buf := buf || geotini._pair(r[2 * j], r[2 * j + 1], b, b); END IF;
    ELSIF b < 0 THEN
      buf := buf || geotini._single(r[2 * j], a);
    ELSE
      buf := buf || geotini._pair(r[2 * j], r[2 * j + 1], a, b);
    END IF;
  END LOOP;
  RETURN buf;
END $$;

-- One extra coordinate of one block (SPEC.md section 11): the steps of
-- qe from point at + 1 + i, less the last step ve when pred is 1, then the
-- cheapest parameter after xk and the values. Returns the bits and the
-- new ve and xk.
CREATE OR REPLACE FUNCTION geotini._wextra(qe bigint[], at integer, i integer, cnt integer, pred integer,
  ve bigint, xk integer, OUT bits varbit, OUT nve bigint, OUT nxk integer)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  ex bigint[] := array_fill(0::bigint, ARRAY[cnt], ARRAY[0]); j integer; x integer; dv bigint; ek integer; rr bigint;
BEGIN
  FOR j IN 0 .. cnt - 1 LOOP
    x := at + 1 + i + j;
    dv := qe[x] - qe[x - 1];
    ex[j] := geotini._zig(CASE WHEN pred = 1 THEN dv - ve ELSE dv END);
    ve := dv;
  END LOOP;
  rr := geotini._bestk(ex, cnt, xk, 52, 14, 2);
  ek := (rr & 63) - 2;
  bits := geotini._param(ek, xk, 6);
  IF ek >= 0 THEN
    FOR j IN 0 .. cnt - 1 LOOP bits := bits || geotini._single(ex[j], ek); END LOOP;
  END IF;
  nve := ve; nxk := greatest(ek, 0);
END $$;

-- The paths of a geometry program (see geotini._canon_q), in order, as
-- pairs: the number of positions and the kind (0 a line, 1 a ring, 2
-- points; a Point's position is a path of points).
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

-- The canonical encoder (SPEC.md section 16.4) over integers: qa holds
-- the latitudes, qb the longitudes, qz and qm the Z and M values, all from
-- index 1, in the order the program g lists the positions. g is the
-- geometry in pre-order: Point 0, n (0 or 1); LineString 1, n; Polygon 2,
-- rings, n...; MultiPoint 3, n; MultiLineString 4, lines, n...;
-- MultiPolygon 5, polygons, (rings, n...)...; GeometryCollection 6,
-- members, then the members. chk is the check: 0 none, 1 short, 2 full.
-- With bin the result is a binary value (SPEC.md section 23) as hex: the
-- same bits, 8 to a byte, and the value's own check.
CREATE OR REPLACE FUNCTION geotini._canon_q(g integer[], qa bigint[], qb bigint[], qz bigint[], qm bigint[], dims integer,
  p integer, zp integer, mp integer, chk integer, bin boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  fi bigint := geotini._pow(p);
  np integer := coalesce(array_length(qa, 1), 0); nx integer := greatest(dims - 2, 0);
  gl integer := coalesce(array_length(g, 1), 0);
  paths integer[] := geotini._paths(g);
  npaths integer := coalesce(array_length(paths, 1), 0) / 2;
  ps integer[] := array_fill(0, ARRAY[greatest(npaths, 1)]);
  pm integer[] := array_fill(0, ARRAY[greatest(npaths, 1)]);
  pc integer[] := array_fill(0, ARRAY[greatest(npaths, 1)]);
  big boolean; wide boolean; kmax integer; width integer; far integer; open integer := 0; qn integer := 1;
  xpred integer[] := '{0,0}'; xv bigint[] := '{0,0}'; xk integer[] := '{0,0}'; ve bigint[];
  i integer; j integer; d integer; n integer; kind integer; t integer; gi integer; c integer; npoly integer;
  c0 bigint; c1 bigint; pv bigint; dv bigint; z bigint; fits boolean; qe bigint[];
  buf varbit; txt text[] := '{}'; started boolean := false; lat bigint := 0; lng bigint := 0; k1 integer; k2 integer := 0;
  stack integer[] := '{}'; sl integer := 0; md integer; ks integer[]; nk integer; pk record; o record;
  first integer := 1; idx integer; last integer; at integer; m integer; r bigint[]; cnt integer; split boolean; closing boolean;
  a integer; b integer; pi integer; nr integer; rleft integer; res text;
BEGIN
  -- Wide when the string can't be ordinary (SPEC.md section 10).
  SELECT coalesce(bool_or(x < -2147483648 OR x > 2147483647 OR y < -2147483648 OR y > 2147483647), false)
    INTO big FROM unnest(qa, qb) u(x, y);
  wide := p > 7 OR big OR (np > 0 AND (abs(qa[1]) > 90 * fi OR abs(qb[1]) > 180 * fi));
  kmax := CASE WHEN wide THEN 52 ELSE 24 END; width := CASE WHEN wide THEN 6 ELSE 5 END; far := 8 + width;

  -- Paths, closed when the last position repeats the first in every
  -- value; the repeat isn't coded. A MultiPoint's points never close.
  FOR i IN 1 .. npaths LOOP
    n := paths[2 * i - 1]; kind := paths[2 * i];
    ps[i] := qn;
    IF kind <> 2 AND n > 1 AND qa[qn] = qa[qn + n - 1] AND qb[qn] = qb[qn + n - 1]
       AND (nx < 1 OR qz[qn] = qz[qn + n - 1]) AND (nx < 2 OR qm[qn] = qm[qn + n - 1]) THEN
      pm[i] := n - 1; pc[i] := 1;
    ELSE
      pm[i] := n; pc[i] := 0;
      IF kind = 1 THEN open := 1; END IF;
    END IF;
    qn := qn + n;
  END LOOP;

  -- The predictor bit of each extra coordinate: second differences when
  -- their bit lengths add up to less, and every value is below 2^53.
  FOR d IN 1 .. nx LOOP
    qe := CASE WHEN d = 1 THEN qz ELSE qm END;
    c0 := 0; c1 := 0; fits := true;
    FOR i IN 1 .. npaths LOOP
      pv := 0;
      FOR j IN 1 .. pm[i] - 1 LOOP
        dv := qe[ps[i] + j] - qe[ps[i] + j - 1];
        z := geotini._zig(dv - pv);
        c0 := c0 + geotini._bl(geotini._zig(dv)); c1 := c1 + geotini._bl(z);
        IF z >= 9007199254740992 THEN fits := false; END IF;
        pv := dv;
      END LOOP;
    END LOOP;
    xpred[d] := CASE WHEN fits AND c1 < c0 THEN 1 ELSE 0 END;
  END LOOP;

  buf := geotini._header(g[1], p, CASE WHEN wide THEN 32 ELSE 0 END | (open << 4) | CASE WHEN nx > 0 THEN 8 ELSE 0 END
    | CASE WHEN nx > 1 THEN 4 ELSE 0 END | chk, zp, xpred[1], mp, xpred[2]);
  k1 := geotini._ki(p);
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
      c := g[gi + 1]; gi := gi + 2;
      buf := buf || geotini._bits(c, 1);
      IF c = 1 THEN
        at := ps[first]; first := first + 1;
        buf := buf || geotini._putpos(started, lat, lng, qa[at], qb[at], wide, p, nx, xv[1], xv[2], qz[at], qm[at]);
        started := true; lat := qa[at]; lng := qb[at];
        IF nx > 0 THEN xv[1] := qz[at]; END IF;
        IF nx > 1 THEN xv[2] := qm[at]; END IF;
      END IF;
    ELSE
      -- A geometry with paths: its mode, its counts, then the paths.
      IF t IN (1, 3) THEN c := 1;
      ELSIF t IN (2, 4) THEN c := g[gi + 1];
      ELSE
        npoly := g[gi + 1]; c := 0; j := gi + 2;
        FOR i IN 1 .. npoly LOOP c := c + g[j]; j := j + 1 + g[j]; END LOOP;
      END IF;
      last := first + c;
      pk := geotini._pickmode(qa, qb, ps, pm, pc, first, last, p, wide, kmax, far, k1, k2);
      md := pk.md; ks := pk.ks; nk := 1;
      split := md IN (2, 3, 5);
      buf := buf || geotini._mode(md);
      IF t = 4 THEN buf := buf || geotini._count(c);
      ELSIF t = 2 THEN buf := buf || CASE WHEN c = 1 THEN B'1' ELSE B'0' || geotini._count(c) END;
      ELSIF t = 5 THEN buf := buf || geotini._count(npoly); END IF;
      kind := CASE t WHEN 1 THEN 0 WHEN 4 THEN 0 WHEN 3 THEN 2 ELSE 1 END;
      idx := first; pi := 0; rleft := 0; j := gi + 2;
      LOOP
        IF t = 5 AND rleft = 0 THEN
          -- Each polygon of a MultiPolygon starts with its rings.
          EXIT WHEN pi = npoly;
          nr := g[j]; j := j + 1 + nr; pi := pi + 1; rleft := nr;
          buf := buf || CASE WHEN nr = 1 THEN B'1' ELSE B'0' || geotini._count(nr) END;
          CONTINUE;
        END IF;
        EXIT WHEN idx >= last;
        IF t = 5 THEN rleft := rleft - 1; END IF;
        m := pm[idx]; at := ps[idx];
        IF kind = 0 OR (kind = 1 AND open = 1) THEN buf := buf || geotini._bits(pc[idx], 1); END IF;
        buf := buf || geotini._count(m);
        IF m > 0 THEN
          buf := buf || geotini._putpos(started, lat, lng, qa[at], qb[at], wide, p, nx, xv[1], xv[2], qz[at], qm[at]);
          started := true;
          IF m > 1 THEN
            r := geotini._resid(qa, qb, at, m, pc[idx], p, md, wide);
            closing := md = 3 AND pc[idx] = 1 AND m >= 4;
            ve := '{0,0}';
            i := 0;
            WHILE i < m - 1 LOOP
              cnt := least(16, m - 1 - i);
              IF NOT split THEN
                a := ks[nk]; b := a; nk := nk + 1;
                buf := buf || geotini._param(a, k1, width);
                k1 := greatest(a, 0);
              ELSE
                a := ks[nk]; b := ks[nk + 1]; nk := nk + 2;
                IF a <> -9 THEN buf := buf || geotini._param(a, k1, 5); k1 := a; END IF;
                IF b <> -9 THEN buf := buf || geotini._param(b, k2, 5); k2 := greatest(b, 0); END IF;
              END IF;
              buf := buf || geotini._wblock(r, i, cnt, m - 1, split, closing, a, b);
              FOR d IN 1 .. nx LOOP
                o := geotini._wextra(CASE WHEN d = 1 THEN qz ELSE qm END, at, i, cnt, xpred[d], ve[d], xk[d]);
                buf := buf || o.bits; ve[d] := o.nve; xk[d] := o.nxk;
              END LOOP;
              IF length(buf) > 6000 THEN
                n := (length(buf) / 24) * 24;
                txt := txt || CASE WHEN bin THEN geotini._hex(substring(buf for n)) ELSE geotini._b64(substring(buf for n)) END;
                buf := substring(buf from n + 1);
              END IF;
              i := i + 16;
            END LOOP;
          END IF;
          lat := qa[at + m - 1]; lng := qb[at + m - 1];
          IF nx > 0 THEN xv[1] := qz[at + m - 1]; END IF;
          IF nx > 1 THEN xv[2] := qm[at + m - 1]; END IF;
        END IF;
        idx := idx + 1;
        IF length(buf) > 6000 THEN
          n := (length(buf) / 24) * 24;
          txt := txt || CASE WHEN bin THEN geotini._hex(substring(buf for n)) ELSE geotini._b64(substring(buf for n)) END;
          buf := substring(buf from n + 1);
        END IF;
      END LOOP;
      first := last;
      gi := CASE WHEN t = 5 THEN j WHEN t IN (1, 3) THEN gi + 2 ELSE gi + 2 + c END;
    END IF;
    WHILE sl > 0 AND stack[sl] = 0 LOOP sl := sl - 1; END LOOP;
  END LOOP;
  IF bin THEN
    res := array_to_string(txt, '') || geotini._hex(buf);
    IF chk > 0 THEN res := geotini._addsumb(res, chk); END IF;
  ELSE
    res := array_to_string(txt, '') || geotini._b64(buf);
    IF chk > 0 THEN res := geotini._addsum(res, chk); END IF;
  END IF;
  RETURN res;
END $$;

-- quant of SPEC.md section 17 for one coordinate, raising the encoder's
-- code for one the format can't take: not a finite number, or past 2^50
-- after rounding.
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

-- The canonical encoder from doubles: quantizes every position (SPEC.md
-- section 17), then geotini._canon_q. The program g and the positions are
-- as there, with xs the longitudes and ys the latitudes, and so is bin.
-- Quantizing is one query per array; only when a value doesn't quantize
-- are the positions gone through one by one, in order, for the code to
-- raise.
CREATE OR REPLACE FUNCTION geotini._canon(g integer[], xs float8[], ys float8[], zs float8[], ms float8[], dims integer,
  p integer, zp integer, mp integer, chk integer, bin boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  f float8 := geotini._powf(p); fz float8 := geotini._powf(zp); fm float8 := geotini._powf(mp);
  np integer := coalesce(array_length(xs, 1), 0); nx integer := greatest(dims - 2, 0);
  qa bigint[] := '{}'; qb bigint[] := '{}'; qz bigint[] := '{}'; qm bigint[] := '{}'; bad boolean := false; i integer;
BEGIN
  IF np > 0 THEN
    SELECT array_agg(geotini._q(y, f) ORDER BY o), array_agg(geotini._q(x, f) ORDER BY o) INTO qa, qb
      FROM unnest(ys, xs) WITH ORDINALITY u(y, x, o);
    bad := array_position(qa, NULL) IS NOT NULL OR array_position(qb, NULL) IS NOT NULL;
    IF nx > 0 THEN
      SELECT array_agg(geotini._q(z, fz) ORDER BY o) INTO qz FROM unnest(zs) WITH ORDINALITY u(z, o);
      bad := bad OR array_position(qz, NULL) IS NOT NULL OR coalesce(array_length(qz, 1), 0) < np;
    END IF;
    IF nx > 1 THEN
      SELECT array_agg(geotini._q(z, fm) ORDER BY o) INTO qm FROM unnest(ms) WITH ORDINALITY u(z, o);
      bad := bad OR array_position(qm, NULL) IS NOT NULL OR coalesce(array_length(qm, 1), 0) < np;
    END IF;
    IF bad THEN
      FOR i IN 1 .. np LOOP
        PERFORM geotini._quant(ys[i], f); PERFORM geotini._quant(xs[i], f);
        IF nx > 0 THEN PERFORM geotini._quant(zs[i], fz); END IF;
        IF nx > 1 THEN PERFORM geotini._quant(ms[i], fm); END IF;
      END LOOP;
    END IF;
  END IF;
  RETURN geotini._canon_q(g, qa, qb, qz, qm, dims, p, zp, mp, chk, bin);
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
CREATE OR REPLACE FUNCTION geotini._errcode(e bigint) RETURNS text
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

-- A Rice parameter (SPEC.md section 8.1): the short form, or the long form
-- in `width` bits, where kMax + 1 and kMax + 2 are -1 and -2. Returns {k,
-- new p, error}.
CREATE OR REPLACE FUNCTION geotini._rparam(w bigint[], p bigint, nbits bigint, prev integer, width integer, kmax integer, mint integer)
RETURNS bigint[] LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE z integer; k bigint;
BEGIN
  z := 8 - geotini._bl(geotini._rd(w, p, 8));
  IF z < 8 THEN
    IF p + z >= nbits THEN RETURN ARRAY[0, p, 1]; END IF;
    k := prev + geotini._unzig(z);
    p := p + z + 1;
    IF k < mint OR k > kmax THEN RETURN ARRAY[0, p, 2]; END IF;
  ELSE
    IF p + 8 + width > nbits THEN RETURN ARRAY[0, p, 1]; END IF;
    k := geotini._rd(w, p + 8, width);
    p := p + 8 + width;
    IF k > kmax + 2 THEN RETURN ARRAY[0, p, 2]; END IF;
    IF k > kmax THEN k := kmax - k; END IF;
    IF geotini._zig(k - prev) < 8 THEN RETURN ARRAY[0, p, 3]; END IF;
    IF k < mint THEN RETURN ARRAY[0, p, 2]; END IF;
  END IF;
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

-- A binary value as 48-bit words, 6 bytes each, the same way. Every byte
-- can occur, so there's nothing to refuse.
CREATE OR REPLACE FUNCTION geotini._bwords(b bytea) RETURNS bigint[]
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  len integer := length(b);
  nw integer; i integer; o integer; w bigint[];
BEGIN
  -- Zero bytes up to a multiple of 6, and 6 more for the zero word.
  b := b || decode(repeat('00', (6 - len % 6) % 6 + 6), 'hex');
  nw := length(b) / 6;
  w := array_fill(0::bigint, ARRAY[nw]);
  FOR i IN 1 .. nw - 1 LOOP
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
    || rtrim(rtrim(left(d, -p) || '.' || right(d, p), '0'), '.') END
FROM (SELECT lpad(abs(q)::text, greatest(length(abs(q)::text), p + 1), '0') AS d) AS t $$;
-- lpad cuts a string longer than its length, so the padding length is never
-- below the number of digits (12.34567 at precision 5 lost its first digit).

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
-- needcheck refuses a string without a check (SPEC.md section 12); maxlen
-- and maxpos are the limits of SPEC.md section 14, -1 for none. A limit
-- below -1 is the caller's error, raised before the string is looked at.
-- This implementation takes no string of more than 2^28 characters.
--
-- kind 0 writes GeoJSON text to txt. kind 1 decodes a LineString to
-- [lat, lng] rows in line. kind 2 writes big-endian EWKB, as hex, to txt,
-- with srid when it's above 0. kind 3 gives the geometry as the canonical
-- encoder takes it: in prog the program (see geotini._canon_q), then the
-- precision, the Z and M precisions, the check (0, 1 short, 2 full) and the
-- values of a position (0 when the string has none); in ints the integers
-- of each position, latitude, longitude, Z and M. Each column of the
-- result costs every call, so there are no more than these: 13 of them
-- made decoding a Point 0.6 microseconds slower. kind 4 converts between
-- the forms (SPEC.md section 23.6): txt is the binary value of s, as hex,
-- or the string of bv.
--
-- With s NULL, bv is a binary value (SPEC.md section 23) and is decoded
-- instead. Only the start and the end differ: the unit is a byte and
-- maxlen counts bytes, every byte can occur, the check is the value's
-- own, and fewer than 8 bits of padding may follow the geometry. This
-- implementation takes no value of more than 3 * 2^26 bytes, as many bits
-- as 2^28 characters, like the JavaScript package.
CREATE OR REPLACE FUNCTION geotini._decode(s text, bv bytea, kind integer, srid integer, needcheck boolean, maxlen bigint,
  maxpos bigint, OUT txt text, OUT line float8[], OUT code text, OUT prog integer[], OUT ints bigint[])
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  -- unit is 8 for a value, 6 for a string. Every variable set here costs
  -- each call, which shows on Points: with the binary form, a Point's
  -- string decodes in 1.00 to 1.03 of the time it took before.
  len bigint := coalesce(length(s), length(bv));
  unit integer := CASE WHEN s IS NULL THEN 8 ELSE 6 END;
  w bigint[]; nbits bigint; pos bigint := 0; r bigint[]; v bigint;
  typ integer; prec integer; zp integer := 0; mp integer := 0; chk integer := 0; wide boolean := false; open boolean := false; hz boolean := false; hm boolean := false;
  zpred integer := 0; mpred integer := 0; nx integer := 0;
  f float8; fz float8 := 1; fm float8 := 1; ef boolean;
  kmax integer; maxbits integer; maxval bigint; width integer;
  started boolean := false; lat bigint := 0; lng bigint := 0; k1 integer; k2 integer := 0;
  ex0 bigint := 0; ex1 bigint := 0; ke0 integer := 0; ke1 integer := 0;
  o text[] := '{}'; pts text[]; gstack integer[] := '{}'; sl integer := 0;
  t integer; md integer; npaths integer; polys integer; nr integer; pkind integer;
  closed integer; m bigint; n integer; i integer; j integer; cnt integer; idx integer; split boolean;
  b0 integer; s2 integer; s3 integer; opts integer; tail integer; ln float8[]; row integer; cap integer; rows integer;
  -- what the string holds so far (SPEC.md section 14), its steps, and what
  -- the end checks of section 13 ask
  counted bigint := 0; cnton boolean; steps bigint := 0; gsteps bigint; needwide boolean := false; openring boolean := false;
  np integer := 0; ng integer := 0;
  -- a block's points, and the first point of the path
  bla bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]); blb bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]);
  be0 bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]); be1 bigint[] := array_fill(0::bigint, ARRAY[16], ARRAY[0]);
  p0a bigint; p0b bigint; p0e0 bigint; p0e1 bigint;
  -- predictors
  va bigint; vb bigint; ve0 bigint; ve1 bigint; da bigint; db bigint; ra bigint; rb bigint; z1 bigint; z2 bigint;
  k integer; mask bigint; kb1 integer; kb2 integer; hask1 boolean; hask2 boolean; closingk2 boolean;
  ssw bigint; ss bigint; sg bigint; spm bigint; dmaj bigint; dmin bigint; err bigint; ds bigint; u bigint;
  c2 bigint; c2s bigint; swu bigint; su bigint; swv bigint; sv bigint; maxl1 bigint; nextv integer;
  da1 bigint; db1 bigint; lat0 bigint; lng0 bigint; fr bigint[]; cw bigint; cs2 bigint; xa bigint; xb bigint; wb bigint;
  den bigint; num bigint; pda bigint; pdb bigint; ea bigint; eb bigint; ow bigint; os bigint; oerr bigint; wasu boolean;
  ll integer; aa bigint; bb bigint; nn bigint; tt bigint; off bigint; mx bigint; fi bigint; ke integer; rv bigint; dv bigint; pt text;
  grp integer; pidx integer; ngroups integer;
BEGIN
  IF maxlen < 0 OR maxpos < 0 OR maxlen > 201326592 THEN
    IF maxlen < -1 OR maxpos < -1 THEN PERFORM geotini._raise('INVALID_OPTION', false); END IF;
    -- 2^28 characters or 3 * 2^26 bytes, the same number of bits.
    IF maxlen = -1 OR maxlen > 268435456 THEN maxlen := 268435456; END IF;
    IF unit = 8 AND maxlen > 201326592 THEN maxlen := 201326592; END IF;
    IF maxpos = -1 THEN maxpos := 9223372036854775807; END IF;
  END IF;
  -- maxLength first of all, before the characters are looked at.
  IF len > maxlen THEN code := 'LIMIT_EXCEEDED'; RETURN; END IF;
  IF len = 0 THEN code := 'TRUNCATED'; RETURN; END IF;
  IF unit = 8 THEN
    w := geotini._bwords(bv);
  ELSE
    w := geotini._words(s);
    IF w IS NULL THEN
      -- max_length counts UTF-8 bytes (SPEC.md section 14). len counts
      -- characters, never more than the bytes, so it can only be wrong
      -- for a string outside ASCII, which is refused here anyway. Its
      -- bytes are counted only now, on the way out, and in UTF-8 whatever
      -- the server's encoding.
      IF octet_length(convert_to(s, 'UTF8')) > maxlen THEN code := 'LIMIT_EXCEEDED'; RETURN; END IF;
      code := 'BAD_CHARACTER'; RETURN;
    END IF;
  END IF;
  nbits := len * unit;
  -- Nothing holds more than 4 a bit (24 a character, 32 a byte), so a
  -- string this short can't pass max_positions and isn't counted, as in
  -- JavaScript.
  cnton := nbits * 4 > maxpos;

  -- The header (SPEC.md section 3). A string has at least 6 bits here.
  b0 := geotini._rd(w, 0, 4);
  IF b0 < 8 THEN
    typ := ('[0:3]={0,1,2,5}'::integer[])[(b0 >> 1) & 3]; prec := 5 + (b0 & 1); pos := 4;
  ELSIF b0 < 12 THEN
    v := geotini._rd(w, 2, 3); s2 := v >> 1; pos := 5;
    IF s2 < 3 THEN typ := ('[0:2]={3,4,6}'::integer[])[s2]; prec := 5 + (v & 1)::integer;
    ELSE typ := CASE WHEN (v & 1) = 1 THEN 2 ELSE 1 END; prec := 7; END IF;
  ELSIF b0 < 14 THEN
    s3 := geotini._rd(w, 3, 3); pos := 6;
    IF s3 >= 5 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    typ := ('[0:4]={0,3,4,5,6}'::integer[])[s3]; prec := 7;
  ELSIF b0 = 15 THEN
    code := 'UNSUPPORTED_VERSION'; RETURN;
  ELSE
    -- The extended header: all 13 bits are read before any is judged, and
    -- a check is verified before the rest of them.
    IF len < 3 THEN code := 'TRUNCATED'; RETURN; END IF;
    typ := geotini._rd(w, 4, 3); prec := geotini._rd(w, 7, 4); opts := geotini._rd(w, 11, 6); pos := 17;
    wide := (opts & 32) <> 0; open := (opts & 16) <> 0; hz := (opts & 8) <> 0; hm := (opts & 4) <> 0; chk := opts & 3;
    needwide := prec > 7;
    IF chk = 3 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    IF needcheck AND chk = 0 THEN code := 'CHECKSUM'; RETURN; END IF;
    IF chk > 0 AND unit = 8 THEN
      -- A value's check: the CRC of its bytes, 32 bits in 4 or the top 16
      -- in 2 (SPEC.md section 23.2).
      tail := CASE WHEN chk = 2 THEN 4 ELSE 2 END;
      IF len < 3 + tail THEN code := 'TRUNCATED'; RETURN; END IF;
      v := geotini._crcb(bv, (len - tail)::integer);
      IF (chk = 2 AND geotini._rdl(w, (len - 4) * 8, 32) <> v) OR (chk = 1 AND geotini._rd(w, (len - 2) * 8, 16) <> v >> 16) THEN
        code := 'CHECKSUM'; RETURN;
      END IF;
      nbits := (len - tail) * 8;
    ELSIF chk > 0 THEN
      tail := CASE WHEN chk = 2 THEN 6 ELSE 2 END;
      IF len < 3 + tail THEN code := 'TRUNCATED'; RETURN; END IF;
      v := geotini._crc32c(left(s, (len - tail)::integer));
      IF chk = 2 THEN
        IF geotini._rdl(w, (len - 6) * 6, 32) <> v OR geotini._rd(w, (len - 6) * 6 + 32, 4) <> 0 THEN
          code := 'CHECKSUM'; RETURN;
        END IF;
      ELSIF geotini._rd(w, (len - 2) * 6, 12) <> v >> 20 THEN
        code := 'CHECKSUM'; RETURN;
      END IF;
      nbits := (len - tail) * 6;
    END IF;
    IF typ = 7 THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    IF hm AND NOT hz THEN code := 'UNSUPPORTED_VERSION'; RETURN; END IF;
    IF prec > 7 AND NOT wide THEN code := 'BAD_HEADER'; RETURN; END IF;
    IF opts = 0 AND prec BETWEEN 5 AND 7 THEN code := 'NON_CANONICAL'; RETURN; END IF;
    IF open AND typ IN (0, 1, 3, 4) THEN code := 'NON_CANONICAL'; RETURN; END IF;
  END IF;
  IF needcheck AND chk = 0 THEN code := 'CHECKSUM'; RETURN; END IF;
  IF kind = 1 AND typ <> 1 THEN code := 'WRONG_TYPE'; RETURN; END IF;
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
  IF kind = 3 THEN prog := '{}'; ints := '{}'; END IF;
  t := typ;

  -- One geometry per pass; a collection pushes its member count.
  <<geometries>>
  LOOP
    -- A geometry begins: the string's own, or a member whose type was just
    -- read and isn't 7. It counts before anything of it is read.
    IF cnton THEN
      counted := counted + 1;
      IF counted > maxpos THEN code := 'LIMIT_EXCEEDED'; RETURN; END IF;
    END IF;
    IF t = 6 THEN
      IF sl >= 32 THEN code := 'TOO_DEEP'; RETURN; END IF;
      r := geotini._rcount(w, pos, nbits);
      IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
      n := r[1]; pos := r[2];
      IF n * 4 > nbits - pos THEN code := 'TRUNCATED'; RETURN; END IF;
      IF kind = 0 THEN o := o || '{"type":"GeometryCollection","geometries":['::text;
      ELSIF kind = 2 THEN o := o || (geotini._wkbhead(7, nx, CASE WHEN sl = 0 THEN srid ELSE 0 END) || geotini._wkbcount(n));
      ELSIF kind = 3 THEN prog[ng + 1] := 6; prog[ng + 2] := n; ng := ng + 2; END IF;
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
      gsteps := steps;
      polys := 0; nr := 0;
      IF t IN (1, 3) THEN
        npaths := 1;
      ELSIF t IN (4, 5) THEN
        r := geotini._rcount(w, pos, nbits);
        IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
        npaths := r[1]; pos := r[2];
        IF npaths * 4 > nbits - pos THEN code := 'TRUNCATED'; RETURN; END IF;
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
      ELSIF kind = 3 THEN
        prog[ng + 1] := t; ng := ng + 1;
        IF t IN (0, 4, 5) THEN prog[ng + 1] := CASE WHEN t = 5 THEN polys ELSE npaths END; ng := ng + 1; END IF;
      END IF;
      ngroups := CASE WHEN t = 5 THEN polys ELSE 1 END;
      FOR grp IN 1 .. ngroups LOOP
        IF t IN (2, 5) THEN
          -- A polygon counts where it begins, then its rings: 1 bit for a
          -- single ring, else a count.
          IF cnton THEN
            counted := counted + 1;
            IF counted > maxpos THEN code := 'LIMIT_EXCEEDED'; RETURN; END IF;
          END IF;
          IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
          v := geotini._rd(w, pos, 1); pos := pos + 1;
          IF v = 1 THEN nr := 1;
          ELSE
            r := geotini._rcount(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
            nr := r[1]; pos := r[2];
            IF nr * 4 > nbits - pos THEN code := 'TRUNCATED'; RETURN; END IF;
            IF nr = 1 THEN code := 'NON_CANONICAL'; RETURN; END IF;
          END IF;
          IF kind = 0 THEN o := o || (CASE WHEN grp > 1 THEN ',[' ELSE '[' END);
          ELSIF kind = 2 THEN
            IF t = 5 THEN o := o || geotini._wkbhead(3, nx, 0); END IF;
            o := o || geotini._wkbcount(nr);
          ELSIF kind = 3 AND t IN (2, 5) THEN
            prog[ng + 1] := nr; ng := ng + 1;
          END IF;
        ELSE
          nr := npaths;
        END IF;

        FOR pidx IN 1 .. nr LOOP
          -- One path (SPEC.md section 6); a Point is a path of one position.
          IF t = 0 THEN
            closed := 0; m := 1;
            IF cnton THEN
              counted := counted + 1;
              IF counted > maxpos THEN code := 'LIMIT_EXCEEDED'; RETURN; END IF;
            END IF;
          ELSE
            IF pkind = 0 OR (pkind = 1 AND open) THEN
              IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
              closed := geotini._rd(w, pos, 1); pos := pos + 1;
              IF pkind = 1 AND closed = 0 THEN openring := true; END IF;
            ELSE
              closed := CASE WHEN pkind = 1 THEN 1 ELSE 0 END;
            END IF;
            r := geotini._rcount(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
            m := r[1]; pos := r[2];
            IF closed = 1 AND m = 0 THEN code := 'EMPTY_CLOSED_PATH'; RETURN; END IF;
            -- The bounds rule (SPEC.md section 15).
            split := md IN (2, 3, 5);
            IF m > 0 AND ((split AND m - 1 > nbits - pos) OR (NOT split AND m - 1 > 4 * (nbits - pos))) THEN
              code := 'TRUNCATED'; RETURN;
            END IF;
            -- The path counts now, before anything is reserved for it.
            IF cnton THEN
              counted := counted + CASE WHEN m = 0 THEN 1 ELSE 1 + m + closed END;
              IF counted > maxpos THEN code := 'LIMIT_EXCEEDED'; RETURN; END IF;
            END IF;
            IF kind = 0 AND pidx > 1 THEN o := o || ','::text; END IF;
            IF kind = 1 THEN
              -- Rows for the whole line only when one value a bit could
              -- hold them; otherwise at most 65,536 rows, grown as they
              -- fill (SPEC.md section 15).
              rows := (m + closed)::integer;
              cap := CASE WHEN (2 + nx) * m <= nbits - pos THEN rows ELSE least(rows, 65536) END;
              ln := array_fill(0::float8, ARRAY[cap, 2 + nx]); row := 0;
            ELSIF kind = 2 THEN
              IF t = 4 THEN o := o || geotini._wkbhead(2, nx, 0); END IF;
              o := o || geotini._wkbcount(m + closed);
            ELSIF kind = 3 THEN
              prog[ng + 1] := m + closed; ng := ng + 1;
            END IF;
            IF m = 0 THEN
              IF kind = 0 THEN o := o || '[]'::text; END IF;
              CONTINUE;
            END IF;
            steps := steps + m - 1;
          END IF;
          pts := '{}';
          -- The first point: a position (SPEC.md section 7).
          IF NOT started THEN
            started := true;
            IF wide THEN
              r := geotini._rsized(w, pos, nbits);
              IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
              lat := geotini._unzig(r[1]); pos := r[2];
              r := geotini._rsized(w, pos, nbits);
              IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
              lng := geotini._unzig(r[1]); pos := r[2];
              IF abs(lat) > 90 * fi OR abs(lng) > 180 * fi THEN needwide := true; END IF;
            ELSE
              FOR j IN 0 .. 1 LOOP
                nn := CASE WHEN j = 0 THEN 180 ELSE 360 END * fi + 1;
                mx := CASE WHEN j = 0 THEN 90 ELSE 180 END * fi;
                off := CASE WHEN j = 0 THEN geotini._offa(prec) ELSE geotini._offb(prec) END;
                ll := geotini._bl(nn) - 1; tt := (1::bigint << (ll + 1)) - nn;
                IF pos + ll > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
                v := geotini._rd(w, pos, ll); pos := pos + ll;
                IF v >= tt THEN
                  IF pos + 1 > nbits THEN code := 'TRUNCATED'; RETURN; END IF;
                  v := v * 2 + geotini._rd(w, pos, 1) - tt; pos := pos + 1;
                END IF;
                v := v - off;
                IF v > mx THEN v := v - nn; END IF;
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
            IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
            pos := r[2]; ex0 := ex0 + geotini._unzig(r[1]);
            IF abs(ex0) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
          END IF;
          IF nx > 1 THEN
            r := geotini._rsized(w, pos, nbits);
            IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
            pos := r[2]; ex1 := ex1 + geotini._unzig(r[1]);
            IF abs(ex1) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
          END IF;
          IF wide THEN
            IF abs(lat) > 1125899906842624 OR abs(lng) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
            IF lat < -2147483648 OR lat > 2147483647 OR lng < -2147483648 OR lng > 2147483647 THEN needwide := true; END IF;
          END IF;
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
          ELSIF kind = 2 THEN
            o := o || (CASE WHEN t = 3 THEN geotini._wkbhead(1, nx, 0) ELSE '' END || geotini._xnum(lng, f) || geotini._xnum(lat, f)
              || CASE WHEN nx > 0 THEN geotini._xnum(ex0, fz) ELSE '' END || CASE WHEN nx > 1 THEN geotini._xnum(ex1, fm) ELSE '' END);
          ELSIF kind = 3 THEN
            ints[np + 1] := lat; ints[np + 2] := lng; ints[np + 3] := ex0; ints[np + 4] := ex1; np := np + 4;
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
              IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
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
                    IF r[4] <> 0 THEN code := geotini._errcode(r[4]); RETURN; END IF;
                    z1 := r[1]; z2 := r[2]; pos := r[3];
                    IF z1 = 0 THEN
                      IF z2 >= maxval THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                      z2 := z2 + 1;
                    END IF;
                  END IF;
                ELSIF k >= 0 THEN
                  r := geotini._rpair(w, pos, nbits, k, k, maxbits);
                  IF r[4] <> 0 THEN code := geotini._errcode(r[4]); RETURN; END IF;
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
                  IF lat < -2147483648 OR lat > 2147483647 OR lng < -2147483648 OR lng > 2147483647 THEN needwide := true; END IF;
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
                IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
                kb1 := r[1]; pos := r[2]; k1 := kb1;
              END IF;
              IF hask2 THEN
                r := geotini._rparam(w, pos, nbits, k2, 5, 24, -1);
                IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
                kb2 := r[1]; pos := r[2]; k2 := greatest(kb2, 0);
              END IF;
              FOR j IN 0 .. cnt - 1 LOOP
                idx := i + j;
                IF idx = 0 THEN
                  r := geotini._rpair(w, pos, nbits, kb1, kb1, 32);
                  IF r[4] <> 0 THEN code := geotini._errcode(r[4]); RETURN; END IF;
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
                    IF r[4] <> 0 THEN code := geotini._errcode(r[4]); RETURN; END IF;
                    pos := r[3]; ea := geotini._unzig(r[1]); eb := geotini._unzig(r[2]);
                  END IF;
                  IF m = 4 THEN
                    pda := geotini._i32(-da1); pdb := geotini._i32(-db1);
                  ELSE
                    IF nextv = 1 THEN cw := swv; cs2 := sv; ELSE cw := swu; cs2 := su; END IF;
                    IF cw <> 0 THEN xa := cs2 >> 4; xb := 256; ELSE xa := 256; xb := cs2 >> 4; END IF;
                    wb := (c2s * xb + 128) >> 8; den := xa * xa + wb * xb;
                    IF den <= 0 THEN pda := 0; pdb := 0;
                    ELSE
                      num := geotini._i32(lat0 - lat) * xa + geotini._i32(lng0 - lng) * wb;
                      pda := geotini._i32((num * xa) / den); pdb := geotini._i32((num * xb) / den);
                    END IF;
                  END IF;
                  da := geotini._i32(pda + ea); db := geotini._i32(pdb + eb);
                ELSE
                  IF kb2 < 0 THEN
                    r := geotini._rsingle(w, pos, nbits, kb1, 32);
                    IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
                    z1 := r[1]; z2 := 0; pos := r[2];
                  ELSE
                    r := geotini._rpair(w, pos, nbits, kb1, kb2, 32);
                    IF r[4] <> 0 THEN code := geotini._errcode(r[4]); RETURN; END IF;
                    z1 := r[1]; z2 := r[2]; pos := r[3];
                  END IF;
                  err := geotini._unzig(z2);
                  IF md = 3 THEN
                    IF nextv = 1 THEN cw := swv; cs2 := sv; ELSE cw := swu; cs2 := su; END IF;
                    dmaj := geotini._unzig(z1);
                    dmin := geotini._i32(geotini._pred(dmaj, cs2) + err);
                    IF cw <> 0 THEN da := dmin; db := dmaj; ELSE da := dmaj; db := dmin; END IF;
                    -- Which axis that was, and the longest wall.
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
                      dmaj := geotini._i32((geotini._i32(u) # sg) - sg);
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
                -- Split steps are 32-bit; a wide string adds them exactly.
                IF wide THEN
                  lat := lat + da; lng := lng + db;
                  IF abs(lat) > 1125899906842624 OR abs(lng) > 1125899906842624 THEN code := 'OUT_OF_RANGE'; RETURN; END IF;
                  IF lat < -2147483648 OR lat > 2147483647 OR lng < -2147483648 OR lng > 2147483647 THEN needwide := true; END IF;
                ELSE
                  lat := geotini._i32(lat + da); lng := geotini._i32(lng + db);
                END IF;
                bla[j] := lat; blb[j] := lng;
              END LOOP;
            END IF;

            -- The block's extra coordinates (SPEC.md section 11).
            FOR j IN 0 .. nx - 1 LOOP
              r := geotini._rparam(w, pos, nbits, CASE WHEN j = 0 THEN ke0 ELSE ke1 END, 6, 52, -1);
              IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
              ke := r[1]; pos := r[2];
              IF j = 0 THEN ke0 := greatest(ke, 0); ELSE ke1 := greatest(ke, 0); END IF;
              FOR idx IN 0 .. cnt - 1 LOOP
                IF ke < 0 THEN z1 := 0;
                ELSE
                  r := geotini._rsingle(w, pos, nbits, ke, 53);
                  IF r[3] <> 0 THEN code := geotini._errcode(r[3]); RETURN; END IF;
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
            IF kind = 1 AND row + cnt > cap THEN
              -- Grow the rows, at most to the whole line: twice as many, so
              -- copying them costs as much as writing them once.
              j := least(rows, greatest(cap * 2, row + cnt));
              ln := ln || array_fill(0::float8, ARRAY[j - cap, 2 + nx]); cap := j;
            END IF;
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
              ELSIF kind = 2 THEN
                o := o || (CASE WHEN t = 3 THEN geotini._wkbhead(1, nx, 0) ELSE '' END || geotini._xnum(blb[j], f) || geotini._xnum(bla[j], f)
                  || CASE WHEN nx > 0 THEN geotini._xnum(be0[j], fz) ELSE '' END || CASE WHEN nx > 1 THEN geotini._xnum(be1[j], fm) ELSE '' END);
              ELSIF kind = 3 THEN
                ints[np + 1] := bla[j]; ints[np + 2] := blb[j];
                ints[np + 3] := CASE WHEN nx > 0 THEN be0[j] ELSE 0 END; ints[np + 4] := CASE WHEN nx > 1 THEN be1[j] ELSE 0 END;
                np := np + 4;
              END IF;
            END LOOP;
            i := i + 16;
          END LOOP;

          -- An open path can't end on its first point (SPEC.md section 6).
          IF closed = 0 AND (pkind = 0 OR (pkind = 1 AND open)) AND m >= 2
             AND lat = p0a AND lng = p0b AND ex0 = p0e0 AND ex1 = p0e1 THEN
            code := 'NON_CANONICAL'; RETURN;
          END IF;
          -- A closed path repeats its first point.
          IF closed = 1 THEN
            IF kind = 0 THEN
              pts := pts || pts[1];
            ELSIF kind = 1 THEN
              IF row + 1 > cap THEN ln := ln || array_fill(0::float8, ARRAY[rows - cap, 2 + nx]); cap := rows; END IF;
              row := row + 1;
              ln[row][1] := p0a::float8 / f; ln[row][2] := p0b::float8 / f;
              IF nx > 0 THEN ln[row][3] := p0e0::float8 / fz; END IF;
              IF nx > 1 THEN ln[row][4] := p0e1::float8 / fm; END IF;
            ELSIF kind = 2 THEN
              o := o || (geotini._xnum(p0b, f) || geotini._xnum(p0a, f)
                || CASE WHEN nx > 0 THEN geotini._xnum(p0e0, fz) ELSE '' END || CASE WHEN nx > 1 THEN geotini._xnum(p0e1, fm) ELSE '' END);
            ELSIF kind = 3 THEN
              ints[np + 1] := p0a; ints[np + 2] := p0b; ints[np + 3] := p0e0; ints[np + 4] := p0e1; np := np + 4;
            END IF;
          END IF;
          IF kind = 0 THEN o := o || ('[' || array_to_string(pts, ',') || ']'); END IF;
        END LOOP;
        IF kind = 0 AND t IN (2, 5) THEN o := o || ']'::text; END IF;
      END LOOP;
      -- A mode that predicted nothing must be 0 (SPEC.md section 4).
      IF t <> 0 AND md <> 0 AND steps = gsteps THEN code := 'NON_CANONICAL'; RETURN; END IF;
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

  -- Options the string didn't need are another spelling of it (SPEC.md
  -- section 13), then at most 5 bits of zero padding may follow.
  -- One test for the four: they give the same code.
  IF (wide AND NOT needwide) OR (open AND NOT openring) OR (hz AND NOT started) OR (steps = 0 AND (zpred = 1 OR mpred = 1)) THEN
    code := 'NON_CANONICAL'; RETURN;
  END IF;
  IF nbits - pos >= unit THEN code := 'TRAILING_DATA'; RETURN; END IF;
  IF nbits > pos AND geotini._rd(w, pos, (nbits - pos)::integer) <> 0 THEN code := 'TRAILING_DATA'; RETURN; END IF;
  IF kind = 1 THEN line := coalesce(ln, '{}');
  ELSIF kind = 3 THEN prog := prog || ARRAY[prec, zp, mp, chk, CASE WHEN started THEN 2 + nx ELSE 0 END];
  ELSIF kind <> 4 THEN txt := array_to_string(o, '');
  ELSE
    -- The other form (SPEC.md section 23.6): the first pos bits, the
    -- payload, then the other form's own check. The words up to the one
    -- the payload ends in, with what follows it in that word, padding or
    -- a check, cleared; each word is 6 bytes or 8 characters. A loop, not
    -- a query: a query over the words made a Point's conversion take 85
    -- microseconds.
    n := ((pos + 47) / 48)::integer;
    IF pos % 48 <> 0 THEN w[n] := w[n] & ~((1::bigint << (48 - pos % 48)::integer) - 1); END IF;
    o := '{}';
    IF unit = 8 THEN
      pt := geotini._alpha();
      FOR i IN 1 .. n LOOP
        v := w[i];
        o := o || (substr(pt, ((v >> 42) & 63)::integer + 1, 1) || substr(pt, ((v >> 36) & 63)::integer + 1, 1)
          || substr(pt, ((v >> 30) & 63)::integer + 1, 1) || substr(pt, ((v >> 24) & 63)::integer + 1, 1)
          || substr(pt, ((v >> 18) & 63)::integer + 1, 1) || substr(pt, ((v >> 12) & 63)::integer + 1, 1)
          || substr(pt, ((v >> 6) & 63)::integer + 1, 1) || substr(pt, (v & 63)::integer + 1, 1));
      END LOOP;
      txt := left(array_to_string(o, ''), ((pos + 5) / 6)::integer);
      IF chk > 0 THEN txt := geotini._addsum(txt, chk); END IF;
    ELSE
      FOR i IN 1 .. n LOOP o := o || lpad(to_hex(w[i]), 12, '0'); END LOOP;
      txt := left(array_to_string(o, ''), ((pos + 7) / 8 * 2)::integer);
      IF chk > 0 THEN txt := geotini._addsumb(txt, chk); END IF;
    END IF;
  END IF;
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
-- geotini._canon_q). Every position of the geometry, collections included,
-- must have the same number of values.
CREATE OR REPLACE FUNCTION geotini._from_json(j jsonb,
  OUT g integer[], OUT xs float8[], OUT ys float8[], OUT zs float8[], OUT ms float8[], OUT dims integer)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  stk jsonb[] := ARRAY[j]; dep integer[] := ARRAY[0]; sl integer := 1;
  node jsonb; depth integer; t text; c jsonb; mem jsonb; n integer; k integer; i integer; jp jsonpath; lev integer;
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
      jp := 'strict $[*]'; lev := 1;
    ELSIF t IN ('Polygon', 'MultiLineString') THEN
      jp := 'strict $[*][*]'; lev := 2;
      SELECT coalesce(array_agg(CASE WHEN jsonb_typeof(r) = 'array' THEN jsonb_array_length(r) END ORDER BY o), '{}')
        INTO rc FROM jsonb_array_elements(c) WITH ORDINALITY u(r, o);
      IF array_position(rc, NULL) IS NOT NULL THEN PERFORM geotini._gjcheck(c, 2, dims); END IF;
    ELSE
      jp := 'strict $[*][*][*]'; lev := 3;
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
        -- jsonpath has no = operator, so the depth is kept beside it.
        PERFORM geotini._gjcheck(c, lev, dims);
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

-- The options of every encoder, checked in this order: precision, favor,
-- the Z and M precisions, then checksum. Returns the check: 0 none, 1
-- short, 2 full. 'false' and 'true' are the same as 'none' and 'full', the
-- values JavaScript's checksum takes. favor is checked and then makes no
-- difference: every setting writes the canonical string.
CREATE OR REPLACE FUNCTION geotini._options(p integer, zp integer, mp integer, favor text, checksum text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE c integer;
BEGIN
  IF p NOT BETWEEN 0 AND 15 THEN PERFORM geotini._raise('INVALID_PRECISION', false); END IF;
  IF favor NOT IN ('default', 'size', 'speed') THEN PERFORM geotini._raise('INVALID_OPTION', false); END IF;
  IF zp NOT BETWEEN -1 AND 15 OR mp NOT BETWEEN -1 AND 15 THEN PERFORM geotini._raise('INVALID_PRECISION', false); END IF;
  c := CASE checksum WHEN 'none' THEN 0 WHEN 'false' THEN 0 WHEN 'short' THEN 1 WHEN 'full' THEN 2 WHEN 'true' THEN 2 END;
  IF c IS NULL THEN PERFORM geotini._raise('INVALID_OPTION', false); END IF;
  RETURN c;
END $$;

-- A decoder's limit (SPEC.md section 14): a number from 0 up, or -1 for no
-- limit. cap is this implementation's own: 2^28 characters, as in
-- JavaScript, and none on positions.
CREATE OR REPLACE FUNCTION geotini._limit(v bigint, cap bigint) RETURNS bigint
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF v < -1 THEN PERFORM geotini._raise('INVALID_OPTION', false); END IF;
  RETURN CASE WHEN v = -1 THEN cap ELSE least(v, cap) END;
END $$;

CREATE OR REPLACE FUNCTION geotini.geotini_version() RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini._version() || ' plpgsql' $$;
COMMENT ON FUNCTION geotini.geotini_version() IS 'The geotini version and which implementation is installed: plpgsql or native.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode(geojson jsonb, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  r := geotini._from_json($1);
  RETURN geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode(jsonb, integer, integer, integer, text, text) IS
  'Encodes a GeoJSON geometry. z_precision and m_precision of -1 mean the main precision; checksum is none, short or full.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode(geojson text, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  -- Text that isn't JSON: the code the native extension gives, where
  -- PostgreSQL can tell without an exception block (16 and later).
  IF current_setting('server_version_num')::integer >= 160000 THEN
    IF NOT pg_input_is_valid($1, 'jsonb') THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
  END IF;
  r := geotini._from_json($1::jsonb);
  RETURN geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode(text, integer, integer, integer, text, text) IS
  'Encodes GeoJSON given as text.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_wkb(wkb bytea, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  r := geotini._from_wkb($1);
  RETURN geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_wkb(bytea, integer, integer, integer, text, text) IS
  'Encodes WKB or EWKB, in either byte order. The SRID is dropped.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_line(points float8[], "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS text LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  r := geotini._from_rows($1);
  RETURN geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_line(float8[], integer, integer, integer, text, text) IS
  'Encodes [lat, lng(, z(, m))] rows, in polyline order, as a LineString.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode(s text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(s, NULL, 0, 0, checksum, max_length, max_positions);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.txt::jsonb;
END $$;
COMMENT ON FUNCTION geotini.geotini_decode(text, boolean, bigint, bigint) IS
  'Decodes a string to a GeoJSON geometry. checksum => true refuses a string without a check; -1 is no limit.';

CREATE OR REPLACE FUNCTION geotini.geotini_try_decode(s text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(s, NULL, 0, 0, checksum, max_length, max_positions);
BEGIN
  RETURN r.txt::jsonb;
END $$;
COMMENT ON FUNCTION geotini.geotini_try_decode(text, boolean, bigint, bigint) IS
  'Like geotini_decode, but NULL for a string it refuses.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_line(s text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS float8[]
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(s, NULL, 1, 0, checksum, max_length, max_positions);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.line;
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_line(text, boolean, bigint, bigint) IS
  'Decodes a LineString to [lat, lng(, z(, m))] rows.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_wkb(s text, srid integer DEFAULT 0, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(s, NULL, 2, srid, checksum, max_length, max_positions);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN decode(r.txt, 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_wkb(text, integer, boolean, bigint, bigint) IS
  'Decodes a string to big-endian EWKB, with the SRID when it''s above 0.';

-- The canonical string (SPEC.md section 16.5) at the string's own
-- precisions and kind of check.
CREATE OR REPLACE FUNCTION geotini.geotini_canonical(s text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(s, NULL, 3, 0, checksum, max_length, max_positions);
  n integer; qa bigint[]; qb bigint[]; qz bigint[]; qm bigint[];
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  n := array_length(r.prog, 1);
  SELECT coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 1), '{}'), coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 2), '{}'),
         coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 3), '{}'), coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 0), '{}')
    INTO qa, qb, qz, qm FROM unnest(r.ints) WITH ORDINALITY u(v, o);
  RETURN geotini._canon_q(r.prog[1:n - 5], qa, qb, qz, qm, r.prog[n], r.prog[n - 4], r.prog[n - 3], r.prog[n - 2], r.prog[n - 1], false);
END $$;
COMMENT ON FUNCTION geotini.geotini_canonical(text, boolean, bigint, bigint) IS
  'The canonical string for what s decodes to, at its own precisions and kind of check. s is canonical when this returns s.';

-- The canonical string at a target: what geotini_encode writes, with these
-- options, for the geometry s decodes to. Nothing is taken from s but its
-- geometry. The options are checked before s is read: the decoder's, then
-- the target's.
CREATE OR REPLACE FUNCTION geotini.geotini_canonical(s text, to_precision integer, to_z_precision integer DEFAULT -1,
  to_m_precision integer DEFAULT -1, to_checksum text DEFAULT 'none', checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  ml bigint := geotini._limit(max_length, 268435456); mpos bigint := geotini._limit(max_positions, 9223372036854775807);
  c integer := geotini._options(to_precision, to_z_precision, to_m_precision, 'size', to_checksum);
  r record; n integer; f float8; fz float8; fm float8; xs float8[]; ys float8[]; zs float8[]; ms float8[];
BEGIN
  r := geotini._decode(s, NULL, 3, 0, checksum, ml, mpos);
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  -- The doubles the string decodes to, then encoded at the target.
  n := array_length(r.prog, 1);
  f := geotini._powf(r.prog[n - 4]); fz := geotini._powf(r.prog[n - 3]); fm := geotini._powf(r.prog[n - 2]);
  SELECT coalesce(array_agg(v::float8 / f ORDER BY o) FILTER (WHERE o % 4 = 2), '{}'),
         coalesce(array_agg(v::float8 / f ORDER BY o) FILTER (WHERE o % 4 = 1), '{}'),
         coalesce(array_agg(v::float8 / fz ORDER BY o) FILTER (WHERE o % 4 = 3), '{}'),
         coalesce(array_agg(v::float8 / fm ORDER BY o) FILTER (WHERE o % 4 = 0), '{}')
    INTO xs, ys, zs, ms FROM unnest(r.ints) WITH ORDINALITY u(v, o);
  RETURN geotini._canon(r.prog[1:n - 5], xs, ys, zs, ms, r.prog[n], to_precision,
    CASE WHEN to_z_precision < 0 THEN to_precision ELSE to_z_precision END,
    CASE WHEN to_m_precision < 0 THEN to_precision ELSE to_m_precision END, c, false);
END $$;
COMMENT ON FUNCTION geotini.geotini_canonical(text, integer, integer, integer, text, boolean, bigint, bigint) IS
  'The canonical string for what s decodes to, at the precisions and check given: one string per geometry at those settings.';

-- ---------------------------------------------------------------- the SQL API for binary values (SPEC.md section 23)

-- Each function above has a twin ending in _bytes that writes or reads a
-- binary value as bytea, with the same options. A value has the bits of
-- its string, 8 to a byte; max_length counts its bytes, and its check is a
-- CRC-32C of its bytes, 4 of them for 'full' and 2 for 'short'.

CREATE OR REPLACE FUNCTION geotini.geotini_encode_bytes(geojson jsonb, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS bytea LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  r := geotini._from_json($1);
  RETURN decode(geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, true), 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_bytes(jsonb, integer, integer, integer, text, text) IS
  'Encodes a GeoJSON geometry as a binary value.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_bytes(geojson text, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS bytea LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  IF current_setting('server_version_num')::integer >= 160000 THEN
    IF NOT pg_input_is_valid($1, 'jsonb') THEN PERFORM geotini._raise('INVALID_GEOJSON', false); END IF;
  END IF;
  r := geotini._from_json($1::jsonb);
  RETURN decode(geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, true), 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_bytes(text, integer, integer, integer, text, text) IS
  'Encodes GeoJSON given as text as a binary value.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_wkb_bytes(wkb bytea, "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS bytea LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  r := geotini._from_wkb($1);
  RETURN decode(geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, true), 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_wkb_bytes(bytea, integer, integer, integer, text, text) IS
  'Encodes WKB or EWKB, in either byte order, as a binary value. The SRID is dropped.';

CREATE OR REPLACE FUNCTION geotini.geotini_encode_line_bytes(points float8[], "precision" integer DEFAULT 5,
  z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none', favor text DEFAULT 'default')
RETURNS bytea LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE c integer := geotini._options($2, $3, $4, $6, $5); r record;
BEGIN
  r := geotini._from_rows($1);
  RETURN decode(geotini._canon(r.g, r.xs, r.ys, r.zs, r.ms, r.dims, $2,
    CASE WHEN $3 < 0 THEN $2 ELSE $3 END, CASE WHEN $4 < 0 THEN $2 ELSE $4 END, c, true), 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_encode_line_bytes(float8[], integer, integer, integer, text, text) IS
  'Encodes [lat, lng(, z(, m))] rows, in polyline order, as the binary value of a LineString.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_bytes(value bytea, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(NULL, $1, 0, 0, $2, $3, $4);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.txt::jsonb;
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_bytes(bytea, boolean, bigint, bigint) IS
  'Decodes a binary value to a GeoJSON geometry. max_length counts bytes.';

CREATE OR REPLACE FUNCTION geotini.geotini_try_decode_bytes(value bytea, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(NULL, $1, 0, 0, $2, $3, $4);
BEGIN
  RETURN r.txt::jsonb;
END $$;
COMMENT ON FUNCTION geotini.geotini_try_decode_bytes(bytea, boolean, bigint, bigint) IS
  'Like geotini_decode_bytes, but NULL for a value it refuses.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_line_bytes(value bytea, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS float8[]
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(NULL, $1, 1, 0, $2, $3, $4);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.line;
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_line_bytes(bytea, boolean, bigint, bigint) IS
  'Decodes the binary value of a LineString to [lat, lng(, z(, m))] rows.';

CREATE OR REPLACE FUNCTION geotini.geotini_decode_wkb_bytes(value bytea, srid integer DEFAULT 0, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(NULL, $1, 2, $2, $3, $4, $5);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN decode(r.txt, 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_decode_wkb_bytes(bytea, integer, boolean, bigint, bigint) IS
  'Decodes a binary value to big-endian EWKB, with the SRID when it''s above 0.';

CREATE OR REPLACE FUNCTION geotini.geotini_canonical_bytes(value bytea, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(NULL, $1, 3, 0, $2, $3, $4);
  n integer; qa bigint[]; qb bigint[]; qz bigint[]; qm bigint[];
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  n := array_length(r.prog, 1);
  SELECT coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 1), '{}'), coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 2), '{}'),
         coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 3), '{}'), coalesce(array_agg(v ORDER BY o) FILTER (WHERE o % 4 = 0), '{}')
    INTO qa, qb, qz, qm FROM unnest(r.ints) WITH ORDINALITY u(v, o);
  RETURN decode(geotini._canon_q(r.prog[1:n - 5], qa, qb, qz, qm, r.prog[n], r.prog[n - 4], r.prog[n - 3], r.prog[n - 2],
    r.prog[n - 1], true), 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_canonical_bytes(bytea, boolean, bigint, bigint) IS
  'The canonical value for what a binary value decodes to, at its own precisions and kind of check.';

CREATE OR REPLACE FUNCTION geotini.geotini_canonical_bytes(value bytea, to_precision integer, to_z_precision integer DEFAULT -1,
  to_m_precision integer DEFAULT -1, to_checksum text DEFAULT 'none', checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE
  ml bigint := geotini._limit(max_length, 201326592); mpos bigint := geotini._limit(max_positions, 9223372036854775807);
  c integer := geotini._options(to_precision, to_z_precision, to_m_precision, 'size', to_checksum);
  r record; n integer; f float8; fz float8; fm float8; xs float8[]; ys float8[]; zs float8[]; ms float8[];
BEGIN
  r := geotini._decode(NULL, $1, 3, 0, checksum, ml, mpos);
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  n := array_length(r.prog, 1);
  f := geotini._powf(r.prog[n - 4]); fz := geotini._powf(r.prog[n - 3]); fm := geotini._powf(r.prog[n - 2]);
  SELECT coalesce(array_agg(v::float8 / f ORDER BY o) FILTER (WHERE o % 4 = 2), '{}'),
         coalesce(array_agg(v::float8 / f ORDER BY o) FILTER (WHERE o % 4 = 1), '{}'),
         coalesce(array_agg(v::float8 / fz ORDER BY o) FILTER (WHERE o % 4 = 3), '{}'),
         coalesce(array_agg(v::float8 / fm ORDER BY o) FILTER (WHERE o % 4 = 0), '{}')
    INTO xs, ys, zs, ms FROM unnest(r.ints) WITH ORDINALITY u(v, o);
  RETURN decode(geotini._canon(r.prog[1:n - 5], xs, ys, zs, ms, r.prog[n], to_precision,
    CASE WHEN to_z_precision < 0 THEN to_precision ELSE to_z_precision END,
    CASE WHEN to_m_precision < 0 THEN to_precision ELSE to_m_precision END, c, true), 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_canonical_bytes(bytea, integer, integer, integer, text, boolean, bigint, bigint) IS
  'The canonical value for what a binary value decodes to, at the precisions and check given.';

-- The two conversions (SPEC.md section 23.6). Each decodes what it's given,
-- refuses it with the decoder's code, and computes the other form's check
-- again. max_length counts what's read: characters for geotini_to_bytes,
-- bytes for geotini_from_bytes.
CREATE OR REPLACE FUNCTION geotini.geotini_to_bytes(s text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(s, NULL, 4, 0, checksum, max_length, max_positions);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN decode(r.txt, 'hex');
END $$;
COMMENT ON FUNCTION geotini.geotini_to_bytes(text, boolean, bigint, bigint) IS
  'The binary value of a string: its bits 8 to a byte, with a value''s check if it has one.';

CREATE OR REPLACE FUNCTION geotini.geotini_from_bytes(value bytea, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE r record := geotini._decode(NULL, $1, 4, 0, $2, $3, $4);
BEGIN
  IF r.code IS NOT NULL THEN PERFORM geotini._raise(r.code, true); END IF;
  RETURN r.txt;
END $$;
COMMENT ON FUNCTION geotini.geotini_from_bytes(bytea, boolean, bigint, bigint) IS
  'The string of a binary value: its bits 6 to a character, with a string''s check if it has one.';

-- ---------------------------------------------------------------- text where a value goes

-- A quoted literal has no type until a function takes it, and neither has
-- an untyped parameter that a client sends. With bytea alone they went to
-- bytea, whose escape format reads any text as its characters' bytes, so
-- the characters of a geotini string decoded as a value now and then: the
-- nine of the Point CYlrU1wjl are a valid Polygon (SPEC.md section 23.7).
-- So each function that reads a value has a text twin, which PostgreSQL
-- picks for such input. It takes bytea's hex form, '\x' and hex digits,
-- exactly as bytea reads it, and refuses any other text with NOT_A_BLOB.
-- A value in bytea, or cast to it ($1::bytea), goes to the bytea function.
-- The native extension defines these same functions with the same text.
CREATE OR REPLACE FUNCTION geotini._value(v text) RETURNS bytea
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
BEGIN
  -- E'\\x' is a backslash and an x whatever standard_conforming_strings is.
  IF left(v, 2) = E'\\x' THEN RETURN v::bytea; END IF;
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'geotini: NOT_A_BLOB', DETAIL = 'NOT_A_BLOB',
    HINT = 'a binary value must be bytea, or text in bytea''s hex form: other text is a geotini string, for the functions without _bytes';
END $$;

CREATE OR REPLACE FUNCTION geotini.geotini_decode_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_decode_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_try_decode_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_try_decode_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_decode_line_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS float8[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_decode_line_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_decode_wkb_bytes(value text, srid integer DEFAULT 0, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_decode_wkb_bytes(geotini._value($1), $2, $3, $4, $5) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_canonical_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_canonical_bytes(geotini._value($1), $2, $3, $4) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_canonical_bytes(value text, to_precision integer, to_z_precision integer DEFAULT -1,
  to_m_precision integer DEFAULT -1, to_checksum text DEFAULT 'none', checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS bytea
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_canonical_bytes(geotini._value($1), $2, $3, $4, $5, $6, $7, $8) $$;
CREATE OR REPLACE FUNCTION geotini.geotini_from_bytes(value text, checksum boolean DEFAULT false,
  max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$ SELECT geotini.geotini_from_bytes(geotini._value($1), $2, $3, $4) $$;
COMMENT ON FUNCTION geotini.geotini_decode_bytes(text, boolean, bigint, bigint) IS
  'A binary value given as text, in bytea''s hex form; other text is NOT_A_BLOB. Untyped literals and parameters come here.';

COMMIT;
