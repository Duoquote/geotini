-- Removes the PL/pgSQL geotini, and the PostGIS overloads if they're there.
--
--   psql -f geotini_uninstall.sql
--
-- It drops every function in schema geotini, then the schema, and changes
-- nothing if one of your objects still uses them (an index, a generated
-- column, a view): PostgreSQL refuses the DROP and this script stops. Drop
-- those objects first. DROP SCHEMA geotini CASCADE removes them along with
-- geotini, so only use it if that's what you want.

DO $uninstall$
DECLARE
  f regprocedure;
BEGIN
  IF to_regnamespace('geotini') IS NULL THEN
    RAISE NOTICE 'geotini is not installed';
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname IN ('geotini', 'geotini_postgis')) THEN
    RAISE EXCEPTION 'geotini is installed as an extension here: use DROP EXTENSION geotini_postgis, geotini';
  END IF;
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'geotini'::regnamespace LOOP
    EXECUTE 'DROP FUNCTION ' || f;
  END LOOP;
  DROP SCHEMA geotini;
END
$uninstall$;
