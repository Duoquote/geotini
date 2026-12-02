-- Run by the image's entrypoint on first start, after PostGIS is set up.
CREATE EXTENSION IF NOT EXISTS geotini;
CREATE EXTENSION IF NOT EXISTS geotini_postgis;
