-- Encode and decode speed of the native extension (schema geotini) and the
-- PL/pgSQL implementation (schema geotini_pl), next to PostGIS's GeoJSON
-- functions, in microseconds per position. Run by bench.sh, after
-- setup.sql, with postgis, geotini, geotini_postgis and geotini_pl
-- installed. Each query runs REPS times (bench.sh) and the fastest run counts.
--
-- Three tables of synthetic data, made the same way every time (setseed):
-- 20,000 points, 2,000 LineStrings of 200 positions (a random walk with
-- steps of about 10 m), and 1,000 Polygons with a 100-position ring. All at
-- precision 6, SRID 4326.

\set ON_ERROR_STOP 1
SET client_min_messages = warning;
SET max_parallel_workers_per_gather = 0;
SET jit = off;

SELECT setseed(0.125);
CREATE TABLE geotini_test.b_points AS
SELECT ST_SetSRID(ST_MakePoint(round((random() * 360 - 180)::numeric, 6)::float8,
  round((random() * 170 - 85)::numeric, 6)::float8), 4326) AS g
FROM generate_series(1, 20000);

CREATE TABLE geotini_test.b_lines AS
SELECT ST_SetSRID(ST_MakeLine(array_agg(ST_MakePoint(x, y) ORDER BY i)), 4326) AS g
FROM (
  SELECT k, i,
    round((x0 + sum(dx) OVER (PARTITION BY k ORDER BY i))::numeric, 6)::float8 AS x,
    round((y0 + sum(dy) OVER (PARTITION BY k ORDER BY i))::numeric, 6)::float8 AS y
  FROM (SELECT k, random() * 300 - 150 AS x0, random() * 120 - 60 AS y0 FROM generate_series(1, 2000) k) s
  CROSS JOIN LATERAL (SELECT i, (random() - 0.5) * 0.0002 AS dx, (random() - 0.5) * 0.0002 AS dy
    FROM generate_series(1, 200) i) w
) t GROUP BY k;

CREATE TABLE geotini_test.b_polygons AS
SELECT ST_SetSRID(ST_MakePolygon(ST_AddPoint(l, ST_StartPoint(l))), 4326) AS g
FROM (
  SELECT ST_MakeLine(array_agg(ST_MakePoint(
      round((cx + r * (1 + 0.2 * random()) * cos(i * 2 * pi() / 99))::numeric, 6)::float8,
      round((cy + r * (1 + 0.2 * random()) * sin(i * 2 * pi() / 99))::numeric, 6)::float8) ORDER BY i)) AS l
  FROM (SELECT k, random() * 300 - 150 AS cx, random() * 120 - 60 AS cy, 0.001 + random() * 0.01 AS r
    FROM generate_series(1, 1000) k) s
  CROSS JOIN generate_series(0, 98) i
  GROUP BY k
) t;

-- The same data as GeoJSON text, jsonb and geotini strings, to decode from.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['b_points', 'b_lines', 'b_polygons'] LOOP
    EXECUTE format('ALTER TABLE geotini_test.%I ADD gj text, ADD j jsonb, ADD s text', t);
    EXECUTE format('UPDATE geotini_test.%I SET gj = ST_AsGeoJSON(g, 6), j = ST_AsGeoJSON(g, 6)::jsonb, s = geotini.geotini_encode(g, 6)', t);
  END LOOP;
END $$;
VACUUM ANALYZE geotini_test.b_points, geotini_test.b_lines, geotini_test.b_polygons;

CREATE FUNCTION geotini_test.bench(q text, reps integer) RETURNS float8 LANGUAGE plpgsql AS $$
DECLARE t0 timestamptz; best float8 := 'Infinity'; i integer;
BEGIN
  FOR i IN 1 .. reps LOOP
    t0 := clock_timestamp();
    EXECUTE q;
    best := least(best, extract(epoch FROM clock_timestamp() - t0) * 1e6);
  END LOOP;
  RETURN best;
END $$;

CREATE TEMP TABLE results (data text, n integer, what text, us_per_position numeric);

DO $$
DECLARE
  t text; n bigint; c record; reps integer := current_setting('geotini_test.reps')::integer;
BEGIN
  FOREACH t IN ARRAY ARRAY['b_points', 'b_lines', 'b_polygons'] LOOP
    EXECUTE format('SELECT sum(ST_NPoints(g)) FROM geotini_test.%I', t) INTO n;
    FOR c IN SELECT * FROM (VALUES
      (1, 'encode: native, geometry', 'count(geotini.geotini_encode(g, 6))'),
      (2, 'encode: native, jsonb', 'count(geotini.geotini_encode(j, 6))'),
      (3, 'encode: plpgsql, geometry', 'count(geotini_pl.geotini_encode_wkb(ST_AsEWKB(g), 6))'),
      (4, 'encode: plpgsql, jsonb', 'count(geotini_pl.geotini_encode(j, 6))'),
      (5, 'encode: ST_AsGeoJSON', 'count(ST_AsGeoJSON(g, 6))'),
      (6, 'decode: native, geometry', 'count(geotini.geotini_decode_geometry(s))'),
      (7, 'decode: native, jsonb', 'count(geotini.geotini_decode(s))'),
      (8, 'decode: plpgsql, geometry', 'count(ST_GeomFromEWKB(geotini_pl.geotini_decode_wkb(s, 4326)))'),
      (9, 'decode: plpgsql, jsonb', 'count(geotini_pl.geotini_decode(s))'),
      (10, 'decode: ST_GeomFromGeoJSON', 'count(ST_GeomFromGeoJSON(gj))'),
      (11, 'decode: text to jsonb', 'count(gj::jsonb)'),
      (12, 'baseline: count(*)', 'count(g)')) v(k, what, expr) ORDER BY k LOOP
      INSERT INTO results VALUES (t, n, c.what,
        round((geotini_test.bench(format('SELECT %s FROM geotini_test.%I', c.expr, t), reps) / n)::numeric, 3));
    END LOOP;
  END LOOP;
END $$;

\pset footer off
SELECT current_setting('server_version') AS postgres, postgis_lib_version() AS postgis, geotini.geotini_version() AS native;

SELECT what,
  max(us_per_position) FILTER (WHERE data = 'b_points') AS points,
  max(us_per_position) FILTER (WHERE data = 'b_lines') AS lines,
  max(us_per_position) FILTER (WHERE data = 'b_polygons') AS polygons
FROM results GROUP BY what ORDER BY min(ctid);

-- Bytes per position stored: the geotini string, GeoJSON text at
-- precision 6, and the geometry (EWKB).
SELECT data,
  round(sum(octet_length(s))::numeric / sum(ST_NPoints(g)), 2) AS geotini,
  round(sum(octet_length(gj))::numeric / sum(ST_NPoints(g)), 2) AS geojson,
  round(sum(octet_length(ST_AsEWKB(g)))::numeric / sum(ST_NPoints(g)), 2) AS ewkb
FROM (SELECT 'points' AS data, s, gj, g FROM geotini_test.b_points
  UNION ALL SELECT 'lines', s, gj, g FROM geotini_test.b_lines
  UNION ALL SELECT 'polygons', s, gj, g FROM geotini_test.b_polygons) u
GROUP BY data ORDER BY data;
