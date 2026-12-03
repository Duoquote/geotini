#include "util.h"

#include <math.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

long test_failures = 0;
long test_checks = 0;

void test_fail(const char *file, int line, const char *fmt, ...) {
    va_list ap;
    test_failures++;
    if (test_failures > 50) return; /* enough to go on */
    fprintf(stderr, "%s:%d: ", file, line);
    va_start(ap, fmt);
    vfprintf(stderr, fmt, ap);
    va_end(ap);
    fputc('\n', stderr);
}

int test_finish(const char *name) {
    printf("%s: %ld checks, %ld failed\n", name, test_checks, test_failures);
    return test_failures == 0 ? 0 : 1;
}

static char *read_file(const char *path, size_t *len) {
    FILE *f = fopen(path, "rb");
    char *buf;
    long n;
    if (f == NULL) return NULL;
    if (fseek(f, 0, SEEK_END) != 0 || (n = ftell(f)) < 0 || fseek(f, 0, SEEK_SET) != 0) {
        fclose(f);
        return NULL;
    }
    buf = (char *)malloc((size_t)n + 1);
    if (buf == NULL || fread(buf, 1, (size_t)n, f) != (size_t)n) {
        free(buf);
        fclose(f);
        return NULL;
    }
    fclose(f);
    buf[n] = '\0';
    *len = (size_t)n;
    return buf;
}

cJSON *load_vectors(const char *dir, const char *name) {
    char path[4096];
    size_t len = 0;
    char *text;
    cJSON *root;
    snprintf(path, sizeof path, "%s/%s", dir, name);
    text = read_file(path, &len);
    if (text == NULL) {
        fprintf(stderr, "can't read %s\n", path);
        exit(2);
    }
    root = cJSON_ParseWithLength(text, len);
    free(text);
    if (root == NULL || !cJSON_IsArray(cJSON_GetObjectItemCaseSensitive(root, "cases"))) {
        fprintf(stderr, "%s isn't a vectors file\n", path);
        exit(2);
    }
    return root;
}

int32_t status_of(const char *name) {
    int32_t c;
    for (c = 0; c < 300; c++) {
        if (strcmp(geotini_error_name(c), name) == 0 && strcmp(name, "UNKNOWN") != 0) return c;
    }
    return -1;
}

int32_t type_of(const char *name) {
    static const char *names[] = {"Point",      "LineString",      "Polygon",           "MultiPoint",
                                  "MultiLineString", "MultiPolygon", "GeometryCollection"};
    int32_t i;
    for (i = 0; i < 7; i++) {
        if (strcmp(names[i], name) == 0) return i;
    }
    return -1;
}

static int int_field(const cJSON *o, const char *key, int fallback) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, key);
    return cJSON_IsNumber(v) ? v->valueint : fallback;
}

geotini_options options_of(const cJSON *o) {
    geotini_options opts;
    const cJSON *favor = cJSON_GetObjectItemCaseSensitive(o, "favor");
    geotini_options_init(&opts);
    opts.precision = int_field(o, "precision", 5);
    opts.z_precision = int_field(o, "zPrecision", GEOTINI_SAME_PRECISION);
    opts.m_precision = int_field(o, "mPrecision", GEOTINI_SAME_PRECISION);
    {
        const cJSON *cs = cJSON_GetObjectItemCaseSensitive(o, "checksum");
        if (cJSON_IsTrue(cs)) opts.checksum = GEOTINI_CHECKSUM_FULL;
        if (cJSON_IsString(cs) && strcmp(cs->valuestring, "short") == 0) opts.checksum = GEOTINI_CHECKSUM_SHORT;
    }
    if (cJSON_IsString(favor) && strcmp(favor->valuestring, "size") == 0) opts.favor = GEOTINI_FAVOR_SIZE;
    if (cJSON_IsString(favor) && strcmp(favor->valuestring, "speed") == 0) opts.favor = GEOTINI_FAVOR_SPEED;
    return opts;
}

typedef struct {
    char *p;
    size_t len, cap;
} text_buf;

static void put(text_buf *b, const char *s, size_t n) {
    if (b->len + n + 1 > b->cap) {
        b->cap = (b->len + n + 1) * 2;
        b->p = (char *)realloc(b->p, b->cap);
        if (b->p == NULL) {
            fprintf(stderr, "out of memory\n");
            exit(2);
        }
    }
    memcpy(b->p + b->len, s, n);
    b->len += n;
    b->p[b->len] = '\0';
}

static void put_str(text_buf *b, const char *s) {
    put(b, s, strlen(s));
}

static void put_json_string(text_buf *b, const char *s) {
    cJSON *item = cJSON_CreateStringReference(s);
    char *q = cJSON_PrintUnformatted(item);
    put_str(b, q);
    cJSON_free(q);
    cJSON_Delete(item);
}

static void put_exact(text_buf *b, const cJSON *v) {
    char num[40];
    const cJSON *c;
    if (cJSON_IsNumber(v)) {
        snprintf(num, sizeof num, "%.17g", v->valuedouble);
        put_str(b, num);
    } else if (cJSON_IsArray(v) || cJSON_IsObject(v)) {
        int obj = cJSON_IsObject(v), first = 1;
        put_str(b, obj ? "{" : "[");
        cJSON_ArrayForEach(c, v) {
            if (!first) put_str(b, ",");
            first = 0;
            if (obj) {
                put_json_string(b, c->string);
                put_str(b, ":");
            }
            put_exact(b, c);
        }
        put_str(b, obj ? "}" : "]");
    } else {
        char *q = cJSON_PrintUnformatted(v);
        put_str(b, q);
        cJSON_free(q);
    }
}

char *print_exact(const cJSON *v) {
    text_buf b = {NULL, 0, 0};
    put_exact(&b, v);
    return b.p;
}

geotini_decode_options decode_options_of(const cJSON *c) {
    geotini_decode_options o;
    const cJSON *opts = cJSON_GetObjectItemCaseSensitive(c, "options");
    const cJSON *v;
    geotini_decode_options_init(&o);
    if (opts == NULL) return o;
    cJSON_ArrayForEach(v, opts) {
        if (strcmp(v->string, "checksum") == 0) {
            o.require_checksum = cJSON_IsTrue(v) || cJSON_IsString(v) ? 1 : 0;
        } else if (strcmp(v->string, "maxLength") == 0) {
            o.max_length = (uint64_t)v->valuedouble;
        } else if (strcmp(v->string, "maxPositions") == 0) {
            o.max_positions = (uint64_t)v->valuedouble;
        } else {
            fprintf(stderr, "unknown decoder option %s\n", v->string);
            exit(2);
        }
    }
    return o;
}

int same_doubles(const double *a, const double *b, size_t n) {
    size_t i;
    for (i = 0; i < n; i++) {
        if (isnan(a[i]) && isnan(b[i])) continue;
        if (memcmp(&a[i], &b[i], sizeof(double)) != 0) return 0;
    }
    return 1;
}

int same_json(const cJSON *a, const cJSON *b) {
    if (cJSON_IsNumber(a) && cJSON_IsNumber(b)) return same_doubles(&a->valuedouble, &b->valuedouble, 1);
    if ((a->type & 0xFF) != (b->type & 0xFF)) return 0;
    if (cJSON_IsString(a)) return strcmp(a->valuestring, b->valuestring) == 0;
    if (cJSON_IsArray(a)) {
        const cJSON *x = a->child, *y = b->child;
        for (; x != NULL && y != NULL; x = x->next, y = y->next) {
            if (!same_json(x, y)) return 0;
        }
        return x == NULL && y == NULL;
    }
    if (cJSON_IsObject(a)) {
        const cJSON *x;
        if (cJSON_GetArraySize(a) != cJSON_GetArraySize(b)) return 0;
        for (x = a->child; x != NULL; x = x->next) {
            const cJSON *y = cJSON_GetObjectItemCaseSensitive(b, x->string);
            if (y == NULL || !same_json(x, y)) return 0;
        }
        return 1;
    }
    return 1; /* true, false, null */
}

double pow10_of(int p) {
    static const double table[16] = {1e0, 1e1, 1e2,  1e3,  1e4,  1e5,  1e6,  1e7,
                                     1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15};
    return table[p < 0 ? 0 : p > 15 ? 15 : p];
}

static void *grow(void *p, size_t *cap, size_t need, size_t size) {
    if (need <= *cap) return p;
    while (*cap < need) *cap = *cap ? *cap * 2 : 16;
    p = realloc(p, *cap * size);
    if (p == NULL) {
        fprintf(stderr, "out of memory\n");
        exit(2);
    }
    return p;
}

void ragged_init(test_ragged *r, int32_t type, int32_t dim) {
    size_t k;
    memset(r, 0, sizeof *r);
    r->type = type;
    r->dim = dim;
    r->n_offsets = type == GEOTINI_POINT ? 0
                   : type == GEOTINI_LINESTRING || type == GEOTINI_MULTIPOINT ? 1
                   : type == GEOTINI_MULTIPOLYGON ? 3
                                                  : 2;
    for (k = 0; k < r->n_offsets; k++) {
        r->offsets[k] = (int64_t *)grow(NULL, &r->offsets_cap[k], 1, sizeof(int64_t));
        r->offsets[k][0] = 0;
        r->offsets_len[k] = 1;
    }
}

void ragged_free(test_ragged *r) {
    size_t k;
    free(r->coords);
    for (k = 0; k < 3; k++) free(r->offsets[k]);
    memset(r, 0, sizeof *r);
}

static void push_offset(test_ragged *r, size_t level, int64_t v) {
    r->offsets[level] = (int64_t *)grow(r->offsets[level], &r->offsets_cap[level], r->offsets_len[level] + 1,
                                        sizeof(int64_t));
    r->offsets[level][r->offsets_len[level]++] = v;
}

/* Ends the current item of a level at the end of the level below. */
static void close_level(test_ragged *r, size_t level) {
    push_offset(r, level, (int64_t)r->offsets_len[level - 1] - 1);
}

static void push_value(test_ragged *r, double v) {
    r->coords = (double *)grow(r->coords, &r->coords_cap, r->coords_len + 1, sizeof(double));
    r->coords[r->coords_len++] = v;
}

static void push_position(test_ragged *r, const cJSON *pos, int divide, const int *precisions) {
    const cJSON *v;
    int i = 0;
    cJSON_ArrayForEach(v, pos) {
        push_value(r, divide ? v->valuedouble / pow10_of(precisions[i]) : v->valuedouble);
        i++;
    }
}

static void push_path(test_ragged *r, const cJSON *path, int divide, const int *precisions) {
    const cJSON *pos;
    cJSON_ArrayForEach(pos, path) push_position(r, pos, divide, precisions);
    push_offset(r, 0, (int64_t)(r->coords_len / (size_t)r->dim));
}

static void push_rings(test_ragged *r, const cJSON *rings, int divide, const int *precisions) {
    const cJSON *ring;
    cJSON_ArrayForEach(ring, rings) push_path(r, ring, divide, precisions);
    close_level(r, 1);
}

void ragged_add(test_ragged *r, const cJSON *geometry, int32_t t, int divide, const int *precisions) {
    const cJSON *c = cJSON_GetObjectItemCaseSensitive(geometry, "coordinates");
    const cJSON *part;
    int i;
    if (t == GEOTINI_POINT && r->type == GEOTINI_POINT) {
        if (cJSON_GetArraySize(c) == 0) {
            for (i = 0; i < r->dim; i++) push_value(r, NAN);
        } else {
            push_position(r, c, divide, precisions);
        }
    } else if (t == GEOTINI_POINT) { /* into a MultiPoint array */
        if (cJSON_GetArraySize(c) > 0) push_position(r, c, divide, precisions);
        push_offset(r, 0, (int64_t)(r->coords_len / (size_t)r->dim));
    } else if (t == GEOTINI_LINESTRING && r->type == GEOTINI_MULTILINESTRING) {
        push_path(r, c, divide, precisions);
        close_level(r, 1);
    } else if (t == GEOTINI_LINESTRING || t == GEOTINI_MULTIPOINT) {
        push_path(r, c, divide, precisions);
    } else if (t == GEOTINI_POLYGON || t == GEOTINI_MULTILINESTRING) {
        push_rings(r, c, divide, precisions);
        if (r->type == GEOTINI_MULTIPOLYGON) close_level(r, 2);
    } else if (t == GEOTINI_MULTIPOLYGON) {
        cJSON_ArrayForEach(part, c) push_rings(r, part, divide, precisions);
        close_level(r, 2);
    }
}

/* The first array of numbers inside v, depth first. */
static const cJSON *first_position(const cJSON *v) {
    const cJSON *x;
    if (!cJSON_IsArray(v)) return NULL;
    if (v->child != NULL && cJSON_IsNumber(v->child)) return v;
    cJSON_ArrayForEach(x, v) {
        const cJSON *p = first_position(x);
        if (p != NULL) return p;
    }
    return NULL;
}

int32_t dim_of_json(const cJSON *geometry) {
    const cJSON *p = first_position(cJSON_GetObjectItemCaseSensitive(geometry, "coordinates"));
    return p == NULL ? 2 : (int32_t)cJSON_GetArraySize(p);
}

uint64_t rng_next(test_rng *r) {
    uint64_t x = r->s;
    x ^= x >> 12;
    x ^= x << 25;
    x ^= x >> 27;
    r->s = x;
    return x * UINT64_C(2685821657736338717);
}

uint32_t rng_below(test_rng *r, uint32_t n) {
    return (uint32_t)((rng_next(r) >> 32) % n);
}
