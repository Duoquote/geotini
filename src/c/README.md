<img src="https://raw.githubusercontent.com/Duoquote/geotini/main/assets/logo-256.png" width="80" align="right" alt="geotini logo">

# libgeotini, geotini for C

libgeotini is a C library that encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. It's the [Rust crate](../rust) behind a plain C interface, so it decodes every string the way every other implementation does, refuses the same broken strings with the same error codes, and its canonical encoder writes the same strings, byte for byte ([SPEC.md](../../SPEC.md)).

It's here so other languages don't have to port the format again. A port has to write the canonical encoder of SPEC.md section 16.4 and every refusal rule, in the right order, to agree with the rest. Any language with a C FFI can call this library instead: C and C++ directly, and Python, Ruby, PHP, Lua, Julia, Swift or Zig through their FFI. The compiled Python module is built on it.

Builds for Linux, macOS and Windows are on GitHub Releases (below). The ABI may still change before 1.0.

## Downloading

Each release has one archive per platform, Linux, macOS and Windows on x86_64 and arm64, under its tag `c-v<version>`. For 0.1.0 that's https://github.com/Duoquote/geotini/releases/tag/c-v0.1.0:

- `libgeotini-0.1.0-linux-x86_64.tar.gz` and `libgeotini-0.1.0-linux-arm64.tar.gz`
- `libgeotini-0.1.0-macos-x86_64.tar.gz` and `libgeotini-0.1.0-macos-arm64.tar.gz`
- `libgeotini-0.1.0-windows-x64.zip` and `libgeotini-0.1.0-windows-arm64.zip`

An archive holds what `cmake --install` puts in a prefix (see "Building"), plus `LICENSE` and this README: `include/geotini.h`, the shared and static libraries in `lib/` (on Windows `geotini.dll` is in `bin/`), `lib/pkgconfig/geotini.pc` and the CMake package in `lib/cmake/geotini`. Unpack it anywhere, then give that folder to CMake as `CMAKE_PREFIX_PATH`, or its `lib/pkgconfig` to pkg-config as `PKG_CONFIG_PATH`. `SHA256SUMS` in the release has the checksums.

The Linux libraries are built in the manylinux2014 container (CentOS 7), so they need glibc 2.17 or newer. The macOS ones need macOS 10.13 on Intel and 11 on Apple silicon. `geotini.dll` uses the DLL C runtime, so it needs the Visual C++ runtime (`VCRUNTIME140.dll`), which most Windows machines already have.

## Building

You need Rust 1.81 or newer (from [rustup.rs](https://rustup.rs)) and a C toolchain. With CMake 3.16 or newer:

```sh
cmake -S src/c -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --config Release
ctest --test-dir build -C Release
cmake --install build --prefix /usr/local
```

CMake runs cargo, builds the C tests and installs the libraries, `geotini.h`, a pkg-config file and a CMake package config. Without CMake, `cargo build --release` in `src/c` builds the same libraries into `src/c/target/release`:

| Platform | Shared | Static |
|---|---|---|
| Linux | `libgeotini.so` | `libgeotini.a` |
| macOS | `libgeotini.dylib` | `libgeotini.a` |
| Windows (MSVC) | `geotini.dll`, with the import library `geotini.dll.lib` | `geotini.lib` |

The header is `src/c/include/geotini.h`. On Windows x64 the DLL is about 400 KB. The static library is larger (4 MB) because it carries Rust's standard library; the linker keeps only what's used.

The static library needs a few system libraries, which the CMake target and `pkg-config --static` add for you:

- Linux: `-lgcc_s -lutil -lrt -lpthread -lm -ldl -lc`
- macOS: `-lSystem -lc -lm`
- Windows: `kernel32.lib ntdll.lib userenv.lib ws2_32.lib dbghelp.lib synchronization.lib`, and the DLL C runtime (`/MD`)

## Using it

```c
#include <stdio.h>
#include <geotini.h>

int main(void) {
    const char *json = "{\"type\":\"Point\",\"coordinates\":[13.40495,52.52001]}";
    char *s = NULL, *back = NULL;

    geotini_status r = geotini_encode_geojson(json, GEOTINI_NUL_TERMINATED, NULL, &s, NULL);
    if (r != GEOTINI_OK) {
        fprintf(stderr, "%s\n", geotini_error_name(r));
        return 1;
    }
    printf("%s\n", s); /* DZqSC6hPP */

    r = geotini_decode_geojson(s, GEOTINI_NUL_TERMINATED, &back, NULL);
    if (r == GEOTINI_OK) printf("%s\n", back);
    geotini_free_string(s);
    geotini_free_string(back);
    return 0;
}
```

To compile it against an installed copy:

```sh
cc -std=c99 main.c $(pkg-config --cflags --libs geotini)
```

In CMake, after `cmake --install`:

```cmake
find_package(geotini 0.1 CONFIG REQUIRED)
target_link_libraries(myapp PRIVATE geotini::geotini)   # or geotini::static
```

Or without installing, from a checkout of this repository: `add_subdirectory(path/to/geotini/src/c)` gives the same two targets. On Windows, `geotini.dll` has to sit next to your program or on `PATH`.

## The API

Everything is in `geotini.h`, documented there. All symbols start with `geotini_` (or `GEOTINI_` for constants), and the types are plain `int32_t`, `size_t`, `double`, `int64_t` and `char`.

GeoJSON text is the simplest path, and enough for most bindings:

```c
geotini_status geotini_encode_geojson(const char *json, size_t json_len,
                                      const geotini_options *options,
                                      char **out, size_t *out_len);
geotini_status geotini_decode_geojson(const char *s, size_t s_len,
                                      char **out, size_t *out_len);
```

The JSON is one geometry object in GeoJSON order, `[lng, lat]`, then Z and M. Decoded numbers are written as the shortest text that reads back as the same double, so a correctly rounding JSON parser gets exactly the numbers the format defines.

For a single line in polyline order, `[lat, lng]`, over flat arrays of doubles:

```c
geotini_status geotini_encode_line(const double *coords, size_t coords_len, int32_t dim,
                                   const geotini_options *options,
                                   char **out, size_t *out_len);
geotini_status geotini_decode_line(const char *s, size_t s_len, geotini_line *out);
```

For many geometries at once there are batch functions over flat buffers, in the layout of GeoArrow and Shapely's `to_ragged_array`: all coordinates in one array, plus offset arrays for the nesting. The `geotini_ragged` struct in the header describes the layout.

```c
geotini_status geotini_encode_ragged(int32_t geometry_type, int32_t dim,
                                     const double *coords, size_t coords_len,
                                     const int64_t *const *offsets, const size_t *offsets_lens,
                                     size_t n_offsets, const geotini_options *options,
                                     geotini_strings *out, size_t *error_index);
geotini_status geotini_encode_lines(const double *coords, size_t coords_len, int32_t dim,
                                    const int64_t *offsets, size_t offsets_len,
                                    const geotini_options *options,
                                    geotini_strings *out, size_t *error_index);
geotini_status geotini_decode_ragged(const char *const *strings, const size_t *lens, size_t count,
                                     int32_t geometry_type, int32_t dim,
                                     geotini_ragged *out, size_t *error_index);
```

`geotini_decode_ragged` takes `GEOTINI_AUTO` and `0` for the type and dimension, and then reads them from the strings' headers: their common type (Point and MultiPoint together give MultiPoint), and their largest dimension. An empty geometry fits a column of any dimension, since its header says 2D whatever column it came from. When a batch call fails, `*error_index` says which geometry or string it was, or `GEOTINI_NO_INDEX` when the arguments were the problem.

Every decoding function has a `_with` twin that takes decoder options as one more argument before the output (below): `geotini_decode_geojson_with`, `geotini_decode_line_with`, `geotini_decode_ragged_with` and `geotini_peek_with`. The functions without it decode with the default options.

The canonical string of a string, the one the canonical encoder writes for what it decodes to:

```c
geotini_status geotini_canonical(const char *s, size_t s_len,
                                 const geotini_decode_options *options,
                                 const geotini_options *to,
                                 char **out, size_t *out_len);
```

With `to` NULL it's at the string's own precisions and kind of check, so a string is canonical when you get it back. With `to` set it's at those settings, and nothing but the geometry comes from the string. That's the one to use as a cache key or for deduplication of strings from elsewhere: at settings you fix, one geometry has one string (SPEC.md section 16.5).

WKB goes straight to a string and back, without GeoJSON or a geometry in between:

```c
geotini_status geotini_encode_wkb(const uint8_t *wkb, size_t wkb_len,
                                  const geotini_options *options, int32_t flags,
                                  char **out, size_t *out_len);
geotini_status geotini_decode_wkb(const char *s, size_t s_len,
                                  const geotini_decode_options *options, int32_t flags, int32_t srid,
                                  uint8_t **out, size_t *out_len);
void geotini_free_wkb(uint8_t *wkb, size_t len);
```

`geotini_encode_wkb` reads ISO WKB and PostGIS EWKB in either byte order, with or without an SRID (it's dropped), and Z and M in both spellings: ISO's 1000, 2000 and 3000, or EWKB's flag bits. A geotini string has no M without Z, so XYM is `GEOTINI_UNSUPPORTED_GEOMETRY`, unless `flags` is `GEOTINI_WKB_DROP_M`, which drops every M value. Curves, surfaces, triangles, TINs and an empty point inside a MultiPoint are `GEOTINI_UNSUPPORTED_GEOMETRY` too, and bytes that aren't WKB are `GEOTINI_INVALID_WKB`. The string is the one `geotini_encode_geojson` writes for the same geometry.

`geotini_decode_wkb` writes little-endian ISO WKB with `flags` 0, the kind GDAL, GEOS, GeoPackage and DuckDB use. `GEOTINI_WKB_BIG_ENDIAN` and `GEOTINI_WKB_EWKB` change that, and with `GEOTINI_WKB_EWKB` a `srid` other than 0 goes on the outermost geometry, as PostGIS writes it. The WKB has the dimension the string's header says, and the empty point is all NaN. Free it with `geotini_free_wkb(*out, *out_len)`.

Both are the Rust crate's `wkb` module, the same reader and writer the PostgreSQL, SQLite and DuckDB extensions use.

### Binary values

A binary value is a string's bits 8 to a byte instead of 6 to a character (SPEC.md section 23), so it takes about three quarters of the room. It's for a `BLOB` or `bytea` column, a cache, or a field of a binary message. Under gzip or brotli it's no smaller than the string.

Each function above has a twin ending in `_value` that takes or gives a value instead of a string, with the same arguments otherwise:

```c
geotini_status geotini_encode_geojson_value(const char *json, size_t json_len,
                                            const geotini_options *options,
                                            uint8_t **out, size_t *out_len);
geotini_status geotini_decode_geojson_value(const uint8_t *value, size_t value_len,
                                            const geotini_decode_options *options,
                                            char **out, size_t *out_len);
geotini_status geotini_to_value(const char *s, size_t s_len,
                                const geotini_decode_options *options,
                                uint8_t **out, size_t *out_len);
geotini_status geotini_from_value(const uint8_t *value, size_t value_len,
                                  const geotini_decode_options *options,
                                  char **out, size_t *out_len);
void geotini_free_value(uint8_t *bytes, size_t len);
```

The others are `geotini_encode_line_value`, `geotini_decode_line_value`, `geotini_encode_wkb_value`, `geotini_decode_wkb_value`, `geotini_canonical_value` and `geotini_peek_value`, and for batches `geotini_encode_ragged_value`, `geotini_encode_lines_value` and `geotini_decode_ragged_value`. The batch encoders fill a `geotini_values` (one buffer of bytes and the end of each value), which `geotini_free_values()` frees. The decoders of values take decoder options directly, NULL for the defaults, so they have no `_with` twins.

A value can hold any byte, NUL included, so its length is always given and `GEOTINI_NUL_TERMINATED` isn't one; `out_len` is required for a value. Free a value with `geotini_free_value(*out, *out_len)`.

A value is refused with the codes a string gets, by the same rules, with two differences: `max_length` counts bytes, and no value is `GEOTINI_BAD_CHARACTER`. Its check is its own, the CRC-32C of its bytes in 4 bytes (`GEOTINI_CHECKSUM_FULL`) or its 16 high bits in 2 (`GEOTINI_CHECKSUM_SHORT`). `geotini_to_value` and `geotini_from_value` decode their input first, since only the geometry says where the bits end, and refuse what the decoder refuses with the same code.

Nothing in a value says it's a geotini value. A string's characters passed as a value are usually refused, but now and then they decode to a geometry nobody wrote: the 9 characters of `CYlrU1wjl` are a valid Polygon. Keep values and strings apart, and where a value must not be taken for anything else, write it with a check and decode with `require_checksum`.

The rest:

```c
geotini_status geotini_peek(const char *s, size_t s_len, geotini_info *out);
void geotini_options_init(geotini_options *options);
void geotini_decode_options_init(geotini_decode_options *options);
const char *geotini_version(void);          /* "0.1.0" */
int32_t geotini_format_version(void);       /* 1 */
const char *geotini_error_name(int32_t code);
const char *geotini_error_message(int32_t code);
void geotini_free_string(char *s);
void geotini_free_line(geotini_line *line);
void geotini_free_strings(geotini_strings *strings);
void geotini_free_ragged(geotini_ragged *ragged);
```

### Options

`geotini_options` has `precision` (0 to 15, default 5), `z_precision` and `m_precision` (0 to 15, or `GEOTINI_SAME_PRECISION` for the same as `precision`), `checksum` and `favor`. Fill one with `geotini_options_init()` and change what you need, or pass NULL for the defaults.

`checksum` is `GEOTINI_CHECKSUM_NONE` (0, the default), `GEOTINI_CHECKSUM_FULL` (1, a CRC-32C in 6 characters) or `GEOTINI_CHECKSUM_SHORT` (2, its 12 high bits in 2 characters). 1 meant the full check before the short one existed, and still does. Any other value is `GEOTINI_INVALID_ARGUMENT`.

`favor` picks the encoder. `GEOTINI_FAVOR_SIZE` is the canonical encoder of SPEC.md section 16.4, the one every implementation writes the same string with. `GEOTINI_FAVOR_DEFAULT` and `GEOTINI_FAVOR_SPEED` are the faster ones, the same as the JavaScript package's. Their strings are valid everywhere and decode to the same numbers, but they aren't normative, and a later version may write other strings. Use `GEOTINI_FAVOR_SIZE`, or `geotini_canonical()`, wherever the string itself has to be the same everywhere.

`geotini_decode_options` is what a decoder takes from its caller:

- `require_checksum`: 1 refuses a string without a check, of either kind, with `GEOTINI_CHECKSUM`. A program that writes its strings with a check should read them this way, because the bits that say a check follows aren't covered by it.
- `max_length`: the most bytes a string may have, judged before anything else, before the bytes are checked for UTF-8. It counts bytes because SPEC.md section 14 does: a valid string is ASCII, one byte a character, and `é` counts 2. Default `GEOTINI_DEFAULT_MAX_LENGTH`, 2^24.
- `max_positions`: the most a string may hold, counted as SPEC.md section 14 says. Every geometry, polygon and path counts one, and every position one more, so a LineString of n positions counts n + 2. Default `GEOTINI_DEFAULT_MAX_POSITIONS`, 2^20.

`GEOTINI_NO_LIMIT` lifts a limit. A string over a limit is `GEOTINI_LIMIT_EXCEEDED`, which says nothing about the string: with other limits it may decode. The defaults bound what one call builds, since a string can hold 24 positions a character, and a string that holds too much is refused at the count that says so, before anything is built for it. Fill the struct with `geotini_decode_options_init()`, or pass NULL for the defaults.

### Memory

The library allocates every result, and you free it with the matching function: `geotini_free_string()` for a `char *`, `geotini_free_value()` for a binary value (or `geotini_free_wkb()`, the same thing, for WKB), and `geotini_free_line()`, `geotini_free_strings()`, `geotini_free_values()` or `geotini_free_ragged()` for the structs. I picked this over caller buffers with a size query because the size of a string or a decoded geometry is only known after the work is done, so a size query would mean encoding or decoding twice.

A few rules follow from that:

- Inputs stay yours. The library reads them during the call and keeps nothing.
- An output is written only on success. On failure it's NULL or zeroed, and freeing it does nothing.
- The free functions zero the struct, so freeing twice is safe. Don't change a result's fields before freeing it, and don't pass library memory to `free()`.
- Strings from `geotini_version()` and the error functions are static. Don't free them.

String inputs take a length, or `GEOTINI_NUL_TERMINATED` to read up to the first NUL. A pointer may be NULL only when its length is 0.

### Errors

Every function that can fail returns a `geotini_status`. Codes 1 to 14 are SPEC.md section 14's, the ones every implementation refuses a string with, and `geotini_error_name()` spells them the same way:

| Value | Name | Value | Name |
|--:|---|--:|---|
| 0 | `OK` | 100 | `INVALID_PRECISION` |
| 1 | `TRUNCATED` | 101 | `INVALID_COORDINATE` |
| 2 | `BAD_CHARACTER` | 102 | `COORDINATE_TOO_LARGE` |
| 3 | `UNSUPPORTED_VERSION` | 103 | `DIMENSION_MISMATCH` |
| 4 | `BAD_HEADER` | 104 | `INVALID_OFFSETS` |
| 5 | `NON_CANONICAL` | 200 | `NULL_POINTER` |
| 6 | `CHECKSUM` | 201 | `INVALID_ARGUMENT` |
| 8 | `COUNT_TOO_LARGE` | 202 | `INVALID_JSON` |
| 9 | `OUT_OF_RANGE` | 203 | `INVALID_GEOJSON` |
| 10 | `EMPTY_CLOSED_PATH` | 204 | `INVALID_WKB` |
| 11 | `TOO_DEEP` | 205 | `UNSUPPORTED_GEOMETRY` |
| 12 | `TRAILING_DATA` | 299 | `INTERNAL_ERROR` |
| 13 | `WRONG_TYPE` | | |
| 14 | `LIMIT_EXCEEDED` | | |

7 isn't a code. It was `BAD_MODE` in drafts of the format, before the slope and ortho predictors were allowed in wide strings, and it won't be given to anything else. 100 and up are about the input to an encoder, 200 and up about how a function was called. In the header each is `GEOTINI_<name>`, such as `GEOTINI_TRUNCATED`.

No Rust panic ever reaches C: every function catches them and returns `GEOTINI_INTERNAL_ERROR`, which would be a bug in the library. Every pointer argument is checked for NULL and alignment, and every length for what memory can hold.

### Threads

Every function is thread-safe and reentrant. There's no global state to set up or tear down: each thread keeps its own scratch buffers, which go away when the thread ends.

## ABI stability

From 1.0 on, these won't change: function names and signatures, struct layouts, and the values of constants and error codes. New versions only add things: new functions, new constants, new codes and new structs. A function that needs another argument or option comes back as a new function under a new name, and the old one keeps working. So code that treats an unknown `geotini_status` as a generic error keeps working when codes are added.

Before 1.0 a minor version may still break the ABI, and CHANGELOG.md will say so when it does. The CMake package config only matches the same minor version for that reason.

`geotini_version()` gives the library's version, and `GEOTINI_VERSION_MAJOR`, `GEOTINI_VERSION_MINOR` and `GEOTINI_VERSION_PATCH` the version of the header you compiled with. The format version is separate (`geotini_format_version()`, 1) and is the same for every implementation.

## Writing a binding on it

Most bindings need only the GeoJSON functions, since every language has a JSON library. A binding that cares about speed, or deals with columns of geometries, can use the batch functions and skip JSON entirely. That's what the compiled Python module will do.

Link the static library into your extension or package when you can. You get one self-contained binary, with nothing to put on a library path at run time. Two things to know about it:

- Link only one Rust static library into a binary. Each carries its own copy of Rust's standard library, and two of them clash at link time.
- On Windows, build your code with the DLL C runtime (`/MD`), the one the static library was built against.

Use the shared library when several programs on one system share it, or when your language loads libraries at run time (`ctypes`, `ffi` gems, `dlopen`).

Your binding doesn't need to do any floating-point math of its own: the library rounds and divides as SPEC.md section 17 says. If you do compute coordinates in C before passing them in, keep `-ffp-contract=off` (or MSVC's default `/fp:precise`), because a fused multiply-add changes some results.

## How it's built

`src/lib.rs` is the whole interface, a thin layer over the Rust crate in `src/rust`. `include/geotini.h` is generated from it by [cbindgen](https://github.com/mozilla/cbindgen) and committed. After changing the Rust side:

```sh
cargo install cbindgen --version 0.29.4 --locked
cd src/c
cbindgen --config cbindgen.toml --output include/geotini.h
```

CI fails when the committed header differs from what cbindgen gives.

## Tests

`cargo test` in `src/c` runs the Rust-side tests: every vector through the exported functions, with its decoder options and its canonical string, every binary vector through the functions of values, the codes, the options and the limits, NULL pointers and lengths, and threads.

The C tests are plain C99 and use [cJSON](https://github.com/DaveGamble/cJSON) 1.7.19 (MIT, vendored in `tests/vendor/cjson` with its license) to read the vectors. CMake builds each one twice, against the shared and the static library, and `ctest` runs them:

- `test_vectors` runs every case in `vectors/`: the 1,703 encoder strings byte for byte through the GeoJSON, line and batch encoders, the 4,416 decoded geometries and lines double for double with their canonical strings, and the 3,290 refused strings with their codes. Cases that set decoder options run with them. Decoded numbers are also compared with the vectors' integers divided by 10^precision in C, so that check doesn't rely on `strtod`.
- `test_bytes` runs the binary form through the same library: every case's value, written byte for byte by the encoders of values, decoded to its geometry or line under the case's options, turned into its string and back, and given its canonical value, at its own settings and, for six cases of `binary-decode.json`, at a target; the 5,980 values of `binary-invalid.json` refused with their codes by the decoders, `geotini_from_value`, `geotini_canonical_value` and `geotini_decode_wkb_value`; and every refused string refused by `geotini_to_value`.
- `test_api` covers versions, codes, options, decoder options and limits, canonical strings, NULL pointers, lengths and the batch functions with empty geometries in Z and M columns.
- `test_threads` runs 8 threads encoding and decoding the vectors at once.
- `test_fuzz` decodes damaged and random strings through five entry points and checks they agree on every code, and that a canonical string is its own canonical string. `test_fuzz_static <vectors> <count> <seed>` runs it longer.

On Windows with MSVC (Visual Studio 2022 Build Tools) all 10 pass. CI runs them with gcc on Linux, clang on macOS and MSVC on Windows, on x86_64 and arm64.

## Releasing

A `c-v<version>` tag runs `.github/workflows/release-c.yml`. It runs the CI, builds the libraries on the same six runners, runs the C tests against them, and attaches one archive per platform and `SHA256SUMS` to a GitHub release. RELEASING.md has the steps. Package managers (vcpkg, Conan, Homebrew) can come after that.

## License

MIT
