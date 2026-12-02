# libgeotini, geotini for C

libgeotini is a C library that encodes GeoJSON geometries as short, URL-safe strings and decodes them back exactly. It's the [Rust crate](../rust) behind a plain C interface, so it writes the same strings as every other implementation, byte for byte, and refuses the same broken strings with the same error codes ([SPEC.md](../../SPEC.md)).

It's here so other languages don't have to port the format again. A port has to copy the JavaScript encoder's choices one for one, double arithmetic included, to write the same strings. Any language with a C FFI can call this library instead: C and C++ directly, and Python, Ruby, PHP, Lua, Julia, Swift or Zig through their FFI. A CPython extension built on it is next.

It isn't published yet, and the ABI may still change before 1.0.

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

The rest:

```c
geotini_status geotini_peek(const char *s, size_t s_len, geotini_info *out);
void geotini_options_init(geotini_options *options);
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

`geotini_options` has `precision` (0 to 15, default 5), `z_precision` and `m_precision` (0 to 15, or `GEOTINI_SAME_PRECISION` for the same as `precision`), `checksum` (nonzero adds a CRC-32C) and `favor` (`GEOTINI_FAVOR_DEFAULT`, `GEOTINI_FAVOR_SIZE` or `GEOTINI_FAVOR_SPEED`). Fill one with `geotini_options_init()` and change what you need, or pass NULL for the defaults.

### Memory

The library allocates every result, and you free it with the matching function: `geotini_free_string()` for a `char *`, and `geotini_free_line()`, `geotini_free_strings()` or `geotini_free_ragged()` for the structs. I picked this over caller buffers with a size query because the size of a string or a decoded geometry is only known after the work is done, so a size query would mean encoding or decoding twice.

A few rules follow from that:

- Inputs stay yours. The library reads them during the call and keeps nothing.
- An output is written only on success. On failure it's NULL or zeroed, and freeing it does nothing.
- The free functions zero the struct, so freeing twice is safe. Don't change a result's fields before freeing it, and don't pass library memory to `free()`.
- Strings from `geotini_version()` and the error functions are static. Don't free them.

String inputs take a length, or `GEOTINI_NUL_TERMINATED` to read up to the first NUL. A pointer may be NULL only when its length is 0.

### Errors

Every function that can fail returns a `geotini_status`. Codes 1 to 13 are SPEC.md section 14's, the ones every implementation refuses a string with, and `geotini_error_name()` spells them the same way:

| Value | Name | Value | Name |
|--:|---|--:|---|
| 0 | `OK` | 100 | `INVALID_PRECISION` |
| 1 | `TRUNCATED` | 101 | `INVALID_COORDINATE` |
| 2 | `BAD_CHARACTER` | 102 | `COORDINATE_TOO_LARGE` |
| 3 | `UNSUPPORTED_VERSION` | 103 | `DIMENSION_MISMATCH` |
| 4 | `BAD_HEADER` | 104 | `INVALID_OFFSETS` |
| 5 | `NON_CANONICAL` | 200 | `NULL_POINTER` |
| 6 | `CHECKSUM` | 201 | `INVALID_ARGUMENT` |
| 7 | `BAD_MODE` | 202 | `INVALID_JSON` |
| 8 | `COUNT_TOO_LARGE` | 203 | `INVALID_GEOJSON` |
| 9 | `OUT_OF_RANGE` | 299 | `INTERNAL_ERROR` |
| 10 | `EMPTY_CLOSED_PATH` | | |
| 11 | `TOO_DEEP` | | |
| 12 | `TRAILING_DATA` | | |
| 13 | `WRONG_TYPE` | | |

100 and up are about the input to an encoder, 200 and up about how a function was called. In the header each is `GEOTINI_<name>`, such as `GEOTINI_TRUNCATED`.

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

`cargo test` in `src/c` runs the Rust-side tests: every vector through the exported functions, the codes, the options, NULL pointers and lengths, and threads.

The C tests are plain C99 and use [cJSON](https://github.com/DaveGamble/cJSON) 1.7.19 (MIT, vendored in `tests/vendor/cjson` with its license) to read the vectors. CMake builds each one twice, against the shared and the static library, and `ctest` runs them:

- `test_vectors` runs every case in `vectors/`: the 1,780 encoder strings byte for byte through the GeoJSON, line and batch encoders, the 1,710 decoded geometries and lines double for double, and the 1,721 refused strings with their codes. Decoded numbers are also compared with the vectors' integers divided by 10^precision in C, so that check doesn't rely on `strtod`.
- `test_api` covers versions, codes, options, NULL pointers, lengths and the batch functions with empty geometries in Z and M columns.
- `test_threads` runs 8 threads encoding and decoding the vectors at once.
- `test_fuzz` decodes damaged and random strings through four entry points and checks they agree on every code. `test_fuzz_static <vectors> <count> <seed>` runs it longer.

On Windows with MSVC (Visual Studio 2022 Build Tools) all 8 pass. CI runs them with gcc on Linux, clang on macOS and MSVC on Windows, on x86_64 and arm64.

## Releasing

There's no release workflow yet. When there is one, a `c-v<version>` tag would build the libraries on the same six runners as CI, run the tests, and attach one archive per platform to a GitHub release: the shared and static libraries, `geotini.h`, `geotini.pc` and the CMake package files, with a checksum file for all of them. Package managers (vcpkg, Conan, Homebrew) can come after that.

## License

MIT
