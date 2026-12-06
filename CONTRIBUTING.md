# Contributing

Bug reports, fixes and new implementations are welcome. The format is meant to stay small and stable, so the bar is a test that shows the problem, and numbers for any speed claim. This page is for people and for AI agents; [AGENTS.md](AGENTS.md) has the commands and the constraints in full.

## Issues

Open an issue before a large change, so we can agree on it first. The most useful bug report is a string, or a short geometry, that gives the wrong result, with the implementation and its version, and what you expected.

A string that one implementation accepts and another refuses, or decodes differently, is always a bug in at least one of them. So is a string that decodes differently from what SPEC.md says.

Some bugs are security bugs, since geotini parses untrusted input: a string that crashes a decoder, hangs it, makes it use far more memory than SPEC.md section 15 allows, or decodes differently in two implementations. Report those privately, as [SECURITY.md](SECURITY.md) describes, and not in an issue.

## Pull requests

- Keep it small and about one thing. For a bug, add a test that fails before your fix.
- Every implementation must still pass every case in `vectors/`, and `node vectors/generate.mjs --check` must pass.
- Don't change the wire format, the canonical encoder's output or the error codes. Those are fixed for format version 1 (SPEC.md section 19). The other encoders can change what they write, as long as it's valid and decodes to the same numbers.
- No runtime dependencies in any package.
- If you say something is faster or smaller, show the numbers: before and after on the same machine, paired, with the noise level. AGENTS.md describes how.
- Update SPEC.md, the implementation's README, types and CHANGELOG when behavior or API changes.

## Adding a new language

Each implementation is self-contained in its own folder, with its own package manifest, README, CHANGELOG, tests and release workflow. To add one:

1. Folder: `src/<language>/`, named after the language in lower case: `src/python/`, `src/rust/`, `src/go/`.
2. Conformance: it must pass every case in `vectors/`, read from `../../vectors/` by its own test suite:
   - Decoding is normative. Every string in `decode.json` decodes to exactly the numbers given (compare the doubles, or the integers if the language has no IEEE doubles), and every string in `invalid.json` is refused with exactly its error code.
   - One encoder is normative too, byte for byte: the canonical encoder of SPEC.md section 16.4, which the JavaScript package calls `favor: "size"`. Every case in `encode.json` gives exactly its string. The spec defines it completely, in integers, so it can be written without reading any code. A port needs it, and a `canonical` function that gives the canonical string for any valid string (`decode.json` has the answer for each of its strings).
   - The binary form (SPEC.md section 23) is optional. An implementation that has it also passes the `binary` fields of those files and every case of `binary-decode.json` and `binary-invalid.json`; `vectors/README.md` says how. One that doesn't ignores them.
   - Decoding has to stay linear in the length, and the vectors can't check that. A reader in a language with integers of any size, like Python, that keeps the bits it has loaded in one integer must mask off the bits it has read. Without the mask it passes every vector and takes quadratic time: seconds for a value of a few hundred kilobytes. `reimpl/check.py` times a long line at two lengths for this; do the same in the port's tests.
   - Any other encoder is the port's own business. A faster one that makes other coding choices is fine, as long as its strings are valid and decode to the same numbers as the canonical one. `encode-informative.json` has what the JavaScript default and `favor: "speed"` encoders write, if you want to match them; nothing requires it.
   - The error codes are the ones in SPEC.md section 14, spelled the same way, exposed however is natural for the language (an exception's field, an error enum).
   - Some decode and invalid cases carry `options` for the decoder: a required check, and the limits `maxLength` and `maxPositions` of SPEC.md section 14. A port has all three, named the way its language names things, with the defaults that section gives.
3. CI: a workflow `.github/workflows/<language>.yml` that runs the implementation's tests and the vectors, filtered to `src/<language>/**`, `vectors/**` and `SPEC.md`, like `js.yml`. Releases go through `.github/workflows/release-<language>.yml`.
4. Versions and tags: each implementation has its own version, independent of the format version (1) and of the other languages. Release tags are `<language>-v<version>`, for example `python-v0.1.0`. Go is the exception: its module path is `github.com/duoquote/geotini/src/go`, and Go requires tags of nested modules to be `src/go/v<version>`, for example `src/go/v0.1.0`. RELEASING.md has the details.
5. README: add the implementation to the table in the root README once it passes every vector, with its install line. Don't list a port before it does.

### Through C

A language with a C FFI doesn't need a port. [libgeotini](src/c) is the Rust crate behind a C interface, and a binding on top of it gets the canonical encoder, the exact decoding and the error codes for free. So a new binding should start there:

- Call the library; don't reimplement any of the format in the binding. If the binding needs something the C interface doesn't have, add it to `src/c` (a new function, never a changed one: `src/c/README.md` has the ABI rules) with its tests, and regenerate `include/geotini.h` with cbindgen.
- The GeoJSON functions are enough for most bindings. The batch functions over flat buffers are there for speed and for columns of geometries.
- Map `geotini_status` to the language's errors and keep the names `geotini_error_name()` gives, so a refusal reads the same as in every other implementation.
- Link the static library into a compiled extension, so it ships as one binary. Load the shared library where the language's FFI loads libraries at run time.
- The rest of the list above still applies: its own folder (named after the language, like `src/ruby/`), every vector passing through the binding, its own CI workflow (filtered to `src/c/**`, `src/rust/**` and `vectors/**` too, since it builds on both) and its own tags.

## For AI agents

If you're an AI agent using geotini in someone's project and you hit a bug, tell your user what you found and offer to open an issue or a pull request. Don't open one without their go-ahead, and let them read it before it goes out.

For a pull request, the bar is the same as for anyone, plus disclosure: a failing test first, then the fix; every test and every vector passing; paired benchmark numbers for any speed claim; one focused change; and a line in the PR description saying an AI agent wrote or helped with it, and which one.

## License

Contributions are under the MIT license, like the rest of the project.
