//! Python objects to geotini's Rust types, with the checks of the pure
//! encoder in the order it makes them.
//!
//! The pure encoder (`_enc.py`) tries its fast paths first and falls back to
//! the canonical encoder, which defines the errors: walking the geometry
//! depth first, the first position that isn't a list or tuple of 2 to 4
//! values, or that has a different number of values than the first one, is
//! a TypeError; the first value that isn't a finite number, or rounds past
//! 2^50, is a ValueError, latitude first, then longitude, Z and M. This
//! module walks in the same order and raises the same type and message.
//! `encode_line` walks its points the same way, as the LineString's path.
//!
//! One wrinkle: at precision 7 and below, except with favor 'size', the
//! fast paths read a position as anything with `len() == 2` and `[0]`,
//! `[1]` (a numpy row, an `array.array`), and only the canonical encoder
//! insists on a list or tuple. So the pure encoder takes such positions
//! when its fast path succeeds (every position has 2 values, each scaled
//! position is under 2^31 or so, and the first one is on the globe) and
//! raises TypeError at the first of them otherwise. `Conv` remembers the
//! first such "loose" position and applies the same rule at the end.

use geotini::{Coords, Dim, Favor, Geometry, Options, Position};
use pyo3::exceptions::{
    PyAttributeError, PyIndexError, PyKeyError, PyOverflowError, PyTypeError, PyValueError,
};
use pyo3::intern;
use pyo3::prelude::*;
use pyo3::sync::PyOnceLock;
use pyo3::types::{PyBool, PyBytes, PyDict, PyFloat, PyInt, PyList, PyString, PyTuple, PyType};

use crate::repr;

static REAL: PyOnceLock<Py<PyType>> = PyOnceLock::new();
static MAPPING: PyOnceLock<Py<PyType>> = PyOnceLock::new();

const POW: [f64; 16] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15,
];
const LIMIT: f64 = (1u64 << 50) as f64;
const H: f64 = 0.49999999999999994;
const MAX_DEPTH: u32 = 32;

/// Why a walk stopped: one of the pure encoder's own errors, or an exception
/// from the caller's objects (a failing `__geo_interface__`, say), which
/// passes through unchanged.
enum Fail {
    Type(String),
    Value(String),
    Py(PyErr),
}

impl From<PyErr> for Fail {
    fn from(e: PyErr) -> Self {
        Fail::Py(e)
    }
}

type R<T> = Result<T, Fail>;

fn is_array(x: &Bound<'_, PyAny>) -> bool {
    x.is_instance_of::<PyList>() || x.is_instance_of::<PyTuple>()
}

/// `_list`: a list or tuple, else TypeError.
fn list<'py>(v: Bound<'py, PyAny>) -> R<Bound<'py, PyAny>> {
    if is_array(&v) {
        Ok(v)
    } else {
        let name = v
            .get_type()
            .name()
            .map(|n| n.to_string())
            .unwrap_or_default();
        Err(Fail::Type(format!("Expected a list, got {name}")))
    }
}

fn len(x: &Bound<'_, PyAny>) -> PyResult<usize> {
    if let Ok(l) = x.cast_exact::<PyList>() {
        Ok(l.len())
    } else if let Ok(t) = x.cast_exact::<PyTuple>() {
        Ok(t.len())
    } else {
        x.len()
    }
}

fn item<'py>(x: &Bound<'py, PyAny>, i: usize) -> PyResult<Bound<'py, PyAny>> {
    if let Ok(l) = x.cast_exact::<PyList>() {
        l.get_item(i)
    } else if let Ok(t) = x.cast_exact::<PyTuple>() {
        t.get_item(i)
    } else {
        x.get_item(i)
    }
}

/// Calls `f` on each item of a list or tuple, in order.
fn each<'py>(x: &Bound<'py, PyAny>, mut f: impl FnMut(Bound<'py, PyAny>) -> R<()>) -> R<()> {
    if let Ok(l) = x.cast_exact::<PyList>() {
        for it in l.iter() {
            f(it)?;
        }
    } else if let Ok(t) = x.cast_exact::<PyTuple>() {
        for it in t.iter() {
            f(it)?;
        }
    } else {
        for it in x.try_iter()? {
            f(it?)?;
        }
    }
    Ok(())
}

/// `_num`: a number that isn't a bool, as a float, or None. An int too large
/// for a float is None, like a str.
fn num(x: &Bound<'_, PyAny>) -> PyResult<Option<f64>> {
    if let Ok(f) = x.cast_exact::<PyFloat>() {
        return Ok(Some(f.value()));
    }
    let py = x.py();
    if x.is_exact_instance_of::<PyInt>() {
        return match x.extract::<f64>() {
            Ok(v) => Ok(Some(v)),
            Err(e) if e.is_instance_of::<PyOverflowError>(py) => Ok(None),
            Err(e) => Err(e),
        };
    }
    if x.is_instance_of::<PyBool>()
        || x.is_instance_of::<PyString>()
        || x.is_instance_of::<PyBytes>()
    {
        return Ok(None);
    }
    if !x.is_instance(REAL.import(py, "numbers", "Real")?)? {
        return Ok(None);
    }
    match x.extract::<f64>() {
        Ok(v) => Ok(Some(v)),
        Err(e)
            if e.is_instance_of::<PyTypeError>(py)
                || e.is_instance_of::<PyValueError>(py)
                || e.is_instance_of::<PyOverflowError>(py) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

/// `_quant`'s checks: finite after scaling, and at most 2^50 after rounding
/// half away from zero. One multiplication, no fused multiply-add.
fn quant_error(v: f64, sc: f64, x: &Bound<'_, PyAny>) -> Option<Fail> {
    let w = v * sc;
    if !w.is_finite() {
        return Some(Fail::Value(format!("Invalid coordinate: {}", repr(x))));
    }
    let a = w.abs();
    let fl = a.floor();
    let r = if a - fl >= 0.5 { fl + 1.0 } else { fl };
    if r > LIMIT {
        return Some(Fail::Value(format!("Coordinate too large: {}", repr(x))));
    }
    None
}

/// `_geometry`: a dict (or None) as it is, else its `__geo_interface__`
/// when it has one.
fn geometry_of<'py>(g: Bound<'py, PyAny>) -> PyResult<Bound<'py, PyAny>> {
    if g.is_none() || g.is_instance_of::<PyDict>() {
        return Ok(g);
    }
    match g.getattr_opt(intern!(g.py(), "__geo_interface__"))? {
        Some(gi) if !gi.is_none() => Ok(gi),
        _ => Ok(g),
    }
}

/// `node.get(key)`.
fn get<'py>(node: &Bound<'py, PyAny>, key: &Bound<'py, PyString>) -> PyResult<Bound<'py, PyAny>> {
    if let Ok(d) = node.cast_exact::<PyDict>() {
        return Ok(d
            .get_item(key)?
            .unwrap_or_else(|| node.py().None().into_bound(node.py())));
    }
    node.call_method1(intern!(node.py(), "get"), (key,))
}

const TYPE_NAMES: [&str; 7] = [
    "Point",
    "LineString",
    "Polygon",
    "MultiPoint",
    "MultiLineString",
    "MultiPolygon",
    "GeometryCollection",
];

/// `TYPE_INDEX.get(t)` for a str `t`. Names written in Python source are
/// interned, so the identity check against the interned names usually
/// answers. Otherwise (a dict from `json.loads`, say) the names of the same
/// length are compared as str objects: getting a str's text as UTF-8 costs
/// an allocation under the stable ABI for 3.9, about 60 ns a call.
fn type_index(t: &Bound<'_, PyAny>) -> Option<u8> {
    let py = t.py();
    let interned = [
        intern!(py, "Point"),
        intern!(py, "LineString"),
        intern!(py, "Polygon"),
        intern!(py, "MultiPoint"),
        intern!(py, "MultiLineString"),
        intern!(py, "MultiPolygon"),
        intern!(py, "GeometryCollection"),
    ];
    if let Some(i) = interned.iter().position(|s| t.is(*s)) {
        return Some(i as u8);
    }
    let n = t.cast::<PyString>().ok()?.len().ok()?;
    (0..7)
        .find(|&i| TYPE_NAMES[i].len() == n && t.eq(interned[i]).unwrap_or(false))
        .map(|i| i as u8)
}

/// `t == 'Feature'`, with the same shortcut.
fn is_feature(t: &Bound<'_, PyAny>) -> PyResult<bool> {
    let feature = intern!(t.py(), "Feature");
    if t.is(feature) {
        return Ok(true);
    }
    t.eq(feature)
}

struct Conv<'py> {
    py: Python<'py>,
    f: f64,
    xf: [f64; 2],
    /// The pure fast paths run (precision 7 and below, not favor 'size'),
    /// so loose positions can be taken.
    loose_ok: bool,
    /// Values per position, from the first one; 0 before it.
    dims: usize,
    /// The first position that isn't a list or tuple.
    first_loose: Option<Bound<'py, PyAny>>,
    /// Every position so far would pass the fast paths' own check.
    fast_ok: bool,
    /// The first position, latitude and longitude scaled.
    first: Option<(f64, f64)>,
    positions: usize,
}

impl<'py> Conv<'py> {
    fn new(py: Python<'py>, o: &Options) -> Self {
        let p = o.precision as usize;
        Conv {
            py,
            f: POW[p],
            xf: [
                POW[o.z_precision.unwrap_or(o.precision) as usize],
                POW[o.m_precision.unwrap_or(o.precision) as usize],
            ],
            loose_ok: p < 8 && o.favor != Favor::Size,
            dims: 0,
            first_loose: None,
            fast_ok: true,
            first: None,
            positions: 0,
        }
    }

    /// `_quantize_all`'s test for one position, and the first position.
    fn fast(&mut self, lat: f64, lng: f64) {
        let (x, y) = (lat * self.f, lng * self.f);
        // As in _enc.py, so that NaN fails it too.
        #[allow(clippy::neg_cmp_op_on_partial_ord)]
        let over = !(x * x + y * y < 4.6e18);
        if over {
            self.fast_ok = false;
        }
        if self.first.is_none() {
            self.first = Some((x, y));
        }
    }

    /// Whether the pure fast paths would have encoded the whole input.
    fn fast_accepts(&self) -> bool {
        let f = self.f;
        let round = |v: f64| {
            if v < 0.0 {
                (v - H).trunc()
            } else {
                (v + H).trunc()
            }
        };
        self.fast_ok
            && self.first.is_none_or(|(x, y)| {
                let (a, b) = (round(x), round(y));
                -90.0 * f <= a && a <= 90.0 * f && -180.0 * f <= b && b <= 180.0 * f
            })
    }

    /// `prep_pos` on a list or tuple: 2 to 4 values, as many as the first
    /// position, each a finite number. Appends them to `out` in the order
    /// given. `line` says the order is `[lat, lng]`.
    fn strict(&mut self, c: &Bound<'py, PyAny>, line: bool, out: &mut Vec<f64>) -> R<()> {
        let n = len(c)?;
        if !(2..=4).contains(&n) {
            return Err(Fail::Type(format!("Invalid position: {}", repr(c))));
        }
        if self.dims != 0 && self.dims != n {
            return Err(Fail::Type(
                "Positions have different numbers of values".into(),
            ));
        }
        self.dims = n;
        let at = out.len();
        for i in 0..n {
            let x = item(c, i)?;
            let Some(v) = num(&x)? else {
                let e = Fail::Value(format!("Invalid coordinate: {}", repr(&x)));
                return Err(e);
            };
            let sc = if i < 2 { self.f } else { self.xf[i - 2] };
            if let Some(e) = quant_error(v, sc, &x) {
                return Err(e);
            }
            out.push(v);
        }
        self.positions += 1;
        if n != 2 {
            self.fast_ok = false;
        } else if line {
            self.fast(out[at], out[at + 1]);
        } else {
            self.fast(out[at + 1], out[at]);
        }
        Ok(())
    }

    /// `strict` for a geometry's position, whose values the pure encoder
    /// checks latitude first, then longitude, Z and M: with two bad values
    /// it names value 1 before value 0. `strict` checks them in the order
    /// given, which keeps its loop as fast as it was (checking in the other
    /// order cost 14% of encoding a 1,000-point LineString), and a bad
    /// value 1 is looked for only once it has failed.
    fn strict_geo(&mut self, c: &Bound<'py, PyAny>, out: &mut Vec<f64>) -> R<()> {
        match self.strict(c, false, out) {
            Err(e @ Fail::Value(_)) => Err(self.latitude_first(c, e)),
            r => r,
        }
    }

    #[cold]
    #[inline(never)]
    fn latitude_first(&self, c: &Bound<'py, PyAny>, e: Fail) -> Fail {
        let y = match item(c, 1) {
            Ok(y) => y,
            Err(err) => return Fail::Py(err),
        };
        match num(&y) {
            Ok(Some(v)) => quant_error(v, self.f, &y).unwrap_or(e),
            Ok(None) => Fail::Value(format!("Invalid coordinate: {}", repr(&y))),
            Err(err) => Fail::Py(err),
        }
    }

    /// A position that isn't a list or tuple, read the way `_quantize_all`
    /// reads it: `len(pt) == 2`, then `pt[la]` and `pt[lo]`, each a number.
    /// Appends its two values in the order given.
    fn loose(&mut self, c: &Bound<'py, PyAny>, line: bool, out: &mut Vec<f64>) -> R<()> {
        let py = self.py;
        let bad = || Fail::Type(format!("Invalid position: {}", repr(c)));
        if !self.loose_ok {
            return Err(bad());
        }
        let caught = |e: PyErr| {
            if e.is_instance_of::<PyTypeError>(py)
                || e.is_instance_of::<PyIndexError>(py)
                || e.is_instance_of::<PyKeyError>(py)
            {
                bad()
            } else {
                Fail::Py(e)
            }
        };
        if len(c).map_err(caught)? != 2 {
            return Err(bad());
        }
        let (la, lo) = if line { (0, 1) } else { (1, 0) };
        let lat = item(c, la).map_err(caught)?;
        let lng = item(c, lo).map_err(caught)?;
        let (Some(lat), Some(lng)) = (num(&lat)?, num(&lng)?) else {
            return Err(bad());
        };
        if self.first_loose.is_none() {
            self.first_loose = Some(c.clone());
        }
        if self.dims != 0 && self.dims != 2 {
            self.fast_ok = false;
        }
        self.dims = 2;
        self.fast(lat, lng);
        self.positions += 1;
        if line {
            out.extend_from_slice(&[lat, lng]);
        } else {
            out.extend_from_slice(&[lng, lat]);
        }
        Ok(())
    }

    /// `LINE` says the order is `[lat, lng]`.
    fn position<const LINE: bool>(&mut self, c: &Bound<'py, PyAny>, out: &mut Vec<f64>) -> R<()> {
        if !is_array(c) {
            self.loose(c, LINE, out)
        } else if LINE {
            self.strict(c, true, out)
        } else {
            self.strict_geo(c, out)
        }
    }

    fn dim(&self) -> Dim {
        Dim::from_size(self.dims).unwrap_or(Dim::Xy)
    }

    /// `prep_path`: a list of positions.
    fn path(&mut self, coords: Bound<'py, PyAny>) -> R<Coords> {
        let coords = list(coords)?;
        let flat = self.positions_of::<false>(&coords)?;
        Coords::from_flat(self.dim(), flat)
            .map_err(|_| Fail::Type("Positions have different numbers of values".into()))
    }

    /// The positions of a list or tuple, flat, in the order given.
    fn positions_of<const LINE: bool>(&mut self, coords: &Bound<'py, PyAny>) -> R<Vec<f64>> {
        let mut flat = Vec::with_capacity(len(coords)? * 2);
        each(coords, |c| self.position::<LINE>(&c, &mut flat))?;
        if flat.len() % self.dims.max(2) != 0 {
            return Err(Fail::Type(
                "Positions have different numbers of values".into(),
            ));
        }
        Ok(flat)
    }

    fn rings(&mut self, p: Bound<'py, PyAny>) -> R<Vec<Coords>> {
        let p = list(p)?;
        let mut out = Vec::with_capacity(len(&p)?);
        each(&p, |r| {
            out.push(self.path(r)?);
            Ok(())
        })?;
        Ok(out)
    }

    /// `prep`: one geometry, depth first.
    fn node(&mut self, g: Bound<'py, PyAny>, depth: u32) -> R<Geometry> {
        let py = self.py;
        let g = geometry_of(g)?;
        let t = if g.is_none() {
            None
        } else {
            match get(&g, intern!(py, "type")) {
                Ok(t) => Some(t),
                Err(e) if e.is_instance_of::<PyAttributeError>(py) => None,
                Err(e) => return Err(e.into()),
            }
        };
        let ty = t.as_ref().and_then(type_index);
        let Some(ty) = ty else {
            return Err(Fail::Type(format!("Invalid geometry: {}", repr(&g))));
        };
        if ty == 6 {
            if depth >= MAX_DEPTH {
                return Err(Fail::Value(
                    "GeometryCollection nested more than 32 deep".into(),
                ));
            }
            let members = list(get(&g, intern!(py, "geometries"))?)?;
            let mut out = Vec::with_capacity(len(&members)?);
            each(&members, |m| {
                out.push(self.node(m, depth + 1)?);
                Ok(())
            })?;
            return Ok(Geometry::GeometryCollection(out));
        }
        let c = list(get(&g, intern!(py, "coordinates"))?)?;
        Ok(match ty {
            0 => {
                if len(&c)? == 0 {
                    Geometry::Point(None)
                } else {
                    let mut v = Vec::with_capacity(4);
                    self.strict_geo(&c, &mut v)?;
                    Geometry::Point(Position::from_slice(&v))
                }
            }
            1 => Geometry::LineString(self.path(c)?),
            3 => Geometry::MultiPoint(self.path(c)?),
            4 => {
                let mut out = Vec::with_capacity(len(&c)?);
                each(&c, |x| {
                    out.push(self.path(x)?);
                    Ok(())
                })?;
                Geometry::MultiLineString(out)
            }
            2 => Geometry::Polygon(self.rings(c)?),
            _ => {
                let mut out = Vec::with_capacity(len(&c)?);
                each(&c, |p| {
                    out.push(self.rings(p)?);
                    Ok(())
                })?;
                Geometry::MultiPolygon(out)
            }
        })
    }

    /// The result the pure encoder would give: with a loose position, any
    /// error, or an input its fast paths don't take, is a TypeError at the
    /// first loose position (where `slow_encode` stops).
    fn finish<T>(&self, r: R<T>) -> PyResult<T> {
        let loose_error =
            |c: &Bound<'py, PyAny>| PyTypeError::new_err(format!("Invalid position: {}", repr(c)));
        match (r, &self.first_loose) {
            (Err(Fail::Py(e)), _) => Err(e),
            (Err(_), Some(c)) => Err(loose_error(c)),
            (Err(Fail::Type(m)), None) => Err(PyTypeError::new_err(m)),
            (Err(Fail::Value(m)), None) => Err(PyValueError::new_err(m)),
            (Ok(_), Some(c)) if !self.fast_accepts() => Err(loose_error(c)),
            (Ok(v), _) => Ok(v),
        }
    }
}

pub(crate) fn is_mapping(x: &Bound<'_, PyAny>) -> PyResult<bool> {
    if x.is_instance_of::<PyDict>() {
        return Ok(true);
    }
    x.is_instance(MAPPING.import(x.py(), "collections.abc", "Mapping")?)
}

/// The argument of `encode`: a geometry, a Feature or anything with
/// `__geo_interface__`. Returns the geometry and its number of positions.
pub(crate) fn geometry<'py>(
    py: Python<'py>,
    g: Bound<'py, PyAny>,
    o: &Options,
) -> PyResult<(Geometry, usize)> {
    let mut g = g;
    if !g.is_exact_instance_of::<PyDict>() {
        g = geometry_of(g)?;
    }
    if is_mapping(&g)? && is_feature(&get(&g, intern!(py, "type"))?)? {
        g = geometry_of(get(&g, intern!(py, "geometry"))?)?;
    }
    let mut cv = Conv::new(py, o);
    // The pure fast paths, and with them loose positions, only take a
    // geometry that's a mapping here; anything else (a second
    // `__geo_interface__`, say) goes to its canonical encoder.
    if !is_mapping(&g)? {
        cv.loose_ok = false;
    }
    let r = cv.node(g, 0);
    let g = cv.finish(r)?;
    Ok((g, cv.positions))
}

/// The argument of `encode_line`: `[[lat, lng], ...]`. Returns the values
/// flat, in the order given, and their dimension. The points are walked as
/// the path of a LineString is, with latitude first.
pub(crate) fn line<'py>(
    py: Python<'py>,
    points: Bound<'py, PyAny>,
    o: &Options,
) -> PyResult<(Vec<f64>, Dim)> {
    if !is_array(&points) {
        return Err(PyTypeError::new_err("Expected a list of [lat, lng] points"));
    }
    let mut cv = Conv::new(py, o);
    let r = cv.positions_of::<true>(&points);
    let flat = cv.finish(r)?;
    Ok((flat, cv.dim()))
}
