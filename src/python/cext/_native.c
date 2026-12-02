/*
 * geotini._native as a CPython extension in C, over libgeotini (src/c), the
 * C interface to the Rust crate in src/rust.
 *
 * It's the compiled module for the Pythons the PyO3 one (../native) can't
 * serve: CPython 3.2 to 3.8, and platforms PyO3 has no wheel for (32-bit
 * Windows). Both are built from the same Rust crate and must behave the
 * same in every observable way: the same strings, the same dicts, lists and
 * floats back (keys in the same order), geotini._error.GeotiniError with the
 * same codes, and TypeError or ValueError for the same bad input. The input
 * walk below is a port of ../native/src/input.rs, which matches the pure
 * encoder (geotini/_enc.py) check for check; tests/test_native.py compares
 * all three.
 *
 * It's written against the stable ABI of CPython 3.2 (Py_LIMITED_API
 * 0x03020000), so one binary loads on 3.2 and every later version that has
 * the stable ABI. That rules out a few things:
 *
 * - No buffer protocol (PyObject_GetBuffer is stable only from 3.11). The
 *   batch functions read buffers through memoryview(x).tobytes(), like the
 *   PyO3 module does under its abi3-py39 floor, and return memoryviews made
 *   with memoryview.cast, which arrived in 3.3. On 3.2 the module has no
 *   batch functions.
 * - No keyword-only arguments in PyArg_ParseTupleAndKeywords ('$' is 3.3),
 *   so arguments are parsed by parse_args() below.
 * - Before 3.6, decode returns OrderedDicts, as geotini/_pure.py does there.
 *
 * Single geometries go to libgeotini as one-item ragged arrays (the batch
 * functions), which skip JSON entirely. A GeometryCollection has no ragged
 * layout, so it goes through the GeoJSON text functions; numbers are
 * written and read with PyOS_double_to_string and PyOS_string_to_double,
 * which round-trip every double exactly and ignore the C locale.
 */
#define PY_SSIZE_T_CLEAN
#ifndef Py_LIMITED_API
#define Py_LIMITED_API 0x03020000
#endif
#include <Python.h>

#include <math.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "geotini.h"

/* The checks below compute x * x + y * y and v * f exactly as the pure
 * encoder does: a fused multiply-add would change which inputs pass. The
 * build passes -ffp-contract=off to gcc and clang; MSVC doesn't contract
 * under /fp:precise. */
#if defined(__clang__)
#pragma STDC FP_CONTRACT OFF
#endif

#ifndef GEOTINI_PY_VERSION
#define GEOTINI_PY_VERSION "0.1.0"
#endif

/* Work this size or larger runs with the GIL released, the same limits as
 * the PyO3 module: characters for decoding, positions for encoding. */
#define DETACH_CHARS 2048
#define DETACH_POSITIONS 512

#define MAX_DEPTH 32
static const double LIMIT = 1125899906842624.0; /* 2^50 */
static const double H = 0.49999999999999994;
static const double POW[16] = {1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15};

static const char *const TYPE_NAMES[7] = {"Point", "LineString", "Polygon", "MultiPoint",
                                          "MultiLineString", "MultiPolygon", "GeometryCollection"};

/* Module state. The module is single-phase and keeps these for the life of
 * the process, like the PyO3 module's statics. */
static PyObject *GeotiniError;   /* geotini._error.GeotiniError */
static PyObject *OrderedDict;    /* collections.OrderedDict before 3.6, else NULL */
static PyObject *Real;           /* numbers.Real, imported on first use */
static PyObject *Mapping;        /* collections.abc.Mapping, imported on first use */
static PyObject *S_TYPE[7], *S_FEATURE, *S_type, *S_coordinates, *S_geometries, *S_geometry, *S_geo_interface, *S_get,
    *S_index, *S_cast, *S_tobytes;

/* ------------------------------------------------------------ small vectors */

typedef struct {
    double *v;
    size_t n, cap;
} dvec;

typedef struct {
    int64_t *v;
    size_t n, cap;
} ivec;

typedef struct {
    char *v;
    size_t n, cap;
} cvec;

static int grow(void **p, size_t *cap, size_t need, size_t size) {
    size_t c = *cap ? *cap : 16;
    void *q;
    while (c < need) {
        if (c > ((size_t)-1) / 2 / size) {
            PyErr_NoMemory();
            return -1;
        }
        c *= 2;
    }
    q = realloc(*p, c * size);
    if (!q) {
        PyErr_NoMemory();
        return -1;
    }
    *p = q;
    *cap = c;
    return 0;
}

static int dpush(dvec *d, double x) {
    if (d->n == d->cap && grow((void **)&d->v, &d->cap, d->n + 1, sizeof(double)) < 0) return -1;
    d->v[d->n++] = x;
    return 0;
}

static int ipush(ivec *d, int64_t x) {
    if (d->n == d->cap && grow((void **)&d->v, &d->cap, d->n + 1, sizeof(int64_t)) < 0) return -1;
    d->v[d->n++] = x;
    return 0;
}

static int cput(cvec *d, const char *s, size_t n) {
    if (d->n + n + 1 > d->cap && grow((void **)&d->v, &d->cap, d->n + n + 1, 1) < 0) return -1;
    memcpy(d->v + d->n, s, n);
    d->n += n;
    d->v[d->n] = 0;
    return 0;
}

static int cputs(cvec *d, const char *s) { return cput(d, s, strlen(s)); }

/* ------------------------------------------------------------------ helpers */

/* type(x).__name__, as a new str, or "" when even that fails. */
static PyObject *type_name(PyObject *x) {
    PyObject *n = PyObject_GetAttrString((PyObject *)Py_TYPE(x), "__name__");
    if (!n) {
        PyErr_Clear();
        n = PyUnicode_FromString("");
    }
    return n;
}

/* repr(x), or "<object>" when repr raises, as the PyO3 module does. */
static PyObject *repr_of(PyObject *x) {
    PyObject *r = PyObject_Repr(x);
    if (!r) {
        PyErr_Clear();
        r = PyUnicode_FromString("<object>");
    }
    return r;
}

/* Raises exc with the message prefix + repr(x). */
static void raise_repr(PyObject *exc, const char *prefix, PyObject *x) {
    PyObject *r = repr_of(x);
    if (r) {
        PyErr_Format(exc, "%s%U", prefix, r);
        Py_DECREF(r);
    }
}

/* geotini._error.GeotiniError(code), raised, with .index when index >= 0. */
static void raise_geotini(int32_t code, Py_ssize_t index) {
    PyObject *e = PyObject_CallFunction(GeotiniError, "s", geotini_error_name(code));
    if (!e) return;
    if (index >= 0) {
        PyObject *i = PyLong_FromSsize_t(index);
        if (!i || PyObject_SetAttr(e, S_index, i) < 0) {
            Py_XDECREF(i);
            Py_DECREF(e);
            return;
        }
        Py_DECREF(i);
    }
    PyErr_SetObject((PyObject *)Py_TYPE(e), e);
    Py_DECREF(e);
}

/* A library error that isn't a string's refusal: the encoder's ValueError,
 * or SystemError for a library bug. */
static void raise_status(int32_t code) {
    if (code >= GEOTINI_NULL_POINTER)
        PyErr_Format(PyExc_SystemError, "libgeotini: %s (%s)", geotini_error_message(code), geotini_error_name(code));
    else
        PyErr_SetString(PyExc_ValueError, geotini_error_message(code));
}

static int is_decode_code(int32_t code) { return code >= GEOTINI_TRUNCATED && code <= GEOTINI_WRONG_TYPE; }

/* A dict {'type': name, key: value}, in that order: an OrderedDict before
 * 3.6. Steals value. */
static PyObject *geometry_dict(PyObject *name, PyObject *key, PyObject *value) {
    PyObject *d;
    if (!value) return NULL;
    if (OrderedDict) {
        d = PyObject_CallObject(OrderedDict, NULL);
        if (d && (PyObject_SetItem(d, S_type, name) < 0 || PyObject_SetItem(d, key, value) < 0)) Py_CLEAR(d);
    } else {
        d = PyDict_New();
        if (d && (PyDict_SetItem(d, S_type, name) < 0 || PyDict_SetItem(d, key, value) < 0)) Py_CLEAR(d);
    }
    Py_DECREF(value);
    return d;
}

/* s == name for a str s, without PyUnicode_CompareWithASCIIString: Python
 * 3.2's python3.dll forwards that one to an export python32.dll doesn't
 * have, so a module calling it doesn't load there. Keyword names and type
 * names are usually interned, and the identity check answers. */
static int str_eq(PyObject *s, PyObject *name) {
    int r;
    if (s == name) return 1;
    r = PyObject_RichCompareBool(s, name, Py_EQ);
    if (r < 0) {
        PyErr_Clear();
        return 0;
    }
    return r;
}

/* An interned str for a name of the argument tables below, made once. */
static PyObject *arg_name(const char *s) {
    static struct {
        const char *c;
        PyObject *o;
    } cache[32];
    int i;
    for (i = 0; i < 32 && cache[i].c; i++)
        if (cache[i].c == s) return cache[i].o;
    if (i == 32) return NULL; /* the tables have fewer names than that */
    cache[i].o = PyUnicode_InternFromString(s);
    if (cache[i].o) cache[i].c = s;
    return cache[i].o;
}

/* ------------------------------------------------------------ argument parsing
 *
 * Python-style arguments: the first npos names may be given by position,
 * the rest only by keyword; the first nreq are required. out[i] is a
 * borrowed reference, or NULL when the argument wasn't given. */
static int parse_args(const char *fn, PyObject *args, PyObject *kw, const char *const *names, int nnames, int npos,
                      int nreq, PyObject **out) {
    Py_ssize_t n = PyTuple_Size(args), pos = 0;
    PyObject *k, *v;
    int i;
    for (i = 0; i < nnames; i++) out[i] = NULL;
    if (n > npos) {
        PyErr_Format(PyExc_TypeError, "%s() takes at most %d positional arguments (%zd given)", fn, npos, n);
        return -1;
    }
    for (i = 0; i < n; i++) out[i] = PyTuple_GetItem(args, i);
    if (kw) {
        while (PyDict_Next(kw, &pos, &k, &v)) {
            int found = -1;
            if (PyUnicode_Check(k)) {
                for (i = 0; i < nnames; i++) {
                    PyObject *name = arg_name(names[i]);
                    if (!name) {
                        if (!PyErr_Occurred()) PyErr_SetString(PyExc_SystemError, "geotini: too many argument names");
                        return -1;
                    }
                    if (str_eq(k, name)) {
                        found = i;
                        break;
                    }
                }
            }
            if (found < 0) {
                PyErr_Format(PyExc_TypeError, "%s() got an unexpected keyword argument %R", fn, k);
                return -1;
            }
            if (out[found]) {
                PyErr_Format(PyExc_TypeError, "%s() got multiple values for argument '%s'", fn, names[found]);
                return -1;
            }
            out[found] = v;
        }
    }
    for (i = 0; i < nreq; i++) {
        if (!out[i]) {
            PyErr_Format(PyExc_TypeError, "%s() missing required argument '%s'", fn, names[i]);
            return -1;
        }
    }
    return 0;
}

/* ------------------------------------------------------------------ options */

/* _precision of _enc.py: an int (not a bool) from 0 to 15, or None for the
 * default. Anything else is a ValueError. */
static int precision_of(PyObject *v, const char *name, int def) {
    if (!v || v == Py_None) return def;
    if (PyLong_Check(v) && !PyBool_Check(v)) {
        long long p = PyLong_AsLongLong(v);
        if (p == -1 && PyErr_Occurred())
            PyErr_Clear();
        else if (p >= 0 && p <= 15)
            return (int)p;
    }
    {
        PyObject *r = repr_of(v);
        if (r) {
            PyErr_Format(PyExc_ValueError, "%s must be an integer from 0 to 15, got %U", name, r);
            Py_DECREF(r);
        }
    }
    return -1;
}

/* The encoding options, checked in the order _options checks them, then
 * bool(checksum). */
static int options_of(PyObject *precision, PyObject *zp, PyObject *mp, PyObject *checksum, PyObject *favor,
                      geotini_options *o) {
    int p, z, m, c;
    geotini_options_init(o);
    if ((p = precision_of(precision, "precision", 5)) < 0) return -1;
    if ((z = precision_of(zp, "z_precision", p)) < 0) return -1;
    if ((m = precision_of(mp, "m_precision", p)) < 0) return -1;
    o->precision = p;
    o->z_precision = z;
    o->m_precision = m;
    if (favor && favor != Py_None) {
        PyObject *s = PyUnicode_FromString("size"), *f = PyUnicode_FromString("speed");
        int is_size, is_speed = 0;
        if (!s || !f) {
            Py_XDECREF(s);
            Py_XDECREF(f);
            return -1;
        }
        is_size = PyObject_RichCompareBool(favor, s, Py_EQ);
        if (is_size == 0) is_speed = PyObject_RichCompareBool(favor, f, Py_EQ);
        Py_DECREF(s);
        Py_DECREF(f);
        if (is_size < 0 || is_speed < 0) return -1;
        if (is_size)
            o->favor = GEOTINI_FAVOR_SIZE;
        else if (is_speed)
            o->favor = GEOTINI_FAVOR_SPEED;
        else {
            PyObject *r = repr_of(favor);
            if (r) {
                PyErr_Format(PyExc_ValueError, "favor must be None, 'size' or 'speed', got %U", r);
                Py_DECREF(r);
            }
            return -1;
        }
    }
    c = 0;
    if (checksum && (c = PyObject_IsTrue(checksum)) < 0) return -1;
    o->checksum = c;
    return 0;
}

/* ------------------------------------------------------------ the input walk
 *
 * A port of ../native/src/input.rs. The pure encoder walks the geometry
 * depth first; the first position that isn't a list or tuple of 2 to 4
 * values, or has a different number of values than the first one, is a
 * TypeError, and the first value that isn't a finite number, or rounds past
 * 2^50, is a ValueError. At precision 7 and below its fast paths also take
 * "loose" positions (anything with len() == 2 and [0], [1], like a numpy
 * row) when the whole input passes their own check; Conv remembers the first
 * loose position and finish() applies that rule at the end. */

enum { OK = 0, FAIL_TYPE, FAIL_VALUE, FAIL_PY };

typedef struct {
    double f, xf[2];
    int loose_ok;      /* precision 7 and below */
    Py_ssize_t dims;   /* values per position, from the first one; 0 before it */
    PyObject *first_loose; /* strong reference */
    int fast_ok;
    int has_first;
    double fx, fy;
    size_t positions;
    int fail;          /* why the walk stopped, with the exception set */
    dvec coords;       /* every value, in the order given */
    ivec off[3];       /* ragged offsets, innermost first, in values for off[0] */
    int json;          /* writing GeoJSON text for a GeometryCollection */
    cvec js;           /* that text, with '#' for each number */
} Conv;

static void conv_init(Conv *cv, const geotini_options *o) {
    memset(cv, 0, sizeof *cv);
    cv->f = POW[o->precision];
    cv->xf[0] = POW[o->z_precision];
    cv->xf[1] = POW[o->m_precision];
    cv->loose_ok = o->precision < 8;
    cv->fast_ok = 1;
}

static void conv_free(Conv *cv) {
    Py_CLEAR(cv->first_loose);
    free(cv->coords.v);
    free(cv->off[0].v);
    free(cv->off[1].v);
    free(cv->off[2].v);
    free(cv->js.v);
    memset(cv, 0, sizeof *cv);
}

static int fail_py(Conv *cv) {
    cv->fail = FAIL_PY;
    return -1;
}

static int fail_msg(Conv *cv, int kind, const char *msg) {
    PyErr_SetString(kind == FAIL_TYPE ? PyExc_TypeError : PyExc_ValueError, msg);
    cv->fail = kind;
    return -1;
}

static int fail_repr(Conv *cv, int kind, const char *prefix, PyObject *x) {
    raise_repr(kind == FAIL_TYPE ? PyExc_TypeError : PyExc_ValueError, prefix, x);
    cv->fail = kind;
    return -1;
}

static int is_array(PyObject *x) { return PyList_Check(x) || PyTuple_Check(x); }

static Py_ssize_t seq_len(PyObject *x) {
    if (PyList_CheckExact(x)) return PyList_Size(x);
    if (PyTuple_CheckExact(x)) return PyTuple_Size(x);
    return PyObject_Size(x);
}

/* x[i] as a new reference. */
static PyObject *seq_item(PyObject *x, Py_ssize_t i) {
    PyObject *k, *r;
    if (PyList_CheckExact(x)) {
        r = PyList_GetItem(x, i);
        Py_XINCREF(r);
        return r;
    }
    if (PyTuple_CheckExact(x)) {
        r = PyTuple_GetItem(x, i);
        Py_XINCREF(r);
        return r;
    }
    k = PyLong_FromSsize_t(i);
    if (!k) return NULL;
    r = PyObject_GetItem(x, k);
    Py_DECREF(k);
    return r;
}

/* _num: 1 and *out for a number that isn't a bool, 0 for anything else
 * (an int too large for a float too), -1 with an exception set. */
static int num(PyObject *x, double *out) {
    int r;
    if (PyFloat_CheckExact(x)) {
        *out = PyFloat_AsDouble(x);
        return 1;
    }
    if (PyLong_CheckExact(x)) {
        double v = PyLong_AsDouble(x);
        if (v == -1.0 && PyErr_Occurred()) {
            if (PyErr_ExceptionMatches(PyExc_OverflowError)) {
                PyErr_Clear();
                return 0;
            }
            return -1;
        }
        *out = v;
        return 1;
    }
    if (PyBool_Check(x) || PyUnicode_Check(x) || PyBytes_Check(x)) return 0;
    if (!Real) {
        PyObject *m = PyImport_ImportModule("numbers");
        if (!m) return -1;
        Real = PyObject_GetAttrString(m, "Real");
        Py_DECREF(m);
        if (!Real) return -1;
    }
    r = PyObject_IsInstance(x, Real);
    if (r <= 0) return r;
    *out = PyFloat_AsDouble(x);
    if (*out == -1.0 && PyErr_Occurred()) {
        if (PyErr_ExceptionMatches(PyExc_TypeError) || PyErr_ExceptionMatches(PyExc_ValueError) ||
            PyErr_ExceptionMatches(PyExc_OverflowError)) {
            PyErr_Clear();
            return 0;
        }
        return -1;
    }
    return 1;
}

/* _quant's checks: finite after scaling, and at most 2^50 after rounding
 * half away from zero. */
static int quant_check(Conv *cv, double v, double sc, PyObject *x) {
    double w = v * sc, a, fl, r;
    if (!isfinite(w)) return fail_repr(cv, FAIL_VALUE, "Invalid coordinate: ", x);
    a = fabs(w);
    fl = floor(a);
    r = a - fl >= 0.5 ? fl + 1.0 : fl;
    if (r > LIMIT) return fail_repr(cv, FAIL_VALUE, "Coordinate too large: ", x);
    return 0;
}

/* _quantize_all's test for one position, and the first position. */
static void fast(Conv *cv, double lat, double lng) {
    double x = lat * cv->f, y = lng * cv->f;
    double xx = x * x, yy = y * y;
    if (!(xx + yy < 4.6e18)) cv->fast_ok = 0;
    if (!cv->has_first) {
        cv->has_first = 1;
        cv->fx = x;
        cv->fy = y;
    }
}

static double round_fast(double v) { return v < 0 ? trunc(v - H) : trunc(v + H); }

/* Whether the pure fast paths would have encoded the whole input. */
static int fast_accepts(Conv *cv) {
    double f = cv->f, a, b;
    if (!cv->fast_ok) return 0;
    if (!cv->has_first) return 1;
    a = round_fast(cv->fx);
    b = round_fast(cv->fy);
    return -90.0 * f <= a && a <= 90.0 * f && -180.0 * f <= b && b <= 180.0 * f;
}

/* In GeoJSON mode, a position of n numbers. */
static int js_position(Conv *cv, Py_ssize_t n) {
    static const char *const P[5] = {"[]", "[#]", "[#,#]", "[#,#,#]", "[#,#,#,#]"};
    return cputs(&cv->js, P[n]);
}

/* prep_pos on a list or tuple: 2 to 4 values, as many as the first
 * position, each a finite number, appended in the order given. line says
 * the order is [lat, lng]. */
static int strict(Conv *cv, PyObject *c, int line) {
    Py_ssize_t n = seq_len(c), i;
    size_t at = cv->coords.n;
    if (n < 0) return fail_py(cv);
    if (n < 2 || n > 4) return fail_repr(cv, FAIL_TYPE, "Invalid position: ", c);
    if (cv->dims && cv->dims != n) return fail_msg(cv, FAIL_TYPE, "Positions have different numbers of values");
    cv->dims = n;
    for (i = 0; i < n; i++) {
        double v = 0;
        int r;
        PyObject *x = seq_item(c, i);
        if (!x) return fail_py(cv);
        r = num(x, &v);
        if (r < 0) {
            Py_DECREF(x);
            return fail_py(cv);
        }
        if (r == 0) {
            fail_repr(cv, FAIL_VALUE, "Invalid coordinate: ", x);
            Py_DECREF(x);
            return -1;
        }
        if (quant_check(cv, v, i < 2 ? cv->f : cv->xf[i - 2], x) < 0) {
            Py_DECREF(x);
            return -1;
        }
        Py_DECREF(x);
        if (dpush(&cv->coords, v) < 0) return fail_py(cv);
    }
    cv->positions++;
    if (n != 2)
        cv->fast_ok = 0;
    else if (line)
        fast(cv, cv->coords.v[at], cv->coords.v[at + 1]);
    else
        fast(cv, cv->coords.v[at + 1], cv->coords.v[at]);
    if (cv->json && js_position(cv, n) < 0) return fail_py(cv);
    return 0;
}

/* A TypeError, IndexError or KeyError from a loose position makes it
 * invalid; any other exception passes through. */
static int loose_caught(Conv *cv, PyObject *c) {
    if (PyErr_ExceptionMatches(PyExc_TypeError) || PyErr_ExceptionMatches(PyExc_IndexError) ||
        PyErr_ExceptionMatches(PyExc_KeyError)) {
        PyErr_Clear();
        return fail_repr(cv, FAIL_TYPE, "Invalid position: ", c);
    }
    return fail_py(cv);
}

/* A position that isn't a list or tuple, read the way _quantize_all reads
 * it: len(pt) == 2, then pt[la] and pt[lo], each a number. Appends its two
 * values in the order given (to out, or to the coordinates). */
static int loose(Conv *cv, PyObject *c, int line, dvec *out) {
    Py_ssize_t n;
    PyObject *lat_o, *lng_o;
    double lat = 0, lng = 0;
    int a, b;
    if (!cv->loose_ok) return fail_repr(cv, FAIL_TYPE, "Invalid position: ", c);
    n = seq_len(c);
    if (n < 0) return loose_caught(cv, c);
    if (n != 2) return fail_repr(cv, FAIL_TYPE, "Invalid position: ", c);
    lat_o = seq_item(c, line ? 0 : 1);
    if (!lat_o) return loose_caught(cv, c);
    lng_o = seq_item(c, line ? 1 : 0);
    if (!lng_o) {
        Py_DECREF(lat_o);
        return loose_caught(cv, c);
    }
    a = num(lat_o, &lat);
    b = a < 0 ? 0 : num(lng_o, &lng);
    Py_DECREF(lat_o);
    Py_DECREF(lng_o);
    if (a < 0 || b < 0) return fail_py(cv);
    if (a == 0 || b == 0) return fail_repr(cv, FAIL_TYPE, "Invalid position: ", c);
    if (!cv->first_loose) {
        Py_INCREF(c);
        cv->first_loose = c;
    }
    if (cv->dims && cv->dims != 2) cv->fast_ok = 0;
    cv->dims = 2;
    fast(cv, lat, lng);
    cv->positions++;
    if (!out) out = &cv->coords;
    if (dpush(out, line ? lat : lng) < 0 || dpush(out, line ? lng : lat) < 0) return fail_py(cv);
    if (cv->json && out == &cv->coords && js_position(cv, 2) < 0) return fail_py(cv);
    return 0;
}

static int position(Conv *cv, PyObject *c) { return is_array(c) ? strict(cv, c, 0) : loose(cv, c, 0, NULL); }

/* _list: v itself when it's a list or tuple, else a TypeError. */
static int check_list(Conv *cv, PyObject *v) {
    PyObject *n;
    if (is_array(v)) return 0;
    n = type_name(v);
    if (n) {
        PyErr_Format(PyExc_TypeError, "Expected a list, got %U", n);
        Py_DECREF(n);
    }
    cv->fail = FAIL_TYPE;
    return -1;
}

typedef int (*item_fn)(Conv *, PyObject *, void *);

/* Calls f on each item of a list or tuple, in order. */
static int each(Conv *cv, PyObject *x, item_fn f, void *arg) {
    Py_ssize_t i;
    int first = 1;
    if (PyList_CheckExact(x) || PyTuple_CheckExact(x)) {
        int list = PyList_CheckExact(x);
        for (i = 0; i < (list ? PyList_Size(x) : PyTuple_Size(x)); i++) {
            PyObject *it = list ? PyList_GetItem(x, i) : PyTuple_GetItem(x, i);
            int r;
            if (!it) return fail_py(cv);
            if (cv->json && !first && cput(&cv->js, ",", 1) < 0) return fail_py(cv);
            first = 0;
            Py_INCREF(it);
            r = f(cv, it, arg);
            Py_DECREF(it);
            if (r < 0) return -1;
        }
        return 0;
    } else {
        PyObject *iter = PyObject_GetIter(x), *it;
        if (!iter) return fail_py(cv);
        while ((it = PyIter_Next(iter)) != NULL) {
            int r = 0;
            if (cv->json && !first && cput(&cv->js, ",", 1) < 0) r = fail_py(cv);
            first = 0;
            if (r == 0) r = f(cv, it, arg);
            Py_DECREF(it);
            if (r < 0) {
                Py_DECREF(iter);
                return -1;
            }
        }
        Py_DECREF(iter);
        if (PyErr_Occurred()) return fail_py(cv);
        return 0;
    }
}

static int position_item(Conv *cv, PyObject *c, void *arg) {
    (void)arg;
    return position(cv, c);
}

/* prep_path: a list of positions. Records its end in off[0]. */
static int path(Conv *cv, PyObject *coords, void *arg) {
    size_t start = cv->coords.n;
    Py_ssize_t d;
    (void)arg;
    if (check_list(cv, coords) < 0) return -1;
    if (seq_len(coords) < 0) return fail_py(cv);
    if (cv->json && cput(&cv->js, "[", 1) < 0) return fail_py(cv);
    if (each(cv, coords, position_item, NULL) < 0) return -1;
    if (cv->json && cput(&cv->js, "]", 1) < 0) return fail_py(cv);
    d = cv->dims ? cv->dims : 2;
    if ((cv->coords.n - start) % (size_t)d != 0)
        return fail_msg(cv, FAIL_TYPE, "Positions have different numbers of values");
    if (!cv->json && ipush(&cv->off[0], (int64_t)cv->coords.n) < 0) return fail_py(cv);
    return 0;
}

/* A list of rings. Records the ring count so far in off[1]. */
static int rings(Conv *cv, PyObject *p, void *arg) {
    (void)arg;
    if (check_list(cv, p) < 0) return -1;
    if (seq_len(p) < 0) return fail_py(cv);
    if (cv->json && cput(&cv->js, "[", 1) < 0) return fail_py(cv);
    if (each(cv, p, path, NULL) < 0) return -1;
    if (cv->json && cput(&cv->js, "]", 1) < 0) return fail_py(cv);
    if (!cv->json && ipush(&cv->off[1], (int64_t)cv->off[0].n - 1) < 0) return fail_py(cv);
    return 0;
}

/* _geometry: a dict (or None) as it is, else its __geo_interface__ when it
 * has one. A new reference. */
static PyObject *geometry_of(PyObject *g) {
    PyObject *gi;
    if (g == Py_None || PyDict_Check(g)) {
        Py_INCREF(g);
        return g;
    }
    gi = PyObject_GetAttr(g, S_geo_interface);
    if (!gi) {
        if (!PyErr_ExceptionMatches(PyExc_AttributeError)) return NULL;
        PyErr_Clear();
    } else if (gi != Py_None) {
        return gi;
    } else {
        Py_DECREF(gi);
    }
    Py_INCREF(g);
    return g;
}

/* node.get(key), a new reference. */
static PyObject *get(PyObject *node, PyObject *key) {
    if (PyDict_CheckExact(node)) {
        PyObject *v = PyDict_GetItemWithError(node, key);
        if (!v && PyErr_Occurred()) return NULL;
        if (!v) v = Py_None;
        Py_INCREF(v);
        return v;
    }
    return PyObject_CallMethodObjArgs(node, S_get, key, NULL);
}

/* TYPE_INDEX.get(t) for a str t, or -1. Names written in Python source are
 * interned, so the identity check usually answers. */
static int type_index(PyObject *t) {
    int i;
    for (i = 0; i < 7; i++)
        if (t == S_TYPE[i]) return i;
    if (!PyUnicode_Check(t)) return -1;
    for (i = 0; i < 7; i++)
        if (str_eq(t, S_TYPE[i])) return i;
    return -1;
}

static int node(Conv *cv, PyObject *g, int depth);

static int node_item(Conv *cv, PyObject *m, void *arg) { return node(cv, m, *(int *)arg); }

/* JSON for the start of a geometry object of type ty. */
static int js_open(Conv *cv, int ty) {
    if (cputs(&cv->js, "{\"type\":\"") < 0 || cputs(&cv->js, TYPE_NAMES[ty]) < 0) return -1;
    return cputs(&cv->js, ty == 6 ? "\",\"geometries\":" : "\",\"coordinates\":");
}

/* prep: one geometry, depth first. Sets *type to its type. */
static int node_typed(Conv *cv, PyObject *g0, int depth, int *type) {
    PyObject *g = geometry_of(g0), *t = NULL, *c;
    int ty, r = 0;
    if (!g) return fail_py(cv);
    if (g != Py_None) {
        t = get(g, S_type);
        if (!t) {
            if (!PyErr_ExceptionMatches(PyExc_AttributeError)) {
                Py_DECREF(g);
                return fail_py(cv);
            }
            PyErr_Clear();
        }
    }
    ty = t ? type_index(t) : -1;
    Py_XDECREF(t);
    if (ty < 0) {
        fail_repr(cv, FAIL_TYPE, "Invalid geometry: ", g);
        Py_DECREF(g);
        return -1;
    }
    if (type) *type = ty;
    /* A collection is written as GeoJSON; anything else goes to the
     * library as a one-item ragged array. */
    if (depth == 0 && ty == 6) cv->json = 1;
    if (cv->json && js_open(cv, ty) < 0) {
        Py_DECREF(g);
        return fail_py(cv);
    }
    if (ty == 6) {
        int next = depth + 1;
        PyObject *members;
        if (depth >= MAX_DEPTH) {
            Py_DECREF(g);
            return fail_msg(cv, FAIL_VALUE, "GeometryCollection nested more than 32 deep");
        }
        members = get(g, S_geometries);
        Py_DECREF(g);
        if (!members) return fail_py(cv);
        if (check_list(cv, members) < 0 || seq_len(members) < 0) {
            if (!cv->fail) cv->fail = FAIL_PY;
            Py_DECREF(members);
            return -1;
        }
        if (cv->json && cput(&cv->js, "[", 1) < 0) r = fail_py(cv);
        if (r == 0) r = each(cv, members, node_item, &next);
        Py_DECREF(members);
        if (r == 0 && cv->json && cput(&cv->js, "]}", 2) < 0) r = fail_py(cv);
        return r;
    }
    c = get(g, S_coordinates);
    Py_DECREF(g);
    if (!c) return fail_py(cv);
    if (check_list(cv, c) < 0) {
        Py_DECREF(c);
        return -1;
    }
    switch (ty) {
    case 0: {
        Py_ssize_t n = seq_len(c);
        if (n < 0)
            r = fail_py(cv);
        else if (n == 0)
            r = cv->json ? (cputs(&cv->js, "[]") < 0 ? fail_py(cv) : 0) : 0;
        else
            r = strict(cv, c, 0);
        break;
    }
    case 1:
    case 3:
        r = path(cv, c, NULL);
        break;
    case 4:
    case 2:
        if (ty == 2) {
            r = rings(cv, c, NULL);
        } else if (seq_len(c) < 0) {
            r = fail_py(cv);
        } else {
            if (cv->json && cput(&cv->js, "[", 1) < 0) r = fail_py(cv);
            if (r == 0) r = each(cv, c, path, NULL);
            if (r == 0 && cv->json && cput(&cv->js, "]", 1) < 0) r = fail_py(cv);
            if (r == 0 && !cv->json && ipush(&cv->off[1], (int64_t)cv->off[0].n - 1) < 0) r = fail_py(cv);
        }
        break;
    default:
        if (seq_len(c) < 0) {
            r = fail_py(cv);
        } else {
            if (cv->json && cput(&cv->js, "[", 1) < 0) r = fail_py(cv);
            if (r == 0) r = each(cv, c, rings, NULL);
            if (r == 0 && cv->json && cput(&cv->js, "]", 1) < 0) r = fail_py(cv);
            if (r == 0 && !cv->json && ipush(&cv->off[2], (int64_t)cv->off[1].n - 1) < 0) r = fail_py(cv);
        }
        break;
    }
    Py_DECREF(c);
    if (r == 0 && cv->json && cput(&cv->js, "}", 1) < 0) r = fail_py(cv);
    return r;
}

static int node(Conv *cv, PyObject *g, int depth) { return node_typed(cv, g, depth, NULL); }

/* The result the pure encoder would give: with a loose position, any error
 * of its own, or an input its fast paths don't take, is a TypeError at the
 * first loose position (where slow_encode stops). 0 or -1. */
static int finish(Conv *cv, int r) {
    if (r < 0 && cv->fail == FAIL_PY) return -1;
    if (cv->first_loose && (r < 0 || !fast_accepts(cv))) {
        PyErr_Clear();
        raise_repr(PyExc_TypeError, "Invalid position: ", cv->first_loose);
        return -1;
    }
    return r < 0 ? -1 : 0;
}

static int is_mapping(PyObject *x) {
    if (PyDict_Check(x)) return 1;
    if (!Mapping) {
        PyObject *m = PyImport_ImportModule("collections.abc");
        if (!m) {
            /* Python 3.2 has no collections.abc. */
            PyErr_Clear();
            m = PyImport_ImportModule("collections");
            if (!m) return -1;
        }
        Mapping = PyObject_GetAttrString(m, "Mapping");
        Py_DECREF(m);
        if (!Mapping) return -1;
    }
    return PyObject_IsInstance(x, Mapping);
}

/* t == 'Feature'. */
static int is_feature(PyObject *t) {
    if (t == S_FEATURE) return 1;
    return PyObject_RichCompareBool(t, S_FEATURE, Py_EQ);
}

/* A Python str from a library string and its length. */
static PyObject *str_of(const char *s, size_t n) { return PyUnicode_FromStringAndSize(s, (Py_ssize_t)n); }

/* The GeoJSON text of a collection: the '#' marks replaced by the numbers,
 * each written as repr() writes it, which reads back as the same double. */
static int js_numbers(Conv *cv, cvec *out) {
    size_t i, k = 0;
    for (i = 0; i < cv->js.n; i++) {
        char ch = cv->js.v[i];
        if (ch != '#') {
            if (cput(out, &ch, 1) < 0) return -1;
            continue;
        }
        {
            char *s = PyOS_double_to_string(cv->coords.v[k++], 'r', 0, Py_DTSF_ADD_DOT_0, NULL);
            int r;
            if (!s) return -1;
            r = cputs(out, s);
            PyMem_Free(s);
            if (r < 0) return -1;
        }
    }
    if (!out->v && cput(out, "", 0) < 0) return -1;
    return 0;
}

/* encode(geometry, precision=5, z_precision=None, m_precision=None,
 *        checksum=False, favor=None) */
static PyObject *py_encode(PyObject *self, PyObject *args, PyObject *kw) {
    static const char *const names[] = {"geometry", "precision", "z_precision", "m_precision", "checksum", "favor"};
    PyObject *a[6], *g = NULL, *out = NULL;
    geotini_options o;
    Conv cv;
    int r, ty = -1;
    (void)self;
    if (parse_args("encode", args, kw, names, 6, 6, 1, a) < 0) return NULL;
    if (options_of(a[1], a[2], a[3], a[4], a[5], &o) < 0) return NULL;
    g = a[0];
    Py_INCREF(g);
    if (!PyDict_CheckExact(g)) {
        PyObject *x = geometry_of(g);
        Py_DECREF(g);
        if (!x) return NULL;
        g = x;
    }
    r = is_mapping(g);
    if (r < 0) goto done_g;
    if (r) {
        PyObject *t = get(g, S_type);
        if (!t) goto done_g;
        r = is_feature(t);
        Py_DECREF(t);
        if (r < 0) goto done_g;
        if (r) {
            PyObject *x = get(g, S_geometry), *y;
            if (!x) goto done_g;
            y = geometry_of(x);
            Py_DECREF(x);
            if (!y) goto done_g;
            Py_DECREF(g);
            g = y;
        }
    }
    conv_init(&cv, &o);
    if (ipush(&cv.off[0], 0) < 0 || ipush(&cv.off[1], 0) < 0 || ipush(&cv.off[2], 0) < 0) {
        conv_free(&cv);
        goto done_g;
    }
    r = node_typed(&cv, g, 0, &ty);
    if (finish(&cv, r) < 0) {
        conv_free(&cv);
        goto done_g;
    }
    {
        int32_t st;
        int d = cv.dims ? (int)cv.dims : 2;
        PyThreadState *ts = NULL;
        if (cv.json) {
            cvec text = {NULL, 0, 0};
            char *s = NULL;
            size_t n = 0;
            if (js_numbers(&cv, &text) < 0) {
                free(text.v);
                conv_free(&cv);
                goto done_g;
            }
            if (cv.positions >= DETACH_POSITIONS) ts = PyEval_SaveThread();
            st = geotini_encode_geojson(text.v, text.n, &o, &s, &n);
            if (ts) PyEval_RestoreThread(ts);
            free(text.v);
            if (st == GEOTINI_OK) out = str_of(s, n);
            else raise_status(st);
            geotini_free_string(s);
        } else {
            geotini_strings ss;
            const int64_t *offs[3];
            size_t lens[3], n_off, k, i;
            dvec *c = &cv.coords;
            double nan2[4];
            if (ty == 0) {
                n_off = 0;
                if (c->n == 0) {
                    /* The empty point is a row of NaN. */
                    for (i = 0; i < 4; i++) nan2[i] = NAN;
                }
            } else if (ty == 1 || ty == 3) {
                n_off = 1;
            } else if (ty == 2 || ty == 4) {
                n_off = 2;
            } else {
                n_off = 3;
            }
            for (k = 0; k < n_off; k++) {
                offs[k] = cv.off[k].v;
                lens[k] = cv.off[k].n;
            }
            /* off[0] holds value counts; the library counts positions. */
            for (i = 0; i < cv.off[0].n; i++) cv.off[0].v[i] /= d;
            if (cv.positions >= DETACH_POSITIONS) ts = PyEval_SaveThread();
            if (ty == 0 && c->n == 0)
                st = geotini_encode_ragged(0, d, nan2, (size_t)d, NULL, NULL, 0, &o, &ss, NULL);
            else
                st = geotini_encode_ragged(ty, d, c->v, c->n, offs, lens, n_off, &o, &ss, NULL);
            if (ts) PyEval_RestoreThread(ts);
            if (st == GEOTINI_OK) {
                out = str_of(ss.text, ss.ends[0]);
                geotini_free_strings(&ss);
            } else {
                raise_status(st);
            }
        }
    }
    conv_free(&cv);
done_g:
    Py_DECREF(g);
    return out;
}

/* The argument of encode_line: [[lat, lng], ...], as flat values in the
 * order given, and their dimension. Two passes, like encode_line: every
 * point's shape (a list or tuple of 2 values or more) is checked before any
 * value is. */
static int line_input(Conv *cv, PyObject *points, int *dim) {
    Py_ssize_t n, i;
    PyObject **strict_items = NULL;
    dvec loose_vals = {NULL, 0, 0};
    size_t li = 0;
    int r = 0;
    if (!is_array(points)) {
        PyErr_SetString(PyExc_TypeError, "Expected a list of [lat, lng] points");
        return -1;
    }
    n = seq_len(points);
    if (n < 0) return -1;
    strict_items = (PyObject **)calloc((size_t)(n ? n : 1), sizeof(PyObject *));
    if (!strict_items) {
        PyErr_NoMemory();
        return -1;
    }
    /* Pass one: shapes, and the loose points' values. A NULL in
     * strict_items is a loose point. */
    for (i = 0; i < n && r == 0; i++) {
        PyObject *p = seq_item(points, i);
        if (!p) {
            r = fail_py(cv);
            break;
        }
        if (is_array(p)) {
            Py_ssize_t m = seq_len(p);
            if (m < 0)
                r = fail_py(cv);
            else if (m < 2)
                r = fail_repr(cv, FAIL_TYPE, "Invalid point: ", p);
            else
                strict_items[i] = p, p = NULL;
        } else if (loose(cv, p, 1, &loose_vals) < 0) {
            if (cv->fail == FAIL_TYPE) {
                PyErr_Clear();
                fail_repr(cv, FAIL_TYPE, "Invalid point: ", p);
            }
            r = -1;
        }
        Py_XDECREF(p);
    }
    /* Pass two sees the points in order, so the first point and the
     * dimension are counted again from the start. */
    if (r == 0) {
        cv->dims = 0;
        cv->has_first = 0;
        cv->fast_ok = 1;
        cv->positions = 0;
        for (i = 0; i < n && r == 0; i++) {
            if (strict_items[i]) {
                r = strict(cv, strict_items[i], 1);
            } else {
                double lat = loose_vals.v[li], lng = loose_vals.v[li + 1];
                li += 2;
                if (cv->dims && cv->dims != 2) cv->fast_ok = 0;
                cv->dims = 2;
                fast(cv, lat, lng);
                cv->positions++;
                if (dpush(&cv->coords, lat) < 0 || dpush(&cv->coords, lng) < 0) r = fail_py(cv);
            }
        }
    }
    for (i = 0; i < n; i++) Py_XDECREF(strict_items[i]);
    free(strict_items);
    free(loose_vals.v);
    if (finish(cv, r) < 0) return -1;
    *dim = cv->dims ? (int)cv->dims : 2;
    if (cv->coords.n % (size_t)(*dim) != 0) {
        PyErr_SetString(PyExc_TypeError, "Positions have different numbers of values");
        return -1;
    }
    return 0;
}

/* encode_line(points, precision=5, ...) */
static PyObject *py_encode_line(PyObject *self, PyObject *args, PyObject *kw) {
    static const char *const names[] = {"points", "precision", "z_precision", "m_precision", "checksum", "favor"};
    PyObject *a[6], *out = NULL;
    geotini_options o;
    Conv cv;
    int dim;
    (void)self;
    if (parse_args("encode_line", args, kw, names, 6, 6, 1, a) < 0) return NULL;
    if (options_of(a[1], a[2], a[3], a[4], a[5], &o) < 0) return NULL;
    conv_init(&cv, &o);
    if (line_input(&cv, a[0], &dim) == 0) {
        char *s = NULL;
        size_t n = 0;
        int32_t st;
        PyThreadState *ts = NULL;
        if (cv.coords.n >= 2 * DETACH_POSITIONS) ts = PyEval_SaveThread();
        st = geotini_encode_line(cv.coords.v, cv.coords.n, dim, &o, &s, &n);
        if (ts) PyEval_RestoreThread(ts);
        if (st == GEOTINI_OK) out = str_of(s, n);
        else raise_status(st);
        geotini_free_string(s);
    }
    conv_free(&cv);
    return out;
}

/* ------------------------------------------------------------------ decoding */

/* The text of a str argument as ASCII bytes, held in a bytes object. Any
 * other character becomes '?', one byte per character, so a string with
 * non-ASCII characters (or lone surrogates) is refused with the code the
 * pure decoder gives. A new reference, or NULL with TypeError. */
static PyObject *text_of(PyObject *s) {
    PyObject *b;
    if (!PyUnicode_Check(s)) {
        PyObject *n = type_name(s);
        if (n) {
            PyErr_Format(PyExc_TypeError, "Expected a str, got %U", n);
            Py_DECREF(n);
        }
        return NULL;
    }
    b = PyUnicode_AsASCIIString(s);
    if (b) return b;
    PyErr_Clear();
    return PyObject_CallMethod(s, "encode", "ss", "ascii", "replace");
}

/* Flat values, dims per row, as a list of lists of floats. */
static PyObject *rows(const double *v, size_t n, int dims) {
    size_t count = n / (size_t)dims, i;
    int k;
    PyObject *list = PyList_New((Py_ssize_t)count);
    if (!list) return NULL;
    for (i = 0; i < count; i++) {
        PyObject *row = PyList_New(dims);
        if (!row) goto fail;
        PyList_SetItem(list, (Py_ssize_t)i, row);
        for (k = 0; k < dims; k++) {
            PyObject *f = PyFloat_FromDouble(v[i * (size_t)dims + (size_t)k]);
            if (!f) goto fail;
            PyList_SetItem(row, k, f);
        }
    }
    return list;
fail:
    Py_DECREF(list);
    return NULL;
}

/* Positions [a, b) of a ragged array. */
static PyObject *span(const geotini_ragged *r, int64_t a, int64_t b) {
    return rows(r->coords + (size_t)a * (size_t)r->dim, (size_t)(b - a) * (size_t)r->dim, r->dim);
}

/* Paths [a, b) of offsets[0]. */
static PyObject *paths(const geotini_ragged *r, int64_t a, int64_t b) {
    PyObject *list = PyList_New((Py_ssize_t)(b - a));
    int64_t i;
    if (!list) return NULL;
    for (i = a; i < b; i++) {
        PyObject *p = span(r, r->offsets[0][i], r->offsets[0][i + 1]);
        if (!p) {
            Py_DECREF(list);
            return NULL;
        }
        PyList_SetItem(list, (Py_ssize_t)(i - a), p);
    }
    return list;
}

/* The coordinates of the one geometry in a ragged array. */
static PyObject *ragged_coordinates(const geotini_ragged *r) {
    switch (r->geometry_type) {
    case GEOTINI_POINT: {
        /* An all-NaN row is the empty point. */
        PyObject *one, *c;
        if (r->coords_len == 0 || isnan(r->coords[0])) return PyList_New(0);
        one = span(r, 0, 1);
        if (!one) return NULL;
        c = PyList_GetItem(one, 0);
        Py_XINCREF(c);
        Py_DECREF(one);
        return c;
    }
    case GEOTINI_LINESTRING:
    case GEOTINI_MULTIPOINT:
        return span(r, r->offsets[0][0], r->offsets[0][1]);
    case GEOTINI_POLYGON:
    case GEOTINI_MULTILINESTRING:
        return paths(r, r->offsets[1][0], r->offsets[1][1]);
    default: {
        int64_t a = r->offsets[2][0], b = r->offsets[2][1], i;
        PyObject *list = PyList_New((Py_ssize_t)(b - a));
        if (!list) return NULL;
        for (i = a; i < b; i++) {
            PyObject *p = paths(r, r->offsets[1][i], r->offsets[1][i + 1]);
            if (!p) {
                Py_DECREF(list);
                return NULL;
            }
            PyList_SetItem(list, (Py_ssize_t)(i - a), p);
        }
        return list;
    }
    }
}

/* ---- the GeoJSON of a decoded collection, back to dicts, lists and floats */

typedef struct {
    const char *p, *end;
} Json;

static void ws(Json *j) {
    while (j->p < j->end && (*j->p == ' ' || *j->p == '\n' || *j->p == '\r' || *j->p == '\t')) j->p++;
}

static PyObject *json_bad(void) {
    PyErr_SetString(PyExc_SystemError, "geotini: unexpected GeoJSON from libgeotini");
    return NULL;
}

static PyObject *json_value(Json *j, int depth);

/* A JSON array of values. */
static PyObject *json_array(Json *j, int depth) {
    PyObject *list = PyList_New(0);
    if (!list) return NULL;
    j->p++;
    ws(j);
    if (j->p < j->end && *j->p == ']') {
        j->p++;
        return list;
    }
    for (;;) {
        PyObject *v = json_value(j, depth + 1);
        if (!v || PyList_Append(list, v) < 0) {
            Py_XDECREF(v);
            Py_DECREF(list);
            return NULL;
        }
        Py_DECREF(v);
        ws(j);
        if (j->p < j->end && *j->p == ',') {
            j->p++;
            continue;
        }
        if (j->p < j->end && *j->p == ']') {
            j->p++;
            return list;
        }
        Py_DECREF(list);
        return json_bad();
    }
}

/* A JSON string with no escapes (type names and keys), as its span. */
static int json_key(Json *j, const char **s, size_t *n) {
    const char *q;
    ws(j);
    if (j->p >= j->end || *j->p != '"') return -1;
    q = ++j->p;
    while (j->p < j->end && *j->p != '"') {
        if (*j->p == '\\') return -1;
        j->p++;
    }
    if (j->p >= j->end) return -1;
    *s = q;
    *n = (size_t)(j->p - q);
    j->p++;
    return 0;
}

/* A geometry object: {"type": ..., "coordinates" or "geometries": ...}, in
 * any order, as a dict with 'type' first. */
static PyObject *json_object(Json *j, int depth) {
    PyObject *payload = NULL, *key = NULL, *name = NULL;
    j->p++;
    for (;;) {
        const char *k;
        size_t n;
        if (json_key(j, &k, &n) < 0) goto bad;
        ws(j);
        if (j->p >= j->end || *j->p != ':') goto bad;
        j->p++;
        ws(j);
        if (n == 4 && memcmp(k, "type", 4) == 0) {
            const char *t;
            size_t tn;
            int i;
            if (json_key(j, &t, &tn) < 0) goto bad;
            for (i = 0; i < 7; i++)
                if (strlen(TYPE_NAMES[i]) == tn && memcmp(TYPE_NAMES[i], t, tn) == 0) name = S_TYPE[i];
            if (!name) goto bad;
        } else if ((n == 11 && memcmp(k, "coordinates", 11) == 0) || (n == 10 && memcmp(k, "geometries", 10) == 0)) {
            if (payload) goto bad;
            key = n == 11 ? S_coordinates : S_geometries;
            payload = json_value(j, depth + 1);
            if (!payload) return NULL;
        } else {
            goto bad;
        }
        ws(j);
        if (j->p < j->end && *j->p == ',') {
            j->p++;
            continue;
        }
        if (j->p < j->end && *j->p == '}') {
            j->p++;
            break;
        }
        goto bad;
    }
    if (!name || !payload) goto bad;
    return geometry_dict(name, key, payload);
bad:
    Py_XDECREF(payload);
    return json_bad();
}

static PyObject *json_value(Json *j, int depth) {
    ws(j);
    if (j->p >= j->end || depth > 200) return json_bad();
    if (*j->p == '[') return json_array(j, depth);
    if (*j->p == '{') return json_object(j, depth);
    {
        char *e = NULL;
        double v = PyOS_string_to_double(j->p, &e, NULL);
        if ((v == -1.0 && PyErr_Occurred()) || !e || e == j->p || e > j->end) {
            PyErr_Clear();
            return json_bad();
        }
        j->p = e;
        return PyFloat_FromDouble(v);
    }
}

/* decode(s) */
static PyObject *py_decode(PyObject *self, PyObject *args, PyObject *kw) {
    static const char *const names[] = {"s"};
    PyObject *a[1], *held, *out = NULL;
    const char *text;
    size_t n;
    geotini_ragged r;
    int32_t st;
    PyThreadState *ts = NULL;
    (void)self;
    if (parse_args("decode", args, kw, names, 1, 1, 1, a) < 0) return NULL;
    held = text_of(a[0]);
    if (!held) return NULL;
    text = PyBytes_AsString(held);
    n = (size_t)PyBytes_Size(held);
    if (n >= DETACH_CHARS) ts = PyEval_SaveThread();
    st = geotini_decode_ragged(&text, &n, 1, GEOTINI_AUTO, 0, &r, NULL);
    if (ts) PyEval_RestoreThread(ts);
    if (st == GEOTINI_WRONG_TYPE) {
        /* One string, its own type and dimension: only a
         * GeometryCollection gets here, which has no ragged layout. */
        char *json = NULL;
        size_t jn = 0;
        if (n >= DETACH_CHARS) ts = PyEval_SaveThread();
        st = geotini_decode_geojson(text, n, &json, &jn);
        if (ts) PyEval_RestoreThread(ts);
        if (st == GEOTINI_OK) {
            Json j;
            j.p = json;
            j.end = json + jn;
            out = json_value(&j, 0);
        } else if (is_decode_code(st)) {
            raise_geotini(st, -1);
        } else {
            raise_status(st);
        }
        geotini_free_string(json);
    } else if (st == GEOTINI_OK) {
        out = geometry_dict(S_TYPE[r.geometry_type], S_coordinates, ragged_coordinates(&r));
        geotini_free_ragged(&r);
    } else if (is_decode_code(st)) {
        raise_geotini(st, -1);
    } else {
        raise_status(st);
    }
    Py_DECREF(held);
    return out;
}

/* decode_line(s) */
static PyObject *py_decode_line(PyObject *self, PyObject *args, PyObject *kw) {
    static const char *const names[] = {"s"};
    PyObject *a[1], *held, *out = NULL;
    const char *text;
    size_t n;
    geotini_line line;
    int32_t st;
    PyThreadState *ts = NULL;
    (void)self;
    if (parse_args("decode_line", args, kw, names, 1, 1, 1, a) < 0) return NULL;
    held = text_of(a[0]);
    if (!held) return NULL;
    text = PyBytes_AsString(held);
    n = (size_t)PyBytes_Size(held);
    if (n >= DETACH_CHARS) ts = PyEval_SaveThread();
    st = geotini_decode_line(text, n, &line);
    if (ts) PyEval_RestoreThread(ts);
    if (st == GEOTINI_OK)
        out = rows(line.coords, line.len, line.dim);
    else if (is_decode_code(st))
        raise_geotini(st, -1);
    else
        raise_status(st);
    geotini_free_line(&line);
    Py_DECREF(held);
    return out;
}

/* ------------------------------------------------------------ batch functions
 *
 * Over flat buffers, for the array adapters; a port of
 * ../native/src/batch.rs. Not in the public geotini namespace. */

static int parse_type(PyObject *v) {
    int i;
    if (!PyUnicode_Check(v)) {
        PyObject *n = type_name(v);
        if (n) {
            PyErr_Format(PyExc_TypeError, "geometry_type must be a str, got %U", n);
            Py_DECREF(n);
        }
        return -1;
    }
    for (i = 0; i < 6; i++)
        if (str_eq(v, S_TYPE[i])) return i;
    PyErr_Format(PyExc_ValueError,
                 "geometry_type must be 'Point', 'LineString', 'Polygon', 'MultiPoint', 'MultiLineString' or "
                 "'MultiPolygon', got %R",
                 v);
    return -1;
}

/* An optional non-negative int (dim), or -2 for None/absent, -1 on error. */
static Py_ssize_t opt_size(PyObject *v) {
    Py_ssize_t n;
    if (!v || v == Py_None) return -2;
    if (!PyLong_Check(v) || PyBool_Check(v)) {
        PyObject *t = type_name(v);
        if (t) {
            PyErr_Format(PyExc_TypeError, "dim must be an int, got %U", t);
            Py_DECREF(t);
        }
        return -1;
    }
    n = PyLong_AsSsize_t(v);
    if (n == -1 && PyErr_Occurred()) return -1;
    if (n < 0) {
        PyErr_SetString(PyExc_OverflowError, "can't convert negative int to unsigned");
        return -1;
    }
    return n;
}

static int dim_check(Py_ssize_t n) {
    if (n >= 2 && n <= 4) return 0;
    PyErr_Format(PyExc_ValueError, "dim must be 2, 3 or 4, got %zd", n);
    return -1;
}

/* A buffer's bytes, its format character and item size, and its shape. */
typedef struct {
    char *bytes;
    size_t len;
    char code;
    Py_ssize_t size;
    Py_ssize_t shape[2];
    int ndim;
} Buf;

static int get_buffer(PyObject *obj, const char *what, Buf *b) {
    PyObject *mv, *fmt = NULL, *fb = NULL, *sh = NULL, *bytes = NULL, *it;
    const char *f;
    int rc = -1;
    char native = 1 == *(const char *)&(const int){1} ? '<' : '>';
    memset(b, 0, sizeof *b);
    mv = PyMemoryView_FromObject(obj);
    if (!mv) {
        PyErr_Clear();
        PyErr_Format(PyExc_TypeError, "%s must be a buffer, such as a numpy array or array.array", what);
        return -1;
    }
    fmt = PyObject_GetAttrString(mv, "format");
    if (!fmt) goto done;
    fb = PyUnicode_AsASCIIString(fmt);
    if (!fb) goto done;
    f = PyBytes_AsString(fb);
    /* Native byte order only: '@' and '=' are native, and '<' or '>'
     * when it matches this machine. One code character after that. */
    if (f[0] == '@' || f[0] == '=' || f[0] == native) f++;
    b->code = f[0] && !f[1] ? f[0] : ' ';
    it = PyObject_GetAttrString(mv, "itemsize");
    if (!it) goto done;
    b->size = PyLong_AsSsize_t(it);
    Py_DECREF(it);
    if (b->size == -1 && PyErr_Occurred()) goto done;
    sh = PyObject_GetAttrString(mv, "shape");
    if (!sh) goto done;
    if (!PyTuple_Check(sh)) {
        PyErr_Format(PyExc_TypeError, "%s has no shape", what);
        goto done;
    }
    b->ndim = (int)PyTuple_Size(sh);
    if (b->ndim >= 1 && b->ndim <= 2) {
        int k;
        for (k = 0; k < b->ndim; k++) {
            b->shape[k] = PyLong_AsSsize_t(PyTuple_GetItem(sh, k));
            if (b->shape[k] == -1 && PyErr_Occurred()) goto done;
        }
    }
    bytes = PyObject_CallMethodObjArgs(mv, S_tobytes, NULL);
    if (!bytes) goto done;
    if (!PyBytes_Check(bytes)) {
        PyErr_SetString(PyExc_TypeError, "memoryview.tobytes() didn't return bytes");
        goto done;
    }
    b->len = (size_t)PyBytes_Size(bytes);
    b->bytes = (char *)malloc(b->len ? b->len : 1);
    if (!b->bytes) {
        PyErr_NoMemory();
        goto done;
    }
    memcpy(b->bytes, PyBytes_AsString(bytes), b->len);
    rc = 0;
done:
    Py_XDECREF(bytes);
    Py_XDECREF(sh);
    Py_XDECREF(fb);
    Py_XDECREF(fmt);
    Py_DECREF(mv);
    return rc;
}

/* A one-dimensional buffer of integers, any width, signed or not. */
static int integers(PyObject *obj, const char *what, ivec *out) {
    Buf b;
    size_t i, count;
    int is_signed;
    if (get_buffer(obj, what, &b) < 0) return -1;
    if (b.ndim != 1) {
        free(b.bytes);
        PyErr_Format(PyExc_ValueError, "%s must be one-dimensional", what);
        return -1;
    }
    is_signed = b.code && strchr("bhilqn", b.code) != NULL;
    if (!(is_signed || (b.code && strchr("BHILQN", b.code))) ||
        !(b.size == 1 || b.size == 2 || b.size == 4 || b.size == 8)) {
        free(b.bytes);
        PyErr_Format(PyExc_TypeError, "%s must hold integers", what);
        return -1;
    }
    count = b.len / (size_t)b.size;
    for (i = 0; i < count; i++) {
        const char *c = b.bytes + i * (size_t)b.size;
        int64_t v;
        switch (b.size) {
        case 1: v = is_signed ? (int64_t)(int8_t)c[0] : (int64_t)(uint8_t)c[0]; break;
        case 2: {
            uint16_t u;
            memcpy(&u, c, 2);
            v = is_signed ? (int64_t)(int16_t)u : (int64_t)u;
            break;
        }
        case 4: {
            uint32_t u;
            memcpy(&u, c, 4);
            v = is_signed ? (int64_t)(int32_t)u : (int64_t)u;
            break;
        }
        default: {
            uint64_t u;
            memcpy(&u, c, 8);
            if (!is_signed && u > (uint64_t)INT64_MAX) {
                free(b.bytes);
                PyErr_Format(PyExc_ValueError, "%s holds a value past 2^63", what);
                return -1;
            }
            v = (int64_t)u;
            break;
        }
        }
        if (ipush(out, v) < 0) {
            free(b.bytes);
            return -1;
        }
    }
    free(b.bytes);
    return 0;
}

/* A batch error as a Python exception with an index attribute: a
 * GeotiniError for the codes of SPEC.md section 14, a ValueError for the
 * rest; a plain ValueError when it's about the arguments. */
static void batch_error(int32_t st, size_t index) {
    PyObject *t, *v, *tb, *i;
    if (st >= GEOTINI_NULL_POINTER && st != GEOTINI_INVALID_ARGUMENT) {
        raise_status(st);
        return;
    }
    if (index == GEOTINI_NO_INDEX) {
        PyErr_SetString(PyExc_ValueError, geotini_error_message(st));
        return;
    }
    if (is_decode_code(st)) {
        raise_geotini(st, (Py_ssize_t)index);
        return;
    }
    PyErr_Format(PyExc_ValueError, "item %zu: %s", index, geotini_error_message(st));
    PyErr_Fetch(&t, &v, &tb);
    if (!v || !PyObject_IsInstance(v, t)) {
        PyObject *x = PyObject_CallFunctionObjArgs(t, v, NULL);
        Py_XDECREF(v);
        v = x;
    }
    i = PyLong_FromSize_t(index);
    if (v && i) PyObject_SetAttr(v, S_index, i);
    Py_XDECREF(i);
    PyErr_Restore(t, v, tb);
}

/* encode_ragged(geometry_type, coords, offsets=(), *, dim=None, precision=5,
 *               z_precision=None, m_precision=None, checksum=False,
 *               favor=None) */
static PyObject *py_encode_ragged(PyObject *self, PyObject *args, PyObject *kw) {
    static const char *const names[] = {"geometry_type", "coords",      "offsets",  "dim",  "precision",
                                        "z_precision",   "m_precision", "checksum", "favor"};
    PyObject *a[9], *out = NULL;
    geotini_options o;
    int ty, k, n_off = 0;
    Py_ssize_t d;
    Buf b;
    double *values = NULL;
    size_t nvals = 0, i;
    ivec lev[3];
    const int64_t *offs[3];
    size_t lens[3];
    geotini_strings ss;
    size_t eidx = GEOTINI_NO_INDEX;
    int32_t st;
    PyThreadState *ts;
    (void)self;
    memset(lev, 0, sizeof lev);
    if (parse_args("encode_ragged", args, kw, names, 9, 3, 2, a) < 0) return NULL;
    if (options_of(a[4], a[5], a[6], a[7], a[8], &o) < 0) return NULL;
    if ((ty = parse_type(a[0])) < 0) return NULL;
    d = opt_size(a[3]);
    if (d == -1) return NULL;
    if (get_buffer(a[1], "coords", &b) < 0) return NULL;
    if (b.code == 'd' && b.size == 8) {
        nvals = b.len / 8;
        values = (double *)malloc((nvals ? nvals : 1) * sizeof(double));
        if (values) memcpy(values, b.bytes, nvals * 8);
    } else if (b.code == 'f' && b.size == 4) {
        nvals = b.len / 4;
        values = (double *)malloc((nvals ? nvals : 1) * sizeof(double));
        if (values)
            for (i = 0; i < nvals; i++) {
                float f;
                memcpy(&f, b.bytes + i * 4, 4);
                values[i] = (double)f;
            }
    } else {
        free(b.bytes);
        PyErr_SetString(PyExc_TypeError, "coords must hold float64 values");
        return NULL;
    }
    free(b.bytes);
    if (!values) return PyErr_NoMemory();
    if (b.ndim == 2) {
        if (d == -2) {
            d = b.shape[1];
        } else if (d != b.shape[1]) {
            PyErr_Format(PyExc_ValueError, "coords has %zd values per position, dim says %zd", b.shape[1], d);
            goto done;
        }
    } else if (b.ndim == 1) {
        if (d == -2) d = 2;
    } else {
        PyErr_SetString(PyExc_ValueError, "coords must be one- or two-dimensional");
        goto done;
    }
    if (dim_check(d) < 0) goto done;
    if (a[2] && a[2] != Py_None) {
        PyObject *iter = PyObject_GetIter(a[2]), *x;
        if (!iter) goto done;
        while ((x = PyIter_Next(iter)) != NULL) {
            char what[32];
            int r;
            if (n_off == 3) {
                /* More levels than any type has: the library refuses it. */
                Py_DECREF(x);
                n_off = 4;
                break;
            }
            sprintf(what, "offsets[%d]", n_off);
            r = integers(x, what, &lev[n_off]);
            Py_DECREF(x);
            if (r < 0) {
                Py_DECREF(iter);
                goto done;
            }
            n_off++;
        }
        Py_DECREF(iter);
        if (PyErr_Occurred()) goto done;
    }
    if (n_off > 3) {
        PyErr_SetString(PyExc_ValueError, geotini_error_message(GEOTINI_INVALID_OFFSETS));
        goto done;
    }
    for (k = 0; k < n_off; k++) {
        offs[k] = lev[k].v;
        lens[k] = lev[k].n;
    }
    ts = PyEval_SaveThread();
    st = geotini_encode_ragged(ty, (int32_t)d, values, nvals, offs, lens, (size_t)n_off, &o, &ss, &eidx);
    PyEval_RestoreThread(ts);
    if (st != GEOTINI_OK) {
        batch_error(st, eidx);
        goto done;
    }
    out = PyList_New((Py_ssize_t)ss.count);
    if (out) {
        size_t start = 0;
        for (i = 0; i < ss.count; i++) {
            PyObject *s = str_of(ss.text + start, ss.ends[i] - start);
            if (!s) {
                Py_CLEAR(out);
                break;
            }
            PyList_SetItem(out, (Py_ssize_t)i, s);
            start = ss.ends[i];
        }
    }
    geotini_free_strings(&ss);
done:
    free(values);
    for (k = 0; k < 3; k++) free(lev[k].v);
    return out;
}

/* A one-dimensional memoryview of n items of size bytes each, format code,
 * over a new bytearray: numpy.asarray() takes it without a copy, and it's
 * writable. */
static PyObject *view(const void *v, size_t n, size_t size, const char *code) {
    PyObject *ba = PyByteArray_FromStringAndSize((const char *)v, (Py_ssize_t)(n * size)), *mv, *r;
    if (!ba) return NULL;
    mv = PyMemoryView_FromObject(ba);
    Py_DECREF(ba);
    if (!mv) return NULL;
    r = PyObject_CallMethod(mv, "cast", "s", code);
    Py_DECREF(mv);
    return r;
}

/* decode_ragged(strings, geometry_type=None, dim=None)
 *     -> (geometry_type, dim, coords, offsets) */
static PyObject *py_decode_ragged(PyObject *self, PyObject *args, PyObject *kw) {
    static const char *const names[] = {"strings", "geometry_type", "dim"};
    PyObject *a[3], *iter = NULL, *x, *out = NULL, **held = NULL;
    const char **texts = NULL;
    size_t *lens = NULL, count = 0, cap = 0, i, eidx = GEOTINI_NO_INDEX;
    int ty = GEOTINI_AUTO;
    Py_ssize_t d = 0;
    geotini_ragged r;
    int32_t st;
    PyThreadState *ts;
    (void)self;
    if (parse_args("decode_ragged", args, kw, names, 3, 3, 1, a) < 0) return NULL;
    if (a[1] && a[1] != Py_None && (ty = parse_type(a[1])) < 0) return NULL;
    if (a[2] && a[2] != Py_None) {
        d = opt_size(a[2]);
        if (d == -1 || dim_check(d) < 0) return NULL;
    }
    iter = PyObject_GetIter(a[0]);
    if (!iter) return NULL;
    while ((x = PyIter_Next(iter)) != NULL) {
        PyObject *t = text_of(x);
        Py_DECREF(x);
        if (!t) goto done;
        if (count == cap) {
            size_t c = cap ? cap * 2 : 16;
            PyObject **h = (PyObject **)realloc(held, c * sizeof(PyObject *));
            const char **tx;
            size_t *ln;
            if (h) held = h;
            tx = h ? (const char **)realloc((void *)texts, c * sizeof(char *)) : NULL;
            if (tx) texts = tx;
            ln = tx ? (size_t *)realloc(lens, c * sizeof(size_t)) : NULL;
            if (ln) lens = ln;
            if (!ln) {
                Py_DECREF(t);
                PyErr_NoMemory();
                goto done;
            }
            cap = c;
        }
        held[count] = t;
        texts[count] = PyBytes_AsString(t);
        lens[count] = (size_t)PyBytes_Size(t);
        count++;
    }
    if (PyErr_Occurred()) goto done;
    ts = PyEval_SaveThread();
    st = geotini_decode_ragged(texts, lens, count, ty, (int32_t)d, &r, &eidx);
    PyEval_RestoreThread(ts);
    if (st != GEOTINI_OK) {
        geotini_info info;
        /* Given no type, the library refuses a GeometryCollection with
         * WRONG_TYPE; the PyO3 module calls it a ValueError of its own. */
        if (st == GEOTINI_WRONG_TYPE && ty == GEOTINI_AUTO && eidx < count &&
            geotini_peek(texts[eidx], lens[eidx], &info) == GEOTINI_OK &&
            info.geometry_type == GEOTINI_GEOMETRYCOLLECTION) {
            PyObject *t, *v, *tb, *ix;
            PyErr_Format(PyExc_ValueError, "item %zu: a GeometryCollection has no ragged layout", eidx);
            PyErr_Fetch(&t, &v, &tb);
            if (!v || !PyObject_IsInstance(v, t)) {
                PyObject *e = PyObject_CallFunctionObjArgs(t, v, NULL);
                Py_XDECREF(v);
                v = e;
            }
            ix = PyLong_FromSize_t(eidx);
            if (v && ix) PyObject_SetAttr(v, S_index, ix);
            Py_XDECREF(ix);
            PyErr_Restore(t, v, tb);
        } else {
            batch_error(st, eidx);
        }
        goto done;
    }
    {
        PyObject *coords = view(r.coords, r.coords_len, sizeof(double), "d"), *offs = NULL;
        size_t k;
        if (coords) offs = PyTuple_New((Py_ssize_t)r.n_offsets);
        for (k = 0; offs && k < r.n_offsets; k++) {
            PyObject *o = view(r.offsets[k], r.offsets_len[k], sizeof(int64_t), "q");
            if (!o) {
                Py_CLEAR(offs);
                break;
            }
            PyTuple_SetItem(offs, (Py_ssize_t)k, o);
        }
        if (coords && offs) {
            Py_INCREF(S_TYPE[r.geometry_type]);
            out = Py_BuildValue("(NiNN)", S_TYPE[r.geometry_type], (int)r.dim, coords, offs);
        } else {
            Py_XDECREF(coords);
            Py_XDECREF(offs);
        }
        geotini_free_ragged(&r);
    }
done:
    Py_XDECREF(iter);
    for (i = 0; i < count; i++) Py_DECREF(held[i]);
    free(held);
    free((void *)texts);
    free(lens);
    return out;
}

/* ------------------------------------------------------------------ module */

static PyMethodDef methods[] = {
    {"encode", (PyCFunction)(void (*)(void))py_encode, METH_VARARGS | METH_KEYWORDS,
     "encode(geometry, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)\n--\n\n"
     "Encode a GeoJSON geometry (a dict, a Feature or anything with\n__geo_interface__) as a geotini string. "
     "Same as geotini._pure.encode."},
    {"decode", (PyCFunction)(void (*)(void))py_decode, METH_VARARGS | METH_KEYWORDS,
     "decode(s)\n--\n\nDecode a geotini string to a GeoJSON geometry dict. Raises GeotiniError.\n"
     "Same as geotini._pure.decode."},
    {"encode_line", (PyCFunction)(void (*)(void))py_encode_line, METH_VARARGS | METH_KEYWORDS,
     "encode_line(points, precision=5, z_precision=None, m_precision=None, checksum=False, favor=None)\n--\n\n"
     "Encode [[lat, lng], ...] points as a geotini LineString. Same as\ngeotini._pure.encode_line."},
    {"decode_line", (PyCFunction)(void (*)(void))py_decode_line, METH_VARARGS | METH_KEYWORDS,
     "decode_line(s)\n--\n\nDecode a geotini LineString to [[lat, lng], ...]. Raises GeotiniError,\n"
     "with code WRONG_TYPE for any other type. Same as geotini._pure.decode_line."},
    {"encode_ragged", (PyCFunction)(void (*)(void))py_encode_ragged, METH_VARARGS | METH_KEYWORDS,
     "encode_ragged(geometry_type, coords, offsets=(), *, dim=None, precision=5,\n"
     "              z_precision=None, m_precision=None, checksum=False, favor=None)\n\n"
     "Encode many geometries of one type, given in Shapely's to_ragged_array\n"
     "layout, and return a list of strings.\n\n"
     "geometry_type is 'Point', 'LineString', 'Polygon', 'MultiPoint',\n"
     "'MultiLineString' or 'MultiPolygon'. coords is a float64 buffer of\n"
     "[x, y(, z(, m))] positions in GeoJSON order, either 2-dimensional with\n"
     "shape (n, dim) or flat and interleaved (then dim says how many values per\n"
     "position, 2 by default). offsets is a sequence of integer buffers,\n"
     "innermost first, as to_ragged_array returns them: none for Point (a NaN\n"
     "row is the empty point), one for LineString and MultiPoint, two for\n"
     "Polygon and MultiLineString, three for MultiPolygon.\n\n"
     "Raises ValueError for bad offsets or a coordinate that can't be encoded;\n"
     "its index attribute is the geometry that failed."},
    {"decode_ragged", (PyCFunction)(void (*)(void))py_decode_ragged, METH_VARARGS | METH_KEYWORDS,
     "decode_ragged(strings, geometry_type=None, dim=None)\n"
     "    -> (geometry_type, dim, coords, offsets)\n\n"
     "Decode many strings into one array in Shapely's to_ragged_array layout.\n\n"
     "strings is any iterable of str. geometry_type and dim pick the array;\n"
     "left out, they come from the strings' headers: their common type (a mix\n"
     "of X and MultiX gives MultiX) and their largest dimension. With no\n"
     "strings that's ('Point', 2). An empty geometry fits an array of any\n"
     "dimension.\n\n"
     "Returns the type name, the dimension, coords as a flat float64\n"
     "memoryview of interleaved positions (numpy.asarray(coords).reshape(-1,\n"
     "dim) gives to_ragged_array's shape), and a tuple of int64 memoryviews,\n"
     "innermost first. Raises GeotiniError for a string that's refused or\n"
     "doesn't fit the type (WRONG_TYPE), and ValueError for a dimension that\n"
     "doesn't match or a GeometryCollection; the exception's index attribute\n"
     "is the string that failed."},
    {NULL, NULL, 0, NULL}};

static struct PyModuleDef moduledef = {
    PyModuleDef_HEAD_INIT, "geotini._native",
    "geotini's compiled module: the Rust crate through libgeotini, its C interface.\n\n"
    "geotini/__init__.py takes encode, decode, encode_line and decode_line from\n"
    "here when it imports. They behave like the ones in geotini._pure.",
    -1, methods, NULL, NULL, NULL, NULL};

static PyObject *intern(const char *s) { return PyUnicode_InternFromString(s); }

PyMODINIT_FUNC PyInit__native(void) {
    PyObject *m, *mod, *hex;
    long version;
    int i;
    for (i = 0; i < 7; i++)
        if (!(S_TYPE[i] = intern(TYPE_NAMES[i]))) return NULL;
    if (!(S_FEATURE = intern("Feature")) || !(S_type = intern("type")) || !(S_coordinates = intern("coordinates")) ||
        !(S_geometries = intern("geometries")) || !(S_geometry = intern("geometry")) ||
        !(S_geo_interface = intern("__geo_interface__")) || !(S_get = intern("get")) || !(S_index = intern("index")) ||
        !(S_cast = intern("cast")) || !(S_tobytes = intern("tobytes")))
        return NULL;
    hex = PySys_GetObject("hexversion"); /* borrowed */
    version = hex ? PyLong_AsLong(hex) : 0;
    if (version == -1 && PyErr_Occurred()) return NULL;
    /* The error class every decoder raises, shared with the pure module. */
    mod = PyImport_ImportModule("geotini._error");
    if (!mod) return NULL;
    GeotiniError = PyObject_GetAttrString(mod, "GeotiniError");
    Py_DECREF(mod);
    if (!GeotiniError) return NULL;
    /* Before 3.6 the pure decoder returns OrderedDicts (geotini/_pure.py
     * says why), so this one does too. */
    if (version < 0x03060000) {
        mod = PyImport_ImportModule("collections");
        if (!mod) return NULL;
        OrderedDict = PyObject_GetAttrString(mod, "OrderedDict");
        Py_DECREF(mod);
        if (!OrderedDict) return NULL;
    }
    m = PyModule_Create(&moduledef);
    if (!m) return NULL;
    if (PyModule_AddStringConstant(m, "__version__", GEOTINI_PY_VERSION) < 0 ||
        PyModule_AddStringConstant(m, "libgeotini_version", geotini_version()) < 0) {
        Py_DECREF(m);
        return NULL;
    }
    /* The batch functions return memoryviews made with memoryview.cast,
     * which Python 3.2 doesn't have. */
    if (version < 0x03030000) {
        if (PyObject_DelAttrString(m, "encode_ragged") < 0 || PyObject_DelAttrString(m, "decode_ragged") < 0) {
            Py_DECREF(m);
            return NULL;
        }
    }
    return m;
}
