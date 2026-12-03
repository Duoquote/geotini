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
\pset tuples_only off
SELECT 'limits and bombs pass' AS result;
