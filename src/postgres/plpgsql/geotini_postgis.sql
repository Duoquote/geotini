-- geotini for PostGIS: geometry overloads over geotini_encode_wkb and
-- geotini_decode_wkb, and their _bytes twins for binary values. Optional;
-- needs geotini (either implementation) and PostGIS installed first.
--
--   psql -f geotini_postgis.sql
--
-- The native extension ships this same file as the extension
-- geotini_postgis (CREATE EXTENSION geotini_postgis).
--
-- PostGIS can live in any schema, so its name is looked up here and written
-- into the function bodies. That keeps them working with any search_path,
-- including the empty one pg_dump and pg_restore use, so indexes and
-- generated columns on these functions restore.

DO $install$
DECLARE
  s text;
BEGIN
  SELECT n.nspname INTO s FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'postgis';
  IF s IS NULL THEN
    RAISE EXCEPTION 'geotini_postgis needs PostGIS: run CREATE EXTENSION postgis first';
  END IF;
  IF to_regprocedure('geotini.geotini_encode_wkb(bytea,integer,integer,integer,text,text)') IS NULL THEN
    RAISE EXCEPTION 'geotini_postgis needs geotini: install geotini.sql or CREATE EXTENSION geotini first';
  END IF;
  IF to_regprocedure('geotini.geotini_encode_wkb_bytes(bytea,integer,integer,integer,text,text)') IS NULL THEN
    RAISE EXCEPTION 'geotini_postgis needs a geotini with binary values: install the newer geotini.sql first';
  END IF;

  -- The geometry's coordinates are encoded as they are, in its own SRID;
  -- geotini stores no SRID. Transform to EPSG:4326 first for longitude and
  -- latitude: geotini_encode(ST_Transform(geom, 4326)).
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION geotini.geotini_encode(geom %1$I.geometry, "precision" integer DEFAULT 5,
      z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none',
      favor text DEFAULT 'default')
    RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS 'SELECT geotini.geotini_encode_wkb(%1$I.st_asewkb($1), $2, $3, $4, $5, $6)'
  $f$, s);
  EXECUTE format($f$
    COMMENT ON FUNCTION geotini.geotini_encode(%1$I.geometry, integer, integer, integer, text, text) IS
      'Encodes a PostGIS geometry, Z and M included. The SRID is dropped: transform to 4326 first.'
  $f$, s);

  -- The decoded geometry gets the SRID given, 4326 unless said otherwise.
  -- checksum, max_length and max_positions are geotini_decode's.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION geotini.geotini_decode_geometry(s text, srid integer DEFAULT 4326,
      checksum boolean DEFAULT false, max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576)
    RETURNS %1$I.geometry LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS 'SELECT %1$I.st_geomfromewkb(geotini.geotini_decode_wkb($1, $2, $3, $4, $5))'
  $f$, s);
  EXECUTE $f$
    COMMENT ON FUNCTION geotini.geotini_decode_geometry(text, integer, boolean, bigint, bigint) IS
      'Decodes a string to a PostGIS geometry with the given SRID (default 4326).'
  $f$;

  -- The same for binary values (SPEC.md section 23), over
  -- geotini_encode_wkb_bytes and geotini_decode_wkb_bytes.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION geotini.geotini_encode_bytes(geom %1$I.geometry, "precision" integer DEFAULT 5,
      z_precision integer DEFAULT -1, m_precision integer DEFAULT -1, checksum text DEFAULT 'none',
      favor text DEFAULT 'default')
    RETURNS bytea LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS 'SELECT geotini.geotini_encode_wkb_bytes(%1$I.st_asewkb($1), $2, $3, $4, $5, $6)'
  $f$, s);
  EXECUTE format($f$
    COMMENT ON FUNCTION geotini.geotini_encode_bytes(%1$I.geometry, integer, integer, integer, text, text) IS
      'Encodes a PostGIS geometry as a binary value, Z and M included. The SRID is dropped.'
  $f$, s);
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION geotini.geotini_decode_geometry_bytes(value bytea, srid integer DEFAULT 4326,
      checksum boolean DEFAULT false, max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576)
    RETURNS %1$I.geometry LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    AS 'SELECT %1$I.st_geomfromewkb(geotini.geotini_decode_wkb_bytes($1, $2, $3, $4, $5))'
  $f$, s);
  EXECUTE $f$
    COMMENT ON FUNCTION geotini.geotini_decode_geometry_bytes(bytea, integer, boolean, bigint, bigint) IS
      'Decodes a binary value to a PostGIS geometry with the given SRID (default 4326).'
  $f$;
  -- Its text twin, for quoted literals and untyped parameters: bytea's hex
  -- form, or NOT_A_BLOB, as geotini_decode_wkb_bytes(text, ...) has it. A
  -- geotini without that twin gets none here either.
  IF to_regprocedure('geotini.geotini_decode_wkb_bytes(text,integer,boolean,bigint,bigint)') IS NOT NULL THEN
    EXECUTE format($f$
      CREATE OR REPLACE FUNCTION geotini.geotini_decode_geometry_bytes(value text, srid integer DEFAULT 4326,
        checksum boolean DEFAULT false, max_length bigint DEFAULT 16777216, max_positions bigint DEFAULT 1048576)
      RETURNS %1$I.geometry LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
      AS 'SELECT %1$I.st_geomfromewkb(geotini.geotini_decode_wkb_bytes($1, $2, $3, $4, $5))'
    $f$, s);
  END IF;
END
$install$;
