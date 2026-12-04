-- The options of the SQL API and what a decoder may reserve, for whichever
-- implementation is installed in schema geotini. Run after setup.sql.
-- Fails (raises) on the first wrong result.
--
-- 1. Options that aren't one of their values are refused with 22023 before
--    anything else, the empty string included; -1 is no limit.
-- 2. maxLength comes before the characters are looked at.
-- 3. geotini_canonical with and without a target.
-- 4. Decompression bombs (SPEC.md section 15): a LineString whose count
--    passes the bounds rule and is refused right after. With the default
--    limit it's LIMIT_EXCEEDED at the count. With no limit, geotini_decode
--    and geotini_decode_line must not reserve rows for the count: the
--    backend's peak memory (VmHWM, Linux only) may grow by at most 64 MB
--    for a 1 MB string, in 2, 3 and 4 dimensions. Reserving the count
--    would take 384 to 768 MB.
-- 5. The same for binary values (SPEC.md section 23), with max_length in
--    bytes, the conversions both ways, and quoted literals: each goes to
--    the function of its name, and text and bytea never meet.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;

CREATE OR REPLACE FUNCTION geotini_test.expect(q text, want text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE r text; st text; msg text; det text; got text;
BEGIN
  BEGIN
    EXECUTE q INTO r;
    got := coalesce(r, 'NULL');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
    got := CASE WHEN msg = 'geotini: ' || det THEN st || ' ' || det ELSE st || ' ' || msg END;
  END;
  IF got IS DISTINCT FROM want THEN RAISE EXCEPTION '% gave %, not %', q, got, want; END IF;
END $$;

DO $$
DECLARE q text;
BEGIN
  -- Encoder options, in the order they're checked.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('nonsense'::text, 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, favor => 'fast')$q$, '22023 INVALID_OPTION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, -2)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, m_precision => 16)$q$, '22023 INVALID_PRECISION');
  FOREACH q IN ARRAY ARRAY['yes', 'None', '', 'on', '1'] LOOP
    PERFORM geotini_test.expect(format($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, checksum => %L)$q$, q),
      '22023 INVALID_OPTION');
  END LOOP;
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_line('{}'::float8[], checksum => 'bad')$q$, '22023 INVALID_OPTION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_wkb('\x00'::bytea, checksum => 'bad')$q$, '22023 INVALID_OPTION');
  -- The three kinds of check, and their JavaScript spellings.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, checksum => 'none')$q$, 'A');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, checksum => 'false')$q$, 'A');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, checksum => 'short')$q$, '4KCa5');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, checksum => 'full')$q$, '4KETTIlew');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, 5, checksum => 'true')$q$, '4KETTIlew');
  -- favor 'size' writes the canonical string (SPEC.md 20.3). The other
  -- settings aren't normative: the native extension writes another valid
  -- string with them, the PL/pgSQL version the canonical one. Either way
  -- its canonical string is that one.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode('{"type":"Polygon","coordinates":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}'::jsonb, favor => 'size')$q$,
    'TKxjLqBqz8ABYgECRc8-ULQIUA');
  FOREACH q IN ARRAY ARRAY['default', 'speed'] LOOP
    PERFORM geotini_test.expect(format($q$SELECT geotini.geotini_canonical(geotini.geotini_encode('{"type":"Polygon","coordinates":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}'::jsonb, favor => %L))$q$, q),
      'TKxjLqBqz8ABYgECRc8-ULQIUA');
  END LOOP;

  -- Decoder options come before the string, the empty one included.
  FOREACH q IN ARRAY ARRAY['geotini_decode(%L, max_length => -2)', 'geotini_decode(%L, max_positions => -2)',
      'geotini_try_decode(%L, max_length => -2)', 'geotini_decode_line(%L, max_positions => -3)',
      'geotini_decode_wkb(%L, 0, max_length => -2)', 'geotini_canonical(%L, max_positions => -2)',
      'geotini_canonical(%L, 5, max_length => -2)', 'geotini_canonical(%L, 16, max_length => -2)'] LOOP
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, ''), '22023 INVALID_OPTION');
  END LOOP;
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('', 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('', 5, to_checksum => 'bad')$q$, '22023 INVALID_OPTION');
  -- -1 is no limit; 0 is a limit.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('IQ', max_length => -1, max_positions => -1)::text$q$, '{"type": "LineString", "coordinates": []}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('IQ', max_positions => 2)::text$q$, '{"type": "LineString", "coordinates": []}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('IQ', max_positions => 1)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_try_decode('IQ', max_positions => 1)::text$q$, 'NULL');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_line('IQ', max_positions => 1)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('IQ', max_positions => 0)::text$q$, '22P02 LIMIT_EXCEEDED');
  -- maxLength first of all: before BAD_CHARACTER; the empty string is
  -- TRUNCATED at any limit.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('I+', max_length => 1)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('I+', max_length => 2)::text$q$, '22P02 BAD_CHARACTER');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('', max_length => 0)::text$q$, '22P02 TRUNCATED');
  -- A required check.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('DZqSC6hPP', true)::text$q$, '22P02 CHECKSUM');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('4MDgMjBBSydNArK', true)::text$q$, '{"type": "Point", "coordinates": [13.404954, 52.520008]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('4MFgMjBBSydNAh6svhg', true)::text$q$, '{"type": "Point", "coordinates": [13.404954, 52.520008]}');

  -- canonical: the string's own settings, or a target's.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA')$q$, 'TKxjLqBqz8ABYgECRc8-ULQIUA');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('TKxjLqBqz8ABYgECRc8-ULQIUA')$q$, 'TKxjLqBqz8ABYgECRc8-ULQIUA');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('4MDgMjBBSydNArK')$q$, '4MDgMjBBSydNArK');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('4MDgMjBBSydNArK', 6)$q$, 'HAZGCClk6a');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('4MDgMjBBSydNArK', 6, to_checksum => 'full')$q$, '4MFgMjBBSydNAh6svhg');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('HAZGCClk6a', 5)$q$, 'DZqSC6hPP');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('4MQLAZGCClk6aKrI', 6)$q$,
    geotini.geotini_encode('{"type":"Point","coordinates":[13.404954,52.520008,34.5]}'::jsonb, 6));
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('4MQLAZGCClk6aKrI', 6, 1)$q$, '4MQLAZGCClk6aKrI');
  -- A target the geometry doesn't fit fails like geotini_encode.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('D2QXD4XuAA', 15)$q$, '22023 COORDINATE_TOO_LARGE');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical('DZqSC6hPP', 5, max_positions => 1)$q$, '22P02 LIMIT_EXCEEDED');
  RAISE WARNING 'limits: options, limits and canonical pass';
END $$;

-- The SQLSTATE of a statement, or 'no error'.
CREATE OR REPLACE FUNCTION geotini_test.sqlstate_of(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  EXECUTE q;
  RETURN 'no error';
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE;
  RETURN st;
END $$;

-- Binary values (SPEC.md section 23): the same options, checked the same
-- way, with max_length counting bytes.
DO $$
DECLARE q text;
BEGIN
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb, 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_value('nonsense'::text, 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb, 5, favor => 'fast')$q$, '22023 INVALID_OPTION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb, 5, m_precision => 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_line_value('{}'::float8[], checksum => 'bad')$q$, '22023 INVALID_OPTION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_wkb_value('\x00'::bytea, checksum => 'bad')$q$, '22023 INVALID_OPTION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_wkb_value('\x00'::bytea)$q$, '22023 INVALID_WKB');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_value('[1,2]'::jsonb)$q$, '22023 INVALID_GEOJSON');
  -- Each kind of check is the value's own: 4 bytes for 'full', 2 for
  -- 'short', and the value of the string written with the same setting.
  FOREACH q IN ARRAY ARRAY['none', 'false', 'short', 'full', 'true'] LOOP
    PERFORM geotini_test.expect(format($q$SELECT encode(geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb, checksum => %L), 'hex')$q$, q),
      encode(geotini.geotini_to_value(geotini.geotini_encode('{"type":"Point","coordinates":[]}'::jsonb, checksum => q)), 'hex'));
  END LOOP;
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb), 'hex')$q$, '00');
  PERFORM geotini_test.expect($q$SELECT length(geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb, checksum => 'short'))::text$q$, '5');
  PERFORM geotini_test.expect($q$SELECT length(geotini.geotini_encode_value('{"type":"Point","coordinates":[]}'::jsonb, checksum => 'full'))::text$q$, '7');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_encode_value('{"type":"Polygon","coordinates":[[[0,0],[0.001,0],[0.001,0.001],[0,0.001],[0,0]],[[0.0002,0.0002],[0.0004,0.0002],[0.0004,0.0004],[0.0002,0.0002]]]}'::jsonb, favor => 'size'), 'hex')$q$,
    '4cac632ea06acfc00162010245cf3e50b40850');

  -- Decoder options before the value, the empty one included.
  FOREACH q IN ARRAY ARRAY['geotini_decode_value(%L, max_length => -2)', 'geotini_decode_value(%L, max_positions => -2)',
      'geotini_try_decode_value(%L, max_length => -2)', 'geotini_decode_line_value(%L, max_positions => -3)',
      'geotini_decode_wkb_value(%L, 0, max_length => -2)', 'geotini_canonical_value(%L, max_positions => -2)',
      'geotini_canonical_value(%L, 5, max_length => -2)', 'geotini_canonical_value(%L, 16, max_length => -2)',
      'geotini_from_value(%L, max_length => -2)'] LOOP
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, '\x'::bytea), '22023 INVALID_OPTION');
  END LOOP;
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_to_value('', max_positions => -2)$q$, '22023 INVALID_OPTION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical_value('\x'::bytea, 16)$q$, '22023 INVALID_PRECISION');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical_value('\x'::bytea, 5, to_checksum => 'bad')$q$, '22023 INVALID_OPTION');
  -- max_length counts bytes, first of all; the empty value is TRUNCATED.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c'::bytea, max_length => 6)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c'::bytea, max_length => 7)::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\xffff'::bytea, max_length => 1)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x'::bytea, max_length => 0)::text$q$, '22P02 TRUNCATED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x2100'::bytea, max_length => -1, max_positions => -1)::text$q$, '{"type": "LineString", "coordinates": []}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x21'::bytea)::text$q$, '22P02 TRUNCATED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x2100'::bytea, max_positions => 2)::text$q$, '{"type": "LineString", "coordinates": []}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x2100'::bytea, max_positions => 1)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_try_decode_value('\x2100'::bytea, max_positions => 1)::text$q$, 'NULL');
  -- The conversions: max_length counts what's read, and nothing limits
  -- what comes out.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_from_value('\x0d9a920ba84f3c'::bytea, max_length => 7)$q$, 'DZqSC6hPP');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_from_value('\x0d9a920ba84f3c'::bytea, max_length => 6)$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_to_value('DZqSC6hPP', max_length => 9), 'hex')$q$, '0d9a920ba84f3c');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_to_value('DZqSC6hPP', max_length => 8)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_to_value('DZqSC6hP')::text$q$, '22P02 TRUNCATED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_to_value('DZqSC6hP*')::text$q$, '22P02 BAD_CHARACTER');
  -- The check is computed again for the other form.
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_to_value('4MFgMjBBSydNAh6svhg', true), 'hex')$q$, 'e0c1603230414b274d00803f65f9');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_to_value('4MDgMjBBSydNArK', true), 'hex')$q$, 'e0c0e03230414b274d004000');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_from_value('\xe0c1603230414b274d00803f65f9'::bytea, true)$q$, '4MFgMjBBSydNAh6svhg');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_from_value('\xe0c1603230414b274d00803f65f8'::bytea)$q$, '22P02 CHECKSUM');
  -- A required check.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c'::bytea, true)::text$q$, '22P02 CHECKSUM');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\xe0c0e03230414b274d004000'::bytea, true)::text$q$, '{"type": "Point", "coordinates": [13.404954, 52.520008]}');
  -- canonical values, at the value's own settings or a target's.
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value(geotini.geotini_to_value('TKxjLqBqz8AWAhCAYVzz5RyEHA')), 'hex')$q$, '4cac632ea06acfc00162010245cf3e50b40850');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value('\xe0c0e03230414b274d004000'::bytea), 'hex')$q$, 'e0c0e03230414b274d004000');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value('\xe0c0e03230414b274d004000'::bytea, 6), 'hex')$q$, '1c0646082964e9a0');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value('\xe0c0e03230414b274d004000'::bytea, 6, to_checksum => 'full'), 'hex')$q$, 'e0c1603230414b274d00803f65f9');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value('\x1c0646082964e9a0'::bytea, 5), 'hex')$q$, '0d9a920ba84f3c');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical_value(geotini.geotini_to_value('D2QXD4XuAA'), 15)::text$q$, '22023 COORDINATE_TOO_LARGE');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_canonical_value('\x0d9a920ba84f3c'::bytea, 5, max_positions => 1)::text$q$, '22P02 LIMIT_EXCEEDED');

  -- A quoted literal is of no type until a function takes it, and there's
  -- one function of each name for each form: each literal goes to the
  -- one with its name, never ambiguously. bytea reads '\x..' as hex.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c')::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_try_decode_value('\x0d9a920ba84f3c')::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_line_value('\x2100')::text$q$, '{}');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_decode_wkb_value('\x0d9a920ba84f3c'), 'hex')$q$,
    encode(geotini.geotini_decode_wkb('DZqSC6hPP'), 'hex'));
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value('\x0d9a920ba84f3c'), 'hex')$q$, '0d9a920ba84f3c');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_canonical_value('\x0d9a920ba84f3c', 6), 'hex')$q$,
    encode(geotini.geotini_to_value(geotini.geotini_canonical('DZqSC6hPP', 6)), 'hex'));
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_from_value('\x0d9a920ba84f3c')$q$, 'DZqSC6hPP');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_to_value('DZqSC6hPP'), 'hex')$q$, '0d9a920ba84f3c');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_encode_value('{"type":"Point","coordinates":[13.40495,52.52001]}'), 'hex')$q$, '0d9a920ba84f3c');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_encode_line_value('{{38.5,-120.2},{40.7,-120.95},{43.252,-126.453}}'), 'hex')$q$,
    '2573bdb601e36600093adb0249ef8a260140a380');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_encode_wkb_value(geotini.geotini_decode_wkb('DZqSC6hPP')), 'hex')$q$, '0d9a920ba84f3c');
  -- The functions without _value take such a literal as text, and a
  -- backslash isn't base64url.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('\x0d9a920ba84f3c')::text$q$, '22P02 BAD_CHARACTER');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode('CYlrU1wjl') ->> 'type'$q$, 'Point');
  -- A string typed as bytea finds no function: PostgreSQL has no implicit
  -- cast from bytea to text.
  FOREACH q IN ARRAY ARRAY['geotini_to_value(%L::bytea)', 'geotini_decode(%L::bytea)', 'geotini_try_decode(%L::bytea)',
      'geotini_decode_line(%L::bytea)', 'geotini_decode_wkb(%L::bytea)', 'geotini_canonical(%L::bytea)', 'geotini_canonical(%L::bytea, 6)'] LOOP
    IF geotini_test.sqlstate_of('SELECT geotini.' || format(q, 'DZqSC6hPP')) <> '42883' THEN
      RAISE EXCEPTION '% found a function', format(q, 'DZqSC6hPP');
    END IF;
  END LOOP;
  RAISE WARNING 'limits: binary values: options, limits, conversions, canonical values and literals pass';
END $$;

-- What a statement gives, the way expect() writes it.
CREATE OR REPLACE FUNCTION geotini_test.result_of(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text; st text; msg text; det text;
BEGIN
  EXECUTE q INTO r;
  RETURN coalesce(r, 'NULL');
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
  RETURN CASE WHEN msg = 'geotini: ' || det THEN st || ' ' || det ELSE st || ' ' || msg END;
END $$;

-- Text where a value goes. A quoted literal, an untyped parameter of a
-- prepared statement or a client's query, and a text column all reach the
-- text twin of each function that reads a value. It takes the hex form
-- '\x...' as bytea does and refuses any other text with NOT_A_BLOB.
-- Without it a literal went to bytea, whose escape format reads a string's
-- characters as bytes: the nine of the Point CYlrU1wjl make a valid Polygon
-- (SPEC.md section 23.7), and that decoded without an error.
DO $$
DECLARE q text;
BEGIN
  -- Both forms have the same text twins, with the same arguments.
  FOREACH q IN ARRAY ARRAY['geotini_decode_value(text,boolean,bigint,bigint)', 'geotini_try_decode_value(text,boolean,bigint,bigint)',
      'geotini_decode_line_value(text,boolean,bigint,bigint)', 'geotini_decode_wkb_value(text,integer,boolean,bigint,bigint)',
      'geotini_canonical_value(text,boolean,bigint,bigint)', 'geotini_canonical_value(text,integer,integer,integer,text,boolean,bigint,bigint)',
      'geotini_from_value(text,boolean,bigint,bigint)'] LOOP
    IF to_regprocedure('geotini.' || q) IS NULL THEN RAISE EXCEPTION 'no function %', q; END IF;
  END LOOP;
  FOREACH q IN ARRAY ARRAY['geotini_decode_value(%L)::text', 'geotini_try_decode_value(%L)::text', 'geotini_decode_line_value(%L)::text',
      'geotini_decode_wkb_value(%L)::text', 'geotini_canonical_value(%L)::text', 'geotini_canonical_value(%L, 6)::text', 'geotini_from_value(%L)',
      'geotini_decode_value(%L::text)::text', 'geotini_try_decode_value(%L::text)::text', 'geotini_decode_line_value(%L::text)::text',
      'geotini_decode_wkb_value(%L::text)::text', 'geotini_canonical_value(%L::text)::text', 'geotini_canonical_value(%L::text, 6)::text',
      'geotini_from_value(%L::text)', 'geotini_decode_value(%L, checksum => true)::text', 'geotini_decode_wkb_value(%L, srid => 4326)::text',
      'geotini_canonical_value(%L, to_precision => 6, to_checksum => ''full'')::text'] LOOP
    -- the characters of a string, of other text, and bytea's escape format
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, 'CYlrU1wjl'), '22023 NOT_A_BLOB');
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, 'DZqSC6hPP'), '22023 NOT_A_BLOB');
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, ''), '22023 NOT_A_BLOB');
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, 'x0d9a'), '22023 NOT_A_BLOB');
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, '\\x0d9a'), '22023 NOT_A_BLOB');
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, '\015\232'), '22023 NOT_A_BLOB');
    -- and the hex form, which bytea reads: here a value, its ...::bytea
    -- twin gives the same, and bad hex is bytea's own error.
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, '\x0d9a920ba84f3c'),
      geotini_test.result_of('SELECT geotini.' || format(replace(q, '%L', '%L::bytea'), '\x0d9a920ba84f3c')));
    PERFORM geotini_test.expect('SELECT geotini.' || format(q, '\x0d9a920ba84f3c'),
      geotini_test.result_of('SELECT geotini.' || format(replace(q, '%L', '%L::bytea'), decode('0d9a920ba84f3c', 'hex'))));
    IF geotini_test.sqlstate_of('SELECT geotini.' || format(q, '\x0d9a920ba84f3')) <> '22023' THEN
      RAISE EXCEPTION '% with odd hex digits isn''t 22023', q;
    END IF;
  END LOOP;
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c')::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0D9A920BA84F3C')::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c'::text)::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c'::bytea)::text$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x0d9a920ba84f3c', max_length => 6)::text$q$, '22P02 LIMIT_EXCEEDED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('\x', max_length => 0)::text$q$, '22P02 TRUNCATED');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_try_decode_value('\x0d9a920ba84f')::text$q$, 'NULL');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_try_decode_value(NULL)::text$q$, 'NULL');
  -- The characters of a string as bytes still decode when they're typed as
  -- bytea, which is what the caller asked for.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value(convert_to('CYlrU1wjl', 'UTF8')) ->> 'type'$q$, 'Polygon');
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_decode_value('CYlrU1wjl'::bytea) ->> 'type'$q$, 'Polygon');
  RAISE WARNING 'limits: text where a value goes: hex or NOT_A_BLOB';
END $$;

-- The same through prepared statements, the way a client sends a
-- parameter: untyped, it's text and must be hex; as $1::bytea, or in a
-- statement declared with bytea, it's a value.
PREPARE geotini_untyped AS SELECT geotini.geotini_decode_value($1)::text;
PREPARE geotini_cast AS SELECT geotini.geotini_decode_value($1::bytea)::text;
PREPARE geotini_typed(bytea) AS SELECT geotini.geotini_decode_value($1)::text;
CREATE TEMP TABLE geotini_cols (b bytea, s text);
INSERT INTO geotini_cols VALUES ('\x0d9a920ba84f3c', 'CYlrU1wjl'), ('\x0d9a920ba84f3c', '\x0d9a920ba84f3c');
DO $$
BEGIN
  IF (SELECT parameter_types::text FROM pg_prepared_statements WHERE name = 'geotini_untyped') <> '{text}' THEN
    RAISE EXCEPTION 'an untyped parameter is %', (SELECT parameter_types FROM pg_prepared_statements WHERE name = 'geotini_untyped');
  END IF;
  PERFORM geotini_test.expect($q$EXECUTE geotini_untyped('CYlrU1wjl')$q$, '22023 NOT_A_BLOB');
  PERFORM geotini_test.expect($q$EXECUTE geotini_untyped('\x0d9a920ba84f3c')$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$EXECUTE geotini_cast('CYlrU1wjl')$q$, '{"type": "Polygon", "coordinates": [[[82.2271, 68.29298], [82.2272, 68.29291], [82.2271, 68.29298]]]}');
  PERFORM geotini_test.expect($q$EXECUTE geotini_cast('\x0d9a920ba84f3c')$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  PERFORM geotini_test.expect($q$EXECUTE geotini_typed('\x0d9a920ba84f3c')$q$, '{"type": "Point", "coordinates": [13.40495, 52.52001]}');
  -- columns: bytea is a value; text is refused unless it's hex
  PERFORM geotini_test.expect($q$SELECT string_agg(geotini.geotini_decode_value(b) ->> 'type', ',') FROM geotini_cols$q$, 'Point,Point');
  PERFORM geotini_test.expect($q$SELECT string_agg(geotini.geotini_decode_value(s) ->> 'type', ',') FROM geotini_cols$q$, '22023 NOT_A_BLOB');
  PERFORM geotini_test.expect($q$SELECT string_agg(geotini.geotini_decode_value(s) ->> 'type', ',') FROM geotini_cols WHERE s LIKE '\\x%'$q$, 'Point');
  RAISE WARNING 'limits: text where a value goes: prepared statements and columns';
END $$;
DEALLOCATE geotini_untyped;
DEALLOCATE geotini_cast;
DEALLOCATE geotini_typed;

-- The HINT of TRUNCATED fits a value as well as a string.
DO $$
DECLARE h text;
BEGIN
  BEGIN
    PERFORM geotini.geotini_decode_value('\x0d9a920ba84f'::bytea);
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS h = PG_EXCEPTION_HINT;
  END;
  IF h IS DISTINCT FROM 'the string or value ends too early' THEN RAISE EXCEPTION 'the HINT of a cut value is %', h; END IF;
END $$;

-- max_length counts the UTF-8 bytes of a string (SPEC.md section 14). A
-- character outside ASCII is BAD_CHARACTER, but over the limit it's
-- LIMIT_EXCEEDED first: é is 2 bytes and U+1F600 is 4.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['geotini_decode(%L, max_length => %s)::text', 'geotini_try_decode(%L, max_length => %s)::text',
      'geotini_decode_line(%L, max_length => %s)::text', 'geotini_decode_wkb(%L, 0, max_length => %s)::text',
      'geotini_canonical(%L, max_length => %s)', 'geotini_canonical(%L, 6, max_length => %s)',
      'geotini_to_value(%L, max_length => %s)::text'] LOOP
    PERFORM geotini_test.expect('SELECT geotini.' || format(f, U&'\00E9', 1),
      CASE WHEN f LIKE '%try_decode%' THEN 'NULL' ELSE '22P02 LIMIT_EXCEEDED' END);
    PERFORM geotini_test.expect('SELECT geotini.' || format(f, U&'\00E9', 2),
      CASE WHEN f LIKE '%try_decode%' THEN 'NULL' ELSE '22P02 BAD_CHARACTER' END);
    PERFORM geotini_test.expect('SELECT geotini.' || format(f, U&'\+01F600', 3),
      CASE WHEN f LIKE '%try_decode%' THEN 'NULL' ELSE '22P02 LIMIT_EXCEEDED' END);
    PERFORM geotini_test.expect('SELECT geotini.' || format(f, U&'\+01F600', 4),
      CASE WHEN f LIKE '%try_decode%' THEN 'NULL' ELSE '22P02 BAD_CHARACTER' END);
    PERFORM geotini_test.expect('SELECT geotini.' || format(f, 'DZqSC6hPP' || U&'\00E9', 10),
      CASE WHEN f LIKE '%try_decode%' THEN 'NULL' ELSE '22P02 LIMIT_EXCEEDED' END);
    PERFORM geotini_test.expect('SELECT geotini.' || format(f, 'DZqSC6hPP' || U&'\00E9', 11),
      CASE WHEN f LIKE '%try_decode%' THEN 'NULL' ELSE '22P02 BAD_CHARACTER' END);
  END LOOP;
  RAISE WARNING 'limits: max_length counts UTF-8 bytes';
END $$;

-- Positions with different numbers of values in one geometry are
-- DIMENSION_MISMATCH in every encoder, as in the native extension. The
-- PL/pgSQL GeoJSON reader once compared two jsonpath values to find where
-- it was, and PostgreSQL has no = for jsonpath, so it failed with 42883.
DO $$
DECLARE g text; f text;
BEGIN
  FOREACH g IN ARRAY ARRAY[
      '{"type":"LineString","coordinates":[[1,2],[3,4,5]]}',
      '{"type":"MultiPoint","coordinates":[[1,2,3],[3,4]]}',
      '{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1,1],[0,0]]]}',
      '{"type":"MultiLineString","coordinates":[[[0,0],[1,0]],[[0,0,0],[1,0,0]]]}',
      '{"type":"MultiPolygon","coordinates":[[[[0,0],[1,0],[1,1],[0,0]]],[[[0,0,0,0],[1,0,0,0],[1,1,0,0],[0,0,0,0]]]]}',
      '{"type":"GeometryCollection","geometries":[{"type":"Point","coordinates":[1,2]},{"type":"LineString","coordinates":[[1,2,3],[3,4,5]]}]}',
      '{"type":"GeometryCollection","geometries":[{"type":"LineString","coordinates":[[1,2],[3,4]]},{"type":"Point","coordinates":[1,2,3]}]}'] LOOP
    FOREACH f IN ARRAY ARRAY['geotini.geotini_encode(%L::jsonb)', 'geotini.geotini_encode(%L::text)',
        'encode(geotini.geotini_encode_value(%L::jsonb), ''hex'')', 'encode(geotini.geotini_encode_value(%L::text), ''hex'')',
        'geotini.geotini_encode(%L::jsonb, favor => ''size'')', 'geotini.geotini_encode(%L::jsonb, favor => ''speed'')'] LOOP
      PERFORM geotini_test.expect('SELECT ' || format(f, g), '22023 DIMENSION_MISMATCH');
    END LOOP;
  END LOOP;
  -- WKB: a collection of a 2D and a 3D Point.
  PERFORM geotini_test.expect($q$SELECT geotini.geotini_encode_wkb('\x01070000000200000001010000000000000000000000000000000000000001e90300000000000000000000000000000000000000000000000000000000'::bytea)$q$,
    '22023 DIMENSION_MISMATCH');
  PERFORM geotini_test.expect($q$SELECT encode(geotini.geotini_encode_wkb_value('\x01070000000200000001010000000000000000000000000000000000000001e90300000000000000000000000000000000000000000000000000000000'::bytea), 'hex')$q$,
    '22023 DIMENSION_MISMATCH');
  RAISE WARNING 'limits: mixed dimensions are DIMENSION_MISMATCH in every encoder';
END $$;

-- A string of the bits given, as base64url, then zero characters up to len.
CREATE OR REPLACE FUNCTION geotini_test.bomb(head varbit, len integer) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE a constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'; s text := ''; i integer := 1;
BEGIN
  head := head || substring(B'00000' from 1 for (6 - length(head) % 6) % 6);
  WHILE i <= length(head) LOOP
    s := s || substr(a, substring(head from i for 6)::bit(6)::integer + 1, 1);
    i := i + 6;
  END LOOP;
  RETURN s || repeat('A', len - length(s));
END $$;

-- A LineString at precision 5, with Z and M as nx says, whose count m is
-- the most the bounds rule lets through for a string of len characters:
-- m - 1 = 4 * bitsLeft (paired mode 0). After the count the string is zero
-- bits, which read as a first position and then a long-form Rice
-- parameter the short form reaches: NON_CANONICAL.
CREATE OR REPLACE FUNCTION geotini_test.line_bomb(nx integer, len integer) RETURNS text LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE head varbit; m bigint; cbits integer := 46; c varbit;
BEGIN
  head := CASE nx WHEN 0 THEN B'0010'
    WHEN 1 THEN B'1110' || B'001' || B'0101' || B'001000' || B'01010'
    ELSE B'1110' || B'001' || B'0101' || B'001100' || B'01010' || B'01010' END || B'00' || B'0';
  m := 4 * (6 * len - length(head) - cbits) + 1;
  -- The count, Exp-Golomb of order 3: m + 8 in 2 * bitlen(m + 8) - 4 bits.
  IF m + 8 >= 33554432 OR m + 8 < 16777216 THEN RAISE EXCEPTION 'pick len so the count takes 46 bits'; END IF;
  c := substring((m + 8)::bit(64) from 65 - cbits);
  RETURN geotini_test.bomb(head || c, len);
END $$;

-- The same bomb as a binary value of len bytes: the bounds rule counts
-- bits, so the count is 4 * 8 bits a byte instead of 4 * 6 a character.
CREATE OR REPLACE FUNCTION geotini_test.line_bomb_bytes(nx integer, len integer) RETURNS bytea LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE head varbit; m bigint; cbits integer := 46; h text := ''; i integer := 1;
BEGIN
  head := CASE nx WHEN 0 THEN B'0010'
    WHEN 1 THEN B'1110' || B'001' || B'0101' || B'001000' || B'01010'
    ELSE B'1110' || B'001' || B'0101' || B'001100' || B'01010' || B'01010' END || B'00' || B'0';
  m := 4 * (8 * len - length(head) - cbits) + 1;
  IF m + 8 >= 33554432 OR m + 8 < 16777216 THEN RAISE EXCEPTION 'pick len so the count takes 46 bits'; END IF;
  head := head || substring((m + 8)::bit(64) from 65 - cbits);
  head := head || substring(B'0000000' from 1 for (8 - length(head) % 8) % 8);
  WHILE i <= length(head) LOOP
    h := h || lpad(to_hex(substring(head from i for 8)::bit(8)::integer), 2, '0');
    i := i + 8;
  END LOOP;
  RETURN decode(h || repeat('00', len - length(h) / 2), 'hex');
END $$;

CREATE OR REPLACE FUNCTION geotini_test.peak_kb() RETURNS bigint LANGUAGE plpgsql VOLATILE AS $$
BEGIN
  RETURN (regexp_match(pg_read_file('/proc/self/status', 0, 8192), 'VmHWM:\s+(\d+) kB'))[1]::bigint;
EXCEPTION WHEN OTHERS THEN
  RETURN NULL;
END $$;

DO $$
DECLARE nx integer; s text; q text;
BEGIN
  FOR nx IN 0 .. 2 LOOP
    s := geotini_test.line_bomb(nx, 1000000);
    FOREACH q IN ARRAY ARRAY['geotini_decode(%L)::text', 'geotini_decode_line(%L)::text', 'geotini_decode_wkb(%L)::text'] LOOP
      PERFORM geotini_test.expect('SELECT geotini.' || format(q, s), '22P02 LIMIT_EXCEEDED');
    END LOOP;
    PERFORM geotini_test.expect(format('SELECT geotini.geotini_decode_value(%L::bytea, max_positions => -1)::text', geotini_test.line_bomb_bytes(nx, 1000000)),
      '22P02 NON_CANONICAL');
    FOREACH q IN ARRAY ARRAY['geotini_decode_value(%L::bytea)::text', 'geotini_decode_line_value(%L::bytea)::text',
        'geotini_decode_wkb_value(%L::bytea)::text', 'geotini_from_value(%L::bytea)'] LOOP
      PERFORM geotini_test.expect('SELECT geotini.' || format(q, geotini_test.line_bomb_bytes(nx, 1000000)), '22P02 LIMIT_EXCEEDED');
    END LOOP;
  END LOOP;
  RAISE WARNING 'limits: bombs refused at their count with the default limit';
END $$;

-- The same bombs with no limit, each in a fresh backend so that its peak
-- memory is its own. They're refused after the count; what matters is
-- what was reserved before.
CREATE OR REPLACE FUNCTION geotini_test.bomb_peak(nx integer, fn text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE s text := geotini_test.line_bomb(nx, 1000000); before bigint; grew bigint;
BEGIN
  before := geotini_test.peak_kb();
  PERFORM geotini_test.expect(format('SELECT geotini.%s(%L, max_positions => -1)::text', fn, s), '22P02 NON_CANONICAL');
  grew := (geotini_test.peak_kb() - before) / 1024;
  IF grew > 64 THEN RAISE EXCEPTION '% of a 1 MB bomb with % extra values reserved % MB', fn, nx, grew; END IF;
  RETURN format('%s, %s extra values: %s MB', fn, nx, coalesce(grew::text, 'not measured (no /proc)'));
END $$;

CREATE OR REPLACE FUNCTION geotini_test.bomb_peak_bytes(nx integer, fn text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE b bytea := geotini_test.line_bomb_bytes(nx, 1000000); before bigint; grew bigint;
BEGIN
  before := geotini_test.peak_kb();
  PERFORM geotini_test.expect(format('SELECT geotini.%s(%L::bytea, max_positions => -1)::text', fn, b), '22P02 NON_CANONICAL');
  grew := (geotini_test.peak_kb() - before) / 1024;
  IF grew > 64 THEN RAISE EXCEPTION '% of a 1 MB bomb with % extra values reserved % MB', fn, nx, grew; END IF;
  RETURN format('%s, %s extra values: %s MB', fn, nx, coalesce(grew::text, 'not measured (no /proc)'));
END $$;

-- 6. extra_float_digits is a display setting and must not change a decoded
--    number. At 0 and below the PL/pgSQL version writes the exact decimal
--    itself; that path once cut the leading digits (13.40495 came out as
--    1.34049), for strings and values alike, with a check required too.
--    The setting is read per statement, so each one is SET at top level.
CREATE TEMP TABLE efd_case(q text PRIMARY KEY, want text);
INSERT INTO efd_case(q) VALUES
  ($q$SELECT geotini.geotini_decode('DZqSC6hPP')::text$q$),
  ($q$SELECT geotini.geotini_decode_value('\x0f64170f85ee00'::bytea)::text$q$),
  ($q$SELECT geotini.geotini_decode(geotini.geotini_encode('{"type":"LineString","coordinates":[[-123.456789,0.00001],[179.999999,-89.999999]]}'::jsonb, 6))::text$q$),
  -- decode_line gives float8, which PostgreSQL itself prints with fewer
  -- digits at these settings, so compare its bits.
  ($q$SELECT string_agg(encode(float8send(x), 'hex'), ',') FROM unnest(geotini.geotini_decode_line(geotini.geotini_encode('{"type":"LineString","coordinates":[[13.40495,52.52001],[-0.5,1e-7]]}'::jsonb, 7))) AS x$q$);
DO $$ DECLARE c record; r text; BEGIN
  FOR c IN SELECT q FROM efd_case LOOP EXECUTE c.q INTO r; UPDATE efd_case SET want = r WHERE q = c.q; END LOOP;
  IF (SELECT want FROM efd_case WHERE q LIKE '%DZqSC6hPP%') NOT LIKE '%13.40495, 52.52001%' THEN
    RAISE EXCEPTION 'unexpected decode at the default setting'; END IF;
END $$;
CREATE FUNCTION pg_temp.efd_check() RETURNS void LANGUAGE plpgsql AS $$
DECLARE c record; r text; BEGIN
  FOR c IN SELECT q, want FROM efd_case LOOP
    EXECUTE c.q INTO r;
    IF r IS DISTINCT FROM c.want THEN
      RAISE EXCEPTION 'extra_float_digits % changed %: % not %', current_setting('extra_float_digits'), c.q, r, c.want; END IF;
  END LOOP;
END $$;
SET extra_float_digits = 3;   SELECT pg_temp.efd_check();
SET extra_float_digits = 0;   SELECT pg_temp.efd_check();
SET extra_float_digits = -1;  SELECT pg_temp.efd_check();
SET extra_float_digits = -15; SELECT pg_temp.efd_check();
RESET extra_float_digits;

\pset footer off
\pset tuples_only on
\connect
SET client_min_messages = warning;
SELECT geotini_test.bomb_peak(0, 'geotini_decode_line');
\connect
SET client_min_messages = warning;
SELECT geotini_test.bomb_peak(1, 'geotini_decode_line');
\connect
SET client_min_messages = warning;
SELECT geotini_test.bomb_peak(2, 'geotini_decode_line');
\connect
SET client_min_messages = warning;
SELECT geotini_test.bomb_peak(2, 'geotini_decode');
\connect
SET client_min_messages = warning;
SELECT geotini_test.bomb_peak_bytes(2, 'geotini_decode_line_value');
\connect
SET client_min_messages = warning;
SELECT geotini_test.bomb_peak_bytes(2, 'geotini_decode_value');
\pset tuples_only off
SELECT 'limits and bombs pass' AS result;
