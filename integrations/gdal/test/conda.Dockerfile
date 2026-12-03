# GDAL from conda-forge, for running the driver's tests where the
# ghcr.io/osgeo/gdal images can't be pulled:
#
#   docker build -f integrations/gdal/test/conda.Dockerfile --build-arg GDAL=3.8 -t geotini-gdal:3.8 integrations/gdal/test
#
# CI uses the ghcr.io images instead (.github/workflows/gis.yml).
FROM mambaorg/micromamba:latest
ARG GDAL=3.13
ARG PYTHON=3.12
RUN micromamba install -y -n base -c conda-forge "gdal=${GDAL}" "python=${PYTHON}" && micromamba clean -a -y
ENV PATH=/opt/conda/bin:$PATH
