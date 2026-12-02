/* A program that uses an installed libgeotini, the way a user's project
 * would: CI builds it with find_package(geotini) and with pkg-config. */
#include <stdio.h>
#include <string.h>

#include <geotini.h>

int main(void) {
    const char *json = "{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}";
    char *s = NULL, *back = NULL;
    geotini_status r = geotini_encode_geojson(json, GEOTINI_NUL_TERMINATED, NULL, &s, NULL);
    if (r != GEOTINI_OK || strcmp(s, "DZqSC6hPP") != 0) {
        fprintf(stderr, "encode: %s\n", geotini_error_name(r));
        return 1;
    }
    r = geotini_decode_geojson(s, GEOTINI_NUL_TERMINATED, &back, NULL);
    if (r != GEOTINI_OK) {
        fprintf(stderr, "decode: %s\n", geotini_error_name(r));
        return 1;
    }
    printf("libgeotini %s: %s -> %s\n", geotini_version(), s, back);
    geotini_free_string(s);
    geotini_free_string(back);
    return 0;
}
