-- The native extension (schema geotini) against the PL/pgSQL
-- implementation (installed as schema geotini_pl by differential.sh), on
-- random geometries and damaged strings. Run after setup.sql. Fails
-- (raises) on the first difference.
--
-- For every random geometry and random options: the same canonical string
-- (favor 'size') from jsonb, from WKB and (for lines) from float8[] rows,
-- or the same error code. With favor 'default' or 'speed' the two may write
-- other strings, which aren't normative: each must have that canonical
-- string. Then for the string and damaged copies of it, with random
-- decoder options: the same decoded value, or the same error code, from
-- geotini_decode, geotini_try_decode, geotini_decode_line,
-- geotini_decode_wkb, geotini_canonical and geotini_to_value.
--
-- Binary values (SPEC.md section 23) the same way: the canonical value from
-- each _value encoder, the value of each other encoder's string from the
-- _value encoder with the same favor, and the value of the canonical string
-- and damaged copies of it through every function that reads a value.
--
-- psql variables: seed (default 0.5), geometries (default 1500), damage
-- (damaged strings per geometry, default 8).

\set ON_ERROR_STOP 1
SET client_min_messages = warning;
\if :{?seed} \else \set seed 0.5 \endif
\if :{?geometries} \else \set geometries 1500 \endif
\if :{?damage} \else \set damage 8 \endif

-- Random positions along a path of n points, in one of several shapes so
-- every predictor mode gets used: a random walk, a smooth curve, a
-- rotated rectangle, a building outline of right angles, repeats, or
-- scattered points. scale is the size of a step; d the values per
-- position. Positions are [lng, lat(, z(, m))] as jsonb numbers holding
-- the exact double.
CREATE FUNCTION geotini_test.rnd_path(n integer, d integer, scale float8, closed boolean, far boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  shape integer := floor(random() * 6)::integer;
  x float8 := random() * 360 - 180; y float8 := random() * 180 - 90;
  z float8 := random() * 2000 - 100; m float8 := random() * 1e4;
  vx float8 := 0; vy float8 := 0; a float8 := random() * 6.283; r float8 := scale * (5 + random() * 50);
  pts jsonb[] := '{}'; i integer; p jsonb;
BEGIN
  IF far THEN x := x * (1 + random() * 1e6); y := y * (1 + random() * 1e6); END IF;
  FOR i IN 0 .. n - 1 LOOP
    CASE shape
      WHEN 0 THEN x := x + (random() - 0.5) * scale * 20; y := y + (random() - 0.5) * scale * 20;
      WHEN 1 THEN x := x + cos(a + i * 0.05) * r * 0.1; y := y + sin(a + i * 0.05) * r * 0.1;
      WHEN 2 THEN
        x := x + CASE (i % 4) WHEN 0 THEN cos(a) * r WHEN 1 THEN -sin(a) * r * 0.6 WHEN 2 THEN -cos(a) * r ELSE sin(a) * r * 0.6 END;
        y := y + CASE (i % 4) WHEN 0 THEN sin(a) * r WHEN 1 THEN cos(a) * r * 0.6 WHEN 2 THEN -sin(a) * r ELSE -cos(a) * r * 0.6 END;
      WHEN 3 THEN
        IF random() < 0.5 THEN x := x + (random() - 0.3) * r; ELSE y := y + (random() - 0.3) * r; END IF;
      WHEN 4 THEN
        IF random() < 0.3 THEN x := x + (random() - 0.5) * scale * 3; END IF;
      ELSE
        vx := vx * 0.9 + (random() - 0.5) * scale * 4; vy := vy * 0.9 + (random() - 0.5) * scale * 4;
        x := x + vx; y := y + vy;
    END CASE;
    IF random() < 0.05 THEN z := z + (random() - 0.5) * 100; ELSE z := z + (random() - 0.5); END IF;
    m := m + random();
    p := jsonb_build_array(x, y);
    IF d > 2 THEN p := p || to_jsonb(z); END IF;
    IF d > 3 THEN p := p || to_jsonb(m); END IF;
    pts := pts || p;
  END LOOP;
  IF closed AND n > 0 THEN pts := pts || pts[1]; END IF;
  RETURN to_jsonb(pts);
END $$;

CREATE FUNCTION geotini_test.rnd_len() RETURNS integer LANGUAGE sql VOLATILE AS $$
SELECT CASE WHEN r < 0.05 THEN 0 WHEN r < 0.15 THEN 1 WHEN r < 0.6 THEN 2 + floor(random() * 16)::integer
  WHEN r < 0.9 THEN 18 + floor(random() * 60)::integer ELSE 78 + floor(random() * 300)::integer END
FROM (SELECT random() AS r) s $$;

CREATE FUNCTION geotini_test.rnd_geojson(t integer, d integer, scale float8, far boolean, depth integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE AS $$
DECLARE parts jsonb[] := '{}'; i integer; k integer; n integer := floor(random() * 4)::integer; rings jsonb[];
BEGIN
  CASE t
    WHEN 0 THEN
      IF random() < 0.1 THEN RETURN '{"type":"Point","coordinates":[]}'; END IF;
      RETURN jsonb_build_object('type', 'Point', 'coordinates', geotini_test.rnd_path(1, d, scale, false, far) -> 0);
    WHEN 1 THEN
      RETURN jsonb_build_object('type', 'LineString', 'coordinates', geotini_test.rnd_path(geotini_test.rnd_len(), d, scale, random() < 0.15, far));
    WHEN 3 THEN
      RETURN jsonb_build_object('type', 'MultiPoint', 'coordinates', geotini_test.rnd_path(geotini_test.rnd_len(), d, scale, false, far));
    WHEN 2 THEN
      FOR i IN 0 .. n LOOP
        parts := parts || geotini_test.rnd_path(3 + geotini_test.rnd_len(), d, scale, random() < 0.9, far);
      END LOOP;
      RETURN jsonb_build_object('type', 'Polygon', 'coordinates', CASE WHEN random() < 0.05 THEN '[]'::jsonb ELSE to_jsonb(parts) END);
    WHEN 4 THEN
      FOR i IN 0 .. n LOOP parts := parts || geotini_test.rnd_path(geotini_test.rnd_len(), d, scale, random() < 0.1, far); END LOOP;
      RETURN jsonb_build_object('type', 'MultiLineString', 'coordinates', to_jsonb(parts));
    WHEN 5 THEN
      FOR i IN 0 .. n LOOP
        rings := '{}';
        FOR k IN 0 .. floor(random() * 3)::integer LOOP
          rings := rings || geotini_test.rnd_path(3 + floor(random() * 30)::integer, d, scale, random() < 0.9, far);
        END LOOP;
        parts := parts || to_jsonb(rings);
      END LOOP;
      RETURN jsonb_build_object('type', 'MultiPolygon', 'coordinates', to_jsonb(parts));
    ELSE
      FOR i IN 0 .. n LOOP
        parts := parts || geotini_test.rnd_geojson(floor(random() * CASE WHEN depth < 3 THEN 7 ELSE 6 END)::integer, d, scale, far, depth + 1);
      END LOOP;
      RETURN jsonb_build_object('type', 'GeometryCollection', 'geometries', to_jsonb(parts));
  END CASE;
END $$;

-- A string with one random kind of damage.
CREATE FUNCTION geotini_test.damage(s text) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  a constant text := 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  n integer := length(s); i integer := 1 + floor(random() * greatest(length(s), 1))::integer;
  c text := substr(a, 1 + floor(random() * 64)::integer, 1); k integer := floor(random() * 9)::integer;
BEGIN
  RETURN CASE k
    WHEN 0 THEN overlay(s placing c from i for 1)
    WHEN 1 THEN overlay(s placing '' from i for 1)
    WHEN 2 THEN left(s, floor(random() * n)::integer)
    WHEN 3 THEN overlay(s placing c from i for 0)
    WHEN 4 THEN s || c
    WHEN 5 THEN s || 'AAAAAA'
    WHEN 6 THEN overlay(s placing substr(a, 1 + floor(random() * 64)::integer, 1) || c from i for 2)
    WHEN 7 THEN overlay(s placing (ARRAY['+', '/', '=', ' ', 'é', '.'])[1 + floor(random() * 6)::integer] from i for 1)
    ELSE (SELECT string_agg(substr(a, 1 + floor(random() * 64)::integer, 1), '') FROM generate_series(0, floor(random() * 30)::integer))
  END;
END $$;

-- A binary value with one random kind of damage: a byte replaced, dropped
-- or added, a bit flipped, neighbours swapped, a cut, bytes appended, or
-- random bytes.
CREATE FUNCTION geotini_test.damage_bytes(b bytea) RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
  n integer := length(b); i integer := floor(random() * greatest(length(b), 1))::integer;
  c bytea := decode(lpad(to_hex(floor(random() * 256)::integer), 2, '0'), 'hex'); k integer := floor(random() * 9)::integer;
BEGIN
  RETURN CASE
    WHEN k = 0 AND n > 0 THEN overlay(b placing c from i + 1 for 1)
    WHEN k = 1 THEN overlay(b placing '' from i + 1 for 1)
    WHEN k = 2 THEN substring(b from 1 for floor(random() * n)::integer)
    WHEN k = 3 THEN overlay(b placing c from i + 1 for 0)
    WHEN k = 4 THEN b || c
    WHEN k = 5 THEN b || '\x0000'::bytea
    WHEN k = 6 AND n > 0 THEN set_byte(b, i, get_byte(b, i) # (1 << floor(random() * 8)::integer))
    WHEN k = 7 AND i + 1 < n THEN set_byte(set_byte(b, i, get_byte(b, i + 1)), i + 1, get_byte(b, i))
    WHEN k = 8 THEN (SELECT coalesce(string_agg(decode(lpad(to_hex(floor(random() * 256)::integer), 2, '0'), 'hex'), ''::bytea), ''::bytea)
      FROM generate_series(1, floor(random() * 24)::integer))
    ELSE b
  END;
END $$;

-- Both implementations on one call: the result as text, or the error code.
CREATE FUNCTION geotini_test.both(q text, OUT native text, OUT plpgsql text) LANGUAGE plpgsql AS $$
BEGIN
  native := geotini_test.result_of(format(q, 'geotini'));
  plpgsql := geotini_test.result_of(format(q, 'geotini_pl'));
END $$;

CREATE FUNCTION geotini_test.result_of(q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE r text; st text; msg text; det text;
BEGIN
  EXECUTE q INTO r;
  RETURN coalesce(r, 'NULL');
EXCEPTION WHEN OTHERS THEN
  GET STACKED DIAGNOSTICS st = RETURNED_SQLSTATE, msg = MESSAGE_TEXT, det = PG_EXCEPTION_DETAIL;
  RETURN 'ERROR ' || st || ' ' || msg || ' ' || coalesce(det, '');
END $$;

SELECT setseed(:seed);
SET geotini_test.geometries = :'geometries';
SET geotini_test.damage = :'damage';

DO $$
DECLARE
  i integer; t integer; d integer; p integer; zp integer; mp integer; cs text; fv text; far boolean;
  g jsonb; rows float8[]; s text; r record; k integer; dmg text; strings integer := 0; damaged integer := 0;
  lines integer := 0; errors integer := 0; q text; args text; dargs text; other text;
  v text; dmgb bytea; damagedb integer := 0;
BEGIN
  FOR i IN 1 .. current_setting('geotini_test.geometries')::integer LOOP
    t := floor(random() * 7)::integer;
    d := CASE WHEN random() < 0.7 THEN 2 WHEN random() < 0.5 THEN 3 ELSE 4 END;
    p := CASE WHEN random() < 0.6 THEN 5 + floor(random() * 3)::integer WHEN random() < 0.95 THEN floor(random() * 13)::integer ELSE 13 + floor(random() * 3)::integer END;
    zp := CASE WHEN random() < 0.5 THEN -1 ELSE floor(random() * 13)::integer END;
    mp := CASE WHEN random() < 0.5 THEN -1 ELSE floor(random() * 13)::integer END;
    cs := CASE WHEN random() < 0.85 THEN 'none' WHEN random() < 0.5 THEN 'short' ELSE 'full' END;
    fv := (ARRAY['default', 'size', 'speed'])[1 + floor(random() * 3)::integer];
    far := random() < 0.05;
    g := geotini_test.rnd_geojson(t, d, 10::float8 ^ (-least(p, 9)), far, 0);
    args := format('%s, %s, %s, %L, %L', p, zp, mp, cs, 'size');

    -- Encode from jsonb and from WKB, the canonical string.
    q := format('SELECT %%I.geotini_encode(%L::jsonb, %s)', g, args);
    r := geotini_test.both(q);
    IF r.native IS DISTINCT FROM r.plpgsql THEN
      RAISE EXCEPTION 'encode differs for % (%): native % plpgsql %', g, args, r.native, r.plpgsql;
    END IF;
    s := r.native;
    IF s LIKE 'ERROR %' THEN
      errors := errors + 1;
      IF errors <= 3 THEN RAISE WARNING 'both refused % (%): %', left(g::text, 200), args, s; END IF;
      CONTINUE;
    END IF;
    strings := strings + 1;
    r := geotini_test.both(format('SELECT %%I.geotini_encode_wkb(%L::bytea, %s)', geotini_test.wkb(g), args));
    IF r.native IS DISTINCT FROM s OR r.plpgsql IS DISTINCT FROM s THEN
      RAISE EXCEPTION 'encode_wkb differs for % (%): % native % plpgsql %', g, args, s, r.native, r.plpgsql;
    END IF;
    -- A line goes through encode_line too, which has paths of its own.
    IF t = 1 THEN
      rows := geotini_test.rows((SELECT jsonb_agg(jsonb_build_array(u.pt -> 1, u.pt -> 0) || (u.pt - 0 - 0) ORDER BY u.o)
        FROM jsonb_array_elements(g -> 'coordinates') WITH ORDINALITY u(pt, o)));
      r := geotini_test.both(format('SELECT %%I.geotini_encode_line(%L::float8[], %s)', rows, args));
      IF r.native IS DISTINCT FROM r.plpgsql THEN
        RAISE EXCEPTION 'encode_line differs for % (%): native % plpgsql %', rows, args, r.native, r.plpgsql;
      END IF;
      lines := lines + 1;
    END IF;
    -- The other encoders: any valid string with the same canonical string.
    IF fv <> 'size' THEN
      FOREACH q IN ARRAY ARRAY['geotini', 'geotini_pl'] LOOP
        other := geotini_test.result_of(format('SELECT %I.geotini_encode(%L::jsonb, %s, %s, %s, %L, %L)', q, g, p, zp, mp, cs, fv));
        IF geotini_test.result_of(format('SELECT %I.geotini_canonical(%L)', q, other)) IS DISTINCT FROM s THEN
          RAISE EXCEPTION '% favor % wrote % for % (%), whose canonical string isn''t %', q, fv, other, g, args, s;
        END IF;
        -- Its value has the bits of its string.
        IF geotini_test.result_of(format('SELECT encode(%I.geotini_encode_value(%L::jsonb, %s, %s, %s, %L, %L), ''hex'')', q, g, p, zp, mp, cs, fv))
           IS DISTINCT FROM geotini_test.result_of(format('SELECT encode(%I.geotini_to_value(%L), ''hex'')', q, other)) THEN
          RAISE EXCEPTION '% favor % wrote a value for % (%) that isn''t the value of %', q, fv, g, args, other;
        END IF;
      END LOOP;
    END IF;

    -- The canonical value (SPEC.md section 23), from each input: the
    -- value of the canonical string.
    v := geotini_test.result_of(format('SELECT encode(geotini.geotini_to_value(%L), ''hex'')', s));
    FOREACH q IN ARRAY ARRAY['SELECT encode(%%I.geotini_encode_value(%L::jsonb, %s), ''hex'')', 'SELECT encode(%%I.geotini_encode_wkb_value(%L::bytea, %s), ''hex'')',
        'SELECT encode(%%I.geotini_to_value(%L), ''hex'')'] LOOP
      r := geotini_test.both(format(q, CASE WHEN q LIKE '%wkb%' THEN geotini_test.wkb(g)::text WHEN q LIKE '%to_value%' THEN s ELSE g::text END, args));
      IF r.native IS DISTINCT FROM v OR r.plpgsql IS DISTINCT FROM v THEN
        RAISE EXCEPTION 'values differ for % (%): % native % plpgsql %', g, args, q, r.native, r.plpgsql;
      END IF;
    END LOOP;
    IF t = 1 THEN
      r := geotini_test.both(format('SELECT encode(%%I.geotini_encode_line_value(%L::float8[], %s), ''hex'')', rows, args));
      IF r.native IS DISTINCT FROM v OR r.plpgsql IS DISTINCT FROM v THEN
        RAISE EXCEPTION 'encode_line_value differs for % (%): % native % plpgsql %', rows, args, v, r.native, r.plpgsql;
      END IF;
    END IF;

    -- The value, then damaged copies of it, through every function that
    -- reads a value, with random decoder options as below.
    FOR k IN 0 .. current_setting('geotini_test.damage')::integer LOOP
      dmgb := CASE WHEN k = 0 THEN decode(v, 'hex') ELSE geotini_test.damage_bytes(decode(v, 'hex')) END;
      IF k > 0 THEN damagedb := damagedb + 1; END IF;
      dargs := CASE WHEN random() < 0.6 THEN 'false, 16777216, 1048576'
        ELSE format('%s, %s, %s', random() < 0.3, CASE WHEN random() < 0.3 THEN greatest(0, length(dmgb) - 2 + floor(random() * 4)::integer) ELSE -1 END,
          floor(random() * CASE WHEN random() < 0.5 THEN 8 ELSE 400 END)::integer) END;
      FOREACH q IN ARRAY ARRAY['SELECT %%I.geotini_decode_value(%L::bytea, %s)::text', 'SELECT %%I.geotini_try_decode_value(%L::bytea, %s)::text',
          'SELECT %%I.geotini_decode_line_value(%L::bytea, %s)::text', 'SELECT encode(%%I.geotini_decode_wkb_value(%L::bytea, 4326, %s), ''hex'')',
          'SELECT encode(%%I.geotini_canonical_value(%L::bytea, %s), ''hex'')', 'SELECT %%I.geotini_from_value(%L::bytea, %s)',
          'SELECT encode(%%I.geotini_canonical_value(%L::bytea, 6, -1, -1, ''short'', %s), ''hex'')'] LOOP
        r := geotini_test.both(format(q, dmgb, dargs));
        IF r.native IS DISTINCT FROM r.plpgsql THEN
          RAISE EXCEPTION 'decoders differ on value % (from %): % native % plpgsql %', encode(dmgb, 'hex'), v, q, left(r.native, 500), left(r.plpgsql, 500);
        END IF;
      END LOOP;
    END LOOP;

    -- The string, then damaged copies of it, through every decoder, with
    -- the defaults or a required check and limits near what it holds.
    FOR k IN 0 .. current_setting('geotini_test.damage')::integer LOOP
      dmg := CASE WHEN k = 0 THEN s ELSE geotini_test.damage(s) END;
      IF k > 0 THEN damaged := damaged + 1; END IF;
      dargs := CASE WHEN random() < 0.6 THEN 'false, 16777216, 1048576'
        ELSE format('%s, %s, %s', random() < 0.3, CASE WHEN random() < 0.3 THEN greatest(0, length(dmg) - 2 + floor(random() * 4)::integer) ELSE -1 END,
          floor(random() * CASE WHEN random() < 0.5 THEN 8 ELSE 400 END)::integer) END;
      FOREACH q IN ARRAY ARRAY['SELECT %%I.geotini_decode(%L, %s)::text', 'SELECT %%I.geotini_try_decode(%L, %s)::text',
          'SELECT %%I.geotini_decode_line(%L, %s)::text', 'SELECT encode(%%I.geotini_decode_wkb(%L, 4326, %s), ''hex'')',
          'SELECT %%I.geotini_canonical(%L, %s)', 'SELECT encode(%%I.geotini_to_value(%L, %s), ''hex'')'] LOOP
        r := geotini_test.both(format(q, dmg, dargs));
        IF r.native IS DISTINCT FROM r.plpgsql THEN
          RAISE EXCEPTION 'decoders differ on % (from %): % native % plpgsql %', dmg, s, q, left(r.native, 500), left(r.plpgsql, 500);
        END IF;
      END LOOP;
    END LOOP;
  END LOOP;
  -- Refusals are compared too, but most inputs must encode, or the test
  -- itself is broken.
  IF errors * 10 > strings THEN RAISE EXCEPTION 'too many refusals: % of %', errors, errors + strings; END IF;
  RAISE WARNING 'differential: % geometries encoded the same (% lines also through encode_line, % refused alike), % damaged strings and % damaged values decoded the same',
    strings, lines, errors, damaged, damagedb;
END $$;

SELECT 'native and plpgsql agree' AS result;
