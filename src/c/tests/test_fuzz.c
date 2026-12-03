/* A random decode loop through the C API: random base64url strings, and
 * valid strings from the vectors with characters changed, inserted, deleted
 * or cut off. Every string goes through geotini_decode_geojson(),
 * geotini_decode_line(), geotini_peek(), geotini_decode_ragged() and
 * geotini_canonical(), and they must agree with each other: same refusal
 * code where the format says so, valid JSON out when a string is accepted,
 * a canonical string that is its own canonical string, no internal errors.
 *
 * Usage: test_fuzz <path to vectors/> [iterations] [seed]
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

static const char ALPHABET[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/* A code a decoder may return for any string: SPEC.md section 14's, which
 * skip 7 (it was BAD_MODE in drafts of the format). */
static int decode_code(int32_t r) {
    return r == GEOTINI_OK || (r >= GEOTINI_TRUNCATED && r <= GEOTINI_LIMIT_EXCEEDED && r != 7);
}

static void one(const char *s, size_t n, long iter) {
    char *json = NULL;
    size_t json_len = 0;
    geotini_line line;
    geotini_info info;
    geotini_ragged back;
    size_t at = 0;
    int32_t g = geotini_decode_geojson(s, n, &json, &json_len);
    int32_t l = geotini_decode_line(s, n, &line);
    int32_t p = geotini_peek(s, n, &info);
    int32_t r = geotini_decode_ragged(&s, &n, 1, GEOTINI_AUTO, 0, &back, &at);
    char *canon = NULL;
    size_t canon_len = 0;
    int32_t c = geotini_canonical(s, n, NULL, NULL, &canon, &canon_len);

    CHECK(decode_code(g) && decode_code(l) && decode_code(p) && decode_code(r),
          "iteration %ld %.*s: codes %s %s %s %s", iter, (int)n, s, geotini_error_name(g), geotini_error_name(l),
          geotini_error_name(p), geotini_error_name(r));
    CHECK(g != GEOTINI_WRONG_TYPE && p != GEOTINI_WRONG_TYPE, "iteration %ld: WRONG_TYPE from a geometry decoder",
          iter);
    /* canonical() reads the string the way the geometry decoder does, and
     * its string is its own canonical string. */
    CHECK(c == g, "iteration %ld %.*s: canonical %s, geometry %s", iter, (int)n, s, geotini_error_name(c),
          geotini_error_name(g));
    if (c == GEOTINI_OK) {
        char *again = NULL;
        int32_t a = geotini_canonical(canon, canon_len, NULL, NULL, &again, NULL);
        CHECK(a == GEOTINI_OK && strcmp(again, canon) == 0, "iteration %ld %.*s: canonical %s, then %s", iter,
              (int)n, s, canon, again ? again : geotini_error_name(a));
        geotini_free_string(again);
    }
    geotini_free_string(canon);
    if (g == GEOTINI_OK) {
        cJSON *v = cJSON_ParseWithLength(json, json_len);
        CHECK(v != NULL && cJSON_IsString(cJSON_GetObjectItemCaseSensitive(v, "type")), "iteration %ld: JSON %s",
              iter, json);
        CHECK(p == GEOTINI_OK, "iteration %ld %.*s: decodes but doesn't peek (%s)", iter, (int)n, s,
              geotini_error_name(p));
        cJSON_Delete(v);
    }
    if (p == GEOTINI_OK) {
        /* The header is fine, so the type decides what the line decoder
         * says, and the batch decoder agrees with the geometry one. */
        if (info.geometry_type == GEOTINI_LINESTRING) {
            CHECK(l == g, "iteration %ld %.*s: line %s, geometry %s", iter, (int)n, s, geotini_error_name(l),
                  geotini_error_name(g));
        } else {
            CHECK(l == GEOTINI_WRONG_TYPE, "iteration %ld %.*s: line %s for type %d", iter, (int)n, s,
                  geotini_error_name(l), (int)info.geometry_type);
        }
        if (info.geometry_type != GEOTINI_GEOMETRYCOLLECTION) {
            CHECK(r == g, "iteration %ld %.*s: ragged %s, geometry %s", iter, (int)n, s, geotini_error_name(r),
                  geotini_error_name(g));
        } else {
            CHECK(r == GEOTINI_WRONG_TYPE, "iteration %ld: a collection in a ragged array", iter);
        }
    } else {
        /* A broken header: every decoder stops there, with the same code,
         * except that a line decoder may stop at the type first. */
        CHECK(g == p && r == p && (l == p || l == GEOTINI_WRONG_TYPE), "iteration %ld %.*s: %s %s %s %s", iter,
              (int)n, s, geotini_error_name(g), geotini_error_name(l), geotini_error_name(p), geotini_error_name(r));
    }
    if (l == GEOTINI_OK) {
        CHECK(line.len % (size_t)line.dim == 0 && (line.len == 0) == (line.coords == NULL),
              "iteration %ld: line %zu values of dim %d", iter, line.len, (int)line.dim);
    }
    geotini_free_string(json);
    geotini_free_line(&line);
    geotini_free_ragged(&back);
}

int main(int argc, char **argv) {
    const char *dir = argc > 1 ? argv[1] : "../../vectors";
    long iterations = argc > 2 ? atol(argv[2]) : 200000;
    test_rng rng;
    cJSON *root = load_vectors(dir, "decode.json");
    const cJSON *c;
    const char **seeds;
    size_t n_seeds = 0, cap;
    long i, accepted = 0;
    char buf[512];

    rng.s = argc > 3 ? (uint64_t)strtoull(argv[3], NULL, 10) : UINT64_C(0x9E3779B97F4A7C15);
    if (rng.s == 0) rng.s = 1;
    cap = (size_t)cJSON_GetArraySize(cJSON_GetObjectItemCaseSensitive(root, "cases"));
    seeds = (const char **)malloc(cap * sizeof *seeds);
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(root, "cases")) {
        const cJSON *s = cJSON_GetObjectItemCaseSensitive(c, "string");
        if (cJSON_IsString(s) && strlen(s->valuestring) < 200) seeds[n_seeds++] = s->valuestring;
    }

    for (i = 0; i < iterations; i++) {
        size_t n, k, edits;
        uint32_t how = rng_below(&rng, 10);
        if (how < 2) {
            /* Random characters, mostly from the alphabet. */
            n = rng_below(&rng, 40);
            for (k = 0; k < n; k++) {
                buf[k] = rng_below(&rng, 50) == 0 ? (char)rng_below(&rng, 256) : ALPHABET[rng_below(&rng, 64)];
            }
        } else {
            /* A valid string, damaged a little. */
            const char *s = seeds[rng_below(&rng, (uint32_t)n_seeds)];
            n = strlen(s);
            memcpy(buf, s, n);
            edits = 1 + rng_below(&rng, 3);
            for (k = 0; k < edits && n > 0; k++) {
                size_t at = rng_below(&rng, (uint32_t)n);
                switch (rng_below(&rng, 5)) {
                case 0: buf[at] = ALPHABET[rng_below(&rng, 64)]; break; /* change */
                case 1: /* flip one bit of the character's value */
                {
                    const char *p = strchr(ALPHABET, buf[at]);
                    if (p != NULL && *p) buf[at] = ALPHABET[(size_t)(p - ALPHABET) ^ ((size_t)1 << rng_below(&rng, 6))];
                    break;
                }
                case 2: /* delete */
                    memmove(buf + at, buf + at + 1, n - at - 1);
                    n--;
                    break;
                case 3: /* insert */
                    if (n + 1 < sizeof buf) {
                        memmove(buf + at + 1, buf + at, n - at);
                        buf[at] = ALPHABET[rng_below(&rng, 64)];
                        n++;
                    }
                    break;
                default: n = at; break; /* cut */
                }
            }
            if (how == 9 && n + 2 < sizeof buf) {
                buf[n++] = 'A'; /* trailing data */
            }
        }
        one(buf, n, i);
        {
            char *json = NULL;
            if (geotini_decode_geojson(buf, n, &json, NULL) == GEOTINI_OK) accepted++;
            geotini_free_string(json);
        }
        if (test_failures > 20) break;
    }
    printf("%ld strings, %ld accepted\n", i, accepted);
    free(seeds);
    cJSON_Delete(root);
    return test_finish("fuzz");
}
