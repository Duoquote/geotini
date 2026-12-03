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

\set ON_ERROR_STOP 1
SET client_min_messages = warning;
TRUNCATE geotini_test.failures;

DO $$
DECLARE
  c record; j jsonb; o jsonb; p integer; zp integer; mp integer; cs text; fv text; want text; got text;
  total integer := 0;
BEGIN
  FOR c IN SELECT n, rtrim(line, ',')::jsonb AS j FROM geotini_test.encode_lines WHERE line LIKE '{"kind"%' ORDER BY n LOOP
    j := c.j; o := j -> 'options'; want := j ->> 'string'; total := total + 1;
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
    ELSE
      BEGIN got := geotini.geotini_encode_line(geotini_test.rows(j -> 'input'), p, zp, mp, cs, fv);
      EXCEPTION WHEN OTHERS THEN got := 'ERROR ' || SQLERRM; END;
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('encode line', c.n, got || ' <> ' || want); END IF;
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
    ELSE
      got := geotini_test.code_of(format('SELECT geotini.geotini_decode_line(%L, %s)', s, args));
      IF got IS DISTINCT FROM want THEN INSERT INTO geotini_test.failures VALUES ('invalid decode_line', c.n, s || ': ' || got || ' <> ' || want); END IF;
    END IF;
  END LOOP;
  RAISE NOTICE 'invalid: % cases', total;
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
