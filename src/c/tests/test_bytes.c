/* The binary form (SPEC.md section 23) through the C API, on every case of
 * the vectors that has a value:
 *
 * - encode.json: geotini_encode_geojson_bytes() and
 *   geotini_encode_line_bytes() write each case's value byte for byte, and
 *   geotini_to_bytes() and geotini_from_bytes() turn its string and its
 *   value into each other.
 * - decode.json and binary-decode.json: geotini_decode_geojson_bytes() and
 *   geotini_decode_line_bytes() give the case's geometry or line under its
 *   options, both conversions give the other form, and
 *   geotini_canonical_bytes() gives the canonical value.
 * - binary-invalid.json: every value refused with its code by the decoders,
 *   geotini_from_bytes(), geotini_canonical_bytes() and
 *   geotini_decode_wkb_bytes().
 * - invalid.json: geotini_to_bytes() refuses every string with its code.
 *
 * Usage: test_bytes <path to vectors/>
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

static long encoded, decoded, refused, strings;

static const char *str_field(const cJSON *o, const char *key) {
    const cJSON *v = cJSON_GetObjectItemCaseSensitive(o, key);
    return cJSON_IsString(v) ? v->valuestring : "";
}

/* Hexadecimal to bytes; *len gets the count. Free the result. */
static uint8_t *unhex(const char *h, size_t *len) {
    size_t n = strlen(h) / 2, i;
    uint8_t *b = (uint8_t *)malloc(n + 1);
    for (i = 0; i < n; i++) {
        unsigned v = 0;
        sscanf(h + 2 * i, "%2x", &v);
        b[i] = (uint8_t)v;
    }
    *len = n;
    return b;
}

/* True when b holds exactly the bytes of hexadecimal h. */
static int same_hex(const uint8_t *b, size_t n, const char *h) {
    size_t i;
    if (b == NULL || strlen(h) != 2 * n) return 0;
    for (i = 0; i < n; i++) {
        char two[3];
        sprintf(two, "%02x", b[i]);
        if (h[2 * i] != two[0] || h[2 * i + 1] != two[1]) return 0;
    }
    return 1;
}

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

/* geotini_to_bytes() of s against hexadecimal want. */
static void check_to_bytes(const char *what, size_t i, const char *s, const geotini_decode_options *o,
                           const char *want) {
    uint8_t *out = NULL;
    size_t len = 99;
    int32_t r = geotini_to_bytes(s, strlen(s), o, &out, &len);
    CHECK(r == GEOTINI_OK && same_hex(out, len, want), "%s case %zu: to_bytes(%s) %s, want %s", what, i, s,
          geotini_error_name(r), want);
    geotini_free_bytes(out, len);
}

/* geotini_from_bytes() of v against the string want. */
static void check_from_bytes(const char *what, size_t i, const uint8_t *v, size_t n,
                             const geotini_decode_options *o, const char *want) {
    char *out = NULL;
    size_t len = 99;
    int32_t r = geotini_from_bytes(v, n, o, &out, &len);
    CHECK(r == GEOTINI_OK && strcmp(out, want) == 0 && len == strlen(want), "%s case %zu: from_bytes %s %s, want %s",
          what, i, geotini_error_name(r), out ? out : "-", want);
    geotini_free_string(out);
}

static void encode_case(size_t i, const cJSON *c) {
    const cJSON *input = cJSON_GetObjectItemCaseSensitive(c, "input");
    const char *want = str_field(c, "binary"), *s = str_field(c, "string");
    geotini_options o = options_of(cJSON_GetObjectItemCaseSensitive(c, "options"));
    uint8_t *out = NULL, *v;
    size_t len = 0, n;
    int32_t r;
    if (strcmp(str_field(c, "kind"), "line") == 0) {
        size_t flat_len;
        int32_t dim;
        double *flat = flatten_line(input, &flat_len, &dim);
        r = geotini_encode_line_bytes(flat, flat_len, dim, &o, &out, &len);
        free(flat);
    } else {
        char *json = print_exact(input);
        r = geotini_encode_geojson_bytes(json, strlen(json), &o, &out, &len);
        cJSON_free(json);
    }
    CHECK(r == GEOTINI_OK && same_hex(out, len, want), "encode case %zu: %s, want %s (%s)", i, geotini_error_name(r),
          want, s);
    geotini_free_bytes(out, len);
    check_to_bytes("encode", i, s, NULL, want);
    v = unhex(want, &n);
    check_from_bytes("encode", i, v, n, NULL, s);
    free(v);
    encoded++;
}

static void decode_case(size_t i, const cJSON *c, int own_options) {
    const char *s = str_field(c, "string"), *hex = str_field(c, "binary");
    const cJSON *canon = cJSON_GetObjectItemCaseSensitive(c, "canonical");
    geotini_decode_options o = decode_options_of(c);
    size_t n, len = 0;
    uint8_t *v = unhex(hex, &n), *cv = NULL;
    int32_t r;
    if (strcmp(str_field(c, "kind"), "line") == 0) {
        size_t want_len;
        int32_t want_dim;
        double *want = flatten_line(cJSON_GetObjectItemCaseSensitive(c, "line"), &want_len, &want_dim);
        geotini_line line;
        r = geotini_decode_line_bytes(v, n, &o, &line);
        CHECK(r == GEOTINI_OK && line.len == want_len && (want_len == 0 || line.dim == want_dim) &&
                  same_doubles(line.coords, want, want_len),
              "decode case %zu (line) %s: %s", i, hex, geotini_error_name(r));
        geotini_free_line(&line);
        free(want);
    } else {
        const cJSON *want = cJSON_GetObjectItemCaseSensitive(c, "geometry");
        char *out = NULL;
        size_t out_len = 0;
        cJSON *got;
        r = geotini_decode_geojson_bytes(v, n, &o, &out, &out_len);
        got = r == GEOTINI_OK ? cJSON_ParseWithLength(out, out_len) : NULL;
        CHECK(got != NULL && same_json(got, want), "decode case %zu %s: %s, got %s", i, hex, geotini_error_name(r),
              out ? out : "-");
        cJSON_Delete(got);
        geotini_free_string(out);
    }
    check_from_bytes("decode", i, v, n, &o, s);
    check_to_bytes("decode", i, s, own_options ? &o : NULL, hex);
    r = geotini_canonical_bytes(v, n, &o, NULL, &cv, &len);
    {
        const char *want = cJSON_IsString(canon) ? str_field(c, "canonicalBinary") : hex;
        CHECK(r == GEOTINI_OK && same_hex(cv, len, want), "decode case %zu %s: canonical_bytes %s, want %s", i, hex,
              geotini_error_name(r), want);
    }
    geotini_free_bytes(cv, len);
    free(v);
    decoded++;
}

static void invalid_value(size_t i, const cJSON *c) {
    const char *hex = str_field(c, "binary");
    int32_t want = status_of(str_field(c, "code")), r;
    geotini_decode_options o = decode_options_of(c);
    size_t n;
    uint8_t *v = unhex(hex, &n);
    CHECK(want > 0 && want != GEOTINI_BAD_CHARACTER, "invalid case %zu: code %s", i, str_field(c, "code"));
    if (strcmp(str_field(c, "kind"), "line") == 0) {
        geotini_line l;
        r = geotini_decode_line_bytes(v, n, &o, &l);
        CHECK(r == want && l.coords == NULL && l.len == 0, "invalid case %zu (line) %s: %s, want %s", i, hex,
              geotini_error_name(r), geotini_error_name(want));
    } else {
        char *out = (char *)&r, *str = (char *)&r;
        uint8_t *b = (uint8_t *)&r, *w = (uint8_t *)&r;
        size_t bl = 99, wl = 99;
        r = geotini_decode_geojson_bytes(v, n, &o, &out, NULL);
        CHECK(r == want && out == NULL, "invalid case %zu %s: %s, want %s (%s)", i, hex, geotini_error_name(r),
              geotini_error_name(want), str_field(c, "why"));
        r = geotini_from_bytes(v, n, &o, &str, NULL);
        CHECK(r == want && str == NULL, "invalid case %zu %s: from_bytes %s", i, hex, geotini_error_name(r));
        r = geotini_canonical_bytes(v, n, &o, NULL, &b, &bl);
        CHECK(r == want && b == NULL && bl == 0, "invalid case %zu %s: canonical_bytes %s", i, hex,
              geotini_error_name(r));
        r = geotini_decode_wkb_bytes(v, n, &o, 0, 0, &w, &wl);
        CHECK(r == want && w == NULL && wl == 0, "invalid case %zu %s: decode_wkb_bytes %s", i, hex,
              geotini_error_name(r));
    }
    free(v);
    refused++;
}

static void invalid_string(size_t i, const cJSON *c) {
    const char *s = str_field(c, "string");
    int32_t want = status_of(str_field(c, "code")), r;
    geotini_decode_options o = decode_options_of(c);
    uint8_t *out = (uint8_t *)&r;
    size_t len = 99;
    if (strcmp(str_field(c, "kind"), "line") == 0) return;
    r = geotini_to_bytes(s, strlen(s), &o, &out, &len);
    CHECK(r == want && out == NULL && len == 0, "invalid case %zu %s: to_bytes %s, want %s", i, s,
          geotini_error_name(r), geotini_error_name(want));
    strings++;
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
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) decode_case(i++, c, 1);
    cJSON_Delete(root);

    /* The options of binary-decode.json are for the value alone. */
    root = load_vectors(dir, "binary-decode.json");
    i = 0;
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) decode_case(i++, c, 0);
    cJSON_Delete(root);

    root = load_vectors(dir, "binary-invalid.json");
    i = 0;
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) invalid_value(i++, c);
    cJSON_Delete(root);

    root = load_vectors(dir, "invalid.json");
    i = 0;
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) invalid_string(i++, c);
    cJSON_Delete(root);

    printf("%ld encode, %ld decode and %ld invalid values, %ld invalid strings, with libgeotini %s\n", encoded,
           decoded, refused, strings, geotini_version());
    CHECK(encoded > 1000 && decoded > 1000 && refused > 3000 && strings > 1000,
          "too few cases: is %s the vectors folder?", dir);
    return test_finish("bytes");
}
