/* Helpers shared by the C tests: checks, the vectors, and GeoJSON in the
 * ragged layout. Plain C99. */
#ifndef GEOTINI_TEST_UTIL_H
#define GEOTINI_TEST_UTIL_H

#include <stddef.h>
#include <stdint.h>

#include "cJSON.h"
#include "geotini.h"

/* The number of failed checks so far. */
extern long test_failures;
/* The number of checks so far. */
extern long test_checks;

void test_fail(const char *file, int line, const char *fmt, ...);

/* Records a check; prints the message when cond is false. */
#define CHECK(cond, ...)                                    \
    do {                                                    \
        test_checks++;                                      \
        if (!(cond)) test_fail(__FILE__, __LINE__, __VA_ARGS__); \
    } while (0)

/* Checks a status, printing both names when they differ. */
#define CHECK_STATUS(got, want, what)                                                      \
    do {                                                                                   \
        int32_t got_ = (int32_t)(got), want_ = (int32_t)(want);                            \
        CHECK(got_ == want_, "%s: got %s, want %s", (what), geotini_error_name(got_),      \
              geotini_error_name(want_));                                                  \
    } while (0)

/* Prints the totals and returns the exit code. */
int test_finish(const char *name);

/* Reads vectors/<name> from dir and returns the parsed root, whose "cases"
 * array holds the cases. Exits on failure. */
cJSON *load_vectors(const char *dir, const char *name);

/* The status code for an error name from the vectors, such as "TRUNCATED";
 * -1 if there's none. */
int32_t status_of(const char *name);

/* The geometry type code of a GeoJSON type name; -1 if there's none. */
int32_t type_of(const char *name);

/* Options from a vector case's "options" object (or a decode case's
 * precision fields when that's what it is given). checksum is true for the
 * full check and "short" for the short one. */
geotini_options options_of(const cJSON *o);

/* The decoder options of a decode or invalid case: the defaults, and what
 * its "options" object sets (checksum, maxLength, maxPositions). */
geotini_decode_options decode_options_of(const cJSON *c);

/* True when two JSON values are equal, numbers compared bit for bit. */
int same_json(const cJSON *a, const cJSON *b);

/* True when two arrays of doubles are equal bit for bit (NaN equal to any
 * NaN). */
int same_doubles(const double *a, const double *b, size_t n);

/* 10^p as a double, exact for 0 to 15. */
double pow10_of(int p);

/* A geometry in the ragged layout, built from its GeoJSON coordinates. */
typedef struct {
    int32_t type;
    int32_t dim;
    double *coords;
    size_t coords_len, coords_cap;
    int64_t *offsets[3];
    size_t offsets_len[3], offsets_cap[3];
    size_t n_offsets;
} test_ragged;

void ragged_init(test_ragged *r, int32_t type, int32_t dim);
void ragged_free(test_ragged *r);

/* Appends a GeoJSON geometry (not a collection) of r's type, or of its
 * single type when r is a Multi type. Divides every value by 10^p for its
 * axis when divide isn't 0 (for the vectors' integers). */
void ragged_add(test_ragged *r, const cJSON *geometry, int32_t geometry_type, int divide, const int *precisions);

/* The dimension of a GeoJSON geometry's first position, 2 if it has none. */
int32_t dim_of_json(const cJSON *geometry);

/* A small, fast pseudo-random generator (xorshift64*), seeded per test. */
typedef struct {
    uint64_t s;
} test_rng;

uint64_t rng_next(test_rng *r);
/* A number in [0, n). */
uint32_t rng_below(test_rng *r, uint32_t n);

/* JSON text for v with every number written to 17 significant digits, so it
 * reads back as the same double. cJSON_PrintUnformatted() writes
 * 0.49999999999999994 as 0.5, since its round-trip test allows an epsilon.
 * Free it with cJSON_free(). */
char *print_exact(const cJSON *v);

#endif
