/* The API's edges: versions and codes, options, decoder options and
 * limits, canonical strings, NULL pointers, lengths, NUL-terminated
 * strings, outputs reset on failure, freeing twice, and the batch functions
 * with empty geometries mixed into Z columns. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

static const char *POINT = "{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}";

/* Encodes JSON; returns the status and puts the string (or "") in buf. */
static int32_t enc(const char *json, const geotini_options *o, char *buf, size_t cap) {
    char *out = NULL;
    size_t len = 0;
    int32_t r = geotini_encode_geojson(json, GEOTINI_NUL_TERMINATED, o, &out, &len);
    buf[0] = '\0';
    if (r == GEOTINI_OK) {
        CHECK(out != NULL && strlen(out) == len, "encode: length");
        if (len < cap) memcpy(buf, out, len + 1);
    } else {
        CHECK(out == NULL, "encode: output set on failure");
    }
    geotini_free_string(out);
    return r;
}

static void versions_and_codes(void) {
    char want[64];
    int32_t c;
    int named = 0;
    snprintf(want, sizeof want, "%d.%d.%d", GEOTINI_VERSION_MAJOR, GEOTINI_VERSION_MINOR, GEOTINI_VERSION_PATCH);
    CHECK(strcmp(geotini_version(), want) == 0, "version %s, header says %s", geotini_version(), want);
    CHECK(geotini_format_version() == GEOTINI_FORMAT_VERSION && GEOTINI_FORMAT_VERSION == 1, "format version");

    /* The spec's names, at their fixed values. */
    {
        /* 7 was BAD_MODE in drafts of the format, and stays unused. */
        static const char *spec[] = {"OK",          "TRUNCATED", "BAD_CHARACTER",   "UNSUPPORTED_VERSION",
                                     "BAD_HEADER",  "NON_CANONICAL", "CHECKSUM",    "UNKNOWN",
                                     "COUNT_TOO_LARGE", "OUT_OF_RANGE", "EMPTY_CLOSED_PATH", "TOO_DEEP",
                                     "TRAILING_DATA", "WRONG_TYPE", "LIMIT_EXCEEDED"};
        for (c = 0; c <= 14; c++) CHECK(strcmp(geotini_error_name(c), spec[c]) == 0, "code %d", (int)c);
        CHECK(status_of("LIMIT_EXCEEDED") == 14, "LIMIT_EXCEEDED");
        CHECK(strcmp(geotini_error_name(15), "UNKNOWN") == 0, "code 15");
    }
    CHECK(strcmp(geotini_error_name(GEOTINI_INVALID_PRECISION), "INVALID_PRECISION") == 0, "100");
    CHECK(strcmp(geotini_error_name(GEOTINI_INVALID_OFFSETS), "INVALID_OFFSETS") == 0, "104");
    CHECK(strcmp(geotini_error_name(GEOTINI_NULL_POINTER), "NULL_POINTER") == 0, "200");
    CHECK(strcmp(geotini_error_name(GEOTINI_INVALID_GEOJSON), "INVALID_GEOJSON") == 0, "203");
    CHECK(strcmp(geotini_error_name(GEOTINI_INTERNAL_ERROR), "INTERNAL_ERROR") == 0, "299");
    CHECK(status_of("DIMENSION_MISMATCH") == 103 && status_of("INVALID_JSON") == 202, "fixed values");
    for (c = -5; c < 400; c++) {
        const char *n = geotini_error_name(c);
        const char *m = geotini_error_message(c);
        CHECK(n != NULL && m != NULL && *n && *m, "code %d has no text", (int)c);
        if (strcmp(n, "UNKNOWN") != 0) {
            named++;
            CHECK(status_of(n) == c, "name %s isn't unique", n);
            CHECK(strcmp(m, "unknown error code") != 0, "code %d has no message", (int)c);
        }
    }
    CHECK(named == 26, "%d named codes", named);
    CHECK(strcmp(geotini_error_name(GEOTINI_INVALID_WKB), "INVALID_WKB") == 0, "204");
    CHECK(strcmp(geotini_error_name(GEOTINI_UNSUPPORTED_GEOMETRY), "UNSUPPORTED_GEOMETRY") == 0, "205");
    CHECK(strcmp(geotini_error_name(INT32_MIN), "UNKNOWN") == 0, "INT32_MIN");
    CHECK(strcmp(geotini_error_name(INT32_MAX), "UNKNOWN") == 0, "INT32_MAX");
}

static void options(void) {
    geotini_options o, bad;
    char buf[64];
    memset(&o, 0x7f, sizeof o);
    geotini_options_init(&o);
    CHECK(o.precision == 5 && o.z_precision == GEOTINI_SAME_PRECISION && o.m_precision == GEOTINI_SAME_PRECISION &&
              o.checksum == 0 && o.favor == GEOTINI_FAVOR_DEFAULT,
          "defaults");
    geotini_options_init(NULL);
    CHECK_STATUS(enc(POINT, &o, buf, sizeof buf), GEOTINI_OK, "defaults");
    CHECK(strcmp(buf, "DZqSC6hPP") == 0, "SPEC 20.1: %s", buf);
    CHECK_STATUS(enc(POINT, NULL, buf, sizeof buf), GEOTINI_OK, "NULL options");
    CHECK(strcmp(buf, "DZqSC6hPP") == 0, "NULL options: %s", buf);
    o.precision = 6;
    CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}", &o, buf, sizeof buf), GEOTINI_OK,
                 "p6");
    CHECK(strcmp(buf, "HAZGCClk6a") == 0, "p6: %s", buf);
    o.checksum = GEOTINI_CHECKSUM_FULL;
    CHECK(o.checksum == 1, "1 is the full check");
    CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}", &o, buf, sizeof buf), GEOTINI_OK,
                 "checksum");
    CHECK(strcmp(buf, "4MFgMjBBSydNAh6svhg") == 0, "checksum: %s", buf);
    o.checksum = GEOTINI_CHECKSUM_SHORT;
    CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008]}", &o, buf, sizeof buf), GEOTINI_OK,
                 "short check");
    CHECK(strcmp(buf, "4MDgMjBBSydNArK") == 0, "short check: %s", buf);
    o.checksum = GEOTINI_CHECKSUM_NONE;
    o.z_precision = 1;
    CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[13.404954,52.520008,34.5]}", &o, buf, sizeof buf),
                 GEOTINI_OK, "z");
    CHECK(strcmp(buf, "4MQLAZGCClk6aKrI") == 0, "z: %s", buf);

    geotini_options_init(&o);
    bad = o, bad.precision = -1;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_PRECISION, "precision -1");
    bad = o, bad.precision = 16;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_PRECISION, "precision 16");
    bad = o, bad.z_precision = 16;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_PRECISION, "z precision 16");
    bad = o, bad.m_precision = -2;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_PRECISION, "m precision -2");
    bad = o, bad.favor = 3;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_ARGUMENT, "favor 3");
    bad = o, bad.checksum = 3;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_ARGUMENT, "checksum 3");
    bad = o, bad.checksum = -1;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_INVALID_ARGUMENT, "checksum -1");
    bad = o, bad.favor = GEOTINI_FAVOR_SIZE;
    CHECK_STATUS(enc(POINT, &bad, buf, sizeof buf), GEOTINI_OK, "favor size");
}

static void geojson(void) {
    char buf[256], *out;
    size_t len;
    int32_t r;
    int i;

    /* Input errors. */
    CHECK_STATUS(enc("", NULL, buf, sizeof buf), GEOTINI_INVALID_JSON, "empty JSON");
    CHECK_STATUS(enc("{\"type\":", NULL, buf, sizeof buf), GEOTINI_INVALID_JSON, "cut JSON");
    CHECK_STATUS(enc("{\"type\":\"Feature\",\"geometry\":null,\"properties\":{}}", NULL, buf, sizeof buf),
                 GEOTINI_INVALID_GEOJSON, "a Feature");
    CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[1]}", NULL, buf, sizeof buf), GEOTINI_INVALID_GEOJSON,
                 "1 value");
    CHECK_STATUS(enc("{\"type\":\"LineString\",\"coordinates\":[[1,2],[1,2,3]]}", NULL, buf, sizeof buf),
                 GEOTINI_DIMENSION_MISMATCH, "mixed dims");
    CHECK_STATUS(enc("{\"type\":\"Polygon\",\"coordinates\":[[[0,0],[1,0],[0,0]],[[0,0,1],[1,0,1],[0,0,1]]]}", NULL,
                     buf, sizeof buf),
                 GEOTINI_DIMENSION_MISMATCH, "mixed dims across rings");
    CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[1e300,0]}", NULL, buf, sizeof buf),
                 GEOTINI_COORDINATE_TOO_LARGE, "1e300");
    {
        char plain[64];
        CHECK_STATUS(enc("{\"type\":\"Point\",\"coordinates\":[1,2]}", NULL, plain, sizeof plain), GEOTINI_OK, "plain");
        CHECK_STATUS(enc("{\"bbox\":[1,2,1,2],\"coordinates\":[1,2],\"type\":\"Point\"}", NULL, buf, sizeof buf),
                     GEOTINI_OK, "bbox ignored");
        CHECK(strcmp(buf, plain) == 0, "bbox: %s, without: %s", buf, plain);
    }

    /* Collections: 32 nested is the most. */
    for (i = 32; i <= 33; i++) {
        char json[2048] = "";
        int k;
        for (k = 0; k < i; k++) strcat(json, "{\"type\":\"GeometryCollection\",\"geometries\":[");
        strcat(json, "{\"type\":\"Point\",\"coordinates\":[1,2]}");
        for (k = 0; k < i; k++) strcat(json, "]}");
        CHECK_STATUS(enc(json, NULL, buf, sizeof buf), i == 32 ? GEOTINI_OK : GEOTINI_TOO_DEEP, "nesting");
    }

    /* Pointers and lengths. */
    out = NULL;
    CHECK_STATUS(geotini_encode_geojson(NULL, 0, NULL, &out, NULL), GEOTINI_INVALID_JSON, "NULL, 0");
    CHECK_STATUS(geotini_encode_geojson(NULL, 5, NULL, &out, NULL), GEOTINI_NULL_POINTER, "NULL, 5");
    CHECK_STATUS(geotini_encode_geojson(NULL, GEOTINI_NUL_TERMINATED, NULL, &out, NULL), GEOTINI_NULL_POINTER,
                 "NULL, NUL");
    CHECK_STATUS(geotini_encode_geojson(POINT, strlen(POINT), NULL, NULL, NULL), GEOTINI_NULL_POINTER, "NULL out");
    CHECK_STATUS(geotini_encode_geojson(POINT, SIZE_MAX - 1, NULL, &out, NULL), GEOTINI_INVALID_ARGUMENT,
                 "length past memory");
    CHECK_STATUS(geotini_encode_geojson(POINT, strlen(POINT), NULL, &out, NULL), GEOTINI_OK, "no out_len");
    CHECK(out != NULL && strcmp(out, "DZqSC6hPP") == 0, "no out_len: %s", out ? out : "-");
    geotini_free_string(out);
    geotini_free_string(NULL);

    /* Decoding: lengths, NUL, bytes outside ASCII. */
    CHECK_STATUS(geotini_decode_geojson("DZqSC6hPP", GEOTINI_NUL_TERMINATED, &out, &len), GEOTINI_OK, "NUL-terminated");
    CHECK(out != NULL && len == strlen(out) && strstr(out, "\"Point\"") != NULL, "json: %s", out ? out : "-");
    geotini_free_string(out);
    CHECK_STATUS(geotini_decode_geojson("DZqSC6hPPxx", 9, &out, &len), GEOTINI_OK, "by length");
    geotini_free_string(out);
    CHECK_STATUS(geotini_decode_geojson("DZqSC6hPP", 8, &out, &len), GEOTINI_TRUNCATED, "short length");
    CHECK(out == NULL && len == 0, "reset on failure");
    CHECK_STATUS(geotini_decode_geojson("DZqSC6hPP", 10, &out, NULL), GEOTINI_BAD_CHARACTER, "the NUL counts");
    CHECK_STATUS(geotini_decode_geojson("", GEOTINI_NUL_TERMINATED, &out, NULL), GEOTINI_TRUNCATED, "empty");
    CHECK_STATUS(geotini_decode_geojson(NULL, 0, &out, NULL), GEOTINI_TRUNCATED, "NULL, 0");
    CHECK_STATUS(geotini_decode_geojson(NULL, 3, &out, NULL), GEOTINI_NULL_POINTER, "NULL, 3");
    CHECK_STATUS(geotini_decode_geojson("DZqSC6hPP", 9, NULL, NULL), GEOTINI_NULL_POINTER, "NULL out");
    CHECK_STATUS(geotini_decode_geojson("D\xc3\xa9", GEOTINI_NUL_TERMINATED, &out, NULL), GEOTINI_BAD_CHARACTER,
                 "UTF-8");
    CHECK_STATUS(geotini_decode_geojson("D\xff", GEOTINI_NUL_TERMINATED, &out, NULL), GEOTINI_BAD_CHARACTER,
                 "not UTF-8");
    CHECK_STATUS(geotini_decode_geojson("DZqSC6hP=", GEOTINI_NUL_TERMINATED, &out, NULL), GEOTINI_BAD_CHARACTER,
                 "padding");

    /* Round trip, with the numbers exact. */
    r = geotini_decode_geojson("TcscPQarw4FggA4", GEOTINI_NUL_TERMINATED, &out, &len);
    CHECK_STATUS(r, GEOTINI_OK, "ortho polygon");
    if (r == GEOTINI_OK) {
        cJSON *got = cJSON_Parse(out);
        cJSON *want = cJSON_Parse(
            "{\"type\":\"Polygon\",\"coordinates\":[[[-0.1,51.5],[-0.0996,51.5],[-0.0996,51.5003],[-0.1,51.5003],"
            "[-0.1,51.5]]]}");
        CHECK(got != NULL && same_json(got, want), "SPEC 21: %s", out);
        CHECK_STATUS(enc(out, NULL, buf, sizeof buf), GEOTINI_OK, "re-encode");
        CHECK(strcmp(buf, "TcscPQarw4FggA4") == 0, "re-encode: %s", buf);
        cJSON_Delete(got);
        cJSON_Delete(want);
    }
    geotini_free_string(out);
}

static void lines(void) {
    static const double google[] = {38.5, -120.2, 40.7, -120.95, 43.252, -126.453};
    double bad[2];
    char *out = NULL;
    size_t len = 0;
    geotini_line line;
    geotini_info info;

    CHECK_STATUS(geotini_encode_line(google, 6, 2, NULL, &out, &len), GEOTINI_OK, "Google's line");
    CHECK(out != NULL && strcmp(out, "JXO9tgHjZgAJOtsCSe-KJgFAo4") == 0 && len == 26, "SPEC 20.2: %s",
          out ? out : "-");
    geotini_free_string(out);

    memset(&line, 0x55, sizeof line);
    CHECK_STATUS(geotini_decode_line("JXO9tgHjZgAJOtsCSe-KJgFAo4", GEOTINI_NUL_TERMINATED, &line), GEOTINI_OK, "decode");
    CHECK(line.len == 6 && line.dim == 2 && same_doubles(line.coords, google, 6), "decoded line");
    geotini_free_line(&line);
    CHECK(line.coords == NULL && line.len == 0, "zeroed after free");
    geotini_free_line(&line);
    geotini_free_line(NULL);

    CHECK_STATUS(geotini_decode_line("IQ", 2, &line), GEOTINI_OK, "empty line");
    CHECK(line.coords == NULL && line.len == 0 && line.dim == 2, "empty line");
    geotini_free_line(&line);
    memset(&line, 0x55, sizeof line);
    CHECK_STATUS(geotini_decode_line("DZqSC6hPP", 9, &line), GEOTINI_WRONG_TYPE, "a Point");
    CHECK(line.coords == NULL && line.len == 0 && line.dim == 0, "zeroed on failure");
    CHECK_STATUS(geotini_decode_line("IQ", 2, NULL), GEOTINI_NULL_POINTER, "NULL out");

    CHECK_STATUS(geotini_encode_line(NULL, 0, 2, NULL, &out, NULL), GEOTINI_OK, "no points");
    CHECK(out != NULL && strcmp(out, "IQ") == 0, "no points: %s", out ? out : "-");
    geotini_free_string(out);
    CHECK_STATUS(geotini_encode_line(NULL, 2, 2, NULL, &out, NULL), GEOTINI_NULL_POINTER, "NULL coords");
    CHECK_STATUS(geotini_encode_line(google, 5, 2, NULL, &out, NULL), GEOTINI_DIMENSION_MISMATCH, "5 of dim 2");
    CHECK_STATUS(geotini_encode_line(google, 6, 1, NULL, &out, NULL), GEOTINI_INVALID_ARGUMENT, "dim 1");
    CHECK_STATUS(geotini_encode_line(google, 6, 5, NULL, &out, NULL), GEOTINI_INVALID_ARGUMENT, "dim 5");
    CHECK_STATUS(geotini_encode_line(google, SIZE_MAX, 2, NULL, &out, NULL), GEOTINI_INVALID_ARGUMENT, "SIZE_MAX");
    CHECK_STATUS(geotini_encode_line(google, SIZE_MAX / 8, 2, NULL, &out, NULL), GEOTINI_INVALID_ARGUMENT,
                 "SIZE_MAX / 8");
    bad[0] = NAN, bad[1] = 0;
    CHECK_STATUS(geotini_encode_line(bad, 2, 2, NULL, &out, NULL), GEOTINI_INVALID_COORDINATE, "NaN");
    bad[0] = 1, bad[1] = -INFINITY;
    CHECK_STATUS(geotini_encode_line(bad, 2, 2, NULL, &out, NULL), GEOTINI_INVALID_COORDINATE, "-inf");
    bad[0] = 1e15, bad[1] = 0;
    CHECK_STATUS(geotini_encode_line(bad, 2, 2, NULL, &out, NULL), GEOTINI_COORDINATE_TOO_LARGE, "1e15");
    CHECK(out == NULL, "out reset");

    memset(&info, 0x55, sizeof info);
    CHECK_STATUS(geotini_peek("4MQLAZGCClk6aKrI", GEOTINI_NUL_TERMINATED, &info), GEOTINI_OK, "peek");
    CHECK(info.geometry_type == GEOTINI_POINT && info.dim == 3 && info.precision == 6 && info.z_precision == 1 &&
              info.m_precision == GEOTINI_SAME_PRECISION && info.checksum == 0,
          "peek fields");
    CHECK_STATUS(geotini_peek("8", 1, &info), GEOTINI_UNSUPPORTED_VERSION, "peek 8");
    CHECK(info.dim == 0 && info.precision == 0, "peek zeroed on failure");
    CHECK_STATUS(geotini_peek("4MFgMjBBSydNAh6svhh", GEOTINI_NUL_TERMINATED, &info), GEOTINI_CHECKSUM, "peek CRC");
    CHECK_STATUS(geotini_peek("4MFgMjBBSydNAh6svhg", GEOTINI_NUL_TERMINATED, &info), GEOTINI_OK, "peek full");
    CHECK(info.checksum == GEOTINI_CHECKSUM_FULL, "peek full: %d", (int)info.checksum);
    CHECK_STATUS(geotini_peek("4MDgMjBBSydNArK", GEOTINI_NUL_TERMINATED, &info), GEOTINI_OK, "peek short");
    CHECK(info.checksum == GEOTINI_CHECKSUM_SHORT, "peek short: %d", (int)info.checksum);
    CHECK_STATUS(geotini_peek("IQ", 2, NULL), GEOTINI_NULL_POINTER, "peek NULL out");
}

/* Encodes a test_ragged; returns the status, the strings in *out. */
static int32_t enc_ragged(const test_ragged *g, geotini_strings *out, size_t *at) {
    const int64_t *offs[3];
    size_t k;
    for (k = 0; k < 3; k++) offs[k] = g->offsets[k];
    return geotini_encode_ragged(g->type, g->dim, g->coords, g->coords_len, offs, g->offsets_len, g->n_offsets, NULL,
                                 out, at);
}

/* Cuts every position in v to its first dim values. */
static void trim(cJSON *v, int32_t dim) {
    cJSON *x;
    if (!cJSON_IsArray(v)) return;
    if (v->child != NULL && cJSON_IsNumber(v->child)) {
        while (cJSON_GetArraySize(v) > dim) cJSON_DeleteItemFromArray(v, cJSON_GetArraySize(v) - 1);
        return;
    }
    cJSON_ArrayForEach(x, v) trim(x, dim);
}

/* Columns of every ragged type and dimension, with empty geometries
 * between full ones, through encode_ragged and back. */
static void ragged_round_trips(void) {
    static const char *columns[][4] = {
        {"Point", "[]", "[1.5,2.5,3,4]", "[]"},
        {"LineString", "[]", "[[1,2,3,4],[1.5,2.5,3.5,4.5]]", "[]"},
        {"MultiPoint", "[]", "[[1,2,3,4],[1.5,2.5,3.5,4.5]]", "[]"},
        {"Polygon", "[]", "[[[0,0,1,2],[1,0,1,2],[1,1,1,2],[0,0,1,2]],[]]", "[[]]"},
        {"MultiLineString", "[[]]", "[[[1,2,3,4],[1.5,2.5,3.5,4.5]],[]]", "[]"},
        {"MultiPolygon", "[[]]", "[[[[0,0,1,2],[1,0,1,2],[1,1,1,2],[0,0,1,2]]],[]]", "[]"},
    };
    size_t t, k;
    int32_t dim;
    for (t = 0; t < sizeof columns / sizeof columns[0]; t++) {
        for (dim = 2; dim <= 4; dim++) {
            test_ragged g;
            geotini_strings s;
            geotini_ragged back;
            const char *ptrs[64];
            size_t lens[64], at = 99, n = 0, start = 0, round;
            int32_t ty = type_of(columns[t][0]);
            int32_t r;
            ragged_init(&g, ty, dim);
            /* Empty, full, empty, empty, full, empty: each column's three
             * shapes twice, positions cut to dim values. */
            for (round = 0; round < 2; round++) {
                for (k = 1; k < 4; k++) {
                    char json[600];
                    cJSON *geom;
                    snprintf(json, sizeof json, "{\"type\":\"%s\",\"coordinates\":%s}", columns[t][0], columns[t][k]);
                    geom = cJSON_Parse(json);
                    CHECK(geom != NULL, "column %s: bad JSON %s", columns[t][0], json);
                    if (geom == NULL) continue;
                    trim(cJSON_GetObjectItemCaseSensitive(geom, "coordinates"), dim);
                    ragged_add(&g, geom, ty, 0, NULL);
                    cJSON_Delete(geom);
                }
            }
            r = enc_ragged(&g, &s, &at);
            CHECK_STATUS(r, GEOTINI_OK, columns[t][0]);
            CHECK(at == GEOTINI_NO_INDEX, "error index on success");
            if (r != GEOTINI_OK) {
                ragged_free(&g);
                continue;
            }
            CHECK(s.count == 6 && s.text[s.text_len] == '\0', "%s: %zu strings", columns[t][0], s.count);
            for (k = 0; k < s.count; k++) {
                ptrs[n] = s.text + start;
                lens[n++] = s.ends[k] - start;
                start = s.ends[k];
            }
            /* Given type and dim, and from the headers. */
            for (k = 0; k < 2; k++) {
                r = geotini_decode_ragged(ptrs, lens, n, k ? GEOTINI_AUTO : ty, k ? 0 : dim, &back, &at);
                CHECK(r == GEOTINI_OK && back.geometry_type == ty && back.dim == dim && back.n_offsets == g.n_offsets &&
                          back.coords_len == g.coords_len && same_doubles(back.coords, g.coords, g.coords_len),
                      "%s dim %d (%s): %s at %zu", columns[t][0], (int)dim, k ? "auto" : "given",
                      geotini_error_name(r), at);
                if (r == GEOTINI_OK) {
                    size_t l;
                    for (l = 0; l < g.n_offsets; l++) {
                        CHECK(back.offsets_len[l] == g.offsets_len[l] &&
                                  memcmp(back.offsets[l], g.offsets[l], g.offsets_len[l] * sizeof(int64_t)) == 0,
                              "%s dim %d: offsets level %zu", columns[t][0], (int)dim, l);
                    }
                    for (; l < 3; l++) CHECK(back.offsets[l] == NULL, "unused level %zu", l);
                }
                geotini_free_ragged(&back);
                CHECK(back.coords == NULL && back.offsets[0] == NULL && back.n_offsets == 0, "zeroed after free");
                geotini_free_ragged(&back);
            }
            /* A full string doesn't fit another dimension; the error index
             * is the first full geometry. */
            r = geotini_decode_ragged(ptrs, lens, n, ty, dim == 2 ? 3 : 2, &back, &at);
            CHECK(r == GEOTINI_DIMENSION_MISMATCH && at == 1, "%s dim %d: %s at %zu", columns[t][0], (int)dim,
                  geotini_error_name(r), at);
            CHECK(back.coords == NULL && back.n_offsets == 0, "zeroed on failure");
            geotini_free_strings(&s);
            CHECK(s.text == NULL && s.ends == NULL && s.count == 0, "strings zeroed after free");
            geotini_free_strings(&s);
            ragged_free(&g);
        }
    }
}

static void ragged_edges(void) {
    static const double c[] = {0, 0, 1, 1, 2, 2};
    static const int64_t geoms[] = {0, 2, 3};
    static const int64_t past[] = {0, 2, 4};
    static const int64_t down[] = {0, 2, 1};
    const int64_t *offs[4];
    size_t lens[4] = {3, 3, 3, 3}, at = 0;
    geotini_strings s;
    geotini_ragged back;
    const char *strs[3];
    double inf[] = {0, 0, INFINITY, 1};
    int32_t r;

    offs[0] = offs[1] = offs[2] = offs[3] = geoms;
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, offs, lens, 1, NULL, &s, &at), GEOTINI_OK, "lines");
    CHECK(s.count == 2, "two lines");
    geotini_free_strings(&s);
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_GEOMETRYCOLLECTION, 2, c, 6, offs, lens, 1, NULL, &s, &at),
                 GEOTINI_INVALID_ARGUMENT, "a collection");
    CHECK(at == GEOTINI_NO_INDEX, "no index for an argument error");
    CHECK_STATUS(geotini_encode_ragged(7, 2, c, 6, offs, lens, 1, NULL, &s, &at), GEOTINI_INVALID_ARGUMENT, "type 7");
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 4, c, 6, offs, lens, 1, NULL, &s, &at),
                 GEOTINI_DIMENSION_MISMATCH, "6 values in dim 4");
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, offs, lens, 2, NULL, &s, &at),
                 GEOTINI_INVALID_OFFSETS, "two levels for a line");
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, offs, lens, 4, NULL, &s, &at),
                 GEOTINI_INVALID_OFFSETS, "four levels");
    offs[0] = past;
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, offs, lens, 1, NULL, &s, &at),
                 GEOTINI_INVALID_OFFSETS, "past the end");
    offs[0] = down;
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, offs, lens, 1, NULL, &s, &at),
                 GEOTINI_INVALID_OFFSETS, "decreasing");
    offs[0] = NULL;
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, offs, lens, 1, NULL, &s, &at),
                 GEOTINI_NULL_POINTER, "a NULL level");
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, c, 6, NULL, lens, 1, NULL, &s, &at),
                 GEOTINI_NULL_POINTER, "NULL offsets");
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_LINESTRING, 2, NULL, 6, NULL, NULL, 0, NULL, &s, &at),
                 GEOTINI_NULL_POINTER, "NULL coords");
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_POINT, 2, NULL, 0, NULL, NULL, 0, NULL, &s, NULL), GEOTINI_OK,
                 "no points, no error_index");
    CHECK(s.count == 0 && s.ends == NULL && s.text != NULL && s.text_len == 0 && s.text[0] == '\0', "no strings");
    geotini_free_strings(&s);
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_POINT, 2, c, 6, NULL, NULL, 0, NULL, NULL, &at), GEOTINI_NULL_POINTER,
                 "NULL out");
    /* The error index is the geometry that failed. */
    CHECK_STATUS(geotini_encode_ragged(GEOTINI_POINT, 2, inf, 4, NULL, NULL, 0, NULL, &s, &at),
                 GEOTINI_INVALID_COORDINATE, "inf");
    CHECK(at == 1 && s.text == NULL && s.count == 0, "error index %zu", at);

    /* encode_lines, in polyline order. */
    {
        static const double pts[] = {38.5, -120.2, 40.7, -120.95, 43.252, -126.453, 2, 1};
        static const int64_t lo[] = {0, 3, 4};
        static const int64_t bad[] = {0, 3, 5};
        CHECK_STATUS(geotini_encode_lines(pts, 8, 2, lo, 3, NULL, &s, &at), GEOTINI_OK, "encode_lines");
        CHECK(s.count == 2 && s.ends[0] == 26 && strcmp(s.text, "JXO9tgHjZgAJOtsCSe-KJgFAo4ISzHfA1yYg") == 0,
              "encode_lines: %s", s.text ? s.text : "-");
        geotini_free_strings(&s);
        CHECK_STATUS(geotini_encode_lines(pts, 8, 2, bad, 3, NULL, &s, &at), GEOTINI_INVALID_OFFSETS, "bad offsets");
        CHECK(at == GEOTINI_NO_INDEX, "no index");
        CHECK_STATUS(geotini_encode_lines(pts, 7, 2, lo, 3, NULL, &s, &at), GEOTINI_DIMENSION_MISMATCH, "7 values");
        CHECK_STATUS(geotini_encode_lines(pts, 8, 2, NULL, 3, NULL, &s, &at), GEOTINI_NULL_POINTER, "NULL offsets");
    }

    /* decode_ragged: NUL-terminated strings, types, errors. */
    strs[0] = "IQ";
    strs[1] = "ISzHfA1yYg";
    strs[2] = "DZqSC6hPP";
    r = geotini_decode_ragged(strs, NULL, 2, GEOTINI_AUTO, 0, &back, &at);
    CHECK(r == GEOTINI_OK && back.geometry_type == GEOTINI_LINESTRING && back.dim == 2 && back.coords_len == 2 &&
              back.offsets_len[0] == 3 && back.offsets[0][2] == 1,
          "NUL-terminated: %s", geotini_error_name(r));
    geotini_free_ragged(&back);
    r = geotini_decode_ragged(strs, NULL, 3, GEOTINI_AUTO, 0, &back, &at);
    CHECK(r == GEOTINI_WRONG_TYPE && at == 2, "a Point among lines: %s at %zu", geotini_error_name(r), at);
    r = geotini_decode_ragged(strs, NULL, 2, GEOTINI_MULTILINESTRING, 2, &back, &at);
    CHECK(r == GEOTINI_OK && back.n_offsets == 2 && back.offsets_len[1] == 3, "lines into MultiLineString");
    geotini_free_ragged(&back);
    r = geotini_decode_ragged(strs, NULL, 0, GEOTINI_AUTO, 0, &back, &at);
    CHECK(r == GEOTINI_OK && back.geometry_type == GEOTINI_POINT && back.dim == 2 && back.coords_len == 0,
          "no strings");
    geotini_free_ragged(&back);
    r = geotini_decode_ragged(NULL, NULL, 0, GEOTINI_AUTO, 0, &back, NULL);
    CHECK_STATUS(r, GEOTINI_OK, "NULL, 0 strings");
    geotini_free_ragged(&back);
    r = geotini_decode_ragged(NULL, NULL, 1, GEOTINI_AUTO, 0, &back, &at);
    CHECK(r == GEOTINI_NULL_POINTER && at == GEOTINI_NO_INDEX, "NULL strings");
    strs[1] = NULL;
    r = geotini_decode_ragged(strs, NULL, 2, GEOTINI_AUTO, 0, &back, &at);
    CHECK(r == GEOTINI_NULL_POINTER && at == 1, "a NULL string: %s at %zu", geotini_error_name(r), at);
    strs[1] = "pA";
    r = geotini_decode_ragged(strs, NULL, 2, GEOTINI_AUTO, 0, &back, &at);
    CHECK(r == GEOTINI_WRONG_TYPE && at == 1, "a collection");
    r = geotini_decode_ragged(strs, NULL, 1, GEOTINI_GEOMETRYCOLLECTION, 2, &back, &at);
    CHECK(r == GEOTINI_INVALID_ARGUMENT && at == GEOTINI_NO_INDEX, "collection type");
    r = geotini_decode_ragged(strs, NULL, 1, GEOTINI_LINESTRING, 1, &back, &at);
    CHECK(r == GEOTINI_INVALID_ARGUMENT, "dim 1");
    r = geotini_decode_ragged(strs, NULL, 1, GEOTINI_LINESTRING, 2, NULL, &at);
    CHECK(r == GEOTINI_NULL_POINTER, "NULL out");
    strs[1] = "IQ!";
    r = geotini_decode_ragged(strs, NULL, 2, GEOTINI_LINESTRING, 2, &back, &at);
    CHECK(r == GEOTINI_BAD_CHARACTER && at == 1, "bad character");
    geotini_free_ragged(NULL);
}

/* Decodes s to JSON with options; returns the status. */
static int32_t dec_with(const char *s, const geotini_decode_options *o) {
    char *out = NULL;
    int32_t r = geotini_decode_geojson_with(s, GEOTINI_NUL_TERMINATED, o, &out, NULL);
    CHECK((r == GEOTINI_OK) == (out != NULL), "decode %s: output and status disagree", s);
    geotini_free_string(out);
    return r;
}

static void decode_options(void) {
    geotini_decode_options o, bad;
    geotini_line line;
    geotini_info info;
    const char *google = "JXO9tgHjZgAJOtsCSe-KJgFAo4";
    memset(&o, 0x7f, sizeof o);
    geotini_decode_options_init(&o);
    CHECK(o.require_checksum == 0 && o.max_length == GEOTINI_DEFAULT_MAX_LENGTH &&
              o.max_positions == GEOTINI_DEFAULT_MAX_POSITIONS && GEOTINI_DEFAULT_MAX_LENGTH == 16777216 &&
              GEOTINI_DEFAULT_MAX_POSITIONS == 1048576,
          "decoder defaults");
    geotini_decode_options_init(NULL);
    CHECK_STATUS(dec_with(google, &o), GEOTINI_OK, "defaults");
    CHECK_STATUS(dec_with(google, NULL), GEOTINI_OK, "NULL options");
    /* A bad option comes before the string is looked at. */
    bad = o, bad.require_checksum = 2;
    CHECK_STATUS(dec_with("", &bad), GEOTINI_INVALID_ARGUMENT, "require_checksum 2");
    CHECK_STATUS(geotini_decode_line_with("*", 1, &bad, &line), GEOTINI_INVALID_ARGUMENT, "line, bad option");
    CHECK_STATUS(geotini_peek_with("*", 1, &bad, &info), GEOTINI_INVALID_ARGUMENT, "peek, bad option");
    /* maxLength first of all; the empty string is TRUNCATED at any limit. */
    bad = o, bad.max_length = 0;
    CHECK_STATUS(dec_with("", &bad), GEOTINI_TRUNCATED, "empty at max_length 0");
    CHECK_STATUS(dec_with("*", &bad), GEOTINI_LIMIT_EXCEEDED, "max_length 0");
    bad.max_length = 26;
    CHECK_STATUS(dec_with(google, &bad), GEOTINI_OK, "max_length 26");
    bad.max_length = 25;
    CHECK_STATUS(dec_with(google, &bad), GEOTINI_LIMIT_EXCEEDED, "max_length 25");
    CHECK_STATUS(geotini_peek_with(google, GEOTINI_NUL_TERMINATED, &bad, &info), GEOTINI_LIMIT_EXCEEDED,
                 "peek, max_length 25");
    /* maxPositions: 3 positions and the line itself, and the geometry. */
    bad = o, bad.max_positions = 5;
    CHECK_STATUS(dec_with(google, &bad), GEOTINI_OK, "max_positions 5");
    CHECK_STATUS(geotini_decode_line_with(google, GEOTINI_NUL_TERMINATED, &bad, &line), GEOTINI_OK, "line, 5");
    CHECK(line.len == 6, "line: %zu values", line.len);
    geotini_free_line(&line);
    bad.max_positions = 4;
    CHECK_STATUS(dec_with(google, &bad), GEOTINI_LIMIT_EXCEEDED, "max_positions 4");
    CHECK_STATUS(geotini_decode_line_with(google, GEOTINI_NUL_TERMINATED, &bad, &line), GEOTINI_LIMIT_EXCEEDED,
                 "line, 4");
    CHECK(line.coords == NULL && line.len == 0, "line zeroed");
    bad.max_positions = GEOTINI_NO_LIMIT;
    bad.max_length = GEOTINI_NO_LIMIT;
    CHECK_STATUS(dec_with(google, &bad), GEOTINI_OK, "no limits");
    /* A required check: a string without one is CHECKSUM, either kind does. */
    bad = o, bad.require_checksum = 1;
    CHECK_STATUS(dec_with("DZqSC6hPP", &bad), GEOTINI_CHECKSUM, "required check, none");
    CHECK_STATUS(dec_with("4MFgMjBBSydNAh6svhg", &bad), GEOTINI_OK, "required check, full");
    CHECK_STATUS(dec_with("4MDgMjBBSydNArK", &bad), GEOTINI_OK, "required check, short");
    CHECK_STATUS(geotini_peek_with("DZqSC6hPP", 9, &bad, &info), GEOTINI_CHECKSUM, "peek, required check");
}

/* geotini_canonical(): the status, and the string in buf (or ""). */
static int32_t canon(const char *s, const geotini_options *to, char *buf, size_t cap) {
    char *out = NULL;
    size_t len = 0;
    int32_t r = geotini_canonical(s, GEOTINI_NUL_TERMINATED, NULL, to, &out, &len);
    buf[0] = '\0';
    if (r == GEOTINI_OK) {
        CHECK(out != NULL && strlen(out) == len, "canonical: length");
        if (len < cap) memcpy(buf, out, len + 1);
    } else {
        CHECK(out == NULL && len == 0, "canonical: output set on failure");
    }
    geotini_free_string(out);
    return r;
}

static void canonical(void) {
    char buf[128], key[128];
    geotini_options to;
    char *out = NULL;
    /* SPEC.md section 20.3: the default encoder's string, then the canonical one. */
    CHECK_STATUS(canon("TKxjLqBqz8AWAhCAYVzz5RyEHA", NULL, buf, sizeof buf), GEOTINI_OK, "canonical");
    CHECK(strcmp(buf, "TKxjLqBqz8ABYgECRc8-ULQIUA") == 0, "canonical: %s", buf);
    CHECK_STATUS(canon(buf, NULL, key, sizeof key), GEOTINI_OK, "canonical of canonical");
    CHECK(strcmp(buf, key) == 0, "canonical of canonical: %s", key);
    /* At a target: the same key from both strings. */
    geotini_options_init(&to);
    to.precision = 7;
    to.checksum = GEOTINI_CHECKSUM_FULL;
    CHECK_STATUS(canon("TKxjLqBqz8AWAhCAYVzz5RyEHA", &to, key, sizeof key), GEOTINI_OK, "to p7");
    CHECK_STATUS(canon("TKxjLqBqz8ABYgECRc8-ULQIUA", &to, buf, sizeof buf), GEOTINI_OK, "to p7, again");
    CHECK(strcmp(buf, key) == 0 && strlen(key) > 26, "to p7: %s and %s", buf, key);
    to.favor = GEOTINI_FAVOR_SPEED;
    CHECK_STATUS(canon("*", &to, buf, sizeof buf), GEOTINI_INVALID_ARGUMENT, "to favor speed");
    to.favor = GEOTINI_FAVOR_DEFAULT, to.precision = 16;
    CHECK_STATUS(canon("*", &to, buf, sizeof buf), GEOTINI_INVALID_PRECISION, "to precision 16");
    CHECK_STATUS(canon("DZqSC6hP", NULL, buf, sizeof buf), GEOTINI_TRUNCATED, "cut");
    CHECK_STATUS(geotini_canonical("A", 1, NULL, NULL, NULL, NULL), GEOTINI_NULL_POINTER, "NULL out");
    CHECK_STATUS(geotini_canonical(NULL, 1, NULL, NULL, &out, NULL), GEOTINI_NULL_POINTER, "NULL string");
    CHECK(out == NULL, "out reset");
}

/* Little-endian WKB of a Point of type t with n values. */
static size_t wkb_point(uint8_t *b, uint32_t t, const double *v, int n) {
    int k;
    b[0] = 1;
    memcpy(b + 1, &t, 4);
    for (k = 0; k < n; k++) memcpy(b + 5 + 8 * k, &v[k], 8);
    return 5 + 8 * (size_t)n;
}

static void wkb(void) {
    static const double xy[] = {13.40495, 52.52001}, xym[] = {13.40495, 52.52001, 7.0};
    uint8_t b[64], *w = NULL;
    size_t n, wl = 0;
    char *out = NULL;
    size_t out_len = 0;
    geotini_decode_options strict;

    /* SPEC 20.1 as WKB, both ways (the tests run on little-endian CPUs). */
    n = wkb_point(b, 1, xy, 2);
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 0, &out, &out_len), GEOTINI_OK, "encode_wkb");
    CHECK(out && strcmp(out, "DZqSC6hPP") == 0 && out_len == 9, "encode_wkb: %s", out ? out : "-");
    geotini_free_string(out);
    CHECK_STATUS(geotini_decode_wkb("DZqSC6hPP", GEOTINI_NUL_TERMINATED, NULL, 0, 0, &w, &wl), GEOTINI_OK,
                 "decode_wkb");
    CHECK(wl == n && memcmp(w, b, n) == 0, "decode_wkb bytes");
    geotini_free_wkb(w, wl);
    geotini_free_wkb(NULL, 0);
    /* Big-endian EWKB with an SRID: 0x20000001, then 4326. */
    CHECK_STATUS(geotini_decode_wkb("DZqSC6hPP", 9, NULL, GEOTINI_WKB_EWKB | GEOTINI_WKB_BIG_ENDIAN, 4326, &w, &wl),
                 GEOTINI_OK, "decode_wkb EWKB");
    CHECK(wl == 25 && w[0] == 0 && w[1] == 0x20 && w[4] == 1 && w[7] == 0x10 && w[8] == 0xe6, "EWKB header");
    CHECK_STATUS(geotini_encode_wkb(w, wl, NULL, 0, &out, NULL), GEOTINI_OK, "EWKB back");
    CHECK(out && strcmp(out, "DZqSC6hPP") == 0, "EWKB back: %s", out ? out : "-");
    geotini_free_string(out);
    geotini_free_wkb(w, wl);

    /* XYM: refused, or read without M. */
    n = wkb_point(b, 2001, xym, 3);
    out = (char *)b;
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 0, &out, NULL), GEOTINI_UNSUPPORTED_GEOMETRY, "XYM");
    CHECK(out == NULL, "output reset");
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, GEOTINI_WKB_DROP_M, &out, NULL), GEOTINI_OK, "XYM dropped");
    CHECK(out && strcmp(out, "DZqSC6hPP") == 0, "XYM dropped: %s", out ? out : "-");
    geotini_free_string(out);

    /* Not WKB, a curve, a cut, a NaN. */
    CHECK_STATUS(geotini_encode_wkb(b, 3, NULL, 0, &out, NULL), GEOTINI_INVALID_WKB, "cut");
    CHECK_STATUS(geotini_encode_wkb(NULL, 0, NULL, 0, &out, NULL), GEOTINI_INVALID_WKB, "empty");
    b[0] = 7;
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 0, &out, NULL), GEOTINI_INVALID_WKB, "byte order");
    n = wkb_point(b, 8, xy, 2);
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 0, &out, NULL), GEOTINI_UNSUPPORTED_GEOMETRY, "CircularString");
    {
        double v[2] = {1.0, NAN};
        n = wkb_point(b, 1, v, 2);
        CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 0, &out, NULL), GEOTINI_INVALID_COORDINATE, "NaN");
    }

    /* Arguments. */
    n = wkb_point(b, 1, xy, 2);
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 8, &out, NULL), GEOTINI_INVALID_ARGUMENT, "flags");
    CHECK_STATUS(geotini_encode_wkb(b, n, NULL, 0, NULL, NULL), GEOTINI_NULL_POINTER, "out");
    CHECK_STATUS(geotini_encode_wkb(NULL, 5, NULL, 0, &out, NULL), GEOTINI_NULL_POINTER, "wkb");
    CHECK_STATUS(geotini_decode_wkb("DZqSC6hPP", 9, NULL, 0, 4326, &w, &wl), GEOTINI_INVALID_ARGUMENT, "SRID in ISO");
    CHECK_STATUS(geotini_decode_wkb("DZqSC6hPP", 9, NULL, 1, 0, &w, &wl), GEOTINI_INVALID_ARGUMENT, "flags");
    CHECK_STATUS(geotini_decode_wkb("DZqSC6hPP", 9, NULL, 0, 0, &w, NULL), GEOTINI_NULL_POINTER, "out_len");
    CHECK(w == NULL && wl == 0, "outputs reset");
    geotini_decode_options_init(&strict);
    strict.require_checksum = 1;
    CHECK_STATUS(geotini_decode_wkb("DZqSC6hPP", 9, &strict, 0, 0, &w, &wl), GEOTINI_CHECKSUM, "options");
}

int main(void) {
    versions_and_codes();
    options();
    geojson();
    lines();
    ragged_round_trips();
    ragged_edges();
    decode_options();
    canonical();
    wkb();
    return test_finish("api");
}
