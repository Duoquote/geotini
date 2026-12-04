-- Every case of ../../../vectors through the SQL API, for whichever
-- implementation is installed in schema geotini. run-vectors.sh loads the
-- files first. Fails (raises) if any case fails.
--
-- encode: every string byte for byte, from jsonb, from GeoJSON text, from
--   WKB (geotini_test.wkb writes the input as EWKB) and, for lines, from
--   float8[] rows.
-- decode: every number compared as a double, bit for bit: the jsonb's
--   numbers read back with ::float8, geotini_decode_line's float8[] values,
--   and geotini_decode_wkb's bytes against float8send of the expected
--   values; and geotini_canonical against the case's canonical string.
-- invalid: the code in the error's DETAIL, from geotini_decode (or
--   geotini_decode_line) and geotini_decode_wkb, and NULL from
--   geotini_try_decode.
-- A decode or invalid case's options (a required check, maxLength,
-- maxPositions) go to every decoder; without them, the defaults.
--
-- Binary values (SPEC.md section 23), the same way through the _value
-- functions: every case's binary field from each encoder byte for byte;
-- decode.json's values from geotini_to_value, decoded by each decoder,
-- converted back with geotini_from_value and given their canonical
-- values; the same for binary-decode.json; the code of every value in
-- binary-invalid.json from each function that reads a value; and the code
-- of every string in invalid.json from geotini_to_value.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;
TRUNCATE geotini_test.failures;

DO $$
DECLARE
  c record; j jsonb; o jsonb; p integer; zp integer; mp integer; cs text; fv text; want text; got text; wantb text;
  total integer := 0;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.encode_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; o := j -> 'options'; want := j ->> 'string'; wantb := j ->> 'binary'; total := total + 1;
    p := (o ->> 'precision')::integer;
    zp := coalesce((o ->> 'zPrecision')::integer, -1); mp := coalesce((o ->> 'mPrecision')::integer, -1);
    cs := coalesce(o ->> 'checksum', 'false'); fv := coalesce(o ->> 'favor', 'default');
    IF j ->> 'kind' = 'geometry' THEN
      BEGIN got := geotini.geotini_encode(j -> 'input', p, zp, mp, cs, fv);
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('encode jsonb', c.n, got || ' <> ' || want); END IF;
      BEGIN got := geotini.geotini_encode((j -> 'input')::text, p, zp, mp, cs, fv);
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('encode text', c.n, got || ' <> ' || want); END IF;
      BEGIN got := geotini.geotini_encode_wkb(geotini_test.wkb(j -> 'input'), p, zp, mp, cs, fv);
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('encode wkb', c.n, got || ' <> ' || want); END IF;
      -- The binary value, from the same three inputs.
      BEGIN got := encode(geotini.geotini_encode_value(j -> 'input', p, zp, mp, cs, fv), 'hex');
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM wantb THEN INSERT INTO geotini_test.failures VALUES ('encode_value jsonb', c.n, got || ' <> ' || wantb); END IF;
      BEGIN got := encode(geotini.geotini_encode_value((j -> 'input')::text, p, zp, mp, cs, fv), 'hex');
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM wantb THEN INSERT INTO geotini_test.failures VALUES ('encode_value text', c.n, got || ' <> ' || wantb); END IF;
      BEGIN got := encode(geotini.geotini_encode_wkb_value(geotini_test.wkb(j -> 'input'), p, zp, mp, cs, fv), 'hex');
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM wantb THEN INSERT INTO geotini_test.failures VALUES ('encode_wkb_value', c.n, got || ' <> ' || wantb); END IF;
    ELSE
      BEGIN got := geotini.geotini_encode_line(geotini_test.rows(j -> 'input'), p, zp, mp, cs, fv);
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('encode line', c.n, got || ' <> ' || want); END IF;
      BEGIN got := encode(geotini.geotini_encode_line_value(geotini_test.rows(j -> 'input'), p, zp, mp, cs, fv), 'hex');
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM wantb THEN INSERT INTO geotini_test.failures VALUES ('encode_line_value', c.n, got || ' <> ' || wantb); END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'encode: % cases', total;
END $$;

DO $$
DECLARE
  c record; j jsonb; s text; gotj jsonb; gotl float8[]; gotw bytea; total integer := 0;
  o jsonb; ck boolean; ml bigint; mpos bigint; want text; got text;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.decode_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; s := j ->> 'string'; total := total + 1;
    o := coalesce(j -> 'options', '{}'); ck := coalesce(o ->> 'checksum', 'false') <> 'false';
    ml := coalesce((o ->> 'maxLength')::bigint, 16777216); mpos := coalesce((o ->> 'maxPositions')::bigint, 1048576);
    want := CASE WHEN j -> 'canonical' = 'true' THEN s ELSE j ->> 'canonical' END;
    BEGIN got := geotini.geotini_canonical(s, ck, ml, mpos);
    EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
    IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('canonical', c.n, s || ': ' || got || ' <> ' || want); END IF;
    IF j ->> 'kind' = 'geometry' THEN
      BEGIN gotj := geotini.geotini_decode(s, ck, ml, mpos);
      EXCEPTION WHEN OTHERS THEN gotj := to_jsonb('ERROR ' || SQLERRM); END;
      IF NOT geotini_test.same(gotj, j -> 'geometry') THEN
        INSERT INTO geotini_test.failures VALUES ('decode jsonb', c.n, s || ': ' || left(gotj::text, 300));
      END IF;
      IF geotini_test.has_positions(j -> 'geometry') THEN
        BEGIN gotw := geotini.geotini_decode_wkb(s, 0, ck, ml, mpos);
        EXCEPTION WHEN OTHERS THEN gotw := convert_to('ERROR ' || SQLERRM, 'UTF8'); END;
        IF gotw IS DISTINCT FROM geotini_test.wkb(j -> 'geometry') THEN
          INSERT INTO geotini_test.failures VALUES ('decode wkb', c.n, s || ': ' || left(encode(gotw, 'hex'), 300));
        END IF;
      END IF;
    ELSE
      BEGIN gotl := geotini.geotini_decode_line(s, ck, ml, mpos);
      EXCEPTION WHEN OTHERS THEN gotl := NULL; RAISE NOTICE 'decode line % %', s, SQLERRM; END;
      IF gotl IS NULL OR NOT geotini_test.same_rows(gotl, geotini_test.rows(j -> 'line')) THEN
        INSERT INTO geotini_test.failures VALUES ('decode line', c.n, s || ': ' || left(gotl::text, 300));
      END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'decode: % cases', total;
END $$;

-- The binary value of a decode case (SPEC.md section 23), with the
-- decoder options given: it decodes to the case's numbers, turns into the
-- case's string, and gives its canonical value. src says which file.
CREATE OR REPLACE FUNCTION geotini_test.check_value(src text, n integer, j jsonb, ck boolean, ml bigint, mpos bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  hx text := j ->> 'binary'; b bytea := decode(j ->> 'binary', 'hex'); s text := j ->> 'string';
  got text; want text; gotj jsonb; gotl float8[]; gotw bytea;
BEGIN
  BEGIN got := geotini.geotini_from_value(b, ck, ml, mpos);
  EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
  IF got IS DISTINCT FROM s THEN INSERT INTO geotini_test.failures VALUES (src || ' from_value', n, hx || ': ' || got || ' <> ' || s); END IF;
  want := CASE WHEN j -> 'canonical' = 'true' THEN hx ELSE j ->> 'canonicalBinary' END;
  BEGIN got := encode(geotini.geotini_canonical_value(b, ck, ml, mpos), 'hex');
  EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
  IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES (src || ' canonical_value', n, hx || ': ' || got || ' <> ' || want); END IF;
  IF j ->> 'kind' = 'geometry' THEN
    BEGIN gotj := geotini.geotini_decode_value(b, ck, ml, mpos);
    EXCEPTION WHEN OTHERS THEN gotj := to_jsonb('ERROR ' || SQLERRM); END;
    IF NOT geotini_test.same(gotj, j -> 'geometry') THEN
      INSERT INTO geotini_test.failures VALUES (src || ' decode_value', n, hx || ': ' || left(gotj::text, 300));
    END IF;
    IF geotini.geotini_try_decode_value(b, ck, ml, mpos) IS NULL THEN
      INSERT INTO geotini_test.failures VALUES (src || ' try_decode_value', n, hx);
    END IF;
    IF geotini_test.has_positions(j -> 'geometry') THEN
      BEGIN gotw := geotini.geotini_decode_wkb_value(b, 0, ck, ml, mpos);
      EXCEPTION WHEN OTHERS THEN gotw := convert_to('ERROR ' || SQLERRM, 'UTF8'); END;
      IF gotw IS DISTINCT FROM geotini_test.wkb(j -> 'geometry') THEN
        INSERT INTO geotini_test.failures VALUES (src || ' decode_wkb_value', n, hx || ': ' || left(encode(gotw, 'hex'), 300));
      END IF;
    END IF;
  ELSE
    BEGIN gotl := geotini.geotini_decode_line_value(b, ck, ml, mpos);
    EXCEPTION WHEN OTHERS THEN gotl := NULL; END;
    IF gotl IS NULL OR NOT geotini_test.same_rows(gotl, geotini_test.rows(j -> 'line')) THEN
      INSERT INTO geotini_test.failures VALUES (src || ' decode_line_value', n, hx || ': ' || left(gotl::text, 300));
    END IF;
  END IF;
END $$;

-- The binary field of every case of decode.json, with the case's options:
-- the value is what geotini_to_value gives for the string, and it decodes,
-- converts back and gives its canonical value.
DO $$
DECLARE
  c record; j jsonb; o jsonb; ck boolean; ml bigint; mpos bigint; got text; total integer := 0;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.decode_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; total := total + 1;
    o := coalesce(j -> 'options', '{}'); ck := coalesce(o ->> 'checksum', 'false') <> 'false';
    ml := coalesce((o ->> 'maxLength')::bigint, 16777216); mpos := coalesce((o ->> 'maxPositions')::bigint, 1048576);
    BEGIN got := encode(geotini.geotini_to_value(j ->> 'string', ck, ml, mpos), 'hex');
    EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
    IF got IS DISTINCT FROM j ->> 'binary' THEN
      INSERT INTO geotini_test.failures VALUES ('decode to_value', c.n, (j ->> 'string') || ': ' || got || ' <> ' || (j ->> 'binary'));
    END IF;
    PERFORM geotini_test.check_value('decode', c.n, j, ck, ml, mpos);
  END LOOP;
  RAISE NOTICE 'decode, binary values: % cases', total;
END $$;

-- binary-decode.json: values that decode under options that are for the
-- value alone. The string turns into the value without them.
DO $$
DECLARE
  c record; j jsonb; o jsonb; ck boolean; ml bigint; mpos bigint; got text; total integer := 0;
  tp integer; tz integer; tm integer; tc text; targets integer := 0;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.binary_decode_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; total := total + 1;
    o := coalesce(j -> 'options', '{}'); ck := coalesce(o ->> 'checksum', 'false') <> 'false';
    ml := coalesce((o ->> 'maxLength')::bigint, 16777216); mpos := coalesce((o ->> 'maxPositions')::bigint, 1048576);
    BEGIN got := encode(geotini.geotini_to_value(j ->> 'string'), 'hex');
    EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
    IF got IS DISTINCT FROM j ->> 'binary' THEN
      INSERT INTO geotini_test.failures VALUES ('binary-decode to_value', c.n, (j ->> 'string') || ': ' || got || ' <> ' || (j ->> 'binary'));
    END IF;
    PERFORM geotini_test.check_value('binary-decode', c.n, j, ck, ml, mpos);
    -- A target, to: the canonical string and value at its settings.
    IF j ? 'to' THEN
      tp := (j -> 'to' ->> 'precision')::integer;
      tz := coalesce((j -> 'to' ->> 'zPrecision')::integer, -1); tm := coalesce((j -> 'to' ->> 'mPrecision')::integer, -1);
      tc := CASE j -> 'to' ->> 'checksum' WHEN 'true' THEN 'full' WHEN 'short' THEN 'short' ELSE 'none' END;
      BEGIN got := geotini.geotini_canonical(j ->> 'string', tp, tz, tm, tc);
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM j ->> 'canonicalTo' THEN
        INSERT INTO geotini_test.failures VALUES ('binary-decode canonical to', c.n, (j ->> 'string') || ': ' || got || ' <> ' || (j ->> 'canonicalTo'));
      END IF;
      BEGIN got := encode(geotini.geotini_canonical_value(decode(j ->> 'binary', 'hex'), tp, tz, tm, tc, ck, ml, mpos), 'hex');
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM j ->> 'canonicalBinaryTo' THEN
        INSERT INTO geotini_test.failures VALUES ('binary-decode canonical_value to', c.n, (j ->> 'binary') || ': ' || got || ' <> ' || (j ->> 'canonicalBinaryTo'));
      END IF;
      targets := targets + 1;
    END IF;
  END LOOP;
  IF targets < 6 THEN INSERT INTO geotini_test.failures VALUES ('binary-decode canonical to', 0, 'only ' || targets || ' cases with a target'); END IF;
  RAISE NOTICE 'binary-decode: % cases, % with a target', total, targets;
END $$;

DO $$
DECLARE
  c record; j jsonb; s text; want text; got text; total integer := 0; o jsonb; args text;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.invalid_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; s := j ->> 'string'; want := j ->> 'code'; total := total + 1;
    o := coalesce(j -> 'options', '{}');
    args := format('%s, %s::bigint, %s::bigint', CASE WHEN coalesce(o ->> 'checksum', 'false') <> 'false' THEN 'true' ELSE 'false' END,
      coalesce(o ->> 'maxLength', '16777216'), coalesce(o ->> 'maxPositions', '1048576'));
    IF j ->> 'kind' = 'geometry' THEN
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode(%L, %s)', s, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('invalid decode', c.n, s || ': ' || got || ' <> ' || want); END IF;
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode_wkb(%L, 0, %s)', s, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('invalid decode_wkb', c.n, s || ': ' || got || ' <> ' || want); END IF;
      got := geotini_test.code_of(format('SELECT geotini.geotini_canonical(%L, %s)', s, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('invalid canonical', c.n, s || ': ' || got || ' <> ' || want); END IF;
      EXECUTE format('SELECT geotini.geotini_try_decode(%L, %s) IS NOT NULL', s, args) INTO STRICT got;
      IF got::boolean THEN INSERT INTO geotini_test.failures VALUES ('invalid try_decode', c.n, s); END IF;
      -- A string that's refused has no binary value.
      got := geotini_test.code_of(format('SELECT geotini.geotini_to_value(%L, %s)', s, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('invalid to_value', c.n, s || ': ' || got || ' <> ' || want); END IF;
    ELSE
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode_line(%L, %s)', s, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('invalid decode_line', c.n, s || ': ' || got || ' <> ' || want); END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'invalid: % cases', total;
END $$;

-- binary-invalid.json: every value refused with its code by every function
-- that reads a value, and NULL from geotini_try_decode_value.
DO $$
DECLARE
  c record; j jsonb; v text; want text; got text; total integer := 0; o jsonb; args text;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.binary_invalid_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; v := '\x' || (j ->> 'binary'); want := j ->> 'code'; total := total + 1;
    o := coalesce(j -> 'options', '{}');
    args := format('%s, %s::bigint, %s::bigint', CASE WHEN coalesce(o ->> 'checksum', 'false') <> 'false' THEN 'true' ELSE 'false' END,
      coalesce(o ->> 'maxLength', '16777216'), coalesce(o ->> 'maxPositions', '1048576'));
    IF j ->> 'kind' = 'geometry' THEN
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode_value(%L::bytea, %s)', v, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('binary-invalid decode_value', c.n, v || ': ' || got || ' <> ' || want); END IF;
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode_wkb_value(%L::bytea, 0, %s)', v, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('binary-invalid decode_wkb_value', c.n, v || ': ' || got || ' <> ' || want); END IF;
      got := geotini_test.code_of(format('SELECT geotini.geotini_canonical_value(%L::bytea, %s)', v, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('binary-invalid canonical_value', c.n, v || ': ' || got || ' <> ' || want); END IF;
      got := geotini_test.code_of(format('SELECT geotini.geotini_from_value(%L::bytea, %s)', v, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('binary-invalid from_value', c.n, v || ': ' || got || ' <> ' || want); END IF;
      EXECUTE format('SELECT geotini.geotini_try_decode_value(%L::bytea, %s) IS NOT NULL', v, args) INTO STRICT got;
      IF got::boolean THEN INSERT INTO geotini_test.failures VALUES ('binary-invalid try_decode_value', c.n, v); END IF;
    ELSE
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode_line_value(%L::bytea, %s)', v, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('binary-invalid decode_line_value', c.n, v || ': ' || got || ' <> ' || want); END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'binary-invalid: % cases', total;
END $$;

\pset footer off
SELECT geotini.geotini_version() AS implementation, current_setting('server_version') AS postgres;
SELECT check_name, count(*) AS failed, min(n) AS first_line FROM geotini_test.failures GROUP BY 1 ORDER BY 1;
SELECT check_name, n, left(detail, 200) AS detail FROM geotini_test.failures ORDER BY n, check_name LIMIT 20;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM geotini_test.failures) THEN
    RAISE EXCEPTION '% vector checks failed', (SELECT count(*) FROM geotini_test.failures);
  END IF;
END $$;
SELECT 'every vector passes' AS result;
