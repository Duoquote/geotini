/* Every case of the conformance vectors through the C API:
 *
 * - encode.json: geotini_encode_geojson() for geometries, and
 *   geotini_encode_line() and geotini_encode_lines() for lines, byte for
 *   byte; geometries other than collections also through
 *   geotini_encode_ragged().
 * - decode.json: geotini_decode_geojson_with() and
 *   geotini_decode_line_with() with the case's decoder options, double for
 *   double; geometries other than collections also through
 *   geotini_decode_ragged_with(), checked against the vectors' integers
 *   divided by 10^precision in C, so that check doesn't depend on strtod.
 *   geotini_canonical() gives the case's canonical string, and so does
 *   geotini_encode_wkb() of what geotini_decode_wkb() gives, as ISO WKB
 *   and as big-endian EWKB with an SRID.
 * - invalid.json: every string refused with its code under its options, by
 *   the decoders (geotini_decode_wkb() too), by geotini_canonical(), and by
 *   geotini_peek_with() when the header is what's wrong.
 *
 * Usage: test_vectors <path to vectors/>
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

static long encoded, decoded, refused;

static const char *str_field(const cJSON *o, const char *key) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, key);
    return cJSON_IsString(v) ? v->valuestring : "";
}

/* A line's points, flattened, and their dimension (2 if there are none). */
static double *flatten_line(const cJSON *points, size_t *len, int32_t *dim) {
    size_t n = 0, cap = 16;
    double *v = (double *)malloc(cap * sizeof(double));
    const cJSON *p, *x;
    *dim = points->child != NULL ? (int32_t)cJSON_GetArraySize(points->child) : 2;
    cJSON_ArrayForEach(p, points) {
        cJSON_ArrayForEach(x, p) {
            if (n == cap) v = (double *)realloc(v, (cap *= 2) * sizeof(double));
            v[n++] = x->valuedouble;
        }
    }
    *len = n;
    return v;
}

static void encode_case(size_t i, const cJSON *c) {
    const cJSON *input = cJSON_GetObjectItemCaseSensitive(c, "input");
    const char *want = str_field(c, "string");
    geotini_options o = options_of(cJSON_GetObjectItemCaseSensitive(c, "options"));
    char *out = NULL;
    size_t out_len = 0;
    int32_t r;

    if (strcmp(str_field(c, "kind"), "line") == 0) {
        size_t len;
        int32_t dim;
        double *flat = flatten_line(input, &len, &dim);
        int64_t offsets[2];
        geotini_strings batch;
        size_t at = 0;
        r = geotini_encode_line(flat, len, dim, &o, &out, &out_len);
        CHECK(r == GEOTINI_OK && strcmp(out, want) == 0 && out_len == strlen(want),
              "encode case %zu (line): %s, got %s, want %s", i, geotini_error_name(r), out ? out : "-", want);
        geotini_free_string(out);
        /* The same line as a batch of one. */
        offsets[0] = 0;
        offsets[1] = (int64_t)(len / (size_t)dim);
        r = geotini_encode_lines(flat, len, dim, offsets, 2, &o, &batch, &at);
        CHECK(r == GEOTINI_OK && batch.count == 1 && batch.ends[0] == strlen(want) &&
                  memcmp(batch.text, want, strlen(want)) == 0,
              "encode case %zu (lines): %s", i, geotini_error_name(r));
        geotini_free_strings(&batch);
        free(flat);
    } else {
        char *json = print_exact(input);
        int32_t t = type_of(str_field(input, "type"));
        r = geotini_encode_geojson(json, strlen(json), &o, &out, &out_len);
        CHECK(r == GEOTINI_OK && strcmp(out, want) == 0 && out_len == strlen(want),
              "encode case %zu: %s, got %s, want %s for %s", i, geotini_error_name(r), out ? out : "-", want, json);
        geotini_free_string(out);
        cJSON_free(json);
        if (t != GEOTINI_GEOMETRYCOLLECTION) {
            /* The same geometry as a ragged array of one. */
            test_ragged g;
            geotini_strings batch;
            const int64_t *offs[3];
            size_t k, at = 0;
            ragged_init(&g, t, dim_of_json(input));
            ragged_add(&g, input, t, 0, NULL);
            for (k = 0; k < 3; k++) offs[k] = g.offsets[k];
            r = geotini_encode_ragged(g.type, g.dim, g.coords, g.coords_len, offs, g.offsets_len, g.n_offsets, &o,
                                      &batch, &at);
            CHECK(r == GEOTINI_OK && batch.count == 1 && strcmp(batch.text, want) == 0,
                  "encode case %zu (ragged): %s, got %s, want %s", i, geotini_error_name(r),
                  batch.text ? batch.text : "-", want);
            geotini_free_strings(&batch);
            ragged_free(&g);
        }
    }
    encoded++;
}

/* The precision of each axis: x, y, z, m. */
static void precisions_of(const cJSON *c, int p[4]) {
    const cJSON *z = cJSON_GetObjectItemCaseSensitive(c, "zPrecision");
    const cJSON *m = cJSON_GetObjectItemCaseSensitive(c, "mPrecision");
    p[0] = p[1] = cJSON_GetObjectItemCaseSensitive(c, "precision")->valueint;
    p[2] = cJSON_IsNumber(z) ? z->valueint : p[0];
    p[3] = cJSON_IsNumber(m) ? m->valueint : p[0];
}

/* geotini_canonical() of s at its own settings: the status, and the
 * string in *out (free it). */
static int32_t canonical_of(const char *s, const geotini_decode_options *o, char **out) {
    size_t len = 0;
    int32_t r = geotini_canonical(s, strlen(s), o, NULL, out, &len);
    CHECK(r == GEOTINI_OK ? *out != NULL && strlen(*out) == len : *out == NULL && len == 0,
          "canonical %s: output and status disagree", s);
    return r;
}

/* s to WKB with flags, and back with the canonical encoder at its own
 * settings: the canonical string. */
static void wkb_case(size_t i, const char *s, const geotini_decode_options *o, int32_t flags, const char *canon) {
    geotini_info info;
    geotini_options to;
    uint8_t *wkb = NULL;
    size_t wkb_len = 99;
    char *back = NULL;
    int32_t r = geotini_peek_with(s, GEOTINI_NUL_TERMINATED, o, &info);
    CHECK(r == GEOTINI_OK, "decode case %zu: peek %s", i, geotini_error_name(r));
    geotini_options_init(&to);
    to.precision = info.precision;
    to.z_precision = info.z_precision;
    to.m_precision = info.m_precision;
    to.checksum = info.checksum;
    to.favor = GEOTINI_FAVOR_SIZE;
    r = geotini_decode_wkb(s, GEOTINI_NUL_TERMINATED, o, flags, flags & GEOTINI_WKB_EWKB ? 4326 : 0, &wkb, &wkb_len);
    CHECK(r == GEOTINI_OK && wkb != NULL && wkb_len >= 9, "decode case %zu %s: decode_wkb %s", i, s,
          geotini_error_name(r));
    CHECK(wkb == NULL || wkb[0] == ((flags & GEOTINI_WKB_BIG_ENDIAN) ? 0 : 1), "decode case %zu: byte order", i);
    r = geotini_encode_wkb(wkb, wkb_len, &to, 0, &back, NULL);
    CHECK(r == GEOTINI_OK && strcmp(back, canon) == 0, "decode case %zu %s: encode_wkb %s %s, want %s", i, s,
          geotini_error_name(r), back ? back : "-", canon);
    geotini_free_string(back);
    geotini_free_wkb(wkb, wkb_len);
}

static void decode_case(size_t i, const cJSON *c) {
    const char *s = str_field(c, "string");
    const cJSON *canon = cJSON_GetObjectItemCaseSensitive(c, "canonical");
    geotini_decode_options o = decode_options_of(c);
    char *cs = NULL;
    int p[4];
    int32_t r;
    precisions_of(c, p);
    r = canonical_of(s, &o, &cs);
    CHECK(r == GEOTINI_OK && strcmp(cs, cJSON_IsString(canon) ? canon->valuestring : s) == 0,
          "decode case %zu %s: canonical %s %s", i, s, geotini_error_name(r), cs ? cs : "-");
    geotini_free_string(cs);
    if (strcmp(str_field(c, "kind"), "line") == 0) {
        const cJSON *ints = cJSON_GetObjectItemCaseSensitive(c, "integers");
        size_t want_len, j;
        int32_t want_dim;
        double *want = flatten_line(cJSON_GetObjectItemCaseSensitive(c, "line"), &want_len, &want_dim);
        double *exact = flatten_line(ints, &want_len, &want_dim);
        geotini_line line;
        for (j = 0; j < want_len; j++) exact[j] /= pow10_of(p[j % (size_t)want_dim]);
        r = geotini_decode_line_with(s, GEOTINI_NUL_TERMINATED, &o, &line);
        CHECK(r == GEOTINI_OK && line.len == want_len && (want_len == 0 || line.dim == want_dim) &&
                  same_doubles(line.coords, want, want_len) && same_doubles(line.coords, exact, want_len),
              "decode case %zu (line) %s: %s", i, s, geotini_error_name(r));
        geotini_free_line(&line);
        free(want);
        free(exact);
    } else {
        const cJSON *want = cJSON_GetObjectItemCaseSensitive(c, "geometry");
        const cJSON *ints = cJSON_GetObjectItemCaseSensitive(c, "integers");
        int32_t t = type_of(str_field(want, "type"));
        char *out = NULL;
        size_t out_len = 0;
        cJSON *got;
        r = geotini_decode_geojson_with(s, strlen(s), &o, &out, &out_len);
        got = r == GEOTINI_OK ? cJSON_ParseWithLength(out, out_len) : NULL;
        CHECK(got != NULL && same_json(got, want), "decode case %zu %s: %s, got %s", i, s, geotini_error_name(r),
              out ? out : "-");
        cJSON_Delete(got);
        geotini_free_string(out);
        wkb_case(i, s, &o, 0, cJSON_IsString(canon) ? canon->valuestring : s);
        wkb_case(i, s, &o, GEOTINI_WKB_EWKB | GEOTINI_WKB_BIG_ENDIAN, cJSON_IsString(canon) ? canon->valuestring : s);
        if (t != GEOTINI_GEOMETRYCOLLECTION) {
            /* The same string through the batch decoder, type and dim from
             * the header, against integers / 10^p computed here. */
            test_ragged g;
            geotini_ragged back;
            geotini_info info;
            size_t k, at = 0;
            int ok;
            /* The array's dimension is the header's, which an empty
             * geometry's JSON can't tell. */
            r = geotini_peek_with(s, GEOTINI_NUL_TERMINATED, &o, &info);
            CHECK(r == GEOTINI_OK && info.geometry_type == t, "decode case %zu: peek %s", i, geotini_error_name(r));
            ragged_init(&g, t, info.dim);
            ragged_add(&g, ints, t, 1, p);
            r = geotini_decode_ragged_with(&s, NULL, 1, GEOTINI_AUTO, 0, &o, &back, &at);
            ok = r == GEOTINI_OK && back.geometry_type == t && back.dim == g.dim && back.n_offsets == g.n_offsets &&
                 back.coords_len == g.coords_len && same_doubles(back.coords, g.coords, g.coords_len);
            for (k = 0; ok && k < g.n_offsets; k++) {
                ok = back.offsets_len[k] == g.offsets_len[k] &&
                     memcmp(back.offsets[k], g.offsets[k], g.offsets_len[k] * sizeof(int64_t)) == 0;
            }
            CHECK(ok, "decode case %zu (ragged) %s: %s", i, s, geotini_error_name(r));
            geotini_free_ragged(&back);
            ragged_free(&g);
        }
    }
    decoded++;
}

static void invalid_case(size_t i, const cJSON *c) {
    const char *s = str_field(c, "string");
    int32_t want = status_of(str_field(c, "code"));
    int line = strcmp(str_field(c, "kind"), "line") == 0;
    geotini_decode_options o = decode_options_of(c);
    geotini_info info;
    int32_t r, peek;
    CHECK(want > 0, "invalid case %zu: unknown code %s", i, str_field(c, "code"));
    if (line) {
        geotini_line l;
        r = geotini_decode_line_with(s, strlen(s), &o, &l);
        CHECK(l.coords == NULL && l.len == 0, "invalid case %zu: output not zeroed", i);
    } else {
        char *out = (char *)&r; /* anything but NULL, to see it reset */
        char *cs = NULL;
        int32_t rc = canonical_of(s, &o, &cs);
        CHECK(rc == want, "invalid case %zu %s: canonical says %s, want %s", i, s, geotini_error_name(rc),
              str_field(c, "code"));
        geotini_free_string(cs);
        r = geotini_decode_geojson_with(s, strlen(s), &o, &out, NULL);
        CHECK(out == NULL, "invalid case %zu: output not NULL", i);
        {
            uint8_t *wkb = (uint8_t *)&r;
            size_t wkb_len = 99;
            int32_t rw = geotini_decode_wkb(s, strlen(s), &o, 0, 0, &wkb, &wkb_len);
            CHECK(rw == want && wkb == NULL && wkb_len == 0, "invalid case %zu %s: decode_wkb says %s", i, s,
                  geotini_error_name(rw));
        }
    }
    CHECK(r == want, "invalid case %zu (%s) %s: got %s, want %s (%s)", i, line ? "line" : "geometry", s,
          geotini_error_name(r), geotini_error_name(want), str_field(c, "why"));
    /* When the header or checksum is what's wrong, peek gives the same code. */
    peek = geotini_peek_with(s, strlen(s), &o, &info);
    if (peek != GEOTINI_OK && !(line && want == GEOTINI_WRONG_TYPE)) {
        CHECK(peek == want, "invalid case %zu %s: peek says %s, want %s", i, s, geotini_error_name(peek),
              geotini_error_name(want));
    }
    /* The batch decoder agrees, for strings that fit an array. */
    if (!line && peek == GEOTINI_OK && info.geometry_type != GEOTINI_GEOMETRYCOLLECTION) {
        geotini_ragged back;
        size_t at = 0;
        r = geotini_decode_ragged_with(&s, NULL, 1, GEOTINI_AUTO, 0, &o, &back, &at);
        CHECK(r == want && at == 0, "invalid case %zu (ragged) %s: got %s, want %s", i, s, geotini_error_name(r),
              geotini_error_name(want));
    }
    refused++;
}

int main(int argc, char **argv) {
    const char *dir = argc > 1 ? argv[1] : "../../vectors";
    cJSON *root;
    const cJSON *c;
    size_t i;

    root = load_vectors(dir, "encode.json");
    i = 0;
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) encode_case(i++, c);
    cJSON_Delete(root);

    root = load_vectors(dir, "decode.json");
    i = 0;
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) decode_case(i++, c);
    cJSON_Delete(root);

    root = load_vectors(dir, "invalid.json");
    i = 0;
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) invalid_case(i++, c);
    cJSON_Delete(root);

    printf("%ld encode, %ld decode and %ld invalid cases with libgeotini %s\n", encoded, decoded, refused,
           geotini_version());
    CHECK(encoded > 1000 && decoded > 1000 && refused > 1000, "too few cases: is %s the vectors folder?", dir);
    return test_finish("vectors");
}
