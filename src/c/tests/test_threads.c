/* Many threads encoding and decoding at once, each checking its results
 * against the vectors: the library keeps no shared state, so every thread
 * must get exactly what a single thread gets.
 *
 * Usage: test_threads <path to vectors/>
 */
#if !defined(_WIN32)
#define _POSIX_C_SOURCE 200809L
#endif

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "util.h"

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <pthread.h>
#endif

#define THREADS 8
#define ROUNDS 3

typedef struct {
    char *json;   /* GeoJSON input, or NULL for a line */
    double *line; /* a line's values */
    size_t line_len;
    int32_t dim;
    geotini_options options;
    const char *want;
} encode_case;

typedef struct {
    const char *s;
    char *want_json; /* what one thread decoded it to */
} decode_case;

static encode_case *enc_cases;
static size_t n_enc;
static decode_case *dec_cases;
static size_t n_dec;

typedef struct {
    int id;
    long checks, failures;
} worker;

static void run(worker *w) {
    size_t i, k, round;
    for (round = 0; round < ROUNDS; round++) {
        /* Each thread starts somewhere else, so different calls overlap. */
        for (k = 0; k < n_enc; k++) {
            const encode_case *c = &enc_cases[(k + (size_t)w->id * 97) % n_enc];
            char *out = NULL;
            int32_t r = c->json ? geotini_encode_geojson(c->json, GEOTINI_NUL_TERMINATED, &c->options, &out, NULL)
                                : geotini_encode_line(c->line, c->line_len, c->dim, &c->options, &out, NULL);
            w->checks++;
            if (r != GEOTINI_OK || strcmp(out, c->want) != 0) w->failures++;
            geotini_free_string(out);
        }
        for (k = 0; k < n_dec; k++) {
            const decode_case *c = &dec_cases[(k + (size_t)w->id * 131) % n_dec];
            char *out = NULL;
            int32_t r = geotini_decode_geojson(c->s, GEOTINI_NUL_TERMINATED, &out, NULL);
            w->checks++;
            if (r != GEOTINI_OK || strcmp(out, c->want_json) != 0) w->failures++;
            geotini_free_string(out);
        }
        /* And the batch decoder, on all the strings at once. */
        {
            geotini_ragged back;
            size_t at;
            const char *strs[2];
            for (i = 0; i + 1 < n_dec; i += 2) {
                strs[0] = dec_cases[i].s;
                strs[1] = dec_cases[i + 1].s;
                (void)geotini_decode_ragged(strs, NULL, 2, GEOTINI_AUTO, 0, &back, &at);
                geotini_free_ragged(&back);
            }
        }
    }
}

#if defined(_WIN32)
static DWORD WINAPI thread_main(LPVOID arg) {
    run((worker *)arg);
    return 0;
}
#else
static void *thread_main(void *arg) {
    run((worker *)arg);
    return NULL;
}
#endif

int main(int argc, char **argv) {
    const char *dir = argc > 1 ? argv[1] : "../../vectors";
    cJSON *enc_root = load_vectors(dir, "encode.json");
    cJSON *dec_root = load_vectors(dir, "decode.json");
    const cJSON *c;
    worker workers[THREADS];
    long checks = 0, failures = 0;
    int t;
#if defined(_WIN32)
    HANDLE handles[THREADS];
#else
    pthread_t handles[THREADS];
#endif

    enc_cases = (encode_case *)calloc((size_t)cJSON_GetArraySize(cJSON_GetObjectItemCaseSensitive(enc_root, "cases")),
                                      sizeof *enc_cases);
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(enc_root, "cases")) {
        encode_case *e = &enc_cases[n_enc++];
        const cJSON *input = cJSON_GetObjectItemCaseSensitive(c, "input");
        e->options = options_of(cJSON_GetObjectItemCaseSensitive(c, "options"));
        e->want = cJSON_GetObjectItemCaseSensitive(c, "string")->valuestring;
        if (strcmp(cJSON_GetObjectItemCaseSensitive(c, "kind")->valuestring, "line") == 0) {
            const cJSON *p, *x;
            size_t n = 0;
            e->dim = input->child ? (int32_t)cJSON_GetArraySize(input->child) : 2;
            e->line = (double *)malloc(((size_t)cJSON_GetArraySize(input) * 4 + 1) * sizeof(double));
            cJSON_ArrayForEach(p, input) {
                cJSON_ArrayForEach(x, p) e->line[n++] = x->valuedouble;
            }
            e->line_len = n;
        } else {
            e->json = cJSON_PrintUnformatted(input);
        }
    }

    /* The expected JSON comes from this thread, before the others start. */
    dec_cases = (decode_case *)calloc((size_t)cJSON_GetArraySize(cJSON_GetObjectItemCaseSensitive(dec_root, "cases")),
                                      sizeof *dec_cases);
    cJSON_ArrayForEach(c, cJSON_GetObjectItemCaseSensitive(dec_root, "cases")) {
        const char *s = cJSON_GetObjectItemCaseSensitive(c, "string")->valuestring;
        char *out = NULL;
        if (strcmp(cJSON_GetObjectItemCaseSensitive(c, "kind")->valuestring, "geometry") != 0) continue;
        CHECK_STATUS(geotini_decode_geojson(s, GEOTINI_NUL_TERMINATED, &out, NULL), GEOTINI_OK, s);
        dec_cases[n_dec].s = s;
        dec_cases[n_dec++].want_json = out;
    }

    for (t = 0; t < THREADS; t++) {
        workers[t].id = t;
        workers[t].checks = workers[t].failures = 0;
#if defined(_WIN32)
        handles[t] = CreateThread(NULL, 0, thread_main, &workers[t], 0, NULL);
        CHECK(handles[t] != NULL, "CreateThread");
#else
        CHECK(pthread_create(&handles[t], NULL, thread_main, &workers[t]) == 0, "pthread_create");
#endif
    }
    for (t = 0; t < THREADS; t++) {
#if defined(_WIN32)
        WaitForSingleObject(handles[t], INFINITE);
        CloseHandle(handles[t]);
#else
        pthread_join(handles[t], NULL);
#endif
        checks += workers[t].checks;
        failures += workers[t].failures;
    }
    printf("%d threads, %ld calls checked, %ld wrong\n", THREADS, checks, failures);
    CHECK(failures == 0 && checks == (long)THREADS * ROUNDS * (long)(n_enc + n_dec), "threads disagree");

    for (; n_enc > 0; n_enc--) {
        cJSON_free(enc_cases[n_enc - 1].json);
        free(enc_cases[n_enc - 1].line);
    }
    for (; n_dec > 0; n_dec--) geotini_free_string(dec_cases[n_dec - 1].want_json);
    free(enc_cases);
    free(dec_cases);
    cJSON_Delete(enc_root);
    cJSON_Delete(dec_root);
    return test_finish("threads");
}
