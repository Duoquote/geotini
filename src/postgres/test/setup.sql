-- Test helpers for the SQL tests in this folder, in a schema of their own:
-- geotini_test. They work with either implementation installed, native or
-- PL/pgSQL. run-vectors.sh loads this, then the vectors, then vectors.sql.

DROP SCHEMA IF EXISTS geotini_test CASCADE;
CREATE SCHEMA geotini_test;

-- The vector files, one line each; a case is a line that starts with
-- {"kind". Loaded with COPY in CSV mode with quote and delimiter characters
-- that never occur, so every line arrives as it is.
CREATE TABLE geotini_test.encode_lines (n serial PRIMARY KEY, line text);
CREATE TABLE geotini_test.decode_lines (n serial PRIMARY KEY, line text);
CREATE TABLE geotini_test.invalid_lines (n serial PRIMARY KEY, line text);
CREATE TABLE geotini_test.binary_decode_lines (n serial PRIMARY KEY, line text);
CREATE TABLE geotini_test.binary_invalid_lines (n serial PRIMARY KEY, line text);

-- The geotini code of an error: its DETAIL, or the SQLSTATE and message
-- when it isn't one of ours.
CREATE FUNCTION geotini_test.code_of(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE st text; msg text; det text;
BEGIN
  EXECUTE q;
  RETURN 'no error';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
  IF msg = 'geotini: ' || det THEN RETURN det; END IF;
  RETURN st || ' ' || msg;
END $$;

-- Two JSON values are the same: same structure, and every number reads
-- back as the same double, compared bit for bit.
CREATE FUNCTION geotini_test.same(a jsonb, b jsonb) RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE k text; i integer;
BEGIN
  IF jsonb_typeof(a) IS DISTINCT FROM jsonb_typeof(b) THEN RETURN false; END IF;
  IF jsonb_typeof(a) = 'number' THEN
    RETURN float8send(a::float8) = float8send(b::float8);
  ELSIF jsonb_typeof(a) = 'array' THEN
    IF jsonb_array_length(a) <> jsonb_array_length(b) THEN RETURN false; END IF;
    FOR i IN 0 .. jsonb_array_length(a) - 1 LOOP
      IF NOT geotini_test.same(a -> i, b -> i) THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
  ELSIF jsonb_typeof(a) = 'object' THEN
    IF (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(a) x) IS DISTINCT FROM
       (SELECT array_agg(x ORDER BY x) FROM jsonb_object_keys(b) x) THEN RETURN false; END IF;
    FOR k IN SELECT jsonb_object_keys(a) LOOP
      IF NOT geotini_test.same(a -> k, b -> k) THEN RETURN false; END IF;
    END LOOP;
    RETURN true;
  END IF;
  RETURN a = b;
END $$;

-- [[lat, lng, ...], ...] as a two-dimensional float8[].
CREATE FUNCTION geotini_test.rows(j jsonb) RETURNS float8[] LANGUAGE sql IMMUTABLE AS $$
SELECT coalesce(array_agg(ARRAY(SELECT x::float8 FROM jsonb_array_elements(p) WITH ORDINALITY v(x, k) ORDER BY k) ORDER BY o), '{}')
FROM jsonb_array_elements(j) WITH ORDINALITY u(p, o) $$;

-- Bit-for-bit equality of two float8 arrays, shape included.
CREATE FUNCTION geotini_test.same_rows(a float8[], b float8[]) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
SELECT array_dims(a) IS NOT DISTINCT FROM array_dims(b)
  AND (SELECT array_agg(float8send(x) ORDER BY o) FROM unnest(a) WITH ORDINALITY u(x, o))
      IS NOT DISTINCT FROM (SELECT array_agg(float8send(x) ORDER BY o) FROM unnest(b) WITH ORDINALITY u(x, o)) $$;

-- The number of values of a geometry's positions, 2 if it has none.
CREATE FUNCTION geotini_test.dims(g jsonb) RETURNS integer LANGUAGE sql IMMUTABLE AS $$
SELECT coalesce(max(CASE WHEN jsonb_typeof(p) = 'array' THEN jsonb_array_length(p) END), 2) FROM jsonb_path_query(g, 'strict $.**') p
WHERE CASE WHEN jsonb_typeof(p) = 'array' THEN jsonb_typeof(p -> 0) = 'number' ELSE false END $$;

CREATE FUNCTION geotini_test.has_positions(g jsonb) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
SELECT EXISTS (SELECT 1 FROM jsonb_path_query(g, 'strict $.**') p
  WHERE CASE WHEN jsonb_typeof(p) = 'array' THEN jsonb_typeof(p -> 0) = 'number' ELSE false END) $$;

-- A GeoJSON geometry as big-endian EWKB with d values per position, the
-- bytes geotini_decode_wkb writes. An empty Point is all NaN.
CREATE FUNCTION geotini_test.wkb(g jsonb, d integer DEFAULT NULL) RETURNS bytea LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  t text := g ->> 'type'; c jsonb := g -> 'coordinates'; code integer; flags bigint; buf bytea; e jsonb;
BEGIN
  d := coalesce(d, geotini_test.dims(g));
  code := CASE t WHEN 'Point' THEN 1 WHEN 'LineString' THEN 2 WHEN 'Polygon' THEN 3 WHEN 'MultiPoint' THEN 4
    WHEN 'MultiLineString' THEN 5 WHEN 'MultiPolygon' THEN 6 ELSE 7 END;
  flags := CASE d WHEN 3 THEN 2147483648 WHEN 4 THEN 3221225472 ELSE 0 END;
  buf := '\x00'::bytea || substring(int8send(code | flags) from 5);
  IF code = 1 THEN
    IF jsonb_array_length(c) = 0 THEN
      RETURN buf || decode(repeat('7ff8000000000000', d), 'hex');
    END IF;
    RETURN buf || geotini_test.pos(c);
  ELSIF code = 2 THEN
    RETURN buf || geotini_test.seq(c);
  ELSIF code = 3 THEN
    buf := buf || int4send(jsonb_array_length(c));
    FOR e IN SELECT x FROM jsonb_array_elements(c) WITH ORDINALITY u(x, o) ORDER BY o LOOP buf := buf || geotini_test.seq(e); END LOOP;
    RETURN buf;
  ELSIF code = 4 THEN
    buf := buf || int4send(jsonb_array_length(c));
    FOR e IN SELECT x FROM jsonb_array_elements(c) WITH ORDINALITY u(x, o) ORDER BY o LOOP
      buf := buf || geotini_test.wkb(jsonb_build_object('type', 'Point', 'coordinates', e), d);
    END LOOP;
    RETURN buf;
  ELSIF code = 5 THEN
    buf := buf || int4send(jsonb_array_length(c));
    FOR e IN SELECT x FROM jsonb_array_elements(c) WITH ORDINALITY u(x, o) ORDER BY o LOOP
      buf := buf || geotini_test.wkb(jsonb_build_object('type', 'LineString', 'coordinates', e), d);
    END LOOP;
    RETURN buf;
  ELSIF code = 6 THEN
    buf := buf || int4send(jsonb_array_length(c));
    FOR e IN SELECT x FROM jsonb_array_elements(c) WITH ORDINALITY u(x, o) ORDER BY o LOOP
      buf := buf || geotini_test.wkb(jsonb_build_object('type', 'Polygon', 'coordinates', e), d);
    END LOOP;
    RETURN buf;
  END IF;
  buf := buf || int4send(jsonb_array_length(g -> 'geometries'));
  FOR e IN SELECT x FROM jsonb_array_elements(g -> 'geometries') WITH ORDINALITY u(x, o) ORDER BY o LOOP
    buf := buf || geotini_test.wkb(e, d);
  END LOOP;
  RETURN buf;
END $$;

CREATE FUNCTION geotini_test.pos(p jsonb) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
SELECT string_agg(float8send(x::float8), ''::bytea ORDER BY k) FROM jsonb_array_elements(p) WITH ORDINALITY v(x, k) $$;

CREATE FUNCTION geotini_test.seq(c jsonb) RETURNS bytea LANGUAGE sql IMMUTABLE AS $$
SELECT int4send(jsonb_array_length(c)) || coalesce((SELECT string_agg(geotini_test.pos(p), ''::bytea ORDER BY o)
  FROM jsonb_array_elements(c) WITH ORDINALITY u(p, o)), ''::bytea) $$;

-- Rounds half away from zero, exactly, then divides: what decoding an
-- encoded coordinate gives (SPEC.md section 17). Adding 0 turns -0 into 0,
-- as decoding never gives -0.
CREATE FUNCTION geotini_test.q(x float8, p integer) RETURNS float8 LANGUAGE sql IMMUTABLE AS $$
SELECT CASE WHEN v < 0 THEN -(trunc(-v) + CASE WHEN -v - trunc(-v) >= 0.5 THEN 1 ELSE 0 END)
  ELSE trunc(v) + CASE WHEN v - trunc(v) >= 0.5 THEN 1 ELSE 0 END END / (10::float8 ^ p) + 0::float8
FROM (SELECT x * (10::float8 ^ p) AS v) s $$;

CREATE TABLE geotini_test.failures (check_name text, n integer, detail text);
