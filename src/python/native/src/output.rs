//! Decoded geometries to the plain dicts, lists and floats the pure decoder
//! returns: `{'type': ..., 'coordinates': [...]}` with keys in that order,
//! `{'type': 'GeometryCollection', 'geometries': [...]}`, and every number a
//! float.

use geotini::{Coords, Geometry, GeometryType};
use pyo3::intern;
use pyo3::prelude::*;
use pyo3::types::{PyDict, PyList, PyString};

fn type_name<'py>(py: Python<'py>, t: GeometryType) -> &'py Bound<'py, PyString> {
    match t {
        GeometryType::Point => intern!(py, "Point"),
        GeometryType::LineString => intern!(py, "LineString"),
        GeometryType::Polygon => intern!(py, "Polygon"),
        GeometryType::MultiPoint => intern!(py, "MultiPoint"),
        GeometryType::MultiLineString => intern!(py, "MultiLineString"),
        GeometryType::MultiPolygon => intern!(py, "MultiPolygon"),
        GeometryType::GeometryCollection => intern!(py, "GeometryCollection"),
    }
}

/// Flat values, `dims` per row, as a list of lists of floats.
pub(crate) fn rows<'py>(py: Python<'py>, flat: &[f64], dims: usize) -> PyResult<Bound<'py, PyAny>> {
    let list = PyList::new(
        py,
        flat.chunks_exact(dims)
            .map(|p| PyList::new(py, p).expect("list")),
    )?;
    Ok(list.into_any())
}

fn coords<'py>(py: Python<'py>, c: &Coords) -> PyResult<Bound<'py, PyAny>> {
    rows(py, c.as_flat(), c.dim().size())
}

fn parts<'py>(py: Python<'py>, v: &[Coords]) -> PyResult<Bound<'py, PyAny>> {
    let out = PyList::empty(py);
    for c in v {
        out.append(coords(py, c)?)?;
    }
    Ok(out.into_any())
}

pub(crate) fn geometry<'py>(py: Python<'py>, g: &Geometry) -> PyResult<Bound<'py, PyAny>> {
    let d = PyDict::new(py);
    d.set_item(intern!(py, "type"), type_name(py, g.geometry_type()))?;
    let key = intern!(py, "coordinates");
    match g {
        Geometry::GeometryCollection(v) => {
            let out = PyList::empty(py);
            for m in v {
                out.append(geometry(py, m)?)?;
            }
            d.set_item(intern!(py, "geometries"), out)?;
        }
        Geometry::Point(None) => d.set_item(key, PyList::empty(py))?,
        Geometry::Point(Some(p)) => d.set_item(key, PyList::new(py, p.as_slice())?)?,
        Geometry::LineString(c) | Geometry::MultiPoint(c) => d.set_item(key, coords(py, c)?)?,
        Geometry::MultiLineString(v) | Geometry::Polygon(v) => d.set_item(key, parts(py, v)?)?,
        Geometry::MultiPolygon(v) => {
            let out = PyList::empty(py);
            for p in v {
                out.append(parts(py, p)?)?;
            }
            d.set_item(key, out)?;
        }
    }
    Ok(d.into_any())
}
