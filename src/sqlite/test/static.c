/* The static library linked into a program that has SQLite built in, the
 * way an application ships the extension without a separate file.
 *
 *   cc -O2 test/static.c sqlite3.c target/release/libgeotini_sqlite.a -lpthread -ldl -lm -o static-test
 *
 * sqlite3_auto_extension registers the entry point for every connection
 * the program opens afterwards. Exits 0 when the functions work there. */
#include <stdio.h>
#include <string.h>
#include "sqlite3.h"

int sqlite3_geotini_init(sqlite3 *db, char **err, const sqlite3_api_routines *api);

static int check(sqlite3 *db, const char *sql, const char *want) {
    sqlite3_stmt *st;
    int ok = 0;
    if (sqlite3_prepare_v2(db, sql, -1, &st, NULL) != SQLITE_OK) {
        fprintf(stderr, "%s: %s\n", sql, sqlite3_errmsg(db));
        return 0;
    }
    int rc = sqlite3_step(st);
    if (want == NULL) {
        ok = rc == SQLITE_ERROR && strstr(sqlite3_errmsg(db), "geotini: TRUNCATED: ") != NULL;
    } else if (rc == SQLITE_ROW) {
        const char *got = (const char *)sqlite3_column_text(st, 0);
        ok = got != NULL && strcmp(got, want) == 0;
        if (!ok) fprintf(stderr, "%s: %s, want %s\n", sql, got ? got : "NULL", want);
    }
    if (!ok && want == NULL) fprintf(stderr, "%s: %s\n", sql, sqlite3_errmsg(db));
    sqlite3_finalize(st);
    return ok;
}

int main(void) {
    sqlite3 *db;
    if (sqlite3_auto_extension((void (*)(void))sqlite3_geotini_init) != SQLITE_OK) return 1;
    if (sqlite3_open(":memory:", &db) != SQLITE_OK) return 1;
    int ok = check(db, "SELECT geotini_encode('{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}')", "DZqSC6hPP") &&
             check(db, "SELECT geotini_canonical('TKxjLqBqz8AWAhCAYVzz5RyEHA')", "TKxjLqBqz8ABYgECRc8-ULQIUA") &&
             check(db, "SELECT geotini_decode_line('JXO9tgHjZgAJOtsCSe-KJgFAo4')",
                   "[[38.5,-120.2],[40.7,-120.95],[43.252,-126.453]]") &&
             check(db, "SELECT geotini_decode('DZqSC6hP')", NULL);
    sqlite3_close(db);
    printf("%s, SQLite %s\n", ok ? "static build works" : "static build FAILED", sqlite3_libversion());
    return ok ? 0 : 1;
}
