-- The geotini installed in schema geotini against the JavaScript package,
-- on the cases jsdiff.mjs writes (random geometries and damaged strings).
-- jsdiff.sh loads them into geotini_test.jsdiff_lines after setup.sql.
-- Fails (raises) if any case differs.
--
-- enc: the same string from geotini_encode (jsonb), geotini_encode_wkb
--   and, for a LineString, geotini_encode_line, all with favor 'size'.
-- dec: with the case's decoder options, geotini_decode gives the same
--   doubles bit for bit, or the same code; so do geotini_decode_line and
--   geotini_canonical, without a target and with the case's target, and
--   geotini_to_value gives the same value or code.
-- enc, binary values: the same value from geotini_encode_value,
--   geotini_encode_wkb_value and geotini_encode_line_value.
-- decb: a binary value with decoder options, through
--   geotini_decode_value, geotini_try_decode_value,
--   geotini_decode_line_value, geotini_from_value and
--   geotini_canonical_value, without a target and with one.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;
TRUNCATE geotini_test.failures;

-- The result of a query as text, the code of a string it refuses, or the
-- SQLSTATE and message of any other error.
CREATE OR REPLACE FUNCTION geotini_test.code_of_text(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text; st text; msg text; det text;
BEGIN
  EXECUTE q INTO r;
  RETURN r;
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
  IF st = '22P02' AND msg = 'geotini: ' || det THEN RETURN det; END IF;
  RETURN st || ' ' || msg;
END $$;

DO $$
DECLARE
  c record; j jsonb; o jsonb; args text; want text; got text; gotj jsonb; gotl float8[]; t jsonb; targs text;
  encoded integer := 0; decoded integer := 0; values integer := 0; gotb boolean;
BEGIN
  FOR c IN SELECT n, line::jsonb AS j FROM geotini_test.jsdiff_lines WHERE line LIKE '{%' ORDER BY n LOOP
    j := c.j;
    IF j ->> 'k' = 'enc' THEN
      o := j -> 'options'; want := j ->> 'string'; encoded := encoded + 1;
      args := format('%s, %s, %s, %L, %L', o ->> 'precision', coalesce(o ->> 'zPrecision', '-1'), coalesce(o ->> 'mPrecision', '-1'),
        coalesce(o ->> 'checksum', 'false'), 'size');
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_encode(%L::jsonb, %s)', j -> 'input', args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff encode', c.n, got || ' <> ' || want); END IF;
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_encode_wkb(%L::bytea, %s)', geotini_test.wkb(j -> 'input'), args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff encode_wkb', c.n, got || ' <> ' || want); END IF;
      IF j -> 'input' ->> 'type' = 'LineString' THEN
        got := geotini_test.code_of_text(format('SELECT geotini.geotini_encode_line(%L::float8[], %s)',
          geotini_test.rows((SELECT coalesce(jsonb_agg(jsonb_build_array(u.p -> 1, u.p -> 0) || (u.p - 0 - 0) ORDER BY u.o), '[]')
            FROM jsonb_array_elements(j -> 'input' -> 'coordinates') WITH ORDINALITY u(p, o))), args));
        IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff encode_line', c.n, got || ' <> ' || want); END IF;
      END IF;
      -- The canonical value, from the same inputs.
      want := j ->> 'binary';
      got := geotini_test.code_of_text(format('SELECT encode(geotini.geotini_encode_value(%L::jsonb, %s), ''hex'')', j -> 'input', args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff encode_value', c.n, got || ' <> ' || want); END IF;
      got := geotini_test.code_of_text(format('SELECT encode(geotini.geotini_encode_wkb_value(%L::bytea, %s), ''hex'')', geotini_test.wkb(j -> 'input'), args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff encode_wkb_value', c.n, got || ' <> ' || want); END IF;
      IF j -> 'input' ->> 'type' = 'LineString' THEN
        got := geotini_test.code_of_text(format('SELECT encode(geotini.geotini_encode_line_value(%L::float8[], %s), ''hex'')',
          geotini_test.rows((SELECT coalesce(jsonb_agg(jsonb_build_array(u.p -> 1, u.p -> 0) || (u.p - 0 - 0) ORDER BY u.o), '[]')
            FROM jsonb_array_elements(j -> 'input' -> 'coordinates') WITH ORDINALITY u(p, o))), args));
        IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff encode_line_value', c.n, got || ' <> ' || want); END IF;
      END IF;
    ELSIF j ->> 'k' = 'decb' THEN
      -- A binary value: the same checks through the _value functions, and
      -- geotini_from_value.
      o := coalesce(j -> 'options', '{}'); values := values + 1;
      args := format('%L::bytea, %s, %s::bigint, %s::bigint', '\x' || (j ->> 'value'), CASE WHEN o ? 'checksum' THEN 'true' ELSE 'false' END,
        coalesce(o ->> 'maxLength', '16777216'), coalesce(o ->> 'maxPositions', '1048576'));
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_decode_value(%s)::text', args));
      IF j ->> 'code' IS NOT NULL THEN
        IF got IS DISTINCT FROM j ->> 'code' THEN
          INSERT INTO geotini_test.failures VALUES ('jsdiff decode_value', c.n, (j ->> 'value') || ': ' || left(got, 200) || ' <> ' || (j ->> 'code'));
        END IF;
      ELSIF got IS NULL OR got NOT LIKE '{%' OR NOT geotini_test.same(got::jsonb, j -> 'geometry') THEN
        INSERT INTO geotini_test.failures VALUES ('jsdiff decode_value', c.n, (j ->> 'value') || ': ' || left(got, 200) || ' <> ' || left(j ->> 'geometry', 200));
      END IF;
      EXECUTE format('SELECT geotini.geotini_try_decode_value(%s) IS NULL', args) INTO gotb;
      IF gotb IS DISTINCT FROM (j ->> 'code' IS NOT NULL) THEN
        INSERT INTO geotini_test.failures VALUES ('jsdiff try_decode_value', c.n, j ->> 'value');
      END IF;
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_decode_line_value(%s)::text', args));
      IF j ->> 'lineCode' IS NOT NULL THEN
        IF got IS DISTINCT FROM j ->> 'lineCode' THEN
          INSERT INTO geotini_test.failures VALUES ('jsdiff decode_line_value', c.n, (j ->> 'value') || ': ' || left(got, 200) || ' <> ' || (j ->> 'lineCode'));
        END IF;
      ELSIF got IS NULL OR got NOT LIKE '{%' OR NOT geotini_test.same_rows(got::float8[], geotini_test.rows(j -> 'line')) THEN
        INSERT INTO geotini_test.failures VALUES ('jsdiff decode_line_value', c.n, (j ->> 'value') || ': ' || left(got, 200) || ' <> ' || left(j ->> 'line', 200));
      END IF;
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_from_value(%s)', args));
      want := coalesce(j ->> 'string', j ->> 'stringCode');
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff from_value', c.n, (j ->> 'value') || ': ' || got || ' <> ' || want); END IF;
      got := geotini_test.code_of_text(format('SELECT encode(geotini.geotini_canonical_value(%s), ''hex'')', args));
      want := coalesce(j ->> 'canonical', j ->> 'canonicalCode');
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff canonical_value', c.n, (j ->> 'value') || ': ' || got || ' <> ' || want); END IF;
      t := j -> 'to';
      targs := format('%L::bytea, %s, %s, %s, %L, %s, %s::bigint, %s::bigint', '\x' || (j ->> 'value'), t ->> 'precision',
        coalesce(t ->> 'zPrecision', '-1'), coalesce(t ->> 'mPrecision', '-1'), coalesce(t ->> 'checksum', 'false'),
        CASE WHEN o ? 'checksum' THEN 'true' ELSE 'false' END, coalesce(o ->> 'maxLength', '16777216'), coalesce(o ->> 'maxPositions', '1048576'));
      got := geotini_test.code_of_text(format('SELECT encode(geotini.geotini_canonical_value(%s), ''hex'')', targs));
      want := coalesce(j ->> 'canonicalTo', j ->> 'canonicalToCode');
      IF want IS NULL AND got LIKE '22023 %' THEN got := NULL; END IF;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff canonical_value to', c.n, (j ->> 'value') || ' ' || t::text || ': ' || got || ' <> ' || coalesce(want, 'an encoder error')); END IF;
    ELSE
      o := coalesce(j -> 'options', '{}'); decoded := decoded + 1;
      args := format('%s, %s::bigint, %s::bigint', CASE WHEN o ? 'checksum' THEN 'true' ELSE 'false' END,
        coalesce(o ->> 'maxLength', '16777216'), coalesce(o ->> 'maxPositions', '1048576'));
      -- decode
      BEGIN
        EXECUTE format('SELECT geotini.geotini_decode(%L, %s)', j ->> 'string', args) INTO gotj;
        IF j ->> 'code' IS NOT NULL OR NOT geotini_test.same(gotj, j -> 'geometry') THEN
          INSERT INTO geotini_test.failures VALUES ('jsdiff decode', c.n, (j ->> 'string') || ': ' || left(gotj::text, 200)
            || ' <> ' || coalesce(j ->> 'code', left(j ->> 'geometry', 200)));
        END IF;
      EXCEPTION WHEN invalid_text_representation THEN
        GET STACKED DIAGNOSTICS got = PG_EXCEPTION_DETAIL;
        IF got IS DISTINCT FROM j ->> 'code' THEN
          INSERT INTO geotini_test.failures VALUES ('jsdiff decode', c.n, (j ->> 'string') || ': ' || got || ' <> ' || coalesce(j ->> 'code', 'a geometry'));
        END IF;
      END;
      -- decode_line
      BEGIN
        EXECUTE format('SELECT geotini.geotini_decode_line(%L, %s)', j ->> 'string', args) INTO gotl;
        IF j ->> 'lineCode' IS NOT NULL OR NOT geotini_test.same_rows(gotl, geotini_test.rows(j -> 'line')) THEN
          INSERT INTO geotini_test.failures VALUES ('jsdiff decode_line', c.n, (j ->> 'string') || ': ' || left(gotl::text, 200)
            || ' <> ' || coalesce(j ->> 'lineCode', left(j ->> 'line', 200)));
        END IF;
      EXCEPTION WHEN invalid_text_representation THEN
        GET STACKED DIAGNOSTICS got = PG_EXCEPTION_DETAIL;
        IF got IS DISTINCT FROM j ->> 'lineCode' THEN
          INSERT INTO geotini_test.failures VALUES ('jsdiff decode_line', c.n, (j ->> 'string') || ': ' || got || ' <> ' || coalesce(j ->> 'lineCode', 'a line'));
        END IF;
      END;
      -- canonical, without a target and with one
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_canonical(%L, %s)', j ->> 'string', args));
      want := coalesce(j ->> 'canonical', j ->> 'canonicalCode');
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff canonical', c.n, (j ->> 'string') || ': ' || got || ' <> ' || want); END IF;
      t := j -> 'to';
      targs := format('%s, %s, %s, %L', t ->> 'precision', coalesce(t ->> 'zPrecision', '-1'), coalesce(t ->> 'mPrecision', '-1'),
        coalesce(t ->> 'checksum', 'false'));
      got := geotini_test.code_of_text(format('SELECT geotini.geotini_canonical(%L, %s, %s)', j ->> 'string', targs, args));
      want := coalesce(j ->> 'canonicalTo', j ->> 'canonicalToCode');
      -- A target the geometry doesn't fit is an encoder's error in SQL, a
      -- RangeError in JavaScript, which has no code.
      IF want IS NULL AND got LIKE '22023 %' THEN got := NULL; END IF;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff canonical to', c.n, (j ->> 'string') || ' ' || t::text || ': ' || got || ' <> ' || coalesce(want, 'an encoder error')); END IF;
      -- to_value
      got := geotini_test.code_of_text(format('SELECT encode(geotini.geotini_to_value(%L, %s), ''hex'')', j ->> 'string', args));
      want := coalesce(j ->> 'toValue', j ->> 'toValueCode');
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('jsdiff to_value', c.n, (j ->> 'string') || ': ' || got || ' <> ' || want); END IF;
    END IF;
  END LOOP;
  RAISE WARNING 'jsdiff: % geometries encoded, % strings and % values decoded', encoded, decoded, values;
END $$;

\pset footer off
SELECT check_name, count(*) AS failed, min(n) AS first_line FROM geotini_test.failures GROUP BY 1 ORDER BY 1;
SELECT check_name, n, left(detail, 300) AS detail FROM geotini_test.failures ORDER BY n, check_name LIMIT 20;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM geotini_test.failures) THEN
    RAISE EXCEPTION '% checks against JavaScript failed', (SELECT count(*) FROM geotini_test.failures);
  END IF;
END $$;
SELECT 'geotini agrees with JavaScript' AS result;
