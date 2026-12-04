-- PostGIS round trips: geometry -> geotini -> geometry through the
-- geotini_postgis overloads, for either implementation. Run after setup.sql,
-- with postgis, geotini and geotini_postgis installed. Fails (raises) on the
-- first wrong result.
--
-- 1. Geometries whose coordinates are exact at the precision used come back
--    ST_Equals and byte-identical (ST_AsEWKB), SRID included: every type,
--    holes, Z, ZM, nested collections.
-- 2. Empties come back empty, of the same type.
-- 3. Random geometries of every type and dimension: each decoded ordinate,
--    Z and M included, is exactly the original rounded half away from zero
--    at its precision (geotini_test.q), compared bit for bit.
-- 4. What geotini can't hold is refused with its code.
-- Each also goes through geotini_encode_bytes and
-- geotini_decode_geometry_bytes: the value is geotini_to_bytes of the
-- string, at every setting, and decodes to the same geometry.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;

DO $$
DECLARE
  w text; g geometry; d geometry; s text; n integer := 0;
BEGIN
  FOREACH w IN ARRAY ARRAY[
    'SRID=4326;POINT(13.40495 52.52001)',
    'SRID=4326;POINT Z (13.40495 52.52001 34.5)',
    'SRID=4326;POINT ZM (13.40495 52.52001 34.5 1700000000)',
    'SRID=4326;LINESTRING(-120.2 38.5,-120.95 40.7,-126.453 43.252)',
    'SRID=4326;LINESTRING Z (1 2 3,4 5 6,7 8 9,1 2 3)',
    'SRID=4326;POLYGON((0 0,0.001 0,0.001 0.001,0 0.001,0 0),(0.0002 0.0002,0.0004 0.0002,0.0004 0.0004,0.0002 0.0002))',
    'SRID=4326;MULTIPOINT((1 2),(3 4),(1 2))',
    'SRID=4326;MULTILINESTRING((0 0,1 1),(2 2,3 3,4 4))',
    'SRID=4326;MULTIPOLYGON(((2.3522 48.8566,2.3532 48.8566,2.3532 48.8572,2.3522 48.8566)),((2.3541 48.857,2.3546 48.857,2.3546 48.8575,2.3541 48.8575,2.3541 48.857)))',
    'SRID=4326;GEOMETRYCOLLECTION(POINT(1 2),LINESTRING(1 2,3 4),GEOMETRYCOLLECTION(POLYGON((0 0,1 0,1 1,0 0))))',
    'SRID=4326;GEOMETRYCOLLECTION ZM (POINT ZM (1 2 3 4),LINESTRING ZM (1 2 3 4,5 6 7 8))',
    'SRID=3857;POINT(1491035.12345 6893886.54321)',
    'SRID=4326;POLYGON((-180 -90,180 -90,180 90,-180 90,-180 -90))'
  ] LOOP
    g := ST_GeomFromEWKT(w);
    s := geotini.geotini_encode(g, 5);
    d := geotini.geotini_decode_geometry(s, ST_SRID(g));
    IF NOT ST_Equals(d, g) OR ST_AsEWKB(d) <> ST_AsEWKB(g) THEN
      RAISE EXCEPTION 'round trip changed % into %', w, ST_AsEWKT(d);
    END IF;
    -- The same through a binary value, which is the string's.
    IF geotini.geotini_encode_bytes(g, 5) IS DISTINCT FROM geotini.geotini_to_bytes(s) THEN
      RAISE EXCEPTION 'geotini_encode_bytes of % isn''t the value of %', w, s;
    END IF;
    d := geotini.geotini_decode_geometry_bytes(geotini.geotini_encode_bytes(g, 5), ST_SRID(g));
    IF ST_AsEWKB(d) <> ST_AsEWKB(g) THEN
      RAISE EXCEPTION 'round trip through a value changed % into %', w, ST_AsEWKT(d);
    END IF;
    n := n + 1;
  END LOOP;
  -- The default SRID is 4326, and 0 gives none.
  IF ST_SRID(geotini.geotini_decode_geometry('DZqSC6hPP')) <> 4326 THEN RAISE EXCEPTION 'default SRID'; END IF;
  IF ST_SRID(geotini.geotini_decode_geometry('DZqSC6hPP', 0)) <> 0 THEN RAISE EXCEPTION 'SRID 0'; END IF;
  -- Z and M at their own precisions.
  g := ST_GeomFromEWKT('SRID=4326;LINESTRING ZM (13.404954 52.520008 34.5 1700000000.25,13.404955 52.520009 35.25 1700000001.5)');
  d := geotini.geotini_decode_geometry(geotini.geotini_encode(g, 6, 2, 2), 4326);
  IF ST_AsEWKB(d) <> ST_AsEWKB(g) THEN RAISE EXCEPTION 'Z and M precisions: %', ST_AsEWKT(d); END IF;
  -- Quoted literals with the geometry overloads there too: GeoJSON text
  -- goes to the text overload, as for geotini_encode, and hex to bytea.
  IF encode(geotini.geotini_encode_bytes('{"type":"Point","coordinates":[13.40495,52.52001]}'), 'hex') <> '0d9a920ba84f3c'
     OR ST_AsEWKB(geotini.geotini_decode_geometry_bytes('\x0d9a920ba84f3c')) <> ST_AsEWKB(geotini.geotini_decode_geometry('DZqSC6hPP')) THEN
    RAISE EXCEPTION 'literals';
  END IF;
  -- Text that isn't bytea's hex form isn't read as bytes.
  IF geotini_test.code_of($q$SELECT geotini.geotini_decode_geometry_bytes('CYlrU1wjl')$q$) <> 'NOT_A_BLOB'
     OR geotini_test.code_of($q$SELECT geotini.geotini_decode_geometry_bytes('\x0d9a920ba84f3c'::text)$q$) <> 'no error' THEN
    RAISE EXCEPTION 'text given to geotini_decode_geometry_bytes';
  END IF;
  RAISE WARNING 'postgis exact: % geometries', n + 1;
END $$;

DO $$
DECLARE w text; d geometry;
BEGIN
  FOREACH w IN ARRAY ARRAY['POINT EMPTY', 'LINESTRING EMPTY', 'POLYGON EMPTY', 'MULTIPOINT EMPTY',
    'MULTILINESTRING EMPTY', 'MULTIPOLYGON EMPTY', 'GEOMETRYCOLLECTION EMPTY', 'POINT Z EMPTY',
    'GEOMETRYCOLLECTION(POINT EMPTY,POINT(1 2))'] LOOP
    d := geotini.geotini_decode_geometry(geotini.geotini_encode(ST_GeomFromText(w)), 0);
    IF ST_GeometryType(d) <> ST_GeometryType(ST_GeomFromText(w)) OR ST_IsEmpty(d) <> ST_IsEmpty(ST_GeomFromText(w))
       OR NOT ST_Equals(d, ST_GeomFromText(w)) THEN
      RAISE EXCEPTION 'empty % came back as %', w, ST_AsEWKT(d);
    END IF;
  END LOOP;
  RAISE WARNING 'postgis empties: 9 geometries';
END $$;

-- Random geometries: a WKT number is the shortest decimal of a random
-- double, so the geometry holds exactly that double.
CREATE FUNCTION geotini_test.rnd_pos(dims text) RETURNS text LANGUAGE sql VOLATILE AS $$
SELECT concat_ws(' ', (random() * 360 - 180)::text, (random() * 180 - 90)::text,
  CASE WHEN dims IN ('Z', 'ZM') THEN (random() * 20000 - 1000)::text END,
  CASE WHEN dims = 'ZM' THEN (random() * 4e9)::text END) $$;

CREATE FUNCTION geotini_test.rnd_seq(dims text, n integer, closed boolean) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE parts text[] := '{}'; i integer;
BEGIN
  FOR i IN 1 .. n LOOP parts := parts || geotini_test.rnd_pos(dims); END LOOP;
  IF closed THEN parts := parts || parts[1]; END IF;
  RETURN '(' || array_to_string(parts, ',') || ')';
END $$;

CREATE FUNCTION geotini_test.rnd_geom(t integer, dims text, depth integer) RETURNS text LANGUAGE plpgsql VOLATILE AS $$
DECLARE parts text[] := '{}'; i integer; n integer := 1 + floor(random() * 4)::integer;
BEGIN
  CASE t
    WHEN 0 THEN RETURN 'POINT ' || dims || ' (' || geotini_test.rnd_pos(dims) || ')';
    WHEN 1 THEN RETURN 'LINESTRING ' || dims || ' ' || geotini_test.rnd_seq(dims, 2 + floor(random() * 40)::integer, random() < 0.2);
    WHEN 2 THEN
      FOR i IN 1 .. n LOOP parts := parts || geotini_test.rnd_seq(dims, 3 + floor(random() * 20)::integer, true); END LOOP;
      RETURN 'POLYGON ' || dims || ' (' || array_to_string(parts, ',') || ')';
    WHEN 3 THEN
      FOR i IN 1 .. n LOOP parts := parts || ('(' || geotini_test.rnd_pos(dims) || ')'); END LOOP;
      RETURN 'MULTIPOINT ' || dims || ' (' || array_to_string(parts, ',') || ')';
    WHEN 4 THEN
      FOR i IN 1 .. n LOOP parts := parts || geotini_test.rnd_seq(dims, 2 + floor(random() * 30)::integer, false); END LOOP;
      RETURN 'MULTILINESTRING ' || dims || ' (' || array_to_string(parts, ',') || ')';
    WHEN 5 THEN
      FOR i IN 1 .. n LOOP
        parts := parts || ('(' || geotini_test.rnd_seq(dims, 3 + floor(random() * 10)::integer, true)
          || CASE WHEN random() < 0.3 THEN ',' || geotini_test.rnd_seq(dims, 3, true) ELSE '' END || ')');
      END LOOP;
      RETURN 'MULTIPOLYGON ' || dims || ' (' || array_to_string(parts, ',') || ')';
    ELSE
      FOR i IN 1 .. n LOOP
        parts := parts || geotini_test.rnd_geom(CASE WHEN depth < 2 THEN floor(random() * 7)::integer ELSE floor(random() * 6)::integer END, dims, depth + 1);
      END LOOP;
      RETURN 'GEOMETRYCOLLECTION ' || dims || ' (' || array_to_string(parts, ',') || ')';
  END CASE;
END $$;

DO $$
DECLARE
  t integer; dims text; p integer; zp integer; mp integer; i integer; w text; g geometry; d geometry; n integer := 0;
  cs text; fv text; s text; b bytea;
BEGIN
  PERFORM setseed(0.25);
  FOR i IN 1 .. 60 LOOP
    FOR t IN 0 .. 6 LOOP
      FOREACH dims IN ARRAY ARRAY['', 'Z', 'ZM'] LOOP
        p := (ARRAY[5, 6, 7, 3, 9, 0])[1 + (i % 6)];
        zp := (ARRAY[-1, 2, 0])[1 + (i % 3)]; mp := (ARRAY[-1, 3, 1])[1 + (i % 3)];
        w := geotini_test.rnd_geom(t, dims, 0);
        g := ST_GeomFromText(w, 4326);
        cs := (ARRAY['none', 'short', 'full'])[1 + (i % 3)]; fv := (ARRAY['default', 'size', 'speed'])[1 + (i % 4 % 3)];
        s := geotini.geotini_encode(g, p, zp, mp, cs, fv);
        d := geotini.geotini_decode_geometry(s, 4326);
        -- Every encoder writes the string's bits for a value, and the
        -- value decodes to the same geometry.
        b := geotini.geotini_encode_bytes(g, p, zp, mp, cs, fv);
        IF b IS DISTINCT FROM geotini.geotini_to_bytes(s)
           OR ST_AsEWKB(geotini.geotini_decode_geometry_bytes(b, 4326, cs <> 'none')) <> ST_AsEWKB(d) THEN
          RAISE EXCEPTION 'value differs: % at p%: %', w, p, encode(b, 'hex');
        END IF;
        IF ST_GeometryType(d) <> ST_GeometryType(g) OR ST_NDims(d) <> ST_NDims(g) OR ST_NPoints(d) <> ST_NPoints(g)
           OR ST_NumGeometries(d) <> ST_NumGeometries(g) OR ST_SRID(d) <> 4326 THEN
          RAISE EXCEPTION 'shape changed: % at p%: %', w, p, ST_AsEWKT(d);
        END IF;
        IF EXISTS (
          SELECT 1 FROM ST_DumpPoints(g) x FULL JOIN ST_DumpPoints(d) y ON x.path = y.path
          WHERE x.path IS NULL OR y.path IS NULL
             OR float8send(ST_X(y.geom)) <> float8send(geotini_test.q(ST_X(x.geom), p))
             OR float8send(ST_Y(y.geom)) <> float8send(geotini_test.q(ST_Y(x.geom), p))
             OR (dims <> '' AND float8send(ST_Z(y.geom)) <> float8send(geotini_test.q(ST_Z(x.geom), CASE WHEN zp < 0 THEN p ELSE zp END)))
             OR (dims = 'ZM' AND float8send(ST_M(y.geom)) <> float8send(geotini_test.q(ST_M(x.geom), CASE WHEN mp < 0 THEN p ELSE mp END)))) THEN
          RAISE EXCEPTION 'coordinates differ: % at p% z% m%: %', w, p, zp, mp, ST_AsEWKT(d);
        END IF;
        n := n + 1;
      END LOOP;
    END LOOP;
  END LOOP;
  RAISE WARNING 'postgis random: % geometries, every ordinate exact', n;
END $$;

DO $$
DECLARE w text; got text;
BEGIN
  FOREACH w IN ARRAY ARRAY['POINT M (1 2 3)', 'CIRCULARSTRING(0 0,1 1,2 0)', 'TRIANGLE((0 0,0 1,1 1,0 0))',
    'TIN(((0 0 0,0 0 1,0 1 0,0 0 0)))', 'POLYHEDRALSURFACE(((0 0 0,0 1 0,1 1 0,0 0 0)))', 'MULTIPOINT(EMPTY,(1 2))'] LOOP
    got := geotini_test.code_of(format('SELECT geotini.geotini_encode(%L::geometry)', w));
    IF got <> 'UNSUPPORTED_GEOMETRY' THEN RAISE EXCEPTION '% gave %', w, got; END IF;
    got := geotini_test.code_of(format('SELECT geotini.geotini_encode_bytes(%L::geometry)', w));
    IF got <> 'UNSUPPORTED_GEOMETRY' THEN RAISE EXCEPTION 'encode_bytes of % gave %', w, got; END IF;
  END LOOP;
  RAISE WARNING 'postgis refused: 6 geometries';
END $$;

SELECT 'postgis round trips pass' AS result, postgis_lib_version() AS postgis, geotini.geotini_version() AS geotini;
